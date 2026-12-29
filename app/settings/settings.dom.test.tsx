// @vitest-environment happy-dom
// Settings in a real DOM (happy-dom), driven as a person would: a fund's sheet and a row's Use again (brief r2).
import { act as run } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsResult } from "./act";
import { Settings } from "./settings";
import type { FundRow, SettingsView } from "./view";
import * as W from "./words";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: unknown[] = [];
const queue: SettingsResult[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("../_home/actions", () => ({ act: async () => ({ ok: false }) }));
vi.mock("../claims/[id]/actions", () => ({ prepare: async () => ({ ok: false }) }));
vi.mock("./actions", () => ({
  act: async (commands: unknown) => {
    calls.push(commands);
    return queue.shift() ?? { ok: false, said: "no answer queued" };
  },
}));

const fund = (f: Partial<FundRow>): FundRow => ({ id: "f-1", name: "Makerspace", notes: "", team: true, archived: false, hidden: false, advance: null, mayEdit: false, first: true, line: "Everyone", mail: null, hint: "", mine: false, teamUpdated: false, lastClaim: null, namePattern: "{Month}{n}", ...f });
const view = (funds: FundRow[]): SettingsView => ({
  name: "Dexter",
  you: { fullName: "Dexter Lab", employeeCode: "DL-1", designation: "Scholar", timeZone: "Asia/Kolkata", time: "4:12\u00a0pm", nudgeAt: "09:00" },
  methods: { rows: [] },
  funds,
  trips: { rows: [], funds: funds.map((f) => ({ id: f.id, chip: f.name })) },
});

let root: Root;
async function mount(v: SettingsView) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await run(async () => root.render(<Settings view={v} />));
  return host;
}
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text);
const click = (el: HTMLElement) => run(async () => void el.click());
const type = (sel: string, value: string) =>
  run(async () => {
    const el = document.querySelector<HTMLInputElement>(sel)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const settle = () => run(async () => void (await new Promise((r) => setTimeout(r, 0))));
const done = (lines: string[] = []): SettingsResult => ({ ok: true, state: "done", lines: lines.map((l) => [l]) });
const preview = (): SettingsResult => ({ ok: true, state: "preview", lines: [], fingerprint: "fp" });

beforeEach(() => {
  calls.length = 0;
  queue.length = 0;
});

describe("a fund's sheet", () => {
  it("item 1: saving only an advance sends only the advance, though the team's mail came back with its keys in another order", async () => {
    // jsonb's own key order, not the sheet's {to, cc, subject, body}
    const mail = { cc: [], to: ["finance@example.edu"], body: "Please find attached.", subject: "Claim" } as unknown as FundRow["mail"];
    await mount(view([fund({ mail })]));
    await click(button(W.editFund("Makerspace"))!);
    await type("#adv", "500");
    queue.push(preview(), done(["Saved."]));
    await click(button(W.SAVE)!);
    await settle();
    expect(calls[0]).toEqual([{ type: "SetAdvance", fundId: "f-1", total: { paise: 50_000, currency: "INR" } }]);
  });

  it("item 3: a More action waits while typed changes are unsaved, and says so; with none it runs", async () => {
    await mount(view([fund({})]));
    await click(button(W.editFund("Makerspace"))!);
    await type("#adv", "500");
    const hide = document.querySelector<HTMLButtonElement>(".more .swap")!;
    expect(hide.getAttribute("aria-disabled")).toBe("true");
    await click(hide);
    await settle();
    expect(calls).toEqual([]);
    expect(document.querySelector(".sh-foot")?.textContent).toContain(W.SAVE_FIRST);
    expect(document.querySelector<HTMLInputElement>("#adv")!.value).toBe("500"); // what was typed stays
    await type("#adv", "");
    expect(hide.getAttribute("aria-disabled")).toBeNull();
    queue.push(preview(), done(["Hid Makerspace from your payments."]));
    await click(hide);
    await settle();
    expect(calls[0]).toEqual([{ type: "HideFund", fundId: "f-1", hidden: true }]);
  });
});

describe("Not in use", () => {
  it("item 6: after Use again the fund is listed again once the page has the new view, without a reload", async () => {
    // a touch screen: the held result closes 1.6 s after it lands
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }));
    const club = { id: "f-2", name: "Robotics club", team: false, mayEdit: true, first: false };
    await mount(view([fund({}), fund({ ...club, archived: true, line: W.PAST_KEEP_IT })]));
    queue.push(preview(), done(["Robotics club is in use again."]));
    await click(button(W.named(W.USE_AGAIN, "Robotics club"))!);
    await settle();
    expect(document.querySelector('[data-row="f|f-2"]')?.textContent).toContain("Robotics club is in use again.");
    await run(async () => void (await new Promise((r) => setTimeout(r, 1700)))); // the held result closes 
    await run(async () => root.render(<Settings view={view([fund({}), fund({ ...club, line: "Only you" })])} />));
    expect(document.querySelector('[data-row="f|f-2"]')?.textContent).toBe("Robotics clubOnly youEdit");
    vi.unstubAllGlobals();
  });
});
