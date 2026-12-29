import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Spec tests 14 and 16, and the tokens: home.css keeps login.css's token values in both themes, makes touch targets
// 44px, and under reduced motion runs no animation whose resting style is not the last frame.
const css = readFileSync(join(__dirname, "home.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const login = readFileSync(join(__dirname, "../login/login.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the `{…}` block that opens at or after `from`. */
function block(s: string, from: number) {
  const open = s.indexOf("{", from);
  for (let i = open, depth = 0; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return s.slice(open + 1, i);
  }
  return "";
}
const props = (body: string) => new Map([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().replace(/\s+/g, " ")]));
/** Dark: the scope's first block. Light: the scope's block inside the first light media query. */
function tokens(s: string, scope: string) {
  const light = block(s, s.indexOf("@media (prefers-color-scheme: light)"));
  return { dark: props(block(s, s.indexOf(`${scope} {`))), light: props(block(light, light.indexOf(`${scope} {`))) };
}

describe("home.css", () => {
  it("a lone text button in a row's actions (Withdraw, Undo) starts on the text column: its padding pulled back", () => {
    expect(block(css, css.indexOf(".home .acts > .tbtn:first-child {"))).toMatch(/margin-left: -6px;/);
  });
  it("every token shared with login.css has the same value, in both themes", () => {
    const mine = tokens(css, ".home");
    const theirs = tokens(login, ".login");
    let shared = 0;
    for (const theme of ["dark", "light"] as const)
      for (const [name, value] of mine[theme])
        if (theirs[theme].has(name)) {
          shared++;
          expect(`${theme} ${name}: ${value}`).toBe(`${theme} ${name}: ${theirs[theme].get(name)}`);
        }
    expect(shared).toBeGreaterThan(10);
  });

  it("14: on touch, every in-row and small button keeps its drawn height and gets a 44px hit area; fund chips are 44px high", () => {
    const coarse = block(css, css.indexOf("@media (pointer: coarse)"));
    expect(coarse).not.toMatch(/\.btn[^{]*\{\s*min-height/); // round 3, item 6: drawn 36 (30 laptop), never 44
    expect(coarse).toMatch(/\.btn\.sm[^{]*::after\s*\{[^}]*inset: min\(0px, calc\(\(100% - 44px\) \/ 2\)\) 0/);
    expect(coarse).toMatch(/\.chip\s*\{\s*min-height: 44px/);
  });

  // Round 3 polish (POLISH-home-23dec.md): the rules each numbered fix rests on; positions are measured in the browser.
  const rule = (sel: string) => block(css, css.indexOf(`${sel} {`));
  it("polish 1: on a laptop, Ready and Sent stack 32 apart however tall Waiting is", () => {
    const lap = block(css, css.indexOf("@media (min-width: 1180px)"));
    expect(block(lap, lap.indexOf(".home .lists {"))).toMatch(/grid-template-rows: auto 1fr/);
  });
  it("polish 2: headings sit on the outer edge", () => expect(rule(".home .hdr")).toMatch(/padding: 0;/));
  it("polish 4, 5: the phone parts share the plates' edges; the chevron's stroke ends on the edge", () => {
    expect(rule(".home .pt")).toMatch(/grid-template-columns: 10px minmax\(0, 1fr\) auto 10px; column-gap: 7px/);
    expect(rule(".home .pt .g")).toMatch(/justify-self: end; margin-right: -5px/);
  });
  it("polish 7, 8: amounts take the first line's box", () => {
    expect(rule(".home .rr")).toMatch(/align-items: start/);
    expect(rule(".home :is(.wr .am, .rt-r > .a)")).toMatch(/line-height: 1\.35/);
  });

  it("owner Q5 (29 Dec): below 1180 px an ask's or confirm's Cancel takes its own full-width line after the answers; a laptop keeps one row", () => {
    // Only Also's Cancel (fix round 1, P2): no other .also .acts row (payment, settings, finished) has its last button stretched
    expect(readFileSync(join(__dirname, "../_shared/also.tsx"), "utf8")).toMatch(/className="btn gh sm cancel" onClick=\{onCancel\}/);
    expect(css).not.toMatch(/:last-child\s*\{[^}]*flex-basis/);
    expect(rule(".home .also .acts > .cancel")).toMatch(/flex-basis: 100%;/);
    const lap = block(css, css.indexOf("@media (min-width: 1180px)"));
    expect(block(lap, lap.indexOf(".home .also .acts > .cancel {"))).toMatch(/flex-basis: auto;/);
    expect(css).not.toMatch(/\.brk|> \.end\b/); // the one rule replaces the per-row break and edge pull (#126 fix round 1)
  });

  it("16: reduced motion stops every animation, and each one only animates from its resting style", () => {
    expect(block(css, css.indexOf("@media (prefers-reduced-motion: reduce)"))).toMatch(/animation: none !important/);
    for (const k of css.matchAll(/@keyframes [\w-]+ \{([^{}]*\{[^{}]*\})*\s*\}/g)) expect(k[0]).not.toMatch(/\bto\b|100%/);
  });

  it("finished polish 2: the foot holds each link with its words, two links 24 apart, a pair's parts 10 apart", () => {
    expect(rule(".home .foot")).toMatch(/gap: 0 24px;/);
    expect(rule(".home .foot p")).toMatch(/display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px 10px;/);
  });
});

// Finished polish (POLISH-finished-23dec items 1, 4 to 7): finished.css on Home's rows.
describe("finished.css", () => {
  const fin = readFileSync(join(__dirname, "../finished/finished.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (s: string, sel: string) => block(s, s.indexOf(`${sel} {`));
  const lap = block(fin, fin.indexOf("@media (min-width: 1180px)"));
  it("1: a claim's short line sits 8 under its text: no row gap on the claim row", () => expect(rule(fin, ".fin .fr2")).toMatch(/row-gap: 0;/));
  it("4: the lit letters widen sideways only, never taller than their line", () => expect(rule(fin, ".fin mark")).toMatch(/box-shadow: -2px 0 0 var\(--accent-soft\), 2px 0 0 var\(--accent-soft\);/));
  it("5: the field runs to the plates' edges below a laptop; 440 only on a laptop", () => {
    expect(fin).toMatch(/\.fin :is\(\.sen, \.sub\) \{ max-width: 440px; \}/);
    expect(rule(lap, ".fin .srch")).toMatch(/max-width: 440px;/);
  });
  it("6, 7: the lines under the sentence break evenly; a long typed word wraps inside the sentence", () => {
    expect(rule(fin, ".fin .sub")).toMatch(/text-wrap: balance;/);
    expect(rule(fin, ".fin .sen")).toMatch(/overflow-wrap: anywhere;/);
  });
});
