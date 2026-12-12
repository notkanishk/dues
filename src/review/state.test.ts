import { describe, expect, it } from "vitest";
import { formatRupees } from "@/src/money/money";
import { asGstin, parseAmount, parseDateText } from "./state";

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
