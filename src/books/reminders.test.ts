import { describe, expect, it } from "vitest";
import { type BillState, MAKERSPACE } from "./core";
import { type AttentionExpense, type AttentionRefund, type AttentionSnapshot, attentionItems, homeLists } from "./reminders";

// Pure rules (reminders spec): a snapshot and an injected clock in, attention items out. Expected values by hand from the spec.
const ZONE = "Asia/Kolkata";
/** 10 Dec 2026, 12:00 in Asia/Kolkata. */
const NOW = new Date("2026-12-10T06:30:00Z");
const HOUR = 3_600_000;
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const bill = (b: Partial<BillState> = {}): BillState => ({
  id: "b-1",
  kind: "invoice",
  amount: rupees(50000),
  billNo: null,
  billDate: null,
  fulfilledOn: null,
  paperlessId: null,
  differs: false,
  remarks: null,
  cancelled: false,
  closedAs: null,
  fromBillId: null,
  claim: null,
  ...b,
});
/** An online Expense of ₹500.00 paid yesterday, its one Bill still expected: nothing to say yet. */
const expense = (e: Partial<AttentionExpense> = {}): AttentionExpense => ({
  id: "e-1",
  claimantId: "00000000-0000-7000-8000-00000000000a",
  draft: false,
  closedReason: null,
  kind: "online",
  amount: rupees(50000),
  payee: "Gizmo Parts Bazaar",
  paidOn: "2026-12-09",
  whatFor: "Solder wire",
  fundId: MAKERSPACE,
  purposeId: null,
  paymentMethodId: null,
  bills: [bill()],
  refunds: [],
  writtenOff: rupees(0), smallWriteOffs: [],
  loggedAt: new Date(NOW.getTime() - HOUR),
  ...e,
});
const snapshot = (s: Partial<AttentionSnapshot>): AttentionSnapshot => ({ expenses: [], claims: [], ...s });
const itemsFor = (s: Partial<AttentionSnapshot>, now = NOW) => attentionItems(snapshot(s), now, ZONE);

describe("Needs-attention rules", () => {
  it("raises nothing for an Expense paid yesterday whose Bill is on its way", () => {
    expect(itemsFor({ expenses: [expense()] })).toEqual([]);
  });

  it("Draft waiting: a draft Expense 25 hours old raises Draft waiting", () => {
    const draft = expense({ draft: true, loggedAt: new Date(NOW.getTime() - 25 * HOUR) });
    expect(itemsFor({ expenses: [draft] })).toEqual([{ rule: "draft_waiting", title: "Draft waiting", expenseId: "e-1" }]);
  });

  it("Draft waiting counts hours, not calendar days: a draft logged late last night, 13 hours ago, raises nothing (owner M3)", () => {
    const draft = expense({ draft: true, loggedAt: new Date(NOW.getTime() - 13 * HOUR) }); // 9 Dec, 23:00 in Kolkata
    expect(itemsFor({ expenses: [draft] })).toEqual([]);
  });

  it("Draft not yet due: a draft Expense 20 hours old raises nothing", () => {
    const draft = expense({ draft: true, loggedAt: new Date(NOW.getTime() - 20 * HOUR) });
    expect(itemsFor({ expenses: [draft] })).toEqual([]);
  });

  it("Goods late: a Bill expected 8 days after paid-on raises Goods late", () => {
    expect(itemsFor({ expenses: [expense({ paidOn: "2026-12-02" })] })).toEqual([{ rule: "goods_late", title: "Goods late", expenseId: "e-1", billId: "b-1", days: 8 }]);
  });

  it("Goods not yet late: a Bill expected for 7 days raises nothing", () => {
    expect(itemsFor({ expenses: [expense({ paidOn: "2026-12-03" })] })).toEqual([]);
  });

  it("No 3-day Bill missing item: a Fulfilled Bill with no document, paid 4 days ago, raises nothing", () => {
    const shop = expense({ kind: "shop", paidOn: "2026-12-06", bills: [bill({ fulfilledOn: "2026-12-06" })] });
    expect(itemsFor({ expenses: [shop] })).toEqual([]);
  });
});

describe("Refunds and Mismatch", () => {
  /** An Order cancelled in full: its Bill cancelled, ₹500.00 to come back, expected since 29 Nov in Kolkata (11 days). */
  const cancelled = (refund: Partial<AttentionRefund> = {}) =>
    expense({
      paidOn: "2026-11-28",
      bills: [bill({ cancelled: true })],
      refunds: [{ id: "r-1", billId: "b-1", amount: rupees(50000), reason: "cancelled", received: false, writtenOff: false, expectedSince: new Date("2026-11-29T06:30:00Z"), ...refund }],
    });

  it("Refund owed: a Refund expected for 11 days raises Refund owed", () => {
    expect(itemsFor({ expenses: [cancelled()] })).toEqual([{ rule: "refund_owed", title: "Refund owed", expenseId: "e-1", refundId: "r-1", days: 11 }]);
  });

  it("a Refund expected for 10 days raises nothing", () => {
    expect(itemsFor({ expenses: [cancelled({ expectedSince: new Date("2026-11-30T06:30:00Z") })] })).toEqual([]);
  });

  it("Refund received: once the expected Refund is marked received, its Refund owed item is gone", () => {
    expect(itemsFor({ expenses: [cancelled({ received: true, receivedAmount: rupees(50000) })] })).toEqual([]);
  });

  // Owner H5 (14 Dec 2026): on a closed Expense, only a Refund a Recall turned net raises Refund owed: its Bill
  // was left on its Claim at the close and came off (cancelled) at the Recall.
  const closedWith = (left: boolean) =>
    expense({
      paidOn: "2026-11-28",
      closedReason: "written_off",
      bills: [bill({ fulfilledOn: "2026-11-28", paperlessId: 7, cancelled: true, ...(left && { leftOnClaim: "written_off" as const }) })],
      refunds: [{ id: "r-1", billId: "b-1", amount: rupees(20000), reason: "partial", claimAs: "net", received: false, writtenOff: false, expectedSince: new Date("2026-11-29T06:30:00Z") }],
    });

  it("closed Expense: a Refund a Recall turned net (its Bill left on the Claim, then recalled) raises Refund owed", () => {
    expect(itemsFor({ expenses: [closedWith(true)] })).toEqual([{ rule: "refund_owed", title: "Refund owed", expenseId: "e-1", refundId: "r-1", days: 11 }]);
  });

  it("closed Expense: a Refund the close kept still expected raises nothing (nothing there clears it)", () => {
    expect(itemsFor({ expenses: [closedWith(false)] })).toEqual([]);
    expect(itemsFor({ expenses: [{ ...cancelled(), closedReason: "written_off" }] })).toEqual([]);
  });

  it("Mismatch fires at once: nothing expected, a ₹450.00 Bill on a ₹500.00 Payment paid yesterday raises Mismatch of ₹50.00", () => {
    const short = expense({ kind: "shop", bills: [bill({ amount: rupees(45000), fulfilledOn: "2026-12-09", paperlessId: 7 })] });
    expect(itemsFor({ expenses: [short] })).toEqual([{ rule: "mismatch", title: "Mismatch", expenseId: "e-1", amount: rupees(5000) }]);
  });
});

describe("Invoice waiting reminder", () => {
  /** Delivered on the day it was paid, no invoice in hand: in Waiting for invoice. */
  const delivered = (paidOn: string, bills = [bill({ fulfilledOn: paidOn })]) => expense({ paidOn, bills });

  it("Own order: an Expense with the Claimant as Orderer that has waited 15 days for its Bill raises one Invoice waiting", () => {
    expect(itemsFor({ expenses: [delivered("2026-11-25")] })).toEqual([{ rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-1", days: 15 }]);
  });

  it.todo("Colleague ordered: an Expense ordered by Daisy from Sample Tools that has waited 15 days reads \"Ask Daisy for the Sample Tools invoice\" (needs the Orderer: no orderer on an Expense until People exist)");

  it("Only once: an Expense still waiting at 30 days, with two Bills lacking a document, has one Invoice waiting item", () => {
    const two = delivered("2026-11-10", [bill({ fulfilledOn: "2026-11-10", amount: rupees(20000) }), bill({ id: "b-2", fulfilledOn: "2026-11-12", amount: rupees(30000) })]);
    expect(itemsFor({ expenses: [two] })).toEqual([{ rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-1", days: 30 }]);
  });

  it("Not yet due: an Expense that has waited 14 days raises nothing", () => {
    expect(itemsFor({ expenses: [delivered("2026-11-26")] })).toEqual([]);
  });

  it("Entry without a bill: an entry 15 days old raises no Invoice waiting item", () => {
    const entry = delivered("2026-11-25", [bill({ kind: "no_bill", fulfilledOn: "2026-11-25", remarks: "No bill (cash)" })]);
    expect(itemsFor({ expenses: [entry] })).toEqual([]);
  });

  it("Shop Expense with no document: a Fulfilled Bill with no document 15 days after paid-on raises the same Invoice waiting and no other invoice reminder", () => {
    const shop = expense({ kind: "shop", paidOn: "2026-11-25", bills: [bill({ fulfilledOn: "2026-11-25" })] });
    expect(itemsFor({ expenses: [shop] })).toEqual([{ rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-1", days: 15 }]);
  });

  it("keeps waiting while any live Bill lacks a document: one invoiced, one delivered with none, raises Invoice waiting (owner M1)", () => {
    const one = delivered("2026-11-10", [bill({ fulfilledOn: "2026-11-10", amount: rupees(20000), paperlessId: 7 }), bill({ id: "b-2", fulfilledOn: "2026-11-12", amount: rupees(30000) })]);
    expect(itemsFor({ expenses: [one] })).toEqual([{ rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-1", days: 30 }]);
  });

  it("stops waiting once every live Bill has a document or is an entry without a bill", () => {
    const done = delivered("2026-11-10", [bill({ fulfilledOn: "2026-11-10", paperlessId: 7, amount: rupees(20000) }), bill({ id: "b-2", kind: "no_bill", fulfilledOn: "2026-11-10", amount: rupees(30000) })]);
    expect(itemsFor({ expenses: [done] })).toEqual([]);
  });

  it("Split order: one Bill Fulfilled without a document and one still expected raise both Goods late and Invoice waiting (owner M2, per Bill)", () => {
    const split = delivered("2026-11-25", [bill({ fulfilledOn: "2026-11-25", amount: rupees(20000) }), bill({ id: "b-2", amount: rupees(30000) })]);
    expect(itemsFor({ expenses: [split] })).toEqual([
      { rule: "goods_late", title: "Goods late", expenseId: "e-1", billId: "b-2", days: 15 },
      { rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-1", days: 15 },
    ]);
  });

  it("Goods still expected at day 15 raise only Goods late; Invoice waiting comes once they are delivered (owner M2)", () => {
    expect(itemsFor({ expenses: [expense({ paidOn: "2026-11-25" })] })).toEqual([{ rule: "goods_late", title: "Goods late", expenseId: "e-1", billId: "b-1", days: 15 }]);
    expect(itemsFor({ expenses: [delivered("2026-11-25", [bill({ fulfilledOn: "2026-12-09" })])] })).toEqual([{ rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-1", days: 15 }]);
  });
});

describe("Needs description grouped", () => {
  const undescribed = (id: string) => expense({ id, whatFor: null });

  it("Grouped item: three Expenses without what for raise one item, 3 payments need a description", () => {
    expect(itemsFor({ expenses: [undescribed("e-1"), undescribed("e-2"), undescribed("e-3")] })).toEqual([
      { rule: "needs_description", title: "3 payments need a description", expenseIds: ["e-1", "e-2", "e-3"] },
    ]);
  });

  it("one Expense without what for reads 1 payment needs a description", () => {
    expect(itemsFor({ expenses: [undescribed("e-1")] })).toMatchObject([{ title: "1 payment needs a description" }]);
  });

  it("Description added: an Expense whose what for is filled in leaves the item; a blank one counts as missing", () => {
    expect(itemsFor({ expenses: [expense({ id: "e-1", whatFor: "Flux pen" }), expense({ id: "e-2", whatFor: "  " }), undescribed("e-3")] })).toEqual([
      { rule: "needs_description", title: "2 payments need a description", expenseIds: ["e-2", "e-3"] },
    ]);
  });
});

describe("Check match and Claim unpaid", () => {
  const owner = { claimantId: "00000000-0000-7000-8000-00000000000a" };

  it("Check match: a Bill with an unconfirmed Check raises Check match", () => {
    const checked = expense({ kind: "shop", bills: [bill({ fulfilledOn: "2026-12-09", paperlessId: 7, couldAlsoBe: ["e-2"] })] });
    expect(itemsFor({ expenses: [checked] })).toEqual([{ rule: "check_match", title: "Check match", expenseId: "e-1", billId: "b-1", couldAlsoBe: ["e-2"] }]);
  });

  const submitted = (submittedOn: string) => ({ id: "c-1", claimantId: owner.claimantId, fundId: MAKERSPACE, status: "submitted" as const, name: "Claim Oct 2026", submittedOn });

  it("Claim unpaid: a Claim submitted 46 days ago raises Claim unpaid", () => {
    expect(itemsFor({ claims: [submitted("2026-10-25")] })).toEqual([{ rule: "claim_unpaid", title: "Claim unpaid", claimId: "c-1", days: 46 }]);
  });

  it("a Claim submitted 45 days ago, or one reimbursed, raises nothing", () => {
    expect(itemsFor({ claims: [submitted("2026-10-26"), { ...submitted("2026-09-01"), id: "c-2", status: "reimbursed" }] })).toEqual([]);
  });

  it("Possible duplicate: an open duplicate-guard warning raises Possible duplicate", () => {
    const warning = { billId: "b-1", claimantId: owner.claimantId, otherId: "b-0", otherClaimantId: owner.claimantId };
    expect(itemsFor({ duplicates: [warning] })).toEqual([{ rule: "possible_duplicate", title: "Possible duplicate", billId: "b-1", otherId: "b-0", otherClaimantId: owner.claimantId }]);
  });

  it("Link as payback: the same Bill held by two Claimants with no link raises Link as payback? for both", () => {
    const [a, b] = ["00000000-0000-7000-8000-00000000000a", "00000000-0000-7000-8000-00000000000b"];
    const side = { payback: false, offered: false, vendor: "Sample Tools", otherPayback: false, otherOffered: false, otherOpen: true, otherPayment: null, otherHolders: 1, claimed: false };
    const shared = [
      { ...side, billId: "b-a", claimantId: a, otherId: "b-b", otherClaimantId: b, payback: true },
      { ...side, billId: "b-b", claimantId: b, otherId: "b-a", otherClaimantId: a, otherPayback: true },
    ];
    // The Payback's side offers, the other waits (owner PB1); neither a Payback: both may say "this was a Payback" (PB6).
    expect(itemsFor({ shared: [shared[0]!] })).toEqual([{ rule: "link_as_payback", title: "Link as payback?", billId: "b-a", otherClaimantId: b, next: "offer" }]);
    const theirs = expense({ id: "e-b", claimantId: b, bills: [bill({ id: "b-b" })] });
    expect(itemsFor({ expenses: [theirs], shared: [shared[1]!] })).toEqual([{ rule: "link_as_payback", title: "Link as payback?", billId: "b-b", otherClaimantId: a, next: "waiting" }]);
    // Why no link can be made, instead of offer or waiting (orchestrator, 13 Dec 2026).
    expect(itemsFor({ shared: [shared[1]!] })).toEqual([expect.objectContaining({ next: "fix_expense" })]); // their yes would be refused (PB3)
    expect(itemsFor({ shared: [{ ...shared[0]!, otherPayback: true }] })).toEqual([expect.objectContaining({ next: "both_paybacks" })]);
    expect(itemsFor({ shared: [{ ...shared[0]!, otherHolders: 2 }] })).toEqual([expect.objectContaining({ next: "share_or_pick" })]);
    expect(itemsFor({ shared: [{ ...shared[1]!, otherPayback: false }] })).toEqual([expect.objectContaining({ next: "mark_payback" })]);
    expect(itemsFor({ shared: [{ ...shared[0]!, offered: true }] })).toEqual([expect.objectContaining({ next: "waiting" })]);
    // The payer's own Expense a draft or closed: the offer would be refused, so "can't link", not "offer".
    for (const own of [{ draft: true }, { closedReason: "written_off" as const }]) {
      const mine = expense({ id: "e-a", claimantId: a, payback: true, bills: [bill({ id: "b-a" })], ...own });
      expect(itemsFor({ expenses: [mine], shared: [shared[0]!] })).toEqual([expect.objectContaining({ next: "payback_not_open" })]);
    }
    // Offered, then the payer's Expense became a draft or closed: the payer's "can't link" wins over waiting (orchestrator,
    // 13 Dec 2026), as the colleague's yes would be refused.
    for (const own of [{ draft: true }, { closedReason: "written_off" as const }]) {
      const mine = expense({ id: "e-a", claimantId: a, payback: true, bills: [bill({ id: "b-a" })], ...own });
      expect(itemsFor({ expenses: [mine], shared: [{ ...shared[0]!, offered: true }] })).toEqual([expect.objectContaining({ next: "payback_not_open" })]);
    }
    expect(itemsFor({ expenses: [theirs], shared: [{ ...shared[1]!, otherOffered: true, otherHolders: 1 }] }).map((i) => i.rule)).toEqual(["paid_you_back"]);
    // The colleague is never asked a yes that would be refused (paybacks spec): the payer's Expense a draft or closed, they wait.
    expect(itemsFor({ expenses: [theirs], shared: [{ ...shared[1]!, otherOffered: true, otherOpen: false }] })).toEqual([
      { rule: "link_as_payback", title: "Link as payback?", billId: "b-b", otherClaimantId: a, next: "waiting" },
    ]);
    expect(itemsFor({ expenses: [theirs], shared: [shared[1]!] })).toEqual([expect.objectContaining({ next: "waiting" })]);
  });

  it("Paid you back?: once the Payback's Claimant offers, the colleague is asked yes or no with the Payment and their own vendor", () => {
    const [a, b] = ["00000000-0000-7000-8000-00000000000a", "00000000-0000-7000-8000-00000000000b"];
    const payment = { paise: 90_000, currency: "INR" as const };
    const offered = { billId: "b-b", claimantId: b, otherId: "b-a", otherClaimantId: a, payback: false, offered: false, vendor: "Sample Tools", otherPayback: true, otherOffered: true, otherOpen: true, otherPayment: payment, otherHolders: 1, claimed: false };
    const theirs = expense({ id: "e-b", claimantId: b, bills: [bill({ id: "b-b" })] });
    expect(itemsFor({ expenses: [theirs], shared: [offered] })).toEqual([{ rule: "paid_you_back", title: "Paid you back?", billId: "b-b", otherClaimantId: a, amount: payment, vendor: "Sample Tools" }]);
    // Never a yes the link would refuse: their Expense holds another Bill too (PB3), or a third Claimant holds a copy.
    const asked = (s: Partial<AttentionSnapshot>) => itemsFor(s).map((i) => i.rule);
    expect(asked({ expenses: [{ ...theirs, bills: [...theirs.bills, bill({ id: "b-c" })] }], shared: [offered] })).toEqual(["link_as_payback"]);
    expect(asked({ expenses: [theirs], shared: [{ ...offered, otherHolders: 2 }] })).toEqual(["link_as_payback"]);
  });
});

describe("Intake's items (document-intake)", () => {
  it("Couldn't read: an open Expense whose amount couldn't be read, until it is entered", () => {
    const blank = expense({ id: "e-1", amount: null, whatFor: "Solder", bills: [bill({ id: "b-1", amount: null })] });
    expect(itemsFor({ expenses: [blank] }).map((i) => i.rule)).toContain("couldnt_read");
    expect(itemsFor({ expenses: [{ ...blank, amount: rupees(45000), bills: [bill({ id: "b-1", amount: rupees(45000) })] }] }).map((i) => i.rule)).not.toContain("couldnt_read");
  });

  it("Same payment as E-x?: offered on the second Expense, naming the first", () => {
    const second = expense({ id: "e-2", whatFor: "Solder", samePaymentAs: "e-1" });
    const first = expense({ id: "e-1", whatFor: "Solder" });
    expect(itemsFor({ expenses: [first, second] }).filter((i) => i.rule === "same_payment")).toEqual([{ rule: "same_payment", title: "Same payment?", expenseId: "e-2", otherId: "e-1" }]);
    // The first one deleted (DeleteExpense), so absent from the snapshot: nothing to ask.
    expect(itemsFor({ expenses: [second] }).filter((i) => i.rule === "same_payment")).toEqual([]);
  });
});

describe("Home lists", () => {
  const FUND = "00000000-0000-7000-8000-0000000000f1";
  const fileable = (billId: string, paise = 50000) => ({ billId, expenseId: billId.slice(2), block: null, amount: rupees(paise), estimated: false, toCheck: false });
  // Owner FL3: a File's not-estimated and estimated parts, exact; entries without a bill are never estimated.
  const parts = (notEstimated: number, estimated = 0) => ({ notEstimated: rupees(notEstimated), estimated: rupees(estimated) });
  const entry = (id: string, fundId = MAKERSPACE) => expense({ id, kind: "shop", fundId, bills: [bill({ id: `b-${id}`, kind: "no_bill", fulfilledOn: "2026-12-09", remarks: "No bill (cash)" })] });

  it("Waiting for invoice lists open Expenses with no Bill document yet, but never an entry without a bill or a draft", () => {
    const waiting = expense({ id: "e-1" });
    const delivered = expense({ id: "e-2", kind: "shop", bills: [bill({ fulfilledOn: "2026-12-09" })] });
    const draft = expense({ id: "e-3", draft: true });
    expect(homeLists(snapshot({ expenses: [waiting, delivered, entry("e-4"), draft] })).waitingForInvoice).toEqual([
      { expenseId: "e-1", amount: rupees(50000) },
      { expenseId: "e-2", amount: rupees(50000) },
    ]);
  });

  it("Waiting for invoice keeps an online order with one Bill invoiced and one delivered with none (owner M1), at what still waits (Home round 4)", () => {
    const split = expense({ bills: [bill({ fulfilledOn: "2026-12-09", paperlessId: 7, amount: rupees(20000) }), bill({ id: "b-2", fulfilledOn: "2026-12-09", amount: rupees(30000) })] });
    expect(homeLists(snapshot({ expenses: [split] })).waitingForInvoice).toEqual([{ expenseId: "e-1", amount: rupees(30000) }]);
  });

  it.todo("Invoice with a colleague: a Payment whose Orderer is Daisy, with no Bill arrived, reads \"Invoice with Daisy\" (needs the Orderer: no orderer on an Expense until People exist)");

  it("Ready to file lists ready Bills with one File per Fund, in the order first met", () => {
    const lists = homeLists(snapshot({ expenses: [entry("e-1"), entry("e-2", FUND), entry("e-3"), expense({ id: "e-4" })] }));
    expect(lists.readyToFile).toEqual([
      { fundId: MAKERSPACE, bills: [fileable("b-e-1"), fileable("b-e-3")], billIds: ["b-e-1", "b-e-3"], total: rupees(100000), ...parts(100000), draft: null, canFile: true },
      { fundId: FUND, bills: [fileable("b-e-2")], billIds: ["b-e-2"], total: rupees(50000), ...parts(50000), draft: null, canFile: true },
    ]);
  });

  it("Ready to file: each Fund's File has its own total, its Bills summed and rounded up to the rupee (claims \"One Claim per Fund\", \"Total rounded up\")", () => {
    const of = (id: string, paise: number, fundId = MAKERSPACE) => {
      const e = entry(id, fundId);
      return { ...e, amount: rupees(paise), bills: [{ ...e.bills[0]!, amount: rupees(paise) }] };
    };
    // ₹2,360.00 + ₹0.25 = ₹2,360.25 → ₹2,361.00; the other Fund's ₹410.40 → ₹411.00, never summed with it.
    expect(homeLists(snapshot({ expenses: [of("e-1", 236000), of("e-2", 41040, FUND), of("e-3", 25)] })).readyToFile).toEqual([
      { fundId: MAKERSPACE, bills: [fileable("b-e-1", 236000), fileable("b-e-3", 25)], billIds: ["b-e-1", "b-e-3"], total: rupees(236100), ...parts(236025), draft: null, canFile: true },
      { fundId: FUND, bills: [fileable("b-e-2", 41040)], billIds: ["b-e-2"], total: rupees(41100), ...parts(41040), draft: null, canFile: true },
    ]);
    // A ready Bill whose amount could not be read stays listed, saying so, and is not in the total filing would make.
    const blank = { ...entry("e-4"), bills: [{ ...entry("e-4").bills[0]!, amount: null }] };
    expect(homeLists(snapshot({ expenses: [of("e-1", 236000), blank] })).readyToFile).toEqual([
      { fundId: MAKERSPACE, bills: [fileable("b-e-1", 236000), { billId: "b-e-4", expenseId: "e-4", block: { reason: "no_amount" }, amount: null, estimated: false, toCheck: false }], billIds: ["b-e-1"], total: rupees(236000), ...parts(236000), draft: null, canFile: true },
    ]);
  });

  it("Ready to file keeps a Bill with an open Check, held: filing leaves it out, Home counts it (claims \"Open Check\"; Home round 4)", () => {
    const checked = expense({ id: "e-2", kind: "shop", bills: [bill({ id: "b-e-2", kind: "no_bill", fulfilledOn: "2026-12-09", remarks: "No bill (cash)", couldAlsoBe: ["e-1"] })] });
    expect(homeLists(snapshot({ expenses: [entry("e-1"), checked] })).readyToFile).toEqual([
      { fundId: MAKERSPACE, bills: [fileable("b-e-1"), { billId: "b-e-2", expenseId: "e-2", block: { reason: "check" }, amount: rupees(50000), estimated: false, toCheck: false }], billIds: ["b-e-1"], total: rupees(50000), ...parts(50000), draft: null, canFile: true },
    ]);
  });

  it("Ready to file keeps every ready Bill, each saying why filing would not take it now; the File's Bills and total are only those it would (claims \"Default selection\", duplicate-guard \"Cross-Claimant disclosure\")", () => {
    const undescribed = { ...entry("e-3"), whatFor: "  " };
    const lists = homeLists(snapshot({ expenses: [entry("e-1"), entry("e-2"), undescribed, entry("e-4")], blockers: { "b-e-2": ["ledger"], "b-e-4": ["on_claim", "shared"] } }));
    expect(lists.readyToFile).toEqual([
      {
        fundId: MAKERSPACE,
        bills: [
          fileable("b-e-1"),
          { billId: "b-e-2", expenseId: "e-2", block: { reason: "blocked_duplicate", blocker: "ledger" }, amount: rupees(50000), estimated: false, toCheck: false },
          { billId: "b-e-3", expenseId: "e-3", block: { reason: "needs_description", field: "whatFor" }, amount: rupees(50000), estimated: false, toCheck: false },
          // The guard's first match in the spec's order, as filing would refuse it: only the rule, nothing of the other Bill.
          { billId: "b-e-4", expenseId: "e-4", block: { reason: "blocked_duplicate", blocker: "shared" }, amount: rupees(50000), estimated: false, toCheck: false },
        ],
        billIds: ["b-e-1"],
        total: rupees(50000),
        ...parts(50000),
        canFile: true,
        draft: null,
      },
    ]);
  });

  it("A draft Claim shows in its Fund's File, beside the ready Bills and apart from them; a Fund with only a draft still has a File, one that says it cannot be filed now (owner FL4)", () => {
    const onDraft = (id: string, claimId: string, paise: number, fundId = MAKERSPACE) => {
      const e = entry(id, fundId);
      return { ...e, amount: rupees(paise), bills: [{ ...e.bills[0]!, amount: rupees(paise), claim: "draft" as const, claimId }] };
    };
    const claims = [
      { id: "c-1", claimantId: "x", fundId: MAKERSPACE, status: "draft" as const, submittedOn: null },
      { id: "c-2", claimantId: "x", fundId: FUND, status: "draft" as const, submittedOn: null },
    ];
    // c-1 holds ₹100.00 + ₹0.50 = ₹100.50 → ₹101.00; c-2 alone makes the other Fund's File.
    const lists = homeLists(snapshot({ claims, expenses: [onDraft("e-1", "c-1", 10000), entry("e-2"), onDraft("e-3", "c-1", 50), onDraft("e-4", "c-2", 41040, FUND)] }));
    expect(lists.readyToFile).toEqual([
      { fundId: MAKERSPACE, bills: [fileable("b-e-2")], billIds: ["b-e-2"], total: rupees(50000), ...parts(50000), canFile: true, draft: { claimId: "c-1", toCheck: [], billIds: ["b-e-1", "b-e-3"], total: rupees(10100), ...parts(10050) } },
      { fundId: FUND, bills: [], billIds: [], total: rupees(0), ...parts(0), canFile: false, draft: { claimId: "c-2", toCheck: [], billIds: ["b-e-4"], total: rupees(41100), ...parts(41040) } },
    ]);
  });

  it("Filed awaiting money lists submitted Claims not yet reimbursed", () => {
    const claim = (id: string, status: "draft" | "submitted" | "reimbursed") => ({ id, claimantId: "x", fundId: MAKERSPACE, status, submittedOn: status === "draft" ? null : "2026-12-01" });
    expect(homeLists(snapshot({ claims: [claim("c-1", "draft"), claim("c-2", "submitted"), claim("c-3", "reimbursed")] })).filedAwaitingMoney).toEqual([{ claimId: "c-2" }]);
  });
});

describe("To check (review re-verify)", () => {
  it("a bill on a closed payment is never to check: no review command can reach it, so Check N would never reach 0", () => {
    const open = expense({ id: "e-1", bills: [bill({ id: "b-1", paperlessId: 7, amount: rupees(20000) })] });
    const kept = expense({ id: "e-2", closedReason: "written_off", bills: [bill({ id: "b-2", paperlessId: 8, amount: rupees(30000) })] });
    expect(homeLists(snapshot({ expenses: [open, kept] })).toCheck).toEqual([{ billId: "b-1", expenseId: "e-1" }]);
  });
});

describe("Ageing in the Claimant's zone", () => {
  it("Zone-based ageing: paid-on 8 calendar days ago in Asia/Kolkata raises Goods late though fewer than 8 UTC days have passed", () => {
    // 9 Dec 00:30 in Kolkata is still 8 Dec in UTC: 7 UTC days after 1 Dec, 8 Kolkata days.
    const justAfterMidnight = new Date("2026-12-08T19:00:00Z");
    expect(itemsFor({ expenses: [expense({ paidOn: "2026-12-01" })] }, justAfterMidnight)).toMatchObject([{ rule: "goods_late", days: 8 }]);
    expect(attentionItems(snapshot({ expenses: [expense({ paidOn: "2026-12-01" })] }), justAfterMidnight, "UTC")).toEqual([]);
  });
});

describe("a newcomer after a pick (PR #84 round 4 verify)", () => {
  const r = (paise: number) => ({ paise, currency: "INR" as const });
  const row = (otherClaimantId: string, picked: boolean) => ({
    billId: "bJ", otherClaimantId, otherOffered: false, otherPayback: false, otherOpen: true, payback: false, offered: false, claimed: false,
    otherHolders: 1, otherPayment: r(600000), vendor: "Sample Tools", ...(picked && { otherPicked: true }),
    shares: { own: true, others: "none", left: r(600000), unsaid: ["B", "D"], fit: false },
  });
  it("is told an admin picked, whichever holder's row comes first (never asked to wait for shares that can't free it)", () => {
    for (const shared of [[row("D", true), row("B", false)], [row("B", false), row("D", true)]]) {
      const items = itemsFor({ shared } as unknown as Partial<AttentionSnapshot>);
      expect(items.filter((i) => i.rule === "link_as_payback")).toEqual([expect.objectContaining({ billId: "bJ", next: "picked" })]);
    }
  });
});

describe("a shared bill another holder returned", () => {
  const mine = (b: Partial<BillState> = {}, refunds: AttentionRefund[] = []) => expense({ kind: "shop", amount: rupees(300000), bills: [bill({ fulfilledOn: "2026-12-09", paperlessId: 7, amount: rupees(600000), share: rupees(300000), ...b })], refunds });
  const returned = [{ billId: "b-1", returnedBy: "dexter" }];

  it("Dexter recorded his copy as returned and Mickey's is still claimable: Mickey is asked to record his part, naming Dexter and the bill", () => {
    expect(itemsFor({ expenses: [mine()], returned })).toEqual([{ rule: "shared_returned", title: "A bill you share was returned", billId: "b-1", returnedBy: "dexter" }]);
    // On a Claim (draft or sent), still his to record.
    expect(itemsFor({ expenses: [mine({ claim: "submitted", claimId: "c-1" })], returned }).map((i) => i.rule)).toEqual(["shared_returned"]);
  });

  it("gone once Mickey records his part: his copy returned, or any of it expected back", () => {
    expect(itemsFor({ expenses: [mine({ cancelled: true })], returned }).filter((i) => i.rule === "shared_returned")).toEqual([]);
    const back: AttentionRefund = { id: "r-1", billId: "b-1", amount: rupees(100000), reason: "partial", claimAs: "net", received: false, writtenOff: false, expectedSince: NOW };
    expect(itemsFor({ expenses: [mine({}, [back])], returned }).filter((i) => i.rule === "shared_returned")).toEqual([]);
  });

  it("never an item Mickey can't act on: his copy already reimbursed, or his payment closed", () => {
    expect(itemsFor({ expenses: [mine({ claim: "reimbursed", claimId: "c-1" })], returned }).filter((i) => i.rule === "shared_returned")).toEqual([]);
    expect(itemsFor({ expenses: [{ ...mine(), closedReason: "written_off" as const }], returned }).filter((i) => i.rule === "shared_returned")).toEqual([]);
  });

  it("one item per bill, however many other holders returned theirs (Dexter and Dee Dee)", () => {
    const both = [...returned, { billId: "b-1", returnedBy: "dee-dee" }];
    expect(itemsFor({ expenses: [mine()], returned: both }).filter((i) => i.rule === "shared_returned")).toHaveLength(1);
  });
});
