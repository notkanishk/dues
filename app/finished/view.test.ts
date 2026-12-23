import { describe, expect, it } from "vitest";
import { plain } from "@/app/_home/words";
import { finishedView, lit, matchOf, type Raw, shown } from "./view";

// Finished spec tests 2 to 8 and 12 on the page as data. Fictional people, shops and money.
const rs = (rupees: number) => ({ paise: Math.round(rupees * 100), currency: "INR" as const });
type Pay = Raw["read"]["payments"][number];
type Claim = Raw["read"]["claims"][number];
const bill = (ref: string, more: Partial<Pay["bills"][number]> = {}): Pay["bills"][number] => ({ reference: ref, status: "reimbursed", billNo: null, vendor: null, description: null, amount: rs(100), ...more });
const pay = (ref: string, more: Partial<Pay> = {}): Pay => ({
  id: `id-${ref}`,
  reference: ref,
  kind: "online",
  status: "settled",
  closedReason: null,
  amount: rs(4870),
  paidOn: "2026-12-09",
  payee: "Acme Online",
  vendor: null,
  whatFor: "Stepper drivers",
  fundId: "f-mk",
  bills: [bill("B-431", { billNo: "ACM/26-27/3391", vendor: "Acme Online Retail", amount: rs(2100), description: "Stepper driver boards" })],
  ...more,
}) as Pay; // the fields of one Pay or the other, one at a time
const claim = (id: string, more: Partial<Claim> = {}): Claim => ({ id, name: "2026/December1", fundId: "f-mk", total: rs(11530), received: rs(11530), reimbursedOn: "2026-12-21", bills: ["B-431", "B-433"], ...more });
const raw = (payments: Pay[], claims: Claim[] = []): Raw => ({ name: "Daisy Duck", read: { payments, claims }, funds: [{ id: "f-mk", name: "Makerspace" }, { id: "f-tg", name: "Travel grant" }] });

describe("order and groups", () => {
  it("2: claims by the day the money came, newest first, same day by name; payments by the day paid in months, same day the higher number first, no day last", () => {
    const v = finishedView(
      raw(
        [pay("E-9", { paidOn: "2026-11-24" }), pay("E-12", { paidOn: null }), pay("E-10", { paidOn: "2026-12-09" }), pay("E-11", { paidOn: "2026-12-09" })],
        [claim("a", { name: "2026/November2", reimbursedOn: "2026-12-04" }), claim("b", { name: "2026/December1" }), claim("c", { name: "2026/November1", reimbursedOn: "2026-12-04" })],
      ),
    );
    expect(v.claims.map((c) => c.name)).toEqual(["2026/December1", "2026/November1", "2026/November2"]);
    const s = shown(v, "");
    expect(s.payments!.map((g) => [g.label, g.rows.map((r) => r.item.ref)])).toEqual([
      ["December 2026", ["E-11", "E-10"]],
      ["November 2026", ["E-9"]],
      ["No date", ["E-12"]],
    ]);
  });

  it("3: a year label only when the claims span more than one year", () => {
    const one = shown(finishedView(raw([], [claim("a"), claim("b", { reimbursedOn: "2026-01-04" })])), "");
    expect(one.claims!.map((g) => g.label)).toEqual([null]);
    const two = shown(finishedView(raw([], [claim("a"), claim("b", { reimbursedOn: "2025-12-30" })])), "");
    expect(two.claims!.map((g) => g.label)).toEqual(["2026", "2025"]);
  });
});

describe("rows", () => {
  it("4: how each payment finished: money received only when the university paid a bill of it", () => {
    const state = (p: Pay) => finishedView(raw([p])).payments[0]!.state;
    expect(state(pay("E-1"))).toBe("Money received");
    expect(state(pay("E-1", { bills: [bill("B-1", { status: "cancelled" })] }))).toBe("Nothing left to claim");
    expect(state(pay("E-1", { bills: [] }))).toBe("Nothing left to claim");
    expect(state(pay("E-1", { status: "closed", closedReason: "paid_back" }))).toBe("Closed, you were paid back");
    expect(state(pay("E-1", { status: "closed", closedReason: "duplicate" }))).toBe("Closed, same as another payment");
    expect(state(pay("E-1", { status: "closed", closedReason: "written_off" }))).toBe("Closed, the rest not claimed");
  });

  it("a closed payment always carries its reason: one with none cannot be built, so no reason is ever invented", () => {
    // @ts-expect-error books.finished's type: closed only with its close reason (deriveExpense says closed only then)
    const p: Pay = { ...pay("E-1"), status: "closed", closedReason: null };
    expect(p.closedReason).toBeNull();
  });

  it("5: a claim paid short says what came and how much less; paid over, how much more; paid whole, nothing", () => {
    const row = (c: Claim) => finishedView(raw([], [c])).claims[0]!;
    const short = row(claim("a", { total: rs(13399), received: rs(13000) }));
    expect(short.received).toBe("₹13,000.00");
    expect(short.mark && [short.mark.glyph, plain(short.mark.line)]).toEqual(["low", "₹399.00 less than the ₹13,399.00 you claimed."]);
    const over = row(claim("a", { total: rs(24845), received: rs(25000) }));
    expect(over.mark && [over.mark.glyph, plain(over.mark.line)]).toEqual([null, "₹155.00 more than the ₹24,845.00 you claimed."]);
    expect(row(claim("a")).mark).toBeNull();
    expect(row(claim("a")).line).toBe("Makerspace, 2 bills");
  });

  it("13: every row links to its payment or claim", () => {
    const v = finishedView(raw([pay("E-213")], [claim("c-1")]));
    expect(v.payments[0]!.href).toBe("/payments/E-213");
    expect(v.claims[0]!.href).toBe("/claims/c-1");
  });
});

describe("search", () => {
  const v = finishedView(raw([pay("E-213"), pay("E-204", { payee: "Sample Tools", whatFor: "Solder wire", amount: rs(1180), status: "closed", closedReason: "duplicate", bills: [] })], [claim("c-1")]));
  const p = v.payments[0]!;
  const c = v.claims[0]!;

  it("6: every word must be found, in any case; a number matches an amount with or without ₹ and commas", () => {
    expect(matchOf(p, ["stepper", "acme"])).toEqual([]);
    expect(matchOf(p, ["stepper", "solder"])).toBeNull();
    expect(matchOf(p, ["STEPPER".toLowerCase()])).toEqual([]);
    for (const w of ["4870", "4,870", "₹4,870.00", "4870.00"]) expect(matchOf(p, [w])).toEqual([]);
    expect(matchOf(p, ["4871"])).toBeNull();
  });

  it("6, 7: B-431 matches its payment and its claim, each saying why; a claim never matches on a payment's what-for", () => {
    expect(matchOf(p, ["b-431"])!.map(plain)).toEqual(["bill B-431"]);
    expect(matchOf(c, ["b-431"])!.map(plain)).toEqual(["bill B-431 on this claim"]);
    expect(matchOf(c, ["stepper"])).toBeNull();
  });

  it("7: the match line names what was found only where the row does not show it", () => {
    expect(matchOf(p, ["3391"])!.map(plain)).toEqual(["bill B-431, No. ACM/26-27/3391"]);
    expect(matchOf(p, ["retail"])!.map(plain)).toEqual(["bill B-431: Acme Online Retail"]);
    expect(matchOf(p, ["boards"])!.map(plain)).toEqual(["bill B-431: Stepper driver boards"]);
    expect(matchOf(p, ["2100"])!.map(plain)).toEqual(["bill B-431, ₹2,100.00"]);
    expect(matchOf(p, ["makerspace"])!.map(plain)).toEqual(["Claim from: Makerspace"]);
    expect(matchOf(p, ["makerspace", "3391"])!.map(plain)).toEqual(["Claim from: Makerspace", "bill B-431, No. ACM/26-27/3391"]);
    expect(matchOf(p, ["december"])).toEqual([]);
    expect(matchOf(p, ["money", "received"])).toEqual([]);
  });

  it("a payee the row does not show (it shows the shop) is still searched, and named: Matches Paid to", () => {
    const amazon = finishedView(raw([pay("E-7", { payee: "Amazon", vendor: "Robu" }), pay("E-8")]));
    const s = shown(amazon, "amazon");
    expect(s.payments!.flatMap((g) => g.rows.map((r) => [r.item.ref, r.why.map(plain)]))).toEqual([["E-7", ["Paid to: Amazon"]]]);
  });

  it("a claim's shown difference (₹300.00 less than…) is matched like any amount", () => {
    const short = finishedView(raw([], [claim("c-9", { total: rs(4870), received: rs(4570) })]));
    expect(matchOf(short.claims[0]!, ["300"])).toEqual([]);
  });

  it("a date is matched only in what the row or its heading shows: the seat's day and month, the month heading", () => {
    expect(matchOf(p, ["dec"])).toEqual([]);
    expect(matchOf(p, ["december"])).toEqual([]);
    expect(matchOf(p, ["9", "dec", "2026"])).toEqual([]);
  });

  it("8: lights each typed word where it was found, and nothing else", () => {
    expect(lit("Stepper drivers", ["step", "rs"])).toEqual([{ mark: "Step" }, "per drive", { mark: "rs" }]);
    expect(lit("Solder", [])).toEqual(["Solder"]);
    expect(lit("aaa", ["aa"])).toEqual([{ mark: "aa" }, "a"]);
    // a letter whose lower case is longer ("İ" is two) would shift the range: light nothing rather than wrong letters
    expect(lit("İnox Tools", ["tools"])).toEqual(["İnox Tools"]);
  });

  it("the sentence counts what is shown; one empty list keeps its heading; nothing matching drops both lists and offers Clear search", () => {
    expect(shown(v, "").sentence).toBe("1 claim and 2 payments. Nothing for you to do.");
    const some = shown(v, "  Solder ");
    expect(some.sentence).toBe("1 payment matches.");
    expect(some.claims).toEqual([]);
    expect(some.payments!.flatMap((g) => g.rows.map((r) => r.item.ref))).toEqual(["E-204"]);
    expect(shown(v, "b-431").sentence).toBe("1 claim and 1 payment match.");
    const none = shown(v, "oscilloscope");
    expect([none.sentence, none.claims, none.payments, none.clear]).toEqual(['Nothing finished matches "oscilloscope". Payments and claims still going are on Home.', null, null, true]);
  });

  it("12: nothing finished: no field, no lists, the sentence and its two lines", () => {
    const s = shown(finishedView(raw([])), "");
    expect([s.field, s.claims, s.payments, s.sentence, s.sub]).toEqual([false, null, null, "Nothing is finished yet. Nothing for you to do.", ["A payment shows here once its money is received or you close it.", "A claim shows here once its money is received."]]);
    expect(shown(v, "").field).toBe(true);
  });
});
