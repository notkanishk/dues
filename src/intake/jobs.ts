// The intake queue and the paperless webhook (design §11 "paperless webhook", D4; task 3.8). The webhook checks the
// shared secret and enqueues the document; the worker takes one job at a time (PR #56: reads hold one lock per host).
import { timingSafeEqual } from "node:crypto";
import type { PgBoss } from "pg-boss";
import type { createIntake } from "./intake";

export const INTAKE_QUEUE = "intake";
/** A job that threw past pg-boss's own retries: kept here, and logged, for an admin. */
export const INTAKE_DEAD = "intake-dead";
export type IntakeJob = { paperlessId: number; attempt: number };

type Boss = Pick<PgBoss, "createQueue" | "send">;

/** Both queues, idempotently (pg-boss's create_queue does nothing for one that exists). */
export async function createIntakeQueues(boss: Boss) {
  await boss.createQueue(INTAKE_DEAD);
  // The default expiry (15 minutes) covers one read (3 minutes, READ_TIMEOUT_MS) and a status or canary call waiting on
  // its lock; the worker takes one job at a time, so no job waits on another's lock while active.
  await boss.createQueue(INTAKE_QUEUE, { deadLetter: INTAKE_DEAD });
}

/** A document's first job; one queued per document (singletonKey), and Intake takes a document once whatever comes. */
export const sendIntake = (boss: Boss, paperlessId: number) =>
  boss.send(INTAKE_QUEUE, { paperlessId, attempt: 1 } satisfies IntakeJob, { singletonKey: `document:${paperlessId}` });

/**
 * One job: Intake takes the document; a retry is the next job, `afterMs` later, carrying its attempt (READ_RETRY). A throw
 * is not an attempt: it reaches pg-boss, which retries the job and then dead-letters it.
 */
export async function runIntakeJob(intake: ReturnType<typeof createIntake>, boss: Boss, job: IntakeJob) {
  const outcome = await intake.handleDocument(job.paperlessId, job.attempt);
  if (outcome.kind === "retry")
    await boss.send(INTAKE_QUEUE, { paperlessId: job.paperlessId, attempt: outcome.attempt } satisfies IntakeJob, { startAfter: Math.ceil(outcome.afterMs / 1000) });
  if (outcome.kind === "rejected" || outcome.kind === "parked") console.warn(`intake: document ${job.paperlessId} ${outcome.kind}: ${outcome.reason}`);
  return outcome;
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
