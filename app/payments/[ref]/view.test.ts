import { describe, expect, it } from "vitest";
import { formatRupees } from "@/src/money/money";
import type { ExpenseRead } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import { type BillRow, paymentView, type Raw } from "./view";
import * as W from "./words";
import { presses } from "./load";

// Payment spec tests 1, 3, 8, 9 and 10, and the brief's bill-to-come words, on the page as data. Fictional shops and money.
const rs = (rupees: number) => ({ paise: Math.round(rupees * 100), currency: "INR" as const });
const bill = (id: string, more: Record<string, unknown> = {}) => ({ id, reference: `B-${id}`, kind: "invoice", amount: rs(2100), billNo: "ACM/3391", billDate: "2026-12-11", status: "ready", fulfilledOn: "2026-12-10", claimable: rs(2100), confirmed: true, ...more });
/** Its one part, as the read gives it (partsOf): the whole Payment. */
const onePart = (e: ExpenseRead): ExpenseRead => ({ ...e, parts: e.parts ?? [{ id: null, amount: e.amount, paidOn: e.paidOn, paymentMethodId: e.paymentMethodId, fromExpenseId: null, proofs: [], screenshot: null }] });
const expense = (more: Record<string, unknown> = {}) =>
  onePart({ id: "e-1", reference: "E-213", status: "open", closedReason: null, paidBackBy: null, reason: { code: "ready_to_file" }, amount: rs(4870), kind: "online", paidOn: "2026-12-09", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", purposeId: null, paymentMethodId: null, upiRef: null, orderRef: null, notes: null, mergeWith: [], bills: [bill("431")], refunds: [], ...more } as unknown as ExpenseRead);
const raw = (e: ExpenseRead, toCheck: string[] = [], more: Partial<Raw> = {}): Raw => ({
  name: "Kim Possible",
  today: "2026-12-23",
  expense: e,
  home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: toCheck.map((billId) => ({ billId, expenseId: "e-1" })) } as never,
  funds: [{ id: "f-1", name: "Makerspace" }] as never,
  prompt: { funds: [{ id: "f-1", name: "Makerspace", chip: "Makerspace · Advance" }], purposes: [], preselectedFundId: "f-1", preselectedPurposeId: null, preselectedPaymentMethodId: null, paymentMethods: [] } as never,
  purposes: [],
  methods: [],
  ...more,
});
const status = (e: ExpenseRead, toCheck: string[] = []) => paymentView(raw(e, toCheck)).status;
const bills = (e: ExpenseRead, toCheck: string[] = []) => paymentView(raw(e, toCheck)).rows.filter((r): r is BillRow => r.kind === "bill");

describe("word sheet 22 Dec on a payment (owner: all yes, 27 Dec)", () => {
  it("B2: a bill says which claim it is on: a sent one, or your next one (r2 item 1)", () => {
    const [sent] = bills(expense({ bills: [bill("431", { status: "claimed", claim: "submitted" })] }));
    expect(sent!.state).toBe("On a sent claim.");
    const [next] = bills(expense({ bills: [bill("431", { status: "claimed", claim: "draft" })] }));
    expect(next!.state).toBe("On your next claim.");
    const [theirs] = paymentView(raw(expense({ bills: [bill("431", { status: "claimed", claim: "draft" })] }), [], { look: { name: "Goofy" } })).rows.filter((r): r is BillRow => r.kind === "bill");
    expect(theirs!.state).toBe("On Goofy's next claim.");
  });
  it("B2: waiting for money only once a bill is on a sent claim; only on the next claim, it isn't sent yet (r2 item 2)", () => {
    const on = (...claims: string[]) => status(expense({ reason: { code: "in_claim" }, bills: claims.map((c, i) => bill(`43${i}`, { status: "claimed", claim: c })) }));
    expect(on("submitted").title).toBe("On a claim, waiting for money");
    expect(on("draft", "submitted").title).toBe("On a claim, waiting for money");
    expect(on("draft").title).toBe("On your next claim");
    expect(paymentView(raw(expense({ reason: { code: "in_claim" }, bills: [bill("431", { status: "claimed", claim: "draft" })] }), [], { look: { name: "Goofy" } })).status.title).toBe("On Goofy's next claim");
  });
  it("Q4: Don't claim it on a bill the sent money with no bill included: this bill, and nothing for you to do", async () => {
    const W = await import("./words");
    expect(HW.plain(W.PART2.sentAlready(rs(50), rs(300)))).toBe("₹50.00 of this bill already went to the university inside the ₹300.00 you sent with no bill. Nothing for you to do.");
  });
  it("B9: a refund Dues waits for is Home's own line", async () => {
    const W = await import("./words");
    expect(W.PART2.refundExpected(rs(870), true)).toEqual(HW.refundAwaited(rs(870), true));
  });
});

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
    expect(status(expense({ reason: { code: "in_claim" }, bills: [bill("431", { status: "claimed", claim: "submitted" })] })).title).toBe("On a claim, waiting for money"); // word sheet B2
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
    expect(HW.plain(over.text)).toBe("The bills come to ₹100.00 more than you paid. If you paid the rest in another go, add a part. Else correct a bill or what you paid.");
  });

  it("10: a payment waiting for its bill has Add the bill as its main button (owner P2 = A), its sentence ending Add the bill.", () => {
    const s = status(expense({ reason: { code: "bill_missing" }, paidOn: "2026-12-06", whatFor: "Soldering stations", amount: rs(6400) }));
    expect(s.main).toEqual({ kind: "add" });
    expect(status(expense({ reason: { code: "awaiting_goods" } })).main).toEqual({ kind: "add" });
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

// A look at another person's payment (everyone spec 25 Dec, word rows 64 to 74; fix round 2, items 5, 6 and 8): Mickey Mouse is
// the person, in the third person; every status ends "Nothing for you to do."; the person's own page is unchanged.
describe("a look", () => {
  const look = (e: ExpenseRead, toCheck: string[] = []) => paymentView(raw(e, toCheck, { look: { name: "Mickey Mouse" } }));
  const said = (e: ExpenseRead, toCheck: string[] = []) => ((s) => `${s.title} · ${HW.plain(s.text)}`)(look(e, toCheck).status);

  it("item 8: mismatch, either way, names the person", () => {
    expect(said(expense({ reason: { code: "mismatch", amount: rs(100) } }))).toBe("Doesn't add up by ₹100.00 · ₹100.00 of what Mickey Mouse paid has no bill or refund. Nothing for you to do.");
    expect(said(expense({ reason: { code: "mismatch", amount: rs(-100) } }))).toMatch(/· The bills come to ₹100\.00 more than Mickey Mouse paid\. Nothing for you to do\.$/);
  });

  it("item 8: a refund to come asks nothing of the admin", () => {
    const refund = { id: "r-1", amount: rs(1800), status: "expected", billId: "431", reason: "partial", claimAs: "net" };
    expect(said(expense({ reason: { code: "refund_owed" }, refunds: [refund] }))).toBe("Refund to come · ₹1,800.00 is coming back from Acme Online. Nothing for you to do.");
  });

  it("items 5 and 8: bills to check are a state, not an order, and the person confirms them", () => {
    const one = [bill("436", { confirmed: false })];
    expect(said(expense({ bills: one }), ["436"])).toBe("1 bill to check · ₹2,100.00 on bill B-436 is what Dues read. Mickey Mouse confirms it before the bill can be claimed. Nothing for you to do.");
    const three = ["436", "437", "438"].map((id) => bill(id, { confirmed: false, amount: null }));
    expect(said(expense({ bills: three }), ["436", "437", "438"])).toBe("3 bills to check · Dues read 3 bills on this payment. Mickey Mouse confirms what it read before they can be claimed. Nothing for you to do.");
    expect(status(expense({ bills: three }), ["436", "437", "438"]).title).toBe("Check 3 bills"); // own page unchanged
  });

  it("item 8: closed, written off or paid back, names the person", () => {
    const closed = (more: Record<string, unknown>) => said(expense({ status: "closed", reason: null, ...more }));
    expect(closed({ closedReason: "written_off" })).toBe("Closed · Mickey Mouse closed it without claiming the rest. Nothing for you to do.");
    expect(closed({ paidBackBy: "Goofy", closedReason: "paid_back" })).toBe("Closed · Goofy paid Mickey Mouse back, so this payment is closed. Nothing for you to do.");
  });

  it("item 5: a bill in money moved here names who moved it; the own page keeps 'you'", () => {
    const e = expense({ bills: [bill("442", { status: "claimed_on_moved_line" })] });
    expect(look(e).rows.filter((r): r is BillRow => r.kind === "bill")[0]!.state).toBe("Included in money Mickey Mouse moved here.");
    expect(bills(e)[0]!.state).toBe("Included in money you moved here.");
  });

  it("item 6: the bill limit's why on a look is its own sentence", () => {
    expect(W.LOOK_LIMIT_WHY("Mickey Mouse")).toBe("Finance usually turns down a single bill this large. Mickey Mouse can still claim it.");
  });
});

describe("r3 3: a share refused for a reason other than parts over the bill says that reason, never \"ask them to lower theirs\"", () => {
  const said = (next: "say_share" | "share_or_pick" | "shares_too_much", why: string | null) => {
    const q = { kind: "share" as const, next, name: "Dexter", left: rs(2500), share: false, why };
    const row = bills(expense(), []).length && paymentView(raw(expense(), [], { offers: { bills: {}, short: [], close: null, asks: { "431": q } } })).rows.find((r): r is BillRow => r.kind === "bill");
    return row && row.ask ? HW.plain(row.ask.text) : null;
  };
  it("each reason in its own words, on every share step", () => {
    for (const next of ["say_share", "share_or_pick", "shares_too_much"] as const) {
      expect(said(next, "locked")).toBe("Your bill is on a claim you've sent, so your part can't change now. Nothing for you to do.");
      expect(said(next, "picked_to_claim")).toBe("An admin chose who claims this bill. To change that, ask an admin.");
      expect(said(next, "not_shared")).toBe("Nobody else has this bill now, so there is no part to say. Nothing for you to do.");
      expect(said(next, "share")).toBe("What came back on this bill leaves no part of it to say. Nothing for you to do.");
      expect(said(next, "invalid_transition")).toBe("Your part of this bill can't be said now.");
    }
  });
  it("parts over the bill keep their words: ask Dexter to lower theirs", () => {
    expect(said("say_share", "shares_exceed_bill")).toBe("How much of it did you pay? ₹2,500.00 of the bill is left. Ask Dexter to lower theirs.");
    expect(said("shares_too_much", "shares_exceed_bill")).toBe("Your parts add up to more than the bill. Ask Dexter to lower theirs.");
  });
});

// Payment parts (owner P1, 28 Dec; design D2–D4, section 4 and test 14): Mickey paid Sample Tools ₹3,000.00 on 15 Dec by UPI
// and ₹3,000.00 on 19 Dec by card for one ₹6,000.00 bill.
describe("payment parts on the page", () => {
  const methods = [{ id: "m-upi", label: "UPI", archived: false }, { id: "m-card", label: "HDFC card", archived: false }] as never;
  const part = (id: string | null, rupees: number, paidOn: string, paymentMethodId: string | null, proofs: number[] = [], screenshot: number | null = proofs[0] ?? null) => ({ id, amount: rs(rupees), paidOn, paymentMethodId, fromExpenseId: null, proofs, screenshot });
  const twoGoes = (more: Record<string, unknown> = {}) =>
    expense({ amount: rs(6000), paidOn: "2026-12-15", paymentMethodId: "m-upi", upiRef: "612345678901", parts: [part(null, 3000, "2026-12-15", "m-upi", [71]), part("p-2", 3000, "2026-12-19", "m-card")], ...more });
  const page = (e: ExpenseRead, more: Partial<Raw> = {}) => paymentView(raw(e, [], { methods, ...more }));

  it("the head says Paid in 2 goes; one part says nothing new", () => {
    expect(page(twoGoes()).goes).toBe("Paid in 2 goes");
    expect(page(expense()).goes).toBeNull();
    expect(page(expense()).parts).toEqual([]);
  });

  it("Details: the parts in partsOf's order (the first, then by day) replace Paid on and Paid with; a Screenshot link only where there is one", () => {
    const v = page(twoGoes({ parts: [part(null, 3000, "2026-12-15", "m-upi", [71]), part("p-2", 2500, "2026-12-19", "m-card"), part("p-3", 500, "2026-12-21", null)] }));
    expect(v.details.map((d) => d.label)).toEqual(["UPI reference", "Claim from"]);
    expect(v.parts.map((p) => [p.id, p.amount && formatRupees(p.amount), p.day, p.method, p.screenshot])).toEqual([
      [null, "₹3,000.00", "15 Dec", "UPI", "/payments/E-213/screenshot/71"],
      ["p-2", "₹2,500.00", "19 Dec", "HDFC card", null],
      ["p-3", "₹500.00", "21 Dec", null, null],
    ]);
    expect(v.goes).toBe("Paid in 3 goes");
  });

  it("r2 5, 6: no Screenshot link for a file Dues can't show (no checksum, before 0036), nor on an admin's look", () => {
    const shots = twoGoes({ parts: [part(null, 3000, "2026-12-15", "m-upi", [71]), part("p-2", 3000, "2026-12-19", "m-card", [72], null)] });
    expect(page(shots).parts.map((p) => p.screenshot)).toEqual(["/payments/E-213/screenshot/71", null]);
    expect(page(shots, { look: { name: "Goofy" } }).parts.map((p) => p.screenshot)).toEqual([null, null]);
  });

  it("r2 16: Same bill twice refused because the payment that would close was paid in several goes: what is true, then what to do", () => {
    expect(W.ASK.duplicate.cant(false, "parts", true)).toBe("The other payment was paid in more than one go, so it can't close as the same payment. Keep the other payment instead.");
    expect(W.ASK.duplicate.cant(false, "parts", false)).toBe("The other payment was paid in more than one go, so it can't close as the same payment. Remove its parts on its page first.");
  });

  it("the Edit sheet's amount is the first go", () => {
    expect(page(twoGoes()).edit).toMatchObject({ amount: rs(3000), amountLabel: "First go" });
    expect(page(expense()).edit.amountLabel).toBe("What you paid");
  });

  it("bills over what was paid: the words name adding a part; the other way, and a look, are unchanged", () => {
    const over = status(expense({ reason: { code: "mismatch", amount: rs(-3000) } }));
    expect(HW.plain(over.text)).toBe("The bills come to ₹3,000.00 more than you paid. If you paid the rest in another go, add a part. Else correct a bill or what you paid.");
    expect(over.main).toEqual({ kind: "correct" });
    expect(HW.plain(status(expense({ reason: { code: "mismatch", amount: rs(100) } })).text)).toBe("₹100.00 of what you paid has no bill or refund. Add a bill, record a refund, or correct what you paid.");
    expect(HW.plain(paymentView(raw(expense({ reason: { code: "mismatch", amount: rs(-3000) } }), [], { look: { name: "Goofy" } })).status.text)).toBe("The bills come to ₹3,000.00 more than Goofy paid. Nothing for you to do.");
  });

  it("a payment that became a part: its page says so, links to the payment it is part of, and has no controls", () => {
    const v = page(expense({ id: "e-214", reference: "E-214", status: "deleted", reason: null, partOf: { reference: "E-213" } }));
    expect(v.status.title).toBe("Part of E-213");
    expect(HW.plain(v.status.text)).toBe("It is one of the goes E-213 was paid in. Nothing for you to do.");
    expect(v.status.main).toEqual({ kind: "partOf", href: "/payments/E-213", ref: "E-213" });
    expect(v.open).toBe(false);
  });
});

describe("verify 28 Dec: one question per bill, the one with the most to press", () => {
  const dup = (keep: number, different: boolean) => ({ kind: "duplicate", ref: "B-1", other: null, by: {}, keep: Array(keep).fill({}), refused: null, different: different ? {} : null }) as never;
  const share = (can: boolean) => ({ kind: "share", next: "say_share", name: "Dexter", left: null, share: can, why: can ? null : "too_much" }) as never;
  const payback = (can: boolean) => ({ kind: "payback", name: "Dexter", mark: can ? {} : null, draft: false }) as never;
  it("You both have it wins when it can be answered", () => {
    expect(presses(share(true))).toBeGreaterThan(presses(dup(2, true)));
    expect(presses(payback(true))).toBeGreaterThan(presses(dup(2, true)));
  });
  it("one with nothing to press yields to a Same bill twice that can, as Home opens the page for it", () => {
    expect(presses(dup(0, true))).toBeGreaterThan(presses(share(false)));
    expect(presses(dup(2, false))).toBeGreaterThan(presses(payback(false)));
  });
  it("else the most buttons; a tie keeps the first", () => {
    expect(presses(dup(1, false))).toBe(presses(dup(0, true)));
    expect(presses(dup(2, true))).toBeGreaterThan(presses(dup(0, true)));
    expect(presses(dup(0, true))).toBeGreaterThan(presses(dup(0, false)));
  });
});

describe("Paid for these together? (task 9.5, fix round 1)", () => {
  const offered = expense({ status: "open", reason: { code: "bill_missing" }, amount: rs(1500), mergeWith: [{ expenseId: "e-2", reference: "E-214", amount: rs(900) }, { expenseId: "e-3", reference: "E-215", amount: rs(600) }] });
  const merge = (takes: boolean | undefined) => paymentView(raw(offered, [], { offers: { bills: {}, short: [], close: null, ...(takes !== undefined && { merge: takes }) } })).merge;
  it("asked only while the offer holds: the engine takes Put their bills here (its mergeHolds rule)", () => {
    expect(merge(true)?.answers.map((a) => a.label)).toEqual([W.MERGE.merge, W.MERGE.separate]);
    expect(merge(false)).toBeNull();
    expect(merge(undefined)).toBeNull();
  });
});
