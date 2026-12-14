import { describe, expect, it } from "vitest";
import { type Actor, apply, type BillState, claimable, claimView, decide, deriveExpense, type ExpenseState, MAKERSPACE, type Slice } from "./core";

// S4 (owner, 14 Dec 2026): paid more than the bill. A Bill that is its Expense's only live Bill, paid more than its total,
// with a reason saved, is claimed at the Payment (the higher of the two, never more than was paid), remarked
// "Bill ₹300.00; paid ₹350.00: <reason>". Without a reason it is claimed at its total, and the gap stays a Mismatch.
const mickey: Actor = { claimantId: "00000000-0000-7000-8000-00000000000a", roles: ["claimant"], via: "session" };
const now = new Date("2026-11-20T10:00:00Z");
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const REASON = "Driver charged a night fare";

const bill = (paise: number, more: Partial<BillState> = {}): BillState => ({
  id: "b-1", kind: "informal", amount: rupees(paise), billNo: null, billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 7,
  differs: false, remarks: null, cancelled: false, closedAs: null, fromBillId: null, claim: null, ...more,
});
const expense = (paid: number, bills: BillState[]): ExpenseState => ({
  id: "e-1", claimantId: mickey.claimantId, draft: false, closedReason: null, kind: "service", amount: rupees(paid), payee: "Radiator Springs Cabs",
  paidOn: "2026-11-19", whatFor: "Cab to the hardware market", fundId: MAKERSPACE, purposeId: null, paymentMethodId: null, bills, refunds: [],
  writtenOff: rupees(0), smallWriteOffs: [],
});
const slice = (e: ExpenseState): Slice => ({ newIds: [], expenses: { [e.id]: e } });
const run = (s: Slice, command: Parameters<typeof decide>[1]) => {
  const d = decide(s, command, mickey, now);
  return { d, s: d.ok ? d.events.reduce(apply, s) : s };
};

describe("S4: the Claimable amount is the higher of the bill and the Payment", () => {
  it("paid ₹350.00 for a ₹300.00 bill, with a reason: claimed ₹350.00, remarked in paise, Open amount ₹0.00", () => {
    const e = expense(35000, [bill(30000, { paidMoreReason: REASON })]);
    expect(claimable(e, "b-1")).toEqual({ amount: rupees(35000), remark: `Bill ₹300.00; paid ₹350.00: ${REASON}` });
    expect(deriveExpense(e).openAmount).toEqual(rupees(0));
    expect(deriveExpense(e).reason?.code).not.toBe("mismatch");
  });
  it("no reason yet: claimed at the bill, and the ₹50.00 stays in the Open amount, never lost silently", () => {
    const e = expense(35000, [bill(30000)]);
    expect(claimable(e, "b-1")).toEqual({ amount: rupees(30000), remark: null });
    expect(deriveExpense(e).openAmount).toEqual(rupees(5000));
  });
  it("the bill is higher: claimed at the bill, a reason or not; never more than the higher of the two", () => {
    for (const r of [null, REASON]) expect(claimable(expense(30000, [bill(35000, { paidMoreReason: r })]), "b-1")).toEqual({ amount: rupees(35000), remark: null });
  });
  it("equal: a reason left from before changes nothing", () => {
    expect(claimable(expense(30000, [bill(30000, { paidMoreReason: REASON })]), "b-1")).toEqual({ amount: rupees(30000), remark: null });
  });
  it("one of several Bills on a Payment: never claimed past its own total, so no money is claimed twice", () => {
    const e = expense(35000, [bill(20000, { paidMoreReason: REASON }), bill(10000, { id: "b-2" })]);
    expect(claimable(e, "b-1")).toEqual({ amount: rupees(20000), remark: null });
  });
  it("the claim form's line reads the higher amount; a remark of its own comes first", () => {
    const e = expense(35000, [bill(30000, { paidMoreReason: REASON, remarks: "Return trip", claim: "draft", claimId: "c-1" })]);
    const s: Slice = { ...slice(e), claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, status: "draft" } } };
    expect(claimView(s, "c-1")!.lines).toEqual([{ billId: "b-1", expenseId: "e-1", amount: rupees(35000), remark: `Return trip; Bill ₹300.00; paid ₹350.00: ${REASON}` }]);
  });
});

describe("S4: CorrectBill saves the reason", () => {
  it("trimmed, as the Claimant's own words: no 'differs from the document', no field confirmed", () => {
    const { d, s } = run(slice(expense(35000, [bill(30000)])), { type: "CorrectBill", billId: "b-1", paidMoreReason: `  ${REASON} ` });
    expect(d).toEqual({ ok: true, jobs: [], events: [{ type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { paidMoreReason: { from: null, to: REASON } }, differs: false }] });
    expect(s.expenses["e-1"]!.bills[0]!.paidMoreReason).toBe(REASON);
    expect(claimable(s.expenses["e-1"]!, "b-1").amount).toEqual(rupees(35000));
  });
  it("a blank or over-long reason is refused; null takes it away", () => {
    for (const r of ["", "   ", "x".repeat(81)]) expect(run(slice(expense(35000, [bill(30000)])), { type: "CorrectBill", billId: "b-1", paidMoreReason: r }).d).toMatchObject({ ok: false, reason: "validation", field: "paidMoreReason" });
    const { s } = run(slice(expense(35000, [bill(30000, { paidMoreReason: REASON })])), { type: "CorrectBill", billId: "b-1", paidMoreReason: null });
    expect(claimable(s.expenses["e-1"]!, "b-1")).toEqual({ amount: rupees(30000), remark: null });
  });
});
