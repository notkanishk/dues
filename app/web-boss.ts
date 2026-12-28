import { PgBoss } from "pg-boss";
import { createIntakeQueues } from "@/src/intake/jobs";
import { createNudgeQueues } from "@/src/reactions/nudges";
import { createWriteBackQueue } from "@/src/reactions/paperless";

// One pg-boss sender per web process, started on first use (the Paperless webhook, an admin's action, a Home answer); a failed start is
// tried again on the next. It only sends: the worker runs the jobs.
let started: Promise<PgBoss> | undefined;
export function webBoss() {
  started ??= (async () => {
    const b = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
    b.on("error", (err) => console.error("pg-boss", err));
    await b.start();
    await createIntakeQueues(b);
    await createWriteBackQueue(b);
    await createNudgeQueues(b);
    return b;
  })().catch((err) => {
    started = undefined;
    throw err;
  });
  return started;
}
