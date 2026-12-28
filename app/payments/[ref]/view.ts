// One payment's page as data (payment spec 23 Dec): Books' reads in, the head, the rows and the sheet out. Pure, so the
// status table, which controls exist and every word are tested without a database. No totals: every amount is one Books
// recorded.
import type { Books, ExpenseRead, HomeRead } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import { formatRupees, type Money } from "@/src/money/money";
import type { AnswerMerge, CloseChoice, KeepWhich, MarkAsPayback } from "@/src/books/core";
import type { ResolveDuplicate } from "@/src/books/duplicates";
import { BILL_LIMIT } from "@/src/review/state";
import * as W from "./words";

type Ok<T> = Extract<Awaited<T>, { ok: true }>;
type FundRead = Ok<ReturnType<Books["funds"]>>["funds"][number];
type PurposeRead = Ok<ReturnType<Books["purposes"]>>["purposes"][number];
type MethodRead = Ok<ReturnType<Books["paymentMethods"]>>["paymentMethods"][number];
type PromptRead = Omit<Ok<ReturnType<Books["prompt"]>>, "ok">;

export type Raw = {
  readonly name: string;
  readonly today: string;
  readonly expense: ExpenseRead;
  /** The person's own lists ("own"): the bills to check, and what each payment still waits for. */
  readonly home: HomeRead;
  readonly funds: readonly FundRead[];
  readonly prompt: PromptRead;
  readonly purposes: readonly PurposeRead[];
  readonly methods: readonly MethodRead[];
  /** What the engine takes now (load.ts asks it); NO_OFFERS when only the status is wanted. */
  readonly offers?: Offers;
  /** The team list for Ordered by (Books.people); absent: none. */
  readonly people?: { readonly persons: readonly { readonly name: string }[]; readonly picked: readonly string[] };
  /** A look at another person's payment (everyone spec 25 Dec): their name; the page a record, its words in the third person. */
  readonly look?: { readonly name: string };
};

/** One bill's More items as the engine takes them now. refund: a bill to come's part cancelled, or an arrived bill's part back with how it may be claimed. */
export type BillOffer = {
  readonly cancel: boolean;
  readonly return: boolean;
  readonly refund: { readonly reason: "cancelled" | "partial"; readonly claimAs: readonly ("net" | "full")[] } | null;
  readonly detach: boolean;
  /** Move to another payment (owner H2): its target is picked after, so the engine decides then. */
  readonly move: boolean;
  readonly noMore: readonly CloseChoice[];
  /** What "Claim it with no bill" adds, from the engine's preview; null when it is not offered. */
  readonly noBill: Money | null;
};
/** What the Close sheet asks for one reason: each bill with the choices the engine takes (never "move" here), each refund to answer. */
export type CloseAsk = {
  readonly bills: readonly { readonly billId: string; readonly ref: string; readonly amount: Money | null; readonly choices: readonly ("keep" | "drop" | "leave")[] }[];
  readonly refunds: readonly { readonly refundId: string; readonly amount: Money }[];
};
/**
 * A Home question about one bill, as the engine takes its answers now (owner H3/H4/PS10, 28 Dec). duplicate: each keep the
 * engine takes, kept (this payment stays) and the other payment's number. payback: "I paid them back", when it is taken.
 * share: whether a part can be said now, and what is left of the bill.
 */
export type Question =
  | {
      readonly kind: "duplicate";
      readonly ref: string;
      readonly other: string | null;
      readonly by: { readonly claimed?: string | null; readonly held?: string | null };
      readonly keep: readonly { readonly command: KeepWhich; readonly kept: boolean; readonly other: string | null }[];
      /** the engine's words for a Keep it refuses (a reason, and whether the other works); null: none refused */
      readonly refused: string | null;
      /** "Different bills", when the engine takes it */
      readonly different: ResolveDuplicate | null;
    }
  | { readonly kind: "payback"; readonly name: string | null; readonly mark: MarkAsPayback | null; readonly draft: boolean }
  | {
      readonly kind: "share";
      readonly next: "say_share" | "share_or_pick" | "shares_too_much";
      readonly name: string | null;
      readonly left: Money | null;
      readonly share: boolean;
      /** why a part is refused (the engine's detail, field or reason); null when it is taken */
      readonly why: string | null;
    };
/** A bill's question in words: each answer's button and its line, the part field (share), or "Nothing for you to do." at its end. */
export type BillAsk = { readonly title: string; readonly text: HW.Line; readonly answers: readonly { readonly label: string; readonly line: HW.Line; readonly command: KeepWhich | MarkAsPayback | ResolveDuplicate | AnswerMerge }[]; readonly share: boolean };
export type Offers = {
  readonly bills: Readonly<Record<string, BillOffer>>;
  /** Refunds received short whose shortfall the engine would take as a claim now. */
  readonly short: readonly string[];
  readonly close: { readonly written_off: CloseAsk | null; readonly duplicate: CloseAsk | null } | null;
  /** Home's questions about this payment's bills, by bill (absent: none asked). */
  readonly asks?: Readonly<Record<string, Question>>;
  /** More → Add a part, when the engine takes a part now (absent: not). */
  readonly addPart?: boolean;
  /** One payment for several bills offered (expense.mergeWith): whether the engine takes "Put their bills here" now; only then is it asked. */
  readonly merge?: boolean;
};
export const NO_OFFERS: Offers = { bills: {}, short: [], close: null };
/** A bill's More item, in the spec's order. */
export type More =
  | { readonly kind: "cancel" | "return" | "detach" | "move" }
  | { readonly kind: "refund"; readonly reason: "cancelled" | "partial"; readonly claimAs: readonly ("net" | "full")[]; readonly bill: Money | null; readonly claimable: Money | null }
  | { readonly kind: "noMore"; readonly choices: readonly CloseChoice[]; readonly left: Money; readonly noBill: Money | null };

export type Glyph = "ok" | "low" | "over" | "age" | "file";
export type Tone = "c-ok" | "c-low" | "c-i3";
/** The one main button: a link to bill checking, Edit with the amount, or the Refund received step. */
export type Main =
  | { readonly kind: "check"; readonly href: string }
  | { readonly kind: "partOf"; readonly href: string; readonly ref: string }
  | { readonly kind: "correct" }
  /** Add the bill (owner P2 = A): the file picker, then Paperless. */
  | { readonly kind: "add" }
  | { readonly kind: "refund"; readonly refundId: string; readonly amount: Money }
  | { readonly kind: "short"; readonly refundId: string; readonly amount: Money }
  | null;
export type Status = { readonly glyph: Glyph; readonly tone: Tone; readonly title: string; readonly text: HW.Line; readonly main: Main };
export type BillRow = {
  readonly kind: "bill";
  readonly key: string;
  readonly ref: string | null;
  readonly glyph: Glyph;
  readonly tone: Tone;
  readonly title: HW.Line;
  readonly href: string | null;
  readonly amount: Money | null;
  readonly state: string;
  readonly fine: HW.Line | null;
  readonly claim: HW.Line | null;
  readonly limit: boolean;
  /** Its More items; empty: no More (a finished payment, or a bill that is cancelled, included or money received). */
  readonly more: readonly More[];
  /** A Home question about it, answered here; null: none. */
  readonly ask: BillAsk | null;
};
export type RefundRow = { readonly kind: "refund"; readonly key: string; readonly glyph: Glyph; readonly tone: Tone; readonly title: string; readonly amount: Money | null; readonly state: string };
export type Detail = { readonly label: string; readonly value: string; readonly mono?: boolean; readonly wrap?: boolean };
export type Choice = { readonly id: string; readonly name: string };
/** One go of a payment paid in several (partsOf): its sheet sends CorrectExpense for the first (id null), CorrectPart for the rest. */
export type PartRow = {
  readonly id: string | null;
  readonly amount: Money | null;
  readonly paidOn: string | null;
  readonly day: string | null;
  readonly methodId: string | null;
  readonly method: string | null;
  /** Its screenshot's page; null: none. */
  readonly screenshot: string | null;
};
export type EditView = {
  readonly amount: Money | null;
  /** "What you paid", or "First go" on a payment paid in several. */
  readonly amountLabel: string;
  readonly payee: string;
  readonly paidOn: string;
  readonly whatFor: string;
  readonly methods: readonly Choice[];
  readonly methodId: string | null;
  readonly funds: readonly Choice[];
  readonly fundId: string;
  readonly purpose: Choice | null;
  readonly today: string;
  /** Its Kind chip (SPEC-people §1): Shop, Online order, Service, or Paying someone back for a Payback. */
  readonly kind: "shop" | "online" | "service" | "payback";
  /** Ordered by: the Orderer's name, null for Me; people, every name A to Z and the three picked last. */
  readonly orderer: string | null;
  readonly people: { readonly names: readonly string[]; readonly picked: readonly string[] };
};
export type PaymentView = {
  readonly name: string;
  readonly id: string;
  readonly ref: string;
  readonly online: boolean;
  readonly payee: string | null;
  readonly whatFor: string | null;
  readonly amount: Money | null;
  /** Open: the page has controls (Edit, More, a bill's More). Closed and settled are a record. */
  readonly open: boolean;
  readonly status: Status;
  readonly rows: readonly (BillRow | RefundRow)[];
  readonly billsTitle: string;
  readonly billCount: number | null;
  /** A payment that became a part: its bills are that payment's (r2 12), said in one line in place of the rows; else null. */
  readonly billsOn: { readonly ref: string; readonly href: string } | null;
  readonly details: readonly Detail[];
  /** "Paid in 2 goes": under the amount only (r2 15); null: one go. */
  readonly goes: string | null;
  /** Its parts in Details, in partsOf's order; empty for a payment of one part (then Paid on and Paid with, as before). */
  readonly parts: readonly PartRow[];
  readonly edit: EditView;
  /** The Close sheet's questions for each reason; null: no "Close this payment". */
  readonly close: Offers["close"];
  /** More → Add a part. */
  readonly addPart: boolean;
  /** "Paid for these together?" (one payment for several bills), asked under the status; null: not asked. */
  readonly merge: BillAsk | null;
};

/**
 * Did the university pay a bill of this payment? A settled payment is also one whose bills were all cancelled with no
 * refund awaited (core deriveExpense), and then no money came. The one test, for this page and the Finished page.
 */
export const universityPaid = (bills: readonly { readonly status: string }[]) => bills.some((b) => b.status === "reimbursed");

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
type Bill = ExpenseRead["bills"][number];
type Refund = ExpenseRead["refunds"][number];

export function paymentView(raw: Raw): PaymentView {
  const e = raw.expense;
  const name = e.vendor ?? e.payee;
  const toCheck = new Set(raw.home.toCheck.map((t) => t.billId));
  const checkHref = (b: Bill) => (toCheck.has(b.id) ? `/bills/review?bill=${encodeURIComponent(b.reference)}` : null);
  const waited = e.paidOn ? days(e.paidOn, raw.today) : 0;
  const late = waited > 14;
  const look = raw.look?.name ?? null;
  const open = !look && (e.status === "open" || e.status === "draft");
  const offers = raw.offers ?? NO_OFFERS;

  // ---- the status: the first true row of the spec's table ----
  const status = ((): Status => {
    const done = (w: { title: string; text: HW.Line }): Status => ({ glyph: "ok", tone: "c-ok", ...w, main: null });
    if (e.partOf) return { ...done(W.PARTS.partOf(e.partOf.reference)), main: { kind: "partOf", href: `/payments/${encodeURIComponent(e.partOf.reference)}`, ref: e.partOf.reference } };
    if (e.status === "closed")
      return done(
        e.paidBackBy ? (look ? W.LOOK_STATUS.closedPaidBack(e.paidBackBy, look) : W.STATUS.closedPaidBack(e.paidBackBy)) : e.closedReason === "duplicate" ? W.STATUS.closedDuplicate() : look ? W.LOOK_STATUS.closedWrittenOff(look) : W.STATUS.closedWrittenOff(),
      );
    if (e.status === "settled") return done(universityPaid(e.bills) ? W.STATUS.settled() : W.STATUS.nothingLeft());
    const checking = e.bills.filter((b) => toCheck.has(b.id));
    if (checking.length) {
      const one = checking.length === 1 ? { amount: checking[0]!.amount, ref: checking[0]!.reference } : null;
      return { glyph: "file", tone: "c-low", ...(look ? W.LOOK_STATUS.check(checking.length, one, look) : W.STATUS.check(checking.length, one)), main: { kind: "check", href: checkHref(checking[0]!)! } };
    }
    const reason = e.reason?.code ?? null;
    if (e.reason?.code === "mismatch") return { glyph: "low", tone: "c-low", ...(look ? W.LOOK_STATUS.mismatch(e.reason.amount, look) : W.STATUS.mismatch(e.reason.amount)), main: e.reason.amount.paise < 0 ? { kind: "correct" } : null };
    if (reason === "refund_owed") {
      const r = e.refunds.find((x) => x.status === "expected");
      if (r) return { glyph: "age", tone: "c-low", ...(look ? W.LOOK_STATUS.refund(r.amount, name) : W.STATUS.refund(r.amount, name)), main: { kind: "refund", refundId: r.id, amount: r.amount } };
    }
    if (reason === "awaiting_goods" || reason === "bill_missing") {
      // Home's own words, and Add the bill (owner P2 = A); a look adds nothing for another person.
      const waits = raw.home.waitingForInvoice.find((w) => w.expenseId === e.id)?.amount;
      const lead = HW.lead({ amount: waits?.paise ? waits : e.amount, whatFor: e.whatFor, payee: name });
      return { glyph: "age", tone: late ? "c-low" : "c-i3", title: reason === "bill_missing" ? W.STATUS.needsBill : W.STATUS.notArrived, text: look ? W.LOOK_STATUS.waiting(waited) : HW.NEED.invoiceWaiting(lead, waited).text, main: look ? null : { kind: "add" } };
    }
    if (reason === "ready_to_file") return done(look ? W.LOOK_STATUS.ready() : W.STATUS.ready());
    // waiting for money once any bill is on a sent claim; bills only on the next claim aren't sent yet
    if (reason === "in_claim") return done(e.bills.some((b) => b.claim === "draft") && !e.bills.some((b) => b.claim === "submitted") ? (look ? W.LOOK_STATUS.nextClaim(look) : W.STATUS.nextClaim()) : W.STATUS.onClaim());
    if (!e.amount) return { glyph: "low", tone: "c-low", title: HW.NEED.couldntRead([]).title, text: look ? [W.NOTHING] : HW.NEED.couldntRead([]).text, main: null };
    return done(look ? W.LOOK_STATUS.nothing(look) : W.STATUS.nothing());
  })();
  // "Claim the ₹20.00": the status's main button while the engine still takes it, when nothing else has the button
  const shortOf = e.refunds.find((r) => offers.short.includes(r.id));
  const withShort: Status =
    shortOf?.receivedAmount && !status.main && e.status !== "closed" && e.status !== "settled"
      ? { ...status, main: { kind: "short", refundId: shortOf.id, amount: { ...shortOf.amount, paise: shortOf.amount.paise - shortOf.receivedAmount.paise } } }
      : status;

  // ---- Bills, each refund under its bill ----
  const refundRow = (r: Refund): RefundRow => {
    const got = r.status === "received";
    if (r.status === "written_off") return { kind: "refund", key: r.id, glyph: "over", tone: "c-i3", title: W.REFUND.stopped, amount: r.amount, state: W.REFUND.stoppedLine };
    return { kind: "refund", key: r.id, glyph: got ? "ok" : "age", tone: got ? "c-ok" : "c-low", title: got ? W.REFUND.received : W.REFUND.toCome, amount: got ? r.receivedAmount : r.amount, state: got && r.refundedOn ? W.REFUND.cameBack(r.refundedOn) : W.REFUND.notBack };
  };
  const billRow = (b: Bill): BillRow => {
    const toCome = b.status === "expected";
    const noBill = b.kind === "no_bill";
    const checking = toCheck.has(b.id);
    const gone = b.status === "cancelled" || b.status === "covered_by_another_bill" || b.status === "claimed_on_moved_line";
    const over = !gone && !!b.amount && b.amount.paise > BILL_LIMIT.paise;
    const [glyph, tone]: [Glyph, Tone] = over
      ? ["low", "c-low"]
      : checking
        ? ["file", "c-low"]
        : toCome
          ? ["age", late ? "c-low" : "c-i3"]
          : b.status === "reimbursed"
            ? ["ok", "c-ok"]
            : gone
              ? ["over", "c-i3"]
              : ["file", "c-i3"];
    // a bill to come closed out with "No more bills coming" (part 2) is not an item cancelled
    const state = b.closedAs
      ? W.BILL_STATE.closedOut
      : toCome
      ? b.fulfilledOn
        ? W.BILL_STATE.arrived(b.fulfilledOn)
        : W.BILL_STATE.notArrived
      : checking
        ? W.BILL_STATE.toCheck
        : ({ ready: W.BILL_STATE.ready, claimed: b.claim === "draft" ? (look ? W.BILL_STATE.lookNextClaim(look) : W.BILL_STATE.nextClaim) : W.BILL_STATE.claimed, reimbursed: W.BILL_STATE.reimbursed, cancelled: W.BILL_STATE.cancelled, covered_by_another_bill: W.BILL_STATE.covered, claimed_on_moved_line: look ? W.BILL_STATE.lookMovedLine(look) : W.BILL_STATE.movedLine } as const)[b.status as Exclude<Bill["status"], "expected">];
    // "You claim ₹9,700.00, less the ₹1,800.00 refund.": only when the claim differs from the bill; the refund named when one is.
    const net = e.refunds.filter((r) => r.billId === b.id && r.reason === "partial" && r.claimAs !== "full");
    const differs = !toCome && !gone && b.claimable && b.amount && b.claimable.paise !== b.amount.paise;
    const fine = toCome || noBill ? null : W.billFine(b.billNo, b.billDate);
    return {
      kind: "bill",
      key: b.id,
      ref: toCome ? null : b.reference,
      glyph,
      tone,
      title: toCome ? [W.BILL_TO_COME] : noBill ? [W.NO_BILL] : W.billTitle(b.reference),
      href: open ? checkHref(b) : null,
      amount: b.amount,
      state,
      fine: fine?.length ? fine : null,
      claim: differs ? (look ? W.theyClaim(look, b.claimable!, net.length === 1 ? net[0]!.amount : null) : W.youClaim(b.claimable!, net.length === 1 ? net[0]!.amount : null)) : null,
      limit: over,
      more: open ? moreOf(b) : [],
      ask: open && offers.asks?.[b.id] ? askOf(offers.asks[b.id]!) : null,
    };
  };
  const moreOf = (b: Bill): More[] => {
    const o = offers.bills[b.id];
    if (!o) return [];
    return [
      ...(o.cancel ? [{ kind: "cancel" as const }] : []),
      ...(o.return ? [{ kind: "return" as const }] : []),
      ...(o.refund ? [{ kind: "refund" as const, ...o.refund, bill: b.amount, claimable: b.claimable }] : []),
      ...(o.move ? [{ kind: "move" as const }] : []),
      ...(o.detach ? [{ kind: "detach" as const }] : []),
      ...(o.noMore.length && b.amount ? [{ kind: "noMore" as const, choices: o.noMore, left: b.amount, noBill: o.noBill }] : []),
    ];
  };
  const rows = [...e.bills.flatMap((b) => [billRow(b), ...e.refunds.filter((r) => r.billId === b.id).map(refundRow)]), ...e.refunds.filter((r) => !e.bills.some((b) => b.id === r.billId)).map(refundRow)];
  // r2, item 6: a bill with its document, or one still to come; never one to come that was cancelled or closed out, nor money with no bill
  const real = e.bills.filter((b) => b.status === "expected" || (b.kind !== null && b.kind !== "no_bill")).length;

  // ---- Details: names from the person's own lists ----
  const fundName = raw.funds.find((f) => f.id === e.fundId)?.name ?? null;
  const purpose = raw.purposes.find((p) => p.id === e.purposeId) ?? null;
  const method = raw.methods.find((m) => m.id === e.paymentMethodId) ?? null;
  const several = e.parts.length > 1;
  const parts: PartRow[] = several
    ? e.parts.map((p) => ({
        id: p.id,
        amount: p.amount,
        paidOn: p.paidOn,
        day: p.paidOn && W.short(p.paidOn),
        methodId: p.paymentMethodId,
        method: raw.methods.find((m) => m.id === p.paymentMethodId)?.label ?? null,
        // one Dues can show, on the person's own page only (a look has no file links, as its bills have none)
        screenshot: p.screenshot !== null && !look ? `/payments/${encodeURIComponent(e.reference)}/screenshot/${p.screenshot}` : null,
      }))
    : [];
  const details: Detail[] = [
    ...(e.paidOn && !several ? [{ label: W.DETAIL.paidOn, value: W.long(e.paidOn) }] : []),
    ...(method && !several ? [{ label: W.DETAIL.paidWith, value: method.label }] : []),
    ...(e.upiRef ? [{ label: W.DETAIL.upi, value: e.upiRef, mono: true }] : []),
    ...(fundName ? [{ label: W.DETAIL.fund, value: fundName }] : []),
    ...(purpose ? [{ label: W.DETAIL.purpose, value: purpose.name }] : []),
    // Ordered by, only when someone else ordered it (SPEC-people §2)
    ...(e.orderer ? [{ label: W.DETAIL.orderedBy, value: e.orderer }] : []),
    ...(e.orderRef ? [{ label: W.DETAIL.order, value: e.orderRef, mono: true }] : []),
    ...(e.notes ? [{ label: W.DETAIL.note, value: e.notes, wrap: true }] : []),
  ];

  // ---- the Edit sheet's chips: the person's own, live ones, and whatever the payment holds now ----
  const funds = raw.prompt.funds.map((f) => ({ id: f.id, name: f.chip }));
  if (fundName && !funds.some((f) => f.id === e.fundId)) funds.push({ id: e.fundId, name: fundName });
  const methods = raw.methods.filter((m) => !m.archived || m.id === e.paymentMethodId).map((m) => ({ id: m.id, name: m.label }));

  return {
    name: raw.name,
    id: e.id,
    ref: e.reference,
    online: e.kind === "online",
    payee: name,
    whatFor: e.whatFor,
    amount: e.amount,
    open,
    status: withShort,
    rows: e.partOf ? [] : rows,
    billsTitle: e.refunds.length ? W.BILLS_AND_REFUNDS : W.BILLS,
    billCount: e.refunds.length || !real || e.partOf ? null : real,
    billsOn: e.partOf ? { ref: e.partOf.reference, href: `/payments/${encodeURIComponent(e.partOf.reference)}` } : null,
    details,
    goes: several ? W.PARTS.goes(e.parts.length) : null,
    parts,
    edit: {
      // CorrectExpense's amount is the first part's (owner P1); with no parts added, that is the whole Payment.
      amount: e.parts[0]!.amount,
      amountLabel: several ? W.PARTS.firstGo : HW.FIELD.amount,
      payee: e.payee ?? "",
      paidOn: e.paidOn ?? raw.today,
      whatFor: e.whatFor ?? "",
      methods,
      methodId: e.paymentMethodId,
      funds,
      fundId: e.fundId,
      purpose: purpose && { id: purpose.id, name: purpose.name },
      today: raw.today,
      kind: e.payback ? "payback" : ((e.kind as "shop" | "online" | "service" | null) ?? "shop"),
      orderer: e.orderer ?? null,
      people: { names: raw.people?.persons.map((x) => x.name) ?? [], picked: raw.people?.picked ?? [] },
    },
    close: open ? offers.close : null,
    addPart: open && !!offers.addPart,
    merge: open && offers.merge ? mergeAsk(e) : null,
  };
}

/** A Home question in the page's words; with nothing to press and no way out to say, it ends "Nothing for you to do.". */
/** "Paid for these together?", asked only while the engine takes "Put their bills here" (its mergeHolds rule): both answers. */
function mergeAsk(e: ExpenseRead): BillAsk {
  const others = e.mergeWith.map((m) => ({ ref: m.reference, amount: m.amount }));
  const answer = (answer: AnswerMerge["answer"]): AnswerMerge => ({ type: "AnswerMerge", expenseId: e.id, answer });
  return {
    title: W.MERGE.title,
    text: W.MERGE.text(e.amount, others),
    answers: [{ label: W.MERGE.merge, line: W.MERGE.mergeLine(others.length), command: answer("merge") }, { label: W.MERGE.separate, line: [W.MERGE.separateLine], command: answer("separate") }],
    share: false,
  };
}

function askOf(q: Question): BillAsk {
  const A = W.ASK;
  const ask = (title: string, text: HW.Line, answers: BillAsk["answers"], share = false): BillAsk => ({ title, text: answers.length || share ? text : [...text, ` ${W.NOTHING}`], answers, share });
  switch (q.kind) {
    case "duplicate": {
      // across people: Home's own sentence (Dexter has a bill like B-12.); one already claimed, ask an admin (P5a)
      const across = q.by.claimed !== undefined || q.by.held !== undefined;
      const text: HW.Line = [...(across ? HW.NEED.duplicate(q.ref, q.other, q.by).text : A.duplicate.text(q.ref, q.other)), ...(q.refused ? [` ${q.refused}`] : [])];
      if (q.by.claimed !== undefined) return { title: A.duplicate.title, text: [...text, ` ${HW.ASK_ADMIN_DIFFERENT}`], answers: [], share: false };
      const keep = q.keep.map((k) => (k.kept ? { label: A.duplicate.keepThis, line: A.duplicate.otherCloses(k.other), command: k.command } : { label: A.duplicate.keepOther(k.other), line: [A.duplicate.thisCloses], command: k.command }));
      return ask(A.duplicate.title, text, [...keep, ...(q.different ? [{ label: A.duplicate.different, line: [A.duplicate.differentLine], command: q.different }] : [])]);
    }
    case "payback":
      // a draft is confirmed first (the engine refuses to mark it): said, never "Nothing for you to do."
      if (q.draft) return { title: HW.NEED.payback.title(q.name), text: HW.OPEN.confirmFirst(), answers: [], share: false };
      return ask(HW.NEED.payback.title(q.name), HW.NEED.payback.mark(), q.mark ? [{ label: A.payback.mark(q.name), line: A.payback.line(q.name), command: q.mark }] : []);
    case "share": {
      const title = HW.NEED.payback.title(q.name);
      const cant = !q.share && q.why ? A.share.cant(q.why) : null;
      if (cant) return { title, text: cant, answers: [], share: false };
      if (q.next === "shares_too_much") return { title, text: A.share.tooMuchNow(q.name, q.share, q.left), answers: [], share: q.share };
      if (q.next === "share_or_pick") return { title, text: A.share.shareOrPick(), answers: [], share: q.share };
      // no part of yours would be taken: the others' parts take the rest, so they lower theirs
      return { title, text: q.share ? HW.NEED.payback.sayShare(q.left) : [...HW.NEED.payback.sayShare(q.left), A.share.askThem(q.name)], answers: [], share: q.share };
    }
  }
}

/** The amount as the Edit sheet's field shows it: "4,870.00". */
export const amountText = (m: Money | null) => (m ? formatRupees(m).replace("₹", "") : "");
