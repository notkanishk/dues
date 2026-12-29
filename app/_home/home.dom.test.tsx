// @vitest-environment happy-dom
// Home in a real DOM (happy-dom), driven as a person would: spec tests 4, 7 and 10, and the sheet's amount line.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActResult } from "./act";
import { Home, PaymentSheet } from "./home";
import { homeView, type Item, type NoticeRead, type Raw } from "./view";
import * as W from "./words";
import { footLinks } from "@/test/foot";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
type Call = { command: Record<string, unknown>; fingerprint?: string; key?: string };
const calls: Call[] = [];
let answer: ActResult = { ok: false };
/** Answers given in turn before `answer`; an Error is a failed network call. */
const queue: (ActResult | Error)[] = [];
const pushed: string[] = [];
const prepared: { fundId: string; key: string }[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: (to: string) => pushed.push(to) }) }));
vi.mock("@/app/claims/[id]/actions", () => ({
  prepare: async (fundId: string, key: string) => (prepared.push({ fundId, key }), prepared.length === 1 ? { ok: false } : { ok: true, claimId: "c-7", said: "2 bills went on your next claim from Makerspace." }),
}));
const targets = { waiting: [{ id: "e-9", ref: "E-9", amount: { paise: 210_000, currency: "INR" }, payee: "Duckburg Components", whatFor: "Wire", paidOn: "2026-11-20" }], open: [] };
vi.mock("@/app/payments/[ref]/actions", () => ({ moveTargets: async () => targets }));
/** The What for? step's fresh read of the next payment (actions.whatForPay), by id; absent: as listed. */
const fresh = new Map<string, unknown>();
vi.mock("./actions", () => ({
  whatForPay: async (id: string) => fresh.get(id) ?? null,
  act: async (command: Record<string, unknown>, fingerprint?: string, key?: string) => {
    calls.push({ command, fingerprint, key });
    const a = queue.shift() ?? answer;
    if (a instanceof Error) throw a;
    return a;
  },
}));
const preview = (lines: W.Line[] = [], fingerprint = "fp-1") => ({ ok: true, state: "preview", lines, fingerprint }) as const;
const done = (lines: W.Line[] = []) => ({ ok: true, state: "done", lines, undo: null }) as const;

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
const fund = { id: "f-1", name: "Makerspace", chip: "Makerspace · Advance", whatForHint: "" };
const raw = (items: Item[] = [], notices: NoticeRead[] = [], prompt: Partial<Raw["prompt"]> = {}): Raw => ({
  name: "Kim Possible",
  today: "2026-12-22",
  items,
  notices,
  home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: [] },
  advances: [],
  prompt: { funds: [fund], purposes: [], preselectedFundId: "f-1", preselectedPurposeId: null, preselectedPaymentMethodId: null, paymentMethods: [], ...prompt } as unknown as Raw["prompt"],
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
  queue.length = 0;
  answer = { ok: false };
});
const waitingOn = { claimantId: "c-1", reference: "B-9", rule: "link_as_payback", title: "Link as payback?", billId: "b-9", heldBy: "Dexter", next: "waiting" } as unknown as Item;

describe("the status line", () => {
  it("5: counts only rows the person can act on; with only waiting rows it reads Nothing needs you, the rows below it", async () => {
    const some = await mount(<Home view={homeView(raw([payback, waitingOn]))} />);
    expect(some.querySelector("h1")!.textContent).toBe("1 thing needs you");
    const only = await mount(<Home view={homeView(raw([waitingOn]))} />);
    expect(only.querySelector("h1")!.textContent).toBe("Nothing needs you");
    expect(only.querySelector("#needs")!.textContent).toContain("Waiting for Dexter's answer.");
  });
});

describe("Home's foot (finished spec, test 14)", () => {
  it("links to Finished for everyone, with its fine line", async () => {
    const host = await mount(<Home view={homeView(raw([]))} />);
    expect(footLinks(host)).toEqual([["Finished", "/finished", "Payments and claims that are done"]]);
  });
  it("links to Everyone only for an admin, after Finished; the rows are the same either way (everyone spec, test 5)", async () => {
    const admin = await mount(<Home view={homeView(raw([payback]))} everyone />);
    expect(footLinks(admin)).toEqual([
      ["Finished", "/finished", "Payments and claims that are done"],
      ["Everyone", "/everyone", "Other people's payments and claims"],
    ]);
    const person = await mount(<Home view={homeView(raw([payback]))} />);
    expect(person.querySelector("#needs")!.innerHTML).toBe(admin.querySelector("#needs")!.innerHTML);
    expect(person.querySelector('a[href="/everyone"]')).toBeNull();
  });
});

describe("rows that open a payment's page", () => {
  it("a Waiting row's title links to the payment, stretched over the row; a Needs-you row's too, with its chevron", async () => {
    const e = { id: "e-7", reference: "E-7", amount: { paise: 640000, currency: "INR" }, payee: "Sample Electronics", vendor: null, whatFor: "Soldering stations", fundId: "f-1", paidOn: "2026-12-06", bills: [] } as never;
    const mismatch = { claimantId: "c-1", rule: "mismatch", title: "Mismatch", expenseId: "e-7", amount: { paise: 10000, currency: "INR" } } as unknown as Item;
    const host = await mount(<Home view={homeView({ ...raw([mismatch]), expenses: new Map([["e-7", e]]), home: { waitingForInvoice: [{ expenseId: "e-7", amount: { paise: 640000, currency: "INR" } }], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never })} />);
    expect(host.querySelector(".wr h3 a")?.getAttribute("href")).toBe("/payments/E-7");
    expect(host.querySelector(".nr.go h3 a")?.getAttribute("href")).toBe("/payments/E-7");
  });
});

describe("Done for you", () => {
  it("7: OK to all shows over three messages, not at three", async () => {
    expect(button(await mount(<Home view={homeView(raw([], [1, 2, 3].map(notice)))} />), W.OK_ALL)).toBeUndefined();
    expect(button(await mount(<Home view={homeView(raw([], [1, 2, 3, 4].map(notice)))} />), W.OK_ALL)).toBeDefined();
  });
});

describe("Move on a bill Dues added", () => {
  const added = { notice: "invoice_added", title: "Invoice added", expenseId: "e-1", billId: "b-1", amount: rs(2100), vendor: "Sample Tools", whatFor: "Solder", stillExpected: rs(2770), changed: [], onUndo: [], reference: "B-40" } as unknown as NoticeRead;
  const withPayment = () => ({ ...raw([], [added]), expenses: new Map([["e-1", { id: "e-1", reference: "E-1", bills: [], fundId: "f-1" }]]) }) as unknown as Raw;
  it("picks another open payment, previews the MoveAttach, and Go ahead lands its result, with no Undo", async () => {
    const host = await mount(<Home view={homeView(withPayment())} />);
    const move = button(host, W.DONE.MOVE)!;
    expect(move.className).toBe("tbtn");
    await click(move);
    await run(async () => {}); // the picker's list arrives
    expect(host.textContent).toContain("Which payment is it for?");
    expect(document.activeElement?.textContent).toContain("E-9");
    answer = preview([["The ₹2,100.00 bill moves from E-1 to E-9."]]);
    await click(document.activeElement as HTMLElement);
    expect(calls[0]!.command).toEqual({ type: "MoveAttach", billId: "b-1", toExpenseId: "e-9" });
    expect(host.textContent).not.toContain("Which payment is it for?");
    expect(document.activeElement?.textContent).toBe(W.GO_AHEAD);
    answer = { ok: true, state: "done", lines: [["The ₹2,100.00 bill moved from E-1 to E-9."], ["To move it back, open ", { m: "E-9" }, " and use Move to another payment."]], undo: null };
    await click(button(host, W.GO_AHEAD)!);
    expect(calls[1]).toMatchObject({ command: { type: "MoveAttach" }, fingerprint: "fp-1" });
    expect(host.textContent).toContain("The ₹2,100.00 bill moved from E-1 to E-9.");
    expect(host.textContent).toContain("To move it back, open E-9 and use Move to another payment.");
    expect(button(host, W.UNDO)).toBeUndefined(); // Move has no Undo (round 2)
  });
  // Owner, 29 Dec evening: Home's Move asks as a Check's answer does, in its This also happens.
  it("asks Is … always …? in place of Go ahead; each choice sends MoveAttach with always and its own fingerprint", async () => {
    for (const [label, always, fingerprint] of [[W.ALWAYS.always, true, "fp-always"], [W.ALWAYS.once, false, "fp-once"]] as const) {
      calls.length = 0;
      const host = await mount(<Home view={homeView(withPayment())} />);
      await click(button(host, W.DONE.MOVE)!);
      await run(async () => {});
      answer = { ...preview([["The ₹2,100.00 bill moves from E-1 to E-9."]]), ask: { question: "Is Duckburg Components always Sample Tools?", always: "fp-always", once: "fp-once" } };
      await click(document.activeElement as HTMLElement);
      expect(host.querySelector(".also")!.textContent).toContain("Is Duckburg Components always Sample Tools?");
      expect(button(host, W.GO_AHEAD)).toBeUndefined();
      answer = { ok: true, state: "done", lines: [["The ₹2,100.00 bill moved from E-1 to E-9."]], undo: null };
      await click(button(host, label)!);
      expect(calls[1]).toMatchObject({ command: { type: "MoveAttach", billId: "b-1", toExpenseId: "e-9", always }, fingerprint, key: calls[0]!.key });
      expect(host.textContent).toContain("The ₹2,100.00 bill moved from E-1 to E-9.");
    }
  });
  it("Esc closes the picker and gives focus back to Move", async () => {
    const host = await mount(<Home view={homeView(withPayment())} />);
    await click(button(host, W.DONE.MOVE)!);
    await run(async () => {});
    await run(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.textContent).not.toContain("Which payment is it for?");
    expect(document.activeElement).toBe(button(host, W.DONE.MOVE));
  });
});

describe("a two-way answer", () => {
  it("4: the pressed answer keeps its place and stays pressed while This also happens shows", async () => {
    answer = preview([["E-49 is closed: Mickey paid you back."]]);
    const host = await mount(<Home view={homeView(raw([payback]))} />);
    const yes = button(host, "Yes")!;
    await click(yes);
    expect(button(host, "Yes")).toBe(yes); // the same element: nothing re-rendered it away
    expect(yes.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain(W.ALSO);
    expect(document.activeElement?.textContent).toBe(W.GO_AHEAD);
  });
});

// Q1, Q3 (29 Dec): a Check's answer whose payee is not the bill's shop asks in its confirm step; no new screen or row.
describe("Is … always …? on a Check's answer", () => {
  const check = { claimantId: "c-1", rule: "check_match", title: "Check match", expenseId: "e-1", billId: "b-1", reference: "B-12", couldAlsoBe: [] } as unknown as Item;
  const withPayment = () => ({ ...raw([check]), expenses: new Map([["e-1", { id: "e-1", reference: "E-11", bills: [], fundId: "f-1" }]]) }) as unknown as Raw;
  const ask = { question: "Is GatewayPay Merchant 78 always Sample Tools?", always: "fp-always", once: "fp-once" };
  const asked = async () => {
    answer = { ...preview([]), ask };
    const host = await mount(<Home view={homeView(withPayment())} />);
    await click(button(host, "Yes, E-11")!);
    return host;
  };
  it("shows the question with Always and Only this time in place of Go ahead, neither pre-chosen, Cancel kept", async () => {
    const host = await asked();
    expect(host.querySelector(".also")!.textContent).toContain(ask.question);
    expect(button(host, W.GO_AHEAD)).toBeUndefined();
    const [always, once] = [button(host, W.ALWAYS.always)!, button(host, W.ALWAYS.once)!];
    expect(always.className).toBe(once.className);
    expect(always.getAttribute("aria-pressed")).toBeNull();
    expect(button(host, W.CANCEL)).toBeDefined();
    expect(document.activeElement).not.toBe(always);
    expect(document.activeElement).not.toBe(once);
  });
  it("Always sends the answer with always true and its own fingerprint, and lands the result", async () => {
    const host = await asked();
    answer = done([["From now on, Dues knows GatewayPay Merchant 78 is Sample Tools."]]);
    await click(button(host, W.ALWAYS.always)!);
    expect(calls[1]).toMatchObject({ command: { type: "ConfirmMatch", billId: "b-1", always: true }, fingerprint: "fp-always", key: calls[0]!.key });
    expect(host.textContent).toContain("From now on, Dues knows GatewayPay Merchant 78 is Sample Tools.");
  });
  it("Only this time sends always false with its own fingerprint", async () => {
    const host = await asked();
    answer = done([["B-12 stays on E-11."]]);
    await click(button(host, W.ALWAYS.once)!);
    expect(calls[1]).toMatchObject({ command: { type: "ConfirmMatch", billId: "b-1", always: false }, fingerprint: "fp-once" });
  });
});

describe("Withdraw (28 Dec)", () => {
  it("a quiet text button on the payer's waiting row; it shows This also happens, and Go ahead runs it with that fingerprint", async () => {
    const mine = { ...waitingOn, offered: true } as unknown as Item;
    answer = preview([["Dexter won't be asked whether you paid them back."]]);
    const host = await mount(<Home view={homeView(raw([mine]))} />);
    const w = button(host, "Withdraw")!;
    expect(w.className).toBe("tbtn");
    await click(w);
    expect(calls[0]!.command).toEqual({ type: "WithdrawPaybackOffer", billId: "b-9" });
    expect(host.textContent).toContain("Dexter won't be asked whether you paid them back.");
    answer = { ok: true, state: "done", lines: [["You withdrew your question to Dexter."], ["Nothing for you to do."]], undo: { type: "OfferPaybackLink", billId: "b-9" } };
    await click(button(host, W.GO_AHEAD)!);
    expect(calls[1]!.fingerprint).toBe("fp-1");
    expect(button(host, W.UNDO)).toBeDefined();
  });

  // Layout stubbed: the row 200 tall with its preview block, whose top margin starts at 110 (the row's actions end there).
  const laidOut = async (hover: boolean) => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: hover && q === "(hover: hover)", addEventListener() {}, removeEventListener() {} }));
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const at = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
      return this.classList.contains("also") ? at(120, 200) : this.classList.contains("acts") ? at(70, 110) : at(0, 200);
    });
    answer = preview([["Dexter won't be asked whether you paid them back."]]);
    const host = await mount(<Home view={homeView(raw([{ ...waitingOn, offered: true } as unknown as Item]))} />);
    await click(button(host, "Withdraw")!);
    answer = { ok: true, state: "done", lines: [["You withdrew your question to Dexter."]], undo: null };
    await click(button(host, W.GO_AHEAD)!);
    rect.mockRestore();
    vi.unstubAllGlobals();
    return host.querySelector<HTMLElement>(".nr.res")!.style.minHeight;
  };
  it("r2: with a pointer, the result holds the row's own height, not its preview block's (no empty space under Undo)", async () => {
    expect(await laidOut(true)).toBe("110px");
  });
  it("r2: on touch, the result holds the whole height it replaced (it closes on the next tap; nothing jumps)", async () => {
    expect(await laidOut(false)).toBe("200px");
  });
  it("on touch, a result's Undo stays until the next tap outside it, never on a timer (as Everyone, polish Q3)", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
    answer = preview([["Dexter won't be asked whether you paid them back."]]);
    const host = await mount(<Home view={homeView(raw([{ ...waitingOn, offered: true } as unknown as Item]))} />);
    await click(button(host, "Withdraw")!);
    answer = { ok: true, state: "done", lines: [["You withdrew your question to Dexter."]], undo: { type: "OfferPaybackLink", billId: "b-9" } };
    await click(button(host, W.GO_AHEAD)!);
    vi.useFakeTimers();
    try {
      await run(async () => void vi.advanceTimersByTime(5000));
      expect(button(host, W.UNDO)).toBeDefined(); // still there to press
      await run(async () => void host.querySelector<HTMLElement>(".nr.res")!.click()); // a tap on the result itself keeps it
      await run(async () => void vi.advanceTimersByTime(500));
      expect(button(host, W.UNDO)).toBeDefined();
      await run(async () => void document.body.click());
      await run(async () => void vi.advanceTimersByTime(500));
      expect(button(host, W.UNDO)).toBeUndefined();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe("the + Payment sheet", () => {
  const sheet = (onClose: (l?: readonly W.Line[]) => void = () => {}, view = homeView(raw())) => mount(<PaymentSheet mode="pay" s={view.sheet} opener={null} onClose={onClose} />);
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

describe("saving a sheet", () => {
  const type = (input: HTMLInputElement, value: string) =>
    run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const flush = () => run(async () => void (await new Promise((r) => setTimeout(r, 0))));
  const open = async (mode: "pay" | "nobill", view = homeView(raw()), onClose: (l?: readonly W.Line[]) => void = () => {}) => {
    const host = await mount(<PaymentSheet mode={mode} s={view.sheet} opener={null} onClose={onClose} />);
    await type(host.querySelector<HTMLInputElement>("#amt")!, "260");
    return host;
  };
  const press = async (host: HTMLElement) => {
    await click(button(host, W.ADD_PAYMENT)!);
    await flush();
  };

  it("1: a retry after a failed save sends the same key; after a save succeeds, the next draft gets a new one", async () => {
    queue.push(new Error("offline"));
    const host = await open("nobill");
    await press(host);
    expect(host.textContent).toMatch(/Nothing changed/);
    queue.push(preview(), done());
    await press(host);
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.key)).size).toBe(1);
    calls.length = 0;
    queue.push(preview(), done());
    await press(await open("nobill"));
    expect(calls[1].key).toBeTruthy();
    const first = calls[1].key;
    calls.length = 0;
    queue.push(preview(), done());
    await press(await open("nobill"));
    expect(calls[1].key).not.toBe(first);
  });

  it("2: the preview's lines show before anything is saved; Add payment again saves with its fingerprint; the toast lists what was done", async () => {
    let closed: readonly W.Line[] | undefined;
    queue.push(preview([["It goes under O-week."]], "fp-trip"));
    const host = await open("nobill", homeView(raw()), (l) => (closed = l));
    await press(host);
    expect(calls).toHaveLength(1);
    expect(calls[0].fingerprint).toBeUndefined();
    expect(host.querySelector(".sh-also")!.textContent).toContain("It goes under O-week.");
    queue.push(done([["It went under O-week."]]));
    await press(host);
    expect(calls[1].fingerprint).toBe("fp-trip");
    expect(closed!.map(W.plain)).toEqual(["Payment added.", "It went under O-week.", "Nothing for you to do."]);
  });

  it("A4: a replayed save closes with what was saved, and the change that was not instead of Nothing for you to do", async () => {
    let closed: readonly W.Line[] | undefined;
    const saved = { ok: true, state: "done", lines: [], undo: null, replay: { saved: W.replaySaved(rs(260), "Auto"), notSaved: W.notSaved(["what you paid"]) } } as const;
    queue.push(saved);
    await press(await open("nobill", homeView(raw()), (l) => (closed = l)));
    expect(closed!.map(W.plain)).toEqual(["Payment added: ₹260.00 to Auto.", "Your later change to what you paid was not saved."]);
    queue.push({ ...saved, replay: { ...saved.replay, notSaved: null } });
    await press(await open("nobill", homeView(raw()), (l) => (closed = l)));
    expect(closed!.map(W.plain)).toEqual(["Payment added: ₹260.00 to Auto.", "Nothing for you to do."]);
  });

  it("2: with nothing beyond the payment, one press saves; no line the engine did not give", async () => {
    let closed: readonly W.Line[] | undefined;
    queue.push(preview([], "fp-0"), done());
    const host = await open("pay", homeView(raw()), (l) => (closed = l));
    expect(host.querySelector(".sh-also")!.textContent).toBe("");
    await press(host);
    expect(calls.map((c) => c.fingerprint)).toEqual([undefined, "fp-0"]);
    expect(closed!.map(W.plain)).toEqual(["Payment added.", "Add its bill when you have it."]);
  });

  it("H1: the kind of payment is asked; Shop is picked first, and picking Online order sends online", async () => {
    queue.push(preview([], "fp-0"), done());
    await press(await open("pay"));
    expect(calls[0].command).toMatchObject({ kind: "shop" });
    calls.length = 0;
    queue.push(preview([], "fp-0"), done());
    const host = await open("nobill");
    const group = [...host.querySelectorAll('[role="radiogroup"]')].find((g) => document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent === W.FIELD.kind)!;
    expect([...group.querySelectorAll("label")].map((l) => l.textContent)).toEqual(["Shop", "Online order", "Service", "Paying someone back"]);
    await click([...group.querySelectorAll("label")].find((l) => l.textContent === "Online order")!.querySelector("input")!);
    await press(host);
    expect(calls[0].command).toMatchObject({ kind: "online" });
  });

  it("2.8a: + Payment with no bill has Ordered by (Me first, then Someone else), sends the name picked, and hides it for Paying someone back", async () => {
    const groupOf = (host: HTMLElement, label: string) => [...host.querySelectorAll('[role="radiogroup"]')].find((g) => document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent === label);
    const pick = (host: HTMLElement, label: string, chip: string) => click([...groupOf(host, label)!.querySelectorAll("label")].find((l) => l.textContent === chip)!.querySelector("input")!);
    expect(groupOf(await open("pay"), W.ORDERED.label)).toBeUndefined(); // + Payment asks it in its What for? step
    const host = await open("nobill");
    expect([...groupOf(host, W.ORDERED.label)!.querySelectorAll("label")].map((l) => l.textContent)).toEqual(["Me", "Someone else"]); // none picked yet
    expect(groupOf(host, W.ORDERED.label)!.querySelector<HTMLInputElement>("input:checked")!.parentElement!.textContent).toBe("Me");
    queue.push(preview([], "fp-0"), done());
    await press(host);
    expect(calls[0].command).not.toHaveProperty("orderedBy"); // Me
    calls.length = 0;
    const other = await open("nobill");
    await pick(other, W.ORDERED.label, "Someone else");
    await type(other.querySelector<HTMLInputElement>("#nb-name")!, "Courage");
    queue.push(preview([["Courage joins the names everyone can pick."]], "fp-1"), done());
    await press(other);
    expect(calls[0].command).toMatchObject({ type: "LogNoBillEntry", orderedBy: "Courage" });
    await pick(other, W.FIELD.kind, "Paying someone back");
    expect(groupOf(other, W.ORDERED.label)).toBeUndefined();
    queue.push(preview([], "fp-2"), done());
    await press(other); // saved: the next test's sheet starts afresh
  });

  it("SPEC-people §1: Paying someone back logs a Payback, bought at a shop", async () => {
    queue.push(preview([], "fp-0"), done());
    const host = await open("pay");
    const group = [...host.querySelectorAll('[role="radiogroup"]')].find((g) => document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent === W.FIELD.kind)!;
    await click([...group.querySelectorAll("label")].find((l) => l.textContent === "Paying someone back")!.querySelector("input")!);
    await press(host);
    expect(calls[0].command).toMatchObject({ type: "LogExpense", kind: "shop", payback: true });
  });

  it("8: sends the person's payment method, and the preselected purpose only when it belongs to the chosen fund", async () => {
    const trip = { purposes: [{ id: "p-1", name: "O-week", fundId: "f-1" }], preselectedPurposeId: "p-1", preselectedPaymentMethodId: "m-1" } as Partial<Raw["prompt"]>;
    queue.push(preview([], "fp-0"), done());
    await press(await open("nobill", homeView(raw([], [], trip))));
    expect(calls[0].command).toMatchObject({ fundId: "f-1", purposeId: "p-1", paymentMethodId: "m-1" });
    calls.length = 0;
    const elsewhere = { ...trip, purposes: [{ id: "p-1", name: "O-week", fundId: "f-2" }] } as Partial<Raw["prompt"]>;
    queue.push(preview([], "fp-0"), done());
    await press(await open("nobill", homeView(raw([], [], elsewhere))));
    expect(calls[0].command).toMatchObject({ purposeId: null, paymentMethodId: "m-1" });
  });
});

describe("Paid with on the sheet (settings spec 28 Dec, section 8)", () => {
  it("offers the person's own methods after Claim from, Cash chosen first, and sends the one chosen; none, no choice", async () => {
    const methods = { paymentMethods: [{ id: "m-1", label: "Cash" }, { id: "m-2", label: "HDFC card" }], preselectedPaymentMethodId: "m-1" } as Partial<Raw["prompt"]>;
    const host = await mount(<PaymentSheet mode="pay" s={homeView(raw([], [], methods)).sheet} opener={null} onClose={() => {}} />);
    const labels = [...host.querySelectorAll(".lbl")].map((l) => l.textContent);
    expect(labels.slice(-2)).toEqual([W.FIELD.fund, W.FIELD.paidWith]);
    const card = host.querySelector<HTMLInputElement>('input[name="method"][value="m-2"]')!;
    expect(host.querySelector<HTMLInputElement>('input[name="method"]:checked')?.value).toBe("m-1");
    await run(async () => void card.click());
    await run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(host.querySelector("#amt"), "260");
      host.querySelector("#amt")!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    queue.push(preview([], "fp-0"), done());
    await click(button(host, W.ADD_PAYMENT)!);
    await run(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(calls[0]!.command).toMatchObject({ paymentMethodId: "m-2" });
    const none = await mount(<PaymentSheet mode="pay" s={homeView(raw()).sheet} opener={null} onClose={() => {}} />);
    expect(none.querySelector('input[name="method"]')).toBeNull();
  });
});

describe("Paid with in a kept draft (brief r2 item 7)", () => {
  it("a draft whose method was stopped since starts from the one new payments start with", async () => {
    const both = { paymentMethods: [{ id: "m-1", label: "Cash" }, { id: "m-2", label: "HDFC card" }], preselectedPaymentMethodId: "m-1" } as Partial<Raw["prompt"]>;
    const host = await mount(<PaymentSheet mode="nobill" s={homeView(raw([], [], both)).sheet} opener={null} onClose={() => {}} />);
    await run(async () => void host.querySelector<HTMLInputElement>('input[name="method"][value="m-2"]')!.click());
    // HDFC card stopped in Settings; the sheet opens again with the draft kept
    const cashOnly = { paymentMethods: [{ id: "m-1", label: "Cash" }], preselectedPaymentMethodId: "m-1" } as Partial<Raw["prompt"]>;
    const again = await mount(<PaymentSheet mode="nobill" s={homeView(raw([], [], cashOnly)).sheet} opener={null} onClose={() => {}} />);
    expect(again.querySelector<HTMLInputElement>('input[name="method"]:checked')?.value).toBe("m-1");
  });
});

describe("the What for? sheet", () => {
  const typeIn = (input: HTMLInputElement, value: string) =>
    run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const group = (label: string) => [...document.querySelectorAll('[role="radiogroup"]')].find((g) => document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent === label);
  const chips = (label: string) => [...(group(label)?.querySelectorAll("label") ?? [])].map((l) => l.textContent);
  const choose = (label: string, chip: string) => click([...group(label)!.querySelectorAll("label")].find((l) => l.textContent === chip)!.querySelector("input")!);
  const saveIt = () => run(async () => void (button(document.body, W.WHAT_FOR.save)!.click(), await new Promise((r) => setTimeout(r, 0))));
  /** One payment to Daisy, a person payee (askKind), in the step; the team list and a Fund with a trip. */
  const step = async (more: Record<string, unknown> = {}, people = { persons: [{ name: "Blossom" }, { name: "Daisy" }, { name: "Dexter" }], picked: ["Dexter"] }) => {
    const e = { id: "e-1", reference: "E-213", amount: rs(900), payee: "Daisy", vendor: null, whatFor: null, fundId: "f-1", purposeId: null, paidOn: "2026-12-20", bills: [], askKind: true, payback: false, orderer: null, ...more };
    const trip = { id: "f-2", name: "Robotics", chip: "Robotics", whatForHint: "e.g. Motor driver" };
    const view = homeView({
      ...raw([{ claimantId: "c-1", reference: "E-213", rule: "needs_description", title: "Needs description", expenseIds: ["e-1"] } as unknown as Item], [], { funds: [fund, trip], purposes: [{ id: "p-1", name: "Expo", fundId: "f-2" }] } as never),
      expenses: new Map([["e-1", e]]) as unknown as Raw["expenses"],
      people,
    });
    const host = await mount(<Home view={view} />);
    await click(button(host, "What for?")!);
  };

  it("SPEC-people §2: Kind only when asked, none chosen; Ordered by Me first, the ones picked last, Someone else; Claim from", async () => {
    await step();
    expect(chips(W.FIELD.kind)).toEqual(["Shop", "Online order", "Service", "Paying someone back"]);
    expect(group(W.FIELD.kind)!.querySelector("input:checked")).toBeNull();
    expect(chips(W.ORDERED.label)).toEqual(["Me", "Dexter", "Someone else"]);
    expect(group(W.ORDERED.label)!.querySelector<HTMLInputElement>("input:checked")!.parentElement!.textContent).toBe("Me");
    expect(chips(W.FIELD.fund)).toEqual(["Makerspace · Advance", "Robotics"]);
    expect(group(W.ORDERED.trip)).toBeUndefined(); // Makerspace has no trip or event
    expect(document.querySelector<HTMLInputElement>("#wf-in")!.placeholder).toBe(W.WHAT_FOR.placeholder);
    await choose(W.FIELD.fund, "Robotics");
    expect(document.querySelector<HTMLInputElement>("#wf-in")!.placeholder).toBe("e.g. Motor driver"); // the Fund's hint
    expect(chips(W.ORDERED.trip)).toEqual(["Expo", "None"]);
    await choose(W.ORDERED.trip, "Expo");
    await choose(W.FIELD.kind, "Service");
    await typeIn(document.querySelector<HTMLInputElement>("#wf-in")!, "Laser cutting");
    queue.push(preview([["From now on, Dues treats payments to Daisy as a service."]]), done());
    await saveIt();
    expect(document.querySelector(".sh-also")!.textContent).toContain("From now on, Dues treats payments to Daisy as a service.");
    await saveIt();
    expect(calls.map((c) => c.command)).toEqual([
      { type: "CorrectExpense", expenseId: "e-1", whatFor: "Laser cutting", kind: "service", fundId: "f-2", purposeId: "p-1" },
      { type: "CorrectExpense", expenseId: "e-1", whatFor: "Laser cutting", kind: "service", fundId: "f-2", purposeId: "p-1" },
    ]);
    expect(calls[1].fingerprint).toBe("fp-1");
  });

  it("Someone else opens a Name field on its own line, every name in its list A to Z; the name typed is sent", async () => {
    await step({ askKind: false });
    expect(group(W.FIELD.kind)).toBeUndefined(); // a shop, or answered: never asked
    expect(document.querySelector("#wf-name")).toBeNull();
    await choose(W.ORDERED.label, "Someone else");
    const name = document.querySelector<HTMLInputElement>("#wf-name")!;
    expect([...document.querySelectorAll("#wf-names option")].map((o) => o.getAttribute("value"))).toEqual(["Blossom", "Daisy", "Dexter"]);
    await typeIn(name, "Courage");
    await typeIn(document.querySelector<HTMLInputElement>("#wf-in")!, "Stepper motors");
    queue.push(preview([["Courage joins the names everyone can pick."]]), done());
    await saveIt();
    expect(calls[0].command).toEqual({ type: "CorrectExpense", expenseId: "e-1", whatFor: "Stepper motors", orderedBy: "Courage" });
  });

  it("a Payback has no Ordered by: its Orderer is its payee, and choosing Paying someone back hides it", async () => {
    await step({ askKind: false, payback: true, orderer: "Daisy" });
    expect(group(W.ORDERED.label)).toBeUndefined();
    document.querySelector<HTMLDialogElement>("dialog")?.close();
    await step();
    await choose(W.FIELD.kind, "Paying someone back");
    expect(group(W.ORDERED.label)).toBeUndefined();
  });

  it("fix round 1, 5: after each answer the next payment is read fresh, so its Kind is not asked twice and a Payback has no Ordered by", async () => {
    const e = (id: string, ref: string) => [id, { id, reference: ref, amount: rs(900), payee: "Daisy", vendor: null, whatFor: null, fundId: "f-1", purposeId: null, paidOn: "2026-12-20", bills: [], askKind: true, payback: false, orderer: null }] as const;
    const view = homeView({ ...raw([{ claimantId: "c-1", reference: "E-1", rule: "needs_description", title: "Needs description", expenseIds: ["e-1", "e-2"] } as unknown as Item]), expenses: new Map([e("e-1", "E-1"), e("e-2", "E-2")]) as unknown as Raw["expenses"] });
    const host = await mount(<Home view={view} />);
    await click(button(host, "What for?")!);
    await choose(W.FIELD.kind, "Paying someone back");
    await typeIn(document.querySelector<HTMLInputElement>("#wf-in")!, "Filament");
    // the first answer made E-2 a Payback too, ordered by Daisy
    fresh.set("e-2", { expenseId: "e-2", reference: "E-2", amount: rs(900), payee: "Daisy", paidOn: "2026-12-20", askKind: false, payback: true, orderer: "Daisy", fundId: "f-1", purposeId: null });
    queue.push(preview(), done());
    await saveIt();
    expect(document.querySelector("dialog .fine")!.textContent).toBe(W.WHAT_FOR.of(2, 2));
    expect(group(W.FIELD.kind)).toBeUndefined();
    expect(group(W.ORDERED.label)).toBeUndefined();
    await typeIn(document.querySelector<HTMLInputElement>("#wf-in")!, "Filament");
    queue.push(preview(), done());
    await saveIt();
    expect(calls.slice(2).map((c) => c.command)).toEqual([{ type: "CorrectExpense", expenseId: "e-2", whatFor: "Filament" }, { type: "CorrectExpense", expenseId: "e-2", whatFor: "Filament" }]);
    fresh.clear();
  });

  it("1: a retry sends the same key for the same payment; the next payment gets its own", async () => {
    const e = (id: string, ref: string) => [id, { id, reference: ref, amount: rs(260), payee: "Auto", vendor: null, whatFor: null, fundId: "f-1", paidOn: "2026-12-20", bills: [] }] as const;
    const view = homeView({ ...raw([{ claimantId: "c-1", reference: "E-1", rule: "needs_description", title: "Needs description", expenseIds: ["e-1", "e-2"] } as unknown as Item]), expenses: new Map([e("e-1", "E-1"), e("e-2", "E-2")]) as unknown as Raw["expenses"] });
    const host = await mount(<Home view={view} />);
    await click(button(host, "What for?")!);
    const input = document.querySelector<HTMLInputElement>("#wf-in")!;
    await run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Auto to Sample Tools");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = () => run(async () => void (button(document.body, W.WHAT_FOR.save)!.click(), await new Promise((r) => setTimeout(r, 0))));
    queue.push(new Error("offline"));
    await save();
    queue.push(preview(), done());
    await save();
    expect(calls.map((c) => c.command.expenseId)).toEqual(["e-1", "e-1", "e-1"]);
    expect(new Set(calls.map((c) => c.key)).size).toBe(1);
    const first = calls[0].key;
    const input2 = document.querySelector<HTMLInputElement>("#wf-in")!;
    await run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input2, "Solder");
      input2.dispatchEvent(new Event("input", { bubbles: true }));
    });
    queue.push(preview(), done());
    await save();
    expect(calls.slice(3).map((c) => c.command.expenseId)).toEqual(["e-2", "e-2"]);
    expect(calls[3].key).not.toBe(first);
  });
});

describe("Prepare claim (claim spec, Home rows)", () => {
  const p = (paise: number) => ({ paise, currency: "INR" as const });
  const file = (more: Record<string, unknown>) => ({ fundId: "f-1", bills: [{ billId: "b-1", expenseId: "e-1", block: null, amount: p(10_000), estimated: false, toCheck: false }], billIds: ["b-1"], total: p(10_000), notEstimated: p(10_000), estimated: p(0), canFile: true, draft: null, ...more });
  it("makes the claim with one key kept across a failed try, hands its toast to the claim's page and goes there", async () => {
    pushed.length = 0;
    prepared.length = 0;
    const host = await mount(<Home view={homeView({ ...raw(), home: { waitingForInvoice: [], readyToFile: [file({})], filedAwaitingMoney: [], toCheck: [] } as never })} />);
    await click(button(host, "Prepare claim")!);
    expect(host.textContent).toContain(W.FAILED);
    expect(pushed).toEqual([]);
    await click(button(host, "Prepare claim")!);
    expect(prepared.map((x) => x.fundId)).toEqual(["f-1", "f-1"]);
    expect(prepared[1].key).toBe(prepared[0].key);
    expect(pushed).toEqual(["/claims/c-7"]);
    expect(JSON.parse(sessionStorage.getItem("dues:toast")!)).toEqual([["2 bills went on your next claim from Makerspace."]]);
  });
  it("a fund with a claim being prepared opens it as it is: a link, no command", async () => {
    const host = await mount(<Home view={homeView({ ...raw(), home: { waitingForInvoice: [], readyToFile: [file({ draft: { claimId: "c-3", billIds: ["b-2"], toCheck: [], total: p(1_000), notEstimated: p(1_000), estimated: p(0) } })], filedAwaitingMoney: [], toCheck: [] } as never })} />);
    const a = [...host.querySelectorAll("a")].find((x) => x.textContent === "Prepare claim");
    expect(a?.getAttribute("href")).toBe("/claims/c-3");
    expect(button(host, "Prepare claim")).toBeUndefined();
  });
});
