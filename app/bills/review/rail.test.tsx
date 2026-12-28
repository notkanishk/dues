import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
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
const ed = { commit() {}, cancel() {}, reason() {} };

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
    const busy = renderToStaticMarkup(<><Foot v={v(true)} undo /><Row v={v(true)} k="date" ed={ed} /></>);
    expect(busy.match(/<button[^>]*data-act="(confirm|pick)"[^>]*>/g)?.every((b) => b.includes('aria-disabled="true"'))).toBe(true);
    expect(busy.match(/data-act="pick"/g)?.length).toBe(2);
    const idle = renderToStaticMarkup(<><Foot v={v(false)} undo /><Row v={v(false)} k="date" ed={ed} /></>);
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
    // S4: its Expense's only invoice, paid more: said in the paid-more words, once
    expect(name).toBe("Total, ₹1,150.00, you paid ₹30.00 more than the bill");
    expect(name).not.toMatch(/≠|differs/);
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
    const names = [...html.matchAll(/role="group" aria-label="([^"]+)"/g)].map((m) => m[1]).filter((n) => n !== "Bills in this file");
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

describe("S4: the question under the total", () => {
  /** B-431 as paid ₹50.00 more than its ₹18,643.42 (over the Bill limit too), with or without a reason. */
  const paid = async (reason: string | null, more: Partial<ReviewBill> = {}) => {
    const b = (await bills())[0];
    const x: ReviewBill = { ...b, ...more, reason, payment: { ...b.payment, amount: { paise: b.payment.amount.paise + 5000, currency: "INR" } } };
    return { b: x, ctx: { bills: [x] } };
  };
  /** The hero block's children, by class, in order. */
  const heroKids = (html: string, cls: "A-hero" | "B-hero") => {
    const el = new RegExp(`<section class="${cls}[^"]*"[^]*?</section>`).exec(html)![0];
    return [...el.matchAll(/<(?:div|p) class="([a-z-]+)[ "]/g)].map((m) => m[1]).filter((c) => ["strip", "B-read", "ev", "lim", "detail", "why"].includes(c));
  };
  it("test 5: the laptop rail and the phone column draw the field last in the hero block, after the Bill limit's mark", async () => {
    const { Rail, Column } = await import("./rail");
    const v = await paid(null);
    const rail = renderToStaticMarkup(<Rail v={{ ...v, ui: ui(false, { focus: "total" }) }} ed={ed} canUndo={false} />);
    expect(heroKids(rail, "A-hero").slice(-3)).toEqual(["lim", "detail", "why"]);
    const col = renderToStaticMarkup(<Column v={{ ...v, ui: ui(false, { focus: "total", phone: true }) }} ed={ed} canUndo={false} next={null} noText={false} />);
    expect(heroKids(col, "B-hero").slice(-3)).toEqual(["lim", "detail", "why"]);
    expect(rail).toMatch(/<label class="why-l" for="why-in">Why did you pay more\?<\/label>/);
    expect(rail).toMatch(/<input[^>]*id="why-in"[^>]*>/);
    const input = /<input[^>]*id="why-in"[^>]*>/.exec(rail)![0];
    for (const a of ['type="text"', 'name="reason"', 'maxLength="80"', 'autoComplete="off"', 'enterKeyHint="done"', 'aria-describedby="why-h"', 'class="ed"']) expect(input).toContain(a);
    expect(rail).toContain('<p class="hint" id="why-h">You claim the ₹18,693.42 you paid, with this reason.</p>');
    expect(rail).toMatch(/class="A-hero ft s-conflict stop f"/); // the red band, while the reason is missing
  });
  it("test 6: the field and Edit total are both there before and after the save, and the band goes", async () => {
    const { Rail } = await import("./rail");
    for (const reason of [null, "Night fare"]) {
      const html = renderToStaticMarkup(<Rail v={{ ...(await paid(reason)), ui: ui(false, { focus: reason ? "confirm" : "total" }) }} ed={ed} canUndo={false} />);
      expect(html).toContain('id="why-in"');
      expect(html).toMatch(/data-act="edit" data-key="total">Edit total <span class="kh"/);
      if (reason) expect(html).toContain('value="Night fare"');
      expect(/class="A-hero[^"]*"/.exec(html)![0].includes("s-conflict")).toBe(!reason);
    }
    const done = renderToStaticMarkup(<Rail v={{ ...(await paid("Night fare", { confirmed: true })), ui: ui(false, { focus: "confirm" }) }} ed={ed} canUndo={false} />);
    expect(done).toContain('id="why-in"');
    expect(done).not.toContain(">Edit total <");
  });
  it("bill more: one red line, no band, no question", async () => {
    const { Rail } = await import("./rail");
    const b = (await bills())[0];
    const x: ReviewBill = { ...b, payment: { ...b.payment, amount: { paise: b.payment.amount.paise - 5000, currency: "INR" } } };
    const html = renderToStaticMarkup(<Rail v={{ b: x, ctx: { bills: [x] }, ui: ui(false, { focus: "confirm" }) }} ed={ed} canUndo={false} />);
    expect(html).toContain('<span class="st s-conflict">On the page · ₹50.00 more than you paid</span>');
    expect(html).not.toContain("why-in");
    expect(/class="A-hero[^"]*"/.exec(html)![0]).not.toContain("stop");
  });
  it("the spoken name of the total", async () => {
    const { Rail } = await import("./rail");
    const html = renderToStaticMarkup(<Rail v={{ ...(await paid(null)), ui: ui(false, { focus: "total" }) }} ed={ed} canUndo={false} />);
    expect(html).toContain('aria-label="Total, ₹18,643.42, On the page, you paid ₹50.00 more than the bill, over ₹10,000.00"');
  });
});

describe("brief 28 Dec: differs from the document, and a newer file", () => {
  it("a value that differs from the document says so at rest, with Keep naming the value kept", async () => {
    const bs = await bills();
    const b0 = bs[0];
    const b = { ...b0, fields: { ...b0.fields, billNo: { ...b0.fields.billNo, value: "DC/26-27/01848", state: "unlocated" as const, box: null, confirmed: true, differs: true } } };
    const html = renderToStaticMarkup(<Row v={{ b, ctx: { bills: bs }, ui: ui(false, { focus: "total" }) }} k="billNo" ed={ed} />);
    expect(html).toContain("Confirmed · differs from the document");
    expect(html).toMatch(/<button[^>]*data-act="keepvalue"[^>]*>Keep DC\/26-27\/01848<\/button>/);
    const open = { ...b, fields: { ...b.fields, billNo: { ...b.fields.billNo, confirmed: false } } };
    expect(renderToStaticMarkup(<Row v={{ b: open, ctx: { bills: bs }, ui: ui(false, { focus: "total" }) }} k="billNo" ed={ed} />)).toContain("Differs from the document");
    expect(renderToStaticMarkup(<Row v={{ b: b0, ctx: { bills: bs }, ui: ui(false) }} k="billNo" ed={ed} />)).not.toContain("keepvalue");
  });

  it("a newer file shows beside the first: Books' words, its pages, and its two choices (one when Dues won't use it)", async () => {
    const bs = await bills();
    const { Rail } = await import("./rail");
    const newer = { title: "Bill B-431 has a newer file in Paperless", text: "Use the newer file, or keep the first file.", use: "Use the newer file", keep: "Keep the first file", pages: [{ number: 1, src: "/bills/review/file/B-431/1?c=ab&f=newer", width: 1240, height: 1754, words: null }] };
    const b: ReviewBill = { ...bs[0], newer };
    const html = renderToStaticMarkup(<Rail v={{ b, ctx: { bills: bs }, ui: ui(false) }} ed={ed} canUndo={false} />);
    expect(html).toMatch(/<section class="newer" aria-labelledby="newer-t"><h2 id="newer-t"[^>]*>Bill B-431 has a newer file in Paperless<\/h2>/);
    expect(html).toMatch(/<img[^>]*src="\/bills\/review\/file\/B-431\/1\?c=ab&amp;f=newer"[^>]*alt="Newer file of bill B-431, p.1"/);
    expect(html).toMatch(/data-act="usenewer"[^>]*>Use the newer file</);
    expect(html).toMatch(/data-act="keepfirst"[^>]*>Keep the first file</);
    const refused = renderToStaticMarkup(<Rail v={{ b: { ...b, newer: { ...newer, use: null } }, ctx: { bills: bs }, ui: ui(false) }} ed={ed} canUndo={false} />);
    expect(refused).not.toContain("usenewer");
  });

  it("fix round 2: differs with no field to name is one line for the bill, at rest, with its Keep; with a field named, none", async () => {
    const bs = await bills();
    const { Rail, Column } = await import("./rail");
    const b: ReviewBill = { ...bs[0], differs: true };
    for (const html of [renderToStaticMarkup(<Rail v={{ b, ctx: { bills: bs }, ui: ui(false) }} ed={ed} canUndo={false} />), renderToStaticMarkup(<Column v={{ b, ctx: { bills: bs }, ui: ui(false, { phone: true }) }} ed={ed} canUndo={false} next={null} noText={false} />)]) {
      expect(html).toMatch(/<p class="newer bill-differs">Changed by hand after the bill came in. <button[^>]*data-act="keepvalue"[^>]*>Keep these values<\/button><\/p>/);
      expect(html.match(/data-act="keepvalue"/g)).toHaveLength(1);
    }
    const named = { ...b, fields: { ...b.fields, billNo: { ...b.fields.billNo, differs: true } } };
    expect(renderToStaticMarkup(<Rail v={{ b: named, ctx: { bills: bs }, ui: ui(false) }} ed={ed} canUndo={false} />)).not.toContain("bill-differs");
  });
});
