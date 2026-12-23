// @vitest-environment happy-dom
// The claim page in a real DOM (happy-dom), driven as a person would (claim spec 23 Dec, part 1). Actions are fakes.
import PizZip from "pizzip";
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as HW from "@/app/_home/words";
import type { ClaimResult } from "./act";
import { Claim } from "./claim";
import type { Made } from "./files";
import type { ClaimView, Row } from "./view";
import * as W from "./words";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const calls: { command: Record<string, unknown>; fingerprint?: string }[] = [];
const answers: ClaimResult[] = [];
let built: Made = { ok: false, said: "x" };
const pushed: string[] = [];
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: (to: string) => pushed.push(to) }) }));
vi.mock("./actions", () => ({
  act: async (_id: string, command: Record<string, unknown>, fingerprint?: string) => {
    calls.push({ command, fingerprint });
    return answers.shift() ?? { ok: false };
  },
  make: async () => built,
  details: async () => ({ ok: true }),
}));

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
const row = (i: number, more: Partial<Row> = {}): Row => ({
  billId: `b-${i}`, ref: `E-${i}`, href: `/payments/E-${i}`, date: "3 Dec", payee: "Duckburg Hardware", whatFor: "Glue", purpose: null,
  noBill: false, remark: null, amount: rs(100 * i), on: true, over: false, block: null, ...more,
});
const view = (rows: Row[] = [row(1), row(2)]): ClaimView => ({
  id: "c-1", name: "Kim Possible", fund: "Makerspace", claimName: null, naming: null, total: rs(300), exact: rs(300), rows,
  on: rows.filter((r) => r.on).length, off: rows.filter((r) => !r.on).length, notOn: null, tube: { on: 30_000, all: 30_000 }, billFiles: 2,
  profile: { fullName: "Kim Possible", employeeCode: "KP1", designation: "Agent" },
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
  mail: { to: ["finance@example.test"], cc: [], subject: "Claim MS/1", body: "Please find attached." },
  files: [{ name: "Form.pdf", size: 9, was: null }, { name: "E-1.pdf", size: 8, was: null }, { name: "mail.txt", size: 5, was: null }],
});

async function mount(v: ClaimView) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await run(async () => createRoot(host).render(<Claim view={v} />));
  return host;
}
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
    expect(host.querySelector('[data-at="foot"]')!.textContent).toContain("This claim is removed.");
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
