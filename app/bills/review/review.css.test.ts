import { readdirSync, readFileSync } from "node:fs";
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
const ruleOf = (sel: string) => rules(css).find(([s]) => s === sel)?.[1] ?? "";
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

  it("Settle: a confirmed segment is lit and still, no solid confirmed rung, a tick under the bench, and nothing strikes", () => {
    const body = (sel: string) => rules(css).find(([s]) => s === sel)?.[1] ?? "";
    expect(body(".review .ts.lit.confirmed::after")).toMatch(/opacity:\s*0;/);
    expect(body(".review .ts.lit.confirmed::after")).toMatch(/transition-duration:\s*var\(--t-fold\)/);
    for (const [sel] of rules(css)) expect(sel).not.toMatch(/\.ts\.w\b/);
    for (const [sel, b] of rules(css)) if (/\.ts\b|\.room\b|\.tube\b|\.runw\b/.test(sel)) expect(`${sel} ${b}`).not.toMatch(/animation:\s*(?!none)/);
    expect(body(".review .ct")).toMatch(/top:\s*14px;.*width:\s*1px;.*height:\s*8px;.*background:\s*var\(--ink\)/);
    expect(body(".review .runw")).toMatch(/padding:\s*6px 24px 0;/);
  });

  it("a confirmed Bill is \"confirmed\", never \"settled\" (GLOSSARY: settled is an Expense's word)", () => {
    // scope: every source file of the screen (its tests excluded, they quote the word) and the walk scripts. The
    // walk's "Settle:" is the option's name, not a state, and does not match. The bench's classes are never "set".
    const walks = join(__dirname, "../../../scripts");
    const files = [
      ...readdirSync(__dirname).filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f)).map((f) => join(__dirname, f)),
      ...readdirSync(walks).filter((f) => f.startsWith("review-walk")).map((f) => join(walks, f)),
    ];
    expect(files.length).toBeGreaterThan(15);
    for (const f of files) expect([f, readFileSync(f, "utf8").match(/\bsettled\b/gi)]).toEqual([f, null]);
    for (const f of ["review.css", "bench.tsx"]) expect(readFileSync(join(__dirname, f), "utf8")).not.toMatch(/\blit set\b|\.set\b/);
  });

  it("the bar's height, the strip's height and the rail's width each have one source", () => {
    const s = noComments(css);
    const body = (sel: string) => rules(css).find(([x]) => x === sel)?.[1] ?? "";
    expect(mine.dark.get("--bar-h")).toBe("48px");
    expect(mine.dark.get("--strip-h")).toBe("32px");
    expect(mine.dark.get("--rail-w")).toBe("clamp(360px, 38%, 440px)");
    expect(body(".review .bar")).toMatch(/height:\s*var\(--bar-h\)/);
    expect(body(".review .runs")).toMatch(/height:\s*var\(--strip-h\)/);
    expect(body(".review .runw")).toMatch(/top:\s*var\(--bar-h\);.*height:\s*var\(--strip-h\)/);
    expect(s.match(/clamp\(360px/g)).toHaveLength(1);
    expect(s.match(/\b48px\b/g)?.length ?? 0).toBe(1 + (s.match(/- 48px\)/g)?.length ?? 0)); // the token, and the end's side margins
  });

  it("the not-yet Docket has Milled's shape: 424 wide, 84 tall, radius 22, 27px either side of the words", () => {
    const dk = rules(css).find(([sel]) => sel === ".review .dk")![1];
    expect(dk).toMatch(/width:\s*min\(424px, calc\(100vw - 48px\)\)/);
    expect(dk).toMatch(/min-height:\s*84px/);
    expect(dk).toMatch(/border-radius:\s*22px/);
    expect(dk).toMatch(/padding:\s*13px 13px 13px 27px/);
    expect(rules(css).find(([sel]) => sel === '.review .dk[aria-disabled="true"]')![1]).toMatch(/padding-right:\s*27px/);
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

  it("round 3: the tube, the strip and the wash move by transform, so a level change lays nothing out again", () => {
    const r = rules(css);
    const tr = (sel: string) => r.filter(([s]) => s === sel || s.split(",").map((x) => x.trim()).includes(sel)).map(([, b]) => /transition:([^;]*)/.exec(b)?.[1] ?? "").join(" ");
    // a segment's place and length, and the strip's run-out, are played by transform from bench.tsx (FLIP): no CSS
    // transition on the strip, the tube or a segment lays out a width or a left
    for (const [sel, b] of r) if (/\.ts\b|\.runw\b|\.tube\b|\.ct\b/.test(sel)) expect(`${sel} ${b}`).not.toMatch(/transition(-property)?:[^;]*\b(width|left)\b/);
    expect(tr(".review .ct")).toMatch(/^\s*transform/);
    const room = r.filter(([s]) => s.startsWith(".review .room.live")).map(([s, b]) => `${s} ${b}`).join("\n");
    expect(room).not.toMatch(/transition:[^;]*\b(left|top|width|height)\b/);
    expect(r.find(([s]) => s === ".review .room .wash")![1]).toMatch(/transform: translate\(var\(--wl\), var\(--wt\)\) scale/);
  });

  it("round 3: forced colours still mark the Bill on the bench in the bar", () => {
    const fc = css.slice(css.indexOf("@media (forced-colors: active)"));
    expect(fc).toMatch(/\.mk\.cur\s*\{[^}]*Highlight/);
  });

  it("round 3: one ring: a control inside a ringed field takes the ring from it", () => {
    expect(ruleOf(".review .ft.f:has(:focus-visible:not(input))")).toMatch(/outline-color: transparent/);
  });
  // The Milled guards below catch deletion of a rule, not a later rule that overrides it by cascade.
  it("Milled: --edge and --mill are declared once per theme with the Docket's values; --key is not declared", () => {
    const decl = (k: string) => [...noComments(css).matchAll(new RegExp(`${k}\\s*:`, "g"))].length;
    expect(decl("--edge")).toBe(2);
    expect(decl("--mill")).toBe(2);
    expect(decl("--key")).toBe(0);
    expect(mine.dark.get("--edge")).toBe("rgba(255, 255, 255, .09)");
    expect(mine.light.get("--edge")).toBe("rgba(255, 255, 255, .9)");
    expect(mine.dark.get("--mill")).toBe("inset 0 1px 2px rgba(0, 0, 0, .7), 0 1px 0 rgba(255, 255, 255, .06)");
    expect(mine.light.get("--mill")).toBe("inset 0 1px 2px rgba(40, 30, 80, .26), 0 1px 0 rgba(255, 255, 255, .9)");
  });

  it("Milled: the editor is a recess with a transparent edge; its own edge shows with focus; the ring stays the field's", () => {
    const ed = ruleOf(".review input.ed");
    expect(ed).toMatch(/border:\s*1px solid transparent/);
    expect(ed).toMatch(/box-shadow:\s*var\(--mill\)/);
    expect(ed).not.toMatch(/--accent-line/);
    const f = ruleOf(".review input.ed:focus-visible");
    expect(f).toMatch(/border-color:\s*var\(--accent-line\)/);
    expect(f).not.toMatch(/outline/);
    expect(ruleOf(".review :is(.row, .A-hero, .B-cell, .B-hero, .B-ven).f input.ed:focus-visible")).toMatch(/outline:\s*0/);
  });

  it("Milled: both slots are cut, never also ringed", () => {
    expect(ruleOf(".review .tube::before")).toMatch(/box-shadow:\s*var\(--mill\)/);
    expect(ruleOf(".review .hl::before")).toMatch(/box-shadow:\s*var\(--mill\)/);
    for (const [sel, body] of rules(css)) if (/\.(tube|hl)::before/.test(sel)) expect(body).not.toMatch(/inset 0 0 0 1px var\(--line\)/);
  });

  it("Milled: Keys and Undo take a --line hairline and the lit edge, never --line-strong", () => {
    for (const sel of [".review #help", ".review #hist"]) {
      const b = ruleOf(sel);
      expect(b).toMatch(/border:\s*1px solid var\(--line\);/);
      expect(b).toMatch(/box-shadow:\s*inset 0 1px 0 var\(--edge\), var\(--shadow-sheet\)/);
      expect(b).not.toMatch(/--line-strong/);
    }
  });

  it("Milled: --mill is used by exactly the editor and two slots, --edge by exactly the two dialogs", () => {
    const using = (k: string) => rules(css).filter(([, b]) => b.includes(`var(${k})`)).map(([s]) => s);
    expect(using("--mill").sort()).toEqual([".review .hl::before", ".review .tube::before", ".review input.ed"]);
    expect(using("--edge").sort()).toEqual([".review #help", ".review #hist"]);
  });

  it("Milled: the login declares neither token", () => {
    expect(login).not.toMatch(/--mill|--edge/);
  });

  it("Milled: forced colours drop the slots' cut and edge the toast", () => {
    const fc = noComments(css).slice(noComments(css).indexOf("@media (forced-colors: active)"));
    expect(fc).toMatch(/\.review \.tube::before, \.review \.hl::before \{[^}]*box-shadow:\s*none/);
    expect(fc).toMatch(/\.review #toast \{[^}]*outline:\s*1px solid CanvasText/);
  });

  it("MD8: the undo history rows take system colours in forced colours, whichever theme the OS is in", () => {
    const fc = noComments(css).slice(noComments(css).indexOf("@media (forced-colors: active)"));
    expect(fc).toMatch(/\.review #hist[^{]*\{[^}]*color:\s*CanvasText/);
    expect(fc).toMatch(/\.review #hist[^{]*\{[^}]*background:\s*Canvas\b/);
    expect(fc).toMatch(/\.review \.hs \{[^}]*forced-color-adjust:\s*auto/); // .hl's "none" does not reach the rows
    expect(fc).toMatch(/\.review #hist :is\(\.hn, \.hd[^{]*\{[^}]*color:\s*CanvasText/);
  });

  it("the Bill limit is amber, never the Payment's red; the tag is a solid chip; forced colours outline it", () => {
    const lim = rules(css).filter(([sel]) => /\.lim|s-limit/.test(sel));
    expect(lim.length).toBeGreaterThan(0);
    for (const [, body] of lim) expect(body).not.toMatch(/--over/);
    expect(noComments(css)).toMatch(/\.review \.lim-t \{[^}]*background:\s*var\(--low-fill\);\s*color:\s*var\(--on-low\)/);
    const fc = noComments(css).slice(noComments(css).indexOf("@media (forced-colors: active)"));
    expect(fc).toMatch(/\.review \.lim-t \{[^}]*outline:\s*1px solid CanvasText/);
  });
  it("the end lines keep each item unbroken", () => {
    expect(noComments(css)).toMatch(/\.review #end \.endd \.nw \{[^}]*white-space:\s*nowrap/);
  });
  it("S4: the reason's block is the editor's pocket, never amber; the field is 44px on a phone", () => {
    const why = rules(css).filter(([sel]) => /\.why\b/.test(sel));
    expect(why.length).toBeGreaterThan(0);
    for (const [, body] of why) expect(body).not.toMatch(/--low|--over|#[0-9a-f]{3,6}\b|rgba?\(/i);
    expect(noComments(css)).toMatch(/@media \(max-width: 719px\), \(pointer: coarse\) \{\s*\.review \.why input\.ed \{ min-height: 44px; \}/);
    expect(ruleOf(".review :is(.A-hero, .B-hero):has(.why):not(:has(.strip .crop.slot, .B-read.L)) .detail .acts")).toMatch(/justify-content:\s*flex-end/); // Edit total on the box's edge
  });
  it("S4: a left-aligned hero (not found, no text layer) keeps Point to it and Edit total on the left", () => {
    expect(noComments(css)).not.toMatch(/\.review :is\(\.A-hero, \.B-hero\):has\(\.why\) \.detail \.acts/);
  });
});

describe("one row grammar with Home (round 2, item 9)", () => {
  const home = noComments(readFileSync(join(__dirname, "../../_home/home.css"), "utf8"));
  const s = noComments(css);
  it("rows take Home's insets: 14/20 on a laptop, 14/16 on a phone; the hero, Payment line and status share the 20", () => {
    expect(home).toMatch(/\.home \.nr \{[^}]*padding: 14px 16px/);
    expect(home).toMatch(/\.home :is\(\.nr, \.wr, \.rr, \.fr2\) \{ padding: 14px 20px; \}/);
    expect(s).toMatch(/\.review \.row \{[^}]*padding: 14px 20px/);
    expect(s).toMatch(/max-width: 719px\) \{ \.review \.row \{[^}]*padding: 14px 16px/);
    expect(s).toMatch(/\.review \.A-hero \{ padding: 14px 20px/);
    expect(s).toMatch(/\.review \.pay \{[^}]*padding: 0 20px/);
    expect(s).toMatch(/\.review \.A-foot \.stat \{ padding: 0 20px; \}/);
  });
  it("buttons are 36 high with a 44 hit area on touch; a lead glyph sits 12 from its text", () => {
    expect(s).toMatch(/\.review \.btn\.sm \{ min-height: 36px/);
    expect(s).toMatch(/\.review \.also \.btn \{ min-height: 36px/);
    expect(s).toMatch(/inset: min\(0px, calc\(\(100% - 44px\) \/ 2\)\) 0/);
    expect(s).toMatch(/\.review \.ev \{[^}]*gap: 12px/);
  });
});
