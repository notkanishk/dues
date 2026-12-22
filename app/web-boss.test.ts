import { PgBoss } from "pg-boss";
import { afterAll, expect, test } from "vitest";
import { WRITE_BACK } from "@/src/reactions/paperless";
import { webBoss } from "./web-boss";

afterAll(async () => (await webBoss()).stop({ graceful: false }));

// Home's answers enqueue write-backs from the web process; pg-boss refuses a send to a queue that does not exist yet.
test("the web sender makes the write-back queue it sends to", async () => {
  const other = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
  await other.start();
  await other.deleteQueue(WRITE_BACK);
  await other.stop({ graceful: false });

  const boss = await webBoss();
  expect(await boss.getQueue(WRITE_BACK)).toBeTruthy();
});
