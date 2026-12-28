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
