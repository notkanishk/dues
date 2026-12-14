// @vitest-environment happy-dom
// S4's field in a real DOM (happy-dom): keys pressed in it as a person would. Spec test 7.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { Why, type UI } from "./rail";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const ui: UI = { focus: "total", editing: null, locating: null, done: false, phone: false, status: "", editError: "", cur: true, busy: false, hover: null };

async function mount(reason: string | null) {
  const actor: Actor = { claimantId: "why-dom", roles: ["claimant"], via: "session" };
  fixtureAddress(actor, { reset: true });
  const b = (await fixtureReview.load(actor)).bills[2]; // B-433, paid ₹30.00 more
  const x: ReviewBill = { ...b, reason };
  const saved: string[] = [];
  document.body.replaceChildren(); // one screen at a time, so one primary
  const host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = '<button type="button" data-key="confirm">primary</button>';
  const inner = host.appendChild(document.createElement("div"));
  await act(async () => createRoot(inner).render(<Why v={{ b: x, ctx: { bills: [x] }, ui }} save={(r) => saved.push(r)} />));
  const input = host.querySelector<HTMLInputElement>("#why-in")!;
  const press = (key: string) => act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  return { input, press, saved, primary: host.querySelector<HTMLButtonElement>("[data-key=confirm]")! };
}

describe("S4: the reason field's keys", () => {
  it("Enter sends what was typed and gives focus to the primary", async () => {
    const t = await mount(null);
    t.input.focus();
    t.input.value = "Night fare";
    await t.press("Enter");
    expect(t.saved).toEqual(["Night fare"]);
    expect(document.activeElement).toBe(t.primary);
  });
  it("Enter on an empty field sends nothing and goes back to the primary", async () => {
    const t = await mount(null);
    t.input.focus();
    await t.press("Enter");
    expect(t.saved).toEqual([]);
    expect(document.activeElement).toBe(t.primary);
  });
  it("Esc restores the saved reason and goes back to the primary", async () => {
    const t = await mount("Night fare");
    t.input.focus();
    t.input.value = "Something else";
    await t.press("Escape");
    expect(t.input.value).toBe("Night fare");
    expect(t.saved).toEqual([]);
    expect(document.activeElement).toBe(t.primary);
  });
});
