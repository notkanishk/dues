// @vitest-environment happy-dom
// Settings in a real DOM (happy-dom), driven as a person would: a fund's sheet and a row's Use again (brief r2).
import { act as run } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsResult } from "./act";
import type { Previewed } from "./actions";
import { Settings } from "./settings";
import type { FundRow, SettingsView } from "./view";
import * as W from "./words";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: unknown[] = [];
const queue: SettingsResult[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("../_home/actions", () => ({ act: async () => ({ ok: false }) }));
vi.mock("../claims/[id]/actions", () => ({ prepare: async () => ({ ok: false }) }));
/** The preview action's calls, each answered when the test says (a deferred answer). */
const previews: { fundId: string; last: boolean; answer(a: Previewed | Error): void }[] = [];
vi.mock("./actions", () => ({
  act: async (commands: unknown) => {
    calls.push(commands);
    return queue.shift() ?? { ok: false, said: "no answer queued" };
  },
  preview: (fundId: string, last: boolean) =>
    new Promise<Previewed>((resolve, reject) => previews.push({ fundId, last, answer: (a) => (a instanceof Error ? reject(a) : resolve(a)) })),
}));

const fund = (f: Partial<FundRow>): FundRow => ({ id: "f-1", name: "Makerspace", notes: "", team: true, archived: false, hidden: false, advance: null, mayEdit: false, first: true, line: "Everyone", mail: null, hint: "", mine: false, ownMail: false, teamUpdated: false, lastClaim: null, namePattern: "{Month}{n}", ...f });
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
  previews.length = 0;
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

// SPEC fund preview 29 Dec §8 items 7–11, 15: the preview beside the fund's fields, driven as a person would.
describe("a fund's preview", () => {
  const MAIL = { to: ["finance@example.edu"], cc: [], subject: "Claim {claim_name}", body: "Dear Finance,\n{breakdown}" };
  const editor = (over: Partial<FundRow> = {}) => fund({ mayEdit: true, mail: MAIL, ...over });
  const made = new Set<string>();
  const revoked = new Set<string>();
  let n = 0;
  const wide = (on: boolean) => vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: on && media.includes("min-width: 1180px"), addEventListener() {}, removeEventListener() {} }));
  beforeEach(() => {
    made.clear();
    revoked.clear();
    vi.stubGlobal("URL", Object.assign(Object.create(URL), { createObjectURL: () => { const u = `blob:t/${++n}`; made.add(u); return u; }, revokeObjectURL: (u: string) => revoked.add(u) }));
  });
  const page = new Uint8Array([0xff, 0xd8]);
  const sample = (): Previewed => ({ ok: true, claim: { claimant: "Goofy Goof", claimName: "2026/November1", lines: [] }, form: { ok: true, pdf: new Uint8Array([37]), page, builtIn: true } });
  const last = (): Previewed => ({
    ok: true,
    claim: { claimant: "Dexter Lab", claimName: "2026/November2", lines: [{ amount: { paise: 50_000, currency: "INR" }, what: "Beakers", kind: "invoice", purpose: null, billDate: "2026-11-18", paidOn: null }] },
    form: { ok: true, pdf: new Uint8Array([37]), page, builtIn: false },
  });
  const open = async (f: FundRow) => {
    await mount(view([f]));
    await click(button(W.editFund(f.name))!);
  };
  const pv = () => document.querySelector<HTMLElement>(".pv")!;
  const sw = () => document.querySelector<HTMLInputElement>('.pv input[role="switch"]')!;
  const typeIn = (sel: string, value: string) =>
    run(async () => {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)!;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const answer = async (i: number, a: Previewed | Error) => {
    await run(async () => previews[i]!.answer(a));
    await settle();
  };

  it("item 8: typing in Subject changes the preview's subject on that keystroke, with no action call", async () => {
    wide(true);
    await open(editor());
    expect(pv().querySelector(".mf")?.textContent).toContain("Claim 2026/November1");
    await typeIn("#ms", "Claim {claim_name} for Goofy");
    expect(pv().querySelector(".mf")?.textContent).toContain("Claim 2026/November1 for Goofy");
    expect(previews).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it("item 9: the switch is disabled, saying so, when there is no claim from this fund yet", async () => {
    wide(true);
    await open(editor());
    expect(sw().disabled).toBe(true);
    expect(document.getElementById(sw().getAttribute("aria-describedby")!)?.textContent).toBe("You have no claim from Makerspace yet.");
  });

  it("r2 fix 5: claims that couldn't be read leave the switch disabled, saying so", async () => {
    wide(true);
    await open(editor({ lastClaim: "unchecked" }));
    expect(sw().disabled).toBe(true);
    expect(document.getElementById(sw().getAttribute("aria-describedby")!)?.textContent).toBe("Dues couldn't check your claims just now.");
  });

  it("item 9: on, off, on quickly shows only the last claim's answer, the tag only once it lands", async () => {
    wide(true);
    await open(editor({ lastClaim: { name: "2026/November2" } }));
    expect(document.getElementById(sw().getAttribute("aria-describedby")!)?.textContent).toBe("The bills of 2026/November2, in this mail and form.");
    await click(sw());
    await click(sw());
    await click(sw());
    expect(sw().checked).toBe(true);
    expect(previews.map((p) => p.last)).toEqual([false, true]);
    expect(pv().querySelector(".tag")?.textContent).toBe("Sample");
    await answer(1, last());
    await answer(0, sample()); // the sample's late answer never replaces what the switch asks for
    expect(pv().querySelector(".tag")?.textContent).toBe("2026/November2");
    expect(pv().querySelector(".mb")?.textContent).toContain("Bill 1 – Beakers.");
    await click(sw());
    expect(pv().querySelector(".tag")?.textContent).toBe("Sample");
    expect(previews).toHaveLength(2); // the sample's answer is reused
  });

  it("item 10: Save with {claimnt} in Message sends EditFund; the mark shows under Message and under the mail, the token as typed", async () => {
    wide(true);
    await open(editor());
    await typeIn("#mb", "Dear {claimnt}");
    expect(document.querySelector("#mb-m")?.textContent).toContain("Not a variable: {claimnt}");
    expect(pv().textContent).toContain("Not a variable: {claimnt}");
    expect(pv().querySelector(".mb .unk")?.textContent).toBe("{claimnt}");
    queue.push(preview(), done(["Saved."]));
    await click(button(W.SAVE)!);
    await settle();
    expect(calls[0]).toEqual([{ type: "EditFund", fundId: "f-1", mail: { ...MAIL, body: "Dear {claimnt}" } }]);
  });

  it("item 11: on a phone nothing is asked until Preview is chosen, then once; on a laptop exactly once on open", async () => {
    wide(false);
    await open(editor());
    expect(previews).toHaveLength(0);
    expect(pv().hidden).toBe(true);
    const chip = (label: string) => [...document.querySelectorAll<HTMLInputElement>('.pvc input[type="radio"]')].find((r) => r.parentElement?.textContent === label)!;
    await click(chip("Preview"));
    expect(pv().hidden).toBe(false);
    expect(document.querySelector<HTMLElement>(".pe")!.hidden).toBe(true);
    await click(chip("Edit"));
    await click(chip("Preview"));
    expect(previews).toHaveLength(1);
    wide(true);
    await open(editor());
    expect(previews).toHaveLength(2);
  });

  it("item 7: converter down says so with Try again, which asks again and says Updating", async () => {
    wide(true);
    await open(editor());
    await answer(0, { ok: true, claim: (sample() as Extract<Previewed, { ok: true }>).claim, form: { ok: false, code: "converter_unavailable" } });
    expect(pv().textContent).toContain("Dues couldn't make the form just now. Try again in a minute.");
    await click(button(W.TRY_AGAIN)!);
    expect(previews).toHaveLength(2);
    expect(pv().querySelector('[role="status"]')?.textContent).toBe("Updating");
  });

  it("r2 fix 3: the tag and the bills line show the claim name the answer brings, the load-time words only before it", async () => {
    wide(true);
    await open(editor({ lastClaim: { name: null } }));
    const line = () => document.getElementById(sw().getAttribute("aria-describedby")!)?.textContent;
    expect(line()).toBe("The bills of your next claim, in this mail and form.");
    await click(sw());
    await answer(1, last());
    expect(pv().querySelector(".tag")?.textContent).toBe("2026/November2");
    expect(line()).toBe("The bills of 2026/November2, in this mail and form.");
  });

  it("r2 fix 2: an answer landing after the sheet closed leaves no blob URL unrevoked", async () => {
    wide(true);
    await open(editor());
    expect(pv().textContent).toContain(W.PREVIEW.making);
    await click(button("Cancel")!);
    await answer(0, sample());
    expect([...made].filter((u) => !revoked.has(u))).toEqual([]);
  });

  it("r2 fix 4: on a phone, Save from Preview with a field refusal goes back to Edit, where the refusal shows; the chips stay", async () => {
    wide(false);
    await open(editor());
    await typeIn("#fn", "Makerspace lab");
    const chip = (label: string) => [...document.querySelectorAll<HTMLInputElement>('.pvc input[type="radio"]')].find((r) => r.parentElement?.textContent === label)!;
    await click(chip("Preview"));
    queue.push({ ok: false, said: "That name is taken.", field: "name" });
    await click(button(W.SAVE)!);
    await settle();
    expect(document.querySelector<HTMLElement>(".pe")!.hidden).toBe(false);
    expect(pv().hidden).toBe(true);
    expect(chip("Edit").checked).toBe(true);
    expect(document.querySelector(".pe")!.textContent).toContain("That name is taken.");
  });

  it("an editor who also holds an own copy is told their claims use it, and can use the team's again", async () => {
    wide(false);
    await open(editor({ mine: true, ownMail: true }));
    const box = document.querySelector<HTMLDetailsElement>("details.mail")!;
    expect(box.textContent).toContain(W.OWN_COPY_USED);
    expect(button(W.USE_TEAMS_AGAIN)).toBeTruthy();
  });

  it("a refusal of a Claim mail field opens the closed Claim mail, so it is seen", async () => {
    wide(false);
    await open(editor());
    await typeIn("#fn", "Makerspace lab");
    const box = document.querySelector<HTMLDetailsElement>("details.mail")!;
    expect(box.open).toBe(false);
    queue.push({ ok: false, said: "Type an email address.", field: "mail" });
    await click(button(W.SAVE)!);
    await settle();
    expect(box.open).toBe(true);
    expect(box.textContent).toContain("Type an email address.");
  });

  it("item 15: closing the sheet revokes every blob URL it made", async () => {
    wide(true);
    await open(editor({ lastClaim: { name: null } }));
    await answer(0, sample());
    await click(sw());
    await answer(1, last());
    expect(made.size).toBeGreaterThanOrEqual(4);
    await click(button("Cancel")!);
    expect([...made].filter((u) => !revoked.has(u))).toEqual([]);
  });
});
