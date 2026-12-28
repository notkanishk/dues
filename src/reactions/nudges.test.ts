import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks } from "@/src/books/books";
import type { Actor, Job } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { claimants } from "@/src/db/schema";
import { recordingNotifier } from "@/test/notifier-fake";
import { LOGGED_NUDGE, loggedNudge, sendDailyNudges } from "./nudges";

// The nudges through the recording Notifier (task 5.9; document-intake "Needs-description nudge"; reminders "Web Push
// delivery"; identity-access "Notification preferences"), against a real Postgres.

// A minute of its own each run, never 09:00 (the default): the shared test database keeps every earlier run's Claimants,
// who would all be due again at a fixed time.
const MINUTE = (540 + randomInt(1, 1440)) % 1440; // minutes after midnight in Asia/Kolkata
const NOW = new Date(Date.UTC(2026, 10, 25, 0, MINUTE - 330));
const AT = `${String(Math.floor(MINUTE / 60)).padStart(2, "0")}:${String(MINUTE % 60).padStart(2, "0")}`;
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
/** A Claimant whose daily nudge is due at NOW, in Asia/Kolkata. */
const named = async (name: string, roles = ["claimant"], nudgeAt = AT): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org`, timeZone: "Asia/Kolkata", nudgeAt });
  return actor;
};
const device = () => ({ endpoint: `https://push.example.org/${randomUUID()}`, keys: { p256dh: "p256dh", auth: "auth" } });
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
  it("at the Claimant's time in their zone, one push of their own items links to the attention list; not a minute later", async () => {
    const [dexter, mickey] = [await named("Dexter"), await named("Mickey", ["claimant", "admin"])];
    const { notifier, sent } = recordingNotifier();
    for (const a of [dexter, mickey]) await notifier.subscribe(a.claimantId, device());
    await undescribed(dexter);
    await undescribed(dexter);
    await sendDailyNudges({ db, books, notifier }, NOW);
    // Mickey is an admin with nothing of his own: Dexter's items are never his nudge.
    expect(sent).toEqual([{ claimantId: dexter.claimantId, push: { title: "Dues", body: "2 payments need a description", url: "/#needs" } }]);
    await sendDailyNudges({ db, books, notifier }, new Date(NOW.getTime() + 60_000));
    expect(sent).toHaveLength(1);
  });

  it("nothing to say: no attention item, no push", async () => {
    const courage = await named("Courage");
    const { notifier, sent } = recordingNotifier();
    await notifier.subscribe(courage.claimantId, device());
    await sendDailyNudges({ db, books, notifier }, NOW);
    expect(sent.filter((s) => s.claimantId === courage.claimantId)).toEqual([]);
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
