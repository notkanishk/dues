// @vitest-environment happy-dom
// "Reminders on this device" against a faked browser push (reminders "Web Push delivery"): the switch shows what Dues has
// stored for the signed-in person, and turning on replaces a subscription made with older keys.
import { act as run } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Reminders } from "./reminders";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const server = { stored: false, subscribed: [] as unknown[] };
vi.mock("./actions", () => ({
  act: async () => ({ ok: true }),
  pushOn: async () => server.stored,
  subscribePush: async (s: unknown) => server.subscribed.push(s) > 0,
  unsubscribePush: async () => true,
}));

const KEY = "AQID"; // base64url of bytes 1, 2, 3
const subscription = (endpoint: string, key: number[]) => ({ endpoint, options: { applicationServerKey: new Uint8Array(key).buffer }, unsubscribe: vi.fn(async () => true), toJSON: () => ({ endpoint }) });
/** A browser with notifications allowed, holding `current` (or no subscription). */
function browser(current: ReturnType<typeof subscription> | null) {
  const pushManager = {
    getSubscription: async () => current,
    subscribe: vi.fn(async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => (current = subscription("https://fcm.googleapis.com/fcm/send/new", [...applicationServerKey]))),
  };
  const reg = { pushManager };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => reg, register: async () => reg, ready: Promise.resolve(reg) } });
  Object.assign(window, { PushManager: class {}, Notification: { permission: "granted", requestPermission: async () => "granted" } });
  return pushManager;
}
async function mount() {
  document.body.replaceChildren();
  await run(async () => createRoot(document.body.appendChild(document.createElement("div"))).render(<Reminders pushKey={KEY} nudgeAt="09:00" say={() => {}} />));
  await run(async () => {});
  return document.querySelector<HTMLInputElement>('input[role="switch"]')!;
}

afterEach(() => {
  server.stored = false;
  server.subscribed.length = 0;
  Reflect.deleteProperty(navigator, "serviceWorker");
});

describe("Reminders on this device", () => {
  it("is off when this browser has a subscription Dues hasn't stored for this person, and on when it has", async () => {
    browser(subscription("https://fcm.googleapis.com/fcm/send/old", [1, 2, 3]));
    expect((await mount()).checked).toBe(false);
    server.stored = true;
    expect((await mount()).checked).toBe(true);
  });

  it("turning on ends a subscription made with another key and stores a new one made with this key", async () => {
    const old = subscription("https://fcm.googleapis.com/fcm/send/old", [9, 9, 9]);
    const pushManager = browser(old);
    const toggle = await mount();
    await run(async () => toggle.click());
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    expect([...pushManager.subscribe.mock.calls[0]![0].applicationServerKey]).toEqual([1, 2, 3]);
    expect(server.subscribed).toEqual([{ endpoint: "https://fcm.googleapis.com/fcm/send/new" }]);
  });
});
