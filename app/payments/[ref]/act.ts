// The payment page's one way to change anything (payment spec; briefs 23 Dec, parts 1 and 2). Its own allow-list, exactly
// the page's commands (moving a bill is not among them: owner question open); each checked to touch only the signed-in person's OWN payment (the one in the address) before anything is
// previewed, an admin's included. Then Home's path: preview, fingerprint, execute (previewThenExecute), worded here.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { changesBeyond, previewThenExecute, refsFor, type Word } from "@/app/_home/act";
import type { Books, ExpenseRead } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { AnyCommand } from "@/src/books/books";
import type {
  Actor,
  CancelBill,
  ClaimRefundShortfall,
  CloseExpense,
  CloseOrder,
  CorrectExpense,
  DeleteExpense,
  DetachBill,
  ExpectRefund,
  MarkRefundReceived,
  ReturnBill,
  UndoClaimRefundShortfall,
  UndoCloseOrder,
  UndoDeleteExpense,
} from "@/src/books/core";
import { minus, type Money } from "@/src/money/money";
import { readPayment } from "./load";
import * as W from "./words";

/** Named by its bill only: the page never closes an order by its payment. */
type CloseOrderOfBill = Extract<CloseOrder, { billId: string }>;
type UndoCloseOrderOfBill = Extract<UndoCloseOrder, { billId: string }>;
export type PayUndo = UndoDeleteExpense | UndoCloseOrderOfBill | UndoClaimRefundShortfall;
export type PayCommand =
  | CorrectExpense
  | MarkRefundReceived
  | DeleteExpense
  | CancelBill
  | ReturnBill
  | ExpectRefund
  | DetachBill
  | CloseOrderOfBill
  | ClaimRefundShortfall
  | CloseExpense
  | PayUndo;
/** said: the engine's refusal in the word sheet's words, where it has them. short: a refund just received short, whose shortfall the engine would take as a claim now. */
export type PayResult =
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly HW.Line[]; readonly fingerprint: string }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly HW.Line[]; readonly undo: PayUndo | null; readonly short?: { readonly refundId: string; readonly amount: Money } }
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
  z.object({ type: z.literal("CancelBill"), billId: id }).strict(),
  z.object({ type: z.literal("ReturnBill"), billId: id }).strict(),
  z.object({ type: z.literal("ExpectRefund"), billId: id, amount: rupees, reason: z.enum(["cancelled", "partial"]).optional(), claimAs: z.enum(["net", "full"]).optional() }).strict(),
  z.object({ type: z.literal("DetachBill"), billId: id }).strict(),
  z.object({ type: z.literal("CloseOrder"), billId: id, choice: z.enum(["refund_coming", "claim_without_bill", "not_claiming"]) }).strict(),
  z.object({ type: z.literal("UndoCloseOrder"), billId: id }).strict(),
  z.object({ type: z.literal("ClaimRefundShortfall"), refundId: id }).strict(),
  z.object({ type: z.literal("UndoClaimRefundShortfall"), refundId: id }).strict(),
  // Every choice but "move" (brief: Move to another payment is out until the owner says where to).
  z
    .object({
      type: z.literal("CloseExpense"),
      expenseId: id,
      reason: z.enum(["duplicate", "written_off"]),
      refunds: z.record(id, z.enum(["expected", "written_off"])),
      bills: z.record(id, z.object({ choice: z.enum(["keep", "drop", "leave"]) }).strict()).optional(),
    })
    .strict(),
]);
export const parsePayCommand = (c: unknown): PayCommand | null => {
  const r = COMMAND.safeParse(c);
  return r.success ? (r.data as PayCommand) : null;
};

const said = (command: PayCommand, ref: string, r: { reason: string; field?: string; detail?: string }): PayResult => {
  if (command.type === "UndoDeleteExpense" && r.detail === "claimed") return { ok: false, said: W.REFUSED.undoClaimed(ref) };
  if (command.type === "UndoDeleteExpense" && r.detail === "bill_gone") return { ok: false, said: W.REFUSED.undoGone(ref) };
  if (command.type === "UndoDeleteExpense" && r.reason === "blocked_duplicate") return { ok: false, said: W.REFUSED.undoTaken(ref) };
  if (command.type === "UndoDeleteExpense" && r.detail === "money_back") return { ok: false, said: W.REFUSED.undoMoneyBack(ref) };
  if (r.reason === "locked") return { ok: false, said: W.REFUSED.locked };
  if (command.type === "CloseExpense" && r.reason === "needs_choice") return { ok: false, said: W.CLOSE.answerFirst };
  if (command.type === "CloseExpense" && r.field === "bills") return { ok: false, said: W.CLOSE.tooMuch };
  if (command.type === "ExpectRefund" && r.field === "amount") return { ok: false, said: W.REFUND_COMING.tooMuch };
  return { ok: false };
};

type Events = readonly HW.ChangeEvent[];
type Mine = { readonly id: string; readonly bills: readonly { readonly id: string; readonly kind: string | null; readonly status: string }[] };
/** The events that are the command itself, said by its own result line, never as "This also happens". */
const ITSELF: Partial<Record<PayCommand["type"], readonly HW.ChangeEvent["type"][]>> = {
  CloseOrder: ["ExpectedBillClosedOut"],
  DetachBill: ["BillMoved"],
  ClaimRefundShortfall: ["BillAdded"],
  CloseExpense: ["ExpenseClosed"],
  // an Undo's own reversal runs at once; only what else it changes (a bill off the next claim) asks first
  UndoCloseOrder: ["RemainderWriteOffWithdrawn", "RefundWithdrawn", "BillWithdrawn", "ExpectedBillReopened"],
  UndoClaimRefundShortfall: ["BillWithdrawn"],
};
/**
 * This page's words for what a command does: what you paid and its bill to come said on this payment, the rest as Home
 * says it. "The bill to come" is only this payment's own bill following what you paid (round 3); any other bill's new
 * amount is named: money claimed with no bill as such, a bill by its number and payment.
 */
export function pageLines(command: AnyCommand, events: Events, refs: HW.Refs, tense: HW.Tense, mine: Mine): HW.Line[] {
  const past = tense === "past";
  const paidTo = events.flatMap((e) => (e.type === "ExpenseCorrected" && e.expenseId === mine.id && e.changes.amount?.to ? [e.changes.amount.to.paise] : []))[0];
  const itself = ITSELF[command.type as PayCommand["type"]] ?? [];
  const made = events.find((e) => e.type === "ExpenseLogged");
  return events.flatMap((e): HW.Line[] => {
    if (itself.includes(e.type)) return [];
    switch (e.type) {
      case "BillCancelled":
        // the bill to come, before it is cancelled or (a retry, read after) once it is: no document, never arrived as a bill
        return mine.bills.some((b) => b.id === e.billId && (b.status === "expected" || (b.status === "cancelled" && b.kind === null))) ? [W.PART2.toComeCancelled(past)] : changesBeyond(command, [e], refs, tense);
      case "RefundExpected":
        return [W.PART2.refundExpected(e.amount, past)];
      case "RefundWrittenOff":
      case "RefundWithdrawn":
        return [W.PART2.refundStopped(e.amount, past)];
      case "RemainderWrittenOff":
      case "ExpenseRemainderWrittenOff":
        return [W.PART2.notClaimed(e.amount, refs.expense(e.expenseId))];
      case "RemainderWriteOffWithdrawn":
        return [W.PART2.claimableAgain(e.amount, refs.expense(e.expenseId))];
      case "BillAdded":
        return e.kind === "no_bill" && e.amount ? [W.PART2.noBillAdded(e.amount, past)] : [];
      case "BillWithdrawn":
        return [W.PART2.noBillTaken(e.amount)];
      case "BillLeftOnClaim":
        return [W.PART2.leftOnClaim(refs.bill(e.billId), past)];
      case "ClaimedOnSentLine":
        return [W.PART2.sentAlready(e.amount, refs.bill(e.billId), e.sentLine)];
      case "SharedBillReturned":
        return [W.PART2.sharedReturned(refs.bill(e.billId), past)];
      case "ExpenseLogged":
        if (command.type === "DetachBill") return [W.PART2.ownPayment(refs.bill(command.billId), made ? refs.expense(made.expenseId) : null, past)];
        break;
    }
    if (e.type === "ExpenseCorrected") return e.changes.amount?.to ? [W.paidChange(e.changes.amount.from, e.changes.amount.to)] : [];
    if (e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") {
      // this payment's own bill to come: following what you paid, or lowered by a part of it cancelled (part 2)
      if (e.expenseId === mine.id && (e.amount.paise === paidTo || (paidTo === undefined && mine.bills.some((b) => b.id === e.billId && b.status === "expected")))) return [W.billToCome(e.amount, past)];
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

/** What a command acts on: its bill, refund or payment. */
const target = (c: AnyCommand) => ("billId" in c ? c.billId : "refundId" in c ? c.refundId : "expenseId" in c ? c.expenseId : null);
/** The command a key already ran is this one's, on the same bill, refund or payment (its fields may differ: typed since). */
const sameAction = (was: AnyCommand, now: PayCommand) => was.type === now.type && target(was) === target(now);
/** Every bill and refund a command names is on this payment (an admin's too: own only). */
const onThis = (c: PayCommand, e: ExpenseRead) =>
  ("billId" in c ? e.bills.some((b) => b.id === c.billId) : true) &&
  ("refundId" in c ? e.refunds.some((r) => r.id === c.refundId) : true) &&
  (c.type !== "CloseExpense" || (Object.keys(c.refunds).every((id) => e.refunds.some((r) => r.id === id)) && Object.keys(c.bills ?? {}).every((id) => e.bills.some((b) => b.id === id))));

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
  if (!onThis(command, e)) return { ok: false };
  const refund = "refundId" in command ? e.refunds.find((r) => r.id === command.refundId) : undefined;
  const after: Finish = {
    ref,
    by: e.vendor ?? e.payee,
    expected: refund?.amount ?? null,
    refund: refund ?? null,
    status: async () => (await readPayment(books, actor, ref, ctx.profile, ctx.now, { offers: false }))?.status.text ?? [HW.NOTHING],
    short: async (refundId) => (await books.preview(actor, { type: "ClaimRefundShortfall", refundId })).ok,
  };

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
type Finish = {
  readonly ref: string;
  readonly by: string | null;
  readonly expected: Money | null;
  readonly refund: ExpenseRead["refunds"][number] | null;
  readonly status: () => Promise<HW.Line>;
  /** Whether the engine would take this refund's shortfall as a claim now. */
  readonly short: (refundId: string) => Promise<boolean>;
};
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
      const lines = [run(W.cameBack(got, command.refundedOn), ...(less ? [W.keptBack(less, f.by, f.ref, true)] : []), ...past, await f.status())];
      // "Claim the ₹20.00" only while the engine would take it (once per refund)
      return { ok: true, state: "done", lines, undo: null, ...(less && (await f.short(command.refundId)) && { short: { refundId: command.refundId, amount: less } }) };
    }
    case "CorrectExpense":
      return { ok: true, state: "done", lines: [[W.SHEET.changed], ...past, notSaved ?? [HW.NOTHING]], undo: null };
    case "CloseExpense": {
      const closed = events.some((x) => x.type === "ExpenseClosed");
      // kept bills hold it open: it is changed, not closed, and the status says what is next
      return { ok: true, state: "done", lines: [closed ? W.CLOSE.closed(f.ref) : [W.SHEET.changed], ...past, closed ? [HW.NOTHING] : await f.status()], undo: null };
    }
    case "ClaimRefundShortfall": {
      const r = f.refund!;
      const short = minus(r.amount, r.receivedAmount ?? r.amount);
      return { ok: true, state: "done", lines: [run(W.SHORT_CLAIMED.line(short), ...past, await f.status())], undo: { type: "UndoClaimRefundShortfall", refundId: command.refundId } };
    }
    case "UndoCloseOrder":
    case "UndoClaimRefundShortfall":
      return { ok: true, state: "done", lines: [run([W.UNDONE], ...past, await f.status())], undo: null };
    case "CloseOrder":
      return { ok: true, state: "done", lines: [run(...past, await f.status())], undo: { type: "UndoCloseOrder", billId: command.billId } };
    case "CancelBill":
    case "ReturnBill":
    case "ExpectRefund":
    case "DetachBill":
      return { ok: true, state: "done", lines: [run(...past, await f.status())], undo: null };
  }
}
