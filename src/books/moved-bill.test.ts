import { describe, expect, it } from "vitest";
import { type Actor, apply, BILL_FIELDS, type BillState, type Command, decide, type Event, type ExpenseState, MAKERSPACE, NO_LINKS, paysFor, type Slice, toCheck } from "./core";
import { fileNow, homeLists } from "./reminders";

// A moved bill is checked again (owner Q6, 29 Dec 2026): a confirmed Bill with a document, moved onto another payment by
// any user Move, is To check again and on no Claim until confirmed again. Pure core; fixtures by hand, Disney names.
const mickey: Actor = { claimantId: "00000000-0000-7000-8000-00000000000a", roles: ["claimant"], via: "session" };
const now = new Date("2026-11-20T10:00:00Z");
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const TRAVEL = "00000000-0000-7000-8000-0000000000f2";
const links = { ...NO_LINKS, funds: { [MAKERSPACE]: true, [TRAVEL]: true } } as const;
const ALL = [...BILL_FIELDS];

const bill = (b: Partial<BillState> & { id: string }): BillState => ({ kind: null, amount: rupees(90000), billNo: null, billDate: null, fulfilledOn: "2026-11-19", paperlessId: null, differs: false, remarks: null, cancelled: false, closedAs: null, fromBillId: null, claim: null, ...b });
/** Duckburg Hardware's ₹900.00 invoice, every review field confirmed unless said. */
const invoice = (id: string, more: Partial<BillState> = {}) => bill({ id, kind: "invoice", billNo: `DH-${id}`, billDate: "2026-11-19", paperlessId: 41, vendor: "Duckburg Hardware", confirmed: ALL, ...more });
const expense = (e: Partial<ExpenseState> & { id: string; bills: BillState[] }): ExpenseState => ({ claimantId: mickey.claimantId, draft: false, closedReason: null, kind: "shop", amount: rupees(90000), payee: "Duckburg Hardware", vendor: null, paidOn: "2026-11-19", whatFor: "Hinges", fundId: MAKERSPACE, purposeId: null, paymentMethodId: null, refunds: [], writtenOff: rupees(0), smallWriteOffs: [], ...e });
/** e-1 holds the invoice b-1; e-2 waits for its ₹900.00 bill b-2 (another Fund's when asked). */
const books = (b1: BillState = invoice("b-1"), fundId: string = MAKERSPACE): Slice => ({
  newIds: [],
  links,
  expenses: { "e-1": expense({ id: "e-1", bills: [b1] }), "e-2": expense({ id: "e-2", fundId, bills: [bill({ id: "b-2" })] }) },
});
const run = (slice: Slice, command: Command, newIds: string[] = []) => {
  const withIds = { ...slice, newIds };
  const d = decide(withIds, command, mickey, now);
  if (!d.ok) throw new Error(JSON.stringify(d));
  return { events: d.events, after: d.events.reduce(apply, withIds) };
};
const billOf = (slice: Slice, id: string) => Object.values(slice.expenses).flatMap((e) => e.bills).find((b) => b.id === id)!;
const onDraft = (slice: Slice) => run(slice, { type: "CreateClaim", billIds: ["b-1"] }, ["c-1"]).after;
const move = (billId = "b-1", toExpenseId = "e-2") => ({ type: "MoveBill", billId, toExpenseId }) as const;
/** What b-1 held as confirmed, recorded on the event so its Undo confirms only what was seen (fix round 1, item 1). */
const WAS = { values: { total: 90000, date: "2026-11-19", billNo: "DH-b-1", vendor: "Duckburg Hardware", gstin: null }, checksum: null };
const unconfirmed = (billId: string, expenseId: string, fields: readonly string[] = ALL, was: object = WAS): Event => ({ type: "FieldsUnconfirmed", billId, expenseId, fields, was }) as Event;
const types = (events: readonly Event[]) => events.map((e) => e.type);

describe("a moved bill is checked again (owner Q6)", () => {
  it("Move to another payment: a confirmed bill lands To check, every field unconfirmed, said as one event after the move", () => {
    const { events, after } = run(books(), move());
    expect(events).toContainEqual(unconfirmed("b-1", "e-2"));
    expect(types(events).indexOf("FieldsUnconfirmed")).toBeGreaterThan(types(events).indexOf("BillMoved"));
    expect(billOf(after, "b-1").confirmed).toEqual([]);
    expect(toCheck(billOf(after, "b-1"))).toBe(true);
  });

  it("on a draft claim of the same Fund, it comes off it and joins no claim by itself, here or in another Fund", () => {
    for (const fundId of [MAKERSPACE, TRAVEL]) {
      const { events, after } = run(onDraft(books(invoice("b-1"), fundId)), move(), ["c-2"]);
      expect(events).toContainEqual({ type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" });
      expect(types(events)).not.toContain("BillAddedToClaim");
      expect(types(events)).not.toContain("ClaimCreated");
      expect(billOf(after, "b-1")).toMatchObject({ claim: null, confirmed: [] });
    }
  });

  it("it can't be put on a claim until confirmed again, and confirming it puts it on none", () => {
    const lists = (slice: Slice) => homeLists({ expenses: Object.values(slice.expenses).map((e) => ({ ...e, loggedAt: now, refunds: [] })), claims: [] }).readyToFile;
    const { after } = run(onDraft(books()), move());
    expect(lists(after).flatMap((f) => fileNow({ billIds: f.bills.map((b) => b.billId), bills: f.bills }))).not.toContain("b-1");
    const checked = run(after, { type: "ConfirmFields", billId: "b-1", fields: ALL }).after;
    expect(billOf(checked, "b-1").claim).toBeNull();
    expect(lists(checked).flatMap((f) => fileNow({ billIds: f.bills.map((b) => b.billId), bills: f.bills }))).toContain("b-1");
  });

  it("a bill with no field confirmed moves as it is: on its draft, nothing unconfirmed", () => {
    const { events, after } = run(onDraft(books(invoice("b-1", { confirmed: [] }))), move());
    expect(types(events)).not.toContain("FieldsUnconfirmed");
    expect(billOf(after, "b-1")).toMatchObject({ claim: "draft", confirmed: [] });
  });

  // fix round 1, item 4: any confirmed field, not only all five
  it("a bill with some fields confirmed: those become unconfirmed, with only their values recorded, and it comes off its draft", () => {
    const { events, after } = run(onDraft(books(invoice("b-1", { confirmed: ["total", "vendor"] }))), move());
    expect(events).toContainEqual(unconfirmed("b-1", "e-2", ["total", "vendor"], { values: { total: 90000, vendor: "Duckburg Hardware" }, checksum: null }));
    expect(billOf(after, "b-1")).toMatchObject({ claim: null, confirmed: [] });
  });

  it("a no-bill entry (no document) moves as it is", () => {
    const { events } = run(books(bill({ id: "b-1", kind: "no_bill", remarks: "No bill (cash)" })), move());
    expect(types(events)).not.toContain("FieldsUnconfirmed");
  });

  it("onto an entry without a bill: its document lands To check on the entry's bill, which joins no claim by itself", () => {
    const entry = expense({ id: "e-2", bills: [bill({ id: "b-2", kind: "no_bill", remarks: "No bill (cash)" })] });
    const slice = onDraft({ ...books(), expenses: { ...books().expenses, "e-2": entry } });
    const withEntryOnDraft = run(slice, { type: "AddBill", claimId: "c-1", billId: "b-2" }).after;
    for (const s of [slice, withEntryOnDraft]) {
      const { events, after } = run(s, move());
      expect(events).toContainEqual(unconfirmed("b-2", "e-2"));
      expect(types(events)).not.toContain("BillAddedToClaim");
      expect(toCheck(billOf(after, "b-2"))).toBe(true);
      // fix round 1, item 2: To check, the entry's bill stays on no draft; both come off, listed, and the emptied draft goes
      expect(billOf(after, "b-2").claim).toBeNull();
    }
    const both = run(withEntryOnDraft, move()).events;
    expect(both).toEqual(expect.arrayContaining([
      { type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" },
      { type: "BillRemovedFromClaim", billId: "b-2", expenseId: "e-2" },
    ]));
    expect(types(both)).toContain("DraftClaimRemoved");
  });

  // fix round 1, item 5: Detach moves a bill onto a new payment, so it is checked again too
  it("Detach: a confirmed bill on its own new payment is To check again", () => {
    const order = (b1: BillState): Slice => ({ ...books(b1), expenses: { ...books(b1).expenses, "e-1": expense({ id: "e-1", kind: "online", bills: [b1] }) } });
    const { events, after } = run(order(invoice("b-1")), { type: "DetachBill", billId: "b-1" }, ["e-7"]);
    expect(events).toContainEqual(unconfirmed("b-1", "e-7"));
    expect(toCheck(billOf(after, "b-1"))).toBe(true);
    expect(types(run(order(invoice("b-1", { confirmed: [] })), { type: "DetachBill", billId: "b-1" }, ["e-7"]).events)).not.toContain("FieldsUnconfirmed");
  });

  it("a Check answered by Move: the Check clears and the bill is To check again", () => {
    const { events } = run(books(invoice("b-1", { couldAlsoBe: ["e-2"] })), move());
    expect(types(events)).toEqual(expect.arrayContaining(["CheckCleared", "BillMoved", "FieldsUnconfirmed"]));
  });

  it("a close's Move: the moved bill is To check again", () => {
    const { events } = run(books(), { type: "CloseExpense", expenseId: "e-1", reason: "duplicate", refunds: {}, bills: { "b-1": { choice: "move", toExpenseId: "e-2" } } });
    expect(events).toContainEqual(unconfirmed("b-1", "e-2"));
  });

  it("Paid for these together (AnswerMerge): each confirmed invoice moved onto the payment is To check again; one not confirmed is not", () => {
    const only = (id: string, b: BillState) => expense({ id, amount: rupees(90000), source: "document", bills: [b] });
    const payment = expense({ id: "e-9", amount: rupees(180000), mergeWith: ["e-1", "e-3"], bills: [bill({ id: "b-9", amount: rupees(180000) })] });
    const slice: Slice = { newIds: [], links, expenses: { "e-1": only("e-1", invoice("b-1")), "e-3": only("e-3", invoice("b-3", { paperlessId: 42, confirmed: [] })), "e-9": payment } };
    const { events } = run(slice, { type: "AnswerMerge", expenseId: "e-9", answer: "merge" });
    expect(events).toContainEqual(unconfirmed("b-1", "e-9"));
    expect(events.filter((e) => e.type === "FieldsUnconfirmed")).toHaveLength(1);
  });

  it("the invoice-added notice's Move (MoveAttach) never takes a bill with a confirmed field: refused, as before", () => {
    const attached = (confirmed: BillState["confirmed"]) => invoice("b-1", { confirmed, autoAttach: { expenseId: "e-1", as: "added", moved: [], unmatched: { kind: "shop", orderRef: null }, notice: true } });
    const moveAttach = (b: BillState) => decide({ ...books(b), newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-2" }, mickey, now);
    expect(moveAttach(attached([])).ok).toBe(true);
    expect(moveAttach(attached(["total"]))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("Undo (the move back, with the fields it unconfirmed) puts back exactly the confirmations; refused once anything was confirmed since", () => {
    const before = books();
    const { after } = run(before, move());
    const back = { ...move("b-1", "e-1"), confirm: ALL, was: WAS } as Command;
    const undone = run(after, back);
    expect(undone.events.at(-1)).toEqual({ type: "FieldsConfirmed", billId: "b-1", expenseId: "e-1", fields: ALL });
    // every fact as before (the fold adds home and movedFrom as null, as a loaded row has them)
    expect(billOf(undone.after, "b-1")).toMatchObject(billOf(before, "b-1"));
    const touched = run(after, { type: "ConfirmFields", billId: "b-1", fields: ["date"] }).after;
    expect(decide(touched, back, mickey, now)).toMatchObject({ ok: false, reason: "invalid_transition", detail: "changed" });
  });

  // fix round 1, item 1: Undo never confirms a value the Claimant didn't see
  it("Undo is refused (changed) once a value, the file, or a mark changed since the move", () => {
    const after = run(books(invoice("b-1", { checksum: "a".repeat(64) })), move()).after;
    const was = { ...WAS, checksum: "a".repeat(64) };
    const back = { ...move("b-1", "e-1"), confirm: ALL, was } as Command;
    expect(run(after, back).events.at(-1)).toMatchObject({ type: "FieldsConfirmed", fields: ALL });
    const edit = (more: Partial<BillState>): Slice => {
      const e2 = after.expenses["e-2"]!;
      return { ...after, expenses: { ...after.expenses, "e-2": { ...e2, bills: e2.bills.map((b) => (b.id === "b-1" ? { ...b, ...more } : b)) } } };
    };
    for (const more of [{ billNo: "DH-9" }, { amount: rupees(80000) }, { vendor: "Gyro Gearloose" }, { checksum: "b".repeat(64) }, { differs: true }, { reread: true }, { newer: { checksum: "c".repeat(64), version: 2 } }] as Partial<BillState>[])
      expect(decide(edit(more), back, mickey, now)).toMatchObject({ ok: false, reason: "invalid_transition", detail: "changed" });
  });

  it("Undo confirms again only fields whose values it recorded", () => {
    const after = run(books(), move()).after;
    const date = (WAS as { values: Record<string, unknown> }).values.date;
    const back = { ...move("b-1", "e-1"), confirm: ALL, was: { ...WAS, values: { date } } } as Command;
    expect(decide(after, back, mickey, now)).toMatchObject({ ok: false, reason: "validation" });
  });
});

// The order confirmation follows its bill (owner Q1, 29 Dec 2026): an invoice-only Expense its Bill's Move removes gives
// its order confirmations to the payment the Bill lands on, in the same command; a payment proof never moves this way.
describe("the order confirmation follows its bill (owner Q1)", () => {
  /** e-1: Intake's invoice-only Expense for b-1, holding order confirmation 51 (and `more` proofs). */
  const invoiceOnly = (more: ExpenseState["proofs"] = []) => expense({ id: "e-1", source: "document", bills: [invoice("b-1", { confirmed: [] })], proofs: [{ paperlessId: 51, movedFrom: null, order: true }, ...more] });
  const withConfirmation = (more: ExpenseState["proofs"] = [], e2: Partial<ExpenseState> = {}): Slice => ({ ...books(), expenses: { ...books().expenses, "e-1": invoiceOnly(more), "e-2": { ...books().expenses["e-2"]!, ...e2 } } });
  const went: Event = { type: "OrderConfirmationMoved", paperlessId: 51, fromExpenseId: "e-1", toExpenseId: "e-2" } as Event;

  it("MoveBill: e-1 goes and its order confirmation goes with the bill to e-2, beside one e-2 already holds", () => {
    const own = { paperlessId: 52, movedFrom: null, order: true as const };
    const { events, after } = run(withConfirmation([], { proofs: [own] }), move());
    expect(events).toContainEqual({ type: "ExpenseDeleted", expenseId: "e-1", billMovedTo: "e-2", byMoveOf: "b-1" });
    expect(events).toContainEqual(went);
    expect(after.expenses["e-2"]!.proofs).toEqual([own, { paperlessId: 51, movedFrom: "e-1", order: true }]);
    expect(after.expenses["e-1"]!.proofs).toEqual([]);
    // Paperless: its Expense ID is written again by the write-back every moved document gets (#119, documentJobs)
    const d = decide(withConfirmation(), move(), mickey, now);
    expect(d.ok && d.jobs).toContainEqual({ name: "paperless.setTags", data: { paperlessId: 51, addTags: [], removeTags: ["inbox"] } });
  });

  it("a payment proof never moves: e-1 holding one stays, with both its documents", () => {
    const paid = { paperlessId: 53, movedFrom: null };
    const { events, after } = run(withConfirmation([paid]), move());
    expect(types(events)).not.toContain("OrderConfirmationMoved");
    expect(types(events)).not.toContain("ExpenseDeleted");
    expect(after.expenses["e-1"]!.proofs).toEqual([{ paperlessId: 51, movedFrom: null, order: true }, paid]);
  });

  it("AnswerMerge: each invoice's order confirmation goes with its bill to the payment", () => {
    const payment = expense({ id: "e-9", amount: rupees(180000), mergeWith: ["e-1", "e-3"], bills: [bill({ id: "b-9", amount: rupees(180000), fulfilledOn: null })] });
    const e3 = expense({ id: "e-3", source: "document", bills: [invoice("b-3", { paperlessId: 42, confirmed: [] })] });
    const { events, after } = run({ newIds: [], links, expenses: { "e-1": invoiceOnly(), "e-3": e3, "e-9": payment } }, { type: "AnswerMerge", expenseId: "e-9", answer: "merge" });
    expect(events).toContainEqual({ ...went, toExpenseId: "e-9" });
    expect(after.expenses["e-9"]!.proofs).toEqual([{ paperlessId: 51, movedFrom: "e-1", order: true }]);
  });

  it("Undo of the delete puts the bill and its order confirmation back exactly", () => {
    const before = withConfirmation();
    const moved = run(before, move()).after;
    const { events, after } = run(moved, { type: "UndoDeleteExpense", expenseId: "e-1" });
    expect(events).toContainEqual({ type: "OrderConfirmationMoveUndone", paperlessId: 51, fromExpenseId: "e-2", toExpenseId: "e-1" });
    expect(after.expenses["e-1"]!.proofs).toEqual(before.expenses["e-1"]!.proofs);
    expect(after.expenses["e-2"]!.proofs ?? []).toEqual([]);
  });

  // fix round 1, P1: the move back can already return it (B goes too, leftBehind); it comes back once, still an order confirmation
  it("Undo after its holder's own bill moved on: the confirmation comes back once, by one path, still an order confirmation", () => {
    const b = expense({ id: "e-3", source: "document", bills: [invoice("b-3", { paperlessId: 42, confirmed: [] })] });
    const start: Slice = { ...withConfirmation(), expenses: { ...withConfirmation().expenses, "e-3": b } };
    const onB = run(start, move("b-1", "e-3")).after; // A goes, 51 to B
    const moved = run(onB, move("b-3", "e-2")).after; // B's own bill to the recorded payment; B keeps A's bill
    const { events, after } = run(moved, { type: "UndoDeleteExpense", expenseId: "e-1" });
    const about51 = events.filter((e) => "paperlessId" in e && e.paperlessId === 51);
    expect(about51).toHaveLength(1); // one line before Go ahead and in the result
    const copies = Object.values(after.expenses).flatMap((e) => (e.proofs ?? []).filter((p) => p.paperlessId === 51).map((p) => ({ on: e.id, ...p })));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ on: "e-1", order: true });
    expect(after.expenses["e-1"]!.proofs!.some(paysFor)).toBe(false);
  });

  it("apply never makes a second copy, nor one without its flag: it moves the one document, as the writer does", () => {
    const at = withConfirmation(); // 51 on e-1; a stale event names e-2 as where it is
    const after = apply(at, { type: "OrderConfirmationMoveUndone", paperlessId: 51, fromExpenseId: "e-2", toExpenseId: "e-1" });
    expect(Object.values(after.expenses).flatMap((e) => (e.proofs ?? []).filter((p) => p.paperlessId === 51))).toEqual([{ paperlessId: 51, movedFrom: null, order: true }]);
  });
});
