// The intake queue and the paperless webhook (design §11 "paperless webhook", D4; task 3.8). The webhook checks the
// shared secret and enqueues the document; the worker takes one job at a time (PR #56: reads hold one lock per host).
import { timingSafeEqual } from "node:crypto";
import type { PgBoss } from "pg-boss";
import type { Job } from "@/src/books/core";
import type { createIntake } from "./intake";

export const INTAKE_QUEUE = "intake" satisfies Job["name"]; // Books enqueues to it too (DeleteExpense)
/** A job that threw past pg-boss's own retries: kept here 60 days, and noted for an admin (runDeadIntakeJob). */
export const INTAKE_DEAD = "intake-dead";
/** outages: how often paperless was unavailable for this document (PAPERLESS_RETRY); absent: none yet. */
export type IntakeJob = { paperlessId: number; attempt: number; outages?: number };

type Boss = Pick<PgBoss, "createQueue" | "send">;

const KEPT = 60 * 24 * 3600;
/**
 * Both queues, idempotently (pg-boss's create_queue does nothing for one that exists, so a queue's policy never changes).
 * `short`: one waiting job per document key, so a repeated webhook's send is dropped while the first waits; a job running
 * leaves room for one more, which Intake then skips as taken.
 */
export async function createIntakeQueues(boss: Boss) {
  await boss.createQueue(INTAKE_DEAD, { retentionSeconds: KEPT, deleteAfterSeconds: KEPT });
  // The default expiry (15 minutes) covers one read (3 minutes, READ_TIMEOUT_MS) and a status or canary call waiting on
  // its lock; the worker takes one job at a time, so no job waits on another's lock while active.
  await boss.createQueue(INTAKE_QUEUE, { policy: "short", deadLetter: INTAKE_DEAD });
}

/** One waiting intake job per document (the queue's `short` policy); Books' enqueue keys its intake jobs the same. */
export const intakeKey = (paperlessId: number) => `document:${paperlessId}`;

/** A document's first job; null when one already waits for it (a repeated webhook). */
export const sendIntake = (boss: Boss, paperlessId: number) =>
  boss.send(INTAKE_QUEUE, { paperlessId, attempt: 1 } satisfies IntakeJob, { singletonKey: intakeKey(paperlessId) });

/**
 * One job: Intake takes the document; a retry is the next job, `afterMs` later, carrying its attempt and outages
 * (READ_RETRY, PAPERLESS_RETRY). A deferral (the reader signed out) queues nothing: the sweep reads it at the next sign-in.
 * A throw is not an attempt: it reaches pg-boss, which retries the job and then dead-letters it.
 */
export async function runIntakeJob(intake: ReturnType<typeof createIntake>, boss: Boss, job: IntakeJob) {
  const outcome = await intake.handleDocument(job.paperlessId, job.attempt, job.outages ?? 0);
  if (outcome.kind === "retry") {
    const next: IntakeJob = { paperlessId: job.paperlessId, attempt: outcome.attempt, outages: outcome.outages };
    await boss.send(INTAKE_QUEUE, next, { startAfter: Math.ceil(outcome.afterMs / 1000), singletonKey: intakeKey(job.paperlessId) });
  }
  if (outcome.kind === "rejected" || outcome.kind === "parked") console.warn(`intake: document ${job.paperlessId} ${outcome.kind}: ${outcome.reason}`);
  return outcome;
}

/**
 * The sweep (owner H4, 14 Dec 2026), run at worker start: a sign-in (dues-claude-login) recreates the worker, so every
 * document that waited on a signed-out reader is read again, once, as a first read. A document taken since is skipped by
 * Intake, so a confirmed Bill is never read again. Still signed out: the first read is refused and the rest wait again.
 * ponytail: attempt 1, so a document deferred mid-retry gets its full READ_RETRY again.
 */
export async function sweepSignedOut(books: { awaitingReader(): Promise<number[]> }, boss: Boss) {
  for (const paperlessId of await books.awaitingReader()) await sendIntake(boss, paperlessId);
}

/** A job pg-boss gave up on (the dead letter): noted for an admin, never dropped; the worker log holds its error. */
export async function runDeadIntakeJob(books: { documentNotTaken(paperlessId: number, reason: string): Promise<void> }, job: IntakeJob) {
  console.error(`intake: document ${job.paperlessId} failed past its retries; an admin sees it`);
  await books.documentNotTaken(job.paperlessId, "failed");
}

/** The header paperless's webhook workflow sends the shared secret in (task 3.13 sets it up). */
export const SECRET_HEADER = "x-dues-webhook-secret";

/**
 * The paperless webhook: 202 once the document is queued. Trusts nothing in the body but the document id, as
 * `document_id` (or `doc_id`) or the `doc_url` paperless's placeholders give (…/documents/<id>/). No secret set: 503.
 */
export async function webhook(request: Request, secret: string | undefined, enqueue: (paperlessId: number) => Promise<unknown>) {
  if (!secret) return new Response(null, { status: 503 });
  const given = Buffer.from(request.headers.get(SECRET_HEADER) ?? "");
  const wanted = Buffer.from(secret);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return new Response(null, { status: 401 });
  const id = documentIdOf(await request.text().catch(() => ""));
  if (!id) return new Response(null, { status: 400 });
  await enqueue(id);
  return new Response(null, { status: 202 });
}

function documentIdOf(body: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const { document_id, doc_id, doc_url } = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
  const raw = document_id ?? doc_id ?? (typeof doc_url === "string" ? /\/documents\/(\d+)\/?(?:[?#].*)?$/.exec(doc_url)?.[1] : undefined);
  const id = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}
