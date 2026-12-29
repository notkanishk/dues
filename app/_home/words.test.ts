import { describe, expect, it } from "vitest";
import { daysAgo } from "../claims/[id]/words";
import * as W from "./words";

describe("how long ago, worded once for every screen", () => {
  it.each([
    [0, "today", "Today."],
    [1, "yesterday", "Yesterday."],
    [2, "2 days ago", "2 days ago."],
  ])("%i days", (days, words, alone) => {
    expect(W.ago(days)).toBe(words);
    expect(daysAgo(days)).toBe(alone);
    expect(W.plain(W.NEED.invoiceWaiting([], days).text)).toBe(`Paid ${words}. Add the bill.`);
  });
});

// A moved bill is checked again (owner Q6, 29 Dec): the line a Move's preview and result say, on Home (a Check's Move) too.
describe("a moved bill goes back to To check", () => {
  const refs: W.Refs = { bill: (b) => (b === "b-1" ? "B-431" : null), expense: () => "E-12", purpose: () => null };
  const event = { type: "FieldsUnconfirmed", billId: "b-1", expenseId: "e-2", fields: ["total", "date", "billNo", "vendor", "gstin"] } as const;
  it("before Go ahead, and after in the past, ending with the next step", () => {
    expect(W.plain(W.changeLine(event, refs, "now")!)).toBe("B-431 goes back to To check: confirm it again before it can be claimed.");
    expect(W.plain(W.changeLine(event, refs, "past")!)).toBe("B-431 went back to To check: confirm it again before it can be claimed.");
  });
});
