// Home's one way to change anything (spec: "One server action for Home, as bill review has one act"). An answer is
// previewed first: if it would change anything beyond itself, nothing runs until "Go ahead" (Q2, Q9). The result is
// worded here, in the past tense, from what Books says it did.
import { z } from "zod";
import type { createBooks, Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import type { ExpenseRead, HomeCommand } from "./view";
import * as W from "./words";

type Books = ReturnType<typeof createBooks>;
export type ActResult =
  | { readonly ok: true; readonly state: "confirm"; readonly lines: readonly W.Line[] }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly W.Line[]; readonly undo: HomeCommand | null }
  | { readonly ok: false };

const id = z.string().min(1).max(64);
const rupees = z.object({ paise: z.number().int(), currency: z.literal("INR") });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = z.string().max(500).optional();
const kind = z.enum(["online", "shop", "service"]);
/** The client's commands are a hope, not a check: only these shapes reach Books, which checks ownership and the rest. */
const COMMAND = z.discriminatedUnion("type", [
  z.object({ type: z.literal("AnswerPaybackLink"), billId: id, answer: z.enum(["yes", "no"]) }),
  z.object({ type: z.literal("AnswerSamePayment"), expenseId: id, answer: z.enum(["same", "different"]) }),
  z.object({ type: z.literal("ConfirmMatch"), billId: id }),
  z.object({ type: z.literal("MoveBill"), billId: id, toExpenseId: id }),
  z.object({ type: z.literal("OfferPaybackLink"), billId: id }),
  z.object({ type: z.literal("CorrectExpense"), expenseId: id, whatFor: z.string().max(500) }),
  z.object({ type: z.literal("AcknowledgeNotice"), billId: id, paperlessId: z.number().int().optional() }),
  z.object({ type: z.literal("UndoAttach"), billId: id }),
  z.object({ type: z.literal("UndoPaybackLink"), billId: id }),
  z.object({ type: z.literal("UndoKeepWhich"), expenseId: id }),
  z.object({ type: z.literal("LogExpense"), kind, amount: rupees, paidOn: date, payee: text, whatFor: text, fundId: id.optional() }),
  z.object({ type: z.literal("LogNoBillEntry"), kind, amount: rupees, paidOn: date, payee: text, whatFor: text, fundId: id.optional() }),
]);
export const parseCommand = (c: unknown): HomeCommand | null => {
  const r = COMMAND.safeParse(c);
  return r.success ? (r.data as HomeCommand) : null;
};

/** Each Expense Home words, read once; a missing one (deleted since) is left out. */
export async function readExpenses(books: ReturnType<typeof createBooks>, actor: Actor, ids: readonly string[]) {
  const read = await Promise.all([...new Set(ids)].map((id) => books.expense(actor, id)));
  return new Map(read.flatMap((r): [string, ExpenseRead][] => (r.ok ? [[r.expense.id, r.expense]] : [])));
}

/** Answers that wait for "Go ahead" when their preview lists any other change. */
const ASKS = new Set(["AnswerPaybackLink", "AnswerSamePayment", "ConfirmMatch", "MoveBill", "OfferPaybackLink"]);
type Events = Extract<Result, { ok: true }>["events"];

/** References for the ids the events name, from the Actor's own Expenses (another Claimant's stay unnamed). */
async function refsFor(books: Books, actor: Actor, events: Events): Promise<W.Refs> {
  const ids = events.flatMap((e) => ["expenseId", "toExpenseId", "keptExpenseId", "fromExpenseId", "otherId"].flatMap((k) => (typeof (e as Record<string, unknown>)[k] === "string" ? [(e as Record<string, string>)[k]] : [])));
  const read = await readExpenses(books, actor, ids);
  const bills = new Map([...read.values()].flatMap((e) => e.bills.map((b) => [b.id, b.reference] as const)));
  return { bill: (b) => bills.get(b) ?? null, expense: (e) => read.get(e)?.reference ?? null };
}
const linesOf = (events: Events, refs: W.Refs, tense: W.Tense, name?: string | null) =>
  events.map((e) => W.changeLine(e as { type: string } & Record<string, unknown>, refs, tense, { name })).filter((l): l is W.Line => l !== null);

/** Who the answer is about, by name (paid_you_back, link_as_payback), from the Actor's own items. */
async function nameFor(books: Books, actor: Actor, billId: string) {
  const r = await books.items(actor, new Date(), "own");
  const item = r.ok ? r.items.find((i) => "billId" in i && i.billId === billId) : undefined;
  return (item && "paidBackBy" in item ? item.paidBackBy : item && "heldBy" in item ? item.heldBy : null) ?? null;
}

export async function act(books: Books, actor: Actor, raw: unknown, confirm: boolean, key?: string): Promise<ActResult> {
  const command = parseCommand(raw);
  if (!command) return { ok: false };
  const name = "billId" in command && (command.type === "AnswerPaybackLink" || command.type === "OfferPaybackLink") ? await nameFor(books, actor, command.billId) : null;

  // The notice's Undo: what it would also take off a claim (#59) is said first.
  let notice: Extract<Awaited<ReturnType<Books["notices"]>>, { ok: true }>["notices"][number] | undefined;
  if (command.type === "UndoAttach") {
    const n = await books.notices(actor);
    notice = n.ok ? n.notices.find((x) => x.notice === "invoice_added" && x.billId === command.billId) : undefined;
    if (!notice || notice.notice !== "invoice_added") return { ok: false };
    const { onUndo, expenseId } = notice;
    if (!confirm && onUndo.length) {
      const refs = await readExpenses(books, actor, [expenseId]);
      return { ok: true, state: "confirm", lines: onUndo.map((c) => W.DONE.cut(c.amount, refs.get(expenseId)?.reference ?? null)) };
    }
  }

  if (!confirm && ASKS.has(command.type)) {
    const p = await books.preview(actor, command);
    if (!p.ok) return { ok: false };
    const also = linesOf(p.events, await refsFor(books, actor, p.events), "now", name);
    if (also.length) return { ok: true, state: "confirm", lines: also };
  }

  const r = await books.execute(actor, command, key ? { idempotencyKey: key } : {});
  if (!r.ok) return { ok: false };
  const refs = await refsFor(books, actor, r.events);
  const past = linesOf(r.events, refs, "past", name);
  const end: W.Line = [W.NOTHING];
  switch (command.type) {
    case "AnswerPaybackLink":
      return command.answer === "no"
        ? { ok: true, state: "done", lines: [W.RESULT.paidBackNo(name)], undo: null }
        : { ok: true, state: "done", lines: [...past, end], undo: { type: "UndoPaybackLink", billId: command.billId } };
    case "AnswerSamePayment": {
      if (command.answer === "different") {
        const e = r.events.find((x) => x.type === "SamePaymentDeclined") as { expenseId: string; otherId: string } | undefined;
        return { ok: true, state: "done", lines: [W.RESULT.different(refs.expense(e?.expenseId ?? "") ?? "", refs.expense(e?.otherId ?? "") ?? "")], undo: null };
      }
      const closed = r.events.find((x) => x.type === "ExpenseClosedAsDuplicate") as { expenseId: string } | undefined;
      return { ok: true, state: "done", lines: [...past, end], undo: closed ? { type: "UndoKeepWhich", expenseId: closed.expenseId } : null };
    }
    case "ConfirmMatch": {
      const e = r.events.find((x) => x.type === "CheckCleared") as { billId: string; expenseId: string } | undefined;
      return { ok: true, state: "done", lines: [W.RESULT.confirmed(refs.bill(e?.billId ?? "") ?? "", refs.expense(e?.expenseId ?? "") ?? "")], undo: null };
    }
    case "OfferPaybackLink":
      return { ok: true, state: "done", lines: [W.RESULT.offered(name), ...past], undo: null };
    case "UndoAttach": {
      const n = notice as Extract<typeof notice, { notice: "invoice_added" }>;
      return { ok: true, state: "done", lines: [W.RESULT.billOff(n.amount, n.vendor), ...past, end], undo: null };
    }
    case "UndoPaybackLink":
    case "UndoKeepWhich":
      return { ok: true, state: "done", lines: [W.UNDONE], undo: null };
    default: // MoveBill, and the commands whose words the screen already holds (the sheets, OK)
      return { ok: true, state: "done", lines: command.type === "MoveBill" ? [...past, end] : [], undo: null };
  }
}
