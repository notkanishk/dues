import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";
import { fixtureReview } from "@/src/review/fixture";
import { controller, heard, initial, type Store } from "./controller";

vi.mock("./actions", () => ({ act: async () => ({ ok: false, refusal: { why: "gone" }, bills: [] }), reload: async () => ({ visit: "", bills: [] }) }));

// The end screen has a status line of its own: "Nothing to undo" and a refused undo are shown and said there.
async function done(): Promise<Store> {
  const actor: Actor = { claimantId: "end-test", roles: ["claimant"], via: "session" };
  fixtureReview.address?.(actor, { reset: true });
  const batch = await fixtureReview.load(actor);
  return { ...initial({ ...batch, bills: batch.bills.map((b) => ({ ...b, confirmed: true })) }, null), done: true };
}

describe("the end screen's status line", () => {
  it("Cmd+Z with nothing done is said there", async () => {
    let st = await done();
    const c = controller(() => st, (s) => (st = s), { act: vi.fn(), reload: vi.fn(), say: () => {}, phone: () => false, showBill: () => {} });
    const before = heard({}, st).seen;
    c.historyOpen();
    expect(heard(before, st).text).toBe("Nothing to undo");
    expect(heard(heard(before, st).seen, st).text).toBe(""); // said once
  });
  it("speaks no toast or arrival over the end's own words", async () => {
    const st = await done();
    expect(heard({}, { ...st, toast: { text: "Confirmed B-435", t: 9, ref: "B-435" }, arrive: "Bill B-435, confirmed" }).text).toBe("");
  });
  it("shows the status under the undo link", async () => {
    const { End } = await import("./review");
    const st = { ...(await done()), status: "Nothing to undo" };
    const html = renderToStaticMarkup(<End s={st} segs={[]} say={() => {}} />);
    expect(html).toMatch(/Undo the last change<\/button><p class="stat endst">Nothing to undo<\/p>/);
  });
});
