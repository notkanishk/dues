// Home as data: Books' reads in, the page's rows out (pure, so order, words and which actions exist are tested without a
// database). Only "own" reads come in (Q12: Home never widens, an admin's included).
import type { createBooks } from "@/src/books/books";
import type { AcknowledgeNotice, AnswerPaybackLink, AnswerSamePayment, ConfirmMatch, CorrectExpense, LogExpense, LogNoBillEntry, MoveAttach, MoveBill, OfferPaybackLink, UndoAttach, UndoKeepWhich, UndoPaybackLink, WithdrawPaybackOffer } from "@/src/books/core";
import { minus, type Money, sum } from "@/src/money/money";
import { fileNow, readyFigures, toCheckBills } from "@/src/books/reminders";
import type { Parts } from "./tube";
import * as W from "./words";
import * as SW from "../settings/words";

export type Books = ReturnType<typeof createBooks>;
type Ok<T> = Extract<Awaited<T>, { ok: true }>;
export type Item = Ok<ReturnType<Books["items"]>>["items"][number];
export type NoticeRead = Ok<ReturnType<Books["notices"]>>["notices"][number];
export type HomeRead = Omit<Ok<ReturnType<Books["home"]>>, "ok">;
export type AdvanceRead = Ok<ReturnType<Books["advances"]>>["advances"][number];
export type ExpenseRead = Ok<ReturnType<Books["expense"]>>["expense"];
/** total: rounded up, as the claim shows it; exact: its lines to the paisa, for the tube. */
export type ClaimRead = { readonly id: string; readonly label: string; readonly fundId: string; readonly total: Money | null; readonly exact: Money | null; readonly bills: number; readonly submittedOn: string | null };
export type PromptRead = Omit<Ok<ReturnType<Books["prompt"]>>, "ok">;

/** The only commands Home sends (the server action checks every one again). */
export type HomeCommand = AnswerPaybackLink | AnswerSamePayment | ConfirmMatch | MoveAttach | MoveBill | OfferPaybackLink | WithdrawPaybackOffer | CorrectExpense | AcknowledgeNotice | UndoAttach | UndoPaybackLink | UndoKeepWhich | LogExpense | LogNoBillEntry;
/** The six commands that undo (facts 4). Home offers Undo through three of them, and where another exact reverse exists: OfferPaybackLink (a withdrawn offer's Undo) and WithdrawPaybackOffer (an offer's, Q4 29 Dec). */
export const UNDO_COMMANDS = ["UndoClaimRefundShortfall", "UndoCloseOrder", "UndoPaybackLink", "UndoKeepWhich", "UndoDeleteExpense", "UndoAttach"] as const;

/** quiet: a secondary action, a text button (Withdraw). */
export type Answer = { readonly label: string; readonly command: HomeCommand; readonly quiet?: true };
export type Glyph = "check" | "low" | "age" | "file";
/** The order (owner, settled point 5): two-way questions, then things to fix, then late (longest first), then waiting on someone. */
export type Group = "question" | "fix" | "late" | "waiting";
export const GROUP_ORDER: Record<Group, number> = { question: 0, fix: 1, late: 2, waiting: 3 };
/**
 * One payment in the What for? step (SPEC-people §2): askKind, its person payee's kind is still to ask; payback, no Ordered by;
 * orderer, its Orderer's name (null: Me); its Fund and Trip or event as they are.
 */
export type WhatForPay = { readonly expenseId: string; readonly reference: string; readonly amount: Money | null; readonly payee: string | null; readonly paidOn: string | null; readonly askKind: boolean; readonly payback: boolean; readonly orderer: string | null; readonly fundId: string; readonly purposeId: string | null };
/** One payment as the What for? step shows it: Home's list, and its fresh read before each next payment (actions.whatForPay). */
export const whatForPay = (e: ExpenseRead): WhatForPay => ({ expenseId: e.id, reference: e.reference, amount: e.amount, payee: e.vendor ?? e.payee, paidOn: e.paidOn, askKind: e.askKind, payback: e.payback, orderer: e.orderer, fundId: e.fundId, purposeId: e.purposeId });
/** A Needs-you row. href: the page it opens: bill review (Check N bills), or the payment's page for the rows it answers (payment spec, "Home rows that open this page"). */
export type NeedRow = { readonly key: string; readonly group: Group; readonly glyph: Glyph; readonly title: string; readonly text: W.Line; readonly answers: readonly Answer[]; readonly name?: string | null; readonly whatFor?: readonly WhatForPay[]; readonly whatForLabel?: string; readonly href?: string };
export type DoneRow = { readonly key: string; readonly title: string | null; readonly text: readonly W.Line[]; readonly ok: AcknowledgeNotice; readonly undo: UndoAttach | null; readonly move: { readonly billId: string; readonly ref: string } | null };
export type AdvanceView = { readonly fundId: string; readonly fund: string; readonly state: "green" | "amber" | "red"; readonly left: Money; readonly total: Money; readonly line: W.Line; readonly parts: Parts; readonly amounts: { readonly waiting: Money; readonly ready: Money; readonly sent: Money; readonly out: Money }; readonly gap: W.Line | null };
/** amount: what still waits for a bill; part: "₹2,100.00 of ₹4,870.00 has its bill." when some of the payment already has one. */
/** with: the Orderer, when someone else ordered it, who has the bill ("Bill with Daisy", SPEC-people §5). */
export type WaitRow = { readonly key: string; readonly href?: string; readonly days: number; readonly payee: string; readonly amount: Money | null; readonly part: W.Line | null; readonly whatFor: string | null; readonly fund: string; readonly with: string | null };
/** key: the fund. claimId: its claim being prepared, which "Prepare claim" opens as it is; prepare: without one, whether a claim can be made now. */
export type ReadyRow = { readonly key: string; readonly fund: string; readonly line: string; readonly amount: Money | null; readonly claimId: string | null; readonly prepare: boolean };
/** href: the claim's own page. */
export type SentRow = { readonly key: string; readonly href: string; readonly label: string; readonly days: number; readonly line: string; readonly amount: Money | null; readonly on: string };
/** hint: its What for? hint in effect (none: the sheet's own); purposes: its active Trips or events, for the What for? step. */
export type SheetFund = { readonly id: string; readonly chip: string; readonly name: string; readonly hint: string | null; readonly purposes: readonly { readonly id: string; readonly chip: string }[] };
export type HomeView = {
  readonly name: string;
  readonly needs: readonly NeedRow[];
  readonly done: readonly DoneRow[];
  readonly advances: readonly AdvanceView[];
  readonly waiting: readonly WaitRow[];
  readonly ready: readonly ReadyRow[];
  readonly sent: readonly SentRow[];
  /** purpose: the preselected Purpose and its Fund (sent only while that Fund is chosen); paymentMethodId: the person's
   * default method (their own "Cash"), or none; methods: their own, alphabetical, for "Paid with" (settings spec 28 Dec). */
  readonly sheet: { readonly funds: readonly SheetFund[]; readonly fundId: string; readonly purpose: { readonly id: string; readonly fundId: string } | null; readonly paymentMethodId: string | null; readonly methods: readonly { readonly id: string; readonly chip: string }[]; readonly today: string;
    /** Ordered by (SPEC-people §2): every name A to Z, and the three this person picked last. */
    readonly people: { readonly names: readonly string[]; readonly picked: readonly string[] } };
};

export type Raw = {
  readonly name: string;
  readonly today: string; // YYYY-MM-DD in the Claimant's zone
  readonly items: readonly Item[];
  readonly notices: readonly NoticeRead[];
  readonly home: HomeRead;
  readonly advances: readonly AdvanceRead[];
  readonly prompt: PromptRead;
  readonly expenses: ReadonlyMap<string, ExpenseRead>;
  readonly claims: ReadonlyMap<string, ClaimRead>;
  /** The team list of People (Books.people); absent: none. */
  readonly people?: { readonly persons: readonly { readonly name: string }[]; readonly picked: readonly string[] };
  /** The claim form's fields as the person left them ("" when blank), for Finish your details. */
  readonly profile?: Parameters<typeof SW.missing>[0];
};

export const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const dayMonth = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
export const shortDate = (d: string) => dayMonth.format(new Date(`${d}T00:00:00Z`));
const totalOf = (m: readonly (Money | null | undefined)[]) => sum(m.filter((x): x is Money => !!x));

/** What the status line counts: rows the person can act on. Rows waiting on someone else stay listed but never count. */
export const needsCount = (rows: readonly Pick<NeedRow, "group">[]) => rows.filter((r) => r.group !== "waiting").length;


/** The expense ids Home needs read to word its rows (the server reads each with books.expense). */
export function expenseIdsFor(items: readonly Item[], notices: readonly NoticeRead[], home: HomeRead): string[] {
  const ids = new Set<string>(home.waitingForInvoice.map((w) => w.expenseId));
  for (const i of items) {
    if (i.rule === "needs_description") i.expenseIds.forEach((id) => ids.add(id));
    else if ("expenseId" in i && typeof i.expenseId === "string") ids.add(i.expenseId);
    if (i.rule === "same_payment") ids.add(i.otherId);
    if (i.rule === "check_match") i.couldAlsoBe.forEach((id) => ids.add(id));
  }
  for (const n of notices) if ("expenseId" in n && n.expenseId) ids.add(n.expenseId);
  return [...ids];
}

export type Next = Extract<Item, { rule: "link_as_payback" }>["next"];
const P = W.NEED.payback;
/** link_as_payback: each next step's sentence and where it sits. Only "offer" is answered on Home; mark_payback and the
 * shares are answered on the payment's page (owner H3/H4/PS10), so they sit with the things to fix and open it (PAGED). */
export const NEXT: Record<Next, (name: string | null, left: Money | null, draft?: boolean) => { text: W.Line; group: Group }> = {
  offer: (n) => ({ text: P.offer(n), group: "question" }),
  waiting: (n) => ({ text: P.waiting(n), group: "waiting" }),
  share_waiting: (n) => ({ text: P.waiting(n), group: "waiting" }),
  mark_payback: (_n, _l, draft) => ({ text: draft ? W.OPEN.confirmFirst() : W.OPEN.mark(), group: "fix" }),
  share_or_pick: () => ({ text: W.OPEN.shareOrPick(), group: "fix" }),
  both_paybacks: (n) => ({ text: P.both(n), group: "fix" }),
  fix_expense: (n) => ({ text: P.fix(n), group: "fix" }),
  payback_not_open: (n) => ({ text: P.notOpen(n), group: "fix" }),
  picked: () => ({ text: P.picked(), group: "fix" }),
  say_share: (_n, left) => ({ text: W.OPEN.sayShare(left), group: "fix" }),
  shares_too_much: () => ({ text: W.OPEN.tooMuch(), group: "fix" }),
};
/** A Same bill twice's other side: who claimed or holds it (another person's), else the bill or claim it looks like. */
export const duplicateOf = (i: Extract<Item, { rule: "possible_duplicate" }>) => ({
  by: "claimedBy" in i ? { claimed: i.claimedBy } : "heldBy" in i ? { held: i.heldBy } : {},
  other: "otherReference" in i ? (i.otherReference ?? null) : null,
});
/**
 * A Same bill twice the person can answer on the payment's page: their own pair, or one with another person's live bill (owner,
 * 28 Dec: Different bills, and that person is told). One already claimed stays an admin's step (P5a).
 */
export const answerable = (i: Extract<Item, { rule: "possible_duplicate" }>) => !("claimedBy" in i);
/** The next steps the payment's page answers: their rows open it. */
const PAGED: ReadonlySet<Next> = new Set(["mark_payback", "say_share", "share_or_pick", "shares_too_much"]);

export function homeView(raw: Raw): HomeView {
  const ex = (id: string) => raw.expenses.get(id) ?? null;
  const ref = (id: string) => ex(id)?.reference ?? null;
  /** The payment's own page, by the Dues number shown. */
  const payHref = (id: string) => (ref(id) ? { href: `/payments/${ref(id)}` } : {});
  const pay = (id: string) => {
    const e = ex(id);
    return e && { amount: e.amount, whatFor: e.whatFor, payee: e.vendor ?? e.payee };
  };
  // What of a payment still waits for a bill (its Bills with no document), else its whole amount: never what has its bill.
  const waits = new Map(raw.home.waitingForInvoice.map((w) => [w.expenseId, w.amount]));
  const waitingPay = (id: string) => {
    const p = pay(id);
    const w = waits.get(id);
    return p && w?.paise ? { ...p, amount: w } : p;
  };
  const billPay = (expenseId: string, billId: string) => {
    const p = pay(expenseId);
    const b = ex(expenseId)?.bills.find((x) => x.id === billId);
    return p && b?.amount ? { ...p, amount: b.amount } : p;
  };
  /** The bill's shop: its seller, else whom it was paid to, unless that is the person paid back (a Payback's payee). */
  const shopOf = (id: string) => {
    const e = ex(id);
    return e ? (e.vendor ?? (e.payback ? null : e.payee)) : null;
  };
  const fundName = new Map([...raw.advances.map((a) => [a.fundId, a.name] as const), ...raw.prompt.funds.map((f) => [f.id, f.name] as const)]);

  const toCheck = toCheckBills(raw.home).length;
  const profileLeft = raw.profile ? SW.missing(raw.profile) : "";
  const needs = raw.items
    .flatMap((i): (NeedRow & { days: number })[] => {
      const row = (key: string, group: Group, glyph: Glyph, w: { title: string; text: W.Line }, more: Partial<NeedRow> = {}, d = 0) => [{ key: `${i.rule}:${key}`, group, days: d, glyph, title: w.title, text: w.text, answers: [], ...more }];
      switch (i.rule) {
        case "paid_you_back": {
          const w = W.NEED.paidYouBack(i.paidBackBy, i.amount, i.vendor);
          return row(i.billId, "question", "check", w, {
            name: i.paidBackBy,
            answers: [
              { label: w.answers[0], command: { type: "AnswerPaybackLink", billId: i.billId, answer: "yes" } },
              { label: w.answers[1], command: { type: "AnswerPaybackLink", billId: i.billId, answer: "no" } },
            ],
          });
        }
        case "same_payment": {
          const w = W.NEED.samePayment(i.reference, i.otherReference, pay(i.expenseId));
          return row(i.expenseId, "question", "check", w, {
            answers: [
              { label: w.answers[0], command: { type: "AnswerSamePayment", expenseId: i.expenseId, answer: "same" } },
              { label: w.answers[1], command: { type: "AnswerSamePayment", expenseId: i.expenseId, answer: "different" } },
            ],
          });
        }
        case "check_match": {
          const on = ref(i.expenseId) ?? "";
          const could = i.couldAlsoBe.flatMap((id) => (ref(id) ? [{ id, ref: ref(id)! }] : []));
          const w = W.NEED.checkMatch(i.reference, on, could.map((c) => c.ref));
          return row(i.billId, "question", "check", w, {
            answers: [{ label: w.yes(on), command: { type: "ConfirmMatch", billId: i.billId } }, ...could.map((c) => ({ label: w.move(c.ref), command: { type: "MoveBill", billId: i.billId, toExpenseId: c.id } as MoveBill }))],
          });
        }
        case "possible_duplicate": {
          // Answered on the payment's page (Keep, Different bills): a thing to fix that opens it. Already claimed: ask an admin.
          const { by, other } = duplicateOf(i);
          const w = W.NEED.duplicate(i.reference, other, by);
          return answerable(i) ? row(`${i.billId}:${i.otherId}`, "fix", "low", { title: w.title, text: W.OPEN.duplicate(i.reference, other, by) }, payHref(i.expenseId)) : row(`${i.billId}:${i.otherId}`, "fix", "low", { title: w.title, text: [...w.text, ` ${W.ASK_ADMIN_DIFFERENT}`] });
        }
        case "link_as_payback": {
          const off = i.takenOffDraft ? [P.offDraft] : [];
          const { text, group } = NEXT[i.next](i.heldBy, i.left ?? null, ex(i.expenseId)?.status === "draft");
          return row(i.billId, group, group === "question" ? "check" : "low", { title: P.title(i.heldBy), text: [...text, ...off] }, {
            name: i.heldBy,
            answers:
              i.next === "offer"
                ? [{ label: P.ask(i.heldBy), command: { type: "OfferPaybackLink", billId: i.billId } }]
                : i.next === "waiting" && i.offered // the payer's own unanswered offer, only while it waits (28 Dec)
                  ? [{ label: P.withdraw, command: { type: "WithdrawPaybackOffer", billId: i.billId }, quiet: true }]
                  : [],
            ...(PAGED.has(i.next) ? payHref(i.expenseId) : {}),
          });
        }
        case "mismatch":
          return row(i.expenseId, "fix", "low", W.NEED.mismatch(i.amount, pay(i.expenseId)?.payee ?? null), payHref(i.expenseId));
        case "couldnt_read": {
          const e = ex(i.expenseId);
          return row(i.expenseId, "fix", "low", W.NEED.couldntRead(e && (e.vendor ?? e.payee) ? [`${e.vendor ?? e.payee}${e.paidOn ? `, paid ${shortDate(e.paidOn)}` : ""}`] : []));
        }
        case "needs_description": {
          const list = i.expenseIds.flatMap((id) => {
            const e = ex(id);
            return e ? [whatForPay(e)] : [];
          });
          const w = W.NEED.needsDescription(i.expenseIds.length);
          return row("all", "fix", "low", w, { whatFor: list, whatForLabel: w.open });
        }
        case "draft_waiting":
          return row(i.expenseId, "fix", "low", W.NEED.draftWaiting(i.reference));
        case "newer_file":
        case "shared_returned":
          return row(i.billId, "fix", "low", { title: i.title, text: [i.text] });
        case "goods_late":
          return row(`${i.expenseId}:${i.billId}`, "late", "age", W.NEED.goodsLate(W.lead(billPay(i.expenseId, i.billId)), i.days), payHref(i.expenseId), i.days);
        case "refund_owed":
          return row(i.refundId, "late", "age", W.NEED.refundOwed(i.days), payHref(i.expenseId), i.days);
        case "invoice_waiting":
          return row(i.expenseId, "late", "age", W.NEED.invoiceWaiting(W.lead(waitingPay(i.expenseId)), i.days, ex(i.expenseId)?.orderer ?? null, shopOf(i.expenseId)), payHref(i.expenseId), i.days);
        case "claim_unpaid":
          return row(i.claimId, "late", "age", W.NEED.claimUnpaid(raw.claims.get(i.claimId)?.label ?? i.reference, i.days), { href: `/claims/${i.claimId}` }, i.days);
        default:
          return []; // the Everyone view's admin items never reach an "own" read
      }
    })
    // Check N bills (spec Q3): bill review's list, every bill to check (one definition); each Ready row's "to check" is among them.
    .concat(toCheck ? [{ key: "check_bills", group: "fix" as const, days: 0, glyph: "file" as const, ...W.NEED.checkBills(toCheck), answers: [], href: "/bills/review" }] : [])
    // Finish your details (settings spec 28 Dec): while a field the claim form prints is blank; nothing stored.
    .concat(profileLeft ? [{ key: "profile", group: "fix" as const, days: 0, glyph: "file" as const, title: SW.NUDGE.title, text: SW.NUDGE.text(profileLeft), answers: [], href: "/settings#you" }] : [])
    .map((r, n) => ({ r, n }))
    .sort((a, b) => GROUP_ORDER[a.r.group] - GROUP_ORDER[b.r.group] || (a.r.group === "late" ? b.r.days - a.r.days : 0) || a.n - b.n)
    .map(({ r: { days: _d, ...r } }) => r);

  // Move (MoveAttach) shows where Undo does (the notice stands only while attachRefusal allows both); the picker lists
  // the payment's others by its reference, and the engine decides on the one picked.
  const movable = (expenseId: string, billId: string) => {
    const r = ex(expenseId)?.reference;
    return r ? { billId, ref: r } : null;
  };
  const done = raw.notices.map((n): DoneRow => {
    const ok: AcknowledgeNotice =
      n.notice === "same_file" ? { type: "AcknowledgeNotice", billId: n.billId, paperlessId: n.paperlessId } : n.notice === "said_different" ? { type: "AcknowledgeNotice", billId: n.billId, pair: n.pair } : { type: "AcknowledgeNotice", billId: n.billId };
    const key = `${n.notice}:${n.billId}:${"paperlessId" in n ? n.paperlessId : "pair" in n ? n.pair : ""}`;
    switch (n.notice) {
      case "invoice_added":
        return { key, title: null, text: [W.DONE.billAdded(n.amount, n.vendor, n.whatFor, n.stillExpected), ...n.changed.map((c) => W.DONE.changed(c.amount, c.change, c.billIs === "claimed_without_bill"))], ok, undo: { type: "UndoAttach", billId: n.billId }, move: movable(n.expenseId, n.billId) };
      case "same_file": {
        const w = W.DONE.sameFile(n.reference);
        return { key, title: w.title, text: [w.text], ok, undo: null, move: null };
      }
      case "different_bill":
      case "said_different":
        return { key, title: n.title, text: [[n.text]], ok, undo: null, move: null };
      case "picked_you": {
        const w = W.DONE.pickedYou(n.pickedBy, n.reference, ("shareCleared" in n && n.shareCleared) || null, ex(n.expenseId)?.bills.find((b) => b.id === n.billId)?.amount ?? null);
        return { key, title: w.title, text: [w.text], ok, undo: null, move: null };
      }
      case "picked_other": {
        const w = W.DONE.pickedOther(n.claimedBy, n.reference, "takenOffDraft" in n && !!n.takenOffDraft);
        return { key, title: w.title, text: [w.text], ok, undo: null, move: null };
      }
      case "pick_ended": {
        const w = W.DONE.pickEnded(n.reference);
        return { key, title: w.title, text: [w.text], ok, undo: null, move: null };
      }
    }
  });

  // The three lists, and per Fund what the tube splits: waiting (what was paid), ready (to claim) and sent (claimed).
  const waiting = raw.home.waitingForInvoice.flatMap((w): (WaitRow & { fundId: string })[] => {
    const e = ex(w.expenseId);
    if (!e) return [];
    const amount = w.amount.paise ? w.amount : e.amount;
    const part = e.amount && amount && amount.paise < e.amount.paise ? W.hasItsBill(minus(e.amount, amount), e.amount) : null;
    return [{ key: w.expenseId, ...payHref(w.expenseId), fundId: e.fundId, days: e.paidOn ? days(e.paidOn, raw.today) : 0, payee: e.vendor ?? e.payee ?? e.reference, amount, part, whatFor: e.whatFor, fund: fundName.get(e.fundId) ?? "", with: e.orderer }];
  });
  // Round 4 (decided): a Bill that waits for the person's answer (blocked) counts in Ready, and the row says how many.
  const ready = raw.home.readyToFile.flatMap((f) => {
    const { bills: n, toCheck, answer, amount } = readyFigures(f);
    if (!n) return [];
    const own = f.bills.flatMap((b) => b.amount ?? []);
    // The tube's part is exact paise, every Bill and the draft together: the row's total is rounded up, the advance is not.
    const exact = sum([...own, ...(f.draft ? [f.draft.notEstimated, f.draft.estimated] : [])]);
    return [{ key: f.fundId, fundId: f.fundId, fund: fundName.get(f.fundId) ?? "", line: W.readyLine(n, toCheck, answer), amount, exact, claimId: f.draft?.claimId ?? null, prepare: !f.draft && fileNow(f).length > 0 }];
  });
  const sent = raw.home.filedAwaitingMoney.flatMap((c) => {
    const claim = raw.claims.get(c.claimId);
    if (!claim) return [];
    const on = claim.submittedOn ?? raw.today;
    return [{ key: c.claimId, href: `/claims/${c.claimId}`, fundId: claim.fundId, label: claim.label, days: days(on, raw.today), line: W.sentFrom(fundName.get(claim.fundId) ?? "", claim.bills), amount: claim.total, exact: claim.exact ?? claim.total, on: shortDate(on) }];
  });

  const advances = raw.advances.flatMap((a): AdvanceView[] => {
    if (a.state === "hidden" || !a.total || !a.left) return []; // no advance on this Fund: no block
    const w = totalOf(waiting.filter((r) => r.fundId === a.fundId).map((r) => r.amount));
    const r = totalOf(ready.filter((x) => x.fundId === a.fundId).map((x) => x.exact));
    const s = totalOf(sent.filter((x) => x.fundId === a.fundId).map((x) => x.exact));
    // ponytail: the tube splits left + the three lists; "Out" is the advance's own (total less left). What Out holds beyond
    // them (a refund to come, a claim paid short, a closed payment; or bills above what was paid) is said under the tube, not
    // drawn. A segment per reason if the owner wants Out drawn whole.
    const out = minus(a.total, a.left);
    const off = out.paise - (w.paise + r.paise + s.paise);
    return [
      {
        fundId: a.fundId,
        fund: a.name,
        state: a.state,
        left: a.left,
        total: a.total,
        line: W.advanceLine(a.left, a.total),
        parts: { left: a.left.paise, waiting: w.paise, ready: r.paise, sent: s.paise },
        amounts: { waiting: w, ready: r, sent: s, out },
        gap: off === 0 ? null : W.outGap({ ...out, paise: off }),
      },
    ];
  });

  const preselected = raw.prompt.purposes.find((p) => p.id === raw.prompt.preselectedPurposeId);
  return {
    name: raw.name,
    needs,
    done,
    advances,
    waiting: waiting.map(({ fundId: _f, ...w }) => w),
    ready: ready.map(({ fundId: _f, exact: _x, ...r }) => r),
    sent: sent.map(({ fundId: _f, exact: _x, ...s }) => s),
    sheet: {
      funds: raw.prompt.funds.map((f) => ({ id: f.id, chip: f.chip, name: f.name, hint: f.whatForHint ?? null, purposes: raw.prompt.purposes.filter((p) => p.fundId === f.id).map((p) => ({ id: p.id, chip: p.name })) })),
      fundId: raw.prompt.preselectedFundId,
      purpose: preselected ? { id: preselected.id, fundId: preselected.fundId } : null,
      paymentMethodId: raw.prompt.preselectedPaymentMethodId,
      methods: raw.prompt.paymentMethods.map((m) => ({ id: m.id, chip: m.label })),
      today: raw.today,
      people: { names: raw.people?.persons.map((p) => p.name) ?? [], picked: raw.people?.picked ?? [] },
    },
  };
}
