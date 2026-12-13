import { and, eq, isNotNull, notInArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgBoss, WorkOptions } from "pg-boss";
import type { Tx } from "@/src/books/books";
import type { Job, SetTags } from "@/src/books/core";
import { bills, expenses } from "@/src/db/schema";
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
    const target = "billId" in job ? eq(bills.id, job.billId) : "claimId" in job ? eq(bills.claimId, job.claimId) : eq(bills.expenseId, job.expenseId);
    const rows = await db
      .select({ paperlessId: bills.paperlessId, kind: bills.kind, billRef: bills.reference, billNo: bills.billNo, amount: bills.amountPaise, currency: bills.currency, expenseRef: expenses.reference, vendor: expenses.vendor })
      .from(bills)
      .innerJoin(expenses, eq(expenses.id, bills.expenseId))
      .where(and(target, except, isNotNull(bills.paperlessId)));
    for (const row of rows) {
      const result = await paperless.annotate(row.paperlessId!, {
        addTags: job.addTags,
        removeTags: job.removeTags,
        ...(row.kind && TYPES[row.kind] && { type: TYPES[row.kind] }),
        ...(row.vendor && { correspondent: row.vendor }),
        fields: {
          "Expense ID": row.expenseRef,
          "Bill ID": row.billRef,
          Amount: row.amount === null ? null : `${row.currency}${(row.amount / 100).toFixed(2)}`,
          "Bill no": row.billNo,
          ...("fields" in job && job.fields),
        },
      });
      // Deleted in paperless (or hidden from the service account, task 3.13): no retry brings it back, so the others go on.
      if (result.status === "not_found") console.warn(`paperless write-back: document ${row.paperlessId} not found, skipped`);
      else if (result.status !== "ok") throw new Error(`paperless write-back to document ${row.paperlessId}: ${JSON.stringify(result)}`);
    }
  };

export const WRITE_BACK: Job["name"] = "paperless.setTags";
/**
 * Backoff from 30 s, doubling (with jitter) to at most an hour between tries, 20 retries: about 15 hours of paperless
 * down before a job fails. Strict order under one key: a retag never lands before an earlier one for the same document.
 * ponytail: one key for every job, so a failed job holds back all later ones until someone retries or deletes it (a
 * missing custom field fails them all anyway); per-Claimant keys if that ever matters.
 */
const QUEUE = { policy: "key_strict_fifo", retryLimit: 20, retryDelay: 30, retryBackoff: true, retryDelayMax: 3600 } as const;
const KEY = "paperless";

/**
 * Books' `enqueue` (design D8): the job is written in the command's transaction, so it exists exactly when the command
 * commits. The queue must exist first (pg-boss refuses a send to a missing one, failing the command): call
 * `createWriteBackQueue` at start in every process that enqueues.
 */
export const enqueueTo = (boss: PgBoss) => async (tx: Tx, job: Job) => {
  // pg-boss sends positional SQL ($1, $2…); drizzle runs it on the transaction's connection.
  const executeSql = (text: string, values: unknown[] = []) =>
    tx.execute(sql.join(text.split(/\$(\d+)/).map((part, i) => (i % 2 ? sql.param(values[Number(part) - 1]) : sql.raw(part)))));
  await boss.send(job.name, job.data, { singletonKey: KEY, db: { executeSql } });
};

export async function createWriteBackQueue(boss: PgBoss) {
  if (!(await boss.getQueue(WRITE_BACK))) await boss.createQueue(WRITE_BACK, QUEUE);
}

/** The worker side: makes the queue and runs its jobs, one at a time. */
export async function startWriteBack(boss: PgBoss, deps: WriteBackDeps, options: WorkOptions = {}) {
  await createWriteBackQueue(boss);
  const run = writeBack(deps);
  await boss.work<SetTags>(WRITE_BACK, options, async ([job]) => run(job!.data));
}

