import { randomInt, randomUUID } from "node:crypto";
import { and, eq, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims, documents, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, BILL_FIELDS, MAKERSPACE } from "./core";
import { readyFigures } from "./reminders";

// Reminders through Books' Interface against a real Postgres (reminders spec; tasks 5.7, 5.8, 5.8a, 5.8b): items(actor, now)
// and home(actor) read the Actor's own books, in the Claimant's zone. Fresh Claimants in every test; invented shops and amounts.

/** When the commands run: 25 Nov 2026, 12:00 in Kolkata. */
const LOGGED = new Date("2026-11-25T06:30:00.000Z");
const DAY = 86_400_000;
const books = createBooks({ db, now: () => LOGGED, enqueue: async () => {} });
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop Expense of ₹250.00 paid on 25 Nov, its Bill Fulfilled with no document: waiting for its invoice. */
const shop = async (actor: Actor, whatFor: string | null = "Solder") => {
  const [logged, added] = ok(
    await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(25000), paidOn: "2026-11-25", payee: "Gizmo Parts Bazaar", ...(whatFor && { whatFor }) }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
  return { expenseId: logged.expenseId, billId: added.billId };
};
/** A Claimant with a profile row in this zone (identity-access "Claimant time zone"); Books tests' Actors otherwise have none. */
const inZone = async (timeZone: string) => {
  const actor = claimant();
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name: "Dexter", email: "dexter@example.org", timeZone });
  return actor;
};
/**
 * Every item but Possible duplicate: these tests log the same ₹250.00 shop payment for many Claimants, which the duplicate
 * guard rightly warns about across Claimants; its own tests (possible-duplicates.test.ts) give each Claimant an amount of their own.
 */
const itemsOf = async (actor: Actor, now: Date, view?: "everyone") => {
  const read = await books.items(actor, now, view);
  if (!read.ok) throw new Error(`expected items, got ${JSON.stringify(read)}`);
  return read.items.filter((i) => i.rule !== "possible_duplicate");
};

/** Ceilings on the Everyone view's reads (today Home 9, items 16), a few spare, so a new read is noticed rather than slipped in. */
const [HOME_QUERIES, ITEMS_QUERIES] = [12, 21]; // items: +1 for the team's Persons (a payback's payee held by someone else)
/** The Everyone page's one read (one snapshot, then items' and Home's own reads, names and funds), a few spare. */
const EVERYONE_QUERIES = 24;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("items(actor, now)", () => {
  it("raises Invoice waiting 15 days after paid-on and Needs description for a payment with no what for, each with its Reference", async () => {
    const mickey = claimant();
    const { expenseId } = await shop(mickey, null);
    const items = await itemsOf(mickey, new Date(LOGGED.getTime() + 15 * DAY));
    expect(items).toEqual([
      { rule: "invoice_waiting", title: "Invoice waiting", expenseId, days: 15, claimantId: mickey.claimantId, reference: expect.stringMatching(/^E-\d+$/) },
      { rule: "needs_description", title: "1 payment needs a description", expenseIds: [expenseId], claimantId: mickey.claimantId, references: [expect.stringMatching(/^E-\d+$/)] },
    ]);
  });

  it("Goods late carries the expected Bill's Reference, not the Expense's", async () => {
    const mickey = claimant();
    const [, added] = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(80000), paidOn: "2026-11-25", whatFor: "Servo" })).events;
    if (added?.type !== "BillAdded") throw new Error("expected a Bill");
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 8 * DAY))).toMatchObject([{ rule: "goods_late", billId: added.billId, days: 8, reference: expect.stringMatching(/^B-\d+$/) }]);
  });

  it("ages in the Claimant's own zone: 00:30 on 10 Dec in Kolkata is 15 days after paid-on, but 14 in UTC", async () => {
    const [kolkata, utc] = [await inZone("Asia/Kolkata"), await inZone("UTC")];
    await shop(kolkata);
    await shop(utc);
    const now = new Date("2026-12-09T19:00:00.000Z");
    expect(await itemsOf(kolkata, now)).toMatchObject([{ rule: "invoice_waiting", days: 15 }]);
    expect(await itemsOf(utc, now)).toEqual([]);
  });

  it("Refund owed after 10 days from when the Refund was recorded, and gone once it is received", async () => {
    const mickey = claimant();
    const [logged, added] = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(50000), paidOn: "2026-11-25", payee: "Gizmo Parts Bazaar", whatFor: "Servo" })).events;
    if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
    const refund = ok(await books.execute(mickey, { type: "CancelBill", billId: added.billId })).events[1];
    if (refund?.type !== "RefundExpected") throw new Error("expected a Refund");
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 10 * DAY))).toEqual([]);
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 11 * DAY))).toMatchObject([{ rule: "refund_owed", refundId: refund.refundId, days: 11, reference: expect.stringMatching(/^R-\d+$/) }]);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund.refundId, refundedOn: "2026-11-25" }));
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 11 * DAY))).toEqual([]);
  });

  it("Claim unpaid 46 days after submission, from the Claimant's submitted Claims", async () => {
    const mickey = claimant();
    const [, added] = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(12000), paidOn: "2026-11-19", whatFor: "Auto to hardware market" })).events;
    if (added?.type !== "BillAdded") throw new Error("expected an entry");
    const created = ok(await books.execute(mickey, { type: "CreateClaim", billIds: [added.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    await db.update(claims).set({ name: "2026/November-items", nameMonth: "2026-11" }).where(eq(claims.id, created.claimId)); // no command names a draft yet (4.8)
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 45 * DAY))).toEqual([]);
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 46 * DAY))).toEqual([
      { rule: "claim_unpaid", title: "Claim unpaid", claimId: created.claimId, days: 46, claimantId: mickey.claimantId, reference: "2026/November-items" },
    ]);
  });

  it("Draft waiting from when the draft was logged", async () => {
    const mickey = claimant();
    const { expenseId } = await shop(mickey);
    await db.update(expenses).set({ draft: true }).where(eq(expenses.id, expenseId)); // drafts come from Intake (Phase 2)
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 20 * 3_600_000))).toEqual([]);
    expect(await itemsOf(mickey, new Date(LOGGED.getTime() + 25 * 3_600_000))).toMatchObject([{ rule: "draft_waiting", expenseId }]);
  });

  it("shows the viewer's own items; an admin sees others' only on the Everyone view, each in its own Claimant's name (owner M4)", async () => {
    const [mickey, donald] = [claimant(), claimant()];
    const mine = await shop(mickey);
    const theirs = await shop(donald);
    const later = new Date(LOGGED.getTime() + 15 * DAY);
    const ofThese = (items: Awaited<ReturnType<typeof itemsOf>>) => items.filter((i) => "expenseId" in i && typeof i.expenseId === "string" && [mine.expenseId, theirs.expenseId].includes(i.expenseId));
    expect(ofThese(await itemsOf(mickey, later)).map((i) => "expenseId" in i && i.expenseId)).toEqual([mine.expenseId]);
    expect(ofThese(await itemsOf(mickey, later, "everyone")).map((i) => "expenseId" in i && i.expenseId)).toEqual([mine.expenseId]);
    const admin: Actor = { ...mickey, roles: ["claimant", "admin"] };
    expect(ofThese(await itemsOf(admin, later)).map((i) => "expenseId" in i && i.expenseId)).toEqual([mine.expenseId]);
    expect(ofThese(await itemsOf(admin, later, "everyone"))).toMatchObject([
      { expenseId: mine.expenseId, claimantId: mickey.claimantId },
      { expenseId: theirs.expenseId, claimantId: donald.claimantId },
    ]);
    expect(ofThese(await itemsOf({ ...admin, via: "mcp" }, later, "everyone")).map((i) => "expenseId" in i && i.expenseId)).toEqual([mine.expenseId]);
  });

  it("is forbidden without the claimant role", async () => {
    expect(await books.items({ claimantId: randomUUID(), roles: [], via: "session" }, LOGGED)).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("home(actor)", () => {
  it("lists Waiting for invoice, Ready to file with one File per Fund, and Filed awaiting money", async () => {
    const mickey = claimant();
    const waiting = await shop(mickey);
    const ready = await shop(mickey);
    await db.update(bills).set({ kind: "invoice", paperlessId: 7 }).where(eq(bills.id, ready.billId)); // no command attaches a document yet (Phase 2)
    const read = await books.home(mickey);
    expect(read).toEqual({
      ok: true,
      waitingForInvoice: [{ expenseId: waiting.expenseId, amount: rupees(25000), claimantId: mickey.claimantId, reference: expect.stringMatching(/^E-\d+$/) }],
      readyToFile: [
        {
          fundId: MAKERSPACE,
          bills: [{ billId: ready.billId, block: null, amount: rupees(25000), estimated: true, toCheck: true, expenseId: expect.any(String), reference: expect.stringMatching(/^B-\d+$/) }],
          billIds: [ready.billId],
          total: rupees(25000),
          notEstimated: rupees(0),
          estimated: rupees(25000),
          canFile: true,
          draft: null,
          claimantId: mickey.claimantId,
        },
      ],
      filedAwaitingMoney: [],
      toCheck: [{ billId: ready.billId, expenseId: ready.expenseId }],
    });
  });

  it("splits a File's total into estimated (total not yet confirmed) and not estimated, and a draft Claim's the same way (owner FL3)", async () => {
    const mickey = claimant();
    const [checked, unchecked, drafted, cash] = [await shop(mickey), await shop(mickey), await shop(mickey), await shop(mickey)];
    for (const [i, b] of [checked, unchecked, drafted].entries()) await db.update(bills).set({ kind: "invoice", paperlessId: 9_100_000 + i, amountPaise: 10000 * (i + 1) }).where(eq(bills.id, b.billId));
    // A Bill with no document (the Claimant's own amount) is not estimated, and not "confirmed" either.
    await db.update(bills).set({ kind: "no_bill", remarks: "No bill (cash)", amountPaise: 4025 }).where(eq(bills.id, cash.billId));
    // Only the total confirmed: the amount is no longer estimated, though the Bill is not yet confirmed (GLOSSARY Estimated).
    ok(await books.execute(mickey, { type: "ConfirmFields", billId: checked.billId, fields: ["total"] }));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [drafted.billId] }));
    const read = await books.home(mickey);
    if (!read.ok) throw new Error("expected Home");
    // ₹100.00 + ₹40.25 not estimated and ₹200.00 estimated: shown apart and exact, the File's total rounded up; the draft's ₹300.00 estimated.
    expect(read.readyToFile[0]).toMatchObject({
      bills: [{ billId: checked.billId, estimated: false }, { billId: unchecked.billId, estimated: true }, { billId: cash.billId, estimated: false }],
      total: rupees(34100),
      notEstimated: rupees(14025),
      estimated: rupees(20000),
      draft: { total: rupees(30000), notEstimated: rupees(0), estimated: rupees(30000) },
    });
    const view = await books.expense(mickey, checked.expenseId);
    expect(view.ok && view.expense.bills[0]!.confirmed).toBe(false);
  });

  it("names a draft Claim's lines and the Claim as it names ready Bills, so Home can show them (owner FL4)", async () => {
    const mickey = claimant();
    const ready = await shop(mickey);
    await db.update(bills).set({ kind: "invoice", paperlessId: 8 }).where(eq(bills.id, ready.billId));
    const created = await books.execute(mickey, { type: "CreateClaim", billIds: [ready.billId] });
    if (!created.ok) throw new Error("expected a draft Claim");
    const read = await books.home(mickey);
    if (!read.ok) throw new Error("expected Home");
    expect(read.readyToFile[0]).toMatchObject({
      billIds: [],
      canFile: false,
      draft: { billIds: [ready.billId], bills: [{ billId: ready.billId, reference: expect.stringMatching(/^B-\d+$/) }], label: expect.any(String) },
    });
  });

  it("shows the viewer's own lists; an admin sees others' only on the Everyone view (owner M4)", async () => {
    const [mickey, donald] = [claimant(), claimant()];
    const mine = await shop(mickey);
    const theirs = await shop(donald);
    const admin: Actor = { ...mickey, roles: ["claimant", "admin"] };
    const waiting = async (view?: "everyone") => {
      const read = await books.home(admin, view);
      if (!read.ok) throw new Error("expected Home");
      return read.waitingForInvoice.map((w) => w.expenseId).filter((id) => [mine.expenseId, theirs.expenseId].includes(id));
    };
    expect(await waiting()).toEqual([mine.expenseId]);
    expect(await waiting("everyone")).toEqual([mine.expenseId, theirs.expenseId]);
  });

  it("shows each Claimant's copy of one shared file as held by the other, on the Everyone view", async () => {
    const named = async (name: string) => {
      const actor = claimant();
      await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}@example.org`, timeZone: "Asia/Kolkata" });
      return actor;
    };
    const [mickey, donald] = [await named("Mickey"), await named("Donald")];
    const sum = randomUUID().replaceAll("-", "").repeat(2); // one file, both Claimants' Bills in the Makerspace Fund
    const withFile = async (actor: Actor) => {
      const { billId } = await shop(actor);
      const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
      await db.update(bills).set({ kind: "invoice", paperlessId }).where(eq(bills.id, billId));
      await db.insert(documents).values({ paperlessId, claimantId: actor.claimantId, billId, checksum: sum });
      return billId;
    };
    const [mine, theirs] = [await withFile(mickey), await withFile(donald)];
    const read = await books.home({ ...mickey, roles: ["claimant", "admin"] }, "everyone");
    if (!read.ok) throw new Error("expected Home");
    const blockOf = (billId: string) => read.readyToFile.flatMap((f) => f.bills).find((b) => b.billId === billId)?.block;
    // shared, never on_claim: each Claimant's File is asked on its own, so the other's Bill is not "going on with it".
    expect(blockOf(mine)).toEqual({ reason: "blocked_duplicate", blocker: "shared", heldBy: "Donald" });
    expect(blockOf(theirs)).toEqual({ reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
  });

  it("reads the Everyone view in the same number of queries for one Claimant or four", async () => {
    const admin: Actor = { ...claimant(), roles: ["claimant", "admin"] };
    const queries = async (read: () => Promise<unknown>) => {
      const spy = vi.spyOn(pool, "query");
      try {
        await read();
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    // Numbered, so the duplicate guard reads for it (an unnumbered Bill with no file has nothing to match).
    let paperlessId = 9_200_000;
    const readyFor = async () => {
      const ready = await shop(claimant());
      await db.update(bills).set({ kind: "invoice", paperlessId: paperlessId++, billNo: `GPB-${randomUUID().slice(0, 8)}` }).where(eq(bills.id, ready.billId));
    };
    await readyFor();
    const home = await queries(() => books.home(admin, "everyone"));
    const items = await queries(() => books.items(admin, LOGGED, "everyone"));
    for (let i = 0; i < 3; i++) await readyFor();
    expect(await queries(() => books.home(admin, "everyone"))).toBe(home);
    expect(await queries(() => books.items(admin, LOGGED, "everyone"))).toBe(items);
    expect(home).toBeLessThanOrEqual(HOME_QUERIES);
    expect(items).toBeLessThanOrEqual(ITEMS_QUERIES);
  }, 30_000); // four reads of every Claimant's books, in a database the whole suite has filled
});

describe("everyone(actor, now)", () => {
  /** A person with a name, as Everyone lists them (Disney names; an email of their own). */
  const named = async (name: string, roles = ["claimant"]) => {
    const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
    await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${randomUUID()}@example.org` });
    return actor;
  };
  /** A shop payment whose bill has its document, checked: ready to claim. */
  const billed = async (actor: Actor) => {
    const { expenseId, billId } = await shop(actor);
    await db.update(bills).set({ kind: "invoice", billNo: `GPB-${randomUUID().slice(0, 8)}`, paperlessId: randomInt(1e9), fulfilledOn: "2026-11-25", confirmedFields: [...BILL_FIELDS] }).where(eq(bills.id, billId));
    return { expenseId, billId };
  };
  /** A claim of these bills, sent. */
  const sent = async (actor: Actor, billId: string) => {
    const made = ok(await books.execute(actor, { type: "CreateClaim", billIds: [billId] })).events.find((e) => e.type === "ClaimCreated");
    if (made?.type !== "ClaimCreated") throw new Error("expected a claim");
    ok(await books.execute(actor, { type: "NameClaim", claimId: made.claimId }));
    ok(await books.execute(actor, { type: "SubmitClaim", claimId: made.claimId, submittedOn: "2026-11-25" }));
    return made.claimId;
  };
  const read = async (actor: Actor, now = LOGGED) => {
    const r = await books.everyone(actor, now);
    if (!r.ok) throw new Error(`expected everyone, got ${JSON.stringify(r)}`);
    return r;
  };
  const looks = async (...actors: Actor[]) => (await db.select().from(auditLog).where(and(eq(auditLog.event, "Read"), or(...actors.map((a) => eq(auditLog.actorId, a.claimantId)))))).length;

  it("is refused for anyone who is not an admin by session, before a row is read", async () => {
    const goofy = await named("Goofy");
    await shop(goofy);
    expect(await books.everyone(goofy, LOGGED)).toEqual({ ok: false, reason: "forbidden" });
    const byToken: Actor = { ...(await named("Daisy Duck", ["claimant", "admin"])), via: "mcp" };
    expect(await books.everyone(byToken, LOGGED)).toEqual({ ok: false, reason: "forbidden" });
    expect(await books.everyone({ ...goofy, roles: ["admin"] }, LOGGED)).toEqual({ ok: false, reason: "forbidden" });
  });

  it("lists every other person with a payment or a claim, never the admin's own rows, and records no look", async () => {
    const daisy = await named("Daisy Duck", ["claimant", "admin"]);
    const mickey = await named("Mickey Mouse");
    await shop(daisy);
    await shop(mickey);
    const r = await read(daisy, new Date(LOGGED.getTime() + 16 * DAY));
    const ids = r.people.map((p) => p.claimantId);
    expect(ids).toContain(mickey.claimantId);
    expect(ids).not.toContain(daisy.claimantId);
    expect(r.people.flatMap((p) => p.needs).some((i) => i.claimantId === daisy.claimantId)).toBe(false);
    expect(r.people.find((p) => p.claimantId === mickey.claimantId)).toMatchObject({ name: "Mickey Mouse", waiting: [{ payee: "Gizmo Parts Bazaar", whatFor: "Solder", paid: rupees(25000), waits: rupees(25000) }] });
    expect(r.nobody.every((i) => i.claimantId === null)).toBe(true);
    expect(await looks(daisy, mickey)).toBe(0);
  }, 30_000); // reads every person in the shared test DB, which holds the whole suite's rows on CI

  it("gives each person exactly what their own Home reads: items, Waiting, Ready (Home's figures) and Sent", async () => {
    const daisy = await named("Daisy Duck", ["claimant", "admin"]);
    const mickey = await named("Mickey Mouse");
    await shop(mickey, null);
    await billed(mickey);
    const onClaim = await billed(mickey);
    const claimId = await sent(mickey, onClaim.billId);
    const now = new Date(LOGGED.getTime() + 20 * DAY);
    const p = (await read(daisy, now)).people.find((x) => x.claimantId === mickey.claimantId)!;
    const own = await books.home(mickey, "own");
    const items = await books.items(mickey, now, "own");
    if (!own.ok || !items.ok) throw new Error("expected Mickey's own reads");
    expect(p.needs.map(({ pay: _p, billAmount: _b, could: _c, ...i }) => i)).toEqual(items.items);
    expect(p.waiting.map((w) => ({ expenseId: w.expenseId, amount: w.waits, claimantId: mickey.claimantId, reference: w.reference }))).toEqual(own.waitingForInvoice);
    expect(p.ready).toEqual(own.readyToFile.map((f) => ({ fundId: f.fundId, ...readyFigures(f) })));
    expect(p.ready[0]).toMatchObject({ bills: 1, toCheck: 0, answer: 0 });
    const claim = await books.claim(mickey, claimId);
    if (!claim.ok) throw new Error("expected the claim");
    expect(p.sent).toEqual([{ claimId, label: claim.claim.label, fundId: MAKERSPACE, bills: claim.claim.lines.length, total: claim.claim.total, submittedOn: "2026-11-25" }]);
    expect(p.toCheck).toBe(own.toCheck.length);
  }, 30_000);

  it("reads in the same number of queries for one other person or four", async () => {
    const daisy = await named("Daisy Duck", ["claimant", "admin"]);
    const queries = async (run: () => Promise<unknown>) => {
      const spy = vi.spyOn(pool, "query");
      try {
        await run();
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    await billed(await named("Mickey Mouse"));
    const one = await queries(() => books.everyone(daisy, LOGGED));
    for (const n of ["Minnie Mouse", "Goofy", "Pluto"]) await billed(await named(n));
    expect(await queries(() => books.everyone(daisy, LOGGED))).toBe(one);
    expect(one).toBeLessThanOrEqual(EVERYONE_QUERIES);
  }, 60_000);
});
