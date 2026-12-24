import type { Books, ExpenseRead } from "@/app/_home/view";
import type { Actor, CloseChoice, CloseReason } from "@/src/books/core";
import { todayIn } from "@/src/books/core";
import type { AnyCommand } from "@/src/books/books";
import { type BillOffer, type CloseAsk, NO_OFFERS, type Offers, type PaymentView, paymentView } from "./view";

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
  const id = await books.ownExpenseId(actor, ref);
  if (!id.ok) return null;
  const read = await books.expense(actor, id.id);
  if (!read.ok) return null;
  return readPaymentView(books, actor, async () => read.expense, actor.claimantId, profile, now, null, opts.offers === false ? NO_OFFERS : offersFor(books, actor, read.expense));
}

/**
 * The page's view of one payment: the lists, funds and names around it, of its owner only, read first; then the payment
 * itself (expense), last, so a look's audited read (everyone spec 25 Dec, fix round 2) is never recorded for a page that
 * failed to render. null: expense found nothing. look: an admin's look at another's, with no offers.
 */
export async function readPaymentView(books: Books, actor: Actor, expense: () => Promise<ExpenseRead | null>, owner: string, profile: { readonly name: string; readonly timeZone: string }, now: Date, look: { readonly name: string } | null, offering: Offers | Promise<Offers> = NO_OFFERS): Promise<PaymentView | null> {
  const [home, funds, prompt, purposes, methods, offers] = await Promise.all([
    books.home(actor, look ? "everyone" : "own"),
    books.funds(actor),
    books.prompt(actor),
    books.purposes(actor),
    books.paymentMethods(actor),
    offering,
  ]).then(([h, f, p, pu, m, o]) => [must(h), must(f).funds, must(p), must(pu).purposes, must(m).paymentMethods, o] as const);
  const { ok: _h, ...lists } = home;
  const { ok: _p, ...offered } = prompt;
  // An admin's lists are everyone's (D6): the page keeps only the owner's.
  const mine = <T extends { readonly claimantId: string }>(l: readonly T[]) => l.filter((x) => x.claimantId === owner);
  const read = await expense();
  if (!read) return null;
  return paymentView({ name: profile.name, today: todayIn(profile.timeZone, now), expense: read, home: lists, funds, prompt: offered, purposes: mine(purposes), methods: mine(methods), offers, ...(look ? { look } : {}) });
}

const PROBE = { paise: 1, currency: "INR" as const };
const CHOICES: readonly CloseChoice[] = ["refund_coming", "claim_without_bill", "not_claiming"];
/** A bill's More only on a bill that is ready, on a claim or still to come (spec); never cancelled, included or money received. */
const MORE_ON = new Set(["expected", "ready", "claimed"]);

/**
 * What the engine takes now, asked with a preview of each command (one validator: never guessed here). A bill to come is
 * asked about cancelling, part of it coming back and closing it out; an arrived one about returning, part of it coming back
 * (claimed less the refund, or in full) and becoming its own payment. The Close sheet asks closeChoices for each reason.
 */
export async function offersFor(books: Books, actor: Actor, e: ExpenseRead): Promise<Offers> {
  if (e.status !== "open" && e.status !== "draft") return NO_OFFERS;
  const takes = async (c: AnyCommand) => (await books.preview(actor, c)).ok;
  /** What "Claim it with no bill" adds: the engine's own amount (the part nothing else covers), or null when it is refused. */
  const adds = async (billId: string) => {
    const r = await books.preview(actor, { type: "CloseOrder", billId, choice: "claim_without_bill" });
    const made = r.ok ? r.events.find((x) => x.type === "BillAdded") : undefined;
    return made?.type === "BillAdded" ? made.amount : null;
  };
  // Every candidate is asked of every bill with a More: the engine, not the bill's look, says which apply.
  const bill = async (b: ExpenseRead["bills"][number]): Promise<[string, BillOffer]> => {
    const billId = b.id;
    const [noBill, cancel, ret, cancelPart, net, full, detach, ...noMore] = await Promise.all([
      adds(billId),
      takes({ type: "CancelBill", billId }),
      takes({ type: "ReturnBill", billId }),
      takes({ type: "ExpectRefund", billId, amount: PROBE }),
      takes({ type: "ExpectRefund", billId, amount: PROBE, reason: "partial", claimAs: "net" }),
      takes({ type: "ExpectRefund", billId, amount: PROBE, reason: "partial", claimAs: "full" }),
      takes({ type: "DetachBill", billId }),
      ...CHOICES.map((choice) => takes({ type: "CloseOrder", billId, choice })),
    ]);
    const claimAs = [...(net ? (["net"] as const) : []), ...(full ? (["full"] as const) : [])];
    // money back on an arrived bill is a part refund; on a bill to come, part of it cancelled (claimAs is refused there)
    const refund = claimAs.length ? { reason: "partial" as const, claimAs } : cancelPart ? { reason: "cancelled" as const, claimAs: [] } : null;
    return [billId, { cancel, return: ret, refund, detach, noMore: CHOICES.filter((_, i) => noMore[i] && (CHOICES[i] !== "claim_without_bill" || noBill)), noBill }];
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
  const short = e.refunds.filter((r) => r.status === "received" && r.receivedAmount && r.receivedAmount.paise < r.amount.paise);
  const [bills, shorts, writtenOff, duplicate] = await Promise.all([
    Promise.all(e.bills.filter((b) => MORE_ON.has(b.status)).map(bill)),
    Promise.all(short.map(async (r) => ((await takes({ type: "ClaimRefundShortfall", refundId: r.id })) ? [r.id] : []))),
    close("written_off"),
    close("duplicate"),
  ]);
  return { bills: Object.fromEntries(bills), short: shorts.flat(), close: writtenOff || duplicate ? { written_off: writtenOff, duplicate } : null };
}
