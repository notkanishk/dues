import { takes as mayI } from "@/app/_home/act";
import { answerable, type Books, duplicateOf, type ExpenseRead } from "@/app/_home/view";
import * as W from "./words";
import type { Actor, CloseChoice, CloseReason } from "@/src/books/core";
import type { Money } from "@/src/money/money";
import { refundedOf, todayIn } from "@/src/books/core";
import type { AnyCommand } from "@/src/books/books";
import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { documents } from "@/src/db/schema";
import type { PageImages } from "@/src/review/pages";
import { type BillOffer, type CloseAsk, NO_OFFERS, type Offers, type PaymentView, paymentView, type Question } from "./view";

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`payment: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/**
 * One payment's page from Books: the person's OWN payment by the number shown (an admin's too: brief 23 Dec), or null
 * (not found, not theirs, deleted), which the route answers with the not-found page. offers: what each bill's More, the
 * shortfall claim and the Close sheet may offer, asked of the engine (false when only the status is wanted).
 */
export async function readPayment(books: Books, actor: Actor, ref: string, profile: { readonly name: string; readonly timeZone: string }, now: Date, opts: { offers?: boolean } = {}): Promise<PaymentView | null> {
  // a deleted payment is not found, but for one that became a part: its page says which payment it is part of
  const id = (await books.ownExpenseId(actor, ref, { withDeleted: true }));
  if (!id.ok) return null;
  const read = await books.expense(actor, id.id, { withDeleted: true });
  if (!read.ok || (read.expense.status === "deleted" && !read.expense.partOf)) return null;
  return readPaymentView(books, actor, async () => read.expense, actor.claimantId, profile, now, null, opts.offers === false ? NO_OFFERS : offersFor(books, actor, read.expense, now));
}

/**
 * The page's view of one payment: the lists, funds and names around it, of its owner only, read first; then the payment
 * itself (expense), last, so a look's audited read (everyone spec 25 Dec, fix round 2) is never recorded for a page that
 * failed to render. null: expense found nothing. look: an admin's look at another's, with no offers.
 */
export async function readPaymentView(books: Books, actor: Actor, expense: () => Promise<ExpenseRead | null>, owner: string, profile: { readonly name: string; readonly timeZone: string }, now: Date, look: { readonly name: string } | null, offering: Offers | Promise<Offers> = NO_OFFERS): Promise<PaymentView | null> {
  const [home, funds, prompt, purposes, methods, offers, people] = await Promise.all([
    books.home(actor, look ? "everyone" : "own"),
    books.funds(actor),
    books.prompt(actor),
    books.purposes(actor),
    books.paymentMethods(actor),
    offering,
    books.people(actor),
  ]).then(([h, f, p, pu, m, o, pe]) => [must(h), must(f).funds, must(p), must(pu).purposes, must(m).paymentMethods, o, must(pe)] as const);
  const { ok: _h, ...lists } = home;
  const { ok: _p, ...offered } = prompt;
  // An admin's lists are everyone's (D6): the page keeps only the owner's.
  const mine = <T extends { readonly claimantId: string }>(l: readonly T[]) => l.filter((x) => x.claimantId === owner);
  const read = await expense();
  if (!read) return null;
  return paymentView({ name: profile.name, today: todayIn(profile.timeZone, now), expense: read, home: lists, funds, prompt: offered, purposes: mine(purposes), methods: mine(methods), offers, people, ...(look ? { look } : {}) });
}

/** A payment a bill may move to (owner H2): what its row shows. */
export type MovePick = { readonly id: string; readonly ref: string; readonly amount: Money | null; readonly payee: string | null; readonly whatFor: string | null; readonly paidOn: string | null };
/**
 * Where a bill of this payment may move (owner H2, 28 Dec), read once when the picker opens: the person's other open
 * payments, those waiting for a bill first, the rest after "Show all open payments"; each newest first. Never this one.
 * null: the payment in the address is not the person's own. The engine still decides when one is picked.
 */
export async function moveTargets(books: Books, actor: Actor, ref: string): Promise<{ waiting: MovePick[]; open: MovePick[] } | null> {
  const here = await books.ownExpenseId(actor, ref);
  if (!here.ok) return null;
  const r = must(await books.openPayments(actor));
  const picks = r.payments
    .filter((p) => p.id !== here.id)
    .sort((a, b) => (b.paidOn ?? "").localeCompare(a.paidOn ?? "") || b.reference.localeCompare(a.reference, "en", { numeric: true }));
  const pick = ({ waiting: _, reference, ...p }: (typeof picks)[number]): MovePick => ({ ...p, ref: reference });
  return { waiting: picks.filter((p) => p.waiting).map(pick), open: picks.filter((p) => !p.waiting).map(pick) };
}

/** A payment that can become a part of this one (payment parts D2): what its row shows. */
export type PartPick = { readonly id: string; readonly ref: string; readonly amount: Money; readonly paidOn: string };
/** Within this many days either side of this payment's day (design D2). */
const PART_DAYS = 30;
/**
 * The "Already in Dues?" list of Add a part (owner P1, 28 Dec), read once when the sheet opens: the person's other open
 * payments paid within 30 days either side, nearest day first, that the engine would take as a part of this one (each
 * asked with a preview of AddPart: bareRefusal decides, never guessed here). null: not the person's own payment.
 */
export async function partSources(books: Books, actor: Actor, ref: string): Promise<PartPick[] | null> {
  const here = await books.ownExpenseId(actor, ref);
  if (!here.ok) return null;
  const r = must(await books.openPayments(actor));
  const day = r.payments.find((p) => p.id === here.id)?.paidOn;
  if (!day) return [];
  const apart = (d: string) => Math.abs(Date.parse(d) - Date.parse(day)) / 86_400_000;
  const near = r.payments.filter((p): p is typeof p & { amount: Money; paidOn: string } => p.id !== here.id && !!p.amount && !!p.paidOn && apart(p.paidOn) <= PART_DAYS);
  // ponytail: asked 4 at a time, so a long list never takes every pool client at once; one read if lists grow long
  const taken: boolean[] = [];
  for (let i = 0; i < near.length; i += 4) taken.push(...(await Promise.all(near.slice(i, i + 4).map((p) => mayI(books, actor, { type: "AddPart", expenseId: here.id, fromExpenseId: p.id })))));
  return near
    .filter((_, i) => taken[i])
    .sort((a, b) => apart(a.paidOn) - apart(b.paidOn) || a.reference.localeCompare(b.reference, "en", { numeric: true }))
    .map((p) => ({ id: p.id, ref: p.reference, amount: p.amount, paidOn: p.paidOn }));
}

const PROBE = { paise: 1, currency: "INR" as const };
const takes = mayI;
const CHOICES: readonly CloseChoice[] = ["refund_coming", "claim_without_bill", "not_claiming"];
/** A bill's More only on a bill that is ready, on a claim or still to come (spec); never cancelled, included or money received. */
const MORE_ON = new Set(["expected", "ready", "claimed"]);

/**
 * What the engine takes now, asked with a preview of each command (one validator: never guessed here). A bill to come is
 * asked about cancelling, part of it coming back and closing it out; an arrived one about returning, part of it coming back
 * (claimed less the refund, or in full) and becoming its own payment. The Close sheet asks closeChoices for each reason.
 */
export async function offersFor(books: Books, actor: Actor, e: ExpenseRead, now: Date): Promise<Offers> {
  if (e.status !== "open" && e.status !== "draft") return NO_OFFERS;
  const takes = (c: AnyCommand) => mayI(books, actor, c);
  /** What "Claim it with no bill" adds: the engine's own amount (the part nothing else covers), or null when it is refused. */
  const adds = async (billId: string) => {
    const r = await books.preview(actor, { type: "CloseOrder", billId, choice: "claim_without_bill" });
    const made = r.ok ? r.events.find((x) => x.type === "BillAdded") : undefined;
    return made?.type === "BillAdded" ? made.amount : null;
  };
  // Every candidate is asked of every bill with a More: the engine, not the bill's look, says which apply.
  const bill = async (b: ExpenseRead["bills"][number]): Promise<[string, BillOffer]> => {
    const billId = b.id;
    // claim_without_bill is previewed once, by adds: taken when it adds an amount
    const [noBill, cancel, ret, cancelPart, net, full, detach, ...noMore] = await Promise.all([
      adds(billId),
      takes({ type: "CancelBill", billId }),
      takes({ type: "ReturnBill", billId }),
      takes({ type: "ExpectRefund", billId, amount: PROBE }),
      takes({ type: "ExpectRefund", billId, amount: PROBE, reason: "partial", claimAs: "net" }),
      takes({ type: "ExpectRefund", billId, amount: PROBE, reason: "partial", claimAs: "full" }),
      takes({ type: "DetachBill", billId }),
      ...CHOICES.map((choice) => choice !== "claim_without_bill" && takes({ type: "CloseOrder", billId, choice })),
    ]);
    const claimAs = [...(net ? (["net"] as const) : []), ...(full ? (["full"] as const) : [])];
    // money back on an arrived bill is a part refund; on a bill to come, part of it cancelled (claimAs is refused there)
    const refund = claimAs.length ? { reason: "partial" as const, claimAs } : cancelPart ? { reason: "cancelled" as const, claimAs: [] } : null;
    // ponytail: a bill that has come may move; no preview here (it needs a target, and one per candidate is too many reads).
    // The engine decides when a payment is picked, and a refusal says why there.
    const move = b.status !== "expected";
    return [billId, { cancel, return: ret, refund, detach, move, noMore: CHOICES.filter((c, i) => (c === "claim_without_bill" ? !!noBill : noMore[i])), noBill }];
  };
  const close = async (reason: CloseReason): Promise<CloseAsk | null> => {
    const r = await books.closeChoices(actor, e.id, reason);
    if (!r.ok) return null;
    return {
      // "Move to another payment" is out until the owner says where to (brief): never offered here
      bills: r.bills.map((b) => ({ billId: b.billId, ref: b.reference, amount: b.amount, choices: b.choices.filter((c): c is "keep" | "drop" | "leave" => c !== "move") })),
      refunds: r.refunds.map((x) => ({ refundId: x.refundId, amount: x.amount })),
    };
  };
  // the questions' own read runs beside the bills' previews; their previews after them (the same few pool clients)
  const items = books.items(actor, now, "own");
  const short = e.refunds.filter((r) => r.status === "received" && r.receivedAmount && r.receivedAmount.paise < r.amount.paise);
  const [bills, shorts, writtenOff, duplicate] = await Promise.all([
    Promise.all(e.bills.filter((b) => MORE_ON.has(b.status)).map(bill)),
    Promise.all(short.map(async (r) => ((await takes({ type: "ClaimRefundShortfall", refundId: r.id })) ? [r.id] : []))),
    close("written_off"),
    close("duplicate"),
  ]);
  const asks = await questionsFor(books, actor, e, await items);
  // Add a part, probed with the smallest part on the payment's own day (never a day in the future)
  const addPart = !!e.paidOn && (await takes({ type: "AddPart", expenseId: e.id, amount: PROBE, paidOn: e.paidOn }));
  // One payment for several bills: asked only while offered; whether the merge itself is taken now
  const merge = e.mergeWith.length ? await takes({ type: "AnswerMerge", expenseId: e.id, answer: "merge" }) : undefined;
  return { bills: Object.fromEntries(bills), short: shorts.flat(), close: writtenOff || duplicate ? { written_off: writtenOff, duplicate } : null, asks, addPart, ...(merge !== undefined && { merge }) };
}

/** link_as_payback's next steps this page answers (owner H3/H4/PS10); the rest stay on Home. */
const SHARES = new Set(["say_share", "share_or_pick", "shares_too_much"]);
/**
 * Home's questions about this payment's bills (its own items, by the bill's payment), each answer asked of the engine with
 * a preview of its command: Same bill twice? (KeepWhich, keeping either payment; ResolveDuplicate, Different bills), You
 * both have it (MarkAsPayback) and How much of it did you pay? (SetBillShare, probed with the smallest part the engine
 * can take: a paisa more than has come back on the bill).
 */
async function questionsFor(books: Books, actor: Actor, e: ExpenseRead, read: Awaited<ReturnType<Books["items"]>>): Promise<Record<string, Question>> {
  if (!read.ok) return {};
  // A pair with another person is asked once per bill (KeepWhich keeps one person's pair): Different bills only, previewed
  // for its first such pair it can answer (owner, 28 Dec; not every look-alike, r3); one already claimed has nothing to press
  // (P5a), so the bill's answerable pair wins below, as Home opens the payment for it (r2 5).
  const mine = read.items.filter((i) => "expenseId" in i && i.expenseId === e.id);
  const across = new Set<string>();
  const asked = await Promise.all(
    mine.map(async (i): Promise<[string, Question][]> => {
      if (i.rule === "possible_duplicate") {
        const { by, other } = duplicateOf(i);
        const different = { type: "ResolveDuplicate" as const, billId: i.billId, otherId: i.otherId, as: "different" as const };
        if ("claimedBy" in i || "heldBy" in i) {
          const ask = { kind: "duplicate" as const, ref: i.reference, other, by, keep: [], refused: null };
          if (!answerable(i)) return [[i.billId, { ...ask, different: null }]];
          if (across.has(i.billId)) return [];
          across.add(i.billId);
          return [[i.billId, { ...ask, different: (await takes(books, actor, different)) ? different : null }]];
        }
        const [keep, differs] = await Promise.all([Promise.all(
          [i.billId, i.otherId].map(async (k) => {
            const command = { type: "KeepWhich" as const, billId: i.billId, otherId: i.otherId, keep: k };
            const p = await books.preview(actor, command);
            // refused: the plain reason, and whether keeping the other one works (spec)
            // this payment's parts can come off here: the words say so (payment parts D3)
            if (!p.ok && p.detail === "parts" && k !== i.billId) return { refused: W.PARTS.removeFirst(e.reference, e.parts.length) };
            if (!p.ok) return p.detail ? { refused: W.ASK.duplicate.cant(k !== i.billId, p.detail, "keepOther" in p && !!p.keepOther) } : {};
            const closed = p.events.find((x) => x.type === "ExpenseClosedAsDuplicate");
            if (closed?.type !== "ExpenseClosedAsDuplicate") return {};
            // the payment that closes, by its number: this one, or the other one of the pair
            const shut = closed.expenseId === e.id ? closed.keptExpenseId : closed.expenseId;
            const r = await books.expense(actor, shut);
            return { keep: { command, kept: closed.keptExpenseId === e.id, other: r.ok ? r.expense.reference : null } };
          }),
        ), takes(books, actor, different)]);
        return [[i.billId, { kind: "duplicate", ref: i.reference, other, by, keep: keep.flatMap((k) => (k.keep ? [k.keep] : [])), refused: keep.find((k) => k.refused)?.refused ?? null, different: differs ? different : null }]];
      }
      if (i.rule !== "link_as_payback") return [];
      if (i.next === "mark_payback") {
        const mark = { type: "MarkAsPayback" as const, expenseId: e.id };
        return [[i.billId, { kind: "payback", name: i.heldBy, mark: (await takes(books, actor, mark)) ? mark : null, draft: e.status === "draft" }]];
      }
      if (!SHARES.has(i.next)) return [];
      const p = await books.preview(actor, { type: "SetBillShare", billId: i.billId, share: { paise: refundedOf(e, i.billId).paise + 1, currency: "INR" } });
      const why = p.ok ? null : ("detail" in p && p.detail) || ("field" in p && p.field) || p.reason;
      return [[i.billId, { kind: "share", next: i.next as "say_share" | "share_or_pick" | "shares_too_much", name: i.heldBy, left: i.left ?? null, share: p.ok, why }]];
    }),
  );
  const asks: Record<string, Question> = {};
  for (const [billId, q] of asked.flat()) if (!asks[billId] || presses(q) > presses(asks[billId])) asks[billId] = q;
  return asks;
}

/**
 * One question per bill: the one with the most to press. You both have it (paid back, or your part) wins when it can be
 * answered, as before round 1 (coordinator, 28 Dec r2); one it can't answer yields to a Same bill twice that can, as Home
 * opens this page for it (verify, 28 Dec). Else the Same bill twice with the most buttons (a Different before a claimed
 * pair's nothing); a tie keeps the first.
 */
export const presses = (q: Question) =>
  q.kind === "duplicate" ? q.keep.length + (q.different ? 1 : 0) : (q.kind === "payback" ? q.mark : q.share) ? Number.POSITIVE_INFINITY : 0;

/**
 * A part's Screenshot link (payment parts, design section 4): the first page of one of this payment's own screenshots, as
 * bill review shows a bill's file (read only, rendered once per checksum). null: not the person's own payment, or a file
 * that is none of its parts' screenshots, or one that can't be shown.
 */
export async function screenshotOf(deps: { books: Books; db: NodePgDatabase; images: Pick<PageImages, "pages" | "page"> }, actor: Actor, ref: string, paperlessId: number) {
  const id = await deps.books.ownExpenseId(actor, ref);
  if (!id.ok || !Number.isSafeInteger(paperlessId)) return null;
  const read = await deps.books.expense(actor, id.id);
  if (!read.ok || !read.expense.parts.some((p) => p.screenshot === paperlessId)) return null;
  const [doc] = await deps.db.select({ checksum: documents.checksum }).from(documents).where(and(eq(documents.paperlessId, paperlessId), eq(documents.expenseId, id.id)));
  if (!doc?.checksum || !(await deps.images.pages(paperlessId, doc.checksum))) return null;
  return deps.images.page(doc.checksum, 1);
}
