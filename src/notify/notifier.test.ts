import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { claimants } from "@/src/db/schema";
import { notifierFromEnv, type Push, type Subscription, webPush } from "./notifier";

// The Web Push adapter (design §9 Notifier; reminders "Web Push delivery") against a real Postgres, with the push service
// faked: one subscription per device, a gone one (404/410) removed, any other failure never the caller's error.

const KEYS = { publicKey: "public", privateKey: "private", subject: "mailto:admin@example.org" };
const PUSH: Push = { title: "Dues", body: "2 things need you", url: "/#needs" };
const device = (): Subscription => ({ endpoint: `https://push.example.org/${randomUUID()}`, keys: { p256dh: "p256dh", auth: "auth" } });
const claimant = async (name: string) => {
  const id = randomUUID();
  await db.insert(claimants).values({ id, sub: randomUUID(), name, email: `${name.toLowerCase()}-${id}@example.org` });
  return id;
};
/** A push service that answers each endpoint with its status (201 unless set), recording what it was sent. */
const service = (status: Record<string, number> = {}) => {
  const sent: { endpoint: string; payload: Push }[] = [];
  const send = async (s: Subscription, payload: string) => {
    sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload) });
    const code = status[s.endpoint] ?? 201;
    if (code >= 400) throw Object.assign(new Error("push refused"), { statusCode: code });
  };
  return { sent, send };
};

let dexter: string;
beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  dexter = await claimant("Dexter");
});
afterAll(() => pool.end());

describe("Web Push Notifier", () => {
  it("sends to every device of the Claimant, and only theirs", async () => {
    const me = await claimant("Dexter");
    const other = await claimant("Mandark");
    const [phone, laptop, theirs] = [device(), device(), device()];
    const push = service();
    const notifier = webPush({ db, keys: KEYS, send: push.send });
    await notifier.subscribe(me, phone);
    await notifier.subscribe(me, laptop);
    await notifier.subscribe(me, phone); // the same device again: still one row
    await notifier.subscribe(other, theirs);
    expect(await notifier.notify(me, PUSH)).toBe("sent");
    expect(push.sent.map((s) => s.endpoint).sort()).toEqual([phone.endpoint, laptop.endpoint].sort());
    expect(push.sent[0]!.payload).toEqual(PUSH);
  });

  it("no subscription: nothing is sent", async () => {
    const push = service();
    expect(await webPush({ db, keys: KEYS, send: push.send }).notify(await claimant("Courage"), PUSH)).toBe("no_subscription");
    expect(push.sent).toEqual([]);
  });

  it("a gone subscription (404 or 410) is removed; another failure keeps it and is never the caller's error", async () => {
    const me = await claimant("Dexter");
    const [gone, missing, busy] = [device(), device(), device()];
    const push = service({ [gone.endpoint]: 410, [missing.endpoint]: 404, [busy.endpoint]: 500 });
    const notifier = webPush({ db, keys: KEYS, send: push.send });
    for (const d of [gone, missing, busy]) await notifier.subscribe(me, d);
    expect(await notifier.notify(me, PUSH)).toBe("no_subscription");
    push.sent.length = 0;
    await notifier.notify(me, PUSH);
    expect(push.sent.map((s) => s.endpoint)).toEqual([busy.endpoint]);
  });

  it("unsubscribe removes only the Claimant's own device", async () => {
    const phone = device();
    const push = service();
    const notifier = webPush({ db, keys: KEYS, send: push.send });
    await notifier.subscribe(dexter, phone);
    await notifier.unsubscribe(await claimant("Mandark"), phone.endpoint);
    expect(await notifier.notify(dexter, PUSH)).toBe("sent");
    await notifier.unsubscribe(dexter, phone.endpoint);
    expect(await notifier.notify(dexter, PUSH)).toBe("no_subscription");
  });

  it("push off: with no VAPID keys there is no Notifier", () => {
    expect(notifierFromEnv({}, db)).toBeNull();
    expect(notifierFromEnv({ VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "k" }, db)).toBeNull();
    expect(notifierFromEnv({ VAPID_PUBLIC_KEY: "p", VAPID_PRIVATE_KEY: "k", VAPID_SUBJECT: "mailto:admin@example.org" }, db)).not.toBeNull();
  });
});
