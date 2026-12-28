import { and, eq, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgBoss, WorkOptions } from "pg-boss";
import type { Tx } from "@/src/books/books";
import type { Job, SetTags } from "@/src/books/core";
import { bills, claims, documents, expenses } from "@/src/db/schema";
import { intakeKey } from "@/src/intake/jobs";
import { monetary, money } from "@/src/money/money";
import type { Paperless } from "@/src/paperless/paperless";

// Paperless write-back (design §10 Reactions, D8; tasks 3.11, 3.12): after Books commits, each document the job names
// gets the job's tag change and, read from Postgres at run time, its document type, correspondent and custom fields
// (FUNCTIONAL §5). Postgres wins (ADR 0001), so a rerun rewrites the same values: safe to repeat.

const TYPES: Record<string, string> = { invoice: "Invoice", informal: "Informal bill", payment_proof: "Payment proof" };

export type WriteBackDeps = { db: NodePgDatabase; paperless: Paperless };

/** The Reaction. Throws when paperless should be tried again later (or is set up wrong), so the queue retries the job. */
export const writeBack = ({ db, paperless }: WriteBackDeps) =>
  async (job: SetTags): Promise<void> => {
    const except = "exceptBillIds" in job && job.exceptBillIds?.length ? notInArray(bills.id, [...job.exceptBillIds]) : undefined;
    // A deleted Expense's documents lose Dues' fields (clearFields): each written empty.
    const clear = "clearFields" in job && !!job.clearFields;
    const target = "billId" in job ? eq(bills.id, job.billId) : "claimId" in job ? eq(bills.claimId, job.claimId) : "expenseId" in job ? eq(bills.expenseId, job.expenseId) : undefined;
    const rows = target
      ? await db
          .select({ paperlessId: bills.paperlessId, kind: bills.kind, billRef: bills.reference, billNo: bills.billNo, amount: bills.amountPaise, currency: bills.currency, expenseRef: expenses.reference, vendor: expenses.vendor })
          .from(bills)
          .innerJoin(expenses, eq(expenses.id, bills.expenseId))
          // Never a colleague's merged copy (PB3): it shares the Payback's Bill's document, which is the payer's to write.
          .where(and(target, except, isNotNull(bills.paperlessId), isNull(bills.paidBackInto)))
      : [];
    // Payment proofs that are not the Bill (W3 step 3, no Bill row): an Expense's, or the one named; a Bill's or Claim's job has none.
    const proofTarget = "billId" in job || "claimId" in job ? undefined : "expenseId" in job ? eq(documents.expenseId, job.expenseId) : eq(documents.paperlessId, job.paperlessId);
    const proofs = proofTarget
      ? await db
          .select({ paperlessId: documents.paperlessId, expenseRef: expenses.reference })
          .from(documents)
          .innerJoin(expenses, eq(expenses.id, documents.expenseId))
          .where(and(proofTarget, isNull(documents.billId)))
      : [];
    const writes = [
      ...rows.map((row) => ({
        paperlessId: row.paperlessId!,
        addTags: job.addTags,
        type: row.kind ? TYPES[row.kind] : undefined,
        vendor: row.vendor,
        fields: clear
          ? { "Expense ID": null, "Bill ID": null, Amount: null, "Bill no": null }
          : { "Expense ID": row.expenseRef, "Bill ID": row.billRef, Amount: row.amount === null ? null : monetary(money(row.amount, row.currency)!), "Bill no": row.billNo, ...("fields" in job && job.fields) },
      })),
      // Its type and Expense ID only (no correspondent: a hand edit in paperless stays), and never a reimb:* tag: a proof
      // that is not the Bill is never claimed.
      ...proofs.map((p) => ({ paperlessId: p.paperlessId, addTags: job.addTags.filter((t) => !t.startsWith("reimb:")), type: TYPES.payment_proof, vendor: null, fields: { "Expense ID": clear ? null : p.expenseRef } })),
    ];
    for (const { paperlessId, addTags, type, vendor, fields } of writes) {
      const result = await paperless.annotate(paperlessId, { addTags, removeTags: job.removeTags, ...(type && { type }), ...(vendor && { correspondent: vendor }), fields });
      // Deleted in paperless, or hidden from the service account (a missing object-level grant answers the same, task
      // 3.13): no retry brings it back, so the others go on, and the heartbeat counts it.
      if (result.status === "not_found") {
        notFound++;
        console.warn(`paperless write-back: document ${paperlessId} not found, skipped`);
      }
      else if (result.status !== "ok") throw new Error(`paperless write-back to document ${paperlessId}: ${JSON.stringify(result)}`);
    }
  };

// ponytail: counted since the worker started, so a restart resets it; the warnings stay in the log.
let notFound = 0;
/**
 * For the worker heartbeat: failed jobs (pg-boss's queue stats, refreshed by its monitor), Claimants whose write-back a
 * failed job holds back, and documents skipped as not found since start.
 */
export async function writeBackHealth(boss: Pick<PgBoss, "getQueue" | "getBlockedKeys">) {
  const queue = await boss.getQueue(WRITE_BACK);
  // ponytail: getBlockedKeys returns at most its default page of keys; more Claimants blocked at once would read as that page.
  return { writeBack: { failed: queue?.failedCount ?? 0, blockedClaimants: queue ? (await boss.getBlockedKeys(WRITE_BACK)).length : 0, notFound } };
}

export const WRITE_BACK: Extract<Job["name"], "paperless.setTags"> = "paperless.setTags";
/**
 * Backoff from 30 s, doubling (with jitter) to at most an hour between tries, 20 retries: about 15 hours of paperless
 * down before a job fails. Strict order per Claimant: a retag never lands before an earlier one for the same document,
 * and a job that keeps failing (or failed) holds back only its own Claimant's later ones, until someone retries or
 * deletes it. Kept 60 days while waiting (created or in retry), so jobs queued while PAPERLESS_* is unset outlive a
 * long outage.
 */
const QUEUE = { policy: "key_strict_fifo", retryLimit: 20, retryDelay: 30, retryBackoff: true, retryDelayMax: 3600, retentionSeconds: 60 * 24 * 3600 } as const;

/** The Claimant whose books the job retags: its ordering key. */
async function claimantOf(tx: Tx, job: SetTags): Promise<string> {
  const [row] =
    "billId" in job
      ? await tx.select({ id: expenses.claimantId }).from(bills).innerJoin(expenses, eq(expenses.id, bills.expenseId)).where(eq(bills.id, job.billId))
      : "claimId" in job
        ? await tx.select({ id: claims.claimantId }).from(claims).where(eq(claims.id, job.claimId))
        : "expenseId" in job
          ? await tx.select({ id: expenses.claimantId }).from(expenses).where(eq(expenses.id, job.expenseId))
          : await tx.select({ id: documents.claimantId }).from(documents).where(eq(documents.paperlessId, job.paperlessId));
  // ponytail: Books enqueues in the transaction that holds the row, so it is always found; a stray job shares one key.
  return row?.id ?? "unknown";
}

/**
 * Books' `enqueue` (design D8): the job is written in the command's transaction, so it exists exactly when the command
 * commits. The queue must exist first (pg-boss refuses a send to a missing one, failing the command): call
 * `createWriteBackQueue` at start in every process that enqueues.
 */
export const enqueueTo = (boss: PgBoss) => async (tx: Tx, job: Job) => {
  // pg-boss sends positional SQL ($1, $2…); drizzle runs it on the transaction's connection.
  const executeSql = (text: string, values: unknown[] = []) =>
    tx.execute(sql.join(text.split(/\$(\d+)/).map((part, i) => (i % 2 ? sql.param(values[Number(part) - 1]) : sql.raw(part)))));
  // A document's intake job is keyed by the document, as sendIntake keys it (the intake queue must exist: createIntakeQueues);
  // a nudge needs no key (its queue: createNudgeQueues).
  const singletonKey = job.name === "intake" ? intakeKey(job.data.paperlessId) : job.name === "nudge.logged" ? undefined : await claimantOf(tx, job.data);
  await boss.send(job.name, job.data, { singletonKey, db: { executeSql } });
};

/** Makes the queue, or brings an existing one's settings up to date (its policy never changes). */
export async function createWriteBackQueue(boss: PgBoss) {
  const { policy, ...settings } = QUEUE;
  if (await boss.getQueue(WRITE_BACK)) await boss.updateQueue(WRITE_BACK, settings);
  else await boss.createQueue(WRITE_BACK, { policy, ...settings });
}

/** The worker side: makes the queue and runs its jobs, one at a time. A failure is said once, and again when no retries are left. */
export async function startWriteBack(boss: PgBoss, deps: WriteBackDeps, options: WorkOptions = {}) {
  await createWriteBackQueue(boss);
  const run = writeBack(deps);
  await boss.work<SetTags, void, WorkOptions & { includeMetadata: true }>(WRITE_BACK, { ...options, includeMetadata: true }, async ([job]) => {
    try {
      await run(job!.data);
    } catch (err) {
      const last = job!.retryCount >= job!.retryLimit;
      if (job!.retryCount === 0 || last) {
        console.error(`paperless write-back: job ${job!.id} for Claimant ${job!.singletonKey} failed${last ? ", no retries left: it holds back the Claimant's later jobs until retried or deleted" : ", retrying"}: ${err instanceof Error ? err.message : String(err)}`);
      }
      throw err;
    }
  });
}
