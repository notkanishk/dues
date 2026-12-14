import { describe, expect, it } from "vitest";
import { type Actor, apply, BILL_FIELDS, claimable, claimView, type Command, decide, deriveExpense, type Event, fileBlock, PAID_MORE_REASON_MAX, reasonCounts, type Slice } from "./core";

// Paid more than the bill (owner S4): claim the higher of the bill and the Payment; never the same money twice; never lose
// money silently. Pure core: expected values are written by hand from the brief's cases.
const mickey: Actor = { claimantId: "00000000-0000-7000-8000-00000000000a", roles: ["claimant"], via: "session" };
const now = new Date("2026-11-20T10:00:00Z");
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const REASON = "Driver charged a night fare";

const run = (slice: Slice, command: Command, newIds: string[] = []) => {
  const withIds = { ...slice, newIds };
  const decision = decide(withIds, command, mickey, now);
  return { decision, slice: decision.ok ? decision.events.reduce(apply, withIds) : slice };
};
const ok = (r: ReturnType<typeof run>) => {
  if (!r.decision.ok) throw new Error(`expected Ok, got ${JSON.stringify(r.decision)}`);
  return r;
};
/** A Payment of `payment` (Expense e-n) with its one Bill b-n read at `bill` from document 7n. */
const paid = (slice: Slice, n: number, payment: number, bill: number, kind: "shop" | "online" = "shop"): Slice => {
  const logged = ok(run(slice, { type: "LogExpense", kind, amount: rupees(payment), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Cab to the hardware market" }, [`e-${n}`, `b-${n}`])).slice;
  Object.assign(logged.expenses[`e-${n}`]!.bills[0]!, { paperlessId: 70 + n, kind: "invoice", amount: rupees(bill), fulfilledOn: "2026-11-19" });
  return logged;
};
const empty: Slice = { newIds: [], expenses: {} };
const reason = (paidMoreReason: string | null, billId = "b-1") => ({ type: "CorrectBill", billId, paidMoreReason }) as const;
const named = (slice: Slice, claimId = "c-1"): Slice => ({ ...slice, claims: { ...slice.claims, [claimId]: { ...slice.claims![claimId]!, name: "2026/November1" } } });
const drafted = (slice: Slice, ...billIds: string[]) => named(ok(run(slice, { type: "CreateClaim", billIds }, ["c-1"])).slice);
const submit = { type: "SubmitClaim", claimId: "c-1", submittedOn: "2026-11-25" } as const;
const reimburse = { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-05" } as const;
const lineOf = (slice: Slice, billId = "b-1") => claimView(slice, "c-1")!.lines.find((l) => l.billId === billId);
const reimbursed = (events: readonly Event[]) => events.filter((e) => e.type === "BillReimbursed").map((e) => e.type === "BillReimbursed" && [e.billId, e.amount.paise]);
const eventsOf = (r: ReturnType<typeof run>): readonly Event[] => (r.decision.ok ? r.decision.events : []);
const confirmAll = { type: "ConfirmFields", billId: "b-1", fields: BILL_FIELDS } as const;

// B: ₹350.00 paid for a ₹300.00 bill.
const paidMore = () => paid(empty, 1, 35000, 30000);
const withReason = () => ok(run(paidMore(), reason(REASON))).slice;
const sent = () => ok(run(drafted(withReason(), "b-1"), submit)).slice;

describe("Paid more than the bill (S4)", () => {
  it("a saved reason claims the Payment, remarked with the bill, the Payment and the reason; without one, the bill", () => {
    expect(claimable(paidMore().expenses["e-1"]!, "b-1")).toEqual({ amount: rupees(30000), remark: null });
    const { decision, slice } = run(paidMore(), reason(`  ${REASON} `));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [{ type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { paidMoreReason: { from: null, to: REASON }, paidMoreFor: { from: null, to: rupees(35000) } }, differs: false }],
    });
    expect(claimable(slice.expenses["e-1"]!, "b-1")).toEqual({ amount: rupees(35000), remark: `Bill ₹300.00; paid ₹350.00: ${REASON}` });
    expect(deriveExpense(slice.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    // null clears it: back to the bill's own amount
    const cleared = ok(run(slice, reason(null))).slice;
    expect(claimable(cleared.expenses["e-1"]!, "b-1").amount).toEqual(rupees(30000));
  });

  it("the reason is 1 to 80 characters once trimmed; blank or longer is refused", () => {
    expect(PAID_MORE_REASON_MAX).toBe(80);
    for (const bad of ["", "   ", "x".repeat(81), 7 as unknown as string])
      expect(run(paidMore(), reason(bad)).decision).toEqual({ ok: false, reason: "validation", field: "paidMoreReason" });
    expect(run(paidMore(), reason(` ${"x".repeat(80)} `)).decision.ok).toBe(true);
  });

  it("the claim line keeps its own remark first", () => {
    const remarked = ok(run(withReason(), { type: "CorrectBill", billId: "b-1", remarks: "Late-night run" })).slice;
    expect(lineOf(drafted(remarked, "b-1"))).toEqual({ billId: "b-1", expenseId: "e-1", amount: rupees(35000), remark: `Late-night run; Bill ₹300.00; paid ₹350.00: ${REASON}` });
  });

  it("Confirm bill is refused while the Payment is higher and no reason is saved; a single field's confirm is not", () => {
    expect(run(paidMore(), confirmAll).decision).toEqual({ ok: false, reason: "validation", field: "paidMoreReason" });
    expect(run(paidMore(), { type: "ConfirmFields", billId: "b-1", fields: ["total"] }).decision.ok).toBe(true);
    expect(run(withReason(), confirmAll).decision.ok).toBe(true);
  });

  it("case 1: a sent Bill stays at ₹350.00 when a ₹50.00 Bill moves onto its Expense, which then cannot claim the same money", () => {
    const { decision, slice: submitted } = ok(run(drafted(withReason(), "b-1"), submit));
    expect(decision.ok && decision.events).toContainEqual({ type: "PaidMoreSent", billId: "b-1", expenseId: "e-1", amount: rupees(5000) });
    expect(decision.ok && decision.events).toContainEqual(expect.objectContaining({ type: "ClaimSubmitted", total: rupees(35000) }));
    const moved = ok(run(paid(submitted, 2, 5000, 5000), { type: "MoveBill", billId: "b-2", toExpenseId: "e-1" })).slice;
    expect(lineOf(moved)).toEqual({ billId: "b-1", expenseId: "e-1", amount: rupees(35000), remark: `Bill ₹300.00; paid ₹350.00: ${REASON}` });
    // ₹350.00 paid, ₹350.00 already claimed: the ₹50.00 Bill is never filed on top of it
    expect(fileBlock(moved, "b-2")).toEqual({ reason: "over_payment", expenseId: "e-1", billIds: ["b-2"] });
    expect(reimbursed(eventsOf(run(moved, reimburse)))).toEqual([["b-1", 35000]]);
  });

  it("case 1b: a Bill sent at its own amount never rises on its sent Claim when its Expense's other Bill moves away", () => {
    const two = ok(run(paid(withReason(), 2, 5000, 5000), { type: "MoveBill", billId: "b-2", toExpenseId: "e-1" })).slice;
    const submitted = ok(run(drafted(two, "b-1"), submit)).slice;
    expect(lineOf(submitted)!.amount).toEqual(rupees(30000));
    const away = ok(run(submitted, { type: "MoveBill", billId: "b-2", toExpenseId: "e-2" })).slice;
    expect(lineOf(away)).toEqual({ billId: "b-1", expenseId: "e-1", amount: rupees(30000), remark: null });
  });

  it("case 2: ReturnBill on the sent Bill keeps ₹350.00 on its line, in the Refund expected and in what is reimbursed", () => {
    const { decision, slice } = ok(run(sent(), { type: "ReturnBill", billId: "b-1" }, ["r-1"]));
    expect(decision.ok && decision.events).toContainEqual({ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(35000), reason: "returned" });
    expect(lineOf(slice)!.amount).toEqual(rupees(35000));
    expect(deriveExpense(slice.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    expect(reimbursed(eventsOf(run(slice, reimburse)))).toEqual([["b-1", 35000]]);
  });

  it("recall: back on a draft, the Bill is claimed as its Expense now stands", () => {
    const recalled = ok(run(sent(), { type: "RecallClaim", claimId: "c-1" })).slice;
    expect(recalled.expenses["e-1"]!.bills[0]!.sentPaidMore ?? null).toBeNull();
    expect(lineOf(recalled)!.amount).toEqual(rupees(35000));
  });

  it("case 3: ₹305.00 paid, ₹300.00 bill, ₹5.00 written off: a saved reason claims only what the write-off left, never more than paid", () => {
    const order = paid(empty, 1, 30500, 30000, "online");
    const written = ok(run(order, { type: "CloseOrder", expenseId: "e-1", choice: "not_claiming" })).slice;
    expect(written.expenses["e-1"]!.writtenOff).toEqual(rupees(500));
    const saved = ok(run(written, reason(REASON))).slice;
    const e = saved.expenses["e-1"]!;
    expect(claimable(e, "b-1")).toEqual({ amount: rupees(30000), remark: null });
    expect(deriveExpense(e).openAmount).toEqual(rupees(0));
    // The write-off undone, the reason claims all that was paid.
    const undone = ok(run(saved, { type: "UndoCloseOrder", expenseId: "e-1" })).slice;
    expect(claimable(undone.expenses["e-1"]!, "b-1").amount).toEqual(rupees(30500));
  });

  it("case 4: the Payment corrected under a Bill on a draft lists its line's change, in the preview and the result", () => {
    const { decision } = run(drafted(withReason(), "b-1"), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(350000) });
    // The reason was given for ₹350.00: at ₹3,500.00 the line falls back to the bill (fix round 2, finding 1).
    expect(decision.ok && decision.events).toContainEqual({ type: "DraftLineChanged", billId: "b-1", expenseId: "e-1", claimId: "c-1", from: rupees(35000), to: rupees(30000) });
  });

  it("a reason counts only for the Payment it was given for: corrected, the bill is claimed and the gap stays open; corrected back, the reason counts again", () => {
    const raised = ok(run(withReason(), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(350000) })).slice;
    expect(claimable(raised.expenses["e-1"]!, "b-1")).toEqual({ amount: rupees(30000), remark: null });
    expect(deriveExpense(raised.expenses["e-1"]!).openAmount).toEqual(rupees(320000));
    // Confirm bill asks again: the saved reason was for another Payment.
    expect(run(raised, confirmAll).decision).toEqual({ ok: false, reason: "validation", field: "paidMoreReason" });
    // The same words saved again now cover ₹3,500.00.
    const resaid = run(raised, reason(REASON));
    expect(eventsOf(resaid)).toEqual([{ type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { paidMoreFor: { from: rupees(35000), to: rupees(350000) } }, differs: false }]);
    expect(claimable(resaid.slice.expenses["e-1"]!, "b-1").amount).toEqual(rupees(350000));
    const back = ok(run(raised, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(35000) })).slice;
    expect(claimable(back.expenses["e-1"]!, "b-1").amount).toEqual(rupees(35000));
    expect(deriveExpense(back.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });

  it("the read model says whether the saved reason still counts for the current Payment, so the screen asks again", () => {
    const bill = (slice: Slice) => slice.expenses["e-1"]!.bills[0]!;
    expect(reasonCounts(paidMore().expenses["e-1"]!, bill(paidMore()))).toBe(false); // none saved
    expect(reasonCounts(withReason().expenses["e-1"]!, bill(withReason()))).toBe(true);
    const raised = ok(run(withReason(), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(350000) })).slice;
    expect(reasonCounts(raised.expenses["e-1"]!, bill(raised))).toBe(false); // given for ₹350.00, the Payment is ₹3,500.00
  });

  it("recall lists each line whose amount moves from what was sent, down (case 1) and up (case 1b)", () => {
    const down = ok(run(paid(sent(), 2, 5000, 5000), { type: "MoveBill", billId: "b-2", toExpenseId: "e-1" })).slice;
    expect(eventsOf(run(down, { type: "RecallClaim", claimId: "c-1" }))).toContainEqual({ type: "DraftLineChanged", billId: "b-1", expenseId: "e-1", claimId: "c-1", from: rupees(35000), to: rupees(30000) });
    const two = ok(run(paid(withReason(), 2, 5000, 5000), { type: "MoveBill", billId: "b-2", toExpenseId: "e-1" })).slice;
    const up = ok(run(ok(run(drafted(two, "b-1"), submit)).slice, { type: "MoveBill", billId: "b-2", toExpenseId: "e-2" })).slice;
    expect(eventsOf(run(up, { type: "RecallClaim", claimId: "c-1" }))).toContainEqual({ type: "DraftLineChanged", billId: "b-1", expenseId: "e-1", claimId: "c-1", from: rupees(30000), to: rupees(35000) });
    // A recall that moves nothing lists nothing.
    expect(eventsOf(run(sent(), { type: "RecallClaim", claimId: "c-1" })).map((e) => e.type)).not.toContain("DraftLineChanged");
  });

  it("a typed correction that would complete Confirm bill without a needed reason is refused as Confirm bill is; one that leaves a field open is not", () => {
    const rest = { type: "ConfirmFields", billId: "b-1", fields: BILL_FIELDS.filter((f) => f !== "total") } as const;
    const almost = ok(run(paidMore(), rest)).slice;
    expect(run(almost, { type: "CorrectBill", billId: "b-1", amount: rupees(31000) }).decision).toEqual({ ok: false, reason: "validation", field: "paidMoreReason" });
    // With the reason in the same correction, or the bill matching the Payment, it goes through and confirms.
    expect(eventsOf(run(almost, { type: "CorrectBill", billId: "b-1", amount: rupees(31000), paidMoreReason: REASON }))).toContainEqual({ type: "FieldsConfirmed", billId: "b-1", expenseId: "e-1", fields: ["total"] });
    expect(run(almost, { type: "CorrectBill", billId: "b-1", amount: rupees(35000) }).decision.ok).toBe(true);
    // A field still open: the correction is never held.
    expect(run(paidMore(), { type: "CorrectBill", billId: "b-1", amount: rupees(31000) }).decision.ok).toBe(true);
  });

  it("a typed total that reopens an Order's used-up expected Bill needs no reason: judged on the Expense after the correction", () => {
    // Order paid ₹350.00; a ₹350.00 invoice (b-2) used its expected Bill (b-1) up; every field but the total confirmed.
    const logged = ok(run(empty, { type: "LogExpense", kind: "online", amount: rupees(35000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Soldering kit" }, ["e-1", "b-1"])).slice;
    const order = logged.expenses["e-1"]!;
    const expected = order.bills[0]!;
    const invoice = { ...expected, id: "b-2", kind: "invoice" as const, paperlessId: 71, fulfilledOn: "2026-11-21" };
    const split: Slice = { ...logged, expenses: { "e-1": { ...order, bills: [{ ...expected, cancelled: true, usedUp: true }, invoice] } } };
    const almost = ok(run(split, { type: "ConfirmFields", billId: "b-2", fields: BILL_FIELDS.filter((f) => f !== "total") })).slice;
    const events = eventsOf(ok(run(almost, { type: "CorrectBill", billId: "b-2", amount: rupees(30000) })));
    expect(events).toContainEqual({ type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" });
    expect(events).toContainEqual({ type: "FieldsConfirmed", billId: "b-2", expenseId: "e-1", fields: ["total"] });
  });

  it("a Reading never confirms, so it is never refused for a reason: a ₹300.00 total read on a ₹350.00 Payment is kept", () => {
    const rest = { type: "ConfirmFields", billId: "b-1", fields: BILL_FIELDS.filter((f) => f !== "total") } as const;
    const almost = ok(run(paid(empty, 1, 35000, 35000), rest)).slice;
    const intake: Actor = { ...mickey, via: "intake" };
    const decision = decide({ ...almost, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(30000) }, intake, now);
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillCorrected"]);
  });

  it("case 5: a second live Bill joining the Expense lists the draft line's drop back to the bill", () => {
    const { decision, slice } = run(paid(drafted(withReason(), "b-1"), 2, 2000, 2000), { type: "MoveBill", billId: "b-2", toExpenseId: "e-1" });
    expect(decision.ok && decision.events).toContainEqual({ type: "DraftLineChanged", billId: "b-1", expenseId: "e-1", claimId: "c-1", from: rupees(35000), to: rupees(30000) });
    expect(lineOf(slice)).toEqual({ billId: "b-1", expenseId: "e-1", amount: rupees(30000), remark: null });
  });

  it("a change that leaves the draft line as it was lists nothing", () => {
    const { decision } = run(drafted(withReason(), "b-1"), { type: "CorrectBill", billId: "b-1", remarks: "Late-night run" });
    expect(decision.ok && decision.events.map((e) => e.type)).not.toContain("DraftLineChanged");
  });

  it("case 6: a bill higher than the Payment is claimed at the bill, needs no reason, and nothing is blocked", () => {
    const billMore = paid(empty, 1, 30000, 35000);
    expect(claimable(billMore.expenses["e-1"]!, "b-1")).toEqual({ amount: rupees(35000), remark: null });
    expect(run(billMore, confirmAll).decision.ok).toBe(true);
    const { decision } = run(drafted(billMore, "b-1"), submit);
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["ClaimSubmitted"]);
  });
});
