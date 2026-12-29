import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as HW from "@/app/_home/words";
import { createBooks, type Result } from "@/src/books/books";
import { type Actor, BILL_FIELDS } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims, expenses } from "@/src/db/schema";
import { changesBeyond } from "@/app/_home/act";
import { claimAct, prepareClaim, renameFiles, saveDetails, wordOn } from "./act";
import { ownClaim, readClaimPage } from "./load";
import * as W from "./words";

// One claim's page against a real Postgres (claim spec 23 Dec, part 1; the money checklist: own only, same money once,
// preview = result for Take all bills off and the last bill's removal, retry-safe Prepare). Fresh people in every test.
const NOW = new Date("2026-12-23T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const person = async (name: string, admin = false): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: admin ? ["claimant", "admin"] : ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
/** A form made with no Fund templates (the generic form, no mail): the copy AttachClaimForm keeps when nothing else is under test. */
const noTemplates = { mail: null, fileNamePattern: null, claimNamePattern: null, form: { key: "built-in", sha256: "0".repeat(64) } };
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const ps = (paise: number) => ({ paise, currency: "INR" as const });
/** A shop payment of the person's whose one bill has its document, checked: ready to claim. toCheck: its reading not yet confirmed. */
const billed = async (actor: Actor, paise = 90_000, whatFor = "Solder wire", payee = "Sample Tools", toCheck = false) => {
  const e = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: ps(paise), paidOn: "2026-12-15", payee, whatFor })).events[0];
  if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
  const r = await books.expense(actor, e.expenseId);
  if (!r.ok) throw new Error("expected the payment");
  const bill = r.expense.bills[0]!;
  await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomUUID().slice(0, 8)}`, paperlessId: Math.floor(Math.random() * 1e9), fulfilledOn: "2026-12-15", confirmedFields: toCheck ? [] : [...BILL_FIELDS] }).where(eq(bills.id, bill.id));
  return { expenseId: e.expenseId, ref: r.expense.reference, billId: bill.id, billRef: bill.reference };
};
const draft = async (actor: Actor, ...billIds: string[]) => {
  const c = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events.find((x) => x.type === "ClaimCreated");
  if (c?.type !== "ClaimCreated") throw new Error("expected a claim");
  return c.claimId;
};
const profile = { name: "Kim Possible", timeZone: "Asia/Kolkata" };
const read = (actor: Actor, id: string) => readClaimPage(books, actor, id, profile, NOW);
const act = (actor: Actor, id: string, command: unknown, fingerprint?: string, key?: string) => claimAct(books, actor, id, command, fingerprint, key);
/** Preview, then (with the preview's fingerprint) execute, as the page does. */
const run = async (actor: Actor, id: string, command: unknown, key = randomUUID()) => {
  const p = await act(actor, id, command, undefined, key);
  if (!p.ok || p.state !== "preview") return p;
  return act(actor, id, command, p.fingerprint, key);
};
const said = (r: Awaited<ReturnType<typeof act>>) => (r.ok ? r.lines.map(HW.plain) : r);
const claimsOf = async (actor: Actor) => (await db.select().from(claims).where(eq(claims.claimantId, actor.claimantId))).length;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("the page's read", () => {
  it("17, own only: the person's own claim being prepared; another's, an admin's look included, and a made-up id are not found", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const a = await billed(mickey);
    const id = await draft(mickey, a.billId);
    expect((await read(mickey, id))?.id).toBe(id);
    expect(await read(minnie, id)).toBeNull();
    expect(await read(mickey, randomUUID())).toBeNull();
    expect(await read(mickey, "2026/December1")).toBeNull();
  });

  it("1, same money once: the claim's bills ticked and the fund's other ready bills unticked, each once; the total is the ticked sum rounded up once", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey, 118_050, "Solder wire", "Sample Tools");
    const b = await billed(mickey, 86_550, "Multimeter probes", "Sample Electronics");
    const c = await billed(mickey, 123_950, "Acrylic sheets", "Duckburg Hardware");
    const id = await draft(mickey, a.billId, b.billId);
    const v = (await read(mickey, id))!;
    expect(v.rows.map((r) => [r.ref, r.payee, r.whatFor, r.on, r.amount?.paise, r.href])).toEqual([
      [a.billRef, "Sample Tools", "Solder wire", true, 118_050, `/payments/${a.ref}`],
      [b.billRef, "Sample Electronics", "Multimeter probes", true, 86_550, `/payments/${b.ref}`],
      [c.billRef, "Duckburg Hardware", "Acrylic sheets", false, 123_950, `/payments/${c.ref}`],
    ]);
    expect(v.exact.paise).toBe(204_600);
    expect(v.total.paise).toBe(204_600);
    expect(v.tube).toEqual({ on: 204_600, all: 328_550 });
    expect([v.on, v.off]).toEqual([2, 1]);
    expect(v.fund).toBe("Makerspace");
    // unnamed: the name it would get is only "This also happens", never shown as given
    expect(v.claimName).toBeNull();
    expect(HW.plain(v.naming!)).toBe("This claim gets the name 2026/December1.");
  });

  it("a bill that can't be claimed yet shows why and where it is fixed, and is never counted on the claim", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const b = await billed(mickey, 50_000, "");
    const id = await draft(mickey, a.billId);
    const v = (await read(mickey, id))!;
    const row = v.rows.find((r) => r.billId === b.billId)!;
    expect(row).toMatchObject({ on: false, block: { reason: "needs_description", href: "/" } });
    expect(v.notOn).toBe("1 bill not on this claim, 1\u00a0needs your answer.");
  });
});

describe("the page's action", () => {
  it("2: untick is RemoveBill and tick AddBill, on the person's own claim, each at once (nothing else changes)", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const id = await draft(mickey, a.billId, b.billId);
    const off = await act(mickey, id, { type: "RemoveBill", billId: b.billId });
    expect(off).toMatchObject({ ok: true, state: "preview", lines: [] });
    expect(await run(mickey, id, { type: "RemoveBill", billId: b.billId })).toMatchObject({ ok: true, state: "done" });
    expect((await read(mickey, id))!.rows.find((r) => r.billId === b.billId)!.on).toBe(false);
    expect(await run(mickey, id, { type: "AddBill", claimId: id, billId: b.billId })).toMatchObject({ ok: true, state: "done" });
    expect((await read(mickey, id))!.rows.find((r) => r.billId === b.billId)!.on).toBe(true);
  });

  it("3, preview = result: the last bill's removal lists that the claim goes, runs nothing before Go ahead, then says it in the past", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const id = await draft(mickey, a.billId);
    const pre = await act(mickey, id, { type: "RemoveBill", billId: a.billId });
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual([`${a.billRef} goes back to Ready to claim.`, "Your next claim from Makerspace has no bills left, so it goes."]);
    expect(await read(mickey, id)).not.toBeNull();
    const done = await act(mickey, id, { type: "RemoveBill", billId: a.billId }, pre.fingerprint);
    expect(said(done)).toEqual([`${a.billRef} went back to Ready to claim.`, "Your next claim from Makerspace had no bills left, so it is gone.", "Prepare the claim again from Home."]);
    expect(done).toMatchObject({ gone: true });
    expect(await read(mickey, id)).toBeNull();
  });

  it("19, preview = result: Take all bills off lists each change and runs only with Go ahead; the claim goes", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const id = await draft(mickey, a.billId, b.billId);
    const pre = await act(mickey, id, { type: "DiscardClaim", claimId: id });
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual(["2 bills go back to Ready to claim.", "This claim goes."]);
    const done = await act(mickey, id, { type: "DiscardClaim", claimId: id }, pre.fingerprint);
    expect(said(done)).toEqual(["2 bills went back to Ready to claim.", "This claim is gone.", "Prepare the claim again from Home."]);
    expect(await read(mickey, id)).toBeNull();
  });

  it("own only: a command on another's claim or bill, an admin's too, is refused; so is any command outside the page's list", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const theirs = await billed(mickey);
    const theirClaim = await draft(mickey, theirs.billId);
    const mine = await billed(minnie);
    const other = await billed(minnie);
    const myClaim = await draft(minnie, mine.billId);
    // the admin names their own claim in the address but another's bill or claim in the command
    expect(await run(minnie, myClaim, { type: "RemoveBill", billId: theirs.billId })).toEqual({ ok: false });
    expect(await run(minnie, myClaim, { type: "DiscardClaim", claimId: theirClaim })).toEqual({ ok: false });
    expect(await run(minnie, theirClaim, { type: "RemoveBill", billId: theirs.billId })).toEqual({ ok: false });
    expect(await run(minnie, myClaim, { type: "AddBill", claimId: theirClaim, billId: other.billId })).toEqual({ ok: false });
    expect((await read(mickey, theirClaim))!.on).toBe(1);
    for (const c of [{ type: "NameClaim", claimId: myClaim }, { type: "CreateClaim", billIds: [other.billId] }, { type: "DeleteExpense", expenseId: other.expenseId }])
      expect(await run(minnie, myClaim, c)).toEqual({ ok: false });
  });
});

describe("retry key", () => {
  it("tick (answer lost), untick, tick again with the fresh key really adds; a key replays only its exact command", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const id = await draft(mickey, a.billId);
    const tick = { type: "AddBill", claimId: id, billId: b.billId };
    const k1 = randomUUID();
    await run(mickey, id, tick, k1); // ran; its answer lost
    expect(await run(mickey, id, tick, k1)).toMatchObject({ ok: true, state: "done" }); // the retry replays, adds nothing twice
    await run(mickey, id, { type: "RemoveBill", billId: b.billId });
    expect((await read(mickey, id))!.rows.find((r) => r.billId === b.billId)!.on).toBe(false);
    await run(mickey, id, tick);
    expect((await read(mickey, id))!.rows.find((r) => r.billId === b.billId)!.on).toBe(true);
    // the first tick's key with another command on the same bill (another claim's address) is not that tick's replay
    const f = ok(await books.execute(mickey, { type: "CreateFund", name: `Toontown grant ${randomUUID().slice(0, 6)}`, mail: null })).events[0];
    if (f?.type !== "FundCreated") throw new Error("expected a fund");
    const e = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: ps(10_000), paidOn: "2026-12-15", payee: "Sample Tools", whatFor: "Glue", fundId: f.fundId })).events[0];
    if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
    const c = ((await books.expense(mickey, e.expenseId)) as { expense: { bills: { id: string }[] } }).expense.bills[0]!.id;
    await db.update(bills).set({ kind: "invoice", billNo: "ST-X", paperlessId: Math.floor(Math.random() * 1e9), fulfilledOn: "2026-12-15", confirmedFields: [...BILL_FIELDS] }).where(eq(bills.id, c));
    const other = await draft(mickey, c);
    expect(await act(mickey, other, { type: "AddBill", claimId: other, billId: b.billId }, undefined, k1)).toEqual({ ok: false });
  });
});

describe("Prepare claim (Home's Ready row)", () => {
  it("puts every claimable ready bill of the fund on a new claim; a double press with one key makes one claim", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    await billed(mickey, 40_000, ""); // waits for its answer: never put on
    const fundId = (await books.expense(mickey, a.expenseId)).ok ? ((await books.expense(mickey, a.expenseId)) as { expense: { fundId: string } }).expense.fundId : "";
    const key = randomUUID();
    const [one, two] = await Promise.all([prepareClaim(books, mickey, fundId, key), prepareClaim(books, mickey, fundId, key)]);
    expect(one).toMatchObject({ ok: true });
    expect(two).toEqual(one);
    expect(await claimsOf(mickey)).toBe(1);
    const v = (await read(mickey, (one as { claimId: string }).claimId))!;
    expect(v.rows.filter((r) => r.on).map((r) => r.billId).sort()).toEqual([a.billId, b.billId].sort());
    expect(one).toMatchObject({ said: "2 bills went on your next claim from Makerspace." });
  });

  it("opens the claim being prepared as it is: a bill taken off is never put back", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const fundId = ((await books.expense(mickey, a.expenseId)) as { expense: { fundId: string } }).expense.fundId;
    const id = await draft(mickey, a.billId, b.billId);
    ok(await books.execute(mickey, { type: "RemoveBill", billId: b.billId }));
    expect(await prepareClaim(books, mickey, fundId, randomUUID())).toEqual({ ok: true, claimId: id, said: null });
    expect((await read(mickey, id))!.rows.find((r) => r.billId === b.billId)!.on).toBe(false);
    // another's fund, or a fund with nothing to claim: nothing made
    const minnie = await person("Minnie", true);
    expect(await prepareClaim(books, minnie, fundId, randomUUID())).toEqual({ ok: false });
  });
});

describe("a bill not yet checked never goes on a claim", () => {
  it("Prepare leaves it out; its row is unticked and blocked, linking to its own check; AddBill for it is refused in plain words", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const b = await billed(mickey, 50_000, "Glue sticks", "Sample Tools", true);
    const fundId = ((await books.expense(mickey, a.expenseId)) as { expense: { fundId: string } }).expense.fundId;
    const p = await prepareClaim(books, mickey, fundId, randomUUID());
    if (!p.ok) throw new Error("expected a claim");
    const v = (await read(mickey, p.claimId))!;
    expect(v.rows.find((r) => r.billId === a.billId)!.on).toBe(true);
    expect(v.rows.find((r) => r.billId === b.billId)).toMatchObject({ on: false, block: { reason: "check", words: "Dues read this bill. Check it first.", link: "Check the bill", href: `/bills/review?bill=${b.billRef}` } });
    expect(v.notOn).toBe("1 bill not on this claim, 1\u00a0to check.");
    expect(await run(mickey, p.claimId, { type: "AddBill", claimId: p.claimId, billId: b.billId })).toEqual({ ok: false, said: W.notChecked(b.billRef), href: `/bills/review?bill=${b.billRef}`, link: "Check the bill" });
    expect((await read(mickey, p.claimId))!.on).toBe(1);
  });

  it("only bills to check: Prepare makes no claim", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey, 50_000, "Glue sticks", "Sample Tools", true);
    const fundId = ((await books.expense(mickey, a.expenseId)) as { expense: { fundId: string } }).expense.fundId;
    expect(await prepareClaim(books, mickey, fundId, randomUUID())).toEqual({ ok: false });
    expect(await claimsOf(mickey)).toBe(0);
  });

  it("one already on the claim that becomes to check: its row stays ticked and says so", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const id = await draft(mickey, a.billId, b.billId);
    await db.update(bills).set({ confirmedFields: ["date"] }).where(eq(bills.id, b.billId));
    const row = (await read(mickey, id))!.rows.find((r) => r.billId === b.billId)!;
    expect(row).toMatchObject({ on: true, block: { reason: "check", href: `/bills/review?bill=${b.billRef}` } });
  });
});

describe("a tick the books refuse since the page was read", () => {
  it("over_payment, bills_exceed_payment and blocked_duplicate are said in plain words naming the bill, with its payment's link", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const id = await draft(mickey, a.billId);
    for (const [refusal, words] of [
      [{ reason: "invalid_transition", detail: "over_payment" }, W.TICK_REFUSED.over_payment(b.billRef)],
      [{ reason: "invalid_transition", detail: "bills_exceed_payment" }, W.TICK_REFUSED.bills_exceed_payment(b.billRef)],
      [{ reason: "blocked_duplicate", blocker: "ledger" }, W.TICK_REFUSED.blocked_duplicate(b.billRef)],
    ] as const) {
      // the books refuse as they would had the bill's payment changed after the page was read
      const moved = { ...books, previewAll: async () => ({ ok: false, ...refusal }) } as unknown as typeof books;
      expect(await claimAct(moved, mickey, id, { type: "AddBill", claimId: id, billId: b.billId })).toEqual({ ok: false, said: words, href: `/payments/${b.ref}`, link: "Open the payment" });
    }
    expect(W.TICK_REFUSED.over_payment("B-440")).toBe("Bill B-440 would claim more than you paid. Correct its payment first.");
  });
});

describe("Your details for the form", () => {
  it("saves only the form's three fields, always on the person's own profile; anything else is refused before any write", async () => {
    const kim = await person("Kim", true);
    const calls: unknown[][] = [];
    const update = async (...a: unknown[]) => (calls.push(a), { ok: true });
    const fields = { fullName: "Kim Possible", employeeCode: "LAB-7", designation: "Research Scholar" };
    expect(await saveDetails(update, kim, fields)).toEqual({ ok: true });
    expect(calls).toEqual([[kim, fields]]);
    expect(await saveDetails(update, kim, { ...fields, claimantId: randomUUID() })).toEqual({ ok: false });
    expect(await saveDetails(update, kim, { ...fields, timeZone: "UTC" })).toEqual({ ok: false });
    expect(calls).toHaveLength(1);
    expect(await saveDetails(async () => ({ ok: false, reason: "validation" }), kim, fields)).toEqual({ ok: false, tooLong: true });
  });
});

// ---- Part 2: Yes, I sent it; Take back; Money received (brief 23 Dec, claim 2) ----
const TODAY = "2026-12-23";
/** As the page's action: today in the person's zone, and the made files' digest when files were made on this visit. */
const act2 = (actor: Actor, id: string, command: unknown, made: string | null, fingerprint?: string, key?: string) => claimAct(books, actor, id, command, fingerprint, key, { today: TODAY, made });
const run2 = async (actor: Actor, id: string, command: unknown, made: string | null = null, key = randomUUID()) => {
  const p = await act2(actor, id, command, made, undefined, key);
  if (!p.ok || p.state !== "preview") return p;
  return act2(actor, id, command, made, p.fingerprint, key);
};
/** A claim with its files made, as Make the files leaves it: named, its form attached, and the digest the page holds. */
const named = async (actor: Actor, ...billIds: string[]) => {
  const id = await draft(actor, ...billIds);
  ok(await books.execute(actor, { type: "NameClaim", claimId: id }));
  const read = await books.claimForPackage(actor, id);
  if (!read.ok) throw new Error("expected the claim");
  ok(await books.execute(actor, { type: "AttachClaimForm", claimId: id, linesDigest: read.claim.linesDigest, templates: noTemplates }));
  return { id, made: read.claim.linesDigest };
};
const send = (id: string, on = TODAY) => ({ type: "SubmitClaim", claimId: id, submittedOn: on });
const money = (id: string, paise: number, on = TODAY) => ({ type: "MarkReimbursed", claimId: id, reimbursedOn: on, amount: ps(paise) });
const statusOf = async (actor: Actor, id: string) => ((await books.claim(actor, id)) as { claim: { status: string } }).claim.status;

describe("Yes, I sent it", () => {
  it("12, preview = result: lists what also happens, runs nothing before Go ahead, then the claim is sent on the chosen day", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id, made } = await named(mickey, a.billId, b.billId);
    const pre = await act2(mickey, id, send(id, "2026-12-20"), made);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual([
      "Claim 2026/December1 moves to Sent, waiting for money.",
      "Its 2 bills can't change until the money comes or you take the claim back.",
      "Its name is fixed from now on.",
    ]);
    expect(await statusOf(mickey, id)).toBe("draft");
    const done = await act2(mickey, id, send(id, "2026-12-20"), made, pre.fingerprint);
    expect(said(done)).toEqual([
      "Claim 2026/December1 is sent, waiting for money.",
      "Its 2 bills can't change until the money comes or you take the claim back.",
      "Its name is fixed from now on.",
      "Nothing for you to do until it comes.",
    ]);
    const v = (await read(mickey, id))!;
    expect(v).toMatchObject({ status: "sent", claimName: "2026/December1", sent: { on: "20 Dec", days: 3 }, received: null });
    expect(v.rows.map((r) => r.billId).sort()).toEqual([a.billId, b.billId].sort());
    expect(v.rows.every((r) => r.on && !r.block && !r.over)).toBe(true);
  });

  it("stale files: none made on this visit, or made from other bills, are refused in plain words; nothing changes", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id, made } = await named(mickey, a.billId, b.billId);
    expect(await run2(mickey, id, send(id), null)).toEqual({ ok: false, said: "Make the files first, then send them." });
    ok(await books.execute(mickey, { type: "RemoveBill", billId: b.billId }));
    expect(await run2(mickey, id, send(id), made)).toEqual({ ok: false, said: "The bills changed since the files were made. Make the files again, then send them." });
    expect(await statusOf(mickey, id)).toBe("draft");
  });

  it("two tabs (fix round 1): A mails files D1, a bill comes off, B makes D2; A's Yes, I sent it is refused in plain words, B's sends", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id, made: d1 } = await named(mickey, a.billId, b.billId);
    ok(await books.execute(mickey, { type: "RemoveBill", billId: b.billId }));
    const read = await books.claimForPackage(mickey, id);
    if (!read.ok) throw new Error("expected the claim");
    ok(await books.execute(mickey, { type: "AttachClaimForm", claimId: id, linesDigest: read.claim.linesDigest, templates: noTemplates })); // tab B
    expect(await run2(mickey, id, send(id), d1)).toEqual({ ok: false, said: W.SEND_REFUSED.changed });
    expect(await statusOf(mickey, id)).toBe("draft");
    expect(await run2(mickey, id, send(id), read.claim.linesDigest)).toMatchObject({ ok: true, state: "done" });
  });

  it("a bill on the claim that is to check is refused, naming it, with where it is checked", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id, made } = await named(mickey, a.billId, b.billId);
    await db.update(bills).set({ confirmedFields: ["date"] }).where(eq(bills.id, b.billId));
    expect(await run2(mickey, id, send(id), made)).toEqual({ ok: false, said: `Bill ${b.billRef} isn't checked yet, so the claim can't be sent. Check it, or take it off this claim.`, href: `/bills/review?bill=${b.billRef}`, link: "Check the bill" });
    expect(await statusOf(mickey, id)).toBe("draft");
  });

  it("never a later day than today", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id, made } = await named(mickey, a.billId);
    expect(await run2(mickey, id, send(id, "2026-12-24"), made)).toEqual({ ok: false, said: "Choose today or an earlier day." });
    expect(await statusOf(mickey, id)).toBe("draft");
  });

  it("retry-safe: a double press with one key sends once; the retry says what was done", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id, made } = await named(mickey, a.billId);
    const pre = await act2(mickey, id, send(id), made);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    const key = randomUUID();
    const [one, two] = await Promise.all([act2(mickey, id, send(id), made, pre.fingerprint, key), act2(mickey, id, send(id), made, pre.fingerprint, key)]);
    expect(one).toMatchObject({ ok: true, state: "done" });
    expect(two).toEqual(one);
    expect(await statusOf(mickey, id)).toBe("submitted");
  });

  it("sent claim lines never change: ticks, Take all bills off and a new bill on it are refused; its lines read the same", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id, made } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    const before = (await read(mickey, id))!.rows;
    expect(await run2(mickey, id, { type: "RemoveBill", billId: a.billId })).toEqual({ ok: false });
    expect(await run2(mickey, id, { type: "AddBill", claimId: id, billId: b.billId })).toEqual({ ok: false });
    expect(await run2(mickey, id, { type: "DiscardClaim", claimId: id })).toEqual({ ok: false });
    expect(await run2(mickey, id, send(id), made)).toEqual({ ok: false });
    expect((await read(mickey, id))!.rows).toEqual(before);
  });
});

describe("Take back", () => {
  it("13, preview = result: every change it brings is listed (another claim's bills joining it), nothing runs before Go ahead; it keeps its name", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    await draft(mickey, b.billId); // a next claim of the same fund, made since
    const pre = await act2(mickey, id, { type: "RecallClaim", claimId: id }, null);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual([
      "It goes back to not sent, so you can change its bills.",
      "It keeps its name.",
      `${b.billRef} comes over from your next claim from Makerspace, which then goes.`,
      "Send it again after you change it.",
    ]);
    expect(await statusOf(mickey, id)).toBe("submitted");
    const done = await act2(mickey, id, { type: "RecallClaim", claimId: id }, null, pre.fingerprint);
    expect(said(done)).toEqual([
      "It went back to not sent, so you can change its bills.",
      "It kept its name.",
      `${b.billRef} came over from your next claim from Makerspace, which is gone.`,
      "Send it again after you change it.",
    ]);
    const v = (await read(mickey, id))!;
    expect(v).toMatchObject({ status: "draft", claimName: "2026/December1" });
    expect(v.rows.filter((r) => r.on).map((r) => r.billId).sort()).toEqual([a.billId, b.billId].sort());
  });

  it("only a sent claim, and a retry with one key takes it back once", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id } = await named(mickey, a.billId);
    expect(await run2(mickey, id, { type: "RecallClaim", claimId: id })).toEqual({ ok: false });
    ok(await books.execute(mickey, send(id) as never));
    const key = randomUUID();
    expect(await run2(mickey, id, { type: "RecallClaim", claimId: id }, null, key)).toMatchObject({ ok: true, state: "done" });
    expect(await run2(mickey, id, { type: "RecallClaim", claimId: id }, null, key)).toMatchObject({ ok: true, state: "done" });
    expect(await statusOf(mickey, id)).toBe("draft");
  });

  it("words its title with the claim's name: Take claim 2026/December1 back to change it?", () => {
    expect(W.takeBackTitle("2026/December1")).toBe("Take claim 2026/December1 back to change it?");
  });

  /** Take back's preview, then Go ahead with its fingerprint: both worded, every line its own words, never "next claim". */
  const takeBack = async (actor: Actor, id: string) => {
    const pre = await act2(actor, id, { type: "RecallClaim", claimId: id }, null);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    const done = await act2(actor, id, { type: "RecallClaim", claimId: id }, null, pre.fingerprint);
    for (const l of [...(said(pre) as string[]), ...(said(done) as string[])]) expect(l).not.toMatch(/next claim|changes too|changed too/);
    return { pre: said(pre), done: said(done) };
  };
  const back = ["It goes back to not sent, so you can change its bills.", "It keeps its name."];
  const wentBack = ["It went back to not sent, so you can change its bills.", "It kept its name."];
  const AGAIN = "Send it again after you change it.";

  it("preview = result, a bill cancelled while sent: it comes off this claim; the claim then holds only the other", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey), await billed(mickey)];
    const { id } = await named(mickey, a.billId, b.billId);
    ok(await books.execute(mickey, send(id) as never));
    ok(await books.execute(mickey, { type: "ReturnBill", billId: b.billId }));
    expect(await takeBack(mickey, id)).toEqual({ pre: [...back, `${b.billRef} comes off this claim.`, AGAIN], done: [...wentBack, `${b.billRef} came off this claim.`, AGAIN] });
    expect((await read(mickey, id))!.rows.filter((r) => r.on).map((r) => r.billId)).toEqual([a.billId]);
  });

  it("preview = result, a refund netted: a part refund recorded while sent is claimed less from now on; the line is ₹800.00", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey, 100_000);
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: a.billId, amount: ps(20_000), reason: "partial" }));
    expect(await takeBack(mickey, id)).toEqual({ pre: [...back, `${a.ref} is claimed less its refund from now on.`, AGAIN], done: [...wentBack, `${a.ref} is now claimed less its refund.`, AGAIN] });
    expect((await read(mickey, id))!.rows.find((r) => r.billId === a.billId)!.amount).toEqual(ps(80_000));
  });

  it("preview = result, a leftover lowered: the line claimed without a bill reads in this claim's terms, ₹300.00 to ₹100.00", async () => {
    const mickey = await person("Mickey");
    const orderRef = `OD-${randomUUID()}`;
    const [logged, expected] = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: ps(100_000), paidOn: "2026-12-15", payee: "Gizmo Parts Bazaar", whatFor: "Solder", orderRef })).events;
    if (logged?.type !== "ExpenseLogged" || expected?.type !== "BillAdded") throw new Error("expected an order");
    const split = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: expected.billId, amount: ps(70_000), fulfilledOn: "2026-12-15" })).events[1];
    if (split?.type !== "BillAdded") throw new Error("expected the split");
    await db.update(bills).set({ kind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}`, billDate: "2026-12-15", paperlessId: Math.floor(Math.random() * 1e9), confirmedFields: [...BILL_FIELDS] }).where(eq(bills.id, split.billId));
    const left = ok(await books.execute(mickey, { type: "CloseOrder", billId: expected.billId, choice: "claim_without_bill" })).events.find((e) => e.type === "BillAdded");
    if (left?.type !== "BillAdded") throw new Error("expected the leftover");
    const { id } = await named(mickey, split.billId, left.billId);
    ok(await books.execute(mickey, send(id) as never));
    // a ₹200.00 bill of the order found since: of the ₹300.00 claimed without a bill, ₹200.00 now has a bill
    await db.insert(bills).values({ expenseId: logged.expenseId, kind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}`, amountPaise: 20_000, fulfilledOn: "2026-12-16", confirmedFields: [...BILL_FIELDS] });
    const ref = (await read(mickey, id))!.rows.find((r) => r.billId === left.billId)!.ref;
    expect(await takeBack(mickey, id)).toEqual({
      pre: [...back, `${ref} on this claim changes from ₹300.00 to ₹100.00.`, AGAIN],
      done: [...wentBack, `${ref} on this claim changed from ₹300.00 to ₹100.00.`, AGAIN],
    });
    expect((await read(mickey, id))!.rows.find((r) => r.billId === left.billId)!.amount).toEqual(ps(10_000));
  });

  it("preview = result, a write-off: a bill left on the claim when its payment closed comes off, is cancelled and its ₹500.00 written off", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey, 50_000);
    await db.update(expenses).set({ amountPaise: 100_000 }).where(eq(expenses.id, a.expenseId));
    const [b] = await db.insert(bills).values({ expenseId: a.expenseId, kind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}`, amountPaise: 50_000, fulfilledOn: "2026-12-15", paperlessId: Math.floor(Math.random() * 1e9), confirmedFields: [...BILL_FIELDS] }).returning();
    const { id } = await named(mickey, a.billId, b!.id);
    ok(await books.execute(mickey, send(id) as never));
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "written_off", refunds: {}, bills: { [a.billId]: { choice: "keep" }, [b!.id]: { choice: "leave" } } }));
    const bRef = (await read(mickey, id))!.rows.find((r) => r.billId === b!.id)!.ref;
    expect(await takeBack(mickey, id)).toEqual({
      pre: [...back, `${bRef} comes off this claim.`, `${bRef} is cancelled.`, `₹500.00 of ${a.ref} won't be claimed: its payment is closed.`, AGAIN],
      done: [...wentBack, `${bRef} came off this claim.`, `${bRef} was cancelled.`, `₹500.00 of ${a.ref} won't be claimed: its payment is closed.`, AGAIN],
    });
    expect((await read(mickey, id))!.rows.filter((r) => r.on).map((r) => r.billId)).toEqual([a.billId]);
  });
});

describe("Money received", () => {
  it("14, preview = result, paid short: the shortfall before Go ahead, the bills marked, can't be changed; the finished claim says it", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey, 1_242_250), await billed(mickey, 1_242_250)];
    const { id } = await named(mickey, a.billId, b.billId);
    ok(await books.execute(mickey, send(id) as never));
    const pre = await act2(mickey, id, money(id, 2_400_000), null);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual([
      "₹845.00 less than the ₹24,845.00 claim. Dues does not keep track of the ₹845.00.",
      "Its 2 bills are marked Money received.",
      "This can't be changed in Dues afterwards.",
    ]);
    expect(await statusOf(mickey, id)).toBe("submitted");
    const done = await act2(mickey, id, money(id, 2_400_000), null, pre.fingerprint);
    expect(said(done)).toEqual([
      "₹845.00 less than the ₹24,845.00 claim. Dues does not keep track of the ₹845.00.",
      "Its 2 bills were marked Money received.",
      "This can't be changed in Dues afterwards.",
    ]);
    expect((await read(mickey, id))!).toMatchObject({ status: "done", received: { on: "23 Dec", amount: ps(2_400_000) } });
  });

  it("the whole claim says nothing extra; more than the total says so plainly and still runs (warn, never block)", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey, 1_000_000);
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    const whole = await act2(mickey, id, money(id, 1_000_000), null);
    expect(said(whole)).toEqual(["Its bill is marked Money received.", "This can't be changed in Dues afterwards."]);
    const more = await act2(mickey, id, money(id, 1_015_500), null);
    if (!more.ok || more.state !== "preview") throw new Error("expected a preview");
    expect((said(more) as string[])[0]).toBe("₹155.00 more than the ₹10,000.00 claim.");
    expect(await act2(mickey, id, money(id, 1_015_500), null, more.fingerprint)).toMatchObject({ ok: true, state: "done" });
    expect(await statusOf(mickey, id)).toBe("reimbursed");
  });

  it("nothing or zero received, a later day, or a claim not sent: refused, nothing changes", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id } = await named(mickey, a.billId);
    expect(await run2(mickey, id, money(id, 90_000))).toEqual({ ok: false });
    ok(await books.execute(mickey, send(id) as never));
    expect(await run2(mickey, id, money(id, 0))).toEqual({ ok: false });
    expect(await run2(mickey, id, { type: "MarkReimbursed", claimId: id, reimbursedOn: TODAY })).toEqual({ ok: false });
    expect(await run2(mickey, id, money(id, 90_000, "2026-12-24"))).toEqual({ ok: false, said: "Choose today or an earlier day." });
    expect(await statusOf(mickey, id)).toBe("submitted");
  });

  it("a day before the claim was sent is refused in plain words, naming the sent day; nothing changes", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id, "2026-12-20") as never));
    expect(await run2(mickey, id, money(id, 90_000, "2026-12-19"))).toEqual({ ok: false, said: "It was sent 20 Dec. Choose that day or a later one." });
    expect(await statusOf(mickey, id)).toBe("submitted");
    expect(await run2(mickey, id, money(id, 90_000, "2026-12-20"))).toMatchObject({ ok: true, state: "done" });
  });

  it("This can't be changed in Dues afterwards comes last, after every line of the preview", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    // the books list one more change than the bills marked (as any later engine change would)
    const more = { ...books, previewAll: async (...x: Parameters<typeof books.previewAll>) => {
      const p = await books.previewAll(...x);
      return p.ok ? { ...p, each: p.each.map((r) => ({ ...r, events: [...r.events, { type: "ExpenseClosed" as const, expenseId: a.expenseId, reason: "written_off" as const }] })) } : p;
    } } as typeof books;
    const pre = await claimAct(more, mickey, id, money(id, 80_000), undefined, undefined, { today: TODAY });
    expect(said(pre)).toEqual(["₹100.00 less than the ₹900.00 claim. Dues does not keep track of the ₹100.00.", "Its bill is marked Money received.", `${a.ref} is closed.`, "This can't be changed in Dues afterwards."]);
  });

  it("retry-safe: a double press with one key marks it once", async () => {
    const mickey = await person("Mickey");
    const a = await billed(mickey);
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    const pre = await act2(mickey, id, money(id, 90_000), null);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    const key = randomUUID();
    const [one, two] = await Promise.all([act2(mickey, id, money(id, 90_000), null, pre.fingerprint, key), act2(mickey, id, money(id, 90_000), null, pre.fingerprint, key)]);
    expect(one).toMatchObject({ ok: true, state: "done" });
    expect(two).toEqual(one);
    expect(await statusOf(mickey, id)).toBe("reimbursed");
  });
});

describe("part 2, own only (an admin's too)", () => {
  it("Yes, I sent it, Take back and Money received on another's claim are refused; another's sent claim is not found", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const a = await billed(mickey);
    const { id, made } = await named(mickey, a.billId);
    const mine = await billed(minnie);
    const my = await named(minnie, mine.billId);
    expect(await run2(minnie, id, send(id), made)).toEqual({ ok: false });
    expect(await run2(minnie, my.id, send(id), made)).toEqual({ ok: false });
    ok(await books.execute(mickey, send(id) as never));
    expect(await read(minnie, id)).toBeNull();
    expect(await run2(minnie, id, { type: "RecallClaim", claimId: id })).toEqual({ ok: false });
    expect(await run2(minnie, my.id, { type: "RecallClaim", claimId: id })).toEqual({ ok: false });
    expect(await run2(minnie, id, money(id, 90_000))).toEqual({ ok: false });
    expect(await statusOf(mickey, id)).toBe("submitted");
  });

  it("the false record: an admin opening another's claim at its own address gets not-found, and Dues records no look", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const a = await billed(mickey);
    const { id } = await named(mickey, a.billId);
    ok(await books.execute(mickey, send(id) as never));
    const looks = async () => (await db.select().from(auditLog).where(and(eq(auditLog.actorId, minnie.claimantId), eq(auditLog.event, "Read")))).length;
    expect(await read(minnie, id)).toBeNull();
    expect(await ownClaim(books, minnie, id)).toBeNull();
    expect(await looks()).toBe(0);
  });
});

describe("r2 item 3: a bill reopened and raised in one step waits for its new amount, never its old one again", () => {
  it("the claim's page sees the whole step, as Home does", () => {
    const refs: HW.Refs = { bill: (b) => (b === "n-9" ? "B-77" : null), expense: (e) => (e === "e-2" ? "E-40" : null), purpose: () => null, billAmount: () => ps(40_000) };
    const events = [
      { type: "ExpectedBillReopened", billId: "n-9", expenseId: "e-2" },
      { type: "ExpectedBillIncreased", billId: "n-9", expenseId: "e-2", amount: ps(60_000) },
    ] as const;
    const command = { type: "RemoveBill", billId: "b-1" } as const;
    const lines = wordOn({ funds: new Map(), name: null, count: 1, total: null, lines: new Map() })([command], [{ events }], refs, "now", null).map(HW.plain);
    expect(lines.join(" ")).not.toContain("₹400.00 again");
    expect(lines).toEqual(changesBeyond(command, events, refs, "now").map(HW.plain));
  });
});

// SPEC file names 29 Dec §7: the sheet's one action, one keyed command. Own only, the digest the page read, one clash rule, all or none.
describe("File names", () => {
  const rename = (actor: Actor, id: string, names: unknown, digest: string, key = randomUUID()) => renameFiles(books, actor, id, { names, digest, key });
  const stored = async (billId: string) => (await db.select({ n: bills.fileName }).from(bills).where(eq(bills.id, billId)))[0]!.n;

  it("the read gives the sheet the claim's name, the pattern and each line; saving says each name and the file numbered because of it", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey, 90_000, "Solder"), await billed(mickey, 40_000, "Rivets")];
    const id = await draft(mickey, a.billId, b.billId);
    const v = (await read(mickey, id))!;
    expect(v.names).toMatchObject({ claimName: "2026/December1", pattern: "{purpose} - {what} {kind}", lines: [{ billId: a.billId, what: "Solder", fileName: null }, { billId: b.billId, what: "Rivets", fileName: null }] });
    const r = await rename(mickey, id, [{ billId: a.billId, name: "Rivets Invoice" }], v.linesDigest!);
    expect(r).toEqual({ ok: true, lines: [W.NAMES.named(a.billRef, "Rivets Invoice"), W.NAMES.named(b.billRef, "Rivets Invoice 1")] });
    expect(await stored(a.billId)).toBe("Rivets Invoice");
    // made safe: said with what was typed; the usual name again: null stored
    const v2 = (await read(mickey, id))!;
    expect(await rename(mickey, id, [{ billId: a.billId, name: "Solder: flux" }], v2.linesDigest!)).toEqual({
      ok: true,
      lines: [W.NAMES.namedSafe(a.billRef, "Solder flux", "Solder: flux"), W.NAMES.named(b.billRef, "Rivets Invoice")],
    });
    const v3 = (await read(mickey, id))!;
    expect(await rename(mickey, id, [{ billId: a.billId, name: null }], v3.linesDigest!)).toEqual({ ok: true, lines: [W.NAMES.usualAgain(a.billRef, "Solder Invoice")] });
    expect(await stored(a.billId)).toBeNull();
  });

  it("a clash saves nothing and names every line; a stale digest saves nothing", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey, 90_000, "Solder"), await billed(mickey, 40_000, "Rivets")];
    const id = await draft(mickey, a.billId, b.billId);
    const { linesDigest } = (await read(mickey, id))!;
    expect(await rename(mickey, id, [{ billId: a.billId, name: "Club Kit" }, { billId: b.billId, name: "club kit" }], linesDigest!)).toEqual({ ok: false, said: W.NAMES.clash([a.billRef, b.billRef], "Club Kit"), billIds: [a.billId, b.billId] });
    expect(await rename(mickey, id, [{ billId: a.billId, name: "mail" }], linesDigest!)).toEqual({ ok: false, said: W.NAMES.reserved(a.billRef, "mail"), billIds: [a.billId] });
    expect(await rename(mickey, id, [{ billId: a.billId, name: "Club Kit" }], "0".repeat(64))).toEqual({ ok: false, said: W.NAMES.changed });
    expect(await stored(a.billId)).toBeNull();
  });

  it("two tabs never store a clash; a lost answer retried with its key saves once and answers as the first time, the file numbered included", async () => {
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey, 90_000, "Solder"), await billed(mickey, 40_000, "Rivets")];
    const id = await draft(mickey, a.billId, b.billId);
    const { linesDigest } = (await read(mickey, id))!;
    const key = randomUUID();
    const first = await rename(mickey, id, [{ billId: a.billId, name: "Rivets Invoice" }], linesDigest!, key);
    expect(first).toEqual({ ok: true, lines: [W.NAMES.named(a.billRef, "Rivets Invoice"), W.NAMES.named(b.billRef, "Rivets Invoice 1")] });
    expect(await rename(mickey, id, [{ billId: a.billId, name: "Rivets Invoice" }], linesDigest!, key)).toEqual(first);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityId, a.billId), eq(auditLog.event, "BillFileNamed")))).toHaveLength(1);
    // the other tab read the claim before that save, so its digest is stale too; read again, the clash is refused
    const now = (await read(mickey, id))!.linesDigest!;
    expect(await rename(mickey, id, [{ billId: b.billId, name: "rivets invoice" }], now)).toEqual({ ok: false, said: W.NAMES.clash([a.billRef, b.billRef], "Rivets Invoice"), billIds: [a.billId, b.billId] });
    expect(await stored(b.billId)).toBeNull();
  });

  it("refused after another tab renamed a file: the words say the claim changed, never only its bills; a retry under the same key after the page read again says the same; names already stored say so", async () => {
    const changed = "This claim changed since this page was read. Nothing was saved. Close this and open File names again.";
    const mickey = await person("Mickey");
    const [a, b] = [await billed(mickey, 90_000, "Solder"), await billed(mickey, 40_000, "Rivets")];
    const id = await draft(mickey, a.billId, b.billId);
    const d1 = (await read(mickey, id))!.linesDigest!;
    const key = randomUUID();
    expect((await rename(mickey, id, [{ billId: a.billId, name: "Club Kit" }], d1, key)).ok).toBe(true); // the answer lost
    expect(await rename(mickey, id, [{ billId: b.billId, name: "Wire" }], d1)).toEqual({ ok: false, said: changed });
    const d2 = (await read(mickey, id))!.linesDigest!;
    expect(await rename(mickey, id, [{ billId: a.billId, name: "Club Kit" }], d2, key)).toEqual({ ok: false, said: changed });
    // the same names again, now stored: nothing changes, said by the sheet (no lines)
    expect(await rename(mickey, id, [{ billId: a.billId, name: "Club Kit" }], d2)).toEqual({ ok: true, lines: [] });
  });

  it("r4/r5: a retry whose stored names now clash (a bill with a kept name came on) lists each name the file gets, then the clash words as the next step", async () => {
    const mickey = await person("Mickey");
    const [a, b, kept] = [await billed(mickey, 90_000, "Solder"), await billed(mickey, 40_000, "Rivets"), await billed(mickey, 5_000, "Glue")];
    await db.update(bills).set({ fileName: "Solder flux" }).where(eq(bills.id, kept.billId));
    await db.update(bills).set({ fileName: "Wire" }).where(eq(bills.id, b.billId));
    const id = await draft(mickey, a.billId, b.billId);
    const d1 = (await read(mickey, id))!.linesDigest!;
    const key = randomUUID();
    const names = [{ billId: a.billId, name: "Solder: flux" }, { billId: b.billId, name: null }];
    expect((await rename(mickey, id, names, d1, key)).ok).toBe(true); // the answer lost
    ok(await books.execute(mickey, { type: "AddBill", claimId: id, billId: kept.billId }));
    expect(await rename(mickey, id, names, d1, key)).toEqual({
      ok: true,
      clash: true,
      lines: [
        W.NAMES.namedSafe(a.billRef, "Solder flux", "Solder: flux"),
        W.NAMES.usualAgain(b.billRef, "Rivets Invoice"),
        [`${a.billRef} and ${kept.billRef} would both be named Solder flux. Change one of them under File names. Then make the files.`],
      ],
    });
  });

  it("#132 gap: in that retry, a name typed as only dots is said as the name the file gets, the kind word, with what was typed", async () => {
    const mickey = await person("Mickey");
    const [a, b, kept] = [await billed(mickey, 90_000, "Solder"), await billed(mickey, 40_000, "Rivets"), await billed(mickey, 5_000, "Glue")];
    await db.update(bills).set({ fileName: "Club Kit" }).where(eq(bills.id, kept.billId));
    const id = await draft(mickey, a.billId, b.billId);
    const d1 = (await read(mickey, id))!.linesDigest!;
    const key = randomUUID();
    const names = [{ billId: a.billId, name: "..." }, { billId: b.billId, name: "Club Kit" }];
    expect((await rename(mickey, id, names, d1, key)).ok).toBe(true); // the answer lost
    ok(await books.execute(mickey, { type: "AddBill", claimId: id, billId: kept.billId }));
    const r = await rename(mickey, id, names, d1, key);
    expect(r).toMatchObject({ ok: true, clash: true });
    expect(r.ok && r.lines[0]).toEqual(W.NAMES.namedSafe(a.billRef, "Invoice", "..."));
  });

  it("own only: another's claim, an admin's too, a bill off this claim, a No bill and a malformed list are refused, saving nothing", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const [a, loose] = [await billed(mickey), await billed(mickey, 5_000, "Glue")];
    const id = await draft(mickey, a.billId);
    const { linesDigest } = (await read(mickey, id))!;
    expect(await rename(minnie, id, [{ billId: a.billId, name: "Club Kit" }], linesDigest!)).toEqual({ ok: false });
    expect(await rename(mickey, id, [{ billId: loose.billId, name: "Club Kit" }], linesDigest!)).toEqual({ ok: false });
    for (const bad of [[], [{ billId: a.billId, name: "x".repeat(501) }], [{ billId: a.billId, name: "Kit", extra: 1 }], "Kit"]) expect(await rename(mickey, id, bad, linesDigest!)).toEqual({ ok: false });
    expect(await stored(a.billId)).toBeNull();
  });
});
