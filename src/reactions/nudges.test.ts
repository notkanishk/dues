import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks } from "@/src/books/books";
import type { Actor, Job } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { eq } from "drizzle-orm";
import { claimants, sessions } from "@/src/db/schema";
import { webPush } from "@/src/notify/notifier";
import { recordingNotifier } from "@/test/notifier-fake";
import { LOGGED_NUDGE, loggedNudge, sendDailyNudges } from "./nudges";

// The nudges through the recording Notifier (task 5.9; document-intake "Needs-description nudge"; reminders "Web Push
// delivery"; identity-access "Notification preferences"), against a real Postgres.

// A minute of its own each run, never 09:00 (the default): the shared test database keeps every earlier run's Claimants,
// who would all be due again at a fixed time.
const MINUTE = (540 + randomInt(1, 1440)) % 1440; // minutes after midnight in Asia/Kolkata
const NOW = new Date(Date.UTC(2026, 10, 25, 0, MINUTE - 330));
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const clock = (m: number) => { const at = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`; };
const AT = clock(MINUTE);
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
/** A Claimant whose daily nudge is due at NOW in Asia/Kolkata, signed in (a live session with these roles) unless signedIn is null. */
const named = async (name: string, roles = ["claimant"], nudgeAt = AT, timeZone = "Asia/Kolkata", signedIn: Date | null = NOW): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org`, timeZone, nudgeAt });
  if (signedIn) {
    await db.insert(sessions).values({ tokenHash: randomUUID(), claimantId: actor.claimantId, roles, source: "zitadel", zitadelExpiresAt: new Date(signedIn.getTime() + 3600_000), createdAt: signedIn, lastSeenAt: signedIn });
  }
  return actor;
};
const device = () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, keys: { p256dh: "p256dh", auth: "auth" } });
/**
 * The Web Push Notifier on this database, its push service faked: `to(device)` lists what reached that device. The shared
 * test database keeps earlier runs' Claimants and devices, so a test asks only about its own devices. hang: endpoints
 * that never answer.
 */
const pushService = (hang: readonly string[] = []) => {
  const sent: { endpoint: string; push: unknown }[] = [];
  const send = (s: { endpoint: string }, payload: string) => {
    if (hang.includes(s.endpoint)) return new Promise(() => {});
    sent.push({ endpoint: s.endpoint, push: JSON.parse(payload) });
    return Promise.resolve();
  };
  const notifier = webPush({ db, keys: { publicKey: "public", privateKey: "private", subject: "mailto:admin@example.org" }, send, timeoutMs: 200 });
  return { notifier, to: (d: { endpoint: string }) => sent.filter((s) => s.endpoint === d.endpoint).map((s) => s.push) };
};
/** A payment with no "what for": one Needs description item. */
const undescribed = (actor: Actor) => books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(randomInt(10 ** 9, 2 ** 47)), paidOn: "2026-11-24", payee: "Sample Tools" });

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Nudge after logging", () => {
  it("a payment Intake logged queues the nudge, which reads its amount and payee with Add details and Later", async () => {
    const dexter = await named("Dexter");
    const { notifier, sent } = recordingNotifier();
    await notifier.subscribe(dexter.claimantId, device());
    jobs.length = 0;
    const logged = await books.execute(
      { ...dexter, via: "intake" },
      { type: "LogDocument", paperlessId: randomInt(900_000_000, 999_999_999), read: { type: "payment", amount: rupees(250000), paidOn: "2026-11-24", payee: "Sample Electronics", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() } },
    );
    expect(logged).toMatchObject({ ok: true });
    const nudges = jobs.filter((j) => j.name === LOGGED_NUDGE);
    expect(nudges).toHaveLength(1);
    await loggedNudge(notifier, nudges[0]!.data as never);
    expect(sent).toEqual([
      {
        claimantId: dexter.claimantId,
        push: { title: "Dues", body: "₹2,500.00 to Sample Electronics logged. What was it for?", url: "/#needs", actions: [{ action: "open", title: "Add details" }, { action: "later", title: "Later" }] },
      },
    ]);
  });

  it("a payment logged in the app with its \"what for\" queues no nudge", async () => {
    jobs.length = 0;
    await books.execute(await named("Dexter"), { type: "LogExpense", kind: "shop", amount: rupees(25000), paidOn: "2026-11-24", payee: "Sample Tools", whatFor: "Robotics club" });
    expect(jobs.filter((j) => j.name === LOGGED_NUDGE)).toEqual([]);
  });
});

describe("Daily nudge", () => {
  it("at the Claimant's time in their zone, one push of their own items links to the attention list", async () => {
    const [dexter, mickey] = [await named("Dexter"), await named("Mickey", ["claimant", "admin"])];
    const { notifier, to } = pushService();
    const [hers, his] = [device(), device()];
    await notifier.subscribe(dexter.claimantId, hers);
    await notifier.subscribe(mickey.claimantId, his);
    await undescribed(dexter);
    await undescribed(dexter);
    await sendDailyNudges({ db, books, notifier }, NOW);
    // Mickey is an admin with nothing of his own: Dexter's items are never his nudge.
    expect(to(hers)).toEqual([{ title: "Dues", body: "2 payments need a description", url: "/#needs" }]);
    expect(to(his)).toEqual([]);
  });

  it("not before the time; a late run still sends it; a replay or a later run that day sends nothing", async () => {
    const dexter = await named("Dexter");
    const { notifier, to } = pushService();
    const phone = device();
    await notifier.subscribe(dexter.claimantId, phone);
    await undescribed(dexter);
    await sendDailyNudges({ db, books, notifier }, minutes(-1));
    expect(to(phone)).toEqual([]);
    await sendDailyNudges({ db, books, notifier }, minutes(7)); // the job ran 7 minutes late
    await sendDailyNudges({ db, books, notifier }, minutes(7)); // the same run again
    await sendDailyNudges({ db, books, notifier }, minutes(60));
    expect(to(phone)).toHaveLength(1);
  });

  it("two Claimants in different zones each get theirs at their own time; a zone the runtime doesn't know stops no one", async () => {
    // New York is 10:30 behind Kolkata in November: AT in Kolkata is NY_AT in New York.
    const NY_AT = clock(MINUTE - 630);
    const [dexter, mickey, bad, early] = [
      await named("Dexter"),
      await named("Mickey", ["claimant"], NY_AT, "America/New_York"),
      await named("Courage", ["claimant"], "00:00", "Nowhere/Atlantis"),
      await named("Johnny", ["claimant"], clock(MINUTE - 629), "America/New_York"),
    ];
    const { notifier, to } = pushService();
    const phones = [device(), device(), device(), device()];
    for (const [i, a] of [dexter, mickey, bad, early].entries()) {
      await notifier.subscribe(a.claimantId, phones[i]!);
      await undescribed(a);
    }
    await sendDailyNudges({ db, books, notifier }, NOW);
    expect(phones.map((p) => to(p).length)).toEqual([1, 1, 1, 0]);
  });

  it("only to people who can still sign in: none after sign-out everywhere, an expired session or a lost role", async () => {
    const [out, expired, demoted, still] = [await named("Dexter", ["claimant"], AT, "Asia/Kolkata", null), await named("Mickey"), await named("Courage"), await named("Johnny")];
    await db.update(sessions).set({ zitadelExpiresAt: minutes(-1) }).where(eq(sessions.claimantId, expired.claimantId));
    await db.update(sessions).set({ roles: [] }).where(eq(sessions.claimantId, demoted.claimantId));
    const { notifier, to } = pushService();
    const phones = [device(), device(), device(), device()];
    for (const [i, a] of [out, expired, demoted, still].entries()) {
      await notifier.subscribe(a.claimantId, phones[i]!);
      await undescribed(a);
    }
    await sendDailyNudges({ db, books, notifier }, NOW);
    expect(phones.map((p) => to(p).length)).toEqual([0, 0, 0, 1]);
  });

  it("a push service that never answers doesn't hold back the next Claimant", async () => {
    const [dexter, mickey] = [await named("Dexter"), await named("Mickey")];
    const [hung, phone] = [device(), device()];
    const { notifier, to } = pushService([hung.endpoint]);
    await notifier.subscribe(dexter.claimantId, hung);
    await notifier.subscribe(mickey.claimantId, phone);
    for (const a of [dexter, mickey]) await undescribed(a);
    await sendDailyNudges({ db, books, notifier }, NOW);
    expect(to(phone)).toHaveLength(1);
  });

  it("nothing to say: no attention item, no push", async () => {
    const courage = await named("Courage");
    const { notifier, to } = pushService();
    const phone = device();
    await notifier.subscribe(courage.claimantId, phone);
    await sendDailyNudges({ db, books, notifier }, NOW);
    expect(to(phone)).toEqual([]);
  });

  it("no subscription: no push, and the items still appear in the app", async () => {
    const dexter = await named("Dexter");
    await undescribed(dexter);
    const { notifier, sent } = recordingNotifier();
    await sendDailyNudges({ db, books, notifier }, NOW);
    expect(sent).toEqual([]);
    const items = await books.items(dexter, NOW);
    expect(items.ok && items.items.map((i) => i.rule)).toEqual(["needs_description"]);
  });

  it("push off (no Notifier): neither nudge sends or fails", async () => {
    await undescribed(await named("Dexter"));
    await expect(sendDailyNudges({ db, books, notifier: null }, NOW)).resolves.toBeUndefined();
    await expect(loggedNudge(null, { claimantId: randomUUID(), amount: rupees(100), to: "Sample Tools" })).resolves.toBeUndefined();
  });
});
