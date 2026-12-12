import { describe, expect, it } from "vitest";
import { fixtureReview } from "@/src/review/fixture";
import { conflict, isStop, payRel, stops } from "@/src/review/state";
import { arrival, evText, markName, primaryInfo, stateText } from "./text";

// Spec test 2: the seam's codes for the five fixture bills at rest, in the comp's words.
const actor = { claimantId: "text-test", roles: ["claimant"], via: "session" } as const;
async function batch() {
  fixtureReview.address?.(actor, { reset: true });
  return (await fixtureReview.load(actor)).bills;
}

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


describe("one home for the words", () => {
  it("no screen module writes a word, key cap or placeholder of its own: all come from words.ts", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const here = new URL(".", import.meta.url);
    const found = readdirSync(here)
      .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
      .flatMap((f) => {
        const s = readFileSync(new URL(f, here), "utf8");
        return [
          ...[...s.matchAll(/<([a-z]+)(?:\s[^<>]*)?>\s*([^<>{}]*[A-Za-z?↵][^<>{}]*?)\s*<\/\1>/g)].filter((m) => m[1] !== "text").map((m) => m[2]), // an SVG glyph's <text> is drawing
          ...[...s.matchAll(/\b(?:placeholder|aria-label|title|alt)="([^"]+)"/g)].map((m) => m[1]),
          ...[...s.matchAll(/(?:join\(| = \$\{|`[^`]*?)(" \+ "|≠ Payment)/g)].map((m) => m[1]),
        ].map((w) => `${f}: ${w}`);
      });
    expect(found).toEqual([]);
  });
});

describe("arriving at a Bill still being read (round 3)", () => {
  it("says it is being read, not that it is ready to confirm", async () => {
    const bills = await batch();
    const b = { ...bills[0], reading: "reading" as const };
    expect(arrival(b, { bills })).toBe("Bill B-431, reading the bill");
    expect(arrival(bills[0], { bills })).toBe("Bill B-431, ready to confirm, over ₹10,000.00");
  });
});

describe("the Bill limit, spoken (12 Dec)", () => {
  it("the arrival ends with it when over, and is word for word as before when not", async () => {
    const bills = await batch();
    expect(arrival(bills[0], { bills })).toBe("Bill B-431, ready to confirm, over ₹10,000.00");
    expect(arrival(bills[1], { bills })).toBe("Bill B-432, 1 to check");
  });
  it("the bar mark's name ends with it when over", async () => {
    const bills = await batch();
    expect(markName(bills[0], bills)).toBe("B-431, to review, over ₹10,000.00");
    expect(markName(bills[1], bills)).toBe("B-432, has things to check");
  });
});
