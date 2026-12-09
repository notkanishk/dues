import { describe, expect, it } from "vitest";
import { formatRupees } from "@/src/money/money";
import { fixtureAddress, fixtureReview } from "./fixture";
import { asGstin, conflict, evText, isStop, parseAmount, parseDateText, payRel, primaryInfo, stateText, stops } from "./state";

// Spec tests 1 and 2: the screen prints the comp's figures and words for the five fixture bills at rest.
const actor = { claimantId: "state-test", roles: ["claimant"], via: "session" } as const;
async function batch() {
  fixtureAddress(actor, { reset: true });
  return (await fixtureReview.load(actor)).bills;
}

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

describe("the five bills at rest", () => {
  it("B-431: clean, confirm the bill", async () => {
    const bills = await batch();
    const b = bills[0];
    expect(stops(b, { bills })).toEqual([]);
    expect(primaryInfo(b, { bills }, { focus: "confirm", locating: null, done: false }).label).toBe("Confirm bill · ₹18,643.42");
    expect(evText(b, bills)).toBe("On the page · equals Payment 14 Nov, UPI");
    expect(payRel(b, bills).k).toBe("eq");
  });
  it("B-432: a stop on the date; Take 1", async () => {
    const bills = await batch();
    const b = bills[1];
    expect(stops(b, { bills })).toEqual(["date"]);
    expect(isStop(b, "gstin", { bills })).toBe(false); // optional, nothing read
    expect(stateText(b, "date", bills)).toBe("Check this");
    expect(primaryInfo(b, { bills }, { focus: "date", locating: null, done: false }).label).toBe("Take 1 · 6 Nov 2026");
  });
  it("B-433: differs from its Payment", async () => {
    const bills = await batch();
    const b = bills[2];
    expect(conflict(b, "total", bills)).toBe(true);
    expect(evText(b, bills)).toBe("≠ Payment ₹1,180.00 · ₹30.00 less · not found on page");
    expect(stops(b, { bills })).toEqual(["total", "date"]);
    expect(primaryInfo(b, { bills }, { focus: "total", locating: null, done: false }).label).toBe("Confirm total · ₹1,150.00");
  });
  it("B-434 and B-435: part of Payment", async () => {
    const bills = await batch();
    expect(evText(bills[3], bills)).toBe("On the page · part of Payment");
    expect(evText(bills[4], bills)).toBe("On the page · part of Payment");
    expect(primaryInfo(bills[4], { bills }, { focus: "billNo", locating: null, done: false }).label).toBe("Take 1 · DRS-2611-0419");
  });
  it("an open choice is a stop, and the primary uses the page value", async () => {
    const bills = await batch();
    const b = bills[0];
    const pending = { ref: "B-431", key: "total" as const, value: { paise: 499800, currency: "INR" as const }, text: "₹4,998.00", at: { page: 1, rect: [82, 28.5, 4, 2] as const }, readerText: "₹18,643.42" };
    expect(stops(b, { bills, pending })).toEqual(["total"]);
    expect(primaryInfo(b, { bills, pending }, { focus: "total", locating: null, done: false }).label).toBe("Use page value · ₹4,998.00");
  });
});
