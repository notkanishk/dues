import { describe, expect, it } from "vitest";
import { printedDate, printedRupees } from "./printed";

// Printed values converted (design §3): rupees as integer paise, dates as ISO, never a guess. Shared by the Locator,
// the validators and the fold.

describe("printed values", () => {
  it.each<[string, number | null]>([
    ["2270-00", 227000], // handwritten: ₹2,270.00 (design §3; intake "Printed values converted by Dues")
    ["₹2,270.00", 227000],
    ["₹1,23,456.70", 12345670],
    ["Rs. 4,331.00/-", 433100],
    ["INR 500", 50000],
    ["₹ 1180.25", 118025],
    ["-500.00", null], // a deduction or a credit, never the total
    ["4,3310", null], // short or mixed groups are not an amount
    ["1O0.00", null], // no look-alike folding when converting: that would be a guess
    ["", null],
  ])("%s → %s paise", (text, paise) => {
    expect(printedRupees(text)?.paise ?? null).toBe(paise);
  });

  it.each<[string, { iso: string; monthFirst: boolean }[]]>([
    ["14-Nov-2026", [{ iso: "2026-11-14", monthFirst: false }]],
    ["17 November 2026", [{ iso: "2026-11-17", monthFirst: false }]],
    ["14th Nov 2026", [{ iso: "2026-11-14", monthFirst: false }]],
    ["Nov 14, 2026", [{ iso: "2026-11-14", monthFirst: false }]],
    ["14-Nov-26", [{ iso: "2026-11-14", monthFirst: false }]],
    ["2026-11-14", [{ iso: "2026-11-14", monthFirst: false }]],
    ["13/11/26", [{ iso: "2026-11-13", monthFirst: false }]],
    ["13 / 04 / 2026", [{ iso: "2026-04-13", monthFirst: false }]],
    ["04.04.2026", [{ iso: "2026-04-04", monthFirst: false }]],
    // day-first is the Indian reading; month-first is listed, never chosen
    ["03/04/2026", [{ iso: "2026-04-03", monthFirst: false }, { iso: "2026-03-04", monthFirst: true }]],
    ["12/11/2026 10:32 AM", [{ iso: "2026-11-12", monthFirst: false }, { iso: "2026-12-11", monthFirst: true }]],
    // a month-first receipt: only the month-first reading is a date
    ["12/25/2026", [{ iso: "2026-12-25", monthFirst: true }]],
    ["31/02/2026", []],
    ["Nov 2026", []],
    ["yesterday", []],
  ])("%s", (text, dates) => {
    expect(printedDate(text)).toEqual(dates);
  });

  it.each<[string, { iso: string; monthFirst: boolean }[]]>([
    ["13/11/99", []], // 2099 is after this year: no date
    ["26/11/14", [{ iso: "2014-11-26", monthFirst: false }]], // 2014: a date; too old is the fold's stop
    ["14-Nov-26", [{ iso: "2026-11-14", monthFirst: false }]],
    ["14-Nov-27", []],
  ])("a two-digit year is only 2000 to this year: %s", (text, dates) => {
    expect(printedDate(text, "2026-12-04")).toEqual(dates);
  });
});
