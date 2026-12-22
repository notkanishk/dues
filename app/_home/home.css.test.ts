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

  it("14: on touch, the answer buttons, the bar's buttons and the fund chips are 44px high", () => {
    const coarse = block(css, css.indexOf("@media (pointer: coarse)"));
    expect(coarse).toMatch(/\.btn\.sm[^{]*\{\s*min-height: 44px/);
    expect(coarse).toMatch(/\.chip\s*\{\s*min-height: 44px/);
  });

  it("16: reduced motion stops every animation, and each one only animates from its resting style", () => {
    expect(block(css, css.indexOf("@media (prefers-reduced-motion: reduce)"))).toMatch(/animation: none !important/);
    for (const k of css.matchAll(/@keyframes [\w-]+ \{([^{}]*\{[^{}]*\})*\s*\}/g)) expect(k[0]).not.toMatch(/\bto\b|100%/);
  });
});
