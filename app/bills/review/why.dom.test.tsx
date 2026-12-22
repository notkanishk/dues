// @vitest-environment happy-dom
// S4's field in a real DOM (happy-dom): keys pressed in it as a person would. Spec test 7.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { Why, type UI } from "./rail";
import { Review } from "./review";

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
  it("Enter on a cleared field puts the saved reason back on screen and saves nothing", async () => {
    const t = await mount("Night fare");
    t.input.focus();
    t.input.value = "  ";
    await t.press("Enter");
    expect(t.input.value).toBe("Night fare");
    expect(t.saved).toEqual([]);
  });
  it("leaving the field saves what was typed, trimmed", async () => {
    const t = await mount(null);
    t.input.focus();
    t.input.value = "  Night fare ";
    await act(async () => t.input.blur());
    expect(t.saved).toEqual(["Night fare"]);
  });
  it("leaving a blank field saves nothing and puts the saved reason back", async () => {
    const t = await mount("Night fare");
    t.input.focus();
    t.input.value = "";
    await act(async () => t.input.blur());
    expect(t.saved).toEqual([]);
    expect(t.input.value).toBe("Night fare");
  });
});

// The whole screen, arrived on B-444 (paid ₹50.00 more, no reason): the hero has focus, keys go to the window as typed.
vi.mock("./actions", () => ({ act: async () => ({ ok: false, refusal: { why: "malformed" } }), reload: async () => ({ visit: "", bills: [] }) }));
async function arrive() {
  const actor: Actor = { claimantId: "why-arrive", roles: ["claimant"], via: "session" };
  fixtureAddress(actor, { batch: "paid", reset: true });
  const batch = await fixtureReview.load(actor);
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(host).render(<Review batch={batch} start="B-444" />));
  await act(async () => new Promise((r) => setTimeout(r, 20))); // the arrival's focus
  const press = (key: string) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  return { host, press };
}

describe("S4: arriving on a Bill paid more", () => {
  it("Enter on the hero puts the caret in the reason's field, not the total's editor", async () => {
    const t = await arrive();
    expect((document.activeElement as HTMLElement).dataset.key).toBe("total");
    await t.press("Enter");
    expect(document.activeElement?.id).toBe("why-in");
    expect(t.host.querySelector('input[name="total"]')).toBeNull();
  });
  it.each([
    ["J", "B-445"],
    ["K", "B-443"],
    ["S", "B-445"],
  ])("%s from the hero still moves the bench to %s", async (key, ref) => {
    const t = await arrive();
    await t.press(key);
    expect(document.title).toContain(ref);
  });
});
