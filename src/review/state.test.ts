import { describe, expect, it } from "vitest";
import type { ReviewBill } from "./bill-review";
import { asGstin, billMore, fieldStop, overLimit, paidMore, stops, totalOpen, worst } from "./state";

// Spec test 1: the screen prints the comp's figures (src/money/money.test.ts, src/dates/dates.test.ts); GSTINs parse as the comp's did.
// Spec test 2 (the words for the five bills at rest) is app/bills/review/text.test.ts.

describe("GSTINs", () => {
  it("takes a GSTIN, refuses a word", () => {
    expect(asGstin("00AAKCD4821M1ZR")).toBe("00AAKCD4821M1ZR");
    expect(asGstin("GSTIN:")).toBeNull();
  });
});

describe("the seam's side of the line", () => {
  it("no module under src/review reaches into app/: state returns codes, the screen words them", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const here = new URL(".", import.meta.url);
    const src = readdirSync(here).filter((f) => f.endsWith(".ts") && !f.includes(".test."));
    expect(src.filter((f) => /from "@\/app\//.test(readFileSync(new URL(f, here), "utf8")))).toEqual([]);
  });
});

describe("the Bill limit (12 Dec)", () => {
  const bill = async () => {
    const { fixtureReview } = await import("./fixture");
    const actor = { claimantId: "limit-test", roles: ["claimant"], via: "session" } as const;
    fixtureReview.address?.(actor, { reset: true });
    return (await fixtureReview.load(actor)).bills[0];
  };
  const withTotal = (b: ReviewBill, paise: number | null, more: Partial<ReviewBill> = {}): ReviewBill => ({
    ...b,
    ...more,
    fields: { ...b.fields, total: { ...b.fields.total, value: paise === null ? null : { paise, currency: "INR" } } },
  });
  it.each([
    [999_999, false],
    [1_000_000, false],
    [1_000_001, true],
    [null, false],
  ])("a Total of %s paise is over: %s", async (paise, over) => expect(overLimit(withTotal(await bill(), paise))).toBe(over));
  it("a Total still being read is not judged", async () => {
    expect(overLimit(withTotal(await bill(), 1_864_342, { reading: "reading" }))).toBe(false);
  });
  it("adds nothing to the stops: an over-limit Bill answers as the same Bill under it", async () => {
    const b = await bill();
    const twin = (paise: number) => withTotal(b, paise, { payment: { ...b.payment, amount: { paise, currency: "INR" } } });
    const over = twin(1_864_342), under = twin(999_999);
    expect(overLimit(over)).toBe(true);
    expect(stops(over, { bills: [over] })).toEqual(stops(under, { bills: [under] }));
    expect(worst(over, [over])).toBe(worst(under, [under]));
    const { primaryInfo } = await import("@/app/bills/review/text");
    const ui = { focus: "confirm" as const, locating: null, done: false };
    // the primary is the same plain Confirm, neither disabled nor hinted; only its figure differs
    expect(primaryInfo(over, { bills: [over] }, ui)).toEqual({ label: "Confirm bill · ₹18,643.42" });
    expect(primaryInfo(under, { bills: [under] }, ui)).toEqual({ label: "Confirm bill · ₹9,999.99" });
  });
});

describe("S4: paid more than the bill (owner, 14 Dec 2026)", () => {
  const bill = async () => {
    const { fixtureReview } = await import("./fixture");
    const actor = { claimantId: "s4-state", roles: ["claimant"], via: "session" } as const;
    fixtureReview.address?.(actor, { reset: true });
    return (await fixtureReview.load(actor)).bills;
  };
  /** B-431 (clean, on the page) with its Total and Payment set. */
  const twin = async (total: number | null, paid: number, more: Partial<ReviewBill> = {}): Promise<ReviewBill> => {
    const b = (await bill())[0];
    return {
      ...b,
      ...more,
      payment: { ...b.payment, amount: { paise: paid, currency: "INR" } },
      fields: { ...b.fields, total: { ...b.fields.total, value: total === null ? null : { paise: total, currency: "INR" } } },
    };
  };
  it("test 1, the boundary: equal, one paisa either way, no Total", async () => {
    const eq = await twin(30000, 30000);
    expect([paidMore(eq, [eq]), billMore(eq, [eq]), stops(eq, { bills: [eq] })]).toEqual([false, false, []]);
    const paid = await twin(30000, 30001);
    expect([paidMore(paid, [paid]), billMore(paid, [paid]), stops(paid, { bills: [paid] })]).toEqual([true, false, ["total"]]);
    const more = await twin(30001, 30000);
    expect([paidMore(more, [more]), billMore(more, [more]), stops(more, { bills: [more] })]).toEqual([false, true, []]);
    expect(worst(more, [more])).toBe("located");
    const none = await twin(null, 30000);
    expect([paidMore(none, [none]), billMore(none, [none])]).toEqual([false, false]);
  });
  it("a saved reason clears the stop; the Bill is clean again", async () => {
    const b = await twin(30000, 35000, { reason: "Driver charged a night fare" });
    expect(stops(b, { bills: [b] })).toEqual([]);
    expect(worst(b, [b])).toBe("located");
    expect(worst(await twin(30000, 35000), [await twin(30000, 35000)])).toBe("conflict");
  });
  it("one of several invoices in a file is as before: the tally, no reason asked", async () => {
    const bills = await bill();
    const b = bills[3]; // B-434, invoice 1 of 2
    const odd = { ...b, payment: { ...b.payment, amount: { paise: b.payment.amount.paise + 5000, currency: "INR" as const } } };
    const all = bills.map((x) => (x.expenseRef === b.expenseRef ? { ...x, payment: odd.payment } : x));
    expect(paidMore(all[3], all)).toBe(false);
    expect(stops(all[3], { bills: all })).toContain("total"); // the Payment-disagreement stop, as today
  });
  it("a total not found on the page and paid more: its own stop first, and a reason does not clear it", async () => {
    const bills = await bill();
    const b = bills[2]; // B-433: ₹1,150.00, not found; paid ₹1,180.00
    expect(paidMore(b, bills)).toBe(true);
    expect(fieldStop(b, "total", { bills })).toBe(true);
    const said = { ...b, reason: "Photocopies added at the counter" };
    expect(stops(said, { bills: [said] })).toEqual(["total", "date"]);
    expect(fieldStop(said, "total", { bills: [said] })).toBe(true);
  });
  it("the total stays open (Edit total shown) until a Bill paid more is confirmed, its reason saved or not", async () => {
    const asked = await twin(30000, 35000);
    const said = await twin(30000, 35000, { reason: "Driver charged a night fare" });
    const done = await twin(30000, 35000, { reason: "Driver charged a night fare", confirmed: true });
    const eq = await twin(30000, 30000);
    expect([asked, said, done, eq].map((b) => totalOpen(b, { bills: [b] }))).toEqual([true, true, false, false]);
  });
});
