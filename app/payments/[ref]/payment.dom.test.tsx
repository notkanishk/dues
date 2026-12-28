// @vitest-environment happy-dom
// The payment page in a real DOM (happy-dom), driven as a person would: spec tests 2, 4, 5, 7 and 11.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpenseRead } from "@/app/_home/view";
import type { PayResult } from "./act";
import { Payment } from "./payment";
import { NO_OFFERS, type Offers, paymentView, type Raw } from "./view";
import { footLinks } from "@/test/foot";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: { command: Record<string, unknown>; fingerprint?: string; key?: string }[] = [];
const queue: PayResult[] = [];
/** Move to another payment's one read (owner H2): what it returns, and each time it is asked. */
const reads: string[] = [];
/** Add the bill's sends, and what the action answers. */
const adds: { ref: string; file: File }[] = [];
const SENT = { ok: true as const, yours: true, lines: [["Dues sent your bill to Paperless. It shows here once Dues has read it. Nothing for you to do."]] };
let addReply: { ok: true; yours: boolean; lines: string[][] } | { ok: false; said?: string } = SENT;
const pick = (id: string, ref: string, rupees: number, paidOn: string) => ({ id, ref, amount: { paise: rupees * 100, currency: "INR" as const }, payee: "Duckburg Hardware", whatFor: "Hinges", paidOn });
let targets: { waiting: ReturnType<typeof pick>[]; open: ReturnType<typeof pick>[] } | null = { waiting: [pick("e-7", "E-7", 900, "2026-12-20"), pick("e-5", "E-5", 400, "2026-12-10")], open: [pick("e-6", "E-6", 250, "2026-12-15")] };
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("./actions", () => ({
  act: async (_ref: string, command: Record<string, unknown>, fingerprint?: string, key?: string) => {
    calls.push({ command, fingerprint, key });
    return queue.shift() ?? { ok: false };
  },
  addBill: async (ref: string, form: FormData) => {
    adds.push({ ref, file: form.get("file") as File });
    return addReply;
  },
  moveTargets: async (ref: string) => {
    reads.push(ref);
    return targets;
  },
  partSources: async (ref: string) => {
    reads.push(`parts:${ref}`);
    return [{ id: "e-214", ref: "E-214", amount: { paise: 300000, currency: "INR" as const }, paidOn: "2026-12-19" }];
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
/** Its one part, as the read gives it (partsOf): the whole Payment. */
const onePart = (e: ExpenseRead): ExpenseRead => ({ ...e, parts: e.parts ?? [{ id: null, amount: e.amount, paidOn: e.paidOn, paymentMethodId: e.paymentMethodId, fromExpenseId: null, proofs: [], screenshot: null }] });
const expense = (more: Record<string, unknown> = {}) =>
  onePart({ id: "e-1", reference: "E-213", status: "open", closedReason: null, paidBackBy: null, reason: { code: "ready_to_file" }, amount: rs(4870), kind: "online", paidOn: "2026-12-09", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", purposeId: null, paymentMethodId: null, upiRef: null, orderRef: null, notes: null, mergeWith: [], bills: [{ id: "b-1", reference: "B-431", kind: "invoice", amount: rs(4870), billNo: "ACM/3391", billDate: "2026-12-11", status: "ready", fulfilledOn: "2026-12-10", claimable: rs(4870), confirmed: true }], refunds: [], ...more } as unknown as ExpenseRead);
const view = (e = expense(), offers?: Offers, more: Partial<Raw> = {}) =>
  paymentView({
    ...more,
    offers,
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
  reads.length = 0;
  adds.length = 0;
});

describe("payment parts (owner P1, 28 Dec): a payment of one part", () => {
  it("14: its page is identical to before parts (snapshot), its More and Edit sheet open as before", async () => {
    const e = expense({ paymentMethodId: "m-1", upiRef: "612345678901", reason: { code: "mismatch", amount: rs(-100) } });
    const v = paymentView({ ...(view(e) as unknown as object), name: "Kim Possible", today: "2026-12-23", expense: e, home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never, funds: [{ id: "f-1", name: "Makerspace" }] as never, prompt: { funds: [{ id: "f-1", name: "Makerspace", chip: "Makerspace" }] } as never, purposes: [], methods: [{ id: "m-1", label: "HDFC card", archived: false }] as never } as Raw);
    const host = await mount(<Payment view={v} />);
    expect(host.innerHTML).toMatchSnapshot("one-part page");
    await click(button(host, "Edit"));
    expect(document.querySelector("dialog")!.innerHTML).toMatchSnapshot("one-part Edit sheet");
  });
});

describe("payment parts (owner P1, 28 Dec): a payment paid in 2 goes", () => {
  const twoGoes = (offers?: Offers) =>
    paymentView({
      offers,
      name: "Kim Possible",
      today: "2026-12-23",
      expense: expense({ amount: rs(6000), paidOn: "2026-12-15", paymentMethodId: "m-upi", parts: [{ id: null, amount: rs(3000), paidOn: "2026-12-15", paymentMethodId: "m-upi", fromExpenseId: null, proofs: [71], screenshot: 71 }, { id: "p-2", amount: rs(3000), paidOn: "2026-12-19", paymentMethodId: "m-card", fromExpenseId: null, proofs: [], screenshot: null }] }),
      home: { waitingForInvoice: [], readyToFile: [], filedAwaitingMoney: [], toCheck: [] } as never,
      funds: [{ id: "f-1", name: "Makerspace" }] as never,
      prompt: { funds: [{ id: "f-1", name: "Makerspace", chip: "Makerspace" }] } as never,
      purposes: [],
      methods: [{ id: "m-upi", label: "UPI", archived: false }, { id: "m-card", label: "HDFC card", archived: false }] as never,
    } as Raw);
  const parts = (host: Element) => [...host.querySelectorAll(".pgo li")].map((li) => [...li.querySelectorAll(".pgr > span, .ss")].map((x) => x.textContent));

  it("the head says Paid in 2 goes; Details lists each part in columns, with a Screenshot link only where there is one", async () => {
    const host = await mount(<Payment view={twoGoes()} />);
    expect(host.querySelector(".hero .goes")!.textContent).toBe("Paid in 2 goes");
    // r2 15: said once, under the amount; the list itself is labelled for screen readers only
    expect(host.querySelector(".pgo > span")).toBeNull();
    expect(host.querySelector("#details")!.textContent).not.toContain("Paid in 2 goes");
    expect(host.querySelector(".pgo ul")!.getAttribute("aria-label")).toBe("Parts");
    expect(parts(host)).toEqual([["₹3,000.00", "15 Dec", "UPI", "Screenshot"], ["₹3,000.00", "19 Dec", "HDFC card"]]);
    expect(host.querySelector<HTMLAnchorElement>(".pgo .ss")!.getAttribute("href")).toBe("/payments/E-213/screenshot/71");
    expect([...host.querySelectorAll("#details .dr > span:first-child")].map((x) => x.textContent)).not.toContain("Paid on");
  });

  it("tap a part: its sheet sends CorrectPart; the first part's sends CorrectExpense; Esc closes it and focus goes back", async () => {
    const host = await mount(<Payment view={twoGoes()} />);
    const second = host.querySelectorAll<HTMLButtonElement>(".pgo .pgr")[1]!;
    await click(second);
    expect(document.querySelector("dialog h2")!.textContent).toBe("Part paid 19 Dec");
    queue.push({ ok: true, state: "done", lines: [["Payment changed."]], undo: null });
    await type(document.querySelector<HTMLInputElement>("#pt-amt")!, "3,200.00");
    await run(async () => void document.querySelector<HTMLFormElement>("#pt-form")!.requestSubmit());
    expect(calls.at(-1)!.command).toEqual({ type: "CorrectPart", partId: "p-2", amount: rs(3200) });
    expect(document.querySelector("dialog")).toBeNull();
    const first = host.querySelectorAll<HTMLButtonElement>(".pgo .pgr")[0]!;
    await click(first);
    expect(button(document.querySelector("dialog")!, "Remove this part")).toBeUndefined(); // the first part stays (owner Q2)
    queue.push({ ok: true, state: "done", lines: [["Payment changed."]], undo: null });
    await type(document.querySelector<HTMLInputElement>("#pt-amt")!, "2,900.00");
    await run(async () => void document.querySelector<HTMLFormElement>("#pt-form")!.requestSubmit());
    expect(calls.at(-1)!.command).toEqual({ type: "CorrectExpense", expenseId: "e-1", amount: rs(2900) });
    await click(first);
    await run(async () => void document.querySelector("dialog")!.dispatchEvent(new Event("cancel", { cancelable: true })));
    expect(document.querySelector("dialog")).toBeNull();
    expect(document.activeElement).toBe(first);
  });

  it("Remove this part: its preview in the head waits for Go ahead; the result holds Undo", async () => {
    const host = await mount(<Payment view={twoGoes()} />);
    await click(host.querySelectorAll(".pgo .pgr")[1]);
    queue.push({ ok: true, state: "preview", lines: [[{ a: "₹3,000.00" }, " paid 19 Dec comes off this payment."]], fingerprint: "fp" });
    await click(button(document.querySelector("dialog")!, "Remove this part"));
    expect(calls.at(-1)!.command).toEqual({ type: "RemovePart", partId: "p-2" });
    expect(host.querySelector("#slot")!.textContent).toContain("₹3,000.00 paid 19 Dec comes off this payment.");
    expect(document.activeElement?.textContent).toBe("Go ahead");
    queue.push({ ok: true, state: "done", lines: [["₹3,000.00 paid 19 Dec came off this payment."]], undo: { type: "AddPart", expenseId: "e-1", amount: rs(3000), paidOn: "2026-12-19", paymentMethodId: "m-card" } });
    await click(button(host, "Go ahead"));
    expect(calls.at(-1)!.fingerprint).toBe("fp");
    expect(host.querySelector("#stat .hd")!.textContent).toBe("Part removed");
    expect(button(host.querySelector("#stat")!, "Undo")).toBeDefined();
  });

  it("More → Add a part: the payments Dues has come first (read when it opens); a pick sends AddPart from it; a typed part like one is warned about", async () => {
    const host = await mount(<Payment view={twoGoes({ ...NO_OFFERS, addPart: true })} />);
    await click(button(host, "More"));
    await click(button(host.querySelector("#slot")!, "Add a part"));
    await run(async () => {});
    expect(reads).toEqual(["parts:E-213"]);
    const sheet = document.querySelector("dialog")!;
    expect(sheet.querySelector("h2")!.textContent).toBe("Add a part");
    // r2 14: each one a choice, in the look of Paid with's chips; picked, then Add part joins it
    const pick = sheet.querySelector<HTMLInputElement>('.chips input[name="part-from"]')!;
    expect(pick.closest(".chip")!.textContent).toBe("E-214, ₹3,000.00, paid 19 Dec");
    expect(document.activeElement).toBe(pick);
    await type(sheet.querySelector<HTMLInputElement>("#pt-amt")!, "3,000.00");
    await type(sheet.querySelector<HTMLInputElement>("#pt-on")!, "2026-12-19");
    expect(sheet.querySelector(".warn")!.textContent).toBe("E-214 is also ₹3,000.00 paid 19 Dec. If it is this part, pick it above.");
    await click(pick);
    expect(pick.checked).toBe(true);
    expect(sheet.querySelector(".warn")!.textContent).toBe(""); // picked: the nudge has done its job
    // r3 4: picked, the typed fields don't apply, so they are hidden; unpicked, they come back with what was typed
    expect(sheet.querySelector("#pt-amt")).toBeNull();
    expect(sheet.querySelector("#pt-on")).toBeNull();
    expect(sheet.querySelector('input[name="part-method"]')).toBeNull();
    await click(pick);
    expect(pick.checked).toBe(false);
    expect(sheet.querySelector<HTMLInputElement>("#pt-amt")!.value).toBe("3,000.00");
    expect(sheet.querySelector<HTMLInputElement>("#pt-on")!.value).toBe("2026-12-19");
    await click(pick);
    expect(pick.checked).toBe(true);
    // the key path: Space on the picked one unpicks it too
    await run(async () => void pick.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true })));
    expect(pick.checked).toBe(false);
    await click(pick);
    expect(pick.checked).toBe(true);
    expect(calls).toEqual([]); // a pick is a choice, not a send
    queue.push({ ok: true, state: "preview", lines: [["This payment is paid in 3 goes."]], fingerprint: "fp" });
    await run(async () => void document.querySelector<HTMLFormElement>("#ap-form")!.requestSubmit());
    expect(calls.at(-1)!.command).toEqual({ type: "AddPart", expenseId: "e-1", fromExpenseId: "e-214" });
    expect(host.querySelector("#slot")!.textContent).toContain("This payment is paid in 3 goes.");
    queue.push({ ok: true, state: "done", lines: [["₹9,000.00 paid in 3 goes."]], undo: { type: "RemovePart", partId: "p-3" } });
    await click(button(host, "Go ahead"));
    expect(host.querySelector("#stat .hd")!.textContent).toBe("Part added");
    expect(button(host.querySelector("#stat")!, "Undo")).toBeDefined();
  });

  it("a payment that became a part links to the one it is part of, with no controls", async () => {
    const host = await mount(<Payment view={view(expense({ reference: "E-214", status: "deleted", reason: null, partOf: { reference: "E-213" } }))} />);
    expect(host.querySelector("#stat .hd")!.textContent).toBe("Part of E-213");
    expect(host.querySelector<HTMLAnchorElement>("#stat .pacts a")!.getAttribute("href")).toBe("/payments/E-213");
    // r2 12: its bills are E-213's: one quiet line, never a bill to come with a clock
    expect(host.querySelector("#bills .empty")!.textContent).toBe("The bill is on E-213.");
    expect(host.querySelector<HTMLAnchorElement>("#bills .empty a")!.getAttribute("href")).toBe("/payments/E-213");
    expect(host.querySelector("#bills .br")).toBeNull();
    expect(host.querySelector("#bills .cnt")).toBeNull();
    expect(button(host, "More")).toBeUndefined();
    expect(button(host, "Edit")).toBeUndefined();
  });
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

describe("the foot (finished spec Q12)", () => {
  it("a finished payment's foot links to Finished beside Home; an open one's only to Home", async () => {
    for (const e of [expense({ status: "closed", closedReason: "written_off", reason: null }), expense({ status: "settled", reason: null })])
      expect(footLinks(await mount(<Payment view={view(e)} />))).toEqual([["Home", "/", "Everything that needs you"], ["Finished", "/finished", "Payments and claims that are done"]]);
    expect(footLinks(await mount(<Payment view={view()} />))).toEqual([["Home", "/", "Everything that needs you"]]);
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

  it("fix round 1, 6: Kind away from Paying someone back shows Ordered by Me, which is what is saved", async () => {
    const host = await mount(<Payment view={view(expense({ payback: true, payee: "Daisy", orderer: "Daisy" }))} />);
    await click(button(host, "Edit"));
    const radios = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`dialog.sheet input[name="${name}"]`)];
    expect(radios("ed-by")).toEqual([]); // a Payback's Orderer is its payee: not shown
    await click(radios("kind").find((r) => r.value === "shop"));
    const by = radios("ed-by").find((r) => r.checked)!;
    expect(by.parentElement!.textContent).toBe("Me");
    expect(document.querySelector("#ed-name")).toBeNull();
    queue.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" });
    await click(button(document.querySelector("dialog.sheet")!, "Save changes"));
    expect(calls[0]!.command).toEqual({ type: "CorrectExpense", expenseId: "e-1", kind: "shop" }); // Me: the engine's own when it leaves a Payback
  });

  it("r3 3: a Payback to Daisy changed to Shop with Daisy picked under Ordered by sends Daisy", async () => {
    const daisy = { people: { persons: [{ name: "Daisy" }], picked: ["Daisy"] } };
    const host = await mount(<Payment view={view(expense({ payback: true, payee: "Daisy", orderer: "Daisy" }), undefined, daisy)} />);
    await click(button(host, "Edit"));
    const radios = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`dialog.sheet input[name="${name}"]`)];
    await click(radios("kind").find((r) => r.value === "shop"));
    await click(radios("ed-by").find((r) => r.parentElement!.textContent === "Daisy"));
    queue.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" });
    await click(button(document.querySelector("dialog.sheet")!, "Save changes"));
    expect(calls[0]!.command).toEqual({ type: "CorrectExpense", expenseId: "e-1", kind: "shop", orderedBy: "Daisy" });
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

// ---------- part 2: a bill's More, Claim the shortfall, Close this payment ----------

const toCome = { id: "b-2", reference: "B-432", kind: null, amount: rs(770), billNo: null, billDate: null, status: "expected", fulfilledOn: null, claimable: rs(770), confirmed: true };
const offers = (more: Partial<Offers> = {}): Offers => ({
  bills: {
    "b-1": { cancel: false, return: true, refund: { reason: "partial", claimAs: ["net", "full"] }, detach: true, move: true, noMore: [], noBill: null },
    "b-2": { cancel: true, return: false, refund: { reason: "cancelled", claimAs: [] }, detach: false, move: false, noMore: ["refund_coming", "claim_without_bill", "not_claiming"], noBill: rs(570) },
  },
  short: [],
  close: null,
  ...more,
});
const order = () => view(expense({ bills: [expense().bills[0], toCome] }), offers());
const row = (host: ParentNode, id: string) => host.querySelector<HTMLElement>(`[data-bill="${id}"]`)!;

describe("a bill's More", () => {
  it("opens its items in place under its row, the same control, named for the bill; Esc closes it and gives focus back", async () => {
    const host = await mount(<Payment view={order()} />);
    const more = row(host, "b-1").querySelector<HTMLButtonElement>(".bm")!;
    expect(more.getAttribute("aria-label")).toBe("More for bill B-431");
    expect(row(host, "b-2").querySelector(".bm")!.getAttribute("aria-label")).toBe("More for the bill to come");
    await click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(row(host, "b-1").querySelector(".bm")).toBe(more);
    expect([...row(host, "b-1").querySelectorAll(".bslot .ml .tbtn")].map((b) => b.textContent)).toEqual(["Item returned", "Refund coming", "Move to another payment", "Make it its own payment"]);
    expect([...row(host, "b-2").querySelectorAll(".bslot .tbtn")].length).toBe(0);
    more.focus();
    await key("Escape");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(row(host, "b-1").querySelector(".bslot")!.textContent).toBe("");
    await run(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    expect(document.activeElement).toBe(more);
    expect(calls).toEqual([]);
  });

  it("Move to another payment (owner H2): read once on open, the payments waiting for a bill first, the rest after one more click; never more reads", async () => {
    const host = await mount(<Payment view={order()} />);
    await click(row(host, "b-1").querySelector(".bm")!);
    await click(button(row(host, "b-1"), "Move to another payment"));
    const slot = row(host, "b-1").querySelector(".bslot")!;
    expect(slot.querySelector(".q")!.textContent).toBe("Which payment is it for?");
    expect(reads).toEqual(["E-213"]);
    const rows = () => [...slot.querySelectorAll(".mvl button")].map((b) => [...b.children].map((c) => c.textContent));
    expect(rows()).toEqual([
      ["E-7 · Duckburg Hardware", "₹900.00", "Hinges · Paid 20 Dec"],
      ["E-5 · Duckburg Hardware", "₹400.00", "Hinges · Paid 10 Dec"],
    ]);
    expect(document.activeElement?.textContent).toContain("E-7");
    // the extra click: every other open payment, focus on the first of them
    await click(button(slot, "Show all open payments"));
    expect(button(slot, "Show all open payments")).toBeUndefined();
    expect(rows().map((r) => r[0])).toEqual(["E-7 · Duckburg Hardware", "E-5 · Duckburg Hardware", "E-6 · Duckburg Hardware"]);
    expect(document.activeElement?.textContent).toContain("E-6");
    expect(reads).toEqual(["E-213"]);
    expect(calls).toEqual([]);
  });

  it("Move to another payment: a pick is previewed in the row, Go ahead moves it, the head says Bill moved with Undo, and Undo moves it back", async () => {
    const host = await mount(<Payment view={order()} />);
    await click(row(host, "b-1").querySelector(".bm")!);
    await click(button(row(host, "b-1"), "Move to another payment"));
    queue.push({ ok: true, state: "preview", lines: [["B-431 moves to E-7."], ["E-213 keeps the ₹4,870.00 you paid, now with no bill."]], fingerprint: "fp-m" });
    await click([...row(host, "b-1").querySelectorAll<HTMLButtonElement>(".mvl button")][0]);
    expect(calls[0]).toMatchObject({ command: { type: "MoveBill", billId: "b-1", toExpenseId: "e-7" }, fingerprint: undefined });
    expect(row(host, "b-1").querySelector(".bslot")!.textContent).toContain("This also happens");
    queue.push({ ok: true, state: "done", lines: [["B-431 moved to E-7."], ["E-213 kept the ₹4,870.00 you paid, now with no bill."], ["Add a bill."]], undo: { type: "MoveBill", billId: "b-1", toExpenseId: "e-1" } });
    await click(button(host, "Go ahead"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "MoveBill", toExpenseId: "e-7" }, fingerprint: "fp-m" });
    const stat = host.querySelector("#stat")!;
    expect(stat.querySelector(".hd")!.textContent).toBe("Bill moved");
    expect([...stat.querySelectorAll(".sen")].map((p) => p.textContent)).toEqual(["B-431 moved to E-7.", "E-213 kept the ₹4,870.00 you paid, now with no bill.", "Add a bill."]);
    expect(host.querySelector(".sr[role=status]")!.textContent).toBe("Bill moved. B-431 moved to E-7. E-213 kept the ₹4,870.00 you paid, now with no bill. Add a bill.");
    queue.push({ ok: true, state: "done", lines: [["Undone. B-431 moved to E-213."]], undo: null });
    await click(button(stat, "Undo"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "MoveBill", billId: "b-1", toExpenseId: "e-1" } });
  });

  it("Move to another payment: a refusal is said under the list, which stays to pick another; none waiting says so, with the extra click", async () => {
    const was = targets;
    targets = { waiting: [], open: [pick("e-6", "E-6", 250, "2026-12-15")] };
    const host = await mount(<Payment view={order()} />);
    await click(row(host, "b-1").querySelector(".bm")!);
    await click(button(row(host, "b-1"), "Move to another payment"));
    const slot = row(host, "b-1").querySelector(".bslot")!;
    expect(slot.textContent).toContain("None of your other payments is waiting for a bill.");
    await click(button(slot, "Show all open payments"));
    queue.push({ ok: false, said: "That payment can't take this bill now. Pick another one." });
    await click(slot.querySelector(".mvl button")!);
    expect(slot.querySelector(".err")!.textContent).toContain("That payment can't take this bill now. Pick another one.");
    expect(slot.querySelectorAll(".mvl button").length).toBe(1);
    targets = was;
  });

  it("no More on a bill the engine takes nothing for, nor on a finished payment", async () => {
    const host = await mount(<Payment view={view(expense(), offers({ bills: {} }))} />);
    expect(host.querySelector(".bm")).toBeNull();
    const shut = await mount(<Payment view={view(expense({ status: "closed", closedReason: "written_off", reason: null }), offers())} />);
    expect(shut.querySelector(".bm")).toBeNull();
  });

  it("Item cancelled asks first in the row's block, runs only on Go ahead, and its result stays there without Undo", async () => {
    const host = await mount(<Payment view={order()} />);
    await click(row(host, "b-2").querySelector(".bm")!);
    queue.push({ ok: true, state: "preview", lines: [["The bill to come is cancelled."], ["Dues waits for a ", { a: "₹770.00" }, " refund."]], fingerprint: "fp-c" });
    await click(button(row(host, "b-2"), "Item cancelled"));
    expect(calls[0]).toMatchObject({ command: { type: "CancelBill", billId: "b-2" }, fingerprint: undefined });
    const slot = row(host, "b-2").querySelector(".bslot")!;
    expect(slot.textContent).toContain("This also happens");
    expect(document.activeElement?.textContent).toBe("Go ahead");
    queue.push({ ok: true, state: "done", lines: [["The bill to come was cancelled. Dues now waits for a ", { a: "₹770.00" }, " refund."], ["Nothing for you to do."]], undo: null });
    await click(button(slot, "Go ahead"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "CancelBill" }, fingerprint: "fp-c" });
    // polish 1: each line its own paragraph in the text column, the glyph in the lead column
    expect([...slot.querySelectorAll("[data-res] .done-l > div > p")].map((p) => p.textContent)).toEqual(["The bill to come was cancelled. Dues now waits for a ₹770.00 refund.", "Nothing for you to do."]);
    expect(slot.querySelector("[data-res] .done-l > .g")).not.toBeNull();
    expect(button(slot, "Undo")).toBeUndefined();
    expect(host.querySelector(".sr[role=status]")!.textContent).toBe("The bill to come was cancelled. Dues now waits for a ₹770.00 refund. Nothing for you to do.");
  });

  it("r2, item 9: No more bills coming has Cancel; it and Esc close the block and give focus back to the row's More", async () => {
    const host = await mount(<Payment view={order()} />);
    const more = row(host, "b-2").querySelector<HTMLButtonElement>(".bm")!;
    for (const how of ["Cancel", "Escape"]) {
      await click(more);
      await click(button(row(host, "b-2"), "No more bills coming"));
      const slot = row(host, "b-2").querySelector(".bslot")!;
      expect(slot.querySelector(".q")).not.toBeNull();
      if (how === "Cancel") await click(button(slot, "Cancel"));
      else await key("Escape");
      expect(slot.textContent).toBe("");
      await run(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
      expect(document.activeElement).toBe(more);
    }
    expect(calls).toEqual([]);
  });

  it("No more bills coming asks what happened, with the engine's three choices; the result offers Undo, which sends UndoCloseOrder", async () => {
    const host = await mount(<Payment view={order()} />);
    await click(row(host, "b-2").querySelector(".bm")!);
    await click(button(row(host, "b-2"), "No more bills coming"));
    const slot = row(host, "b-2").querySelector(".bslot")!;
    expect(slot.querySelector(".q")!.textContent).toBe("₹770.00 of this order has no bill. What happened?");
    expect([...slot.querySelectorAll(".ml .tbtn")].map((b) => b.textContent)).toEqual(["Refund coming", "Claim it with no bill", "Don't claim it"]);
    // r2, item 3: the rest comes back; with no bill, what the engine adds (its preview), not the rest
    expect([...slot.querySelectorAll(".ml .fine")].map((f) => f.textContent)).toEqual(["The rest, ₹770.00, is coming back.", "You still paid it. ₹570.00 goes on your next claim with no bill.", "You cover it yourself. Nothing is claimed."]);
    expect(document.activeElement?.textContent).toBe("Refund coming");
    queue.push({ ok: true, state: "preview", lines: [[{ a: "₹770.00" }, " of ", { m: "E-213" }, " won't be claimed."]], fingerprint: "fp-n" });
    await click(button(slot, "Don't claim it"));
    queue.push({ ok: true, state: "done", lines: [[{ a: "₹770.00" }, " of ", { m: "E-213" }, " won't be claimed. Nothing for you to do."]], undo: { type: "UndoCloseOrder", billId: "b-2" } });
    await click(button(slot, "Go ahead"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "CloseOrder", billId: "b-2", choice: "not_claiming" }, fingerprint: "fp-n" });
    queue.push({ ok: true, state: "preview", lines: [], fingerprint: "u" }, { ok: true, state: "done", lines: [["Undone."]], undo: null });
    await click(button(slot, "Undo"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "UndoCloseOrder", billId: "b-2" }, fingerprint: "u" });
    // its answer stays in the row's block, focused, never on the page's body
    expect(slot.querySelector("[data-res]")!.textContent).toBe("Undone.");
    await run(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));
    expect(document.activeElement).toBe(slot.querySelector("[data-res]"));
  });

  it("under ₹10.00 left only Don't claim it, asked as closing the order", async () => {
    const host = await mount(<Payment view={view(expense({ bills: [expense().bills[0], { ...toCome, amount: rs(5) }] }), offers({ bills: { "b-2": { cancel: true, return: false, refund: null, detach: false, move: false, noMore: ["not_claiming"], noBill: null } } }))} />);
    await click(row(host, "b-2").querySelector(".bm")!);
    await click(button(row(host, "b-2"), "No more bills coming"));
    const slot = row(host, "b-2").querySelector(".bslot")!;
    expect(slot.querySelector(".q")!.textContent).toBe("₹5.00 left over. Close the order without claiming it?");
    expect([...slot.querySelectorAll(".ml .tbtn")].map((b) => b.textContent)).toEqual(["Don't claim it"]);
  });

  it("Refund coming: no amount, its error and focus, nothing sent; typed, the two ways to claim show their amounts and the chosen one is sent", async () => {
    const host = await mount(<Payment view={order()} />);
    await click(row(host, "b-1").querySelector(".bm")!);
    await click(button(row(host, "b-1"), "Refund coming"));
    const slot = row(host, "b-1").querySelector(".bslot")!;
    const input = slot.querySelector<HTMLInputElement>("input[name=coming-back]")!;
    expect(document.activeElement).toBe(input);
    await click(button(slot, "Go ahead"));
    expect(calls).toEqual([]);
    expect(slot.querySelector(".err")!.textContent).toBe("Type how much is coming back first.");
    await type(input, "200");
    expect([...slot.querySelectorAll(".chip")].map((c) => c.textContent)).toEqual(["Claim ₹4,670.00 (less the ₹200.00 refund)", "Claim the full bill (₹4,870.00)"]);
    await click(slot.querySelectorAll<HTMLInputElement>(".chip input")[1]);
    queue.push({ ok: true, state: "preview", lines: [["Dues waits for a ", { a: "₹200.00" }, " refund."]], fingerprint: "fp-r" });
    await click(button(slot, "Go ahead"));
    expect(calls[0]).toMatchObject({ command: { type: "ExpectRefund", billId: "b-1", amount: rs(200), reason: "partial", claimAs: "full" } });
    expect(slot.textContent).toContain("This also happens");
  });
});

describe("Claim the shortfall", () => {
  it("the status's main button while the engine takes it: runs at once, the head result offers Undo, never the claim again", async () => {
    const e = expense({ reason: { code: "mismatch", amount: rs(20) }, refunds: [{ id: "r-1", reference: "R-1", amount: rs(1800), receivedAmount: rs(1780), reason: "cancelled", claimAs: null, billId: "b-1", refundedOn: "2026-12-23", status: "received" }] });
    const host = await mount(<Payment view={view(e, offers({ short: ["r-1"] }))} />);
    queue.push({ ok: true, state: "preview", lines: [], fingerprint: "s" }, { ok: true, state: "done", lines: [["You claim the ", { a: "₹20.00" }, " the shop kept, with no bill."]], undo: { type: "UndoClaimRefundShortfall", refundId: "r-1" } });
    await click(button(host, "Claim the ₹20.00"));
    expect(calls.map((c) => c.command.type)).toEqual(["ClaimRefundShortfall", "ClaimRefundShortfall"]);
    expect(host.querySelector("#stat h2")!.textContent).toBe("Ready to claim");
    expect(button(host, "Undo")).toBeDefined();
    expect(button(host, "Claim the ₹20.00")).toBeUndefined();
  });
});

describe("Close this payment", () => {
  const close = { written_off: { bills: [{ billId: "b-1", ref: "B-431", amount: rs(4870), choices: ["keep", "drop"] as const }], refunds: [] }, duplicate: { bills: [{ billId: "b-1", ref: "B-431", amount: rs(4870), choices: ["drop"] as const }], refunds: [] } };
  it("asks Why and each bill with only what the engine takes; nothing answered sends nothing; answered, the preview is listed before Close payment", async () => {
    vi.useFakeTimers();
    try {
      const host = await mount(<Payment view={view(expense(), offers({ close }))} />);
      await click(button(host, "More"));
      await click(button(host.querySelector("#slot")!, "Close this payment"));
      const sheet = document.querySelector("dialog.sheet")!;
      expect(sheet.querySelector("h2")!.textContent).toBe("Close this payment");
      // owner yes (polish question 1): straight from the title to Why
      expect(sheet.querySelector("h2")!.nextElementSibling!.textContent).toBe("Why");
      expect(sheet.hasAttribute("aria-describedby")).toBe(false);
      expect([...sheet.querySelectorAll(".chip")].map((c) => c.textContent)).toEqual(["I won't claim the rest", "Same as another payment", "Still claim it", "Don't claim it"]);
      expect(sheet.textContent).not.toContain("Move to another payment");
      await click(button(sheet, "Close payment"));
      expect(calls).toEqual([]);
      expect(sheet.querySelector(".err")!.textContent).toBe("Answer each question first.");
      await click(sheet.querySelector<HTMLInputElement>("input[value=written_off]")!);
      await click(sheet.querySelector<HTMLInputElement>("input[value=keep]")!);
      // the same payment takes no "Still claim it": that answer is cleared
      await click(sheet.querySelector<HTMLInputElement>("input[value=duplicate]")!);
      expect([...sheet.querySelectorAll(".chip")].map((c) => c.textContent)).toEqual(["I won't claim the rest", "Same as another payment", "Don't claim it"]);
      calls.length = 0; // the written-off answer was previewed; the next preview is the one shown
      queue.push({ ok: true, state: "preview", lines: [[{ m: "B-431" }, " is cancelled."]], fingerprint: "fp-x" });
      await click(sheet.querySelector<HTMLInputElement>("input[value=drop]")!);
      await run(async () => {});
      expect(calls[0]).toMatchObject({ command: { type: "CloseExpense", expenseId: "e-1", reason: "duplicate", refunds: {}, bills: { "b-1": { choice: "drop" } } }, fingerprint: undefined });
      expect(sheet.querySelector(".sh-also")!.textContent).toContain("B-431 is cancelled.");
      queue.push({ ok: true, state: "done", lines: [[{ m: "E-213" }, " was closed."], [{ m: "B-431" }, " was cancelled."], ["Nothing for you to do."]], undo: null });
      await click(button(sheet, "Close payment"));
      expect(calls.at(-1)).toMatchObject({ fingerprint: "fp-x" });
      expect(document.querySelector("dialog.sheet")).toBeNull();
      expect(document.querySelector("#toast")!.textContent).toBe("E-213 was closed.B-431 was cancelled.Nothing for you to do.");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("r2, item 4: Close with Still claim it", () => {
  const close = { written_off: { bills: [{ billId: "b-1", ref: "B-431", amount: rs(4870), choices: ["keep", "drop"] as const }], refunds: [] }, duplicate: null };
  const answer = async (lines: PayResult) => {
    const host = await mount(<Payment view={view(expense(), offers({ close }))} />);
    await click(button(host, "More"));
    await click(button(host.querySelector("#slot")!, "Close this payment"));
    const sheet = document.querySelector("dialog.sheet")!;
    await click(sheet.querySelector<HTMLInputElement>("input[value=written_off]")!);
    calls.length = 0;
    queue.push(lines);
    await click(sheet.querySelector<HTMLInputElement>("input[value=keep]")!);
    await run(async () => {});
    return sheet;
  };
  it("lists that the payment stays open and what is not claimed, before Close payment; the toast says it in the past", async () => {
    const sheet = await answer({ ok: true, state: "preview", lines: [[{ m: "E-213" }, " stays open for ", { m: "B-431" }, "."], [{ a: "₹100.00" }, " of ", { m: "E-213" }, " won't be claimed."]], fingerprint: "fp-k" });
    expect([...sheet.querySelectorAll(".sh-also li")].map((l) => l.textContent)).toEqual(["E-213 stays open for B-431.", "₹100.00 of E-213 won't be claimed."]);
    queue.push({ ok: true, state: "done", lines: [[{ m: "E-213" }, " stayed open for ", { m: "B-431" }, "."], [{ a: "₹100.00" }, " of ", { m: "E-213" }, " won't be claimed."], ["Nothing for you to do."]], undo: null });
    await click(button(sheet, "Close payment"));
    expect(calls.at(-1)).toMatchObject({ fingerprint: "fp-k" });
    expect(document.querySelector("#toast")!.textContent).toBe("E-213 stayed open for B-431.₹100.00 of E-213 won't be claimed.Nothing for you to do.");
  });
  it("answers that change nothing: Nothing changes., Close payment disabled-looking but focusable, and nothing is sent", async () => {
    const sheet = await answer({ ok: true, state: "preview", lines: [], fingerprint: "fp-0" });
    expect(sheet.querySelector(".sh-also")!.textContent).toContain("Nothing changes.");
    const go = button(sheet, "Close payment")!;
    expect(go.getAttribute("aria-disabled")).toBe("true");
    expect(go.hasAttribute("disabled")).toBe(false);
    go.focus();
    expect(document.activeElement).toBe(go);
    calls.length = 0;
    await click(go);
    expect(calls).toEqual([]);
    expect(document.querySelector("dialog.sheet")).not.toBeNull();
  });
});

// ---------- pay buttons (owner H3/H4/PS10, 28 Dec): Home's three questions under their bill ----------

describe("Home's questions under their bill", () => {
  const keepThis = { type: "KeepWhich", billId: "b-1", otherId: "b-9", keep: "b-1" } as const;
  const keepOther = { type: "KeepWhich", billId: "b-1", otherId: "b-9", keep: "b-9" } as const;
  const asked = (q: NonNullable<Offers["asks"]>[string]) => view(expense(), offers({ bills: {}, asks: { "b-1": q } }));
  const slot = (host: ParentNode) => row(host, "b-1").querySelector<HTMLElement>(".bslot")!;
  const frame = () => run(async () => new Promise<void>((r) => requestAnimationFrame(() => r())));

  it("Same bill twice?: the question and each keep the engine takes, at rest under the bill, no focus taken", async () => {
    const host = await mount(<Payment view={asked({ kind: "duplicate", ref: "B-431", other: "B-12", by: {}, keep: [{ command: keepThis, kept: true, other: "E-77" }, { command: keepOther, kept: false, other: "E-77" }], refused: null, different: null })} />);
    expect(slot(host).querySelector(".l1")!.textContent).toBe("Same bill twice?");
    expect(slot(host).querySelector(".q")!.textContent).toBe("B-431 looks like B-12. If they are one bill, keep one payment and the other closes.");
    expect([...slot(host).querySelectorAll(".ml li")].map((l) => [l.querySelector(".tbtn")!.textContent, l.querySelector(".fine")!.textContent])).toEqual([
      ["Keep this payment", "E-77 closes as the same payment."],
      ["Keep E-77", "This payment closes as the same payment."],
    ]);
    expect(document.activeElement).toBe(document.body);
  });

  it("Keep this payment asks first in the row, runs on Go ahead, and its result and Undo land in the head (the other payment may be this one)", async () => {
    const host = await mount(<Payment view={asked({ kind: "duplicate", ref: "B-431", other: "B-12", by: {}, keep: [{ command: keepThis, kept: true, other: "E-77" }], refused: null, different: null })} />);
    queue.push({ ok: true, state: "preview", lines: [[{ m: "E-77" }, " is closed as the same payment as ", { m: "E-213" }, "."]], fingerprint: "fp-k" });
    await click(button(slot(host), "Keep this payment"));
    expect(calls[0]).toMatchObject({ command: keepThis, fingerprint: undefined });
    expect(slot(host).textContent).toContain("This also happens");
    expect(document.activeElement?.textContent).toBe("Go ahead");
    queue.push({ ok: true, state: "done", lines: [[{ m: "E-77" }, " was closed as the same payment as ", { m: "E-213" }, "."], ["Nothing for you to do."]], undo: { type: "UndoKeepWhich", expenseId: "e-77" } });
    await click(button(slot(host), "Go ahead"));
    expect(calls.at(-1)).toMatchObject({ command: keepThis, fingerprint: "fp-k" });
    const stat = host.querySelector("#stat")!;
    expect(stat.querySelector(".hd")!.textContent).toBe("Same bill");
    expect(stat.textContent).toContain("E-77 was closed as the same payment as E-213.");
    expect(host.querySelector(".sr[role=status]")!.textContent).toBe("Same bill. E-77 was closed as the same payment as E-213. Nothing for you to do.");
    queue.push({ ok: true, state: "done", lines: [["Undone. Nothing for you to do."]], undo: null });
    await click(button(stat, "Undo"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "UndoKeepWhich", expenseId: "e-77" } });
  });

  it("Cancel on the preview gives the question back and focus to its first button, never to the page", async () => {
    const host = await mount(<Payment view={asked({ kind: "duplicate", ref: "B-431", other: "B-12", by: {}, keep: [{ command: keepThis, kept: true, other: "E-77" }], refused: null, different: null })} />);
    queue.push({ ok: true, state: "preview", lines: [["E-77 is closed."]], fingerprint: "fp" });
    await click(button(slot(host), "Keep this payment"));
    await click(button(slot(host), "Cancel"));
    await frame();
    expect(document.activeElement?.textContent).toBe("Keep this payment");
  });

  it("I paid Dexter back for it: its line says what it means; asks first, says what ran, no Undo", async () => {
    const mark = { type: "MarkAsPayback", expenseId: "e-1" } as const;
    const host = await mount(<Payment view={asked({ kind: "payback", name: "Dexter", mark, draft: false })} />);
    expect(slot(host).querySelector(".l1")!.textContent).toBe("Dexter has this bill too");
    expect(slot(host).querySelector(".fine")!.textContent).toBe("This payment becomes you paying Dexter back. Then Dexter confirms it.");
    queue.push({ ok: true, state: "preview", lines: [[{ m: "E-213" }, " is marked as you paying them back."]], fingerprint: "fp-m" });
    await click(button(slot(host), "I paid Dexter back for it"));
    expect(calls[0]).toMatchObject({ command: mark });
    queue.push({ ok: true, state: "done", lines: [[{ m: "E-213" }, " was marked as you paying them back."], ["Next, ask them to confirm it, from Home."]], undo: null });
    await click(button(slot(host), "Go ahead"));
    expect([...slot(host).querySelectorAll("[data-res] p")].map((p) => p.textContent)).toEqual(["E-213 was marked as you paying them back.", "Next, ask them to confirm it, from Home."]);
    expect(button(slot(host), "Undo")).toBeUndefined();
  });

  it("How much of it did you pay?: an empty part is refused in place; a typed (pasted) one is sent in paise, with Undo back to none", async () => {
    const host = await mount(<Payment view={asked({ kind: "share", next: "say_share", name: "Dexter", left: rs(2500), share: true, why: null })} />);
    expect(slot(host).querySelector(".q")!.textContent).toBe("How much of it did you pay? ₹2,500.00 of the bill is left.");
    const input = slot(host).querySelector<HTMLInputElement>("input")!;
    expect(slot(host).querySelector(`label[for="${input.id}"]`)!.textContent).toBe("Your part");
    await click(button(slot(host), "Go ahead"));
    expect(calls).toEqual([]);
    expect(slot(host).textContent).toContain("Type how much of it you paid first.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await type(input, "₹2,000");
    queue.push({ ok: true, state: "preview", lines: [["Your part of ", { m: "B-431" }, " is ", { a: "₹2,000.00" }, "."]], fingerprint: "fp-s" });
    await click(button(slot(host), "Go ahead"));
    expect(calls[0]).toMatchObject({ command: { type: "SetBillShare", billId: "b-1", share: rs(2000) } });
    queue.push({ ok: true, state: "done", lines: [["Your part of ", { m: "B-431" }, " is now ", { a: "₹2,000.00" }, "."], ["Nothing for you to do."]], undo: { type: "SetBillShare", billId: "b-1", share: null } });
    await click(button(slot(host), "Go ahead"));
    // Books previews Undo too ("no longer counts"): its Go ahead shows in the row, not behind the result
    queue.push({ ok: true, state: "preview", lines: [["Your part of ", { a: "₹2,000.00" }, " no longer counts."]], fingerprint: "fp-u" });
    await click(button(slot(host), "Undo"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "SetBillShare", billId: "b-1", share: null } });
    expect(slot(host).textContent).toContain("Your part of ₹2,000.00 no longer counts.");
    queue.push({ ok: true, state: "done", lines: [["Undone."]], undo: null });
    await click(button(slot(host), "Go ahead"));
    expect(calls.at(-1)).toMatchObject({ command: { type: "SetBillShare", billId: "b-1", share: null }, fingerprint: "fp-u" });
  });

  it("r3 6: after a Keep or Different bills result the stale question is gone at once, not when the result settles", async () => {
    const different = { type: "ResolveDuplicate", billId: "b-1", otherId: "b-9", as: "different" } as const;
    const q = { kind: "duplicate", ref: "B-431", other: "B-12", by: {}, keep: [{ command: keepThis, kept: true, other: "E-77" }], refused: null, different } as const;
    const kept = await mount(<Payment view={asked(q)} />);
    queue.push({ ok: true, state: "preview", lines: [["E-77 is closed."]], fingerprint: "fp-k" });
    await click(button(slot(kept), "Keep this payment"));
    queue.push({ ok: true, state: "done", lines: [["E-77 was closed."]], undo: { type: "UndoKeepWhich", expenseId: "e-77" } });
    await click(button(slot(kept), "Go ahead"));
    expect(slot(kept).textContent).not.toContain("Same bill twice?");
    vi.useFakeTimers();
    try {
      const diff = await mount(<Payment view={asked(q)} />);
      queue.push({ ok: true, state: "preview", lines: [["Dues won't ask about these two again. There's no Undo for this."]], fingerprint: "fp-d" });
      await click(button(slot(diff), "Different bills"));
      queue.push({ ok: true, state: "done", lines: [["You said these are different bills. Dues won't ask about them again."], ["Nothing for you to do."]], undo: null });
      await click(button(slot(diff), "Go ahead"));
      await run(async () => void vi.advanceTimersByTime(1700)); // the result settles (touch and keys)
      expect(slot(diff).textContent).not.toContain("Same bill twice?");
    } finally {
      vi.useRealTimers();
    }
  });

  it("nothing to press: the question ends Nothing for you to do., with no button or field", async () => {
    const host = await mount(<Payment view={asked({ kind: "duplicate", ref: "B-431", other: null, by: { held: "Dexter" }, keep: [], refused: null, different: null })} />);
    expect(slot(host).querySelector(".q")!.textContent).toBe("Dexter has a bill like B-431. Nothing for you to do.");
    expect(slot(host).querySelector("button, input")).toBeNull();
  });
});

describe("Add the bill (owner P2 = A)", () => {
  const waiting = () => view(expense({ reason: { code: "bill_missing" }, bills: [] }));
  const pickFile = (host: ParentNode, file: File) =>
    run(async () => {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, "files", { value: [file], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
    });

  it("a waiting payment's main button opens the system picker for a PDF or a photo", async () => {
    const host = await mount(<Payment view={waiting()} />);
    const add = button(host, "Add the bill")!;
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept).toBe("application/pdf,image/*");
    expect(input.hidden).toBe(true);
    let opened = 0;
    input.click = () => void opened++;
    await click(add);
    expect(opened).toBe(1);
  });

  it("a file over 20 MB or not a PDF or photo is refused here, in plain words, and nothing is sent", async () => {
    const host = await mount(<Payment view={waiting()} />);
    await pickFile(host, new File([new Uint8Array(20 * 1024 * 1024 + 1).fill(0x25)], "scan.pdf"));
    expect(host.querySelector("#slot")!.textContent).toContain("That file is over 20 MB.");
    await pickFile(host, new File(["MZ not a bill"], "bill.pdf"));
    expect(host.querySelector("#slot")!.textContent).toContain("Dues takes a PDF or a photo");
    expect(adds).toEqual([]);
  });

  it("a PDF is sent for this payment, and the result takes the status's place", async () => {
    const host = await mount(<Payment view={waiting()} />);
    await pickFile(host, new File(["%PDF-1.7 made-up bill"], "acme.pdf"));
    expect(adds.map((a) => [a.ref, a.file.name])).toEqual([["E-213", "acme.pdf"]]);
    expect(host.querySelector("#stat")!.textContent).toContain("Dues sent your bill to Paperless.");
    expect(host.querySelector("#stat use")!.getAttribute("href")).toBe("#g-ok");
  });

  it("sent but not made theirs in Paperless: the partial result's look, a past-tense title, and the next step last", async () => {
    addReply = { ok: true, yours: false, lines: [["Dues sent your bill to Paperless, but couldn't make it yours there. An admin sorts this out. Nothing for you to do."]] };
    const host = await mount(<Payment view={waiting()} />);
    await pickFile(host, new File(["%PDF-1.7 made-up bill"], "acme.pdf"));
    addReply = SENT;
    expect(host.querySelector("#stat .hd")!.textContent).toBe("Bill sent, not yet yours in Paperless");
    expect(host.querySelector("#stat use")!.getAttribute("href")).toBe("#g-low");
    expect(host.querySelector("#stat svg")!.getAttribute("class")).toContain("c-low");
    expect(host.querySelector("#stat")!.textContent).toMatch(/Nothing for you to do\.$/);
  });
});

// happy-dom has no layout: the rule is read from the sheet (measured in Chrome, 28 Dec).
describe("the parts list keeps the Details rows' rhythm", () => {
  const css = readFileSync(join(process.cwd(), "app/payments/[ref]/payment.css"), "utf8");
  it("every part row, wrapped or not, has a Details row's padding, and the list adds none around them", () => {
    const row = /:is\(\.pay, \.set\) \.dr \{[^}]*?padding: (\d+px) 16px/.exec(css)![1]; // the Details row, shared with Settings
    expect(css).toContain(`.pay .dr.pgo { flex-direction: column; align-items: stretch; gap: 4px; padding-block: 0; }`);
    expect(css).toMatch(new RegExp(`\\.pay \\.pgo \\.pgr \\{[^}]*padding: ${row} 0;`));
    expect(css).not.toMatch(/\[data-own\] \.pgr \{[^}]*padding/);
  });
});
