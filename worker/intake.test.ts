import { randomUUID } from "node:crypto";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { claimants } from "@/src/db/schema";
import { createIntakeQueues, INBOX_SWEEP, INBOX_SWEEP_CRON, INTAKE_DEAD, INTAKE_QUEUE, type IntakeJob, sendIntake, sweepInbox, whyNotTaken } from "@/src/intake/jobs";
import { createWriteBackQueue, WRITE_BACK } from "@/src/reactions/paperless";
import { intakeBooks, startIntake } from "./intake";

// The worker's Books for Intake queue the first-link write-back in LogDocument's own transaction (design D8).

const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schema: "pgboss_intake_test" });
beforeAll(async () => {
  await boss.start();
  await createWriteBackQueue(boss); // as the worker does at start, before Intake
});
afterAll(async () => {
  await boss.stop({ graceful: false });
  await pool.end();
});

const now = () => new Date("2026-12-10T09:00:00.000Z");
let nextId = 8_000_000 + Math.floor(Math.random() * 1_000_000);
async function claimant(): Promise<Actor> {
  const username = `courage-${randomUUID().slice(0, 8)}`;
  const [row] = await db.insert(claimants).values({ sub: `test:${username}`, name: "Courage", email: `${username}@farm.example.org` }).returning({ id: claimants.id });
  return { claimantId: row!.id, roles: ["claimant"], via: "intake" };
}
const invoice = () =>
  ({
    type: "LogDocument",
    paperlessId: nextId++,
    read: { type: "bill", total: { paise: 118000, currency: "INR" }, billDate: "2026-12-03", vendor: "Sample Tools", platform: null, orderRef: null, expenseId: null },
    billNo: "SI-0042",
  }) as const;

describe("Intake's Books (worker)", () => {
  it("a LogDocument that rolls back leaves no setTags job; one that commits leaves exactly one, keyed by the Claimant", async () => {
    const actor = await claimant();
    // The same db, but every transaction rolls back once the command's work is done.
    const rollingBack = Object.create(db, {
      transaction: { value: (run: (tx: unknown) => Promise<unknown>) => db.transaction(async (tx) => { await run(tx); throw new Error("rolled back"); }) },
    });
    await expect(intakeBooks(boss, { db: rollingBack, now }).execute(actor, invoice())).rejects.toThrow("rolled back");
    expect(await boss.findJobs(WRITE_BACK, { key: actor.claimantId })).toEqual([]);
    expect(await boss.findJobs(WRITE_BACK)).toEqual([]);

    const logged = invoice();
    expect(await intakeBooks(boss, { db, now }).execute(actor, logged)).toMatchObject({ ok: true });
    const jobs = await boss.findJobs(WRITE_BACK, { key: actor.claimantId });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toMatchObject({ paperlessId: logged.paperlessId, addTags: ["reimb:ready"], removeTags: ["inbox"] });
  });
});

describe("the intake queue (pg-boss)", () => {
  it("drops a repeated webhook's send while the document's job waits", async () => {
    await createIntakeQueues(boss);
    const id = nextId++;
    expect(await sendIntake(boss, id)).not.toBeNull();
    expect(await sendIntake(boss, id)).toBeNull();
    expect(await boss.findJobs(INTAKE_QUEUE, { key: `document:${id}` })).toHaveLength(1);
    expect(await sendIntake(boss, nextId++)).not.toBeNull(); // another document is its own
  });

  it("the Inbox sweep leaves alone a document whose job is running, so that job's retry keeps its slot", async () => {
    await createIntakeQueues(boss);
    const id = nextId++;
    await sendIntake(boss, id);
    const [running] = await boss.fetch<IntakeJob>(INTAKE_QUEUE, { batchSize: 50 }).then((jobs) => jobs.filter((j) => j.data.paperlessId === id));
    expect(running).toBeDefined();
    const nothingNoted = { documentTaken: async () => false, documentProblem: async () => null };
    await sweepInbox({ listInbox: async () => ({ status: "ok", value: [id] }) }, nothingNoted, boss, () => new Date());
    expect(await boss.findJobs(INTAKE_QUEUE, { key: `document:${id}` })).toHaveLength(1);
    await boss.complete(INTAKE_QUEUE, running!.id);
  });

  it("intake off (no PAPERLESS_*): the Inbox sweep's schedule an earlier start left is removed", async () => {
    await createIntakeQueues(boss);
    await boss.schedule(INBOX_SWEEP, INBOX_SWEEP_CRON);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await startIntake(boss, { NODE_ENV: "test" })).toBeNull();
    } finally {
      warned.mockRestore();
    }
    expect(await boss.getSchedules(INBOX_SWEEP)).toEqual([]);
  });

  it("keeps dead jobs 60 days", async () => {
    await createIntakeQueues(boss);
    expect(await boss.getQueue(INTAKE_DEAD)).toMatchObject({ retentionSeconds: 60 * 24 * 3600, deleteAfterSeconds: 60 * 24 * 3600 });
  });

  it("a dead-lettered job carries the error its last try threw, which runDeadIntakeJob logs", async () => {
    // A queue of its own with no retries, dead-lettering into INTAKE_DEAD as the intake queue does.
    const queue = `intake-dies-${randomUUID().slice(0, 8)}`;
    await createIntakeQueues(boss);
    await boss.createQueue(queue, { deadLetter: INTAKE_DEAD, retryLimit: 0 });
    const id = nextId++;
    await boss.send(queue, { paperlessId: id, attempt: 1 });
    const [job] = await boss.fetch<IntakeJob>(queue);
    await boss.fail(queue, job!.id, new Error(`intake: paperless forbidden for document ${id}`));
    const dead = (await boss.fetch<IntakeJob>(INTAKE_DEAD, { includeMetadata: true, batchSize: 50 })).find((j) => j.data.paperlessId === id);
    expect(dead?.sourceOutput).toMatchObject({ message: `intake: paperless forbidden for document ${id}` });
    // whyNotTaken prints it for whoever runs the server (intake-resend.js <N> why); another document has none.
    expect(await whyNotTaken(boss, id)).toBe(`intake: paperless forbidden for document ${id}`);
    expect(await whyNotTaken(boss, nextId++)).toBeNull();
    await boss.deleteQueue(queue);
  });
});
