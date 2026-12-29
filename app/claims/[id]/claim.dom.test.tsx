// @vitest-environment happy-dom
// The claim page in a real DOM (happy-dom), driven as a person would (claim spec 23 Dec, part 1). Actions are fakes.
import PizZip from "pizzip";
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as HW from "@/app/_home/words";
import type { ClaimResult, RenameResult } from "./act";
import { Claim } from "./claim";
import type { Made } from "./files";
import type { ClaimView, Row } from "./view";
import type { ClaimLine } from "@/src/claims/claims";
import * as W from "./words";
import { footLinks } from "@/test/foot";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: { command: Record<string, unknown>; fingerprint?: string; key?: string; made?: string | null }[] = [];
/** An Error stands for an answer lost on the way back. */
const answers: (ClaimResult | Error)[] = [];
let built: Made = { ok: false, said: "x" };
const pushed: string[] = [];
let refreshed = 0;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => void refreshed++, push: (to: string) => pushed.push(to) }) }));
vi.mock("./actions", () => ({
  act: async (_id: string, command: Record<string, unknown>, fingerprint?: string, key?: string, made?: string | null) => {
    calls.push({ command, fingerprint, key, made });
    const a = answers.shift() ?? { ok: false };
    if (a instanceof Error) throw a;
    return a;
  },
  make: async () => built,
  details: async () => ({ ok: true }),
  rename: async (_id: string, names: unknown, digest: string, key: string) => {
    renames.push({ names, digest });
    keys.push(key);
    if (renamed instanceof Error) throw renamed;
    return renamed;
  },
}));
const renames: { names: unknown; digest: string }[] = [];
const keys: string[] = [];
let renamed: RenameResult | Error = { ok: true, lines: [] };

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
const row = (i: number, more: Partial<Row> = {}): Row => ({
  billId: `b-${i}`, ref: `E-${i}`, href: `/payments/E-${i}`, date: "3 Dec", payee: "Duckburg Hardware", whatFor: "Glue", purpose: null,
  noBill: false, remark: null, amount: rs(100 * i), on: true, over: false, block: null, ...more,
});
const view = (rows: Row[] = [row(1), row(2)]): ClaimView => ({
  id: "c-1", status: "draft", today: "2026-12-23", sent: null, received: null, name: "Kim Possible", fund: "Makerspace", claimName: null, naming: null, total: rs(300), exact: rs(300), rows,
  on: rows.filter((r) => r.on).length, off: rows.filter((r) => !r.on).length, notOn: null, tube: { on: 30_000, all: 30_000 }, billFiles: 2,
  profile: { fullName: "Kim Possible", employeeCode: "KP1", designation: "Agent" }, linesDigest: "d1", names: null,
});
const zip = () => {
  const z = new PizZip();
  z.file("Form.pdf", "%PDF form");
  z.file("E-1.pdf", "%PDF one");
  z.file("mail.txt", "hello");
  return z.generate({ type: "uint8array" });
};
const madeOk = (): Made => ({
  ok: true, name: "MS/1", folder: "MS-1", linesDigest: "d1", note: null, form: "Form.pdf", zip: zip(), page: null,
  mail: { to: ["finance@example.test"], cc: [], subject: "Claim MS/1", body: "Please find attached." }, unknownInMail: [], mailFrom: { mine: false, mayEdit: true },
  files: [{ name: "Form.pdf", size: 9, was: null, billId: null, typed: null }, { name: "E-1.pdf", size: 8, was: null, billId: "b-1", typed: null }, { name: "mail.txt", size: 5, was: null, billId: null, typed: null }],
});

let root: ReturnType<typeof createRoot> | undefined;
async function mount(v: ClaimView) {
  if (root) await run(async () => root!.unmount());
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  const r = createRoot(host);
  root = r;
  await run(async () => r.render(<Claim view={v} />));
  return host;
}
/** The page read again (router.refresh): the same page, a new view. */
const reread = (v: ClaimView) => run(async () => root!.render(<Claim view={v} />));
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const seat = (host: HTMLElement, i: number) => host.querySelector<HTMLButtonElement>(`tr[data-bill="b-${i}"] button.seat`)!;
const click = (el: HTMLElement) => run(async () => void el.click());
const live = (host: HTMLElement) => host.querySelector('[role="status"]')!.textContent ?? "";
const makeFiles = async (host: HTMLElement) => {
  built = madeOk();
  await click(button(host, W.MAKE.button)!);
  await run(async () => new Promise((r) => setTimeout(r, 0)));
};

beforeEach(() => {
  calls.length = 0;
  answers.length = 0;
  pushed.length = 0;
  sessionStorage.clear();
  Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
});
afterEach(() => {
  delete (window as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  delete (navigator as { canShare?: unknown }).canShare;
});

describe("the bills", () => {
  it("unticking sends RemoveBill, says what came off, and the seat keeps focus", async () => {
    answers.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" }, { ok: true, state: "done", lines: [], gone: false });
    const host = await mount(view());
    seat(host, 1).focus();
    await click(seat(host, 1));
    expect(calls.map((c) => c.command)).toEqual([{ type: "RemoveBill", billId: "b-1" }, { type: "RemoveBill", billId: "b-1" }]);
    expect(calls[1].fingerprint).toBe("fp");
    expect(live(host)).toContain("E-1 came off your next claim");
    expect(document.activeElement).toBe(seat(host, 1));
  });
  it("ticking a bill that is off sends AddBill for this claim", async () => {
    answers.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" }, { ok: true, state: "done", lines: [], gone: false });
    const host = await mount(view([row(1), row(2, { on: false })]));
    await click(seat(host, 2));
    expect(calls[0].command).toEqual({ type: "AddBill", claimId: "c-1", billId: "b-2" });
  });
  it("the last untick asks first, sends nothing more before Go ahead, then goes Home with the words", async () => {
    const lines = [["This claim is removed."]] as HW.Line[];
    answers.push({ ok: true, state: "preview", lines, fingerprint: "fp" }, { ok: true, state: "done", lines, gone: true });
    const host = await mount(view([row(1)]));
    await click(seat(host, 1));
    expect(calls).toHaveLength(1);
    expect(host.querySelector('[data-at="row:b-1"]')!.textContent).toContain("This claim is removed.");
    expect(pushed).toEqual([]);
    await click(button(host, HW.GO_AHEAD)!);
    expect(calls[1].fingerprint).toBe("fp");
    expect(pushed).toEqual(["/"]);
    expect(JSON.parse(sessionStorage.getItem("dues:toast")!)).toEqual(lines);
  });
  it("a blocked bill has no seat to press and links to where it is fixed", async () => {
    const host = await mount(view([row(1), row(2, { on: false, block: { reason: "check", words: "Check this bill first", link: "Check it", href: "/bills/review" } as Row["block"] })]));
    expect(seat(host, 2)).toBeNull();
    expect(host.querySelector('tr[data-bill="b-2"] [role="img"]')?.getAttribute("aria-label")).toBe(W.cantYet("E-2"));
    const a = [...host.querySelectorAll("a")].find((x) => x.textContent === "Check it");
    expect(a?.getAttribute("href")).toBe("/bills/review");
  });
  it("retry key: a tick whose answer was lost, an untick, then a tick again sends that tick with a fresh key", async () => {
    const pre = { ok: true, state: "preview", lines: [], fingerprint: "fp" } as const;
    const done = { ok: true, state: "done", lines: [], gone: false } as const;
    answers.push(pre, new Error("lost"));
    const host = await mount(view([row(1), row(2, { on: false })]));
    await click(seat(host, 2)); // tick: it ran, its answer was lost
    const tick = calls[0].key;
    await reread(view([row(1), row(2)])); // the page read again: the bill is on
    answers.push(pre, done);
    await click(seat(host, 2)); // untick
    const untick = calls.at(-1)!.key;
    await reread(view([row(1), row(2, { on: false })]));
    answers.push(pre, done);
    await click(seat(host, 2)); // tick again
    expect(calls.at(-1)!.command).toEqual({ type: "AddBill", claimId: "c-1", billId: "b-2" });
    expect(new Set([tick, untick, calls.at(-1)!.key]).size).toBe(3);
  });
  it("retry key: the same tick again after a lost answer keeps its key", async () => {
    answers.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" }, new Error("lost"));
    const host = await mount(view([row(1), row(2, { on: false })]));
    await click(seat(host, 2));
    answers.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" }, { ok: true, state: "done", lines: [], gone: false });
    await click(seat(host, 2));
    expect(calls[2].key).toBe(calls[0].key);
  });
  it("This also happens opens on its own row right under the row whose seat opened it; a tick that asks first is titled for adding", async () => {
    answers.push({ ok: true, state: "preview", lines: [["Something else changes."]], fingerprint: "fp" });
    const host = await mount(view([row(1), row(2, { on: false }), row(3)]));
    await click(seat(host, 2));
    const under = host.querySelector('tr[data-bill="b-2"]')!.nextElementSibling!;
    expect(under.getAttribute("data-at")).toBe("row:b-2");
    expect(under.textContent).toContain(W.PUT_ON("E-2"));
    expect(under.textContent).not.toContain("Take E-2 off");
    expect(document.activeElement?.textContent).toBe(HW.GO_AHEAD);
  });
  it("a tick the books refuse says why in plain words under that row, with the link to put it right", async () => {
    answers.push({ ok: false, said: "Bill E-2 would claim more than you paid. Correct its payment first.", href: "/payments/E-2", link: "Open the payment" });
    const host = await mount(view([row(1), row(2, { on: false })]));
    await click(seat(host, 2));
    const under = host.querySelector('tr[data-bill="b-2"]')!.nextElementSibling!;
    expect(under.textContent).toContain("Bill E-2 would claim more than you paid.");
    expect(under.querySelector("a")?.getAttribute("href")).toBe("/payments/E-2");
    expect(live(host)).toContain("Bill E-2 would claim more than you paid.");
  });
  it("a bill on the claim that became to check keeps its seat (it can come off) and says to check it", async () => {
    const block = { reason: "check", words: W.BLOCK.check.words, link: W.BLOCK.check.link, href: "/bills/review?bill=E-2" } as Row["block"];
    const host = await mount(view([row(1), row(2, { block })]));
    expect(seat(host, 2).getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain(W.BLOCK.check.words);
    expect([...host.querySelectorAll("a")].find((a) => a.textContent === W.BLOCK.check.link)?.getAttribute("href")).toBe("/bills/review?bill=E-2");
  });
  it("rows change only while the pointer is outside the table: a focus read waits until it leaves", async () => {
    const host = await mount(view());
    refreshed = 0;
    const tw = host.querySelector(".tw")!;
    await run(async () => void tw.dispatchEvent(new PointerEvent("pointerenter", { bubbles: false })));
    await run(async () => void window.dispatchEvent(new Event("focus")));
    expect(refreshed).toBe(0);
    await run(async () => void tw.dispatchEvent(new PointerEvent("pointerleave", { bubbles: false })));
    expect(refreshed).toBe(1);
    await run(async () => void window.dispatchEvent(new Event("focus")));
    expect(refreshed).toBe(2);
  });
  it("offers no Undo", async () => {
    const host = await mount(view());
    expect(host.textContent).not.toMatch(/undo/i);
  });
});

describe("the files", () => {
  it("nothing of the mail, form or files shows before they are made; step 2 is later", async () => {
    const host = await mount(view());
    expect(button(host, W.SEND.save)).toBeUndefined();
    expect(host.querySelector("#mail-h, #form-h, #files-h")).toBeNull();
    expect(host.querySelector("#s2")!.className).toContain("later");
  });
  it("made: lists the files, the mail with Copy, and Copy says Copied", async () => {
    const host = await mount(view());
    await makeFiles(host);
    expect([...host.querySelectorAll(".fl .nmf")].map((x) => x.textContent)).toEqual(["Form.pdf", "E-1.pdf", "mail.txt"]);
    // a whole sum: nothing was rounded, so the form says no "Rounded up"
    expect(host.querySelector(".ftl")!.textContent).not.toContain("Rounded up");
    const copy = host.querySelector<HTMLButtonElement>("button.cpy")!;
    await click(copy);
    expect(copy.textContent).toBe(W.MAIL.copied);
    expect(live(host)).toBe(W.COPIED);
  });
  it("Q14: an unknown mail variable is marked where it stands, named under the mail with where to fix it, and Copy copies it as typed", async () => {
    const copiedText: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t: string) => void copiedText.push(t) } });
    const host = await mount(view());
    built = { ...madeOk(), mail: { to: ["finance@example.test"], cc: [], subject: "Claim MS/1 from {claimnt}", body: "Dear sir, {claimnt} asks." }, unknownInMail: ["claimnt"] } as Made;
    await click(button(host, W.MAKE.button)!);
    await run(async () => new Promise((r) => setTimeout(r, 0)));
    expect([...host.querySelectorAll(".unk")].map((x) => x.textContent)).toEqual(["{claimnt}", "{claimnt}"]);
    const said = host.querySelector(".mk.low")!.textContent;
    expect(said).toContain("Not a variable: {claimnt}");
    expect(said).toContain("Fix it in Settings, in the Makerspace fund's claim mail.");
    expect(live(host)).toContain("Not a variable: {claimnt}");
    await click(host.querySelector<HTMLButtonElement>(`button[aria-label="${W.copyName(W.COPY_WHAT.subject)}"]`)!);
    await click(host.querySelector<HTMLButtonElement>(`button[aria-label="${W.copyName(W.COPY_WHAT.body)}"]`)!);
    expect(copiedText).toEqual(["Claim MS/1 from {claimnt}", "Dear sir, {claimnt} asks."]);
  });
  // Review P1: where the fix is made follows whose mail it is (templatesOf) and who may edit the fund, as Settings shows them.
  it.each([
    ["a Claimant whose own copy holds the typo", { mine: true, mayEdit: false }, ["Fix it in Settings, in your copy of the Makerspace fund's claim mail.", "Fix them in Settings, in your copy of the Makerspace fund's claim mail."]],
    ["an editor of the fund, on the team mail", { mine: false, mayEdit: true }, ["Fix it in Settings, in the Makerspace fund's claim mail.", "Fix them in Settings, in the Makerspace fund's claim mail."]],
    ["a Claimant who isn't an editor, on the team mail", { mine: false, mayEdit: false }, ["Ask the person who added the Makerspace fund, or an admin, to fix its claim mail.", "Ask the person who added the Makerspace fund, or an admin, to fix its claim mail."]],
    // an editor's own copy is not edited in Settings (editors edit the team's): the way out is the team's mail again
    ["an editor whose own copy holds the typo", { mine: true, mayEdit: true }, ["Your claims use your own copy of the Makerspace fund's claim mail. In Settings, under Claim mail, choose Use the team's again.", "Your claims use your own copy of the Makerspace fund's claim mail. In Settings, under Claim mail, choose Use the team's again."]],
  ] as const)("Q14: %s is told where the mail is fixed", async (_, mailFrom, [one, two]) => {
    expect(W.fixMailIn("Makerspace", 1, mailFrom)).toBe(one);
    expect(W.fixMailIn("Makerspace", 2, mailFrom)).toBe(two);
    const host = await mount(view());
    built = { ...madeOk(), mail: { to: ["finance@example.test"], cc: [], subject: "Claim from {claimnt}", body: "Hi" }, unknownInMail: ["claimnt"], mailFrom } as Made;
    await click(button(host, W.MAKE.button)!);
    await run(async () => new Promise((r) => setTimeout(r, 0)));
    expect(host.querySelector(".mk.low")!.textContent).toContain(one);
  });
  it("a mail with no unknown variable has no mark", async () => {
    const host = await mount(view());
    await makeFiles(host);
    expect(host.querySelector(".unk, .mk.low")).toBeNull();
  });
  it("a change to the bills after the files were made clears them and asks to make them again", async () => {
    answers.push({ ok: true, state: "preview", lines: [], fingerprint: "fp" }, { ok: true, state: "done", lines: [], gone: false });
    const host = await mount(view());
    await makeFiles(host);
    await click(seat(host, 2));
    expect(host.querySelector("#files-h")).toBeNull();
    expect(button(host, W.SEND.save)).toBeUndefined();
    expect(host.querySelector("#s1")!.textContent).toContain(W.MAKE.again);
    expect(live(host)).toContain(W.OUT_OF_DATE);
  });
  it("stale files, Go ahead path: a step that asked first and went ahead clears the made files", async () => {
    const lines = [["E-9 goes back to Ready to claim."]] as HW.Line[];
    answers.push({ ok: true, state: "preview", lines, fingerprint: "fp" }, { ok: true, state: "done", lines, gone: false });
    const host = await mount(view());
    await makeFiles(host);
    await click(seat(host, 2));
    expect(host.querySelector("#files-h")).not.toBeNull(); // nothing ran yet
    await click(button(host, HW.GO_AHEAD)!);
    expect(host.querySelector("#files-h")).toBeNull();
    expect(host.querySelector("#s1")!.textContent).toContain(W.MAKE.again);
    expect(live(host)).toContain(W.OUT_OF_DATE);
  });
  it("stale files, reload path: the page read again with other lines than the files were made from clears them; the same lines keep them", async () => {
    const host = await mount(view());
    await makeFiles(host);
    await reread({ ...view(), claimName: "MS/1" });
    expect(host.querySelector("#files-h")).not.toBeNull();
    await reread({ ...view(), linesDigest: "d2" });
    expect(host.querySelector("#files-h")).toBeNull();
    expect(host.querySelector("#s1")!.textContent).toContain(W.MAKE.again);
  });
  it("stale files, a lost answer: a tick whose answer never came may have changed the claim, so the files go and the page reads again", async () => {
    const host = await mount(view());
    await makeFiles(host);
    const before = refreshed;
    answers.push(new Error("network"));
    await click(seat(host, 2));
    expect(host.querySelector("#files-h")).toBeNull();
    expect(refreshed).toBeGreaterThan(before);
  });
  it("stale files, a bill on the claim became to check: the same lines, but the files made before go", async () => {
    const host = await mount(view());
    await makeFiles(host);
    await reread(view([row(1), row(2, { block: { reason: "check", words: "Dues read this bill. Check it first.", link: "Check the bill", href: "/bills/review?bill=B-2" } })]));
    expect(host.querySelector("#files-h")).toBeNull();
  });
  it("step 2 asks Did you send it? with Yes, I sent it, outline until the files are saved; none once the bills changed", async () => {
    const host = await mount(view());
    await makeFiles(host);
    const s2 = host.querySelector("#s2")!;
    expect(s2.textContent).toContain(W.SENT.label);
    const yes = button(host, W.SENT.yes)!;
    expect(yes.className).toContain("out");
    await click(button(host, W.SEND.save)!);
    expect(button(host, W.SENT.yes)!.className).toContain("acc");
    await reread({ ...view(), linesDigest: "d2" });
    expect(button(host, W.SENT.yes)).toBeUndefined();
  });
  it("a profile refusal says what is missing and opens Your details for the form", async () => {
    const host = await mount(view());
    built = { ok: false, said: "The form needs your employee code.", profile: true };
    await click(button(host, W.MAKE.button)!);
    expect(host.querySelector("#mk-err")!.textContent).toContain("The form needs your employee code.");
    // the line comes under the button, so the pressed button does not move
    expect(button(host, W.MAKE.button)!.compareDocumentPosition(host.querySelector("#mk-err")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.ownerDocument.querySelector("dialog#pd-form, dialog .sh-body#pd-form, #pd-form")).not.toBeNull();
  });
});

describe("Save the files: the way is chosen by what the device can do", () => {
  it("a folder picker: one new folder named after the claim, every file written", async () => {
    const written: string[] = [];
    let folder = "";
    const dir = { getFileHandle: async (n: string) => ({ createWritable: async () => ({ write: async () => void written.push(n), close: async () => {} }) }) };
    Object.assign(window, { showDirectoryPicker: async () => ({ getDirectoryHandle: async (n: string) => ((folder = n), dir) }) });
    const host = await mount(view());
    await makeFiles(host);
    expect(host.querySelector("#s2")!.textContent).toContain("Choose a folder");
    await click(button(host, W.SEND.save)!);
    expect(folder).toBe("MS-1");
    expect(written).toEqual(["Form.pdf", "E-1.pdf", "mail.txt"]);
    expect(host.querySelector("#saved")!.textContent).toContain("3 files saved in MS-1");
  });
  it("share where it can share files", async () => {
    let shared = 0;
    Object.assign(navigator, { canShare: () => true, share: async (d: { files: File[] }) => void (shared = d.files.length) });
    const host = await mount(view());
    await makeFiles(host);
    await click(button(host, W.SEND.save)!);
    expect(shared).toBe(3);
    expect(host.querySelector("#saved")!.textContent).toContain("handed to your phone");
  });
  it("otherwise the one zip, and a failed save says nothing was saved", async () => {
    const host = await mount(view());
    await makeFiles(host);
    expect(host.querySelector("#s2")!.textContent).toContain("MS-1.zip");
    Object.assign(window, { showDirectoryPicker: async () => { throw new Error("AbortError"); } });
    await click(button(host, W.SEND.save)!);
    expect(host.querySelector("#saved")!.textContent).toContain(W.NOT_SAVED);
  });
});

const sentLines = [["Claim MS/1 moves to Sent, waiting for money."], ["Its 2 bills can't change until the money comes or you take the claim back."], ["Its name is fixed from now on."]] as HW.Line[];
const sent = (more: Partial<ClaimView> = {}): ClaimView => ({ ...view(), status: "sent", claimName: "MS/1", sent: { on: "4 Dec", days: 19, day: "2026-12-04" }, ...more });
const field = (host: HTMLElement, id: string) => host.querySelector<HTMLInputElement>(`#${id}`)!;
const type = (input: HTMLInputElement, value: string) =>
  run(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("Yes, I sent it", () => {
  it("12: asks the day (today, no later day offered), lists what also happens, sends nothing before Go ahead; SubmitClaim carries the chosen day and the made files", async () => {
    const host = await mount(view());
    await makeFiles(host);
    answers.push({ ok: true, state: "preview", lines: sentLines, fingerprint: "fp" });
    const yes = button(host, W.SENT.yes)!;
    const box = yes.getBoundingClientRect();
    await click(yes);
    expect(calls).toHaveLength(1);
    const on = field(host, "send-on");
    expect([on.value, on.max, document.activeElement]).toEqual(["2026-12-23", "2026-12-23", on]);
    expect(host.querySelector('[data-at="send"]')!.textContent).toContain("Its name is fixed from now on.");
    expect(button(host, W.SENT.yes)!.getBoundingClientRect()).toEqual(box);
    await type(on, "2026-12-24");
    await click(button(host, HW.GO_AHEAD)!);
    expect(calls).toHaveLength(1); // a later day: nothing sent
    expect(host.querySelector('[data-at="send"]')!.textContent).toContain(W.LATER_DAY);
    await type(on, "2026-12-20");
    // the books preview the new day with the same lines, so it runs
    answers.push({ ok: true, state: "preview", lines: sentLines, fingerprint: "fp2" }, { ok: true, state: "done", lines: [["Claim MS/1 is sent, waiting for money."]], gone: false });
    await click(button(host, HW.GO_AHEAD)!);
    expect(calls.slice(1).map((c) => [c.command, c.fingerprint])).toEqual([
      [{ type: "SubmitClaim", claimId: "c-1", submittedOn: "2026-12-20" }, "fp"],
      [{ type: "SubmitClaim", claimId: "c-1", submittedOn: "2026-12-20" }, "fp2"],
    ]);
    expect(calls[1].key).toBe(calls[2].key);
    expect(calls.map((c) => c.made)).toEqual(["d1", "d1", "d1"]); // the made files' digest goes with every press
    expect(live(host)).toContain("Claim MS/1 is sent, waiting for money.");
    expect(host.querySelector("#files-h")).toBeNull();
  });
  it("word sheet B6: Did you send it? Yes / Not yet; Not yet closes the question and changes nothing", async () => {
    expect([W.SENT.label, W.SENT.yes, W.SENT.notYet]).toEqual(["Did you send it?", "Yes", "Not yet"]);
    const host = await mount(view());
    await makeFiles(host);
    const group = host.querySelector<HTMLElement>("#s2 [role=group]")!;
    expect(host.querySelector(`#${group.getAttribute("aria-labelledby")}`)!.textContent).toBe(W.SENT.label);
    expect([...group.querySelectorAll("button")].map((b) => b.textContent)).toEqual([W.SENT.yes, W.SENT.notYet]); // the sheet's order (r2 item 5)
    answers.push({ ok: true, state: "preview", lines: sentLines, fingerprint: "fp" });
    const before = calls.length;
    const notYet = button(host, W.SENT.notYet)!;
    const box = notYet.getBoundingClientRect();
    await click(button(host, W.SENT.yes)!);
    expect(host.querySelector('[data-at="send"]')).not.toBeNull();
    await click(notYet);
    expect(host.querySelector('[data-at="send"]')).toBeNull();
    expect(calls.length - before).toBe(1); // the preview only: nothing sent
    expect(document.activeElement).toBe(notYet);
    expect(notYet.getBoundingClientRect()).toEqual(box);
    await click(notYet); // with the question closed it changes nothing either
    expect(calls.length - before).toBe(1);
  });
  it("a later visit (named, no files made on this one): step 1 is next with the accent Make the files; no Yes, I sent it until the files are made", async () => {
    const host = await mount({ ...view(), claimName: "MS/1" });
    const s1 = host.querySelector("#s1")!;
    expect(s1.className).toContain("next");
    expect(button(host, W.MAKE.button)!.className).toContain("acc");
    expect(host.querySelector(".jump")?.textContent ?? "").not.toContain(W.NEXT.send);
    const s2 = host.querySelector("#s2")!;
    expect(s2.className).toContain("later");
    expect(s2.textContent).toContain(W.SENT.already);
    expect(button(host, W.SENT.yes)).toBeUndefined();
    await makeFiles(host);
    expect(button(host, W.SENT.yes)!.className).toContain("out");
    expect(button(host, W.SEND.save)!.className).toContain("acc");
  });
});

describe("a sent claim", () => {
  it("15: a calm record: no seat, tube, rail or Take all bills off; its day; Take back and Money received", async () => {
    const host = await mount(sent());
    expect(host.querySelector(".seat, .tube, .rail, .toff")).toBeNull();
    expect(host.querySelector(".tag")!.textContent).toBe(W.SENT_TAG);
    expect(host.querySelector("#s2")!.textContent).toContain("Sent 4 Dec19 days ago.");
    expect(button(host, W.TAKE_BACK)).toBeDefined();
    expect(button(host, W.MONEY_BLOCK.button)).toBeDefined();
    expect(button(host, W.MAKE.button)).toBeUndefined();
    expect(host.textContent).not.toMatch(/undo/i);
    // "Paid to" heads the names on their own inset (polish 1)
    expect([...host.querySelectorAll("thead th")].find((t) => t.textContent === W.TABLE.paidTo)!.className).toBe("cp");
  });
  it("more than 45 days: step 3 says the money is late", async () => {
    const host = await mount(sent({ sent: { on: "1 Nov", days: 52, day: "2026-11-01" } }));
    expect(host.querySelector("#s3")!.textContent).toContain(W.late(52));
  });
  it("13: Take back, titled with the claim's name, lists the preview's lines and runs only with Go ahead; then step 1 is next and no Yes, I sent it shows", async () => {
    const lines = [["It goes back to not sent, so you can change its bills."], ["It keeps its name."], [W.SEND_AGAIN]] as HW.Line[];
    answers.push({ ok: true, state: "preview", lines, fingerprint: "fp" });
    const host = await mount(sent());
    const tb = button(host, W.TAKE_BACK)!;
    await click(tb);
    expect(calls).toHaveLength(1);
    expect(tb.getAttribute("aria-expanded")).toBe("true");
    const block = host.querySelector('[data-at="back"]')!;
    expect(block.querySelector(".at")!.textContent).toBe("Take claim MS/1 back to change it?");
    expect(block.textContent).toContain(W.SEND_AGAIN);
    expect(live(host)).toBe(`Take claim MS/1 back to change it? ${HW.ALSO}: It goes back to not sent, so you can change its bills. It keeps its name. Send it again after you change it.`);
    answers.push({ ok: true, state: "done", lines, gone: false });
    await click(button(host, HW.GO_AHEAD)!);
    expect(calls[1]).toMatchObject({ command: { type: "RecallClaim", claimId: "c-1" }, fingerprint: "fp" });
    await reread({ ...view(), claimName: "MS/1" }); // the page read again: a named claim being prepared, no files in hand
    expect(host.querySelector("#s1")!.className).toContain("next");
    expect(button(host, W.SENT.yes)).toBeUndefined();
    expect(host.querySelector("#s2")!.textContent).toContain(W.SENT.already);
  });
  it("14: Money received: the total filled in; under it, the short line live for what is typed; nothing or zero says Type how much came first and sends nothing", async () => {
    const own = [W.billsMarked(2, false), [W.CANT_CHANGE]] as HW.Line[];
    answers.push({ ok: true, state: "preview", lines: own, fingerprint: "fp" });
    const host = await mount(sent());
    await click(button(host, W.MONEY_BLOCK.button)!);
    const amt = field(host, "money-amt");
    expect(amt.value).toBe("300.00");
    const block = () => host.querySelector('[data-at="money"]')!.textContent!;
    expect(block()).not.toContain("less than");
    await type(amt, "250");
    expect(block()).toContain("₹50.00 less than the ₹300.00 claim. Dues does not keep track of the ₹50.00.");
    expect(block()).toContain(W.CANT_CHANGE);
    await type(amt, "");
    // emptying the field to retype changes nothing but the difference line: no red edge, no sentence
    expect(block()).not.toContain(W.MONEY_BLOCK.first);
    expect(amt.closest(".fld")!.className).not.toContain("bad");
    await type(amt, "0");
    const go = button(host, HW.GO_AHEAD)!;
    const box = go.getBoundingClientRect();
    await click(go);
    expect(calls).toHaveLength(1);
    // after the press: the sentence under Go ahead, the field marked and focused, Go ahead where it was
    const err = host.querySelector("#step-err")!;
    expect(err.textContent).toBe(W.MONEY_BLOCK.first);
    expect(go.compareDocumentPosition(err) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([amt.getAttribute("aria-invalid"), amt.getAttribute("aria-describedby"), document.activeElement]).toEqual(["true", "step-err", amt]);
    expect(button(host, HW.GO_AHEAD)!.getBoundingClientRect()).toEqual(box);
    await type(amt, "250");
    answers.push({ ok: true, state: "preview", lines: [W.moneyDiff(rs(250), rs(300))!, ...own], fingerprint: "fp2" }, { ok: true, state: "done", lines: own, gone: false });
    await click(button(host, HW.GO_AHEAD)!);
    expect(calls.at(-1)).toMatchObject({ command: { type: "MarkReimbursed", claimId: "c-1", reimbursedOn: "2026-12-23", amount: rs(250) }, fingerprint: "fp2" });
  });
  it("a received day before the sent day: said under Go ahead in plain words; nothing is sent", async () => {
    answers.push({ ok: true, state: "preview", lines: [[W.CANT_CHANGE]], fingerprint: "fp" });
    const host = await mount(sent());
    await click(button(host, W.MONEY_BLOCK.button)!);
    const on = field(host, "money-on");
    expect(on.min).toBe("2026-12-04");
    await type(on, "2026-12-03");
    await click(button(host, HW.GO_AHEAD)!);
    expect(calls).toHaveLength(1);
    expect(host.querySelector("#step-err")!.textContent).toBe("It was sent 4 Dec. Choose that day or a later one.");
    expect([on.getAttribute("aria-invalid"), document.activeElement]).toEqual(["true", on]);
  });
  it("more than the total says so plainly before Go ahead, and Go ahead still works (warn, never block)", async () => {
    answers.push({ ok: true, state: "preview", lines: [[W.CANT_CHANGE]], fingerprint: "fp" });
    const host = await mount(sent());
    await click(button(host, W.MONEY_BLOCK.button)!);
    await type(field(host, "money-amt"), "310");
    expect(host.querySelector('[data-at="money"]')!.textContent).toContain("₹10.00 more than the ₹300.00 claim.");
    expect(button(host, HW.GO_AHEAD)!.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("a finished claim", () => {
  it("15, paid short: the short tag, the low glyph and the short sentence; no button at all", async () => {
    const host = await mount(sent({ status: "done", received: { on: "23 Dec", amount: rs(250) } }));
    expect(host.querySelector(".tag")!.textContent).toBe("Money received, ₹50.00 short");
    expect(host.querySelector("#s3")!.textContent).toBe("₹250.00 received 23 Dec₹50.00 less than the ₹300.00 you claimed. Dues does not keep track of the ₹50.00. Ask Finance about it.");
    expect(host.querySelector("#s3 .c-low")).not.toBeNull();
    expect([...host.querySelectorAll(".page button")].filter((b) => !b.closest(".bar"))).toHaveLength(0);
  });
  it("the whole claim: Money received, and nothing for you to do", async () => {
    const host = await mount(sent({ status: "done", received: { on: "23 Dec", amount: rs(300) } }));
    expect(host.querySelector(".tag")!.textContent).toBe(W.RECEIVED_TAG);
    expect(host.querySelector("#s3")!.textContent).toBe("Money received 23 Dec₹300.00, the whole claim. Nothing for you to do.");
  });
  it("its foot links to Finished beside Home (finished spec Q12); a sent claim's only to Home", async () => {
    expect(footLinks(await mount(sent({ status: "done", received: { on: "23 Dec", amount: rs(300) } })))).toEqual([["Home", "/", "Everything that needs you"], ["Finished", "/finished", "Payments and claims that are done"]]);
    expect(footLinks(await mount(sent()))).toEqual([["Home", "/", "Everything that needs you"]]);
  });
});

// SPEC file names 29 Dec: the File names sheet beside Your details, live "name used", the list before Save, the result.
describe("File names", () => {
  const line = (billId: string, what: string, fileName: string | null = null): ClaimLine => ({
    billId, kind: "invoice", what, amount: rs(100), remark: null, billNo: null, billDate: null, paidOn: "2026-12-03", purpose: null, vendor: null, person: null, fileName,
  });
  const named = (lines = [line("b-1", "Solder"), line("b-2", "Rivets")]): ClaimView => ({ ...view([row(1, { whatFor: "Solder" }), row(2, { whatFor: "Rivets" })]), names: { claimName: "2026/December1", pattern: null, lines } });
  const field = (host: HTMLElement, billId: string) => host.ownerDocument.getElementById(`fn-${billId}`) as HTMLInputElement;
  const under = (host: HTMLElement, billId: string) => host.ownerDocument.getElementById(`fn-${billId}-say`)!.textContent ?? "";
  const type = (el: HTMLInputElement, text: string) =>
    run(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const open = async (host: HTMLElement) => {
    await click(button(host, W.NAMES.open)!);
    return host.ownerDocument.querySelector<HTMLDialogElement>("dialog.sheet")!;
  };
  const save = (host: HTMLElement) => run(async () => void host.ownerDocument.querySelector<HTMLFormElement>("#fn-form")!.requestSubmit());
  beforeEach(() => {
    renames.length = 0;
    renamed = { ok: true, lines: [] };
  });

  it("opens from step 1 beside Your details; each file's field holds its name now, the first focused; nothing is said under an untouched field", async () => {
    const host = await mount(named());
    const acts = host.querySelector("#s1 .acts")!;
    expect([...acts.querySelectorAll("button.dt")].map((b) => b.textContent)).toEqual([W.NAMES.open, W.YOUR_DETAILS]);
    const sheet = await open(host);
    expect(sheet.querySelector("h2")!.textContent).toBe(W.NAMES.title);
    expect(field(host, "b-1").value).toBe("Solder Invoice");
    expect(field(host, "b-2").value).toBe("Rivets Invoice");
    expect(document.activeElement).toBe(field(host, "b-1"));
    expect(under(host, "b-1")).toBe("");
  });

  it("live: a name made safe says the name used; your own name says so; Use the usual name fills it back, focus kept in the field", async () => {
    const host = await mount(named());
    await open(host);
    await type(field(host, "b-1"), "Solder: flux");
    expect(under(host, "b-1")).toContain("The file will be named Solder flux.");
    expect(under(host, "b-1")).toContain(W.NAMES.usual);
    await type(field(host, "b-1"), "Club Kit");
    expect(under(host, "b-1")).toContain(W.NAMES.yours);
    await click(button(host, W.NAMES.usual)!);
    expect(field(host, "b-1").value).toBe("Solder Invoice");
    expect(under(host, "b-1")).toBe("");
    expect(document.activeElement).toBe(field(host, "b-1"));
    await type(field(host, "b-1"), "  ");
    expect(under(host, "b-1")).toBe("Left empty, it gets the usual name, Solder Invoice.");
  });

  it("before Save, This also happens lists the other file that gets a number; Save sends the names with the page's digest, closes, and the toast ends with what's next", async () => {
    renamed = { ok: true, lines: [W.NAMES.named("E-1", "Rivets Invoice"), W.NAMES.named("E-2", "Rivets Invoice 1")] };
    const host = await mount(named());
    const sheet = await open(host);
    expect(sheet.querySelector(".sh-foot .pre")).toBeNull();
    await type(field(host, "b-1"), "Rivets Invoice");
    expect(sheet.querySelector(".sh-foot .pre")!.textContent).toContain("E-2's file will be named Rivets Invoice 1, so no two files share a name.");
    await save(host);
    expect(renames).toEqual([{ names: [{ billId: "b-1", name: "Rivets Invoice" }], digest: "d1" }]);
    expect(host.ownerDocument.querySelector("dialog.sheet")).toBeNull();
    expect(host.ownerDocument.getElementById("toast")!.textContent).toContain("E-1's file is now named Rivets Invoice.");
    expect(host.ownerDocument.getElementById("toast")!.textContent).toContain(W.NEXT.make);
    expect(live(host)).toContain("E-2's file is now named Rivets Invoice 1.");
  });

  it("the usual name, or nothing changed, stores null or sends nothing; Save then closes like Cancel", async () => {
    const host = await mount(named([line("b-1", "Solder", "Club Kit"), line("b-2", "Rivets")]));
    await open(host);
    expect(field(host, "b-1").value).toBe("Club Kit");
    expect(under(host, "b-1")).toContain(W.NAMES.yours);
    await click(button(host, W.NAMES.usual)!);
    await save(host);
    expect(renames).toEqual([{ names: [{ billId: "b-1", name: null }], digest: "d1" }]);
    renames.length = 0;
    await open(host);
    await save(host);
    expect(renames).toEqual([]);
    expect(host.ownerDocument.querySelector("dialog.sheet")).toBeNull();
  });

  it("a clash sends nothing, names both bills and marks both fields; focus goes to the first", async () => {
    const host = await mount(named());
    await open(host);
    await type(field(host, "b-1"), "Club Kit");
    await type(field(host, "b-2"), "club kit");
    field(host, "b-2").focus();
    await save(host);
    expect(renames).toEqual([]);
    expect(host.ownerDocument.querySelector("dialog.sheet")!.textContent).toContain("E-1 and E-2 would both be named Club Kit. Change one of them.");
    expect([field(host, "b-1"), field(host, "b-2")].map((f) => f.getAttribute("aria-invalid"))).toEqual(["true", "true"]);
    expect(document.activeElement).toBe(field(host, "b-1"));
    await type(field(host, "b-1"), "Club: Kit"); // made safe, it still clashes: the line says the name used all the same
    expect(under(host, "b-1")).toContain("The file will be named Club Kit.");
    await type(field(host, "b-1"), "Club Kit");
    await save(host);
    expect(host.ownerDocument.querySelector("dialog.sheet [aria-live]")!.textContent).toContain("would both be named Club Kit");
  });

  it("names stored that already clash: an untouched field shows its usual name, and emptying it names that name", async () => {
    const lines = [line("b-1", "Solder", "Club Kit"), line("b-2", "Rivets", "club kit"), line("b-3", "Wire")];
    const host = await mount({ ...named(lines), ...view([row(1, { whatFor: "Solder" }), row(2, { whatFor: "Rivets" }), row(3, { whatFor: "Wire" })]), names: { claimName: "2026/December1", pattern: null, lines } });
    await open(host);
    expect([1, 2, 3].map((i) => field(host, `b-${i}`).value)).toEqual(["Club Kit", "club kit", "Wire Invoice"]);
    await type(field(host, "b-3"), "");
    expect(under(host, "b-3")).toBe("Left empty, it gets the usual name, Wire Invoice.");
    await type(field(host, "b-1"), "");
    expect(under(host, "b-1")).toBe("Left empty, it gets the usual name, Solder Invoice.");
  });

  it("with files in hand: listed before Save; after it the files go, step 1 says a file name changed, said once", async () => {
    renamed = { ok: true, lines: [W.NAMES.named("E-1", "Club Kit")] };
    const host = await mount(named());
    await makeFiles(host);
    const sheet = await open(host);
    expect(sheet.querySelector(".sh-foot .pre")).toBeNull(); // nothing changed yet: nothing goes out of date
    await type(field(host, "b-1"), "Club Kit");
    expect(sheet.querySelector(".sh-foot .pre")!.textContent).toContain(W.NAMES.inHand);
    await save(host);
    expect(host.querySelector("#files-h")).toBeNull();
    expect(host.querySelector("#s1")!.textContent).toContain(W.MAKE.again);
    expect(host.querySelector("#s1")!.textContent).toContain(W.MAKE.staleNames);
    expect(host.ownerDocument.getElementById("toast")!.textContent).toContain(W.NAMES.outOfDate);
    expect(live(host).split(W.NAMES.outOfDate)).toHaveLength(2);
    await reread({ ...named(), linesDigest: "d2" }); // the page read again: nothing more is said
    expect(live(host).split(W.NAMES.outOfDate)).toHaveLength(2);
  });

  it("the Files list tags a renamed file, with what was typed only when Dues changed it", async () => {
    const host = await mount(named());
    const z = new PizZip();
    z.file("Solder flux.pdf", "%PDF a");
    z.file("Club Kit.pdf", "%PDF b");
    built = { ...(madeOk() as Extract<Made, { ok: true }>), mail: null, zip: z.generate({ type: "uint8array" }), files: [{ name: "Solder flux.pdf", size: 6, was: null, billId: "b-1", typed: { text: "Solder: flux", changed: true } }, { name: "Club Kit.pdf", size: 6, was: null, billId: "b-2", typed: { text: "Club Kit", changed: false } }] };
    await click(button(host, W.MAKE.button)!);
    await run(async () => new Promise((r) => setTimeout(r, 0)));
    const rows = [...host.querySelectorAll(".fl .nmf")].map((x) => x.textContent);
    expect(rows).toEqual(["Solder flux.pdf" + W.NAMES.renamed + W.NAMES.typedAs + " Solder: flux", "Club Kit.pdf" + W.NAMES.renamed]);
  });

  it("a refused save stays open with the words under the fields; saved again, the same names go with the same key, other names with a new one; nowhere on a sent claim", async () => {
    renamed = { ok: false, said: W.NAMES.changed };
    keys.length = 0;
    const host = await mount(named());
    await open(host);
    await type(field(host, "b-1"), "Club Kit");
    await save(host);
    expect(host.ownerDocument.querySelector("dialog.sheet")!.textContent).toContain(W.NAMES.changed);
    await save(host);
    await type(field(host, "b-1"), "Club Kits");
    await save(host);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    const sent = await mount({ ...named(), status: "sent", names: null, sent: { on: "20 Dec", days: 3, day: "2026-12-20" } });
    expect(button(sent, W.NAMES.open)).toBeUndefined();
  });

  it("a lost answer, then the page reads again: the retry goes with the new digest under a new key", async () => {
    keys.length = 0;
    renamed = new Error("lost");
    const host = await mount(named());
    await open(host);
    await type(field(host, "b-1"), "Club Kit");
    await save(host);
    await reread({ ...named(), linesDigest: "d2" });
    renamed = { ok: true, lines: [W.NAMES.named("E-1", "Club Kit")] };
    await save(host);
    expect(renames.map((r) => r.digest)).toEqual(["d1", "d2"]);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("r5: a retry that finds the names clash now ends with the clash words, never a make-the-files step that would be refused", async () => {
    const clash = "E-1 and E-3 would both be named Club Kit. Change one of them under File names. Then make the files.";
    renamed = { ok: true, clash: true, lines: [W.NAMES.named("E-1", "Club Kit"), [clash]] };
    const host = await mount(named());
    await makeFiles(host);
    await open(host);
    await type(field(host, "b-1"), "Club Kit");
    await save(host);
    const toast = host.ownerDocument.getElementById("toast")!.textContent!;
    expect(toast.endsWith(clash)).toBe(true);
    expect(toast).not.toContain(W.NAMES.outOfDate);
    expect(live(host)).toContain(clash);
    expect(host.querySelector("#files-h")).toBeNull(); // the files in hand are out of date all the same
  });

  it("names Books already holds: said in the past with no step, and the files in hand stay", async () => {
    renamed = { ok: true, lines: [] };
    const host = await mount(named());
    await makeFiles(host);
    await open(host);
    await type(field(host, "b-1"), "Club Kit");
    await save(host);
    expect(host.ownerDocument.getElementById("toast")!.textContent).toBe("These are already the files' names. Nothing for you to do.");
    expect(live(host)).toContain("These are already the files' names. Nothing for you to do.");
    expect(host.querySelector("#files-h")).not.toBeNull();
  });

  it("r4: Save with nothing different from what is stored says the same words, sends nothing, and the files in hand stay", async () => {
    renames.length = 0;
    const host = await mount(named());
    await makeFiles(host);
    await open(host);
    await save(host);
    expect(renames).toHaveLength(0);
    expect(host.ownerDocument.getElementById("toast")!.textContent).toBe("These are already the files' names. Nothing for you to do.");
    expect(live(host)).toContain("These are already the files' names. Nothing for you to do.");
    expect(host.querySelector("#files-h")).not.toBeNull();
  });
});
