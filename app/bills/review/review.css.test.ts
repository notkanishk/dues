import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Spec tests 5 and 11: the stylesheet keeps the login's token values in both themes, holds still under reduced motion,
// keeps red out of the light, has no uppercase or hatching, and never dresses the not-yet Docket as a control.
const css = readFileSync(join(__dirname, "review.css"), "utf8");
const login = readFileSync(join(__dirname, "../../login/login.css"), "utf8");
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/** The custom properties declared in the first `<scope> {` block, and in the same scope under the light theme. */
function tokens(src: string, scope: string) {
  const s = noComments(src);
  const block = (from: number) => {
    const open = s.indexOf("{", from);
    let depth = 0;
    for (let i = open; i < s.length; i++) {
      if (s[i] === "{") depth++;
      else if (s[i] === "}" && --depth === 0) return s.slice(open + 1, i);
    }
    return "";
  };
  const read = (body: string) => new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().replace(/\s+/g, " ")]));
  const dark = read(block(s.indexOf(`${scope} {`)));
  const media = s.indexOf("@media (prefers-color-scheme: light)");
  const inner = block(media);
  const light = read(block(inner.indexOf(`${scope} {`) >= 0 ? media + 1 + inner.indexOf(`${scope} {`) : media));
  return { dark, light };
}
/** Every rule as [selector, body], media blocks flattened. */
const rules = (src: string) => [...noComments(src).matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]] as const);

describe("review.css", () => {
  const mine = tokens(css, ".review");
  const theirs = tokens(login, ".login");

  it("every token shared with login.css has the same value, in both themes", () => {
    let shared = 0;
    for (const theme of ["dark", "light"] as const)
      for (const [k, v] of theirs[theme]) {
        if (!mine[theme].has(k)) continue;
        shared++;
        expect(`${theme} ${k}: ${mine[theme].get(k)}`).toBe(`${theme} ${k}: ${v}`);
      }
    expect(shared).toBeGreaterThan(30);
    for (const k of ["--pill-hov", "--pill-prs", "--t-fold", "--t-strike", "--e-settle", "--mat"]) expect(mine.dark.has(k)).toBe(true);
    expect(mine.light.get("--pill-prs")).toBe("#4A30BC");
  });

  it("under reduced motion everything holds still", () => {
    expect(noComments(css)).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.review \*, \.review \*::before, \.review \*::after \{ animation: none !important; transition: none !important; scroll-behavior: auto !important; \}/,
    );
  });

  it("no red in the tube or the room; no uppercase; no hatching", () => {
    for (const [sel, body] of rules(css)) if (/\.ts\b|\.room\b|\.tube\b/.test(sel)) expect(`${sel} ${body}`).not.toMatch(/--over|--box-bad/);
    expect(css).not.toMatch(/text-transform:\s*uppercase/);
    expect(css).not.toMatch(/repeating-linear-gradient/);
  });

  it("the not-yet Docket has no fill, no shadow and no hover or press", () => {
    for (const [sel, body] of rules(css)) {
      if (!/\.dk\b/.test(sel)) continue;
      expect(sel).not.toMatch(/:hover|:active/);
      if (/aria-disabled/.test(sel) || sel === ".review .dk") expect(body).not.toMatch(/background(?!:\s*none)|box-shadow|transform/);
    }
    // a button's own grey fill and small font never show through
    const dk = rules(css).find(([sel]) => sel === ".review .dk")![1];
    expect(dk).toMatch(/background:\s*none/);
    expect(dk).toMatch(/font:\s*inherit/);
  });

  it("text zoom: line heights are unitless and buttons and editors grow with their text", () => {
    expect(noComments(css)).not.toMatch(/\d+(\.\d+)?px\s*\/\s*\d+(\.\d+)?px|line-height:\s*\d+(\.\d+)?px/);
    for (const [sel, body] of rules(css)) if (/\.btn\b|input\.ed|\.B-ovl-top/.test(sel)) expect(`${sel} ${body}`).not.toMatch(/(^|[\s;{])height:/);
  });

  it("a disabled control is not pressed: no :active change without excluding it", () => {
    for (const [sel] of rules(css)) for (const one of sel.split(/,(?![^(]*\))/)) if (/:active/.test(one)) expect(one).toMatch(/:not\([^)]*aria-disabled/);
    const cand = rules(css).find(([sel]) => /\.cand\b/.test(sel) && /\[aria-disabled="true"\]$/.test(sel));
    expect(cand?.[1]).toMatch(/cursor:\s*progress/);
  });

  it("forced colours: the page is untouched, every box edge is a CanvasText ring inside a Canvas ring, the word layer stays unseen, links that are buttons keep an edge", () => {
    const fc = noComments(css).slice(noComments(css).indexOf("@media (forced-colors: active)"));
    expect(fc).toMatch(/\.sheet:not\(\.miss\) \{[^}]*forced-color-adjust:\s*none/);
    expect(fc).not.toMatch(/--page|mask:/); // the document is never restyled
    const bx = /:is\(\.bx[^{]*\{([^}]*)\}/.exec(fc)![1];
    expect(bx).toMatch(/forced-color-adjust:\s*none/);
    expect(bx).toMatch(/border-color:\s*CanvasText/);
    expect(bx).toMatch(/border-width:\s*calc\(2px \* var\(--zi, 1\)\)/);
    expect(bx).toMatch(/box-shadow:\s*0 0 0 calc\(2px \* var\(--zi, 1\)\) Canvas\b/);
    expect(bx).toMatch(/mix-blend-mode:\s*normal/);
    expect(fc).toMatch(/\.sheet \.it[^{]*\{[^}]*forced-color-adjust:\s*none/);
    expect(fc).toMatch(/button\.lnk[^{]*\{[^}]*border:\s*1px solid ButtonText/);
  });

  it("a confirmed or placed box's edge holds 3:1 on the page, dark room included", () => {
    const body = rules(css).find(([sel]) => sel === ".review .bx:is(.conf, .you)")![1];
    const a = Number(/rgb\(23 20 31 \/ ([.\d]+)\)/.exec(body)![1]);
    const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const page = 255 * 0.92; // the dark room's page filter, brightness(.92)
    const edge = page * (1 - a) + 20 * a;
    expect((lin(page) + 0.05) / (lin(edge) + 0.05)).toBeGreaterThanOrEqual(3);
  });

  it("the end's status line takes no room from the centred column, so the heading sits where the comp puts it", () => {
    const body = rules(css).find(([sel]) => sel === ".review #end .endst")![1];
    expect(body).toMatch(/position: absolute/);
    expect(rules(css).find(([sel]) => sel === ".review #end .endw")![1]).toMatch(/position: relative/);
  });
});
