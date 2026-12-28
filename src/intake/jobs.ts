// The intake queue and the paperless webhook (design §11 "paperless webhook", D4; task 3.8). The webhook checks the
// shared secret and enqueues the document; the worker takes one job at a time (PR #56: reads hold one lock per host).
import { timingSafeEqual } from "node:crypto";
import type { PgBoss } from "pg-boss";
import type { DocumentReason } from "@/src/books/books";
import type { Job } from "@/src/books/core";
import type { Paperless } from "@/src/paperless/paperless";
import type { createIntake } from "./intake";

export const INTAKE_QUEUE = "intake" satisfies Job["name"]; // Books enqueues to it too (DeleteExpense)
/** A job that threw past pg-boss's own retries: kept here 60 days, and noted for an admin (runDeadIntakeJob). */
export const INTAKE_DEAD = "intake-dead";
/**
 * outages: how often paperless was unavailable for this document (PAPERLESS_RETRY); absent: none yet. priority: the
 * first job's pg-boss priority, kept by its retries; absent: a job queued before it was carried (pg-boss's default, 0).
 */
export type IntakeJob = { paperlessId: number; attempt: number; outages?: number; priority?: number };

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
  await boss.createQueue(INBOX_SWEEP);
}

/** One waiting intake job per document (the queue's `short` policy); Books' enqueue keys its intake jobs the same. */
export const intakeKey = (paperlessId: number) => `document:${paperlessId}`;

/** pg-boss priority (higher first) of a new document's job: a sweep backlog never delays a new bill. */
export const NEW_BILL_PRIORITY = 1;
/** pg-boss priority of a job the sweep at sign-in queues: below every new bill. */
export const SWEEP_PRIORITY = 0;

/** A document's first job; null when one already waits for it (a repeated webhook). */
export const sendIntake = (boss: Boss, paperlessId: number, priority = NEW_BILL_PRIORITY) =>
  boss.send(INTAKE_QUEUE, { paperlessId, attempt: 1, priority } satisfies IntakeJob, { singletonKey: intakeKey(paperlessId), priority });

/**
 * One job: Intake takes the document; a retry is the next job, `afterMs` later, carrying its attempt and outages
 * (READ_RETRY, PAPERLESS_RETRY). A deferral (the reader signed out) queues nothing: the sweep reads it at the next sign-in.
 * A throw is not an attempt: it reaches pg-boss, which retries the job and then dead-letters it.
 */
export async function runIntakeJob(intake: ReturnType<typeof createIntake>, boss: Boss, job: IntakeJob) {
  const outcome = await intake.handleDocument(job.paperlessId, job.attempt, job.outages ?? 0);
  if (outcome.kind === "retry") {
    const next: IntakeJob = { paperlessId: job.paperlessId, attempt: outcome.attempt, outages: outcome.outages, priority: job.priority };
    await boss.send(INTAKE_QUEUE, next, { startAfter: Math.ceil(outcome.afterMs / 1000), singletonKey: intakeKey(job.paperlessId), priority: job.priority });
  }
  if (outcome.kind === "rejected" || outcome.kind === "parked") console.warn(`intake: document ${job.paperlessId} ${outcome.kind}: ${outcome.reason}`);
  return outcome;
}

/**
 * The sweep (owner H4, 14 Dec 2026), run at worker start: a sign-in (dues-claude-login) recreates the worker, so the
 * reader's signed-out mark is cleared and every document that waited on it is read again, once, as a first read, below new
 * bills. A document taken since is skipped by Intake, so a confirmed Bill is never read again. Still signed out: the first
 * read is refused, the mark is set again and the rest wait again. Accepted (owner, 14 Dec 2026): attempt 1, so a document's
 * read retries (READ_RETRY) start over once per sign-in.
 */
export async function sweepSignedOut(books: { setReaderSignedOut(signedOut: boolean): Promise<void>; queueAwaitingReader(): Promise<number[]> }, boss: Boss) {
  await books.setReaderSignedOut(false);
  for (const paperlessId of await books.queueAwaitingReader()) await sendIntake(boss, paperlessId, SWEEP_PRIORITY);
}

/** The periodic Inbox sweep's queue (design §11 "paperless webhook"): pg-boss's schedule sends one job each run. */
export const INBOX_SWEEP = "inbox-sweep";
/** How often the sweep runs (cron, UTC). */
export const INBOX_SWEEP_CRON = "*/30 * * * *";
/**
 * How long a document waits in paperless's Inbox before the sweep sends it: past paperless's OCR and the webhook's own job.
 * ponytail: a fixed hour; the owner may move it.
 */
export const INBOX_WINDOW_MS = 60 * 60_000;
/**
 * How far back the sweep looks: a lost webhook is always recent, so older Inbox documents (a backlog from before Dues) are
 * never swept into reads, Bills and paperless writes.
 */
export const INBOX_LOOKBACK_MS = 2 * 24 * 3600_000;

/**
 * The Inbox sweep (design §11; task 9.6): a document still in paperless's Inbox past the window, that Dues has neither
 * taken nor noted, goes to Intake as the webhook would have sent it, below new bills. Intake is idempotent on the
 * document, and a job already waiting for it is not doubled (sendIntake's key). A taken one is skipped (a bill stays in the
 * Inbox until it is ready), and so is a noted one: an admin's Send again, or the sign-in sweep, sends that. Paperless
 * unavailable: nothing is sent, and the next run tries again.
 */
export async function sweepInbox(paperless: Pick<Paperless, "listInbox">, books: { documentTaken(paperlessId: number): Promise<boolean>; documentProblem(paperlessId: number): Promise<string | null> }, boss: Boss & Pick<PgBoss, "findJobs">, now: () => Date) {
  const at = now().getTime();
  const listed = await paperless.listInbox(new Date(at - INBOX_LOOKBACK_MS), new Date(at - INBOX_WINDOW_MS));
  // A mismatch's detail names the call, never the token or host (http.ts), so it may be logged.
  if (listed.status !== "ok") return console.warn(`intake: inbox sweep skipped, paperless ${listed.status}${"detail" in listed ? `: ${listed.detail}` : ""}`);
  for (const paperlessId of listed.value)
    if (!(await books.documentTaken(paperlessId)) && (await books.documentProblem(paperlessId)) === null && !(await inIntake(boss, paperlessId)))
      await sendIntake(boss, paperlessId, SWEEP_PRIORITY);
}

/**
 * A document has an intake job waiting or running. The sweep leaves it alone: `short` blocks only a waiting job, so a sweep
 * job sent while one runs would take the slot that job's retry needs, and its caps and backoff would start over.
 */
const inIntake = async (boss: Pick<PgBoss, "findJobs">, paperlessId: number) =>
  (await boss.findJobs(INTAKE_QUEUE, { key: intakeKey(paperlessId) })).some((j) => j.state === "created" || j.state === "retry" || j.state === "active");

/**
 * A job pg-boss gave up on (the dead letter): noted for an admin, never dropped, and logged with the document's number and
 * the error's kind only. Never its message: a database error's message carries the values read from the bill. The whole
 * error stays on the dead job for 60 days, which `intake-resend.js <N> why` prints (whyNotTaken).
 */
export async function runDeadIntakeJob(books: { documentNotTaken(paperlessId: number, reason: DocumentReason): Promise<void> }, job: { data: IntakeJob; sourceOutput: object | null }) {
  const name = (job.sourceOutput as { name?: unknown } | null)?.name;
  const kind = typeof name === "string" && /^\w{1,60}$/.test(name) ? name : "none recorded";
  console.error(`intake: document ${job.data.paperlessId} failed past its retries; an admin sees it. Error kind: ${kind}`);
  await books.documentNotTaken(job.data.paperlessId, "failed");
}

/** The error a document's last dead job kept (60 days), for whoever runs the server; null when none is kept. */
export async function whyNotTaken(boss: Pick<PgBoss, "findJobs">, paperlessId: number) {
  const dead = await boss.findJobs<IntakeJob>(INTAKE_DEAD, { data: { paperlessId } });
  const last = dead.sort((a, b) => b.createdOn.getTime() - a.createdOn.getTime())[0];
  const message = (last?.sourceOutput as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" && message ? message : null;
}

/** A paperless document's number as an operator typed it: a whole positive number, else null. */
export const documentNumber = (text: string | undefined) => (text && /^\s*\d+\s*$/.test(text) && Number(text) > 0 && Number.isSafeInteger(Number(text)) ? Number(text) : null);

/**
 * intake-resend (scripts/intake-resend.ts; books.ts RESEND_COMMAND) and an admin's Send again (Everyone): a document an admin's item says Dues could not take
 * is sent to Intake again once its cause is fixed, as paperless's webhook sent it (the backup once Document Updated calls
 * too, owner P4). Only a
 * document Dues has a note on, and not one taken since; a job already waiting for it is not doubled (sendIntake's key).
 */
export async function resendIntake(books: { documentTaken(paperlessId: number): Promise<boolean>; documentProblem(paperlessId: number): Promise<string | null> }, boss: Boss, paperlessId: number, { dryRun = false } = {}) {
  const doc = `Paperless document #${paperlessId}`;
  if (await books.documentTaken(paperlessId)) return { sent: false, taken: true as const, message: `${doc} is already in Dues, so nothing was sent.` };
  if ((await books.documentProblem(paperlessId)) === null) return { sent: false, message: `Dues has no note on ${doc}, so nothing was sent. Check the number: it is the one in the admin's item.` };
  // An admin's Send again asks first (dryRun): the same checks, nothing sent, and what sending does
  if (dryRun) return { sent: false, would: true as const, message: `Dues reads ${doc} again and tries to add it. If what its note says isn't fixed yet, it stops the same way.` };
  if ((await sendIntake(boss, paperlessId)) === null) return { sent: false, message: `${doc} is already being added, so nothing more was sent.` };
  return { sent: true, message: `${doc} is sent to Dues again; the worker adds it shortly.` };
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
