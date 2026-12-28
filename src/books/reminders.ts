// Reminders' rules (design §8, reminders spec): pure, a snapshot of one Claimant's books and the clock in, attention
// items out. Nothing is stored: an item exists exactly while its condition holds, so it clears without a dismissal.
import { claimTotal, type Money, sum } from "@/src/money/money";
import type { DuplicateWarning, SharedBill } from "./duplicates";
import { attachRefusal, isLeftover, type AutoAttach, type Cut, undoCuts, awaited, type ClaimState, claimable, deriveExpense, described, type Duplicate, deriveBill, estimated, type ExpenseState, type FileBlock, fileBlock, linkable, type NewerFileRefusal, newerWaiting, openCheck, type Person, type RefundState, type Slice, todayIn, toCheck, locked, type Whose } from "./core";

const DAY = 86_400_000;

/** An Expense as Reminders reads it: its state, and when it was logged (a draft ages from then). */
export type AttentionExpense = Omit<ExpenseState, "refunds"> & { readonly loggedAt: Date; refunds: AttentionRefund[] };
/** A Refund as Reminders reads it: its state, and since when it has been expected (when it was recorded). */
export type AttentionRefund = RefundState & { readonly expectedSince: Date };
/** What the rules read for one Claimant (design §8 "attentionSnapshot"). */
export type AttentionSnapshot = {
  readonly expenses: readonly AttentionExpense[];
  /** Their Claims, each with the day it was (last) submitted. */
  readonly claims: readonly (ClaimState & { readonly submittedOn: string | null })[];
  /** The duplicate guard's open warnings about their Bills (duplicates.ts, read across Claimants); absent: none read. */
  readonly duplicates?: readonly DuplicateWarning[];
  /** Their Bills another Claimant holds too, with no confirmed Payback link (duplicates.ts sharedBills); absent: none read. */
  readonly shared?: readonly SharedBill[];
  /** What the duplicate guard blocks each ready Bill on, as filing its File would read it (Slice.duplicates); absent: none. */
  readonly blockers?: Readonly<Record<string, readonly Duplicate[]>>;
  /** Per blocked Bill, the other Claimant whose Ledger line or Bill blocks it (Slice.whose). */
  readonly whose?: Readonly<Record<string, Whose>>;
  /** Shared Bills whose copy another Claimant recorded as returned, and who, by id (duplicates.ts returnedCopies); absent: none read. */
  readonly returned?: readonly { readonly billId: string; readonly returnedBy: string }[];
  /** The team list (People), for a Payback's payee; absent: none read. */
  readonly persons?: readonly Person[];
};
export type AttentionItem =
  | { readonly rule: "draft_waiting"; readonly title: "Draft waiting"; readonly expenseId: string }
  | { readonly rule: "goods_late"; readonly title: "Goods late"; readonly expenseId: string; readonly billId: string; readonly days: number }
  | { readonly rule: "refund_owed"; readonly title: "Refund owed"; readonly expenseId: string; readonly refundId: string; readonly days: number }
  | { readonly rule: "invoice_waiting"; readonly title: "Invoice waiting"; readonly expenseId: string; readonly days: number }
  | { readonly rule: "mismatch"; readonly title: "Mismatch"; readonly expenseId: string; readonly amount: Money }
  /** couldAlsoBe: the Claimant's other Expenses the Bill could be, as the Check names them (Home's "It could be E-7"). */
  | { readonly rule: "check_match"; readonly title: "Check match"; readonly expenseId: string; readonly billId: string; readonly couldAlsoBe: readonly string[] }
  /** A Payment proof whose amount, or a document's Bill whose total or date, could not be read (document-intake "Couldn't read this payment"): until entered. */
  | { readonly rule: "couldnt_read"; readonly title: "Couldn't read"; readonly expenseId: string }
  /** "Same payment as E-x?" (document-intake): offered, never merged. */
  | { readonly rule: "same_payment"; readonly title: "Same payment?"; readonly expenseId: string; readonly otherId: string }
  | { readonly rule: "needs_description"; readonly title: string; readonly expenseIds: readonly string[] }
  | { readonly rule: "claim_unpaid"; readonly title: "Claim unpaid"; readonly claimId: string; readonly days: number }
  | ({ readonly rule: "possible_duplicate"; readonly title: "Possible duplicate" } & Omit<DuplicateWarning, "claimantId">)
  /**
   * Who acts next (owner PB1, PB6): offer, this side is the Payback and an offer would be made; waiting, the other side is
   * (its Expense open and this one askable, or its Expense a draft or closed, so it acts first), or this side offered; mark_payback, neither side is a Payback, so either may say "this was a Payback". Or why no link
   * can be made (orchestrator, 13 Dec 2026): share_or_pick, three or more hold it and nobody said a share yet, so each is
   * invited to say their share or ask an admin to pick who claims it (owner, 15 Dec 2026); both_paybacks, "other side already a
   * Payback"; fix_expense, the other side is the Payback but this Expense would refuse the yes (PB3), "fix your Expense first";
   * payback_not_open, this side is the Payback but its Expense is a draft or closed (offered or not; it wins over waiting), so the offer or its yes would be refused, "can't
   * link: your Expense is a draft or closed". Or, once anyone said "I paid only part of this bill" (owner N18; the pair is gone
   * once every share is said and they fit): share_waiting, this side said its share and another holder has not; say_share,
   * another holder said theirs and this side has not ("say your share", with what is left); shares_too_much, every share is
   * said but together they are more than the bill (a total corrected since), with what is left for this one. A shared
   * Bill whose shares fit is no item. One item per Bill once three or more hold it. picked: an admin picked another holder's
   * copy to claim the bill and this one came after, so it is blocked; ask an admin to pick again (owner, 15 Dec 2026). The
   * picked copy itself is no item.
   */
  | {
      readonly rule: "link_as_payback";
      readonly title: "Link as payback?";
      readonly billId: string;
      readonly otherClaimantId: string;
      readonly next: "offer" | "waiting" | "mark_payback" | "share_or_pick" | "both_paybacks" | "fix_expense" | "payback_not_open" | "share_waiting" | "say_share" | "shares_too_much" | "picked" | "not_payee";
      /** not_payee: this side's Payback paid this payee, a Person linked to another Claimant than the one holding the bill (SPEC-people §6). */
      readonly payee?: string;
      /** Dues took this copy off its Draft Claim when the other Claimant's upload of the same file arrived (owner Q10). */
      readonly takenOffDraft?: true;
      /** This side offered the link and it is not answered yet: the payer may withdraw it (WithdrawPaybackOffer). */
      readonly offered?: true;
      /** say_share and shares_too_much: the bill less the other holders' shares, the most this side's share may be. */
      readonly left?: Money;
      /** share_or_pick, share_waiting and say_share: every other holder who has not said their share, by id; absent: none. */
      readonly yetToSay?: readonly string[];
    }
  /**
   * A newer file for a Bill's document waits for its Claimant's choice: Use the newer file / Keep the first file (owner P13).
   * claim: where the Bill is: on none (offDraft: Dues took it off the Draft Claim), or on a sent ("submitted") or paid
   * ("reimbursed") Claim, where the first file stays and is not swapped. Books words it (NEWER_FILE_WORDS).
   */
  | {
      readonly rule: "newer_file";
      readonly title: "Newer file";
      readonly expenseId: string;
      readonly billId: string;
      readonly paperlessId: number;
      readonly amount: Money | null;
      readonly claim: "none" | "submitted" | "reimbursed";
      readonly offDraft: boolean;
      /** Dues did not use the newer file its Claimant chose, and why: the item stays until they say OK (Keep the first file). */
      readonly refused?: NewerFileRefusal;
    }
  /**
   * Another holder of this shared Bill recorded their copy as returned (returnedBy, by id) while this copy is still claimed
   * or claimable: "<name> recorded bill <reference> as returned. If your part came back too, record it on your payment."
   * (core shareWords; draft words, for the owner's word sheet). Gone once this copy is returned or any of it is expected back; never for a reimbursed copy or a closed payment (nothing left to record). One per Bill.
   */
  | { readonly rule: "shared_returned"; readonly title: "A bill you share was returned"; readonly billId: string; readonly returnedBy: string }
  /** "<other> says he paid you back <amount> for <vendor>: yes / no" (owner PB1), on the colleague's copy. */
  | { readonly rule: "paid_you_back"; readonly title: "Paid you back?"; readonly billId: string; readonly otherClaimantId: string; readonly amount: Money | null; readonly vendor: string | null };

/**
 * A Notice (GLOSSARY): a one-time message about what Dues did on its own, distinct from an Attention item. "₹2,100 invoice
 * added to <vendor> · <what for>. ₹2,770 still expected." with Undo and Move (bill-matching "Dues says what an auto-attach
 * did"), until acknowledged (AcknowledgeNotice), its Claim submitted, or Undo would be refused. vendor: the Expense's
 * vendor, else its payee; stillExpected: every Bill of it still waiting for its invoice, null when none. changed: each
 * other waiting Bill the attach and its later Readings changed, beyond a split's own amount (which stillExpected says), and
 * by how much, one line each after the first (proposed words, for the owner to approve):
 *   used_up: "₹870 no longer expected: this bill covers it."
 *   less:    "₹100 less expected: this bill covers it."
 *   more:    "₹50 expected again: this bill no longer covers it."
 * billIs: "expected", a Bill waiting for its invoice; "claimed_without_bill", a line Claimed without a bill (on a Draft Claim or
 * ready to file), never said as expected (proposed words, for the owner to approve):
 *   used_up: "₹870 claimed without a bill taken off: this bill covers it."
 *   less:    "₹100 less claimed without a bill: this bill covers it."
 *   more:    "₹50 more claimed without a bill: this bill no longer covers it."
 * onUndo: what Undo or Move would cut off a line Claimed without a bill past what it gives back (undoCuts), the Bills since covering
 * the Payment, so it is said before either is chosen (owner: automatic changes shown before confirm). No words yet: the
 * owner words them before they are shown.
 */
export type Notice = {
  readonly notice: "invoice_added";
  readonly title: "Invoice added";
  readonly expenseId: string;
  readonly billId: string;
  readonly amount: Money;
  readonly vendor: string | null;
  readonly whatFor: string | null;
  readonly stillExpected: Money | null;
  readonly changed: readonly { readonly billId: string; readonly amount: Money; readonly change: "used_up" | "less" | "more"; readonly billIs: "expected" | "claimed_without_bill" }[];
  readonly onUndo: readonly Cut[];
};

/** One Claimant's Notices, from their Expenses, who else holds their Bills (Slice.peers) and what points at them (Slice.pointedAt), as UndoAttach reads them. */
export function notices(expenses: readonly ExpenseState[], peers: Slice["peers"] = {}, pointedAt: Slice["pointedAt"] = []): Notice[] {
  const slice = { expenses: Object.fromEntries(expenses.map((e) => [e.id, e])), peers, pointedAt };
  return expenses.flatMap((e) => {
    const waiting = e.bills.filter((b) => lacksDocument(b) && b.amount);
    const stillExpected = waiting.length ? sum(waiting.map((b) => b.amount!)) : null;
    return e.bills
      .filter((b) => b.autoAttach?.notice && !attachRefusal(slice, e, b))
      .map((b): Notice => ({ notice: "invoice_added", title: "Invoice added", expenseId: e.id, billId: b.id, amount: b.amount!, vendor: e.vendor ?? e.payee, whatFor: e.whatFor, stillExpected, changed: changedBy(e, b.autoAttach!), onUndo: undoCuts(e, b) }));
  });
}

/**
 * What an attach and its Readings changed on each other waiting Bill: from what it waited for before (its amount less what
 * they moved, or nothing if something else had used it up and they reopened it) to now (nothing once used up).
 */
function changedBy(e: ExpenseState, attach: AutoAttach): Notice["changed"] {
  const own = attach.as === "split" ? attach.moved.slice(1) : attach.moved; // a split's first move is the split itself
  const ids = new Set([...own.map((m) => m.billId), ...(attach.usedUp ?? []), ...(attach.reopened ?? [])]);
  return [...ids].flatMap((billId) => {
    const u = e.bills.find((x) => x.id === billId);
    if (!u?.amount) return [];
    const now = u.cancelled ? 0 : u.amount.paise;
    const before = attach.reopened?.includes(billId) ? 0 : u.amount.paise - own.filter((m) => m.billId === billId).reduce((t, m) => t + m.paise, 0);
    const by = now - before;
    if (!by) return [];
    const billIs = isLeftover(u) ? "claimed_without_bill" : "expected";
    return [{ billId, amount: { ...u.amount, paise: Math.abs(by) }, change: now === 0 ? "used_up" : by < 0 ? "less" : "more", billIs }];
  });
}

/** A live Bill still owed its document: not cancelled, not a No bill, none attached. */
const lacksDocument = (b: ExpenseState["bills"][number]) => !b.cancelled && b.kind !== "no_bill" && b.paperlessId === null;

/**
 * In Waiting for invoice (expense-tracking "Home lists and the Advance block"): an open Expense with any live Bill that
 * lacks a document (owner M1), so a split order keeps waiting until its last invoice arrives.
 */
export function waitingForInvoice(expense: ExpenseState) {
  return deriveExpense(expense).status === "open" && expense.bills.some(lacksDocument);
}

/** Whole calendar days from one business date to another ("YYYY-MM-DD"). */
const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** The attention items for one Claimant at `now`, every age counted in their zone. */
export function attentionItems(snapshot: AttentionSnapshot, now: Date, zone: string): AttentionItem[] {
  const today = todayIn(zone, now);
  const items: AttentionItem[] = [];
  const undescribed: string[] = [];
  for (const e of snapshot.expenses) {
    // Counted in hours from logging, not calendar days (reminders "Ageing in the Claimant's zone"; owner M3).
    if (e.draft && !e.closedReason && now.getTime() - e.loggedAt.getTime() > DAY) items.push({ rule: "draft_waiting", title: "Draft waiting", expenseId: e.id });
    const refundsOwed = (of: readonly AttentionRefund[]) =>
      of.flatMap((r) => {
        const days = daysFrom(todayIn(zone, r.expectedSince), today);
        return awaited(r) && days > 10 ? [{ rule: "refund_owed" as const, title: "Refund owed" as const, expenseId: e.id, refundId: r.id, days }] : [];
      });
    // On any Expense, a draft's and a sent or paid one's included: the choice is the Claimant's however the Expense stands.
    // Not while the chosen newer file is being read (reread): Intake ends that by itself.
    for (const b of e.bills)
      if (b.newer && !b.reread && !b.cancelled && b.paperlessId !== null)
        items.push({
          rule: "newer_file",
          title: "Newer file",
          expenseId: e.id,
          billId: b.id,
          paperlessId: b.paperlessId,
          amount: b.amount,
          claim: b.claim === "submitted" || b.claim === "reimbursed" ? b.claim : "none",
          offDraft: !!b.newer.offDraft,
          ...(b.newer.refused && { refused: b.newer.refused }),
        });
    const { status, reason } = deriveExpense(e);
    if (status !== "open") {
      // On a closed Expense only a partial Refund a Recall turned net raises it: its Bill, left on its Claim at the close,
      // came off it cancelled (owner H5, 14 Dec 2026). One the close kept expected does not: nothing there clears it.
      // ponytail: derived, not stored; a net Refund kept expected on a Bill that close left reads as H5 too once recalled.
      const recalled = new Set(e.bills.filter((b) => b.leftOnClaim && b.cancelled).map((b) => b.id));
      if (e.closedReason) items.push(...refundsOwed(e.refunds.filter((r) => r.reason === "partial" && r.billId && recalled.has(r.billId))));
      continue; // the other rules speak of open Expenses only
    }
    const paidDays = e.paidOn ? daysFrom(e.paidOn, today) : null;
    if (!described(e.whatFor)) undescribed.push(e.id);
    // A blank the reader left: the Payment's amount, or a document's Bill's total, or its date (no date, so not Fulfilled).
    if (!e.amount || e.bills.some((b) => !b.cancelled && b.paperlessId !== null && (!b.amount || (!b.billDate && !b.fulfilledOn)))) items.push({ rule: "couldnt_read", title: "Couldn't read", expenseId: e.id });
    // Until answered: "different" clears it; "same" closes one of the two (AnswerSamePayment asks the same).
    const other = e.samePaymentAs ? snapshot.expenses.find((o) => o.id === e.samePaymentAs) : undefined;
    // Absent: the other one was deleted, so there is nothing to ask.
    if (other && !other.closedReason && !other.draft) items.push({ rule: "same_payment", title: "Same payment?", expenseId: e.id, otherId: other.id });
    for (const b of e.bills) {
      if (openCheck(b) && !b.cancelled) items.push({ rule: "check_match", title: "Check match", expenseId: e.id, billId: b.id, couldAlsoBe: b.couldAlsoBe! });
      // Expected: goods not yet arrived. A Fulfilled Bill with no document is Invoice waiting's, never its own item.
      if (!b.cancelled && !b.fulfilledOn && paidDays !== null && paidDays > 7) items.push({ rule: "goods_late", title: "Goods late", expenseId: e.id, billId: b.id, days: paidDays });
    }
    items.push(...refundsOwed(e.refunds));
    // The only invoice reminder: one per Expense however many Bills lack a document, for as long as it waits. Only for
    // delivered Bills: goods still expected are Goods late's alone (owner M2).
    if (paidDays !== null && paidDays > 14 && e.bills.some((b) => lacksDocument(b) && b.fulfilledOn)) items.push({ rule: "invoice_waiting", title: "Invoice waiting", expenseId: e.id, days: paidDays });
    // Books' own Mismatch (design §8: reused, not re-derived): nothing expected, yet the Open amount is not zero. At once.
    if (reason?.code === "mismatch") items.push({ rule: "mismatch", title: "Mismatch", expenseId: e.id, amount: reason.amount });
  }
  // One grouped item, never one per Expense (reminders "Needs description grouped").
  if (undescribed.length) {
    const title = undescribed.length === 1 ? "1 payment needs a description" : `${undescribed.length} payments need a description`;
    items.push({ rule: "needs_description", title, expenseIds: undescribed });
  }
  // Only while Mickey can still record his part (ReturnBill / ExpectRefund refuse a reimbursed copy or a closed payment);
  // one item per bill, naming the first holder who returned theirs.
  const toldOf = new Set<string>();
  for (const { billId, returnedBy } of snapshot.returned ?? []) {
    const e = snapshot.expenses.find((x) => !x.closedReason && x.bills.some((b) => b.id === billId && !b.cancelled && b.claim !== "reimbursed"));
    if (!e || toldOf.has(billId) || e.refunds.some((r) => r.billId === billId)) continue;
    toldOf.add(billId);
    items.push({ rule: "shared_returned", title: "A bill you share was returned", billId, returnedBy });
  }
  for (const c of snapshot.claims) {
    const days = c.submittedOn ? daysFrom(c.submittedOn, today) : 0;
    if (c.status === "submitted" && days > 45) items.push({ rule: "claim_unpaid", title: "Claim unpaid", claimId: c.id, days });
  }
  // "Same thing or different?", asked once per warning until it is resolved (duplicate-guard "Resolving a warning").
  for (const { billId, otherId, otherClaimantId } of snapshot.duplicates ?? []) items.push({ rule: "possible_duplicate", title: "Possible duplicate", billId, otherId, otherClaimantId });
  // Both Claimants are asked, never first-claimer-wins (paybacks "Unlinked shared Bill blocks both Claimants"); an offer
  // turns the colleague's item into its yes / no (owner PB1).
  // Never a yes the link would refuse (PB3, or a third Claimant holding a copy): the colleague sees Link as payback? instead.
  const askable = (billId: string) => snapshot.expenses.some((e) => e.bills.some((b) => b.id === billId && linkable(e, b)));
  // The offer's own gate (core OfferPaybackLink): the Payback's Expense a draft or closed refuses it.
  const notOpen = (billId: string) => snapshot.expenses.some((e) => (e.draft || e.closedReason) && e.bills.some((b) => b.id === billId));
  const shown = new Set<string>(); // Bills held by three or more, or with a share said: one item each
  // A copy an admin passed by for another holder's: told so whichever holder's row comes first (never "wait for shares").
  // A Payback's payee linked to another Claimant than the colleague holding the bill (SPEC-people §6): no offer, said so.
  const payeeOf = (billId: string) => {
    const e = snapshot.expenses.find((x) => x.payback && x.bills.some((b) => b.id === billId));
    return e?.ordererId ? snapshot.persons?.find((p) => p.id === e.ordererId) : undefined;
  };
  const pickedFor = new Set((snapshot.shared ?? []).filter((s) => s.otherPicked).map((s) => s.billId));
  for (const s of snapshot.shared ?? []) {
    if (s.shares?.fit || s.picked) continue; // each claims their own share, or an admin picked this copy: nobody blocks it
    const asked = s.otherOffered && s.otherPayback && s.otherOpen && s.otherHolders === 1 && askable(s.billId);
    // A pair one side of which is claimed already (a submitted or reimbursed Claim) is not asked "Link as payback?": the
    // other copy is blocked as "claimed by", on Ready to file as in the refusal. An offer already made is still answered.
    if (s.claimed && !asked) continue;
    const share = shareNext(s);
    const payee = s.payback && !s.otherPayback ? payeeOf(s.billId) : undefined;
    const notPayee = !!payee?.claimantId && payee.claimantId !== s.otherClaimantId && s.otherHolders === 1;
    const many = pickedFor.has(s.billId) ? ("picked" as const) : (share ?? (s.otherHolders > 1 ? ("share_or_pick" as const) : notPayee ? ("not_payee" as const) : null));
    if (many && !asked) {
      if (shown.has(s.billId)) continue;
      shown.add(s.billId);
    }
    items.push(
      asked
        ? { rule: "paid_you_back", title: "Paid you back?", billId: s.billId, otherClaimantId: s.otherClaimantId, amount: s.otherPayment, vendor: s.vendor }
        : {
            rule: "link_as_payback",
            title: "Link as payback?",
            billId: s.billId,
            otherClaimantId: s.otherClaimantId,
            ...(s.takenOffDraft && { takenOffDraft: true as const }),
            ...(s.offered && { offered: true as const }),
            ...(many !== "picked" && share && share !== "share_waiting" && s.shares!.left && { left: s.shares!.left }),
            ...(many && many !== "shares_too_much" && many !== "picked" && s.shares?.unsaid.length && { yetToSay: s.shares.unsaid }),
            ...(many === "not_payee" && { payee: payee!.name }),
            next:
              many ??
              (s.payback && s.otherPayback
                  ? "both_paybacks"
                  : s.payback && notOpen(s.billId) // the payer's own Expense a draft or closed, offered or not: "can't link" wins
                    ? "payback_not_open"
                    : s.offered
                      ? "waiting"
                      : s.payback
                        ? "offer"
                        : !s.otherPayback
                          ? "mark_payback"
                          : askable(s.billId) || !s.otherOpen // the payer's Expense a draft or closed: theirs to act on first
                            ? "waiting"
                            : "fix_expense"),
          },
    );
  }
  return items;
}

/** Why a ready Bill Home shows on Ready to file is held off any Claim beyond fileBlock: an open Check, a newer file. */
export type HomeBlock = { readonly reason: "check" } | { readonly reason: "newer_file" };

/** Where a shared Bill stands once anyone said a share (owner N18), or null while no one has. */
function shareNext(s: SharedBill) {
  if (!s.shares) return null;
  if (s.shares.own) return s.shares.others === "all" ? ("shares_too_much" as const) : ("share_waiting" as const);
  return s.shares.others === "none" ? null : ("say_share" as const);
}

export type ToCheck = { readonly billId: string; readonly expenseId: string };
type ReadyFile = { readonly bills: readonly (ToCheck & { readonly toCheck: boolean })[]; readonly draft: { readonly toCheck: readonly ToCheck[] } | null };
/** A Ready File's Bills to check, its draft Claim's too: Home's "N to check" on that File's row. */
export const toCheckIn = (f: ReadyFile): ToCheck[] => [...f.bills.filter((b) => b.toCheck).map(({ billId, expenseId }) => ({ billId, expenseId })), ...(f.draft?.toCheck ?? [])];
/** What a Ready File's claim may take now: its fileable Bills less those to check (a bill not yet checked never goes on a claim). */
export const fileNow = (f: { readonly billIds: readonly string[]; readonly bills: readonly { readonly billId: string; readonly toCheck: boolean }[] }) => {
  const held = new Set(f.bills.filter((b) => b.toCheck).map((b) => b.billId));
  return f.billIds.filter((id) => !held.has(id));
};
/**
 * A Ready row's figures, the one definition (Home's Ready row, the Everyone page): how many bills, how many to check, how
 * many wait for the person's answer (round 4: a blocked Bill counts in Ready), and the amount: the Bills' full figure rounded
 * up as a claim's, blocked ones included, else (only a draft claim) the draft's; never the two summed (owner FL3).
 */
export function readyFigures(f: ReturnType<typeof homeLists>["readyToFile"][number]) {
  const own = f.bills.flatMap((b) => b.amount ?? []);
  return {
    bills: f.bills.length + (f.draft?.billIds.length ?? 0),
    toCheck: toCheckIn(f).length,
    answer: f.bills.filter((b) => b.block).length,
    amount: own.length ? claimTotal(own) : (f.draft?.total ?? null),
  };
}
/** To check (GLOSSARY): every own Bill with a document not confirmed, wherever its payment stands (a draft payment, a
 *  delivery not yet come, held, on a Draft Claim); a sent one can't change, so it is not. "Check N bills" counts these and
 *  bill review lists exactly these; each Ready File's "N to check" is among them. */
export const toCheckBills = (home: { readonly toCheck: readonly ToCheck[] }) => home.toCheck;

/**
 * Home's three lists as data (expense-tracking "Home lists and the Advance block"): Waiting for invoice; Ready to file,
 * every ready Bill with why filing would not take it now (fileBlock, claimableBill's rule), in one File per Claim that
 * would be built, so one per Fund (claims "One Claim per Fund"), in the order first met, with the Fund's draft Claim merged
 * in (owner FL4); Filed awaiting money, submitted Claims not yet reimbursed. A draft Expense is on none of them.
 */
export function homeLists(snapshot: AttentionSnapshot) {
  const slice = { newIds: [], expenses: Object.fromEntries(snapshot.expenses.map((e) => [e.id, e])), duplicates: snapshot.blockers, whose: snapshot.whose };
  const drafts = new Map(snapshot.claims.filter((c) => c.status === "draft").map((c) => [c.id, c]));
  /** HomeBlock: a ready Bill an open Check or a newer file holds, which fileBlock leaves off: on Ready too, as blocked. */
  type Line = { billId: string; expenseId: string; block: FileBlock | HomeBlock | null; amount: Money | null; estimated: boolean; toCheck: boolean };
  const files = new Map<string, { lines: Line[]; draft: { claimId: string; lines: Line[] } | null }>();
  const fileOf = (fundId: string) => files.get(fundId) ?? files.set(fundId, { lines: [], draft: null }).get(fundId)!;
  for (const e of snapshot.expenses) {
    for (const b of e.bills) {
      const draft = b.claimId ? drafts.get(b.claimId) : undefined;
      if (draft) {
        // Its lines as claimView reads them; a Fund has at most one draft Claim (claims "One draft per Fund").
        const file = fileOf(draft.fundId);
        file.draft ??= { claimId: draft.id, lines: [] };
        file.draft.lines.push({ billId: b.id, expenseId: e.id, block: null, amount: claimable(e, b.id).amount, estimated: estimated(b), toCheck: toCheck(b) });
        continue;
      }
      // Shown with its block, never dropped silently (duplicate-guard "Cross-Claimant disclosure"; claims "Default selection").
      // Home round 4: every rupee of Out sits in one part, so a Bill held by an open Check or a newer file counts in Ready too.
      const held: HomeBlock | null = !e.draft && !e.closedReason && deriveBill(b) === "ready" ? (openCheck(b) ? { reason: "check" } : newerWaiting(b) ? { reason: "newer_file" } : null) : null;
      const found = fileBlock(slice, b.id);
      const block = found === undefined ? (held ?? undefined) : found;
      if (block === undefined) continue;
      fileOf(e.fundId).lines.push({ billId: b.id, expenseId: e.id, block, amount: claimable(e, b.id).amount, estimated: estimated(b), toCheck: toCheck(b) });
    }
  }
  const amounts = (lines: Line[]) => lines.flatMap((l) => (l.amount ? [l.amount] : []));
  // Owner FL3: how much of a total is estimated (unverified) and how much not (a confirmed total, or the Claimant's own on a
  // Bill with no document), each exact in paise; the total stays rounded up, so the parts may sum below it (the UI labels it).
  const split = (lines: Line[]) => ({ notEstimated: sum(amounts(lines.filter((l) => !l.estimated))), estimated: sum(amounts(lines.filter((l) => l.estimated))) });
  return {
    // amount: what still waits for a bill, its Bills with no document; an order's added bill is in Ready, never here too.
    waitingForInvoice: snapshot.expenses.filter(waitingForInvoice).map((e) => ({ expenseId: e.id, amount: sum(e.bills.filter(lacksDocument).flatMap((b) => claimable(e, b.id).amount ?? [])) })),
    // billIds: what filing the File sends; total: theirs, rounded up (claims "Total rounded up"). The draft Claim filing adds
    // onto (C3) is beside them with its own total, never summed in (owner question FL3).
    readyToFile: [...files].map(([fundId, { lines, draft }]) => {
      const fileable = lines.filter((l) => l.block === null && l.amount !== null);
      return {
        fundId,
        bills: lines.map(({ billId, expenseId, block, amount, estimated, toCheck }) => ({ billId, expenseId, block, amount, estimated, toCheck })),
        billIds: fileable.map((l) => l.billId),
        total: claimTotal(amounts(fileable)),
        ...split(fileable),
        // Whether filing would take anything: a Fund with only a draft Claim has no ready Bills, and its File is refused (the draft is what to open).
        canFile: fileable.length > 0,
        draft: draft && { claimId: draft.claimId, billIds: draft.lines.map((l) => l.billId), toCheck: draft.lines.filter((l) => l.toCheck).map(({ billId, expenseId }) => ({ billId, expenseId })), total: claimTotal(amounts(draft.lines)), ...split(draft.lines) },
      };
    }),
    filedAwaitingMoney: snapshot.claims.filter((c) => c.status === "submitted").map((c) => ({ claimId: c.id })),
    toCheck: snapshot.expenses.filter((e) => !e.closedReason && !e.draft).flatMap((e) => e.bills.filter((b) => !b.cancelled && !locked(b) && toCheck(b)).map((b) => ({ billId: b.id, expenseId: e.id }))),
  };
}
