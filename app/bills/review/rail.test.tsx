import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import { fixtureReview } from "@/src/review/fixture";
import { Editor, Foot, Row, type UI } from "./rail";

// While a command is in flight, the control that sent it is aria-disabled and an open editor is read-only.
async function bills() {
  const actor: Actor = { claimantId: "rail-test", roles: ["claimant"], via: "session" };
  fixtureReview.address?.(actor, { reset: true });
  return (await fixtureReview.load(actor)).bills;
}
const ui = (busy: boolean, more: Partial<UI> = {}): UI => ({ focus: "date", editing: null, locating: null, done: false, phone: false, status: "", cur: true, busy, ...more });
const ed = { commit() {}, cancel() {} };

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
