import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import { fixtureReview } from "@/src/review/fixture";
import { Editor, Foot, Row, type UI } from "./rail";
import * as W from "./words";

// While a command is in flight, the control that sent it is aria-disabled and an open editor is read-only.
async function bills() {
  const actor: Actor = { claimantId: "rail-test", roles: ["claimant"], via: "session" };
  fixtureReview.address?.(actor, { reset: true });
  return (await fixtureReview.load(actor)).bills;
}
const ui = (busy: boolean, more: Partial<UI> = {}): UI => ({ focus: "date", editing: null, locating: null, done: false, phone: false, status: "", editError: "", cur: true, busy, hover: null, ...more });
const ed = { commit() {}, cancel() {} };

describe("P3-1: the phone caption of two readings in one place", () => {
  it("keeps the visible 1/2 inside its spoken name", async () => {
    const bs = await bills();
    const { Column } = await import("./rail");
    const f = bs[1].fields.date; // two readings at one place, a third elsewhere: the caption shows
    const c = f.candidates!;
    const b = { ...bs[1], fields: { ...bs[1].fields, date: { ...f, candidates: [...c, { ...c[1], box: { ...c[1].box, rect: c[1].box.rect.map((x) => x + 7) as unknown as typeof c[1]["box"]["rect"] } }] } } };
    const html = renderToStaticMarkup(<Column v={{ b, ctx: { bills: bs }, ui: ui(false, { phone: true }) }} ed={ed} canUndo={false} next={null} noText={false} />);
    expect(html).toMatch(/aria-hidden="true">1\/2<\/span><span class="sr">1\/2, candidates 1 and 2</);
  });
  it("names three readings in one place the house way", () => {
    expect(W.ARIA.candidates([1, 2, 3])).toBe("1/2/3, candidates 1, 2 and 3");
    expect(W.ARIA.candidates([3])).toBe("candidate 3");
  });
});

describe("in flight", () => {
  it("the primary and the candidates are aria-disabled, and only then", async () => {
    const bs = await bills();
    const v = (busy: boolean) => ({ b: bs[1], ctx: { bills: bs }, ui: ui(busy) }); // B-432: a date to choose
    const busy = renderToStaticMarkup(<><Foot v={v(true)} locked={false} /><Row v={v(true)} k="date" ed={ed} /></>);
    expect(busy.match(/<button[^>]*data-act="(confirm|pick)"[^>]*>/g)?.every((b) => b.includes('aria-disabled="true"'))).toBe(true);
    expect(busy.match(/data-act="pick"/g)?.length).toBe(2);
    const idle = renderToStaticMarkup(<><Foot v={v(false)} locked={false} /><Row v={v(false)} k="date" ed={ed} /></>);
    expect(idle).not.toContain("aria-disabled");
  });
  it("an open editor is read-only", async () => {
    const bs = await bills();
    const v = (busy: boolean) => ({ b: bs[0], ctx: { bills: bs }, ui: ui(busy, { editing: "billNo", focus: "billNo" }) });
    expect(renderToStaticMarkup(<Editor v={v(true)} k="billNo" {...ed} />)).toMatch(/<input[^>]*readOnly=""/i);
    expect(renderToStaticMarkup(<Editor v={v(false)} k="billNo" {...ed} />)).not.toMatch(/readOnly/i);
  });
});

describe("pointing at a value on the page", () => {
  it("lights its field: a row, the hero total and a phone cell", async () => {
    const { Rail, Column } = await import("./rail");
    const bs = await bills();
    const v = (k: "date" | "total") => ({ b: bs[0], ctx: { bills: bs }, ui: ui(false, { focus: null, hover: k }) });
    expect(renderToStaticMarkup(<Row v={v("date")} k="date" ed={ed} />)).toMatch(/class="row ft[^"]* h"/);
    expect(renderToStaticMarkup(<Rail v={v("total")} ed={ed} canUndo={false} />)).toMatch(/class="A-hero ft[^"]* h"/);
    const col = renderToStaticMarkup(<Column v={{ ...v("date"), ui: { ...v("date").ui, phone: true } }} ed={ed} canUndo={false} next={null} noText={false} />);
    expect(col).toMatch(/class="B-cell ft[^"]* h"[^>]*data-key="date"/);
    const ven = renderToStaticMarkup(<Column v={{ ...v("date"), ui: { ...v("date").ui, phone: true, hover: "vendor" } }} ed={ed} canUndo={false} next={null} noText={false} />);
    expect(ven).toMatch(/class="B-ven ft[^"]* h"[^>]*data-key="vendor"/);
    expect(renderToStaticMarkup(<Row v={v("total")} k="date" ed={ed} />)).not.toMatch(/ h"/);
  });
});

describe("a refused edit", () => {
  it("marks the editor invalid and points it at the reason, shown beside it", async () => {
    const bs = await bills();
    const v = (status: string) => ({ b: bs[0], ctx: { bills: bs }, ui: ui(false, { editing: "gstin", focus: "gstin", status, editError: status }) });
    const html = renderToStaticMarkup(<Editor v={v("That isn’t a GSTIN")} k="gstin" {...ed} />);
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(html).toMatch(/aria-invalid="true"/);
    expect(html).toMatch(new RegExp(`id="${id}"[^>]*>That isn’t a GSTIN<`));
    expect(renderToStaticMarkup(<Editor v={v("")} k="gstin" {...ed} />)).not.toMatch(/aria-invalid|aria-describedby/);
  });
  it("is not marked invalid for a save that failed or went stale", async () => {
    const bs = await bills();
    const v = { b: bs[0], ctx: { bills: bs }, ui: ui(false, { editing: "gstin", focus: "gstin", status: "Couldn’t save that. Try again." }) };
    expect(renderToStaticMarkup(<Editor v={v} k="gstin" {...ed} />)).not.toMatch(/aria-invalid|aria-describedby/);
  });
  it("takes no more than the 200 characters a value may have", async () => {
    const bs = await bills();
    for (const k of ["total", "billNo", "gstin", "vendor"] as const)
      expect(renderToStaticMarkup(<Editor v={{ b: bs[0], ctx: { bills: bs }, ui: ui(false, { editing: k, focus: k }) }} k={k} {...ed} />)).toMatch(/maxLength="200"/i);
  });
});

describe("a field's accessible name", () => {
  it("says a total differs from its Payment once, with the Payment and the gap", async () => {
    const { Rail } = await import("./rail");
    const bs = await bills();
    const html = renderToStaticMarkup(<Rail v={{ b: bs[2], ctx: { bills: bs }, ui: ui(false, { focus: null }) }} ed={ed} canUndo={false} />);
    const name = /<section class="A-hero[^"]*"[^>]*aria-label="([^"]+)"/.exec(html)![1];
    expect(name.match(/differs from Payment/gi)?.length).toBe(1);
    expect(name).toMatch(/differs from Payment ₹[\d,]+\.\d\d · ₹30\.00 less/);
    expect(name).not.toMatch(/≠/);
  });
});

describe("a field with nothing read (PH9)", () => {
  it("is a slot that points on the phone, and plain words while pointing or on the next Bill's peek", async () => {
    const { CropSlot } = await import("./rail");
    const bs = await bills();
    const v = (more: Partial<UI>) => ({ b: bs[1], ctx: { bills: bs }, ui: ui(false, { phone: true, focus: null, ...more }) }); // B-432: no GSTIN read
    const slot = (more: Partial<UI>) => renderToStaticMarkup(<CropSlot v={v(more)} k="gstin" h={44} />).replace(/<[^>]+>/g, "");
    expect(renderToStaticMarkup(<CropSlot v={v({})} k="gstin" h={44} />)).toMatch(/^<button[^>]*data-act="locate"[^>]*data-key="gstin"/);
    expect(slot({})).toBe("GSTIN · Point to it");
    expect(slot({ locating: "total" })).toBe("Nothing read");
    expect(slot({ cur: false })).toBe("Nothing read");
  });
});

describe("still reading (round 3)", () => {
  it("every field's name says it is being read, as its skeleton does, never a value", async () => {
    const { Rail } = await import("./rail");
    const bs = await bills();
    const b = { ...bs[0], reading: "reading" as const };
    const html = renderToStaticMarkup(<Rail v={{ b, ctx: { bills: bs }, ui: ui(false, { focus: "total" }) }} ed={ed} canUndo={false} />);
    const names = [...html.matchAll(/role="group" aria-label="([^"]+)"/g)].map((m) => m[1]).filter((n) => n !== "Invoices in this file");
    expect(names).toEqual(["Vendor, reading the bill", "Total, reading the bill", "Date, reading the bill", "Bill number, reading the bill", "GSTIN, reading the bill"]);
  });
});

describe("the phone's peek at the next Bill (round 3)", () => {
  it("is a picture: aria-hidden, no action, nothing focusable inside", async () => {
    const { Column } = await import("./rail");
    const bs = await bills();
    const html = renderToStaticMarkup(<Column v={{ b: bs[0], ctx: { bills: bs }, ui: ui(false, { phone: true }) }} ed={ed} canUndo={false} next={bs[1]} noText={false} />);
    const peek = /<div class="B-peek" aria-hidden="true">([\s\S]*)$/.exec(html)?.[1] ?? "";
    expect(peek).toContain("Next · B-432");
    expect(peek).not.toMatch(/<button|<a |tabindex="0"|data-act/i);
  });
});

describe("the Bill limit (12 Dec)", () => {
  const lim = /<div class="lim"><span class="lim-t"><svg[^>]*aria-hidden="true"[^>]*>.*?<\/svg>Over ₹10,000\.00<\/span><p class="lim-x">Finance usually turns down a single bill this large\. You can still claim it\.<\/p><\/div>/;
  const both = async (i: number, more: Partial<UI> = {}) => {
    const { Rail, Column } = await import("./rail");
    const bs = await bills();
    const v = (phone: boolean) => ({ b: bs[i], ctx: { bills: bs }, ui: ui(false, { focus: "total", phone, ...more }) });
    return [renderToStaticMarkup(<Rail v={v(false)} ed={ed} canUndo={false} />), renderToStaticMarkup(<Column v={v(true)} ed={ed} canUndo={false} next={null} noText={false} />)];
  };
  it("B-431 (₹18,643.42) carries the mark under the evidence line, laptop and phone; B-432 (₹2,360.00) does not", async () => {
    for (const html of await both(0)) expect(html).toMatch(new RegExp(`class="ev B-ev">.*?</div>${lim.source}`));
    for (const html of await both(1)) expect(html).not.toContain('class="lim');
  });
  it("with the editor open the mark stays as recorded, not drawn from the keys", async () => {
    for (const html of await both(0, { editing: "total" })) expect(html).toMatch(lim);
  });
  it("the total's group name ends with the spoken form when over, and is as before when not", async () => {
    const [over] = await both(0);
    expect(over).toContain('aria-label="Total, ₹18,643.42, On the page, over ₹10,000.00"');
    const [under] = await both(1);
    expect(under).toContain('aria-label="Total, ₹2,360.00, On the page"');
  });
  it("words.ts types no limit: the words take it formatted", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("./words.ts", import.meta.url), "utf8")).not.toMatch(/10,?000/);
  });
});
