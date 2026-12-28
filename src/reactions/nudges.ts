// The nudges (tasks 5.9, 5.10; document-intake "Needs-description nudge"; reminders "Web Push delivery"): a push after
// Intake logs a payment, and a daily one at each Claimant's own time. Both run on the worker's pg-boss; with push off
// (no Notifier) neither sends, and nothing in the app waits on them.
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgBoss } from "pg-boss";
import type { createBooks } from "@/src/books/books";
import type { Job, LoggedNudge } from "@/src/books/core";
import { claimDailyNudges, sessionActor } from "@/src/claimants/claimants";
import { formatRupees } from "@/src/money/money";
import type { Notifier } from "@/src/notify/notifier";

export const LOGGED_NUDGE = "nudge.logged" satisfies Job["name"];
export const DAILY_NUDGE = "nudge.daily";
/** Home's attention list: where every tap lands. */
const ATTENTION = "/#needs";
const TITLE = "Dues";

/** "₹2,500.00 to Sample Electronics logged. What was it for?", with Add details and Later. */
export async function loggedNudge(notifier: Notifier | null, { claimantId, amount, to }: LoggedNudge) {
  const what = [amount ? formatRupees(amount) : "A payment", to && `to ${to}`].filter(Boolean).join(" ");
  await notifier?.notify(claimantId, {
    title: TITLE,
    body: `${what} logged. What was it for?`,
    url: ATTENTION,
    actions: [
      { action: "open", title: "Add details" },
      { action: "later", title: "Later" },
    ],
  });
}

export type DailyDeps = { readonly db: NodePgDatabase; readonly books: Pick<ReturnType<typeof createBooks>, "items">; readonly notifier: Notifier | null };

/**
 * Each Claimant whose time has passed today gets one push of their own attention items (an admin's too: never another's),
 * or none when there is nothing, and only while they can still sign in: the access their newest live session gives, as
 * the app checks it. One Claimant's failure never stops the others'.
 */
export async function sendDailyNudges({ db, books, notifier }: DailyDeps, now: Date) {
  if (!notifier) return;
  for (const claimantId of await claimDailyNudges(db, now)) {
    try {
      if (!(await sessionActor(db, claimantId, now))) continue; // signed out everywhere, or access lost
      const read = await books.items({ claimantId, roles: ["claimant"], via: "job" }, now, "own");
      const items = read.ok ? read.items : [];
      if (!items.length) continue;
      await notifier.notify(claimantId, { title: TITLE, body: items.length === 1 ? items[0]!.title : `${items.length} things need you`, url: ATTENTION });
    } catch (err) {
      console.error(`daily nudge: Claimant ${claimantId} skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Both queues, in every process that enqueues (Books enqueues the logged nudge in the command's transaction). */
export async function createNudgeQueues(boss: Pick<PgBoss, "createQueue">) {
  // Never retried: a missed nudge is harmless (the item stays in the app). A day late is too late to ask.
  await boss.createQueue(LOGGED_NUDGE, { retryLimit: 0, retentionSeconds: 24 * 3600 });
  await boss.createQueue(DAILY_NUDGE, { retryLimit: 0 });
}

/** The worker side: the daily job once a minute, as of when it runs (a late run catches up), and both queues' jobs. */
export async function startNudges(boss: PgBoss, deps: DailyDeps) {
  await createNudgeQueues(boss);
  await boss.schedule(DAILY_NUDGE, "* * * * *");
  await boss.work<LoggedNudge>(LOGGED_NUDGE, async ([job]) => loggedNudge(deps.notifier, job!.data));
  await boss.work(DAILY_NUDGE, async () => sendDailyNudges(deps, new Date()));
}
