// The Notifier (design §9; reminders "Web Push delivery"): sends a Claimant a push on each device that turned reminders
// on. Hides the VAPID keys, the subscriptions (one row per device) and their pruning. Failing to deliver is never the
// caller's error: nothing in the app depends on a push being seen.
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import webpush from "web-push";
import { pushSubscriptions } from "@/src/db/schema";

/** What a push says; a tap opens url. actions: the buttons beside it (the service worker's `action` names). */
export type Push = { readonly title: string; readonly body: string; readonly url: string; readonly actions?: readonly { readonly action: string; readonly title: string }[] };
/** A device's subscription, as the browser's PushSubscription.toJSON() gives it. */
export type Subscription = { readonly endpoint: string; readonly keys: { readonly p256dh: string; readonly auth: string } };

export type Notifier = {
  notify(claimantId: string, push: Push): Promise<"sent" | "no_subscription">;
  /** False, and nothing stored, unless the endpoint is a browser's push service (`isPushService`). */
  subscribe(claimantId: string, subscription: Subscription): Promise<boolean>;
  unsubscribe(claimantId: string, endpoint: string): Promise<void>;
  /** Whether this device's push is on for this Claimant: its endpoint is stored as theirs. */
  subscribed(claimantId: string, endpoint: string): Promise<boolean>;
};

/** The browsers' push services (FCM, Mozilla autopush, Apple, Windows): the only hosts a push is ever sent to. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /\.notify\.windows\.com$/];
/** An https endpoint on a browser's push service, judged by its name alone: no lookup, so a refusal says nothing of the host. */
export function isPushService(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  return url.protocol === "https:" && url.port === "" && PUSH_HOSTS.some((host) => host.test(url.hostname));
}

export type VapidKeys = { readonly publicKey: string; readonly privateKey: string; readonly subject: string };
type Send = (subscription: Subscription, payload: string) => Promise<unknown>;

/** How long one push service may take to answer. */
const SEND_TIMEOUT_MS = 5000;

/**
 * The Web Push adapter. send: the push service call; `web-push`'s, signed with the keys, unless a test fakes it. A send
 * not answered within timeoutMs counts as not reached.
 */
export function webPush({ db, keys, send, timeoutMs = SEND_TIMEOUT_MS }: { db: NodePgDatabase; keys: VapidKeys; send?: Send; timeoutMs?: number }): Notifier {
  const options = { vapidDetails: keys, TTL: 24 * 3600, timeout: timeoutMs };
  const deliver: Send = send ?? ((s, payload) => webpush.sendNotification(s, payload, options));
  const withTimeout = (p: Promise<unknown>) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
      p.then(resolve, reject).finally(() => clearTimeout(timer));
    });
  return {
    async notify(claimantId, push) {
      const devices = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.claimantId, claimantId));
      const payload = JSON.stringify(push);
      // A person's devices together: one slow device never holds back another.
      const results = await Promise.allSettled(devices.map((d) => withTimeout(deliver({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload))));
      for (const [i, r] of results.entries()) {
        if (r.status === "fulfilled") continue;
        const status = (r.reason as { statusCode?: number }).statusCode;
        // Gone: the browser dropped it, the person turned notifications off there, or it was made with older keys. Anything else may pass.
        if (status === 401 || status === 403 || status === 404 || status === 410) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, devices[i]!.endpoint));
        else console.warn(`push: a device of Claimant ${claimantId} was not reached (${status ?? "no answer"})`);
      }
      return results.some((r) => r.status === "fulfilled") ? "sent" : "no_subscription";
    },
    async subscribe(claimantId, { endpoint, keys: { p256dh, auth } }) {
      if (!isPushService(endpoint)) return false;
      // The same device again (or signed in as someone else now) is one row, the latest Claimant's.
      await db.insert(pushSubscriptions).values({ endpoint, claimantId, p256dh, auth }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { claimantId, p256dh, auth } });
      return true;
    },
    async subscribed(claimantId, endpoint) {
      const [row] = await db.select({ endpoint: pushSubscriptions.endpoint }).from(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.claimantId, claimantId)));
      return !!row;
    },
    async unsubscribe(claimantId, endpoint) {
      await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.claimantId, claimantId)));
    },
  };
}

/** The VAPID keys from the environment, by key name; null (push off) unless all three are set. */
export function vapidKeys(env: Record<string, string | undefined>): VapidKeys | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

/** The app's Notifier, or null: with no VAPID keys push is off, and nothing else changes. */
export function notifierFromEnv(env: Record<string, string | undefined>, db: NodePgDatabase): Notifier | null {
  const keys = vapidKeys(env);
  return keys && webPush({ db, keys });
}
