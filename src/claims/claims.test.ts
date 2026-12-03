import { describe, expect, it } from "vitest";
import { claimTotal, formatRupees, parseRupees } from "@/src/money/money";
import { amountInWords } from "./claims";

// claims spec. Figures are hand-typed fictional amounts; people are cartoon characters.
const rs = (text: string) => parseRupees(text)!;

// claims "Total rounded up" (rounding itself: money.test.ts) and "Form and PDF generation": the amount in words.
describe("Claim totals", () => {
  it("Every Fund: lines summing to ₹410.40 total ₹411.00, in words without paise", () => {
    const total = claimTotal([rs("200.20"), rs("210.20")]);
    expect(formatRupees(total)).toBe("₹411.00");
    expect(amountInWords(total)).toBe("Rupees Four Hundred Eleven Only");
  });

  // Indian system (design §6 "amount in words (lakh / crore)"); hyphenated tens as in the fictional invoice fixture.
  it.each([
    ["0", "Rupees Zero Only"],
    ["1", "Rupees One Only"],
    ["19", "Rupees Nineteen Only"],
    ["20", "Rupees Twenty Only"],
    ["61", "Rupees Sixty-One Only"],
    ["100", "Rupees One Hundred Only"],
    ["105", "Rupees One Hundred Five Only"],
    ["2,361", "Rupees Two Thousand Three Hundred Sixty-One Only"],
    ["18,643", "Rupees Eighteen Thousand Six Hundred Forty-Three Only"],
    ["1,00,000", "Rupees One Lakh Only"],
    ["1,00,001", "Rupees One Lakh One Only"],
    ["12,34,567", "Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven Only"],
    ["99,99,999", "Rupees Ninety-Nine Lakh Ninety-Nine Thousand Nine Hundred Ninety-Nine Only"],
    ["1,00,00,000", "Rupees One Crore Only"],
    ["2,05,00,010", "Rupees Two Crore Five Lakh Ten Only"],
    ["1,23,45,67,890", "Rupees One Hundred Twenty-Three Crore Forty-Five Lakh Sixty-Seven Thousand Eight Hundred Ninety Only"],
  ])("₹%s reads %s", (rupees, words) => {
    expect(amountInWords(rs(rupees))).toBe(words);
  });

  it("refuses an amount with paise: only a rounded Claim total is put in words", () => {
    expect(() => amountInWords(rs("2,360.25"))).toThrow(RangeError);
  });

  it("refuses an amount below zero", () => {
    expect(() => amountInWords({ paise: -100, currency: "INR" })).toThrow(RangeError);
  });
});
