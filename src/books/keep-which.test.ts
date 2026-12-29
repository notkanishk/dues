import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { bills, claims, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor, Job } from "./core";
import { named } from "@/test/people";

// "Same thing" asks "Keep which?" (owner, 12 Dec 2026: W3) through Books' Interface on a real Postgres: KeepWhich and
// UndoKeepWhich (duplicate-guard "Resolving a warning"). Fresh Claimants and amounts in every test; invented shops.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
const unique = () => randomInt(10 ** 9, 2 ** 40);
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop Expense; returns its Expense and its one Bill, waiting for its document. */
const shop = async (actor: Actor, paise: number, paidOn = "2026-11-19", notes?: string) => {
  const [logged, added] = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn, payee: "Gizmo Parts Bazaar", whatFor: "Solder", ...(notes && { notes }) })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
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
/** A Payback: what Mickey paid a colleague back for a purchase they paid for (paybacks "Payback Expense"); returns its one Bill. */
const payback = async (actor: Actor, paise: number) => {
  // The first payee "Dexter" in a database also adds that Person (PersonAdded) before the Expense.
  const { events } = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee: "Dexter", payback: true, whatFor: "Solder" }));
  const [logged, added] = events.filter((e) => e.type !== "PersonAdded");
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected a Payback");
  return { expenseId: logged.expenseId, billId: added.billId };
};
const keep = (kept: { billId: string }, other: { billId: string }) => ({ type: "KeepWhich" as const, billId: other.billId, otherId: kept.billId, keep: kept.billId });
const billRow = async (id: string) => (await db.select().from(bills).where(eq(bills.id, id)))[0]!;
const expenseRow = async (id: string) => (await db.select().from(expenses).where(eq(expenses.id, id)))[0]!;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("KeepWhich", () => {
  it("keeps one Expense: the other closes as its duplicate and its Bill with a document moves to the kept one", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    const result = ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: kept.billId, keep: kept.billId }));
    expect(result.events).toEqual([
      { type: "BillMovedFromDuplicate", billId: other.billId, fromExpenseId: other.expenseId, toExpenseId: kept.expenseId },
      { type: "ExpenseClosedAsDuplicate", expenseId: other.expenseId, keptExpenseId: kept.expenseId, over: rupees(paise), keptPaid: rupees(paise), moved: 1 },
    ]);
    expect(await expenseRow(other.expenseId)).toMatchObject({ closedReason: "duplicate", duplicateOf: kept.expenseId });
    expect(await billRow(other.billId)).toMatchObject({ expenseId: kept.expenseId, movedFrom: other.expenseId, cancelledAt: null });
    expect(await billRow(kept.billId)).toMatchObject({ expenseId: kept.expenseId, cancelledAt: null });
  });

  it("a Bill whose document the kept Expense already has is merged into its Bill and stays; one with no document stays, uncancelled", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const kept = await shop(mickey, paise);
    const document = await withDocument(kept.billId, undefined, `SI-${n}`);
    // The same purchase logged again as an Order: one delivery with the kept Expense's invoice, its number read with a
    // leading zero (a Possible duplicate: the same number would block), and its remainder still expected.
    const placed = await order(mickey, paise + 100);
    const delivered = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: placed.billId, amount: rupees(paise), fulfilledOn: "2026-11-20" })).events.find((e) => e.type === "BillAdded");
    if (delivered?.type !== "BillAdded") throw new Error("expected a Bill");
    await withDocument(delivered.billId, document, `SI-0${n}`);
    const [other, waiting] = [{ expenseId: placed.expenseId, billId: delivered.billId }, { billId: placed.billId }];
    const result = ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: kept.billId, keep: kept.billId }));
    expect(result.events).toEqual([
      { type: "BillMergedAsDuplicate", billId: other.billId, expenseId: other.expenseId, intoBillId: kept.billId },
      { type: "ExpenseClosedAsDuplicate", expenseId: other.expenseId, keptExpenseId: kept.expenseId, over: null, keptPaid: rupees(paise), moved: 0 },
    ]);
    expect(await billRow(other.billId)).toMatchObject({ expenseId: other.expenseId, mergedInto: kept.billId, cancelledAt: null });
    expect(await billRow(waiting.billId)).toMatchObject({ expenseId: other.expenseId, cancelledAt: null, mergedInto: null });
  });

  it("notes are not copied: the kept Expense's read shows the closed duplicate's notes, marked as from it", async () => {
    const mickey = await named("Mickey");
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

  it("a merged copy counts nowhere: another Claimant holding the same invoice as it is no longer asked to link it", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    const document = await withDocument(kept.billId, undefined, `SI-${n}`);
    await withDocument(other.billId, document, `SI-0${n}`);
    await withDocument((await shop(dexter, paise)).billId, undefined, `SI-0${n}`);
    const asked = async () => {
      const read = await books.items(dexter, NOW);
      if (!read.ok) throw new Error("expected items");
      return read.items.filter((i) => i.rule === "link_as_payback");
    };
    expect(await asked()).toHaveLength(1);
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await asked()).toEqual([]);
  });

  it("a Bill left on the closed duplicate (waiting for its document) no longer blocks another Claimant's copy", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = unique();
    const billNo = `ST-${randomInt(10 ** 6, 10 ** 7)}`;
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await db.update(bills).set({ kind: "invoice", billNo }).where(eq(bills.id, other.billId)); // its number read, no document yet
    const theirs = await shop(dexter, paise);
    await withDocument(theirs.billId, undefined, billNo);
    expect(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await billRow(other.billId)).toMatchObject({ expenseId: other.expenseId, cancelledAt: null });
    const read = await books.items(dexter, NOW);
    if (!read.ok) throw new Error("expected items");
    expect(read.items.filter((i) => i.rule === "link_as_payback")).toEqual([]);
    ok(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] }));
  });

  it("a moved Bill on a Draft Claim the kept Expense fits stays on it", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    const claimId = await claimed(mickey, [other.billId], false);
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await billRow(other.billId)).toMatchObject({ expenseId: kept.expenseId, claimId });
  });

  it("refused when a Bill of the Expense to close is on a submitted Claim, saying keeping the other one would work", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    await claimed(mickey, [other.billId]);
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "locked", detail: "claimed", billIds: [other.billId], keepOther: true });
    expect(await expenseRow(other.expenseId)).toMatchObject({ closedReason: null, duplicateOf: null });
  });

  it("refused when the Expense to close has a Refund, and when keeping the other would be refused too, it does not say it would work", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await order(mickey, paise);
    const other = await order(mickey, paise);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: kept.billId, amount: rupees(100) }));
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: other.billId, amount: rupees(100) }));
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition", detail: "money_back" });
  });

  it("refused when a Bill that would stay on the closed Expense (a No bill) is on a Draft Claim", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const logged = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "shop", amount: rupees(paise), paidOn: "2026-11-20", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
    if (logged[0]?.type !== "ExpenseLogged" || logged[1]?.type !== "BillAdded") throw new Error("expected an entry");
    const other = { expenseId: logged[0].expenseId, billId: logged[1].billId };
    await claimed(mickey, [other.billId], false);
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition", detail: "on_draft", billIds: [other.billId], keepOther: true });
  });

  it("refused when the Expense to close is a Payback, saying keeping it instead would work", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const paidBack = await payback(mickey, paise);
    await withDocument(paidBack.billId, undefined, `ST-00${n}`);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId, undefined, `ST-${n}`);
    expect(await books.execute(mickey, keep(other, paidBack))).toEqual({ ok: false, reason: "invalid_transition", detail: "payback", keepOther: true });
    expect(await expenseRow(paidBack.expenseId)).toMatchObject({ closedReason: null, duplicateOf: null });
  });

  it("refused when the Expense to close holds a Bill a colleague's copy is merged into (a Payback link), moved there since", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const paidBack = await payback(mickey, paise);
    await withDocument(paidBack.billId, undefined, `ST-${n}`);
    await withDocument((await shop(dexter, paise)).billId, undefined, `ST-${n}`);
    const theirs = (await db.select({ id: bills.id }).from(bills).innerJoin(expenses, eq(bills.expenseId, expenses.id)).where(eq(expenses.claimantId, dexter.claimantId)))[0]!.id;
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: paidBack.billId }));
    ok(await books.execute(dexter, { type: "AnswerPaybackLink", billId: theirs, answer: "yes" }));
    const holder = await shop(mickey, paise, "2026-11-19");
    ok(await books.execute(mickey, { type: "MoveBill", billId: paidBack.billId, toExpenseId: holder.expenseId }));
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId, undefined, `ST-00${n}`);
    expect(await books.execute(mickey, keep(other, { billId: paidBack.billId }))).toEqual({ ok: false, reason: "invalid_transition", detail: "payback", keepOther: true });
  });

  it("only on an open Possible duplicate: refused for a pair answered \"Different\", and for two unrelated Bills", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    ok(await books.execute(mickey, { type: "ResolveDuplicate", billId: other.billId, otherId: kept.billId, as: "different" }));
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition" });
    const unrelated = await shop(mickey, unique());
    expect(await books.execute(mickey, keep(kept, unrelated))).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await expenseRow(unrelated.expenseId)).toMatchObject({ closedReason: null, duplicateOf: null });
  });

  it("refused when the Expense to close is itself kept by an earlier Same thing: that one's Undo still restores exactly", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const [a, b, c] = [await shop(mickey, paise), await shop(mickey, paise, "2026-11-20"), await shop(mickey, paise, "2026-11-21")];
    await withDocument(b.billId);
    const before = { expense: await expenseRow(b.expenseId), bill: await billRow(b.billId) };
    ok(await books.execute(mickey, keep(a, b)));
    expect(await books.execute(mickey, keep(c, a))).toEqual({ ok: false, reason: "invalid_transition", detail: "kept", keepOther: true });
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: b.expenseId }));
    expect({ expense: await expenseRow(b.expenseId), bill: await billRow(b.billId) }).toEqual(before);
  });

  it("refused when the Expense to close kept one whose Bills all stayed behind (no Bill moved)", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const [a, b, c] = [await shop(mickey, paise), await shop(mickey, paise, "2026-11-20"), await shop(mickey, paise, "2026-11-21")];
    ok(await books.execute(mickey, keep(a, b)));
    expect(await books.execute(mickey, keep(c, a))).toEqual({ ok: false, reason: "invalid_transition", detail: "kept", keepOther: true });
  });

  it("a kept Expense whose Bills now show more than its Payment files neither Bill until the amounts are put right", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    await withDocument(kept.billId);
    const other = await shop(mickey, paise, "2026-11-20");
    await db.update(bills).set({ kind: "informal", billNo: null, paperlessId: randomInt(10 ** 6, 10 ** 9) }).where(eq(bills.id, other.billId));
    ok(await books.execute(mickey, keep(kept, other)));
    const home = await books.home(mickey);
    if (!home.ok) throw new Error("expected Home");
    const over = { reason: "bills_exceed_payment", amount: rupees(paise) };
    expect(home.readyToFile).toEqual([expect.objectContaining({ billIds: [], canFile: false, bills: [expect.objectContaining({ billId: kept.billId, block: over }), expect.objectContaining({ billId: other.billId, block: over })] })]);
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [kept.billId] })).toEqual({ ok: false, reason: "invalid_transition", detail: "bills_exceed_payment" });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: kept.expenseId, amount: rupees(2 * paise) }));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [kept.billId, other.billId] }));
  });

  it("a moved Bill left on its Draft Claim is not sent while the kept Expense, already claimed, shows more than its Payment", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    await withDocument(kept.billId);
    await claimed(mickey, [kept.billId]); // ₹X sent
    const other = await shop(mickey, paise, "2026-11-20");
    await db.update(bills).set({ kind: "informal", billNo: null, paperlessId: randomInt(10 ** 6, 10 ** 9) }).where(eq(bills.id, other.billId));
    const draft = await claimed(mickey, [other.billId], false);
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await billRow(other.billId)).toMatchObject({ expenseId: kept.expenseId, claimId: draft });
    expect(await books.execute(mickey, { type: "SubmitClaim", claimId: draft, submittedOn: "2026-11-26" })).toEqual({ ok: false, reason: "invalid_transition", detail: "bills_exceed_payment" });
    expect((await db.select().from(claims).where(eq(claims.id, draft)))[0]).toMatchObject({ status: "draft" });
  });

  it("a Draft Claim holding both Bills of an over-covered kept Expense is not sent", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    await withDocument(kept.billId);
    const other = await shop(mickey, paise, "2026-11-20");
    await db.update(bills).set({ kind: "informal", billNo: null, paperlessId: randomInt(10 ** 6, 10 ** 9) }).where(eq(bills.id, other.billId));
    const draft = await claimed(mickey, [kept.billId, other.billId], false);
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await books.execute(mickey, { type: "SubmitClaim", claimId: draft, submittedOn: "2026-11-26" })).toEqual({ ok: false, reason: "invalid_transition", detail: "bills_exceed_payment" });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: kept.expenseId, amount: rupees(2 * paise) }));
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId: draft, submittedOn: "2026-11-26" }));
  });

  it("one Claimant's pair only: an admin naming two Claimants' Bills is refused (across Claimants it is a Payback)", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const paise = unique();
    const [kept, other] = [await shop(mickey, paise), await shop(dexter, paise)];
    expect(await books.execute(mickey, keep(kept, other))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(admin, keep(kept, other))).toEqual({ ok: false, reason: "invalid_transition" });
    // An admin answers for one Claimant's own pair as the Claimant would (the Authorization property cannot reach it).
    const second = await shop(mickey, paise, "2026-11-20");
    ok(await books.execute(admin, keep(kept, second)));
    expect(await expenseRow(second.expenseId)).toMatchObject({ closedReason: "duplicate", duplicateOf: kept.expenseId });
  });

  it("ends the Possible duplicate; preview lists the same changes as the result", async () => {
    const mickey = await named("Mickey");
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
    const mickey = await named("Mickey");
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const kept = await shop(mickey, paise);
    const document = await withDocument(kept.billId, undefined, `SI-${n}`);
    const placed = await order(mickey, 3 * paise);
    const split = async (amount: number) => {
      const added = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: placed.billId, amount: rupees(amount), fulfilledOn: "2026-11-20" })).events.find((e) => e.type === "BillAdded");
      if (added?.type !== "BillAdded") throw new Error("expected a Bill");
      return added.billId;
    };
    const [merged, moved] = [await split(paise), await split(paise)];
    await withDocument(merged, document, `SI-0${n}`);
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

  /** Mickey's Expense kept, and another whose Bill has the kept Bill's document (its number read with a leading zero): merged. */
  const mergedPair = async (mickey: Actor, kept: { expenseId: string; billId: string }, n = randomInt(10 ** 6, 10 ** 7)) => {
    const document = await withDocument(kept.billId, undefined, `ST-${n}`);
    const other = await shop(mickey, (await expenseRow(kept.expenseId)).amountPaise!, "2026-11-20");
    await withDocument(other.billId, document, `ST-0${n}`);
    ok(await books.execute(mickey, keep(kept, other)));
    expect(await billRow(other.billId)).toMatchObject({ mergedInto: kept.billId });
    return other;
  };

  it("refused once the Bill merged into was returned since, or moved off the kept Expense", async () => {
    const mickey = await named("Mickey");
    const returned = await shop(mickey, unique());
    const other = await mergedPair(mickey, returned);
    ok(await books.execute(mickey, { type: "ReturnBill", billId: returned.billId }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });

    const moved = await shop(mickey, unique());
    const second = await mergedPair(mickey, moved);
    ok(await books.execute(mickey, { type: "MoveBill", billId: moved.billId, toExpenseId: (await shop(mickey, unique())).expenseId }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: second.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refused once the Bill merged into has money back on it, or is in a Payback link", async () => {
    const mickey = await named("Mickey");
    const refunded = await shop(mickey, unique());
    const other = await mergedPair(mickey, refunded);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: refunded.billId, amount: rupees(100), reason: "partial" }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });

    const dexter = await named("Dexter");
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const paidBack = await payback(mickey, paise);
    const second = await mergedPair(mickey, paidBack, n);
    await withDocument((await shop(dexter, paise)).billId, undefined, `ST-${n}`);
    const theirs = (await db.select({ id: bills.id }).from(bills).innerJoin(expenses, eq(bills.expenseId, expenses.id)).where(eq(expenses.claimantId, dexter.claimantId)))[0]!.id;
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: paidBack.billId }));
    ok(await books.execute(dexter, { type: "AnswerPaybackLink", billId: theirs, answer: "yes" }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: second.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refused once the Bill it merged into is on a submitted Claim (recall it first)", async () => {
    const mickey = await named("Mickey");
    const kept = await shop(mickey, unique());
    const other = await mergedPair(mickey, kept);
    const claimId = await claimed(mickey, [kept.billId]);
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "locked" });
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId }));
  });

  it("refused once a moved Bill moved on to another Expense, which no longer marks it as moved from the duplicate", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    ok(await books.execute(mickey, keep(kept, other)));
    const third = await shop(mickey, unique());
    ok(await books.execute(mickey, { type: "MoveBill", billId: other.billId, toExpenseId: third.expenseId }));
    // Moved on, it is the third Expense's like any Bill: nothing there is kept by a Same thing.
    expect(await billRow(other.billId)).toMatchObject({ expenseId: third.expenseId, movedFrom: null });
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refused once the kept Expense's Payment was corrected since: reopened, the duplicate would count that purchase again", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    ok(await books.execute(mickey, keep(kept, other)));
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: kept.expenseId, amount: rupees(2 * paise) }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    // Put back as it was at the close, it undoes again.
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: kept.expenseId, amount: rupees(paise) }));
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId }));
  });

  it("refused while another Expense closed as a duplicate has its copy merged into a Bill this one moved", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    const document = await withDocument(other.billId, undefined, `ST-${n}`);
    ok(await books.execute(mickey, keep(kept, other)));
    const third = await shop(mickey, paise, "2026-11-21");
    await withDocument(third.billId, document, `ST-0${n}`);
    ok(await books.execute(mickey, keep(kept, third)));
    expect(await billRow(third.billId)).toMatchObject({ mergedInto: other.billId });
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: third.expenseId }));
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId }));
  });

  it("refused once a moved Bill is in a Payback link", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = unique();
    const n = randomInt(10 ** 6, 10 ** 7);
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId, undefined, `ST-${n}`);
    ok(await books.execute(mickey, keep(kept, other)));
    await withDocument((await shop(dexter, paise)).billId, undefined, `ST-${n}`);
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: kept.expenseId }));
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: other.billId }));
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, { type: "WithdrawPaybackOffer", billId: other.billId }));
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId }));
  });

  it("a moved Bill moved on by closing the kept Expense (Move it) is no longer marked as moved from the duplicate", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    const kept = await shop(mickey, paise);
    const other = await shop(mickey, paise, "2026-11-20");
    await withDocument(other.billId);
    ok(await books.execute(mickey, keep(kept, other)));
    const third = await shop(mickey, unique());
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: kept.expenseId, reason: "written_off", refunds: {}, bills: { [other.billId]: { choice: "move", toExpenseId: third.expenseId } } }));
    expect(await billRow(other.billId)).toMatchObject({ expenseId: third.expenseId, movedFrom: null });
    expect(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
  });
});
