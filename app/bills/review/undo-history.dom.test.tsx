// @vitest-environment happy-dom
// The undo dialog in a real DOM (happy-dom, opted into by this file alone): mounted by React, Enter pressed where the
// focus is, as a person would. Spec test 10's dialog half; undo-history.test.ts holds the rest.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ReviewBill } from "@/src/review/bill-review";
import { fixtureAddress, fixtureReview } from "@/src/review/fixture";
import { UndoHistory } from "./undo-history";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// ponytail: happy-dom 21 opens a modal dialog without the browser's focusing steps (HTML "dialog focusing steps": focus
// moves to the first focusable inside it). Added here so a focus given before showModal is lost, as in Chrome.
const showModal = HTMLDialogElement.prototype.showModal;
vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
  showModal.call(this);
  this.querySelector<HTMLElement>("button, input, [tabindex]")?.focus();
});

describe("the undo dialog", () => {
  it("is shown before its chosen radio takes focus, so Enter undoes instead of closing", async () => {
    const actor: Actor = { claimantId: "undo-dom", roles: ["claimant"], via: "session" };
    fixtureAddress(actor, { reset: true });
    const { visit, bills } = await fixtureReview.load(actor);
    const r = await fixtureReview.act(actor, { type: "confirm-bill", ref: "B-431", version: bills[0]!.version, visit });
    if (!r.ok || !r.step) throw new Error("refused");
    const calls: string[] = [];
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <UndoHistory
          steps={[r.step!, r.step!]}
          bills={bills as ReviewBill[]}
          n={1}
          phone={false}
          busy={false}
          onChoose={() => calls.push("choose")}
          onApply={() => calls.push("apply")}
          onClose={() => calls.push("close")}
        />,
      ),
    );
    const dialog = document.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(dialog.querySelectorAll(".hs input")[0]);
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(calls).toEqual(["apply"]);
    await act(async () => root.unmount());
    host.remove();
  });
});
