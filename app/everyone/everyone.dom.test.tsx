// @vitest-environment happy-dom
// The Everyone page in a real DOM (happy-dom): who is open lives in the address, replaced, never pushed; nothing on it acts.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Everyone } from "./everyone";
import { Denied, LookPlate } from "./look";
import { everyoneView, type Raw } from "./view";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
const calls: { choose: unknown[][]; different: unknown[][]; again: unknown[][] } = { choose: [], different: [], again: [] };
const againAnswer: { refused: boolean } = { refused: false };
const answers: { choose: (billId: string, fp?: string) => unknown } = { choose: () => ({ ok: false, line: ["That didn't go through. Nothing changed. Try again."] }) };
vi.mock("./actions", () => ({ chooseWhoClaims: async (...a: [string, string?]) => (calls.choose.push(a.filter((x) => x !== undefined)), answers.choose(...a)) }));
vi.mock("@/app/admin/documents/actions", () => ({
  sendAgain: async (id: number, confirm: boolean) => (
    calls.again.push([id, confirm]),
    againAnswer.refused ? { ok: false, reason: "refused", said: `Paperless document #${id} is already in Dues, so nothing was sent.` } : { ok: true, changes: confirm ? [`Paperless document #${id} is sent to Dues again.`, "This note goes once Dues adds it."] : [`Dues reads Paperless document #${id} again.`] }
  ),
  sayDifferentBill: async (id: number, confirm: boolean) => (calls.different.push([id, confirm]), { ok: true, action: "It's a different bill: add it", changes: confirm ? ["Dues took it back in.", "Your name was kept with it."] : ["Dues adds it.", "Dee Dee is told."] }),
}));

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
type PersonRead = Raw["read"]["people"][number];
const person = (name: string, more: Partial<PersonRead> = {}): PersonRead => ({ claimantId: `c-${name.split(" ")[0].toLowerCase()}`, name, email: `${name.split(" ")[0].toLowerCase()}@example.org`, needs: [], toCheck: 0, waiting: [], ready: [], sent: [], ...more });
const sent = [{ claimId: "c5", label: "2026/December1", fundId: "f-1", bills: 4, total: rs(8240), submittedOn: "2026-12-04" }];
const waiting = [{ expenseId: "e-213", reference: "E-213", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", paidOn: "2026-12-22", paid: rs(4870), waits: rs(4870) }];
const view = (people = [person("Mickey Mouse", { waiting, sent }), person("Blossom", { sent }), person("Goofy")]) =>
  everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people, nobody: [], funds: [{ id: "f-1", name: "Makerspace" }] } });

async function mount(open: string[] = [], v = view()) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await run(async () => createRoot(host).render(<Everyone view={v} open={open} />));
  return host;
}
const toggle = (d: HTMLDetailsElement) =>
  run(async () => {
    d.open = !d.open;
    d.dispatchEvent(new Event("toggle"));
  });

beforeEach(() => window.history.replaceState(null, "", "/everyone"));

describe("the Everyone page", () => {
  it("?open= renders that person open on the server, the rest closed, A to Z", () => {
    const html = renderToString(<Everyone view={view()} open={["c-mickey"]} />);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const people = [...doc.querySelectorAll<HTMLDetailsElement>("details.pg")];
    expect(people.map((d) => d.querySelector("h3")!.textContent)).toEqual(["Blossom", "Mickey Mouse"]);
    expect(people.map((d) => d.hasAttribute("open"))).toEqual([false, true]);
    expect(doc.querySelector('.wr a[href="/everyone/payments/E-213"]')).not.toBeNull();
    expect(doc.querySelector(".rest")!.textContent).toBe("Nothing open: Goofy.");
  });

  it("opening and closing a person replaces the address, never pushing a history entry", async () => {
    const host = await mount();
    const push = vi.spyOn(window.history, "pushState");
    const [blossom, mickey] = host.querySelectorAll<HTMLDetailsElement>("details.pg");
    await toggle(mickey);
    expect(window.location.search).toBe("?open=c-mickey");
    await toggle(blossom);
    expect(new URLSearchParams(window.location.search).get("open")).toBe("c-mickey,c-blossom");
    await toggle(mickey);
    await toggle(blossom);
    expect(window.location.pathname + window.location.search).toBe("/everyone");
    expect(push).not.toHaveBeenCalled();
  });

  it("has no button, field or form besides the bar's account, open or closed (no row here is shared)", async () => {
    const host = await mount(["c-mickey", "c-blossom"]);
    const acting = [...host.querySelectorAll("button, input, select, textarea, form, dialog")].filter((e) => !e.closest(".bar"));
    expect(acting).toEqual([]);
  });

  it("Not an admin: its heading, the way to Home, and no list", () => {
    const html = renderToString(<Denied name="Courage" />);
    expect(html).toContain("Everyone is for admins");
    expect(html).toContain("Your own payments and claims are on Home.");
    expect(html).toContain('href="/"');
    expect(html).not.toContain("People");
  });

  it("the look plate names whose it is and says the look was recorded", () => {
    const html = renderToString(<LookPlate whose="Mickey Mouse's payment" name="Mickey Mouse" />);
    expect(html).toContain("Mickey Mouse&#x27;s payment");
    expect(html).toContain("You are looking.");
    expect(html).toContain("Dues recorded that you looked.");
  });

  describe("Choose who claims (tests 17, 20, 21)", () => {
    const shared = person("Mickey Mouse", {
      needs: [
        {
          rule: "link_as_payback", title: "Link as payback?", billId: "b-431", reference: "B-431", heldBy: "Dexter", next: "mark_payback", claimantId: "c-mickey", pay: null, billAmount: rs(2100), could: [],
          choose: { holders: [{ claimantId: "c-mickey", name: "Mickey Mouse", billId: "b-431", reference: "B-431", expenseId: "e-1", payment: "E-1", bills: [] }, { claimantId: "c-dexter", name: "Dexter", billId: "b-dex", reference: "B-430", expenseId: "e-2", payment: "E-2", bills: [] }], chosen: null },
        } as unknown as PersonRead["needs"][number],
      ],
    });
    const doc = { rule: "document_not_taken", title: "Couldn't add Paperless document #41", text: "Dues didn't add it.", paperlessId: 41, since: new Date("2026-12-20T05:00:00Z"), claimedBefore: true, adding: false, claimantId: null } as unknown as Raw["read"]["nobody"][number];
    const v = () => everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people: [shared], nobody: [doc], funds: [] } });
    const click = (el: Element) => run(async () => void (el as HTMLElement).click());
    const key = (k: string) => run(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
    const btn = (host: HTMLElement) => host.querySelector<HTMLButtonElement>("[data-choose]")!;
    beforeEach(() => {
      calls.choose = [];
      calls.different = [];
      answers.choose = (_b, fp) => (fp ? { ok: true, state: "done", lines: [["You chose Dexter to claim all of ", { m: "B-431" }, "."], ["Nothing for you to do."]] } : { ok: true, state: "preview", lines: [["Dexter claims all of ", { m: "B-431" }, "."]], fingerprint: "fp-1" });
    });

    it("choosing a name previews only; Go ahead runs once with that fingerprint; the result takes the row's place", async () => {
      const host = await mount(["c-mickey"], v());
      const b = btn(host);
      expect(b.textContent).toBe("Choose who claims");
      expect(b.getAttribute("aria-expanded")).toBe("false");
      await click(b);
      expect(btn(host)).toBe(b);
      expect(b.getAttribute("aria-expanded")).toBe("true");
      const chips = [...host.querySelectorAll<HTMLInputElement>('.chip input[type="radio"]')];
      expect(chips.map((c) => c.closest("label")!.textContent)).toEqual(["Dexter", "Mickey Mouse"]);
      expect(document.activeElement).toBe(chips[0]);
      expect(chips.some((c) => c.checked)).toBe(false);
      expect(calls.choose).toEqual([]);
      await click(chips[0]!);
      expect(calls.choose).toEqual([["b-dex"]]);
      expect(host.querySelector(".also li")!.textContent).toBe("Dexter claims all of B-431.");
      await click(host.querySelector("[data-go]")!);
      expect(calls.choose).toEqual([["b-dex"], ["b-dex", "fp-1"]]);
      const res = host.querySelector<HTMLElement>(".nr.res")!;
      expect(res.textContent).toBe("You chose Dexter to claim all of B-431.Nothing for you to do.");
      expect(document.activeElement).toBe(res);
      expect(host.querySelector(".sen .sr")!.textContent).toContain("You chose Dexter");
      expect(host.querySelector("[data-choose]")).toBeNull();
    });

    it("ES15: a chosen bill says who claims it; 'Choose again' opens the same chooser, who claims now marked and not choosable, the admin's own copy named You", async () => {
      const chosen = person("Mickey Mouse", {
        needs: [
          {
            rule: "chosen", billId: "b-431", reference: "B-431", claimantId: "c-mickey", pay: null, billAmount: rs(2100), could: [],
            choose: { holders: [{ claimantId: "c-mickey", name: "Mickey Mouse", billId: "b-431", you: false }, { claimantId: "c-dexter", name: "Dexter", billId: "b-dex", you: false }, { claimantId: "c-daisy", name: "Daisy Duck", billId: "b-dd", you: true }], chosen: "b-dex" },
          } as unknown as PersonRead["needs"][number],
        ],
      });
      const host = await mount(["c-mickey"], everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people: [chosen], nobody: [], funds: [] } }));
      const row = host.querySelector<HTMLElement>(".nr[data-row]")!;
      expect(row.querySelector(".l2")!.textContent).toBe("Bill B-431, ₹2,100.00. Dexter claims this bill.");
      // not a need: its own quiet group, no count and no "answers these" note; the plain document glyph; the count line has no need
      const heads = [...host.querySelectorAll(".gb .gl2")].map((h) => [h.textContent, h.querySelector(".cnt")]);
      expect(heads).toEqual([["Chosen by an admin", null]]);
      expect(host.querySelector(".gnote")).toBeNull();
      expect(host.querySelector(".pr .l2")!.textContent).not.toMatch(/need/);
      expect(row.querySelector(":scope > svg")!.outerHTML).toContain("c-i2");
      // the same seat and action line as a row to choose
      expect(row.querySelector(":scope > svg + .nb > .acts > [data-choose]")).not.toBeNull();
      expect(btn(host).textContent).toBe("Choose again");
      await click(btn(host));
      const chips = [...host.querySelectorAll<HTMLInputElement>('.chip input[type="radio"]')];
      expect(chips.map((c) => [c.closest("label")!.textContent, c.checked, c.disabled])).toEqual([
        ["Dexter, claims now", true, true],
        ["Mickey Mouse", false, false],
        ["You", false, false],
      ]);
      expect(document.activeElement).toBe(chips[1]);
      await click(chips[2]!);
      expect(calls.choose).toEqual([["b-dd"]]);
      expect(chips.map((c) => c.checked)).toEqual([false, false, true]);
    });

    it("Cancel and Esc close the chooser and run nothing; focus returns to the button", async () => {
      const host = await mount(["c-mickey"], v());
      await click(btn(host));
      await click(host.querySelector('.chip input[value="b-dex"]')!);
      await click([...host.querySelectorAll("button")].find((x) => x.textContent === "Cancel")!);
      expect(host.querySelector("fieldset")).toBeNull();
      expect(btn(host).getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(btn(host));
      await click(btn(host));
      await key("Escape");
      expect(host.querySelector("fieldset")).toBeNull();
      expect(document.activeElement).toBe(btn(host));
      expect(calls.choose).toEqual([["b-dex"]]); // the one preview; nothing executed
    });

    it("a refusal shows its line under the chips and offers no Go ahead", async () => {
      answers.choose = () => ({ ok: false, line: ["Can't choose yet: Dexter's copy is on a claim already sent. Nothing changed. Dexter takes that claim back first."] });
      const host = await mount(["c-mickey"], v());
      await click(btn(host));
      await click(host.querySelector('.chip input[value="b-431"]')!);
      expect(host.querySelector(".err")!.textContent).toBe("Can't choose yet: Dexter's copy is on a claim already sent. Nothing changed. Dexter takes that claim back first.");
      expect(host.querySelector("[data-go]")).toBeNull();
      // the refused name is not left ticked (nothing stands), so it can be tried again; Cancel still closes
      const chips = [...host.querySelectorAll<HTMLInputElement>('.chip input[type="radio"]')];
      expect(chips.filter((c) => c.checked)).toEqual([]);
      await click(host.querySelector('.chip input[value="b-431"]')!);
      expect(calls.choose).toEqual([["b-431"], ["b-431"]]);
      await click([...host.querySelectorAll("button")].find((x) => x.textContent === "Cancel")!);
      expect(host.querySelector("fieldset")).toBeNull();
      expect(document.activeElement).toBe(btn(host));
    });

    it("a refusal after Go ahead puts focus on the refused name, never on the page", async () => {
      answers.choose = (_b, fp) => (fp ? { ok: false, line: ["Dexter already claims this bill. Nothing changed."] } : { ok: true, state: "preview", lines: [["Dexter claims the whole bill."]], fingerprint: "fp-1" });
      const host = await mount(["c-mickey"], v());
      await click(btn(host));
      await click(host.querySelector('.chip input[value="b-dex"]')!);
      const go = host.querySelector<HTMLButtonElement>("[data-go]")!;
      go.focus();
      await click(go);
      expect(host.querySelector(".err")!.textContent).toBe("Dexter already claims this bill. Nothing changed.");
      expect(document.activeElement).toBe(host.querySelector('.chip input[value="b-dex"]'));
    });

    it("a second name chosen while the first preview loads: only the second name's lines show, whatever order they come back in", async () => {
      const later: Record<string, (v: unknown) => void> = {};
      answers.choose = (b) => new Promise((r) => (later[b] = r));
      const host = await mount(["c-mickey"], v());
      await click(btn(host));
      await click(host.querySelector('.chip input[value="b-dex"]')!);
      await click(host.querySelector('.chip input[value="b-431"]')!);
      expect(calls.choose).toEqual([["b-dex"], ["b-431"]]);
      await run(async () => later["b-431"]!({ ok: true, state: "preview", lines: [["Mickey Mouse claims the whole bill."]], fingerprint: "fp-m" }));
      await run(async () => later["b-dex"]!({ ok: true, state: "preview", lines: [["Dexter claims the whole bill."]], fingerprint: "fp-d" }));
      expect([...host.querySelectorAll(".also li")].map((l) => l.textContent)).toEqual(["Mickey Mouse claims the whole bill."]);
      answers.choose = () => ({ ok: true, state: "done", lines: [["Done."]] });
      await click(host.querySelector("[data-go]")!);
      expect(calls.choose.at(-1)).toEqual(["b-431", "fp-m"]);
    });

    it("on touch a result stays until the next tap elsewhere, and leaves an open chooser open", async () => {
      vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })); // touch: no hover
      const host = await mount(["c-mickey"], v());
      await click(host.querySelector("[data-different]")!);
      await click(host.querySelector(".nd [data-go]")!);
      expect(host.querySelector(".nd .nr.res")).not.toBeNull();
      await run(async () => void (await new Promise((r) => setTimeout(r, 1800))));
      await click(host.querySelector(".nd .nr.res")!); // a tap on the result itself keeps it
      expect(host.querySelector(".nd .nr.res")).not.toBeNull(); // no timer: still there
      await click(btn(host));
      expect(host.querySelector(".nd .nr.res")).toBeNull(); // the result went
      expect(host.querySelector("fieldset")).not.toBeNull(); // the chooser stayed
      expect(btn(host).getAttribute("aria-expanded")).toBe("true");
      vi.unstubAllGlobals();
    });

    it("It's a different bill: asks first (nothing changed), then adds it, saying what it did", async () => {
      const host = await mount([], v());
      const b = host.querySelector<HTMLButtonElement>("[data-different]")!;
      expect(b.textContent).toBe("It's a different bill: add it");
      await click(b);
      expect(calls.different).toEqual([[41, false]]);
      expect([...host.querySelectorAll(".nd .also li")].map((l) => l.textContent)).toEqual(["Dues adds it.", "Dee Dee is told."]);
      await click(host.querySelector(".nd [data-go]")!);
      expect(calls.different).toEqual([[41, false], [41, true]]);
      expect(host.querySelector(".nd .nr.res")!.textContent).toBe("Dues took it back in.Your name was kept with it.Nothing for you to do.");
    });

    it("a document an admin already said is a different bill: a plain line, no button; one Books won't take: neither", async () => {
      const said = { ...doc, adding: true } as typeof doc;
      const host = await mount([], everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people: [], nobody: [said], funds: [] } }));
      expect(host.querySelector("[data-different]")).toBeNull();
      expect(host.querySelector(".nd .dif")!.textContent).toBe("Dues is adding it. Nothing for you to do.");
      const vNo = everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people: [], nobody: [doc], funds: [] } });
      const host2 = await mount([], { ...vNo, nobody: vNo.nobody.map((d) => ({ ...d, different: null })) });
      expect(host2.querySelector("[data-different]")).toBeNull();
      expect(host2.querySelector(".nd .dif")).toBeNull();
    });
  });

  describe("Send again (28 Dec)", () => {
    const stuck = { rule: "document_not_taken", title: "Couldn't add Paperless document #52", text: "Dues couldn't reach Paperless.", paperlessId: 52, since: null, claimedBefore: false, adding: false, resend: true, claimantId: null } as unknown as Raw["read"]["nobody"][number];
    const page = () => everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people: [], nobody: [stuck], funds: [] } });
    const click = (el: Element) => run(async () => void (el as HTMLElement).click());
    const again = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>(".nd button")].find((b) => b.textContent === "Send again")!;

    it("a quiet button that asks first (nothing sent), then sends, saying what happened and the next step", async () => {
      calls.again.length = 0;
      againAnswer.refused = false;
      const host = await mount([], page());
      const b = again(host);
      expect(b.className).toBe("tbtn");
      await click(b);
      expect(calls.again).toEqual([[52, false]]);
      expect([...host.querySelectorAll(".nd .also li")].map((l) => l.textContent)).toEqual(["Dues reads Paperless document #52 again."]);
      await click(host.querySelector(".nd [data-go]")!);
      expect(calls.again).toEqual([[52, false], [52, true]]);
      expect(host.querySelector(".nd .nr.res")!.textContent).toBe("Paperless document #52 is sent to Dues again.This note goes once Dues adds it.");
    });

    it("refused: the words why, and nothing asked", async () => {
      againAnswer.refused = true;
      const host = await mount([], page());
      await click(again(host));
      expect(host.querySelector(".nd .also")).toBeNull();
      expect(host.querySelector(".nd")!.textContent).toContain("Paperless document #52 is already in Dues, so nothing was sent.");
      againAnswer.refused = false;
    });
  });
});
