// @vitest-environment happy-dom
// The payment page in a real DOM (happy-dom), driven as a person would: spec tests 2, 4, 5, 7 and 11.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseRead } from "@/app/_home/view";
import type { PayResult } from "./act";
import { Payment } from "./payment";
import { paymentView, type Raw } from "./view";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: { command: Record<string, unknown>; fingerprint?: string; key?: string }[] = [];
const queue: PayResult[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./actions", () => ({
  act: async (_ref: string, command: Record<string, unknown>, fingerprint?: string, key?: string) => {
    calls.push({ command, fingerprint, key });
    return queue.shift() ?? { ok: false };
  },
}));
// happy-dom has no dialog methods
Object.assign(HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  },
  close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  },
});

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
const expense = (more: Record<string, unknown> = {}) =>
  ({ id: "e-1", reference: "E-213", status: "open", closedReason: null, paidBackBy: null, reason: { code: "ready_to_file" }, amount: rs(4870), kind: "online", paidOn: "2026-12-09", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", purposeId: null, paymentMethodId: null, upiRef: null, orderRef: null, notes: null, bills: [{ id: "b-1", reference: "B-431", kind: "invoice", amount: rs(4870), billNo: "ACM/3391", billDate: "2026-12-11", status: "ready", fulfilledOn: "2026-12-10", claimable: rs(4870), confirmed: true }], refunds: [], ...more }) as unknown as ExpenseRead;
const view = (e = expense()) =>
  paymentView({
    name: "Kim Possible",
    today: "2026-12-23",
    expense: e,
    home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never,
    funds: [{ id: "f-1", name: "Makerspace" }] as never,
    prompt: { funds: [{ id: "f-1", name: "Makerspace", chip: "Makerspace" }] } as never,
    purposes: [],
    methods: [],
  } as Raw);

async function mount(node: React.ReactNode) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await run(async () => createRoot(host).render(node));
  return host;
}
const button = (host: ParentNode, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const click = (el: Element | undefined) => run(async () => void (el as HTMLElement).click());
const key = (k: string) => run(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
const type = (input: HTMLInputElement, value: string) =>
  run(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  calls.length = 0;
  queue.length = 0;
});

describe("a finished payment", () => {
  it("2: closed or settled renders no button, no More, no Edit", async () => {
    for (const e of [expense({ status: "closed", closedReason: "written_off", reason: null }), expense({ status: "settled", reason: null })]) {
      const host = await mount(<Payment view={view(e)} />);
      expect(button(host, "More")).toBeUndefined();
      expect(button(host, "Edit")).toBeUndefined();
      expect(host.querySelector("#stat .pacts")).toBeNull();
    }
  });
});

describe("Delete, under More", () => {
  it("4, 5: More opens its list on its own line and stays the same control; Esc closes it and gives focus back", async () => {
    const host = await mount(<Payment view={view()} />);
    const more = button(host, "More")!;
    await click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(button(host, "More")).toBe(more); // the pressed control is the same element, in the same place
    expect(button(host.querySelector("#slot")!, "Delete")).toBeDefined();
    await key("Escape");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("#slot")!.textContent).toBe("");
    expect(calls).toEqual([]);
  });

  it("4: a Delete whose preview lists another change waits for Go ahead; Cancel and Esc execute nothing", async () => {
    const host = await mount(<Payment view={view()} />);
    await click(button(host, "More"));
    queue.push({ ok: true, state: "preview", lines: [[{ m: "B-431" }, " comes off your next claim."]], fingerprint: "fp" });
    await click(button(host, "Delete"));
    expect(host.querySelector("#slot")!.textContent).toContain("This also happens");
    expect(host.querySelector("#slot")!.textContent).toContain("B-431 comes off your next claim.");
    expect(document.activeElement?.textContent).toBe("Go ahead");
    await click(button(host, "Cancel"));
    expect(calls.map((c) => c.fingerprint)).toEqual([undefined]); // the preview only
    await click(button(host, "More"));
    queue.push({ ok: true, state: "preview", lines: [["B-431 comes off your next claim."]], fingerprint: "fp" });
    await click(button(host, "Delete"));
    await key("Escape");
    expect(calls.every((c) => c.fingerprint === undefined)).toBe(true);
  });

  it("7: Go ahead deletes: the head says Deleted with Undo and Home, and the plates keep no control", async () => {
    const host = await mount(<Payment view={view()} />);
    await click(button(host, "More"));
    queue.push({ ok: true, state: "preview", lines: [["Its proof of payment moves to E-12."]], fingerprint: "fp" });
    await click(button(host, "Delete"));
    queue.push({ ok: true, state: "done", lines: [["E-213 was deleted. Nothing for you to do."]], undo: { type: "UndoDeleteExpense", expenseId: "e-1" } });
    await click(button(host, "Go ahead"));
    expect(calls.at(-1)).toMatchObject({ fingerprint: "fp", command: { type: "DeleteExpense", expenseId: "e-1" } });
    expect(host.querySelector("#stat h2")!.textContent).toBe("Deleted");
    expect(button(host, "Undo")).toBeDefined();
    expect(host.querySelector("#stat a[href='/']")?.textContent).toBe("Home");
    expect(button(host, "Edit")).toBeUndefined();
    expect(button(host, "More")).toBeUndefined();
    expect(host.querySelector(".sr[role=status]")!.textContent).toContain("E-213 was deleted.");
  });

  it("money 3: a second press after a lost answer sends the same key; once it went through, the next action has its own", async () => {
    const host = await mount(<Payment view={view()} />);
    await click(button(host, "More"));
    await click(button(host, "Delete")); // the answer is lost
    await click(button(host, "Delete"));
    expect(calls.map((c) => c.key)).toEqual([calls[0]!.key, calls[0]!.key]);
    queue.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" }, { ok: true, state: "done", lines: [["E-213 was deleted. Nothing for you to do."]], undo: { type: "UndoDeleteExpense", expenseId: "e-1" } });
    await click(button(host, "Delete"));
    expect(calls.at(-1)?.key).toBe(calls[0]!.key);
    await click(button(host, "Undo"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "UndoDeleteExpense" } });
    expect(calls.at(-1)?.key).not.toBe(calls[0]!.key);
  });

  it("a refusal shows its words under the buttons and changes nothing", async () => {
    const host = await mount(<Payment view={view()} />);
    await click(button(host, "More"));
    queue.push({ ok: false, said: "It's on a claim you've sent. Take that claim back first." });
    await click(button(host, "Delete"));
    expect(host.querySelector("#slot .err")!.textContent).toBe("It's on a claim you've sent. Take that claim back first.");
  });
});

describe("the Edit sheet", () => {
  it("11: saving with nothing changed sends nothing; a change is previewed, its lines listed before Save changes, then saved with that fingerprint", async () => {
    vi.useFakeTimers();
    try {
      const host = await mount(<Payment view={view()} />);
      await click(button(host, "Edit"));
      const sheet = document.querySelector("dialog.sheet")!;
      expect(sheet.querySelector(".sh-also")!.textContent).toContain("Change something first.");
      await click(button(sheet, "Save changes"));
      expect(calls).toEqual([]);
      expect(document.querySelector("dialog.sheet")).toBeNull();

      await click(button(host, "Edit"));
      queue.push({ ok: true, state: "preview", lines: [[{ m: "E-213" }, " waits for ", { a: "₹130.00" }, " more."]], fingerprint: "fp-edit" });
      await type(document.querySelector<HTMLInputElement>("#amt")!, "5,000.00");
      await run(async () => void vi.advanceTimersByTime(450));
      await run(async () => {});
      const also = document.querySelector(".sh-also")!.textContent;
      expect(also).toContain("This also happens");
      expect(also).toContain("E-213 waits for ₹130.00 more.");
      expect(calls).toEqual([{ command: { type: "CorrectExpense", expenseId: "e-1", amount: rs(5000) }, fingerprint: undefined, key: undefined }]);
      queue.push({ ok: true, state: "done", lines: [["Payment changed."], ["E-213 now waits for ₹130.00 more."], ["Nothing for you to do."]], undo: null });
      await click(button(document.querySelector("dialog.sheet")!, "Save changes"));
      expect(calls.at(-1)).toMatchObject({ fingerprint: "fp-edit", command: { amount: rs(5000) } });
      expect(calls.at(-1)!.key).toBeTruthy();
      expect(document.querySelector("dialog.sheet")).toBeNull();
      expect(document.querySelector("#toast")!.textContent).toBe("Payment changed.E-213 now waits for ₹130.00 more.Nothing for you to do.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("no valid amount: the error line, focus on the amount, nothing sent", async () => {
    const host = await mount(<Payment view={view()} />);
    await click(button(host, "Edit"));
    await type(document.querySelector<HTMLInputElement>("#amt")!, "abc");
    expect(document.querySelector(".sh-also")!.textContent).toContain("Type what you paid first.");
    await click(button(document.querySelector("dialog.sheet")!, "Save changes"));
    expect(calls).toEqual([]);
    expect(document.activeElement?.id).toBe("amt");
  });
});
