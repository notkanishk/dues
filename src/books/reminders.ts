// Reminders' rules (design §8, reminders spec): pure, a snapshot of one Claimant's books and the clock in, attention
// items out. Nothing is stored: an item exists exactly while its condition holds, so it clears without a dismissal.
import { claimTotal, type Money } from "@/src/money/money";
import type { DuplicateWarning } from "./duplicates";
import { awaited, type ClaimState, claimable, claimableBill, deriveExpense, described, type Duplicate, type ExpenseState, openCheck, type OwedState, type RefundState, todayIn } from "./core";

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
  /** Their Owed to university records. */
  readonly owed: readonly OwedState[];
  /** The duplicate guard's open warnings about their Bills (duplicates.ts, read across Claimants); absent: none read. */
  readonly duplicates?: readonly DuplicateWarning[];
  /** What the duplicate guard blocks each ready Bill on, as filing its File would read it (Slice.duplicates); absent: none. */
  readonly blockers?: Readonly<Record<string, readonly Duplicate[]>>;
};
export type AttentionItem =
  | { readonly rule: "draft_waiting"; readonly title: "Draft waiting"; readonly expenseId: string }
  | { readonly rule: "goods_late"; readonly title: "Goods late"; readonly expenseId: string; readonly billId: string; readonly days: number }
  | { readonly rule: "refund_owed"; readonly title: "Refund owed"; readonly expenseId: string; readonly refundId: string; readonly days: number }
  | { readonly rule: "invoice_waiting"; readonly title: "Invoice waiting"; readonly expenseId: string; readonly days: number }
  | { readonly rule: "mismatch"; readonly title: "Mismatch"; readonly expenseId: string; readonly amount: Money }
  | { readonly rule: "check_match"; readonly title: "Check match"; readonly expenseId: string; readonly billId: string }
  | { readonly rule: "needs_description"; readonly title: string; readonly expenseIds: readonly string[] }
  | { readonly rule: "owed_to_university"; readonly title: "Owed to university"; readonly owedId: string; readonly billId: string; readonly claimId: string; readonly amount: Money }
  | { readonly rule: "claim_unpaid"; readonly title: "Claim unpaid"; readonly claimId: string; readonly days: number }
  | ({ readonly rule: "possible_duplicate"; readonly title: "Possible duplicate" } & Omit<DuplicateWarning, "claimantId">);

/**
 * In Waiting for invoice (expense-tracking "Home lists and the Advance block"): an open Expense with no Bill document yet,
 * except one whose Bill is a No bill. Cancelled Bills are not waited for.
 */
export function waitingForInvoice(expense: ExpenseState) {
  const live = expense.bills.filter((b) => !b.cancelled);
  return deriveExpense(expense).status === "open" && live.length > 0 && live.every((b) => b.paperlessId === null && b.kind !== "no_bill");
}

/** Whole calendar days from one business date to another ("YYYY-MM-DD"). */
const daysFrom = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** The attention items for one Claimant at `now`, every age counted in their zone. */
export function attentionItems(snapshot: AttentionSnapshot, now: Date, zone: string): AttentionItem[] {
  const today = todayIn(zone, now);
  const items: AttentionItem[] = [];
  const undescribed: string[] = [];
  for (const e of snapshot.expenses) {
    // The spec's scenarios count a draft's day in hours (25 h raises, 20 h does not), not in calendar days.
    if (e.draft && !e.closedReason && now.getTime() - e.loggedAt.getTime() > DAY) items.push({ rule: "draft_waiting", title: "Draft waiting", expenseId: e.id });
    const { status, reason } = deriveExpense(e);
    if (status !== "open") continue; // the other rules speak of open Expenses only
    const paidDays = e.paidOn ? daysFrom(e.paidOn, today) : null;
    if (!described(e.whatFor)) undescribed.push(e.id);
    for (const b of e.bills) {
      if (openCheck(b) && !b.cancelled) items.push({ rule: "check_match", title: "Check match", expenseId: e.id, billId: b.id });
      // Expected: goods not yet arrived. A Fulfilled Bill with no document is Invoice waiting's, never its own item.
      if (!b.cancelled && !b.fulfilledOn && paidDays !== null && paidDays > 7) items.push({ rule: "goods_late", title: "Goods late", expenseId: e.id, billId: b.id, days: paidDays });
    }
    for (const r of e.refunds) {
      const days = daysFrom(todayIn(zone, r.expectedSince), today);
      if (awaited(r) && days > 10) items.push({ rule: "refund_owed", title: "Refund owed", expenseId: e.id, refundId: r.id, days });
    }
    // The only invoice reminder: one per Expense however many Bills lack a document, for as long as it waits.
    if (paidDays !== null && paidDays > 14 && waitingForInvoice(e)) items.push({ rule: "invoice_waiting", title: "Invoice waiting", expenseId: e.id, days: paidDays });
    // Books' own Mismatch (design §8: reused, not re-derived): nothing expected, yet the Open amount is not zero. At once.
    if (reason?.code === "mismatch") items.push({ rule: "mismatch", title: "Mismatch", expenseId: e.id, amount: reason.amount });
  }
  // One grouped item, never one per Expense (reminders "Needs description grouped").
  if (undescribed.length) {
    const title = undescribed.length === 1 ? "1 payment needs a description" : `${undescribed.length} payments need a description`;
    items.push({ rule: "needs_description", title, expenseIds: undescribed });
  }
  for (const o of snapshot.owed) {
    if (o.repaidOn === null) items.push({ rule: "owed_to_university", title: "Owed to university", owedId: o.id, billId: o.billId, claimId: o.claimId, amount: o.amount });
  }
  for (const c of snapshot.claims) {
    const days = c.submittedOn ? daysFrom(c.submittedOn, today) : 0;
    if (c.status === "submitted" && days > 45) items.push({ rule: "claim_unpaid", title: "Claim unpaid", claimId: c.id, days });
  }
  // "Same thing or different?", asked once per warning until it is resolved (duplicate-guard "Resolving a warning").
  for (const { billId, otherId, otherClaimantId } of snapshot.duplicates ?? []) items.push({ rule: "possible_duplicate", title: "Possible duplicate", billId, otherId, otherClaimantId });
  return items;
}

/**
 * Home's three lists as data (expense-tracking "Home lists and the Advance block"): Waiting for invoice; Ready to file,
 * the Bills filing would take (claimableBill, the one eligibility rule) with one File per Claim that would be built, so
 * one per Fund with its own total (claims "One Claim per Fund"), in the order first met; Filed awaiting money, submitted
 * Claims not yet reimbursed. A draft Expense is on none of them.
 */
export function homeLists(snapshot: AttentionSnapshot) {
  const slice = { newIds: [], expenses: Object.fromEntries(snapshot.expenses.map((e) => [e.id, e])), duplicates: snapshot.blockers };
  const files = new Map<string, { billId: string; amount: Money | null }[]>();
  for (const e of snapshot.expenses) {
    for (const b of e.bills) {
      const fileable = claimableBill(slice, b.id, undefined);
      // ponytail: a ready Bill with a blank amount stays listed (its File's total blank) so it is seen; filing refuses it until read.
      if (!fileable.ok && !(fileable.reason === "validation" && fileable.field === "amount")) continue;
      files.set(e.fundId, [...(files.get(e.fundId) ?? []), { billId: b.id, amount: claimable(e, b.id).amount }]);
    }
  }
  return {
    waitingForInvoice: snapshot.expenses.filter(waitingForInvoice).map((e) => ({ expenseId: e.id })),
    // The total of the File's ready Bills, rounded up (claims "Total rounded up"); null while a Bill's amount is blank. A
    // draft Claim the Fund already has is not in it, though filing adds onto that draft (C3; owner question F3).
    readyToFile: [...files].map(([fundId, lines]) => {
      const amounts = lines.map((l) => l.amount);
      return { fundId, billIds: lines.map((l) => l.billId), total: amounts.every((a): a is Money => a !== null) ? claimTotal(amounts) : null };
    }),
    filedAwaitingMoney: snapshot.claims.filter((c) => c.status === "submitted").map((c) => ({ claimId: c.id })),
  };
}
