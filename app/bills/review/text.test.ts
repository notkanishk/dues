import { describe, expect, it } from "vitest";
import { fixtureReview } from "@/src/review/fixture";
import { conflict, isStop, payRel, stops } from "@/src/review/state";
import { arrival, evText, markName, primaryInfo, stateText } from "./text";
import type { ReviewBill } from "@/src/review/bill-review";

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
    expect(evText(b, bills)).toBe("On the page · same as you paid 14 Nov, UPI");
    expect(payRel(b, bills).k).toBe("eq");
  });
  it("B-432: a stop on the date; Use 1", async () => {
    const bills = await batch();
    const b = bills[1];
    expect(stops(b, { bills })).toEqual(["date"]);
    expect(isStop(b, "gstin", { bills })).toBe(false); // optional, nothing read
    expect(stateText(b, "date", bills)).toBe("Check this");
    expect(primaryInfo(b, { bills }, { focus: "date", locating: null, done: false }).label).toBe("Use 1 · 6 Nov 2026");
  });
  it("B-433: no position for its total (no location words, item 8), and paid more (S4): its own stop first", async () => {
    const bills = await batch();
    const b = bills[2];
    expect(conflict(b, "total", bills)).toBe(false); // S4: no longer the Payment-disagreement stop
    expect(evText(b, bills)).toBe("You paid ₹30.00 more");
    expect(stops(b, { bills })).toEqual(["total", "date"]);
    expect(primaryInfo(b, { bills }, { focus: "total", locating: null, done: false }).label).toBe("Confirm total · ₹1,150.00");
  });
  it("B-434 and B-435: part of what you paid", async () => {
    const bills = await batch();
    expect(evText(bills[3], bills)).toBe("On the page · part of what you paid");
    expect(evText(bills[4], bills)).toBe("On the page · part of what you paid");
    expect(primaryInfo(bills[4], { bills }, { focus: "billNo", locating: null, done: false }).label).toBe("Use 1 · DRS-2611-0419");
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

describe("S4: paid more than the bill, in words", () => {
  const ui = (focus: "total" | "confirm") => ({ focus, locating: null, done: false });
  /** B-431 as a ₹300.00 bill paid with ₹350.00 (or the other way round). */
  async function cab(total: number, paid: number, more: Partial<ReviewBill> = {}) {
    const b = (await batch())[0];
    const x: ReviewBill = {
      ...b,
      ...more,
      payment: { ...b.payment, amount: { paise: paid, currency: "INR" } },
      fields: { ...b.fields, total: { ...b.fields.total, value: { paise: total, currency: "INR" }, ...more.fields?.total } },
    };
    return { b: x, bills: [x] };
  }
  it("test 2: paid more, no reason: one stop, the primary asks for it and is not disabled", async () => {
    const { b, bills } = await cab(30000, 35000);
    expect(evText(b, bills)).toBe("On the page · you paid ₹50.00 more");
    for (const f of ["total", "confirm"] as const) expect(primaryInfo(b, { bills }, ui(f))).toEqual({ label: "Say why you paid more", hint: "1 to check first" });
    expect(arrival(b, { bills })).toBe("Bill B-431, 1 to check");
  });
  it("test 2: with a reason: no stop, and the primary names what is claimed", async () => {
    const { b, bills } = await cab(30000, 35000, { reason: "Driver charged a night fare" });
    expect(stops(b, { bills })).toEqual([]);
    expect(primaryInfo(b, { bills }, ui("confirm"))).toEqual({ label: "Confirm bill · claim ₹350.00" });
    expect(primaryInfo({ ...b, reopened: true }, { bills }, ui("confirm")).label).toBe("Confirm again · claim ₹350.00");
  });
  it("test 3: bill more: no stop, ready to confirm, to review, and today's primary word for word", async () => {
    const { b, bills } = await cab(35000, 30000);
    expect(evText(b, bills)).toBe("On the page · ₹50.00 more than you paid");
    expect(stops(b, { bills })).toEqual([]);
    expect(arrival(b, { bills })).toBe("Bill B-431, ready to confirm");
    expect(markName(b, bills)).toBe("B-431, to review");
    expect(primaryInfo(b, { bills }, ui("confirm"))).toEqual({ label: "Confirm bill · ₹350.00 · not what you paid" });
  });
  it("confirmed: the second line says it plainly", async () => {
    const { confirmedSecond } = await import("./text");
    const paid = await cab(30000, 35000, { reason: "Night fare", confirmed: true });
    expect(confirmedSecond(paid.b, paid.bills)).toBe("You paid ₹50.00 more");
    const more = await cab(35000, 30000, { confirmed: true });
    expect(confirmedSecond(more.b, more.bills)).toBe("The bill is ₹50.00 more than you paid");
    const eq = await cab(30000, 30000, { confirmed: true });
    expect(confirmedSecond(eq.b, eq.bills)).toBe("");
  });
  it("the ₹10,000.00 mark follows the printed total, not what was paid", async () => {
    const { overLimit } = await import("@/src/review/state");
    expect(overLimit((await cab(998000, 1005000)).b)).toBe(false);
  });
});

describe("a real Payment with no method recorded (23 Dec)", () => {
  it("says only its day: no dangling comma or separator", async () => {
    const W = await import("./words");
    expect(W.equalsPayment("14 Dec", "")).toBe("same as you paid 14 Dec");
    expect(W.payLine("₹1,180.00", "14 Dec 2026", "")).toBe(`Paid ₹1,180.00${W.J}14 Dec 2026`);
  });
});

// Word sheet 22 Dec, B10 (owner: all yes, 27 Dec): bill review's plainer words, each pinned where it is built.
describe("word sheet B10: what you paid, plainly", () => {
  it("names the Payment as what you paid, never \"Payment\" as a noun", async () => {
    const W = await import("./words");
    expect(W.STATE.conflict).toBe("Not what you paid");
    expect(W.NOTE.part).toBe("part of what you paid");
    expect(W.daysFrom(12)).toBe("12 days from when you paid");
    expect(W.differsBy("₹1,180.00", W.gap("₹30.00", true))).toBe("₹30.00 less than the ₹1,180.00 you paid");
    expect(W.notPayment("₹10,000.00")).toBe("not the ₹10,000.00 you paid");
    expect(W.PRIMARY.bill(false, "₹1,150.00", true)).toBe("Confirm bill · ₹1,150.00 · not what you paid");
    expect(W.PRIMARY.take("₹1,180.00")).toBe("Use 1 · ₹1,180.00");
    expect(W.payLine("₹1,180.00", "14 Nov", "UPI")).toBe("Paid ₹1,180.00 · 14 Nov · UPI");
    expect(W.ARIA.payDiff("₹1,180.00", "₹30.00 less")).toBe("not what you paid ₹1,180.00 · ₹30.00 less");
  });
  it("says what Dues read, not what a reader said", async () => {
    const W = await import("./words");
    expect(W.STATUS.marked).toBe("Marked on the page. The value is unchanged.");
    expect(W.STATUS.disagree).toBe("The page says something else here. The value is unchanged.");
    expect(W.STATUS.locked).toBe("This bill is on a claim you’ve sent. Nothing for you to do.");
    expect(W.NO_TEXT_CHIP).toBe("Dues can’t read text here.");
    expect(W.caption.noText("total", false)).toMatch(/^Dues can’t read text here\. /);
    const p = W.pageSays("₹1,180.00", "₹1,130.00");
    expect(p.a + p.page + p.b + p.reader).toBe("Page says ₹1,180.00 · Dues read ₹1,130.00");
    expect(W.KEEP_READER).toBe("Keep what Dues read");
  });
  it("an undone reopen is said as going back to review", async () => {
    const W = await import("./words");
    expect(W.undone(W.stepName({ kind: "reopen", ref: "B-432" } as Parameters<typeof W.stepName>[0]))).toBe("Undone: back to review, B-432");
  });
  it("bills in one file are bills", async () => {
    const W = await import("./words");
    expect(W.INVOICES).toBe("Bills in this file");
    expect(W.invoiceChip(1, 2, "p.1")).toBe("Bill 1 of 2 · p.1");
  });
  it("the end says what is not what you paid, and the next step in Home's phrase", async () => {
    const W = await import("./words");
    expect(W.END.differs(2, "B-1, B-4")).toBe("2 aren’t what you paid: B-1, B-4");
    expect(W.END.differs(1, "B-1")).toBe("1 isn’t what you paid: B-1");
    expect(W.END.claim).toBe("Prepare claim");
    expect(W.END.ready(2)).toBe("2 bills are ready to claim");
    expect(W.END.ready(1)).toBe("1 bill is ready to claim");
  });
  it("the keys dialog in plain words", async () => {
    const W = await import("./words");
    const row = (k: string) => W.KEY_ROWS.find(([key]) => key === k)?.[1];
    expect(row("1 2 3")).toBe("Use a numbered value");
    expect(row("Z")).toBe("Whole page / zoom to the field");
    expect(row("Esc")).toBe("Cancel edit, stop pointing, zoom out");
  });
});
