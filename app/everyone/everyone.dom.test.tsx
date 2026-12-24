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

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
type PersonRead = Raw["read"]["people"][number];
const person = (name: string, more: Partial<PersonRead> = {}): PersonRead => ({ claimantId: `c-${name.split(" ")[0].toLowerCase()}`, name, email: `${name.split(" ")[0].toLowerCase()}@example.org`, needs: [], toCheck: 0, waiting: [], ready: [], sent: [], ...more });
const sent = [{ claimId: "c5", label: "2026/December1", fundId: "f-1", bills: 4, total: rs(8240), submittedOn: "2026-12-04" }];
const waiting = [{ expenseId: "e-213", reference: "E-213", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", paidOn: "2026-12-22", paid: rs(4870), waits: rs(4870) }];
const view = (people = [person("Mickey Mouse", { waiting, sent }), person("Blossom", { sent }), person("Goofy")]) =>
  everyoneView({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people, nobody: [], funds: [{ id: "f-1", name: "Makerspace" }] } });

async function mount(open: string[] = []) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement("div"));
  await run(async () => createRoot(host).render(<Everyone view={view()} open={open} />));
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

  it("has no button, field or form besides the bar's account, open or closed", async () => {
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
});
