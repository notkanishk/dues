import { describe, expect, it } from "vitest";
import { parseDateText, validIso } from "./dates";

// A printed or typed date as ISO: the review screen's and the Ledger import's one reader. A numeric date is day first.
describe("parseDateText", () => {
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
    expect(parseDateText("04/13/2025")).toBeNull();
  });
  it("validIso takes a real calendar day only", () => {
    expect(validIso("2024-02-29")).toBe("2024-02-29");
    expect(validIso("2025-02-29")).toBeNull();
  });
});
