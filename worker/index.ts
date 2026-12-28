import { PgBoss } from "pg-boss";
import { createBooks } from "../src/books/books";
import { db } from "../src/db/index";
import { notifierFromEnv } from "../src/notify/notifier";
import { startNudges } from "../src/reactions/nudges";
import { paperlessFromEnv } from "../src/paperless/http";
import { createWriteBackQueue, enqueueTo, startWriteBack, writeBackHealth } from "../src/reactions/paperless";
import { beat } from "./heartbeat";
import { startIntake } from "./intake";

// Worker process: same image as web, separate container. Runs the Reactions (design §10) and Intake (paperless documents).
const boss = new PgBoss({ connectionString: process.env.DATABASE_URL });
boss.on("error", (err) => console.error("pg-boss", err));
await boss.start();
console.log("worker: pg-boss started");

// Paperless write-back: PAPERLESS_URL (https) and PAPERLESS_TOKEN (the service account's API token). Without them the
// jobs wait in the queue (kept 60 days) and run once both are set.
await createWriteBackQueue(boss);
const paperless = paperlessFromEnv();
if (paperless) {
  await startWriteBack(boss, { db, paperless });
  console.log("worker: paperless write-back started");
} else console.warn("worker: paperless write-back off (PAPERLESS_URL or PAPERLESS_TOKEN unset)");
// Push reminders: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT. Without them push is off: the jobs run and send
// nothing. Before Intake, whose LogDocument enqueues the logged nudge.
const notifier = notifierFromEnv(process.env, db);
await startNudges(boss, { db, books: createBooks({ db, now: () => new Date(), enqueue: enqueueTo(boss) }), notifier });
if (notifier) console.log("worker: push reminders started");
else console.warn("worker: push reminders off (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY or VAPID_SUBJECT unset)");
// After the write-back and nudge queues exist: Intake's LogDocument enqueues to them.
const intakeHealth = await startIntake(boss);

// The heartbeat file and log carry what needs a person: write-back counts (failed, blocked Claimants, not found) and
// whether the bill reader is signed out.
const health = async () => ({ ...(await writeBackHealth(boss)), ...(intakeHealth && { intake: intakeHealth() }) });
await beat(boss, undefined, health);
const timer = setInterval(() => void beat(boss, undefined, health), 15_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    clearInterval(timer);
    await boss.stop({ graceful: true });
    process.exit(0);
  });
}
