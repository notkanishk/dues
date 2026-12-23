// The payment page's one way to change anything (payment spec; brief 23 Dec). Its own allow-list, exactly the part-1
// commands; each checked to touch only the signed-in person's OWN payment (the one in the address) before anything is
// previewed, an admin's included. Then Home's path: preview, fingerprint, execute (previewThenExecute), worded here.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { changesBeyond, previewThenExecute, refsFor, type Word } from "@/app/_home/act";
import type { Books, ExpenseRead } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { AnyCommand } from "@/src/books/books";
import type { Actor, CorrectExpense, DeleteExpense, MarkRefundReceived, UndoDeleteExpense } from "@/src/books/core";
import { minus, type Money } from "@/src/money/money";
import { readPayment } from "./load";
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
  if (command.type === "UndoDeleteExpense" && r.reason === "blocked_duplicate") return { ok: false, said: W.REFUSED.undoTaken(ref) };
  if (command.type === "UndoDeleteExpense" && r.detail === "money_back") return { ok: false, said: W.REFUSED.undoMoneyBack(ref) };
  if (r.reason === "locked") return { ok: false, said: W.REFUSED.locked };
  return { ok: false };
};

type Events = readonly HW.ChangeEvent[];
type Mine = { readonly id: string; readonly bills: readonly { readonly id: string; readonly kind: string | null; readonly status: string }[] };
/**
 * This page's words for what a command does: what you paid and its bill to come said on this payment, the rest as Home
 * says it. "The bill to come" is only this payment's own bill following what you paid (round 3); any other bill's new
 * amount is named: money claimed with no bill as such, a bill by its number and payment.
 */
export function pageLines(command: AnyCommand, events: Events, refs: HW.Refs, tense: HW.Tense, mine: Mine): HW.Line[] {
  const past = tense === "past";
  const paidTo = events.flatMap((e) => (e.type === "ExpenseCorrected" && e.expenseId === mine.id && e.changes.amount?.to ? [e.changes.amount.to.paise] : []))[0];
  return events.flatMap((e): HW.Line[] => {
    if (e.type === "ExpenseCorrected") return e.changes.amount?.to ? [W.paidChange(e.changes.amount.from, e.changes.amount.to)] : [];
    if (e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") {
      if (e.expenseId === mine.id && e.amount.paise === paidTo) return [W.billToCome(e.amount, past)];
      const own = e.expenseId === mine.id ? mine.bills.find((b) => b.id === e.billId) : undefined;
      if (own?.kind === "no_bill") return [W.noBillChange(refs.billAmount?.(e.billId) ?? null, e.amount, own.status === "claimed" ? null : refs.expense(e.expenseId), past)];
      return [W.billChange(refs.bill(e.billId), refs.expense(e.expenseId), e.amount, past)];
    }
    if (e.type === "DraftClaimRemoved") return [W.draftGone(past)];
    return changesBeyond(command, [e], refs, tense);
  });
}
/** Worded with the payment's own bills named even once it is deleted (Books' refs leave a deleted payment out). */
const wordOn =
  (mine: ExpenseRead): Word =>
  (commands, each, refs, tense) => {
    const named: HW.Refs = { ...refs, bill: (b) => refs.bill(b) ?? mine.bills.find((x) => x.id === b)?.reference ?? null, expense: (x) => refs.expense(x) ?? (x === mine.id ? mine.reference : null) };
    return commands.flatMap((c, i) => pageLines(c, each[i]!.events, named, tense, mine));
  };

/** The command a key already ran is this one's, on the same payment or refund (its fields may differ: typed since). */
const sameAction = (was: AnyCommand, now: PayCommand) =>
  was.type === now.type && ("refundId" in now ? "refundId" in was && was.refundId === now.refundId : "expenseId" in was && was.expenseId === now.expenseId);

export type PayCtx = { readonly profile: { readonly name: string; readonly timeZone: string }; readonly now: Date };

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. ref: the payment in the address,
 * which must be the person's own, open (only Undo on a deleted one) and the one the command names. key: one per action,
 * reused until it succeeds; a key that already ran (its answer lost) says what it did, from what ran, instead of trying again.
 */
export async function payAct(books: Books, actor: Actor, ctx: PayCtx, ref: string, raw: unknown, fingerprint?: string, key?: string): Promise<PayResult> {
  const command = parsePayCommand(raw);
  if (!command) return { ok: false };
  const own = await books.ownExpenseId(actor, ref, { withDeleted: command.type === "DeleteExpense" || command.type === "UndoDeleteExpense" });
  if (!own.ok) return { ok: false };
  if ("expenseId" in command && command.expenseId !== own.id) return { ok: false };
  const read = await books.expense(actor, own.id, { withDeleted: true });
  if (!read.ok) return { ok: false };
  const e = read.expense;
  const word = wordOn(e);
  const refund = command.type === "MarkRefundReceived" ? e.refunds.find((r) => r.id === command.refundId) : undefined;
  if (command.type === "MarkRefundReceived" && !refund) return { ok: false };
  const after: Finish = { ref, by: e.vendor ?? e.payee, expected: refund?.amount ?? null, status: async () => (await readPayment(books, actor, ref, ctx.profile, ctx.now))?.status.text ?? [HW.NOTHING] };

  const seen = key ? await books.keyed(actor, key) : null;
  if (seen && sameAction(seen.command, command)) {
    const was = seen.command as PayCommand;
    const events = seen.result.events;
    const { billAmount: _, ...refs } = await refsFor(books, actor, events); // read after the change: not what it was before
    const past = word([was], [{ events }], refs, "past", null);
    // a field typed since the save that went through was not saved: say which, and the next change goes with a new key
    const differs = was.type === "CorrectExpense" && command.type === "CorrectExpense" ? (Object.keys(W.FIELD_NAMES) as (keyof typeof W.FIELD_NAMES)[]).filter((k) => !isDeepStrictEqual(was[k], command[k])) : [];
    return done(was, events, past, after, differs.length ? HW.notSaved(differs.map((k) => W.FIELD_NAMES[k])) : null);
  }
  // Closed, settled and deleted payments are a record: nothing runs on them but the Undo of a Delete.
  if (command.type === "UndoDeleteExpense" ? e.status !== "deleted" : e.status === "deleted" || e.status === "closed" || e.status === "settled") return { ok: false };
  // Undo runs only after this page's own Delete, and only when that Delete offered it (restores exactly), as stored.
  if (command.type === "UndoDeleteExpense") {
    const was = await books.keyedDelete(actor, e.id);
    if (!was) return { ok: false };
    if (!undoable(was)) return { ok: false, said: W.REFUSED.undoNotExact(ref) };
  }

  const less = refund && command.type === "MarkRefundReceived" && command.amount && command.amount.paise < refund.amount.paise ? minus(refund.amount, command.amount) : null;
  const extra = less ? [W.keptBack(less, after.by, ref, false)] : [];
  const ran = await previewThenExecute(books, actor, [command], fingerprint, key, extra, null, word);
  if (ran.state === "refused") return said(command, ref, ran);
  if (ran.state === "preview") return { ok: true, ...ran };
  return done(command, ran.events, ran.past, after, null);
}

/** A Delete Undo restores exactly: it did nothing but delete (a bill off the next claim, a next claim gone, are not brought back). */
const undoable = (events: Events) => events.every((e) => e.type === "ExpenseDeleted");
type Finish = { readonly ref: string; readonly by: string | null; readonly expected: Money | null; readonly status: () => Promise<HW.Line> };
/**
 * The result in the past tense, ending with the next step. Undo only for a Delete it restores exactly: one that did
 * nothing but delete (a bill off the next claim, a next claim gone, are not brought back).
 */
async function done(command: PayCommand, events: Events, past: readonly HW.Line[], f: Finish, notSaved: HW.Line | null): Promise<PayResult> {
  const run = (...l: HW.Line[]): HW.Line => l.flatMap((x, i) => (i ? [" ", ...x] : [...x]));
  switch (command.type) {
    case "DeleteExpense": {
      return { ok: true, state: "done", lines: [run(W.deleted(f.ref), ...past, [HW.NOTHING])], undo: undoable(events) ? { type: "UndoDeleteExpense", expenseId: command.expenseId } : null };
    }
    case "UndoDeleteExpense":
      return { ok: true, state: "done", lines: [run(W.restored(f.ref), ...past)], undo: null };
    case "MarkRefundReceived": {
      const got = command.amount ?? f.expected!;
      const less = f.expected && got.paise < f.expected.paise ? minus(f.expected, got) : null;
      // ends with the payment's status as the engine now gives it: a shortfall is never followed by "Nothing for you to do."
      return { ok: true, state: "done", lines: [run(W.cameBack(got, command.refundedOn), ...(less ? [W.keptBack(less, f.by, f.ref, true)] : []), ...past, await f.status())], undo: null };
    }
    case "CorrectExpense":
      return { ok: true, state: "done", lines: [[W.SHEET.changed], ...past, notSaved ?? [HW.NOTHING]], undo: null };
  }
}
