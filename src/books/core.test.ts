import { beforeEach, describe, expect, it } from "vitest";
import { formatRupees, type Money } from "@/src/money/money";
import { retagJob } from "@/test/retag";
import {
  type Actor,
  apply,
  type BillState,
  claimable,
  claimLine,
  CLOSE_REASONS,
  closeChoices,
  type Command,
  decide,
  deriveBill,
  deriveExpense,
  deriveRefund,
  draftMisfit,
  type Event,
  type ExpenseState,
  fileBlock,
  orderPage,
  shownBill,
  MAKERSPACE,
  moneyWords,
  NO_LINKS,
  claimView,
  linesDigest,
  coverable,
  type ClaimStatus,
  type Slice,
} from "./core";
import { notices } from "./reminders";

// Pure core: no database. Expected values are written by hand from the spec scenarios.
const mickey: Actor = { claimantId: "00000000-0000-7000-8000-00000000000a", roles: ["claimant"], via: "session" };
/** An admin acting on Mickey's books. */
const minnie: Actor = { claimantId: "00000000-0000-7000-8000-0000000000ad", roles: ["claimant", "admin"], via: "session" };
const now = new Date("2026-11-20T10:00:00Z");
const fresh: Slice = { newIds: ["e-1", "b-1"], expenses: {} };
const rupees = (paise: number) => ({ paise, currency: "INR" as const });

const logExpense = (kind: "online" | "shop" | "service", paise: number) =>
  ({ type: "LogExpense", kind, amount: rupees(paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar" }) as const;

describe("decide LogExpense", () => {
  it("opens an online Expense with one expected Bill for the full Payment", () => {
    const result = decide(fresh, logExpense("online", 129900), mickey, now);
    expect(result).toEqual({
      ok: true,
      jobs: [],
      events: [
        {
          type: "ExpenseLogged",
          expenseId: "e-1",
          claimantId: mickey.claimantId,
          kind: "online",
          amount: rupees(129900),
          paidOn: "2026-11-19",
          payee: "Gizmo Parts Bazaar",
          vendor: null,
          payback: false,
          orderRef: null,
          whatFor: null,
          fundId: MAKERSPACE,
          purposeId: null,
          paymentMethodId: null,
          upiRef: null,
          notes: null,
          source: "manual",
        },
        { type: "BillAdded", billId: "b-1", expenseId: "e-1", kind: null, amount: rupees(129900), fulfilledOn: null, description: null, remarks: null, fromBillId: null },
      ],
    });
  });

  it("opens a shop Expense of ₹250.00 with one Fulfilled Bill of ₹250.00", () => {
    const result = decide(fresh, logExpense("shop", 25000), mickey, now);
    expect(result.ok && result.events[1]).toEqual({
      type: "BillAdded",
      billId: "b-1",
      expenseId: "e-1",
      kind: null,
      amount: rupees(25000),
      fulfilledOn: "2026-11-19",
      description: null,
      remarks: null,
      fromBillId: null,
    });
  });

  it("opens a service Expense with its Bill already Fulfilled too", () => {
    const result = decide(fresh, logExpense("service", 4000), mickey, now);
    expect(result.ok && result.events[1]).toMatchObject({ fulfilledOn: "2026-11-19" });
  });

  it.each([
    ["a zero amount", { amount: rupees(0) }, "amount"],
    ["a negative amount", { amount: rupees(-100) }, "amount"],
    ["fractional paise", { amount: rupees(10.5) }, "amount"],
    ["an unknown kind", { kind: "barter" }, "kind"],
    ["a date that does not exist", { paidOn: "2026-02-30" }, "paidOn"],
    ["a month that does not exist", { paidOn: "2026-13-01" }, "paidOn"],
    ["a date in another format", { paidOn: "19/11/2026" }, "paidOn"],
  ])("refuses %s as validation", (_, change, field) => {
    const command = { ...logExpense("online", 100), ...change } as never;
    expect(decide(fresh, command, mickey, now)).toEqual({ ok: false, reason: "validation", field });
  });
});

// Entry without a bill (expense-tracking "Entry without a bill"; FUNCTIONAL W1). Figures from the spec scenarios.
describe("decide LogNoBillEntry", () => {
  const cashLinks: Slice = { ...fresh, links: { funds: {}, purposes: {}, paymentMethods: { "pm-cash": { archived: false } }, fallback: { fundId: MAKERSPACE, purposeId: null } } };
  const cashRide = {
    type: "LogNoBillEntry",
    kind: "service",
    amount: rupees(6000),
    paidOn: "2026-11-20",
    whatFor: "Auto to hardware market",
    paymentMethodId: "pm-cash",
  } as const;
  const entry = () => run(cashLinks, cashRide, ["e-1", "b-1"]).slice;
  const correct = (change: object) => ({ type: "CorrectExpense", expenseId: "e-1", ...change }) as Command;

  it("Cash ride: ₹60.00 \"Auto to hardware market\" is an open Expense paid Cash, kind service, with one ready No bill of ₹60.00, remarks \"No bill (cash)\"", () => {
    const { decision, slice } = run(cashLinks, cashRide, ["e-1", "b-1"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [], // no Invoice waiting, no review, no matching: nothing follows
      events: [
        {
          type: "ExpenseLogged",
          expenseId: "e-1",
          claimantId: mickey.claimantId,
          kind: "service",
          amount: rupees(6000),
          paidOn: "2026-11-20",
          payee: null,
          vendor: null,
          payback: false,
          orderRef: null,
          whatFor: "Auto to hardware market",
          fundId: MAKERSPACE,
          purposeId: null,
          paymentMethodId: "pm-cash",
          upiRef: null,
          notes: null,
          source: "manual",
        },
        // Fulfilled on the day paid; its line on the form is the Expense's What for (decision 47), so no copy of it here.
        { type: "BillAdded", billId: "b-1", expenseId: "e-1", kind: "no_bill", amount: rupees(6000), fulfilledOn: "2026-11-20", description: null, remarks: "No bill (cash)", fromBillId: null },
      ],
    });
    // Straight into Ready to file; never bill missing, so never in Waiting for invoice.
    expect(deriveExpense(slice.expenses["e-1"]!)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: ["ready"] });
  });

  it("takes the Vendor/payee, the Payback flag and its own remarks, trimmed; a blank remark is refused, none starts as \"No bill (cash)\"", () => {
    // A Payback's payee joins the names and is its Orderer (SPEC-people §1)
    const { decision } = run(cashLinks, { ...cashRide, payee: "Auto", payback: true, remarks: " No bill (auto fare) " }, ["e-1", "b-1", "p-1"]);
    expect(decision).toMatchObject({ ok: true, events: [{ type: "PersonAdded", personId: "p-1", name: "Auto" }, { payee: "Auto", payback: true, ordererId: "p-1" }, { remarks: "No bill (auto fare)" }] });
    for (const remarks of ["", "   "]) expect(run(cashLinks, { ...cashRide, remarks }, ["e-1", "b-1"]).decision).toEqual({ ok: false, reason: "validation", field: "remarks" });
    expect(run(cashLinks, { ...cashRide, remarks: 7 } as never, ["e-1", "b-1"]).decision).toEqual({ ok: false, reason: "validation", field: "remarks" });
  });

  it("the Vendor is the payee unless Payback, when there is none (FUNCTIONAL §1)", () => {
    expect(run(cashLinks, { ...cashRide, payee: "Auto" }, ["e-1", "b-1"]).decision).toMatchObject({ ok: true, events: [{ payee: "Auto", vendor: "Auto" }, {}] });
    expect(run(cashLinks, { ...cashRide, payee: "Auto", payback: true }, ["e-1", "b-1", "p-1"]).decision).toMatchObject({ ok: true, events: [{ type: "PersonAdded" }, { payee: "Auto", vendor: null }, {}] });
    expect(run(cashLinks, cashRide, ["e-1", "b-1"]).decision).toMatchObject({ ok: true, events: [{ payee: null, vendor: null }, {}] });
  });

  it("Nothing to match or review: a bill number, GSTIN, order reference, UPI reference or document sent with it is never recorded", () => {
    const smuggled = { ...cashRide, billNo: "INV-7", gstin: "22AAAAA0000A1Z5", orderRef: "402-1", upiRef: "123456789012", paperlessId: 7 } as never;
    const { decision, slice } = run(cashLinks, smuggled, ["e-1", "b-1"]);
    expect(decision).toMatchObject({ ok: true, events: [{ orderRef: null, upiRef: null }, { kind: "no_bill" }] });
    expect(slice.expenses["e-1"]!.bills[0]).toMatchObject({ billNo: null, paperlessId: null, kind: "no_bill" });
  });

  it.each([
    ["a zero amount", { amount: rupees(0) }, "amount"],
    ["fractional paise", { amount: rupees(10.5) }, "amount"],
    ["an unknown kind", { kind: "barter" }, "kind"],
    ["a date that does not exist", { paidOn: "2026-02-30" }, "paidOn"],
    ["no date", { paidOn: undefined }, "paidOn"],
    ["a What for that is not text", { whatFor: 7 }, "whatFor"],
    ["a payee that is not text", { payee: 7 }, "payee"],
    ["a Payback flag that is not true or false", { payback: "yes" }, "payback"],
  ])("refuses %s as validation", (_, change, field) => {
    expect(run(cashLinks, { ...cashRide, ...change } as never, ["e-1", "b-1"]).decision).toEqual({ ok: false, reason: "validation", field });
  });

  it("an archived Payment method is validation; one not the Claimant's own is not_found, a built-in name included", () => {
    const archived: Slice = { ...cashLinks, links: { ...cashLinks.links!, paymentMethods: { "pm-cash": { archived: true } } } };
    expect(run(archived, cashRide, ["e-1", "b-1"]).decision).toEqual({ ok: false, reason: "validation", field: "paymentMethodId" });
    for (const paymentMethodId of ["pm-theirs", "constructor", "__proto__"])
      expect(run(cashLinks, { ...cashRide, paymentMethodId }, ["e-1", "b-1"]).decision, paymentMethodId).toEqual({ ok: false, reason: "not_found" });
  });

  it("Editable until submitted: the amount ₹60.00 → ₹70.00 changes the Payment and its No bill together, ready or on a draft Claim", () => {
    for (const claim of [null, "draft"] as const) {
      const slice = entry();
      slice.expenses["e-1"]!.bills[0]!.claim = claim;
      const { decision, slice: after } = run(slice, correct({ amount: rupees(7000) }));
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "ExpenseCorrected", expenseId: "e-1", changes: { amount: { from: rupees(6000), to: rupees(7000) } } },
          { type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { amount: { from: rupees(6000), to: rupees(7000) } }, differs: false },
        ],
      });
      expect(deriveExpense(after.expenses["e-1"]!)).toMatchObject({ openAmount: rupees(0), reason: claim ? { code: "in_claim" } : { code: "ready_to_file" } });
    }
  });

  it("Editable until submitted: the date 20 → 19 Nov moves its No bill's Fulfilled date too; with the amount, in one Bill correction", () => {
    const { decision, slice } = run(entry(), correct({ paidOn: "2026-11-19" }));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "ExpenseCorrected", expenseId: "e-1", changes: { paidOn: { from: "2026-11-20", to: "2026-11-19" } } },
        { type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { fulfilledOn: { from: "2026-11-20", to: "2026-11-19" } }, differs: false },
      ],
    });
    expect(slice.expenses["e-1"]!.bills[0]).toMatchObject({ fulfilledOn: "2026-11-19" });
    expect(run(entry(), correct({ amount: rupees(7000), paidOn: "2026-11-19" })).decision).toMatchObject({
      ok: true,
      events: [{}, { type: "BillCorrected", changes: { amount: { from: rupees(6000), to: rupees(7000) }, fulfilledOn: { from: "2026-11-20", to: "2026-11-19" } } }],
    });
  });

  it("Edit blocked after submission: on a submitted Claim its amount, date, payee, Payment method and remarks are locked", () => {
    const slice = entry();
    slice.expenses["e-1"]!.bills[0]!.claim = "submitted";
    for (const change of [{ paidOn: "2026-11-19" }, { payee: "Auto" }, { paymentMethodId: null }])
      expect(run(slice, correct(change)).decision, JSON.stringify(change)).toEqual({ ok: false, reason: "locked" });
    // The amount is corrected (owner N10): the sent No bill stays as sent, the difference a Mismatch.
    const corrected = run(slice, correct({ amount: rupees(7000) }));
    expect(corrected.decision.ok && corrected.decision.events.map((e) => e.type)).toEqual(["ExpenseCorrected"]);
    expect(corrected.slice.expenses["e-1"]!.bills[0]!.amount).toEqual(rupees(6000));
    for (const change of [{ amount: rupees(7000) }, { remarks: "No bill (auto)" }])
      expect(run(slice, { type: "CorrectBill", billId: "b-1", ...change }).decision, JSON.stringify(change)).toEqual({ ok: false, reason: "locked" });
  });

  it("an Order's leftover No bill does not follow its Payment: only an entry's own No bill, the whole of its Payment, does", () => {
    const leftover = run(order(100000), { type: "CloseOrder", billId: "b-1", choice: "claim_without_bill" }, ["b-2"]).slice;
    const { decision } = run(leftover, correct({ amount: rupees(110000) }));
    expect(decision).toMatchObject({ ok: true, events: [{ type: "ExpenseCorrected" }] });
    expect(decision.ok && decision.events).toHaveLength(1);
  });
});

describe("apply and derivation", () => {
  const afterLog = (kind: "online" | "shop") => {
    const result = decide(fresh, logExpense(kind, 25000), mickey, now);
    if (!result.ok) throw new Error("expected Ok");
    return result.events.reduce(apply, fresh).expenses["e-1"]!;
  };

  // Property-style (design §1): for every valid LogExpense, folding apply over its events gives the state the shell stores.
  it("folding apply over the emitted events reproduces the stored state, for any valid LogExpense", () => {
    const kinds = ["online", "shop", "service"] as const;
    const dates = ["2024-02-29", "2026-01-01", "2026-11-19", "2026-11-20"]; // the last is today: a later date is refused (S3)
    const amounts = [1, 99, 25000, 129900, 9_999_999_99];
    for (const kind of kinds)
      for (const paidOn of dates)
        for (const paise of amounts) {
          const command = { type: "LogExpense", kind, amount: rupees(paise), paidOn } as const;
          const result = decide(fresh, command, mickey, now);
          if (!result.ok) throw new Error(`refused ${JSON.stringify(command)}`);
          expect(result.events.reduce(apply, fresh)).toEqual({
            newIds: ["e-1", "b-1"],
            expenses: {
              "e-1": {
                id: "e-1",
                claimantId: mickey.claimantId,
                draft: false,
                closedReason: null,
                kind,
                amount: rupees(paise),
                payee: null,
                paidOn,
                whatFor: null,
                fundId: MAKERSPACE,
                purposeId: null,
                paymentMethodId: null,
                refunds: [],
                writtenOff: rupees(0), smallWriteOffs: [],
                bills: [
                  {
                    id: "b-1",
                    kind: null,
                    amount: rupees(paise),
                    billNo: null,
                    billDate: null,
                    fulfilledOn: kind === "online" ? null : paidOn,
                    paperlessId: null,
                    differs: false,
                    remarks: null,
                    cancelled: false,
                    closedAs: null,
                    fromBillId: null,
                    claim: null,
                  },
                ],
              },
            },
          });
        }
  });

  it("folds a logged online Expense into an open Expense with an expected Bill", () => {
    const expense = afterLog("online");
    expect(deriveExpense(expense)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "awaiting_goods" }, bills: ["expected"] });
    expect(expense.bills.map(deriveBill)).toEqual(["expected"]);
  });

  it("a Fulfilled Bill without a document is not ready", () => {
    expect(afterLog("shop").bills.map(deriveBill)).toEqual(["expected"]);
  });

  const expense = (paise: number, bills: number[], refunds: { paise: number; received: boolean }[] = []): ExpenseState => ({
    id: "e-1",
    claimantId: mickey.claimantId,
    draft: false,
    closedReason: null,
    kind: "online",
    amount: rupees(paise),
    payee: null,
    paidOn: "2026-11-19",
    whatFor: null,
    fundId: MAKERSPACE,
    purposeId: null,
    paymentMethodId: null,
    bills: bills.map((b, i) => ({
      id: `b-${i}`,
      kind: "invoice",
      amount: rupees(b),
      fulfilledOn: "2026-11-19",
      paperlessId: 7,
      billNo: null,
      billDate: null,
      differs: false,
      remarks: null,
      cancelled: false,
      closedAs: null,
      fromBillId: null,
      claim: null,
    })),
    refunds: refunds.map((r) => ({ id: "r", billId: null, amount: rupees(r.paise), reason: "cancelled", received: r.received, writtenOff: false })),
    writtenOff: rupees(0), smallWriteOffs: [],
  });

  it("Partly covered: Payment ₹1,000.00, one Bill ₹400.00 → Open amount ₹600.00", () => {
    expect(deriveExpense(expense(100000, [40000])).openAmount).toEqual(rupees(60000));
  });

  it("Bills and Refunds together: ₹1,000.00 − ₹700.00 − ₹300.00 → ₹0.00", () => {
    expect(deriveExpense(expense(100000, [70000], [{ paise: 30000, received: true }])).openAmount).toEqual(rupees(0));
  });

  it("Exact in paise: ₹100.05 − ₹100.04 → exactly 1 paise", () => {
    expect(deriveExpense(expense(10005, [10004])).openAmount).toEqual(rupees(1));
  });

  it("stays open while the Open amount is zero but a Bill is not reimbursed", () => {
    expect(deriveExpense(expense(100000, [100000])).status).toBe("open");
  });

  it("a cancelled Bill no longer covers the Payment (its expected Refund does): refund owed, not awaiting goods", () => {
    const e = expense(100000, [100000], [{ paise: 100000, received: false }]);
    e.bills[0] = { ...e.bills[0]!, cancelled: true, fulfilledOn: null, paperlessId: null };
    expect(deriveExpense(e)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" }, bills: ["cancelled"] });
  });

  it("a ready Bill is Fulfilled and has its document", () => {
    expect(deriveBill(expense(100, [100]).bills[0]!)).toBe("ready");
  });

  it("draft and closed come from the stored facts", () => {
    expect(deriveExpense({ ...expense(100, []), draft: true }).status).toBe("draft");
    expect(deriveExpense({ ...expense(100, []), closedReason: "written_off" }).status).toBe("closed");
  });
});

// "Why an Expense is open" and the Bill lifecycle (expense-tracking spec), derived on read (design D3).
describe("why an Expense is open", () => {
  type BillFacts = Partial<BillState> & { paise: number };
  const bill = ({ paise, ...facts }: BillFacts, i = 0): BillState => ({
    id: `b-${i}`,
    kind: "invoice",
    amount: rupees(paise),
    fulfilledOn: "2026-11-19",
    paperlessId: 7,
    billNo: null,
    billDate: null,
    differs: false,
    remarks: null,
    cancelled: false,
    closedAs: null,
    fromBillId: null,
    claim: null,
    ...facts,
  });
  const facts = (paise: number, bills: BillFacts[], more: Partial<ExpenseState> = {}): ExpenseState => ({
    id: "e-1",
    claimantId: mickey.claimantId,
    draft: false,
    closedReason: null,
    kind: "online",
    amount: rupees(paise),
    payee: null,
    paidOn: "2026-11-19",
    whatFor: null,
    fundId: MAKERSPACE,
    purposeId: null,
    paymentMethodId: null,
    bills: bills.map(bill),
    refunds: [],
    writtenOff: rupees(0), smallWriteOffs: [],
    ...more,
  });
  const reasonOf = (e: ExpenseState) => deriveExpense(e).reason;

  it("Awaiting goods: an online Expense with an expected Bill", () => {
    expect(reasonOf(facts(129900, [{ paise: 129900, kind: null, fulfilledOn: null, paperlessId: null }]))).toEqual({
      code: "awaiting_goods",
    });
  });

  it("Refund owed: no Bill expected and a Refund expected", () => {
    const e = facts(100000, [{ paise: 70000 }], { refunds: [{ id: "r", billId: null, amount: rupees(30000), reason: "cancelled", received: false, writtenOff: false }] });
    expect(reasonOf(e)).toEqual({ code: "refund_owed" });
  });

  it("awaiting goods comes before refund owed", () => {
    const e = facts(100000, [{ paise: 70000, fulfilledOn: null, paperlessId: null }], {
      refunds: [{ id: "r", billId: null, amount: rupees(30000), reason: "cancelled", received: false, writtenOff: false }],
    });
    expect(reasonOf(e)).toEqual({ code: "awaiting_goods" });
  });

  it("Bill missing: a Bill is Fulfilled and has no document", () => {
    expect(reasonOf(facts(25000, [{ paise: 25000, kind: null, paperlessId: null }]))).toEqual({ code: "bill_missing" });
  });

  it("refund owed comes before bill missing", () => {
    const e = facts(100000, [{ paise: 70000, paperlessId: null }], { refunds: [{ id: "r", billId: null, amount: rupees(30000), reason: "cancelled", received: false, writtenOff: false }] });
    expect(reasonOf(e)).toEqual({ code: "refund_owed" });
  });

  it("No bill is never bill missing: a Fulfilled no-bill Bill without a document", () => {
    const reason = reasonOf(facts(6000, [{ paise: 6000, kind: "no_bill", paperlessId: null }]));
    expect(reason).not.toEqual({ code: "bill_missing" });
  });

  it("a cancelled Bill without a document is not bill missing", () => {
    const e = facts(100000, [{ paise: 60000, claim: "submitted" }, { paise: 40000, paperlessId: null, cancelled: true }], {
      refunds: [{ id: "r", billId: null, amount: rupees(40000), reason: "cancelled", received: true, writtenOff: false }],
    });
    expect(deriveExpense(e)).toMatchObject({ status: "open", reason: { code: "in_claim" } });
  });

  it("Mismatch: nothing expected and Bills plus Refunds ₹50.00 short of the Payment → \"mismatch ₹50.00\", at once", () => {
    // Derivation takes no clock, so nothing can make it wait.
    const e = facts(100000, [{ paise: 70000 }], { refunds: [{ id: "r", billId: null, amount: rupees(25000), reason: "cancelled", received: true, writtenOff: false }] });
    const reason = reasonOf(e);
    expect(reason).toEqual({ code: "mismatch", amount: rupees(5000) });
    expect(reason?.code === "mismatch" && formatRupees(reason.amount)).toBe("₹50.00");
  });

  it("Overpaid: Bills ₹50.00 over the Payment → mismatch keeps the signed amount, −₹50.00", () => {
    expect(reasonOf(facts(100000, [{ paise: 105000 }]))).toEqual({ code: "mismatch", amount: rupees(-5000) });
  });

  it("bill missing comes before mismatch", () => {
    expect(reasonOf(facts(100000, [{ paise: 95000, paperlessId: null }]))).toEqual({ code: "bill_missing" });
  });

  it("Written off: Payment ₹1,000.00, a Bill of ₹730.00 and ₹270.00 written off → Open amount ₹0.00, no mismatch", () => {
    const e = facts(100000, [{ paise: 73000 }], { writtenOff: rupees(27000) });
    expect(deriveExpense(e).openAmount).toEqual(rupees(0));
    expect(reasonOf(e)).not.toMatchObject({ code: "mismatch" });
  });

  it("In claim: all Bills covered and one claimed, not reimbursed", () => {
    const e = facts(100000, [{ paise: 60000, claim: "submitted" }, { paise: 40000, claim: "reimbursed" }]);
    expect(deriveExpense(e)).toEqual({
      status: "open",
      openAmount: rupees(0),
      reason: { code: "in_claim" },
      bills: ["claimed", "reimbursed"],
    });
  });

  it("mismatch comes before in claim: its one Bill on a draft Claim but ₹50.00 short", () => {
    expect(reasonOf(facts(100000, [{ paise: 95000, claim: "draft" }]))).toEqual({ code: "mismatch", amount: rupees(5000) });
  });

  it("In claim from the moment a Bill is added to a draft Claim", () => {
    expect(reasonOf(facts(100000, [{ paise: 100000, claim: "draft" }]))).toEqual({ code: "in_claim" });
  });

  it("Ready to file: open, its one Bill ready, Open amount ₹0.00 and nothing on a Claim", () => {
    expect(deriveExpense(facts(100000, [{ paise: 100000 }]))).toEqual({
      status: "open",
      openAmount: rupees(0),
      reason: { code: "ready_to_file" },
      bills: ["ready"],
    });
  });

  it("Ready to file: a cancelled remainder whose Refund is in does not hold it back", () => {
    const e = facts(100000, [{ paise: 70000 }, { paise: 30000, cancelled: true, fulfilledOn: null, paperlessId: null }], {
      refunds: [{ id: "r", billId: null, amount: rupees(30000), reason: "cancelled", received: true, writtenOff: false }],
    });
    expect(reasonOf(e)).toEqual({ code: "ready_to_file" });
  });

  it("Ready to file: one Bill reimbursed and one ready, Open amount ₹0.00 → a reimbursed Bill does not hold it back", () => {
    expect(deriveExpense(facts(100000, [{ paise: 60000, claim: "reimbursed" }, { paise: 40000 }]))).toEqual({
      status: "open",
      openAmount: rupees(0),
      reason: { code: "ready_to_file" },
      bills: ["reimbursed", "ready"],
    });
  });

  it("mismatch comes before ready to file: its one Bill ready but ₹50.00 short", () => {
    expect(reasonOf(facts(100000, [{ paise: 95000 }]))).toEqual({ code: "mismatch", amount: rupees(5000) });
  });

  it("in claim comes before ready to file: one Bill ready and one on a draft Claim → in claim", () => {
    expect(reasonOf(facts(100000, [{ paise: 60000 }, { paise: 40000, claim: "draft" }]))).toEqual({ code: "in_claim" });
  });

  // The one case still without a reason: none of the six applies. Named in the report for the owner.
  it("no reason: a blank Bill amount with nothing expected → open with no Open amount and reason null", () => {
    const e = facts(100000, [{ paise: 0 }]);
    e.bills[0]!.amount = null;
    expect(deriveExpense(e)).toEqual({ status: "open", openAmount: null, reason: null, bills: ["ready"] });
  });

  it("Not settled while a Bill is unreimbursed: Open amount zero, one Bill claimed → open", () => {
    expect(deriveExpense(facts(100000, [{ paise: 100000, claim: "submitted" }])).status).toBe("open");
  });

  it("Settling: Open amount zero and every Bill reimbursed or cancelled → settled", () => {
    const e = facts(100000, [{ paise: 70000, claim: "reimbursed" }, { paise: 30000, cancelled: true }], {
      refunds: [{ id: "r", billId: null, amount: rupees(30000), reason: "cancelled", received: true, writtenOff: false }],
    });
    expect(deriveExpense(e)).toEqual({ status: "settled", openAmount: rupees(0), reason: null, bills: ["reimbursed", "cancelled"] });
  });

  it("Expected Refund blocks settled: stays open with reason refund owed", () => {
    const e = facts(100000, [{ paise: 70000, claim: "reimbursed" }, { paise: 30000, cancelled: true }], {
      refunds: [{ id: "r", billId: null, amount: rupees(30000), reason: "cancelled", received: false, writtenOff: false }],
    });
    expect(deriveExpense(e)).toMatchObject({ status: "open", reason: { code: "refund_owed" } });
  });
});

describe("Bill lifecycle", () => {
  const bill = (facts: Partial<BillState>): BillState => ({
    id: "b-1",
    kind: "invoice",
    amount: rupees(80000),
    fulfilledOn: null,
    paperlessId: null,
    billNo: null,
    billDate: null,
    differs: false,
    remarks: null,
    cancelled: false,
    closedAs: null,
    fromBillId: null,
    claim: null,
    ...facts,
  });

  it.each([
    ["Fulfilled without document → expected", { fulfilledOn: "2026-11-19" }, "expected"],
    ["Document without fulfilment → expected", { paperlessId: 7 }, "expected"],
    ["Ready needs both", { fulfilledOn: "2026-11-19", paperlessId: 7 }, "ready"],
    ["a no-bill Bill is ready without a document", { kind: "no_bill", fulfilledOn: "2026-11-19" }, "ready"],
    ["Added to a draft Claim → claimed", { fulfilledOn: "2026-11-19", paperlessId: 7, claim: "draft" }, "claimed"],
    ["On a submitted Claim → claimed", { fulfilledOn: "2026-11-19", paperlessId: 7, claim: "submitted" }, "claimed"],
    ["Reimbursed", { fulfilledOn: "2026-11-19", paperlessId: 7, claim: "reimbursed" }, "reimbursed"],
    ["Cancelled before fulfilment", { cancelled: true }, "cancelled"],
  ] as const)("%s", (_, facts, status) => {
    expect(deriveBill(bill(facts))).toBe(status);
  });

  it("Remove from draft: a claimed Bill taken off its draft Claim returns to ready", () => {
    const onDraft = bill({ fulfilledOn: "2026-11-19", paperlessId: 7, claim: "draft" });
    expect(deriveBill(onDraft)).toBe("claimed");
    expect(deriveBill({ ...onDraft, claim: null })).toBe("ready");
  });
});

describe("Refund lifecycle", () => {
  it("expected until its money is back, then received", () => {
    const refund = { id: "r-1", billId: null, amount: rupees(30000), reason: "cancelled", received: false, writtenOff: false } as const;
    expect(deriveRefund(refund)).toBe("expected");
    expect(deriveRefund({ ...refund, received: true })).toBe("received");
  });
});

// Property (design §1): for any slice, Open amount = Payment − Σ Bills − Σ Refunds − written off (null while any is blank),
// and an Expense that is neither draft nor closed is settled ⇔ Open amount zero ∧ every Refund received (but a partial
// Refund claimed in full, history only) ∧ every Bill reimbursed or cancelled.
describe("Open amount and settled invariants, for any generated slice", () => {
  // ponytail: a seeded generator instead of a property-testing dependency; same seed, same 2,000 slices.
  // SEED_SEQUENCE tries another seed: every counter below should be met by any. Each test starts from it, so one run alone
  // (-t) meets the same sequences as the whole file.
  const SEED = Number(process.env.SEED_SEQUENCE ?? 0x5eed);
  let seed = SEED;
  beforeEach(() => {
    seed = SEED;
  });
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const paise = () => next() % 10_000_000; // up to ₹1,00,000.00
  const pick = <T>(xs: readonly T[]) => xs[next() % xs.length]!;
  const many = <T>(make: () => T) => Array.from({ length: next() % 5 }, make);
  const maybeBlank = (p: number) => (next() % 10 === 0 ? null : rupees(p)); // one amount in ten left blank

  it("hold in integer paise for 2,000 slices, blank amounts included", () => {
    const seen = { settled: 0, openAtZero: 0, blank: 0, receivedDiffers: 0, net: 0, full: 0, shortfall: 0 };
    for (let n = 0; n < 2000; n++) {
      const bills = many(
        (): BillState => ({
          id: `b-${next() % 4}`,
          kind: pick(["invoice", "no_bill", null] as const),
          amount: maybeBlank(paise()),
          fulfilledOn: pick(["2026-11-19", null]),
          paperlessId: pick([7, null]),
          billNo: null,
          billDate: null,
          differs: false,
          remarks: null,
          cancelled: pick([false, false, true]),
          closedAs: null,
          fromBillId: null,
          // Now and then a shortfall's No bill (A3b): a Bill like any other in the sums.
          ...(next() % 8 === 0 && { kind: "no_bill" as const, fromRefundId: "r-short" }),
          claim: pick([null, "draft", "submitted", "reimbursed", "reimbursed"] as const),
        }),
      );
      // A received Refund has what actually came back: half the time the expected amount, else more or less (A3).
      const refunds = many(() => {
        const expected = paise();
        const received = pick([true, true, false]);
        const back = received ? rupees(pick([expected, expected, Math.max(1, expected - (next() % 5000)), expected + (next() % 5000)])) : undefined;
        // A third are partial Refunds on a Bill (O4), claimed net, in full, or net by default.
        const partial = bills.length > 0 && next() % 3 === 0;
        const on = partial ? { billId: pick(bills).id, reason: "partial" as const, claimAs: pick(["net", "full", null] as const) } : { billId: null, reason: "cancelled" as const };
        return { id: "r", ...on, amount: rupees(expected), received, ...(back && { receivedAmount: back }), writtenOff: received ? false : pick([false, false, false, true]) };
      });
      const counted = (r: (typeof refunds)[number]) => (r.receivedAmount ?? r.amount).paise;
      // O4, worked out here: a partial Refund claimed in full is outside Dues; any other partial Refund on a Bill comes off
      // that Bill's claimable amount, and counts as a Refund like any other.
      const inFull = (r: (typeof refunds)[number]) => r.reason === "partial" && "claimAs" in r && r.claimAs === "full";
      const claimableOf = (b: BillState) =>
        (b.amount?.paise ?? 0) - refunds.filter((r) => r.reason === "partial" && r.billId === b.id && !inFull(r)).reduce((t, r) => t + r.amount.paise, 0);
      const amount = maybeBlank(paise() + 1);
      // Half the time written off takes up whatever is left, so Open amount zero is common, not a fluke.
      const live = bills.filter((b) => !b.cancelled);
      // A written-off Refund counts once, in written off, never also in Σ Refunds.
      const owed = refunds.filter((r) => !r.writtenOff && !inFull(r));
      const left = (amount?.paise ?? 0) - live.reduce((t, b) => t + claimableOf(b), 0) - owed.reduce((t, r) => t + counted(r), 0);
      const expense: ExpenseState = {
        id: "e-1",
        claimantId: mickey.claimantId,
        draft: pick([false, false, false, true]),
        closedReason: pick([null, null, null, "written_off"]),
        kind: "online",
        whatFor: null,
        fundId: MAKERSPACE,
        purposeId: null,
        paymentMethodId: null,
        amount,
        payee: null,
        paidOn: "2026-11-19",
        bills,
        refunds,
        writtenOff: rupees(pick([0, paise(), Math.max(left, 0), Math.max(left, 0)])), smallWriteOffs: [],
      };

      const blank = !amount || live.some((b) => !b.amount);
      let expected = amount?.paise ?? 0;
      for (const b of live) expected -= claimableOf(b);
      for (const r of owed) expected -= counted(r);
      expected -= expense.writtenOff.paise;

      const { openAmount, status } = deriveExpense(expense);
      expect(openAmount).toEqual(blank ? null : rupees(expected));

      if (expense.draft || expense.closedReason) continue;
      const settles =
        openAmount?.paise === 0 && refunds.every((r) => inFull(r) || r.received || r.writtenOff) && bills.every((b) => b.cancelled || b.claim === "reimbursed");
      expect(status === "settled").toBe(settles);
      if (settles) seen.settled++;
      else if (openAmount?.paise === 0) seen.openAtZero++;
      if (blank) seen.blank++;
      if (refunds.some((r) => r.receivedAmount && r.receivedAmount.paise !== r.amount.paise)) seen.receivedDiffers++;
      if (refunds.some((r) => r.reason === "partial" && live.some((b) => b.id === r.billId) && !inFull(r))) seen.net++;
      if (refunds.some(inFull)) seen.full++;
      if (live.some((b) => b.fromRefundId)) seen.shortfall++;
    }
    // Both sides of the equivalence, and blank amounts, are actually exercised.
    expect(seen.settled).toBeGreaterThan(20);
    expect(seen.openAtZero).toBeGreaterThan(20);
    expect(seen.blank).toBeGreaterThan(20);
    expect(seen.receivedDiffers).toBeGreaterThan(20);
    expect(seen.net).toBeGreaterThan(20);
    expect(seen.full).toBeGreaterThan(20);
    expect(seen.shortfall).toBeGreaterThan(20);
  });

  // Every Order command moves money between the expected Bill, new Bills and Refunds and never creates or loses any;
  // writing a Refund off moves it from Σ Refunds to Σ written off, and closing an Order (CloseOrder) moves the remainder
  // into a Refund, a No bill or Σ written off. What moves an Open amount: a corrected Payment (+ the change), a corrected
  // Bill (− the change), closing an Expense (+ each live Bill it cancels, with no Refund), a Bill moved or detached
  // (+ its amount where it left, − where it landed), and undoing a close (+ what it took back − the remainder expected
  // again, which differ only when a No bill was corrected), a shortfall's No bill (− its amount, A3b), a Refund received
  // for more or less than expected (+ expected − received, A3). A partial Refund moves nothing: claimed net it comes off
  // its Bill's claimable amount as it joins Σ Refunds; claimed in full it is history only, outside both, and is never
  // received or written off (O4, owner 4 Dec). Bills count at
  // their claimable amount. While goods are expected, an Expense's expected Bill takes
  // a correction's or a moved Bill's amount instead. So from logged Expenses (Open amount zero) each Open amount follows
  // that running total, and still equals Payment − Σ live Bills − Σ Refunds not written off − Σ written off, where Σ
  // written off is counted independently from the written-off Refunds and the remainders closed as Not claiming. A
  // returned Bill stays cancelled (only undo reopens a closed-out one), a received or written-off Refund stays so, a
  // closed Expense stays closed. A Bill on a submitted Claim is refused as locked, and locks its Expense too; the other
  // Expense changes only when a Bill moves into it.
  // A quarter of the first Expenses are entries without a bill (W1): a corrected Payment carries their No bill with it.
  it("hold for 2,000 random sequences of Order, Bill, correction and closing commands across Expenses; refusals are typed, never thrown", () => {
    const types = [
      "CancelBill",
      "ClaimRefundShortfall",
      "CloseExpense",
      "CloseOrder",
      "ConfirmDiffers",
      "CorrectBill",
      "CorrectExpense",
      "DetachBill",
      "ExpectRefund",
      "MarkRefundReceived",
      "MoveBill",
      "ReturnBill",
      "SplitExpectedBill",
      "UndoClaimRefundShortfall",
      "UndoCloseOrder",
    ];
    const seen = {
      accepted: new Set<string>(),
      refused: new Set<string>(),
      settled: 0,
      locked: 0,
      onSent: { ReturnBill: 0, ExpectRefund: 0 } as Record<string, number>,
      closed: 0,
      writtenOff: 0,
      movedExpected: 0,
      moved: 0,
      movedEqual: 0,
      undone: 0,
      entries: 0,
      entryCarried: 0,
      receivedDiffers: 0,
      net: 0,
      full: 0,
      shortfall: 0,
      shortfallUndone: 0,
      kept: 0,
      keptRefund: 0,
      keptRefundKinds: { expected: 0, received: 0, net: 0 },
      keepRefused: 0,
      closeMoved: 0,
      movedOver: 0,
      shrunkPast: 0,
    };
    // O4, worked out here: a partial Refund claimed in full is outside Dues; any other comes off its Bill's claimable amount.
    const inFull = (r: { reason: string; claimAs?: string | null }) => r.reason === "partial" && r.claimAs === "full";
    const claimableOf = (e: ExpenseState, b: BillState) =>
      b.amount!.paise - e.refunds.filter((r) => r.reason === "partial" && r.billId === b.id && !inFull(r)).reduce((t, r) => t + r.amount.paise, 0);
    for (let n = 0; n < 2000; n++) {
      const first = paise() + 1;
      const entry = next() % 4 === 0;
      const logged = entry
        ? decide(fresh, { type: "LogNoBillEntry", kind: pick(["service", "shop", "online"] as const), amount: rupees(first), paidOn: "2026-11-19", whatFor: "Auto to hardware market" }, mickey, now)
        : decide(fresh, logExpense(pick(["online", "online", "shop"] as const), first), mickey, now);
      if (entry) seen.entries++;
      // Now and then the other Order expects what the first paid, so a Bill can move in equal to its remainder (W4.3).
      const other = decide({ ...fresh, newIds: ["e-2", "b-foreign"] }, logExpense("online", pick([paise() + 1, first])), mickey, now);
      if (!logged.ok || !other.ok) throw new Error("expected Ok");
      let slice = [...logged.events, ...other.events].reduce(apply, fresh);
      // Half the time the first Bill has its Invoice document, so it can be corrected (no command attaches one yet).
      if (next() % 2 && !entry) Object.assign(slice.expenses["e-1"]!.bills[0]!, { paperlessId: 7, kind: "invoice" });
      // One Order in three starts with a Fulfilled Bill with its document and a Refund the Open amount counts (expected,
      // received, or partial claimed net), so a close that keeps a Bill meets keepAtMost below the Payment. Open amount zero.
      if (!entry && slice.expenses["e-1"]!.kind === "online" && first >= 4 && next() % 3 === 0) {
        const setUp = (command: Command, newIds: string[]) => {
          const done = run(slice, command, newIds);
          if (!done.decision.ok) throw new Error("expected Ok");
          slice = done.slice;
        };
        const part = (of: number) => 1 + (next() % (of - 1)); // 1 .. of − 1
        const fulfilledPaise = part(first);
        setUp({ type: "SplitExpectedBill", billId: "b-1", amount: rupees(fulfilledPaise), fulfilledOn: "2026-11-21" }, ["b-split"]);
        Object.assign(slice.expenses["e-1"]!.bills.at(-1)!, { paperlessId: 7, kind: "invoice" });
        const kind = pick(["expected", "expected", "received", "net"] as const);
        if (kind === "net" && fulfilledPaise > 1) setUp({ type: "ExpectRefund", billId: "b-split", amount: rupees(part(fulfilledPaise)), reason: "partial", claimAs: "net" }, ["r-set"]);
        else if (first - fulfilledPaise > 1) {
          setUp({ type: "ExpectRefund", billId: "b-1", amount: rupees(part(first - fulfilledPaise)) }, ["r-set"]);
          if (kind === "received") setUp({ type: "MarkRefundReceived", refundId: "r-set", refundedOn: "2026-11-25" }, []);
        }
      }
      // Up to two Bills already on a submitted Claim, paid for by the same Payment so the Open amount stays zero; one run in
      // three, so most runs can close.
      const claimed = next() % 3 === 0 ? 1 + (next() % 2) : 0;
      for (let k = claimed; k > 0; k--) {
        const amount = rupees(paise() + 1);
        slice = apply(slice, { type: "BillAdded", billId: `b-claimed-${k}`, expenseId: "e-1", kind: "invoice", amount, fulfilledOn: "2026-11-19", description: null, remarks: null, fromBillId: null });
        const e1 = slice.expenses["e-1"]!;
        e1.amount = rupees(e1.amount!.paise + amount.paise);
        Object.assign(e1.bills.at(-1)!, { claim: "submitted", claimId: "c-sent" });
      }
      let fresher = 0;
      const open: Record<string, number> = { "e-1": 0, "e-2": 0 }; // running totals, from the commands' money effects alone
      const closedOff: Record<string, number> = {}; // Σ written off by a close that kept a Bill (D2), from its events alone
      for (let step = 0; step < 16; step++) {
        const expense = slice.expenses["e-1"]!;
        const everyBill = Object.values(slice.expenses).flatMap((e) => e.bills);
        const billId = pick([...everyBill.map((b) => b.id), "b-unknown"]);
        const refundId = pick([...expense.refunds.map((r) => r.id), "r-unknown"]);
        // Refund received mostly names one still expected, and Claim the difference one received short, so both meet what
        // they act on, not only refusals.
        const expectedId = pick([...expense.refunds.filter((r) => deriveRefund(r) === "expected").map((r) => r.id), refundId]);
        const receivedId = pick([...expense.refunds.filter((r) => r.received && r.receivedAmount!.paise < r.amount.paise).map((r) => r.id), refundId]);
        const remainder = everyBill.find((b) => b.id === billId)?.amount?.paise ?? 100;
        const amount = rupees(pick([0, 1, next() % (remainder + 2), remainder - 1, remainder, remainder + 1]));
        // One answer per expected Refund, now and then one too many.
        const answers: Record<string, "expected" | "written_off"> = Object.fromEntries(
          expense.refunds.filter((r) => deriveRefund(r) === "expected").map((r) => [r.id, pick(["expected", "written_off"] as const)]),
        );
        if (next() % 5 === 0) answers["r-unknown"] = "expected";
        // One choice per Fulfilled Bill with a document, and per Bill on a submitted Claim (D2): keep, move or drop, or
        // leave one on its submitted Claim; now and then one left out (needs_choice).
        const choices = Object.fromEntries(
          expense.bills
            .filter((b) => !b.cancelled && ((!!b.fulfilledOn && b.paperlessId !== null) || b.claim === "submitted"))
            .map((b) => [
              b.id,
              b.claim === "submitted"
                ? pick([{ choice: "keep" }, { choice: "leave" }, { choice: "leave" }, { choice: "drop" }] as const)
                : pick([{ choice: "keep" }, { choice: "keep" }, { choice: "drop" }, { choice: "move", toExpenseId: pick(["e-2", "e-2", "e-unknown"]) }, { choice: "move", toExpenseId: "e-2" }] as const),
            ]),
        );
        if (next() % 6 === 0) delete choices[pick(Object.keys(choices).length ? Object.keys(choices) : ["none"])];
        // What came back after a fee: short of the expected Refund by up to ₹20.00.
        const short = { amount: rupees(Math.max(1, (expense.refunds.find((r) => r.id === expectedId)?.amount.paise ?? 100) - 1 - (next() % 2000))) };
        // One step in three receives a Refund short, claims the difference or undoes it: a Refund received short is rare,
        // and the other two need one, so every seed meets each often enough.
        const shortfall = next() % 3 === 0;
        const command: Command = shortfall
          ? pick([
              { type: "MarkRefundReceived", refundId: expectedId, refundedOn: "2026-11-25", ...short },
              { type: "ClaimRefundShortfall", refundId: receivedId },
              { type: "UndoClaimRefundShortfall", refundId: receivedId },
            ] as const)
          : pick([
              { type: "SplitExpectedBill", billId, amount, fulfilledOn: pick(["2026-11-21", "2026-02-30"]) },
              { type: "ExpectRefund", billId, amount },
              { type: "ExpectRefund", billId, amount, reason: "partial", ...pick([{}, { claimAs: "net" }] as const) },
              { type: "ExpectRefund", billId, amount, reason: "partial", claimAs: "full" },
              { type: "CancelBill", billId },
              { type: "ReturnBill", billId },
              {
                type: "MarkRefundReceived",
                refundId: expectedId,
                refundedOn: pick(["2026-11-25", "25/11/2026"]),
                // The expected amount (omitted), or what came back after a fee or with a little extra, or nothing (refused).
                ...pick([{}, {}, short, short, { amount: rupees(next() % 2000 + 1) }, { amount: rupees(0) }]),
              },
              { type: "CorrectExpense", expenseId: pick(["e-1", "e-1", "e-unknown"]), amount: rupees(pick([0, paise() + 1, expense.amount!.paise])) },
              { type: "CorrectBill", billId, amount },
              { type: "ConfirmDiffers", billId },
              { type: "CloseExpense", expenseId: "e-1", reason: pick(["written_off", "written_off", "duplicate", "written_off", "written_off"] as const), refunds: answers, bills: choices },
              { type: "CloseOrder", billId, choice: pick(["refund_coming", "claim_without_bill", "not_claiming", "shrug"] as const) as never },
              { type: "UndoCloseOrder", billId: pick([billId, "b-1", "b-1"]) },
              { type: "MoveBill", billId, toExpenseId: pick([...Object.keys(slice.expenses), "e-unknown"]) },
              { type: "DetachBill", billId },
            ] as const);
        const ids = { ...slice, newIds: [`new-${fresher++}`, `new-${fresher++}`] };
        const decision = decide(ids, command, mickey, now);
        // Authorization is the shell's (D6): the core decides the same for the owner and an admin, and what it creates stays the owner's.
        expect(decide(ids, command, minnie, now)).toEqual(decision);
        if (decision.ok) for (const e of decision.events) if (e.type === "ExpenseLogged") expect(e.claimantId).toBe(mickey.claimantId);
        const named = "billId" in command ? command.billId : "expenseId" in command ? command.expenseId : null;
        // A Bill on a submitted Claim takes only a return or a partial Refund (nothing owed back is recorded, owner S1); a close asks about
        // it and Don't claim it waits for a recall; everything else is locked.
        const owes = command.type === "ReturnBill" || (command.type === "ExpectRefund" && command.reason === "partial");
        // The Payment's amount is corrected while a line is sent (owner N10): the sent lines stay exactly as sent.
        const locks = command.type !== "CorrectExpense" && command.type !== "CloseExpense" && !owes && !!named?.startsWith("b-claimed-");
        if (locks && !expense.closedReason) expect(decision).toEqual({ ok: false, reason: "locked" });
        if (decision.ok && command.type === "CorrectExpense") expect(decision.events.filter((e) => "billId" in e && e.billId.startsWith("b-claimed-"))).toEqual([]);
        if (decision.ok && command.type === "CloseExpense") expect(Object.entries(command.bills ?? {}).some(([id, c]) => id.startsWith("b-claimed-") && c.choice === "drop")).toBe(false);
        const keeps = command.type === "CloseExpense" && Object.values(command.bills ?? {}).some((c) => c.choice === "keep");
        if (!decision.ok) {
          expect(["not_found", "invalid_transition", "validation", "locked", "needs_choice"]).toContain(decision.reason);
          // A keep refused: not offered (a duplicate) or over keepAtMost.
          if (keeps && decision.reason === "validation" && decision.field === "bills") seen.keepRefused++;
          seen.refused.add(`${command.type}:${decision.reason}`);
          if (decision.reason === "locked") seen.locked++;
          continue;
        }
        seen.accepted.add(command.type);
        const before = slice;
        const billBefore = (id: string) => Object.values(before.expenses).flatMap((e) => e.bills).find((b) => b.id === id)!;
        const expectedNow = new Map<string, number>();
        for (const event of decision.events) {
          if (event.type === "ExpenseLogged") open[event.expenseId] = event.amount!.paise; // a detached Bill's own Payment
          if (event.type === "ExpenseCorrected" && event.changes.amount) open[event.expenseId]! += event.changes.amount.to!.paise - event.changes.amount.from!.paise;
          if (event.type === "BillCorrected" && event.changes.amount) open[event.expenseId]! -= event.changes.amount.to!.paise - event.changes.amount.from!.paise;
          // A correction that grows a Bill, or shrinks the Payment, past what is still expected uses the expected Bill up.
          if (event.type === "BillCancelled" && (command.type === "CloseExpense" || command.type === "MoveBill" || command.type === "CorrectBill" || command.type === "CorrectExpense"))
            open[event.expenseId]! += expectedNow.get(event.billId) ?? claimableOf(before.expenses[event.expenseId]!, billBefore(event.billId));
          // From where the last event left it: a close that moves two Bills into one Order reduces its expected Bill twice.
          if ((event.type === "ExpectedBillReduced" || event.type === "ExpectedBillIncreased") && /^(Correct|MoveBill|DetachBill|CloseExpense)/.test(command.type)) {
            open[event.expenseId]! -= event.amount.paise - (expectedNow.get(event.billId) ?? billBefore(event.billId).amount!.paise);
            expectedNow.set(event.billId, event.amount.paise);
          }
          if (event.type === "BillMoved") {
            open[event.fromExpenseId]! += billBefore(event.billId).amount!.paise;
            open[event.toExpenseId]! -= billBefore(event.billId).amount!.paise;
          }
          if (event.type === "RefundWithdrawn" || event.type === "BillWithdrawn" || event.type === "RemainderWriteOffWithdrawn") open[event.expenseId]! += event.amount.paise;
          // A Bill moved into an entry: its document goes onto the entry's No bill, at its amount (round 4 P1).
          if (event.type === "BillDocumentAttached") open[event.expenseId]! -= event.amount!.paise - billBefore(event.billId).amount!.paise;
          if (event.type === "ExpenseRemainderWrittenOff") {
            open[event.expenseId]! -= event.amount.paise;
            closedOff[event.expenseId] = (closedOff[event.expenseId] ?? 0) + event.amount.paise;
          }
          if (event.type === "ExpectedBillReopened") open[event.expenseId]! -= billBefore(event.billId).amount!.paise;
          // Claimed without a bill, only what is uncovered: the rest of the remainder stays out of the Open amount.
          if (event.type === "BillAdded" && command.type === "CloseOrder" && "billId" in command) open[event.expenseId]! += billBefore(command.billId).amount!.paise - event.amount!.paise;
          // A Refund counts at what came back once received (A3): the gap from what was expected reopens the Open amount.
          if (event.type === "RefundReceived") {
            const refund = before.expenses[event.expenseId]!.refunds.find((r) => r.id === event.refundId)!;
            open[event.expenseId]! += refund.amount.paise - event.amount.paise;
            if (refund.amount.paise !== event.amount.paise) seen.receivedDiffers++;
          }
          // Claimed in full is history only (owner, 4 Dec): never received, never written off.
          if (event.type === "RefundReceived" || event.type === "RefundWrittenOff") expect(inFull(before.expenses[event.expenseId]!.refunds.find((r) => r.id === event.refundId)!)).toBe(false);
          if (event.type === "RefundExpected" && event.reason === "partial") seen[event.claimAs === "full" ? "full" : "net"]++;
          // Claim the difference (A3b): a ready No bill for what the Refund fell short by, once per Refund.
          if (event.type === "BillAdded" && event.fromRefundId) {
            const refund = before.expenses[event.expenseId]!.refunds.find((r) => r.id === event.fromRefundId)!;
            const short = refund.amount.paise - refund.receivedAmount!.paise;
            expect(short).toBeGreaterThan(0);
            expect(inFull(refund)).toBe(false);
            // Only while the gap is still in the Open amount (P1-2): never below zero by claiming it.
            expect(deriveExpense(before.expenses[event.expenseId]!).openAmount!.paise).toBeGreaterThanOrEqual(short);
            expect(before.expenses[event.expenseId]!.bills.some((b) => b.fromRefundId === refund.id)).toBe(false);
            expect(event).toMatchObject({ kind: "no_bill", amount: rupees(short), remarks: `Refund short by ${formatRupees(rupees(short))}` });
            open[event.expenseId]! -= short;
            seen.shortfall++;
          }
          if (event.type === "BillWithdrawn" && command.type === "UndoClaimRefundShortfall") seen.shortfallUndone++;
          // A return or a partial Refund on a Bill on a submitted Claim: its Refund only, nothing owed back (owner S1).
          if (event.type === "RefundExpected" && billBefore(event.billId).claim === "submitted") seen.onSent[command.type]++;
        }
        // Only Intake's RaiseCheck raises a Check (owner C2); none of these commands does.
        for (const event of decision.events) expect(event.type).not.toBe("CheckRaised");
        slice = decision.events.reduce(apply, ids);
        // Three in four Fulfilled Bills a split makes come with their document, as LogDocument will attach one (Phase 2).
        const split = decision.events.find((e) => e.type === "BillAdded" && command.type === "SplitExpectedBill");
        if (split?.type === "BillAdded" && next() % 4 !== 0) Object.assign(slice.expenses[split.expenseId]!.bills.at(-1)!, { paperlessId: 7, kind: "invoice" });

        for (const id of Object.keys(slice.expenses)) {
          const was = before.expenses[id];
          const after = slice.expenses[id]!;
          const live = after.bills.filter((b) => !b.cancelled);
          // A part claimed in full counts once the rest of its Bill is returned (owner P8, fix round 2).
          const returned = (r: { billId: string | null }) => after.refunds.some((x) => x.reason === "returned" && x.billId === r.billId);
          const owed = after.refunds.filter((r) => !r.writtenOff && (!inFull(r) || returned(r)));
          const writtenOff =
            after.refunds.filter((r) => r.writtenOff).reduce((t, r) => t + r.amount.paise, 0) +
            after.bills.filter((b) => b.closedAs === "not_claiming").reduce((t, b) => t + b.amount!.paise, 0) +
            (closedOff[id] ?? 0);
          const formula =
            after.amount!.paise - live.reduce((t, b) => t + claimableOf(after, b), 0) - owed.reduce((t, r) => t + (r.received ? r.receivedAmount! : r.amount).paise, 0) - writtenOff;
          const { openAmount, status } = deriveExpense(after);
          expect(after.writtenOff).toEqual(rupees(writtenOff));
          expect(openAmount).toEqual(rupees(formula));
          expect(openAmount).toEqual(rupees(open[id]!));
          for (const b of after.bills) expect(b.amount!.paise).toBeGreaterThan(0);
          // Never more back on a Bill than it was, and every partial Refund names a Bill still in its Expense.
          // Some of it is always left: all of it back is a Return (P2).
          for (const b of live) if (after.refunds.some((r) => r.reason === "partial" && r.billId === b.id)) expect(b.amount!.paise - after.refunds.filter((r) => r.reason === "partial" && r.billId === b.id).reduce((t, r) => t + r.amount.paise, 0)).toBeGreaterThan(0);
          for (const b of live) expect(claimableOf(after, b)).toBeGreaterThanOrEqual(0);
          for (const r of after.refunds) if (r.reason === "partial") expect(after.bills.some((b) => b.id === r.billId)).toBe(true);
          // A shortfall's No bill stays with its Refund, so the difference is claimed once (P1-1, bills_from_refund_id_unique).
          for (const b of after.bills) if (b.fromRefundId) expect(after.refunds.some((r) => r.id === b.fromRefundId)).toBe(true);
          if (status === "settled") seen.settled++;
          if (!was) continue;
          for (const b of was.bills) {
            const now = after.bills.find((x) => x.id === b.id);
            // Cancelled stays cancelled, but a closed-out Bill its undo reopens, or one used up that money given back reopens.
            if (b.cancelled && !b.usedUp && !(command.type === "UndoCloseOrder" && b.closedAs)) expect(now?.cancelled).toBe(true);
          }
          for (const r of was.refunds) {
            const now = after.refunds.find((x) => x.id === r.id);
            if (r.received) expect(now?.received).toBe(true);
            if (r.writtenOff) expect(now?.writtenOff).toBe(true);
          }
          if (was.closedReason) expect(after.closedReason).toBe(was.closedReason);
          // An Expense no command named and no Bill moved into or out of does not change.
          const touched = decision.events.some((e) => ("expenseId" in e && e.expenseId === id) || (e.type === "BillMoved" && (e.fromExpenseId === id || e.toExpenseId === id)));
          if (!touched) expect(after).toEqual(was);
        }
        // While goods are expected, correcting the Payment or a Fulfilled Bill leaves the Open amount where it was,
        // so it never goes below zero (FUNCTIONAL §3.1: mismatch only once nothing is expected).
        const e1Before = before.expenses["e-1"]!;
        const expecting = e1Before.bills.some((b) => !b.cancelled && !b.fulfilledOn && !b.claim);
        const fulfilledBill = command.type === "CorrectBill" && !!e1Before.bills.find((b) => b.id === command.billId)?.fulfilledOn;
        // A Bill grown takes what the Payment leaves uncovered first, as an attach does; only the rest comes off the expected Bill.
        const openBefore = deriveExpense(e1Before).openAmount;
        // A Payment shrunk likewise covers more: what it leaves uncovered goes first (fix round 1 P2).
        const shrunk = command.type === "CorrectExpense" && command.expenseId === "e-1" && command.amount ? e1Before.amount!.paise - command.amount.paise : 0;
        const grownBy = fulfilledBill && command.amount ? command.amount.paise - e1Before.bills.find((b) => b.id === command.billId)!.amount!.paise : Math.max(0, shrunk);
        const absorbs = e1Before.bills.some((b) => !b.cancelled && !b.fulfilledOn && !b.claim && b.amount!.paise > grownBy - (openBefore?.paise ?? 0));
        // A Payment shrunk past what is still expected and uncovered uses the expected Bill up; the rest is a Mismatch, never refused.
        const waitingFor = e1Before.bills.filter((b) => !b.cancelled && !b.fulfilledOn && !b.claim).reduce((t, b) => t + b.amount!.paise, 0);
        if (expecting && decision.events.length && shrunk > waitingFor + Math.max(0, openBefore?.paise ?? 0)) {
          expect(slice.expenses["e-1"]!.bills.some((b) => !b.cancelled && !b.fulfilledOn && !b.claim)).toBe(false);
          seen.shrunkPast++;
        } else if (expecting && (command.type === "CorrectExpense" || fulfilledBill) && (grownBy <= 0 || (openBefore && openBefore.paise >= 0 && absorbs))) {
          expect(deriveExpense(slice.expenses["e-1"]!).openAmount).toEqual(grownBy > 0 ? rupees(Math.max(0, openBefore!.paise - grownBy)) : openBefore);
          if (decision.events.length) seen.movedExpected++;
        }
        // A Bill moved or detached never leaves more of an Expense still expecting goods uncovered: its expected Bill takes
        // the difference, on both sides. Moved in, it covers what was uncovered first, as an attach does, and goes past the
        // Payment only once nothing is expected any more: a Mismatch, never refused (owner money rule).
        if (command.type === "MoveBill" || command.type === "DetachBill")
          for (const [id, was] of Object.entries(before.expenses))
            if (was.bills.some((b) => !b.cancelled && !b.fulfilledOn && !b.claim) && deriveExpense(was).openAmount) {
              const [from, to] = [deriveExpense(was).openAmount!.paise, deriveExpense(slice.expenses[id]!).openAmount!.paise];
              expect(to).toBeLessThanOrEqual(from);
              if (to < Math.min(from, 0)) expect(slice.expenses[id]!.bills.some((b) => !b.cancelled && !b.fulfilledOn && !b.claim)).toBe(false);
              if (to < from) seen.movedOver++;
            }
        // An entry's corrected Payment carries its No bill: the Open amount stays where it was, and the entry stays one amount.
        const wasEntry = e1Before.bills.filter((b) => !b.cancelled).length === 1 && e1Before.bills.some((b) => !b.cancelled && b.kind === "no_bill" && !b.fromBillId && b.amount!.paise === e1Before.amount!.paise);
        if (wasEntry && command.type === "CorrectExpense" && command.expenseId === "e-1" && decision.events.length) {
          const after = slice.expenses["e-1"]!;
          expect(deriveExpense(after).openAmount).toEqual(deriveExpense(e1Before).openAmount);
          expect(after.bills.find((b) => !b.cancelled)!.amount).toEqual(after.amount);
          seen.entryCarried++;
        }
        // Closing an Order moves its Open amount only by claiming without a bill what nothing covered (owner: the higher
        // value); otherwise the remainder is covered three ways.
        if (command.type === "CloseOrder" && "billId" in command) {
          const id = Object.values(before.expenses).find((e) => e.bills.some((b) => b.id === command.billId))!.id;
          const was = deriveExpense(before.expenses[id]!).openAmount;
          const claims = command.choice === "claim_without_bill" && was;
          expect(deriveExpense(slice.expenses[id]!).openAmount).toEqual(claims ? rupees(Math.min(was.paise + billBefore(command.billId).amount!.paise, 0)) : was);
        }
        if (command.type === "CloseExpense") {
          seen.closed++;
          // D2: a kept Bill is untouched, field for field, even when another moves in the same close, and holds the Expense
          // open with nothing left uncovered; with none kept, it closes.
          const kept = Object.entries(command.bills ?? {}).filter(([, c]) => c.choice === "keep").map(([id]) => id);
          const e1 = slice.expenses["e-1"]!;
          if (kept.length) {
            seen.kept++;
            // The Refunds the Open amount counts, which keepAtMost takes off the Payment.
            const counted = e1Before.refunds.filter((r) => !r.writtenOff && !inFull(r));
            if (counted.length) seen.keptRefund++;
            for (const r of counted) seen.keptRefundKinds[r.reason === "partial" ? "net" : r.received ? "received" : "expected"]++;
            expect(e1.closedReason).toBeNull();
            for (const id of kept) expect(JSON.stringify(e1.bills.find((b) => b.id === id))).toBe(JSON.stringify(e1Before.bills.find((b) => b.id === id)));
            expect(deriveExpense(e1).openAmount).toEqual(rupees(0));
          } else expect(e1.closedReason).toBe(command.reason);
          if (decision.events.some((e) => e.type === "BillMoved")) seen.closeMoved++;
        }
        if (command.type === "MoveBill" || command.type === "DetachBill") seen.moved++;
        if (command.type === "MoveBill" && decision.events.some((e) => e.type === "BillCancelled")) seen.movedEqual++;
        if (command.type === "UndoCloseOrder") seen.undone++;
        if (decision.events.some((e) => e.type === "RefundWrittenOff" || e.type === "RemainderWrittenOff")) seen.writtenOff++;
      }
    }
    // Every command is accepted somewhere, refused somewhere, and some sequences settle, close, write off, move and undo.
    // ponytail: each bar sits under the floor seen over SEED_SEQUENCE 1..60 and the default seed (rare paths: undo, an
    // equal move, an entry carried, a kept Bill, a close that moves, a keep refused, a kept close meeting each kind of
    // counted Refund); aim the generator at them if a bar needs raising.
    expect([...seen.accepted].sort()).toEqual(types);
    for (const type of types) expect([...seen.refused].some((r) => r.startsWith(`${type}:`))).toBe(true);
    expect(seen.settled).toBeGreaterThan(20);
    expect(seen.locked).toBeGreaterThan(20);
    expect(seen.onSent).toEqual({ ReturnBill: expect.any(Number), ExpectRefund: expect.any(Number) });
    for (const met of Object.values(seen.onSent)) expect(met).toBeGreaterThan(3);
    expect(seen.closed).toBeGreaterThan(20);
    expect(seen.writtenOff).toBeGreaterThan(20);
    expect(seen.movedExpected).toBeGreaterThan(20);
    expect(seen.moved).toBeGreaterThan(20);
    expect(seen.undone).toBeGreaterThan(15);
    expect(seen.movedEqual).toBeGreaterThan(6);
    expect(seen.entries).toBeGreaterThan(300);
    expect(seen.entryCarried).toBeGreaterThan(10);
    expect(seen.receivedDiffers).toBeGreaterThan(20);
    expect(seen.net).toBeGreaterThan(20);
    expect(seen.full).toBeGreaterThan(20);
    expect(seen.shortfall).toBeGreaterThan(10);
    expect(seen.shortfallUndone).toBeGreaterThan(3);
    expect(seen.kept).toBeGreaterThan(5);
    expect(seen.closeMoved).toBeGreaterThan(5);
    expect(seen.movedOver).toBeGreaterThan(2);
    expect(seen.shrunkPast).toBeGreaterThan(2);
    expect(seen.keptRefund).toBeGreaterThan(10);
    for (const met of Object.values(seen.keptRefundKinds)) expect(met).toBeGreaterThan(0);
    expect(seen.keepRefused).toBeGreaterThan(3);
    expect(seen.refused).toContain("CloseExpense:needs_choice");
  });
});

// Shared by the command tests below: Order slices built by decide and apply, never by hand.
// An online Order of the given Payment: Expense e-1 with its expected Bill b-1.
const order = (paise: number): Slice => {
  const logged = decide(fresh, logExpense("online", paise), mickey, now);
  if (!logged.ok) throw new Error("expected Ok");
  return logged.events.reduce(apply, fresh);
};
// Runs one command with the given fresh ids; returns the decision and the folded slice.
const run = (slice: Slice, command: Command, newIds: string[] = [], actor: Actor = mickey) => {
  const withIds = { ...slice, newIds };
  const decision = decide(withIds, command, actor, now);
  return { decision, slice: decision.ok ? decision.events.reduce(apply, withIds) : slice };
};
const derived = (slice: Slice) => deriveExpense(slice.expenses["e-1"]!);
const amounts = (slice: Slice) => slice.expenses["e-1"]!.bills.map((b) => b.amount?.paise);

// ₹3,000.00 Order after the first delivery: expected remainder ₹1,800.00 (b-1), Fulfilled ₹1,200.00 (b-2).
const fulfilled = () =>
  run(order(300000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(120000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
const refunds = (slice: Slice) => slice.expenses["e-1"]!.refunds;

// Order flow (expense-tracking: Order splitting, Order cancellation and Refunds, Return before submission). Figures from the spec.
describe("Order commands", () => {
  describe("SplitExpectedBill", () => {
    it("First delivery: an Invoice of ₹1,200.00 on a ₹3,000.00 Order → a Fulfilled Bill of ₹1,200.00, expected Bill ₹1,800.00", () => {
      const { decision, slice } = run(order(300000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(120000), fulfilledOn: "2026-11-21" }, ["b-2"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(180000) },
          { type: "BillAdded", billId: "b-2", expenseId: "e-1", kind: null, amount: rupees(120000), fulfilledOn: "2026-11-21", description: null, remarks: null, fromBillId: null },
        ],
      });
      expect(amounts(slice)).toEqual([180000, 120000]);
      expect(derived(slice)).toMatchObject({ openAmount: rupees(0), reason: { code: "awaiting_goods" }, bills: ["expected", "expected"] });
    });

    it("Smaller invoice: a second Invoice of ₹500.00 splits the ₹1,800.00 remainder the same way → ₹1,300.00", () => {
      const first = run(order(300000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(120000), fulfilledOn: "2026-11-21" }, ["b-2"]);
      const { slice } = run(first.slice, { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-22" }, ["b-3"]);
      expect(amounts(slice)).toEqual([130000, 120000, 50000]);
      expect(derived(slice).openAmount).toEqual(rupees(0));
    });

    const split = (amount: number, billId = "b-1", fulfilledOn = "2026-11-21") =>
      ({ type: "SplitExpectedBill", billId, amount: rupees(amount), fulfilledOn }) as const;
    it.each([
      ["more than the remainder", split(300001), { ok: false, reason: "validation", field: "amount" }],
      ["the whole remainder (that fulfils the Bill, it is not a split)", split(300000), { ok: false, reason: "validation", field: "amount" }],
      ["a zero amount", split(0), { ok: false, reason: "validation", field: "amount" }],
      ["a date that does not exist", split(100, "b-1", "2026-02-30"), { ok: false, reason: "validation", field: "fulfilledOn" }],
      ["a Bill outside the Actor's slice", split(100, "b-9"), { ok: false, reason: "not_found" }],
    ])("refuses %s, and throws nothing", (_, command, rejection) => {
      expect(run(order(300000), command, ["b-2"]).decision).toEqual(rejection);
    });

    it("refuses a Bill whose goods have arrived: a shop Bill is not expected", () => {
      const shop = decide(fresh, logExpense("shop", 25000), mickey, now);
      if (!shop.ok) throw new Error("expected Ok");
      expect(run(shop.events.reduce(apply, fresh), split(100), ["b-2"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("refuses an Expense that is closed", () => {
      const slice = order(300000);
      slice.expenses["e-1"]!.closedReason = "written_off";
      expect(run(slice, split(100), ["b-2"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });
  });

  it.each([
    ["split", { type: "SplitExpectedBill", billId: "b-1", amount: rupees(100), fulfilledOn: "2026-11-21" }],
    ["cancel", { type: "CancelBill", billId: "b-1" }],
    ["return", { type: "ReturnBill", billId: "b-2" }],
  ] as const)("refuses to %s a Bill on a draft Expense", (_, command) => {
    const slice = fulfilled();
    slice.expenses["e-1"]!.draft = true;
    expect(run(slice, command, ["x"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });


  describe("ExpectRefund (Item cancelled)", () => {
    it("Partial cancellation: ₹500.00 of the ₹1,800.00 remainder → remainder ₹1,300.00 and an expected Refund of ₹500.00", () => {
      const { decision, slice } = run(fulfilled(), { type: "ExpectRefund", billId: "b-1", amount: rupees(50000) }, ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(130000) },
          { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(50000), reason: "cancelled" },
        ],
      });
      expect(amounts(slice)).toEqual([130000, 120000]);
      expect(refunds(slice)).toEqual([{ id: "r-1", billId: "b-1", amount: rupees(50000), reason: "cancelled", received: false, writtenOff: false }]);
      expect(derived(slice)).toMatchObject({ openAmount: rupees(0), reason: { code: "awaiting_goods" } });
    });

    it("Cancel everything left by amount: ₹1,300.00 of a ₹1,300.00 remainder → the expected Bill is cancelled, Refund ₹1,300.00", () => {
      const partly = run(fulfilled(), { type: "ExpectRefund", billId: "b-1", amount: rupees(50000) }, ["r-1"]).slice;
      const { decision, slice } = run(partly, { type: "ExpectRefund", billId: "b-1", amount: rupees(130000) }, ["r-2"]);
      expect(decision).toMatchObject({
        ok: true,
        events: [
          { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" },
          { type: "RefundExpected", refundId: "r-2", billId: "b-1", amount: rupees(130000), reason: "cancelled" },
        ],
      });
      expect(derived(slice)).toMatchObject({ openAmount: rupees(0), bills: ["cancelled", "expected"] });
      expect(refunds(slice).map((r) => r.amount.paise)).toEqual([50000, 130000]);
    });

    it.each([
      ["more than the remainder", rupees(180001), { ok: false, reason: "validation", field: "amount" }],
      ["a zero amount", rupees(0), { ok: false, reason: "validation", field: "amount" }],
    ])("refuses %s", (_, amount, rejection) => {
      expect(run(fulfilled(), { type: "ExpectRefund", billId: "b-1", amount }, ["r-1"]).decision).toEqual(rejection);
    });

    it("refuses a Fulfilled Bill: goods that arrived are returned, not cancelled", () => {
      expect(run(fulfilled(), { type: "ExpectRefund", billId: "b-2", amount: rupees(100) }, ["r-1"]).decision).toEqual({
        ok: false,
        reason: "invalid_transition",
      });
    });
  });

  // Owner decision O4 (3 Dec 2026): money back on a Fulfilled Bill. Claimed net by default, the Bill's claimable amount is
  // what is left of it; claimed in full, the money back is handled outside Dues. Either way the Bill keeps its printed amount.
  describe("ExpectRefund with reason partial (O4)", () => {
    // A ₹1,000.00 shop Expense whose Invoice is attached: one ready Bill b-1.
    const invoiced = (): Slice => {
      const logged = decide(fresh, logExpense("shop", 100000), mickey, now);
      if (!logged.ok) throw new Error("expected Ok");
      const slice = logged.events.reduce(apply, fresh);
      Object.assign(slice.expenses["e-1"]!.bills[0]!, { paperlessId: 7, kind: "invoice" });
      return slice;
    };
    const partial = (paise: number, claimAs?: "net" | "full", billId = "b-1") =>
      ({ type: "ExpectRefund", billId, amount: rupees(paise), reason: "partial", ...(claimAs && { claimAs }) }) as const;
    const line = (slice: Slice, billId = "b-1") => claimable(slice.expenses["e-1"]!, billId);
    const reimbursed = (slice: Slice) => {
      for (const b of slice.expenses["e-1"]!.bills) if (!b.cancelled) b.claim = "reimbursed";
      return slice;
    };

    it("Claimed net (the default): ₹200.00 back on a ₹1,000.00 Invoice → the Bill stays ₹1,000.00, ₹800.00 claimable \"₹200.00 refunded\", Open amount ₹0.00", () => {
      const { decision, slice } = run(invoiced(), partial(20000), ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [{ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(20000), reason: "partial", claimAs: "net" }],
      });
      expect(amounts(slice)).toEqual([100000]);
      expect(line(slice)).toEqual({ amount: rupees(80000), remark: "₹200.00 refunded" });
      expect(derived(slice)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" }, bills: ["ready"] });
      const back = run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25" }).slice;
      expect(derived(back)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: ["ready"] });
      expect(derived(reimbursed(back))).toEqual({ status: "settled", openAmount: rupees(0), reason: null, bills: ["reimbursed"] });
    });

    // Owner, 4 Dec 2026: "will manage the difference outside of Dues". Claimed in full, the Refund is history only.
    it("Claimed in full: the Bill is claimable at its ₹1,000.00 with no remark, nothing is waited for, and it settles once reimbursed", () => {
      const { decision, slice } = run(invoiced(), partial(20000, "full"), ["r-1"]);
      expect(decision).toMatchObject({ ok: true, events: [{ type: "RefundExpected", reason: "partial", claimAs: "full", amount: rupees(20000) }] });
      expect(line(slice)).toEqual({ amount: rupees(100000), remark: null });
      expect(derived(slice)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: ["ready"] });
      expect(derived(reimbursed(slice))).toEqual({ status: "settled", openAmount: rupees(0), reason: null, bills: ["reimbursed"] });
    });

    it("Claimed in full is never marked received, for what was expected or any other amount", () => {
      const slice = run(invoiced(), partial(20000, "full"), ["r-1"]).slice;
      for (const amount of [undefined, rupees(20000), rupees(19000)])
        expect(run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", ...(amount && { amount }) }).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    // Reviewer P1-3: closing wrote it off, and the Open amount went to −₹200.00.
    // Closing cancels the Bill, on a draft Claim too (decision O3), so the Open amount is the cancelled Bill's ₹1,000.00:
    // the Refund claimed in full moves none of it.
    // Don't claim it cancels the Bill (D2); Keep it leaves the Bill and its Refund untouched.
    it.each([null, "draft"] as const)("Claimed in full is not asked about on closing, never written off, and moves nothing in the Open amount (Bill on Claim: %s)", (claim) => {
      const slice = run(invoiced(), partial(20000, "full"), ["r-1"]).slice;
      slice.expenses["e-1"]!.bills[0]!.claim = claim;
      const drop = { "b-1": { choice: "drop" } } as const;
      expect(run(slice, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: { "r-1": "written_off" }, bills: drop }).decision).toEqual({ ok: false, reason: "validation", field: "refunds" });
      expect(run(slice, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills: { "b-1": { choice: "keep" } } }).decision).toEqual({ ok: true, events: [], jobs: [] });
      const { decision, slice: closed } = run(slice, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills: drop });
      expect(decision.ok && decision.events.map((e) => e.type)).toEqual([...(claim ? ["BillRemovedFromClaim"] : []), "BillCancelled", "ExpenseClosed"]);
      expect(derived(closed)).toMatchObject({ status: "closed", openAmount: rupees(100000) });
      expect(closed.expenses["e-1"]!.writtenOff).toEqual(rupees(0));
      expect(refunds(closed).map(deriveRefund)).toEqual(["expected"]);
    });

    it("two partial Refunds claimed net add up: ₹200.00 and ₹150.00 → ₹650.00 claimable \"₹350.00 refunded\"", () => {
      const slice = run(run(invoiced(), partial(20000), ["r-1"]).slice, partial(15000, "net"), ["r-2"]).slice;
      expect(line(slice)).toEqual({ amount: rupees(65000), remark: "₹350.00 refunded" });
      expect(derived(slice).openAmount).toEqual(rupees(0));
    });

    it("a Bill with nothing refunded is claimable at its amount, with no remark", () => {
      expect(line(invoiced())).toEqual({ amount: rupees(100000), remark: null });
    });

    // All that is left back is the Return of the rest (P2; owner P8, 22 Dec 2026: a person can always return the rest).
    it("never more than is left of the Bill: after ₹200.00 back (net or full), ₹799.99 is a partial Refund, ₹800.00 the Return of the rest, ₹800.01 refused", () => {
      for (const claimAs of ["net", "full"] as const) {
        const once = run(invoiced(), partial(20000, claimAs), ["r-1"]).slice;
        expect(run(once, partial(79999), ["r-2"]).decision).toMatchObject({ ok: true, events: [{ type: "RefundExpected", reason: "partial" }] });
        expect(run(once, partial(80000), ["r-2"]).decision).toMatchObject({ ok: true, events: [{ type: "BillCancelled", reason: "returned" }, { type: "RefundExpected", reason: "returned", amount: rupees(80000) }] });
        expect(run(once, partial(80001), ["r-2"]).decision).toEqual({ ok: false, reason: "validation", field: "amount" });
      }
    });

    it("on a Bill on a draft Claim: accepted, the Bill stays on the Claim, its claimable amount falls", () => {
      const slice = invoiced();
      slice.expenses["e-1"]!.bills[0]!.claim = "draft";
      const after = run(slice, partial(20000), ["r-1"]).slice;
      expect(after.expenses["e-1"]!.bills[0]).toMatchObject({ amount: rupees(100000), claim: "draft" });
      expect(line(after)).toEqual({ amount: rupees(80000), remark: "₹200.00 refunded" });
    });

    // Owner S1, 12 Dec 2026: money a Claimant may owe back is sorted outside Dues; nothing more is recorded.
    it.each([undefined, "full"] as const)("Already on a submitted Claim (claimAs %s): the Bill stays claimed at ₹1,000.00, and nothing more is recorded", (claimAs) => {
      const slice = invoiced();
      Object.assign(slice.expenses["e-1"]!.bills[0]!, { claim: "submitted", claimId: "c-1" });
      const { decision, slice: after } = run(slice, partial(20000, claimAs), ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          // Sent at its printed amount, the Bill is claimed in full: the ₹200.00 back is the university's, not the Open amount's.
          { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(20000), reason: "partial", claimAs: "full", whileSent: true },
        ],
      });
      expect(after.expenses["e-1"]!.bills[0]).toMatchObject({ amount: rupees(100000), claim: "submitted" });
      expect(line(after)).toEqual({ amount: rupees(100000), remark: null });
      expect(derived(after)).toMatchObject({ openAmount: rupees(0), reason: { code: "in_claim" } });
    });

    it("on a submitted Claim claimed net is refused: the Claim line was sent at the printed amount", () => {
      const slice = invoiced();
      Object.assign(slice.expenses["e-1"]!.bills[0]!, { claim: "submitted", claimId: "c-1" });
      expect(run(slice, partial(20000, "net"), ["r-1", "o-1"]).decision).toEqual({ ok: false, reason: "validation", field: "claimAs" });
    });

    it.each([
      ["the expected Bill: goods not yet come are cancelled, not partly refunded", () => fulfilled(), partial(100, undefined, "b-1"), { ok: false, reason: "invalid_transition" }],
      ["a returned (cancelled) Bill", () => run(invoiced(), { type: "ReturnBill", billId: "b-1" }, ["r-0"]).slice, partial(100), { ok: false, reason: "invalid_transition" }],
      ["a Bill on a reimbursed Claim (locked)", () => reimbursed(invoiced()), partial(100), { ok: false, reason: "locked" }],
      ["a zero amount", () => invoiced(), partial(0), { ok: false, reason: "validation", field: "amount" }],
      ["more than the Bill", () => invoiced(), partial(100001), { ok: false, reason: "validation", field: "amount" }],
      ["an unknown choice", () => invoiced(), { ...partial(100), claimAs: "half" } as never, { ok: false, reason: "validation", field: "claimAs" }],
      ["a choice on Item cancelled", () => fulfilled(), { type: "ExpectRefund", billId: "b-1", amount: rupees(100), claimAs: "full" } as never, { ok: false, reason: "validation", field: "claimAs" }],
      ["an unknown reason", () => invoiced(), { ...partial(100), reason: "returned" } as never, { ok: false, reason: "validation", field: "reason" }],
      ["a Bill outside the Actor's slice", () => invoiced(), partial(100, undefined, "b-9"), { ok: false, reason: "not_found" }],
    ])("refuses %s", (_, slice, command, rejection) => {
      expect(run(slice(), command, ["r-1", "o-1"]).decision).toEqual(rejection);
    });

    // A Bill with money back on it is not moved or detached, and is never corrected below what came back; its rest can be
    // returned (owner P8, 22 Dec 2026).
    it.each([
      ["detached", { type: "DetachBill", billId: "b-1" }, { ok: false, reason: "invalid_transition" }],
      ["corrected below the ₹200.00 back", { type: "CorrectBill", billId: "b-1", amount: rupees(19999) }, { ok: false, reason: "validation", field: "amount" }],
      ["corrected down to the ₹200.00 back: some of it is always left", { type: "CorrectBill", billId: "b-1", amount: rupees(20000) }, { ok: false, reason: "validation", field: "amount" }],
    ] as const)("a Bill with a partial Refund is not %s", (_, command, rejection) => {
      const slice = run(invoiced(), partial(20000), ["r-1"]).slice;
      slice.expenses["e-1"]!.kind = "online"; // so Detach is otherwise open to it
      expect(run(slice, command, ["x"]).decision).toEqual(rejection);
    });

    it("a Bill with a partial Refund is not moved to another Expense", () => {
      const slice = run(invoiced(), partial(20000), ["r-1"]).slice;
      const target = run(slice, logExpense("online", 50000), ["e-2", "b-2"]).slice;
      expect(run(target, { type: "MoveBill", billId: "b-1", toExpenseId: "e-2" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("an entry's Payment is never corrected below what came back on its No bill", () => {
      const entry = decide(fresh, { type: "LogNoBillEntry", kind: "service", amount: rupees(6000), paidOn: "2026-11-19" }, mickey, now);
      if (!entry.ok) throw new Error("expected Ok");
      const slice = run(entry.events.reduce(apply, fresh), partial(2000), ["r-1"]).slice;
      for (const paise of [1999, 2000]) expect(run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) }).decision).toEqual({ ok: false, reason: "validation", field: "amount" });
      expect(run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(7000) }).decision).toMatchObject({ ok: true });
    });

    // Reviewer: ₹5,000.00 received on a ₹900.00 partial left the Open amount at −₹4,100.00 and Advance left +₹5,000.00.
    it("a partial Refund is received for less than what is left of its Bill: ₹5,000.00 or ₹1,000.00 back on a ₹1,000.00 Bill is refused", () => {
      const slice = run(invoiced(), partial(90000), ["r-1"]).slice;
      const receive = (paise: number) => run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", amount: rupees(paise) }).decision;
      for (const paise of [500000, 100000]) expect(receive(paise)).toEqual({ ok: false, reason: "validation", field: "amount" });
      expect(receive(99999)).toMatchObject({ ok: true });
      // After an earlier ₹200.00, ₹800.00 is what is left for the second.
      const two = run(run(invoiced(), partial(20000), ["r-1"]).slice, partial(10000), ["r-2"]).slice;
      const second = (paise: number) => run(two, { type: "MarkRefundReceived", refundId: "r-2", refundedOn: "2026-11-25", amount: rupees(paise) }).decision;
      expect(second(80000)).toEqual({ ok: false, reason: "validation", field: "amount" });
      expect(second(79999)).toMatchObject({ ok: true });
    });

    it("the Order page shows a Refund claimed in full as handled outside Dues, with nothing to do", () => {
      const split = run(order(80000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
      const slice = run(run(split, partial(10000, "full", "b-2"), ["r-1"]).slice, partial(5000, "net", "b-2"), ["r-2"]).slice;
      expect(orderPage(slice, "e-1", mickey, now)!.refunds).toEqual([
        { id: "r-1", status: "handled_outside", commands: [] },
        { id: "r-2", status: "expected", commands: ["MarkRefundReceived"] },
      ]);
    });

    // Found by the sequence property: the Refund names the No bill, so the undo may not take it away. A shortfall's No
    // bill takes no partial Refund at all (P2), so its undo never meets one.
    it("a leftover's No bill with a partial Refund on it is not taken back by its undo", () => {
      const closed = run(order(80000), { type: "CloseOrder", billId: "b-1", choice: "claim_without_bill" }, ["b-2"]).slice;
      expect(run(run(closed, partial(10000, undefined, "b-2"), ["r-1"]).slice, { type: "UndoCloseOrder", billId: "b-1" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });
  });

  describe("CancelBill", () => {
    it("Cancelled before fulfilment: an expected Bill of ₹800.00 → cancelled, and an expected Refund of ₹800.00", () => {
      const { decision, slice } = run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" },
          { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(80000), reason: "cancelled" },
        ],
      });
      expect(derived(slice)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" }, bills: ["cancelled"] });
    });

    it("Cancel everything left: the ₹1,300.00 remainder → the expected Bill is cancelled, Refund ₹1,300.00", () => {
      const partly = run(fulfilled(), { type: "ExpectRefund", billId: "b-1", amount: rupees(50000) }, ["r-1"]).slice;
      const { slice } = run(partly, { type: "CancelBill", billId: "b-1" }, ["r-2"]);
      expect(derived(slice).bills).toEqual(["cancelled", "expected"]);
      expect(refunds(slice).map((r) => [r.amount.paise, r.reason])).toEqual([
        [50000, "cancelled"],
        [130000, "cancelled"],
      ]);
      expect(derived(slice).openAmount).toEqual(rupees(0));
    });

    it("a cancelled Bill takes no more commands: cancel, split, refund or return", () => {
      const cancelled = run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
      for (const command of [
        { type: "CancelBill", billId: "b-1" },
        { type: "ExpectRefund", billId: "b-1", amount: rupees(100) },
        { type: "SplitExpectedBill", billId: "b-1", amount: rupees(100), fulfilledOn: "2026-11-21" },
      ] as const)
        expect(run(cancelled, command, ["x"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("refuses a Fulfilled Bill", () => {
      expect(run(fulfilled(), { type: "CancelBill", billId: "b-2" }, ["r-1"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });
  });

  describe("ReturnBill (after delivery, before submission)", () => {
    // A ₹600.00 shop Expense whose Bill is Fulfilled and has its document: ready.
    const ready = (): Slice => {
      const logged = decide(fresh, logExpense("shop", 60000), mickey, now);
      if (!logged.ok) throw new Error("expected Ok");
      const slice = logged.events.reduce(apply, fresh);
      slice.expenses["e-1"]!.bills[0]!.paperlessId = 7;
      return slice;
    };

    it("Return of a ready Bill: ₹600.00 → cancelled, and an expected Refund of ₹600.00, reason returned", () => {
      expect(derived(ready()).bills).toEqual(["ready"]);
      const { decision, slice } = run(ready(), { type: "ReturnBill", billId: "b-1" }, ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "returned" },
          { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(60000), reason: "returned" },
        ],
      });
      expect(derived(slice)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" }, bills: ["cancelled"] });
    });

    it("a Fulfilled Invoice without its document can be returned too", () => {
      const { slice } = run(fulfilled(), { type: "ReturnBill", billId: "b-2" }, ["r-1"]);
      expect(derived(slice).bills).toEqual(["expected", "cancelled"]);
      expect(refunds(slice)).toEqual([{ id: "r-1", billId: "b-2", amount: rupees(120000), reason: "returned", received: false, writtenOff: false }]);
    });

    it("Cancelled Bill stays cancelled: a returned Bill is never ready again and takes no more commands", () => {
      const { slice } = run(ready(), { type: "ReturnBill", billId: "b-1" }, ["r-1"]);
      const bill = slice.expenses["e-1"]!.bills[0]!;
      expect(bill).toMatchObject({ fulfilledOn: "2026-11-19", paperlessId: 7, cancelled: true });
      expect(deriveBill(bill)).toBe("cancelled");
      expect(deriveBill({ ...bill, claim: null })).toBe("cancelled"); // as after a recall: still cancelled
      for (const command of [
        { type: "ReturnBill", billId: "b-1" },
        { type: "CancelBill", billId: "b-1" },
      ] as const)
        expect(run(slice, command, ["r-2"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("refuses an expected Bill whose goods never came: that is a cancellation", () => {
      expect(run(order(80000), { type: "ReturnBill", billId: "b-1" }, ["r-1"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("Return after submission: a ₹600.00 Bill on a submitted Claim is cancelled but stays a line of it, its Refund is expected, and nothing more is recorded (owner S1)", () => {
      const slice = ready();
      Object.assign(slice.expenses["e-1"]!.bills[0]!, { claim: "submitted", claimId: "c-1" });
      const { decision, slice: after } = run(slice, { type: "ReturnBill", billId: "b-1" }, ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "returned" },
          { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(60000), reason: "returned" },
        ],
      });
      expect(after.expenses["e-1"]!.bills[0]).toMatchObject({ cancelled: true, claim: "submitted", claimId: "c-1" });
    });

    it("refuses a Bill on a reimbursed Claim as locked", () => {
      const slice = ready();
      Object.assign(slice.expenses["e-1"]!.bills[0]!, { claim: "reimbursed", claimId: "c-1" });
      expect(run(slice, { type: "ReturnBill", billId: "b-1" }, ["r-1", "o-1"]).decision).toEqual({ ok: false, reason: "locked" });
    });

    it("a Bill on a draft Claim is returned: taken off the draft, then cancelled, with its Refund", () => {
      const slice = ready();
      slice.expenses["e-1"]!.bills[0]!.claim = "draft";
      const { decision, slice: after } = run(slice, { type: "ReturnBill", billId: "b-1" }, ["r-1"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" },
          { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "returned" },
          { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(60000), reason: "returned" },
        ],
      });
      expect(after.expenses["e-1"]!.bills[0]).toMatchObject({ claim: null, cancelled: true });
      expect(derived(after)).toMatchObject({ openAmount: rupees(0), reason: { code: "refund_owed" }, bills: ["cancelled"] });
    });

    it.each([
      { type: "SplitExpectedBill", billId: "b-1", amount: rupees(100), fulfilledOn: "2026-11-21" },
      { type: "ExpectRefund", billId: "b-1", amount: rupees(100) },
      { type: "CancelBill", billId: "b-1" },
    ] as const)("$type on a Bill on a submitted Claim is locked too", (command) => {
      const slice = order(80000);
      slice.expenses["e-1"]!.bills[0]!.claim = "submitted";
      expect(run(slice, command, ["x"]).decision).toEqual({ ok: false, reason: "locked" });
    });

  });

  describe("MarkRefundReceived and settling", () => {
    const cancelled = () => run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
    const received = (refundId = "r-1", refundedOn = "2026-11-25") => ({ type: "MarkRefundReceived", refundId, refundedOn }) as const;

    it("Refund received: the expected Refund is received on its refunded-on date", () => {
      const { decision, slice } = run(cancelled(), received());
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [{ type: "RefundReceived", refundId: "r-1", expenseId: "e-1", refundedOn: "2026-11-25", amount: rupees(80000) }],
      });
      expect(refunds(slice)).toEqual([
        { id: "r-1", billId: "b-1", amount: rupees(80000), reason: "cancelled", received: true, receivedAmount: rupees(80000), writtenOff: false },
      ]);
    });

    // Owner decision A3: the amount actually received, the expected amount unless given.
    it("Refund received for less: ₹800.00 expected, ₹780.00 back after a bank fee → Open amount ₹20.00, mismatch ₹20.00", () => {
      const { decision, slice } = run(cancelled(), { ...received(), amount: rupees(78000) });
      expect(decision).toMatchObject({ ok: true, events: [{ type: "RefundReceived", refundId: "r-1", amount: rupees(78000) }] });
      expect(refunds(slice)[0]).toMatchObject({ amount: rupees(80000), receivedAmount: rupees(78000) });
      expect(derived(slice)).toEqual({ status: "open", openAmount: rupees(2000), reason: { code: "mismatch", amount: rupees(2000) }, bills: ["cancelled"] });
    });

    it("Refund received for more: ₹800.00 expected, ₹820.00 back → Open amount −₹20.00, mismatch −₹20.00", () => {
      const { slice } = run(cancelled(), { ...received(), amount: rupees(82000) });
      expect(derived(slice)).toMatchObject({ status: "open", openAmount: rupees(-2000), reason: { code: "mismatch", amount: rupees(-2000) } });
    });

    it("Expected Refund blocks settled; received, the fully cancelled Order settles", () => {
      expect(derived(cancelled())).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" } });
      expect(derived(run(cancelled(), received()).slice)).toEqual({ status: "settled", openAmount: rupees(0), reason: null, bills: ["cancelled"] });
    });

    it("Several Refunds: a cancelled and a returned Refund both count; settled only once both are received", () => {
      // ₹3,000.00: ₹1,200.00 Fulfilled and returned, the ₹1,800.00 remainder cancelled.
      let slice = run(fulfilled(), { type: "ReturnBill", billId: "b-2" }, ["r-1"]).slice;
      slice = run(slice, { type: "CancelBill", billId: "b-1" }, ["r-2"]).slice;
      expect(refunds(slice).map((r) => [r.amount.paise, r.reason])).toEqual([
        [120000, "returned"],
        [180000, "cancelled"],
      ]);
      expect(derived(slice).openAmount).toEqual(rupees(0));
      slice = run(slice, received("r-1")).slice;
      expect(derived(slice)).toMatchObject({ status: "open", reason: { code: "refund_owed" } });
      slice = run(slice, received("r-2")).slice;
      expect(derived(slice).status).toBe("settled");
    });

    it("Partly reimbursed Order: the first Invoice reimbursed while ₹1,800.00 is expected → stays open", () => {
      const slice = fulfilled();
      slice.expenses["e-1"]!.bills[1]!.claim = "reimbursed";
      expect(derived(slice)).toMatchObject({ status: "open", reason: { code: "awaiting_goods" }, bills: ["expected", "reimbursed"] });
    });

    it.each([
      ["receiving it twice", () => run(cancelled(), received()).slice, received(), { ok: false, reason: "invalid_transition" }],
      ["a date that does not exist", cancelled, received("r-1", "2026-11-31"), { ok: false, reason: "validation", field: "refundedOn" }],
      ["a Refund outside the Actor's slice", cancelled, received("r-9"), { ok: false, reason: "not_found" }],
      ["a received amount of ₹0.00", cancelled, { ...received(), amount: rupees(0) }, { ok: false, reason: "validation", field: "amount" }],
      ["a negative received amount", cancelled, { ...received(), amount: rupees(-100) }, { ok: false, reason: "validation", field: "amount" }],
      ["a received amount in paise fractions", cancelled, { ...received(), amount: rupees(0.5) }, { ok: false, reason: "validation", field: "amount" }],
    ])("refuses %s", (_, slice, command, rejection) => {
      expect(run(slice(), command).decision).toEqual(rejection);
    });
  });
});

// Expense corrections and their lock (expense-tracking). Figures from the spec.
describe("CorrectExpense", () => {
  const shop = (paise: number) => {
    const logged = decide(fresh, logExpense("shop", paise), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    return logged.events.reduce(apply, fresh);
  };
  const correct = (change: Partial<Omit<Extract<Command, { type: "CorrectExpense" }>, "type">>) =>
    ({ type: "CorrectExpense", expenseId: "e-1", ...change }) as const;

  it("Edit before submission: the Payment amount ₹1,000.00 corrected to ₹1,100.00 changes, with from and to", () => {
    const { decision, slice } = run(shop(100000), correct({ amount: rupees(110000) }));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "ExpenseCorrected", expenseId: "e-1", changes: { amount: { from: rupees(100000), to: rupees(110000) } } },
        // its bill to come has no document and waits for the whole Payment: it follows (owner, 23 Dec 2026)
        { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(110000) },
      ],
    });
    expect(slice.expenses["e-1"]!.amount).toEqual(rupees(110000));
    expect(derived(slice).openAmount).toEqual(rupees(0));
  });

  // Money gaps item 4 (owner money rule: never block): below what is Fulfilled is a Mismatch, never a refusal.
  it("an Order of ₹5,000.00 with a ₹3,000.00 invoice and ₹2,000.00 expected, Payment corrected to ₹2,500.00: expected used up, ₹500.00 Mismatch", () => {
    const slice = run(order(500000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(300000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
    const { decision, slice: after } = run(slice, correct({ amount: rupees(250000) }));
    expect(decision.ok && decision.events).toEqual([
      { type: "ExpenseCorrected", expenseId: "e-1", changes: { amount: { from: rupees(500000), to: rupees(250000) } } },
      { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "used_up" },
    ]);
    expect(derived(after).openAmount).toEqual(rupees(-50000)); // a Mismatch once its invoice is in
  });

  // Payment round 3, item 1: a bill follows only when it is the payment's only bill that isn't cancelled and nothing used
  // up can come back; lowered then raised is the before state, the ₹1,800.00 to come back, not the arrived bill grown.
  it("₹3,000.00 Order with ₹1,200.00 arrived, lowered to ₹1,200.00 then raised to ₹3,000.00: the ₹1,800.00 to come comes back, the arrived bill stays ₹1,200.00", () => {
    const before = run(order(300000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(120000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
    const lowered = run(before, correct({ amount: rupees(120000) })).slice;
    const { decision, slice: after } = run(lowered, correct({ amount: rupees(300000) }));
    expect(decision.ok && decision.events.slice(1)).toEqual([{ type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" }]);
    const bills = (s: Slice) => s.expenses["e-1"]!.bills.map((b) => [b.id, b.amount?.paise, !!b.cancelled]);
    expect(bills(after)).toEqual(bills(before));
    expect(derived(after)).toEqual(derived(before));
  });

  // ₹5,000.00 Order: a ₹3,000.00 Bill delivered (b-2) and the ₹2,000.00 left claimed without a bill (n-1).
  const claimedWithoutBill = () => {
    const split = run(order(500000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(300000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
    return run(split, { type: "CloseOrder", billId: "b-1", choice: "claim_without_bill" }, ["n-1"]).slice;
  };
  const onClaim = (slice: Slice, billIds: string[], status: ClaimStatus): Slice => ({
    ...slice,
    expenses: { "e-1": { ...slice.expenses["e-1"]!, bills: slice.expenses["e-1"]!.bills.map((b) => (billIds.includes(b.id) ? { ...b, claim: status, claimId: "c-1" } : b)) } },
    claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, status, name: "2026/December1" } },
  });
  // Fix round 1 P1 (owner money rule: never claim the same money twice): a line claimed without a bill on a Draft Claim is
  // lowered like one off every Claim, the change listed in the result; on a submitted Claim it stays, a Mismatch.
  it("₹2,000.00 claimed without a bill on a Draft Claim, Payment corrected from ₹5,000.00 to ₹4,000.00: the draft line is lowered to ₹1,000.00, listed", () => {
    const { decision, slice: after } = run(onClaim(claimedWithoutBill(), ["n-1"], "draft"), correct({ amount: rupees(400000) }));
    expect(decision.ok && decision.events).toEqual([
      { type: "ExpenseCorrected", expenseId: "e-1", changes: { amount: { from: rupees(500000), to: rupees(400000) } } },
      { type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(100000) },
    ]);
    expect(derived(after).openAmount).toEqual(rupees(0));
    expect(claimView(after, "c-1")!.total).toEqual(rupees(100000));
  });
  it("that draft line used up whole (Payment to ₹3,000.00): it comes off the Draft, which goes with its last line", () => {
    const { decision } = run(onClaim(claimedWithoutBill(), ["n-1"], "draft"), correct({ amount: rupees(300000) }));
    expect(decision.ok && decision.events.slice(1)).toEqual([
      { type: "BillRemovedFromClaim", billId: "n-1", expenseId: "e-1" },
      { type: "BillCancelled", billId: "n-1", expenseId: "e-1", reason: "used_up" },
      { type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE },
    ]);
  });
  it("on a submitted Claim the line stays as sent when the Payment is corrected (owner N10) or a ₹1,000.00 Bill moves in: ₹1,000.00 shows as a Mismatch", () => {
    const submitted = onClaim(claimedWithoutBill(), ["n-1"], "submitted");
    const corrected = run(submitted, correct({ amount: rupees(400000) }));
    expect(corrected.decision.ok && corrected.decision.events.map((e) => e.type)).toEqual(["ExpenseCorrected"]);
    expect(derived(corrected.slice).openAmount).toEqual(rupees(-100000));
    const logged = decide({ ...submitted, newIds: ["e-2", "b-9"] }, logExpense("shop", 100000), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    const two = logged.events.reduce(apply, submitted);
    const { decision, slice: after } = run(two, { type: "MoveBill", billId: "b-9", toExpenseId: "e-1" });
    expect(decision.ok && decision.events.filter((e) => "billId" in e && e.billId === "n-1")).toEqual([]);
    expect(derived(after).openAmount).toEqual(rupees(-100000));
  });
  // Fix round 1 P1, last safety net: a Claim whose lines would take the Order past the higher of its Payment and its Bills
  // is never filed.
  it("SubmitClaim refuses a Claim whose lines would claim ₹5,000.00 of a ₹4,000.00 Order with ₹3,000.00 in Bills (over_payment); ₹4,000.00 files", () => {
    const drafted = onClaim(claimedWithoutBill(), ["b-2", "n-1"], "draft");
    const over: Slice = { ...drafted, expenses: { "e-1": { ...drafted.expenses["e-1"]!, amount: rupees(400000) } } };
    const submit = { type: "SubmitClaim", claimId: "c-1", submittedOn: "2026-11-20" } as const;
    expect(run(over, submit).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "over_payment", expenseId: "e-1", billIds: ["b-2", "n-1"] });
    const fits: Slice = { ...over, expenses: { "e-1": { ...over.expenses["e-1"]!, bills: over.expenses["e-1"]!.bills.map((b) => (b.id === "n-1" ? { ...b, amount: rupees(100000) } : b)) } } };
    expect(run(fits, submit).decision.ok).toBe(true);
  });
  // Fix round 2 item 2: the over_payment check runs when a Bill becomes ready to file, so it never reaches a Draft and
  // strands the rest of the Claim at SubmitClaim; the refusal names the Expense and the Bills that push it over.
  it("₹3,000.00 and ₹2,000.00 claimed without a bill on a sent Claim, then the ₹2,000.00 invoice arrives: not ready to file (over_payment, naming it); the Draft's other lines still file", () => {
    const sent = onClaim(claimedWithoutBill(), ["b-2", "n-1"], "submitted");
    const arrived = { id: "i-1", kind: "invoice" as const, amount: rupees(200000), billNo: "SI-50", billDate: "2026-11-22", fulfilledOn: "2026-11-22", paperlessId: 50, differs: false, remarks: null, cancelled: false, closedAs: null, fromBillId: null, claim: null };
    const wire = { ...sent.expenses["e-1"]!, id: "e-2", whatFor: "Wire", amount: rupees(10000), bills: [{ ...arrived, id: "w-2", amount: rupees(10000), paperlessId: 51, claim: "draft" as const, claimId: "c-2" }] };
    const slice: Slice = {
      ...sent,
      expenses: { "e-1": { ...sent.expenses["e-1"]!, whatFor: "Solder", bills: [...sent.expenses["e-1"]!.bills, arrived] }, "e-2": wire },
      claims: { ...sent.claims, "c-2": { id: "c-2", claimantId: mickey.claimantId, fundId: MAKERSPACE, status: "draft", name: "2026/December2" } },
    };
    expect(fileBlock(slice, "i-1")).toEqual({ reason: "over_payment", expenseId: "e-1", billIds: ["i-1"] });
    expect(run(slice, { type: "AddBill", claimId: "c-2", billId: "i-1" }).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "over_payment", expenseId: "e-1", billIds: ["i-1"] });
    expect(run(slice, { type: "SubmitClaim", claimId: "c-2", submittedOn: "2026-11-23" }).decision.ok).toBe(true);
  });
  // Fix round 1 P2 (never lose money silently): a Payment corrected down takes off only what the Bills then exceed it by.
  it("₹2,000.00 claimed without a bill, Payment ₹5,000.00 corrected to ₹5,100.00 (₹100.00 Mismatch) and back: the line stays ₹2,000.00", () => {
    const up = run(claimedWithoutBill(), correct({ amount: rupees(510000) })).slice;
    expect(derived(up).openAmount).toEqual(rupees(10000));
    const { decision, slice: back } = run(up, correct({ amount: rupees(500000) }));
    expect(decision.ok && decision.events).toHaveLength(1);
    expect(back.expenses["e-1"]!.bills.find((b) => b.id === "n-1")!.amount).toEqual(rupees(200000));
    expect(derived(back).openAmount).toEqual(rupees(0));
  });

  it("corrects payee and paid-on date together; a value kept as it was is left out of the event", () => {
    const { decision, slice } = run(shop(100000), correct({ amount: rupees(100000), payee: "Courage Hardware", paidOn: "2026-11-18" }));
    expect(decision).toMatchObject({
      ok: true,
      events: [
        {
          type: "ExpenseCorrected",
          changes: { payee: { from: "Gizmo Parts Bazaar", to: "Courage Hardware" }, paidOn: { from: "2026-11-19", to: "2026-11-18" } },
        },
      ],
    });
    expect(decision.ok && Object.keys((decision.events[0] as { changes: object }).changes)).toEqual(["payee", "paidOn"]);
    expect(slice.expenses["e-1"]).toMatchObject({ amount: rupees(100000), payee: "Courage Hardware", paidOn: "2026-11-18" });
  });

  it("keeping every value changes nothing: Ok with no events", () => {
    expect(run(shop(100000), correct({ amount: rupees(100000), payee: "Gizmo Parts Bazaar" })).decision).toEqual({ ok: true, events: [], jobs: [] });
  });

  it("Edit blocked after submission: a Bill on a submitted Claim locks the payee and date, and a change beside the amount; the amount alone is corrected (owner N10)", () => {
    const slice = shop(100000);
    slice.expenses["e-1"]!.bills[0]!.claim = "submitted";
    for (const change of [{ payee: "Courage Hardware" }, { paidOn: "2026-11-18" }, { amount: rupees(110000), payee: "Courage Hardware" }])
      expect(run(slice, correct(change)).decision).toEqual({ ok: false, reason: "locked" });
    expect(run(slice, correct({ amount: rupees(110000) })).decision.ok).toBe(true);
  });

  it("Edit blocked after submission: Fund, Purpose and What for lock with the other corrected fields", () => {
    const slice: Slice = { ...shop(100000), links: { funds: { "f-travel": true }, purposes: { "p-trip": { fundId: "f-travel" } }, paymentMethods: {}, fallback: { fundId: MAKERSPACE, purposeId: null } } };
    slice.expenses["e-1"]!.bills[0]!.claim = "submitted";
    for (const change of [{ fundId: "f-travel" }, { purposeId: "p-trip" }, { whatFor: "Bus fare" }])
      expect(run(slice, correct(change)).decision, JSON.stringify(change)).toEqual({ ok: false, reason: "locked" });
    slice.expenses["e-1"]!.bills[0]!.claim = "draft";
    expect(run(slice, correct({ purposeId: "p-trip", whatFor: "Bus fare" })).slice.expenses["e-1"]).toMatchObject({ fundId: "f-travel", purposeId: "p-trip", whatFor: "Bus fare" });
  });

  // Payment method (expense-tracking "Expense corrections and their lock"; identity-access "Claimant-defined Payment methods").
  const withMethods = (): Slice => ({
    ...shop(100000),
    links: { funds: {}, purposes: {}, paymentMethods: { "pm-card": { archived: false }, "pm-old": { archived: true } }, fallback: { fundId: MAKERSPACE, purposeId: null } },
  });

  it("Payment method: none corrected to the Claimant's own \"Travel card\", with from and to; null takes it off again", () => {
    const { decision, slice } = run(withMethods(), correct({ paymentMethodId: "pm-card" }));
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "ExpenseCorrected", expenseId: "e-1", changes: { paymentMethodId: { from: null, to: "pm-card" } } }] });
    expect(slice.expenses["e-1"]!.paymentMethodId).toBe("pm-card");
    expect(run(slice, correct({ paymentMethodId: null })).slice.expenses["e-1"]!.paymentMethodId).toBeNull();
  });

  it("Edit blocked after submission: the Payment method locks with the amount, payee and date; back in draft it is editable", () => {
    const slice = withMethods();
    slice.expenses["e-1"]!.bills[0]!.claim = "submitted";
    expect(run(slice, correct({ paymentMethodId: "pm-card" })).decision).toEqual({ ok: false, reason: "locked" });
    slice.expenses["e-1"]!.bills[0]!.claim = "draft";
    expect(run(slice, correct({ paymentMethodId: "pm-card" })).slice.expenses["e-1"]!.paymentMethodId).toBe("pm-card");
  });

  it("Archived method: it is not offered, so naming it is validation; an Expense that has it keeps it", () => {
    expect(run(withMethods(), correct({ paymentMethodId: "pm-old" })).decision).toEqual({ ok: false, reason: "validation", field: "paymentMethodId" });
    const slice = withMethods();
    slice.expenses["e-1"]!.paymentMethodId = "pm-old";
    expect(run(slice, correct({ paymentMethodId: "pm-old", payee: "Courage Hardware" })).slice.expenses["e-1"]).toMatchObject({ paymentMethodId: "pm-old", payee: "Courage Hardware" });
  });

  it("a method outside the Claimant's own is not_found, a built-in name included", () => {
    for (const paymentMethodId of ["pm-theirs", "constructor", "__proto__"])
      expect(run(withMethods(), correct({ paymentMethodId })).decision, paymentMethodId).toEqual({ ok: false, reason: "not_found" });
  });

  it("LogExpense records the method named, or none (\"not recorded\") when it names none", () => {
    const named = decide({ ...withMethods(), newIds: ["e-2", "b-2"] }, { ...logExpense("shop", 100), paymentMethodId: "pm-card" }, mickey, now);
    expect(named).toMatchObject({ ok: true, events: [{ type: "ExpenseLogged", paymentMethodId: "pm-card" }, { type: "BillAdded" }] });
    expect(decide(fresh, logExpense("shop", 100), mickey, now)).toMatchObject({ ok: true, events: [{ type: "ExpenseLogged", paymentMethodId: null }, { type: "BillAdded" }] });
    expect(decide({ ...withMethods(), newIds: ["e-2", "b-2"] }, { ...logExpense("shop", 100), paymentMethodId: "pm-old" }, mickey, now)).toEqual({
      ok: false,
      reason: "validation",
      field: "paymentMethodId",
    });
  });

  it("Unlocked by recall: the only Claim holding its Bill back in draft, the amount is editable again", () => {
    const slice = shop(100000);
    slice.expenses["e-1"]!.bills[0]!.claim = "draft";
    expect(run(slice, correct({ amount: rupees(110000) })).decision).toMatchObject({ ok: true, events: [{ type: "ExpenseCorrected" }] });
  });

  it("a draft Expense is corrected like an open one", () => {
    const slice = shop(100000);
    slice.expenses["e-1"]!.draft = true;
    expect(run(slice, correct({ amount: rupees(110000) })).decision).toMatchObject({ ok: true });
  });

  it.each([
    ["a zero amount", correct({ amount: rupees(0) }), { ok: false, reason: "validation", field: "amount" }],
    ["fractional paise", correct({ amount: rupees(10.5) }), { ok: false, reason: "validation", field: "amount" }],
    ["a date that does not exist", correct({ paidOn: "2026-02-30" }), { ok: false, reason: "validation", field: "paidOn" }],
    ["an Expense outside the Actor's slice", { ...correct({ amount: rupees(100) }), expenseId: "e-9" }, { ok: false, reason: "not_found" }],
  ])("refuses %s", (_, command, rejection) => {
    expect(run(shop(100000), command).decision).toEqual(rejection);
  });

  it("refuses a closed Expense", () => {
    const slice = shop(100000);
    slice.expenses["e-1"]!.closedReason = "written_off";
    expect(run(slice, correct({ amount: rupees(110000) })).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// Bill corrections after a document is attached (expense-tracking). Figures from the spec.
describe("CorrectBill and ConfirmDiffers", () => {
  // A shop Bill of ₹1,180.00 whose Invoice document is attached (no command attaches one until LogDocument, Phase 2).
  const documented = () => {
    const logged = decide(fresh, logExpense("shop", 118000), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    const slice = logged.events.reduce(apply, fresh);
    Object.assign(slice.expenses["e-1"]!.bills[0]!, { paperlessId: 7, kind: "invoice" });
    return slice;
  };
  const bill = (slice: Slice) => slice.expenses["e-1"]!.bills[0]!;
  const correct = (change: Partial<Omit<Extract<Command, { type: "CorrectBill" }>, "type">>) =>
    ({ type: "CorrectBill", billId: "b-1", ...change }) as const;
  const confirm = { type: "ConfirmDiffers", billId: "b-1" } as const;

  it("Reader got the amount wrong: ₹1,180.00 changed to ₹1,108.00 → the Bill differs from the document, with from and to", () => {
    const { decision, slice } = run(documented(), correct({ amount: rupees(110800) }));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { amount: { from: rupees(118000), to: rupees(110800) } }, differs: true },
        // what the Claimant typed is confirmed: a later Reading never overwrites it (task 3.2b)
        { type: "FieldsConfirmed", billId: "b-1", expenseId: "e-1", fields: ["total"] },
      ],
    });
    expect(bill(slice)).toMatchObject({ amount: rupees(110800), differs: true, confirmed: ["total"] });
    expect(derived(slice).openAmount).toEqual(rupees(7200));
  });

  it("Confirmed against the document: the differs mark is cleared", () => {
    const edited = run(documented(), correct({ amount: rupees(110800) })).slice;
    const { decision, slice } = run(edited, confirm);
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "DiffersConfirmed", billId: "b-1", expenseId: "e-1" }] });
    expect(bill(slice)).toMatchObject({ amount: rupees(110800), differs: false });
  });

  it("corrects Bill number and date too; a value kept as it was is left out", () => {
    const { decision, slice } = run(documented(), correct({ amount: rupees(118000), billNo: "GPB/2611/042", billDate: "2026-11-18" }));
    expect(decision).toMatchObject({
      ok: true,
      events: [{ changes: { billNo: { from: null, to: "GPB/2611/042" }, billDate: { from: null, to: "2026-11-18" } }, differs: true }, { type: "FieldsConfirmed", fields: ["billNo", "date"] }],
    });
    expect(decision.ok && Object.keys((decision.events[0] as { changes: object }).changes)).toEqual(["billNo", "billDate"]);
    expect(bill(slice)).toMatchObject({ billNo: "GPB/2611/042", billDate: "2026-11-18" });
  });

  it("a remark is not a document value: editing it never marks the Bill as differing", () => {
    const { decision, slice } = run(documented(), correct({ remarks: "Bought for the laser cutter" }));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [{ type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { remarks: { from: null, to: "Bought for the laser cutter" } }, differs: false }],
    });
    expect(bill(slice)).toMatchObject({ remarks: "Bought for the laser cutter", differs: false });
  });

  it("Claim without a bill: the No bill's remark \"No invoice from seller\" can be edited, never emptied", () => {
    const closed = run(order(27000), { type: "CloseOrder", billId: "b-1", choice: "claim_without_bill" }, ["b-2"]).slice;
    const edit = (remarks: string) => run(closed, { type: "CorrectBill", billId: "b-2", remarks });
    expect(edit("No invoice from seller; refund refused").slice.expenses["e-1"]!.bills[1]!.remarks).toBe("No invoice from seller; refund refused");
    expect(edit("  ").decision).toEqual({ ok: false, reason: "validation", field: "remarks" });
  });

  it("keeping every value changes nothing and does not mark the Bill", () => {
    expect(run(documented(), correct({ amount: rupees(118000) })).decision).toEqual({ ok: true, events: [], jobs: [] });
  });

  it("Locked after submission: a Bill on a submitted Claim refuses the edit and the confirm", () => {
    const slice = run(documented(), correct({ amount: rupees(110800) })).slice;
    bill(slice).claim = "submitted";
    expect(run(slice, correct({ amount: rupees(118000) })).decision).toEqual({ ok: false, reason: "locked" });
    expect(run(slice, confirm).decision).toEqual({ ok: false, reason: "locked" });
  });

  it("a Bill on a draft Claim stays editable", () => {
    const slice = documented();
    bill(slice).claim = "draft";
    expect(run(slice, correct({ amount: rupees(110800) })).decision).toMatchObject({ ok: true, events: [{ type: "BillCorrected" }, { type: "FieldsConfirmed" }] });
  });

  it("a No bill has no document: it is corrected and never differs", () => {
    const slice = documented();
    Object.assign(bill(slice), { paperlessId: null, kind: "no_bill" });
    const { decision } = run(slice, correct({ amount: rupees(110800) }));
    expect(decision).toMatchObject({ ok: true, events: [{ type: "BillCorrected", differs: false }] });
  });

  it.each([
    ["a Bill without its document (the spec defines corrections after one is attached)", (s: Slice) => Object.assign(bill(s), { paperlessId: null })],
    ["a cancelled Bill", (s: Slice) => Object.assign(bill(s), { cancelled: true })],
  ])("refuses %s as invalid_transition", (_, change) => {
    const slice = documented();
    change(slice);
    expect(run(slice, correct({ amount: rupees(110800) })).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it.each([
    ["a zero amount", correct({ amount: rupees(0) }), "amount"],
    ["a date that does not exist", correct({ billDate: "2026-02-30" }), "billDate"],
  ])("refuses %s as validation", (_, command, field) => {
    expect(run(documented(), command).decision).toEqual({ ok: false, reason: "validation", field });
  });

  it("refuses a Bill number on anything but an Invoice", () => {
    const slice = documented();
    bill(slice).kind = "informal";
    expect(run(slice, correct({ billNo: "42" })).decision).toEqual({ ok: false, reason: "validation", field: "billNo" });
  });

  it("refuses confirming a Bill that does not differ, or one outside the Actor's slice", () => {
    expect(run(documented(), confirm).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(documented(), { ...confirm, billId: "b-9" }).decision).toEqual({ ok: false, reason: "not_found" });
  });

  // Bill review's commands on real bills (23 Dec 2026): seller and GSTIN, set without confirming, Not on the bill, undo a confirm.
  it("corrects the seller and GSTIN: saved, differing from the document, and confirmed", () => {
    const { decision, slice } = run(documented(), correct({ vendor: "Duckburg Components Pvt Ltd", gstin: "00AAKCD4821M1ZR" }));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { vendor: { from: null, to: "Duckburg Components Pvt Ltd" }, gstin: { from: null, to: "00AAKCD4821M1ZR" } }, differs: true },
        { type: "FieldsConfirmed", billId: "b-1", expenseId: "e-1", fields: ["vendor", "gstin"] },
      ],
    });
    expect(bill(slice)).toMatchObject({ vendor: "Duckburg Components Pvt Ltd", gstin: "00AAKCD4821M1ZR", confirmed: ["vendor", "gstin"] });
  });

  it("refuses a GSTIN not in the form the reader checks, and a blank seller", () => {
    expect(run(documented(), correct({ gstin: "00AAKCD4821" })).decision).toEqual({ ok: false, reason: "validation", field: "gstin" });
    expect(run(documented(), correct({ vendor: "  " })).decision).toEqual({ ok: false, reason: "validation", field: "vendor" });
  });

  it("sets a value without confirming it: saved, and the field still waits", () => {
    const { decision, slice } = run(documented(), correct({ billDate: "2026-11-14", confirm: false }));
    expect(decision).toMatchObject({ ok: true, events: [{ type: "BillCorrected", changes: { billDate: { from: null, to: "2026-11-14" } } }] });
    expect(decision.ok && decision.events).toHaveLength(1);
    expect(bill(slice)).toMatchObject({ billDate: "2026-11-14" });
    expect(bill(slice).confirmed ?? []).toEqual([]);
  });

  it("set without confirming on a confirmed Bill reopens only the edited field; the rest stay confirmed (round 2, 23 Dec)", () => {
    const all = ["total", "date", "billNo", "vendor", "gstin"] as const;
    const confirmed = run(documented(), { type: "ConfirmFields", billId: "b-1", fields: all }).slice;
    const { decision, slice } = run(confirmed, correct({ billDate: "2026-11-14", confirm: false }));
    expect(decision).toMatchObject({ ok: true, events: [{ type: "BillCorrected" }, { type: "FieldsUnconfirmed", billId: "b-1", expenseId: "e-1", fields: ["date"] }] });
    expect(bill(slice).confirmed).toEqual(["total", "billNo", "vendor", "gstin"]);
    // the same value again changes nothing and reopens nothing
    expect(run(slice, correct({ billDate: "2026-11-14", confirm: false })).decision).toEqual({ ok: true, jobs: [], events: [] });
  });

  it("Not on the bill: the GSTIN is confirmed with no value; the total, date, seller and an Invoice's number never are", () => {
    const read = documented();
    bill(read).gstin = "00AAKCD4821M1ZR";
    const { decision, slice } = run(read, { type: "MarkNotOnBill", billId: "b-1", field: "gstin" });
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "BillCorrected", billId: "b-1", expenseId: "e-1", changes: { gstin: { from: "00AAKCD4821M1ZR", to: null } }, differs: true },
        { type: "FieldsConfirmed", billId: "b-1", expenseId: "e-1", fields: ["gstin"] },
      ],
    });
    expect(bill(slice)).toMatchObject({ gstin: null, confirmed: ["gstin"] });
    // nothing read: only the confirm
    expect(run(documented(), { type: "MarkNotOnBill", billId: "b-1", field: "gstin" }).decision).toEqual({ ok: true, jobs: [], events: [{ type: "FieldsConfirmed", billId: "b-1", expenseId: "e-1", fields: ["gstin"] }] });
    for (const field of ["total", "date", "vendor", "billNo"] as const)
      expect(run(documented(), { type: "MarkNotOnBill", billId: "b-1", field }).decision).toEqual({ ok: false, reason: "validation", field: "field" });
    const informal = documented();
    bill(informal).kind = "informal";
    expect(run(informal, { type: "MarkNotOnBill", billId: "b-1", field: "billNo" }).decision).toMatchObject({ ok: true, events: [{ type: "FieldsConfirmed", fields: ["billNo"] }] });
  });

  it("undoes a confirm: exactly the fields named wait again, the values unchanged; refused on a submitted Claim", () => {
    const all = ["total", "date", "billNo", "vendor", "gstin"] as const;
    const confirmed = run(documented(), { type: "ConfirmFields", billId: "b-1", fields: all }).slice;
    const { decision, slice } = run(confirmed, { type: "UnconfirmFields", billId: "b-1", fields: all });
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "FieldsUnconfirmed", billId: "b-1", expenseId: "e-1", fields: [...all] }] });
    expect(bill(slice)).toMatchObject({ amount: rupees(118000), confirmed: [] });
    // a field not confirmed is left out; none confirmed is nothing to do
    expect(run(run(documented(), { type: "ConfirmFields", billId: "b-1", fields: ["total"] }).slice, { type: "UnconfirmFields", billId: "b-1", fields: ["total", "date"] }).decision).toMatchObject({ ok: true, events: [{ fields: ["total"] }] });
    expect(run(documented(), { type: "UnconfirmFields", billId: "b-1", fields: ["total"] }).decision).toEqual({ ok: true, jobs: [], events: [] });
    bill(confirmed).claim = "submitted";
    expect(run(confirmed, { type: "UnconfirmFields", billId: "b-1", fields: all }).decision).toEqual({ ok: false, reason: "locked" });
    expect(run(confirmed, { type: "UnconfirmFields", billId: "b-1", fields: all }, [], { ...mickey, via: "mcp" }).decision).toEqual({ ok: false, reason: "forbidden" });
  });
});

// Closing an Expense (expense-tracking; FUNCTIONAL §3.1). Figures from the spec where it gives them.
describe("CloseExpense", () => {
  // ₹3,000.00 Order: ₹1,200.00 Fulfilled (b-2), ₹500.00 of the remainder cancelled (expected Refund r-1), ₹1,300.00 still expected (b-1).
  const withRefund = () => run(fulfilled(), { type: "ExpectRefund", billId: "b-1", amount: rupees(50000) }, ["r-1"]).slice;
  type Close = Extract<Command, { type: "CloseExpense" }>;
  const close = (reason: Close["reason"], refunds: Close["refunds"] = {}) => ({ type: "CloseExpense", expenseId: "e-1", reason, refunds }) as const;
  const retag = (addTags: string[]) => retagJob({ expenseId: "e-1" }, addTags);

  it("Close as written off: unclaimed Bills become cancelled, the expected Refund is written off as chosen, documents lose their reimb:* tag", () => {
    const { decision, slice } = run(withRefund(), close("written_off", { "r-1": "written_off" }));
    expect(decision).toEqual({
      ok: true,
      events: [
        { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" },
        { type: "BillCancelled", billId: "b-2", expenseId: "e-1", reason: "cancelled" },
        { type: "RefundWrittenOff", refundId: "r-1", expenseId: "e-1", amount: rupees(50000) },
        { type: "ExpenseClosed", expenseId: "e-1", reason: "written_off" },
      ],
      jobs: [retag([])],
    });
    expect(derived(slice)).toMatchObject({ status: "closed", bills: ["cancelled", "cancelled"] });
    expect(refunds(slice).map(deriveRefund)).toEqual(["written_off"]);
    // Written off leaves Σ Refunds and joins Σ written off: ₹3,000.00 − ₹0 − ₹0 − ₹500.00.
    expect(slice.expenses["e-1"]!.writtenOff).toEqual(rupees(50000));
    expect(derived(slice).openAmount).toEqual(rupees(250000));
  });

  it("an expected Refund kept expected stays expected, and is received later on the closed Expense", () => {
    const closed = run(withRefund(), close("duplicate", { "r-1": "expected" })).slice;
    expect(refunds(closed).map(deriveRefund)).toEqual(["expected"]);
    expect(closed.expenses["e-1"]!.writtenOff).toEqual(rupees(0));
    const received = run(closed, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-26" });
    expect(received.decision).toMatchObject({ ok: true });
    expect(refunds(received.slice).map(deriveRefund)).toEqual(["received"]);
  });

  it.each(["duplicate", "written_off"] as const)("Paperless tags on close: %s removes reimb:* and adds no tag", (reason) => {
    expect(run(withRefund(), close(reason, { "r-1": "expected" })).decision).toMatchObject({ ok: true, jobs: [retag([])] });
  });

  it("a received Refund is not asked about and stays received", () => {
    const slice = run(withRefund(), { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25" }).slice;
    const { decision } = run(slice, close("written_off"));
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillCancelled", "BillCancelled", "ExpenseClosed"]);
    expect(run(slice, close("written_off", { "r-1": "written_off" })).decision).toEqual({ ok: false, reason: "validation", field: "refunds" });
  });

  it("Closing takes Bills off a draft Claim (decision O3): the Bill leaves that draft Claim and is cancelled, as a return does", () => {
    const slice = withRefund();
    slice.expenses["e-1"]!.bills[1]!.claim = "draft";
    slice.expenses["e-1"]!.bills[1]!.claimId = "c-1";
    const { decision, slice: closed } = run(slice, close("written_off", { "r-1": "expected" }));
    expect(decision).toMatchObject({
      ok: true,
      events: [
        { type: "BillCancelled", billId: "b-1", reason: "cancelled" },
        { type: "BillRemovedFromClaim", billId: "b-2", expenseId: "e-1" },
        { type: "BillCancelled", billId: "b-2", expenseId: "e-1", reason: "cancelled" },
        { type: "ExpenseClosed" },
      ],
    });
    expect(closed.expenses["e-1"]!.bills[1]).toMatchObject({ claim: null, claimId: null, cancelled: true });
    expect(derived(closed)).toMatchObject({ status: "closed", bills: ["cancelled", "cancelled"] });
  });

  it("Closed from open or draft: status becomes closed", () => {
    const draft = order(80000);
    draft.expenses["e-1"]!.draft = true;
    expect(derived(run(draft, close("duplicate")).slice).status).toBe("closed");
    expect(derived(run(order(80000), close("duplicate")).slice).status).toBe("closed");
  });

  it("A Bill on a submitted Claim no longer blocks closing: it is asked about, so a close without its choice names it (D2)", () => {
    const slice = withRefund();
    Object.assign(slice.expenses["e-1"]!.bills[1]!, { claim: "submitted", claimId: "c-1" });
    expect(run(slice, close("written_off", { "r-1": "expected" })).decision).toEqual({ ok: false, reason: "needs_choice", billIds: ["b-2"] });
  });

  it("refuses closing a closed or settled Expense", () => {
    const closed = run(order(80000), close("duplicate")).slice;
    expect(run(closed, close("written_off")).decision).toEqual({ ok: false, reason: "invalid_transition" });
    let settled = run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
    settled = run(settled, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25" }).slice;
    expect(derived(settled).status).toBe("settled");
    expect(run(settled, close("written_off")).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it.each([
    ["no answer for an expected Refund", close("written_off"), "refunds"],
    ["an answer for a Refund that is not there", close("written_off", { "r-1": "expected", "r-9": "written_off" }), "refunds"],
    ["an answer that is neither", close("written_off", { "r-1": "forgotten" as never }), "refunds"],
    ["an unknown reason", close("lost" as never, { "r-1": "expected" }), "reason"],
  ])("refuses %s as validation", (_, command, field) => {
    expect(run(withRefund(), command).decision).toEqual({ ok: false, reason: "validation", field });
  });

  it("refuses an Expense outside the Actor's slice", () => {
    expect(run(withRefund(), { ...close("written_off"), expenseId: "e-9" }).decision).toEqual({ ok: false, reason: "not_found" });
  });

  it("a written-off Refund is not received later", () => {
    const closed = run(withRefund(), close("written_off", { "r-1": "written_off" })).slice;
    expect(run(closed, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-26" }).decision).toEqual({
      ok: false,
      reason: "invalid_transition",
    });
  });
});

// Closing per Bill with a document (D2; expense-tracking "Closing an Expense"; tasks 4.2e, 4.2f). Figures from the spec.
describe("CloseExpense per Bill with a document (D2)", () => {
  const TRAVEL = "00000000-0000-7000-8000-0000000000f2";
  // E-213 (e-1): a ₹2,770.00 Order whose B-431 (b-2) of ₹730.00 came with its document, ready; ₹2,040.00 still expected on b-1.
  const e213 = () => {
    const slice = run(order(277000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(73000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
    Object.assign(slice.expenses["e-1"]!.bills[1]!, { kind: "invoice", paperlessId: 7 });
    return slice;
  };
  // And E-209 (e-2): a ₹1,000.00 Order of the same Claimant still expecting its goods (b-9).
  const withE209 = (slice: Slice, fields: Partial<ExpenseState> = {}): Slice => {
    const logged = decide({ ...slice, newIds: ["e-2", "b-9"] }, logExpense("online", 100000), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    const both = logged.events.reduce(apply, slice);
    Object.assign(both.expenses["e-2"]!, fields);
    return both;
  };
  // B-431 on Mickey's Makerspace draft c-1.
  const drafted = (slice: Slice): Slice => {
    Object.assign(slice.expenses["e-1"]!.bills[1]!, { claim: "draft", claimId: "c-1" });
    slice.expenses["e-1"]!.whatFor = "Servo";
    return { ...slice, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, status: "draft" } } };
  };
  type Close = Extract<Command, { type: "CloseExpense" }>;
  const close = (reason: Close["reason"], bills?: Close["bills"]): Close => ({ type: "CloseExpense", expenseId: "e-1", reason, refunds: {}, ...(bills && { bills }) });
  const retag = (addTags: string[]) => retagJob({ expenseId: "e-1" }, addTags);
  const b431 = (slice: Slice) => Object.values(slice.expenses).flatMap((e) => e.bills).find((b) => b.id === "b-2")!;

  it("Nothing preselected: a close with no choice for B-431 is refused, naming it; the choices read offers all three", () => {
    expect(run(e213(), close("written_off")).decision).toEqual({ ok: false, reason: "needs_choice", billIds: ["b-2"] });
    expect(run(e213(), close("written_off", {})).decision).toEqual({ ok: false, reason: "needs_choice", billIds: ["b-2"] });
    expect(closeChoices(e213(), "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-2", choices: ["keep", "move", "drop"] }], keepAtMost: rupees(277000), refunds: [] });
  });

  it("Keep it: B-431 stays ready and untouched, the ₹2,040.00 without a document is written off with that reason, E-213 stays open", () => {
    const { decision, slice } = run(e213(), close("written_off", { "b-2": { choice: "keep" } }));
    expect(decision).toEqual({
      ok: true,
      events: [
        { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(204000) },
      ],
      jobs: [], // not closed: its documents keep their tags
    });
    expect(b431(slice)).toEqual(b431(e213()));
    expect(slice.expenses["e-1"]!.writtenOff).toEqual(rupees(204000));
    // Open until B-431 settles: nothing expected, ₹0.00 open, a ready Bill (Why an Expense is open).
    expect(derived(slice)).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: ["cancelled", "ready"] });
    // Open until it settles, never closed on its own: a later change that reopens a gap is a mismatch as usual.
    const corrected = run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(280000) }).slice;
    expect(derived(corrected)).toMatchObject({ status: "open", openAmount: rupees(3000), reason: { code: "mismatch", amount: rupees(3000) } });
    // Nothing more to write off when it is closed again; Don't claim it then closes it.
    const again = run(slice, close("duplicate", { "b-2": { choice: "drop" } }));
    expect(again.decision).toMatchObject({ ok: true, events: [{ type: "BillCancelled", billId: "b-2" }, { type: "ExpenseClosed" }] });
  });

  it("Keep one, Don't claim another: the dropped Bill's document loses its reimb:* tag and gains none (owner S5: no personal tag)", () => {
    const two = run(e213(), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(10000), fulfilledOn: "2026-11-22" }, ["b-3"]).slice;
    Object.assign(two.expenses["e-1"]!.bills[2]!, { kind: "invoice", paperlessId: 9 });
    const dropped = (addTags: string[]) => retagJob({ billId: "b-3", paperlessId: 9 }, addTags);
    const choices = { "b-2": { choice: "keep" }, "b-3": { choice: "drop" } } as const;
    expect(run(two, close("written_off", choices)).decision).toMatchObject({ ok: true, jobs: [dropped([])] });
  });

  it("Keep it on a draft Claim: B-431 stays on the draft, and E-213's reason is in claim", () => {
    const { decision, slice } = run(drafted(e213()), close("written_off", { "b-2": { choice: "keep" } }));
    expect(decision).toMatchObject({ ok: true, events: [{ type: "BillCancelled", billId: "b-1" }, { type: "ExpenseRemainderWrittenOff", reason: "written_off", amount: rupees(204000) }] });
    expect(b431(slice)).toMatchObject({ claim: "draft", claimId: "c-1" });
    expect(slice.claims).toHaveProperty("c-1");
    expect(derived(slice)).toMatchObject({ status: "open", reason: { code: "in_claim" } });
  });

  it("Move it to another payment: B-431 belongs to E-209, whose expected Bill takes it, and E-213 is closed", () => {
    const { decision, slice } = run(withE209(e213()), close("duplicate", { "b-2": { choice: "move", toExpenseId: "e-2" } }));
    expect(decision).toEqual({
      ok: true,
      events: [
        { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" },
        { type: "BillMoved", billId: "b-2", fromExpenseId: "e-1", toExpenseId: "e-2" },
        { type: "ExpectedBillReduced", billId: "b-9", expenseId: "e-2", amount: rupees(27000) },
        { type: "ExpenseClosed", expenseId: "e-1", reason: "duplicate" },
      ],
      // B-431's document names E-209 now (decide: documentJobs)
      jobs: [retag([]), { name: "paperless.setTags", data: { billId: "b-2", paperlessId: 7, addTags: [], removeTags: [] } }],
    });
    expect(slice.expenses["e-2"]!.bills.map((b) => b.id)).toEqual(["b-9", "b-2"]);
    expect(derived(slice).status).toBe("closed");
  });

  it("a Bill not yet Fulfilled is not asked about, even with a document: it is cancelled, so a Move never changes a kept one", () => {
    const slice = withE209(e213());
    Object.assign(slice.expenses["e-1"]!.bills[0]!, { kind: "invoice", paperlessId: 8 }); // b-1, still expected
    expect(closeChoices(slice, "e-1", "duplicate")).toMatchObject({ ok: true, bills: [{ billId: "b-2" }] });
    expect(run(slice, close("duplicate", { "b-1": { choice: "keep" }, "b-2": { choice: "move", toExpenseId: "e-2" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    const { decision } = run(slice, close("duplicate", { "b-2": { choice: "move", toExpenseId: "e-2" } }));
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillCancelled", "BillMoved", "ExpectedBillReduced", "ExpenseClosed"]);
  });

  it("Move it with its Claim state: on a draft, into an Expense of the same Fund with a What for, B-431 stays on that draft", () => {
    const { decision, slice } = run(withE209(drafted(e213()), { whatFor: "Servo" }), close("duplicate", { "b-2": { choice: "move", toExpenseId: "e-2" } }));
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillCancelled", "BillMoved", "ExpectedBillReduced", "ExpenseClosed"]);
    expect(b431(slice)).toMatchObject({ claim: "draft", claimId: "c-1" });
  });

  it("Move it follows MoveBill's rules: into another Fund the duplicate guard runs first, and an unknown Expense is not_found", () => {
    const travel = { ...withE209(drafted(e213()), { whatFor: "Servo", fundId: TRAVEL }), duplicates: { "b-2": ["ledger" as const] } };
    const moved = close("duplicate", { "b-2": { choice: "move", toExpenseId: "e-2" } });
    expect(run(travel, moved, ["c-2"]).decision).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    // With no block, it leaves the Makerspace draft (which goes) for a new Travel draft, as MoveBill moves it.
    const { decision } = run({ ...travel, duplicates: {} }, moved, ["c-2"]);
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual([
      "BillCancelled",
      "BillRemovedFromClaim",
      "BillMoved",
      "ExpectedBillReduced",
      "ClaimCreated",
      "BillAddedToClaim",
      "ExpenseClosed",
      "DraftClaimRemoved",
    ]);
    expect(run(e213(), close("duplicate", { "b-2": { choice: "move", toExpenseId: "e-9" } })).decision).toEqual({ ok: false, reason: "not_found" });
  });

  it("Don't claim it, on a draft Claim: B-431 leaves the draft (which goes) and is cancelled, and E-213 is closed", () => {
    const { decision, slice } = run(drafted(e213()), close("written_off", { "b-2": { choice: "drop" } }));
    expect(decision).toEqual({
      ok: true,
      events: [
        { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" },
        { type: "BillRemovedFromClaim", billId: "b-2", expenseId: "e-1" },
        { type: "BillCancelled", billId: "b-2", expenseId: "e-1", reason: "cancelled" },
        { type: "ExpenseClosed", expenseId: "e-1", reason: "written_off" },
        { type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE },
      ],
      jobs: [retag([])],
    });
    expect(derived(slice)).toMatchObject({ status: "closed", bills: ["cancelled", "cancelled"] });
  });

  it.each([
    ["a choice for a Bill without a document", { "b-2": { choice: "keep" }, "b-1": { choice: "drop" } }],
    ["a choice for a Bill that is not there", { "b-2": { choice: "keep" }, "b-7": { choice: "drop" } }],
    ["a choice that is none of the three", { "b-2": { choice: "maybe" } }],
    ["a choice that is not an object", { "b-2": "keep" }],
  ])("refuses %s as validation on bills", (_, bills) => {
    expect(run(e213(), close("written_off", bills as never)).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
  });

  it("Keep it with a kept Bill whose amount could not be read: what is left is unknown, so Keep is not offered and is refused", () => {
    const slice = e213();
    slice.expenses["e-1"]!.bills[1]!.amount = null;
    expect(closeChoices(slice, "e-1", "written_off")).toMatchObject({ ok: true, bills: [{ billId: "b-2", choices: ["drop"] }] });
    // Refused as a duplicate's Keep is: a choice not offered (keepOffered, one rule for both).
    expect(run(slice, close("written_off", { "b-2": { choice: "keep" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    // A blank Payment too: nothing is written off blind.
    const unpaid = e213();
    unpaid.expenses["e-1"]!.amount = null;
    expect(closeChoices(unpaid, "e-1", "written_off")).toMatchObject({ ok: true, bills: [{ billId: "b-2", choices: ["move", "drop"] }] });
    expect(run(unpaid, close("written_off", { "b-2": { choice: "keep" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
  });

  it("a duplicate keeps nothing: its invoice belongs to another payment, so Keep it is not offered and is refused", () => {
    expect(closeChoices(e213(), "e-1", "duplicate")).toMatchObject({ ok: true, bills: [{ billId: "b-2", choices: ["move", "drop"] }] });
    expect(run(e213(), close("duplicate", { "b-2": { choice: "keep" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    expect(closeChoices(e213(), "e-1", "maybe" as never)).toEqual({ ok: false, reason: "validation", field: "reason" });
  });

  it("personal is no close reason (owner S5: personal purchases are never logged): refused, and the choices read refuses it", () => {
    expect(closeChoices(e213(), "e-1", "personal" as never)).toEqual({ ok: false, reason: "validation", field: "reason" });
    expect(run(e213(), close("personal" as never, { "b-2": { choice: "drop" } })).decision).toEqual({ ok: false, reason: "validation", field: "reason" });
    expect(CLOSE_REASONS).toEqual(["duplicate", "written_off"]);
  });

  it("kept Bills claimable over the Payment are refused, to correct the amounts first; the choices read names the most they may total", () => {
    const over = e213();
    over.expenses["e-1"]!.bills[1]!.amount = rupees(277001);
    expect(run(over, close("written_off", { "b-2": { choice: "keep" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    expect(closeChoices(over, "e-1", "written_off")).toMatchObject({ ok: true, keepAtMost: rupees(277000) });
    // Up to the Payment is kept, with nothing left to write off.
    const all = e213();
    all.expenses["e-1"]!.bills[1]!.amount = rupees(277000);
    expect(run(all, close("written_off", { "b-2": { choice: "keep" } })).decision).toEqual({ ok: true, events: [{ type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "cancelled" }], jobs: [] });
  });

  it("kept Bills over the Payment less counted Refunds and write-offs are refused: E-213 with ₹2,040.00 coming back keeps at most ₹730.00", () => {
    // b-1's ₹2,040.00 cancelled: an expected Refund, so only ₹730.00 of the Payment is left for a kept Bill.
    const refunded = run(e213(), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
    expect(closeChoices(refunded, "e-1", "written_off")).toMatchObject({ ok: true, keepAtMost: rupees(73000) });
    const over = structuredClone(refunded);
    over.expenses["e-1"]!.bills[1]!.amount = rupees(100000);
    expect(run(over, { ...close("written_off", { "b-2": { choice: "keep" } }), refunds: { "r-1": "expected" } }).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    // Written off in this close or before, it still counts: the limit does not move.
    expect(run(over, { ...close("written_off", { "b-2": { choice: "keep" } }), refunds: { "r-1": "written_off" } }).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    const kept = run(refunded, { ...close("written_off", { "b-2": { choice: "keep" } }), refunds: { "r-1": "expected" } });
    expect(kept.decision).toMatchObject({ ok: true });
    expect(derived(kept.slice).openAmount).toEqual(rupees(0));
  });

  it("nothing left of the Payment for a kept Bill: Keep it is not offered, to correct the amounts first, and the limit reads ₹0.00, never below", () => {
    // ₹2,040.00 coming back on a Payment corrected to ₹2,040.00, then to ₹2,000.00: nothing, then less than nothing, left.
    for (const payment of [204000, 200000]) {
      const short = run(e213(), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
      short.expenses["e-1"]!.amount = rupees(payment);
      expect(closeChoices(short, "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-2", choices: ["move", "drop"] }], keepAtMost: rupees(0), refunds: ["r-1"] });
      expect(run(short, { ...close("written_off", { "b-2": { choice: "keep" } }), refunds: { "r-1": "expected" } }).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
    }
  });

  it("the choices read offers Move only where MoveBill would take the Bill: not one with money back on it", () => {
    const refunded = run(e213(), { type: "ExpectRefund", billId: "b-2", amount: rupees(10000), reason: "partial" }, ["r-1"]).slice;
    // ₹100.00 back on B-431 counts against the Payment, so a kept B-431 (₹630.00 claimable) may total at most ₹2,670.00.
    expect(closeChoices(refunded, "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-2", choices: ["keep", "drop"] }], keepAtMost: rupees(267000), refunds: ["r-1"] });
    expect(closeChoices(e213(), "e-9", "written_off")).toEqual({ ok: false, reason: "not_found" });
  });

  // Task 4.2f: Bills on a submitted or reimbursed Claim. B-431 on Mickey's Makerspace Claim c-1, 2026/December1.
  const sent = (slice: Slice, status: "submitted" | "reimbursed" = "submitted"): Slice => {
    Object.assign(slice.expenses["e-1"]!.bills[1]!, { claim: status, claimId: "c-1" });
    slice.expenses["e-1"]!.whatFor = "Servo";
    return { ...slice, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, status, name: "2026/December1" } } };
  };
  const typesOf = (decision: ReturnType<typeof run>["decision"]) => (decision.ok ? decision.events.map((e) => e.type) : decision);

  it("Keep it, on a submitted Claim: B-431 stays on it untouched, the ₹2,040.00 is written off, E-213 stays open until B-431 is reimbursed", () => {
    const before = sent(e213());
    const { decision, slice } = run(before, close("written_off", { "b-2": { choice: "keep" } }));
    expect(typesOf(decision)).toEqual(["BillCancelled", "ExpenseRemainderWrittenOff"]);
    expect(b431(slice)).toEqual(b431(before));
    expect(derived(slice)).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "in_claim" } });
    expect(derived(run(slice, { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" }).slice).status).toBe("settled");
  });

  it("Don't claim it, on a submitted Claim: refused until 2026/December1 is recalled, which the choices read names; recalled, B-431 comes off it and is cancelled", () => {
    const before = sent(e213());
    expect(closeChoices(before, "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-2", choices: ["keep", "leave"], recallFirst: "c-1" }], keepAtMost: rupees(277000), refunds: [] });
    expect(run(before, close("written_off", { "b-2": { choice: "drop" } })).decision).toEqual({ ok: false, reason: "locked" });
    const recalled = run(before, { type: "RecallClaim", claimId: "c-1" }).slice;
    expect(typesOf(run(recalled, close("written_off", { "b-2": { choice: "drop" } })).decision)).toEqual(["BillCancelled", "BillRemovedFromClaim", "BillCancelled", "ExpenseClosed", "DraftClaimRemoved"]);
  });

  it("Don't claim it, left on the submitted Claim: E-213 closes, B-431 stays on 2026/December1, and its reimbursement records nothing more (owner S1)", () => {
    const left = run(sent(e213()), close("written_off", { "b-2": { choice: "leave" } }));
    expect(typesOf(left.decision)).toEqual(["BillCancelled", "BillLeftOnClaim", "ExpenseClosed"]);
    expect(b431(left.slice)).toMatchObject({ claim: "submitted", claimId: "c-1", cancelled: false, leftOnClaim: "written_off" });
    expect(run(left.slice, { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" }).decision).toEqual({
      ok: true,
      events: [
        { type: "BillReimbursed", billId: "b-2", expenseId: "e-1", claimId: "c-1", amount: rupees(73000) },
        { type: "ClaimReimbursed", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, reimbursedOn: "2026-12-20", received: rupees(73000) },
      ],
      jobs: [{ name: "paperless.setTags", data: { claimId: "c-1", addTags: ["reimb:reimbursed"], removeTags: ["reimb:ready", "reimb:claimed"], exceptBillIds: ["b-2"] } }],
    });
    // Left on a Claim only from a submitted one.
    expect(run(e213(), close("written_off", { "b-2": { choice: "leave" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
  });

  it("Keep B-431, leave B-432 on 2026/December1: reimbursed, both are paid lines and B-432's document is not retagged", () => {
    // B-432 (₹500.00, with its document) is a second delivery of E-213; both on the submitted Claim c-1.
    const two = run(e213(), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-22" }, ["b-3"]).slice;
    const before = sent(two);
    Object.assign(before.expenses["e-1"]!.bills[2]!, { kind: "invoice", paperlessId: 8, claim: "submitted", claimId: "c-1" });
    const closed = run(before, close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } }));
    expect(typesOf(closed.decision)).toEqual(["BillCancelled", "BillLeftOnClaim", "ExpenseRemainderWrittenOff"]);
    const paid = run(closed.slice, { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" });
    expect(paid.decision).toMatchObject({
      ok: true,
      events: [
        { type: "BillReimbursed", billId: "b-2" },
        { type: "BillReimbursed", billId: "b-3" },
        { type: "ClaimReimbursed" },
      ],
      jobs: [{ data: { claimId: "c-1", addTags: ["reimb:reimbursed"], exceptBillIds: ["b-3"] } }],
    });
    // Recalled instead, the left B-432 comes off and is cancelled, its ₹500.00 written off with that reason; its document is not
    // retagged ready but loses reimb:claimed, as its close would have retagged it.
    expect(run(closed.slice, { type: "RecallClaim", claimId: "c-1" }).decision).toEqual({
      ok: true,
      events: [
        { type: "ClaimRecalled", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE },
        { type: "BillRemovedFromClaim", billId: "b-3", expenseId: "e-1" },
        { type: "BillCancelled", billId: "b-3", expenseId: "e-1", reason: "cancelled" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(50000) },
      ],
      jobs: [
        { name: "paperless.setTags", data: { claimId: "c-1", addTags: ["reimb:ready"], removeTags: ["reimb:claimed", "reimb:reimbursed"], exceptBillIds: ["b-3"] } },
        retagJob({ billId: "b-3", paperlessId: 8 }, []),
      ],
    });
  });

  // B-431 (₹730.00) and B-432 (₹500.00, b-3), both delivered with their documents, on the submitted Claim c-1.
  const twoSent = () => {
    const before = sent(run(e213(), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-22" }, ["b-3"]).slice);
    Object.assign(before.expenses["e-1"]!.bills[2]!, { kind: "invoice", paperlessId: 8, claim: "submitted", claimId: "c-1" });
    return before;
  };

  it("Recall after keeping B-431 and leaving B-432: B-432 is cancelled and its ₹500.00 written off with that reason, so E-213 stays open at ₹0.00; its document loses reimb:claimed", () => {
    const closed = run(twoSent(), close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } })).slice;
    const recalled = run(closed, { type: "RecallClaim", claimId: "c-1" });
    expect(recalled.decision).toMatchObject({
      ok: true,
      events: [
        { type: "ClaimRecalled" },
        { type: "BillRemovedFromClaim", billId: "b-3" },
        { type: "BillCancelled", billId: "b-3" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(50000) },
      ],
      jobs: [{ data: { claimId: "c-1", exceptBillIds: ["b-3"] } }, retagJob({ billId: "b-3", paperlessId: 8 }, [])],
    });
    expect(derived(recalled.slice)).toMatchObject({ status: "open", openAmount: rupees(0) });
  });

  // twoSent with only B-432 on c-1: B-431 is ready, so it can still be corrected while B-432 is left on the Claim.
  const b432Sent = () => {
    const before = twoSent();
    Object.assign(b431(before), { claim: null, claimId: null });
    return before;
  };
  const recalledRef = { type: "ClaimRecalled", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE } as const;
  const readyAgain = (except: string[]) => ({ name: "paperless.setTags", data: { claimId: "c-1", addTags: ["reimb:ready"], removeTags: ["reimb:claimed", "reimb:reimbursed"], exceptBillIds: except } });

  it("Keep it, then a gap reopens: B-431 corrected ₹30.00 lower, a recall writes off only B-432's ₹500.00, so E-213 shows the ₹30.00 mismatch", () => {
    const closed = run(b432Sent(), close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } })).slice;
    const corrected = run(closed, { type: "CorrectBill", billId: "b-2", amount: rupees(70000) }).slice;
    expect(derived(corrected)).toMatchObject({ openAmount: rupees(3000), reason: { code: "mismatch", amount: rupees(3000) } });
    const recalled = run(corrected, { type: "RecallClaim", claimId: "c-1" });
    expect(recalled.decision).toEqual({
      ok: true,
      events: [
        recalledRef,
        { type: "BillRemovedFromClaim", billId: "b-3", expenseId: "e-1" },
        { type: "BillCancelled", billId: "b-3", expenseId: "e-1", reason: "cancelled" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(50000) },
        { type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE }, // emptied (D3)
      ],
      jobs: [readyAgain(["b-3"]), retagJob({ billId: "b-3", paperlessId: 8 }, [])],
    });
    expect(derived(recalled.slice)).toMatchObject({ status: "open", openAmount: rupees(3000), reason: { code: "mismatch", amount: rupees(3000) } });
  });

  // B-432 left on 2026/December1 with ₹200.00 back recorded while it was sent (claimed in full), then B-431 corrected ₹30.00 lower.
  const leftWithRefunds = (...paise: number[]) => {
    let slice = run(b432Sent(), close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } })).slice;
    paise.forEach((p, i) => (slice = ok(run(slice, { type: "ExpectRefund", billId: "b-3", amount: rupees(p), reason: "partial" }, [`r-${i + 1}`]))));
    return run(slice, { type: "CorrectBill", billId: "b-2", amount: rupees(70000) }).slice;
  };
  const ok = (r: ReturnType<typeof run>) => {
    expect(r.decision.ok).toBe(true);
    return r.slice;
  };

  it("Keep it, then a gap reopens, with a partial Refund recorded while sent: recall claims it net and writes off only B-432's ₹300.00 still open, so the ₹30.00 mismatch stays open", () => {
    const recalled = run(leftWithRefunds(20000), { type: "RecallClaim", claimId: "c-1" });
    expect(recalled.decision).toMatchObject({
      ok: true,
      events: [
        recalledRef,
        { type: "BillRemovedFromClaim", billId: "b-3" },
        { type: "BillCancelled", billId: "b-3" },
        { type: "RefundClaimedNet", refundId: "r-1" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(30000) },
        { type: "DraftClaimRemoved" },
      ],
    });
    // The ₹30.00 stays open; its reason reads the Refund still expected first.
    expect(derived(recalled.slice)).toMatchObject({ status: "open", openAmount: rupees(3000) });
  });

  it("Two partial Refunds recorded while sent (₹200.00 and ₹100.00): recall claims both net and writes off only B-432's ₹200.00 left; the ₹30.00 mismatch stays open", () => {
    const recalled = run(leftWithRefunds(20000, 10000), { type: "RecallClaim", claimId: "c-1" });
    expect(recalled.decision).toMatchObject({
      ok: true,
      events: [
        recalledRef,
        { type: "BillRemovedFromClaim", billId: "b-3" },
        { type: "BillCancelled", billId: "b-3" },
        { type: "RefundClaimedNet", refundId: "r-1" },
        { type: "RefundClaimedNet", refundId: "r-2" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(20000) },
        { type: "DraftClaimRemoved" },
      ],
    });
    expect(derived(recalled.slice)).toMatchObject({ status: "open", openAmount: rupees(3000) });
  });

  // AWAY-LOG P3-4, owner 14 Dec 2026 (H5): E-213 closed with B-431 left on its Claim, ₹200.00 back recorded while sent.
  // The state Refund owed reads for it on a closed Expense (reminders.test.ts "a Refund a Recall turned net").
  it("Recall turns a left Bill's while-sent Refund net on a closed Expense: the Bill left on the Claim comes off cancelled, the Refund expected", () => {
    const refunded = run(sent(e213()), { type: "ExpectRefund", billId: "b-2", amount: rupees(20000), reason: "partial" }, ["r-1"]).slice;
    const closed = run(refunded, close("written_off", { "b-2": { choice: "leave" } })).slice;
    const recalled = run(closed, { type: "RecallClaim", claimId: "c-1" });
    expect(recalled.decision).toMatchObject({ ok: true, events: expect.arrayContaining([{ type: "RefundClaimedNet", refundId: "r-1", expenseId: "e-1" }]) });
    const e = recalled.slice.expenses["e-1"]!;
    expect(e.closedReason).toBe("written_off");
    expect(e.bills.find((b) => b.id === "b-2")).toMatchObject({ leftOnClaim: "written_off", cancelled: true });
    expect(e.refunds).toEqual([expect.objectContaining({ id: "r-1", billId: "b-2", reason: "partial", claimAs: "net", received: false, writtenOff: false })]);
  });

  it("Recall twice: once recalled the Claim is gone (emptied), so a second recall is refused and writes off nothing more", () => {
    const once = run(leftWithRefunds(20000), { type: "RecallClaim", claimId: "c-1" }).slice;
    expect(run(once, { type: "RecallClaim", claimId: "c-1" }).decision.ok).toBe(false);
    expect(derived(once)).toMatchObject({ openAmount: rupees(3000) });
  });

  it("Recall writes off each left Bill with its own close's reason: B-432 and B-433 left by two closes", () => {
    // B-432 (₹500.00, b-3) and B-433 (₹200.00, b-4) delivered with their documents, both on c-1; B-431 ready.
    const split = run(run(e213(), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-22" }, ["b-3"]).slice, { type: "SplitExpectedBill", billId: "b-1", amount: rupees(20000), fulfilledOn: "2026-11-23" }, ["b-4"]).slice;
    split.expenses["e-1"]!.whatFor = "Servo";
    for (const [i, paperlessId] of [[2, 8], [3, 9]] as const) Object.assign(split.expenses["e-1"]!.bills[i]!, { kind: "invoice", paperlessId, claim: "submitted", claimId: "c-1" });
    const before: Slice = { ...split, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, status: "submitted", name: "2026/December1" } } };
    const first = run(before, close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" }, "b-4": { choice: "keep" } })).slice;
    const second = run(first, close("written_off", { "b-2": { choice: "keep" }, "b-4": { choice: "leave" } })).slice;
    expect(derived(second).openAmount).toEqual(rupees(0));
    const recalled = run(second, { type: "RecallClaim", claimId: "c-1" });
    expect(recalled.decision).toMatchObject({
      ok: true,
      events: [
        recalledRef,
        { type: "BillRemovedFromClaim", billId: "b-3" },
        { type: "BillCancelled", billId: "b-3" },
        { type: "BillRemovedFromClaim", billId: "b-4" },
        { type: "BillCancelled", billId: "b-4" },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(50000) },
        { type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(20000) },
        { type: "DraftClaimRemoved" }, // emptied (D3)
      ],
      jobs: [readyAgain(["b-3", "b-4"]), retagJob({ billId: "b-3", paperlessId: 8 }, []), retagJob({ billId: "b-4", paperlessId: 9 }, [])],
    });
    expect(derived(recalled.slice).openAmount).toEqual(rupees(0));
  });

  it("A Bill left on its Claim stays left on its Claim: a later close does not ask about it, refuses a choice for it, and leaves it on the Claim", () => {
    const left = run(twoSent(), close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } })).slice;
    expect(closeChoices(left, "e-1", "written_off")).toMatchObject({ ok: true, bills: [{ billId: "b-2" }] });
    expect((closeChoices(left, "e-1", "written_off") as { bills: unknown[] }).bills).toHaveLength(1);
    for (const choice of [{ choice: "keep" }, { choice: "leave" }] as const)
      expect(run(left, close("written_off", { "b-2": { choice: "keep" }, "b-3": choice })).decision, choice.choice).toEqual({ ok: false, reason: "validation", field: "bills" });
    // Kept again, then closed by leaving B-431 too: B-432 stays as it was left.
    const again = run(left, close("written_off", { "b-2": { choice: "keep" } }));
    expect(again.decision).toEqual({ ok: true, events: [], jobs: [] });
    const closed = run(again.slice, close("written_off", { "b-2": { choice: "leave" } }));
    expect(typesOf(closed.decision)).toEqual(["BillLeftOnClaim", "ExpenseClosed"]);
    expect(closed.slice.expenses["e-1"]!.bills.find((b) => b.id === "b-3")).toMatchObject({ claim: "submitted", cancelled: false, leftOnClaim: "written_off" });
    expect(typesOf(run(closed.slice, { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" }).decision)).toEqual(["BillReimbursed", "BillReimbursed", "ClaimReimbursed"]);
  });

  it("A Bill left on its Claim counts in the keep limit: B-432 (₹500.00) left, ₹1,540.00 written off, B-431 corrected to ₹800.00 → at most ₹730.00 kept, and the close keeping it is refused", () => {
    const closed = run(b432Sent(), close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } })).slice;
    const corrected = run(closed, { type: "CorrectBill", billId: "b-2", amount: rupees(80000) }).slice;
    expect(closeChoices(corrected, "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-2", choices: ["keep", "move", "drop"] }], keepAtMost: rupees(73000), refunds: [] });
    expect(run(corrected, close("written_off", { "b-2": { choice: "keep" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
  });

  it("A later close leaves the tags of a Bill still left on its Claim: B-432 left, then E-213 closed retags every other document", () => {
    const left = run(b432Sent(), close("written_off", { "b-2": { choice: "keep" }, "b-3": { choice: "leave" } })).slice;
    const closed = run(left, close("written_off", { "b-2": { choice: "drop" } }));
    expect(closed.decision).toMatchObject({ ok: true, jobs: [{ name: "paperless.setTags", data: { expenseId: "e-1", addTags: [], exceptBillIds: ["b-3"] } }] });
  });

  // Was refused (owner S3); owner P8, 22 Dec 2026: a person can always return the rest.
  it("Return after submission of a Bill with a partial Refund on it returns the rest", () => {
    const refunded = run(e213(), { type: "ExpectRefund", billId: "b-2", amount: rupees(20000), reason: "partial" }, ["r-1"]).slice;
    expect(run(sent(refunded), { type: "ReturnBill", billId: "b-2" }, ["r-2"]).decision).toMatchObject({ ok: true, events: expect.arrayContaining([{ type: "BillCancelled", billId: "b-2", expenseId: "e-1", reason: "returned" }]) });
  });

  it("Don't claim it, reimbursed: B-431 stays reimbursed, only the decision is recorded (owner S1: anything owed back is sorted outside Dues), and E-213 closes", () => {
    const before = sent(e213(), "reimbursed");
    expect(closeChoices(before, "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-2", choices: ["keep", "drop"] }], keepAtMost: rupees(277000), refunds: [] });
    const { decision, slice } = run(before, close("written_off", { "b-2": { choice: "drop" } }));
    expect(typesOf(decision)).toEqual(["BillCancelled", "BillLeftOnClaim", "ExpenseClosed"]);
    expect(decision).toMatchObject({
      ok: true,
      events: [{ type: "BillCancelled", billId: "b-1" }, { type: "BillLeftOnClaim", billId: "b-2", reason: "written_off" }, { type: "ExpenseClosed", expenseId: "e-1", reason: "written_off" }],
    });
    expect(deriveBill(b431(slice))).toBe("reimbursed");
  });

  it("Don't claim it, reimbursed, while B-432 is kept: the decision is recorded, so a later close does not ask about B-431 again", () => {
    const before = sent(run(e213(), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-22" }, ["b-3"]).slice, "reimbursed");
    Object.assign(before.expenses["e-1"]!.bills[2]!, { kind: "invoice", paperlessId: 8 });
    const { decision, slice } = run(before, close("written_off", { "b-2": { choice: "drop" }, "b-3": { choice: "keep" } }));
    expect(decision).toMatchObject({ ok: true, events: expect.arrayContaining([{ type: "BillLeftOnClaim", billId: "b-2", expenseId: "e-1", reason: "written_off" }]) });
    expect(deriveBill(b431(slice))).toBe("reimbursed");
    expect(derived(slice)).toMatchObject({ status: "open", openAmount: rupees(0) });
    expect(closeChoices(slice, "e-1", "written_off")).toMatchObject({ ok: true, bills: [{ billId: "b-3" }] });
  });

  // No Move it: a Bill on a submitted or reimbursed Claim never moves (bill-matching M6).
  it("No bill on a submitted Claim: asked about as a Bill with a document is, with none chosen (Move never, as M6)", () => {
    const entry = run(fresh, { type: "LogNoBillEntry", kind: "service", amount: rupees(6000), paidOn: "2026-11-19", whatFor: "Auto to hardware market" }, ["e-1", "b-1"]).slice;
    Object.assign(entry.expenses["e-1"]!.bills[0]!, { claim: "submitted", claimId: "c-1" });
    expect(run(entry, close("written_off")).decision).toEqual({ ok: false, reason: "needs_choice", billIds: ["b-1"] });
    expect(closeChoices(entry, "e-1", "written_off")).toEqual({ ok: true, bills: [{ billId: "b-1", choices: ["keep", "leave"], recallFirst: "c-1" }], keepAtMost: rupees(6000), refunds: [] });
    expect(run(entry, close("written_off", { "b-1": { choice: "move", toExpenseId: "e-1" } })).decision).toEqual({ ok: false, reason: "validation", field: "bills" });
  });
});

// Closing what is left of an Order (W2.9). Figures from the spec: a ₹4,870.00 Order, Invoices of ₹2,100.00 and
// ₹2,500.00 Fulfilled, ₹270.00 still expected on b-1.
// Owner decision A3b (3 Dec 2026): a Refund received for less is reimbursed. "Claim the difference" adds a ready No bill
// for the shortfall, so the Expense can settle once it is reimbursed.
describe("ClaimRefundShortfall (Claim the difference) and UndoClaimRefundShortfall", () => {
  // ₹800.00 Order cancelled: Refund r-1 expected ₹800.00, received ₹780.00 after a bank fee.
  const short = () => {
    const cancelled = run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
    return run(cancelled, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", amount: rupees(78000) }).slice;
  };
  const claim = (refundId = "r-1") => ({ type: "ClaimRefundShortfall", refundId }) as const;
  const undo = (refundId = "r-1") => ({ type: "UndoClaimRefundShortfall", refundId }) as const;

  it("₹800.00 expected, ₹780.00 received → a ₹20.00 No bill \"Refund short by ₹20.00\", ready to file, settled once reimbursed", () => {
    expect(derived(short())).toMatchObject({ openAmount: rupees(2000), reason: { code: "mismatch", amount: rupees(2000) } });
    const { decision, slice } = run(short(), claim(), ["b-2"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        {
          type: "BillAdded",
          billId: "b-2",
          expenseId: "e-1",
          kind: "no_bill",
          amount: rupees(2000),
          fulfilledOn: "2026-11-19",
          description: null,
          remarks: "Refund short by ₹20.00",
          fromBillId: null,
          fromRefundId: "r-1",
        },
      ],
    });
    expect(derived(slice)).toEqual({ status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: ["cancelled", "ready"] });
    expect(claimable(slice.expenses["e-1"]!, "b-2")).toEqual({ amount: rupees(2000), remark: null });
    slice.expenses["e-1"]!.bills[1]!.claim = "reimbursed";
    expect(derived(slice)).toEqual({ status: "settled", openAmount: rupees(0), reason: null, bills: ["cancelled", "reimbursed"] });
  });

  it("doing it twice is refused", () => {
    const once = run(short(), claim(), ["b-2"]).slice;
    expect(run(once, claim(), ["b-3"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("a partial Refund claimed net and received short: ₹200.00 expected, ₹180.00 back → ₹800.00 \"₹200.00 refunded\" and a ₹20.00 No bill", () => {
    const logged = decide(fresh, logExpense("shop", 100000), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    let slice = logged.events.reduce(apply, fresh);
    Object.assign(slice.expenses["e-1"]!.bills[0]!, { paperlessId: 7, kind: "invoice" });
    slice = run(slice, { type: "ExpectRefund", billId: "b-1", amount: rupees(20000), reason: "partial" }, ["r-1"]).slice;
    slice = run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", amount: rupees(18000) }).slice;
    expect(derived(slice)).toMatchObject({ openAmount: rupees(2000), reason: { code: "mismatch", amount: rupees(2000) } });
    slice = run(slice, claim(), ["b-2"]).slice;
    expect(derived(slice)).toMatchObject({ openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: ["ready", "ready"] });
    expect([claimable(slice.expenses["e-1"]!, "b-1"), claimable(slice.expenses["e-1"]!, "b-2")]).toEqual([
      { amount: rupees(80000), remark: "₹200.00 refunded" },
      { amount: rupees(2000), remark: null },
    ]);
  });

  it.each([
    ["a Refund still expected", () => run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice, claim()],
    ["a Refund received in full", () => run(run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25" }).slice, claim()],
    ["a Refund received for more", () => run(run(order(80000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", amount: rupees(82000) }).slice, claim()],
    [
      "a partial Refund claimed in full: never received, and any gap is outside Dues",
      () => {
        const shop = decide(fresh, logExpense("shop", 100000), mickey, now);
        if (!shop.ok) throw new Error("expected Ok");
        const slice = run(shop.events.reduce(apply, fresh), { type: "ExpectRefund", billId: "b-1", amount: rupees(20000), reason: "partial", claimAs: "full" }, ["r-1"]).slice;
        return run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", amount: rupees(18000) }).slice;
      },
      claim(),
    ],
    [
      "a closed Expense",
      () => {
        const slice = short();
        slice.expenses["e-1"]!.closedReason = "written_off";
        return slice;
      },
      claim(),
    ],
  ] as const)("refuses %s", (_, slice, command) => {
    expect(run(slice(), command, ["b-2"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refuses a Refund outside the Actor's slice", () => {
    expect(run(short(), claim("r-9"), ["b-2"]).decision).toEqual({ ok: false, reason: "not_found" });
  });

  // Reviewer P1-2: a correction that already covered the gap left Open amount −₹20.00 after the claim.
  it.each([
    ["the Payment corrected down by the ₹20.00 first: Open amount ₹0.00", 78000],
    ["part of it covered: Open amount ₹10.00, short of the ₹20.00", 79000],
  ])("refuses it when %s", (_, paise) => {
    const covered = run(short(), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) }).slice;
    expect(derived(covered).openAmount).toEqual(rupees(paise - 78000));
    expect(run(covered, claim(), ["b-2"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(orderPage(covered, "e-1", mickey, now)!.refunds).toEqual([{ id: "r-1", status: "received", commands: [] }]);
  });

  // Reviewer P1-1: its No bill names the Refund, so it stays with it; nor does it take a partial Refund of its own.
  it.each([
    ["returned", { type: "ReturnBill", billId: "b-2" }],
    ["detached", { type: "DetachBill", billId: "b-2" }],
    ["moved", { type: "MoveBill", billId: "b-2", toExpenseId: "e-2" }],
    ["partly refunded", { type: "ExpectRefund", billId: "b-2", amount: rupees(500), reason: "partial" }],
  ] as const)("its No bill is not %s", (_, command) => {
    const claimed = run(short(), claim(), ["b-2"]).slice;
    const withTarget = run(claimed, logExpense("online", 50000), ["e-2", "b-3"]).slice;
    expect(run(withTarget, command, ["x", "y"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("Undo takes the No bill back: the mismatch ₹20.00 returns, and the difference can be claimed again", () => {
    const claimed = run(short(), claim(), ["b-2"]).slice;
    const { decision, slice } = run(claimed, undo());
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "BillWithdrawn", billId: "b-2", expenseId: "e-1", amount: rupees(2000) }] });
    expect(derived(slice)).toMatchObject({ openAmount: rupees(2000), reason: { code: "mismatch", amount: rupees(2000) }, bills: ["cancelled"] });
    expect(run(slice, claim(), ["b-3"]).decision).toMatchObject({ ok: true });
  });

  it("Undo takes it off a draft Claim first; on a submitted Claim it is locked; with nothing claimed it is refused", () => {
    const claimed = run(short(), claim(), ["b-2"]).slice;
    claimed.expenses["e-1"]!.bills[1]!.claim = "draft";
    expect(run(claimed, undo()).decision).toMatchObject({ ok: true, events: [{ type: "BillRemovedFromClaim", billId: "b-2" }, { type: "BillWithdrawn", billId: "b-2" }] });
    claimed.expenses["e-1"]!.bills[1]!.claim = "submitted";
    expect(run(claimed, undo()).decision).toEqual({ ok: false, reason: "locked" });
    expect(run(short(), undo()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(short(), undo("r-9")).decision).toEqual({ ok: false, reason: "not_found" });
  });

  // Reviewer: the shortfall's No bill read as an entry's own once the Payment matched it, and followed the next correction.
  it("a corrected Payment never resizes a shortfall's No bill, even once the Payment equals it", () => {
    let slice = run(order(100000), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
    slice = run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-25", amount: rupees(98000) }).slice;
    slice = run(slice, claim(), ["b-2"]).slice;
    slice = run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(2000) }).slice;
    const { decision, slice: after } = run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(3000) });
    expect(decision).toMatchObject({ ok: true });
    expect(after.expenses["e-1"]!.bills[1]).toMatchObject({ id: "b-2", amount: rupees(2000) });
  });

  it("the Order page offers Claim the difference on a short Refund, then its Undo", () => {
    const refundsOn = (slice: Slice) => orderPage(slice, "e-1", mickey, now)!.refunds;
    expect(refundsOn(short())).toEqual([{ id: "r-1", status: "received", commands: ["ClaimRefundShortfall"] }]);
    expect(refundsOn(run(short(), claim(), ["b-2"]).slice)).toEqual([{ id: "r-1", status: "received", commands: ["UndoClaimRefundShortfall"] }]);
  });
});

describe("CloseOrder (No more invoices) and UndoCloseOrder", () => {
  const leftover = (): Slice => {
    const logged = decide(fresh, { ...logExpense("online", 487000), whatFor: "PLA filament and nozzles" }, mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    let slice = logged.events.reduce(apply, fresh);
    slice = run(slice, { type: "SplitExpectedBill", billId: "b-1", amount: rupees(210000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
    return run(slice, { type: "SplitExpectedBill", billId: "b-1", amount: rupees(250000), fulfilledOn: "2026-11-23" }, ["b-3"]).slice;
  };
  type Choice = Extract<Command, { type: "CloseOrder" }>["choice"];
  const close = (choice: Choice, billId = "b-1") => ({ type: "CloseOrder", billId, choice }) as const;
  const undo = (billId = "b-1") => ({ type: "UndoCloseOrder", billId }) as const;
  const closedOut = (choice: Choice) => ({ type: "ExpectedBillClosedOut", billId: "b-1", expenseId: "e-1", choice, amount: rupees(27000) });

  it("Refund coming: the ₹270.00 remainder becomes an expected Refund; the expected Bill is closed out", () => {
    const { decision, slice } = run(leftover(), close("refund_coming"), ["r-1"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        closedOut("refund_coming"),
        { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rupees(27000), reason: "cancelled" },
      ],
    });
    expect(derived(slice)).toMatchObject({ openAmount: rupees(0), reason: { code: "refund_owed" }, bills: ["cancelled", "expected", "expected"] });
    expect(refunds(slice).map(deriveRefund)).toEqual(["expected"]);
    expect(run(slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-28" }).decision).toMatchObject({ ok: true });
  });

  it("Claim without a bill: a No bill of ₹270.00 with the Order's What for and remark \"No invoice from seller\", ready", () => {
    const { decision, slice } = run(leftover(), close("claim_without_bill"), ["b-4"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        closedOut("claim_without_bill"),
        {
          type: "BillAdded",
          billId: "b-4",
          expenseId: "e-1",
          kind: "no_bill",
          amount: rupees(27000),
          fulfilledOn: "2026-11-19",
          description: "PLA filament and nozzles",
          remarks: "No invoice from seller",
          fromBillId: "b-1",
        },
      ],
    });
    expect(derived(slice)).toMatchObject({ openAmount: rupees(0), bills: ["cancelled", "expected", "expected", "ready"] });
    expect(slice.expenses["e-1"]!.bills[3]).toMatchObject({ remarks: "No invoice from seller", fromBillId: "b-1" });
  });

  it("Not claiming: ₹270.00 written off, counted in the Open amount; nothing filed", () => {
    const { decision, slice } = run(leftover(), close("not_claiming"));
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [closedOut("not_claiming"), { type: "RemainderWrittenOff", billId: "b-1", expenseId: "e-1", amount: rupees(27000) }],
    });
    expect(slice.expenses["e-1"]!.writtenOff).toEqual(rupees(27000));
    // ₹4,870.00 − ₹2,100.00 − ₹2,500.00 − ₹270.00 written off.
    expect(derived(slice)).toMatchObject({ openAmount: rupees(0), bills: ["cancelled", "expected", "expected"] });
  });

  it("Not claiming lets the Order settle once its Bills are reimbursed", () => {
    const slice = run(leftover(), close("not_claiming")).slice;
    for (const b of slice.expenses["e-1"]!.bills.slice(1)) b.claim = "reimbursed";
    expect(derived(slice).status).toBe("settled");
  });

  it("Leftover under ₹10: ₹1.00 written off like Not claiming", () => {
    const small = run(order(100), close("not_claiming")).slice;
    expect(small.expenses["e-1"]!.writtenOff).toEqual(rupees(100));
    expect(derived(small).openAmount).toEqual(rupees(0));
  });

  it.each([
    ["₹9.99", 999, "refund_coming"],
    ["₹9.99", 999, "claim_without_bill"],
    ["₹1.00", 100, "refund_coming"],
  ] as const)("Leftover under ₹10: %s (%i paise) takes only Not claiming; %s is refused on choice", (_, paise, choice) => {
    const small = order(paise);
    expect(run(small, close(choice), ["x-1"]).decision).toEqual({ ok: false, reason: "validation", field: "choice" });
    expect(run(small, close("not_claiming")).decision).toMatchObject({ ok: true });
  });

  it("a leftover of exactly ₹10.00 takes all three choices", () => {
    for (const choice of ["refund_coming", "claim_without_bill", "not_claiming"] as const)
      expect(run(order(1000), close(choice), ["x-1"]).decision).toMatchObject({ ok: true });
  });

  it.each(["refund_coming", "claim_without_bill", "not_claiming"] as const)("Undo %s: ₹270.00 is expected again", (choice) => {
    const before = leftover();
    const closed = run(before, close(choice), [choice === "refund_coming" ? "r-1" : "b-4"]).slice;
    const { decision, slice } = run(closed, undo());
    expect(decision.ok && decision.events.at(-1)).toEqual({ type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" });
    expect(slice.expenses).toEqual(before.expenses);
    expect(derived(slice)).toMatchObject({ openAmount: rupees(0), reason: { code: "awaiting_goods" } });
  });

  it("each undo names what it takes back", () => {
    const events = (choice: Choice, id: string) => {
      const { decision } = run(run(leftover(), close(choice), [id]).slice, undo());
      return decision.ok && decision.events;
    };
    expect(events("refund_coming", "r-1")).toEqual([
      { type: "RefundWithdrawn", refundId: "r-1", expenseId: "e-1", amount: rupees(27000) },
      { type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" },
    ]);
    expect(events("claim_without_bill", "b-4")).toEqual([
      { type: "BillWithdrawn", billId: "b-4", expenseId: "e-1", amount: rupees(27000) },
      { type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" },
    ]);
    expect(events("not_claiming", "-")).toEqual([
      { type: "RemainderWriteOffWithdrawn", billId: "b-1", expenseId: "e-1", amount: rupees(27000) },
      { type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" },
    ]);
  });

  it("Refund coming after Item cancelled: undo takes back only the close's Refund, not the earlier ₹100.00", () => {
    let slice = run(leftover(), { type: "ExpectRefund", billId: "b-1", amount: rupees(10000) }, ["r-1"]).slice;
    slice = run(slice, close("refund_coming"), ["r-2"]).slice;
    const { slice: undone } = run(slice, undo());
    expect(refunds(undone).map((r) => r.id)).toEqual(["r-1"]);
    expect(undone.expenses["e-1"]!.bills[0]!.amount).toEqual(rupees(17000));
  });

  it("a No bill on a draft Claim comes off it when undone", () => {
    const slice = run(leftover(), close("claim_without_bill"), ["b-4"]).slice;
    slice.expenses["e-1"]!.bills[3]!.claim = "draft";
    const { decision } = run(slice, undo());
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillWithdrawn", "ExpectedBillReopened"]);
  });

  it("Undo after lock is refused: a received Refund, or a No bill on a submitted Claim", () => {
    const received = run(run(leftover(), close("refund_coming"), ["r-1"]).slice, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-28" }).slice;
    expect(run(received, undo()).decision).toEqual({ ok: false, reason: "locked" });
    const filed = run(leftover(), close("claim_without_bill"), ["b-4"]).slice;
    filed.expenses["e-1"]!.bills[3]!.claim = "submitted";
    expect(run(filed, undo()).decision).toEqual({ ok: false, reason: "locked" });
  });

  it("refuses undoing a No bill that was returned, and anything on a closed Expense", () => {
    const returned = run(run(leftover(), close("claim_without_bill"), ["b-4"]).slice, { type: "ReturnBill", billId: "b-4" }, ["r-1"]).slice;
    expect(run(returned, undo()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    const closed = run(run(leftover(), close("not_claiming")).slice, { type: "CloseExpense", expenseId: "e-1", reason: "duplicate", refunds: {} }).slice;
    expect(run(closed, undo()).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it.each([
    ["a Bill that is not expected (Fulfilled)", close("not_claiming", "b-2"), { ok: false, reason: "invalid_transition" }],
    ["a Bill outside the Actor's slice", close("not_claiming", "b-9"), { ok: false, reason: "not_found" }],
    ["an unknown choice", close("shrug" as never), { ok: false, reason: "validation", field: "choice" }],
  ])("CloseOrder refuses %s", (_, command, rejection) => {
    expect(run(leftover(), command, ["x-1"]).decision).toEqual(rejection);
  });

  it("refuses closing twice, and undoing a Bill that was never closed out (Item cancelled for everything left)", () => {
    const closed = run(leftover(), close("not_claiming")).slice;
    expect(run(closed, close("not_claiming")).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(closed, undo()).decision).toMatchObject({ ok: true });
    const cancelled = run(leftover(), { type: "CancelBill", billId: "b-1" }, ["r-1"]).slice;
    expect(run(cancelled, undo()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(leftover(), undo()).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// The Order page's Bill commands (W2.9): Move to another payment, Detach. A ₹4,870.00 Order (e-1) with a ₹2,100.00
// Invoice Fulfilled (b-2) and ₹2,770.00 still expected (b-1), beside the Claimant's other Expense e-2.
describe("MoveBill and DetachBill", () => {
  type Other = { kind: "online" | "shop"; paise: number };
  const twoExpensesFrom = (first: Slice, other: Other): Slice => {
    const logged = decide({ ...first, newIds: ["e-2", "b-9"] }, logExpense(other.kind, other.paise), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    return logged.events.reduce(apply, first);
  };
  const twoExpenses = (other: Other = { kind: "online", paise: 300000 }): Slice =>
    twoExpensesFrom(run(order(487000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(210000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice, other);
  const move = (billId = "b-2", toExpenseId = "e-2") => ({ type: "MoveBill", billId, toExpenseId }) as const;
  const detach = (billId = "b-2") => ({ type: "DetachBill", billId }) as const;
  const of = (slice: Slice, id: string) => deriveExpense(slice.expenses[id]!);
  const billIds = (slice: Slice, id: string) => slice.expenses[id]!.bills.map((b) => `${b.id}:${b.amount?.paise}`);

  it("Detach takes the Bill's date as the new Expense's paid-on; a Bill dated after today is refused, as a Payment would be, apart from a malformed date", () => {
    const dated = (billDate: string) => {
      const base = twoExpenses().expenses["e-1"]!;
      const bills = base.bills.map((b) => (b.id === "b-2" ? { ...b, billDate } : b));
      return { ...twoExpenses(), expenses: { ...twoExpenses().expenses, "e-1": { ...base, bills } } };
    };
    expect(decide(dated("2026-11-21"), detach(), mickey, now)).toEqual({ ok: false, reason: "validation", field: "billDate", detail: "future" });
    expect(decide(dated("2026-11-20"), detach(), mickey, now).ok).toBe(true);
    expect(decide({ ...dated("2026-11-21"), links: { ...NO_LINKS, timeZone: "Pacific/Kiritimati" } }, detach(), mickey, now).ok).toBe(true);
  });

  it("Move: the ₹2,100.00 Bill belongs to the other Order; each Order's expected Bill takes the difference", () => {
    const { decision, slice } = run(twoExpenses(), move());
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(487000) },
        { type: "BillMoved", billId: "b-2", fromExpenseId: "e-1", toExpenseId: "e-2" },
        { type: "ExpectedBillReduced", billId: "b-9", expenseId: "e-2", amount: rupees(90000) },
      ],
    });
    expect(billIds(slice, "e-1")).toEqual(["b-1:487000"]);
    expect(billIds(slice, "e-2")).toEqual(["b-9:90000", "b-2:210000"]);
    expect(of(slice, "e-1").openAmount).toEqual(rupees(0));
    expect(of(slice, "e-2").openAmount).toEqual(rupees(0));
  });

  it("Move to a shop payment with nothing expected: the Open amounts move by ₹2,100.00", () => {
    const { slice } = run(twoExpenses({ kind: "shop", paise: 210000 }), move());
    expect(of(slice, "e-1").openAmount).toEqual(rupees(0));
    // ₹2,100.00 − its own ₹2,100.00 Bill − the moved ₹2,100.00: mismatch −₹2,100.00 until one is sorted out.
    expect(of(slice, "e-2")).toMatchObject({ openAmount: rupees(-210000), bills: ["expected", "expected"] });
  });

  it("Move a Bill equal to what the target still expects: a ₹500.00 Order takes a ₹500.00 Bill; its expected Bill is cancelled, no Refund", () => {
    const first = run(order(487000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(50000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
    const { decision, slice } = run(twoExpensesFrom(first, { kind: "online", paise: 50000 }), move());
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(487000) },
        { type: "BillMoved", billId: "b-2", fromExpenseId: "e-1", toExpenseId: "e-2" },
        { type: "BillCancelled", billId: "b-9", expenseId: "e-2", reason: "used_up" },
      ],
    });
    expect(slice.expenses["e-2"]!.refunds).toEqual([]);
    expect(of(slice, "e-2")).toMatchObject({ openAmount: rupees(0), bills: ["cancelled", "expected"] });
    expect(of(slice, "e-1").openAmount).toEqual(rupees(0));
  });

  it("Detach: the Bill becomes its own invoice-only Expense of ₹2,100.00, and the Order expects ₹4,870.00 again", () => {
    const { decision, slice } = run(twoExpenses(), detach(), ["e-3"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(487000) },
        {
          type: "ExpenseLogged",
          expenseId: "e-3",
          claimantId: mickey.claimantId,
          kind: "online",
          amount: rupees(210000),
          paidOn: "2026-11-19",
          payee: null,
          vendor: null,
          payback: false,
          orderRef: null,
          whatFor: null,
          // The Order's Fund and Purpose: detaching the Bill does not move its money to another Claim.
          fundId: MAKERSPACE,
          purposeId: null,
          paymentMethodId: null,
          upiRef: null,
          notes: null,
          source: "manual",
        },
        { type: "BillMoved", billId: "b-2", fromExpenseId: "e-1", toExpenseId: "e-3" },
      ],
    });
    expect(billIds(slice, "e-3")).toEqual(["b-2:210000"]);
    expect(of(slice, "e-3")).toMatchObject({ status: "open", openAmount: rupees(0) });
    expect(of(slice, "e-1").openAmount).toEqual(rupees(0));
  });

  it("Detach keeps the Order's Fund and Purpose on the new Expense", () => {
    const slice = twoExpenses();
    Object.assign(slice.expenses["e-1"]!, { fundId: "f-travel", purposeId: "p-trip" });
    const { decision, slice: after } = run(slice, detach(), ["e-3"]);
    expect(decision.ok && decision.events[1]).toMatchObject({ type: "ExpenseLogged", fundId: "f-travel", purposeId: "p-trip" });
    expect(after.expenses["e-3"]).toMatchObject({ fundId: "f-travel", purposeId: "p-trip" });
  });

  it("Detach takes the Bill's own date as the new Expense's date when it has one", () => {
    const slice = twoExpenses();
    slice.expenses["e-1"]!.bills[1]!.billDate = "2026-11-20";
    const { decision } = run(slice, detach(), ["e-3"]);
    expect(decision.ok && decision.events[1]).toMatchObject({ type: "ExpenseLogged", paidOn: "2026-11-20" });
  });

  it("Detach is an Order's only: a shop Expense's Bill is not detached, but still moves to another payment (W4.3)", () => {
    const slice = twoExpenses({ kind: "shop", paise: 210000 });
    expect(run(slice, detach("b-9"), ["e-3"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(slice, move("b-9", "e-1")).decision).toMatchObject({ ok: true });
  });

  it("a locked Bill is locked: on a submitted Claim it neither moves nor detaches", () => {
    const slice = twoExpenses();
    slice.expenses["e-1"]!.bills[1]!.claim = "submitted";
    expect(run(slice, move()).decision).toEqual({ ok: false, reason: "locked" });
    expect(run(slice, detach(), ["e-3"]).decision).toEqual({ ok: false, reason: "locked" });
  });

  it.each([
    ["a target Expense outside the Actor's slice", move("b-2", "e-9"), { ok: false, reason: "not_found" }],
    ["a Bill outside the Actor's slice", move("b-8"), { ok: false, reason: "not_found" }],
    ["its own Expense", move("b-2", "e-1"), { ok: false, reason: "invalid_transition" }],
    ["the expected Bill itself", move("b-1"), { ok: false, reason: "invalid_transition" }],
  ])("MoveBill refuses %s", (_, command, rejection) => {
    const slice = twoExpenses({ kind: "online", paise: 200000 });
    expect(run(slice, command).decision).toEqual(rejection);
  });

  // Money gaps item 4 (owner money rule: never block): more than the target still expects is a Mismatch, never a refusal.
  it("MoveBill of ₹6,000.00 into an Order expecting ₹4,000.00: its expected Bill is used up and ₹2,000.00 shows as a Mismatch", () => {
    const slice = twoExpensesFrom(run(order(1000000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(600000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice, { kind: "online", paise: 400000 });
    const { decision, slice: after } = run(slice, move("b-2", "e-2"));
    expect(decision.ok && decision.events).toContainEqual({ type: "BillCancelled", billId: "b-9", expenseId: "e-2", reason: "used_up" });
    expect(of(after, "e-2").openAmount).toEqual(rupees(-200000)); // a Mismatch
  });
  it("a close that moves that ₹6,000.00 Bill into the Order expecting ₹4,000.00 closes, the Mismatch shown there", () => {
    const slice = twoExpensesFrom(run(order(1000000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(600000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice, { kind: "online", paise: 400000 });
    slice.expenses["e-1"]!.bills[1]!.paperlessId = 7; // a Bill with its document, as a close asks about
    const { decision, slice: after } = run(slice, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills: { "b-2": { choice: "move", toExpenseId: "e-2" } } });
    expect(decision.ok).toBe(true);
    expect(after.expenses["e-1"]!.closedReason).toBe("written_off");
    expect(of(after, "e-2").openAmount).toEqual(rupees(-200000)); // a Mismatch
  });

  it("refuses a cancelled Bill, a closed target, and detaching the expected Bill", () => {
    const returned = run(twoExpenses(), { type: "ReturnBill", billId: "b-2" }, ["r-1"]).slice;
    expect(run(returned, move()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(returned, detach(), ["e-3"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    const closedTarget = run(twoExpenses(), { type: "CloseExpense", expenseId: "e-2", reason: "duplicate", refunds: {} }).slice;
    expect(run(closedTarget, move()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(twoExpenses(), detach("b-1"), ["e-3"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// Checks (bill-matching "Anything else raises a Check"; tasks 3.9, 3.10). Matching ranks the Expenses (matching.ts); Books
// stores the Check on the Bill it attached and keeps that Bill off every Claim until it is confirmed or moved.
describe("Checks", () => {
  const shop = (slice: Slice, expenseId: string, billId: string, paise: number) => {
    const logged = decide({ ...slice, newIds: [expenseId, billId] }, { ...logExpense("shop", paise), whatFor: "Solder" }, mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    return logged.events.reduce(apply, slice);
  };
  const billOf = (slice: Slice, billId: string) => Object.values(slice.expenses).flatMap((e) => e.bills).find((b) => b.id === billId)!;
  // Three ₹1,180.00 shop Expenses; b-1's Invoice came in (its document attached) and fits all three.
  const three = () => {
    const slice = shop(shop(shop(fresh, "e-1", "b-1", 118000), "e-2", "b-2", 118000), "e-3", "b-3", 118000);
    billOf(slice, "b-1").paperlessId = 7;
    return slice;
  };
  const raise = (billId = "b-1", couldAlsoBe: readonly string[] = ["e-3", "e-2"]) => ({ type: "RaiseCheck", billId, couldAlsoBe }) as const;
  const confirm = (billId = "b-1") => ({ type: "ConfirmMatch", billId }) as const;
  const create = (...billIds: string[]) => ({ type: "CreateClaim", billIds }) as const;
  // Only Intake raises a Check (owner C2): it acts as the document owner's Claimant.
  const intake: Actor = { ...mickey, via: "intake" };
  const raising = (slice: Slice, command: Command = raise()) => run(slice, command, [], intake);
  const checked = () => raising(three()).slice;

  it("Check raised: the Bill stays on the better fit and names the others it could also be, in Matching's order", () => {
    const { decision, slice } = raising(three(), raise());
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "CheckRaised", billId: "b-1", expenseId: "e-1", couldAlsoBe: ["e-3", "e-2"] }] });
    expect(billOf(slice, "b-1")).toMatchObject({ couldAlsoBe: ["e-3", "e-2"] });
    expect(slice.expenses["e-1"]!.bills.map((b) => b.id)).toEqual(["b-1"]);
  });

  it("Open Check blocks claiming: the Bill cannot be added to a Claim", () => {
    expect(run(checked(), create("b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "blocked_check" });
  });

  it("Confirm: the Check is cleared and the Bill can be claimed", () => {
    const { decision, slice } = run(checked(), confirm());
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "CheckCleared", billId: "b-1", expenseId: "e-1", by: "confirmed" }] });
    expect(billOf(slice, "b-1").couldAlsoBe).toBeNull();
    expect(run(slice, create("b-1"), ["c-1"]).decision).toMatchObject({ ok: true, events: [{ type: "ClaimCreated" }, { type: "BillAddedToClaim", billId: "b-1" }] });
  });

  it("Move: moved to an Expense the Check names, the Bill belongs to that Expense and the Check is cleared", () => {
    const { decision, slice } = run(checked(), { type: "MoveBill", billId: "b-1", toExpenseId: "e-2" });
    expect(decision).toEqual({
      ok: true,
      jobs: [{ name: "paperless.setTags", data: { billId: "b-1", paperlessId: 7, addTags: [], removeTags: [] } }],
      events: [
        { type: "CheckCleared", billId: "b-1", expenseId: "e-1", by: "moved" },
        { type: "BillMoved", billId: "b-1", fromExpenseId: "e-1", toExpenseId: "e-2" },
        // The Payment the Claimant recorded stays, its ₹1,180.00 listed with no bill left (owner N8).
        { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rupees(118000) },
      ],
    });
    expect(slice.expenses["e-2"]!.bills.map((b) => b.id)).toEqual(["b-2", "b-1"]);
    expect(run(slice, create("b-1"), ["c-1"]).decision).toMatchObject({ ok: true });
  });

  // claims "Moved to another Fund with an open Check": a move the Check does not name leaves it open.
  it("a move to an Expense the Check does not name leaves the Check open", () => {
    const slice = shop(checked(), "e-4", "b-4", 118000);
    const moved = run(slice, { type: "MoveBill", billId: "b-1", toExpenseId: "e-4" });
    expect(moved.decision).toEqual({ ok: true, jobs: [{ name: "paperless.setTags", data: { billId: "b-1", paperlessId: 7, addTags: [], removeTags: [] } }], events: [{ type: "BillMoved", billId: "b-1", fromExpenseId: "e-1", toExpenseId: "e-4" }, { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rupees(118000) }] });
    expect(run(moved.slice, create("b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "blocked_check" });
  });

  it("Order number leads the ranking: the split Bill waits for its Check; Move to the other Expense undoes the split and leaves ₹3,000.00 expected", () => {
    // ₹1,200.00 Invoice with the order number of e-1's ₹3,000.00 Order; e-2 has an Open amount of exactly ₹1,200.00.
    let slice = run({ ...order(300000), expenses: { "e-1": { ...order(300000).expenses["e-1"]!, whatFor: "Servo" } } }, { type: "SplitExpectedBill", billId: "b-1", amount: rupees(120000), fulfilledOn: "2026-11-19" }, ["b-2"]).slice;
    billOf(slice, "b-2").paperlessId = 7;
    slice = shop(slice, "e-2", "b-9", 120000);
    slice = raising(slice, raise("b-2", ["e-2"])).slice;
    expect(amounts(slice)).toEqual([180000, 120000]); // split now: ₹1,800.00 still expected
    expect(run(slice, create("b-2"), ["c-1"]).decision).toEqual({ ok: false, reason: "blocked_check" });
    const moved = run(slice, { type: "MoveBill", billId: "b-2", toExpenseId: "e-2" }).slice;
    expect(amounts(moved)).toEqual([300000]);
    expect(derived(moved).bills).toEqual(["expected"]);
  });

  it.each([
    ["no Expense it could also be", raise("b-1", []), { ok: false, reason: "validation", field: "couldAlsoBe" }],
    ["an Expense named twice", raise("b-1", ["e-2", "e-2"]), { ok: false, reason: "validation", field: "couldAlsoBe" }],
    ["an entry that is not an id", raise("b-1", [42 as never]), { ok: false, reason: "validation", field: "couldAlsoBe" }],
    ["its own Expense", raise("b-1", ["e-1"]), { ok: false, reason: "validation", field: "couldAlsoBe" }],
    ["an Expense outside the Actor's slice", raise("b-1", ["e-9"]), { ok: false, reason: "not_found" }],
    ["a Bill outside the Actor's slice", raise("b-8"), { ok: false, reason: "not_found" }],
  ])("RaiseCheck refuses %s", (_, command, rejection) => {
    expect(raising(three(), command).decision).toEqual(rejection);
  });

  it.each([
    ["a signed-in Claimant", mickey],
    ["an admin by session", { ...mickey, roles: ["claimant", "admin"] } as Actor],
    ["a Claude Code token", { ...mickey, via: "mcp" } as Actor],
  ])("only Intake raises a Check (owner C2): %s is forbidden, and nothing changes", (_, actor) => {
    expect(run(three(), raise(), [], actor).decision).toEqual({ ok: false, reason: "forbidden" });
    // Checked first, before validation and lookup: nothing about the Bill or its list leaks to a caller that may not raise one.
    expect(run(three(), raise("b-8", []), [], actor).decision).toEqual({ ok: false, reason: "forbidden" });
    expect(raising(three()).decision).toMatchObject({ ok: true, events: [{ type: "CheckRaised" }] });
  });

  it("RaiseCheck refuses a Bill that already has one, one on a Claim, one on a submitted Claim, and an expected Bill", () => {
    expect(raising(checked(), raise()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    const drafted = run(three(), create("b-1"), ["c-1"]).slice;
    expect(raising(drafted, raise()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    drafted.claims!["c-1"]!.status = "submitted";
    billOf(drafted, "b-1").claim = "submitted";
    expect(raising(drafted, raise()).decision).toEqual({ ok: false, reason: "locked" });
    expect(raising(shop(order(300000), "e-2", "b-9", 300000), raise("b-1", ["e-2"])).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("ConfirmMatch refuses a Bill with no open Check, and one outside the Actor's slice", () => {
    expect(run(three(), confirm()).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(checked(), confirm("b-8")).decision).toEqual({ ok: false, reason: "not_found" });
  });
});

// The Order page (W2.9): what it shows and which commands are open now, from the one decide.
describe("orderPage", () => {
  const page = (slice: Slice) => orderPage(slice, "e-1", mickey, now)!;
  const split = (slice: Slice, paise: number, id: string) =>
    run(slice, { type: "SplitExpectedBill", billId: "b-1", amount: rupees(paise), fulfilledOn: "2026-11-21" }, [id]).slice;
  const all3 = ["refund_coming", "claim_without_bill", "not_claiming"];

  it("Page contents: a ₹4,870.00 Order with a ₹2,100.00 Bill → the Bill with Move and Detach, then \"Still expected ₹2,770\"", () => {
    expect(page(split(order(487000), 210000, "b-2"))).toEqual({
      bills: [{ id: "b-2", status: "expected", commands: ["MoveBill", "DetachBill"] }],
      refunds: [],
      stillExpected: { billId: "b-1", amount: rupees(277000), ask: "three_way", choices: all3, commands: ["ExpectRefund", "CloseOrder"] },
      closedOut: null,
    });
  });

  it("Item cancelled: ₹500.00 of ₹2,770.00 → an expected Refund with Refund received, and ₹2,270.00 still expected", () => {
    const slice = run(split(order(487000), 210000, "b-2"), { type: "ExpectRefund", billId: "b-1", amount: rupees(50000) }, ["r-1"]).slice;
    expect(page(slice)).toMatchObject({
      refunds: [{ id: "r-1", status: "expected", commands: ["MarkRefundReceived"] }],
      stillExpected: { amount: rupees(227000) },
    });
  });

  it.each([
    ["₹1.00", 100, "close_order", ["not_claiming"]],
    ["₹9.99", 999, "close_order", ["not_claiming"]],
    ["₹10.00", 1000, "three_way", all3],
    ["₹270.00", 27000, "three_way", all3],
  ])("a leftover of %s (%i paise) asks %s", (_, paise, ask, choices) => {
    expect(page(split(order(487000), 487000 - paise, "b-2")).stillExpected).toMatchObject({ amount: rupees(paise), ask, choices });
  });

  it("Never silent: ₹1.00 left and no answer → still asked, and the Order stays open", () => {
    const slice = split(order(487000), 486900, "b-2");
    expect(page(slice).stillExpected).toMatchObject({ ask: "close_order" });
    expect(derived(slice)).toMatchObject({ status: "open", reason: { code: "awaiting_goods" } });
  });

  it("after a close: nothing still expected, the choice shown with Undo; a received Refund locks the undo", () => {
    const left = split(order(487000), 460000, "b-2");
    const written = run(left, { type: "CloseOrder", billId: "b-1", choice: "not_claiming" }).slice;
    expect(page(written)).toMatchObject({ stillExpected: null, closedOut: { billId: "b-1", choice: "not_claiming", amount: rupees(27000), commands: ["UndoCloseOrder"] } });
    const refunded = run(left, { type: "CloseOrder", billId: "b-1", choice: "refund_coming" }, ["r-1"]).slice;
    const received = run(refunded, { type: "MarkRefundReceived", refundId: "r-1", refundedOn: "2026-11-28" }).slice;
    expect(page(received)).toMatchObject({ refunds: [{ status: "received", commands: [] }], closedOut: { choice: "refund_coming", commands: [] } });
  });

  it("Claim without a bill: the leftover's No bill is listed as ready, with Move and Detach", () => {
    const slice = run(split(order(487000), 460000, "b-2"), { type: "CloseOrder", billId: "b-1", choice: "claim_without_bill" }, ["b-3"]).slice;
    expect(page(slice).bills).toEqual([
      { id: "b-2", status: "expected", commands: ["MoveBill", "DetachBill"] },
      { id: "b-3", status: "ready", commands: ["MoveBill", "DetachBill"] },
    ]);
  });

  it("a locked Bill offers nothing; a returned one is listed as cancelled", () => {
    const slice = split(split(order(487000), 210000, "b-2"), 100000, "b-3");
    slice.expenses["e-1"]!.bills[1]!.claim = "submitted";
    const returned = run(slice, { type: "ReturnBill", billId: "b-3" }, ["r-1"]).slice;
    expect(page(returned).bills).toEqual([
      { id: "b-2", status: "claimed", commands: [] },
      { id: "b-3", status: "cancelled", commands: [] },
    ]);
  });

  it("is null for an Expense that is not an online Order", () => {
    const logged = decide(fresh, logExpense("shop", 25000), mickey, now);
    if (!logged.ok) throw new Error("expected Ok");
    expect(orderPage(logged.events.reduce(apply, fresh), "e-1", mickey, now)).toBeNull();
  });

  it("is null for an Expense outside the Actor's slice", () => {
    expect(orderPage(order(100), "e-9", mickey, now)).toBeNull();
  });
});

// Claim drafts (claims "Claim eligibility of Bills", "Building a draft Claim", "Draft edits only"). Figures from the spec.
describe("Claim drafts", () => {
  const TRAVEL = "00000000-0000-7000-8000-0000000000f2";
  const links = { ...NO_LINKS, funds: { [MAKERSPACE]: true, [TRAVEL]: true } } as const;
  type Entry = { paise: number; whatFor?: string | null; fundId?: string };
  // Mickey's entries without a bill, Expense e-n with its ready No bill b-n (W1): ready the moment they are logged.
  const entries = (...rows: Entry[]): Slice =>
    rows.reduce<Slice>((slice, row, i) => {
      const command: Command = {
        type: "LogNoBillEntry",
        kind: "service",
        amount: rupees(row.paise),
        paidOn: "2026-11-19",
        ...(row.whatFor !== null && { whatFor: row.whatFor ?? "Auto to hardware market" }),
        ...(row.fundId && { fundId: row.fundId }),
      };
      const logged = decide({ ...slice, newIds: [`e-${i + 1}`, `b-${i + 1}`], links }, command, mickey, now);
      if (!logged.ok) throw new Error(`expected Ok, got ${JSON.stringify(logged)}`);
      return logged.events.reduce(apply, slice);
    }, fresh);
  const create = (...billIds: string[]) => ({ type: "CreateClaim", billIds }) as const;
  const billOf = (slice: Slice, billId: string) => Object.values(slice.expenses).flatMap((e) => e.bills).find((b) => b.id === billId)!;
  const reasonOf = (slice: Slice, expenseId: string) => deriveExpense(slice.expenses[expenseId]!).reason;
  const typesOf = (decision: ReturnType<typeof run>["decision"]) => (decision.ok ? decision.events.map((e) => e.type) : decision);

  it("Default selection: a Claim started from three ready Bills holds all three, each claimed and recording the Claim", () => {
    const { decision, slice } = run(entries({ paise: 6000 }, { paise: 25000 }, { paise: 118025 }), create("b-1", "b-2", "b-3"), ["c-1"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "ClaimCreated", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE },
        { type: "BillAddedToClaim", billId: "b-1", expenseId: "e-1", claimId: "c-1" },
        { type: "BillAddedToClaim", billId: "b-2", expenseId: "e-2", claimId: "c-1" },
        { type: "BillAddedToClaim", billId: "b-3", expenseId: "e-3", claimId: "c-1" },
      ],
    });
    expect(slice.claims).toEqual({ "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE, status: "draft" } });
    for (const id of ["b-1", "b-2", "b-3"]) expect(billOf(slice, id)).toMatchObject({ claim: "draft", claimId: "c-1" });
    // Ready to file gives way to in claim (S1).
    expect(reasonOf(slice, "e-1")).toEqual({ code: "in_claim" });
  });

  it("Exact line amount and the total: lines ₹60.00 + ₹250.00 + ₹1,180.25 keep their paise; the total ₹1,490.25 rounds up to ₹1,491.00", () => {
    const slice = run(entries({ paise: 6000 }, { paise: 25000 }, { paise: 118025 }), create("b-1", "b-2", "b-3"), ["c-1"]).slice;
    expect(claimView(slice, "c-1")).toEqual({
      lines: [
        // A No bill's own remark is its line's (the form's remarks column).
        { billId: "b-1", expenseId: "e-1", amount: rupees(6000), remark: "No bill (cash)" },
        { billId: "b-2", expenseId: "e-2", amount: rupees(25000), remark: "No bill (cash)" },
        { billId: "b-3", expenseId: "e-3", amount: rupees(118025), remark: "No bill (cash)" },
      ],
      sum: rupees(149025),
      total: rupees(149100),
    });
    expect(claimView(slice, "c-9")).toBeNull();
  });

  it("Line net of a partial Refund: ₹1,000.00 printed with ₹200.00 back claimed net → a ₹800.00 line remarked ₹200.00 refunded", () => {
    const refunded = run(entries({ paise: 100000 }), { type: "ExpectRefund", billId: "b-1", amount: rupees(20000), reason: "partial" }, ["r-1"]).slice;
    const slice = run(refunded, create("b-1"), ["c-1"]).slice;
    // Two remarks on one line are joined with "; " (owner K5).
    expect(claimView(slice, "c-1")!.lines).toEqual([{ billId: "b-1", expenseId: "e-1", amount: rupees(80000), remark: "No bill (cash); ₹200.00 refunded" }]);
  });

  it("No-bill Bill is claimable: a ready No bill of ₹60.00 is accepted although it has no document", () => {
    expect(run(entries({ paise: 6000 }), create("b-1"), ["c-1"]).decision).toMatchObject({ ok: true });
  });

  it("Not ready: an expected Bill is refused, and so is one already on a Claim (a Bill sits on one live Claim)", () => {
    expect(run(order(80000), create("b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    const claimed = run(entries({ paise: 6000 }), create("b-1"), ["c-1"]).slice;
    expect(run(claimed, create("b-1"), ["c-2"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refuses an empty or repeated selection, and a Bill outside the slice as not_found", () => {
    const slice = entries({ paise: 6000 });
    expect(run(slice, create(), ["c-1"]).decision).toEqual({ ok: false, reason: "validation", field: "billIds" });
    expect(run(slice, create("b-1", "b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "validation", field: "billIds" });
    expect(run(slice, create("b-9"), ["c-1"]).decision).toEqual({ ok: false, reason: "not_found" });
  });

  it("One Claim per Fund: Bills of Makerspace and of Travel grant never share a Claim", () => {
    const slice = entries({ paise: 6000 }, { paise: 25000, fundId: TRAVEL });
    expect(run(slice, create("b-1", "b-2"), ["c-1"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
    expect(run(slice, create("b-2"), ["c-1"]).slice.claims?.["c-1"]).toMatchObject({ fundId: TRAVEL });
  });

  it("One draft per Fund (C3): Bills for a Fund that has a draft go on that draft, no second one; another Fund's is made", () => {
    const drafted = run(entries({ paise: 6000 }, { paise: 25000 }, { paise: 4000, fundId: TRAVEL }), create("b-1"), ["c-1"]).slice;
    const { decision, slice } = run(drafted, create("b-2"), ["c-2"]);
    expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "BillAddedToClaim", billId: "b-2", expenseId: "e-2", claimId: "c-1" }] });
    expect(Object.keys(slice.claims!)).toEqual(["c-1"]);
    expect(run(drafted, create("b-3"), ["c-2"]).slice.claims?.["c-2"]).toMatchObject({ fundId: TRAVEL, status: "draft" });
    // A submitted Claim of the Fund is not its draft: a new draft may start beside it.
    drafted.claims!["c-1"]!.status = "submitted";
    billOf(drafted, "b-1").claim = "submitted";
    expect(run(drafted, create("b-2"), ["c-2"]).decision).toMatchObject({ ok: true });
  });

  it("Open Check: a Bill with an open Check is refused as blocked_check", () => {
    const slice = entries({ paise: 6000 });
    billOf(slice, "b-1").couldAlsoBe = ["e-3"];
    expect(run(slice, create("b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "blocked_check" });
  });

  it.each(["ledger", "shared", "on_claim"] as const)("a Bill the duplicate guard matches (%s) is refused as blocked_duplicate, naming it", (blocker) => {
    const slice = { ...entries({ paise: 6000 }), duplicates: { "b-1": [blocker] } };
    expect(run(slice, create("b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "blocked_duplicate", blocker });
  });

  it("Missing what for: refused as needs_description on whatFor; once it is filled in the Bill is added", () => {
    for (const whatFor of [null, "  "]) {
      const slice = entries({ paise: 6000, whatFor });
      expect(run(slice, create("b-1"), ["c-1"]).decision).toEqual({ ok: false, reason: "needs_description", field: "whatFor" });
      const filled = run(slice, { type: "CorrectExpense", expenseId: "e-1", whatFor: "Auto to hardware market" }).slice;
      expect(run(filled, create("b-1"), ["c-1"]).decision).toMatchObject({ ok: true });
    }
  });

  it("blockers are named in the spec's order: Check, then the Ledger, then a shared Bill, then what for", () => {
    const slice = { ...entries({ paise: 6000, whatFor: null }), duplicates: { "b-1": ["shared", "ledger"] as const } };
    billOf(slice, "b-1").couldAlsoBe = ["e-3"];
    expect(run(slice, create("b-1"), ["c-1"]).decision).toMatchObject({ reason: "blocked_check" });
    billOf(slice, "b-1").couldAlsoBe = null;
    expect(run(slice, create("b-1"), ["c-1"]).decision).toMatchObject({ reason: "blocked_duplicate", blocker: "ledger" });
    expect(run({ ...slice, duplicates: { "b-1": ["shared"] } }, create("b-1"), ["c-1"]).decision).toMatchObject({ blocker: "shared" });
  });

  describe("AddBill", () => {
    const drafted = () => run(entries({ paise: 6000 }, { paise: 25000 }, { paise: 4000, fundId: TRAVEL }), create("b-1"), ["c-1"]).slice;

    it("adds a ready Bill of the same Fund to a draft Claim", () => {
      const { decision, slice } = run(drafted(), { type: "AddBill", claimId: "c-1", billId: "b-2" });
      expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "BillAddedToClaim", billId: "b-2", expenseId: "e-2", claimId: "c-1" }] });
      expect(claimView(slice, "c-1")!.total).toEqual(rupees(31000));
    });

    it("Submitted Claim: adding a Bill is refused", () => {
      const slice = drafted();
      slice.claims!["c-1"]!.status = "submitted";
      expect(run(slice, { type: "AddBill", claimId: "c-1", billId: "b-2" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("refuses a Bill of another Fund, a Bill already on the Claim, and a Claim outside the slice", () => {
      const slice = drafted();
      expect(run(slice, { type: "AddBill", claimId: "c-1", billId: "b-3" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      expect(run(slice, { type: "AddBill", claimId: "c-1", billId: "b-1" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      expect(run(slice, { type: "AddBill", claimId: "c-9", billId: "b-2" }).decision).toEqual({ ok: false, reason: "not_found" });
    });

    it("runs the same eligibility as starting a Claim: the duplicate guard and what for", () => {
      const slice = { ...drafted(), duplicates: { "b-2": ["ledger"] as const } };
      expect(run(slice, { type: "AddBill", claimId: "c-1", billId: "b-2" }).decision).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    });
  });

  describe("CorrectBill on a Bill on a Draft Claim runs the duplicate guard", () => {
    const drafted = (): Slice => ({ ...run(entries({ paise: 90000 }), create("b-1"), ["c-1"]).slice, duplicates: { "b-1": ["on_claim"] as const } });

    it.each(["ledger", "shared", "on_claim"] as const)("a new amount the guard matches (%s) is refused as blocked_duplicate, naming it", (blocker) => {
      const slice = { ...drafted(), duplicates: { "b-1": [blocker] } };
      expect(run(slice, { type: "CorrectBill", billId: "b-1", amount: rupees(95000) }).decision).toEqual({ ok: false, reason: "blocked_duplicate", blocker });
    });

    it("a remark alone changes no number or amount: the guard does not run", () => {
      expect(run(drafted(), { type: "CorrectBill", billId: "b-1", remarks: "Courage's taxi" }).decision).toMatchObject({ ok: true });
    });

    it("a Bill on no Claim is not held back: the guard runs when it goes on one", () => {
      const slice = { ...entries({ paise: 90000 }), duplicates: { "b-1": ["on_claim"] as const } };
      expect(run(slice, { type: "CorrectBill", billId: "b-1", amount: rupees(95000) }).decision).toMatchObject({ ok: true });
    });
  });

  describe("RemoveBill and DiscardClaim", () => {
    const drafted = () => run(entries({ paise: 6000 }, { paise: 25000 }), create("b-1", "b-2"), ["c-1"]).slice;

    it("Remove from draft: the Bill is ready again and no longer records the Claim", () => {
      const { decision, slice } = run(drafted(), { type: "RemoveBill", billId: "b-1" });
      expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" }] });
      expect(billOf(slice, "b-1")).toMatchObject({ claim: null, claimId: null });
      expect(reasonOf(slice, "e-1")).toEqual({ code: "ready_to_file" });
      expect(claimView(slice, "c-1")!.lines.map((l) => l.billId)).toEqual(["b-2"]);
    });

    it("Last Bill out (D3): removing a draft's only Bill removes the draft in the same command, with its own event", () => {
      const one = run(entries({ paise: 6000 }), create("b-1"), ["c-1"]).slice;
      const { decision, slice } = run(one, { type: "RemoveBill", billId: "b-1" });
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" },
          { type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE },
        ],
      });
      expect(slice.claims).toEqual({});
      expect(billOf(slice, "b-1")).toMatchObject({ claim: null, claimId: null });
    });

    // Every path that takes a Bill on a Draft Claim off (offDraft) or cancels it, on a draft holding only that Bill.
    it.each<[string, Command]>([
      ["ReturnBill", { type: "ReturnBill", billId: "b-1" }],
      ["CloseExpense", { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {} }],
      ["CorrectExpense to another Fund", { type: "CorrectExpense", expenseId: "e-1", fundId: TRAVEL }],
      ["CorrectExpense blanking What for", { type: "CorrectExpense", expenseId: "e-1", whatFor: null }],
      ["MoveBill into another Fund", { type: "MoveBill", billId: "b-1", toExpenseId: "e-2" }],
    ])("Last Bill out by %s: the draft goes in the same command, named last", (_, command) => {
      const one = { ...run(entries({ paise: 6000 }, { paise: 4000, fundId: TRAVEL }), create("b-1"), ["c-1"]).slice, links };
      const { decision, slice } = run(one, command, ["r-1"]);
      expect(decision.ok && decision.events.at(-1)).toEqual({ type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE });
      expect(decision.ok && decision.events.filter((e) => e.type === "DraftClaimRemoved")).toHaveLength(1);
      expect(slice.claims?.["c-1"]).toBeUndefined(); // into another Fund, the Bill is on that Fund's draft (r-1) instead
    });

    it("a draft keeps going while it holds a Bill; a Bill moved inside its Fund keeps it too", () => {
      const { decision, slice } = run(drafted(), { type: "RemoveBill", billId: "b-1" });
      expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim"]);
      expect(slice.claims?.["c-1"]).toMatchObject({ status: "draft" });
    });

    it("refuses a Bill on no Claim, and one on a submitted Claim as locked", () => {
      expect(run(entries({ paise: 6000 }), { type: "RemoveBill", billId: "b-1" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      const slice = drafted();
      slice.claims!["c-1"]!.status = "submitted";
      billOf(slice, "b-1").claim = "submitted";
      expect(run(slice, { type: "RemoveBill", billId: "b-1" }).decision).toEqual({ ok: false, reason: "locked" });
    });

    it("discarding a draft takes every Bill off it, ready again, and the Claim is gone", () => {
      const { decision, slice } = run(drafted(), { type: "DiscardClaim", claimId: "c-1" });
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          { type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" },
          { type: "BillRemovedFromClaim", billId: "b-2", expenseId: "e-2" },
          { type: "ClaimDiscarded", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE },
        ],
      });
      expect(slice.claims).toEqual({});
      expect(["e-1", "e-2"].map((id) => reasonOf(slice, id))).toEqual([{ code: "ready_to_file" }, { code: "ready_to_file" }]);
    });

    it("refuses to discard a submitted Claim, or one outside the slice", () => {
      const slice = drafted();
      slice.claims!["c-1"]!.status = "submitted";
      expect(run(slice, { type: "DiscardClaim", claimId: "c-1" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      expect(run(drafted(), { type: "DiscardClaim", claimId: "c-9" }).decision).toEqual({ ok: false, reason: "not_found" });
    });
  });

  describe("Expense moved while its Bill is on a draft", () => {
    // e-1 (Makerspace) holds b-1 on draft c-1; e-2 is in Travel grant; e-3 is in Makerspace.
    const drafted = (): Slice => ({ ...run(entries({ paise: 6000 }, { paise: 25000, fundId: TRAVEL }, { paise: 4000 }), create("b-1"), ["c-1"]).slice, links });
    const off = { type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" } as const;
    const emptied = { type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE } as const;

    const moved = { type: "ExpenseCorrected", expenseId: "e-1", changes: { fundId: { from: MAKERSPACE, to: TRAVEL } } } as const;
    it("CorrectExpense to another Fund with no draft: the Bill comes off the first Fund's draft onto a new draft of its new Fund", () => {
      const { decision, slice } = run(drafted(), { type: "CorrectExpense", expenseId: "e-1", fundId: TRAVEL }, ["c-2"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          moved,
          off,
          { type: "ClaimCreated", claimId: "c-2", claimantId: mickey.claimantId, fundId: TRAVEL },
          { type: "BillAddedToClaim", billId: "b-1", expenseId: "e-1", claimId: "c-2" },
          emptied,
        ],
      });
      expect(billOf(slice, "b-1")).toMatchObject({ claim: "draft", claimId: "c-2" });
      expect(claimView(slice, "c-1")).toBeNull(); // its last Bill left: the draft is gone (D3)
    });

    it("CorrectExpense to another Fund that has a draft: the Bill goes on that draft; the first keeps its other Bill", () => {
      const both = run(run(drafted(), create("b-2"), ["c-2"]).slice, { type: "AddBill", claimId: "c-1", billId: "b-3" }).slice;
      const { decision, slice } = run(both, { type: "CorrectExpense", expenseId: "e-1", fundId: TRAVEL }, ["c-9"]);
      expect(decision).toEqual({ ok: true, jobs: [], events: [moved, off, { type: "BillAddedToClaim", billId: "b-1", expenseId: "e-1", claimId: "c-2" }] });
      expect(claimView(slice, "c-2")!.lines.map((l) => l.billId)).toEqual(["b-1", "b-2"]);
      expect(claimView(slice, "c-1")!.lines.map((l) => l.billId)).toEqual(["b-3"]);
    });

    // claims "Claim eligibility of Bills": WHEN a Bill is added to a draft Claim, the duplicate check runs, on this path too.
    it.each(["ledger", "shared", "on_claim"] as const)("CorrectExpense to another Fund: a Bill the guard matches (%s) refuses the correction as blocked_duplicate", (blocker) => {
      const slice = { ...drafted(), duplicates: { "b-1": [blocker] } };
      expect(run(slice, { type: "CorrectExpense", expenseId: "e-1", fundId: TRAVEL }, ["c-2"]).decision).toEqual({ ok: false, reason: "blocked_duplicate", blocker });
    });

    it("Move inside the same Fund: WHEN an Expense moves to another Purpose of the same Fund, THEN the Bill stays on that Claim", () => {
      const slice = { ...drafted(), links: { ...links, purposes: { "p-tools": { fundId: MAKERSPACE } } } };
      const { decision, slice: after } = run(slice, { type: "CorrectExpense", expenseId: "e-1", purposeId: "p-tools" });
      expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "ExpenseCorrected", expenseId: "e-1", changes: { purposeId: { from: null, to: "p-tools" } } }] });
      expect(billOf(after, "b-1")).toMatchObject({ claim: "draft", claimId: "c-1" });
      expect(claimView(after, "c-1")!.lines).toMatchObject([{ billId: "b-1", expenseId: "e-1" }]);
    });

    it("CorrectExpense to a new, non-blank What for leaves the Bill on its draft", () => {
      const { decision, slice } = run(drafted(), { type: "CorrectExpense", expenseId: "e-1", whatFor: "Soldering supplies" });
      expect(decision).toMatchObject({ ok: true, events: [{ type: "ExpenseCorrected" }] });
      expect(billOf(slice, "b-1")).toMatchObject({ claim: "draft", claimId: "c-1" });
    });

    // A cash line moved onto a cash entry lowers the entry's own No bill by as much, or uses it up (owner P6, 22 Dec 2026).
    const lowered = { type: "ExpectedBillReduced", billId: "b-2", expenseId: "e-2", amount: rupees(19000) } as const;
    const usedUp = { type: "BillCancelled", billId: "b-3", expenseId: "e-3", reason: "used_up" } as const;
    it("MoveBill to an Expense in another Fund: the Bill comes off the draft before it moves, then goes on that Fund's draft", () => {
      const { decision, slice } = run(drafted(), { type: "MoveBill", billId: "b-1", toExpenseId: "e-2" }, ["c-2"]);
      expect(decision).toEqual({
        ok: true,
        jobs: [],
        events: [
          off,
          { type: "BillMoved", billId: "b-1", fromExpenseId: "e-1", toExpenseId: "e-2", home: "e-1" },
          { type: "ClaimCreated", claimId: "c-2", claimantId: mickey.claimantId, fundId: TRAVEL },
          { type: "BillAddedToClaim", billId: "b-1", expenseId: "e-2", claimId: "c-2" },
          { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rupees(6000) },
          lowered,
          emptied,
        ],
      });
      expect(billOf(slice, "b-1")).toMatchObject({ claim: "draft", claimId: "c-2" });
      expect(claimView(slice, "c-2")!.lines).toMatchObject([{ billId: "b-1", expenseId: "e-2" }]);
    });

    it("MoveBill to an Expense in another Fund: a Bill the guard matches refuses the move as blocked_duplicate", () => {
      const slice = { ...drafted(), duplicates: { "b-1": ["shared"] as const } };
      expect(run(slice, { type: "MoveBill", billId: "b-1", toExpenseId: "e-2" }, ["c-2"]).decision).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    });

    // Owner (10 Dec 2026): an open Check keeps a Bill off every Claim, so it moves and leaves its draft but joins no other.
    it("MoveBill to an Expense in another Fund with an open Check: the Bill moves and leaves its draft, but joins no draft", () => {
      const slice = drafted();
      billOf(slice, "b-1").couldAlsoBe = ["e-3"];
      const { decision, slice: after } = run(slice, { type: "MoveBill", billId: "b-1", toExpenseId: "e-2" }, ["c-2"]);
      expect(decision).toEqual({ ok: true, jobs: [], events: [off, { type: "BillMoved", billId: "b-1", fromExpenseId: "e-1", toExpenseId: "e-2", home: "e-1" }, { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rupees(6000) }, lowered, emptied] });
      expect(billOf(after, "b-1")).toMatchObject({ claim: null, claimId: null });
    });

    it("MoveBill to an Expense of the same Fund with a What for: the Bill stays on its draft", () => {
      const { decision, slice } = run(drafted(), { type: "MoveBill", billId: "b-1", toExpenseId: "e-3" });
      expect(decision).toEqual({ ok: true, jobs: [], events: [{ type: "BillMoved", billId: "b-1", fromExpenseId: "e-1", toExpenseId: "e-3", home: "e-1" }, { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rupees(6000) }, usedUp] });
      expect(claimView(slice, "c-1")!.lines).toMatchObject([{ billId: "b-1", expenseId: "e-3" }]);
    });

    it.each([null, "", "  "])("CorrectExpense blanking What for (%j): the Bill comes off its draft, which needs one", (whatFor) => {
      const { decision, slice } = run(drafted(), { type: "CorrectExpense", expenseId: "e-1", whatFor });
      expect(decision).toMatchObject({ ok: true, events: [{ type: "ExpenseCorrected" }, off, emptied] });
      expect(billOf(slice, "b-1")).toMatchObject({ claim: null, claimId: null });
    });

    it("MoveBill to an Expense of the same Fund with no What for: the Bill comes off its draft", () => {
      const slice = drafted();
      slice.expenses["e-3"]!.whatFor = null;
      const { decision } = run(slice, { type: "MoveBill", billId: "b-1", toExpenseId: "e-3" });
      expect(decision).toEqual({ ok: true, jobs: [], events: [off, { type: "BillMoved", billId: "b-1", fromExpenseId: "e-1", toExpenseId: "e-3", home: "e-1" }, { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rupees(6000) }, usedUp, emptied] });
    });

    it("DetachBill: the new invoice-only Expense has no What for, so the Bill comes off its draft", () => {
      const logged = decide(fresh, { ...logExpense("online", 487000), whatFor: "Servo" }, mickey, now);
      if (!logged.ok) throw new Error("expected Ok");
      const split = run(logged.events.reduce(apply, fresh), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(210000), fulfilledOn: "2026-11-21" }, ["b-2"]).slice;
      billOf(split, "b-2").paperlessId = 7; // its document: ready
      const claimed = run(split, create("b-2"), ["c-1"]).slice;
      const { decision, slice } = run(claimed, { type: "DetachBill", billId: "b-2" }, ["e-3"]);
      expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "ExpectedBillIncreased", "ExpenseLogged", "BillMoved", "DraftClaimRemoved"]);
      expect(decision.ok && decision.events[0]).toEqual({ type: "BillRemovedFromClaim", billId: "b-2", expenseId: "e-1" });
      expect(billOf(slice, "b-2")).toMatchObject({ claim: null, claimId: null });
      expect(claimView(slice, "c-1")).toBeNull();
    });
  });

  it("one rule says whether an Expense still fits a draft of a Fund: that Fund, and a What for", () => {
    expect(draftMisfit({ fundId: MAKERSPACE, whatFor: "Solder" }, MAKERSPACE)).toBeNull();
    expect(draftMisfit({ fundId: TRAVEL, whatFor: "Solder" }, MAKERSPACE)).toBe("fund");
    for (const whatFor of [null, "", "  "]) expect(draftMisfit({ fundId: MAKERSPACE, whatFor }, MAKERSPACE)).toBe("whatFor");
    // A blank What for is named first: the inline field can fix it, another Fund can't be.
    expect(draftMisfit({ fundId: TRAVEL, whatFor: null }, MAKERSPACE)).toBe("whatFor");
  });

  // Tasks 4.9, 4.10: "Sent it?" yes, recall, Reimbursement (claims "Submitting a Claim", "Recall", "Reimbursement completes a
  // Claim"). The package build that names a Claim is task 4.8; here the name is set as that build would.
  describe("SubmitClaim, RecallClaim and MarkReimbursed", () => {
    const named = (slice: Slice, claimId = "c-1", name = "2026/November1"): Slice => ({ ...slice, claims: { ...slice.claims, [claimId]: { ...slice.claims![claimId]!, name } } });
    // Two of Mickey's entries, ₹60.00 and ₹1,180.25, on his Makerspace draft c-1, named 2026/November1.
    const drafted = () => named(run(entries({ paise: 6000 }, { paise: 118025 }), create("b-1", "b-2"), ["c-1"]).slice);
    const submit = (submittedOn = "2026-11-25"): Command => ({ type: "SubmitClaim", claimId: "c-1", submittedOn });
    const submitted = () => run(drafted(), submit()).slice;
    const claimRef = { claimId: "c-1", claimantId: mickey.claimantId, fundId: MAKERSPACE };
    const tags = (add: string, rest: object = {}) => ({
      name: "paperless.setTags",
      data: { claimId: "c-1", addTags: [add], removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"].filter((t) => t !== add), ...rest },
    });

    it("Marking submitted: status submitted with the submitted-on date and the total rounded up; its Bills stay claimed and lock; one retag sets reimb:claimed and the Claim field", () => {
      const { decision, slice } = run(drafted(), submit());
      expect(decision).toEqual({
        ok: true,
        events: [{ type: "ClaimSubmitted", ...claimRef, name: "2026/November1", submittedOn: "2026-11-25", total: rupees(124100) }],
        jobs: [tags("reimb:claimed", { fields: { Claim: "2026/November1" } })],
      });
      expect(slice.claims!["c-1"]).toMatchObject({ status: "submitted", name: "2026/November1" });
      for (const id of ["b-1", "b-2"]) expect(deriveBill(billOf(slice, id))).toBe("claimed");
      expect(reasonOf(slice, "e-1")).toEqual({ code: "in_claim" });
      // Edit blocked after submission: its Expense and Bills are locked, and no Bill joins it.
      expect(run(slice, { type: "CorrectExpense", expenseId: "e-1", payee: "Courage Hardware" }).decision).toEqual({ ok: false, reason: "locked" });
      expect(run(slice, { type: "RemoveBill", billId: "b-1" }).decision).toEqual({ ok: false, reason: "locked" });
      const third = run({ ...slice, links }, { type: "LogNoBillEntry", kind: "service", amount: rupees(4000), paidOn: "2026-11-19", whatFor: "Tape" }, ["e-3", "b-3"]).slice;
      expect(run(third, { type: "AddBill", claimId: "c-1", billId: "b-3" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("Not yet: a Claim never named (its package never built) stays a draft; a submitted one is not submitted again; a bad date or another Claim is refused", () => {
      const unnamed = run(entries({ paise: 6000 }), create("b-1"), ["c-1"]).slice;
      expect(run(unnamed, submit()).decision).toEqual({ ok: false, reason: "invalid_transition" });
      expect(run(submitted(), submit()).decision).toEqual({ ok: false, reason: "invalid_transition" });
      expect(run(drafted(), submit("25/11/2026")).decision).toEqual({ ok: false, reason: "validation", field: "submittedOn" });
      expect(run(drafted(), { type: "SubmitClaim", claimId: "c-9", submittedOn: "2026-11-25" }).decision).toEqual({ ok: false, reason: "not_found" });
    });

    it("Recall: back to draft with its name, Bills can be added or removed, the Expense is editable again; resubmitted, submitted-on is the latest", () => {
      const { decision, slice } = run(submitted(), { type: "RecallClaim", claimId: "c-1" });
      expect(decision).toEqual({ ok: true, events: [{ type: "ClaimRecalled", ...claimRef }], jobs: [tags("reimb:ready")] });
      expect(slice.claims!["c-1"]).toMatchObject({ status: "draft", name: "2026/November1" });
      expect(run(slice, { type: "RemoveBill", billId: "b-1" }).decision).toMatchObject({ ok: true });
      expect(run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(7000) }).decision).toMatchObject({ ok: true }); // Unlocked by recall
      expect(run(slice, submit("2026-12-02")).decision).toMatchObject({ ok: true, events: [{ type: "ClaimSubmitted", name: "2026/November1", submittedOn: "2026-12-02" }] });
    });

    it("Recall refuses a draft and a reimbursed Claim; a draft of its Fund made since joins it, as one draft per Fund (C3)", () => {
      expect(run(drafted(), { type: "RecallClaim", claimId: "c-1" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      const paid = run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" }).slice;
      expect(run(paid, { type: "RecallClaim", claimId: "c-1" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      const more = run({ ...submitted(), links }, { type: "LogNoBillEntry", kind: "service", amount: rupees(4000), paidOn: "2026-11-19", whatFor: "Tape" }, ["e-3", "b-3"]).slice;
      const beside = run(more, create("b-3"), ["c-2"]).slice;
      const { decision, slice } = run(beside, { type: "RecallClaim", claimId: "c-1" });
      // The later draft's Bills join and it goes before the recall makes c-1 the draft (claims_one_draft_per_fund).
      expect(typesOf(decision)).toEqual(["BillAddedToClaim", "DraftClaimRemoved", "ClaimRecalled"]);
      expect(Object.keys(slice.claims!)).toEqual(["c-1"]);
      expect(claimView(slice, "c-1")!.lines.map((l) => l.billId)).toEqual(["b-1", "b-2", "b-3"]);
    });

    it("Marking reimbursed: Bills reimbursed, each Claim line for the Ledger, the amount received stored (default the total), reimb:reimbursed; the Expense settles", () => {
      const { decision, slice } = run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" });
      expect(decision).toEqual({
        ok: true,
        events: [
          { type: "BillReimbursed", billId: "b-1", expenseId: "e-1", claimId: "c-1", amount: rupees(6000) },
          { type: "BillReimbursed", billId: "b-2", expenseId: "e-2", claimId: "c-1", amount: rupees(118025) },
          { type: "ClaimReimbursed", ...claimRef, reimbursedOn: "2026-12-20", received: rupees(124100) },
        ],
        jobs: [tags("reimb:reimbursed")],
      });
      for (const id of ["b-1", "b-2"]) expect(deriveBill(billOf(slice, id))).toBe("reimbursed");
      expect(deriveExpense(slice.expenses["e-1"]!).status).toBe("settled");
      expect(run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20", amount: rupees(124000) }).decision).toMatchObject({
        ok: true,
        events: [{}, {}, { type: "ClaimReimbursed", received: rupees(124000) }],
      });
    });

    it("Draft cannot be reimbursed, nor a reimbursed Claim twice; a bad date or amount is refused", () => {
      expect(run(drafted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      const paid = run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20" }).slice;
      expect(run(paid, { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-21" }).decision).toEqual({ ok: false, reason: "invalid_transition" });
      expect(run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-13-01" }).decision).toEqual({ ok: false, reason: "validation", field: "reimbursedOn" });
      expect(run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20", amount: rupees(0) }).decision).toEqual({ ok: false, reason: "validation", field: "amount" });
      // Received in another currency than the Claim's.
      const dollars = { paise: 124100, currency: "USD" } as unknown as Money;
      expect(run(submitted(), { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-20", amount: dollars }).decision).toEqual({ ok: false, reason: "validation", field: "amount" });
    });

    it("Recall is never refused for a returned Bill (owner S1/S2): the Claim goes back to draft, the returned Bill stays cancelled and comes off it", () => {
      const returned = run(submitted(), { type: "ReturnBill", billId: "b-1" }, ["r-1"]).slice;
      const recalled = run(returned, { type: "RecallClaim", claimId: "c-1" });
      expect(recalled.decision).toMatchObject({
        ok: true,
        events: [{ type: "ClaimRecalled", claimId: "c-1" }, { type: "BillRemovedFromClaim", billId: "b-1", expenseId: "e-1" }],
      });
      // Its expected Refund covers it now: refiled it would be counted twice.
      expect(claimView(recalled.slice, "c-1")!.lines.map((l) => l.amount)).toEqual([rupees(118025)]);
      expect(recalled.slice.claims!["c-1"]!.status).toBe("draft");
      expect(billOf(recalled.slice, "b-1").cancelled).toBe(true);
      // Never on a form: the returned line stays the ₹60.00 sent, never a negative line.
      expect(claimView(returned, "c-1")!.lines.map((l) => l.amount)).toEqual([rupees(6000), rupees(118025)]);
    });
  });

  // Tasks 4.9-4.12 as a property: any sequence of building, submitting, recalling and reimbursing Claims among returns,
  // partial Refunds and closes. SEED_SEQUENCE tries other seeds, as for the Order property above.
  it("for any sequence after submission: the Ledger never counts a Bill twice, a sent Claim keeps its name and lines, and every open entry stays at ₹0.00", () => {
    let state = Number(process.env.SEED_SEQUENCE ?? 0x5eed);
    const next = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
    const pick = <T>(xs: readonly T[]) => xs[next() % xs.length]!;
    const met = new Map<string, number>();
    const meet = (path: string) => met.set(path, (met.get(path) ?? 0) + 1);
    for (let run_ = 0; run_ < 150; run_++) {
      // Ten of Mickey's entries without a bill, in two Funds: each a ready No bill, Open amount ₹0.00.
      let slice = entries(...Array.from({ length: 10 }, (_, i) => ({ paise: 1000 + (next() % 200000), fundId: i % 3 ? MAKERSPACE : TRAVEL })));
      // And three Orders, each with two delivered Bills with their documents and the rest still expected, so a Bill can be
      // reimbursed while its Expense stays open (awaiting goods), and one close meets both (keep one, leave the other).
      for (const k of [1, 2, 3]) {
        const paid = 2000 + (next() % 300000);
        const first = 1 + (next() % (Math.floor(paid / 2) - 1));
        slice = run({ ...slice, links }, { ...logExpense("online", paid), whatFor: "Servo" }, [`e-o${k}`, `b-o${k}`]).slice;
        slice = run(slice, { type: "SplitExpectedBill", billId: `b-o${k}`, amount: rupees(first), fulfilledOn: "2026-11-21" }, [`b-d${k}`]).slice;
        slice = run(slice, { type: "SplitExpectedBill", billId: `b-o${k}`, amount: rupees(1 + (next() % (paid - first - 1))), fulfilledOn: "2026-11-22" }, [`b-e${k}`]).slice;
        billOf(slice, `b-d${k}`).paperlessId = 7;
        billOf(slice, `b-e${k}`).paperlessId = 8;
      }
      const ledger = new Set<string>();
      const sent = new Map<string, string>(); // claimId → its name, lines and total as sent
      const corrected = new Set<string>(); // a corrected Payment or Bill shows as a mismatch, rightly
      let ids = 0;
      for (let step = 0; step < 60; step++) {
        // Now and then a draft's package is built, naming it (task 4.8's part, as the shell will do it).
        for (const c of Object.values(slice.claims ?? {})) if (c.status === "draft" && !c.name && next() % 2 === 0) c.name = `2026/November${++ids}`;
        const before = slice;
        const bills = Object.values(before.expenses).flatMap((e) => e.bills.map((b) => ({ e, b })));
        const billIds = [...bills.map(({ b }) => b.id), "b-unknown"];
        const onSent = bills.filter(({ b }) => b.claim === "submitted" && !b.cancelled).map(({ b }) => b.id);
        const sentOr = () => pick([...onSent, ...onSent, ...billIds]);
        const claimIn = (status: ClaimStatus) => {
          const fits = Object.values(before.claims ?? {}).filter((c) => c.status === status && (status !== "draft" || c.name)).map((c) => c.id);
          return fits.length && next() % 6 ? pick(fits) : pick([...Object.keys(before.claims ?? {}), "c-unknown"]);
        };
        const expenseOf = (billId: string) => bills.find(({ b }) => b.id === billId)?.e;
        // keepLeave: every Bill asked is kept, but one on a submitted Claim is left there, so a later correction of a kept Bill
        // and a recall meet (expense-tracking "Keep it, then a gap reopens").
        const closing = (billId: string, keepLeave = false): Command => {
          const expense = expenseOf(billId) ?? before.expenses["e-1"]!;
          const reason = pick(["written_off", "written_off", "duplicate"] as const);
          // Each Bill a close asks about, as the close sheet reads them (none once the Expense can't be closed).
          const asked = ((read) => (read.ok ? read.bills.map(({ billId: id }) => expense.bills.find((b) => b.id === id)!) : []))(closeChoices(before, expense.id, reason));
          return {
            type: "CloseExpense",
            expenseId: expense.id,
            reason,
            refunds: Object.fromEntries(expense.refunds.filter((r) => deriveRefund(r) === "expected" && r.claimAs !== "full").map((r) => [r.id, pick(["expected", "written_off"] as const)])),
            bills: Object.fromEntries(
              asked
                .map((b) => [b.id, keepLeave ? { choice: b.claim === "submitted" ? "leave" : "keep" } : pick(b.claim === "submitted" ? ([{ choice: "keep" }, { choice: "leave" }, { choice: "leave" }, { choice: "drop" }] as const) : ([{ choice: "keep" }, { choice: "drop" }, { choice: "drop" }] as const))]),
            ),
          };
        };
        const ready = bills.filter(({ b }) => deriveBill(b) === "ready").map(({ b }) => b.id);
        // A Bill a close kept beside one it left on its Claim: corrected, it reopens a gap a recall must not hide.
        const keptBesideLeft = bills.filter(({ e, b }) => !b.cancelled && b.claim !== "submitted" && b.claim !== "reimbursed" && e.bills.some((o) => o.leftOnClaim && !o.cancelled));
        const lowered = ({ e, b }: (typeof bills)[number]): Command => ({ type: "CorrectBill", billId: b.id, amount: rupees(Math.max(1, (claimable(e, b.id).amount?.paise ?? 2) - 1 - (next() % 5000))) });
        // The Claims holding such a left Bill, for its recall.
        const holdingLeft = [...new Set(bills.filter(({ e, b }) => b.leftOnClaim && !b.cancelled && b.claim === "submitted" && !e.closedReason).map(({ b }) => b.claimId!))];
        const command: Command = pick([
          create(...new Set([pick([...ready, ...billIds]), pick([...ready, ...billIds])])),
          create(pick([...ready, ...billIds])),
          ((k) => create(`b-d${k}`, `b-e${k}`))(pick([1, 2, 3])), // both Bills of one Order, so a close meets them together
          { type: "SubmitClaim", claimId: claimIn("draft"), submittedOn: "2026-11-25" },
          { type: "SubmitClaim", claimId: claimIn("draft"), submittedOn: "2026-11-25" },
          { type: "RecallClaim", claimId: holdingLeft.length && next() % 2 ? pick(holdingLeft) : claimIn("submitted") },
          { type: "MarkReimbursed", claimId: claimIn("submitted"), reimbursedOn: "2026-12-20", ...(next() % 3 === 0 && { amount: rupees(1 + (next() % 500000)) }) },
          { type: "MarkReimbursed", claimId: claimIn("submitted"), reimbursedOn: "2026-12-20" },
          { type: "ReturnBill", billId: sentOr() },
          { type: "ExpectRefund", billId: sentOr(), amount: rupees(1 + (next() % 1000)), reason: "partial", claimAs: pick(["net", "full", "full", "full"] as const) },
          closing(sentOr()),
          closing(`b-e${pick([1, 2, 3])}`, true),
          create(`b-e${pick([1, 2, 3])}`), // alone, so its Order's other Bill can be kept ready beside it
          closing(pick(bills.filter(({ b }) => b.claim === "reimbursed").map(({ b }) => b.id).concat(billIds))),
          { type: "RemoveBill", billId: pick(billIds) },
          { type: "CorrectExpense", expenseId: expenseOf(pick(billIds))?.id ?? "e-1", amount: rupees(pick([5000, 900000])) }, // lower or higher
          keptBesideLeft.length && next() % 4 ? lowered(pick(keptBesideLeft)) : { type: "CorrectBill", billId: pick(billIds), amount: rupees(1 + (next() % 100000)) },
        ]);
        const newIds = Array.from({ length: 12 }, (_, i) => `n-${run_}-${step}-${i}`);
        const decision = decide({ ...before, newIds }, command, mickey, now);
        if (!decision.ok) {
          // A Bill on a submitted Claim takes only a return or a partial Refund; nothing edits it.
          if (command.type === "CorrectExpense" && Object.values(before.expenses[command.expenseId]?.bills ?? []).some((b) => b.claim === "submitted" || b.claim === "reimbursed") && !before.expenses[command.expenseId]?.closedReason)
            expect(decision).toEqual({ ok: false, reason: "locked" });
          continue;
        }
        slice = decision.events.reduce(apply, { ...before, newIds });
        meet(command.type);
        for (const event of decision.events) expect(event.type, "only Intake raises a Check (owner C2)").not.toBe("CheckRaised");
        if (command.type === "CorrectExpense") corrected.add(command.expenseId);
        if (command.type === "CorrectBill") corrected.add(expenseOf(command.billId)!.id);
        for (const event of decision.events) {
          const was = bills.find(({ b }) => "billId" in event && b.id === event.billId);
          if (event.type === "BillReimbursed") {
            expect(ledger.has(event.billId), `${event.billId} twice in the Ledger`).toBe(false);
            ledger.add(event.billId);
            meet("ledger line");
            expect(was!.b).toMatchObject({ claim: "submitted", claimId: event.claimId });
            expect(event.amount).toEqual(claimable(was!.e, event.billId).amount);
          }
          if (event.type === "BillCancelled" && command.type === "RecallClaim") meet("recall cancels a left Bill");
          if (event.type === "BillAddedToClaim" && command.type === "RecallClaim") meet("recall merges a draft");
        }
        if (command.type === "CloseExpense") for (const c of Object.values(command.bills ?? {})) meet(`close ${c.choice}`);
        if (command.type === "CloseExpense" && ["keep", "leave"].every((c) => Object.values(command.bills ?? {}).some((b) => b.choice === c))) meet("close keep + leave");
        if (command.type === "SubmitClaim") {
          const view = claimView(slice, command.claimId)!;
          sent.set(command.claimId, JSON.stringify({ name: slice.claims![command.claimId]!.name, lines: view.lines, total: view.total }));
        }
        if (command.type === "RecallClaim") sent.delete(command.claimId);
        // A sent Claim keeps the name, lines and total it was sent with; once reimbursed, every line is in the Ledger once.
        for (const [c, was] of sent) {
          const claim = slice.claims![c]!;
          const view = claimView(slice, c)!;
          expect(JSON.stringify({ name: claim.name, lines: view.lines, total: view.total })).toBe(was);
          if (claim.status === "reimbursed") for (const line of view.lines) expect(ledger.has(line.billId)).toBe(true);
        }
        for (const expense of Object.values(slice.expenses)) {
          // Nothing here moves an entry's Open amount: a return's Refund covers what its Bill did, a partial Refund on a sent
          // Bill is claimed in full, a close keeping a Bill writes the rest off.
          const derivedNow = deriveExpense(expense);
          if (derivedNow.status !== "closed" && !corrected.has(expense.id)) expect(derivedNow.openAmount, `${expense.id} after ${command.type}`).toEqual(rupees(0));
          // A corrected one rightly shows its gap, so it is not at ₹0.00; a recall never hides that gap (expense-tracking
          // "Keep it, then a gap reopens"): a left Bill's write-off is at most what it covered.
          const openBefore = before.expenses[expense.id] && deriveExpense(before.expenses[expense.id]!).openAmount;
          // ponytail: from ₹0.00 or above only; below it (Bills corrected over the Payment) a write-off never takes the Open amount
          // under ₹0.00, so it moves. About half of SEED_SEQUENCE 1..60 reach a gap here, so it has no floor.
          if (command.type === "RecallClaim" && derivedNow.status !== "closed" && openBefore && openBefore.paise >= 0)
            expect(derivedNow.openAmount, `${expense.id} gap after a recall`).toEqual(openBefore);
          if (derivedNow.status === "settled") meet("settled");
          for (const b of expense.bills) if (b.claim && b.claimId) expect(slice.claims![b.claimId]!.status).toBe(b.claim);
        }
      }
    }
    // ponytail: each floor sits under what SEED_SEQUENCE 1..60 and the default seed meet; aim the generator if one needs raising.
    for (const path of [
      "SubmitClaim",
      "RecallClaim",
      "MarkReimbursed",
      "ledger line",
      "ReturnBill",
      "ExpectRefund",
      "close keep",
      "close leave",
      "close drop",
      "settled",
    ])
      expect(met.get(path) ?? 0, path).toBeGreaterThan(path === "ledger line" ? 50 : 2);
    // Rarer: a recall meeting a Bill left on it by a closed Expense, or a draft of its Fund made since.
    for (const path of ["recall cancels a left Bill", "recall merges a draft", "close keep + leave"]) expect(met.get(path) ?? 0, path).toBeGreaterThan(0);
  });

  const reached = new Set<string>(); // accepted command types over every seed below
  const tookOff = new Set<string>(); // the paths that took a Bill on a Draft Claim off its draft, over every seed below
  const emptiedBy = new Set<string>(); // the commands that removed an emptied draft (D3), over every seed below
  const closedWith = new Set<string>(); // the choices accepted closes made for a Bill with a document (D2), over every seed below
  // Invariants (design §1): a Bill never appears on two Claims; the Expense of every Bill on a Draft Claim shares its Claim's Fund and
  // Claimant and has a What for; a Claim's total is Σ its lines rounded up to the rupee. A model of which Bill is on which
  // Claim, and of each line's amount, is kept from the accepted commands alone, never from the events.
  it.each([1, 2, 3, 4, 5, 8, 13, 21, 34, 55, 89, 144, 233])("for any command sequence (seed %i): no Bill on two Claims, Bills on a Draft Claim fit their Claim, total = Σ lines rounded up", (seed) => {
    let state = seed;
    // The high bits: an LCG's low bits cycle with a short period, which would skip some choices for ever.
    const next = () => (state = (state * 1103515245 + 12345) % 2 ** 31) >>> 16;
    const pick = <T>(xs: readonly T[]) => xs[next() % xs.length]!;
    let slice = entries({ paise: 6000 }, { paise: 118025 }, { paise: 25001, fundId: TRAVEL }, { paise: 4099 }, { paise: 99, fundId: TRAVEL });
    // And an Order e-6 with What for, whose Fulfilled ₹1,200.00 Bill b-7 has its document: ready, and it can be detached.
    slice = run({ ...slice, links }, { ...logExpense("online", 300000), whatFor: "Servo" }, ["e-6", "b-6"]).slice;
    slice = run(slice, { type: "SplitExpectedBill", billId: "b-6", amount: rupees(120000), fulfilledOn: "2026-11-21" }, ["b-7"]).slice;
    billOf(slice, "b-7").paperlessId = 7;
    // A line's printed amount, and Σ partial Refunds on it claimed net (O4).
    const printed = new Map(Object.entries({ "b-1": 6000, "b-2": 118025, "b-3": 25001, "b-4": 4099, "b-5": 99, "b-7": 120000 }));
    const net = new Map<string, number>();
    const on = new Map<string, string>(); // billId → claimId
    const live = new Set<string>();
    const gone = new Set<string>(); // returned or closed: cancelled for good
    const blank = (whatFor: string | null | undefined) => !whatFor?.trim();
    let made = 0;
    const seen = reached;
    for (let step = 0; step < 60; step++) {
      const before = slice;
      const expenseOf = (billId: string) => Object.values(before.expenses).find((e) => e.bills.some((b) => b.id === billId));
      const billIds = Object.values(before.expenses).flatMap((e) => e.bills.map((b) => b.id));
      const expenseIds = Object.keys(before.expenses);
      const claimIds = [...live, "c-unknown"];
      // A returned Bill's Refund is still expected: closing answers it (kept expected). Each Bill with a document is kept,
      // moved to any Expense, or not claimed (D2).
      const closing = (expenseId: string): Command => ({
        type: "CloseExpense",
        expenseId,
        reason: "written_off",
        refunds: Object.fromEntries((before.expenses[expenseId]?.refunds ?? []).filter((r) => deriveRefund(r) === "expected").map((r) => [r.id, "expected"])),
        bills: Object.fromEntries(
          (before.expenses[expenseId]?.bills ?? [])
            .filter((b) => !b.cancelled && !!b.fulfilledOn && b.paperlessId !== null)
            .map((b) => [b.id, pick([{ choice: "keep" }, { choice: "drop" }, { choice: "move", toExpenseId: pick(expenseIds) }] as const)]),
        ),
      });
      const command: Command = pick([
        create(...[...new Set([pick(billIds), pick(billIds)])]),
        create(pick(billIds)),
        { type: "AddBill", claimId: pick(claimIds), billId: pick(billIds) },
        { type: "AddBill", claimId: pick(claimIds), billId: pick(billIds) },
        { type: "RemoveBill", billId: pick([...on.keys(), "b-1"]) }, // mostly one that is on a Claim
        { type: "DiscardClaim", claimId: pick(claimIds) },
        { type: "ReturnBill", billId: pick(billIds) },
        closing(pick(expenseIds)),
        { type: "CorrectExpense", expenseId: pick(expenseIds), fundId: pick([MAKERSPACE, TRAVEL]) },
        { type: "CorrectExpense", expenseId: pick(expenseIds), whatFor: pick([null, "", "  ", "Auto to hardware market"]) },
        { type: "MoveBill", billId: pick(billIds), toExpenseId: pick(expenseIds) },
        { type: "DetachBill", billId: pick(billIds) },
        { type: "CorrectBill", billId: pick(billIds), amount: rupees(pick([5000, 7001, 118025])) },
        { type: "ExpectRefund", billId: pick(billIds), amount: rupees(pick([500, 1000])), reason: "partial", claimAs: pick(["net", "full"] as const) },
      ]);
      const claimId = `c-${made + 1}`;
      const newIds = command.type === "CreateClaim" || command.type === "CorrectExpense" || command.type === "MoveBill" || command.type === "CloseExpense" ? [claimId] : command.type === "DetachBill" ? [`e-d${step}`] : [`r-${step}`];
      // One draft per Fund (C3): Bills go on the Fund's live draft, else on a new one.
      const draftOf = (fundId: string) => [...live].find((c) => before.claims![c]!.fundId === fundId) ?? claimId;
      // Into another Fund, a moved Bill goes on that Fund's draft (made if none), as CorrectExpense puts it.
      const moveTo = (billId: string, toExpenseId: string, path: string) => {
        const target = before.expenses[toExpenseId]!;
        const misfit = draftMisfit(target, expenseOf(billId)!.fundId);
        if (!misfit || !on.delete(billId)) return;
        tookOff.add(`${path}:${misfit}`);
        if (misfit === "fund") {
          on.set(billId, draftOf(target.fundId));
          live.add(draftOf(target.fundId));
        }
      };
      const { decision, slice: after } = run(before, command, newIds);
      if (!decision.ok) continue;
      seen.add(command.type);
      slice = after;
      // Moved into an entry, a Bill's document goes onto the entry's No bill (round 4 P1): the Bill it came on is withdrawn
      // (off its draft first), and the No bill prints the document's amount, unless on a draft, where it keeps its own.
      const withdrawn = new Set(decision.events.flatMap((e) => (e.type === "BillWithdrawn" ? [e.billId] : [])));
      for (const e of decision.events) if (e.type === "BillDocumentAttached" && e.amount && !e.differs) printed.set(e.billId, e.amount.paise);
      for (const id of withdrawn) on.delete(id);
      // A cash line moved onto a cash entry lowers the entry's own No bill (owner P6, 22 Dec 2026), or uses it up (off its
      // draft), and moved off gives it back: followed from the Move's events, as the document's amount above.
      if (command.type === "MoveBill" || command.type === "CloseExpense")
        for (const e of decision.events) {
          if ((e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") && printed.has(e.billId)) printed.set(e.billId, e.amount.paise);
          if (e.type === "BillCancelled" && e.reason === "used_up") on.delete(e.billId);
        }
      switch (command.type) {
        case "CreateClaim": {
          const target = draftOf(expenseOf(command.billIds[0]!)!.fundId);
          live.add(target);
          for (const id of command.billIds) on.set(id, target);
          break;
        }
        case "AddBill":
          on.set(command.billId, command.claimId);
          break;
        case "RemoveBill":
        case "DetachBill": // its new Expense has no What for
          on.delete(command.billId);
          break;
        case "ReturnBill":
          on.delete(command.billId);
          gone.add(command.billId);
          break;
        case "CloseExpense": // a kept Bill stays where it is, a moved one moves as MoveBill moves it; the rest come off any draft and are cancelled (O3, D2)
          for (const b of before.expenses[command.expenseId]!.bills) {
            const choice = command.bills?.[b.id];
            if (choice) closedWith.add(choice.choice);
            // A kept Bill is untouched, field for field, whatever else the close moves.
            if (choice?.choice === "keep") {
              expect(JSON.stringify(billOf(slice, b.id))).toBe(JSON.stringify(b));
              continue;
            }
            if (choice?.choice === "move") {
              if (!withdrawn.has(b.id)) moveTo(b.id, choice.toExpenseId, "CloseExpense");
            }
            else (on.delete(b.id), gone.add(b.id));
          }
          break;
        case "DiscardClaim":
          live.delete(command.claimId);
          for (const [b, c] of on) if (c === command.claimId) on.delete(b);
          break;
        case "CorrectExpense": {
          // Another Fund, or no What for: its Bills come off their draft (claims "Expense moved while its Bill is on a draft").
          const expense = before.expenses[command.expenseId]!;
          const after = { fundId: command.fundId ?? expense.fundId, whatFor: command.whatFor !== undefined ? command.whatFor : expense.whatFor };
          const misfit = draftMisfit(after, expense.fundId);
          // Into another Fund, they go on that Fund's draft (made if none).
          const target = draftOf(after.fundId);
          for (const b of misfit ? expense.bills : []) {
            if (!on.delete(b.id)) continue;
            tookOff.add(`CorrectExpense:${misfit}`);
            if (misfit === "fund") {
              on.set(b.id, target);
              live.add(target);
            }
          }
          break;
        }
        case "MoveBill":
          if (!withdrawn.has(command.billId)) moveTo(command.billId, command.toExpenseId, "MoveBill");
          break;
        case "CorrectBill":
          if (command.amount) printed.set(command.billId, command.amount.paise);
          break;
        case "ExpectRefund":
          if (command.claimAs === "net") net.set(command.billId, (net.get(command.billId) ?? 0) + command.amount.paise);
          break;
      }
      if (live.has(claimId)) made++; // the new id went to a new draft
      // D3: a draft whose last Bill left, by any path, is gone in the same command, and says so.
      for (const c of [...live]) {
        if ([...on.values()].includes(c)) continue;
        live.delete(c);
        expect(decision.events, `${command.type} emptied ${c}`).toContainEqual(expect.objectContaining({ type: "DraftClaimRemoved", claimId: c }));
        emptiedBy.add(command.type);
      }
      expect(Object.keys(slice.claims ?? {}).sort()).toEqual([...live].sort());
      // No reachable state has a draft with zero lines, nor two drafts of one Claimant's Fund (C3).
      const drafts = Object.values(slice.claims ?? {}).filter((c) => c.status === "draft");
      for (const c of drafts) expect(claimView(slice, c.id)!.lines.length, `${c.id} after ${command.type}`).toBeGreaterThan(0);
      expect(new Set(drafts.map((c) => `${c.claimantId}/${c.fundId}`)).size).toBe(drafts.length);
      const lines = [...live].flatMap((c) => claimView(slice, c)!.lines.map((l) => [l.billId, c] as const));
      expect(new Set(lines.map(([b]) => b)).size).toBe(lines.length); // no Bill on two Claims
      expect(new Map(lines)).toEqual(on);
      for (const expense of Object.values(slice.expenses)) {
        for (const bill of expense.bills.filter((b) => b.claim === "draft")) {
          const claim = slice.claims![bill.claimId!]!;
          expect({ fundId: expense.fundId, claimantId: expense.claimantId }).toEqual({ fundId: claim.fundId, claimantId: claim.claimantId });
          expect(blank(expense.whatFor), `${bill.id} on ${claim.id} with What for ${JSON.stringify(expense.whatFor)}`).toBe(false);
        }
      }
      for (const c of live) {
        const total = [...on].filter(([, claim]) => claim === c).reduce((t, [b]) => t + printed.get(b)! - (net.get(b) ?? 0), 0);
        expect(claimView(slice, c)!.total).toEqual(rupees(Math.ceil(total / 100) * 100));
      }
      for (const b of gone) expect(billOf(slice, b).cancelled).toBe(true);
    }
  });

  it("the seeds above reach every command, so the invariants are never checked on refusals alone", () => {
    expect([...reached].sort()).toEqual([
      "AddBill",
      "CloseExpense",
      "CorrectBill",
      "CorrectExpense",
      "CreateClaim",
      "DetachBill",
      "DiscardClaim",
      "ExpectRefund",
      "MoveBill",
      "RemoveBill",
      "ReturnBill",
    ]);
    // A Bill on a Draft Claim really came off its draft by a Fund change and by a move, not only on paper.
    expect(tookOff).toContain("CorrectExpense:fund");
    expect(tookOff).toContain("MoveBill:fund");
    // D3 was proved on more than the plain remove (ReturnBill and the rest by their own tests above).
    for (const path of ["RemoveBill", "CloseExpense", "CorrectExpense"]) expect(emptiedBy).toContain(path);
    expect([...closedWith].sort()).toEqual(["drop", "keep", "move"]);
  });
});


// A Payment dated after today in the Claimant's zone is refused (expense-tracking "Expense ownership and fields", decision S3;
// tasks 2.7a/2.7b). 01:00 IST on 1 December is 19:30 UTC on 30 November.
describe("Payment dated in the future", () => {
  const at = new Date("2026-11-30T19:30:00Z");
  const zoned = (timeZone?: string): Slice => ({ ...fresh, links: { ...NO_LINKS, ...(timeZone && { timeZone }) } });
  const log = (paidOn: string) => ({ ...logExpense("shop", 25000), paidOn });
  const noBill = (paidOn: string) => ({ type: "LogNoBillEntry", kind: "service", amount: rupees(6000), paidOn }) as const;
  const future = { ok: false, reason: "validation", field: "paidOn", detail: "future" };

  it("Today in the Claimant's zone: a Payment dated 1 December is accepted at 01:00 IST, still 30 November in UTC", () => {
    expect(decide(zoned("Asia/Kolkata"), log("2026-12-01"), mickey, at).ok).toBe(true);
    expect(decide(zoned("Asia/Kolkata"), noBill("2026-12-01"), mickey, at).ok).toBe(true);
  });

  it("Payment dated in the future: tomorrow in Asia/Kolkata is refused, on log and on an entry without a bill", () => {
    expect(decide(zoned("Asia/Kolkata"), log("2026-12-02"), mickey, at)).toEqual(future);
    expect(decide(zoned("Asia/Kolkata"), noBill("2026-12-02"), mickey, at)).toEqual(future);
  });

  it("the zone decides: the same instant and date are refused for a Claimant in UTC", () => {
    expect(decide(zoned("UTC"), log("2026-12-01"), mickey, at)).toEqual(future);
    expect(decide(zoned("UTC"), log("2026-11-30"), mickey, at).ok).toBe(true);
  });

  it("with no zone given, the Claimant's is Asia/Kolkata (identity-access \"Default zone\")", () => {
    expect(decide(zoned(), log("2026-12-01"), mickey, at).ok).toBe(true);
    expect(decide(zoned(), log("2026-12-02"), mickey, at)).toEqual(future);
  });

  it("on correction: moving the date to tomorrow in the Claimant's zone is refused; to today, accepted", () => {
    const logged = decide(zoned("Asia/Kolkata"), log("2026-11-29"), mickey, at);
    if (!logged.ok) throw new Error("expected Ok");
    const slice = logged.events.reduce(apply, zoned("Asia/Kolkata"));
    const correct = (paidOn: string) => ({ type: "CorrectExpense", expenseId: "e-1", paidOn }) as const;
    expect(decide(slice, correct("2026-12-02"), mickey, at)).toEqual(future);
    expect(decide(slice, correct("2026-12-01"), mickey, at).ok).toBe(true);
  });
});

// PR #64 verify pass: an auto-attach's Undo and Move (bill-matching "Dues says what an auto-attach did").
describe("auto-attach Undo and Move", () => {
  const bill = (b: Partial<BillState> & { id: string }): BillState => ({ kind: null, amount: rupees(0), billNo: null, billDate: null, fulfilledOn: null, paperlessId: null, differs: false, remarks: null, cancelled: false, closedAs: null, fromBillId: null, claim: null, ...b });
  const order = (e: Partial<ExpenseState> & { id: string; bills: BillState[] }): ExpenseState => ({ claimantId: mickey.claimantId, draft: false, closedReason: null, kind: "online", amount: rupees(487000), payee: "Sample Tools", vendor: "Sample Tools", paidOn: "2026-11-19", whatFor: "Solder", fundId: "f-1", purposeId: null, paymentMethodId: null, refunds: [], writtenOff: rupees(0), smallWriteOffs: [], ...e });
  const intake: Actor = { ...mickey, via: "intake" };
  const run = (slice: Slice, command: Command, actor = mickey) => {
    const d = decide(slice, command, actor, now);
    if (!d.ok) throw new Error(JSON.stringify(d));
    return { events: d.events, after: d.events.reduce(apply, slice) };
  };
  const amountOf = (s: Slice, e: string, b: string) => s.expenses[e]!.bills.find((x) => x.id === b)?.amount?.paise;
  // The ₹2,100.00 invoice split off the Order Solder: ₹2,770.00 still expected.
  const split = bill({ id: "b-1", kind: "invoice", amount: rupees(210000), billNo: "SI-1", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 41, autoAttach: { expenseId: "e-1", as: "split", moved: [{ billId: "b-0", paise: -210000 }], unmatched: { kind: "shop", orderRef: null }, notice: true } });
  const solder = order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(277000) }), split] });

  // An invoice of `paise` read for the Order e-1, as Intake logs it.
  // With an order number (orderRef), as a marketplace invoice carries one: it matches the Order whatever its amount.
  const invoiceOn = (slice: Slice, paise: number, paperlessId: number, newIds: string[], orderRef: string | null = null) => {
    const e = slice.expenses["e-1"]!;
    const candidates = [{ id: "e-1", kind: "online", paidOn: "2026-11-19", payment: e.amount, openAmount: coverable(e), payee: "Sample Tools", vendor: "Sample Tools", payeeStandsFor: [], orderRef: e.orderRef ?? null, payback: false, invoiceOnly: false, upiRefs: [], proofReceivedAt: null }] as Slice["candidates"];
    const read = { type: "bill", total: rupees(paise), billDate: "2026-11-19", vendor: "Sample Tools", platform: null, orderRef, expenseId: null };
    return run({ ...slice, newIds, candidates }, { type: "LogDocument", paperlessId, read, billKind: "invoice", billNo: `SI-${paperlessId}` } as Command, intake);
  };
  const candidateOf = (slice: Slice, id: string) => {
    const e = slice.expenses[id]!;
    return { id, kind: "online", paidOn: e.paidOn, payment: e.amount, openAmount: coverable(e), payee: "Sample Tools", vendor: "Sample Tools", payeeStandsFor: [], orderRef: e.orderRef ?? null, payback: false, invoiceOnly: false, upiRefs: [], proofReceivedAt: null } as NonNullable<Slice["candidates"]>[number];
  };
  const invoiceCommand = (paise: number, paperlessId: number, expenseId: string | null) =>
    ({ type: "LogDocument", paperlessId, read: { type: "bill", total: rupees(paise), billDate: "2026-11-19", vendor: "Sample Tools", platform: null, orderRef: null, expenseId }, billKind: "invoice", billNo: `SI-${paperlessId}` }) as Command;
  // Order ₹4,870.00: ₹870.00 expected and ₹1,000.00 arrived with its invoice, so a ₹2,100.00 invoice splits nothing: it is added.
  const invoicedParts = () =>
    ({ expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(87000) }), bill({ id: "w-1", kind: "invoice", amount: rupees(100000), billNo: "SI-40", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 40 })] }) }, newIds: [] }) as Slice;

  // Owner Q6, 14 Dec 2026: filing is never blocked because Bills add up to more than the Payment; the Bill files at its own amount.
  it("Move onto a ₹600.00 entry off a Draft: its Bill now shows ₹1,500.00 over, a Mismatch like any over-covered Expense, and it still files", () => {
    const entry = order({ id: "e-9", kind: "shop", amount: rupees(60000), whatFor: "Auto ride", bills: [bill({ id: "b-9", kind: "no_bill", amount: rupees(60000), fulfilledOn: "2026-11-19", remarks: "No bill (cash)" })] });
    const { events, after } = run({ expenses: { "e-1": solder, "e-9": entry }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(events.find((e) => e.type === "DocumentUnlinked")).toMatchObject({ over: rupees(150000) });
    expect(amountOf(after, "e-9", "b-9")).toBe(210000);
    expect(deriveExpense(after.expenses["e-9"]!).reason).toMatchObject({ code: "mismatch" });
    expect(fileBlock(after, "b-9")).toBeNull();
  });

  // Owner Q9, 14 Dec 2026 (follows Q6): a Reading that pushes a moved-onto Expense over leaves a Mismatch only.
  it("a Move that fits, then a Reading of ₹2,500.00 on its ₹2,100.00 entry: a Mismatch only, filing not blocked", () => {
    const moved = run({ expenses: { "e-1": solder, "e-9": entryOf("e-9", "b-9", 210000) }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    const read = run({ ...moved.after, newIds: [] }, { type: "ReviseExtraction", billId: "b-9", total: rupees(250000) } as Command, intake);
    expect(amountOf(read.after, "e-9", "b-9")).toBe(250000);
    expect(deriveExpense(read.after.expenses["e-9"]!).reason).toMatchObject({ code: "mismatch" });
    expect(fileBlock(read.after, "b-9")).toBeNull();
  });

  it("Move is refused onto an Expense with a blank Payment, or one settled", () => {
    const blank = order({ id: "e-9", kind: "shop", amount: null, whatFor: "Wire", bills: [bill({ id: "b-9", amount: null, fulfilledOn: "2026-11-19" })] });
    expect(decide({ expenses: { "e-1": solder, "e-9": blank }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition" });
    const settled = order({ id: "e-9", kind: "shop", amount: rupees(210000), bills: [bill({ id: "b-9", kind: "invoice", amount: rupees(210000), fulfilledOn: "2026-11-19", paperlessId: 7, claim: "reimbursed", claimId: "c-1" })] });
    expect(deriveExpense(settled).status).toBe("settled");
    expect(decide({ expenses: { "e-1": solder, "e-9": settled }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("an added ₹2,100.00 Bill read as ₹2,150.00 with ₹900.00 uncovered: the ₹50.00 comes off what is uncovered, the expected Bill keeps ₹870.00; Undo moves it nowhere", () => {
    const logged = invoiceOn(invoicedParts(), 210000, 41, ["n-1", "b-1"]);
    expect(logged.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { as: "added" } });
    const revised = run({ ...logged.after, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(215000) } as Command, intake);
    expect(amountOf(revised.after, "e-1", "b-0")).toBe(87000);
    expect(deriveExpense(revised.after.expenses["e-1"]!).openAmount).toEqual(rupees(85000));
    const undone = run({ ...revised.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "b-1" });
    expect(undone.after.expenses["n-2"]!.amount).toEqual(rupees(215000));
    expect(amountOf(undone.after, "e-1", "b-0")).toBe(87000);
  });

  // Owner Q5, 14 Dec 2026: several Bills waiting on one Order. A smaller invoice splits the delivered waiting Bill, as the
  // expected Bill's split does, so one purchase never ends up across two Expenses.
  const waitingParts = (deliveredFirst: boolean) => {
    const expected = bill({ id: "b-0", amount: rupees(87000) });
    const delivered = bill({ id: "w-1", amount: rupees(400000), fulfilledOn: "2026-11-19" });
    return { expenses: { "e-1": order({ id: "e-1", bills: deliveredFirst ? [delivered, expected] : [expected, delivered] }) }, newIds: [] } as Slice;
  };
  for (const deliveredFirst of [false, true])
    it(`several Bills waiting (₹870.00 expected, ₹4,000.00 delivered${deliveredFirst ? ", listed first" : ""}): ₹2,100.00 splits the delivered one; ₹1,900.00 and ₹870.00 then go onto the waiting Bills, all on one Expense`, () => {
      const first = invoiceOn(waitingParts(deliveredFirst), 210000, 41, ["n-1", "b-1"]);
      expect(first.events.slice(0, 2)).toEqual([
        { type: "ExpectedBillReduced", billId: "w-1", expenseId: "e-1", amount: rupees(190000) },
        expect.objectContaining({ type: "BillAdded", billId: "b-1", expenseId: "e-1", amount: rupees(210000), paperlessId: 41 }),
      ]);
      expect(first.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { as: "split", moved: [{ billId: "w-1", paise: -210000 }] } });
      expect(amountOf(first.after, "e-1", "b-0")).toBe(87000);
      const second = invoiceOn({ ...first.after, candidates: undefined }, 190000, 42, ["n-2", "b-2"]);
      expect(second.events[0]).toMatchObject({ type: "BillDocumentAttached", billId: "w-1", expenseId: "e-1", amount: rupees(190000), paperlessId: 42 });
      const third = invoiceOn({ ...second.after, candidates: undefined }, 87000, 43, ["n-3", "b-3"]);
      expect(third.events[0]).toMatchObject({ type: "BillDocumentAttached", billId: "b-0", expenseId: "e-1", amount: rupees(87000), paperlessId: 43 });
      expect(Object.keys(third.after.expenses)).toEqual(["e-1"]);
      expect(deriveExpense(third.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    });

  it("Undo of a split of the delivered waiting Bill gives it back its ₹4,000.00", () => {
    const split = invoiceOn(waitingParts(false), 210000, 41, ["n-1", "b-1"]);
    const undone = run({ ...split.after, candidates: undefined, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "b-1" });
    expect(amountOf(undone.after, "e-1", "w-1")).toBe(400000);
    expect(amountOf(undone.after, "e-1", "b-0")).toBe(87000);
    expect(undone.after.expenses["n-2"]!.amount).toEqual(rupees(210000));
  });

  // A Reading of an invoice that split a delivered waiting Bill moves its difference onto that Bill while it waits.
  for (const [label, parts] of [
    ["₹870.00 expected", () => waitingParts(false)],
    ["₹870.00 delivered too, none expected", () => ({ expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(87000), fulfilledOn: "2026-11-19" }), bill({ id: "w-1", amount: rupees(400000), fulfilledOn: "2026-11-19" })] }) }, newIds: [] }) as Slice],
  ] as const)
    it(`₹4,000.00 delivered and ${label}: ₹2,100.00 splits it, a Reading of ₹2,000.00 gives it back ₹100.00, and the next ₹2,000.00 invoice goes onto it exactly`, () => {
      const first = invoiceOn(parts(), 210000, 41, ["n-1", "b-1"]);
      expect(amountOf(first.after, "e-1", "w-1")).toBe(190000);
      const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(200000) } as Command, intake);
      expect(amountOf(read.after, "e-1", "w-1")).toBe(200000);
      expect(amountOf(read.after, "e-1", "b-0")).toBe(87000);
      expect(deriveExpense(read.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
      expect(read.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { moved: [{ billId: "w-1", paise: -210000 }, { billId: "w-1", paise: 10000 }] } });
      const second = invoiceOn({ ...read.after, candidates: undefined }, 200000, 42, ["n-2", "b-2"]);
      expect(second.events[0]).toMatchObject({ type: "BillDocumentAttached", billId: "w-1", amount: rupees(200000), paperlessId: 42 });
      expect(second.events.some((e) => e.type === "BillAdded")).toBe(false);
      expect(deriveExpense(second.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    });

  // Larger than every waiting Bill, matching none: onto the largest delivered one (whatever the
  // amount), never an extra Bill beside them. What it covers beyond that Bill and the Payment still uncovered comes off the
  // expected Bill (used up when it is all), so the Order no longer waits for goods the invoice covers; Undo restores it.
  const live = (s: Slice) => s.expenses["e-1"]!.bills.filter((b) => !b.cancelled).map((b) => [b.id, b.amount!.paise, b.paperlessId !== null]);
  it("₹4,000.00 delivered and ₹870.00 expected: a ₹4,870.00 invoice goes onto the delivered Bill and uses the expected one up; ready, no Mismatch; Undo restores both", () => {
    const first = invoiceOn(waitingParts(false), 487000, 41, ["n-1", "b-1"]);
    expect(first.events.slice(0, 2)).toEqual([
      { type: "BillCancelled", billId: "b-0", expenseId: "e-1", reason: "used_up" },
      expect.objectContaining({ type: "BillDocumentAttached", billId: "w-1", amount: rupees(487000), paperlessId: 41 }),
    ]);
    expect(first.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { as: "onto", moved: [], usedUp: ["b-0"] } });
    expect(live(first.after)).toEqual([["w-1", 487000, true]]);
    expect(deriveExpense(first.after.expenses["e-1"]!)).toMatchObject({ openAmount: rupees(0), reason: { code: "ready_to_file" } });
    // Nothing about money changes silently: the Notice says what the attach used up, beside what is still expected.
    expect(notices(Object.values(first.after.expenses))).toMatchObject([{ billId: "w-1", amount: rupees(487000), stillExpected: null, changed: [{ billId: "b-0", amount: rupees(87000), change: "used_up" }] }]);
    const undone = run({ ...first.after, candidates: undefined, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "w-1" });
    expect(live(undone.after)).toEqual([["b-0", 87000, false], ["w-1", 400000, false]]);
  });

  it("₹4,000.00 delivered and ₹870.00 expected: ₹4,100.00 then ₹770.00 cover the Order exactly; each Undo gives back what it took", () => {
    const first = invoiceOn(waitingParts(false), 410000, 41, ["n-1", "b-1"]);
    expect(first.events.slice(0, 2)).toEqual([
      { type: "ExpectedBillReduced", billId: "b-0", expenseId: "e-1", amount: rupees(77000) },
      expect.objectContaining({ type: "BillDocumentAttached", billId: "w-1", amount: rupees(410000) }),
    ]);
    expect(first.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { as: "onto", moved: [{ billId: "b-0", paise: -10000 }] } });
    const second = invoiceOn({ ...first.after, candidates: undefined }, 77000, 42, ["n-2", "b-2"]);
    expect(second.events[0]).toMatchObject({ type: "BillDocumentAttached", billId: "b-0", amount: rupees(77000), paperlessId: 42 });
    expect(Object.keys(second.after.expenses)).toEqual(["e-1"]);
    expect(deriveExpense(second.after.expenses["e-1"]!)).toMatchObject({ openAmount: rupees(0), reason: { code: "ready_to_file" } });
    const undoSecond = run({ ...second.after, candidates: undefined, newIds: ["n-3", "n-4"] }, { type: "UndoAttach", billId: "b-0" });
    expect(live(undoSecond.after).filter(([id]) => id === "b-0")).toEqual([["b-0", 77000, false]]);
    const undoFirst = run({ ...undoSecond.after, newIds: ["n-5", "n-6"] }, { type: "UndoAttach", billId: "w-1" });
    expect(live(undoFirst.after).filter(([id]) => id === "b-0" || id === "w-1")).toEqual([["b-0", 87000, false], ["w-1", 400000, false]]);
  });

  it("₹4,100.00 then ₹870.00 with the order number: the second stays on the Order and uses the ₹770.00 still expected up, a ₹100.00 Mismatch only", () => {
    const first = invoiceOn(waitingParts(false), 410000, 41, ["n-1", "b-1"], "OD-7");
    const second = invoiceOn({ ...first.after, candidates: undefined }, 87000, 42, ["n-2", "b-2"], "OD-7");
    expect(Object.keys(second.after.expenses)).toEqual(["e-1"]);
    expect(second.events.slice(0, 2)).toEqual([
      { type: "BillCancelled", billId: "b-0", expenseId: "e-1", reason: "used_up" },
      expect.objectContaining({ type: "BillAdded", billId: "b-2", expenseId: "e-1", amount: rupees(87000) }),
    ]);
    expect(live(second.after)).toEqual([["w-1", 410000, true], ["b-2", 87000, true]]);
    expect(deriveExpense(second.after.expenses["e-1"]!).reason).toEqual({ code: "mismatch", amount: rupees(-10000) });
    expect(fileBlock(second.after, "b-2")).toBeNull();
    // The first attach's ₹100.00 cannot go back onto an expected Bill the second used up: its Undo is refused, never half done.
    expect(decide({ ...second.after, candidates: undefined, newIds: ["n-3", "n-4"] }, { type: "UndoAttach", billId: "w-1" }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition", detail: "expected_changed" });
  });

  // Round 4 P3: every automatic money change is in the Notice, a partial take-off and money given back included.
  it("the Notice lists ₹100.00 less expected for ₹4,100.00 onto the delivered Bill, and nothing once a Reading of ₹4,000.00 gives it back", () => {
    const first = invoiceOn(waitingParts(false), 410000, 41, ["n-1", "b-1"]);
    expect(notices(Object.values(first.after.expenses))).toMatchObject([{ billId: "w-1", changed: [{ billId: "b-0", amount: rupees(10000), change: "less" }] }]);
    const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(400000) } as Command, intake);
    expect(notices(Object.values(read.after.expenses))).toMatchObject([{ billId: "w-1", changed: [] }]);
  });
  it("the Notice of a split lists nothing beyond the split itself, which still expected already says", () => {
    const first = invoiceOn(waitingParts(false), 210000, 41, ["n-1", "b-1"]);
    expect(notices(Object.values(first.after.expenses))).toMatchObject([{ billId: "b-1", stillExpected: rupees(277000), changed: [] }]);
  });
  // Round 4 P3: a blank amount leaves the uncovered part unknown, so a grown Reading takes off all it grew by, as before.
  it("Payment blank, ₹1,000.00 invoiced, ₹870.00 expected: a Reading of ₹1,100.00 takes ₹100.00 off the expected Bill", () => {
    const parts = { expenses: { "e-1": order({ id: "e-1", amount: null, bills: [bill({ id: "b-0", amount: rupees(87000) }), bill({ id: "w-1", kind: "invoice", amount: rupees(100000), billNo: "SI-40", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 40 })] }) }, newIds: [] } as Slice;
    const read = run(parts, { type: "ReviseExtraction", billId: "w-1", total: rupees(110000) } as Command, intake);
    expect(live(read.after)).toEqual([["b-0", 77000, false], ["w-1", 110000, true]]);
  });
  it("₹4,100.00 onto the delivered Bill, then a Reading of ₹4,000.00: the expected Bill is back to ₹870.00; Undo moves nothing more", () => {
    const first = invoiceOn(waitingParts(false), 410000, 41, ["n-1", "b-1"]);
    const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(400000) } as Command, intake);
    expect(amountOf(read.after, "e-1", "b-0")).toBe(87000);
    expect(deriveExpense(read.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    expect(read.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { moved: [{ billId: "b-0", paise: -10000 }, { billId: "b-0", paise: 10000 }] } });
    const undone = run({ ...read.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "w-1" });
    expect(live(undone.after)).toEqual([["b-0", 87000, false], ["w-1", 400000, false]]);
  });

  it("a ₹5,000.00 invoice onto the ₹4,000.00 delivered Bill uses the ₹870.00 expected up; the ₹130.00 beyond is a Mismatch, filing not blocked", () => {
    const parts = waitingParts(false);
    const first = invoiceOn({ ...parts, expenses: { "e-1": { ...parts.expenses["e-1"]!, orderRef: "OD-7" } } }, 500000, 41, ["n-1", "b-1"], "OD-7");
    expect(live(first.after)).toEqual([["w-1", 500000, true]]);
    expect(deriveExpense(first.after.expenses["e-1"]!).reason).toEqual({ code: "mismatch", amount: rupees(-13000) });
    expect(fileBlock(first.after, "w-1")?.reason).not.toBe("bills_exceed_payment");
  });

  // A Reading that grows a split invoice to the whole delivered amount uses the delivered Bill up (cancelled, no
  // Refund); beyond it, the rest comes off the expected Bill. Never a silent refusal; Undo brings each back.
  for (const [paise, expected] of [[400000, 87000], [420000, 67000]] as const)
    it(`₹2,100.00 split off ₹4,000.00 delivered, then a Reading of ₹${(paise / 100).toLocaleString("en-IN")}.00: the delivered Bill is used up, ₹${(expected / 100).toLocaleString("en-IN")}.00 still expected; Undo restores both`, () => {
      const first = invoiceOn(waitingParts(false), 210000, 41, ["n-1", "b-1"]);
      const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(paise) } as Command, intake);
      expect(read.events).toContainEqual({ type: "BillCancelled", billId: "w-1", expenseId: "e-1", reason: "used_up" });
      expect(live(read.after)).toEqual([["b-0", expected, false], ["b-1", paise, true]]);
      expect(read.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { usedUp: ["w-1"] } });
      const undone = run({ ...read.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "b-1" });
      expect(live(undone.after)).toEqual([["b-0", 87000, false], ["w-1", 400000, false]]);
    });

  // A split with no auto-attach record (its Expense ID named, or under a Check) knows its source too (fromBillId).
  const otherOrder = (s: Slice) => ({ ...s, expenses: { ...s.expenses, "e-2": order({ id: "e-2", paidOn: "2026-11-10", bills: [bill({ id: "b-20", amount: rupees(487000) })] }) } }) as Slice;
  for (const [label, log] of [
    ["its Expense ID named", (s: Slice) => run({ ...s, newIds: ["n-1", "b-1"], namedExpense: "e-1", candidates: [candidateOf(s, "e-1")] }, invoiceCommand(210000, 41, "e-1"), intake)],
    ["under a Check", (s: Slice) => run({ ...otherOrder(s), newIds: ["n-1", "b-1"], candidates: [candidateOf(s, "e-1"), candidateOf(otherOrder(s), "e-2")] }, invoiceCommand(210000, 41, null), intake)],
  ] as const)
    it(`a split of the delivered Bill ${label}: a Reading of ₹2,000.00 gives the ₹100.00 back to the delivered Bill, not the expected one`, () => {
      const first = log(waitingParts(false));
      expect(first.events.find((e) => e.type === "AutoAttached")).toBeUndefined();
      expect(first.events).toContainEqual(expect.objectContaining({ type: "BillAdded", billId: "b-1", expenseId: "e-1", fromBillId: "w-1" }));
      const read = run({ ...first.after, candidates: undefined, namedExpense: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(200000) } as Command, intake);
      expect(amountOf(read.after, "e-1", "w-1")).toBe(200000);
      expect(amountOf(read.after, "e-1", "b-0")).toBe(87000);
    });

  // "Claim without a bill" claims only what is genuinely uncovered: never more than the Payment less every other Bill.
  const coveredBy = (paise: number) => ({ expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "w-1", kind: "invoice", amount: rupees(paise), billNo: "SI-40", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 40 }), bill({ id: "b-0", amount: rupees(87000) })] }) }, newIds: [] }) as Slice;
  it("Claim without a bill with ₹4,100.00 already invoiced on a ₹4,870.00 Order: a No bill of ₹770.00, not the ₹870.00 still expected", () => {
    const closed = run({ ...coveredBy(410000), newIds: ["b-4"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
    expect(closed.events[1]).toMatchObject({ type: "BillAdded", billId: "b-4", kind: "no_bill", amount: rupees(77000), fromBillId: "b-0" });
    expect(deriveExpense(closed.after.expenses["e-1"]!)).toMatchObject({ openAmount: rupees(0), reason: { code: "ready_to_file" } });
  });
  it("Claim without a bill with the whole ₹4,870.00 invoiced: nothing is uncovered, so it is refused and not offered; Not claiming is", () => {
    const slice = { ...coveredBy(487000), newIds: ["b-4"] };
    expect(decide(slice, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
    expect(orderPage(slice, "e-1", mickey, now)!.stillExpected!.choices).toEqual(["refund_coming", "not_claiming"]);
  });

  // Money given back after an invoice used the expected Bill up reopens that Bill at what came back, never stranded.
  const usedUp = () => ({ ...invoiceOn(waitingParts(false), 487000, 41, ["n-1", "b-1"]).after, candidates: undefined, newIds: [] }) as Slice;
  it("₹4,870.00 used the ₹870.00 expected up; detached, the Order expects ₹4,870.00 again, nothing stranded", () => {
    const detached = run({ ...usedUp(), newIds: ["e-5"] }, { type: "DetachBill", billId: "w-1" });
    expect(live(detached.after)).toEqual([["b-0", 487000, false]]);
    expect(deriveExpense(detached.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });
  it("₹4,870.00 used the ₹870.00 expected up; moved to another Order, the Order expects ₹4,870.00 again", () => {
    const moved = run(otherOrder(usedUp()), { type: "MoveBill", billId: "w-1", toExpenseId: "e-2" });
    expect(live(moved.after)).toEqual([["b-0", 487000, false]]);
    expect(deriveExpense(moved.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });
  // Round 4 P2-c: a typo in the Payment, corrected back, uses the reopened Bill up again: never refused.
  it("₹4,870.00 used the ₹870.00 expected up; Payment typed as ₹5,870.00 reopens it at ₹1,000.00; back to ₹4,870.00 uses it up again", () => {
    const typo = run(usedUp(), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(587000) } as Command);
    expect(live(typo.after)).toEqual([["b-0", 100000, false], ["w-1", 487000, true]]);
    const back = run({ ...typo.after, newIds: [] }, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(487000) } as Command);
    expect(back.events).toContainEqual({ type: "BillCancelled", billId: "b-0", expenseId: "e-1", reason: "used_up" });
    expect(live(back.after)).toEqual([["w-1", 487000, true]]);
    expect(deriveExpense(back.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });

  // Round 4 P2-b: a close's Move gives money back; the Bill that reopens is not left live on the closed Expense, unasked.
  it("closing an Order whose ₹4,870.00 invoice used the expected up, moving that invoice: the Order closes with no Bill left waiting", () => {
    const closed = run(otherOrder(usedUp()), { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills: { "w-1": { choice: "move", toExpenseId: "e-2" } } });
    expect(closed.after.expenses["e-1"]!.closedReason).toBe("written_off");
    expect(live(closed.after)).toEqual([]);
  });

  // Round 4 P2-a: a Reading reopens a Bill something else used up (a moved Bill); Undo uses it up again, never waits twice.
  it("₹870.00 Bill moved in uses the expected up; a ₹4,000.00 invoice onto the delivered Bill, read as ₹3,950.00, reopens it at ₹50.00; Undo uses it up again", () => {
    const parts = waitingParts(false);
    const wire = order({ id: "e-7", kind: "shop", amount: rupees(87000), paidOn: "2026-11-19", bills: [bill({ id: "m-7", kind: "invoice", amount: rupees(87000), billNo: "M-7", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 70 })] });
    const moved = run({ ...parts, expenses: { ...parts.expenses, "e-7": wire } }, { type: "MoveBill", billId: "m-7", toExpenseId: "e-1" });
    expect(live(moved.after)).toEqual([["w-1", 400000, false], ["m-7", 87000, true]]);
    const first = invoiceOn({ ...moved.after, newIds: [] }, 400000, 41, ["n-1", "b-1"]);
    const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(395000) } as Command, intake);
    expect(live(read.after)).toEqual([["b-0", 5000, false], ["w-1", 395000, true], ["m-7", 87000, true]]);
    const undone = run({ ...read.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "w-1" });
    expect(live(undone.after)).toEqual([["w-1", 400000, false], ["m-7", 87000, true]]);
    expect(deriveExpense(undone.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });
  // Money gaps item 3: a second Reading uses that Bill up again; what the first moved onto it leaves the record with it.
  it("read as ₹3,950.00 (expected waits for ₹50.00), then again as ₹4,000.00 (used up again): Undo is still taken, exactly", () => {
    const parts = waitingParts(false);
    const wire = order({ id: "e-7", kind: "shop", amount: rupees(87000), paidOn: "2026-11-19", bills: [bill({ id: "m-7", kind: "invoice", amount: rupees(87000), billNo: "M-7", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 70 })] });
    const moved = run({ ...parts, expenses: { ...parts.expenses, "e-7": wire } }, { type: "MoveBill", billId: "m-7", toExpenseId: "e-1" });
    const first = invoiceOn({ ...moved.after, newIds: [] }, 400000, 41, ["n-1", "b-1"]);
    const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(395000) } as Command, intake);
    const again = run({ ...read.after, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(400000) } as Command, intake);
    expect(live(again.after)).toEqual([["w-1", 400000, true], ["m-7", 87000, true]]);
    const undone = run({ ...again.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "w-1" });
    expect(live(undone.after)).toEqual([["w-1", 400000, false], ["m-7", 87000, true]]);
    expect(deriveExpense(undone.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });

  // Fix round 1 P2 (owner: never claim the same money twice; side effects shown before confirm): an Invoice used up the ₹870.00
  // claimed without a bill, and another ₹870.00 Invoice since covers it. Undo gives the leftover back only what the Payment
  // then leaves uncovered (nothing), and the Notice says so before Undo is chosen.
  it("Undo gives a leftover No bill back only up to the Payment, and the Notice lists that cut before confirm", () => {
    const closed = run({ ...waitingParts(false), newIds: ["n-1"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
    const onto = invoiceOn({ ...closed.after, newIds: [] }, 400000, 41, ["x-1", "b-1"]);
    const first = run({ ...onto.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(487000) } as Command, intake);
    expect(first.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { as: "onto", usedUp: ["n-1"] } });
    const withRef = { ...first.after, candidates: undefined, expenses: { "e-1": { ...first.after.expenses["e-1"]!, orderRef: "OD-7" } } };
    const second = invoiceOn(withRef, 87000, 42, ["x-2", "b-2"], "OD-7"); // its order number: under a Check, ₹870.00 over
    expect(live(second.after)).toEqual([["w-1", 487000, true], ["b-2", 87000, true]]);
    const said = notices(Object.values(second.after.expenses)).find((n) => n.billId === "w-1");
    expect(said).toMatchObject({ changed: [{ billId: "n-1", amount: rupees(87000), change: "used_up" }], onUndo: [{ billId: "n-1", amount: rupees(87000), change: "used_up" }] });
    const undone = run({ ...second.after, candidates: undefined, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "w-1" });
    expect(undone.events).toEqual(expect.arrayContaining([{ type: "ExpectedBillReopened", billId: "n-1", expenseId: "e-1" }, { type: "BillCancelled", billId: "n-1", expenseId: "e-1", reason: "used_up" }]));
    expect(live(undone.after)).toEqual([["w-1", 400000, false], ["b-2", 87000, true]]);
    expect(deriveExpense(undone.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });
  // Fix round 2 item 5a: a line claimed without a bill that an attach lowers is said as that, never as "less expected".
  it("₹870.00 claimed without a bill on a Draft, a ₹4,000.00 invoice onto the ₹4,000.00 delivered Bill read again as ₹4,400.00: the Notice lists the line ₹400.00 lower as a claimed line, not as expected", () => {
    const closed = run({ ...waitingParts(false), newIds: ["n-1"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
    const draft = { ...closed.after, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: "f-1", status: "draft" as const, name: "2026/December1" } } };
    const filed = run({ ...draft, newIds: [] }, { type: "AddBill", claimId: "c-1", billId: "n-1" } as Command);
    const attached = invoiceOn({ ...filed.after, newIds: [] }, 400000, 41, ["x-1", "b-1"]);
    expect(attached.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { as: "onto" } });
    // Then read again as ₹4,400.00, by Intake: no one sees this command's result.
    const onto = run({ ...attached.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(440000) } as Command, intake);
    expect(onto.events).toContainEqual({ type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(47000) });
    expect(notices(Object.values(onto.after.expenses)).find((n) => n.billId === "w-1")!.changed).toEqual([{ billId: "n-1", amount: rupees(40000), change: "less", billIs: "claimed_without_bill" }]);
  });
  // The form mailed is the form sent (tasks 4.8m; design §6): AttachClaimForm stores the digest of the lines it was built
  // from, and SubmitClaim refuses stale_form once the lines no longer give it.
  describe("stale_form", () => {
    const filed = () => {
      const closed = run({ ...waitingParts(false), newIds: ["n-1"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
      const draft = { ...closed.after, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: "f-1", status: "draft" as const, name: "2026/December1" } } };
      return run({ ...draft, newIds: [] }, { type: "AddBill", claimId: "c-1", billId: "n-1" } as Command).after;
    };
    const attach = (s: Slice) => run({ ...s, newIds: [] }, { type: "AttachClaimForm", claimId: "c-1", linesDigest: linesDigest(s, "c-1")! } as Command).after;
    const submit = (s: Slice) => decide({ ...s, candidates: undefined, newIds: [] }, { type: "SubmitClaim", claimId: "c-1", submittedOn: "2026-11-25" }, mickey, now);
    it("a form attached, then sent with its lines unchanged: accepted", () => {
      expect(submit(attach(filed())).ok).toBe(true);
    });
    it("a line changed after the form was attached (its What for): refused stale_form", () => {
      const changed = run({ ...attach(filed()), newIds: [] }, { type: "CorrectExpense", expenseId: "e-1", whatFor: "Flux" } as Command).after;
      expect(submit(changed)).toEqual({ ok: false, reason: "stale_form" });
    });
    it("the ₹870.00 line claimed without a bill lowered automatically after the form was mailed (an invoice read again as ₹4,400.00): refused stale_form", () => {
      const attached = invoiceOn({ ...attach(filed()), newIds: [] }, 400000, 41, ["x-1", "b-1"]);
      const read = run({ ...attached.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "w-1", total: rupees(440000) } as Command, intake);
      expect(read.events).toContainEqual({ type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(47000) });
      expect(submit(read.after)).toEqual({ ok: false, reason: "stale_form" });
      expect(submit(attach(read.after)).ok).toBe(true); // a new form made from the lines now: sent
    });
    it("a form made from other lines than the Claim's now is never attached: stale_form, nothing stored", () => {
      expect(decide(filed(), { type: "AttachClaimForm", claimId: "c-1", linesDigest: "0".repeat(64) } as Command, mickey, now)).toEqual({ ok: false, reason: "stale_form" });
    });
    it("only on a draft: a sent Claim's form is not attached again", () => {
      const sent = submit(attach(filed()));
      const after = (sent.ok ? sent.events : []).reduce(apply, attach(filed()));
      expect(decide(after, { type: "AttachClaimForm", claimId: "c-1", linesDigest: linesDigest(after, "c-1")! } as Command, mickey, now)).toEqual({ ok: false, reason: "invalid_transition" });
    });
    // Fix round 1 P2: the files the person mailed are the ones sent, not only the form last made.
    const sendMailed = (s: Slice, formDigest: string) =>
      decide({ ...s, candidates: undefined, newIds: [] }, { type: "SubmitClaim", claimId: "c-1", submittedOn: "2026-11-25", formDigest }, mickey, now);
    it("two tabs: A makes and mails form D1, a line changes, B makes D2; A's send with D1 is refused stale_form, B's with D2 goes", () => {
      const a = attach(filed());
      const d1 = linesDigest(a, "c-1")!;
      const changed = run({ ...a, newIds: [] }, { type: "CorrectExpense", expenseId: "e-1", whatFor: "Flux" } as Command).after;
      const b = attach(changed);
      const d2 = linesDigest(b, "c-1")!;
      expect(sendMailed(b, d1)).toEqual({ ok: false, reason: "stale_form" });
      expect(sendMailed(b, d2).ok).toBe(true);
      expect(submit(b).ok).toBe(true); // no fingerprint sent: the stored form alone decides, as before
    });
    it("a fingerprint of the lines now but no form attached for it: refused stale_form", () => {
      const s = filed();
      expect(sendMailed(s, linesDigest(s, "c-1")!)).toEqual({ ok: false, reason: "stale_form" });
    });
    // Fix round 1 P3: the digest covers each bill's file and the Purpose's name the form prints.
    const onLine = (s: Slice, bill: Partial<BillState>, expense: Partial<ExpenseState> = {}): Slice => {
      const e = s.expenses["e-1"]!;
      return { ...s, expenses: { ...s.expenses, "e-1": { ...e, ...expense, bills: e.bills.map((b) => (b.id === "n-1" ? { ...b, ...bill } : b)) } } };
    };
    it("a bill's file chosen anew after the files were made (another document, or a newer file of it): refused stale_form", () => {
      const made = attach(onLine(filed(), { paperlessId: 41, checksum: "a".repeat(64) }));
      expect(submit(onLine(made, { paperlessId: 42 }))).toEqual({ ok: false, reason: "stale_form" });
      expect(submit(onLine(made, { checksum: "b".repeat(64) }))).toEqual({ ok: false, reason: "stale_form" });
    });
    it("the Purpose is hashed by the name the form prints: renamed refuses, another of the same name does not", () => {
      const made = attach(onLine(filed(), {}, { purposeId: "p-1", purposeName: "Robotics" }));
      expect(submit(onLine(made, {}, { purposeName: "Robotics club" }))).toEqual({ ok: false, reason: "stale_form" });
      expect(submit(onLine(made, {}, { purposeId: "p-2", purposeName: "Robotics" })).ok).toBe(true);
    });
  });
  // Fix round 1 P2 (owner: automatic changes shown before confirm and in the result): a Bill moved into an Order cuts its
  // leftover No bill; the preview (decide) and the result list that cut, the line and its new amount.
  it("a ₹500.00 Bill moved into an Order with ₹870.00 claimed without a bill: the preview lists that line lowered to ₹370.00", () => {
    const closed = run({ ...waitingParts(false), newIds: ["n-1"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
    const wire = order({ id: "e-7", kind: "shop", amount: rupees(50000), bills: [bill({ id: "m-7", kind: "invoice", amount: rupees(50000), billNo: "M-7", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 70 })] });
    const preview = decide({ ...closed.after, expenses: { ...closed.after.expenses, "e-7": wire }, newIds: [] }, { type: "MoveBill", billId: "m-7", toExpenseId: "e-1" }, mickey, now);
    expect(preview.ok && preview.events).toContainEqual({ type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(37000) });
  });
  // takeOff, through several leftovers latest first: a Payment corrected down lowers the latest leftover, then the one before.
  it("₹500.00 then ₹300.00 claimed without a bill, Payment corrected down by ₹600.00: the ₹300.00 is used up and the ₹500.00 lowered to ₹200.00", () => {
    const parts = { expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(50000) }), bill({ id: "w-1", kind: "invoice", amount: rupees(437000), billNo: "SI-40", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 40 })] }) }, newIds: [] } as Slice;
    const closed = run({ ...parts, newIds: ["n-1"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
    const raised = run({ ...closed.after, newIds: [] }, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(517000) } as Command);
    const second = run({ ...raised.after, newIds: ["n-2"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" });
    expect(live(second.after)).toEqual([["w-1", 437000, true], ["n-1", 50000, false], ["n-2", 30000, false]]);
    const lowered = run({ ...second.after, newIds: [] }, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(457000) } as Command);
    expect(lowered.events.slice(1)).toEqual([
      { type: "BillCancelled", billId: "n-2", expenseId: "e-1", reason: "used_up" },
      { type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(20000) },
    ]);
  });

  // Fix round 1 P3: a Bill used up again drops only the moves made since a Reading reopened it, never the attach's own.
  it("₹1,000.00 splits a ₹2,000.00 expected Bill, a ₹1,200.00 Bill moved in uses it up; Readings of ₹700.00 then ₹1,000.00 leave Undo as it was: refused, nothing lost", () => {
    const wire = order({ id: "e-7", kind: "shop", amount: rupees(120000), paidOn: "2026-11-19", bills: [bill({ id: "m-7", kind: "invoice", amount: rupees(120000), billNo: "M-7", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 70 })] });
    const parts = { expenses: { "e-1": order({ id: "e-1", amount: rupees(200000), bills: [bill({ id: "b-0", amount: rupees(200000) })] }), "e-7": wire }, newIds: [] } as Slice;
    const split = invoiceOn(parts, 100000, 41, ["n-1", "b-1"]);
    const moved = run({ ...split.after, candidates: undefined, newIds: [] }, { type: "MoveBill", billId: "m-7", toExpenseId: "e-1" });
    const undo = (s: Slice) => decide({ ...s, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "b-1" }, mickey, now);
    const refused = { ok: false, reason: "invalid_transition", detail: "expected_changed" };
    expect(undo(moved.after)).toEqual(refused);
    const less = run({ ...moved.after, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(70000) } as Command, intake);
    expect(amountOf(less.after, "e-1", "b-0")).toBe(10000); // waiting again for what came back past the excess
    const again = run({ ...less.after, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(100000) } as Command, intake);
    expect(live(again.after)).toEqual([["b-1", 100000, true], ["m-7", 120000, true]]);
    expect(again.after.expenses["e-1"]!.bills.find((b) => b.id === "b-1")!.autoAttach).toMatchObject({ moved: [{ billId: "b-0", paise: -100000 }] });
    expect(undo(again.after)).toEqual(refused);
    expect(notices(Object.values(again.after.expenses))).toEqual([]);
  });

  // Round 4 P1: a Bill moved into an entry goes onto its No bill, as MoveAttach and "Add a bill" do: never claimed beside it.
  it("MoveBill of a ₹2,100.00 invoice into a ₹4,870.00 cash entry: the entry's No bill becomes that invoice, ₹2,770.00 open, never ₹6,970.00 claimed", () => {
    const cash = order({ id: "e-8", kind: "shop", amount: rupees(487000), whatFor: "Solder", bills: [bill({ id: "b-8", kind: "no_bill", amount: rupees(487000), fulfilledOn: "2026-11-20", remarks: "No bill (cash)" })] });
    const { events, after } = run({ expenses: { "e-1": solder, "e-8": cash }, newIds: [] }, { type: "MoveBill", billId: "b-1", toExpenseId: "e-8" });
    expect(after.expenses["e-8"]!.bills.filter((b) => !b.cancelled).map((b) => [b.id, b.kind, b.amount!.paise, b.paperlessId, b.remarks])).toEqual([["b-8", "invoice", 210000, 41, "No bill (cash)"]]);
    expect(deriveExpense(after.expenses["e-8"]!).openAmount).toEqual(rupees(270000 + 7000));
    expect(after.expenses["e-1"]!.bills.map((b) => [b.id, b.amount!.paise])).toEqual([["b-0", 487000]]);
    expect(events.find((e) => e.type === "BillMoved")).toBeUndefined();
  });
  // Money gaps item 1, waiting for owner N13 (refuse, or lower the entry's No bill?): behaviour unchanged until decided.
  it.todo("a No bill moved into a cash entry, or a Bill with a document into an entry on a submitted Claim, is never claimed beside the entry's No bill (owner N13)");
  // Money gaps item 5: over the entry's Payment, the Move says how far and marks where it came from, as MoveAttach does.
  it("MoveBill of a ₹2,100.00 invoice into a ₹600.00 cash entry: ₹1,500.00 over, said, and marked moved off the Order; one that fits is not", () => {
    const { events } = run({ expenses: { "e-1": solder, "e-8": entryOf("e-8", "b-8", 60000) }, newIds: [] }, { type: "MoveBill", billId: "b-1", toExpenseId: "e-8" });
    expect(events.find((e) => e.type === "DocumentUnlinked")).toMatchObject({ over: rupees(150000) });
    expect(events.find((e) => e.type === "BillDocumentAttached")).toMatchObject({ billId: "b-8", movedOff: "e-1" });
    const fits = run({ expenses: { "e-1": solder, "e-8": entryOf("e-8", "b-8", 210000) }, newIds: [] }, { type: "MoveBill", billId: "b-1", toExpenseId: "e-8" });
    expect(fits.events.find((e) => e.type === "DocumentUnlinked")).toMatchObject({ over: null });
    expect(fits.events.find((e) => e.type === "BillDocumentAttached")).not.toHaveProperty("movedOff");
  });
  // Its Claim follows as a moved Bill's does (C3): another Fund's draft takes the entry's Bill, past the duplicate guard.
  const onDraft = (fundId: string) => {
    const drafted = { ...split, autoAttach: undefined, claim: "draft" as const, claimId: "c-1" };
    const cash = order({ id: "e-8", kind: "shop", amount: rupees(5000), fundId, whatFor: "Bus", bills: [bill({ id: "b-8", kind: "no_bill", amount: rupees(5000), fulfilledOn: "2026-11-20", remarks: "No bill (cash)" })] });
    return { expenses: { "e-1": { ...solder, bills: [solder.bills[0]!, drafted] }, "e-8": cash }, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: "f-1", status: "draft" } }, newIds: ["c-2"] } as Slice;
  };
  it("MoveBill of an invoice on a draft into another Fund's entry: the entry's Bill goes on that Fund's draft; a duplicate block refuses it", () => {
    expect(decide({ ...onDraft("f-2"), duplicates: { "b-1": ["ledger"] } }, { type: "MoveBill", billId: "b-1", toExpenseId: "e-8" }, mickey, now)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    const { events } = run(onDraft("f-2"), { type: "MoveBill", billId: "b-1", toExpenseId: "e-8" });
    expect(events.slice(-3)).toEqual([
      { type: "ClaimCreated", claimId: "c-2", claimantId: mickey.claimantId, fundId: "f-2" },
      { type: "BillAddedToClaim", billId: "b-8", expenseId: "e-8", claimId: "c-2" },
      { type: "DraftClaimRemoved", claimId: "c-1", claimantId: mickey.claimantId, fundId: "f-1" }, // its last Bill left (D3)
    ]);
  });
  it("a close that moves an invoice into an entry keeps the Move's own write-back: the document is ready on the entry's Bill", () => {
    const cash = order({ id: "e-8", kind: "shop", amount: rupees(210000), bills: [bill({ id: "b-8", kind: "no_bill", amount: rupees(210000), fulfilledOn: "2026-11-20", remarks: "No bill (cash)" })] });
    const d = decide({ expenses: { "e-1": solder, "e-8": cash }, newIds: [] }, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills: { "b-1": { choice: "move", toExpenseId: "e-8" } } }, mickey, now);
    expect(d.ok && d.jobs).toContainEqual({ name: "paperless.setTags", data: { billId: "b-8", paperlessId: 41, addTags: ["reimb:ready"], removeTags: ["inbox"] } });
  });
  it("MoveBill of an invoice on a draft into an entry of the same Fund: the entry's Bill takes its place on that draft", () => {
    const { after } = run(onDraft("f-1"), { type: "MoveBill", billId: "b-1", toExpenseId: "e-8" });
    expect(after.expenses["e-8"]!.bills[0]).toMatchObject({ id: "b-8", claim: "draft", claimId: "c-1", paperlessId: 41 });
    expect(after.claims!["c-1"]).toBeDefined();
  });
  it("₹4,870.00 used the ₹870.00 expected up; a Reading of ₹4,800.00 reopens it at ₹70.00; Undo restores both exactly", () => {
    const read = run(usedUp(), { type: "ReviseExtraction", billId: "w-1", total: rupees(480000) } as Command, intake);
    expect(live(read.after)).toEqual([["b-0", 7000, false], ["w-1", 480000, true]]);
    expect(deriveExpense(read.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    expect(read.events.find((e) => e.type === "AutoAttached")).toMatchObject({ attach: { moved: [{ billId: "b-0", paise: -80000 }] } });
    expect(read.events.find((e) => e.type === "AutoAttached")).not.toHaveProperty("attach.usedUp");
    const undone = run({ ...read.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "w-1" });
    expect(live(undone.after)).toEqual([["b-0", 87000, false], ["w-1", 400000, false]]);
  });
  // A larger Reading takes off waiting Bills only what the Payment no longer leaves uncovered, as an attach does.
  it("₹1,000.00 paid, ₹400.00 invoiced, ₹500.00 expected (₹100.00 uncovered): a Reading of ₹500.00 leaves ₹500.00 expected", () => {
    const parts = { expenses: { "e-1": order({ id: "e-1", amount: rupees(100000), bills: [bill({ id: "b-0", amount: rupees(50000) }), bill({ id: "w-1", kind: "invoice", amount: rupees(40000), billNo: "SI-40", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 40 })] }) }, newIds: [] } as Slice;
    const read = run(parts, { type: "ReviseExtraction", billId: "w-1", total: rupees(50000) } as Command, intake);
    expect(live(read.after)).toEqual([["b-0", 50000, false], ["w-1", 50000, true]]);
    expect(deriveExpense(read.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });

  // Money gaps item 6 (owner: take the higher value): Claim without a bill takes whatever part of an Order's Payment nothing
  // covers, whether or not a Bill is still expected, so these three never leave money unclaimed; never more than that.
  const claimsOf = (s: Slice, id = "e-1") => s.expenses[id]!.bills.filter((b) => !b.cancelled && (b.paperlessId !== null || b.kind === "no_bill")).reduce((t, b) => t + b.amount!.paise, 0);
  const claimUncovered = (s: Slice, newId = "n-9") => run({ ...s, newIds: [newId] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" });
  it("₹4,870.00 invoice onto the expected Bill itself, then moved away: the Order claims its ₹4,870.00 without a bill, once; Undo takes it back", () => {
    const onto = invoiceOn({ expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(487000) })] }), "e-8": entryOf("e-8", "b-8", 487000) }, newIds: [] }, 487000, 41, ["n-1", "b-1"]);
    const moved = run({ ...onto.after, candidates: undefined, newIds: [] }, { type: "MoveBill", billId: "b-0", toExpenseId: "e-8" });
    expect(claimsOf(moved.after)).toBe(0);
    const claimed = claimUncovered(moved.after);
    expect(claimed.events).toEqual([
      // Its own source, so the ₹4,870.00 it is made at is kept as its own amount: lowered later, it comes back up to that.
      { type: "BillAdded", billId: "n-9", expenseId: "e-1", kind: "no_bill", amount: rupees(487000), fulfilledOn: "2026-11-19", description: "Solder", remarks: "No invoice from seller", fromBillId: "n-9", personAmount: rupees(487000) },
    ]);
    expect(claimsOf(claimed.after)).toBe(487000);
    expect(deriveExpense(claimed.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    expect(decide({ ...claimed.after, newIds: ["n-10"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
    const undone = run({ ...claimed.after, newIds: [] }, { type: "UndoCloseOrder", billId: "n-9" });
    expect(claimsOf(undone.after)).toBe(0);
  });
  it("₹2,100.00 invoiced, ₹2,770.00 claimed without a bill, then the invoice moved off: the Order claims the ₹2,100.00 too, ₹4,870.00 in all", () => {
    const closed = run({ expenses: { "e-1": solder, "e-9": order({ id: "e-9", paidOn: "2026-11-10", bills: [bill({ id: "b-9", amount: rupees(487000) })] }) }, newIds: ["n-1"] }, { type: "CloseOrder", billId: "b-0", choice: "claim_without_bill" });
    const moved = run({ ...closed.after, newIds: [] }, { type: "MoveBill", billId: "b-1", toExpenseId: "e-9" });
    expect(claimsOf(moved.after)).toBe(277000);
    const claimed = claimUncovered(moved.after);
    expect(claimsOf(claimed.after)).toBe(487000);
    expect(deriveExpense(claimed.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
  });
  it("one ₹4,870.00 delivered Bill and a ₹4,000.00 invoice onto it: the Order claims the ₹870.00 left without a bill, ₹4,870.00 in all", () => {
    const delivered = { expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "w-1", amount: rupees(487000), fulfilledOn: "2026-11-19" })] }) }, newIds: [] } as Slice;
    const read = invoiceOn(delivered, 400000, 41, ["n-1", "b-1"]);
    expect(claimsOf(read.after)).toBe(400000);
    const claimed = claimUncovered({ ...read.after, candidates: undefined });
    expect(claimed.events).toMatchObject([{ type: "BillAdded", amount: rupees(87000), fromBillId: "n-9" }]);
    expect(claimsOf(claimed.after)).toBe(487000);
    // The higher value, never more: a later ₹870.00 invoice uses the No bill up instead of being claimed beside it.
    const late = invoiceOn({ ...claimed.after, newIds: [] }, 87000, 42, ["n-2", "b-2"]);
    expect(claimsOf(late.after)).toBe(487000);
  });
  // Fix round 1 P3: under ₹10 the question is skipped ("Close the order?", decision 55), by the Order as by its expected Bill.
  it("₹1.00 of the Payment uncovered with nothing expected: Claim without a bill is refused, as under ₹10 by the expected Bill", () => {
    const delivered = { expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "w-1", amount: rupees(487000), fulfilledOn: "2026-11-19" })] }) }, newIds: [] } as Slice;
    const read = invoiceOn(delivered, 486900, 41, ["n-1", "b-1"]);
    expect(deriveExpense(read.after.expenses["e-1"]!).openAmount).toEqual(rupees(100));
    expect(decide({ ...read.after, candidates: undefined, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
    const ten = invoiceOn(delivered, 486000, 41, ["n-1", "b-1"]);
    expect(decide({ ...ten.after, candidates: undefined, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now).ok).toBe(true);
  });
  // Fix round 2 item 1 (owner: never claim the same money twice): a Bill cancelled while on a Draft Claim comes off it first,
  // on every path (cancelBill); here Undo uses up again a line a Reading had reopened and the Claimant then filed.
  it("₹5,000.00 Order, ₹1,000.00 claimed without a bill and used up by invoice X, reopened at ₹500.00 and filed on a Draft: Undo of the first invoice takes it off the Draft, never claimed twice", () => {
    const parts = { expenses: { "e-1": order({ id: "e-1", amount: rupees(500000), bills: [bill({ id: "b-0", amount: rupees(500000) })] }) }, newIds: [] } as Slice;
    const first = invoiceOn(parts, 500000, 41, ["n-0", "b-1"]);
    expect(first.events[0]).toMatchObject({ type: "BillDocumentAttached", billId: "b-0" });
    const read = run({ ...first.after, candidates: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "b-0", total: rupees(400000) } as Command, intake);
    const claimed = run({ ...read.after, newIds: ["n-1"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" });
    const x = run({ ...claimed.after, newIds: ["n-2", "x-1"], namedExpense: "e-1", candidates: [candidateOf(claimed.after, "e-1")] }, invoiceCommand(100000, 42, "e-1"), intake);
    expect(live(x.after)).toEqual([["b-0", 400000, true], ["x-1", 100000, true]]);
    const again = run({ ...x.after, candidates: undefined, namedExpense: undefined, newIds: [] }, { type: "ReviseExtraction", billId: "b-0", total: rupees(350000) } as Command, intake);
    expect(live(again.after)).toEqual([["b-0", 350000, true], ["n-1", 50000, false], ["x-1", 100000, true]]);
    const draft = { ...again.after, claims: { "c-1": { id: "c-1", claimantId: mickey.claimantId, fundId: "f-1", status: "draft" as const, name: "2026/December1" } } };
    const filed = run({ ...draft, newIds: [] }, { type: "AddBill", claimId: "c-1", billId: "n-1" } as Command);
    expect(claimView(filed.after, "c-1")!.total).toEqual(rupees(50000));
    // A second guard: a cancelled line left on a Draft (by any path missed) is never counted.
    const stale = { ...filed.after, expenses: { "e-1": { ...filed.after.expenses["e-1"]!, bills: filed.after.expenses["e-1"]!.bills.map((b) => (b.id === "n-1" ? { ...b, cancelled: true } : b)) } } };
    expect(claimView(stale, "c-1")!.lines).toEqual([]);
    const undone = run({ ...filed.after, newIds: ["n-3", "n-4"] }, { type: "UndoAttach", billId: "b-0" });
    const n1 = undone.after.expenses["e-1"]!.bills.find((b) => b.id === "n-1")!;
    expect(n1).toMatchObject({ cancelled: true, claim: null });
    expect(undone.events).toEqual(expect.arrayContaining([{ type: "BillRemovedFromClaim", billId: "n-1", expenseId: "e-1" }, expect.objectContaining({ type: "DraftClaimRemoved", claimId: "c-1" })]));
  });
  // Fix round 2 item 3: "₹1 left. Close the order?" (decision 55): yes writes it off as Not claiming, listed in the result.
  it("₹1.00 of the Payment uncovered with nothing expected: Close the order (Not claiming) writes it off and the Order settles; ₹10.00 is asked the full question", () => {
    const delivered = { expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "w-1", amount: rupees(487000), fulfilledOn: "2026-11-19" })] }) }, newIds: [] } as Slice;
    const read = invoiceOn(delivered, 486900, 41, ["n-1", "b-1"]);
    const closed = run({ ...read.after, candidates: undefined, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "not_claiming" });
    expect(closed.events).toEqual([{ type: "ExpenseRemainderWrittenOff", expenseId: "e-1", reason: "written_off", amount: rupees(100), small: true }]);
    expect(deriveExpense(closed.after.expenses["e-1"]!).openAmount).toEqual(rupees(0));
    const reimbursed = { ...closed.after, expenses: { "e-1": { ...closed.after.expenses["e-1"]!, bills: closed.after.expenses["e-1"]!.bills.map((b) => ({ ...b, claim: "reimbursed" as const, claimId: "c-1" })) } } };
    expect(deriveExpense(reimbursed.expenses["e-1"]!).status).toBe("settled");
    const ten = invoiceOn(delivered, 486000, 41, ["n-1", "b-1"]);
    expect(decide({ ...ten.after, candidates: undefined, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "not_claiming" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
  });
  it("Claim without a bill on an Order with nothing uncovered, a shop payment, or a blank Payment is refused", () => {
    expect(decide({ expenses: { "e-1": solder }, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
    expect(decide({ expenses: { "e-1": solder }, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "not_claiming" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
    const shop = order({ id: "e-1", kind: "shop", bills: [bill({ id: "w-1", kind: "invoice", amount: rupees(400000), fulfilledOn: "2026-11-19", paperlessId: 41 })] });
    expect(decide({ expenses: { "e-1": shop }, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition" });
    expect(decide({ expenses: { "e-1": { ...solder, amount: null } }, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "validation", field: "choice" });
    expect(decide({ expenses: {}, newIds: ["n-9"] }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, mickey, now)).toEqual({ ok: false, reason: "not_found" });
  });

  // Property, owner money rule (never block; claim the higher of bill and Payment; never claim the same money twice; never
  // lose money silently): whatever the sequence of invoices, Readings, Undos, close-outs, Moves and Detaches, on every
  // Expense the steps touch (Undo and Detach make new ones), what it claims never exceeds the higher of its Payment and its
  // invoices' own total; money given back to the Order while it holds a Bill used up never leaves it uncovered; and once
  // the Claimant claims without a bill (the expected Bill closed out, or any part of the Payment nothing covers) with
  // nothing else waiting, the Order claims exactly that higher value (money gaps item 6). Fix round 1: with its Bills
  // put on Draft Claims and submitted, and the totals over every Expense the steps touch (e-1, e-8, e-9 and those made).
  it("no sequence of attach, Reading, Payment correction, Undo, close-out, Move, Detach, Draft or submit claims more or less than the higher of Payment and invoices once closed out, or strands money given back", () => {
    let seed = 20261214;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)]!;
    const amounts = [77000, 87000, 100000, 190000, 210000, 400000, 410000, 487000, 500000];
    // Each Expense's claim, and the bound the money rule sets it: the higher of its Payment and its invoices.
    const claimOf = (e: ExpenseState) => {
      const live = e.bills.filter((b) => !b.cancelled && b.amount);
      const invoices = live.filter((b) => b.paperlessId !== null).reduce((t, b) => t + b.amount!.paise, 0);
      const claims = live.filter((b) => b.paperlessId !== null || b.kind === "no_bill").reduce((t, b) => t + b.amount!.paise, 0);
      // A No bill on a sent Claim stays as sent: past the bound it is a Mismatch for the owner, never cut (owner money rule).
      const sent = live.filter((b) => b.kind === "no_bill" && (b.claim === "submitted" || b.claim === "reimbursed")).reduce((t, b) => t + b.amount!.paise, 0);
      return { claims, sent, bound: Math.max(e.amount!.paise, invoices), waits: live.some((b) => b.paperlessId === null && b.kind !== "no_bill") };
    };
    const total = (s: Slice) => Object.values(s.expenses).reduce((t, e) => t + claimOf(e).claims, 0);
    let ids = 0;
    const seen = { MoveBill: 0, DetachBill: 0, MoveAttach: 0, UndoAttach: 0, CorrectExpense: 0, AddBill: 0, SubmitClaim: 0, draftLowered: 0, undoOnDraft: 0, reopened: 0, claimedUncovered: 0, closedOut: 0 };
    for (let run_ = 0; run_ < 400; run_++) {
      // The Order e-1, and another ₹4,870.00 Order e-9 still expecting it all, a Move can take an invoice to.
      let slice: Slice = { ...waitingParts(random() < 0.5), candidates: undefined };
      slice = { ...slice, expenses: { ...slice.expenses, "e-9": order({ id: "e-9", paidOn: "2026-11-10", bills: [bill({ id: "b-9", amount: rupees(487000) })] }) } };
      // And a ₹4,870.00 cash entry e-8 a MoveBill can take an invoice into (round 4 P1: never claimed beside its No bill).
      slice = { ...slice, expenses: { ...slice.expenses, "e-8": order({ id: "e-8", kind: "shop", paidOn: "2026-11-10", bills: [bill({ id: "b-8", kind: "no_bill", amount: rupees(487000), fulfilledOn: "2026-11-10", remarks: "No bill (cash)" })] }) } };
      const steps: string[] = [];
      for (let step = 0; step < 12; step++) {
        // One Draft Claim of the Fund at a time, named as its package build names it: a new one once the last is sent or gone.
        const draftId = Object.values(slice.claims ?? {}).find((c) => c.status === "draft")?.id ?? `c-${run_}-${step}`;
        slice = { ...slice, claims: { ...slice.claims, [draftId]: { id: draftId, claimantId: mickey.claimantId, fundId: "f-1", status: "draft", name: `2026/December${step}` } } };
        const e = slice.expenses["e-1"]!;
        const docs = e.bills.filter((b) => !b.cancelled && b.paperlessId !== null);
        // The invoice that went onto the expected Bill itself (b-0) moves too: what it leaves uncovered is claimed without a bill.
        const movable = docs;
        const op = pick(["invoice", "invoice", "reading", "pay", "undo", "close", "close", "reopen", "move", "detach", "moveAttach", "add", "add", "submit", "named"] as const);
        const id = ++ids;
        let command: Command | null = null;
        let actor = mickey;
        if (op === "invoice") {
          const paise = pick(amounts);
          const candidates = [{ ...candidateOf(slice, "e-1"), orderRef: "OD-7" }] as Slice["candidates"];
          command = { ...invoiceCommand(paise, 100 + id, null), read: { type: "bill", total: rupees(paise), billDate: "2026-11-19", vendor: "Sample Tools", platform: null, orderRef: "OD-7", expenseId: null } } as Command;
          slice = { ...slice, candidates };
          actor = intake;
        } else if (op === "named") {
          // An invoice by its Expense ID for a line claimed without a bill, which it uses up (fix round 2 item 1).
          const leftover = e.bills.find((b) => !b.cancelled && b.kind === "no_bill" && b.fromBillId !== null);
          if (leftover) {
            command = invoiceCommand(leftover.amount!.paise, 100 + id, "e-1");
            slice = { ...slice, namedExpense: "e-1", candidates: [candidateOf(slice, "e-1")] };
            actor = intake;
          }
        } else if (op === "reading" && docs.length) {
          // Or ₹500.00 less than it reads, so a Reading gives back part of a leftover it had used up (fix round 2 item 1).
          const doc = pick(docs);
          command = { type: "ReviseExtraction", billId: doc.id, total: rupees(pick([...amounts, Math.max(100, doc.amount!.paise - 50000)])) } as Command;
          actor = intake;
        } else if (op === "undo" && docs.length) command = { type: "UndoAttach", billId: pick(docs).id };
        else if (op === "pay") command = { type: "CorrectExpense", expenseId: "e-1", amount: rupees(pick([...amounts, e.amount!.paise + 7000, Math.max(100, e.amount!.paise - 7000)])) };
        else if (op === "close") {
          const expected = e.bills.find((b) => !b.cancelled && !b.fulfilledOn && !b.claim && b.amount);
          command = expected ? { type: "CloseOrder", billId: expected.id, choice: "claim_without_bill" } : { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" };
        } else if (op === "reopen") {
          const closed = e.bills.find((b) => b.closedAs || (b.fromBillId === b.id && !b.cancelled));
          if (closed) command = { type: "UndoCloseOrder", billId: closed.id };
        } else if (op === "move" && movable.length) command = { type: "MoveBill", billId: pick(movable).id, toExpenseId: pick(["e-9", "e-8"]) };
        else if (op === "detach" && movable.length) command = { type: "DetachBill", billId: pick(movable).id };
        else if (op === "moveAttach" && movable.length) command = { type: "MoveAttach", billId: pick(movable).id, toExpenseId: "e-9" };
        else if (op === "add") {
          const ready = e.bills.filter((b) => !b.cancelled && !b.claim && b.fulfilledOn && (b.paperlessId !== null || b.kind === "no_bill"));
          // Half the time a line claimed without a bill, so Undo meets one on a Draft (fix round 2 item 1).
          const leftovers = ready.filter((b) => b.kind === "no_bill" && b.fromBillId !== null);
          if (ready.length) command = { type: "AddBill", claimId: draftId, billId: pick(leftovers.length && random() < 0.5 ? leftovers : ready).id };
        } else if (op === "submit") command = { type: "SubmitClaim", claimId: draftId, submittedOn: "2026-11-20" };
        if (!command) continue;
        const before = slice.expenses["e-1"]!;
        const totalBefore = total(slice);
        const d = decide({ ...slice, newIds: [`x-${id}`, `y-${id}`] }, command, actor, now);
        steps.push(`${JSON.stringify(command)} ${d.ok ? "ok" : "refused"}`);
        if (d.ok) {
          slice = { ...d.events.reduce(apply, { ...slice, newIds: [] }), candidates: undefined, namedExpense: undefined };
          if (command.type in seen) seen[command.type as keyof typeof seen]++;
          if (command.type === "CloseOrder") seen["expenseId" in command ? "claimedUncovered" : "closedOut"]++;
          if (d.events.some((ev) => (ev.type === "ExpectedBillReduced" || ev.type === "BillCancelled") && before.bills.find((b) => b.id === ev.billId)?.claim === "draft")) seen.draftLowered++;
          if (d.events.some((ev) => ev.type === "ExpectedBillReopened") && command.type !== "UndoCloseOrder" && command.type !== "UndoAttach") seen.reopened++;
          if (command.type === "UndoAttach" && Object.values(slice.claims ?? {}).length && before.bills.some((b) => b.claim === "draft")) seen.undoOnDraft++;
        }
        const fail = (why: string) => {
          throw new Error(`${why}:\n${steps.join("\n")}`);
        };
        // (b) Never above the bound, on any Expense, at any step, a Draft Claim's lines included; only a No bill already sent
        // stays past it (a Mismatch).
        for (const after of Object.values(slice.expenses)) {
          const { claims, sent, bound } = claimOf(after);
          if (claims - sent > bound) fail(`${after.id} claims ₹${claims / 100} on a ₹${after.amount!.paise / 100} Payment, bound ₹${bound / 100}`);
        }
        // (f) A Bill cancelled on any path (an Undo included) never stays on a Draft Claim, where it would be claimed again.
        for (const after of Object.values(slice.expenses))
          for (const b of after.bills) if (b.cancelled && b.claim === "draft") fail(`${b.id} cancelled on a Draft Claim`);
        // (a) Money given back (a Move, a Detach, a smaller Reading) while the Order holds a waiting Bill used up is never
        // stranded: the Order's Open amount does not rise above zero. (A leftover No bill takes back no more than its own.)
        const order = slice.expenses["e-1"]!;
        const openOf = (e: ExpenseState) => deriveExpense(e).openAmount?.paise ?? 0;
        const givesBack = ["MoveBill", "DetachBill", "MoveAttach", "ReviseExtraction", "CorrectExpense"].includes(command.type);
        if (d.ok && givesBack && before.bills.some((b) => b.cancelled && b.usedUp && b.kind !== "no_bill") && openOf(order) > Math.max(0, openOf(before)))
          fail(`e-1 left ₹${openOf(order) / 100} uncovered`);
        // (c) Claimed without a bill, with nothing else waiting, the Order claims exactly the higher of Payment and invoices:
        // never below its Payment, whatever was moved, detached, read or corrected before.
        const { claims, bound, waits } = claimOf(order);
        if (d.ok && command.type === "CloseOrder" && !waits && claims !== bound) fail(`closed out, e-1 claims ₹${claims / 100} of ₹${bound / 100}`);
        // (e) A Payment corrected down covers what it left uncovered first: it never cuts a Bill while some stays uncovered.
        const dropped = command.type === "CorrectExpense" && d.ok && command.amount ? before.amount!.paise - command.amount.paise : 0;
        if (dropped > 0 && openOf(order) > Math.max(0, openOf(before) - dropped)) fail(`a Payment ₹${dropped / 100} lower left e-1 ₹${openOf(order) / 100} uncovered`);
        // (d) A close-out never takes money off another Expense: over all of them, what is claimed only rises, by what e-1 gained.
        if (d.ok && command.type === "CloseOrder" && total(slice) - totalBefore !== claims - claimOf(before).claims) fail(`a close-out moved ₹${(total(slice) - totalBefore) / 100} over all Expenses`);
      }
    }
    // The steps that give money back are reached, so the bound is checked on them and not on refusals alone.
    for (const [step, count] of Object.entries(seen)) expect(count, step).toBeGreaterThan(0);
  });

  // A Same thing's kept Expense blocks filing only while its excess could be a whole moved Bill claimed twice.
  it("a Same thing's kept Expense: blocked while over by a moved Bill's amount; over by ₹50.00 after a Reading, a Mismatch only", () => {
    const doc = (id: string, n: number) => bill({ id, kind: "invoice", amount: rupees(100000), billNo: `W-${n}`, billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: n });
    const shop = (id: string, b: BillState) => order({ id, kind: "shop", amount: rupees(100000), whatFor: "Wire", bills: [b] });
    const kept = run({ expenses: { "e-8": shop("e-8", doc("b-8", 80)), "e-9": shop("e-9", doc("x-9", 90)) }, newIds: [], warned: true }, { type: "KeepWhich", billId: "x-9", otherId: "b-8", keep: "b-8" });
    expect(fileBlock(kept.after, "x-9")).toEqual({ reason: "bills_exceed_payment", amount: rupees(100000) });
    const paid = run({ ...kept.after, newIds: [] }, { type: "CorrectExpense", expenseId: "e-8", amount: rupees(200000) } as Command);
    expect(fileBlock(paid.after, "x-9")).toBeNull();
    const read = run({ ...paid.after, newIds: [] }, { type: "ReviseExtraction", billId: "b-8", total: rupees(105000) } as Command, intake);
    expect(deriveExpense(read.after.expenses["e-8"]!).reason).toEqual({ code: "mismatch", amount: rupees(-5000) });
    expect(fileBlock(read.after, "x-9")).toBeNull();
    expect(fileBlock(read.after, "b-8")).toBeNull();
  });

  it("the Notice is spent once Undo is refused, and does not come back when the refusal ends", () => {
    const closed = run({ expenses: { "e-1": solder }, newIds: [] }, { type: "CloseOrder", billId: "b-0", choice: "not_claiming" });
    expect(notices(Object.values(closed.after.expenses))).toEqual([]);
    const reopened = run({ ...closed.after, newIds: [] }, { type: "UndoCloseOrder", billId: "b-0" });
    expect(notices(Object.values(reopened.after.expenses))).toEqual([]);
  });

  // Round 3 (verify64b 1c, 1d): a Move marks its Bill by its own rule, never Same thing's movedFrom.
  const entryOf = (id: string, billId: string, paise: number) => order({ id, kind: "shop", amount: rupees(paise), whatFor: "Solder", bills: [bill({ id: billId, kind: "no_bill", amount: rupees(paise), fulfilledOn: "2026-11-20", remarks: "No bill (cash)" })] });
  it("a Move with no over onto an entry leaves Same thing free to close that entry as a duplicate", () => {
    const kept = order({ id: "e-8", kind: "shop", amount: rupees(210000), bills: [bill({ id: "b-8", kind: "invoice", amount: rupees(210000), billNo: "X", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 77 })] });
    const moved = run({ expenses: { "e-1": solder, "e-9": entryOf("e-9", "b-9", 210000), "e-8": kept }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(moved.events.find((e) => e.type === "DocumentUnlinked")).toMatchObject({ over: null });
    expect(decide({ ...moved.after, newIds: [], warned: true }, { type: "KeepWhich", billId: "b-9", otherId: "b-8", keep: "b-8" }, mickey, now).ok).toBe(true);
  });

  it("the Move's source later closed by Same thing: its Undo is not refused by the Bill the Move landed", () => {
    const other = order({ id: "e-8", bills: [bill({ id: "b-8", amount: rupees(487000) })] });
    const moved = run({ expenses: { "e-1": solder, "e-9": entryOf("e-9", "b-9", 210000), "e-8": other }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    const kept = run({ ...moved.after, newIds: [], warned: true }, { type: "KeepWhich", billId: "b-0", otherId: "b-8", keep: "b-8" });
    expect(kept.after.expenses["e-1"]!.closedReason).toBe("duplicate");
    expect(decide({ ...kept.after, newIds: [] }, { type: "UndoKeepWhich", expenseId: "e-1" }, mickey, now).ok).toBe(true);
  });

  // Owner Q6: a Move over files; the kept Expense of a Same thing still does not while it over-covers (a duplicate block, kept).
  it("a Move ₹600.00 over files; its Expense closed by Same thing, the kept one is blocked; Undone, it files again", () => {
    // Wire: ₹300.00 delivered and waiting, ₹700.00 invoiced. The ₹600.00 invoice fits no waiting Bill: an extra Bill (n-1).
    const wire = order({ id: "e-9", amount: rupees(100000), whatFor: "Wire", bills: [bill({ id: "w-9", amount: rupees(30000), fulfilledOn: "2026-11-20" }), bill({ id: "x-9", kind: "invoice", amount: rupees(70000), billNo: "W-2", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 90 })] });
    const other = order({ id: "e-8", amount: rupees(100000), whatFor: "Wire", bills: [bill({ id: "b-8", amount: rupees(100000) })] });
    const small = order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(427000) }), { ...split, amount: rupees(60000), autoAttach: { ...split.autoAttach!, moved: [{ billId: "b-0", paise: -60000 }] } }] });
    const moved = run({ expenses: { "e-1": small, "e-9": wire, "e-8": other }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(moved.events.find((e) => e.type === "DocumentUnlinked")).toMatchObject({ over: rupees(60000) });
    expect(fileBlock(moved.after, "n-1")).toBeNull();
    const kept = run({ ...moved.after, newIds: [], warned: true }, { type: "KeepWhich", billId: "x-9", otherId: "b-8", keep: "b-8" });
    expect(kept.after.expenses["e-8"]!.bills.find((b) => b.id === "n-1")).toMatchObject({ movedFrom: "e-9" });
    expect(fileBlock(kept.after, "n-1")).toEqual({ reason: "bills_exceed_payment", amount: rupees(130000) });
    const undone = run({ ...kept.after, newIds: [] }, { type: "UndoKeepWhich", expenseId: "e-9" });
    expect(undone.after.expenses["e-9"]!.bills.find((b) => b.id === "n-1")).toMatchObject({ movedFrom: null });
    expect(fileBlock(undone.after, "n-1")).toBeNull();
  });

  // A Move is marked with the Expense it left (movedOff) only when it landed over the Payment or as an extra Bill.
  it("a Move is marked movedOff when it lands over the Payment, or as an extra Bill; one that fits is not", () => {
    const landedOf = (events: readonly Event[]) => events.findLast((e) => e.type === "BillAdded" || e.type === "BillDocumentAttached");
    const fits = run({ expenses: { "e-1": solder, "e-9": entryOf("e-9", "b-9", 210000) }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(landedOf(fits.events)).not.toHaveProperty("movedOff");
    const over = run({ expenses: { "e-1": solder, "e-9": entryOf("e-9", "b-9", 60000) }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(landedOf(over.events)).toMatchObject({ movedOff: "e-1" });
    // A shop's ₹5,000.00 with ₹700.00 billed: ₹2,100.00 fits no amount it could still cover, so an extra Bill, ₹2,200.00 still open.
    const wire = order({ id: "e-9", kind: "shop", amount: rupees(500000), whatFor: "Wire", bills: [bill({ id: "x-9", kind: "invoice", amount: rupees(70000), billNo: "W-2", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 90 })] });
    const extra = run({ expenses: { "e-1": solder, "e-9": wire }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(landedOf(extra.events)).toMatchObject({ type: "BillAdded", movedOff: "e-1" });
  });

  // Same thing cannot settle a Move's invoice against the leftover of the Order it left; the refusal names the way.
  it("KeepWhich on a moved invoice and the leftover No bill of the Order it left is refused: undo the Order's close-out instead", () => {
    const left = order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(210000), cancelled: true, closedAs: "claim_without_bill" }), bill({ id: "b-4", kind: "no_bill", amount: rupees(210000), fulfilledOn: "2026-11-19", remarks: "No invoice from seller", fromBillId: "b-0" })] });
    const moved = order({ id: "e-9", kind: "shop", amount: rupees(60000), bills: [bill({ id: "b-9", kind: "invoice", amount: rupees(210000), billNo: "SI-1", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 41, movedOff: "e-1" })] });
    const slice = { expenses: { "e-1": left, "e-9": moved }, newIds: [], warned: true } as Slice;
    for (const [billId, otherId] of [["b-4", "b-9"], ["b-9", "b-4"]])
      for (const keep of [billId, otherId]) expect(decide(slice, { type: "KeepWhich", billId, otherId, keep }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition", detail: "undo_close_out" });
    expect(decide(slice, { type: "UndoCloseOrder", billId: "b-0" }, mickey, now).ok).toBe(true);
  });

  // Round 3 (verify64b 3a): never a Move onto an Expense whose Open amount is unknown.
  it("Move is refused onto an Expense with a Bill whose total couldn't be read", () => {
    const wire = order({ id: "e-9", kind: "shop", amount: rupees(100000), whatFor: "Wire", bills: [
      bill({ id: "b-8", kind: "invoice", amount: rupees(100000), billNo: "W-1", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 70 }),
      bill({ id: "b-9", kind: "invoice", amount: null, billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 71 }),
    ] });
    expect(decide({ expenses: { "e-1": solder, "e-9": wire }, newIds: ["n-1"] }, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition" });
  });

  // Round 3 (verify64b 2a, 2b, 2f): Undo gives back exactly what was moved for the attach, or is refused.
  const addedOnParts = () => ({ ...invoiceOn(invoicedParts(), 210000, 41, ["n-1", "b-1"]).after, newIds: [], candidates: undefined }) as Slice;
  it("a Reading that moved nothing (the expected Bill closed out then) gives nothing back on Undo", () => {
    const closed = run(addedOnParts(), { type: "CloseOrder", billId: "b-0", choice: "not_claiming" });
    const read = run({ ...closed.after, newIds: [] }, { type: "ReviseExtraction", billId: "b-1", total: rupees(215000) } as Command, intake);
    const reopened = run({ ...read.after, newIds: [] }, { type: "UndoCloseOrder", billId: "b-0" });
    const undone = run({ ...reopened.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "b-1" });
    expect(amountOf(undone.after, "e-1", "b-0")).toBe(87000);
  });

  it("Undo is refused, saying so, when the expected Bill can no longer give back what a Reading moved onto it", () => {
    const read = run(addedOnParts(), { type: "ReviseExtraction", billId: "b-1", total: rupees(200000) } as Command, intake);
    const corrected = run({ ...read.after, newIds: [] }, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(307000) } as Command);
    expect(amountOf(corrected.after, "e-1", "b-0")).toBe(7000);
    expect(decide({ ...corrected.after, newIds: ["n-2", "n-3"] }, { type: "UndoAttach", billId: "b-1" }, mickey, now)).toEqual({ ok: false, reason: "invalid_transition", detail: "expected_changed" });
  });

  it("an attach record from before the moves were kept: Undo and Move are refused, never thrown", () => {
    const old = { ...split, autoAttach: { expenseId: "e-1", as: "added", unmatched: { kind: "shop", orderRef: null }, notice: true } as never };
    const slice = { expenses: { "e-1": order({ id: "e-1", bills: [bill({ id: "b-0", amount: rupees(277000) }), old] }), "e-9": entryOf("e-9", "b-9", 210000) }, newIds: ["n-2", "n-3"] };
    expect(decide(slice, { type: "UndoAttach", billId: "b-1" }, mickey, now)).toMatchObject({ ok: false, reason: "invalid_transition" });
    expect(decide(slice, { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" }, mickey, now)).toMatchObject({ ok: false, reason: "invalid_transition" });
  });
});

// Owner answers, 15 Dec 2026 (N8, N9, N10, N13, N17). Money rules: never block; claim the higher of bill and payment;
// never the same money twice; every automatic money change listed in the result.
describe("Money answers, 15 Dec 2026", () => {
  const bill = (b: Partial<BillState> & { id: string }): BillState => ({ kind: null, amount: rupees(0), billNo: null, billDate: null, fulfilledOn: null, paperlessId: null, differs: false, remarks: null, cancelled: false, closedAs: null, fromBillId: null, claim: null, ...b });
  const expense = (e: Partial<ExpenseState> & { id: string; bills: BillState[] }): ExpenseState => ({ claimantId: mickey.claimantId, draft: false, closedReason: null, kind: "shop", amount: rupees(0), payee: "Gizmo Parts Bazaar", vendor: null, paidOn: "2026-11-19", whatFor: "Solder", fundId: MAKERSPACE, purposeId: null, paymentMethodId: null, refunds: [], writtenOff: rupees(0), smallWriteOffs: [], ...e });
  const intake: Actor = { ...mickey, via: "intake" };
  const openOf = (slice: Slice, id: string) => deriveExpense(slice.expenses[id]!).openAmount;
  const claimed = (slice: Slice, id: string) => slice.expenses[id]!.bills.filter((b) => !b.cancelled).reduce((t, b) => t + claimable(slice.expenses[id]!, b.id).amount!.paise, 0);
  const onClaim = (slice: Slice, billIds: string[], claimId: string, status: ClaimStatus): Slice => ({
    ...slice,
    expenses: Object.fromEntries(Object.entries(slice.expenses).map(([id, e]) => [id, { ...e, bills: e.bills.map((b) => (billIds.includes(b.id) ? { ...b, claim: status, claimId } : b)) }])),
    claims: { ...slice.claims, [claimId]: { id: claimId, claimantId: mickey.claimantId, fundId: MAKERSPACE, status, name: `2026/December${claimId}` } },
  });
  // An Order e-1 of `paise`: an invoice b-2 of `billed` split off, and what is left claimed without a bill (n-1).
  const leftoverOrder = (paise: number, billed: number) => {
    const split = run(order(paise), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(billed), fulfilledOn: "2026-11-19" }, ["b-2"]).slice;
    const withDoc: Slice = { ...split, expenses: { "e-1": { ...split.expenses["e-1"]!, whatFor: "Solder", bills: split.expenses["e-1"]!.bills.map((b) => (b.id === "b-2" ? { ...b, kind: "invoice", billNo: "SI-2", billDate: "2026-11-19", paperlessId: 2 } : b)) } } };
    return run(withDoc, { type: "CloseOrder", billId: "b-1", choice: "claim_without_bill" }, ["n-1"]).slice;
  };
  // A cash entry e-2 (W1): its own No bill x-1 for the whole Payment.
  const cashEntry = (paise: number) => expense({ id: "e-2", amount: rupees(paise), whatFor: "Auto ride", bills: [bill({ id: "x-1", kind: "no_bill", amount: rupees(paise), fulfilledOn: "2026-11-19", remarks: "No bill (cash)" })] });

  describe("N13 (b): a line claimed without a bill moved onto a cash entry lowers the entry's own No bill by as much", () => {
    // The Order and the entry; the entry's No bill on a Claim c-1 when `status` is given.
    const moved = (entry: ExpenseState, status?: ClaimStatus) => {
      const base = leftoverOrder(500000, 300000);
      const both = { ...base, expenses: { ...base.expenses, "e-2": entry } };
      return run(status ? onClaim(both, ["x-1"], "c-1", status) : both, { type: "MoveBill", billId: "n-1", toExpenseId: "e-2" });
    };

    it("₹2,000.00 moved onto a ₹2,500.00 entry: the entry's No bill is lowered to ₹500.00, listed; the entry claims ₹2,500.00, never ₹4,500.00", () => {
      const { decision, slice } = moved(cashEntry(250000));
      expect(decision.ok && decision.events).toEqual([
        { type: "BillMoved", billId: "n-1", fromExpenseId: "e-1", toExpenseId: "e-2" },
        { type: "ExpectedBillReduced", billId: "x-1", expenseId: "e-2", amount: rupees(50000) },
      ]);
      expect(openOf(slice, "e-2")).toEqual(rupees(0));
      expect(claimed(slice, "e-2")).toBe(250000);
      // The Order lost the line: ₹2,000.00 of it shows open there, never claimed twice.
      expect(openOf(slice, "e-1")).toEqual(rupees(200000));
      expect(claimed(slice, "e-1")).toBe(300000);
    });

    it("the entry's No bill on a Draft Claim: its line is lowered on the draft, listed; the draft totals ₹500.00", () => {
      const { decision, slice } = moved(cashEntry(250000), "draft");
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReduced", billId: "x-1", expenseId: "e-2", amount: rupees(50000) });
      expect(claimView(slice, "c-1")!.total).toEqual(rupees(50000));
    });

    it("₹2,000.00 moved onto a ₹1,500.00 entry: the entry's No bill is used up, listed; ₹500.00 more shows as a Mismatch, never refused", () => {
      const { decision, slice } = moved(cashEntry(150000));
      expect(decision.ok && decision.events).toContainEqual({ type: "BillCancelled", billId: "x-1", expenseId: "e-2", reason: "used_up" });
      expect(openOf(slice, "e-2")).toEqual(rupees(-50000));
      expect(claimed(slice, "e-2")).toBe(200000);
    });

    it("the entry's No bill on a sent Claim stays as sent: the move is not refused, the excess a Mismatch", () => {
      const { decision, slice } = moved(cashEntry(250000), "submitted");
      expect(decision.ok && decision.events.filter((e) => "billId" in e && e.billId === "x-1")).toEqual([]);
      expect(openOf(slice, "e-2")).toEqual(rupees(-200000));
    });
  });

  describe("N17: a later bill higher than the line already sent without a bill claims the difference", () => {
    // ₹1,000.00 Order: ₹700.00 invoice and ₹300.00 claimed without a bill, both on a sent Claim c-1; then the ₹400.00 invoice.
    const sent = () => onClaim(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1", "submitted");
    const arrives = (paise: number) => {
      const before = sent();
      const e = { ...before.expenses["e-1"]!, orderRef: "OD-1" };
      const candidates = [{ id: "e-1", kind: "online", paidOn: e.paidOn, payment: e.amount, openAmount: coverable(e), payee: "Gizmo Parts Bazaar", vendor: null, payeeStandsFor: [], orderRef: "OD-1", payback: false, invoiceOnly: false, upiRefs: [], proofReceivedAt: null }] as Slice["candidates"];
      const read = { type: "bill", total: rupees(paise), billDate: "2026-11-20", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: "OD-1", expenseId: null };
      // Its order number finds the Order (nothing is left to cover there, so it is added beside the others).
      const logged = run({ ...before, expenses: { "e-1": e }, candidates }, { type: "LogDocument", paperlessId: 40, read, billKind: "invoice", billNo: "SI-40" } as Command, ["e-9", "i-1"], intake);
      // No Check naming nothing (bills_could_also_be); said as an automatic attach instead (owner P7, 22 Dec 2026).
      expect(logged.decision.ok && logged.decision.events.map((e) => e.type)).toEqual(["BillAdded", "AutoAttached"]);
      expect(logged.decision.ok && logged.decision.events[0]).toMatchObject({ type: "BillAdded", billId: "i-1", expenseId: "e-1", amount: rupees(paise) });
      return logged;
    };

    it("the ₹400.00 invoice joins the Order and claims ₹100.00, saying it covers the ₹300.00 sent; the ₹300.00 stays as sent", () => {
      const { slice } = arrives(40000);
      expect(claimable(slice.expenses["e-1"]!, "i-1")).toEqual({ amount: rupees(10000), remark: "Bill ₹400.00; ₹300.00 claimed earlier without a bill" });
      expect(claimable(slice.expenses["e-1"]!, "n-1").amount).toEqual(rupees(30000));
      expect(fileBlock(slice, "i-1")).toBeNull();
      // Bills ₹1,100.00 against a ₹1,000.00 Payment: the higher is claimed, once; ₹100.00 shows as a Mismatch.
      expect(claimed(slice, "e-1")).toBe(110000);
      expect(openOf(slice, "e-1")).toEqual(rupees(-10000));
    });

    it("the ₹100.00 goes on a new Claim and is sent", () => {
      const { slice } = arrives(40000);
      const created = run(slice, { type: "CreateClaim", billIds: ["i-1"] }, ["c-2"]);
      expect(created.decision.ok).toBe(true);
      const named: Slice = { ...created.slice, claims: { ...created.slice.claims, "c-2": { ...created.slice.claims!["c-2"]!, name: "2026/December2" } } };
      expect(claimView(named, "c-2")!.total).toEqual(rupees(10000));
      const sentBoth = run(named, { type: "SubmitClaim", claimId: "c-2", submittedOn: "2026-11-22" });
      expect(sentBoth.decision.ok).toBe(true);
      // The first Claim recalled, the ₹300.00 back on a draft: the ₹400.00 invoice still claims ₹100.00, never ₹400.00.
      const recalled = run(sentBoth.slice, { type: "RecallClaim", claimId: "c-1" });
      expect(recalled.decision.ok).toBe(true);
      expect(claimView(recalled.slice, "c-2")!.total).toEqual(rupees(10000));
      expect(claimView(recalled.slice, "c-1")!.total).toEqual(rupees(100000));
    });

    it("an invoice no higher than the ₹300.00 sent claims nothing more: it stays stopped as before (over_payment)", () => {
      const { slice } = arrives(30000);
      expect(fileBlock(slice, "i-1")).toEqual({ reason: "over_payment", expenseId: "e-1", billIds: ["i-1"] });
    });

    it("the ₹700.00 invoice still unclaimed when the ₹300.00 was sent alone claims its own ₹700.00", () => {
      const alone = onClaim(leftoverOrder(100000, 70000), ["n-1"], "c-1", "submitted");
      expect(claimable(alone.expenses["e-1"]!, "b-2")).toEqual({ amount: rupees(70000), remark: null });
      expect(fileBlock(alone, "b-2")).toBeNull();
    });
  });

  it("N9: a delivered Bill another bill covered reads \"covered by another bill\" on the Order page, never \"cancelled\"", () => {
    const slice: Slice = {
      newIds: [],
      expenses: {
        "e-1": expense({
          id: "e-1",
          kind: "online",
          amount: rupees(487000),
          bills: [
            bill({ id: "d-1", amount: rupees(400000), fulfilledOn: "2026-11-19", cancelled: true, usedUp: true }),
            bill({ id: "i-1", kind: "invoice", amount: rupees(487000), billNo: "SI-1", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 1 }),
            bill({ id: "r-1", kind: "invoice", amount: rupees(10000), billNo: "SI-2", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 2, cancelled: true }),
          ],
        }),
      },
    };
    expect(orderPage(slice, "e-1", mickey, now)!.bills.map((b) => [b.id, b.status])).toEqual([
      ["d-1", "covered_by_another_bill"],
      ["i-1", "ready"],
      ["r-1", "cancelled"],
    ]);
  });

  // N8: a bill with no order number is its own invoice-only Expense; a person joins it to the Order by hand with MoveBill.
  it("N8: a ₹870.00 invoice with no order number, moved by hand onto the ₹4,870.00 Order after its ₹4,100.00 invoice: the ₹770.00 expected is used up, ₹100.00 Mismatch, nothing claimed twice", () => {
    const split = run(order(487000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(410000), fulfilledOn: "2026-11-19" }, ["b-2"]).slice;
    const read = { type: "bill", total: rupees(87000), billDate: "2026-11-19", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: null, expenseId: null };
    const logged = run({ ...split, candidates: [] }, { type: "LogDocument", paperlessId: 87, read, billKind: "invoice", billNo: "SI-87" } as Command, ["e-2", "i-1"], intake);
    expect(logged.decision.ok && logged.decision.events.map((e) => e.type)).toEqual(["ExpenseLogged", "BillAdded"]);
    const { decision, slice } = run(logged.slice, { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" });
    expect(decision.ok && decision.events).toEqual([
      { type: "BillMoved", billId: "i-1", fromExpenseId: "e-2", toExpenseId: "e-1" },
      { type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "used_up" },
      // The Expense Intake made from the invoice goes with it (round 2), so its ₹870.00 is never claimed again without a bill.
      { type: "ExpenseDeleted", expenseId: "e-2", billMovedTo: "e-1", byMoveOf: "i-1" },
    ]);
    expect(openOf(slice, "e-1")).toEqual(rupees(-10000));
    expect(claimed(slice, "e-1")).toBe(497000); // ₹4,100.00 + ₹870.00, each once
  });

  // Fix round 2 (PR #83 review): the same ₹ figures, each path that could change them after the line went out.
  describe("round 2: lines already sent stay as sent", () => {
    // Files `billIds` on a new Claim `claimId`, named, and sends it: the real SubmitClaim, so what it snapshots is kept.
    const send = (slice: Slice, billIds: string[], claimId: string) => {
      const created = run(slice, { type: "CreateClaim", billIds }, [claimId]);
      if (!created.decision.ok) throw new Error(`CreateClaim refused: ${JSON.stringify(created.decision)}`);
      const named: Slice = { ...created.slice, claims: { ...created.slice.claims, [claimId]: { ...created.slice.claims![claimId]!, name: `2026/December${claimId}` } } };
      return run(named, { type: "SubmitClaim", claimId, submittedOn: "2026-11-22" });
    };
    // A bill of `paise` for Order e-1 arriving by its order number (LogDocument), as `id`.
    const arrive = (before: Slice, paise: number, id: string) => {
      const e = { ...before.expenses["e-1"]!, orderRef: "OD-1" };
      const candidates = [{ id: "e-1", kind: "online", paidOn: e.paidOn, payment: e.amount, openAmount: coverable(e), payee: "Gizmo Parts Bazaar", vendor: null, payeeStandsFor: [], orderRef: "OD-1", payback: false, invoiceOnly: false, upiRefs: [], proofReceivedAt: null }] as Slice["candidates"];
      const read = { type: "bill", total: rupees(paise), billDate: "2026-11-20", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: "OD-1", expenseId: null };
      const logged = run({ ...before, expenses: { ...before.expenses, "e-1": e }, candidates }, { type: "LogDocument", paperlessId: paise, read, billKind: "invoice", billNo: `SI-${paise}` } as Command, ["e-9", id], intake);
      if (!logged.decision.ok) throw new Error(`LogDocument refused: ${JSON.stringify(logged.decision)}`);
      return logged.slice;
    };
    // ₹1,000.00 Order: ₹700.00 invoice b-2 and ₹300.00 without a bill n-1 sent on c-1; the ₹400.00 invoice i-1 claiming ₹100.00 sent on c-2.
    const bothSent = () => {
      const first = send(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1").slice;
      const second = send(arrive(first, 40000, "i-1"), ["i-1"], "c-2");
      expect(second.decision.ok && second.decision.events).toContainEqual({ type: "CoverSent", billId: "i-1", expenseId: "e-1", amount: rupees(30000) });
      return second.slice;
    };

    it("N17: the ₹700.00 invoice returned while both Claims are sent: the ₹400.00 invoice's line stays ₹100.00, as sent", () => {
      const { decision, slice } = run(bothSent(), { type: "ReturnBill", billId: "b-2" }, ["r-1"]);
      expect(decision.ok).toBe(true);
      expect(claimView(slice, "c-2")!.total).toEqual(rupees(10000));
      expect(claimable(slice.expenses["e-1"]!, "i-1").amount).toEqual(rupees(10000));
    });

    it("N17: the first Claim recalled and its ₹700.00 invoice corrected to ₹750.00: the ₹300.00 draft line stays (it stands for the ₹300.00 the sent ₹100.00 left out), ₹150.00 Mismatch, nothing lost", () => {
      const recalled = run(bothSent(), { type: "RecallClaim", claimId: "c-1" }).slice;
      const { decision, slice } = run(recalled, { type: "CorrectBill", billId: "b-2", amount: rupees(75000) });
      expect(decision.ok && decision.events.filter((e) => "billId" in e && e.billId === "n-1")).toEqual([]);
      expect(claimView(slice, "c-2")!.total).toEqual(rupees(10000));
      expect(claimView(slice, "c-1")!.total).toEqual(rupees(105000));
      // ₹750.00 + ₹400.00 in bills against ₹1,000.00 paid: the higher, ₹1,150.00, claimed once in all.
      expect(claimed(slice, "e-1")).toBe(115000);
      expect(openOf(slice, "e-1")).toEqual(rupees(-15000));
    });

    it("N17: a line on a Draft Claim that moves because what the sent line covers moved is listed (₹100.00 to ₹200.00)", () => {
      const first = send(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1").slice;
      const drafted = run(arrive(first, 40000, "i-1"), { type: "CreateClaim", billIds: ["i-1"] }, ["c-2"]).slice;
      const recalled = run(drafted, { type: "RecallClaim", claimId: "c-1" }).slice;
      const { decision, slice } = run(recalled, { type: "CorrectBill", billId: "b-2", amount: rupees(50000) });
      // The recall joins the ₹400.00 invoice's draft into the first Claim (one draft per Fund, C3).
      expect(decision.ok && decision.events).toContainEqual({ type: "DraftLineChanged", billId: "i-1", expenseId: "e-1", claimId: "c-1", from: rupees(10000), to: rupees(20000) });
      expect(claimed(slice, "e-1")).toBe(100000);
    });

    it("N17: a ₹50.00 bill, then the ₹400.00 bill: the ₹300.00 sent covers both in turn; the ₹50.00 claims ₹0.00 (stopped), the ₹400.00 claims ₹150.00", () => {
      const first = send(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1").slice;
      const slice = arrive(arrive(first, 5000, "j-1"), 40000, "k-1");
      const e = slice.expenses["e-1"]!;
      expect(claimable(e, "j-1")).toEqual({ amount: rupees(0), remark: "Bill ₹50.00; ₹50.00 claimed earlier without a bill" });
      expect(claimable(e, "k-1")).toEqual({ amount: rupees(15000), remark: "Bill ₹400.00; ₹250.00 claimed earlier without a bill" });
      expect(fileBlock(slice, "j-1")).toEqual({ reason: "over_payment", expenseId: "e-1", billIds: ["j-1"] });
      expect(fileBlock(slice, "k-1")).toBeNull();
      // ₹700.00 + ₹50.00 + ₹400.00 in bills: ₹1,150.00 claimed in all once the ₹150.00 is sent.
      const sent = send(slice, ["k-1"], "c-2");
      expect(sent.decision.ok).toBe(true);
      expect(claimView(sent.slice, "c-2")!.total).toEqual(rupees(15000));
      expect(claimed(sent.slice, "e-1")).toBe(115000);
    });

    it("N13: the ₹2,000.00 line moved onto the ₹2,500.00 cash entry and back: the entry's own line is ₹2,500.00 again, listed, and it is a cash entry again", () => {
      const base = leftoverOrder(500000, 300000);
      const into = run({ ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000) } }, { type: "MoveBill", billId: "n-1", toExpenseId: "e-2" }).slice;
      const { decision, slice } = run(into, { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) });
      expect(openOf(slice, "e-2")).toEqual(rupees(0));
      expect(claimed(slice, "e-2")).toBe(250000);
      expect(claimed(slice, "e-1")).toBe(500000);
      // A cash entry's own line follows its Payment.
      const corrected = run(slice, { type: "CorrectExpense", expenseId: "e-2", amount: rupees(260000) });
      expect(corrected.decision.ok && corrected.decision.events).toContainEqual(expect.objectContaining({ type: "BillCorrected", billId: "x-1" }));
    });

    it("N13: moved onto a ₹1,500.00 entry (its line used up) and back: the line is ₹1,500.00 again; it read as claimed on the moved line meanwhile, never covered by another bill", () => {
      const base = leftoverOrder(500000, 300000);
      const into = run({ ...base, expenses: { ...base.expenses, "e-2": cashEntry(150000) } }, { type: "MoveBill", billId: "n-1", toExpenseId: "e-2" }).slice;
      expect(shownBill(into.expenses["e-2"]!.bills.find((b) => b.id === "x-1")!)).toBe("claimed_on_moved_line");
      const { decision, slice } = run(into, { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReopened", billId: "x-1", expenseId: "e-2" });
      expect(openOf(slice, "e-2")).toEqual(rupees(0));
      expect(claimed(slice, "e-2")).toBe(150000);
    });

    describe("N8: the ₹870.00 invoice moved by hand onto its Order", () => {
      const logged = (source: "manual" | "document") => {
        const split = run(order(487000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(410000), fulfilledOn: "2026-11-19" }, ["b-2"]).slice;
        const read = { type: "bill", total: rupees(87000), billDate: "2026-11-19", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: null, expenseId: null };
        const slice = run({ ...split, candidates: [] }, { type: "LogDocument", paperlessId: 87, read, billKind: "invoice", billNo: "SI-87" } as Command, ["e-2", "i-1"], intake).slice;
        expect(slice.expenses["e-2"]!.source).toBe("document");
        // A Payment the person entered: no source recorded.
        return source === "document" ? slice : { ...slice, expenses: { ...slice.expenses, "e-2": { ...slice.expenses["e-2"]!, source: undefined } } };
      };
      it("the Expense Intake made from that invoice is removed with the Move, listed: nothing left to claim ₹870.00 twice", () => {
        const { decision, slice } = run(logged("document"), { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" });
        expect(decision.ok && decision.events).toContainEqual({ type: "ExpenseDeleted", expenseId: "e-2", billMovedTo: "e-1", byMoveOf: "i-1" });
        expect(slice.expenses["e-2"]!.deleted).toBe(true);
        expect(claimed(slice, "e-1")).toBe(497000);
      });
      it("a Payment the person recorded stays, nothing refused, and the Move lists ₹870.00 paid with no bill left on it", () => {
        const { decision, slice } = run(logged("manual"), { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" });
        expect(decision.ok && decision.events).toContainEqual({ type: "PaymentLeftWithoutBill", expenseId: "e-2", amount: rupees(87000) });
        expect(slice.expenses["e-2"]!.deleted).toBeFalsy();
      });
    });

    describe("N10: the Payment corrected while a line is sent", () => {
      const correctPay = (paise: number) => ({ type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) }) as Command;
      it("₹3,000.00 sent, ₹2,000.00 without a bill on a draft, ₹5,000.00 corrected to ₹4,000.00: allowed; the draft line goes to ₹1,000.00, listed; the sent line stays", () => {
        const slice = onClaim(onClaim(leftoverOrder(500000, 300000), ["b-2"], "c-1", "submitted"), ["n-1"], "c-2", "draft");
        const { decision, slice: after } = run(slice, correctPay(400000));
        expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(100000) });
        expect(claimView(after, "c-1")!.total).toEqual(rupees(300000));
        expect(claimView(after, "c-2")!.total).toEqual(rupees(100000));
      });
      it("₹2,000.00 without a bill sent, ₹3,000.00 on a draft, corrected to ₹4,000.00: allowed, the sent line stays, ₹1,000.00 shows as a difference, and the draft never files past what was paid", () => {
        const slice = onClaim(onClaim(leftoverOrder(500000, 300000), ["n-1"], "c-1", "submitted"), ["b-2"], "c-2", "draft");
        const { decision, slice: after } = run(slice, correctPay(400000));
        expect(decision.ok).toBe(true);
        expect(claimView(after, "c-1")!.total).toEqual(rupees(200000));
        expect(openOf(after, "e-1")).toEqual(rupees(-100000));
        expect(run(after, { type: "SubmitClaim", claimId: "c-2", submittedOn: "2026-11-22" }).decision).toMatchObject({ ok: false, detail: "over_payment" });
      });
      it("a sent cash entry: its line stays as sent, the ₹500.00 a difference; anything but the amount stays locked", () => {
        const slice = onClaim({ newIds: [], expenses: { "e-2": cashEntry(250000) } }, ["x-1"], "c-1", "submitted");
        const { decision, slice: after } = run(slice, { type: "CorrectExpense", expenseId: "e-2", amount: rupees(200000) } as Command);
        expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["ExpenseCorrected"]);
        expect(openOf(after, "e-2")).toEqual(rupees(-50000));
        expect(run(slice, { type: "CorrectExpense", expenseId: "e-2", whatFor: "Bus" } as Command).decision).toEqual({ ok: false, reason: "locked" });
      });
    });

    // Fix round 3 (PR #83 review): what sent bills were sent less comes off first; moves and undos give back exactly.
    describe("round 3", () => {
      // ₹1,000.00 Order: ₹700.00 + ₹300.00 without a bill sent on c-1; a ₹50.00 bill j-1 (unsent); the ₹400.00 bill k-1 sent on c-2 less ₹250.00.
      const jUnsentKSent = () => {
        const first = send(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1").slice;
        const sent = send(arrive(arrive(first, 5000, "j-1"), 40000, "k-1"), ["k-1"], "c-2");
        expect(sent.decision.ok && sent.decision.events).toContainEqual({ type: "CoverSent", billId: "k-1", expenseId: "e-1", amount: rupees(25000) });
        return sent.slice;
      };
      // A shop Expense e-5 paid ₹50.00 with no bill yet, for j-1 to move to.
      const withShop = (slice: Slice): Slice => ({ ...slice, expenses: { ...slice.expenses, "e-5": expense({ id: "e-5", amount: rupees(5000), bills: [] }) } });

      it("N17: the unsent ₹50.00 bill corrected to ₹500.00 claims ₹450.00: only ₹50.00 of the ₹300.00 is left once the ₹250.00 the ₹400.00 was sent less comes off; ₹1,600.00 in bills claimed once", () => {
        const { decision, slice } = run(jUnsentKSent(), { type: "CorrectBill", billId: "j-1", amount: rupees(50000) });
        expect(decision.ok).toBe(true);
        expect(claimable(slice.expenses["e-1"]!, "j-1")).toEqual({ amount: rupees(45000), remark: "Bill ₹500.00; ₹50.00 claimed earlier without a bill" });
        expect(claimView(slice, "c-2")!.total).toEqual(rupees(15000));
        expect(claimed(slice, "e-1")).toBe(160000); // ₹700.00 + ₹300.00 + ₹150.00 + ₹450.00 = ₹700.00 + ₹500.00 + ₹400.00
      });

      it("N17: returning the fully covered ₹50.00 bill (claims ₹0.00) expects its ₹50.00 back, never a ₹0.00 Refund; the ₹50.00 the sent line now claims with no bill left is listed", () => {
        const { decision } = run(jUnsentKSent(), { type: "ReturnBill", billId: "j-1" }, ["r-1"]);
        expect(decision.ok && decision.events.filter((e) => e.type === "RefundExpected")).toEqual([{ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "j-1", amount: rupees(5000), reason: "returned" }]);
        // Listed once, by the bill (round 3), not again as the sent lines' gap.
        expect(decision.ok && decision.events.filter((e) => e.type === "ClaimedOnSentLine" || e.type === "SentLineDiffers")).toEqual([{ type: "ClaimedOnSentLine", billId: "j-1", expenseId: "e-1", amount: rupees(5000), sentLine: rupees(30000) }]);
      });

      it("N17: the covered ₹50.00 bill moved out: its ₹50.00 cover goes to the later unsent ₹100.00 bill (claims ₹50.00), nothing listed", () => {
        const slice = withShop(arrive(jUnsentKSent(), 10000, "m-1"));
        expect(claimable(slice.expenses["e-1"]!, "m-1").amount).toEqual(rupees(10000));
        const { decision, slice: after } = run(slice, { type: "MoveBill", billId: "j-1", toExpenseId: "e-5" });
        expect(decision.ok && decision.events.map((e) => e.type)).not.toContain("SentLineDiffers");
        expect(claimable(after.expenses["e-1"]!, "m-1")).toEqual({ amount: rupees(5000), remark: "Bill ₹100.00; ₹50.00 claimed earlier without a bill" });
        expect(claimView(after, "c-2")!.total).toEqual(rupees(15000));
        expect(claimed(after, "e-1")).toBe(120000); // ₹700.00 + ₹400.00 + ₹100.00 in bills, each claimed once
      });

      it("N17: the covered ₹50.00 bill moved out with no unsent bill to take its cover: the sent lines stay, the ₹50.00 claimed twice is listed and shows in the Order's Mismatch", () => {
        const { decision, slice } = run(withShop(jUnsentKSent()), { type: "MoveBill", billId: "j-1", toExpenseId: "e-5" });
        expect(decision.ok && decision.events).toContainEqual({ type: "SentLineDiffers", expenseId: "e-1", amount: rupees(5000), way: "claimed_twice" });
        expect(claimView(slice, "c-1")!.total).toEqual(rupees(100000));
        expect(claimView(slice, "c-2")!.total).toEqual(rupees(15000));
        // ₹1,100.00 in bills against ₹1,000.00 paid, and ₹50.00 claimed twice: −₹150.00.
        expect(openOf(slice, "e-1")).toEqual(rupees(-15000));
      });

      it("N17: an unsent bill moved out leaves a sent bill's ₹300.00 deduction more than the line can justify: it stays as sent; the ₹300.00 is listed and shows in the Mismatch", () => {
        // The ₹300.00 sent alone; the ₹400.00 bill sent less all ₹300.00; the ₹700.00 bill still unsent, then moved out.
        const alone = send(leftoverOrder(100000, 70000), ["n-1"], "c-1").slice;
        const sent = send(arrive(alone, 40000, "k-1"), ["k-1"], "c-2");
        expect(sent.decision.ok && sent.decision.events).toContainEqual({ type: "CoverSent", billId: "k-1", expenseId: "e-1", amount: rupees(30000) });
        const shop = { ...sent.slice, expenses: { ...sent.slice.expenses, "e-5": expense({ id: "e-5", amount: rupees(70000), bills: [] }) } };
        const { decision, slice } = run(shop, { type: "MoveBill", billId: "b-2", toExpenseId: "e-5" });
        expect(decision.ok && decision.events).toContainEqual({ type: "SentLineDiffers", expenseId: "e-1", amount: rupees(30000), way: "sent_less" });
        expect(claimView(slice, "c-2")!.total).toEqual(rupees(10000));
        expect(openOf(slice, "e-1")).toEqual(rupees(60000));
      });

      describe("N8: undoing the delete of the Expense a Move removed", () => {
        const moved = () => {
          const split = run(order(487000), { type: "SplitExpectedBill", billId: "b-1", amount: rupees(410000), fulfilledOn: "2026-11-19" }, ["b-2"]).slice;
          const read = { type: "bill", total: rupees(87000), billDate: "2026-11-19", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: null, expenseId: null };
          const logged = run({ ...split, candidates: [] }, { type: "LogDocument", paperlessId: 87, read, billKind: "invoice", billNo: "SI-87" } as Command, ["e-2", "i-1"], intake).slice;
          const { decision, slice } = run(logged, { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" });
          expect(decision.ok && decision.events).toContainEqual({ type: "ExpenseDeleted", expenseId: "e-2", billMovedTo: "e-1", byMoveOf: "i-1" });
          return slice;
        };
        it("brings the ₹870.00 invoice back onto it, listed: the ₹870.00 Payment has its bill again, nothing to claim twice, the Order expects its ₹770.00 again", () => {
          const { decision, slice } = run(moved(), { type: "UndoDeleteExpense", expenseId: "e-2" });
          expect(decision.ok && decision.events).toEqual([
            { type: "ExpenseRestored", expenseId: "e-2" },
            { type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" },
            { type: "BillMoved", billId: "i-1", fromExpenseId: "e-1", toExpenseId: "e-2" },
          ]);
          expect(openOf(slice, "e-2")).toEqual(rupees(0));
          expect(claimed(slice, "e-2")).toBe(87000);
          expect(run({ ...slice, expenses: { ...slice.expenses, "e-2": { ...slice.expenses["e-2"]!, whatFor: "Solder" } } }, { type: "CloseOrder", expenseId: "e-2", choice: "claim_without_bill" }, ["n-9"]).decision.ok).toBe(false);
          expect(slice.expenses["e-1"]!.bills.find((b) => b.id === "b-1")).toMatchObject({ cancelled: false, amount: rupees(77000) });
        });
        it("is refused, saying why, while the ₹870.00 invoice is on a sent Claim", () => {
          expect(run(onClaim(moved(), ["i-1"], "c-9", "submitted"), { type: "UndoDeleteExpense", expenseId: "e-2" }).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "claimed", billIds: ["i-1"] });
        });
        it("is refused, saying why, once the ₹870.00 invoice is gone", () => {
          const slice = moved();
          const gone = { ...slice, expenses: { ...slice.expenses, "e-1": { ...slice.expenses["e-1"]!, bills: slice.expenses["e-1"]!.bills.filter((b) => b.id !== "i-1") } } };
          expect(run(gone, { type: "UndoDeleteExpense", expenseId: "e-2" }).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "bill_gone", billIds: ["i-1"] });
        });
        it("is refused, saying why, once ₹100.00 of the ₹870.00 invoice is expected back (a partial Refund keeps it on the Order)", () => {
          const refunded = run(moved(), { type: "ExpectRefund", billId: "i-1", reason: "partial", amount: rupees(10000), claimAs: "net" }, ["r-1"]);
          expect(refunded.decision.ok).toBe(true);
          expect(run(refunded.slice, { type: "UndoDeleteExpense", expenseId: "e-2" }).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "money_back", billIds: ["i-1"] });
        });
      });

      describe("N13: ₹2,000.00 then ₹1,000.00 lines moved onto the ₹2,500.00 cash entry, and back", () => {
        // A second Order e-3 of ₹3,000.00: ₹2,000.00 invoice and ₹1,000.00 claimed without a bill (n-3).
        const twoIn = () => {
          const second = leftoverOrder(300000, 200000).expenses["e-1"]!;
          const ids = (id: string) => ({ "b-1": "b-31", "b-2": "b-32", "n-1": "n-3" })[id] ?? id;
          const e3 = { ...second, id: "e-3", bills: second.bills.map((b) => ({ ...b, id: ids(b.id), fromBillId: b.fromBillId && ids(b.fromBillId) })) };
          const base = leftoverOrder(500000, 300000);
          const first = run({ ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000), "e-3": e3 } }, { type: "MoveBill", billId: "n-1", toExpenseId: "e-2" });
          expect(first.decision.ok && first.decision.events).toContainEqual({ type: "BillMoved", billId: "n-1", fromExpenseId: "e-1", toExpenseId: "e-2" });
          const second2 = run(first.slice, { type: "MoveBill", billId: "n-3", toExpenseId: "e-2" });
          // Only the entry's own ₹500.00 is taken (used up); the ₹2,000.00 moved line is never cut.
          expect(second2.decision.ok && second2.decision.events).toEqual([
            { type: "BillMoved", billId: "n-3", fromExpenseId: "e-3", toExpenseId: "e-2" },
            { type: "BillCancelled", billId: "x-1", expenseId: "e-2", reason: "used_up" },
          ]);
          expect(second2.slice.expenses["e-2"]!.bills.find((b) => b.id === "n-1")!.amount).toEqual(rupees(200000));
          return second2.slice;
        };
        const ends = (slice: Slice) => {
          expect(slice.expenses["e-2"]!.bills.filter((b) => !b.cancelled).map((b) => [b.id, b.amount!.paise])).toEqual([["x-1", 250000]]);
          expect(openOf(slice, "e-2")).toEqual(rupees(0));
          expect(openOf(slice, "e-1")).toEqual(rupees(0));
          expect(openOf(slice, "e-3")).toEqual(rupees(0));
        };
        it("the ₹2,000.00 line back first, then the ₹1,000.00: the entry ends at its own ₹2,500.00, each Order open ₹0.00", () => {
          const back1 = run(twoIn(), { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
          // The ₹1,000.00 line still claims ₹1,000.00 of the ₹2,500.00 paid: the own line is ₹1,500.00 now, listed (derived, round 3).
          expect(back1.decision.ok && back1.decision.events).toEqual([
            { type: "BillMoved", billId: "n-1", fromExpenseId: "e-2", toExpenseId: "e-1" },
            { type: "ExpectedBillReopened", billId: "x-1", expenseId: "e-2" },
            { type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(150000) },
          ]);
          expect(claimed(back1.slice, "e-2")).toBe(250000);
          const back2 = run(back1.slice, { type: "MoveBill", billId: "n-3", toExpenseId: "e-3" });
          expect(back2.decision.ok && back2.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) });
          ends(back2.slice);
        });
        it("the ₹1,000.00 line back first, then the ₹2,000.00: the same", () => {
          const back1 = run(twoIn(), { type: "MoveBill", billId: "n-3", toExpenseId: "e-3" });
          expect(back1.decision.ok && back1.decision.events).toContainEqual({ type: "ExpectedBillReopened", billId: "x-1", expenseId: "e-2" });
          const back2 = run(back1.slice, { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
          expect(back2.decision.ok && back2.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) });
          ends(back2.slice);
        });
      });

      describe("round 4", () => {
        // ₹1,000.00 Order: ₹700.00 + ₹300.00 without a bill sent on c-1.
        const firstSent = () => send(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1").slice;
        const returned = (paise: number) => ({ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "k-1", amount: rupees(paise), reason: "returned" });

        it("N17: the ₹200.00 bill the ₹300.00 covers whole (claims ₹0.00) returned: the shop pays back its ₹200.00, expected", () => {
          const slice = arrive(firstSent(), 20000, "k-1");
          expect(claimable(slice.expenses["e-1"]!, "k-1").amount).toEqual(rupees(0));
          const { decision } = run(slice, { type: "ReturnBill", billId: "k-1" }, ["r-1"]);
          expect(decision.ok && decision.events).toContainEqual(returned(20000));
        });

        it("N17: the unsent ₹400.00 bill claiming ₹100.00 (₹300.00 covered) returned: ₹400.00 expected back, not ₹100.00", () => {
          const { decision } = run(arrive(firstSent(), 40000, "k-1"), { type: "ReturnBill", billId: "k-1" }, ["r-1"]);
          expect(decision.ok && decision.events).toContainEqual(returned(40000));
        });

        it("N17: the ₹400.00 bill sent at ₹100.00 with ₹300.00 cover returned: ₹400.00 expected back, the ₹300.00 never lost", () => {
          const sent = send(arrive(firstSent(), 40000, "k-1"), ["k-1"], "c-2").slice;
          const { decision } = run(sent, { type: "ReturnBill", billId: "k-1" }, ["r-1"]);
          expect(decision.ok && decision.events).toContainEqual(returned(40000));
        });

        it("N17: the covered ₹50.00 bill detached onto its own Expense: the ₹50.00 claimed twice is listed, as a Move lists it", () => {
          const { decision } = run(jUnsentKSent(), { type: "DetachBill", billId: "j-1" }, ["e-7"]);
          expect(decision.ok && decision.events).toContainEqual({ type: "SentLineDiffers", expenseId: "e-1", amount: rupees(5000), way: "claimed_twice" });
        });

        it("N17: KeepWhich had moved the covered ₹50.00 bill in from duplicate e-5; UndoKeepWhich takes it back there: the ₹50.00 claimed twice is listed, as Detach lists it", () => {
          // As after KeepWhich kept e-1 and moved j-1 in from e-5 (paid ₹50.00), whose Payment matched the kept one's.
          const s = jUnsentKSent();
          const e1 = s.expenses["e-1"]!;
          const e5 = { ...expense({ id: "e-5", amount: rupees(5000), bills: [] }), closedReason: "duplicate", duplicateOf: "e-1", duplicateKeptPaid: e1.amount, duplicateMoved: 1 } as ExpenseState;
          const kept = { ...e1, bills: e1.bills.map((b) => (b.id === "j-1" ? { ...b, movedFrom: "e-5" } : b)) };
          const { decision } = run({ ...s, expenses: { ...s.expenses, "e-1": kept, "e-5": e5 } }, { type: "UndoKeepWhich", expenseId: "e-5" });
          expect(decision.ok && decision.events).toContainEqual({ type: "BillMoveFromDuplicateUndone", billId: "j-1", fromExpenseId: "e-1", toExpenseId: "e-5" });
          expect(decision.ok && decision.events).toContainEqual({ type: "SentLineDiffers", expenseId: "e-1", amount: rupees(5000), way: "claimed_twice" });
        });

        it("N13: ₹2,000.00 moved onto the ₹2,500.00 cash entry, its Payment corrected to ₹1,000.00, moved back: its own line ₹1,000.00, never ₹2,500.00, listed; the leftover keeps its ₹2,000.00 throughout, so its Order is settled (final verify of round 4: a Payment correction is the own line's, never the leftover's)", () => {
          const base = leftoverOrder(500000, 300000);
          const into = run({ ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000) } }, { type: "MoveBill", billId: "n-1", toExpenseId: "e-2" }).slice;
          const paid = run(into, { type: "CorrectExpense", expenseId: "e-2", amount: rupees(100000) }).slice;
          const { decision, slice } = run(paid, { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
          expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(100000) });
          expect(claimed(slice, "e-2")).toBe(100000);
          expect(openOf(slice, "e-2")).toEqual(rupees(0));
          expect(openOf(slice, "e-1")).toEqual(rupees(0));
        });
      });

      // Owner answers, 22 Dec 2026 (P6, P7, P8; P15 built as recommended: "always in the know").
      describe("22 Dec", () => {
        const firstSent = () => send(leftoverOrder(100000, 70000), ["b-2", "n-1"], "c-1").slice;
        // A cash entry `id` of `paise`, its own No bill `billId` (W1).
        const cash = (id: string, billId: string, paise: number) =>
          expense({ id, amount: rupees(paise), whatFor: "Auto ride", bills: [bill({ id: billId, kind: "no_bill", amount: rupees(paise), fulfilledOn: "2026-11-19", remarks: "No bill (cash)" })] });
        const entries = (...more: ExpenseState[]): Slice => ({ newIds: [], expenses: Object.fromEntries([cashEntry(250000), ...more].map((e) => [e.id, e])) });
        const allClaimed = (slice: Slice) => Object.keys(slice.expenses).reduce((t, id) => t + claimed(slice, id), 0);
        const moves = (slice: Slice, ...steps: [string, string][]) =>
          steps.reduce((s, [billId, toExpenseId]) => {
            const r = run(s, { type: "MoveBill", billId, toExpenseId });
            if (!r.decision.ok) throw new Error(`MoveBill refused: ${JSON.stringify(r.decision)}`);
            return r.slice;
          }, slice);
        const totalOpen = (slice: Slice) => Object.keys(slice.expenses).reduce((t, id) => t + openOf(slice, id)!.paise, 0);

        it("P6: ₹500.00 claimed without a bill moved from one cash entry onto the ₹2,500.00 one lowers its own line to ₹2,000.00, listed; ₹2,500.00 claimable once overall, never ₹3,000.00", () => {
          const { decision, slice } = run(entries(cash("e-6", "y-1", 50000)), { type: "MoveBill", billId: "y-1", toExpenseId: "e-2" });
          expect(decision.ok && decision.events).toEqual([
            { type: "BillMoved", billId: "y-1", fromExpenseId: "e-6", toExpenseId: "e-2", home: "e-6" },
            { type: "PaymentLeftWithoutBill", expenseId: "e-6", amount: rupees(50000) },
            { type: "ExpectedBillReduced", billId: "x-1", expenseId: "e-2", amount: rupees(200000) },
          ]);
          expect(claimed(slice, "e-2")).toBe(250000);
          expect(allClaimed(slice)).toBe(250000);
          expect(openOf(slice, "e-2")).toEqual(rupees(0));
        });

        it("P6: moved back, the ₹2,500.00 entry gets its ₹500.00 back, listed: each entry claims its own again, ₹3,000.00 in all", () => {
          const into = run(entries(cash("e-6", "y-1", 50000)), { type: "MoveBill", billId: "y-1", toExpenseId: "e-2" }).slice;
          const { decision, slice } = run(into, { type: "MoveBill", billId: "y-1", toExpenseId: "e-6" });
          expect(decision.ok && decision.events).toEqual([
            { type: "BillMoved", billId: "y-1", fromExpenseId: "e-2", toExpenseId: "e-6" },
            { type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) },
          ]);
          expect([claimed(slice, "e-2"), claimed(slice, "e-6")]).toEqual([250000, 50000]);
          expect([openOf(slice, "e-2"), openOf(slice, "e-6")]).toEqual([rupees(0), rupees(0)]);
        });

        it("P6: a second cash line moved onto the entry once its own line is used up takes nothing more (a Mismatch), and moving the first one off gives back only what it took", () => {
          const first = run(entries(cash("e-6", "y-1", 250000), cash("e-7", "z-1", 30000)), { type: "MoveBill", billId: "y-1", toExpenseId: "e-2" });
          expect(first.decision.ok && first.decision.events).toContainEqual({ type: "BillCancelled", billId: "x-1", expenseId: "e-2", reason: "used_up" });
          const second = run(first.slice, { type: "MoveBill", billId: "z-1", toExpenseId: "e-2" });
          expect(second.decision.ok && second.decision.events.filter((e) => "billId" in e && e.billId === "x-1")).toEqual([]);
          expect(openOf(second.slice, "e-2")).toEqual(rupees(-30000));
          const back = run(second.slice, { type: "MoveBill", billId: "y-1", toExpenseId: "e-6" });
          // The ₹300.00 line still on it: the own line is ₹2,200.00 again, listed.
          expect(back.decision.ok && back.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(220000) });
          expect(claimed(back.slice, "e-2")).toBe(250000);
        });

        it("P7: the ₹400.00 bill joining its Order by the order number printed on it is said, like any automatic attach (a Notice, with Undo)", () => {
          const slice = arrive(firstSent(), 40000, "k-1");
          expect(notices(Object.values(slice.expenses))).toMatchObject([{ notice: "invoice_added", expenseId: "e-1", billId: "k-1", amount: rupees(40000) }]);
        });

        it("P8: ₹50.00 of the unsent ₹400.00 bill (₹300.00 covered) returned: ₹50.00 expected back, not ₹400.00; the bill claims ₹50.00, its ₹300.00 cover unchanged; the Mismatch stays −₹100.00", () => {
          const slice = arrive(firstSent(), 40000, "k-1");
          expect(openOf(slice, "e-1")).toEqual(rupees(-10000));
          const { decision, slice: after } = run(slice, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(5000) }, ["r-1"]);
          expect(decision.ok && decision.events.filter((e) => e.type === "RefundExpected")).toEqual([{ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "k-1", amount: rupees(5000), reason: "partial", claimAs: "net" }]);
          expect(claimable(after.expenses["e-1"]!, "k-1").amount).toEqual(rupees(5000));
          expect(claimed(after, "e-1")).toBe(105000); // ₹700.00 + ₹300.00 + ₹50.00: ₹350.00 of the bill, claimed once
          expect(openOf(after, "e-1")).toEqual(rupees(-10000));
        });

        it("P8: ₹50.00 of the ₹400.00 bill sent at ₹100.00 returned: ₹50.00 recorded, the sent line stays ₹100.00 and its ₹300.00 cover as sent", () => {
          const sent = send(arrive(firstSent(), 40000, "k-1"), ["k-1"], "c-2").slice;
          const { decision, slice } = run(sent, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(5000) }, ["r-1"]);
          expect(decision.ok && decision.events).toEqual([{ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "k-1", amount: rupees(5000), reason: "partial", claimAs: "full", whileSent: true }]);
          expect(claimView(slice, "c-2")!.total).toEqual(rupees(10000));
          expect(slice.expenses["e-1"]!.bills.find((b) => b.id === "k-1")!.sentCover).toEqual(rupees(30000));
        });

        it("P8: the whole ₹400.00 bill returned still expects its ₹400.00 back", () => {
          const { decision } = run(arrive(firstSent(), 40000, "k-1"), { type: "ReturnBill", billId: "k-1" }, ["r-1"]);
          expect(decision.ok && decision.events).toContainEqual({ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "k-1", amount: rupees(40000), reason: "returned" });
        });

        it("P15: \"Don't claim it\" on the ₹50.00 bill the ₹300.00 sent covers whole lists that its ₹50.00 was already claimed on the ₹300.00 sent", () => {
          const bills = { "b-2": { choice: "leave" }, "n-1": { choice: "leave" }, "j-1": { choice: "drop" }, "k-1": { choice: "leave" } } as const;
          const { decision } = run(jUnsentKSent(), { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills });
          const listed = { type: "ClaimedOnSentLine", billId: "j-1", expenseId: "e-1", amount: rupees(5000), sentLine: rupees(30000) } as const;
          expect(decision.ok && decision.events).toContainEqual(listed);
          expect(moneyWords.claimedOnSentLine(listed)).toBe("₹50.00 of this bill was already claimed on the ₹300.00 sent");
        });

        it("P15: \"Don't claim it\" on a bill nothing covers (the ₹700.00, before the line) lists nothing more", () => {
          const alone = send(leftoverOrder(100000, 70000), ["n-1"], "c-1").slice;
          const { decision } = run(alone, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills: { "b-2": { choice: "drop" }, "n-1": { choice: "leave" } } });
          expect(decision.ok).toBe(true);
          expect(decision.ok && decision.events.map((e) => e.type)).not.toContain("ClaimedOnSentLine");
        });

        // Fix round 2 (PR #83 review, 22 Dec 2026): each a ₹ repro of a finding.
        describe("round 2", () => {
          // A ₹400.00 shop bill k-1, paid ₹400.00, ready (its document in).
          const shopBill = (): Slice => ({
            newIds: [],
            expenses: { "e-1": expense({ id: "e-1", amount: rupees(40000), bills: [bill({ id: "k-1", kind: "invoice", amount: rupees(40000), billNo: "SI-9", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 9 })] }) },
          });

          it("P6: a line that took ₹0.00 leaving: A ₹2,500.00 claims ₹2,500.00 again, listed", () => {
            const before = moves(entries(cash("e-6", "y-1", 250000), cash("e-7", "z-1", 30000)), ["y-1", "e-2"], ["z-1", "e-2"], ["y-1", "e-6"]);
            expect(claimed(before, "e-2")).toBe(250000); // ₹2,200.00 own + the ₹300.00 line
            const { decision, slice } = run(before, { type: "MoveBill", billId: "z-1", toExpenseId: "e-7" });
            expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) });
            expect([openOf(slice, "e-2"), openOf(slice, "e-6"), openOf(slice, "e-7")]).toEqual([rupees(0), rupees(0), rupees(0)]);
          });

          it("P6: the same for an Order's leftover that took ₹0.00: moved back to its Order, the entry claims its ₹2,500.00 again", () => {
            const base = leftoverOrder(500000, 300000);
            const both: Slice = { ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000), "e-6": cash("e-6", "y-1", 250000) } };
            const before = moves(both, ["y-1", "e-2"], ["n-1", "e-2"], ["y-1", "e-6"]);
            const { decision, slice } = run(before, { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
            expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) });
            expect(openOf(slice, "e-2")).toEqual(rupees(0));
          });

          it("P6: an entry's own line another line lowered, itself moved away, goes back up first, listed: nothing claimed less than paid overall", () => {
            const into = moves(entries(cash("e-6", "y-1", 100000)), ["y-1", "e-2"]); // x-1 down to ₹1,500.00
            const { decision, slice } = run(into, { type: "MoveBill", billId: "x-1", toExpenseId: "e-6" });
            expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) });
            expect(allClaimed(slice)).toBe(350000); // ₹2,500.00 + ₹1,000.00 paid
            expect(totalOpen(slice)).toBe(0);
          });

          it("P8: ₹50.00 of the ₹400.00 bill returned, then the rest: Return takes the ₹350.00 left, and so does a partial return of all of it", () => {
            const part = run(shopBill(), { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(5000) }, ["r-1"]).slice;
            const rest = { type: "RefundExpected", refundId: "r-2", expenseId: "e-1", billId: "k-1", amount: rupees(35000), reason: "returned" } as const;
            for (const command of [{ type: "ReturnBill", billId: "k-1" }, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(35000) }] as const) {
              const { decision, slice } = run(part, command, ["r-2"]);
              expect(decision.ok && decision.events).toEqual([{ type: "BillCancelled", billId: "k-1", expenseId: "e-1", reason: "returned" }, rest]);
              expect(openOf(slice, "e-1")).toEqual(rupees(0));
            }
            expect(run(part, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(35001) }, ["r-2"]).decision).toEqual({ ok: false, reason: "validation", field: "amount" });
          });

          it("P8: the rest returned of a bill whose ₹50.00 came back claimed in full (chosen, or while sent): ₹350.00 expected, nothing left open, the sent line as sent", () => {
            const chosen = run(shopBill(), { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(5000), claimAs: "full" }, ["r-1"]).slice;
            const sent = run(onClaim(shopBill(), ["k-1"], "c-1", "submitted"), { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(5000) }, ["r-1"]).slice;
            for (const part of [chosen, sent]) {
              const { decision, slice } = run(part, { type: "ReturnBill", billId: "k-1" }, ["r-2"]);
              expect(decision.ok && decision.events).toContainEqual({ type: "RefundExpected", refundId: "r-2", expenseId: "e-1", billId: "k-1", amount: rupees(35000), reason: "returned" });
              expect(openOf(slice, "e-1")).toEqual(rupees(0));
            }
            expect(claimable(run(sent, { type: "ReturnBill", billId: "k-1" }, ["r-2"]).slice.expenses["e-1"]!, "k-1").amount).toEqual(rupees(40000));
          });

          it("P8: ₹200.00 of the covered ₹400.00 bill returned: the ₹100.00 the sent ₹300.00 already claimed of it is listed", () => {
            const slice = arrive(firstSent(), 40000, "k-1");
            const { decision, slice: after } = run(slice, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(20000) }, ["r-1"]);
            const listed = { type: "ClaimedOnSentLine", billId: "k-1", expenseId: "e-1", amount: rupees(10000), sentLine: rupees(30000) } as const;
            expect(decision.ok && decision.events).toContainEqual(listed);
            expect(openOf(after, "e-1")!.paise - openOf(slice, "e-1")!.paise).toBe(-10000);
          });

          it("P8: part of a bill on a sent claim returned is said: what comes back, and that the sent claim already asks for it; taken back, it nets", () => {
            const sent = send(arrive(firstSent(), 40000, "k-1"), ["k-1"], "c-2").slice;
            const { decision, slice } = run(sent, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(5000) }, ["r-1"]);
            const event = decision.ok ? decision.events.find((e) => e.type === "RefundExpected")! : null;
            expect(event && moneyWords.refundWhileSent(event)).toBe("₹50.00 comes back from the shop. Your sent claim already asks the university for it, so settle it with them outside Dues.");
            const { decision: recalled, slice: back } = run(slice, { type: "RecallClaim", claimId: "c-2" });
            expect(recalled.ok && recalled.events).toContainEqual({ type: "RefundClaimedNet", refundId: "r-1", expenseId: "e-1" });
            expect(claimable(back.expenses["e-1"]!, "k-1").amount).toEqual(rupees(5000)); // ₹400.00 − ₹50.00 back − ₹300.00 covered
          });

          it("P15: dropping the ₹50.00 and ₹400.00 bills in one close lists ₹50.00 + ₹250.00, never more than the ₹300.00 sent", () => {
            const slice = arrive(arrive(firstSent(), 5000, "j-1"), 40000, "k-1");
            const bills = { "b-2": { choice: "leave" }, "n-1": { choice: "leave" }, "j-1": { choice: "drop" }, "k-1": { choice: "drop" } } as const;
            const { decision } = run(slice, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills });
            const listed = decision.ok ? decision.events.flatMap((e) => (e.type === "ClaimedOnSentLine" ? [[e.billId, e.amount.paise]] : [])) : [];
            expect(listed).toEqual([["j-1", 5000], ["k-1", 25000]]);
          });
        });

        // Fix round 3 (PR #83 review, 22 Dec 2026): each a ₹ repro of a finding.
        describe("round 3", () => {
          const sentDrop = (events: readonly Event[]) => events.flatMap((e) => (e.type === "ClaimedOnSentLine" ? [[e.billId, e.amount.paise, e.sentLine.paise]] : []));

          it("P6: D ₹1,000.00 (or C ₹300.00) onto A ₹2,500.00, A's own line to B and back, then D's line home: A's line back to ₹2,500.00, listed, nothing said held back", () => {
            for (const d of [cash("e-6", "y-1", 100000), cash("e-6", "y-1", 30000)]) {
              const before = moves(entries(d, cash("e-7", "z-1", 300000)), ["y-1", "e-2"], ["x-1", "e-7"], ["x-1", "e-2"]);
              expect(claimed(before, "e-2")).toBe(250000);
              const { decision, slice } = run(before, { type: "MoveBill", billId: "y-1", toExpenseId: "e-6" });
              expect(decision.ok && decision.events).toEqual([
                { type: "BillMoved", billId: "y-1", fromExpenseId: "e-2", toExpenseId: "e-6" },
                { type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(250000) },
              ]);
              expect([claimed(slice, "e-2"), claimed(slice, "e-6"), claimed(slice, "e-7")]).toEqual([250000, d.amount!.paise, 300000]);
            }
          });

          it("P6: a line leaving never tops up another line left on the entry: C's ₹300.00 line stays ₹300.00 when the Order's leftover goes home, and claims ₹300.00 at home", () => {
            const base = leftoverOrder(500000, 300000);
            const all: Slice = { ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000), "e-7": cash("e-7", "z-1", 300000), "e-8": cash("e-8", "w-1", 30000) } };
            const before = moves(all, ["x-1", "e-7"], ["n-1", "e-2"], ["w-1", "e-2"]);
            const { decision, slice } = run(before, { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
            expect(decision.ok && decision.events.filter((e) => "billId" in e && e.billId === "w-1")).toEqual([]);
            expect(slice.expenses["e-2"]!.bills.find((b) => b.id === "w-1")!.amount).toEqual(rupees(30000));
            expect(claimed(moves(slice, ["w-1", "e-8"]), "e-8")).toBe(30000);
          });

          it("P6: random moves, Payments corrected up and down, and amounts a person gives own lines, over four cash entries on a draft and an Order's leftover: each own line is its home's Payment less the lines moved onto it at home, never below ₹0.00 nor above the person's amount; nothing claimed twice; every change listed", () => {
            let seed = 83;
            const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
            // The high bits: an LCG's low bits repeat every few draws.
            const pick = <T,>(xs: readonly T[]) => xs[Math.floor((next() / 2147483648) * xs.length)]!;
            const homes: Record<string, string> = { "x-1": "e-2", "y-1": "e-6", "z-1": "e-7", "w-1": "e-8" };
            const billOf = (slice: Slice, id: string) => Object.values(slice.expenses).flatMap((e) => e.bills.map((b) => ({ b, at: e.id }))).find((x) => x.b.id === id)!;
            const claimableOn = (slice: Slice, id: string) => {
              const { b, at } = billOf(slice, id);
              return b.cancelled ? 0 : claimable(slice.expenses[at]!, id).amount!.paise;
            };
            const paid = (slice: Slice) => Object.values(slice.expenses).reduce((t, e) => t + e.amount!.paise, 0);
            const payOf = (slice: Slice, id: string) => slice.expenses[homes[id]!]!.amount!.paise;
            const seen = { MoveBill: 0, CorrectExpense: 0, CorrectBill: 0 };
            for (let n = 0; n < 300; n++) {
              const base = leftoverOrder(500000, 300000);
              const all: Slice = { ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000), "e-6": cash("e-6", "y-1", 100000), "e-7": cash("e-7", "z-1", 300000), "e-8": cash("e-8", "w-1", 30000) } };
              let slice = onClaim(all, [...Object.keys(homes), "n-1"], "c-1", "draft");
              for (let step = 0; step < 10; step++) {
                const line = pick(Object.keys(homes));
                const command: Command = pick([
                  { type: "MoveBill", billId: pick([...Object.keys(homes), "n-1"]), toExpenseId: pick(["e-1", "e-2", "e-6", "e-7", "e-8"]) },
                  { type: "MoveBill", billId: pick([...Object.keys(homes), "n-1"]), toExpenseId: pick(["e-1", "e-2", "e-6", "e-7", "e-8"]) },
                  { type: "CorrectExpense", expenseId: homes[line]!, amount: rupees(Math.max(100, payOf(slice, line) + (next() % 200000) - 100000)) },
                  { type: "CorrectBill", billId: line, amount: rupees(1 + (next() % payOf(slice, line))) },
                ]);
                const { decision, slice: after } = run(slice, command);
                if (!decision.ok) continue;
                seen[command.type as keyof typeof seen]++;
                // Every line whose amount, state or claimable amount on the draft changed is named in the result.
                const named = new Set(decision.events.flatMap((e) => ("billId" in e ? [e.billId] : [])));
                for (const id of [...Object.keys(homes), "n-1", "b-2"]) {
                  const [was, now] = [billOf(slice, id).b, billOf(after, id).b];
                  if (was.amount?.paise !== now.amount?.paise || was.cancelled !== now.cancelled || claimableOn(slice, id) !== claimableOn(after, id)) expect(named).toContain(id);
                }
                slice = after;
                for (const [id, home] of Object.entries(homes)) {
                  const { b, at } = billOf(slice, id);
                  const payment = slice.expenses[home]!.amount!.paise;
                  const movedIn = at === home ? slice.expenses[home]!.bills.filter((o) => o.id !== id && !o.cancelled).reduce((t, o) => t + o.amount!.paise, 0) : 0;
                  const due = Math.min(b.personAmount?.paise ?? Infinity, Math.max(0, payment - movedIn));
                  expect(b.cancelled ? 0 : b.amount!.paise).toBe(due);
                  if (b.cancelled) expect(b.usedUp).toBe(true);
                  if (b.personAmount) expect(b.amount!.paise).toBeLessThanOrEqual(b.personAmount.paise);
                  expect(claimableOn(slice, id)).toBeLessThanOrEqual(payment);
                }
                expect(allClaimed(slice)).toBeLessThanOrEqual(paid(slice));
              }
            }
            // Most of each kind is taken, not refused.
            expect(seen).toEqual({ MoveBill: expect.toSatisfy((k: number) => k > 800), CorrectExpense: expect.toSatisfy((k: number) => k > 500), CorrectBill: expect.toSatisfy((k: number) => k > 300) });
          });

          it("P8: every return of the covered ₹400.00 bill lists what the sent ₹300.00 already claimed of it: the rest after ₹200.00 back, either way, and the whole bill", () => {
            const slice = arrive(firstSent(), 40000, "k-1");
            const part = run(slice, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(20000) }, ["r-1"]).slice;
            for (const command of [{ type: "ReturnBill", billId: "k-1" }, { type: "ExpectRefund", billId: "k-1", reason: "partial", amount: rupees(20000) }] as const) {
              const { decision, slice: after } = run(part, command, ["r-2"]);
              expect(openOf(part, "e-1")!.paise - openOf(after, "e-1")!.paise).toBe(20000);
              expect(sentDrop(decision.ok ? decision.events : [])).toEqual([["k-1", 20000, 30000]]);
            }
            const { decision, slice: after } = run(slice, { type: "ReturnBill", billId: "k-1" }, ["r-1"]);
            expect(openOf(slice, "e-1")!.paise - openOf(after, "e-1")!.paise).toBe(30000);
            expect(sentDrop(decision.ok ? decision.events : [])).toEqual([["k-1", 30000, 30000]]);
          });

          it("P15: moving the ₹50.00 bill and dropping the ₹400.00 in one close lists ₹300.00 for the ₹400.00: covers read after the moves, before the drops", () => {
            const both = arrive(arrive(firstSent(), 5000, "j-1"), 40000, "k-1");
            const slice: Slice = { ...both, expenses: { ...both.expenses, "e-5": expense({ id: "e-5", amount: rupees(5000), bills: [] }) } };
            const bills = { "b-2": { choice: "leave" }, "n-1": { choice: "leave" }, "j-1": { choice: "move", toExpenseId: "e-5" }, "k-1": { choice: "drop" } } as const;
            const { decision } = run(slice, { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {}, bills });
            expect(sentDrop(decision.ok ? decision.events : [])).toEqual([["k-1", 30000, 30000]]);
          });
        });

        // Fix round 4 (PR #83 review, 22 Dec 2026): an entry's own line is derived again after any command that changes a
        // Payment, a line's amount or where a line sits, never only after a Move.
        describe("round 4", () => {
          const lineOf = (slice: Slice, id: string) => Object.values(slice.expenses).flatMap((e) => e.bills).find((b) => b.id === id)!;
          const pay = (slice: Slice, expenseId: string, paise: number) => run(slice, { type: "CorrectExpense", expenseId, amount: rupees(paise) });

          it("P6: A ₹2,500.00's own line on B ₹3,000.00, A corrected to ₹1,000.00: the line claims ₹1,000.00 and B's own ₹2,000.00, listed; moved home, ₹4,000.00 in all", () => {
            const away = moves(entries(cash("e-7", "z-1", 300000)), ["x-1", "e-7"]);
            const { decision, slice } = pay(away, "e-2", 100000);
            expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReduced", billId: "x-1", expenseId: "e-7", amount: rupees(100000) });
            expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "z-1", expenseId: "e-7", amount: rupees(200000) });
            expect(allClaimed(slice)).toBe(300000);
            const home = moves(slice, ["x-1", "e-2"]);
            expect([lineOf(home, "x-1").amount, lineOf(home, "z-1").amount]).toEqual([rupees(100000), rupees(300000)]);
            expect(allClaimed(home)).toBe(400000);
          });

          it("P6: D's ₹1,000.00 on A ₹2,500.00, A corrected to ₹500.00 or ₹3,000.00: A's own line used up, or ₹2,000.00, listed", () => {
            const on = moves(entries(cash("e-6", "y-1", 100000)), ["y-1", "e-2"]);
            const down = pay(on, "e-2", 50000);
            expect(down.decision.ok && down.decision.events).toContainEqual({ type: "BillCancelled", billId: "x-1", expenseId: "e-2", reason: "used_up" });
            expect(claimed(down.slice, "e-2")).toBe(100000);
            const up = pay(on, "e-2", 300000);
            expect(up.decision.ok && up.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "x-1", expenseId: "e-2", amount: rupees(200000) });
            expect(claimed(up.slice, "e-2")).toBe(300000);
          });

          it("P6: the ₹2,000.00 a person gave A's own line (₹2,500.00 paid) is never raised: C's ₹300.00 on and off, A's line away and home", () => {
            const typed = run(entries(cash("e-8", "w-1", 30000), cash("e-7", "z-1", 300000)), { type: "CorrectBill", billId: "x-1", amount: rupees(200000) }).slice;
            let slice = typed;
            for (const step of [["w-1", "e-2"], ["w-1", "e-8"], ["x-1", "e-7"], ["x-1", "e-2"]] as [string, string][]) {
              slice = moves(slice, step);
              expect(lineOf(slice, "x-1").amount).toEqual(rupees(200000));
            }
            expect(lineOf(moves(typed, ["x-1", "e-7"]), "z-1").amount).toEqual(rupees(100000));
          });

          // Final verify of round 4 (22 Dec 2026): a Payment correction went to an Order's leftover on the entry, not its own line.
          it("P6: an Order's ₹2,000.00 leftover on A ₹2,500.00, A corrected to ₹1,000.00 and back: the leftover stays ₹2,000.00, A's own line used up then ₹500.00; home, its Order is settled", () => {
            const base = leftoverOrder(500000, 300000);
            const on = moves({ ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000) } }, ["n-1", "e-2"]); // x-1 ₹500.00
            const down = pay(on, "e-2", 100000);
            expect(lineOf(down.slice, "n-1").amount).toEqual(rupees(200000));
            expect(down.decision.ok && down.decision.events).toContainEqual({ type: "BillCancelled", billId: "x-1", expenseId: "e-2", reason: "used_up" });
            const back = pay(down.slice, "e-2", 250000);
            expect([lineOf(back.slice, "n-1").amount, lineOf(back.slice, "x-1").amount]).toEqual([rupees(200000), rupees(50000)]);
            expect(openOf(moves(back.slice, ["n-1", "e-1"]), "e-1")).toEqual(rupees(0));
          });

          it("P6: an Order's ₹3,000.00 leftover uses up the ₹2,000.00 a person gave A's own line (₹2,500.00 paid); moved off, A's line is back at ₹2,000.00 and A is never said to be left without a bill", () => {
            const base = leftoverOrder(500000, 200000);
            const typed = run({ ...base, expenses: { ...base.expenses, "e-2": cashEntry(250000) } }, { type: "CorrectBill", billId: "x-1", amount: rupees(200000) }).slice;
            const { decision, slice } = run(moves(typed, ["n-1", "e-2"]), { type: "MoveBill", billId: "n-1", toExpenseId: "e-1" });
            expect(decision.ok && decision.events.filter((e) => e.type === "PaymentLeftWithoutBill")).toEqual([]);
            expect(lineOf(slice, "x-1")).toMatchObject({ amount: rupees(200000), cancelled: false });
          });
        });
      });
    });
  });

  // #84 stacked on #83 (22 Dec 2026): a share (N18) or an admin's pick (N19) and a line Claimed without a bill (N17, N13)
  // shaping one claim line. Money rules: claim the higher of bill and Payment, never the same money twice, never lose money
  // silently, every automatic change listed. With a share, the bill's own part is the share: every rule reads that.
  describe("shares and pick with lines claimed without a bill (#84 on #83)", () => {
    // Order e-1 of `paise`: invoice b-2 of `billed` and n-1 (the rest) Claimed without a bill, both sent on c-1; then i-1, a
    // ₹6,000.00 bill Dexter holds too (peers), on Mickey's Order after them, at Mickey's `share` (null: none said).
    // linesSent false: b-2 and n-1 on no Claim, so n-1 is still lowerable.
    const peers = { "i-1": [{ claimantId: "dexter", payback: false, share: rupees(300000) }] };
    const i1 = (share: number | null) => bill({ id: "i-1", kind: "invoice", amount: rupees(600000), billNo: "SI-60", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 60, share: share === null ? null : rupees(share) });
    const sharedOnOrder = ({ paise, billed, share, status = null, linesSent = true }: { paise: number; billed: number; share: number | null; status?: ClaimStatus | null; linesSent?: boolean }) => {
      const base = leftoverOrder(paise, billed);
      const sent = linesSent ? onClaim(base, ["b-2", "n-1"], "c-1", "submitted") : base;
      const e = sent.expenses["e-1"]!;
      const slice: Slice = { ...sent, expenses: { "e-1": { ...e, bills: [...e.bills, i1(share)] } }, peers };
      return status ? onClaim(slice, ["i-1"], "c-2", status) : slice;
    };
    const line = (slice: Slice, id: string) => claimable(slice.expenses["e-1"]!, id);
    // Mickey's shop Payment `id` of `paise` holding his ₹3,000.00 share of the ₹6,000.00 bill.
    const shop = (paise = 300000, id = "e-2") => expense({ id, amount: rupees(paise), bills: [i1(300000)] });
    const withShop = (slice: Slice): Slice => ({ ...slice, expenses: { ...slice.expenses, "e-2": shop() }, peers });

    it("(a) ₹4,000.00 sent without a bill, then Mickey's ₹3,000.00 share of the ₹6,000.00 bill: it adds nothing, never a line below ₹0.00; the ₹5,000.00 Payment is claimed once", () => {
      const slice = sharedOnOrder({ paise: 500000, billed: 100000, share: 300000 });
      expect(line(slice, "i-1")).toEqual({ amount: rupees(0), remark: "Part of bill ₹6,000.00; ₹3,000.00 claimed earlier without a bill" });
      expect(claimed(slice, "e-1")).toBe(500000);
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
      // Nothing more to claim: filing it would be that money again.
      expect(fileBlock(slice, "i-1")).toEqual({ reason: "over_payment", expenseId: "e-1", billIds: ["i-1"] });
    });

    it("(a) ₹2,000.00 sent without a bill on a ₹3,000.00 Order, then a ₹3,000.00 share: the bill claims ₹1,000.00, never more than the share; the higher of Payment and own bills (₹4,000.00) is claimed once", () => {
      const slice = sharedOnOrder({ paise: 300000, billed: 100000, share: 300000 });
      expect(line(slice, "i-1")).toEqual({ amount: rupees(100000), remark: "Part of bill ₹6,000.00; ₹2,000.00 claimed earlier without a bill" });
      expect(claimed(slice, "e-1")).toBe(400000);
    });

    it("(a) a line Claimed without a bill moved onto a ₹3,000.00 Payment holding a ₹3,000.00 share of the ₹6,000.00 bill: filing is stopped past the share and the Payment, never let through on the bill's total", () => {
      const base = leftoverOrder(500000, 300000);
      const moved = run({ ...base, expenses: { ...base.expenses, "e-2": shop() }, peers }, { type: "MoveBill", billId: "n-1", toExpenseId: "e-2" }).slice;
      const filing = onClaim(moved, ["n-1"], "c-1", "draft");
      expect(fileBlock(filing, "i-1")).toEqual({ reason: "over_payment", expenseId: "e-2", billIds: ["i-1"] });
    });

    it("(a, d) the share said while the bill is on a Draft Claim beside a sent line: its line moves ₹2,000.00 to ₹0.00, listed", () => {
      const slice = sharedOnOrder({ paise: 500000, billed: 100000, share: null, status: "draft" });
      expect(line(slice, "i-1").amount).toEqual(rupees(200000));
      const { decision } = run(slice, { type: "SetBillShare", billId: "i-1", share: rupees(300000) });
      expect(decision.ok && decision.events).toEqual([
        { type: "BillShareSet", billId: "i-1", expenseId: "e-1", share: rupees(300000), was: null },
        { type: "DraftLineChanged", billId: "i-1", expenseId: "e-1", claimId: "c-2", from: rupees(200000), to: rupees(0) },
      ]);
    });

    it("(a) sent at a share with ₹2,000.00 covered: SubmitClaim keeps the cover read at the share, and the sent line stays ₹1,000.00 whatever the Payment does after", () => {
      const drafted = sharedOnOrder({ paise: 300000, billed: 100000, share: 300000, status: "draft" });
      const slice: Slice = { ...drafted, claims: { ...drafted.claims, "c-2": { ...drafted.claims!["c-2"]!, name: "2026/December2" } } };
      const sent = run(slice, { type: "SubmitClaim", claimId: "c-2", submittedOn: "2026-11-22" });
      expect(sent.decision.ok && sent.decision.events).toContainEqual({ type: "CoverSent", billId: "i-1", expenseId: "e-1", amount: rupees(200000) });
      for (const paise of [100000, 900000]) {
        const paid = run(sent.slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) });
        expect(paid.decision.ok).toBe(true);
        expect(line(paid.slice, "i-1").amount).toEqual(rupees(100000));
      }
    });

    // Dexter's copy x-9 of the same bill on his own Payment e-d, no share said, so the shares do not fit and a pick is open.
    const withDexter = (slice: Slice): Slice => ({
      ...slice,
      expenses: { ...slice.expenses, "e-d": expense({ id: "e-d", claimantId: "dexter", amount: rupees(300000), bills: [bill({ id: "x-9", kind: "invoice", amount: rupees(600000), billNo: "SI-60", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 61 })] }) },
    });

    it("an admin who holds a copy decides who claims it, either copy (owner E2, 28 Dec 2026); a holder who is not an admin is refused", () => {
      const base = withDexter(sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, status: "draft" }));
      const mickeyAdmin: Actor = { ...mickey, roles: ["claimant", "admin"], via: "session" };
      // his own copy, then Dexter's (the holders are the bill's other copies)
      expect(run({ ...base, holders: [{ billId: "x-9", claimantId: "dexter" }] }, { type: "PickWhoClaims", billId: "i-1" }, [], mickeyAdmin).decision.ok).toBe(true);
      expect(run({ ...base, holders: [{ billId: "i-1", claimantId: mickey.claimantId }] }, { type: "PickWhoClaims", billId: "x-9" }, [], mickeyAdmin).decision.ok).toBe(true);
      // Mickey, holding a copy and no admin, never decides
      expect(run({ ...base, holders: [{ billId: "x-9", claimantId: "dexter" }] }, { type: "PickWhoClaims", billId: "i-1" }, [], mickey).decision).toEqual({ ok: false, reason: "forbidden" });
    });

    it("ES15: chosen again (owner, 28 Dec 2026): Mickey picked, then Dexter; Dexter claims the whole bill, Mickey is passed over and off his Draft Claim", () => {
      const slice = { ...withDexter(sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, status: "draft" })), holders: [{ billId: "x-9", claimantId: "dexter" }] };
      const first = run(slice, { type: "PickWhoClaims", billId: "i-1" }, [], minnie).slice;
      expect(claimed(first, "e-1")).toBe(700000); // Mickey claims the whole ₹6,000.00 bill once
      const { decision, slice: after } = run({ ...first, holders: [{ billId: "i-1", claimantId: mickey.claimantId }] }, { type: "PickWhoClaims", billId: "x-9" }, [], minnie);
      expect(decision.ok && decision.events).toEqual([
        { type: "PickedToClaim", billId: "x-9", expenseId: "e-d" },
        { type: "BillRemovedFromClaim", billId: "i-1", expenseId: "e-1" },
        { type: "BillPassedOver", billId: "i-1", expenseId: "e-1", pickedBillId: "x-9", offDraft: true },
        // the first pick cleared his ₹3,000.00 share, so his ₹4,000.00 sent line now claims ₹4,000.00 of the whole bill
        { type: "ClaimedOnSentLine", billId: "i-1", expenseId: "e-1", amount: rupees(400000), sentLine: rupees(400000) },
        expect.objectContaining({ type: "DraftClaimRemoved", claimId: "c-2" }),
      ]);
      // Mickey's share, cleared by the first pick, stays cleared.
      expect(after.expenses["e-1"]!.bills.find((b) => b.id === "i-1")).toMatchObject({ pickedInstead: "x-9", share: null });
      // Dexter claims the whole ₹6,000.00 bill; Mickey's copy, off every Draft Claim, claims none of it (passed over).
      expect(claimable(after.expenses["e-d"]!, "x-9").amount).toEqual(rupees(600000));
      expect(after.expenses["e-1"]!.bills.find((b) => b.id === "i-1")).toMatchObject({ claim: null, claimId: null });
      expect(after.expenses["e-d"]!.bills.find((b) => b.id === "x-9")!.pickedInstead ?? null).toBeNull();
      // chosen again for the one who claims now: nothing to change
      expect(run({ ...after, holders: [{ billId: "i-1", claimantId: mickey.claimantId }] }, { type: "PickWhoClaims", billId: "x-9" }, [], minnie).decision).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("ES15: chosen again with a third holder passed over already: Courage now points at the new pick, with no new notice and no new line", () => {
      const courage = expense({ id: "e-c", claimantId: "courage", amount: rupees(600000), bills: [bill({ id: "y-7", kind: "invoice", amount: rupees(600000), billNo: "SI-60", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 62 })] });
      const base = withDexter(sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, status: "draft" }));
      const three = { ...base, expenses: { ...base.expenses, "e-c": courage } };
      const first = run({ ...three, holders: [{ billId: "x-9", claimantId: "dexter" }, { billId: "y-7", claimantId: "courage" }] }, { type: "PickWhoClaims", billId: "i-1" }, [], minnie).slice;
      const told = { ...first, expenses: { ...first.expenses, "e-c": { ...first.expenses["e-c"]!, bills: first.expenses["e-c"]!.bills.map((b) => ({ ...b, pickNotice: null })) } } }; // Courage read it
      const { decision, slice: after } = run({ ...told, holders: [{ billId: "i-1", claimantId: mickey.claimantId }, { billId: "y-7", claimantId: "courage" }] }, { type: "PickWhoClaims", billId: "x-9" }, [], minnie);
      if (!decision.ok) throw new Error("expected the pick");
      const ofCourage = decision.events.filter((e) => "expenseId" in e && e.expenseId === "e-c");
      expect(ofCourage).toEqual([{ type: "BillPassedOver", billId: "y-7", expenseId: "e-c", pickedBillId: "x-9", again: true }]);
      expect(after.expenses["e-c"]!.bills[0]).toMatchObject({ pickedInstead: "x-9", pickNotice: null });
    });

    it("(b, d) an admin picks Mickey's copy on a Draft Claim, his ₹3,000.00 share cleared: he claims the whole bill once, ₹6,000.00 less the ₹4,000.00 sent without a bill; the move ₹0.00 to ₹2,000.00 is listed", () => {
      const slice = { ...withDexter(sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, status: "draft" })), holders: [{ billId: "x-9", claimantId: "dexter" }] };
      const { decision, slice: after } = run(slice, { type: "PickWhoClaims", billId: "i-1" }, [], minnie);
      expect(decision.ok && decision.events).toEqual([
        { type: "BillShareSet", billId: "i-1", expenseId: "e-1", share: null, was: rupees(300000) },
        { type: "PickedToClaim", billId: "i-1", expenseId: "e-1", shareCleared: rupees(300000) },
        { type: "BillPassedOver", billId: "x-9", expenseId: "e-d", pickedBillId: "i-1" },
        { type: "DraftLineChanged", billId: "i-1", expenseId: "e-1", claimId: "c-2", from: rupees(0), to: rupees(200000) },
      ]);
      expect(line(after, "i-1")).toEqual({ amount: rupees(200000), remark: "Bill ₹6,000.00; ₹4,000.00 claimed earlier without a bill" });
      // ₹1,000.00 + ₹4,000.00 sent and ₹2,000.00: the ₹1,000.00 bill and the whole ₹6,000.00 bill, each once.
      expect(claimed(after, "e-1")).toBe(700000);
    });

    it("(b) Dexter picked instead: Mickey's covered copy comes off his Draft Claim, listed; his sent lines Claimed without a bill stay as sent, and the ₹3,000.00 of the bill they already claim is listed, as Don't claim it lists it", () => {
      const slice = { ...withDexter(sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, status: "draft" })), holders: [{ billId: "i-1", claimantId: mickey.claimantId }] };
      const { decision, slice: after } = run(slice, { type: "PickWhoClaims", billId: "x-9" }, [], minnie);
      expect(decision.ok && decision.events).toEqual([
        { type: "PickedToClaim", billId: "x-9", expenseId: "e-d" },
        { type: "BillRemovedFromClaim", billId: "i-1", expenseId: "e-1" },
        { type: "BillPassedOver", billId: "i-1", expenseId: "e-1", pickedBillId: "x-9", offDraft: true },
        { type: "ClaimedOnSentLine", billId: "i-1", expenseId: "e-1", amount: rupees(300000), sentLine: rupees(400000) },
        expect.objectContaining({ type: "DraftClaimRemoved", claimId: "c-2" }),
      ]);
      expect([line(after, "b-2").amount, line(after, "n-1").amount, line(after, "i-1").amount]).toEqual([rupees(100000), rupees(400000), rupees(0)]);
      expect(claimed(after, "e-1")).toBe(500000);
    });

    it("(c, d) the Payment corrected under a sent line and a shared bill on a Draft Claim: the sent lines never change; the draft line follows what is left, never past the share, each move listed", () => {
      let slice = sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, status: "draft" });
      const steps: [number, number, number][] = [
        [700000, 0, 200000], // ₹7,000.00 paid: ₹1,000.00 of the share covered, ₹2,000.00 claimed
        [900000, 200000, 300000], // ₹9,000.00: nothing covered, the whole share and never more; ₹1,000.00 open
        [500000, 300000, 0], // back to ₹5,000.00: covered whole again
      ];
      for (const [paise, from, to] of steps) {
        const { decision, slice: after } = run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) });
        expect(decision.ok && decision.events.filter((e) => e.type === "DraftLineChanged")).toEqual([{ type: "DraftLineChanged", billId: "i-1", expenseId: "e-1", claimId: "c-2", from: rupees(from), to: rupees(to) }]);
        expect([line(after, "b-2").amount, line(after, "n-1").amount]).toEqual([rupees(100000), rupees(400000)]);
        expect(line(after, "i-1").amount!.paise).toBeLessThanOrEqual(300000);
        slice = after;
      }
      expect(openOf(run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(900000) }).slice, "e-1")).toEqual(rupees(100000));
    });

    it("(c) the Payment corrected on a shop Expense whose shared bill is on a sent Claim at its share: the sent line stays the share", () => {
      const slice = onClaim({ newIds: [], expenses: { "e-1": shop(300000, "e-1") } }, ["i-1"], "c-1", "submitted");
      for (const paise of [250000, 350000]) {
        const { decision, slice: after } = run(slice, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) });
        expect(decision.ok).toBe(true);
        expect(line(after, "i-1").amount).toEqual(rupees(300000));
      }
    });

    it("a shared bill returned: Mickey's ₹3,000.00 share comes back to him, never the ₹6,000.00 bill", () => {
      const { decision } = run({ newIds: [], expenses: { "e-1": shop(300000, "e-1") } }, { type: "ReturnBill", billId: "i-1" }, ["r-1"]);
      expect(decision.ok && decision.events).toContainEqual({ type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "i-1", amount: rupees(300000), reason: "returned" });
    });

    it("a shared bill returned on Mickey's copy: Dexter's copy never changes, and the result lists that Dexter holds the bill too, so nobody is left unaware", () => {
      const slice: Slice = { newIds: [], expenses: { "e-2": shop() }, peers: { "i-1": [...peers["i-1"], { claimantId: "pluto", payback: false, merged: true }] } };
      const { decision, slice: after } = run(slice, { type: "ReturnBill", billId: "i-1" }, ["r-1"]);
      expect(decision.ok && decision.events).toContainEqual({ type: "SharedBillReturned", billId: "i-1", expenseId: "e-2", claimantIds: ["dexter"] });
      // The whole share back by a partial refund is the same return, listed the same.
      const rest = run(slice, { type: "ExpectRefund", reason: "partial", billId: "i-1", amount: rupees(300000) }, ["r-1"]).decision;
      expect(rest.ok && rest.events).toContainEqual({ type: "SharedBillReturned", billId: "i-1", expenseId: "e-2", claimantIds: ["dexter"] });
      expect(Object.keys(after.expenses)).toEqual(["e-2"]);
    });

    // Round 2 (22 Dec 2026): the share is the bill's own part wherever its total moves money.

    it("Mickey moves his ₹3,000.00 share of the ₹6,000.00 bill into his ₹5,000.00 Order still expecting ₹5,000.00: the expected bill waits for ₹2,000.00, never used up", () => {
      const { decision, slice } = run(withShop(order(500000)), { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(200000) });
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
    });

    it("moved back out again: the Order expects its ₹5,000.00 again, never ₹6,000.00", () => {
      const into = run(withShop(order(500000)), { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" }).slice;
      const { decision, slice: back } = run(into, { type: "MoveBill", billId: "i-1", toExpenseId: "e-2" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(500000) });
      expect(back.expenses["e-1"]!.bills.find((b) => b.id === "b-1")!.amount).toEqual(rupees(500000));
      // Each Payment again what it was: the Order waits for its ₹5,000.00, the shop claims the ₹3,000.00 share, nothing open.
      expect([openOf(back, "e-1"), openOf(back, "e-2")]).toEqual([rupees(0), rupees(0)]);
      expect(claimable(back.expenses["e-2"]!, "i-1").amount).toEqual(rupees(300000));
    });

    it("moved into the Order whose ₹4,000.00 line Claimed without a bill is on no sent Claim: the line is lowered by the share to ₹1,000.00, never used up", () => {
      const { decision, slice } = run(withShop(leftoverOrder(500000, 100000)), { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(100000) });
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
    });

    it("the shared bill's total corrected ₹6,000.00 to ₹7,000.00, the share still ₹3,000.00: no line Claimed without a bill is cut", () => {
      const s0 = sharedOnOrder({ paise: 500000, billed: 100000, share: 300000, linesSent: false });
      const slice: Slice = { ...s0, expenses: { "e-1": { ...s0.expenses["e-1"]!, amount: rupees(800000) } } };
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
      const after = run(slice, { type: "CorrectBill", billId: "i-1", amount: rupees(700000) }).slice;
      expect(line(after, "n-1").amount).toEqual(rupees(400000));
      expect(openOf(after, "e-1")).toEqual(rupees(0));
    });

    it("an Order expecting ₹2,000.00 beside a ₹3,000.00 share; the bill's total corrected ₹6,000.00 to ₹2,500.00 (the share no longer counts): the expected bill grows by ₹500.00 only", () => {
      const o = order(500000);
      const e = o.expenses["e-1"]!;
      const slice: Slice = { ...o, expenses: { "e-1": { ...e, bills: [...e.bills.map((b) => ({ ...b, amount: rupees(200000) })), i1(300000)] } }, peers };
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
      const after = run(slice, { type: "CorrectBill", billId: "i-1", amount: rupees(250000) }).slice;
      expect(openOf(after, "e-1")).toEqual(rupees(0));
    });

    it("a ₹3,000.00 bill beside the ₹4,000.00 line Claimed without a bill sent on the ₹5,000.00 Payment, the Claim recalled: the line is lowered to ₹1,000.00 as on a draft, listed, never a draft asking more than the Payment", () => {
      const s0 = sharedOnOrder({ paise: 500000, billed: 100000, share: null });
      const slice: Slice = { ...s0, expenses: { "e-1": { ...s0.expenses["e-1"]!, bills: s0.expenses["e-1"]!.bills.map((b) => (b.id === "i-1" ? { ...b, amount: rupees(300000) } : b)) } }, peers: {} };
      expect(line(slice, "i-1").amount).toEqual(rupees(0));
      const { decision, slice: after } = run(slice, { type: "RecallClaim", claimId: "c-1" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(100000) });
      expect([line(after, "b-2").amount, line(after, "n-1").amount, line(after, "i-1").amount]).toEqual([rupees(100000), rupees(100000), rupees(300000)]);
      expect(claimed(after, "e-1")).toBe(500000);
      expect(openOf(after, "e-1")).toEqual(rupees(0));
    });

    it("the whole ₹6,000.00 bill moved in used up the ₹4,000.00 line Claimed without a bill on a Draft Claim; Mickey then says his ₹3,000.00 share: the ₹1,000.00 now free comes back on the line, listed", () => {
      const base = onClaim(leftoverOrder(500000, 100000), ["b-2", "n-1"], "c-1", "draft");
      const whole: Slice = { ...base, expenses: { ...base.expenses, "e-2": expense({ id: "e-2", amount: rupees(300000), bills: [i1(null)] }) }, peers };
      const moved = run(whole, { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" }).slice;
      expect(moved.expenses["e-1"]!.bills.find((b) => b.id === "n-1")!.cancelled).toBe(true);
      const { decision, slice } = run(moved, { type: "SetBillShare", billId: "i-1", share: rupees(300000) });
      expect(decision.ok && decision.events).toEqual(
        expect.arrayContaining([
          { type: "ExpectedBillReopened", billId: "n-1", expenseId: "e-1" },
          { type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(100000) },
        ]),
      );
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
      expect(claimed(slice, "e-1")).toBe(500000);
      // Back on the Draft Claim it was used up off, beside its Order's ₹1,000.00 bill, listed: never left off every Claim.
      expect(decision.ok && decision.events).toContainEqual({ type: "BillAddedToClaim", billId: "n-1", expenseId: "e-1", claimId: "c-1" });
      expect(slice.expenses["e-1"]!.bills.find((b) => b.id === "n-1")).toMatchObject({ claim: "draft", claimId: "c-1" });
    });

    it("Mickey's ₹3,000.00 share of the ₹6,000.00 bill moved onto his ₹3,000.00 cash entry: the share goes with the document onto the entry's No bill, listed; it claims ₹3,000.00, never the whole bill", () => {
      const slice: Slice = { newIds: [], expenses: { "e-2": cashEntry(300000), "e-3": shop(300000, "e-3") }, peers };
      const { decision, slice: after } = run(slice, { type: "MoveBill", billId: "i-1", toExpenseId: "e-2" });
      expect(decision.ok && decision.events).toContainEqual({ type: "BillShareSet", billId: "x-1", expenseId: "e-2", share: rupees(300000), was: null });
      expect(decision.ok && decision.events).toContainEqual(expect.objectContaining({ type: "DocumentUnlinked", over: null }));
      expect(claimable(after.expenses["e-2"]!, "x-1").amount).toEqual(rupees(300000));
      expect(openOf(after, "e-2")).toEqual(rupees(0));
    });

    // What each live Bill of `id` claims, by Bill.
    const lines = (slice: Slice, id = "e-1") => Object.fromEntries(slice.expenses[id]!.bills.filter((b) => !b.cancelled).map((b) => [b.id, claimable(slice.expenses[id]!, b.id).amount?.paise]));

    it("Minnie picks Mickey's copy (his ₹3,000.00 share of the ₹6,000.00 bill moved into his ₹5,000.00 Order still expecting ₹2,000.00): the share cleared moves what the Payment covers as Mickey clearing it himself does, listed", () => {
      const into = run(withShop(order(500000)), { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" }).slice;
      const himself = run(into, { type: "SetBillShare", billId: "i-1", share: null });
      const picked = run({ ...withDexter(into), holders: [{ billId: "x-9", claimantId: "dexter" }] }, { type: "PickWhoClaims", billId: "i-1" }, [], minnie);
      expect(picked.decision.ok && picked.decision.events).toContainEqual({ type: "BillCancelled", billId: "b-1", expenseId: "e-1", reason: "used_up" });
      expect(lines(picked.slice)).toEqual(lines(himself.slice));
      // The bill, the higher, claimed: ₹1,000.00 past the ₹5,000.00 Payment, as Mickey clearing it leaves it.
      expect(openOf(picked.slice, "e-1")).toEqual(openOf(himself.slice, "e-1"));
      expect(openOf(picked.slice, "e-1")).toEqual(rupees(-100000));
    });

    it("Mickey's share lowered to or below the ₹2,000.00 already back on it: refused, as a partial refund past it is; above it, the Open amount never says more than is truly open", () => {
      const o = order(500000);
      const w1 = bill({ id: "w-1", kind: "invoice", amount: rupees(200000), billNo: "SI-61", billDate: "2026-11-20", fulfilledOn: "2026-11-20", paperlessId: 62 });
      const slice: Slice = { ...o, expenses: { "e-1": { ...o.expenses["e-1"]!, bills: [i1(300000), w1] } }, peers };
      const refunded = run(slice, { type: "ExpectRefund", reason: "partial", billId: "i-1", amount: rupees(200000) }, ["r-1"]).slice;
      for (const paise of [100000, 200000]) expect(run(refunded, { type: "SetBillShare", billId: "i-1", share: rupees(paise) }).decision).toEqual({ ok: false, reason: "validation", field: "share" });
      const { decision, slice: after } = run(refunded, { type: "SetBillShare", billId: "i-1", share: rupees(250000) });
      expect(decision.ok).toBe(true);
      // ₹5,000.00 paid = ₹2,000.00 (w-1) + ₹500.00 (the share less what came back) + ₹2,000.00 back: ₹500.00 open, never more.
      expect(openOf(after, "e-1")).toEqual(rupees(50000));
      expect(claimed(after, "e-1") + 200000 + openOf(after, "e-1")!.paise).toBe(500000);
    });

    it("recall then share said, or share said then recall: the same lines and the same Open amount, whatever the order", () => {
      const sh = onClaim(sharedOnOrder({ paise: 500000, billed: 100000, share: 300000 }), ["i-1"], "c-2", "draft");
      const a = run(run(sh, { type: "RecallClaim", claimId: "c-1" }).slice, { type: "SetBillShare", billId: "i-1", share: rupees(100000) }).slice;
      const b = run(run(sh, { type: "SetBillShare", billId: "i-1", share: rupees(100000) }).slice, { type: "RecallClaim", claimId: "c-1" }).slice;
      expect(lines(a)).toEqual(lines(b));
      expect(lines(a)).toEqual({ "b-2": 100000, "n-1": 300000, "i-1": 100000 });
      expect(openOf(a, "e-1")).toEqual(rupees(0));
      expect(openOf(b, "e-1")).toEqual(rupees(0));
    });

    it("the ₹4,000.00 line Claimed without a bill lowered to ₹1,000.00 on recall, then the ₹5,000.00 Payment corrected down and back up: the line comes back to ₹1,000.00, listed, whatever the order", () => {
      const s0 = sharedOnOrder({ paise: 500000, billed: 100000, share: null });
      const slice: Slice = { ...s0, expenses: { "e-1": { ...s0.expenses["e-1"]!, bills: s0.expenses["e-1"]!.bills.map((b) => (b.id === "i-1" ? { ...b, amount: rupees(300000) } : b)) } }, peers: {} };
      const pay = (s: Slice, paise: number) => run(s, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(paise) });
      const recall = (s: Slice) => run(s, { type: "RecallClaim", claimId: "c-1" });
      const down = recall(pay(slice, 300000).slice).slice;
      const back = pay(down, 500000);
      // Used up by the recall at ₹3,000.00, it is back at ₹1,000.00 and on the Draft Claim beside b-2, listed.
      expect(back.decision.ok && back.decision.events).toEqual(
        expect.arrayContaining([
          { type: "ExpectedBillReopened", billId: "n-1", expenseId: "e-1" },
          { type: "ExpectedBillReduced", billId: "n-1", expenseId: "e-1", amount: rupees(100000) },
          { type: "BillAddedToClaim", billId: "n-1", expenseId: "e-1", claimId: "c-1" },
        ]),
      );
      expect(lines(back.slice)).toEqual(lines(recall(slice).slice));
      expect(openOf(back.slice, "e-1")).toEqual(rupees(0));
      // Up past the Payment the lines stood for: the line stops at its own ₹4,000.00; the rest is open, never claimed by guess.
      const more = pay(recall(slice).slice, 900000).slice;
      expect(lines(more)).toEqual({ "b-2": 100000, "n-1": 400000, "i-1": 300000 });
      expect(openOf(more, "e-1")).toEqual(rupees(100000));
    });

    it("the ₹3,000.00 bill that lowered a draft ₹4,000.00 line Claimed without a bill to ₹1,000.00 moved away: the line comes back to ₹4,000.00, listed; a sent line never changes", () => {
      const base = onClaim(leftoverOrder(500000, 100000), ["b-2", "n-1"], "c-1", "draft");
      const into = run({ ...base, expenses: { ...base.expenses, "e-2": shop() }, peers }, { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" }).slice;
      expect(lines(into)).toEqual({ "b-2": 100000, "n-1": 100000, "i-1": 300000 });
      const { decision, slice } = run(into, { type: "MoveBill", billId: "i-1", toExpenseId: "e-2" });
      expect(decision.ok && decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "n-1", expenseId: "e-1", amount: rupees(400000) });
      expect(lines(slice)).toEqual({ "b-2": 100000, "n-1": 400000 });
      expect(openOf(slice, "e-1")).toEqual(rupees(0));
      // The same with n-1 sent: it stays ₹4,000.00 throughout, the ₹3,000.00 bill covered instead.
      const sentBase = onClaim(leftoverOrder(500000, 100000), ["b-2", "n-1"], "c-1", "submitted");
      const sentInto = run({ ...sentBase, expenses: { ...sentBase.expenses, "e-2": shop() }, peers }, { type: "MoveBill", billId: "i-1", toExpenseId: "e-1" }).slice;
      const out = run(sentInto, { type: "MoveBill", billId: "i-1", toExpenseId: "e-2" });
      expect(out.decision.ok && out.decision.events.filter((e) => "billId" in e && e.billId === "n-1")).toEqual([]);
    });

    it("a person's own ₹2,000.00 typed on the line Claimed without a bill is theirs: no later change raises it past that", () => {
      const typed = run(leftoverOrder(500000, 100000), { type: "CorrectBill", billId: "n-1", amount: rupees(200000) }).slice;
      expect(lines(typed)).toEqual({ "b-2": 100000, "n-1": 200000 });
      expect(lines(run(typed, { type: "CorrectExpense", expenseId: "e-1", amount: rupees(600000) }).slice)).toEqual({ "b-2": 100000, "n-1": 200000 });
    });

    it("the recall lowers a Claim's only line, the line Claimed without a bill, to nothing: it is used up and the empty Draft Claim goes with it, both listed", () => {
      const base = onClaim(leftoverOrder(500000, 100000), ["n-1"], "c-1", "submitted");
      const e = base.expenses["e-1"]!;
      // A ₹4,000.00 bill after it: it would be covered whole, so the line is lowered instead, all of it.
      const slice: Slice = { ...base, expenses: { "e-1": { ...e, bills: [...e.bills, { ...i1(null), amount: rupees(400000) }] } } };
      const { decision, slice: after } = run(slice, { type: "RecallClaim", claimId: "c-1" });
      expect(decision.ok && decision.events).toEqual(
        expect.arrayContaining([
          { type: "BillCancelled", billId: "n-1", expenseId: "e-1", reason: "used_up" },
          expect.objectContaining({ type: "DraftClaimRemoved", claimId: "c-1" }),
        ]),
      );
      expect(after.claims?.["c-1"]).toBeUndefined();
      expect(Object.values(after.expenses).flatMap((x) => x.bills).filter((b) => b.claimId === "c-1")).toEqual([]);
    });

    it("Mickey records his copy of the shared bill as returned: the result names Dexter and Courage, holding it too; their copies never change (each is told by an Attention item, reminders)", () => {
      const copy = (id: string, expenseId: string, claimantId: string) => expense({ id: expenseId, claimantId, amount: rupees(300000), bills: [{ ...i1(300000), id, paperlessId: 61 }] });
      const holders = [
        { claimantId: "dexter", payback: false, share: rupees(300000) },
        { claimantId: "courage", payback: false },
        { claimantId: "pluto", payback: false, merged: true as const }, // merged into Mickey's: no longer theirs
      ];
      const slice: Slice = { newIds: [], expenses: { "e-2": shop(), "e-d": copy("x-9", "e-d", "dexter"), "e-c": copy("x-8", "e-c", "courage") }, peers: { "i-1": holders } };
      const { decision, slice: after } = run(slice, { type: "ReturnBill", billId: "i-1" }, ["r-1"]);
      expect(decision.ok && decision.events).toContainEqual({ type: "SharedBillReturned", billId: "i-1", expenseId: "e-2", claimantIds: ["dexter", "courage"] });
      for (const e of ["e-d", "e-c"]) expect(after.expenses[e]).toBe(slice.expenses[e]);
    });

    it("₹4,000.00 expected back on Mickey's ₹3,000.00 share: refused past the share; the whole share back is a return of the rest, never a line below ₹0.00", () => {
      const slice: Slice = { newIds: [], expenses: { "e-2": shop() }, peers };
      expect(run(slice, { type: "ExpectRefund", reason: "partial", billId: "i-1", amount: rupees(400000) }, ["r-1"]).decision.ok).toBe(false);
      const { slice: after } = run(slice, { type: "ExpectRefund", reason: "partial", billId: "i-1", amount: rupees(100000) }, ["r-1"]);
      expect(claimable(after.expenses["e-2"]!, "i-1").amount).toEqual(rupees(200000));
      expect(run(after, { type: "ExpectRefund", reason: "partial", billId: "i-1", amount: rupees(250000) }, ["r-2"]).decision.ok).toBe(false);
      const rest = run(after, { type: "ExpectRefund", reason: "partial", billId: "i-1", amount: rupees(200000) }, ["r-2"]).decision;
      expect(rest.ok && rest.events).toContainEqual({ type: "RefundExpected", refundId: "r-2", expenseId: "e-2", billId: "i-1", amount: rupees(200000), reason: "returned" });
    });

    // Fix round 4 (22 Dec 2026): a lowered line Claimed without a bill comes back up to what it was made at or a person typed.
    describe("a lowered line comes back", () => {
      // A ₹6,000.00 Order with no expected bill left: a delivered ₹2,000.00 bill w-1 and the ₹4,000.00 rest Claimed without a
      // bill by the Order itself (n-9, its own source), both on a Draft Claim.
      const selfNamed = () => {
        const o = order(600000);
        const w1 = bill({ id: "w-1", kind: "invoice", amount: rupees(200000), billNo: "SI-61", billDate: "2026-11-19", fulfilledOn: "2026-11-19", paperlessId: 62 });
        const closed = run({ ...o, expenses: { "e-1": { ...o.expenses["e-1"]!, bills: [w1] } } }, { type: "CloseOrder", expenseId: "e-1", choice: "claim_without_bill" }, ["n-9"]).slice;
        return onClaim(closed, ["w-1", "n-9"], "c-1", "draft");
      };
      const moveTo = (slice: Slice, toExpenseId: string) => run(slice, { type: "MoveBill", billId: "i-1", toExpenseId });

      it("the Order's own ₹4,000.00 line (no expected bill) lowered to ₹1,000.00 by Mickey's ₹3,000.00 share moved in: moved out, or the share lowered to ₹1,000.00, the line comes back, listed, as one claimed for an expected bill does", () => {
        const base = selfNamed();
        expect(lines(base)).toEqual({ "w-1": 200000, "n-9": 400000 });
        const into = moveTo(withShop(base), "e-1").slice;
        expect(lines(into)).toEqual({ "w-1": 200000, "n-9": 100000, "i-1": 300000 });
        const out = moveTo(into, "e-2");
        expect(out.decision.ok && out.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "n-9", expenseId: "e-1", amount: rupees(400000) });
        expect(lines(out.slice)).toEqual({ "w-1": 200000, "n-9": 400000 });
        expect(openOf(out.slice, "e-1")).toEqual(rupees(0));
        const lowered = run(into, { type: "SetBillShare", billId: "i-1", share: rupees(100000) }).slice;
        expect(lines(lowered)).toEqual({ "w-1": 200000, "n-9": 300000, "i-1": 100000 });
        expect(openOf(lowered, "e-1")).toEqual(rupees(0));
      });

      it("Mickey typed ₹5,000.00 on his ₹4,000.00 line (Payment corrected to ₹6,000.00), then his ₹3,000.00 share moved in and out: the line is back at the ₹5,000.00 he typed, never capped at the ₹4,000.00 expected bill", () => {
        const up = run(onClaim(leftoverOrder(500000, 100000), ["b-2", "n-1"], "c-1", "draft"), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(600000) }).slice;
        const typed = run(up, { type: "CorrectBill", billId: "n-1", amount: rupees(500000) }).slice;
        expect(lines(typed)).toEqual({ "b-2": 100000, "n-1": 500000 });
        const into = moveTo(withShop(typed), "e-1").slice;
        expect(lines(into)).toEqual({ "b-2": 100000, "n-1": 200000, "i-1": 300000 });
        const out = moveTo(into, "e-2");
        expect(out.decision.ok && out.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "n-1", expenseId: "e-1", amount: rupees(500000) });
        expect(lines(out.slice)).toEqual({ "b-2": 100000, "n-1": 500000 });
        expect(openOf(out.slice, "e-1")).toEqual(rupees(0));
      });

      it("a line typed down to ₹2,000.00 before this deploy, kept by the migration as its own amount: a What for edit never raises it", () => {
        const base = leftoverOrder(500000, 100000);
        const e = base.expenses["e-1"]!;
        const kept: Slice = { ...base, expenses: { "e-1": { ...e, bills: e.bills.map((b) => (b.id === "n-1" ? { ...b, amount: rupees(200000), personAmount: rupees(200000) } : b)) } } };
        const { decision, slice } = run(kept, { type: "CorrectExpense", expenseId: "e-1", whatFor: "Solder and flux" });
        expect(decision.ok && decision.events).toEqual([expect.objectContaining({ type: "ExpenseCorrected" })]);
        expect(lines(slice)).toEqual({ "b-2": 100000, "n-1": 200000 });
      });

      it("an admin moves Mickey's ₹3,000.00 share of the bill Dexter holds too out of his Order: the admin's command never raises Mickey's ₹1,000.00 line; Mickey's own next command does, listed to him", () => {
        const into = moveTo(withShop(onClaim(leftoverOrder(500000, 100000), ["b-2", "n-1"], "c-1", "draft")), "e-1").slice;
        expect(lines(into)).toEqual({ "b-2": 100000, "n-1": 100000, "i-1": 300000 });
        const moved = run(into, { type: "MoveBill", billId: "i-1", toExpenseId: "e-2" }, [], minnie);
        expect(moved.decision.ok && moved.decision.events).toEqual([{ type: "BillMoved", billId: "i-1", fromExpenseId: "e-1", toExpenseId: "e-2" }]);
        expect(lines(moved.slice)).toEqual({ "b-2": 100000, "n-1": 100000 });
        expect(openOf(moved.slice, "e-1")).toEqual(rupees(300000)); // open, never lost
        const own = run(moved.slice, { type: "CorrectExpense", expenseId: "e-1", whatFor: "Solder and flux" });
        expect(own.decision.ok && own.decision.events).toContainEqual({ type: "ExpectedBillIncreased", billId: "n-1", expenseId: "e-1", amount: rupees(400000) });
        expect(openOf(own.slice, "e-1")).toEqual(rupees(0));
      });
    });

    it("Dexter's picked copy returned while Mickey's is passed over: Mickey keeps \"pick ended\", never overwritten, and his copy's money never changes", () => {
      const passed: Slice = {
        newIds: [],
        expenses: { "e-2": expense({ id: "e-2", amount: rupees(300000), bills: [{ ...i1(300000), pickedInstead: "x-9", pickNotice: "passed_over" }] }), ...withDexter({ newIds: [], expenses: {} }).expenses },
        peers: { "x-9": [{ claimantId: mickey.claimantId, payback: false, share: rupees(300000) }] },
        passedOver: [{ billId: "i-1", expenseId: "e-2", claimantId: mickey.claimantId, pickedBillId: "x-9" }],
      };
      const { decision, slice } = run(passed, { type: "ReturnBill", billId: "x-9" }, ["r-1"], { ...mickey, claimantId: "dexter" });
      expect(decision.ok && decision.events.filter((e) => "billId" in e && e.billId === "i-1")).toEqual([{ type: "PickEnded", billId: "i-1", expenseId: "e-2", claimantId: mickey.claimantId, pickedBillId: "x-9" }]);
      expect(slice.expenses["e-2"]!.bills[0]).toMatchObject({ pickNotice: "pick_ended", amount: rupees(600000), share: rupees(300000) });
    });
  });
});

// Review of 20c9679: one rule from a Claim line's facts to what the build and NameBillFiles' clash check read.
describe("claimLine", () => {
  const facts = { billId: "b-1", kind: "invoice" as const, description: null, whatFor: "Solder", amount: { paise: 9_000, currency: "INR" as const }, remark: null, billNo: "7", billDate: "2026-12-02", paidOn: "2026-12-03", vendor: "Duckburg Hardware", payee: "Donald", payback: false, fileName: "Club Kit" };
  it("what: the bill's description, else the What for; person: the payee only on a Payback; the purpose and file name as given", () => {
    expect(claimLine(facts, "Robotics")).toEqual({ billId: "b-1", kind: "invoice", what: "Solder", amount: facts.amount, remark: null, billNo: "7", billDate: "2026-12-02", paidOn: "2026-12-03", purpose: "Robotics", vendor: "Duckburg Hardware", person: null, fileName: "Club Kit" });
    expect(claimLine({ ...facts, description: "Solder wire", payback: true }, null)).toMatchObject({ what: "Solder wire", person: "Donald", purpose: null });
  });
  it("a line with no kind or no What for is never on a draft: it throws", () => {
    expect(() => claimLine({ ...facts, kind: null }, null)).toThrow();
    expect(() => claimLine({ ...facts, whatFor: " " }, null)).toThrow();
  });
});
