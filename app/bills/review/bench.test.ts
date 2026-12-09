import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { benchModel, layBench, poolFor } from "./bench";

// Spec test 4: the tube's layout vectors (hand-computed from the comp, 1489-1490), its class ladder, and the light:
// exactly one segment lit at rest, all of them at the end, never red.
let n = 0;
async function batch() {
  const actor: Actor = { claimantId: `bench-${n++}`, roles: ["claimant"], via: "session" };
  fixtureAddress(actor, { reset: true });
  const { visit, bills } = await fixtureReview.load(actor);
  return { actor, visit, bills: [...bills] as ReviewBill[] };
}
const lw = (bills: readonly ReviewBill[], W: number) => layBench(benchModel(bills, { bills }, 0, false), W).map((p) => `${p.l}/${p.w}`);

describe("the bench", () => {
  it("lays the five bills at rest in whole pixels: 952 and 366", async () => {
    const { bills } = await batch();
    expect(lw(bills, 952)).toEqual(["0/546", "552/69", "627/34", "667/190", "859/93"]);
    expect(lw(bills, 366)).toEqual(["0/201", "207/26", "239/13", "258/71", "331/35"]);
  });

  it("at rest on B-431 the classes are lit, f, f, r, f; joints are 6px between Payments and 2px inside one", async () => {
    const { bills } = await batch();
    const m = benchModel(bills, { bills }, 0, false);
    expect(m.map((p) => p.c)).toEqual(["lit", "f", "f", "r", "f"]);
    expect(m.map((p) => p.g)).toEqual([0, 6, 6, 6, 2]);
    expect(m[0].t).toBe("B-431, ₹18,643.42, to review");
    expect(m[2].t).toBe("B-433, ₹1,150.00, has things to check");
  });

  it("after confirming B-431 exactly one segment is lit, the next unconfirmed bill's; all done lights all", async () => {
    const { actor, visit, bills } = await batch();
    const r = await fixtureReview.act(actor, { type: "confirm-bill", ref: "B-431", version: bills[0].version, visit });
    expect(r.ok).toBe(true);
    const after = bills.map((b) => r.bills.find((x) => x.ref === b.ref) ?? b);
    const m = benchModel(after, { bills: after }, 1, false);
    expect(m.map((p) => p.c)).toEqual(["w", "lit", "f", "r", "f"]);
    expect(m.filter((p) => p.c === "lit")).toHaveLength(1);
    const done = after.map((b) => ({ ...b, confirmed: true }));
    expect(benchModel(done, { bills: done }, 0, true).every((p) => p.c === "lit")).toBe(true);
  });

  it("no state yields a red segment", async () => {
    const { bills } = await batch();
    for (let i = 0; i < bills.length; i++) for (const done of [false, true]) for (const p of benchModel(bills, { bills }, i, done)) expect(["lit", "w", "r", "f"]).toContain(p.c);
  });

  it("the pool has one size and travels: 820 × 508 at 1440, 469 × 291 at 390; it sits 16% of its height below the tube", async () => {
    const { bills } = await batch();
    const big = poolFor(layBench(benchModel(bills, { bills }, 0, false), 952), 952, 24, 9, false)!;
    expect([big.ww, big.wh]).toEqual([820, 508]);
    expect(big.wt).toBe(Math.round(9 - 508 / 2 + 508 * 0.16));
    const small = poolFor(layBench(benchModel(bills, { bills }, 3, false), 366), 366, 12, 9, false)!;
    expect([small.ww, small.wh]).toEqual([469, 291]);
  });
});
