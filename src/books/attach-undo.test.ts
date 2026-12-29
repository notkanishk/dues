import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { bills, claims, documentProblems, documents, expenses, ledgerLines } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, type BillState, type Command, decide, type ExpenseState, type Job, type Slice } from "./core";
import { notices } from "./reminders";
import { named } from "@/test/people";

// After an auto-attach (bill-matching "Dues says what an auto-attach did"; tasks 3.6a/3.6b): the attention item said once,
// UndoAttach and MoveAttach; "Same payment as E-x?" answered (document-intake); "Add a bill" on an entry (2.8a/2.8b).
// Through Books' Interface on a real Postgres, as Intake logs documents. Fresh Claimants and amounts; invented shops.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const MICKEY: Actor = { claimantId: "00000000-0000-7000-8000-00000000000a", roles: ["claimant"], via: "session" };
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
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
const invoice = (actor: Actor, id: number, paise: number, extra: { vendor?: string; expenseId?: string; orderRef?: string; billNo?: string; checksum?: string } = {}) =>
  books.execute(intake(actor), {
    type: "LogDocument",
    paperlessId: id,
    read: { type: "bill", total: rupees(paise), billDate: "2026-11-21", vendor: extra.vendor ?? "Sample Tools", platform: null, orderRef: extra.orderRef ?? null, expenseId: extra.expenseId ?? null },
    billKind: "invoice",
    billNo: extra.billNo ?? `SI-${randomInt(10 ** 6)}`,
    ...(extra.checksum && { checksum: extra.checksum }),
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

const noticesOf = async (actor: Actor) => {
  const read = await books.notices(actor);
  if (!read.ok) throw new Error("expected notices");
  return read.notices;
};
const revised = (actor: Actor, billId: string, paise: number) => books.execute(intake(actor), { type: "ReviseExtraction", billId, total: rupees(paise) });
/** A draft of these Bills, named as its package build would name it (no command names one). */
const draft = async (actor: Actor, billIds: string[]) => {
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
  await db.update(claims).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
  return created.claimId;
};
/** The document's own invoice-only Expense Undo logged, and its Bill. */
const unmatched = (result: Result) => {
  const events = ok(result).events;
  const e = events.find((x) => x.type === "ExpenseLogged");
  const b = events.find((x) => x.type === "BillAdded");
  if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected the document's own Expense");
  return { expenseId: e.expenseId, billId: b.billId };
};

describe("Invoice added: a Notice (3.6a)", () => {
  it("a ₹2,100.00 invoice auto-attaches to the Sample Tools Order Solder: one Notice with ₹2,770.00 still expected, never an attention item, until acknowledged", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000));
    expect(await noticesOf(mickey)).toEqual([
      expect.objectContaining({ notice: "invoice_added", title: "Invoice added", expenseId: order.expenseId, billId, amount: rupees(210000), vendor: "Sample Tools", whatFor: "Solder", stillExpected: rupees(277000) }),
    ]);
    expect((await itemsOf(mickey)).map((i) => i.title)).not.toContain("Invoice added");
    const acknowledged = ok(await books.execute(mickey, { type: "AcknowledgeNotice", billId }));
    expect(acknowledged.events.map((e) => e.type)).toEqual(["NoticeAcknowledged"]);
    expect(await noticesOf(mickey)).toEqual([]);
    expect(await books.execute(mickey, { type: "AcknowledgeNotice", billId })).toEqual({ ok: false, reason: "invalid_transition" });
    // Acknowledged is not undone: Undo still works from the Bill.
    ok(await books.execute(mickey, { type: "UndoAttach", billId }));
  });

  it("an invoice that names its Expense ID, or raises a Check, is no auto-attach: nothing is said", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    ok(await invoice(mickey, paperlessId(), 210000, { expenseId: order.expenseId }));
    expect(await noticesOf(mickey)).toEqual([]);
  });

  it("said once: submitted on a Claim, it is spent, and a recall does not bring it back", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "shop", 45500, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45500, { vendor: "Gizmo Parts Bazaar" }));
    const claimId = await draft(mickey, [billId]);
    expect(await noticesOf(mickey)).toEqual([expect.objectContaining({ billId })]); // on a draft, Undo still takes it
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(await noticesOf(mickey)).toEqual([]);
  });

  it("said once: refused while the Order's remainder is closed out, it is spent, and reopening it does not bring it back", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    attachedBill(await invoice(mickey, paperlessId(), 210000));
    ok(await books.execute(mickey, { type: "CloseOrder", billId: order.billId, choice: "not_claiming" }));
    ok(await books.execute(mickey, { type: "UndoCloseOrder", billId: order.billId }));
    expect(await noticesOf(mickey)).toEqual([]);
  });
});

describe("UndoAttach (3.6b)", () => {
  it("Undo: the split Bill is gone, ₹4,870.00 is expected again, and the invoice is its own invoice-only Expense, listed", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000, { orderRef: "ORD-77", vendor: "Sample Tools" }));
    const preview = await books.preview(mickey, { type: "UndoAttach", billId });
    jobs.length = 0;
    const result = await books.execute(mickey, { type: "UndoAttach", billId });
    const own = unmatched(result);
    expect(preview).toMatchObject({ ok: true, events: ok(result).events.map((e) => ({ type: e.type })) });
    expect(ok(result).events).toEqual([
      { type: "DocumentUnlinked", billId, expenseId: order.expenseId, paperlessId: id, toExpenseId: own.expenseId, over: null },
      { type: "BillWithdrawn", billId, expenseId: order.expenseId, amount: rupees(210000) },
      { type: "ExpectedBillIncreased", billId: order.billId, expenseId: order.expenseId, amount: rupees(487000) },
      { type: "OrderRefCleared", expenseId: order.expenseId, orderRef: "ORD-77" },
      expect.objectContaining({ type: "ExpenseLogged", expenseId: own.expenseId, claimantId: mickey.claimantId, kind: "shop", amount: rupees(210000), paidOn: "2026-11-21", vendor: "Sample Tools", orderRef: "ORD-77", paymentMethodId: null, source: "document" }),
      expect.objectContaining({ type: "BillAdded", billId: own.billId, expenseId: own.expenseId, kind: "invoice", amount: rupees(210000), fulfilledOn: "2026-11-21", paperlessId: id }),
    ]);
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { billId: own.billId, paperlessId: id, addTags: ["reimb:ready"], removeTags: ["inbox"] } }]);
    expect(await billRow(billId)).toBeUndefined();
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 487000, cancelledAt: null, paperlessId: null });
    expect((await db.select().from(expenses).where(eq(expenses.id, order.expenseId)))[0]!.orderRef).toBeNull();
    expect(await documentRow(id)).toMatchObject({ billId: own.billId, expenseId: null, autoAttach: null });
    expect(await noticesOf(mickey)).toEqual([]);
    // Taken still: a repeated webhook changes nothing, and a second Undo is refused.
    expect(ok(await invoice(mickey, id, 210000)).events).toEqual([]);
    expect(await books.execute(mickey, { type: "UndoAttach", billId })).toEqual({ ok: false, reason: "not_found" });
  });

  it("after a late Reading revised ₹2,100.00 to ₹2,150.00: Undo gives the Order back ₹2,150.00, so ₹4,870.00 is covered and nothing is lost", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    ok(await revised(mickey, billId, 215000));
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 272000 });
    const own = unmatched(await books.execute(mickey, { type: "UndoAttach", billId }));
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 487000 });
    expect(await billRow(own.billId)).toMatchObject({ amountPaise: 215000 });
    const read = await books.expense(mickey, order.expenseId);
    if (!read.ok) throw new Error("expected the Order");
    expect(read.expense.bills.filter((b) => b.status !== "cancelled").map((b) => b.amount)).toEqual([rupees(487000)]);
  });

  it("Undo onto a shop's waiting Bill: it waits again with its own amount and nothing of the document", async () => {
    const mickey = await named("Mickey");
    const bought = await logged(mickey, "shop", 45000, "Gizmo Parts Bazaar");
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 45000, { vendor: "Gizmo Parts Bazaar" }));
    expect(billId).toBe(bought.billId);
    expect(await billRow(billId)).toMatchObject({ kind: "invoice", paperlessId: id });
    const result = await books.execute(mickey, { type: "UndoAttach", billId });
    expect(ok(result).events.map((e) => e.type)).toEqual(["DocumentUnlinked", "BillDocumentDetached", "ExpenseLogged", "BillAdded"]);
    expect(await billRow(billId)).toMatchObject({ kind: null, amountPaise: 45000, billNo: null, billDate: null, fulfilledOn: "2026-11-19", paperlessId: null, vendor: null, remarks: null });
    expect(await documentRow(id)).toMatchObject({ billId: unmatched(result).billId });
  });

  it("refused once something depends on it: a confirmed field (invalid_transition), a submitted Claim (locked)", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "shop", 45100, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45100, { vendor: "Gizmo Parts Bazaar" }));
    ok(await books.execute(mickey, { type: "ConfirmFields", billId, fields: ["total"] }));
    expect(await books.execute(mickey, { type: "UndoAttach", billId })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await noticesOf(mickey)).toEqual([]);

    const minnie = await named("Minnie");
    await logged(minnie, "shop", 45200, "Gizmo Parts Bazaar");
    const sent = attachedBill(await invoice(minnie, paperlessId(), 45200, { vendor: "Gizmo Parts Bazaar" }));
    const claimId = await draft(minnie, [sent]);
    ok(await books.execute(minnie, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    expect(await books.execute(minnie, { type: "UndoAttach", billId: sent })).toEqual({ ok: false, reason: "locked" });
  });

  it("on a Draft Claim: Undo takes it off first, and the empty draft goes, both listed", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "shop", 45300, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45300, { vendor: "Gizmo Parts Bazaar" }));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [billId] }));
    const result = ok(await books.execute(mickey, { type: "UndoAttach", billId }));
    expect(result.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "DocumentUnlinked", "BillDocumentDetached", "ExpenseLogged", "BillAdded", "DraftClaimRemoved"]);
  });

  it("another Claimant's Bill is not_found", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "shop", 45400, "Gizmo Parts Bazaar");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 45400, { vendor: "Gizmo Parts Bazaar" }));
    for (const command of [{ type: "UndoAttach", billId }, { type: "AcknowledgeNotice", billId }] as const) expect(await books.execute(await named(), command)).toEqual({ ok: false, reason: "not_found" });
  });
});

// Through Postgres: the expected Bill an invoice used up is cancelled, and its Undo reopens it.
describe("an invoice that covers the expected Bill too (owner Q5, Q6)", () => {
  it("₹4,000.00 delivered and ₹870.00 expected: a ₹4,870.00 invoice uses the expected Bill up; Undo reopens it and the delivered Bill waits again", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const split = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: order.billId, amount: rupees(400000), fulfilledOn: "2026-11-20" })).events.find((e) => e.type === "BillAdded");
    if (split?.type !== "BillAdded") throw new Error("expected the delivered Bill");
    const id = paperlessId();
    expect(attachedBill(await invoice(mickey, id, 487000))).toBe(split.billId);
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 87000, cancelReason: "used_up" });
    expect(await billRow(split.billId)).toMatchObject({ amountPaise: 487000, paperlessId: id });
    expect(await documentRow(id)).toMatchObject({ autoAttach: expect.objectContaining({ as: "onto", usedUp: [order.billId] }) });
    ok(await books.execute(mickey, { type: "UndoAttach", billId: split.billId }));
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 87000, cancelledAt: null, cancelReason: null });
    expect(await billRow(split.billId)).toMatchObject({ amountPaise: 400000, paperlessId: null, kind: null });
  });
});

describe("MoveAttach (3.6b)", () => {
  it("onto a Bill that does not fit (₹2,100.00 onto a ₹1,500.00 shop's): an extra Bill, its over-coverage reported, and it still files (owner Q6)", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000));
    jobs.length = 0;
    const result = ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId }));
    const extra = attachedBill(result);
    expect(result.events).toEqual([
      { type: "DocumentUnlinked", billId, expenseId: order.expenseId, paperlessId: id, toExpenseId: other.expenseId, over: rupees(210000) },
      { type: "BillWithdrawn", billId, expenseId: order.expenseId, amount: rupees(210000) },
      { type: "ExpectedBillIncreased", billId: order.billId, expenseId: order.expenseId, amount: rupees(487000) },
      expect.objectContaining({ type: "BillAdded", billId: extra, expenseId: other.expenseId, paperlessId: id, amount: rupees(210000), fulfilledOn: "2026-11-21" }),
    ]);
    expect(extra).not.toBe(other.billId);
    expect(await billRow(other.billId)).toMatchObject({ paperlessId: null, amountPaise: 150000 }); // still waiting for its own invoice
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { billId: extra, paperlessId: id, addTags: ["reimb:ready"], removeTags: ["inbox"] } }]);
    expect(await documentRow(id)).toMatchObject({ billId: extra, autoAttach: null });
    expect(await noticesOf(mickey)).toEqual([]);
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [extra] }));
  });

  it("onto a Bill waiting for it that fits as Intake would match it: attached there, and the order number moves with it", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000, { orderRef: "ORD-88" }));
    const other = await logged(mickey, "shop", 210000, "Duckburg Components", "Wire");
    const result = ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId }));
    expect(result.events).toEqual([
      { type: "DocumentUnlinked", billId, expenseId: order.expenseId, paperlessId: id, toExpenseId: other.expenseId, over: null },
      { type: "BillWithdrawn", billId, expenseId: order.expenseId, amount: rupees(210000) },
      { type: "ExpectedBillIncreased", billId: order.billId, expenseId: order.expenseId, amount: rupees(487000) },
      { type: "OrderRefCleared", expenseId: order.expenseId, orderRef: "ORD-88" },
      expect.objectContaining({ type: "BillDocumentAttached", billId: other.billId, expenseId: other.expenseId, paperlessId: id, amount: rupees(210000), fulfilledOn: "2026-11-19" }),
      { type: "OrderRefSaved", expenseId: other.expenseId, orderRef: "ORD-88" },
    ]);
    expect((await db.select().from(expenses).where(eq(expenses.id, other.expenseId)))[0]!.orderRef).toBe("ORD-88");
  });

  it("an added Bill moved onto an entry without a bill: its No bill becomes the invoice (AddBillToEntry's path), no second Bill", async () => {
    const mickey = await named("Mickey");
    const bought = await logged(mickey, "shop", 500000, "Gizmo Parts Bazaar");
    ok(await invoice(mickey, paperlessId(), 500000, { vendor: "Gizmo Parts Bazaar" }));
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: bought.expenseId, amount: rupees(700000) }));
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 200000, { vendor: "Gizmo Parts Bazaar" }));
    expect(billId).not.toBe(bought.billId); // added: no Bill was waiting
    const [e, b] = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "shop", amount: rupees(200000), paidOn: "2026-11-20", whatFor: "Soldering tips", payee: "Gizmo Parts Bazaar" })).events;
    if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an entry");
    const result = ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: e.expenseId }));
    expect(result.events).toEqual([
      { type: "DocumentUnlinked", billId, expenseId: bought.expenseId, paperlessId: id, toExpenseId: e.expenseId, over: null },
      { type: "BillWithdrawn", billId, expenseId: bought.expenseId, amount: rupees(200000) },
      expect.objectContaining({ type: "BillDocumentAttached", billId: b.billId, expenseId: e.expenseId, kind: "invoice", amount: rupees(200000), fulfilledOn: "2026-11-20", remarks: "No bill (cash)", paperlessId: id }),
    ]);
    expect(await billRow(b.billId)).toMatchObject({ movedFrom: null });
  });

  it("a Bill a Move landed over files; its Expense closed by Same thing, the kept one is blocked; Undone, it files again", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "online", 487000);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const twin = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const extra = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId })));
    ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: twin.billId, keep: twin.billId }));
    expect(await billRow(extra)).toMatchObject({ expenseId: twin.expenseId, movedFrom: other.expenseId });
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [extra] })).toEqual({ ok: false, reason: "invalid_transition", detail: "bills_exceed_payment" });
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: other.expenseId }));
    expect(await billRow(extra)).toMatchObject({ expenseId: other.expenseId, movedFrom: null });
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [extra] }));
  });

  // Review residual risk: the Move gives the first Order its ₹2,100.00 back; claimed later as a No bill, the Order's remainder
  // and the moved invoice could be one purchase claimed twice. The duplicate guard warns on the pair.
  it("a Move gives the Order its expected Bill back; that remainder claimed as a No bill while the invoice files on the other Expense: a Possible duplicate", async () => {
    const mickey = await named("Mickey");
    const paise = randomInt(300000, 900000); // no other test's Bill of this amount warns with the leftover
    const order = await logged(mickey, "online", paise);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    // ₹1,500.00 paid there: the ₹2,100.00 invoice lands over its Payment, so it may still be the Order's (marked movedOff).
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const moved = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId })));
    expect(await billRow(moved)).toMatchObject({ movedOff: order.expenseId });
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: paise });
    const leftover = attachedBill(ok(await books.execute(mickey, { type: "CloseOrder", billId: order.billId, choice: "claim_without_bill" })));
    expect(await billRow(leftover)).toMatchObject({ kind: "no_bill", amountPaise: paise, expenseId: order.expenseId });
    expect((await itemsOf(mickey)).filter((i) => i.rule === "possible_duplicate" && i.billId === leftover)).toEqual([
      expect.objectContaining({ rule: "possible_duplicate", billId: leftover, otherId: moved }),
    ]);
  });

  // Reimbursed, the moved invoice is its Ledger line in the guard's read; the mark travels with it.
  it("the moved invoice reimbursed on the other Expense, the Order's remainder claimed later as a No bill: still a Possible duplicate", async () => {
    const mickey = await named("Mickey");
    const paise = randomInt(300000, 900000);
    const order = await logged(mickey, "online", paise);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const moved = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId })));
    const claimId = await draft(mickey, [moved]);
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-11-25" }));
    const leftover = attachedBill(ok(await books.execute(mickey, { type: "CloseOrder", billId: order.billId, choice: "claim_without_bill" })));
    const [line] = await db.select().from(ledgerLines).where(eq(ledgerLines.billId, moved));
    expect((await itemsOf(mickey)).filter((i) => i.rule === "possible_duplicate" && i.billId === leftover)).toEqual([
      expect.objectContaining({ rule: "possible_duplicate", billId: leftover, otherId: line!.id }),
    ]);
  });

  // A Move onto the Expense the invoice was for, fitting it exactly, is not marked: its leftover never warns.
  it("a Move that fits the other Expense exactly is not marked, so the Order's leftover claimed later does not warn", async () => {
    const mickey = await named("Mickey");
    const paise = randomInt(300000, 900000);
    const order = await logged(mickey, "online", paise);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const other = await logged(mickey, "shop", 210000, "Duckburg Components", "Wire");
    const moved = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId })));
    expect(await billRow(moved)).toMatchObject({ movedOff: null });
    const leftover = attachedBill(ok(await books.execute(mickey, { type: "CloseOrder", billId: order.billId, choice: "claim_without_bill" })));
    expect((await itemsOf(mickey)).filter((i) => i.rule === "possible_duplicate" && i.billId === leftover)).toEqual([]);
  });

  it("refused into another Claimant's Expense (not_found) or a closed one (invalid_transition), all or nothing", async () => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487100);
    const id = paperlessId();
    const billId = attachedBill(await invoice(mickey, id, 210000));
    const dexters = await logged(await named(), "shop", 210000);
    expect(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: dexters.expenseId })).toEqual({ ok: false, reason: "not_found" });
    const closed = await logged(mickey, "online", 300000, "Duckburg Components", "Wire");
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: closed.expenseId, reason: "written_off", refunds: {} }));
    expect(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: closed.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await documentRow(id)).toMatchObject({ billId, autoAttach: expect.objectContaining({ expenseId: order.expenseId }) });
    expect(await billRow(order.billId)).toMatchObject({ amountPaise: 277100 });
  });
});

describe("Undo and Move refused where a Payback or a merge depends on the Bill; the Notice offers neither", () => {
  const bill = (b: Partial<BillState> & { id: string }): BillState => ({ kind: null, amount: rupees(30000), billNo: null, billDate: null, fulfilledOn: "2026-11-19", paperlessId: null, differs: false, remarks: null, cancelled: false, closedAs: null, fromBillId: null, claim: null, ...b });
  const expense = (e: Partial<ExpenseState> & { id: string; bills: BillState[] }): ExpenseState => ({ claimantId: MICKEY.claimantId, draft: false, closedReason: null, kind: "shop", amount: rupees(75000), payee: "Gizmo Parts Bazaar", paidOn: "2026-11-19", whatFor: "Solder", fundId: "f-1", purposeId: null, paymentMethodId: null, refunds: [], writtenOff: rupees(0), smallWriteOffs: [], ...e });
  const attached = bill({ id: "b-1", kind: "invoice", amount: rupees(45000), billNo: "SI-1", billDate: "2026-11-21", paperlessId: 41, autoAttach: { expenseId: "e-1", as: "added", moved: [], unmatched: { kind: "shop", orderRef: null }, notice: true } });
  // A Fulfilled Bill still waiting for its invoice counts as still expected.
  const bought = expense({ id: "e-1", bills: [attached, bill({ id: "b-2" })] });
  const refused = (slice: Omit<Slice, "newIds">) =>
    (["UndoAttach", "MoveAttach"] as const).map((type) => decide({ newIds: ["n-1", "n-2"], ...slice }, { type, billId: "b-1", toExpenseId: "e-9" } as Command, MICKEY, NOW));

  it("standing: the Notice counts every Bill still waiting for its invoice", () => {
    expect(notices([bought])).toEqual([expect.objectContaining({ billId: "b-1", vendor: "Gizmo Parts Bazaar", stillExpected: rupees(30000) })]);
  });

  // Fix round 1 P2: each refusal says why in plain words (detail): "payback" or "kept". Only these two stay refusals: the
  // other copy sits on a closed Expense until its own Undo, so it cannot point anywhere else.
  it.each([
    ["a colleague's copy merged into it (a confirmed Payback link)", "payback", { expenses: { "e-1": bought }, peers: { "b-1": [{ claimantId: "c-2", payback: false, merged: true as const }] } }],
    ["offered to link as a Payback", "payback", { expenses: { "e-1": expense({ id: "e-1", bills: [{ ...attached, paybackOffered: true }] }) } }],
    ["a duplicate's copy merged into it (Same thing)", "kept", { expenses: { "e-1": bought, "e-2": expense({ id: "e-2", closedReason: "duplicate", bills: [bill({ id: "b-3", kind: "invoice", paperlessId: 41, mergedInto: "b-1" })] }) } }],
    ["a copy paid back into it, found by what points at it", "payback", { expenses: { "e-1": bought }, pointedAt: [{ billId: "b-1", by: "paid_back" as const }] }],
    ["a copy merged into it outside the slice, found by what points at it", "kept", { expenses: { "e-1": bought }, pointedAt: [{ billId: "b-1", by: "merged" as const }] }],
  ])("%s: both refused (%s), and no Notice", (_, detail, slice) => {
    expect(refused(slice)).toEqual([{ ok: false, reason: "invalid_transition", detail }, { ok: false, reason: "invalid_transition", detail }]);
    expect(notices(Object.values(slice.expenses), "peers" in slice ? slice.peers : {}, "pointedAt" in slice ? slice.pointedAt : [])).toEqual([]);
  });
  // Fix round 1 P2: a Bill split off it or a document parked as its same file follows the document; never a refusal.
  it.each([["a Bill split off it", "split"], ["a document parked as the same file", "parked"]] as const)("%s: both taken, re-pointed to the document's new Bill; the Notice stands", (_, by) => {
    const slice = { expenses: { "e-1": bought, "e-9": expense({ id: "e-9", bills: [bill({ id: "b-9", amount: rupees(45000) })], amount: rupees(45000) }) }, pointedAt: [{ billId: "b-1", by }] };
    const [undone, moved] = refused(slice);
    expect(undone).toMatchObject({ ok: true, events: expect.arrayContaining([{ type: "BillWithdrawn", billId: "b-1", expenseId: "e-1", amount: rupees(45000), repointTo: "n-2" }]) });
    expect(moved).toMatchObject({ ok: true, events: expect.arrayContaining([{ type: "BillWithdrawn", billId: "b-1", expenseId: "e-1", amount: rupees(45000), repointTo: "b-9" }]) });
    expect(notices(Object.values(slice.expenses), {}, slice.pointedAt)).toMatchObject([{ billId: "b-1" }]);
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
    const mickey = await named("Mickey");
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

  it("same, refused when the one closing cannot close (money back on it): says keeping the other would be taken; a malformed answer names the field", async () => {
    const mickey = await named("Mickey");
    newExpense(await confirmation(mickey, paperlessId(), 50000));
    const asker = newExpense(await confirmation(mickey, paperlessId(), 50000));
    const bill = (await db.select().from(bills).where(eq(bills.expenseId, asker.expenseId)))[0]!;
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: bill.id, amount: rupees(10000), reason: "partial" }));
    expect(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: asker.expenseId, answer: "same" })).toEqual({ ok: false, reason: "invalid_transition", detail: "money_back", keepOther: true });
    expect(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: asker.expenseId, answer: "maybe" as "same" })).toEqual({ ok: false, reason: "validation", field: "answer" });
  });

  it("same, closing the one a Move landed a Bill on over, then Undo: the Bill is back where the Move landed it", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "online", 487000);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const other = newExpense(await confirmation(mickey, paperlessId(), 50000));
    const asker = newExpense(await confirmation(mickey, paperlessId(), 50000));
    expect(asker.samePaymentAs).toBe(other.expenseId);
    const extra = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: asker.expenseId })));
    ok(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: asker.expenseId, answer: "same" }));
    expect(await billRow(extra)).toMatchObject({ expenseId: other.expenseId, movedFrom: asker.expenseId });
    ok(await books.execute(mickey, { type: "UndoKeepWhich", expenseId: asker.expenseId }));
    expect(await billRow(extra)).toMatchObject({ expenseId: asker.expenseId, movedFrom: null });
  });

  it("different: the question is cleared and not asked again", async () => {
    const mickey = await named("Mickey");
    newExpense(await confirmation(mickey, paperlessId(), null));
    const read = newExpense(await confirmation(mickey, paperlessId(), null));
    const result = ok(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "different" }));
    expect(result.events).toEqual([{ type: "SamePaymentDeclined", expenseId: read.expenseId, otherId: read.samePaymentAs }]);
    expect((await itemsOf(mickey)).filter((i) => i.rule === "same_payment")).toEqual([]);
    expect(await books.execute(mickey, { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "same" })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await books.execute(await named(), { type: "AnswerSamePayment", expenseId: read.expenseId, answer: "different" })).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("Add a bill on an entry (AddBillToEntry, 2.8a/2.8b)", () => {
  const entry = async (actor: Actor) => {
    const [e, b] = ok(await books.execute(actor, { type: "LogNoBillEntry", kind: "shop", amount: rupees(60000), paidOn: "2026-11-20", whatFor: "Soldering tips", payee: "Gizmo Parts Bazaar" })).events;
    if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an entry");
    return { expenseId: e.expenseId, billId: b.billId };
  };

  it("an invoice naming the entry goes onto its No bill, which becomes a normal Invoice in review, and leaves paperless's Inbox", async () => {
    const mickey = await named("Mickey");
    const { expenseId, billId } = await entry(mickey);
    const id = paperlessId();
    jobs.length = 0;
    const result = ok(await invoice(mickey, id, 61000, { expenseId, vendor: "Gizmo Parts Bazaar", billNo: "GP-118" }));
    expect(result.events).toEqual([
      { type: "BillDocumentAttached", billId, expenseId, kind: "invoice", amount: rupees(61000), billNo: "GP-118", billDate: "2026-11-21", fulfilledOn: "2026-11-20", paperlessId: id, remarks: "No bill (cash)", vendor: "Gizmo Parts Bazaar" },
    ]);
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { billId, paperlessId: id, addTags: ["reimb:ready"], removeTags: ["inbox"] } }]);
    const read = await books.expense(mickey, expenseId);
    if (!read.ok) throw new Error("expected the entry");
    expect(read.expense.bills).toEqual([expect.objectContaining({ id: billId, kind: "invoice", amount: rupees(61000), confirmed: false, remarks: "No bill (cash)", status: "ready" })]);
    expect(await noticesOf(mickey)).toEqual([]);
  });

  const unreadBill = (actor: Actor, expenseId: string) =>
    books.execute(intake(actor), {
      type: "LogDocument",
      paperlessId: paperlessId(),
      read: { type: "bill", total: null, billDate: "2026-11-21", vendor: null, platform: null, orderRef: null, expenseId },
      billKind: "informal",
    });

  it("a total that couldn't be read is left blank, stopped for review (Couldn't read), not filled in as if read; the entry's remarks stay", async () => {
    const mickey = await named("Mickey");
    const { expenseId, billId } = await entry(mickey);
    jobs.length = 0;
    const result = ok(await unreadBill(mickey, expenseId));
    expect(result.events).toEqual([expect.objectContaining({ type: "BillDocumentAttached", billId, kind: "informal", amount: null, remarks: "No bill (cash)" })]);
    expect(jobs).toEqual([]);
    expect((await itemsOf(mickey)).filter((i) => i.rule === "couldnt_read")).toEqual([expect.objectContaining({ expenseId })]);
  });

  it("on a Draft Claim the money never changes: a ₹610.00 or unread total keeps the entry's ₹600.00, marked differs, stopped for review", async () => {
    const mickey = await named("Mickey");
    const read = await entry(mickey);
    const claimId = await draft(mickey, [read.billId]);
    jobs.length = 0;
    const id = paperlessId();
    expect(ok(await invoice(mickey, id, 61000, { expenseId: read.expenseId, vendor: "Gizmo Parts Bazaar" })).events).toEqual([
      expect.objectContaining({ type: "BillDocumentAttached", billId: read.billId, kind: "invoice", amount: rupees(60000), differs: true, paperlessId: id }),
    ]);
    expect(await billRow(read.billId)).toMatchObject({ amountPaise: 60000, differsFromDocument: true, paperlessId: id });

    const unread = await entry(mickey);
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: unread.billId }));
    expect(ok(await unreadBill(mickey, unread.expenseId)).events).toEqual([expect.objectContaining({ type: "BillDocumentAttached", billId: unread.billId, amount: rupees(60000), differs: true })]);
    expect(jobs).toEqual([]);
  });

  // duplicate-guard "When the check runs": an attach that gives a Bill on a Claim its number runs the guard, as a Reading does.
  // Every Payment's person has a row with a name (task 2.7), so another Claimant's line is always held by someone named.
  it("on a Draft Claim, an invoice whose number and amount another Claimant's Claim line holds is taken, and its line comes off the draft (owner Q10), not retried", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const no = `SI-${randomInt(10 ** 6)}`;
    const theirs = await entry(dexter);
    await draft(dexter, [theirs.billId]);
    ok(await invoice(dexter, paperlessId(), 60000, { expenseId: theirs.expenseId, vendor: "Gizmo Parts Bazaar", billNo: no }));
    const read = await entry(mickey);
    await draft(mickey, [read.billId]);
    const taken = ok(await invoice(mickey, paperlessId(), 60000, { expenseId: read.expenseId, vendor: "Gizmo Parts Bazaar", billNo: no }));
    expect(taken.events[0]).toEqual({ type: "BillRemovedFromClaim", billId: read.billId, expenseId: read.expenseId, sameFile: true });
    expect(await billRow(read.billId)).toMatchObject({ kind: "invoice", billNo: no, claimId: null });
  });

  // The guard still refuses the Claimant's own copy (core "duplicate && !another"): another person's never does (Q10).
  it("on a Draft Claim, an invoice whose number and amount the Claimant's own Claim line or own Ledger line holds is refused; the entry stays as it was", async () => {
    const mickey = await named("Mickey");
    const no = `SI-${randomInt(10 ** 6)}`;
    const first = await entry(mickey);
    const claimId = await draft(mickey, [first.billId]);
    ok(await invoice(mickey, paperlessId(), 60000, { expenseId: first.expenseId, vendor: "Gizmo Parts Bazaar", billNo: no }));
    const read = await entry(mickey);
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: read.billId }));
    const id = paperlessId();
    expect(await invoice(mickey, id, 60000, { expenseId: read.expenseId, vendor: "Gizmo Parts Bazaar", billNo: no })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    expect(await billRow(read.billId)).toMatchObject({ billNo: null, paperlessId: null, claimId });
    expect(await documentRow(id)).toBeUndefined();

    const old = `SI-${randomInt(10 ** 6)}`;
    await db.insert(ledgerLines).values({ claimantId: mickey.claimantId, claimName: "2026/October1", billNo: old, amountPaise: 60000, source: "import" });
    expect(await invoice(mickey, paperlessId(), 60000, { expenseId: read.expenseId, vendor: "Gizmo Parts Bazaar", billNo: old })).toEqual({
      ok: false,
      reason: "blocked_duplicate",
      blocker: "ledger",
      differentFor: { billNo: old, paise: 60000, lines: [expect.any(String)] }, // the admin's say-so offer (P5a)
    });
    expect(await billRow(read.billId)).toMatchObject({ billNo: null, claimId });
  });
});

describe("Same file (duplicate-guard \"Block rules\"; document-intake \"Same file twice\")", () => {
  const checksum = () => randomUUID().replaceAll("-", "").repeat(2); // 64 hex characters, as paperless's SHA-256

  it("a file whose checksum is already linked to another of the Claimant's live Bills is not attached, naming the Bill that holds it", async () => {
    const mickey = await named("Mickey");
    const sum = checksum();
    const first = paperlessId();
    const holder = attachedBill(await invoice(mickey, first, 45000, { checksum: sum }));
    expect((await documentRow(first))?.checksum).toBe(sum);
    const again = paperlessId();
    expect(await invoice(mickey, again, 45000, { checksum: sum.toUpperCase(), vendor: "Gizmo Parts Bazaar" })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [holder] });
    expect(await documentRow(again)).toBeUndefined();
    // Another file attaches as before; once the holder is returned, the file attaches again.
    attachedBill(await invoice(mickey, paperlessId(), 45000, { checksum: checksum() }));
    ok(await books.execute(mickey, { type: "ReturnBill", billId: holder }));
    attachedBill(await invoice(mickey, again, 45000, { checksum: sum }));
  });

  it("the file keeps its checksum through MoveAttach and UndoAttach: uploaded again after either, it is still refused, naming the Bill that holds it now", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "online", 487000);
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const sum = checksum();
    const id = paperlessId();
    const moved = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId: attachedBill(await invoice(mickey, id, 210000, { checksum: sum })), toExpenseId: other.expenseId })));
    expect((await documentRow(id))?.checksum).toBe(sum);
    expect(await invoice(mickey, paperlessId(), 210000, { checksum: sum })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [moved] });

    const minnie = await named("Minnie");
    await logged(minnie, "online", 377000);
    const second = checksum();
    const id2 = paperlessId();
    const own = unmatched(await books.execute(minnie, { type: "UndoAttach", billId: attachedBill(await invoice(minnie, id2, 120000, { checksum: second })) }));
    expect((await documentRow(id2))?.checksum).toBe(second);
    expect(await invoice(minnie, paperlessId(), 120000, { checksum: second })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [own.billId] });
  });

  it("a checksum that is not a SHA-256 is refused", async () => {
    expect(await invoice(await named(), paperlessId(), 45000, { checksum: "not-a-sum" })).toEqual({ ok: false, reason: "validation", field: "checksum" });
  });
});

// Money gaps item 2, fix round 1 P2: a Move into an entry takes the moved Bill's row away (its document goes onto the entry's
// No bill). What still points at that Bill follows the document there (a Bill split off it, a document parked as its same
// file); only a copy merged into it is refused ("kept"); never a database error, and a refusal changes nothing.
describe("MoveBill into an entry while something points at the Bill", () => {
  const entry = async (actor: Actor, paise: number) => {
    const [e] = ok(await books.execute(actor, { type: "LogNoBillEntry", kind: "shop", amount: rupees(paise), paidOn: "2026-11-20", whatFor: "Soldering tips", payee: "Gizmo Parts Bazaar" })).events;
    if (e?.type !== "ExpenseLogged") throw new Error("expected an entry");
    return e.expenseId;
  };
  /** A shop Expense whose ₹2,100.00 invoice is its Bill, and a ₹2,100.00 cash entry to move it into. */
  const parts = async () => {
    const mickey = await named("Mickey");
    const shop = await logged(mickey, "shop", 210000, "Gizmo Parts Bazaar");
    const id = paperlessId();
    await db.update(bills).set({ kind: "invoice", billNo: `SI-${id}`, billDate: "2026-11-19", paperlessId: id, amountPaise: 210000 }).where(eq(bills.id, shop.billId));
    await db.insert(documents).values({ paperlessId: id, claimantId: mickey.claimantId, billId: shop.billId, createdAt: NOW });
    return { mickey, shop, id, cash: await entry(mickey, 210000) };
  };
  const entryBill = async (expenseId: string) => (await db.select().from(bills).where(eq(bills.expenseId, expenseId)))[0]!.id;

  it("a copy merged into it (Same thing kept it): refused, saying so, nothing changed", async () => {
    const { mickey, shop, cash } = await parts();
    const copy = await logged(mickey, "shop", 210000, "Gizmo Parts Bazaar");
    await db.update(bills).set({ mergedInto: shop.billId }).where(eq(bills.id, copy.billId));
    const before = await billRow(shop.billId);
    expect(await books.execute(mickey, { type: "MoveBill", billId: shop.billId, toExpenseId: cash })).toEqual({ ok: false, reason: "invalid_transition", detail: "kept" });
    expect(await billRow(shop.billId)).toEqual(before);
  });
  it("a Bill split off it: it moves, and that Bill now points at the entry's Bill", async () => {
    const { mickey, shop, cash } = await parts();
    const placed = await logged(mickey, "online", 300000);
    await db.update(bills).set({ fromBillId: shop.billId }).where(eq(bills.id, placed.billId));
    ok(await books.execute(mickey, { type: "MoveBill", billId: shop.billId, toExpenseId: cash }));
    expect(await billRow(shop.billId)).toBeUndefined();
    expect(await billRow(placed.billId)).toMatchObject({ fromBillId: await entryBill(cash) });
  });
  it("a document parked as the same file: it moves, and the parked document's same-file Notice now names the entry's Bill", async () => {
    const { mickey, shop, cash } = await parts();
    const parked = paperlessId();
    await books.documentHeldBy(parked, shop.billId);
    ok(await books.execute(mickey, { type: "MoveBill", billId: shop.billId, toExpenseId: cash }));
    expect((await db.select().from(documentProblems).where(eq(documentProblems.paperlessId, parked)))[0]).toMatchObject({ billId: await entryBill(cash) });
  });
  it("with nothing pointing at it, it moves: the entry's No bill takes the document", async () => {
    const { mickey, shop, id, cash } = await parts();
    ok(await books.execute(mickey, { type: "MoveBill", billId: shop.billId, toExpenseId: cash }));
    expect(await billRow(shop.billId)).toBeUndefined();
    expect(await documentRow(id)).toMatchObject({ expenseId: null });
  });
});

// Money gaps item 6: Claim without a bill by the Order, for what nothing covers with no Bill expected; Undo takes it back.
describe("Claim without a bill with nothing expected (CloseOrder by its Order)", () => {
  it("an invoice onto the expected Bill itself, moved to another Order: the Order claims its whole Payment as a No bill; Undo removes it", async () => {
    const mickey = await named("Mickey");
    const paise = randomInt(300000, 900000);
    const order = await logged(mickey, "online", paise);
    const billId = attachedBill(await invoice(mickey, paperlessId(), paise));
    expect(billId).toBe(order.billId); // onto the expected Bill itself
    const other = await logged(mickey, "online", paise + 1000, "Duckburg Components", "Wire");
    ok(await books.execute(mickey, { type: "MoveBill", billId, toExpenseId: other.expenseId }));
    const claimed = ok(await books.execute(mickey, { type: "CloseOrder", expenseId: order.expenseId, choice: "claim_without_bill" }));
    const noBill = attachedBill(claimed);
    expect(await billRow(noBill)).toMatchObject({ kind: "no_bill", amountPaise: paise, expenseId: order.expenseId, fromBillId: noBill, remarks: "No invoice from seller" });
    ok(await books.execute(mickey, { type: "UndoCloseOrder", billId: noBill }));
    expect(await billRow(noBill)).toBeUndefined();
  });

  // Final verify of PR #76, item 2: "Each choice SHALL be undoable", the under-₹10 write-off by its Order too.
  const smallLeftover = async () => {
    const mickey = await named("Mickey");
    const paise = randomInt(300000, 900000);
    const order = await logged(mickey, "online", paise);
    expect(attachedBill(await invoice(mickey, paperlessId(), paise))).toBe(order.billId); // covered in full, nothing expected
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: order.expenseId, amount: rupees(paise + 500) }));
    const written = ok(await books.execute(mickey, { type: "CloseOrder", expenseId: order.expenseId, choice: "not_claiming" }));
    expect(written.events).toEqual([{ type: "ExpenseRemainderWrittenOff", expenseId: order.expenseId, reason: "written_off", amount: rupees(500), small: true }]);
    return { mickey, paise, order };
  };
  const openOf = async (actor: Actor, expenseId: string) => {
    const read = await books.expense(actor, expenseId);
    if (!read.ok) throw new Error("expected the Expense");
    return read.expense.openAmount;
  };
  it("₹5.00 left with nothing expected, Close the order (Not claiming), then Undo: the ₹5.00 is open again and asked again; a second Undo is refused", async () => {
    const { mickey, order } = await smallLeftover();
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(0));
    expect(ok(await books.execute(mickey, { type: "UndoCloseOrder", expenseId: order.expenseId })).events).toEqual([
      { type: "SmallWriteOffWithdrawn", expenseId: order.expenseId, amount: rupees(500) },
    ]);
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(500));
    expect(await books.execute(mickey, { type: "UndoCloseOrder", expenseId: order.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, { type: "CloseOrder", expenseId: order.expenseId, choice: "not_claiming" })); // and can be answered again
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(0));
  });
  it("written off, then the Payment corrected up ₹3.00 and down below the bill: Undo takes back exactly the ₹5.00 written off, never stranded or doubled", async () => {
    const { mickey, paise, order } = await smallLeftover();
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: order.expenseId, amount: rupees(paise + 800) }));
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(300));
    ok(await books.execute(mickey, { type: "UndoCloseOrder", expenseId: order.expenseId }));
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(800)); // the whole uncovered part, written off nowhere
    // Corrected back down to the invoice: the ₹5.00 written off now overshoots; Undo leaves the Order exactly covered.
    const other = await smallLeftover();
    ok(await books.execute(other.mickey, { type: "CorrectExpense", expenseId: other.order.expenseId, amount: rupees(other.paise) }));
    expect(await openOf(other.mickey, other.order.expenseId)).toEqual(rupees(-500));
    ok(await books.execute(other.mickey, { type: "UndoCloseOrder", expenseId: other.order.expenseId }));
    expect(await openOf(other.mickey, other.order.expenseId)).toEqual(rupees(0));
  });
  it("₹5.00 written off, the Payment up ₹3.00 and that ₹3.00 written off: each Undo takes back one write-off, the latest first (₹3.00, then ₹5.00), never both at once", async () => {
    const { mickey, paise, order } = await smallLeftover();
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: order.expenseId, amount: rupees(paise + 800) }));
    ok(await books.execute(mickey, { type: "CloseOrder", expenseId: order.expenseId, choice: "not_claiming" }));
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(0));
    const undo = { type: "UndoCloseOrder", expenseId: order.expenseId } as const;
    expect(ok(await books.execute(mickey, undo)).events).toEqual([{ type: "SmallWriteOffWithdrawn", expenseId: order.expenseId, amount: rupees(300) }]);
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(300));
    expect(ok(await books.execute(mickey, undo)).events).toEqual([{ type: "SmallWriteOffWithdrawn", expenseId: order.expenseId, amount: rupees(500) }]);
    expect(await openOf(mickey, order.expenseId)).toEqual(rupees(800));
    expect(await books.execute(mickey, undo)).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// Fix round 1 P2: an automatic attach's Bill split off or added goes on Undo and Move; what points at it follows the
// document to its new Bill. Only a copy merged into it refuses ("kept"), and the Notice then offers no Undo.
describe("UndoAttach and MoveAttach while something points at the Bill", () => {
  it("a document parked as the same file: Undo takes it, and the parked document now names the document's own new Bill", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "online", 487000);
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const parked = paperlessId();
    await books.documentHeldBy(parked, billId);
    const own = unmatched(await books.execute(mickey, { type: "UndoAttach", billId }));
    expect(await billRow(billId)).toBeUndefined();
    expect((await db.select().from(documentProblems).where(eq(documentProblems.paperlessId, parked)))[0]).toMatchObject({ billId: own.billId });
  });
  // Fix round 2 item 4: the invoice landed on an existing Bill, which stays (waiting again): the parked document still
  // follows the document (spec: SHALL), by Undo and by Move.
  it.each(["UndoAttach", "MoveAttach"] as const)("a document parked as the same file of an invoice onto the expected Bill: %s, and the parked document names the document's new Bill", async (type) => {
    const mickey = await named("Mickey");
    const order = await logged(mickey, "online", 487000);
    const other = await logged(mickey, "shop", 487000, "Duckburg Components", "Wire");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 487000));
    expect(billId).toBe(order.billId); // onto the expected Bill itself
    const parked = paperlessId();
    await books.documentHeldBy(parked, billId);
    const result = await books.execute(mickey, { type, billId, toExpenseId: other.expenseId });
    const landed = type === "UndoAttach" ? unmatched(result).billId : attachedBill(result);
    expect(await billRow(billId)).toMatchObject({ paperlessId: null }); // waiting for its invoice again
    expect((await db.select().from(documentProblems).where(eq(documentProblems.paperlessId, parked)))[0]).toMatchObject({ billId: landed });
  });
  it("a Bill split off it: Move takes it, and that Bill now points at the Bill it landed on", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "online", 487000);
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    const placed = await logged(mickey, "online", 300000);
    await db.update(bills).set({ fromBillId: billId }).where(eq(bills.id, placed.billId));
    const landed = attachedBill(ok(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId })));
    expect(await billRow(placed.billId)).toMatchObject({ fromBillId: landed });
  });
  it("a copy merged into it: both refused (kept), nothing changed, and the Notice offers no Undo", async () => {
    const mickey = await named("Mickey");
    await logged(mickey, "online", 487000);
    const other = await logged(mickey, "shop", 150000, "Duckburg Components", "Wire");
    const billId = attachedBill(await invoice(mickey, paperlessId(), 210000));
    expect((await noticesOf(mickey)).map((n) => n.billId)).toEqual([billId]);
    const copy = await logged(mickey, "shop", 210000, "Gizmo Parts Bazaar");
    await db.update(bills).set({ mergedInto: billId }).where(eq(bills.id, copy.billId));
    const before = await billRow(billId);
    expect(await books.execute(mickey, { type: "UndoAttach", billId })).toEqual({ ok: false, reason: "invalid_transition", detail: "kept" });
    expect(await books.execute(mickey, { type: "MoveAttach", billId, toExpenseId: other.expenseId })).toEqual({ ok: false, reason: "invalid_transition", detail: "kept" });
    expect(await billRow(billId)).toEqual(before);
    expect(await noticesOf(mickey)).toEqual([]);
  });
});
