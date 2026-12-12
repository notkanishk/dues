import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { diffSnap } from "./undo-history";
import { spoken } from "./words";

// Spec test 10 (the parts that are not the dialog itself): a step's lines say what undoing it does, in the screen's words.
let n = 0;
async function start() {
  const actor: Actor = { claimantId: `undo-${n++}`, roles: ["claimant"], via: "session" };
  fixtureAddress(actor, { reset: true });
  const { visit, bills } = await fixtureReview.load(actor);
  return { actor, visit, bills: [...bills] as ReviewBill[] };
}

describe("the undo history's rows", () => {
  it("B-432's date pick reads Date, now 6 Nov 2026, after Choose 1 or 2", async () => {
    const { actor, visit, bills } = await start();
    const r = await fixtureReview.act(actor, { type: "pick", ref: "B-432", field: "date", choice: 1, version: bills[1].version, visit });
    if (!r.ok || !r.step) throw new Error("refused");
    const d = diffSnap(r.step.bills[0].before, r.step.bills[0].after, bills);
    expect(d.lines).toEqual([{ k: "date", from: "6 Nov 2026", to: "Choose 1 or 2" }]);
    expect(d.bill).toBeNull();
  });

  it("a bill confirm adds the bar's words for the Bill: confirmed, then to review", async () => {
    const { actor, visit, bills } = await start();
    const r = await fixtureReview.act(actor, { type: "confirm-bill", ref: "B-431", version: bills[0].version, visit });
    if (!r.ok || !r.step) throw new Error("refused");
    const d = diffSnap(r.step.bills[0].before, r.step.bills[0].after, bills);
    expect(d.bill).toMatchObject({ ref: "B-431", from: "confirmed", to: "to review", fk: "confirmed", tk: "review" });
    expect(d.lines).toEqual([]); // fields the bill confirm ticked are not lines of their own
  });

  it("a mark only changes the state words: Marked by you, back to Not found on page", async () => {
    const { actor, visit, bills } = await start();
    const b = bills[2]; // B-433, its total not found on the page
    const r = await fixtureReview.act(actor, { type: "mark", ref: b.ref, field: "total", at: { page: 1, rect: [60, 70, 20, 4] }, version: b.version, visit });
    if (!r.ok || !r.step) throw new Error("refused");
    expect(diffSnap(r.step.bills[0].before, r.step.bills[0].after, bills).lines).toEqual([{ k: "total", from: "Marked by you", to: "Not found on page" }]);
  });
});

describe("the undo history's fonts (round 3)", () => {
  it("the identifier font is for an identifier, not for the screen's words", async () => {
    const { actor, visit, bills } = await start();
    const b = bills[1]; // B-432: no GSTIN read
    const r = await fixtureReview.act(actor, { type: "absent", ref: b.ref, field: "gstin", version: b.version, visit });
    if (!r.ok || !r.step) throw new Error("refused");
    expect(diffSnap(r.step.bills[0].before, r.step.bills[0].after, bills).lines).toEqual([{ k: "gstin", from: "Not on the bill", to: "Nothing read" }]);
    const a = bills[0]; // B-431's bill number, typed
    const t = await fixtureReview.act(actor, { type: "set", ref: a.ref, field: "billNo", value: "DC/26-27/09999", from: "typed", version: a.version, visit });
    if (!t.ok || !t.step) throw new Error("refused");
    expect(diffSnap(t.step.bills[0].before, t.step.bills[0].after, bills).lines).toEqual([{ k: "billNo", from: "DC/26-27/09999", to: "DC/26-27/01847", fromId: true, toId: true }]);
  });
});

describe("the one status line", () => {
  const arrived = { s: 0, a: "Bill B-432, 1 to check" };
  it("says an arrival once, with what led to it", () => {
    expect(spoken({}, { ...arrived, s: 1, status: "Skipped B-431 for later." })).toBe("Skipped B-431 for later. Bill B-432, 1 to check");
  });
  it("never tacks a stale arrival onto a later message", () => {
    expect(spoken(arrived, { ...arrived, s: 1, status: "That isn’t a GSTIN" })).toBe("That isn’t a GSTIN");
  });
  it("repeats an identical message, and does not re-say an old toast", () => {
    expect(spoken({ ...arrived, s: 1, t: 5 }, { ...arrived, s: 2, t: 5, status: "That isn’t a GSTIN", toast: "Confirmed B-431" })).toBe("That isn’t a GSTIN");
    expect(spoken({ ...arrived, s: 2, t: 5 }, { ...arrived, s: 2, t: 5, status: "", toast: "Confirmed B-431" })).toBe("");
  });
});

describe("the glossary in code", () => {
  it("names the undo history for what it is: a Ledger is the record of submitted Claim lines", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dirs = [new URL(".", import.meta.url), new URL("../../../src/review/", import.meta.url)];
    const src = (d: URL) => readdirSync(d).filter((f) => !f.includes(".test."));
    const hits = dirs.flatMap((d) => src(d).filter((f) => /ledger/i.test(f) || /ledger/i.test(readFileSync(new URL(f, d), "utf8"))));
    expect(hits).toEqual([]);
  });
});

describe("effects that must run before paint, in order", () => {
  const src = (f: string) => require("node:fs").readFileSync(require("node:path").join(__dirname, f), "utf8") as string;
  // ponytail: no DOM in this suite, so the order React runs these in is checked in the source; the browser run checks the behaviour
  it("the undo dialog is shown before its chosen radio takes focus, so Enter undoes instead of closing", () => {
    const s = src("undo-history.tsx");
    const show = s.search(/useLayoutEffect\(\(\) => \{\s*const d = ref\.current!;\s*if \(!d\.open\) d\.showModal\(\);/);
    expect(show).toBeGreaterThan(0);
    expect(show).toBeLessThan(s.indexOf("the chosen step's radio holds focus"));
  });
  it("the shell's viewer ref is set after the viewer exists, not while rendering", () => {
    expect(src("review.tsx")).not.toMatch(/\n {2}vwRef\.current = /);
  });
});

describe("the undo dialog's words", () => {
  it("names its primary by the count chosen, and its hint keeps the key for screen readers", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { UndoHistory } = await import("./undo-history");
    const { actor, visit, bills } = await start();
    const r = await fixtureReview.act(actor, { type: "confirm-bill", ref: "B-431", version: bills[0].version, visit });
    if (!r.ok || !r.step) throw new Error("refused");
    const html = renderToStaticMarkup(
      createElement(UndoHistory, { steps: [r.step, r.step], bills, n: 2, phone: false, busy: false, onChoose() {}, onApply() {}, onClose() {} }),
    );
    expect(html).toMatch(/<button[^>]*class="btn pri wide hp"[^>]*><span>Undo 2 changes<\/span>/);
    expect(html).toMatch(/<span class="sr">(Command|Control) Z<\/span> again goes one further back/);
  });
});
