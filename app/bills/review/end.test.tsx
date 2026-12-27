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
    const html = renderToStaticMarkup(<End s={st} say={() => {}} />);
    expect(html).toMatch(/Undo the last change<\/button><p class="stat endst">Nothing to undo<\/p>/);
  });
});

describe("the Keys dialog", () => {
  it("is named by its Keys heading", async () => {
    const { Keys } = await import("./review");
    const st = await done();
    const c = controller(() => st, () => {}, { act: vi.fn(), reload: vi.fn(), say: () => {}, phone: () => false, showBill: () => {} });
    const html = renderToStaticMarkup(<Keys s={st} c={c} />);
    const id = /<dialog[^>]*aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(html).toMatch(new RegExp(`<h2 id="${id}">Keys</h2>`));
    expect(html).not.toMatch(/<dialog[^>]*aria-label=/);
  });
});

describe("the address", () => {
  it("drops reset=1 once applied, so a reload does not start over; the bill on the bench goes in", async () => {
    const { address } = await import("./review");
    expect(address("https://dues.example.org/bills/review?reset=1&batch=pages")).toBe("https://dues.example.org/bills/review?batch=pages");
    expect(address("https://dues.example.org/bills/review?reset=1&bill=B-431", "B-432")).toBe("https://dues.example.org/bills/review?bill=B-432");
  });
});

describe("the bar (question A, 11 Dec)", () => {
  it("has no back link: the position reads “Bills 1 of 5” as plain text; the one link is the wordmark, Home, first", async () => {
    const { Review } = await import("./review");
    const actor: Actor = { claimantId: "bar-a", roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    const html = renderToStaticMarkup(<Review batch={await fixtureReview.load(actor)} start={null} />);
    const bar = html.slice(html.indexOf('<header class="bar"'), html.indexOf("</header>"));
    // the wordmark and the count share one baseline (12 Dec): one span holds both
    expect(bar).toMatch(/<span class="who"><a class="brand"[^]*?<\/a><span class="cnt">Bills 1 of 5<\/span><\/span>/);
    expect(bar).not.toMatch(/class="[^"]*\bbk\b|>Home</);
    expect(bar.match(/<a\b[^>]*>/g)).toEqual(['<a class="brand" aria-label="Dues, Home" href="/">']);
    expect(bar.indexOf("<a ")).toBeLessThan(bar.search(/<button\b/)); // the first Tab stop in the bar
    // BR2: the Expense rides in its own span, which the phone hides; the laptop reads both
    expect(bar).toContain('<span class="ids id">B-431<span class="exp"> · E-213</span></span>');
  });
});

describe("the end keeps the bench's tube and room (S1)", () => {
  // React keeps a node when the same type sits in the same place: so the shell must hold the room and the strip at the
  // same places whether the batch is open or done, and the end must not draw a second set. Nothing that was lit goes dark.
  /** Where each part starts in the markup: the room, then the screen, then the strip, then the live region. */
  const order = (html: string, screen: string) => ['class="room', screen, 'class="runw', 'id="live"'].map((m) => html.indexOf(m));
  it("open and done, the shell holds one room first and one strip after the screen; the end holds neither", async () => {
    const { Review } = await import("./review");
    const actor: Actor = { claimantId: "end-s1", roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    const batch = await fixtureReview.load(actor);
    const open = renderToStaticMarkup(<Review batch={batch} start={null} />);
    const done = renderToStaticMarkup(<Review batch={{ ...batch, bills: batch.bills.map((b) => ({ ...b, confirmed: true })) }} start={null} />);
    for (const [html, screen] of [
      [open, 'id="vroot"'],
      [done, 'id="end"'],
    ]) {
      const at = order(html, screen);
      expect(at.every((x) => x >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    }
    // the end's own markup holds no tube and no room
    const end = done.slice(done.indexOf('id="end"'), done.indexOf("</main>"));
    expect(end).not.toMatch(/class="(room|runw|tube)/);
    for (const html of [open, done]) {
      expect(html.match(/class="room/g)).toHaveLength(1);
      expect(html.match(/class="runw/g)).toHaveLength(1);
    }
    expect(done).toMatch(/class="runw end"/);
    expect(done).not.toMatch(/class="ct"/); // no tick once the batch is done
    expect(done.match(/class="ts lit confirmed"/g)).toHaveLength(5);
    expect(open.match(/class="ct"/g)).toHaveLength(1);
  });
});

describe("the end lists the Bills over the Bill limit (12 Dec)", () => {
  const over = (st: Store, ref: string, paise: number): Store => ({
    ...st,
    bills: st.bills.map((b) => (b.ref === ref ? { ...b, fields: { ...b.fields, total: { ...b.fields.total, value: { paise, currency: "INR" as const } } } } : b)),
  });
  it("one line after the differs line, in batch order with each Total, and said after it", async () => {
    const { End } = await import("./review");
    const st = over(await done(), "B-434", 1_240_000);
    const html = renderToStaticMarkup(<End s={st} say={() => {}} />);
    expect(html).toMatch(/s-conflict">\d aren’t what you paid[^]*?<\/span><\/span><\/div><div class="endd"><svg class="g s-limit"[^>]*aria-hidden="true"[^>]*>.*?<\/svg><span class="st s-limit">2 are over ₹10,000\.00: <span class="nw">B-431 ₹18,643\.42<\/span>, <span class="nw">B-434 ₹12,400\.00<\/span><\/span><\/div>/);
    // each Reference stays with its figure: never broken inside "B-433" or between it and its Total, in either line
    expect(html).toMatch(/s-conflict">\d aren’t what you paid: <span class="nw">B-43\d ₹[\d,.]+ (less|more)<\/span>/);
    const { endWords } = await import("./review");
    expect(endWords(st.bills).said).toMatch(/^All bills reviewed\. \d aren’t what you paid: [^]*? 2 are over ₹10,000\.00: B-431 ₹18,643\.42, B-434 ₹12,400\.00 Prepare claim /);
  });
  it("draws nothing when no Bill is over", async () => {
    const { End } = await import("./review");
    const st = over(await done(), "B-431", 1_000_000);
    expect(renderToStaticMarkup(<End s={st} say={() => {}} />)).not.toContain("s-limit");
  });
});
