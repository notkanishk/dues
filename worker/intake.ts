import type { PgBoss } from "pg-boss";
import { createBooks, type Deps } from "@/src/books/books";
import { db } from "@/src/db";
import { createIntake } from "@/src/intake/intake";
import { createIntakeQueues, INTAKE_QUEUE, type IntakeJob, runIntakeJob } from "@/src/intake/jobs";
import { paperlessHttp } from "@/src/paperless/http";
import { claudeCli } from "@/src/reading/claude-cli";
import { defaultPageTextConfig, pageText, type PageText } from "@/src/reading/page-text";
import { enqueueTo } from "@/src/reactions/paperless";
import { reader } from "@/src/reading/read";

/**
 * Books for Intake: LogDocument queues the write-back (paperless.setTags) for a linked Bill in its own transaction,
 * keyed by the Claimant. The queue must exist first (`createWriteBackQueue`, worker/index.ts).
 */
export const intakeBooks = (boss: PgBoss, deps: Omit<Deps, "enqueue">) => createBooks({ ...deps, enqueue: enqueueTo(boss) });

// The intake worker (tasks 3.7, 3.8; PR #56): one reader per process, one job at a time.
export async function startIntake(boss: PgBoss, env = process.env) {
  if (!env.PAPERLESS_URL || !env.PAPERLESS_TOKEN) {
    console.warn("worker: intake off; set PAPERLESS_URL and PAPERLESS_TOKEN to read documents");
    return;
  }
  const now = () => new Date();
  const books = intakeBooks(boss, { db, now });
  const intake = createIntake({
    db,
    books,
    paperless: paperlessHttp({ baseUrl: env.PAPERLESS_URL, token: env.PAPERLESS_TOKEN }),
    reader: reader(claudeCli()), // signed out stays signed out in this process until dues-claude-login recreates it
    pageText: await textLayers(),
    now,
  });
  await createIntakeQueues(boss);
  // One job at a time: reads take a lock on the run base, and a job queued behind it must not expire waiting (PR #56).
  await boss.work<IntakeJob>(INTAKE_QUEUE, { localConcurrency: 1, batchSize: 1 }, async ([job]) => runIntakeJob(intake, boss, job!.data));
  console.log("worker: intake started");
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
