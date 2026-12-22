// @vitest-environment happy-dom
// Home in a real DOM (happy-dom), driven as a person would: spec tests 4, 7 and 10, and the sheet's amount line.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActResult } from "./act";
import { Home, PaymentSheet } from "./home";
import { homeView, type Item, type NoticeRead, type Raw } from "./view";
import * as W from "./words";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: unknown[] = [];
let answer: ActResult = { ok: false };
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./actions", () => ({ act: async (command: unknown) => (calls.push(command), answer) }));

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
const fund = { id: "f-1", name: "Makerspace", chip: "Makerspace · Advance", whatForHint: "" };
const raw = (items: Item[] = [], notices: NoticeRead[] = []): Raw => ({
  name: "Kim Possible",
  today: "2026-12-22",
  items,
  notices,
  home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [] },
  advances: [],
  prompt: { funds: [fund], purposes: [], preselectedFundId: "f-1", preselectedPurposeId: null, preselectedPaymentMethodId: null } as unknown as Raw["prompt"],
  expenses: new Map(),
  claims: new Map(),
});
const payback = { claimantId: "c-1", reference: "B-1", rule: "paid_you_back", title: "Paid you back?", billId: "b-1", paidBackBy: "Mickey", amount: rs(900), vendor: "Sample Tools" } as unknown as Item;
const notice = (i: number) => ({ notice: "picked_other", title: "Picked", billId: `b-${i}`, reference: `B-${i}`, claimedBy: "Mickey" }) as unknown as NoticeRead;

async function mount(node: React.ReactNode) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await run(async () => createRoot(host).render(node));
  return host;
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const click = (el: HTMLElement) => run(async () => void el.click());

beforeEach(() => {
  calls.length = 0;
  answer = { ok: false };
});

describe("Done for you", () => {
  it("7: OK to all shows over three messages, not at three", async () => {
    expect(button(await mount(<Home view={homeView(raw([], [1, 2, 3].map(notice)))} />), W.OK_ALL)).toBeUndefined();
    expect(button(await mount(<Home view={homeView(raw([], [1, 2, 3, 4].map(notice)))} />), W.OK_ALL)).toBeDefined();
  });
});

describe("a two-way answer", () => {
  it("4: the pressed answer keeps its place and stays pressed while This also happens shows", async () => {
    answer = { ok: true, state: "confirm", lines: [["E-49 is closed: Mickey paid you back."]] } as unknown as ActResult;
    const host = await mount(<Home view={homeView(raw([payback]))} />);
    const yes = button(host, "Yes")!;
    await click(yes);
    expect(button(host, "Yes")).toBe(yes); // the same element: nothing re-rendered it away
    expect(yes.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain(W.ALSO);
    expect(document.activeElement?.textContent).toBe(W.GO_AHEAD);
  });
});

describe("the + Payment sheet", () => {
  const sheet = () => mount(<PaymentSheet mode="pay" s={homeView(raw()).sheet} opener={null} onClose={() => {}} />);
  const type = (input: HTMLInputElement, value: string) =>
    run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("10: an empty amount says what to type and puts the caret in the field; nothing is sent", async () => {
    const host = await sheet();
    await click(button(host, W.ADD_PAYMENT)!);
    const amt = host.querySelector<HTMLInputElement>("#amt")!;
    expect(host.querySelector("#amt-m")!.textContent).toBe(W.AMOUNT_ERROR);
    expect(document.activeElement).toBe(amt);
    expect(calls).toEqual([]);
  });

  it("a fixed amount takes the error away, and over ₹10,000 warns without blocking", async () => {
    const host = await sheet();
    await click(button(host, W.ADD_PAYMENT)!);
    const amt = host.querySelector<HTMLInputElement>("#amt")!;
    await type(amt, "12500");
    expect(host.querySelector("#amt-m")!.textContent).not.toContain(W.AMOUNT_ERROR);
    expect(host.querySelector("#amt-m")!.textContent).toContain(W.LIMIT.tag);
    expect(amt.getAttribute("aria-invalid")).toBeNull();
  });
});
