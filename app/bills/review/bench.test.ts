import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { benchModel, flipFrom, layBench, poolFor, Tube, tickAt } from "./bench";

// Spec test 4 (Settle): the tube's layout vectors (hand-computed from the comp, 1489-1490), its class ladder, the tick
// and the wash. A segment's state is confirmed, current (the one glow), ready or stops. Lit is every confirmed Bill and the Bill on the bench; only the Bill on the bench glows, while unconfirmed.
let n = 0;
async function batch() {
  const actor: Actor = { claimantId: `bench-${n++}`, roles: ["claimant"], via: "session" };
  fixtureAddress(actor, { reset: true });
  const { visit, bills } = await fixtureReview.load(actor);
  return { actor, visit, bills: [...bills] as ReviewBill[] };
}
const model = (bills: readonly ReviewBill[], idx: number, done = false) => benchModel(bills, { bills }, idx, done);
const lw = (bills: readonly ReviewBill[], W: number) => layBench(model(bills, 0), W).map((p) => `${p.l}/${p.w}`);
/** The wash for a bench on a tube W wide, 24px in from the screen's left, its centre line 9px down. */
const wash = (bills: readonly ReviewBill[], idx: number, W: number, done = false) => {
  const p = poolFor(layBench(model(bills, idx, done), W), 24, 9, done)!;
  return [p.ww, p.wh];
};
const confirmed = (bills: readonly ReviewBill[], upto: number) => bills.map((b, i) => (i < upto ? { ...b, confirmed: true } : b));

describe("the bench", () => {
  it("lays the five bills at rest in whole pixels: 952 and 366", async () => {
    const { bills } = await batch();
    expect(lw(bills, 952)).toEqual(["0/546", "552/69", "627/34", "667/190", "859/93"]);
    expect(lw(bills, 366)).toEqual(["0/201", "207/26", "239/13", "258/71", "331/35"]);
  });

  it("at rest on B-431 the states are current, stops, stops, ready, stops; the tick is at 273; joints are 6px between Payments and 2px inside one", async () => {
    const { bills } = await batch();
    const m = model(bills, 0);
    expect(m.map((p) => p.c)).toEqual(["current", "stops", "stops", "ready", "stops"]);
    expect(m.map((p) => p.g)).toEqual([0, 6, 6, 6, 2]);
    expect(tickAt(layBench(m, 952))).toBe(273);
    expect(m[0].t).toBe("B-431, ₹18,643.42, to review");
    expect(m[2].t).toBe("B-433, ₹1,150.00, has things to check");
  });

  it("after confirming B-431: confirmed, current, stops, ready, stops; one glow, the next bill's; the tick at 587. Back on B-431 nothing glows", async () => {
    const { actor, visit, bills } = await batch();
    const r = await fixtureReview.act(actor, { type: "confirm-bill", ref: "B-431", version: bills[0].version, visit });
    expect(r.ok).toBe(true);
    const after = bills.map((b) => r.bills.find((x) => x.ref === b.ref) ?? b);
    const m = model(after, 1);
    expect(m.map((p) => p.c)).toEqual(["confirmed", "current", "stops", "ready", "stops"]);
    expect(m.filter((p) => p.c === "current")).toHaveLength(1);
    expect(tickAt(layBench(m, 952))).toBe(587);
    const back = model(after, 0);
    expect(back.map((p) => p.c)).toEqual(["confirmed", "stops", "stops", "ready", "stops"]);
    expect(back.some((p) => p.c === "current")).toBe(false);
    expect(tickAt(layBench(back, 952))).toBe(273);
  });

  it("with every bill confirmed, all are confirmed and there is no tick", async () => {
    const { bills } = await batch();
    const m = model(confirmed(bills, 5), 4, true);
    expect(m.every((p) => p.c === "confirmed")).toBe(true);
    expect(tickAt(layBench(m, 1392))).toBeNull();
  });

  it("no state yields w or a red segment", async () => {
    const { bills } = await batch();
    for (let k = 0; k <= 5; k++)
      for (let i = 0; i < bills.length; i++)
        for (const done of [false, true]) for (const p of model(confirmed(bills, k), i, done)) expect(["confirmed", "current", "ready", "stops"]).toContain(p.c);
  });

  it("the wash grows from the lit length: 953 × 464 at rest, 1026 × 485 after B-431; the end's 1838 × 752 and 743 × 444", async () => {
    const { bills } = await batch();
    expect(wash(bills, 0, 952)).toEqual([953, 464]);
    const p = poolFor(layBench(model(bills, 0), 952), 24, 9, false)!;
    expect(p.wl).toBe(Math.round(297 - 953 / 2)); // centred 297px from the screen's left
    expect(p.wt).toBe(Math.round(9 - 464 / 2 + 464 * 0.16));
    expect(wash(confirmed(bills, 1), 1, 952)).toEqual([1026, 485]);
    expect(wash(bills, 0, 366)).toEqual([591, 360]);
    expect(wash(confirmed(bills, 5), 4, 1392, true)).toEqual([1838, 752]);
    expect(wash(confirmed(bills, 5), 4, 366, true)).toEqual([743, 444]);
  });

  it("walking the batch confirm by confirm, the wash never falls, the last included; an undo-confirm draws it back", async () => {
    const { actor, visit, bills } = await batch();
    for (const [W, end] of [
      [952, 1392],
      [366, 366],
    ]) {
      let last = wash(bills, 0, W);
      for (let k = 1; k <= 5; k++) {
        const now = k < 5 ? wash(confirmed(bills, k), k, W) : wash(confirmed(bills, 5), 4, end, true);
        expect(now[0]).toBeGreaterThanOrEqual(last[0]);
        expect(now[1]).toBeGreaterThanOrEqual(last[1]);
        last = now;
      }
    }
    const c = await fixtureReview.act(actor, { type: "confirm-bill", ref: "B-431", version: bills[0].version, visit });
    const after = bills.map((b) => (c.ok ? c.bills.find((x) => x.ref === b.ref) : null) ?? b);
    const u = await fixtureReview.act(actor, { type: "undo-confirm", ref: "B-431", version: after[0].version, visit });
    expect(u.ok).toBe(true);
    const undone = after.map((b) => u.bills.find((x) => x.ref === b.ref) ?? b);
    const [w1, h1] = wash(after, 1, 952);
    const [w0, h0] = wash(undone, 0, 952); // the screen goes to the bill undone
    expect(w0).toBeLessThan(w1);
    expect(h0).toBeLessThan(h1);
  });

  it("draws each state as its class: confirmed and current are lit, only current glows (GLOSSARY: an Expense is settled, a Bill confirmed)", async () => {
    const { bills } = await batch();
    const m = model(confirmed(bills, 1), 1);
    const html = renderToStaticMarkup(createElement(Tube, { segs: m, tubeRef: { current: null }, end: false }));
    expect([...html.matchAll(/class="(ts [^"]+)"/g)].map((x) => x[1])).toEqual(["ts lit confirmed", "ts lit", "ts stops", "ts ready", "ts stops"]);
  });

  it("the working wash is one formula, written once", () => {
    const src = readFileSync(join(__dirname, "bench.tsx"), "utf8");
    expect(src.match(/380 \+ 1\.05 \* L/g)).toHaveLength(1);
  });
  it("a segment plays from its old place by translate, and by scale only within 0.67 to 1.5, so its pill ends stay true", () => {
    expect(flipFrom(40, 120, 100)).toBe("translateX(40px) scaleX(1.2)");
    expect(flipFrom(40, 70, 100)).toBe("translateX(40px) scaleX(0.7)");
    // a total corrected from 450 to 45,000, and its undo: the width snaps, only the place moves
    expect(flipFrom(40, 6, 300)).toBe("translateX(40px)");
    expect(flipFrom(40, 300, 6)).toBe("translateX(40px)");
  });
});
