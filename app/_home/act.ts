// Home's one way to change anything (spec: "One server action for Home, as bill review has one act"). Every command is
// previewed first, on the server: the result carries the preview's change lines and their fingerprint, and only a call
// that brings that fingerprint back, while the books still preview the same, executes (Q2, Q9). The result is worded
// here, in the past tense, from what Books says it did.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AnyCommand } from "@/src/books/books";
import type { Actor, UndoKeepWhich } from "@/src/books/core";
import type { Money } from "@/src/money/money";
import type { Books, ExpenseRead, HomeCommand, Next } from "./view";
import { MOVE } from "@/app/payments/[ref]/words";
import * as W from "./words";

export type ActResult =
  /** ask: a Check's answer, or Home's Move (MoveAttach, 29 Dec evening), asking "Is … always …?" (Q1, 29 Dec): its two choices, each the command with always set, run only with its own fingerprint. */
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly W.Line[]; readonly fingerprint: string; readonly ask?: Ask }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly W.Line[]; readonly undo: HomeCommand | null; readonly replay?: { readonly saved: W.Line; readonly notSaved: W.Line | null } }
  | { readonly ok: false; readonly said?: string };

export type Ask = { readonly question: string; readonly always: string; readonly once: string };

const id = z.string().min(1).max(64);
const rupees = z.object({ paise: z.number().int(), currency: z.literal("INR") });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = z.string().max(500).optional();
const kind = z.enum(["online", "shop", "service"]);
const logged = { kind, payback: z.literal(true).optional(), amount: rupees, paidOn: date, payee: text, whatFor: text, fundId: id.optional(), purposeId: id.nullable().optional(), paymentMethodId: id.nullable().optional() };
/** Same bill twice's Undo, as Home and the payment's page both take it (one shape). */
export const UNDO_KEEP_WHICH = z.object({ type: z.literal("UndoKeepWhich"), expenseId: id }).strict();
/** The client's commands are a hope, not a check: only these shapes reach Books, which checks ownership and the rest. */
const COMMAND = z.discriminatedUnion("type", [
  z.object({ type: z.literal("AnswerPaybackLink"), billId: id, answer: z.enum(["yes", "no"]) }),
  z.object({ type: z.literal("AnswerSamePayment"), expenseId: id, answer: z.enum(["same", "different"]) }),
  z.object({ type: z.literal("ConfirmMatch"), billId: id, always: z.boolean().optional() }),
  z.object({ type: z.literal("MoveBill"), billId: id, toExpenseId: id, always: z.boolean().optional() }),
  z.object({ type: z.literal("OfferPaybackLink"), billId: id }),
  z.object({ type: z.literal("WithdrawPaybackOffer"), billId: id }),
  // The What for? step (SPEC-people §2): What for, and only when shown, Kind, Ordered by (a name; null: Me), Claim from, Trip or event.
  z.object({ type: z.literal("CorrectExpense"), expenseId: id, whatFor: z.string().max(500), kind: z.enum(["online", "shop", "service", "payback"]).optional(), orderedBy: z.string().max(200).nullable().optional(), fundId: id.optional(), purposeId: id.nullable().optional() }),
  z.object({ type: z.literal("AcknowledgeNotice"), billId: id, paperlessId: z.number().int().optional(), pair: z.string().max(64).optional() }),
  z.object({ type: z.literal("UndoAttach"), billId: id }),
  z.object({ type: z.literal("MoveAttach"), billId: id, toExpenseId: id, always: z.boolean().optional() }),
  z.object({ type: z.literal("UndoPaybackLink"), billId: id }),
  UNDO_KEEP_WHICH,
  z.object({ type: z.literal("LogExpense"), ...logged }),
  z.object({ type: z.literal("LogNoBillEntry"), ...logged, orderedBy: z.string().max(200).optional() }),
]);
export const parseCommand = (c: unknown): HomeCommand | null => {
  const r = COMMAND.safeParse(c);
  return r.success ? (r.data as HomeCommand) : null;
};

/** Each Expense Home words, read once; a missing one (deleted since) is left out. */
export async function readExpenses(books: Books, actor: Actor, ids: readonly string[]) {
  const read = await Promise.all([...new Set(ids)].map((id) => books.expense(actor, id)));
  return new Map(read.flatMap((r): [string, ExpenseRead][] => (r.ok ? [[r.expense.id, r.expense]] : [])));
}

type Events = readonly W.ChangeEvent[];
type EventType = W.ChangeEvent["type"];
/**
 * The events that are the command itself, so they are never "This also happens": the bill leaving and its own new
 * payment (UndoAttach, whose cuts come from its notice), the link or the "same payment" taken back, a sheet's new payment.
 * An answer's own events are changeLine's to drop.
 */
export const ITSELF: Partial<Record<AnyCommand["type"], readonly EventType[]>> = {
  UndoAttach: ["DocumentUnlinked", "BillDocumentDetached", "BillWithdrawn", "ExpectedBillReopened", "ExpectedBillReduced", "ExpectedBillIncreased", "BillCancelled", "OrderRefCleared", "ExpenseLogged", "BillAdded"],
  // the move itself, said by its own line (moveWords); the order number goes with it, said where it lands
  MoveAttach: ["DocumentUnlinked", "BillDocumentDetached", "BillWithdrawn", "OrderRefCleared", "BillAdded", "BillDocumentAttached"],
  UndoPaybackLink: ["DocumentReturned", "BillMergeUndone", "PaybackLinkUndone"],
  UndoKeepWhich: ["BillMoveFromDuplicateUndone", "BillMergeAsDuplicateUndone", "ProofMoveFromDuplicateUndone", "DuplicateReopened"],
  LogExpense: ["BillAdded"],
  LogNoBillEntry: ["BillAdded"],
  // the payment's page's (its result says them)
  DeleteExpense: ["ExpenseDeleted"],
  UndoDeleteExpense: ["ExpenseRestored"],
  MarkRefundReceived: ["RefundReceived"],
  // bill review's (its own screen says them): a value set, confirmed or reopened
  CorrectBill: ["BillCorrected", "FieldsConfirmed", "FieldsUnconfirmed"],
  ConfirmFields: ["FieldsConfirmed"],
  UnconfirmFields: ["FieldsUnconfirmed"],
  MarkNotOnBill: ["BillCorrected", "FieldsConfirmed"],
};

/** What a command changes beyond itself, one line per event, in the tense asked. amounts: each Bill's amount as the events
 *  move it, from what it was before; a step's commands share one, so the second move of a Bill starts where the first left it. */
export function changesBeyond(command: AnyCommand, events: Events, refs: W.Refs, tense: W.Tense, name?: string | null, every = false, amounts = new Map<string, Money | null>()): W.Line[] {
  return events.flatMap((_, i) => changeAt(command, events, i, refs, tense, name, every, amounts));
}
/** changesBeyond's line for events[i] alone, seeing the whole step (a page that words some events itself, r2 item 3). */
export function changeAt(command: AnyCommand, events: Events, i: number, refs: W.Refs, tense: W.Tense, name?: string | null, every = false, amounts = new Map<string, Money | null>()): W.Line[] {
  const itself = every ? [] : (ITSELF[command.type] ?? []);
  const e = events[i]!;
  let was: Money | null = null;
  // a reopened bill waits for its own amount, unless a later move in the step says the amount itself
  const again = e.type === "ExpectedBillReopened" && !events.slice(i + 1).some((x) => (x.type === "ExpectedBillReduced" || x.type === "ExpectedBillIncreased") && x.billId === e.billId) ? (refs.billAmount?.(e.billId) ?? null) : null;
  // A bill that waits again waits from nothing: its next move says how much it now waits for.
  if (e.type === "ExpectedBillReopened") amounts.set(e.billId, { paise: 0, currency: "INR" });
  if (e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") {
    was = amounts.has(e.billId) ? amounts.get(e.billId)! : (refs.billAmount?.(e.billId) ?? null);
    amounts.set(e.billId, e.amount);
  }
  if (itself.includes(e.type)) return [];
  const l = W.changeLine(e, refs, tense, { name, was, again, logged: command.type === "LogExpense" || command.type === "LogNoBillEntry", ...(command.type === "CorrectExpense" && { self: command.expenseId }) });
  // A Kind answer that changed other payments has no Undo (fix round 1, 4): said once, after the last of them.
  const other = (x: W.ChangeEvent) => command.type === "CorrectExpense" && x.type === "ExpenseCorrected" && x.expenseId !== command.expenseId && !!(x.changes.kind || x.changes.payback);
  const tail = other(e) && !events.slice(i + 1).some(other) ? [[tense === "now" ? W.NO_UNDO : W.CHANGE_BACK] as W.Line] : [];
  return l ? [l, ...tail] : tail;
}

/**
 * References for the ids the events name, from the Actor's own Expenses (another Claimant's stay unnamed), and Purposes; whose:
 * the person a Different bills told, by name only.
 */
export async function refsFor(books: Books, actor: Actor, events: Events): Promise<W.Refs> {
  const ids = events.flatMap((e) => ["expenseId", "toExpenseId", "keptExpenseId", "fromExpenseId", "otherId"].flatMap((k) => (typeof (e as Record<string, unknown>)[k] === "string" ? [(e as Record<string, string>)[k]] : [])));
  const read = await readExpenses(books, actor, ids);
  const bills = new Map([...read.values()].flatMap((e) => e.bills.map((b) => [b.id, b.reference] as const)));
  const prompt = events.some((e) => e.type === "ExpenseLogged" && e.purposeId) ? await books.prompt(actor) : null;
  const purposes = new Map(prompt?.ok ? prompt.purposes.map((p) => [p.id, p.name] as const) : []);
  const amounts = new Map([...read.values()].flatMap((e) => e.bills.map((b) => [b.id, b.amount] as const)));
  // Different bills with another person's bill: whom it told, by the engine's own event (preview = result, a replay's too)
  const said = events.find((e) => e.type === "DuplicateResolved");
  const told = said?.type === "DuplicateResolved" && said.told ? { id: said.told, name: await books.toldName(actor, said) } : null;
  return { bill: (b) => bills.get(b) ?? null, expense: (e) => read.get(e)?.reference ?? null, paid: (e) => read.get(e)?.amount ?? null, payee: (e) => read.get(e)?.payee ?? null, purpose: (p) => purposes.get(p) ?? null, billAmount: (b) => amounts.get(b) ?? null, whose: (id) => (id === told?.id ? told.name : null) };
}

/**
 * Who the answer is about, by name, from the Actor's own payback items only (paid_you_back, link_as_payback; never a Same
 * bill twice's holder, r3 2): the first of these bills' with a name. next: only a link_as_payback at that step (the one asked).
 */
export async function nameFor(books: Books, actor: Actor, billIds: string | readonly string[], next?: Next) {
  const ids = typeof billIds === "string" ? [billIds] : billIds;
  const r = await books.items(actor, new Date(), "own");
  const item = r.ok ? r.items.find((i) => (i.rule === "link_as_payback" ? (!next || i.next === next) && ids.includes(i.billId) : i.rule === "paid_you_back" && !next && ids.includes(i.billId))) : undefined;
  return (item && "paidBackBy" in item ? item.paidBackBy : item && "heldBy" in item ? item.heldBy : null) ?? null;
}

/** Whether billId is a bill the Actor is asked about ("Paid you back?"), so the question is not theirs to withdraw. */
const isAsked = async (books: Books, actor: Actor, billId: string) => {
  const r = await books.items(actor, new Date(), "own");
  return r.ok && r.items.some((i) => i.rule === "paid_you_back" && i.billId === billId);
};

/** The one "may I?": whether the engine's preview takes this command now. */
export const takes = async (books: Pick<Books, "preview">, actor: Actor, c: AnyCommand) => (await books.preview(actor, c)).ok;
/** A Same bill twice's Undo, offered only when the engine takes it now (Home and the payment's page alike). */
export async function undoKeepWhich(books: Pick<Books, "preview">, actor: Actor, events: Events): Promise<UndoKeepWhich | null> {
  const closed = events.find((x) => x.type === "ExpenseClosedAsDuplicate");
  const u: UndoKeepWhich | null = closed ? { type: "UndoKeepWhich", expenseId: closed.expenseId } : null;
  return u && (await takes(books, actor, u)) ? u : null;
}

/** The preview's lines and the commands they were previewed for: one command's fingerprint never runs another (payment r2, item 2). */
export const fingerprintOf = (lines: readonly W.Line[], commands: readonly AnyCommand[]) => createHash("sha256").update(JSON.stringify([lines, commands])).digest("base64url");

export type Ran =
  | { readonly state: "preview"; readonly lines: W.Line[]; readonly fingerprint: string }
  | { readonly state: "done"; readonly events: Events; readonly refs: W.Refs; readonly past: W.Line[] }
  | { readonly state: "refused"; readonly reason: string; readonly field?: string; readonly detail?: string; readonly billIds?: readonly string[]; readonly keepOther?: true };

/**
 * Home's server path, which bill review runs too (round 2, 23 Dec): the commands (one, or a step of several) are previewed
 * in one transaction, the changes beyond them worded and fingerprinted; they execute, all or none in one transaction, only
 * when the fingerprint brought back matches what the books preview now, and then say the same changes in the past tense.
 * A preview with no lines has its fingerprint too: nothing runs without one. extra: lines the caller adds to the preview.
 */
export async function previewThenExecute(books: Books, actor: Actor, commands: readonly AnyCommand[], fingerprint: string | undefined, key?: string, extra: readonly W.Line[] = [], name: string | null = null, word: Word = wordAll): Promise<Ran> {
  const p = await books.previewAll(actor, commands);
  if (!p.ok) return { state: "refused", ...refusedOf(p) };
  const before = await refsFor(books, actor, p.each.flatMap((r) => r.events));
  const also = [...word(commands, p.each, before, "now", name), ...extra];
  const now = fingerprintOf(also, commands);
  if (fingerprint !== now) return { state: "preview", lines: also, fingerprint: now };
  const r = await books.executeAll(actor, commands, key ? { idempotencyKey: key } : {});
  if (!r.ok) return { state: "refused", ...refusedOf(r) };
  const events = r.each.flatMap((x) => x.events);
  // what each Bill waited for is read before the change, so the past lines say by how much it moved
  const refs = { ...(await refsFor(books, actor, events)), billAmount: before.billAmount };
  return { state: "done", events, refs, past: word(commands, r.each, refs, "past", name) };
}

type Refused = { readonly reason: string; readonly field?: string; readonly detail?: string; readonly billIds?: readonly string[] };
/** billIds: the bills a refusal names, so a page can say which. */
const refusedOf = (r: { reason: string; field?: string; detail?: string; billIds?: readonly string[]; keepOther?: boolean }): Refused => ({
  reason: r.reason,
  ...(r.field ? { field: r.field } : {}),
  ...(r.detail ? { detail: r.detail } : {}),
  ...(r.billIds ? { billIds: r.billIds } : {}),
  ...(r.keepOther ? { keepOther: true as const } : {}),
});
/** How a caller words a step's events (the payment page words its own payment's changes). */
export type Word = (commands: readonly AnyCommand[], each: readonly { readonly events: Events }[], refs: W.Refs, tense: W.Tense, name: string | null) => W.Line[];
/** Each command's changes beyond itself, in order. */
function wordAll(commands: readonly AnyCommand[], each: readonly { readonly events: Events }[], refs: W.Refs, tense: W.Tense, name: string | null) {
  const amounts = new Map<string, Money | null>();
  return commands.flatMap((c, i) => changesBeyond(c, each[i]!.events, refs, tense, name, false, amounts));
}

/** Move's words (MoveAttach): the move first, then how far it lands over what was paid, then the rest; the same in both tenses. */
const moveWords: Word = (commands, each, refs, tense, name) => {
  const events = each[0]!.events;
  const off = events.find((e) => e.type === "DocumentUnlinked");
  const landed = events.findLast((e) => e.type === "BillAdded" || e.type === "BillDocumentAttached");
  if (off?.type !== "DocumentUnlinked") return wordAll(commands, each, refs, tense, name);
  const [from, to, past] = [refs.expense(off.expenseId) ?? "", refs.expense(off.toExpenseId) ?? "", tense === "past"];
  // The bill by its own amount, read before the move: an entry on a Draft Claim keeps the entry's (differs)
  const differs = landed?.type === "BillDocumentAttached" && landed.differs;
  return [
    W.DONE.moved(refs.billAmount?.(off.billId) ?? null, from, to, past),
    ...(off.over ? [W.DONE.over(to, off.over, past)] : []),
    ...(differs ? [W.DONE.toCheck(to)] : []),
    ...wordAll(commands, each, refs, tense, name),
    ...(past ? [] : [[W.NO_UNDO] as W.Line]),
  ];
};

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. No fingerprint, or one that no
 * longer matches because the books moved, returns the preview instead. key makes a repeated execute harmless.
 * ponytail: preview and execute are two transactions; a change landing between them with the same lines executes.
 * One transaction for both if that window ever matters.
 */
export async function act(books: Books, actor: Actor, raw: unknown, fingerprint?: string, key?: string): Promise<ActResult> {
  const command = parseCommand(raw);
  if (!command) return { ok: false };
  const name = command.type === "AnswerPaybackLink" || command.type === "OfferPaybackLink" || command.type === "WithdrawPaybackOffer" ? await nameFor(books, actor, command.billId) : null;

  // The notice's Undo: what it would also cut off what is claimed with no bill (#59), as the engine works it out.
  let notice: Extract<Awaited<ReturnType<Books["notices"]>>, { ok: true }>["notices"][number] | undefined;
  if (command.type === "UndoAttach") {
    const n = await books.notices(actor);
    notice = n.ok ? n.notices.find((x) => x.notice === "invoice_added" && x.billId === command.billId) : undefined;
    if (!notice || notice.notice !== "invoice_added") return { ok: false };
  }

  // A sheet's key that already saved (the answer was lost): say what was saved, and which fields typed since were not.
  if (key && (command.type === "LogExpense" || command.type === "LogNoBillEntry")) {
    const seen = await books.keyed(actor, key);
    if (seen && seen.command.type === command.type) {
      const was = seen.command;
      const differs = (
        [
          ["amount", was.amount.paise !== command.amount.paise],
          ["on", was.paidOn !== command.paidOn],
          ["to", (was.payee ?? "") !== (command.payee ?? "")],
          ["whatFor", (was.whatFor ?? "") !== (command.whatFor ?? "")],
          ["fund", (was.fundId ?? null) !== (command.fundId ?? null)],
          ["kind", was.kind !== command.kind || !!was.payback !== !!command.payback],
          ["paidWith", (was.paymentMethodId ?? null) !== (command.paymentMethodId ?? null)],
          ["orderedBy", (("orderedBy" in was && was.orderedBy) || null) !== (("orderedBy" in command && command.orderedBy) || null)],
        ] as const
      ).flatMap(([k, d]) => (d ? [W.FIELD[k].replace(/\?$/, "").toLowerCase()] : []));
      return { ok: true, state: "done", lines: [], undo: null, replay: { saved: W.replaySaved(was.amount, was.payee ?? null), notSaved: differs.length ? W.notSaved(differs) : null } };
    }
  }
  // The What-for sheet's, the same way (round 4): its retry would otherwise preview a change already made and fail.
  if (key && command.type === "CorrectExpense") {
    const seen = await books.keyed(actor, key);
    if (seen?.command.type === "CorrectExpense" && seen.command.expenseId === command.expenseId) {
      const was = seen.command.whatFor ?? "";
      const differs = was !== (command.whatFor ?? "");
      return { ok: true, state: "done", lines: [], undo: null, replay: { saved: W.replayWhatFor(was), notSaved: differs ? W.notSaved([W.FIELD.whatFor.replace(/\?$/, "").toLowerCase()]) : null } };
    }
  }

  let extra: W.Line[] = [];
  if (notice?.notice === "invoice_added" && notice.onUndo.length) {
    const refs = await readExpenses(books, actor, [notice.expenseId]);
    extra = notice.onUndo.map((c) => W.DONE.cut(c.amount, refs.get(notice.expenseId)?.reference ?? null));
  }
  // A Check's answer, or Home's Move (owner, 29 Dec evening), that would teach Dues the payee is the bill's shop asks first
  // (Q1, Q3, 29 Dec): "Always" and "Only this time" are the command with always true or false, each previewed in the words
  // its result uses (preview = result); the answer itself runs neither.
  const word = command.type === "MoveAttach" ? moveWords : wordAll;
  if ((command.type === "ConfirmMatch" || command.type === "MoveBill" || command.type === "MoveAttach") && command.always === undefined) {
    // Whether Always would learn, from the engine's own preview: its events stay on the server (no raw events in Ran).
    const would = await books.preview(actor, { ...command, always: true });
    const learns = would.ok ? would.events.find((e) => e.type === "PayeeAliasLearned" && e.shop) : undefined;
    const yes = learns ? await previewThenExecute(books, actor, [{ ...command, always: true }], undefined, undefined, extra, name, word) : undefined;
    if (yes?.state === "preview" && learns?.type === "PayeeAliasLearned") {
      const once = await previewThenExecute(books, actor, [{ ...command, always: false }], undefined, undefined, extra, name, word);
      if (once.state === "preview") return { ok: true, state: "preview", lines: once.lines, fingerprint: once.fingerprint, ask: { question: W.ALWAYS.ask(learns.payee, learns.shop), always: yes.fingerprint, once: once.fingerprint } };
    }
  }
  const ran = await previewThenExecute(books, actor, [command], fingerprint, key, extra, name, word);
  if (ran.state === "refused") {
    // "Same" on a payment paid in several goes (the one asking closes; one with parts always has its amount)
    if (command.type === "AnswerSamePayment" && ran.detail === "parts") {
      const e = (await readExpenses(books, actor, [command.expenseId])).get(command.expenseId);
      if (e) return { ok: false, said: W.NEED.samePaymentParts(e.reference, e.parts.length) };
    }
    // Withdraw: not the payer's (forbidden), or the asked side's own copy, is not theirs to withdraw; any other refusal, answered or withdrawn
    if (command.type === "WithdrawPaybackOffer") {
      const notYours = ran.reason === "forbidden" || (ran.reason === "invalid_transition" && (await isAsked(books, actor, command.billId)));
      return { ok: false, said: notYours ? W.NEED.payback.notYours : W.NEED.payback.answered };
    }
    if (command.type === "OfferPaybackLink") return { ok: false, said: W.NEED.payback.cantAsk(name) };
    // Move: the bill may still move (Undo would be taken), so it is that payment the engine refuses
    if (command.type === "MoveAttach" && (await takes(books, actor, { type: "UndoAttach", billId: command.billId }))) return { ok: false, said: MOVE.cant };
    return { ok: false };
  }
  if (ran.state === "preview") return { ok: true, state: "preview", lines: ran.lines, fingerprint: ran.fingerprint };
  const { events, refs, past } = ran;
  const r = { events };
  const end: W.Line = [W.NOTHING];
  switch (command.type) {
    case "AnswerPaybackLink":
      return command.answer === "no"
        ? { ok: true, state: "done", lines: [W.RESULT.paidBackNo(name)], undo: null }
        : { ok: true, state: "done", lines: [...past, end], undo: { type: "UndoPaybackLink", billId: command.billId } };
    case "AnswerSamePayment": {
      if (command.answer === "different") {
        const e = r.events.find((x) => x.type === "SamePaymentDeclined");
        return { ok: true, state: "done", lines: [W.RESULT.different(refs.expense(e?.expenseId ?? "") ?? "", refs.expense(e && "otherId" in e ? e.otherId : "") ?? "")], undo: null };
      }
      return { ok: true, state: "done", lines: [...past, end], undo: await undoKeepWhich(books, actor, r.events) };
    }
    case "ConfirmMatch": {
      const e = r.events.find((x) => x.type === "CheckCleared");
      // what it taught (an alias, SPEC-people §3), as the preview said it, before the result's own ending
      const stays = W.RESULT.confirmed(refs.bill(e && "billId" in e ? e.billId : "") ?? "", refs.expense(e?.expenseId ?? "") ?? "", past.length > 0);
      return { ok: true, state: "done", lines: past.length ? [stays, ...past, end] : [stays], undo: null };
    }
    case "OfferPaybackLink": {
      // Undo withdraws the question, only while the engine takes that now (Q4, 29 Dec; SPEC-undo §Home)
      const back: HomeCommand = { type: "WithdrawPaybackOffer", billId: command.billId };
      return { ok: true, state: "done", lines: [W.RESULT.offered(name), ...past], undo: (await takes(books, actor, back)) ? back : null };
    }
    case "WithdrawPaybackOffer": {
      // Undo asks again, only while the engine takes the offer now
      const again: HomeCommand = { type: "OfferPaybackLink", billId: command.billId };
      return { ok: true, state: "done", lines: [W.RESULT.withdrawn(name), ...past, end], undo: (await takes(books, actor, again)) ? again : null };
    }
    case "UndoAttach": {
      const n = notice as Extract<typeof notice, { notice: "invoice_added" }>;
      return { ok: true, state: "done", lines: [W.RESULT.billOff(n.amount, n.vendor), ...changesBeyond(command, r.events, refs, "past", null, true), end], undo: null };
    }
    case "UndoPaybackLink":
    case "UndoKeepWhich":
      return { ok: true, state: "done", lines: [W.UNDONE], undo: null };
    case "MoveBill": {
      // No Undo: moving it back would not bring the Check back, so the result says how (SPEC-undo-29dec §2)
      const to = refs.expense(command.toExpenseId);
      return { ok: true, state: "done", lines: [...past, to ? W.DONE.moveBack(to) : end], undo: null };
    }
    case "MoveAttach": {
      // No Undo (round 2): MoveBill back is no exact reverse (the other payment kept with no bill, the given-back bill
      // cancelled, the auto-attach record lost), so the result says how to move it back instead.
      const off = events.find((e) => e.type === "DocumentUnlinked");
      const to = off?.type === "DocumentUnlinked" ? refs.expense(off.toExpenseId) : null;
      return { ok: true, state: "done", lines: [...past, to ? W.DONE.moveBack(to) : end], undo: null };
    }
    default: // the sheets (the screen adds "Payment added." and the next step), What for, OK
      return { ok: true, state: "done", lines: past, undo: null };
  }
}
