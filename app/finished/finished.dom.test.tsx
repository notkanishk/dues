// @vitest-environment happy-dom
// The Finished page in a real DOM (happy-dom), driven as a person would: finished spec tests 9, 11, 12 and 13.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Finished } from "./finished";
import { finishedView, type Raw } from "./view";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
type Pay = Raw["read"]["payments"][number];
const pay = (ref: string, more: Partial<Pay> = {}): Pay => ({
  id: `id-${ref}`, reference: ref, kind: "shop", status: "settled", closedReason: null, amount: rs(4870), paidOn: "2026-12-09", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-mk",
  bills: [{ reference: "B-431", status: "reimbursed", billNo: "ACM/3391", vendor: null, description: null, amount: rs(4870) }], ...more,
}) as Pay; // the fields of one Pay or the other, one at a time
const view = (payments = [pay("E-213"), pay("E-204", { payee: "Sample Tools", whatFor: "Solder wire", amount: rs(1180), bills: [] })]) =>
  finishedView({ name: "Daisy Duck", read: { payments, claims: [{ id: "c-1", name: "2026/December1", fundId: "f-mk", total: rs(4870), received: rs(4870), reimbursedOn: "2026-12-21", bills: ["B-431"] }] }, funds: [{ id: "f-mk", name: "Makerspace" }] });

async function mount(q = "", v = view()) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await run(async () => createRoot(host).render(<Finished view={v} q={q} />));
  return host;
}
const field = (host: ParentNode) => host.querySelector<HTMLInputElement>("#q")!;
const refs = (host: ParentNode) => [...host.querySelectorAll(".wr .w2 .m")].map((e) => e.textContent);
const type = (input: HTMLInputElement, value: string) =>
  run(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (el: Element, key: string) => run(async () => void el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));

beforeEach(() => window.history.replaceState(null, "", "/finished"));

describe("the Finished page", () => {
  it("9: /finished?q=solder renders filtered on the server, the typed letters lit", () => {
    const html = renderToString(<Finished view={view()} q="solder" />);
    expect(html).toContain("1 payment matches.");
    expect(html).toContain("/payments/E-204");
    expect(html).not.toContain("/payments/E-213");
    expect(html).toContain("<mark>Solder</mark> wire");
  });

  it("9: typing filters at once and replaces the address, never pushing a history entry", async () => {
    const host = await mount();
    const before = window.history.length;
    const push = vi.spyOn(window.history, "pushState");
    expect(refs(host)).toEqual(["E-213", "E-204"]);
    await type(field(host), "s");
    await type(field(host), "so");
    await type(field(host), "solder");
    expect(refs(host)).toEqual(["E-204"]);
    expect(window.location.pathname + window.location.search).toBe("/finished?q=solder");
    expect(push).not.toHaveBeenCalled();
    expect(window.history.length).toBe(before);
    expect(host.querySelector(".sen")!.textContent).toBe("1 payment matches.");
  });

  it("8, 7: a row matched on a bill it does not show says why, its number lit", async () => {
    const host = await mount("3391");
    expect(host.querySelector(".wr .w4")!.textContent).toBe("Matches bill B-431, No. ACM/3391.");
    expect(host.querySelector(".wr .w4 mark")!.textContent).toBe("3391");
  });

  it("a date hit is seen: every row listed for December or 9 Dec 2026 has a lit letter", async () => {
    const v = finishedView({ name: "Daisy Duck", read: { payments: [pay("E-213")], claims: [{ id: "c-2", name: "2026/November2", fundId: "f-mk", total: rs(4870), received: rs(4870), reimbursedOn: "2026-12-21", bills: [] }] }, funds: [{ id: "f-mk", name: "Makerspace" }] });
    for (const [q, n] of [["december", 2], ["9 dec 2026", 1]] as const) {
      const rows = [...(await mount(q, v)).querySelectorAll(":is(.wr, .fr2)")];
      expect(rows).toHaveLength(n);
      for (const r of rows) expect(r.querySelector("mark")).not.toBeNull();
    }
  });

  it("a hit on the payee when the row shows the shop says so: Matches Paid to: Amazon.", async () => {
    const host = await mount("amazon", view([pay("E-7", { payee: "Amazon", vendor: "Robu" }), pay("E-8")]));
    expect(refs(host)).toEqual(["E-7"]);
    expect(host.querySelector(".wr .w4")!.textContent).toBe("Matches Paid to: Amazon.");
  });

  it("a claim's difference is lit when its amount is typed", async () => {
    const v = finishedView({ name: "Daisy Duck", read: { payments: [], claims: [{ id: "c-3", name: "2026/December3", fundId: "f-mk", total: rs(4870), received: rs(4570), reimbursedOn: "2026-12-21", bills: [] }] }, funds: [{ id: "f-mk", name: "Makerspace" }] });
    expect((await mount("300", v)).querySelector(".fr2 .mline mark")!.textContent).toBe("₹300.00");
  });

  it("polish 3: a payment with no payee shows its number once, as its title, and is read as Payment E-263", async () => {
    const host = await mount("", view([pay("E-263", { payee: null, whatFor: null })]));
    const row = host.querySelector(".wr")!;
    expect(row.querySelector(".w2")).toBeNull();
    expect(row.querySelector(".l1 a")!.textContent).toBe("Payment E-263");
    const named = await mount("", view([pay("E-264", { payee: null })]));
    expect(named.querySelector(".wr .w2")!.textContent).toBe("Stepper drivers");
  });

  it("11: Esc clears and keeps focus; Clear search clears and focuses the field; the clear button only while there is text", async () => {
    const host = await mount();
    const x = host.querySelector<HTMLButtonElement>(".fld .x")!;
    expect([x.classList.contains("off"), x.tabIndex]).toEqual([true, -1]);
    field(host).focus();
    await type(field(host), "oscilloscope");
    expect([x.classList.contains("off"), x.tabIndex]).toEqual([false, 0]);
    expect(host.querySelector(".sen")!.textContent).toBe('Nothing finished matches "oscilloscope". Payments and claims still going are on Home.');
    expect(host.querySelector("#claims, #pays")).toBeNull();
    await press(field(host), "Escape");
    expect(field(host).value).toBe("");
    expect(document.activeElement).toBe(field(host));
    expect(window.location.search).toBe("");
    await type(field(host), "oscilloscope");
    field(host).blur();
    const clear = [...host.querySelectorAll(".pacts button")].find((b) => b.textContent === "Clear search")!;
    await run(async () => void (clear as HTMLElement).click());
    expect(field(host).value).toBe("");
    expect(document.activeElement).toBe(field(host));
    expect(refs(host)).toEqual(["E-213", "E-204"]);
  });

  it("12: nothing finished: no field, no list; the sentence and its two lines", async () => {
    const host = await mount("", finishedView({ name: "Daisy Duck", read: { payments: [], claims: [] }, funds: [] }));
    expect(host.querySelector("#q, #claims, #pays")).toBeNull();
    expect([...host.querySelectorAll(".sen, .sub")].map((e) => e.textContent)).toEqual([
      "Nothing is finished yet. Nothing for you to do.",
      "A payment shows here once its money is received or you close it.",
      "A claim shows here once its money is received.",
    ]);
  });

  it("13: every row links to its payment or claim; no row holds a button; nothing posts but sign-out", async () => {
    const host = await mount();
    expect([...host.querySelectorAll(":is(.wr, .fr2) .l1 a")].map((a) => a.getAttribute("href"))).toEqual(["/claims/c-1", "/payments/E-213", "/payments/E-204"]);
    expect(host.querySelectorAll(":is(.wr, .fr2) button")).toHaveLength(0);
    expect([...host.querySelectorAll("form")].map((f) => [f.getAttribute("method"), f.getAttribute("action")])).toEqual([
      ["post", "/auth/sign-out"],
      ["get", "/finished"],
    ]);
    expect(host.querySelector(":is(.wr, .fr2) .l1 a")!.textContent).toBe("Claim 2026/December1");
    expect(host.querySelector(".wr .seatd .sr")!.textContent).toBe("Paid 9 Dec 2026");
  });
});
