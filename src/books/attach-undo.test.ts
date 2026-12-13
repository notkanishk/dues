import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { bills, claims, documents, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor, Job } from "./core";

// After an auto-attach (bill-matching "Dues says what an auto-attach did"; tasks 3.6a/3.6b): the attention item said once,
// UndoAttach and MoveAttach; "Same payment as E-x?" answered (document-intake); "Add a bill" on an entry (2.8a/2.8b).
// Through Books' Interface on a real Postgres, as Intake logs documents. Fresh Claimants and amounts; invented shops.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
const intake = (actor: Actor): Actor => ({ ...actor, via: "intake" });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const paperlessId = () => randomInt(10 ** 6, 2 ** 31 - 1);
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
const logged = async (actor: Actor, kind: "online" | "shop", paise: number, payee = "Sample Tools", whatFor = "Solder") => {
  const [e, b] = ok(await books.execute(actor, { type: "LogExpense", kind, amount: rupees(paise), paidOn: "2026-11-19", payee, whatFor })).events;
  if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an Expense");
  return { expenseId: e.expenseId, billId: b.billId };
};
/** Intake logs an invoice read from paperless document `id`. */
const invoice = (actor: Actor, id: number, paise: number, extra: { vendor?: string; expenseId?: string; orderRef?: string; billNo?: string } = {}) =>
  books.execute(intake(actor), {
    type: "LogDocument",
    paperlessId: id,
    read: { type: "bill", total: rupees(paise), billDate: "2026-11-21", vendor: extra.vendor ?? "Sample Tools", platform: null, orderRef: extra.orderRef ?? null, expenseId: extra.expenseId ?? null },
    billKind: "invoice",
    billNo: extra.billNo ?? `SI-${randomInt(10 ** 6)}`,
  });
const attachedBill = (result: Result) => {
  const e = ok(result).events.findLast((x) => x.type === "BillAdded" || x.type === "BillDocumentAttached");
  if (!e || !("billId" in e)) throw new Error("expected an attached Bill");
  return e.billId;
};
const itemsOf = async (actor: Actor) => {
  const read = await books.items(actor, NOW);
  if (!read.ok) throw new Error("expected items");
  return read.items;
};
const billRow = async (id: string) => (await db.select().from(bills).where(eq(bills.id, id)))[0];
const documentRow = async (id: number) => (await db.select().from(documents).where(eq(documents.paperlessId, id)))[0];

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Auto-attach message (3.6a)", () => {
  it("a ₹2,100.00 invoice auto-attaches to the Sample Tools Order Solder: one item with ₹2,770.00 still expected, until dismissed", async () => {
    const mickey = claimant();
    const order = await logged(mickey, "online", 487000);
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000));
    const said = (await itemsOf(mickey)).filter((i) => i.rule === "auto_attached");
    expect(said).toEqual([
      expect.objectContaining({ rule: "auto_attached", expenseId: order.expenseId, billId, amount: rupees(210000), shop: "Sample Tools", whatFor: "Solder", stillExpected: rupees(277000) }),
    ]);
    const dismissed = ok(await books.execute(mickey, { type: "DismissAttachNotice", billId }));
    expect(dismissed.events.map((e) => e.type)).toEqual(["AttachNoticeDismissed"]);
    expect((await itemsOf(mickey)).filter((i) => i.rule === "auto_attached")).toEqual([]);
    // Dismissed is not undone: Undo still works from the Bill.
    ok(await books.execute(mickey, { type: "UndoAttach", billId }));
  });

  it("an invoice that names its Expense ID, or raises a Check, is no auto-attach: nothing is said", async () => {
    const mickey = claimant();
    const order = await logged(mickey, "online", 487000);
    ok(await invoice(mickey, paperlessId(), 210000, { expenseId: order.expenseId }));
    expect((await itemsOf(mickey)).filter((i) => i.rule === "auto_attached")).toEqual([]);
  });
});

describe("UndoAttach (3.6b)", () => {
  it("Undo: the split Bill is gone, ₹4,870.00 is expected again, the document is back in paperless's Inbox and stays taken", async () => {
    const mickey = claimant();
    const order = await logged(mickey, "online", 487000);
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000, { orderRef: "ORD-77" }));
    const preview = await books.preview(mickey, { type: "UndoAttach", billId });
    expect(preview).toMatchObject({ ok: true, jobs: [{ name: "paperless.setTags", data: { paperlessId: id, unlinked: true, addTags: ["inbox"] } }] });
    jobs.length = 0;
    const result = ok(await books.execute(mickey, { type: "UndoAttach", billId }));
    expect(result.events).toEqual([
      { type: "DocumentUnlinked", billId, expenseId: order.expenseId, paperlessId: id, released: true },
      { type: "BillWithdrawn", billId, expenseId: order.expenseId, amount: rupees(210000) },
      { type: "ExpectedBillIncreased", billId: order.billId, expenseId: order.expenseId, amount: rupees(487000) },
      { type: "OrderRefCleared", expenseId: order.expenseId, orderRef: "ORD-77" },
    ]);
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { paperlessId: id, unlinked: true, addTags: ["inbox"], removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"] } }]);
    expect(await billRow(billId)).toBeUndefined();
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 487000, cancelledAt: null, paperlessId: null });
    expect((await db.select().from(expenses).where(eq(expenses.id, order.expenseId)))[0]!.orderRef).toBeNull();
    expect(await documentRow(id)).toMatchObject({ billId: null, expenseId: null, autoAttach: null });
    expect((await itemsOf(mickey)).filter((i) => i.rule === "auto_attached")).toEqual([]);
    // Taken still: a repeated webhook changes nothing, and a second Undo is refused.
    expect(ok(await invoice(mickey, id, 210000)).events).toEqual([]);
    expect(await books.execute(mickey, { type: "UndoAttach", billId })).toEqual({ ok: false, reason: "not_found" });
  });

  it("Undo onto a shop's waiting Bill: it waits again with its own amount and nothing of the document", async () => {
    const mickey = claimant();
    const bought = await logged(mickey, "shop", 45000, "Gizmo Parts Bazaar");
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 45000, { vendor: "Gizmo Parts Bazaar" }));
    expect(billId).toBe(bought.billId);
    const before = (await billRow(billId))!;
    expect(before).toMatchObject({ kind: "invoice", paperlessId: id });
    const result = ok(await books.execute(mickey, { type: "UndoAttach", billId }));
    expect(result.events.map((e) => e.type)).toEqual(["DocumentUnlinked", "BillDocumentDetached"]);
    expect(await billRow(billId)).toMatchObject({ kind: null, amountPaise: 45000, billNo: null, billDate: null, fulfilledOn: "2026-11-19", paperlessId: null, vendor: null, remarks: null });
  });

  it("refused once something depends on it: a confirmed field (invalid_transition), a submitted Claim (locked)", async () => {
    const mickey = claimant();
    await logged(mickey, "shop", 45100, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45100, { vendor: "Gizmo Parts Bazaar" }));
    ok(await books.execute(mickey, { type: "ConfirmFields", billId, fields: ["total"] }));
    expect(await books.execute(mickey, { type: "UndoAttach", billId })).toEqual({ ok: false, reason: "invalid_transition" });
    expect((await itemsOf(mickey)).filter((i) => i.rule === "auto_attached")).toEqual([]);

    const minnie = claimant();
    await logged(minnie, "shop", 45200, "Gizmo Parts Bazaar");
    const sent = attachedBill(await invoice(minnie, paperlessId(), 45200, { vendor: "Gizmo Parts Bazaar" }));
    const created = ok(await books.execute(minnie, { type: "CreateClaim", billIds: [sent] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    await db.update(claims).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
    ok(await books.execute(minnie, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    expect(await books.execute(minnie, { type: "UndoAttach", billId: sent })).toEqual({ ok: false, reason: "locked" });
  });

  it("on a Draft Claim: Undo takes it off first, and the empty draft goes, both listed", async () => {
    const mickey = claimant();
    await logged(mickey, "shop", 45300, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45300, { vendor: "Gizmo Parts Bazaar" }));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [billId] }));
    const result = ok(await books.execute(mickey, { type: "UndoAttach", billId }));
    expect(result.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "DocumentUnlinked", "BillDocumentDetached", "DraftClaimRemoved"]);
  });

  it("another Claimant's Bill is not_found", async () => {
    const mickey = claimant();
    await logged(mickey, "shop", 45400, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45400, { vendor: "Gizmo Parts Bazaar" }));
    for (const command of [{ type: "UndoAttach", billId }, { type: "DismissAttachNotice", billId }] as const) expect(await books.execute(claimant(), command)).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("MoveAttach (3.6b)", () => {
  it("Move: the split is undone on the Order, and the invoice attaches to the other Expense as Intake would have", async () => {
    const mickey = claimant();
    const order = await logged(mickey, "online", 487000);
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000));
    jobs.length = 0;
    const result = ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId }));
    expect(result.events).toEqual([
      { type: "DocumentUnlinked", billId, expenseId: order.expenseId, paperlessId: id, released: false },
      { type: "BillWithdrawn", billId, expenseId: order.expenseId, amount: rupees(210000) },
      { type: "ExpectedBillIncreased", billId: order.billId, expenseId: order.expenseId, amount: rupees(487000) },
      expect.objectContaining({ type: "BillDocumentAttached", billId: other.billId, expenseId: other.expenseId, paperlessId: id, amount: rupees(210000) }),
    ]);
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { billId: other.billId, paperlessId: id, addTags: ["reimb:ready"], removeTags: ["inbox"] } }]);
    expect(await documentRow(id)).toMatchObject({ billId: other.billId, autoAttach: null });
    expect((await itemsOf(mickey)).filter((i) => i.rule === "auto_attached")).toEqual([]);
  });

  it("refused into another Claimant's Expense (not_found) or a closed one (invalid_transition)", async () => {
    const mickey = claimant();
    await logged(mickey, "online", 487100);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const dexters = await logged(claimant(), "shop", 210000);
    expect(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: dexters.expenseId })).toEqual({ ok: false, reason: "not_found" });
  });
});

/** Intake logs a payment confirmation with no readable reference; amount null: couldn't read. */
const confirmation = (actor: Actor, id: number, paise: number | null) =>
  books.execute(intake(actor), {
    type: "LogDocument",
    paperlessId: id,
    read: { type: "payment", amount: paise === null ? null : rupees(paise), paidOn: "2026-11-24", payee: "Gizmo Parts Bazaar", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() },
  });
const newExpense = (result: Result) => {
  const e = ok(result).events[0];
  if (e?.type !== "ExpenseLogged") throw new Error("expected a new Expense");
  return e;
};

describe("Same payment as E-x? (document-intake)", () => {
  it("same: the one that couldn't be read closes as a duplicate of the other, its proof moving with it; Undo restores both and asks again", async () => {
    const mickey = claimant();
    const [first, second] = [paperlessId(), paperlessId()];
    const unread = newExpense(await confirmation(mickey, first, null));
    const read = newExpense(await confirmation(mickey, second, 50000));
    expect(read.samePaymentAs).toBe(unread.expenseId);
    const asked = (await itemsOf(mickey)).filter((i) => i.rule === "same_payment");
    expect(asked).toEqual([expect.objectContaining({ expenseId: read.expenseId, otherId: unread.expenseId })]);
    const preview = await books.preview(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "same" });
    const result = ok(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "same" }));
    expect(preview).toMatchObject({ ok: true, events: result.events });
    expect(result.events).toEqual([
      { type: "ProofMovedFromDuplicate", paperlessId: first, fromExpenseId: unread.expenseId, toExpenseId: read.expenseId },
      { type: "ExpenseClosedAsDuplicate", expenseId: unread.expenseId, keptExpenseId: read.expenseId, over: null, keptPaid: rupees(50000), moved: 0 },
    ]);
    expect(await documentRow(first)).toMatchObject({ expenseId: read.expenseId, movedFrom: unread.expenseId });
    expect((await itemsOf(mickey)).filter((i) => i.rule === "same_payment" || (i.rule === "couldnt_read" && i.expenseId === unread.expenseId))).toEqual([]);
    expect(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "same" })).toEqual({ ok: false, reason: "invalid_transition" });

    const undone = ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: unread.expenseId }));
    expect(undone.events).toEqual([
      { type: "ProofMoveFromDuplicateUndone", paperlessId: first, fromExpenseId: read.expenseId, toExpenseId: unread.expenseId },
      { type: "DuplicateReopened", expenseId: unread.expenseId, keptExpenseId: read.expenseId },
    ]);
    expect(await documentRow(first)).toMatchObject({ expenseId: unread.expenseId, movedFrom: null });
    expect((await itemsOf(mickey)).filter((i) => i.rule === "same_payment")).toEqual(asked);
  });

  it("different: the question is cleared and not asked again", async () => {
    const mickey = claimant();
    newExpense(await confirmation(mickey, paperlessId(), null));
    const read = newExpense(await confirmation(mickey, paperlessId(), null));
    const result = ok(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "different" }));
    expect(result.events).toEqual([{ type: "SamePaymentDeclined", expenseId: read.expenseId, otherId: read.samePaymentAs }]);
    expect((await itemsOf(mickey)).filter((i) => i.rule === "same_payment")).toEqual([]);
    expect(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "same" })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await books.execute(claimant(), { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "different" })).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("Add a bill on an entry (AddBillToEntry, 2.8a/2.8b)", () => {
  const entry = async (actor: Actor) => {
    const [e, b] = ok(await books.execute(actor, { type: "LogNoBillEntry", kind: "shop", amount: rupees(60000), paidOn: "2026-11-20", whatFor: "Soldering tips", payee: "Gizmo Parts Bazaar" })).events;
    if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an entry");
    return { expenseId: e.expenseId, billId: b.billId };
  };

  it("an invoice naming the entry goes onto its No bill, which becomes a normal Invoice in review, and leaves paperless's Inbox", async () => {
    const mickey = claimant();
    const { expenseId, billId } = await entry(mickey);
    const id = paperlessId();
    jobs.length = 0;
    const result = ok(await invoice(mickey, id, 61000, { expenseId, vendor: "Gizmo Parts Bazaar", billNo: "GP-118" }));
    expect(result.events).toEqual([
      { type: "BillDocumentAttached", billId, expenseId, kind: "invoice", amount: rupees(61000), billNo: "GP-118", billDate: "2026-11-21", fulfilledOn: "2026-11-20", paperlessId: id, remarks: null, vendor: "Gizmo Parts Bazaar" },
    ]);
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { billId, paperlessId: id, addTags: ["reimb:ready"], removeTags: ["inbox"] } }]);
    const read = await books.expense(mickey, expenseId);
    if (!read.ok) throw new Error("expected the entry");
    expect(read.expense.bills).toEqual([expect.objectContaining({ id: billId, kind: "invoice", amount: rupees(61000), confirmed: false, remarks: null, status: "ready" })]);
    expect((await itemsOf(mickey)).filter((i) => i.rule === "auto_attached")).toEqual([]);
  });

  it("a total that couldn't be read keeps the entry's amount, and the document stays in the Inbox until review", async () => {
    const mickey = claimant();
    const { expenseId, billId } = await entry(mickey);
    jobs.length = 0;
    const result = ok(
      await books.execute(intake(mickey), {
        type: "LogDocument",
        paperlessId: paperlessId(),
        read: { type: "bill", total: null, billDate: "2026-11-21", vendor: null, platform: null, orderRef: null, expenseId },
        billKind: "informal",
      }),
    );
    expect(result.events).toEqual([expect.objectContaining({ type: "BillDocumentAttached", billId, kind: "informal", amount: rupees(60000), remarks: "Informal/raw bill attached" })]);
    expect(jobs).toEqual([]);
  });
});
