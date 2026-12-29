// The payment page's one way to change anything (payment spec; briefs 23 Dec, parts 1 and 2). Its own allow-list, exactly
// the page's commands; each checked to touch only the signed-in person's OWN payment (the one in the address) before anything is
// previewed, an admin's included. Then Home's path: preview, fingerprint, execute (previewThenExecute), worded here.
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { changeAt, ITSELF as HOME_ITSELF, nameFor, previewThenExecute, refsFor, takes, UNDO_KEEP_WHICH, undoKeepWhich, type Word } from "@/app/_home/act";
import type { Books, ExpenseRead } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { AnyCommand } from "@/src/books/books";
import { BILL_FIELDS, moneyWords, refundedOf } from "@/src/books/core";
import type {
  Actor,
  AddPart,
  AnswerMerge,
  CancelBill,
  ClaimRefundShortfall,
  CloseExpense,
  CloseOrder,
  CorrectExpense,
  CorrectPart,
  DeleteExpense,
  DetachBill,
  ExpectRefund,
  KeepWhich,
  MarkAsPayback,
  MarkRefundReceived,
  MoveBill,
  RemovePart,
  ReturnBill,
  SetBillShare,
  UndoClaimRefundShortfall,
  UndoCloseOrder,
  UndoDeleteExpense,
  UndoKeepWhich,
  UndoMarkAsPayback,
} from "@/src/books/core";
import type { ResolveDuplicate } from "@/src/books/duplicates";
import { minus, type Money } from "@/src/money/money";
import { same } from "@/src/paperless/http";
import type { Paperless } from "@/src/paperless/paperless";
import { sha256Of } from "@/src/books/funds";
import { checkBillFile } from "./bill-file";
import { readPayment } from "./load";
import * as W from "./words";

/** Named by its bill only: the page never closes an order by its payment. */
type CloseOrderOfBill = Extract<CloseOrder, { billId: string }>;
type UndoCloseOrderOfBill = Extract<UndoCloseOrder, { billId: string }>;
/** SetBillShare back to the part said before: the engine's own reverse of a part (owner H3/H4/PS10). */
/** MoveBill back to this payment: the reverse of Move to another payment (owner H2). */
/** RemovePart and AddPart: each the other's reverse (payment parts, D3). */
export type PayUndo = UndoDeleteExpense | UndoCloseOrderOfBill | UndoClaimRefundShortfall | UndoKeepWhich | UndoMarkAsPayback | SetBillShare | MoveBill | AddPart | RemovePart;
export type PayCommand =
  | CorrectExpense
  | CorrectPart
  | MarkRefundReceived
  | DeleteExpense
  | CancelBill
  | ReturnBill
  | ExpectRefund
  | DetachBill
  | MoveBill
  | CloseOrderOfBill
  | ClaimRefundShortfall
  | CloseExpense
  | KeepWhich
  | MarkAsPayback
  | ResolveDuplicate
  | AnswerMerge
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
    kind: z.enum(["online", "shop", "service", "payback"]).optional(),
    orderedBy: z.string().max(200).nullable().optional(),
  }).strict(),
  z.object({ type: z.literal("MarkRefundReceived"), refundId: id, refundedOn: date, amount: rupees.optional() }).strict(),
  z.object({ type: z.literal("DeleteExpense"), expenseId: id }).strict(),
  z.object({ type: z.literal("UndoDeleteExpense"), expenseId: id }).strict(),
  z.object({ type: z.literal("CancelBill"), billId: id }).strict(),
  z.object({ type: z.literal("ReturnBill"), billId: id }).strict(),
  z.object({ type: z.literal("ExpectRefund"), billId: id, amount: rupees, reason: z.enum(["cancelled", "partial"]).optional(), claimAs: z.enum(["net", "full"]).optional() }).strict(),
  z.object({ type: z.literal("DetachBill"), billId: id }).strict(),
  // confirm and was: only a Move's Undo (a move back here, payAct), with the fields that Move unconfirmed and their values
  // and file as seen (the engine refuses it, "changed", once anything changed since)
  z
    .object({
      type: z.literal("MoveBill"),
      billId: id,
      toExpenseId: id,
      confirm: z.array(z.enum(BILL_FIELDS)).nonempty().optional(),
      was: z.object({ values: z.partialRecord(z.enum(BILL_FIELDS), z.union([z.string(), z.number().int(), z.null()])), checksum: z.string().nullable() }).strict().optional(),
    })
    .strict(),
  z.object({ type: z.literal("CloseOrder"), billId: id, choice: z.enum(["refund_coming", "claim_without_bill", "not_claiming"]) }).strict(),
  z.object({ type: z.literal("UndoCloseOrder"), billId: id }).strict(),
  z.object({ type: z.literal("ClaimRefundShortfall"), refundId: id }).strict(),
  z.object({ type: z.literal("UndoClaimRefundShortfall"), refundId: id }).strict(),
  // Home's three questions answered here (owner H3/H4/PS10, 28 Dec)
  z.object({ type: z.literal("KeepWhich"), billId: id, otherId: id, keep: id }).strict(),
  UNDO_KEEP_WHICH,
  z.object({ type: z.literal("ResolveDuplicate"), billId: id, otherId: id, as: z.literal("different") }).strict(),
  z.object({ type: z.literal("MarkAsPayback"), expenseId: id }).strict(),
  // One payment for several bills (task 9.5): its yes or no, on the payment it is asked on
  z.object({ type: z.literal("AnswerMerge"), expenseId: id, answer: z.enum(["merge", "separate"]) }).strict(),
  z.object({ type: z.literal("UndoMarkAsPayback"), expenseId: id }).strict(),
  z.object({ type: z.literal("SetBillShare"), billId: id, share: rupees.nullable() }).strict(),
  // Payment parts (owner P1, 28 Dec): typed (amount and day), or from a payment the person has (fromExpenseId alone)
  z.object({ type: z.literal("AddPart"), expenseId: id, amount: rupees.optional(), paidOn: date.optional(), paymentMethodId: id.nullable().optional(), fromExpenseId: id.optional() }).strict(),
  z.object({ type: z.literal("CorrectPart"), partId: id, amount: rupees.optional(), paidOn: date.optional(), paymentMethodId: id.nullable().optional() }).strict(),
  z.object({ type: z.literal("RemovePart"), partId: id }).strict(),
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
  if (!r.success) return null;
  const d = r.data;
  // AddPart is one of its two shapes, never a mix
  if (d.type === "AddPart" && (d.fromExpenseId ? d.amount || d.paidOn || d.paymentMethodId !== undefined : !d.amount || !d.paidOn)) return null;
  // a Move's Undo carries both, or it is a plain move
  if (d.type === "MoveBill" && !d.confirm !== !d.was) return null;
  return d as PayCommand;
};

const said = (command: PayCommand, ref: string, r: { reason: string; field?: string; detail?: string; keepOther?: true }, e: ExpenseRead, name: string | null): PayResult => {
  if (command.type === "KeepWhich" && r.detail) return { ok: false, said: W.ASK.duplicate.cant(e.bills.some((b) => b.id === (command.keep === command.billId ? command.otherId : command.billId)), r.detail, !!r.keepOther) };
  // the engine gives no detail for a payment not marked (or closed): the page's read tells which
  if (command.type === "UndoMarkAsPayback") return { ok: false, said: W.ASK.payback.cantUndo(name, r.detail ?? (SHUT.has(e.status) ? "closed" : !e.payback ? "not_payback" : undefined)) };
  if (command.type === "UndoDeleteExpense" && r.detail === "claimed") return { ok: false, said: W.REFUSED.undoClaimed(ref) };
  if (command.type === "UndoDeleteExpense" && r.detail === "bill_gone") return { ok: false, said: W.REFUSED.undoGone(ref) };
  if (command.type === "UndoDeleteExpense" && r.reason === "blocked_duplicate") return { ok: false, said: W.REFUSED.undoTaken(ref) };
  if (command.type === "UndoDeleteExpense" && r.detail === "money_back") return { ok: false, said: W.REFUSED.undoMoneyBack(ref) };
  if (command.type === "AnswerMerge" && r.reason === "locked") return { ok: false, said: W.MERGE.locked };
  if (r.reason === "locked") return { ok: false, said: W.REFUSED.locked };
  // its joined parts must come off first, here on this page (Close, Delete; a Keep is worded by the question's own refusal)
  if (command.type === "CloseExpense" && r.detail === "parts") return { ok: false, said: W.PARTS.removeFirst(ref, e.parts.length) };
  if (command.type === "DeleteExpense" && r.detail === "parts") return { ok: false, said: W.PARTS.removeFirstToDelete(ref, e.parts.length) };
  if (command.type === "CloseExpense" && r.reason === "needs_choice") return { ok: false, said: W.CLOSE.answerFirst };
  // a move out of this payment (its Undo, a move back here, is offered only when the engine takes it)
  // a Move's Undo refused: the bill changed since, or confirming it again here needs why you paid more (S4)
  if (command.type === "MoveBill" && command.confirm && r.detail === "changed") return { ok: false, said: W.MOVE.undoChanged };
  if (command.type === "MoveBill" && command.confirm && r.field === "paidMoreReason") return { ok: false, said: W.MOVE.undoPaidMore };
  if (command.type === "MoveBill" && e.bills.some((b) => b.id === command.billId)) return { ok: false, said: refundedOf(e, command.billId).paise > 0 ? W.MOVE.refundStays : W.MOVE.cant };
  if (command.type === "ExpectRefund" && r.field === "amount") return { ok: false, said: W.REFUND_COMING.tooMuch };
  if (command.type === "SetBillShare" && r.detail === "shares_exceed_bill") return { ok: false, said: W.ASK.share.tooMuch };
  if (command.type === "SetBillShare" && r.field === "share") return { ok: false, said: W.ASK.share.bad };
  if (command.type === "ResolveDuplicate" && r.detail === "claimed") return { ok: false, said: W.ASK.duplicate.claimedNow };
  if (command.type === "AnswerMerge" && r.detail === "changed") return { ok: false, said: W.MERGE.changed };
  return { ok: false };
};

/**
 * A Close the engine refuses for its bills (field "bills"), in one sentence per reason (r2, item 8): a choice closeChoices no
 * longer offers for a bill (keep, leave), else the bills kept come to more than is left of the payment (keepAtMost).
 */
async function closeRefused(books: Books, actor: Actor, c: CloseExpense): Promise<PayResult> {
  const asked = await books.closeChoices(actor, c.expenseId, c.reason);
  if (!asked.ok) return { ok: false };
  const chosen = Object.entries(c.bills ?? {});
  for (const [id, { choice }] of chosen) {
    const b = asked.bills.find((x) => x.billId === id);
    if (b && !b.choices.includes(choice)) return choice === "keep" ? { ok: false, said: W.CLOSE.cantKeep(b.reference) } : choice === "leave" ? { ok: false, said: W.CLOSE.cantLeave(b.reference) } : { ok: false };
  }
  return chosen.some(([, x]) => x.choice === "keep") ? { ok: false, said: W.CLOSE.tooMuch } : { ok: false };
}

type Events = readonly HW.ChangeEvent[];
type Mine = { readonly id: string; readonly bills: readonly { readonly id: string; readonly kind: string | null; readonly status: string; readonly amount?: Money | null; readonly claimable?: Money | null }[]; readonly parts?: readonly unknown[]; readonly openAmount?: Money | null };
/** The events that are the command itself, said by its own result line, never as "This also happens". */
const ITSELF: Partial<Record<PayCommand["type"], readonly HW.ChangeEvent["type"][]>> = {
  CloseOrder: ["ExpectedBillClosedOut"],
  DetachBill: ["BillMoved"],
  ClaimRefundShortfall: ["BillAdded"],
  CloseExpense: ["ExpenseClosed"],
  UndoKeepWhich: HOME_ITSELF.UndoKeepWhich,
  UndoMarkAsPayback: ["PaybackMarkUndone"],
  AnswerMerge: ["MergeAnswered"],
  // an Undo's own reversal runs at once; only what else it changes (a bill off the next claim) asks first
  UndoCloseOrder: ["RemainderWriteOffWithdrawn", "RefundWithdrawn", "BillWithdrawn", "ExpectedBillReopened"],
  UndoClaimRefundShortfall: ["BillWithdrawn"],
  // a Move's Undo confirms again what that Move unconfirmed: part of "back exactly", said by its own result line
  MoveBill: ["FieldsConfirmed"],
};
/**
 * This page's words for what a command does: what you paid and its bill to come said on this payment, the rest as Home
 * says it. "The bill to come" is only this payment's own bill following what you paid (round 3); any other bill's new
 * amount is named: money claimed with no bill as such, a bill by its number and payment.
 */
export function pageLines(command: AnyCommand, events: Events, refs: HW.Refs, tense: HW.Tense, mine: Mine): HW.Line[] {
  const past = tense === "past";
  // what you paid now, by whichever command changed it (an edit, or a part added, corrected or removed)
  const paidTo = events.flatMap((e) => (!("expenseId" in e) || e.expenseId !== mine.id ? [] : e.type === "ExpenseCorrected" && e.changes.amount?.to ? [e.changes.amount.to.paise] : (e.type === "PartAdded" || e.type === "PartCorrected" || e.type === "PartRemoved") && e.paid ? [e.paid.to.paise] : []))[0];
  const itself = ITSELF[command.type as PayCommand["type"]] ?? [];
  const made = events.find((e) => e.type === "ExpenseLogged");
  /**
   * A part off or smaller that leaves the bills over what was paid (r2 13): the Open amount after, from the one before and
   * these events (what you paid, less what its bill to come followed). Said only when it added up before.
   */
  const short = (paid: { readonly from: Money; readonly to: Money }): HW.Line[] => {
    const before = mine.openAmount?.paise;
    if (before === undefined || before < 0) return [];
    const followed = events.reduce((n, x) => n + ((x.type === "ExpectedBillReduced" || x.type === "ExpectedBillIncreased") && x.expenseId === mine.id ? x.amount.paise - (mine.bills.find((b) => b.id === x.billId)?.amount?.paise ?? x.amount.paise) : 0), 0);
    const after = before + paid.to.paise - paid.from.paise - followed;
    const bills = mine.bills.filter((b) => b.status !== "cancelled" && b.amount).length;
    return after < 0 ? [W.PARTS.shortNow({ ...paid.to, paise: -after }, bills, past)] : [];
  };
  // A close that keeps bills holds the payment open (r2, item 4): said first, whenever it changes anything
  const kept = command.type === "CloseExpense" ? Object.entries(command.bills ?? {}).filter(([, c]) => c.choice === "keep").map(([id]) => refs.bill(id) ?? "a bill") : [];
  const open = kept.length && events.length && !events.some((e) => e.type === "ExpenseClosed") ? [W.CLOSE.staysOpen(refs.expense(mine.id) ?? "This payment", kept, past)] : [];
  return [...open, ...events.flatMap((e, i): HW.Line[] => {
    if (itself.includes(e.type)) return [];
    switch (e.type) {
      // Different bills with another person's bill: their warning ends too, and they are told (owner, 28 Dec)
      case "DuplicateResolved":
        return e.told ? [[W.ASK.duplicate.told(HW.someone(refs.whose?.(e.told) ?? null), past)]] : [];
      // Payment parts (owner P1, 28 Dec; design section 4): this payment's own words
      case "PartAdded":
        return [...(past ? [] : [W.PARTS.isPaidIn((mine.parts?.length ?? 1) + 1)]), W.paidChange(e.paid.from, e.paid.to)];
      case "PartCorrected":
        return e.paid ? [W.paidChange(e.paid.from, e.paid.to), ...short(e.paid)] : [];
      case "PartRemoved": {
        const back = e.toExpenseId && events.some((x) => x.type === "ExpenseRestored" && x.expenseId === e.toExpenseId);
        return [W.PARTS.comesOff(e.amount, e.paidOn, past), ...(back ? [W.PARTS.ownAgain(refs.expense(e.toExpenseId!))] : e.toExpenseId ? [W.PARTS.ownNew(past)] : []), W.paidChange(e.paid.from, e.paid.to), ...short(e.paid)];
      }
      case "ExpenseDeleted":
        if (command.type === "AnswerMerge") return [W.MERGE.gone(refs.expense(e.expenseId), e.byMoveOf ? refs.bill(e.byMoveOf) : null, past)];
        if (e.partOf) return [W.PARTS.becomes(refs.expense(e.expenseId), past)];
        if (command.type === "DeleteExpense" && e.parts?.length) return [W.PARTS.goWith(e.parts.length + 1, past)];
        break;
      case "BillCancelled":
        if (command.type === "AnswerMerge" && e.expenseId === mine.id) return [W.MERGE.covered(past)];
        // the bill to come, before it is cancelled or (a retry, read after) once it is: no document, never arrived as a bill
        return mine.bills.some((b) => b.id === e.billId && (b.status === "expected" || (b.status === "cancelled" && b.kind === null))) ? [W.PART2.toComeCancelled(past)] : changeAt(command, events, i, refs, tense);
      case "RefundExpected": {
        // claimed in full (O4): outside Dues, never waited for (core outsideDues); on a sent claim, the claim already asks for it
        if (e.reason === "partial" && e.claimAs === "full") {
          if (e.whileSent) return [[moneyWords.refundWhileSent(e)]];
          const b = mine.bills.find((x) => x.id === e.billId);
          return [W.PART2.untracked(b?.claimable ?? b?.amount ?? null, e.amount)];
        }
        return [W.PART2.refundExpected(e.amount, past)];
      }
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
        return [W.PART2.sentAlready(e.amount, e.sentLine)];
      case "SharedBillReturned":
        return [W.PART2.sharedReturned(refs.bill(e.billId), past)];
      case "MarkedAsPayback":
        return [W.ASK.payback.marked(refs.expense(e.expenseId), past)];
      case "BillMoved":
        // a move back here is Undo itself, said by its own result line; a merge's, by the payment it leaves (ExpenseDeleted)
        if ((command.type === "MoveBill" && command.toExpenseId === mine.id) || command.type === "AnswerMerge") return [];
        break;
      case "ExpenseRestored":
        if (command.type === "RemovePart") return []; // said by its PartRemoved line
        break;
      case "ExpenseLogged":
        if (command.type === "RemovePart") return [];
        if (command.type === "DetachBill") return [W.PART2.ownPayment(refs.bill(command.billId), made ? refs.expense(made.expenseId) : null, past)];
        break;
    }
    // the payment a removed part became, as the part stood: said by the PartRemoved line
    // A Kind answer's lines (this payment's payback, the other payments to its payee) are Home's (changeAt)
    if (e.type === "ExpenseCorrected") return [...(e.expenseId === mine.id && e.changes.amount?.to ? [W.paidChange(e.changes.amount.from, e.changes.amount.to)] : []), ...changeAt(command, events, i, refs, tense)];
    // part of a bill to come coming back: word sheet #111, by the amount cancelled ("E-12 waits for ₹100.00 less.")
    if (e.type === "ExpectedBillReduced" && command.type === "ExpectRefund") return [W.waitsLess(refs.expense(e.expenseId), command.amount, past)];
    if (e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") {
      // this payment's own bill to come: following what you paid, or lowered by a part of it cancelled (part 2)
      if (e.expenseId === mine.id && (e.amount.paise === paidTo || (paidTo === undefined && mine.bills.some((b) => b.id === e.billId && b.status === "expected")))) return [W.billToCome(e.amount, past)];
      const own = e.expenseId === mine.id ? mine.bills.find((b) => b.id === e.billId) : undefined;
      if (own?.kind === "no_bill") return [W.noBillChange(refs.billAmount?.(e.billId) ?? null, e.amount, own.status === "claimed" ? null : refs.expense(e.expenseId), past)];
      return [W.billChange(refs.bill(e.billId), refs.expense(e.expenseId), e.amount, past)];
    }
    if (e.type === "DraftClaimRemoved") return [W.draftGone(past)];
    return changeAt(command, events, i, refs, tense);
  })];
}
/** Worded with the payment's own bills named even once it is deleted (Books' refs leave a deleted payment out). */
const wordOn =
  (mine: ExpenseRead, known: Readonly<Record<string, string>> = {}): Word =>
  (commands, each, refs, tense) => {
    const named: HW.Refs = { ...refs, bill: (b) => refs.bill(b) ?? mine.bills.find((x) => x.id === b)?.reference ?? null, expense: (x) => refs.expense(x) ?? (x === mine.id ? mine.reference : (known[x] ?? null)) };
    return commands.flatMap((c, i) => pageLines(c, each[i]!.events, named, tense, mine));
  };

/** What a command acts on: its bill, refund, part or payment. */
const target = (c: AnyCommand) => ("billId" in c ? c.billId : "refundId" in c ? c.refundId : "partId" in c ? c.partId : "expenseId" in c ? c.expenseId : null);
/**
 * The key a command runs under: the page's own, and for Add a part what was asked too (the payment joined, or the typed
 * amount, day and method), so a different part after a lost answer runs, and a retry of the same one replays (r2 2).
 */
const keyOf = (c: PayCommand, key: string | undefined) =>
  key && c.type === "AddPart" ? `${key}:${"fromExpenseId" in c ? c.fromExpenseId : `${c.amount.paise}:${c.paidOn}:${c.paymentMethodId ?? ""}`}` : key;
/** The fields an Edit or a part's sheet may have typed since the save that went through (said "not saved"). */
const typed = (c: PayCommand) => (c.type === "CorrectExpense" ? (Object.keys(W.FIELD_NAMES) as (keyof typeof W.FIELD_NAMES)[]) : c.type === "CorrectPart" ? (["amount", "paidOn", "paymentMethodId"] as const) : []);
/** The command a key already ran is this one's, on the same bill, refund or payment (its fields may differ: typed since). */
const sameAction = (was: AnyCommand, now: PayCommand) => was.type === now.type && target(was) === target(now);
/** Every bill and refund a command names is on this payment (an admin's too: own only); a bill moved away may come back (its Undo). */
const onThis = (c: PayCommand, e: ExpenseRead) =>
  ("billId" in c ? e.bills.some((b) => b.id === c.billId) || (c.type === "MoveBill" && c.toExpenseId === e.id) : true) &&
  ("refundId" in c ? e.refunds.some((r) => r.id === c.refundId) : true) &&
  ("partId" in c ? e.parts.some((p) => p.id === c.partId) : true) &&
  (c.type !== "CloseExpense" || (Object.keys(c.refunds).every((id) => e.refunds.some((r) => r.id === id)) && Object.keys(c.bills ?? {}).every((id) => e.bills.some((b) => b.id === id))));

export type PayCtx = { readonly profile: { readonly name: string; readonly timeZone: string }; readonly now: Date };

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. ref: the payment in the address,
 * which must be the person's own, open (only Undo on a deleted one) and the one the command names. key: one per action,
 * reused until it succeeds; a key that already ran (its answer lost) says what it did, from what ran, instead of trying again.
 */
export async function payAct(books: Books, actor: Actor, ctx: PayCtx, ref: string, raw: unknown, fingerprint?: string, asked?: string): Promise<PayResult> {
  const command = parsePayCommand(raw);
  if (!command) return { ok: false };
  const key = keyOf(command, asked);
  const own = await books.ownExpenseId(actor, ref, { withDeleted: command.type === "DeleteExpense" || command.type === "UndoDeleteExpense" });
  if (!own.ok) return { ok: false };
  const read = await books.expense(actor, own.id, { withDeleted: true });
  if (!read.ok) return { ok: false };
  const e = read.expense;
  if (!onThis(command, e)) return { ok: false };
  // confirm is only ever a Move's Undo: the move back here
  if (command.type === "MoveBill" && command.confirm && command.toExpenseId !== e.id) return { ok: false };
  // The payment a part comes from (Add a part from one) or goes back to (Remove a part that was one): its number, named
  // while it is a part too, and whose bill to come goes with it
  const fromId = command.type === "AddPart" && "fromExpenseId" in command ? command.fromExpenseId : command.type === "RemovePart" ? e.parts.find((p) => p.id === command.partId)?.fromExpenseId : null;
  const from = fromId ? await books.expense(actor, fromId, { withDeleted: true }) : null;
  const billGoes = command.type === "AddPart" && from?.ok && from.expense.bills.some((b) => b.status === "expected") ? from.expense.reference : null;
  // the payments a merge takes, by their numbers, named once they are gone too
  const word = wordOn(e, { ...(from?.ok ? { [from.expense.id]: from.expense.reference } : {}), ...Object.fromEntries(e.mergeWith.map((m) => [m.expenseId, m.reference])) });
  const refund = "refundId" in command ? e.refunds.find((r) => r.id === command.refundId) : undefined;
  const after: Finish = {
    ref,
    here: e.id,
    bill: async (billId) => {
      const now = await books.expense(actor, own.id);
      return (now.ok && now.expense.bills.find((b) => b.id === billId)?.reference) || null;
    },
    by: e.vendor ?? e.payee,
    expected: refund?.amount ?? null,
    refund: refund ?? null,
    name: (next) => nameFor(books, actor, e.bills.map((b) => b.id), next),
    undoKeep: (events) => undoKeepWhich(books, actor, events),
    status: async () => (await readPayment(books, actor, ref, ctx.profile, ctx.now, { offers: false }))?.status.text ?? [HW.NOTHING],
    short: (refundId) => takes(books, actor, { type: "ClaimRefundShortfall", refundId }),
    // its parts as the change left them (a replay's too): one read, after
    parts: async () => {
      const now = await books.expense(actor, own.id);
      return now.ok ? now.expense.parts.length : 1;
    },
    billGoes,
    undoable: async (u) => {
      const now = await books.expense(actor, own.id);
      // a Same bill twice that closed this payment is undone from it (its pair reopens)
      return now.ok && (u.type === "UndoKeepWhich" || !SHUT.has(now.expense.status)) && (await takes(books, actor, u));
    },
  };

  // a key that already ran says what it did first: a repeated Undo (its answer lost) previews as refused now (r2, item 4)
  const seen = key ? await books.keyed(actor, key) : null;
  const replay = !!seen && sameAction(seen.command, command);
  if (!replay && "expenseId" in command && command.expenseId !== own.id && !(command.type === "UndoKeepWhich" && (await keptHere(books, actor, command, own.id)))) return { ok: false };
  if (seen && replay) {
    const was = seen.command as PayCommand;
    const events = seen.result.events;
    const { billAmount: _, ...refs } = await refsFor(books, actor, events); // read after the change: not what it was before
    const past = word([was], [{ events }], refs, "past", null);
    // a field typed since the save that went through was not saved: say which, and the next change goes with a new key
    const differs = typed(command).filter((k) => !isDeepStrictEqual((was as Record<string, unknown>)[k], (command as Record<string, unknown>)[k]));
    return done(was, events, past, after, differs.length ? HW.notSaved(differs.map((k) => W.FIELD_NAMES[k])) : null);
  }
  // Closed, settled and deleted payments are a record: nothing runs on them but the Undo of a Delete.
  // ...and the Undo of a Same bill twice that closed it (the engine says which pair it reopens).
  if (command.type === "UndoDeleteExpense" ? e.status !== "deleted" : command.type !== "UndoKeepWhich" && SHUT.has(e.status)) return command.type === "UndoMarkAsPayback" && e.payback ? { ok: false, said: W.ASK.payback.cantUndo(null, "closed") } : { ok: false };
  // Undo runs only after this page's own Delete, and only when that Delete offered it (restores exactly), as stored.
  if (command.type === "UndoDeleteExpense") {
    // a payment that became a part comes back only by removing that part there: its money would count twice
    if (e.partOf) return { ok: false, said: W.PARTS.undoPart(ref, e.partOf.reference) };
    const was = await books.keyedDelete(actor, e.id);
    if (!was) return { ok: false };
    if (!undoable(was)) return { ok: false, said: W.REFUSED.undoNotExact(ref) };
  }

  const less = refund && command.type === "MarkRefundReceived" && command.amount && command.amount.paise < refund.amount.paise ? minus(refund.amount, command.amount) : null;
  const extra: HW.Line[] = less ? [W.keptBack(less, after.by, ref, false)] : [];
  // Different bills is remembered for good: its preview says so (no Undo). Which pair the person may answer, and who is
  // told, is the engine's (a claimed one is refused, owner P5a); the words read its events.
  if (command.type === "ResolveDuplicate") extra.push([W.ASK.duplicate.differentLine]);
  // Keep them apart moves nothing: its preview says what it does instead. Neither answer has an Undo.
  if (command.type === "AnswerMerge") extra.push(...(command.answer === "separate" ? [[W.MERGE.separateSaid]] : []), [HW.NO_UNDO]);
  if (billGoes) extra.push(W.PARTS.billGoes(billGoes, false));
  const ran = await previewThenExecute(books, actor, [command], fingerprint, key, extra, null, word);
  if (ran.state === "refused") return command.type === "CloseExpense" && ran.field === "bills" ? closeRefused(books, actor, command) : said(command, ref, ran, e, command.type === "UndoMarkAsPayback" && ran.detail === "offered" ? await after.name("waiting") : command.type === "UndoMarkAsPayback" ? await after.name() : null);
  if (ran.state === "preview") return { ok: true, state: "preview", lines: ran.lines, fingerprint: ran.fingerprint };
  return done(command, ran.events, ran.past, after, null);
}

/** An Undo of Same bill twice belongs on this page when the pair it reopens is this payment and the one it kept. */
async function keptHere(books: Books, actor: Actor, u: UndoKeepWhich, here: string) {
  const p = await books.preview(actor, u);
  return p.ok && p.events.some((x) => x.type === "DuplicateReopened" && (x.keptExpenseId === here || x.expenseId === here));
}

/** A payment that is a record: nothing runs on it (but a Delete's Undo), and no Undo is offered into it. */
const SHUT = new Set(["deleted", "closed", "settled"]);
/** A Delete Undo restores exactly: it did nothing but delete (a bill off the next claim, a next claim gone, are not brought back). */
const undoable = (events: Events) => events.every((e) => e.type === "ExpenseDeleted");
type Finish = {
  readonly ref: string;
  /** This payment's id. */
  readonly here: string;
  /** A bill's number, read after the change. */
  readonly bill: (billId: string) => Promise<string | null>;
  readonly by: string | null;
  readonly expected: Money | null;
  readonly refund: ExpenseRead["refunds"][number] | null;
  readonly status: () => Promise<HW.Line>;
  /** Who else holds this payment's bill, by name (a payback's), read when said. */
  readonly name: (next?: "offer" | "waiting") => Promise<string | null>;
  /** A Same bill twice's Undo, when the engine takes it (Home's one rule). */
  readonly undoKeep: (events: Events) => Promise<UndoKeepWhich | null>;
  /** Whether the engine would take this refund's shortfall as a claim now. */
  readonly short: (refundId: string) => Promise<boolean>;
  /** Whether this Undo would run now: the payment still open and the engine taking it. */
  readonly undoable: (u: PayUndo) => Promise<boolean>;
  /** Its parts after the change (partsOf: 1 for a payment of one go). */
  readonly parts: () => Promise<number>;
  /** Add a part from a payment with a bill to come, which goes with it: that payment's number. */
  readonly billGoes: string | null;
};
/**
 * The result in the past tense, ending with the next step. Undo only for a Delete it restores exactly: one that did
 * nothing but delete (a bill off the next claim, a next claim gone, are not brought back).
 */
async function done(command: PayCommand, events: Events, past: readonly HW.Line[], f: Finish, notSaved: HW.Line | null): Promise<PayResult> {
  const run = (...l: HW.Line[]): HW.Line => l.flatMap((x, i) => (i ? [" ", ...x] : [...x]));
  /** What happened, then the status sentence only when it adds a next step not already said; else "Nothing for you to do." (r2, item 10). */
  const then = async (said: readonly HW.Line[]): Promise<HW.Line> => {
    const s = await f.status();
    const text = HW.plain(s);
    // a status with no next step ends "Nothing for you to do." itself ("The university paid the claim … Nothing for you to do.")
    return text.endsWith(HW.NOTHING) || HW.plainAll(said).includes(text) ? [HW.NOTHING] : s;
  };
  /** A bill row's result: what happened on one line, the next step on its own (polish item 1). */
  const row = async (...said: HW.Line[]): Promise<HW.Line[]> => {
    const what = run(...said);
    return [...(what.length ? [what] : []), await then(said)];
  };
  switch (command.type) {
    case "DeleteExpense": {
      return { ok: true, state: "done", lines: [run(W.deleted(f.ref), ...past, [HW.NOTHING])], undo: undoable(events) ? { type: "UndoDeleteExpense", expenseId: command.expenseId } : null };
    }
    case "UndoDeleteExpense": {
      const said = [W.restored(f.ref), ...past];
      return { ok: true, state: "done", lines: [run(...said, await then(said))], undo: null };
    }
    case "MarkRefundReceived": {
      const got = command.amount ?? f.expected!;
      const less = f.expected && got.paise < f.expected.paise ? minus(f.expected, got) : null;
      // ends with the next step as the engine now gives it: a shortfall is never followed by "Nothing for you to do."
      const said = [W.cameBack(got, command.refundedOn), ...(less ? [W.keptBack(less, f.by, f.ref, true)] : []), ...past];
      const lines = [run(...said, await then(said))];
      // "Claim the ₹20.00" only while the engine would take it (once per refund)
      return { ok: true, state: "done", lines, undo: null, ...(less && (await f.short(command.refundId)) && { short: { refundId: command.refundId, amount: less } }) };
    }
    case "CorrectExpense":
    case "CorrectPart": {
      const said = [[W.SHEET.changed], ...past];
      return { ok: true, state: "done", lines: [...said, notSaved ?? (await then(said))], undo: null };
    }
    case "AddPart": {
      const added = events.find((x) => x.type === "PartAdded");
      if (added?.type !== "PartAdded") return { ok: true, state: "done", lines: [...past, await then(past)], undo: null };
      const said = [W.PARTS.paidIn(added.paid.to, await f.parts()), ...past, ...(f.billGoes ? [W.PARTS.billGoes(f.billGoes, true)] : [])];
      const u: PayUndo = { type: "RemovePart", partId: added.partId };
      return { ok: true, state: "done", lines: [...said, await then(said)], undo: (await f.undoable(u)) ? u : null };
    }
    case "RemovePart": {
      const gone = events.find((x) => x.type === "PartRemoved");
      if (gone?.type !== "PartRemoved") return { ok: true, state: "done", lines: [...past, await then(past)], undo: null };
      // back as it was: the payment it became joins again, else the same facts are added again
      const u: PayUndo = gone.toExpenseId
        ? { type: "AddPart", expenseId: gone.expenseId, fromExpenseId: gone.toExpenseId }
        : { type: "AddPart", expenseId: gone.expenseId, amount: gone.amount, paidOn: gone.paidOn, paymentMethodId: gone.paymentMethodId };
      return { ok: true, state: "done", lines: [...past, await then(past)], undo: (await f.undoable(u)) ? u : null };
    }
    case "CloseExpense": {
      const closed = events.some((x) => x.type === "ExpenseClosed");
      // kept bills hold it open: what happened in the past tense ("E-213 stayed open for B-431."), then the next step
      return { ok: true, state: "done", lines: closed ? [W.CLOSE.closed(f.ref), ...past, [HW.NOTHING]] : [...past, await then(past)], undo: null };
    }
    case "ClaimRefundShortfall": {
      const r = f.refund!;
      const short = minus(r.amount, r.receivedAmount ?? r.amount);
      const u: PayUndo = { type: "UndoClaimRefundShortfall", refundId: command.refundId };
      const said = [W.SHORT_CLAIMED.line(short), ...past];
      return { ok: true, state: "done", lines: [run(...said, await then(said))], undo: (await f.undoable(u)) ? u : null };
    }
    case "KeepWhich": {
      // the one may-I rule (Home's too); the page's own guard does not apply: a Same bill twice may close this payment
      return { ok: true, state: "done", lines: await row(...past), undo: await f.undoKeep(events) };
    }
    case "ResolveDuplicate": {
      const said = [[W.ASK.duplicate.differentDone], ...past];
      return { ok: true, state: "done", lines: [...said, await then(said)], undo: null };
    }
    // no Undo either way: a merge's moves have no exact reverse here, and "apart" is remembered for good
    case "AnswerMerge": {
      const said = command.answer === "separate" ? [[W.MERGE.separateSaid], ...past] : past;
      return { ok: true, state: "done", lines: [...said, await then(said)], undo: null };
    }
    case "MarkAsPayback": {
      // its next step is on Home ("Ask … to confirm"), not in this payment's status
      // the Undo gives back the Orderer the mark recorded (the engine reads it)
      const u: PayUndo = { type: "UndoMarkAsPayback", expenseId: command.expenseId };
      return { ok: true, state: "done", lines: [run(...past), [W.ASK.payback.next(await f.name("offer"))]], undo: (await f.undoable(u)) ? u : null };
    }
    case "UndoMarkAsPayback": {
      const said = [[W.UNDONE], W.ASK.payback.unmarked(f.ref)];
      return { ok: true, state: "done", lines: [run(...said, await then(said))], undo: null };
    }
    case "SetBillShare": {
      const set = events.find((x) => x.type === "BillShareSet");
      const u: PayUndo | null = set ? { type: "SetBillShare", billId: command.billId, share: set.was } : null;
      return { ok: true, state: "done", lines: await row(...past), undo: u && (await f.undoable(u)) ? u : null };
    }
    case "UndoKeepWhich":
    case "UndoClaimRefundShortfall": {
      const said = [[W.UNDONE], ...past];
      return { ok: true, state: "done", lines: [run(...said, await then(said))], undo: null };
    }
    case "UndoCloseOrder":
      return { ok: true, state: "done", lines: await row([W.UNDONE], ...past), undo: null };
    case "MoveBill": {
      // a move back here is the Undo of a move away (owner H2)
      if (command.toExpenseId === f.here) {
        const said = [[W.UNDONE], W.MOVE.back((await f.bill(command.billId)) ?? "The bill", f.ref), ...past];
        return { ok: true, state: "done", lines: [run(...said, await then(said))], undo: null };
      }
      // a bill the move sent back to To check is confirmed again by its Undo; one it also took off the next claim has no
      // Undo (moving back can't put it on that claim again: no exact reverse)
      const rechecked = events.find((e) => e.type === "FieldsUnconfirmed");
      const offClaim = events.some((e) => e.type === "BillRemovedFromClaim" && e.billId === command.billId);
      const u: PayUndo = { type: "MoveBill", billId: command.billId, toExpenseId: f.here, ...(rechecked?.type === "FieldsUnconfirmed" && rechecked.was && { confirm: rechecked.fields, was: rechecked.was }) };
      // "E-183 kept the ₹900.00 you paid, now with no bill. Add a bill…" is already its next step
      const stepSaid = events.some((e) => e.type === "PaymentLeftWithoutBill" && e.expenseId === f.here);
      return { ok: true, state: "done", lines: stepSaid ? past : [...past, await then(past)], undo: !(rechecked && offClaim) && (await f.undoable(u)) ? u : null };
    }
    case "CloseOrder": {
      const u: PayUndo = { type: "UndoCloseOrder", billId: command.billId };
      return { ok: true, state: "done", lines: await row(...past), undo: (await f.undoable(u)) ? u : null };
    }
    case "CancelBill":
    case "ReturnBill":
    case "ExpectRefund":
    case "DetachBill":
      return { ok: true, state: "done", lines: await row(...past), undo: null };
  }
}

/** Add the bill's outcome: what to say. ok: Paperless has the file; yours: made the person's there too. */
export type AddResult = { readonly ok: true; readonly yours: boolean; readonly lines: readonly HW.Line[] } | { readonly ok: false; readonly said?: string };
/** send: queues the document's intake job (sendIntake, as intake-resend does): never a second while one waits. */
export type AddDeps = { readonly paperless: Paperless | null; readonly send: (paperlessId: number) => Promise<unknown> };
/** Why a handover failed, as the admin's note keeps it (books.ts HandoverReason). */
const HANDOVER = { refused: "handover_refused", no_user: "handover_no_user", users_share_email: "handover_email_shared" } as const;

/**
 * "Add the bill" (owner P2 = A, 28 Dec 2026), on the person's OWN payment while it waits for a bill (the read that shows
 * the button): the file checked (bill-file.ts), sent to Paperless with this payment's Expense ID (Intake links it here),
 * handed to the person there (their Paperless user, by email: Intake takes the Claimant only from the owner), then queued
 * for Intake. A file Paperless already holds is never sent twice; held with this payment's Expense ID, it is this
 * person's earlier upload (one that timed out, or was not handed over), and goes on as if just sent. Paperless's own
 * "Document Added" call may come while Dues still owns it: Intake notes it as not handed over yet, the queued take
 * clears that, and it never replaces a handover note (books.ts noteDocument).
 */
export async function addBill(books: Books, actor: Actor, ctx: PayCtx & { readonly profile: { readonly email: string } }, ref: string, file: File | null, { paperless, send }: AddDeps): Promise<AddResult> {
  const page = await readPayment(books, actor, ref, ctx.profile, ctx.now, { offers: false });
  if (!page) return { ok: false };
  if (page.status.main?.kind !== "add") return { ok: false, said: W.ADD_BILL.notWaiting };
  const kind = file ? await checkBillFile(file) : "wrong_type";
  if (kind === "too_big") return { ok: false, said: W.ADD_BILL.tooBig };
  if (kind === "wrong_type" || !file) return { ok: false, said: W.ADD_BILL.wrongType };
  if (!paperless) return { ok: false, said: W.ADD_BILL.down };
  const bytes = new Uint8Array(await file.arrayBuffer());
  // Paperless keeps a duplicate unless told to refuse it (PAPERLESS_CONSUMER_DELETE_DUPLICATES), so Dues looks first.
  const held = await paperless.findByChecksum(sha256Of(bytes));
  if (held.status === "unavailable") return { ok: false, said: W.ADD_BILL.down };
  if (held.status !== "ok") return { ok: false };
  const up =
    held.value !== null
      ? ({ status: "rejected", detail: "", duplicateOf: held.value } as const)
      : await paperless.upload(bytes, { filename: file.name || "bill", mime: kind.mime, title: `Bill for ${ref}`, fields: { "Expense ID": ref } });
  if (up.status === "unavailable") return { ok: false, said: W.ADD_BILL.down };
  if (up.status === "rejected" && up.duplicateOf !== undefined) {
    const got = await paperless.getDocument(up.duplicateOf);
    if (got.status === "unavailable") return { ok: false, said: W.ADD_BILL.down };
    const doc = got.status === "ok" ? got.value : null;
    // goes on only as this person's earlier upload: this payment's Expense ID, and Dues' own or already theirs in Paperless
    if (!(doc && doc.fields["Expense ID"] === ref && (doc.ownedByDues || same(doc.ownerEmail, ctx.profile.email)))) {
      // the number only for the person's own: their Paperless owner's, or their bill's in Dues
      const bill = await books.ownDocumentBill(actor, up.duplicateOf);
      const theirs = bill || same(doc?.ownerEmail, ctx.profile.email);
      return { ok: false, said: theirs ? W.ADD_BILL.duplicate(up.duplicateOf, bill) : W.ADD_BILL.notThisPayment };
    }
  }
  const doc = up.status === "ok" ? up.value : up.status === "rejected" ? up.duplicateOf : undefined;
  if (doc === undefined) return { ok: false };
  const handed = await paperless.annotate(doc, { owner: ctx.profile.email });
  if (handed.status !== "ok") {
    await books.documentNotTaken(doc, HANDOVER[handed.status as keyof typeof HANDOVER] ?? "handover_failed", actor.claimantId);
    return { ok: true, yours: false, lines: [[W.ADD_BILL.notYours]] };
  }
  await send(doc);
  return { ok: true, yours: true, lines: [[W.ADD_BILL.sent]] };
}
