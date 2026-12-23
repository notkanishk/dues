import { describe, expect, it } from "vitest";
import type { ExpenseRead } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import { type BillRow, paymentView, type Raw } from "./view";

// Payment spec tests 1, 3, 8, 9 and 10, and the brief's bill-to-come words, on the page as data. Fictional shops and money.
const rs = (rupees: number) => ({ paise: Math.round(rupees * 100), currency: "INR" as const });
const bill = (id: string, more: Record<string, unknown> = {}) => ({ id, reference: `B-${id}`, kind: "invoice", amount: rs(2100), billNo: "ACM/3391", billDate: "2026-12-11", status: "ready", fulfilledOn: "2026-12-10", claimable: rs(2100), confirmed: true, ...more });
const expense = (more: Record<string, unknown> = {}) =>
  ({ id: "e-1", reference: "E-213", status: "open", closedReason: null, paidBackBy: null, reason: { code: "ready_to_file" }, amount: rs(4870), kind: "online", paidOn: "2026-12-09", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", purposeId: null, paymentMethodId: null, upiRef: null, orderRef: null, notes: null, bills: [bill("431")], refunds: [], ...more }) as unknown as ExpenseRead;
const raw = (e: ExpenseRead, toCheck: string[] = [], more: Partial<Raw> = {}): Raw => ({
  name: "Kim Possible",
  today: "2026-12-23",
  expense: e,
  home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: toCheck.map((billId) => ({ billId, expenseId: "e-1" })) } as never,
  funds: [{ id: "f-1", name: "Makerspace" }] as never,
  prompt: { funds: [{ id: "f-1", name: "Makerspace", chip: "Makerspace · Advance" }], purposes: [], preselectedFundId: "f-1", preselectedPurposeId: null, preselectedPaymentMethodId: null } as never,
  purposes: [],
  methods: [],
  ...more,
});
const status = (e: ExpenseRead, toCheck: string[] = []) => paymentView(raw(e, toCheck)).status;
const bills = (e: ExpenseRead, toCheck: string[] = []) => paymentView(raw(e, toCheck)).rows.filter((r): r is BillRow => r.kind === "bill");

describe("the status", () => {
  it("1: picks the first true row: closed, settled, a bill to check, mismatch, refund, waiting, ready, on a claim", () => {
    const toCheck = [bill("436", { confirmed: false })];
    expect(status(expense({ status: "closed", closedReason: "written_off", reason: null, bills: toCheck }), ["436"]).title).toBe("Closed");
    expect(status(expense({ status: "settled", reason: null, bills: [bill("431", { status: "reimbursed" })] })).title).toBe("Money received");
    expect(status(expense({ bills: toCheck, reason: { code: "mismatch", amount: rs(100) } }), ["436"]).title).toBe("Check 1 bill");
    expect(status(expense({ reason: { code: "mismatch", amount: rs(100) } })).title).toBe("Doesn't add up by ₹100.00");
    const refund = { id: "r-1", amount: rs(1800), status: "expected", billId: "431", reason: "partial", claimAs: "net" };
    expect(status(expense({ reason: { code: "refund_owed" }, refunds: [refund] })).title).toBe("Refund to come");
    expect(status(expense({ reason: { code: "bill_missing" } })).title).toBe("Needs a bill");
    expect(status(expense({ reason: { code: "awaiting_goods" } })).title).toBe("Not arrived yet");
    expect(status(expense()).title).toBe("Ready to claim");
    expect(status(expense({ reason: { code: "in_claim" } })).title).toBe("On a claim");
  });

  it("settled with every bill cancelled and the refund back: the university paid nothing, so it never says it did (brief 23 Dec)", () => {
    const refund = { id: "r-1", amount: rs(4870), receivedAmount: rs(4870), status: "received", billId: "431", reason: "cancelled", claimAs: null, refundedOn: "2026-12-20" };
    const s = status(expense({ status: "settled", reason: null, bills: [bill("431", { status: "cancelled" })], refunds: [refund] }));
    expect(s.title).toBe("Nothing left to claim");
    expect(HW.plain(s.text)).toBe("Its bills were cancelled and no money is still to come back. Nothing for you to do.");
    expect(s.main).toBeNull();
  });

  it("each closed payment says why, and none has a main button", () => {
    const closed = (more: Record<string, unknown>) => status(expense({ status: "closed", reason: null, ...more }));
    expect(HW.plain(closed({ paidBackBy: "Mickey", closedReason: "paid_back" }).text)).toBe("Mickey paid you back, so this payment is closed. Nothing for you to do.");
    expect(HW.plain(closed({ closedReason: "duplicate" }).text)).toBe("It is the same payment as another one, which stays. Nothing for you to do.");
    expect(HW.plain(closed({ closedReason: "written_off" }).text)).toBe("You closed it without claiming the rest. Nothing for you to do.");
    expect(closed({ closedReason: "written_off" }).main).toBeNull();
  });

  it("2: a finished payment is a record: not open, so the page renders no control; its bills link nowhere", () => {
    const toCheck = [bill("436", { confirmed: false })];
    for (const e of [expense({ status: "closed", closedReason: "written_off", reason: null, bills: toCheck }), expense({ status: "settled", reason: null, bills: toCheck })]) {
      const v = paymentView(raw(e, ["436"]));
      expect(v.open).toBe(false);
      expect(v.status.main).toBeNull();
      expect(v.rows.every((r) => r.kind !== "bill" || r.href === null)).toBe(true);
    }
  });

  it("mismatch: bills short has no main button (Add the bill is not built); bills over opens Edit", () => {
    expect(status(expense({ reason: { code: "mismatch", amount: rs(100) } })).main).toBeNull();
    const over = status(expense({ reason: { code: "mismatch", amount: rs(-100) } }));
    expect(over.main).toEqual({ kind: "correct" });
    expect(HW.plain(over.text)).toBe("The bills come to ₹100.00 more than you paid. Correct a bill or what you paid.");
  });

  it("10: with the upload path absent, a payment waiting for its bill has no main button and its sentence ends Add the bill.", () => {
    const s = status(expense({ reason: { code: "bill_missing" }, paidOn: "2026-12-06", whatFor: "Soldering stations", amount: rs(6400) }));
    expect(s.main).toBeNull();
    expect(HW.plain(s.text)).toBe("₹6,400.00 for Soldering stations, paid 17 days ago. Add the bill.");
    expect(s.tone).toBe("c-low"); // over 14 days
  });
});

describe("Bills", () => {
  it("3: Check the bill and the unconfirmed bill's row link to bill checking at that bill, only for a bill on the person's to-check list", () => {
    const e = expense({ bills: [bill("431"), bill("436", { confirmed: false })] });
    expect(status(e, ["436"]).main).toEqual({ kind: "check", href: "/bills/review?bill=B-436" });
    expect(bills(e, ["436"]).map((b) => b.href)).toEqual([null, "/bills/review?bill=B-436"]);
    expect(bills(e, []).map((b) => b.href)).toEqual([null, null]);
  });

  it("8: a bill over ₹10,000.00 carries the limit line and the low glyph; a cancelled one over it does not", () => {
    const [over, gone] = bills(expense({ bills: [bill("402", { amount: rs(11500), claimable: rs(11500) }), bill("403", { amount: rs(12000), status: "cancelled" })] }));
    expect([over!.limit, over!.glyph]).toEqual([true, "low"]);
    expect([gone!.limit, gone!.glyph, gone!.state]).toEqual([false, "over", "Item cancelled."]);
  });

  it("9: a claim that differs from the bill says so, naming the refund; equal says nothing", () => {
    const refund = { id: "r-1", amount: rs(1800), status: "expected", billId: "402", reason: "partial", claimAs: "net" };
    const [b] = bills(expense({ bills: [bill("402", { amount: rs(11500), claimable: rs(9700) })], refunds: [refund] }));
    expect(b!.claim && HW.plain(b!.claim)).toBe("You claim ₹9,700.00, less the ₹1,800.00 refund.");
    expect(bills(expense())[0]!.claim).toBeNull();
  });

  it("a bill to come: Not arrived yet. until its goods come, then Arrived 8 Dec. (no number, no repeat of the head); counted while still to come (r2, item 6)", () => {
    const toCome = (fulfilledOn: string | null) => bill("440", { status: "expected", fulfilledOn, billNo: null, billDate: null, confirmed: false });
    const v = paymentView(raw(expense({ bills: [bill("431"), toCome(null)] })));
    expect(v.rows.map((r) => r.kind === "bill" && [HW.plain(r.title), r.state])).toEqual([["Bill B-431", "Ready to claim."], ["Bill to come", "Not arrived yet."]]);
    expect(bills(expense({ bills: [toCome("2026-12-08")] }))[0]!.state).toBe("Arrived 8 Dec.");
    expect([v.billsTitle, v.billCount]).toEqual(["Bills", 2]);
  });

  it("r2, item 6: the count is the bills with a document or still to come; never a bill to come cancelled or closed out, nor money with no bill", () => {
    const count = (bs: unknown[]) => paymentView(raw(expense({ bills: bs }))).billCount;
    const toCome = (more: Record<string, unknown> = {}) => bill("440", { kind: null, status: "expected", fulfilledOn: null, billNo: null, billDate: null, confirmed: false, ...more });
    expect(count([bill("431"), toCome()])).toBe(2);
    expect(count([bill("431"), toCome({ status: "cancelled" })])).toBe(1);
    expect(count([bill("431"), toCome({ status: "cancelled", closedAs: "not_claiming" })])).toBe(1);
    expect(count([bill("431"), bill("432", { kind: "no_bill", billNo: null })])).toBe(1);
    expect(count([bill("431"), bill("433", { status: "cancelled" })])).toBe(2); // a returned bill still has its document
  });

  it("part 2: a bill to come closed out with No more bills coming says so, never Item cancelled", () => {
    expect(bills(expense({ bills: [bill("440", { status: "cancelled", kind: null, closedAs: "claim_without_bill" })] }))[0]!.state).toBe("No more bills coming.");
  });

  it("a bill included in another, or in money moved here, says so with no code words (word sheet rule 3)", () => {
    const states = bills(expense({ bills: [bill("441", { status: "covered_by_another_bill" }), bill("442", { status: "claimed_on_moved_line" })] })).map((b) => b.state);
    expect(states).toEqual(["Included in another bill.", "Included in money you moved here."]);
    for (const s of states) expect(s).not.toMatch(/line|covered/i);
  });

  it("refunds sit under their bill, and the heading becomes Bills and refunds with no count", () => {
    const refund = { id: "r-1", amount: rs(1800), status: "expected", billId: "402", reason: "partial", claimAs: "net" };
    const v = paymentView(raw(expense({ bills: [bill("402"), bill("403")], refunds: [refund] })));
    expect(v.rows.map((r) => r.key)).toEqual(["402", "r-1", "403"]);
    expect([v.billsTitle, v.billCount]).toEqual(["Bills and refunds", null]);
  });
});

describe("Details", () => {
  it("names from the person's lists, copied strings in Mono, a row only when it has a value", () => {
    const e = expense({ paymentMethodId: "m-1", upiRef: "634512908817", purposeId: "p-1", orderRef: "402-7712345-9911" });
    const v = paymentView(raw(e, [], { methods: [{ id: "m-1", claimantId: "c-1", label: "UPI", hints: [], archived: false }] as never, purposes: [{ id: "p-1", claimantId: "c-1", name: "O-week", fundId: "f-1", active: true }] as never }));
    expect(v.details).toEqual([
      { label: "Paid on", value: "9 Dec 2026" },
      { label: "Paid with", value: "UPI" },
      { label: "UPI reference", value: "634512908817", mono: true },
      { label: "Claim from", value: "Makerspace" },
      { label: "Trip or event", value: "O-week" },
      { label: "Order number", value: "402-7712345-9911", mono: true },
    ]);
    expect(v.edit).toMatchObject({ methods: [{ id: "m-1", name: "UPI" }], funds: [{ id: "f-1", name: "Makerspace · Advance" }], purpose: { id: "p-1", name: "O-week" } });
  });
});
