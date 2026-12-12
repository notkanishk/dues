import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import { fixtureReview } from "@/src/review/fixture";
import { Crop } from "./page-view";
import { boxesFor, clampCam, fitCam, focusCam, pageInView, pageTurn, pillsHtml, runLayout, wheelCam } from "./viewer";

// Spec test 9 (Run), on B-437 in ?batch=pages, at the Viewer's arithmetic: the same functions the pane runs, fed the
// pane's measured size, so no browser is needed. Settle's 32px strip leaves the pane 1000 × 820 at 1440 × 900.
async function pages() {
  const actor: Actor = { claimantId: "run-test", roles: ["claimant"], via: "session" };
  fixtureReview.address?.(actor, { reset: true, batch: "pages" });
  const { bills } = await fixtureReview.load(actor);
  return { bills, b437: bills.find((b) => b.ref === "B-437")!, b431: bills.find((b) => b.ref === "B-431")! };
}
const PAD = 16;

describe("Run, B-437 at 1000 × 820", () => {
  it("a page is 537 × 760 with its top at 16, and the next page's top shows above the pane's foot", async () => {
    const { b437 } = await pages();
    const L = runLayout(1000, 820, b437.pages!, PAD)!;
    expect([Math.round(L.pw), Math.round(L.hs[0])]).toEqual([537, 760]);
    const cam = fitCam(L, 0, PAD);
    expect(cam).toMatchObject({ s: 1, ty: 16 });
    expect(cam.ty + L.tops[1]).toBeLessThan(820);
  });

  it("focusing the total puts the camera on page 3; the p.3 pill is both the page in view and the tinted one", async () => {
    const { b437, bills } = await pages();
    const L = runLayout(1000, 820, b437.pages!, PAD)!;
    const f = focusCam(L, b437, "total")!;
    expect(f.pg).toBe(2);
    expect(pageInView(L, clampCam(L, f.cam))).toBe(2);
    const pills = pillsHtml(b437, bills, 2, "total", true);
    expect(pills).toMatch(/<button[^>]*class=" has"[^>]*aria-current="true">p\.3<\/button>/);
    expect(pills.match(/class="dim"/g)?.length).toBe(2);
  });

  it("PageDown from page 1 fits page 2; PageUp at page 1 and PageDown at the last do nothing", async () => {
    const { b437 } = await pages();
    const L = runLayout(1000, 820, b437.pages!, PAD)!;
    expect(pageTurn(0, 1, 3)).toBe(1);
    const cam = fitCam(L, 1, PAD);
    expect(cam.ty + L.tops[1]).toBe(16);
    expect(pageInView(L, cam)).toBe(1);
    expect(pageTurn(0, -1, 3)).toBeNull();
    expect(pageTurn(2, 1, 3)).toBeNull();
    expect(pageTurn(0, 1, 1)).toBeNull();
  });

  it("the wheel moves the camera at scale 1; with Ctrl it zooms", () => {
    const c = { s: 1, tx: 0, ty: 0 };
    expect(wheelCam(c, { deltaX: 0, deltaY: 120, ctrlKey: false, metaKey: false }, [500, 400])).toEqual({ s: 1, tx: 0, ty: -120 });
    expect(wheelCam(c, { deltaX: 0, deltaY: -120, ctrlKey: true, metaKey: false }, [500, 400]).s).toBeGreaterThan(1);
  });

  it("a pill is not a Tab stop", async () => {
    const { b437, bills } = await pages();
    const pills = pillsHtml(b437, bills, 0, "total", true).match(/<button[^>]*>/g)!;
    expect(pills.length).toBe(3);
    expect(pills.every((p) => p.includes('tabindex="-1"'))).toBe(true);
  });

  it("a crop of the total carries p.3, and its name ends , p.3", async () => {
    const { b437, bills } = await pages();
    const html = renderToStaticMarkup(<Crop bill={b437} bills={bills} k="total" o={{ h: 72 }} />);
    expect(html).toMatch(/aria-label="[^"]*, p\.3"/);
    expect(html).toMatch(/<span class="cpg" aria-hidden="true">p\.3<\/span>/);
  });

  it("on B-431 (one page) there are no pills and no tag", async () => {
    const { b431, bills } = await pages();
    expect(pillsHtml(b431, bills, 0, "total", true)).toBe("");
    expect(renderToStaticMarkup(<Crop bill={b431} bills={bills} k="total" o={{ h: 72 }} />)).not.toContain("cpg");
  });

  it("an invoice's pill says it is the current one", async () => {
    const actor: Actor = { claimantId: "pills-inv", roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    const { bills } = await fixtureReview.load(actor);
    const b434 = bills.find((b) => b.ref === "B-434")!;
    const pills = pillsHtml(b434, bills, 0, "total", true).match(/<button[^>]*>[^<]*/g)!;
    expect(pills.length).toBe(2);
    expect(pills[0]).toMatch(/aria-current="true"/);
    expect(pills[1]).not.toMatch(/aria-current/);
  });
});

describe("a box's name (round 3)", () => {
  it("contains its visible tag: B-432's date candidates, 1/2", async () => {
    const actor: Actor = { claimantId: "box-name", roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    const bs = (await fixtureReview.load(actor)).bills;
    const cd = boxesFor(bs[1], bs).filter((x) => x.kind === "cd");
    expect(cd.length).toBeGreaterThan(0);
    for (const x of cd) expect(x.aria).toContain(x.tag);
    expect(cd.map((x) => x.tag)).toContain("1/2");
  });

  it("P3-1: two readings in one place are not read 'one slash two'", async () => {
    const actor: Actor = { claimantId: "box-name2", roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    const bs = (await fixtureReview.load(actor)).bills;
    const two = boxesFor(bs[1], bs).find((x) => x.kind === "cd" && x.tag === "1/2")!;
    expect(two.aria).toContain("1/2, candidates 1 and 2");
    expect(two.aria).not.toMatch(/candidate 1\/2/);
  });
});
