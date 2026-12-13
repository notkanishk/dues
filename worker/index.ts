import { PgBoss } from "pg-boss";
import { beat } from "./heartbeat";
import { startIntake } from "./intake";

// Worker process: same image as web, separate container. Jobs: intake (paperless documents).
const boss = new PgBoss({ connectionString: process.env.DATABASE_URL });
boss.on("error", (err) => console.error("pg-boss", err));
await boss.start();
console.log("worker: pg-boss started");

await startIntake(boss);
await beat(boss);
const timer = setInterval(() => void beat(boss), 15_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    clearInterval(timer);
    await boss.stop({ graceful: true });
    process.exit(0);
  });
}
