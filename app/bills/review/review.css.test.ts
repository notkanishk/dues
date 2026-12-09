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
      if (/aria-disabled/.test(sel) || sel === ".review .dk") expect(body).not.toMatch(/background|box-shadow|transform/);
    }
  });
});
