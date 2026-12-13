import { PgBoss } from "pg-boss";
import { db } from "../src/db/index";
import { paperlessHttp } from "../src/paperless/http";
import { createWriteBackQueue, startWriteBack, writeBackHealth } from "../src/reactions/paperless";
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
const { PAPERLESS_URL, PAPERLESS_TOKEN } = process.env;
if (PAPERLESS_URL && PAPERLESS_TOKEN) {
  await startWriteBack(boss, { db, paperless: paperlessHttp({ baseUrl: PAPERLESS_URL, token: PAPERLESS_TOKEN }) });
  console.log("worker: paperless write-back started");
} else console.warn("worker: paperless write-back off (PAPERLESS_URL or PAPERLESS_TOKEN unset)");
// After the write-back queue exists: Intake's LogDocument enqueues to it.
await startIntake(boss);

// The heartbeat file and log carry the write-back counts that need a person (failed, blocked Claimants, not found).
const health = () => writeBackHealth(boss);
await beat(boss, undefined, health);
const timer = setInterval(() => void beat(boss, undefined, health), 15_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    clearInterval(timer);
    await boss.stop({ graceful: true });
    process.exit(0);
  });
}
