// The payment page's one way to change anything (payment spec; brief 23 Dec). Its own allow-list, exactly the part-1
// commands; each checked to touch only the signed-in person's OWN payment (the one in the address) before anything is
// previewed, an admin's included. Then Home's path: preview, fingerprint, execute (previewThenExecute), worded here.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { changesBeyond, previewThenExecute, refsFor } from "@/app/_home/act";
import type { Books } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { Actor, CorrectExpense, DeleteExpense, MarkRefundReceived, UndoDeleteExpense } from "@/src/books/core";
import { minus, type Money } from "@/src/money/money";
import * as W from "./words";

export type PayCommand = CorrectExpense | MarkRefundReceived | DeleteExpense | UndoDeleteExpense;
/** said: the engine's refusal in the word sheet's words, where it has them. */
export type PayResult =
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly HW.Line[]; readonly fingerprint: string }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly HW.Line[]; readonly undo: UndoDeleteExpense | null }
  | { readonly ok: false; readonly said?: string };

const id = z.string().min(1).max(64);
const rupees = z.object({ paise: z.number().int(), currency: z.literal("INR") });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** The client's commands are a hope, not a check: only these shapes, and only on the person's own payment, reach Books. */
const COMMAND = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("CorrectExpense"),
    expenseId: id,
    amount: rupees.optional(),
    payee: z.string().max(500).nullable().optional(),
    paidOn: date.optional(),
    whatFor: z.string().max(500).nullable().optional(),
    fundId: id.optional(),
    purposeId: id.nullable().optional(),
    paymentMethodId: id.nullable().optional(),
  }).strict(),
  z.object({ type: z.literal("MarkRefundReceived"), refundId: id, refundedOn: date, amount: rupees.optional() }).strict(),
  z.object({ type: z.literal("DeleteExpense"), expenseId: id }).strict(),
  z.object({ type: z.literal("UndoDeleteExpense"), expenseId: id }).strict(),
]);
export const parsePayCommand = (c: unknown): PayCommand | null => {
  const r = COMMAND.safeParse(c);
  return r.success ? (r.data as PayCommand) : null;
};

const said = (command: PayCommand, ref: string, r: { reason: string; detail?: string }): PayResult => {
  if (command.type === "UndoDeleteExpense" && r.detail === "claimed") return { ok: false, said: W.REFUSED.undoClaimed(ref) };
  if (command.type === "UndoDeleteExpense" && r.detail === "bill_gone") return { ok: false, said: W.REFUSED.undoGone(ref) };
  if (r.reason === "locked") return { ok: false, said: W.REFUSED.locked };
  return { ok: false };
};

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. ref: the payment in the address,
 * which must be the person's own and the one the command names. key makes a repeated execute harmless; a key that
 * already ran (its answer lost) says what it did instead of trying again.
 */
export async function payAct(books: Books, actor: Actor, ref: string, raw: unknown, fingerprint?: string, key?: string): Promise<PayResult> {
  const command = parsePayCommand(raw);
  if (!command) return { ok: false };
  const deleting = command.type === "DeleteExpense" || command.type === "UndoDeleteExpense";
  const own = await books.ownExpenseId(actor, ref, { withDeleted: deleting });
  if (!own.ok) return { ok: false };
  let expected: Money | null = null;
  if (command.type === "MarkRefundReceived") {
    const e = await books.expense(actor, own.id);
    const refund = e.ok ? e.expense.refunds.find((r) => r.id === command.refundId) : undefined;
    if (!refund) return { ok: false };
    expected = refund.amount;
  } else if (command.expenseId !== own.id) return { ok: false };

  const seen = key ? await books.keyed(actor, key) : null;
  if (seen && isDeepStrictEqual(seen.command, JSON.parse(JSON.stringify(command)))) {
    const events = seen.result.events;
    const refs = await refsFor(books, actor, events);
    return done(command, ref, expected, changesBeyond(command, events, refs, "past"));
  }
  const ran = await previewThenExecute(books, actor, [command], fingerprint, key);
  if (ran.state === "refused") return said(command, ref, ran);
  if (ran.state === "preview") return { ok: true, ...ran };
  return done(command, ref, expected, ran.past);
}

/** The result in the past tense, ending with the next step; Undo only for Delete (one of the six). */
function done(command: PayCommand, ref: string, expected: Money | null, past: readonly HW.Line[]): PayResult {
  const run = (...l: HW.Line[]): HW.Line => l.flatMap((x, i) => (i ? [" ", ...x] : [...x]));
  switch (command.type) {
    case "DeleteExpense":
      return { ok: true, state: "done", lines: [run(W.deleted(ref), ...past, [HW.NOTHING])], undo: { type: "UndoDeleteExpense", expenseId: command.expenseId } };
    case "UndoDeleteExpense":
      return { ok: true, state: "done", lines: [run(W.restored(ref), ...past)], undo: null };
    case "MarkRefundReceived": {
      const got = command.amount ?? expected!;
      const less = expected && got.paise < expected.paise ? minus(expected, got) : null;
      return { ok: true, state: "done", lines: [run(W.cameBack(got, command.refundedOn, less), ...past, ...(less ? [] : [[HW.NOTHING]]))], undo: null };
    }
    case "CorrectExpense":
      return { ok: true, state: "done", lines: [[W.SHEET.changed], ...past, [HW.NOTHING]], undo: null };
  }
}
