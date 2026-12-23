import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as HW from "@/app/_home/words";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants, claims } from "@/src/db/schema";
import { claimAct, prepareClaim, saveDetails } from "./act";
import { readClaimPage } from "./load";

// One claim's page against a real Postgres (claim spec 23 Dec, part 1; the money checklist: own only, same money once,
// preview = result for Take all bills off and the last bill's removal, retry-safe Prepare). Fresh people in every test.
const NOW = new Date("2026-12-23T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const person = async (name: string, admin = false): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: admin ? ["claimant", "admin"] : ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const ps = (paise: number) => ({ paise, currency: "INR" as const });
/** A shop payment of the person's whose one bill has its document: ready to claim. */
const billed = async (actor: Actor, paise = 90_000, whatFor = "Solder wire", payee = "Sample Tools") => {
  const e = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: ps(paise), paidOn: "2026-12-15", payee, whatFor })).events[0];
  if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
  const r = await books.expense(actor, e.expenseId);
  if (!r.ok) throw new Error("expected the payment");
  const bill = r.expense.bills[0]!;
  await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomUUID().slice(0, 8)}`, paperlessId: Math.floor(Math.random() * 1e9), fulfilledOn: "2026-12-15" }).where(eq(bills.id, bill.id));
  return { expenseId: e.expenseId, ref: r.expense.reference, billId: bill.id, billRef: bill.reference };
};
const draft = async (actor: Actor, ...billIds: string[]) => {
  const c = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events.find((x) => x.type === "ClaimCreated");
  if (c?.type !== "ClaimCreated") throw new Error("expected a claim");
  return c.claimId;
};
const profile = { name: "Kim Possible", timeZone: "Asia/Kolkata" };
const read = (actor: Actor, id: string) => readClaimPage(books, actor, id, profile);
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
    expect(said(done)).toEqual([`${a.billRef} went back to Ready to claim.`, "Your next claim from Makerspace had no bills left, so it is gone."]);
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
    for (const c of [{ type: "SubmitClaim", claimId: myClaim, submittedOn: "2026-12-23" }, { type: "CreateClaim", billIds: [other.billId] }, { type: "DeleteExpense", expenseId: other.expenseId }])
      expect(await run(minnie, myClaim, c)).toEqual({ ok: false });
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
