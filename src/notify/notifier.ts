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
  subscribe(claimantId: string, subscription: Subscription): Promise<void>;
  unsubscribe(claimantId: string, endpoint: string): Promise<void>;
};

export type VapidKeys = { readonly publicKey: string; readonly privateKey: string; readonly subject: string };
type Send = (subscription: Subscription, payload: string) => Promise<unknown>;

/** The Web Push adapter. send: the push service call; `web-push`'s, signed with the keys, unless a test fakes it. */
export function webPush({ db, keys, send }: { db: NodePgDatabase; keys: VapidKeys; send?: Send }): Notifier {
  const options = { vapidDetails: keys, TTL: 24 * 3600 };
  const deliver: Send = send ?? ((s, payload) => webpush.sendNotification(s, payload, options));
  return {
    async notify(claimantId, push) {
      const devices = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.claimantId, claimantId));
      let sent = false;
      for (const d of devices) {
        try {
          await deliver({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(push));
          sent = true;
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // Gone: the browser dropped it, or the person turned notifications off there. Anything else may pass.
          if (status === 404 || status === 410) await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, d.endpoint));
          else console.warn(`push: a device of Claimant ${claimantId} was not reached (${status ?? "no answer"})`);
        }
      }
      return sent ? "sent" : "no_subscription";
    },
    async subscribe(claimantId, { endpoint, keys: { p256dh, auth } }) {
      // The same device again (or signed in as someone else now) is one row, the latest Claimant's.
      await db.insert(pushSubscriptions).values({ endpoint, claimantId, p256dh, auth }).onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { claimantId, p256dh, auth } });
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
