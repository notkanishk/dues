import { describe, expect, it } from "vitest";
import { formatRupees } from "@/src/money/money";
import type { ReviewBill } from "./bill-review";
import { asGstin, overLimit, parseAmount, parseDateText, stops, worst } from "./state";

// Spec test 1: the screen prints the comp's figures; printed amounts, dates and GSTINs parse as the comp's did.
// Spec test 2 (the words for the five bills at rest) is app/bills/review/text.test.ts.

describe("money", () => {
  it("formatRupees prints the comp's figure", () => {
    expect(formatRupees({ paise: 1864342, currency: "INR" })).toBe("₹18,643.42");
  });
  // The comp's parseMoney took "Rs.", "₹", commas and a closing "/-"; every string the screen sends the parser parses alike.
  it.each([
    ["₹18,643.42", 1864342],
    ["2,360.00", 236000],
    ["1,180", 118000],
    ["1180", 118000],
    ["1180/-", 118000],
    ["Rs. 1,180.00", 118000],
    ["1,249.50", 124950],
  ])("parseAmount(%s)", (text, paise) => expect(parseAmount(text)?.paise).toBe(paise));
  it.each(["abc", "Grand Total", "1,50", ""])("parseAmount refuses %s", (text) => expect(parseAmount(text)).toBeNull());
});

describe("printed dates and GSTINs", () => {
  it.each([
    ["14-Nov-2026", "2026-11-14"],
    ["06/11/2026", "2026-11-06"],
    ["21.11.2026", "2026-11-21"],
    ["13/11/26", "2026-11-13"],
    ["2026-11-14", "2026-11-14"],
  ])("parseDateText(%s)", (t, iso) => expect(parseDateText(t)).toBe(iso));
  it("refuses what is not a date", () => {
    expect(parseDateText("Invoice Date")).toBeNull();
    expect(parseDateText("31/02/2026")).toBeNull();
  });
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
