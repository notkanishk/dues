import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { bills, claims, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor, Job } from "./core";

// "Same thing" asks "Keep which?" (owner, 12 Dec 2026: W3) through Books' Interface on a real Postgres: KeepWhich and
// UndoKeepWhich (duplicate-guard "Resolving a warning"). Fresh Claimants and amounts in every test; invented shops.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
const unique = () => randomInt(10 ** 9, 2 ** 40);
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop payment; returns its Expense and its one Bill, waiting for its document. */
const shop = async (actor: Actor, paise: number, paidOn = "2026-11-19", notes?: string) => {
  const [logged, added] = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn, payee: "Gizmo Parts Bazaar", whatFor: "Solder", ...(notes && { notes }) })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected a payment");
  return { expenseId: logged.expenseId, billId: added.billId };
};
/** An online Order, its Bill expected. */
const order = async (actor: Actor, paise: number) => {
  const [logged, added] = ok(await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Order");
  return { expenseId: logged.expenseId, billId: added.billId };
};
/** Its Bill given a document (no command attaches one yet: Phase 2), as an Invoice with this number. */
const withDocument = async (billId: string, paperlessId = randomInt(10 ** 6, 10 ** 9), billNo = `SI-${randomInt(10 ** 6)}`) => {
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId }).where(eq(bills.id, billId));
  return paperlessId;
};
/** A Draft Claim of these ready Bills, named as its package build names it; submitted on 25 Nov unless asked not to. */
const claimed = async (actor: Actor, billIds: string[], submit = true) => {
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
  await db.update(claims).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
  if (submit) ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
  return created.claimId;
};
const keep = (kept: { billId: string }, other: { billId: string }) => ({ type: "KeepWhich" as const, billId: other.billId, otherId: kept.billId, keep: kept.billId });
const billRow = async (id: string) => (await db.select().from(bills).where(eq(bills.id, id)))[0]!;
const expenseRow = async (id: string) => (await db.select().from(expenses).where(eq(expenses.id, id)))[0]!;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("KeepWhich", () => {
  it("keeps one payment: the other closes as its duplicate and its Bill with a document moves to the kept one", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    const result = ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: kept.billId, keep: kept.billId }));
    expect(result.events).toEqual([
      { type: "BillMovedFromDuplicate", billId: other.billId, fromExpenseId: other.expenseId, toExpenseId: kept.expenseId },
      { type: "ExpenseClosedAsDuplicate", expenseId: other.expenseId, keptExpenseId: kept.expenseId, over: rupees(paise) },
    ]);
    expect(await expenseRow(other.expenseId)).toMatchObject({ closedReason: "duplicate", duplicateOf: kept.expenseId });
    expect(await billRow(other.billId)).toMatchObject({ expenseId: kept.expenseId, movedFrom: other.expenseId, cancelledAt: null });
    expect(await billRow(kept.billId)).toMatchObject({ expenseId: kept.expenseId, cancelledAt: null });
  });

  it("a Bill whose document the kept payment already has is merged into its Bill and stays; one with no document stays, uncancelled", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const document = await withDocument(kept.billId);
    // The same purchase logged again as an Order: one delivery with the kept payment's invoice, and its remainder still expected.
    const placed = await order(mickey, paise + 100);
    const delivered = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: placed.billId, amount: rupees(paise), fulfilledOn: "2026-11-20" })).events.find((e) => e.type === "BillAdded");
    if (delivered?.type !== "BillAdded") throw new Error("expected a Bill");
    await withDocument(delivered.billId, document);
    const [other, waiting] = [{ expenseId: placed.expenseId, billId: delivered.billId }, { billId: placed.billId }];
    const result = ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: kept.billId, keep: kept.billId }));
    expect(result.events).toEqual([
      { type: "BillMergedAsDuplicate", billId: other.billId, expenseId: other.expenseId, intoBillId: kept.billId },
      { type: "ExpenseClosedAsDuplicate", expenseId: other.expenseId, keptExpenseId: kept.expenseId, over: null },
    ]);
    expect(await billRow(other.billId)).toMatchObject({ expenseId: other.expenseId, mergedInto: kept.billId, cancelledAt: null });
    expect(await billRow(waiting.billId)).toMatchObject({ expenseId: other.expenseId, cancelledAt: null, mergedInto: null });
  });

  it("notes are not copied: the kept payment's read shows the closed duplicate's notes, marked as from it", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise, "2026-11-19", "Paid at the counter");
    const other = await shop(mickey, paise, "2026-11-20", "Courage's soldering station");
    ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: kept.billId, keep: kept.billId }));
    const read = await books.expense(mickey, kept.expenseId);
    if (!read.ok) throw new Error("expected the Expense");
    expect(read.expense.notes).toBe("Paid at the counter");
    expect(read.expense.duplicateNotes).toEqual([{ expenseId: other.expenseId, reference: (await expenseRow(other.expenseId)).reference, notes: "Courage's soldering station" }]);
    expect((await expenseRow(kept.expenseId)).notes).toBe("Paid at the counter");
  });

  it("a merged copy counts nowhere: another Claimant holding the same invoice is told of it once", async () => {
    const [mickey, dexter] = [claimant(), claimant()];
    const paise = unique();
    const billNo = `SI-${randomInt(10 ** 6, 10 ** 7)}`;
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    const document = await withDocument(kept.billId, undefined, billNo);
    await withDocument(other.billId, document, billNo);
    await withDocument((await shop(dexter, paise)).billId, undefined, billNo);
    ok(await books.execute(mickey, keep(kept, other)));
    const read = await books.items(dexter, NOW);
    if (!read.ok) throw new Error("expected items");
    expect(read.items.filter((i) => i.rule === "link_as_payback")).toHaveLength(1);
  });

  it("a moved Bill on a Draft Claim the kept payment fits stays on it", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    const claimId = await claimed(mickey, [other.billId], false);
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await billRow(other.billId)).toMatchObject({ expenseId: kept.expenseId, claimId });
  });

  it("refused when a Bill of the payment to close is on a submitted Claim, saying keeping the other one would work", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    await claimed(mickey, [other.billId]);
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "locked", detail: "claimed", billIds: [other.billId], keepOther: true });
    expect(await expenseRow(other.expenseId)).toMatchObject({ closedReason: null, duplicateOf: null });
  });

  it("refused when the payment to close has a Refund, and when keeping the other would be refused too, it does not say it would work", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await order(mickey, paise);
    const other = await order(mickey, paise);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: kept.billId, amount: rupees(100) }));
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: other.billId, amount: rupees(100) }));
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition", detail: "money_back" });
  });

  it("refused when a Bill that would stay on the closed payment (a No bill) is on a Draft Claim", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const logged = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "shop", amount: rupees(paise), paidOn: "2026-11-20", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
    if (logged[0]?.type !== "ExpenseLogged" || logged[1]?.type !== "BillAdded") throw new Error("expected an entry");
    const other = { expenseId: logged[0].expenseId, billId: logged[1].billId };
    await claimed(mickey, [other.billId], false);
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition", detail: "on_draft", billIds: [other.billId], keepOther: true });
  });

  it("one Claimant's pair only: an admin naming two Claimants' Bills is refused (across Claimants it is a Payback)", async () => {
    const [mickey, dexter] = [claimant(), claimant()];
    const admin: Actor = { claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" };
    const paise = unique();
    const [kept, other] = [await shop(mickey, paise), await shop(dexter, paise)];
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(admin, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("ends the Possible duplicate; preview lists the same changes as the result", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    const items = async () => {
      const read = await books.items(mickey, NOW);
      if (!read.ok) throw new Error("expected items");
      return read.items.filter((i) => i.rule === "possible_duplicate");
    };
    expect(await items()).toHaveLength(1);
    const preview = await books.preview(mickey, keep(kept, other));
    const result = ok(await books.execute(mickey, keep(kept, other)));
    expect(preview).toEqual({ ok: true, events: result.events, jobs: [] });
    expect(await items()).toEqual([]);
  });
});

describe("UndoKeepWhich", () => {
  it("restores exactly: reopened, Bills moved back and unmerged, columns cleared", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const document = await withDocument(kept.billId);
    const placed = await order(mickey, 3 * paise);
    const split = async (amount: number) => {
      const added = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: placed.billId, amount: rupees(amount), fulfilledOn: "2026-11-20" })).events.find((e) => e.type === "BillAdded");
      if (added?.type !== "BillAdded") throw new Error("expected a Bill");
      return added.billId;
    };
    const [merged, moved] = [await split(paise), await split(paise)];
    await withDocument(merged, document);
    await withDocument(moved);
    const before = { expense: await expenseRow(placed.expenseId), bills: await Promise.all([merged, moved, placed.billId, kept.billId].map(billRow)) };
    ok(await books.execute(mickey, keep(kept, { billId: merged })));
    expect(await billRow(moved)).toMatchObject({ expenseId: kept.expenseId });
    const undone = ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: placed.expenseId }));
    expect(undone.events).toEqual([
      { type: "BillMoveFromDuplicateUndone", billId: moved, fromExpenseId: kept.expenseId, toExpenseId: placed.expenseId },
      { type: "BillMergeAsDuplicateUndone", billId: merged, expenseId: placed.expenseId, intoBillId: kept.billId },
      { type: "DuplicateReopened", expenseId: placed.expenseId, keptExpenseId: kept.expenseId },
    ]);
    expect({ expense: await expenseRow(placed.expenseId), bills: await Promise.all([merged, moved, placed.billId, kept.billId].map(billRow)) }).toEqual(before);
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: placed.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refused once a moved Bill is on a submitted Claim (recall it first), and once it moved on to another payment", async () => {
    const mickey = claimant();
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    ok(await books.execute(mickey, keep(kept, other)));
    const claimId = await claimed(mickey, [other.billId]);
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "locked" });
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    ok(await books.execute(mickey, { type: "RemoveBill", billId: other.billId }));
    const third = await shop(mickey, unique());
    ok(await books.execute(mickey, { type: "MoveBill", billId: other.billId, toExpenseId: third.expenseId }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
  });
});
