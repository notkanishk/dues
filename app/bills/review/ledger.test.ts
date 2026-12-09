import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { diffSnap } from "./ledger";

// Spec test 10 (the parts that are not the dialog itself): a step's lines say what undoing it does, in the screen's words.
let n = 0;
async function start() {
  const actor: Actor = { claimantId: `ledger-${n++}`, roles: ["claimant"], via: "session" };
  fixtureAddress(actor, { reset: true });
  const { visit, bills } = await fixtureReview.load(actor);
  return { actor, visit, bills: [...bills] as ReviewBill[] };
}

describe("the Ledger's rows", () => {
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
