import { writeFileSync } from "node:fs";
import type { PgBoss } from "pg-boss";

// Heartbeat for the container healthcheck (the image has no shell or curl).
// Touch the file only after pg-boss answers, so "healthy" means the queue database works. `health` (counts that need a
// person, such as write-back jobs failed) goes into the file as JSON and into the log whenever it changes.
let said = "";
export async function beat(boss: Pick<PgBoss, "getQueues">, path = "/tmp/worker-alive", health?: () => Promise<object>) {
  try {
    await boss.getQueues();
    const body = health ? JSON.stringify(await health()) : "";
    writeFileSync(path, body);
    if (body !== said) console.warn(`worker: ${body}`);
    said = body;
    return true;
  } catch (err) {
    console.error("worker: heartbeat skipped", err);
    return false;
  }
}
