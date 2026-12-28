// @vitest-environment happy-dom
// Signing out turns this device's reminders off (reminders "Web Push delivery"): the browser's subscription ends and its
// row is removed, before the sign-out form goes.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignOutPush } from "./sign-out-push";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const removed: string[] = [];
vi.mock("./settings/actions", () => ({ unsubscribePush: async (endpoint: string) => removed.push(endpoint) > 0 }));

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/courage-phone";
/** The page with the sign-out form; resolves once the form is really sent. */
async function signOut() {
  document.body.replaceChildren();
  await run(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(<SignOutPush />));
  const form = document.body.appendChild(Object.assign(document.createElement("form"), { method: "post" }));
  form.setAttribute("action", "/auth/sign-out");
  const sent = new Promise<void>((resolve) => vi.spyOn(form, "submit").mockImplementation(() => resolve()));
  form.requestSubmit();
  await sent;
}
const browser = (value: unknown) => Object.defineProperty(navigator, "serviceWorker", { configurable: true, value });

afterEach(() => {
  removed.length = 0;
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("Sign out and this device's push", () => {
  it("ends the browser's subscription and removes it from Dues, then signs out", async () => {
    const unsubscribe = vi.fn(async () => true);
    browser({ getRegistration: async () => ({ pushManager: { getSubscription: async () => ({ endpoint: ENDPOINT, unsubscribe }) } }) });
    await signOut();
    expect(removed).toEqual([ENDPOINT]);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("no push on this device: signs out as before", async () => {
    browser({ getRegistration: async () => undefined });
    await signOut();
    expect(removed).toEqual([]);
  });
});
