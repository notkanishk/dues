import { describe, expect, it } from "vitest";
import { type Actor, apply, type Command, decide, deriveExpense, type Event, type ExpenseState, MAKERSPACE, NO_LINKS, partsOf, type Slice } from "./core";

// Payment parts (owner P1, 28 Dec 2026; private design note D1–D5): one Payment paid in several goes. Pure core, no
// database. Mickey pays Sample Tools ₹3,000.00 on Mon 15 Dec by UPI and ₹3,000.00 on Fri 19 Dec by card for one
// ₹6,000.00 bill. Expected values are written by hand from the design's example.

const mickey: Actor = { claimantId: "00000000-0000-7000-8000-00000000000a", roles: ["claimant"], via: "session" };
const now = new Date("2026-12-28T06:00:00Z");
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const links = { ...NO_LINKS, paymentMethods: { "pm-upi": { archived: false }, "pm-card": { archived: false }, "pm-old": { archived: true } } };

const run = (slice: Slice, command: Command, newIds: string[] = []) => {
  const decision = decide({ ...slice, newIds }, command, mickey, now);
  return { decision, slice: decision.ok ? decision.events.reduce(apply, { ...slice, newIds }) : slice };
};
const events = (slice: Slice, command: Command, newIds: string[] = []) => {
  const { decision } = run(slice, command, newIds);
  if (!decision.ok) throw new Error(`expected Ok, got ${JSON.stringify(decision)}`);
  return decision.events;
};
/** E-213 (e-1): ₹3,000.00 to Sample Tools on 15 Dec by UPI, its one bill to come (b-1) waiting for the whole Payment. */
const paid = (paise = 300000, expenseId = "e-1", billId = "b-1", paidOn = "2026-12-15", paymentMethodId = "pm-upi"): Slice => {
  const logged = decide({ newIds: [expenseId, billId], expenses: {}, links }, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn, payee: "Sample Tools", whatFor: "Drill bits", paymentMethodId }, mickey, now);
  if (!logged.ok) throw new Error("expected Ok");
  const slice = logged.events.reduce(apply, { newIds: [], expenses: {} } as Slice);
  return { ...slice, expenses: { [expenseId]: { ...slice.expenses[expenseId]!, proofs: [] } }, links }; // as the loader gives it
};
const typed = (amount = 300000, paidOn = "2026-12-19", paymentMethodId: string | null = "pm-card") => ({ type: "AddPart", expenseId: "e-1", amount: rupees(amount), paidOn, paymentMethodId }) as const;
const e1 = (slice: Slice) => slice.expenses["e-1"]!;
const withE1 = (slice: Slice, change: Partial<ExpenseState>): Slice => ({ ...slice, expenses: { ...slice.expenses, "e-1": { ...e1(slice), ...change } } });
/** The slice's Expenses as facts: a restored Expense's "not deleted" and "not removed by a Move" read as never deleted. */
const facts = (slice: Slice) =>
  Object.fromEntries(Object.entries(slice.expenses).map(([id, { deleted, byMoveOf, ...e }]) => [id, { ...e, ...(deleted && { deleted }), ...(byMoveOf && { byMoveOf }) }]));
const total = (expense: ExpenseState) => partsOf(expense).reduce((t, p) => t + p.amount!.paise, 0);

describe("AddPart, typed", () => {
  it("₹3,000.00 paid on 19 Dec by card: the Payment is ₹6,000.00 in 2 goes and its only bill to come follows", () => {
    const { decision, slice } = run(paid(), typed(), ["p-1"]);
    expect(decision).toEqual({
      ok: true,
      jobs: [],
      events: [
        { type: "PartAdded", expenseId: "e-1", partId: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: "pm-card", paid: { from: rupees(300000), to: rupees(600000) } },
        { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(600000) },
      ],
    });
    expect(e1(slice).amount).toEqual(rupees(600000));
    expect(partsOf(e1(slice))).toEqual([
      { id: null, amount: rupees(300000), paidOn: "2026-12-15", paymentMethodId: "pm-upi", fromExpenseId: null, proofs: [], screenshot: null },
      { id: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: "pm-card", fromExpenseId: null, proofs: [], screenshot: null },
    ]);
  });

  it("a ₹6,000.00 bill on ₹3,000.00 paid shows −₹3,000.00; the second part clears it to ₹0.00", () => {
    const billed = withE1(paid(), { bills: [{ ...e1(paid()).bills[0]!, kind: "invoice", amount: rupees(600000), paperlessId: 41, billNo: "ST-9" }] });
    expect(deriveExpense(e1(billed)).openAmount).toEqual(rupees(-300000));
    const { decision, slice } = run(billed, typed(), ["p-1"]);
    expect(decision.ok && decision.events.map((e) => e.type)).toEqual(["PartAdded"]);
    expect(deriveExpense(e1(slice)).openAmount).toEqual(rupees(0));
  });

  it("parts list first, then by day, whatever order they were added in", () => {
    const two = run(run(paid(), typed(100000, "2026-12-20"), ["p-1"]).slice, typed(200000, "2026-12-17"), ["p-2"]).slice;
    expect(partsOf(e1(two)).map((p) => [p.id, p.paidOn])).toEqual([[null, "2026-12-15"], ["p-2", "2026-12-17"], ["p-1", "2026-12-20"]]);
  });

  it("is refused: nothing paid, a future day, another person's method, an archived one, an unknown amount", () => {
    expect(run(paid(), typed(0), ["p-1"]).decision).toEqual({ ok: false, reason: "validation", field: "amount" });
    expect(run(paid(), typed(300000, "2026-12-29"), ["p-1"]).decision).toEqual({ ok: false, reason: "validation", field: "paidOn", detail: "future" });
    expect(run(paid(), typed(300000, "2026-12-19", "pm-dexter"), ["p-1"]).decision).toEqual({ ok: false, reason: "not_found" });
    expect(run(paid(), typed(300000, "2026-12-19", "pm-old"), ["p-1"]).decision).toEqual({ ok: false, reason: "validation", field: "paymentMethodId" });
    expect(run(withE1(paid(), { amount: null }), typed(), ["p-1"]).decision).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("is refused on a closed, settled, draft or deleted payment (the page's record rule)", () => {
    const refused = { ok: false, reason: "invalid_transition" };
    expect(run(withE1(paid(), { closedReason: "written_off" }), typed(), ["p-1"]).decision).toEqual(refused);
    expect(run(withE1(paid(), { draft: true }), typed(), ["p-1"]).decision).toEqual(refused);
    expect(run(withE1(paid(), { deleted: true }), typed(), ["p-1"]).decision).toEqual(refused);
    const settled = withE1(paid(), { bills: [{ ...e1(paid()).bills[0]!, kind: "invoice", paperlessId: 41, claim: "reimbursed", claimId: "c-1" }] });
    expect(deriveExpense(e1(settled)).status).toBe("settled");
    expect(run(settled, typed(), ["p-1"]).decision).toEqual(refused);
  });
});

describe("CorrectExpense and CorrectPart on a payment with parts", () => {
  const two = () => run(paid(), typed(), ["p-1"]).slice;

  it("CorrectExpense's amount is the first part's: ₹3,500.00 makes the Payment ₹6,500.00 (6,000 → 6,500)", () => {
    const { decision, slice } = run(two(), { type: "CorrectExpense", expenseId: "e-1", amount: rupees(350000) });
    expect(decision.ok && decision.events).toEqual([
      { type: "ExpenseCorrected", expenseId: "e-1", changes: { amount: { from: rupees(600000), to: rupees(650000) } } },
      { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(650000) },
    ]);
    expect(partsOf(e1(slice)).map((p) => p.amount)).toEqual([rupees(350000), rupees(300000)]);
  });

  it("CorrectPart ₹3,000.00 to ₹2,500.00 on the 19 Dec part: the Payment is ₹5,500.00 and the bill to come follows", () => {
    const { decision, slice } = run(two(), { type: "CorrectPart", partId: "p-1", amount: rupees(250000), paymentMethodId: "pm-upi" });
    expect(decision.ok && decision.events).toEqual([
      { type: "PartCorrected", expenseId: "e-1", partId: "p-1", changes: { amount: { from: rupees(300000), to: rupees(250000) }, paymentMethodId: { from: "pm-card", to: "pm-upi" } }, paid: { from: rupees(600000), to: rupees(550000) } },
      { type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(550000) },
    ]);
    expect(partsOf(e1(slice))[1]).toMatchObject({ amount: rupees(250000), paymentMethodId: "pm-upi" });
    expect(run(two(), { type: "CorrectPart", partId: "p-1", paidOn: "2026-12-19" }).decision).toEqual({ ok: true, events: [], jobs: [] });
    expect(run(two(), { type: "CorrectPart", partId: "p-9", amount: rupees(1) }).decision).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("a part too large to add up (fix round 1, P3)", () => {
  // Each amount is a safe integer, but the Payment's total would not be: refused as a too-large amount, never a throw.
  const huge = rupees(Number.MAX_SAFE_INTEGER);
  const two = () => run(paid(), typed(), ["p-1"]).slice;
  const refused = { ok: false, reason: "validation", field: "amount" };

  it("AddPart, CorrectPart and CorrectExpense each refuse it as the amount", () => {
    expect(run(paid(), { ...typed(), amount: huge }, ["p-1"]).decision).toEqual(refused);
    expect(run(two(), { type: "CorrectPart", partId: "p-1", amount: huge }).decision).toEqual(refused);
    expect(run(two(), { type: "CorrectExpense", expenseId: "e-1", amount: huge }).decision).toEqual(refused);
  });
});

describe("RemovePart, and Undo by the other command", () => {
  it("removing a typed part with no screenshot drops the total; Undo (AddPart with the same facts) puts the slice back exactly", () => {
    const before = paid();
    const added = run(before, typed(), ["p-1"]).slice;
    const { decision, slice: removed } = run(added, { type: "RemovePart", partId: "p-1" });
    expect(decision.ok && decision.events).toEqual([
      { type: "PartRemoved", expenseId: "e-1", partId: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: "pm-card", paid: { from: rupees(600000), to: rupees(300000) } },
      { type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(300000) },
    ]);
    expect(removed.expenses).toEqual(before.expenses);
    expect(run(removed, typed(), ["p-1"]).slice.expenses).toEqual(added.expenses);
  });

  it("the first part has no id and can't be removed (owner Q2 default)", () => {
    expect(run(run(paid(), typed(), ["p-1"]).slice, { type: "RemovePart", partId: "e-1" }).decision).toEqual({ ok: false, reason: "not_found" });
  });

  // Money invariant (23 Dec checklist "parts add to their total to the paisa"): any adds and removes, in any order, keep
  // the total the sum of the parts at every step, and removing every part puts the slice back exactly.
  it("for many sequences of adds and removes, Σ parts = the Payment at every step and all removed = the start", () => {
    let seed = 7;
    const next = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    for (let round = 0; round < 40; round++) {
      const start = paid(1000 + next(900000));
      let slice = start;
      const ids: string[] = [];
      for (let i = 0; i < 1 + next(5); i++) {
        const id = `p-${round}-${i}`;
        slice = run(slice, typed(1 + next(500000), `2026-12-${String(16 + next(12)).padStart(2, "0")}`, next(2) ? "pm-card" : null), [id]).slice;
        ids.push(id);
        expect(total(e1(slice))).toBe(e1(slice).amount!.paise);
      }
      while (ids.length) {
        const [id] = ids.splice(next(ids.length), 1);
        const { decision, slice: after } = run(slice, { type: "RemovePart", partId: id! });
        expect(decision.ok).toBe(true);
        slice = after;
        expect(total(e1(slice))).toBe(e1(slice).amount!.paise);
      }
      expect(slice.expenses).toEqual(start.expenses);
    }
  });
});

describe("AddPart from a payment Dues already has (fromExpenseId)", () => {
  /** E-213 (e-1) and E-214 (e-2): ₹3,000.00 on 19 Dec by card, logged from its screenshot (document 77), bare. */
  const both = (e2: Partial<ExpenseState> = {}): Slice => {
    const second = paid(300000, "e-2", "b-2", "2026-12-19", "pm-card").expenses["e-2"]!;
    const one = paid();
    return { ...one, expenses: { ...one.expenses, "e-2": { ...second, source: "document", proofs: [{ paperlessId: 77, movedFrom: null }], ...e2 } } };
  };
  const join = { type: "AddPart", expenseId: "e-1", fromExpenseId: "e-2" } as const;

  it("E-214 becomes the 19 Dec part: deleted as part of E-213, its screenshot moves with it, the money counts once", () => {
    const { decision, slice } = run(both(), join, ["p-1"]);
    expect(decision.ok && decision.events).toEqual([
      { type: "ExpenseDeleted", expenseId: "e-2", partOf: "e-1" },
      { type: "PartAdded", expenseId: "e-1", partId: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: "pm-card", fromExpenseId: "e-2", paid: { from: rupees(300000), to: rupees(600000) } },
      { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rupees(600000) },
    ]);
    expect(deriveExpense(slice.expenses["e-2"]!).status).toBe("deleted");
    expect(partsOf(e1(slice))[1]).toEqual({ id: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: "pm-card", fromExpenseId: "e-2", proofs: [77], screenshot: null });
    expect(slice.expenses["e-2"]!.proofs).toEqual([]);
    // Same money once: the live payments add up to ₹6,000.00, not ₹9,000.00.
    const live = Object.values(slice.expenses).filter((e) => deriveExpense(e).status !== "deleted");
    expect(live.reduce((t, e) => t + e.amount!.paise, 0)).toBe(600000);
  });

  it("is refused unless E-214 is bare: a bill with a document, on a claim, money back, a payback, a Same thing, parts, someone else's", () => {
    const b2 = both().expenses["e-2"]!.bills[0]!;
    const refused = (e2: Partial<ExpenseState>) => run(both(e2), join, ["p-1"]).decision.ok;
    expect(refused({ bills: [{ ...b2, kind: "invoice", paperlessId: 50 }] })).toBe(false);
    expect(refused({ bills: [{ ...b2, claim: "draft", claimId: "c-1" }] })).toBe(false);
    expect(refused({ refunds: [{ id: "r-1", billId: "b-2", amount: rupees(100), reason: "cancelled", received: false, writtenOff: false }] })).toBe(false);
    expect(refused({ writtenOff: rupees(100) })).toBe(false);
    expect(refused({ payback: true })).toBe(false);
    expect(refused({ proofs: [{ paperlessId: 77, movedFrom: "e-9" }] })).toBe(false);
    expect(refused({ parts: [{ id: "p-0", amount: rupees(100), paidOn: "2026-12-19", paymentMethodId: null, fromExpenseId: null }] })).toBe(false);
    expect(refused({ claimantId: "00000000-0000-7000-8000-0000000000dd" })).toBe(false);
    expect(refused({ amount: null })).toBe(false);
    expect(run(both(), { ...join, fromExpenseId: "e-1" }, ["p-1"]).decision.ok).toBe(false);
  });

  it("RemovePart gives E-214 back (same reference) with its screenshot; Undo (AddPart from E-214) joins it again", () => {
    const joined = run(both(), join, ["p-1"]).slice;
    const { decision, slice } = run(joined, { type: "RemovePart", partId: "p-1" });
    expect(decision.ok && decision.events).toEqual([
      { type: "ExpenseRestored", expenseId: "e-2" },
      { type: "PartRemoved", expenseId: "e-1", partId: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: "pm-card", toExpenseId: "e-2", paid: { from: rupees(600000), to: rupees(300000) } },
      { type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(300000) },
    ]);
    expect(facts(slice)).toEqual(facts(both()));
    expect(facts(run(slice, join, ["p-1"]).slice)).toEqual(facts(joined));
  });

  it("a part corrected since comes back as corrected: E-214 is ₹2,500.00 and its bill to come follows", () => {
    const corrected = run(run(both(), join, ["p-1"]).slice, { type: "CorrectPart", partId: "p-1", amount: rupees(250000) }).slice;
    const { decision, slice } = run(corrected, { type: "RemovePart", partId: "p-1" });
    expect(decision.ok && decision.events.slice(0, 3)).toEqual([
      { type: "ExpenseRestored", expenseId: "e-2" },
      { type: "ExpenseCorrected", expenseId: "e-2", changes: { amount: { from: rupees(300000), to: rupees(250000) } } },
      { type: "ExpectedBillReduced", billId: "b-2", expenseId: "e-2", amount: rupees(250000) },
    ]);
    expect(slice.expenses["e-2"]!.amount).toEqual(rupees(250000));
    expect(e1(slice).amount).toEqual(rupees(300000));
  });

  it("CloseExpense on E-213 is refused while E-214 is its part (fix round 1, P3): closed, E-214 could never come back", () => {
    const joined = run(both(), join, ["p-1"]).slice;
    // E-213's bill to come (b-1, no document) asks for no choice.
    const close = { type: "CloseExpense", expenseId: "e-1", reason: "written_off", refunds: {} } as const;
    expect(run(joined, close).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "parts" });
    // A typed part strands no other payment: E-213 closes as before.
    expect(run(run(paid(), typed(), ["p-1"]).slice, close).decision.ok).toBe(true);
  });

  it("UndoDeleteExpense on E-214 while it is a part is refused: remove the part on E-213 instead", () => {
    const joined = run(both(), join, ["p-1"]).slice;
    expect(run(joined, { type: "UndoDeleteExpense", expenseId: "e-2" }).decision).toEqual({ ok: false, reason: "invalid_transition", detail: "part", expenseId: "e-1" });
  });
});

describe("a part whose screenshot came straight from Intake", () => {
  const named = (amount: number, slice: Slice) =>
    decide(
      { ...slice, newIds: ["x-1", "x-2"], namedExpense: "e-1", candidates: [] },
      { type: "LogDocument", paperlessId: 88, read: { type: "payment", amount: rupees(amount), paidOn: "2026-12-19", payee: "Sample Tools", upiRef: null, payeeStandsFor: [], receivedAt: "2026-12-28T06:00:00.000Z", expenseId: "E-213" } },
      { ...mickey, via: "intake" },
      now,
    );
  const waiting = () => withE1(run(paid(), typed(300000, "2026-12-19", null), ["p-1"]).slice, { paymentMethodId: null, payee: null });

  it("a named upload for the amount of the one part still without a screenshot goes to that part, filling nothing", () => {
    const decision = named(300000, waiting());
    expect(decision.ok && decision.events).toEqual([{ type: "PaymentProofAttached", expenseId: "e-1", paperlessId: 88, upiRef: null, couldntRead: null, changes: {}, partId: "p-1" }]);
    const slice = (decision.ok ? decision.events : []).reduce(apply, waiting());
    expect(partsOf(e1(slice))[1]!.proofs).toEqual([88]);
  });

  it("any other amount goes to the first part, as today", () => {
    const decision = named(200000, waiting());
    expect(decision.ok && decision.events).toEqual([{ type: "PaymentProofAttached", expenseId: "e-1", paperlessId: 88, upiRef: null, couldntRead: null, changes: { payee: { from: null, to: "Sample Tools" } } }]);
  });

  it("removing that part makes a payment of its own holding the screenshot, as Intake would have", () => {
    const decision = named(300000, waiting());
    const slice = (decision.ok ? decision.events : []).reduce(apply, waiting());
    const { decision: removed, slice: after } = run(slice, { type: "RemovePart", partId: "p-1" }, ["e-3", "b-3"]);
    expect(removed.ok && removed.events).toEqual([
      { type: "ExpenseLogged", expenseId: "e-3", claimantId: mickey.claimantId, kind: "shop", amount: rupees(300000), paidOn: "2026-12-19", payee: null, vendor: null, payback: false, orderRef: null, whatFor: null, fundId: MAKERSPACE, purposeId: null, paymentMethodId: null, upiRef: null, notes: null, source: "document" },
      { type: "BillAdded", billId: "b-3", expenseId: "e-3", kind: null, amount: rupees(300000), fulfilledOn: "2026-12-19", description: null, remarks: null, fromBillId: null },
      { type: "PartRemoved", expenseId: "e-1", partId: "p-1", amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: null, toExpenseId: "e-3", paid: { from: rupees(600000), to: rupees(300000) } },
      { type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(300000) },
    ]);
    expect(after.expenses["e-3"]!.proofs).toEqual([{ paperlessId: 88, movedFrom: null }]);
  });
});

describe("guards against the same money twice, and a sent claim (owner N10)", () => {
  const two = () => run(paid(), typed(), ["p-1"]).slice;

  it("Same payment (AnswerSamePayment 'same') won't close a payment that has parts (detail parts)", () => {
    const other = paid(300000, "e-2", "b-2", "2026-12-19").expenses["e-2"]!;
    const asking: Slice = { ...two(), expenses: { ...two().expenses, "e-2": other, "e-1": { ...e1(two()), samePaymentAs: "e-2" } } };
    const answer = run(asking, { type: "AnswerSamePayment", expenseId: "e-1", answer: "same" }).decision;
    expect(answer).toMatchObject({ ok: false, reason: "invalid_transition", detail: "parts" });
  });

  it("DeleteExpense of a payment with parts lists them; Undo brings the payment back with them", () => {
    const deleted = run(two(), { type: "DeleteExpense", expenseId: "e-1" });
    expect(deleted.decision.ok && deleted.decision.events.find((e) => e.type === "ExpenseDeleted")).toEqual({ type: "ExpenseDeleted", expenseId: "e-1", parts: ["p-1"] });
    const back = run(deleted.slice, { type: "UndoDeleteExpense", expenseId: "e-1" }).slice;
    expect(facts(back)).toEqual(facts(two()));
  });

  it("on a sent claim only amounts change: adding, removing and a part's amount run, the sent line stays; its day or method is locked", () => {
    const sent = (s: Slice) => withE1(s, { bills: e1(s).bills.map((b) => ({ ...b, kind: "invoice" as const, paperlessId: 41, amount: rupees(600000), claim: "submitted" as const, claimId: "c-1" })) });
    const line = (s: Slice) => e1(s).bills[0];
    const added = run(sent(paid()), typed(), ["p-1"]);
    expect(added.decision.ok && added.decision.events.map((e: Event) => e.type)).toEqual(["PartAdded"]);
    expect(line(added.slice)).toEqual(line(sent(paid())));
    expect(deriveExpense(e1(added.slice)).openAmount).toEqual(rupees(0));
    expect(run(added.slice, { type: "CorrectPart", partId: "p-1", amount: rupees(250000) }).decision.ok).toBe(true);
    expect(run(added.slice, { type: "CorrectPart", partId: "p-1", paidOn: "2026-12-18" }).decision).toEqual({ ok: false, reason: "locked" });
    expect(run(added.slice, { type: "CorrectPart", partId: "p-1", paymentMethodId: "pm-upi" }).decision).toEqual({ ok: false, reason: "locked" });
    const removed = run(added.slice, { type: "RemovePart", partId: "p-1" });
    expect(removed.decision.ok).toBe(true);
    expect(line(removed.slice)).toEqual(line(sent(paid())));
  });
});
