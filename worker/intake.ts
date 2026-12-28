import type { PgBoss } from "pg-boss";
import { createBooks, type Deps } from "@/src/books/books";
import { db } from "@/src/db";
import { createIntake } from "@/src/intake/intake";
import { claimantsForPaperlessUser } from "@/src/claimants/claimants";
import { createIntakeQueues, INBOX_SWEEP, INBOX_SWEEP_CRON, INTAKE_DEAD, INTAKE_QUEUE, type IntakeJob, runDeadIntakeJob, runIntakeJob, sweepInbox, sweepSignedOut } from "@/src/intake/jobs";
import { paperlessFromEnv } from "@/src/paperless/http";
import { claudeCli } from "@/src/reading/claude-cli";
import { defaultPageTextConfig, pageText, type PageText } from "@/src/reading/page-text";
import { enqueueTo } from "@/src/reactions/paperless";
import { reader } from "@/src/reading/read";
import { createReadings } from "@/src/reading/store";

/**
 * Books for Intake: LogDocument queues the write-back (paperless.setTags) for a linked Bill in its own transaction,
 * keyed by the Claimant. The queue must exist first (`createWriteBackQueue`, worker/index.ts).
 */
export const intakeBooks = (boss: PgBoss, deps: Omit<Deps, "enqueue">) => createBooks({ ...deps, enqueue: enqueueTo(boss) });

// The intake worker (tasks 3.7, 3.8; PR #56): one reader per process, one job at a time. Returns the heartbeat's intake
// health (the reader signed out, so documents wait for dues-claude-login), or null while intake is off.
export async function startIntake(boss: PgBoss, env = process.env): Promise<(() => { reader: "ok" | "signed_out" }) | null> {
  const paperless = paperlessFromEnv(env);
  if (!paperless) {
    console.warn("worker: intake off; set PAPERLESS_URL and PAPERLESS_TOKEN to read documents");
    await boss.unschedule(INBOX_SWEEP); // an earlier start's schedule would send sweep jobs no worker takes
    return null;
  }
  const now = () => new Date();
  const books = intakeBooks(boss, { db, now });
  const billReader = reader(claudeCli()); // signed out stays signed out in this process until dues-claude-login recreates it
  const intake = createIntake({
    books,
    claimantsFor: (email) => claimantsForPaperlessUser(db, email),
    paperless,
    reader: billReader,
    readings: createReadings(db),
    pageText: await textLayers(),
    now,
  });
  await createIntakeQueues(boss);
  await sweepSignedOut(books, boss); // a sign-in recreates this worker: read once what waited on the signed-out reader
  // One job at a time: reads take a lock on the run base, and a job queued behind it must not expire waiting (PR #56).
  await boss.work<IntakeJob>(INTAKE_QUEUE, { localConcurrency: 1, batchSize: 1 }, async ([job]) => runIntakeJob(intake, boss, job!.data));
  await boss.work<IntakeJob, unknown, { batchSize: 1; includeMetadata: true }>(INTAKE_DEAD, { batchSize: 1, includeMetadata: true }, async ([job]) => runDeadIntakeJob(books, job!));
  // A lost webhook: every INBOX_SWEEP_CRON, what is still in paperless's Inbox past the window goes to Intake (design §11).
  await boss.schedule(INBOX_SWEEP, INBOX_SWEEP_CRON);
  await boss.work(INBOX_SWEEP, async () => sweepInbox(paperless, books, boss, now));
  console.log("worker: intake started");
  return () => ({ reader: billReader.signedOut ? "signed_out" : "ok" });
}

/**
 * The PDF text layer (PDFium, a WASM file beside the bundle). Loaded lazily: without it the worker still reads, from the
 * page images alone, and says so once.
 */
async function textLayers(): Promise<PageText> {
  try {
    const { fromConfig } = await import("@/src/reading/pdfium-text-layer");
    return pageText(fromConfig(defaultPageTextConfig));
  } catch (err) {
    console.warn("worker: no PDF text layer (PDFium missing); bills are read from their images alone", err);
    return { read: async () => ({ status: "unavailable", reason: "unsupported" }) };
  }
}
