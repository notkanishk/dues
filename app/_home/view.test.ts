import { describe, expect, it } from "vitest";
import { bounds, segments } from "./tube";
import { type ExpenseRead, homeView, type Item, needsCount, type NoticeRead, type Raw, UNDO_COMMANDS } from "./view";
import { toCheckIn } from "@/src/books/reminders";
import * as W from "./words";
import { changesBeyond } from "./act";

// Home spec tests 1, 2, 6, 7 (at three and four), 8, 9 and 15, on Home as data. Fictional people, shops and money.
const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
const fund = { id: "f-1", name: "Makerspace", chip: "Makerspace · Advance", whatForHint: "" };
const expense = (id: string, ref: string, more: Partial<ExpenseRead> = {}) =>
  ({ id, reference: ref, amount: rs(6400), payee: "Sample Electronics", vendor: null, whatFor: "Soldering stations", fundId: "f-1", paidOn: "2026-12-06", bills: [], ...more }) as unknown as ExpenseRead;
const raw = (items: Item[] = [], more: Partial<Raw> = {}): Raw => ({
  name: "Kim Possible",
  today: "2026-12-22",
  items,
  notices: [],
  home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: [] },
  advances: [{ fundId: "f-1", name: "Makerspace", total: rs(50000), left: rs(6800), state: "amber" }],
  prompt: { funds: [fund], purposes: [], preselectedFundId: "f-1", preselectedPurposeId: null, preselectedPaymentMethodId: null, paymentMethods: [] } as unknown as Raw["prompt"],
  expenses: new Map([
    ["e-1", expense("e-1", "E-1")],
    ["e-2", expense("e-2", "E-2")],
    ["e-3", expense("e-3", "E-3")],
  ]),
  claims: new Map(),
  ...more,
});
const it_ = (i: Record<string, unknown>) => ({ claimantId: "c-1", reference: "B-1", ...i }) as unknown as Item;
const payback = it_({ rule: "paid_you_back", title: "Paid you back?", billId: "b-1", paidBackBy: "Mickey", amount: rs(900), vendor: "Sample Tools" });
const late = (expenseId: string, days: number) => it_({ rule: "invoice_waiting", title: "Invoice waiting", expenseId, days });
const mismatch = it_({ rule: "mismatch", title: "Mismatch", expenseId: "e-1", amount: rs(100) });
const waitingOn = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-9", heldBy: "Dexter", next: "waiting" });

describe("Needs you", () => {
  it("1: the status line reads Nothing needs you, 1 thing, 3 things", () => {
    expect(W.status(needsCount(homeView(raw()).needs))).toBe("Nothing needs you");
    expect(W.status(needsCount(homeView(raw([payback])).needs))).toBe("1 thing needs you");
    expect(W.status(needsCount(homeView(raw([payback, mismatch, late("e-2", 16)])).needs))).toBe("3 things need you");
  });

  it("5: rows waiting on someone else stay listed, last, but never count", () => {
    const some = homeView(raw([waitingOn, payback])).needs;
    expect(some.map((r) => r.key)).toEqual(["paid_you_back:b-1", "link_as_payback:b-9"]);
    expect(W.status(needsCount(some))).toBe("1 thing needs you");
    const only = homeView(raw([waitingOn])).needs;
    expect(only).toHaveLength(1);
    expect(W.status(needsCount(only))).toBe("Nothing needs you");
  });

  it("6: rows Home can't answer yet are things to fix: no question glyph, no buttons, a sentence that says what is wrong", () => {
    const dup = it_({ rule: "possible_duplicate", title: "Possible duplicate", billId: "b-3", otherId: "b-4", reference: "B-12", otherReference: "B-9" });
    const mark = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-5", heldBy: "Dexter", next: "mark_payback" });
    const pick = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-6", heldBy: "Dexter", next: "share_or_pick" });
    const rows = homeView(raw([late("e-2", 16), dup, mark, pick, payback])).needs;
    expect(rows.map((r) => r.key)).toEqual(["paid_you_back:b-1", "possible_duplicate:b-3:b-4", "link_as_payback:b-5", "link_as_payback:b-6", "invoice_waiting:e-2"]);
    for (const r of rows.slice(1, 4)) {
      expect([r.glyph, r.group, r.answers]).toEqual(["low", "fix", []]);
      expect(W.plain(r.text)).not.toMatch(/\?/);
    }
  });

  it("r2 3c, 28 Dec: a draft's mark_payback says confirm it first; a duplicate with another person's bill opens the payment", () => {
    const mark = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-5", expenseId: "e-1", heldBy: "Dexter", next: "mark_payback" });
    const across = it_({ rule: "possible_duplicate", title: "Possible duplicate", billId: "b-3", expenseId: "e-2", otherId: "b-4", reference: "B-12", heldBy: "Dexter" });
    const rows = homeView(raw([mark, across], { expenses: new Map([["e-1", expense("e-1", "E-1", { status: "draft" } as Partial<ExpenseRead>)], ["e-2", expense("e-2", "E-2")]]) })).needs;
    expect(rows.map((r) => [W.plain(r.text), r.href ?? null])).toEqual([
      ["You both have it, and neither of you has said who paid the other back. Confirm this payment first.", "/payments/E-1"],
      // a pair with another person's bill: Different bills is answered on the payment (owner, 28 Dec)
      ["Dexter has a bill like B-12. Open the payment.", "/payments/E-2"],
    ]);
  });

  it("2: two-way questions, then fixes, then late with the longest wait first, then waiting on someone", () => {
    const rows = homeView(raw([waitingOn, late("e-2", 15), mismatch, late("e-3", 30), payback])).needs;
    expect(rows.map((r) => r.key)).toEqual(["paid_you_back:b-1", "mismatch:e-1", "invoice_waiting:e-3", "invoice_waiting:e-2", "link_as_payback:b-9"]);
  });

  it("names the payment first and keeps the money in the sentence (owner question 5)", () => {
    const [row] = homeView(raw([late("e-2", 16)])).needs;
    expect(row.title).toBe("Bill still missing");
    expect(W.plain(row.text)).toBe("₹6,400.00 for Soldering stations, paid 16 days ago. Add the bill.");
  });

  it("answers a two-way question on Home with its two commands", () => {
    const [row] = homeView(raw([payback])).needs;
    expect(row.answers).toEqual([
      { label: "Yes", command: { type: "AnswerPaybackLink", billId: "b-1", answer: "yes" } },
      { label: "No", command: { type: "AnswerPaybackLink", billId: "b-1", answer: "no" } },
    ]);
    const check = homeView(raw([it_({ rule: "check_match", title: "Check match", expenseId: "e-1", billId: "b-1", reference: "B-12", couldAlsoBe: ["e-3"] })])).needs[0];
    expect(W.plain(check.text)).toBe("Bill B-12 went on E-1. It could be E-3.");
    expect(check.answers.map((a) => a.label)).toEqual(["Yes, E-1", "Move to E-3"]);
  });

  it("9: the rows the payment's page answers open it (payment spec, Home rows); two-way questions and drafts stay on Home", () => {
    const goods = it_({ rule: "goods_late", title: "Goods late", expenseId: "e-3", billId: "b-3", days: 8 });
    const refund = it_({ rule: "refund_owed", title: "Refund owed", expenseId: "e-1", refundId: "r-1", days: 11 });
    const draft = it_({ rule: "draft_waiting", title: "Draft", expenseId: "e-2", reference: "E-2" });
    const cant = it_({ rule: "couldnt_read", title: "Couldn't read", expenseId: "e-2" });
    const view = homeView(raw([payback, mismatch, late("e-2", 16), goods, refund, draft, cant], { home: { waitingForInvoice: [{ expenseId: "e-3", amount: rs(6400) }], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never }));
    const href = (rule: string) => view.needs.find((r) => r.key.startsWith(`${rule}:`))?.href;
    expect([href("mismatch"), href("invoice_waiting"), href("goods_late"), href("refund_owed")]).toEqual(["/payments/E-1", "/payments/E-2", "/payments/E-3", "/payments/E-1"]);
    expect([href("paid_you_back"), href("draft_waiting"), href("couldnt_read")]).toEqual([undefined, undefined, undefined]);
    expect(view.waiting.map((w) => w.href)).toEqual(["/payments/E-3"]);
    expect(JSON.stringify(view)).not.toMatch(/\/expenses\/|\/claims\//);
  });

  it("pay buttons (owner H3/H4/PS10): Same bill twice? and the shared-bill rows open the bill's payment, in their place and group, saying so", () => {
    const at = (i: Record<string, unknown>) => it_({ expenseId: "e-2", ...i });
    const dup = at({ rule: "possible_duplicate", title: "Possible duplicate", billId: "b-3", otherId: "b-4", reference: "B-12", otherReference: "B-9" });
    const theirs = at({ rule: "possible_duplicate", title: "Possible duplicate", billId: "b-5", otherId: "l-1", reference: "B-13", claimedBy: "Dexter" });
    const held = at({ rule: "possible_duplicate", title: "Possible duplicate", billId: "b-6", otherId: "b-7", reference: "B-14", heldBy: "Dexter" });
    const link = (next: string, more = {}) => at({ rule: "link_as_payback", title: "Link as payback?", billId: `b-${next}`, heldBy: "Dexter", next, ...more });
    const rows = homeView(raw([dup, theirs, held, link("mark_payback"), link("say_share", { left: rs(3500) }), link("share_or_pick"), link("shares_too_much", { left: rs(2000) }), waitingOn])).needs;
    const said = Object.fromEntries(rows.map((r) => [r.key, [r.group, r.href ?? null, W.plain(r.text)]]));
    expect(said).toEqual({
      "possible_duplicate:b-3:b-4": ["fix", "/payments/E-2", "B-12 looks like B-9. Open the payment."],
      // already claimed: saying Different there stays an admin's step (P5a), so the row says to ask one
      "possible_duplicate:b-5:l-1": ["fix", null, "Dexter already claimed a bill like B-13. Ask an admin if these are different bills."],
      "possible_duplicate:b-6:b-7": ["fix", "/payments/E-2", "Dexter has a bill like B-14. Open the payment."],
      "link_as_payback:b-mark_payback": ["fix", "/payments/E-2", "You both have it, and neither of you has said who paid the other back. Open the payment if you paid them back."],
      "link_as_payback:b-say_share": ["fix", "/payments/E-2", "Open the payment to say how much of it you paid. ₹3,500.00 of the bill is left."],
      "link_as_payback:b-share_or_pick": ["fix", "/payments/E-2", "More than two people have this bill. Open the payment to say how much of it you paid, or ask an admin to choose who claims it."],
      "link_as_payback:b-shares_too_much": ["fix", "/payments/E-2", "Your parts add up to more than the bill. Open the payment to lower yours, or ask the others to lower theirs."],
      // waiting on someone else: nothing on the payment to press, no link
      "link_as_payback:b-9": ["waiting", null, "Waiting for Dexter's answer. Nothing for you to do."],
    });
  });

  it("Withdraw (28 Dec): only on the payer's own unanswered offer, a quiet button; never on the asked side, nor on a row waiting for the other's offer", () => {
    const mine = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-8", heldBy: "Dexter", next: "waiting", offered: true });
    const rows = Object.fromEntries(homeView(raw([mine, waitingOn, payback])).needs.map((r) => [r.key, r.answers]));
    expect(rows["link_as_payback:b-8"]).toEqual([{ label: "Withdraw", command: { type: "WithdrawPaybackOffer", billId: "b-8" }, quiet: true }]);
    expect(rows["link_as_payback:b-9"]).toEqual([]);
    expect(rows["paid_you_back:b-1"]!.map((a) => a.label)).not.toContain("Withdraw");
  });

  it("Withdraw (r2): none once the payment went back to a draft or closed after the offer (offered, but not waiting)", () => {
    const back = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-8", heldBy: "Dexter", next: "payback_not_open", offered: true });
    expect(homeView(raw([back])).needs.flatMap((r) => r.answers)).toEqual([]);
  });

  it("8: no Check N bills row when nothing is to check (bill review now reads real bills)", () => {
    expect(JSON.stringify(homeView(raw([payback, mismatch])))).not.toMatch(/Check \d+ bills?/);
  });
});

describe("words", () => {
  it("7: with no name, never 'they has' or 'they both'; never 'screenshot'", () => {
    expect(W.plain(W.RESULT.paidBackNo(null))).not.toMatch(/they has/);
    expect(W.plain(W.NEED.payback.both(null))).not.toMatch(/\bthey\b/);
    const refs = { bill: () => null, expense: () => "E-2", purpose: () => null };
    expect(W.plain(W.changeLine({ type: "ProofMovedFromDuplicate", paperlessId: 1, fromExpenseId: "e-1", toExpenseId: "e-2" } as never, refs, "now")!)).toBe("Its proof of payment moves to E-2.");
  });
  it("the order confirmation follows its bill (owner Q1, 29 Dec): said before Go ahead and in the result, and by its Undo", () => {
    const refs = { bill: () => null, expense: (id: string) => ({ "e-14": "E-14", "e-15": "E-15" })[id] ?? null, purpose: () => null };
    const say = (e: object, tense: "now" | "past") => W.plain(W.changeLine(e as never, refs, tense)!);
    const went = { type: "OrderConfirmationMoved", paperlessId: 1, fromExpenseId: "e-14", toExpenseId: "e-15" };
    expect([say(went, "now"), say(went, "past")]).toEqual(["The order confirmation goes with it to E-15.", "The order confirmation went with it to E-15."]);
    const back = { type: "OrderConfirmationMoveUndone", paperlessId: 1, fromExpenseId: "e-15", toExpenseId: "e-14" };
    expect([say(back, "now"), say(back, "past")]).toEqual(["The order confirmation goes back with it to E-14.", "The order confirmation went back with it to E-14."]);
  });
  it("payment parts (owner P1, 28 Dec): each part event has its own line, never the default 'changes too'", () => {
    const refs = { bill: () => null, expense: (id: string) => ({ "e-213": "E-213", "e-214": "E-214" })[id] ?? null, purpose: () => null };
    const facts = { expenseId: "e-213", partId: "p-1", amount: rs(3000), paidOn: "2026-12-19", paymentMethodId: null, paid: { from: rs(3000), to: rs(6000) } };
    const say = (e: object, tense: "now" | "past" = "now") => { const l = W.changeLine(e as never, refs, tense); return l && W.plain(l); };
    expect(say({ type: "ExpenseDeleted", expenseId: "e-214", partOf: "e-213" })).toBe("E-214 becomes part of E-213 and leaves your lists.");
    expect(say({ type: "ExpenseDeleted", expenseId: "e-214", partOf: "e-213" }, "past")).toBe("E-214 became part of E-213 and left your lists.");
    expect(say({ type: "PartAdded", ...facts, fromExpenseId: "e-214" })).toBeNull(); // said by its ExpenseDeleted line
    expect(say({ type: "PartAdded", ...facts })).toBe("₹3,000.00 goes on E-213 as another part.");
    expect(say({ type: "PartCorrected", expenseId: "e-213", partId: "p-1", changes: {}, paid: { from: rs(6000), to: rs(6500) } }, "past")).toBe("What you paid on E-213 changed to ₹6,500.00.");
    expect(say({ type: "PartCorrected", expenseId: "e-213", partId: "p-1", changes: { paidOn: { from: "2026-12-19", to: "2026-12-18" } } })).toBe("A part of E-213 changes.");
    expect(say({ type: "PartRemoved", ...facts, paid: { from: rs(6000), to: rs(3000) } }, "past")).toBe("₹3,000.00 came off E-213.");
  });
  it("aliases (SPEC-people §3, Q1 29 Dec): learned on Always, said; made none by another shop, said with both shops", () => {
    const refs = { bill: () => null, expense: () => null, purpose: () => null };
    const say = (e: object, tense: W.Tense = "past") => { const l = W.changeLine({ type: "PayeeAliasLearned", expenseId: "e-1", payee: "GatewayPay Merchant 78", ...e } as never, refs, tense); return l && W.plain(l); };
    expect(say({ shop: "Sample Tools" })).toBe("From now on, Dues knows GatewayPay Merchant 78 is Sample Tools.");
    expect(say({ shop: "", was: "Sample Tools", instead: "Duckburg Components" })).toBe("Dues no longer takes GatewayPay Merchant 78 as Sample Tools: this one was Duckburg Components.");
    expect(say({ shop: "", was: "Sample Tools", instead: "Duckburg Components" }, "now")).toBe("Dues no longer takes GatewayPay Merchant 78 as Sample Tools: this one is Duckburg Components.");
    expect(W.ALWAYS.ask("GatewayPay Merchant 78", "Sample Tools")).toBe("Is GatewayPay Merchant 78 always Sample Tools?");
  });
  it("word sheet #115 and #116: a refund no longer waited for, and the part of a payment that won't be claimed, named by its payment", () => {
    const refs = { bill: () => "B-12", expense: () => "E-12", purpose: () => null };
    const off = { type: "RefundWrittenOff", refundId: "r-1", expenseId: "e-1", amount: rs(200) } as const;
    expect(W.plain(W.changeLine(off, refs, "now")!)).toBe("Dues stops waiting for the ₹200.00 refund.");
    expect(W.plain(W.changeLine(off, refs, "past")!)).toBe("Dues stopped waiting for the ₹200.00 refund.");
    const rest = { type: "RemainderWrittenOff", billId: "b-1", expenseId: "e-1", amount: rs(270) } as const;
    expect(W.plain(W.changeLine(rest, refs, "now")!)).toBe("₹270.00 of E-12 won't be claimed.");
  });
  it("on Home, a pick's lines about the person's own books say 'you': what stays on a sent claim, a part cleared, a next claim's line", () => {
    const refs = { bill: () => "B-12", expense: () => "E-12", purpose: () => null, whose: () => null };
    const stays = { type: "ClaimedOnSentLine", billId: "b-1", expenseId: "e-1", amount: rs(260), sentLine: rs(500) } as const;
    expect(W.plain(W.changeLine(stays, refs, "now")!)).toBe("₹260.00 of it stays on a claim you already sent, claimed with no bill.");
    const cleared = { type: "BillShareSet", billId: "b-1", expenseId: "e-1", share: null, was: rs(1200) } as never;
    expect(W.plain(W.changeLine(cleared, refs, "now")!)).toBe("Your part of ₹1,200.00 no longer counts.");
    const line = { type: "DraftLineChanged", billId: "b-1", expenseId: "e-1", claimId: "c-1", from: rs(2500), to: rs(6000) } as const;
    expect(W.plain(W.changeLine(line, refs, "now")!)).toBe("B-12 on your next claim changes from ₹2,500.00 to ₹6,000.00.");
    expect(W.plain(W.changeLine(line, refs, "past")!)).toBe("B-12 on your next claim changed from ₹2,500.00 to ₹6,000.00.");
  });
});

// Word sheet 22 Dec (owner: all yes, 27 Dec): B3, B4, B8 and B9 lines Home now says in full, where the read gives the data.
describe("word sheet 22 Dec on Home", () => {
  const refs = { bill: () => "B-12", expense: () => "E-12", purpose: () => null, whose: () => null, billAmount: () => rs(6000) };
  it("B3: a bill three or more people have says how many, else more than two, and the next step", () => {
    expect(W.heldByMany(3)).toBe("Three people have this bill. Ask an admin to choose who claims it.");
    expect(W.heldByMany(4)).toBe("Four people have this bill. Ask an admin to choose who claims it.");
    expect(W.heldByMany(null)).toBe("More than two people have this bill. Ask an admin to choose who claims it.");
    const pick = it_({ rule: "link_as_payback", title: "Link as payback?", billId: "b-6", heldBy: "Dexter", next: "share_or_pick" });
    expect(W.plain(homeView(raw([pick])).needs[0]!.text)).toBe("More than two people have this bill. Open the payment to say how much of it you paid, or ask an admin to choose who claims it.");
  });
  it("B9: an order waits for a bill's amount again, when nothing later in the step moves it", () => {
    const again = { type: "ExpectedBillReopened", billId: "b-1", expenseId: "e-1" } as const;
    expect(W.plain(W.changeLine(again, refs, "now", { again: rs(50) })!)).toBe("E-12 waits for ₹50.00 again.");
    expect(W.plain(W.changeLine(again, refs, "past", { again: rs(50) })!)).toBe("E-12 now waits for ₹50.00 again.");
    expect(W.plain(W.changeLine(again, refs, "now")!)).toBe("E-12 waits for its bill again.");
    const at = refs.billAmount;
    expect(changesBeyond({ type: "UndoCloseOrder", billId: "b-1" } as never, [again], { ...refs, billAmount: () => rs(50) }, "now").map(W.plain)).toEqual(["E-12 waits for ₹50.00 again."]);
    // a later move of the same bill says the amount itself: the reopen keeps its plain words
    const up = { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rs(50) } as const;
    expect(changesBeyond({ type: "MoveBill", billId: "b-9" } as never, [again, up], { ...refs, billAmount: at }, "now").map(W.plain)).toEqual(["E-12 waits for its bill again.", "E-12 waits for ₹50.00 more."]);
  });
  it("B9: your part set, by its bill; all of it when it is the whole bill", () => {
    const set = (paise: number) => ({ type: "BillShareSet", billId: "b-1", expenseId: "e-1", share: { paise, currency: "INR" }, was: null }) as never;
    expect(W.plain(W.changeLine(set(200000), refs, "now")!)).toBe("Your part of B-12 is ₹2,000.00.");
    expect(W.plain(W.changeLine(set(200000), refs, "past")!)).toBe("Your part of B-12 is now ₹2,000.00.");
    expect(W.plain(W.changeLine(set(600000), refs, "now")!)).toBe("You claim all of B-12.");
    expect(W.plain(W.changeLine(set(200000), { ...refs, whose: () => "Dexter" }, "now")!)).toBe("Dexter's part of B-12 is ₹2,000.00.");
    expect(W.plain(W.changeLine(set(600000), { ...refs, whose: () => "Dexter" }, "now")!)).toBe("Dexter claims all of B-12.");
  });
  it("B9: an admin's choice names the bill", () => {
    const picked = { type: "PickedToClaim", billId: "b-1", expenseId: "e-1" } as const;
    const named = { ...refs, whose: () => "Dexter" };
    expect(W.plain(W.changeLine(picked, named, "now")!)).toBe("Dexter claims all of B-12.");
    expect(W.plain(W.changeLine(picked, named, "past")!)).toBe("You chose Dexter to claim all of B-12.");
  });
  it("B9 and B8: a refund waited for, and money left with no bill, are said, never 'changes too'", () => {
    const refund = { type: "RefundExpected", refundId: "r-1", expenseId: "e-1", billId: "b-1", amount: rs(870), reason: "returned" } as const;
    expect(W.plain(W.changeLine(refund, refs, "now")!)).toBe("Dues waits for a ₹870.00 refund.");
    expect(W.plain(W.changeLine(refund, refs, "past")!)).toBe("Dues now waits for a ₹870.00 refund.");
    const left = { type: "PaymentLeftWithoutBill", expenseId: "e-1", amount: rs(870) } as const;
    expect(W.plain(W.changeLine(left, refs, "now")!)).toBe("E-12 keeps the ₹870.00 you paid, now with no bill. Add a bill, or claim it with no bill.");
    expect(W.plain(W.changeLine(left, refs, "past")!)).toBe("E-12 kept the ₹870.00 you paid, now with no bill. Add a bill, or claim it with no bill.");
  });
  it("B4: you claim the whole bill, by its amount when Home has read it", () => {
    const n = { notice: "picked_you", title: "You claim this bill", billId: "b-1", expenseId: "e-1", reference: "B-12", pickedBy: "Mickey" } as unknown as NoticeRead;
    const withBill = new Map([["e-1", expense("e-1", "E-1", { bills: [{ id: "b-1", amount: rs(6000) }] } as never)]]);
    const [d] = homeView(raw([], { notices: [n], expenses: withBill })).done;
    expect([d!.title, d!.text.map(W.plain)]).toEqual(["You claim all of bill B-12", ["Mickey (admin) chose you to claim the whole ₹6,000.00."]]);
    expect(homeView(raw([], { notices: [n] })).done[0]!.text.map(W.plain)).toEqual(["Mickey (admin) chose you to claim the whole bill."]);
  });
});

describe("Done for you", () => {
  const added = (billId: string) =>
    ({ notice: "invoice_added", title: "Invoice added", expenseId: "e-1", billId, amount: rs(2100), vendor: "Acme Online", whatFor: "Stepper drivers", stillExpected: rs(2770), changed: [], onUndo: [], reference: "B-40" }) as unknown as NoticeRead;
  const sameFile = { notice: "same_file", title: "Same file twice", paperlessId: 12, billId: "b-2", reference: "B-431" } as unknown as NoticeRead;

  it("words each message and offers OK on every one, Undo only on a bill Dues added", () => {
    const done = homeView(raw([], { notices: [added("b-1"), sameFile] })).done;
    expect(done.map((d) => [d.title, d.text.map(W.plain)])).toEqual([
      [null, ["₹2,100.00 bill added to Acme Online, Stepper drivers. Still waiting for ₹2,770.00."]],
      ["You sent this file twice", ["It is already bill B-431, so Dues kept one. Nothing for you to do."]],
    ]);
    expect(done.map((d) => d.ok)).toEqual([
      { type: "AcknowledgeNotice", billId: "b-1" },
      { type: "AcknowledgeNotice", billId: "b-2", paperlessId: 12 },
    ]);
    expect(done.map((d) => d.undo?.type ?? null)).toEqual(["UndoAttach", null]);
  });

  it("28 Dec: another person said Different bills: the Notice's words, OK on the bill (by name only), no Undo", () => {
    const said = { notice: "said_different", title: "Different bills", text: "Mickey said your bill B-40 and a bill of theirs are different bills. Dues stopped asking about them. If they are the same, tell an admin.", billId: "b-3", expenseId: "e-1", reference: "B-40", pair: "p-1" } as unknown as NoticeRead;
    const two = { ...said, pair: "p-2" } as NoticeRead;
    const [d, d2] = homeView(raw([], { notices: [said, two] })).done;
    expect(d!.key).not.toBe(d2!.key); // one Notice per pair (r2 1)
    expect(d2!.ok).toEqual({ type: "AcknowledgeNotice", billId: "b-3", pair: "p-2" });
    expect([d!.title, d!.text.map(W.plain), d!.ok, d!.undo]).toEqual(["Different bills", ["Mickey said your bill B-40 and a bill of theirs are different bills. Dues stopped asking about them. If they are the same, tell an admin."], { type: "AcknowledgeNotice", billId: "b-3", pair: "p-1" }, null]);
  });

  it("Move on a bill Dues added (MoveAttach): where it is now, for the picker; none on any other message, or with its payment unread", () => {
    const expenses = new Map([["e-1", expense("e-1", "E-1")]]);
    expect(homeView(raw([], { notices: [added("b-1"), sameFile], expenses })).done.map((d) => d.move)).toEqual([{ billId: "b-1", ref: "E-1" }, null]);
    expect(homeView(raw([], { notices: [{ ...added("b-1"), expenseId: "e-404" } as NoticeRead] })).done[0]!.move).toBeNull();
  });

  it("6: every Undo Home can offer is one of the six undo commands", () => {
    const view = homeView(raw([payback, mismatch], { notices: [added("b-1"), added("b-2"), sameFile] }));
    const undos = view.done.flatMap((d) => (d.undo ? [d.undo.type] : []));
    expect(undos.length).toBeGreaterThan(0);
    for (const u of undos) expect(UNDO_COMMANDS).toContain(u);
  });
});

describe("Advance and lists", () => {
  it("one block per Fund with an advance; none for a Fund without one", () => {
    const two = raw([], {
      advances: [
        { fundId: "f-1", name: "Makerspace", total: rs(50000), left: rs(6800), state: "amber" },
        { fundId: "f-2", name: "Travel grant", total: null, left: null, state: "hidden" },
        { fundId: "f-3", name: "Workshop", total: rs(1000), left: rs(-300), state: "red" },
      ],
    });
    const blocks = homeView(two).advances;
    expect(blocks.map((b) => [b.fund, b.state, W.plain(b.line)])).toEqual([
      ["Makerspace", "amber", "13.6% left of ₹50,000.00"],
      ["Workshop", "red", "₹300.00 of your own money spent"],
    ]);
    expect(homeView(raw([], { advances: [] })).advances).toEqual([]);
  });

  // Round 4 (decided, replaces round 3's A2): a bill that waits for an answer counts in Ready and the row says so; the
  // Ready part is exact, every bill and the draft.
  const p = (paise: number) => ({ paise, currency: "INR" as const });
  const file = (more: Record<string, unknown>) => ({ fundId: "f-1", bills: [], billIds: [], total: p(0), notEstimated: p(0), estimated: p(0), canFile: false, draft: null, ...more });
  it("R4: a fund whose bills all wait for an answer has a Ready row that says so, at the full figure; never \"0 bills\"", () => {
    const blocked = file({ bills: [{ billId: "b-1", block: { reason: "needs_description", field: "whatFor" }, amount: p(90_000), estimated: false }] });
    const v = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [blocked], filedAwaitingMoney: [], toCheck: [] } as never }));
    expect(v.ready).toEqual([{ key: "f-1", fund: "Makerspace", line: "1 bill: 1\u00a0needs your answer.", amount: p(90_000), claimId: null, prepare: false }]);
    expect(v.advances[0].amounts.ready.paise).toBe(90_000);
  });
  it("claim spec, Home rows: a Ready row prepares a claim when its fund has none and a bill can be claimed, else opens the claim being prepared", () => {
    const ready = file({ bills: [{ billId: "b-1", block: null, amount: p(10_000), estimated: false }], billIds: ["b-1"], canFile: true });
    const prepared = file({ fundId: "f-2", bills: [{ billId: "b-2", block: null, amount: p(5_000), estimated: false }], billIds: ["b-2"], canFile: true, draft: { claimId: "c-9", billIds: ["b-3"], toCheck: [], total: p(1_000), notEstimated: p(1_000), estimated: p(0) } });
    const v = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [ready, prepared], filedAwaitingMoney: [], toCheck: [] } as never }));
    expect(v.ready.map((r) => [r.key, r.claimId, r.prepare])).toEqual([["f-1", null, true], ["f-2", "c-9", false]]);
  });
  it("brief r2: a fund whose claimable bills are all still to check offers no Prepare claim (a bill not checked never goes on a claim)", () => {
    const unchecked = file({ bills: [{ billId: "b-1", block: null, amount: p(10_000), estimated: true, toCheck: true }], billIds: ["b-1"], canFile: true });
    const v = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [unchecked], filedAwaitingMoney: [], toCheck: [] } as never }));
    expect(v.ready.map((r) => r.prepare)).toEqual([false]);
  });
  it("R4: the Ready line counts bills to check and bills that need an answer apart", () => {
    expect([W.readyLine(3, 0), W.readyLine(3, 1), W.readyLine(5, 1, 2), W.readyLine(2, 0, 1)]).toEqual(["3 bills.", "3 bills: 1\u00a0to check.", "5 bills: 1\u00a0to check, 2\u00a0need your answer.", "2 bills: 1\u00a0needs your answer."]);
  });
  it("To check is one definition: every unconfirmed bill with a document, held or on a draft claim too; the Ready rows' counts add up to the bills to check", () => {
    const a = file({ bills: [{ billId: "b-1", block: null, amount: p(10_000), estimated: false, toCheck: true }, { billId: "b-2", block: { reason: "check" }, amount: p(5_000), estimated: true, toCheck: true }, { billId: "b-3", block: null, amount: p(1_000), estimated: true, toCheck: false }], draft: { claimId: "c-1", billIds: ["b-4", "b-5"], toCheck: [{ billId: "b-5", expenseId: "e-5" }], total: p(2_000), notEstimated: p(2_000), estimated: p(0) } });
    const b = file({ fundId: "f-2", bills: [{ billId: "b-6", block: null, amount: p(3_000), estimated: false, toCheck: true }] });
    const home = { waitingForInvoice: [], readyToFile: [a, b], filedAwaitingMoney: [], toCheck: [] } as never;
    const v = homeView(raw([], { home }));
    expect(v.ready.map((r) => r.line)).toEqual(["5 bills: 3\u00a0to check, 1\u00a0needs your answer.", "1 bill: 1\u00a0to check."]);
    expect([a, b].flatMap((f) => toCheckIn(f as never)).map((x) => x.billId)).toEqual(["b-1", "b-2", "b-5", "b-6"]);
  });
  it("Check N bills: one row linking bill review, its N every bill to check (a delivery not yet come too), at least the Ready rows'; none at 0", () => {
    const a = file({ bills: [{ billId: "b-1", expenseId: "e-1", block: null, amount: p(10_000), estimated: false, toCheck: true }, { billId: "b-2", expenseId: "e-2", block: { reason: "check" }, amount: p(5_000), estimated: true, toCheck: true }], draft: { claimId: "c-1", billIds: ["b-5"], toCheck: [{ billId: "b-5", expenseId: "e-5" }], total: p(2_000), notEstimated: p(2_000), estimated: p(0) } });
    const all = ["b-1", "b-2", "b-5", "b-9"].map((billId) => ({ billId, expenseId: "e-1" })); // b-9: its delivery has not come
    const v = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [a], filedAwaitingMoney: [], toCheck: all } as never }));
    const row = v.needs.find((r) => r.href === "/bills/review");
    expect(row && { title: row.title, text: W.plain(row.text), glyph: row.glyph }).toEqual({ title: "Check 4 bills", text: "Dues read 4 new bills. Confirm what it read before they can be claimed.", glyph: "file" });
    expect(v.ready[0].line).toBe("3 bills: 3\u00a0to check, 1\u00a0needs your answer.");
    const one = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [file({ bills: [{ billId: "b-1", expenseId: "e-1", block: null, amount: p(10_000), estimated: false, toCheck: true }] })], filedAwaitingMoney: [], toCheck: [{ billId: "b-1", expenseId: "e-1" }] } as never }));
    expect(one.needs.find((r) => r.href)?.title).toBe("Check 1 bill");
    expect(W.plain(one.needs.find((r) => r.href)!.text)).toBe("Dues read 1 new bill. Confirm what it read before it can be claimed.");
    const none = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [file({ bills: [{ billId: "b-1", expenseId: "e-1", block: null, amount: p(10_000), estimated: false, toCheck: false }] })], filedAwaitingMoney: [], toCheck: [] } as never }));
    expect(none.needs.some((r) => r.href)).toBe(false);
  });
  it("R4: a Waiting row holds only what still waits for a bill, and says how much has its bill", () => {
    const order = expense("e-1", "E-1", { amount: p(487_000), payee: "Sample Tools", whatFor: "Solder" });
    const v = homeView(raw([], { expenses: new Map([["e-1", order]]), home: { waitingForInvoice: [{ expenseId: "e-1", amount: p(277_000) }], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never }));
    expect([v.waiting[0].amount, v.waiting[0].part && W.plain(v.waiting[0].part)]).toEqual([p(277_000), "₹2,100.00 of ₹4,870.00 has its bill."]);
    expect(v.advances[0].amounts.waiting.paise).toBe(277_000);
  });
  it("A1: the Ready part is exact to the paisa and holds a draft claim's bills too; the row keeps the rounded-up total", () => {
    const both = file({ bills: [{ billId: "b-1", block: null, amount: p(44_025), estimated: false }], billIds: ["b-1"], canFile: true, total: p(44_100), notEstimated: p(44_025), draft: { claimId: "c-1", billIds: ["b-2"], total: p(20_000), notEstimated: p(20_000), estimated: p(0) } });
    const v = homeView(raw([], { home: { waitingForInvoice: [], readyToFile: [both], filedAwaitingMoney: [], toCheck: [] } as never }));
    expect(v.ready.map((r) => r.amount?.paise)).toEqual([44_100]);
    expect(v.advances[0].amounts.ready.paise).toBe(64_025);
    expect(v.advances[0].parts.ready).toBe(64_025);
  });

  it("R5: Sent is the claim's exact lines, not its rounded-up total, so the parts foot to the paisa", () => {
    const claims = new Map([["k-1", { id: "k-1", label: "2026/December1", fundId: "f-1", total: p(236_100), exact: p(236_025), bills: 1, submittedOn: "2026-12-04" }]]);
    const v = homeView(raw([], { claims, home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [{ claimId: "k-1" }], toCheck: [] } as never }));
    expect(v.advances[0].amounts.sent.paise).toBe(236_025);
    expect(v.sent[0].amount?.paise).toBe(236_100);
  });
  it("claim page part 2: a Sent row and its No money yet row open the claim's page", () => {
    const claims = new Map([["k-1", { id: "k-1", label: "2026/October1", fundId: "f-1", total: p(236_100), exact: p(236_025), bills: 1, submittedOn: "2026-10-04" }]]);
    const unpaid = it_({ rule: "claim_unpaid", title: "Claim unpaid", claimId: "k-1", days: 79 });
    const v = homeView(raw([unpaid], { claims, home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [{ claimId: "k-1" }], toCheck: [] } as never }));
    expect(v.sent.map((r) => r.href)).toEqual(["/claims/k-1"]);
    expect(v.needs.find((r) => r.key.startsWith("claim_unpaid:"))?.href).toBe("/claims/k-1");
  });
  it("R5: what Out holds beyond the three lists is said under the tube, never dropped; none when it foots", () => {
    const gap = homeView(raw([], { advances: [{ fundId: "f-1", name: "Makerspace", total: p(100_000), left: p(80_000), state: "green" }] as never })).advances[0];
    expect(gap.gap && W.plain(gap.gap)).toBe("₹200.00 of what's out is on none of these lists: a refund still to come, a claim paid short, or a closed payment.");
    const over = file({ bills: [{ billId: "b-1", block: null, amount: p(30_000), estimated: false }] });
    const more = homeView(raw([], { advances: [{ fundId: "f-1", name: "Makerspace", total: p(100_000), left: p(80_000), state: "green" }] as never, home: { waitingForInvoice: [], readyToFile: [over], filedAwaitingMoney: [], toCheck: [] } as never })).advances[0];
    expect(more.gap && W.plain(more.gap)).toBe("Your bills come to ₹100.00 more than you paid; the claim asks for the bills.");
    const even = file({ bills: [{ billId: "b-1", block: null, amount: p(20_000), estimated: false }] });
    expect(homeView(raw([], { advances: [{ fundId: "f-1", name: "Makerspace", total: p(100_000), left: p(80_000), state: "green" }] as never, home: { waitingForInvoice: [], readyToFile: [even], filedAwaitingMoney: [], toCheck: [] } as never })).advances[0].gap).toBeNull();
  });

  it("15: the tube's boundaries match the board at 350 for the amber day", () => {
    expect(bounds(350, { left: 6800, waiting: 9170, ready: 9185, sent: 24845 })).toEqual([0, 48, 112, 176, 350]);
    expect(segments(bounds(350, { left: 50000, waiting: 0, ready: 0, sent: 0 }), 8, false).map((s) => s.cls)).toEqual(["lit", "em"]);
  });
});

describe("Finish your details (settings spec 28 Dec, section 7)", () => {
  const blank = { fullName: "Kim Possible", employeeCode: "", designation: " " };
  it("shows one row with the fields the claim form still needs, opening Settings, counted; none once the profile is complete", () => {
    const v = homeView(raw([], { profile: blank }));
    const row = v.needs.find((r) => r.key === "profile");
    expect(row && { group: row.group, glyph: row.glyph, title: row.title, text: W.plain(row.text), href: row.href }).toEqual({
      group: "fix",
      glyph: "file",
      title: "Finish your details",
      text: "Your claim form needs your employee code and designation.",
      href: "/settings#you",
    });
    expect(needsCount(v.needs)).toBe(1);
    expect(homeView(raw([], { profile: { ...blank, employeeCode: "KP-7", designation: "Cheerleader" } })).needs).toEqual([]);
  });
});

describe("People on Home (SPEC-people §5, §6; 5.8a)", () => {
  const waiting = (e: ExpenseRead) =>
    homeView(raw([late("e-1", 16)], { expenses: new Map([["e-1", e]]), home: { waitingForInvoice: [{ expenseId: "e-1", amount: rs(6400) }], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never }));

  it("Bill still missing asks the Orderer for the shop's bill when someone else ordered it", () => {
    const v = waiting(expense("e-1", "E-1", { payee: "Sample Tools", orderer: "Daisy" }));
    expect(v.needs[0]).toMatchObject({ title: "Bill still missing" });
    expect(W.plain(v.needs[0]!.text)).toMatch(/Ask Daisy for the Sample Tools bill\.$/);
    expect(v.waiting[0]).toMatchObject({ with: "Daisy" });
    expect(W.billWith("Daisy")).toBe("Bill with Daisy");
  });

  it("a Payback's payee is no shop: Ask Daisy for the bill", () => {
    const v = waiting(expense("e-1", "E-1", { payee: "Daisy", payback: true, orderer: "Daisy" }));
    expect(W.plain(v.needs[0]!.text)).toMatch(/Ask Daisy for the bill\.$/);
  });

  it("ordered by Me: Add the bill, and no one has it", () => {
    const v = waiting(expense("e-1", "E-1", { orderer: null }));
    expect(W.plain(v.needs[0]!.text)).toMatch(/Add the bill\.$/);
    expect(v.waiting[0]).toMatchObject({ with: null });
  });

  it("the What for? step carries what each payment needs to ask and shows", () => {
    const e = expense("e-1", "E-1", { whatFor: null, askKind: true, payback: false, orderer: "Daisy", purposeId: null });
    const v = homeView(raw([it_({ rule: "needs_description", title: "", expenseIds: ["e-1"] })], { expenses: new Map([["e-1", e]]), people: { persons: [{ name: "Blossom" }, { name: "Daisy" }], picked: ["Daisy"] } }));
    expect(v.needs[0]!.whatFor).toEqual([expect.objectContaining({ askKind: true, payback: false, orderer: "Daisy", fundId: "f-1", purposeId: null })]);
    expect(v.sheet.people).toEqual({ names: ["Blossom", "Daisy"], picked: ["Daisy"] });
  });

  it("This also happens, the same words before and after (§1, §2)", () => {
    const refs: W.Refs = { bill: () => null, expense: (id) => ({ "e-1": "E-213", "e-2": "E-214" })[id] ?? null, purpose: () => null, paid: () => rs(900), payee: () => "Daisy" };
    const command = { type: "CorrectExpense", expenseId: "e-1", kind: "payback" } as const;
    const events = [
      { type: "PersonAdded", personId: "p-1", name: "Daisy", expenseId: "e-1", claimantId: "c-1" },
      { type: "ExpenseCorrected", expenseId: "e-1", changes: { payback: { from: false, to: true }, ordererId: { from: null, to: "p-1" } } },
      { type: "PayeeKindSet", expenseId: "e-1", payee: "Daisy", kind: "payback" },
      { type: "ExpenseCorrected", expenseId: "e-2", changes: { payback: { from: false, to: true }, ordererId: { from: null, to: "p-1" } } },
    ] as unknown as W.ChangeEvent[];
    expect(changesBeyond(command, events, refs, "now").map(W.plain)).toEqual([
      "Daisy joins the names everyone can pick.",
      "E-213 becomes a payback: Dues waits for a ₹900.00 bill from any shop.",
      "From now on, Dues treats payments to Daisy as paying someone back.",
      "E-214 to Daisy becomes a payback, ordered by Daisy: Dues waits for a ₹900.00 bill from any shop.",
      "There's no Undo for this.",
    ]);
    expect(changesBeyond(command, events, refs, "past").slice(-1).map(W.plain)).toEqual(["To change one back, open it and use Edit."]);
  });

  it("each other payment an answer changes is listed by reference with what changes (fix round 1, 4)", () => {
    const refs: W.Refs = { bill: () => null, expense: (id) => ({ "e-1": "E-213", "e-2": "E-214", "e-3": "E-215" })[id] ?? null, purpose: () => null, payee: () => "Daisy" };
    const command = { type: "CorrectExpense", expenseId: "e-1", kind: "service" } as const;
    const events = [
      { type: "ExpenseCorrected", expenseId: "e-1", changes: { kind: { from: "shop", to: "service" } } },
      { type: "PayeeKindSet", expenseId: "e-1", payee: "Daisy", kind: "service" },
      { type: "ExpenseCorrected", expenseId: "e-2", changes: { kind: { from: "shop", to: "service" } } },
      { type: "ExpenseCorrected", expenseId: "e-3", changes: { kind: { from: "online", to: "service" } } },
    ] as unknown as W.ChangeEvent[];
    expect(changesBeyond(command, events, refs, "now").map(W.plain)).toEqual([
      "From now on, Dues treats payments to Daisy as a service.",
      "E-214 to Daisy changes from Shop to Service.",
      "E-215 to Daisy changes from Online order to Service.",
      "There's no Undo for this.",
    ]);
  });
});
