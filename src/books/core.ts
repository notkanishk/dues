// Books' functional core (design §1): decide and apply are pure; the shell (books.ts) does the I/O.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { claimTotal, formatRupees, type Money, minus, sum, zero } from "@/src/money/money";
import type { TemplateCopy } from "./funds";
import { gstinValid } from "@/src/reading/validators";
import { type ClaimLine, claimFileNames } from "@/src/claims/claims";
import { type BillFacts, type CandidateExpense, MATCHING, type OrderFacts, type PaymentFacts, propose, proposeForOrder, sameName } from "./matching";

// ponytail: the Actor lives here until Claimants (task 2.7) produces it; then it moves there.
export type Actor = {
  readonly claimantId: string;
  readonly roles: readonly string[];
  /** job: a worker job acting for one Claimant (the daily nudge), their own books only. */
  readonly via: "session" | "mcp" | "intake" | "job";
};
/** The one admin-scope test (design D6): an admin signed in by session reaches every Claimant's rows; by MCP or Intake, only their own. */
export const isAdmin = (actor: Actor) => actor.via === "session" && actor.roles.includes("admin");

/** Seeded by migration 0007: the one Fund every Claimant has from the start, and the Fund an Expense is in by default. */
export const MAKERSPACE = "00000000-0000-7000-8000-000000000001";

/** A record's own entry under a key from input: never a built-in such as "constructor" or "__proto__". */
export const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);

/** Where an Expense is claimed from (expense-tracking "Expense ownership and fields"): its Fund, and optionally a Purpose of that Fund. */
type LinkFields = {
  /** Omitted: the Purpose's Fund when one is named, else where the payment goes by default (LogExpense) or where it is. */
  readonly fundId?: string;
  /** null: no Purpose. Omitted: kept while the Fund stays, else none (LogExpense: the default). */
  readonly purposeId?: string | null;
  /** One of the Expense's Claimant's own Payment methods; null: none ("not recorded"). Omitted: kept (LogExpense: none). */
  readonly paymentMethodId?: string | null;
};

export type LogExpense = LinkFields & {
  readonly type: "LogExpense";
  readonly kind: "online" | "shop" | "service";
  readonly amount: Money;
  readonly paidOn: string; // business date, YYYY-MM-DD; up to today in the Claimant's zone (S3)
  readonly payee?: string;
  readonly vendor?: string;
  readonly payback?: boolean;
  readonly orderRef?: string;
  readonly whatFor?: string;
  readonly upiRef?: string;
  readonly notes?: string;
};
/**
 * "+ Add without a bill" (expense-tracking "Entry without a bill", W1): an open Expense and one No bill of the same
 * amount, Fulfilled and ready. No bill number, GSTIN, order reference, UPI reference or document: nothing to match or review.
 */
// ponytail: the sheet fills the Date (today in the Claimant's zone, Claimants' profile().timeZone) and the Payment method;
// Books takes what it is given.
export type LogNoBillEntry = LinkFields & {
  readonly type: "LogNoBillEntry";
  readonly kind: LogExpense["kind"];
  readonly amount: Money;
  readonly paidOn: string; // business date, YYYY-MM-DD; up to today in the Claimant's zone (S3)
  readonly whatFor?: string; // the claim form line
  readonly payee?: string; // Vendor/payee, free text
  readonly payback?: boolean;
  /** The form's remarks column; starts as NO_BILL_REMARK, never blank. */
  readonly remarks?: string;
  /** Ordered by, as CorrectExpense's (ordererOf): a Person's name, a new one joins the list; null or absent: Me. Refused on a Payback. */
  readonly orderedBy?: string | null;
};
/**
 * A payee's kind, as a Kind chip answers it (SPEC-people-28dec §1): an Expense kind, or "payback", "Paying someone back",
 * which makes the payment a Payback whose Orderer is its payee.
 */
export type PayeeKind = LogExpense["kind"] | "payback";
export const PAYEE_KINDS: readonly string[] = ["shop", "online", "service", "payback"] satisfies PayeeKind[];
/**
 * A name's key (payee_kinds.payee, a Person's name): trimmed, every run of whitespace one space, in any case. The SQL side is
 * schema.ts nameKey, the same rule; people.test.ts holds the two together. ponytail: the reader gives no UPI handle yet; key on it once it does.
 */
export const payeeKey = (payee: string) => payee.trim().replace(/\s+/g, " ").toLowerCase();
/** A Person on the team list (identity-access "People for Orderers and Payback payees"); claimantId: the Claimant they are, if linked. */
export type Person = { readonly id: string; readonly name: string; readonly claimantId: string | null };
/** People a command reads: the team list, and the payee kinds the payment's Claimant answered, by payeeKey. */
export type People = { readonly persons: readonly Person[]; readonly kinds: Readonly<Record<string, PayeeKind>> };
/** Per Claimant, the one shop a payee (payeeKey) stands for; "": answers named two shops, so no alias, never again (SPEC-people §3). */
export type Aliases = Readonly<Record<string, string>>;
/** The shop this payee stands for, as Matching's payeeStandsFor: none, or the one. */
export const standsFor = (aliases: Aliases | undefined, payee: string | null) => {
  const shop = payee?.trim() ? aliases?.[payeeKey(payee)] : undefined;
  return shop ? [shop] : [];
};
/**
 * The one way an alias is learned or cleared (SPEC-people §3), from an answer to a Check (Confirm, or a Move the Check
 * offered, whichever command carries it) or Home's Move of a bill Dues added (MoveAttach, owner 29 Dec evening). Learned only when the owner said it always holds (always: "Always", Q1 Q3 29 Dec):
 * the payment's payee, when it is not the Bill's shop and stands for none yet, stands for that shop. Any answer naming another
 * shop for a payee that stands for one (a gateway for many shops, or a wrong alias) makes it none, never again, and says which
 * (was, instead). Never a Payback's: its payee is a person, its bill from any shop.
 */
function aliasLearned(slice: Slice, expense: ExpenseState, bill: { readonly vendor?: string | null }, always = false): Event[] {
  const payee = expense.payee?.trim();
  const shop = bill.vendor?.trim();
  if (!payee || !shop || expense.payback || sameName(payee, shop)) return [];
  const known = slice.aliases?.[payeeKey(payee)];
  if (known === "" || (known !== undefined && sameName(known, shop))) return [];
  if (known !== undefined) return [{ type: "PayeeAliasLearned", expenseId: expense.id, payee, shop: "", was: known, instead: shop }];
  return always ? [{ type: "PayeeAliasLearned", expenseId: expense.id, payee, shop }] : [];
}
/** The Persons going by this name (payeeKey). */
const named = (people: People | undefined, name: string) => (people?.persons ?? []).filter((p) => payeeKey(p.name) === payeeKey(name));
const isName = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.trim().length <= 200;

/** The remark an entry without a bill starts with (FUNCTIONAL §2 Bill, W1); the Claimant can edit it. */
export const NO_BILL_REMARK = "No bill (cash)";
/**
 * Records a delivery's Invoice amount against an Order's expected Bill (W2.2): split off as its own Fulfilled Bill,
 * the expected remainder shrinks. LogDocument will issue it when a matched document arrives (Phase 2); until then
 * the new Bill has no document link.
 */
export type SplitExpectedBill = {
  readonly type: "SplitExpectedBill";
  readonly billId: string;
  readonly amount: Money;
  readonly fulfilledOn: string;
};
/**
 * "Item cancelled" (W2.3), reason cancelled (the default): part of an Order's expected remainder is cancelled; all of it
 * cancels the expected Bill. Reason partial (owner decision O4): money back on a Fulfilled Bill, at most what is left of
 * it, and the Bill keeps its printed amount. claimAs says how the Bill is claimed: net of it (the default) or in full.
 */
export type ExpectRefund = {
  readonly type: "ExpectRefund";
  readonly billId: string;
  readonly amount: Money;
  readonly reason?: "cancelled" | "partial";
  readonly claimAs?: ClaimAs;
};
/**
 * How a Bill with a partial Refund is claimed (owner decision O4). net: at its claimable amount, what is left of it.
 * full: at its printed amount, the money back handled outside Dues. Fixed when the Refund is recorded.
 */
export type ClaimAs = "net" | "full";
const CLAIM_AS: readonly string[] = ["net", "full"] satisfies ClaimAs[];
/** Cancels an expected Bill before fulfilment, all of what is left of it (W2.3, Bill lifecycle). */
export type CancelBill = { readonly type: "CancelBill"; readonly billId: string };
/** A Fulfilled Bill sent back whole (W2.5): off any draft Claim, cancelled for good, its whole amount an expected Refund; part of it is a partial Refund (owner P8). */
export type ReturnBill = { readonly type: "ReturnBill"; readonly billId: string };
/**
 * The money is back (W2.4): the expected Refund is received on its refunded-on date. amount is what actually came back
 * (owner decision A3); omitted, the expected amount. It may differ, after a bank fee say: the difference is then a mismatch.
 */
export type MarkRefundReceived = { readonly type: "MarkRefundReceived"; readonly refundId: string; readonly refundedOn: string; readonly amount?: Money };
/**
 * "Claim the difference" (owner decision A3b): a Refund received for less than expected is reimbursed. A ready No bill
 * for the shortfall, remarked "Refund short by ₹20.00", so the Expense can settle once it is reimbursed. Once per Refund.
 */
export type ClaimRefundShortfall = { readonly type: "ClaimRefundShortfall"; readonly refundId: string };
/** Undoes ClaimRefundShortfall: its No bill is taken back and the shortfall is a mismatch again. */
export type UndoClaimRefundShortfall = { readonly type: "UndoClaimRefundShortfall"; readonly refundId: string };
/**
 * Corrects an Expense's amount, payee, paid-on date, Payment method, Fund, Purpose or What for (expense-tracking,
 * Expense corrections): only the fields given change.
 */
export type CorrectExpense = LinkFields & {
  readonly type: "CorrectExpense";
  readonly expenseId: string;
  /** The first Payment part's amount (owner P1): the Payment becomes it plus its added parts. Its paidOn and method are the first part's too. */
  readonly amount?: Money;
  readonly payee?: string | null;
  readonly paidOn?: string;
  readonly whatFor?: string | null;
  /** The Kind chip (SPEC-people §1): remembered for the payee; a person payee's other payments still unasked take it too. */
  readonly kind?: PayeeKind;
  /** Ordered by: a Person's name (a new one joins the list); null: Me. Refused on a Payback, whose Orderer is its payee. */
  readonly orderedBy?: string | null;
};
/**
 * "Add a part" (owner P1, 28 Dec 2026): the Payment was paid in one more go, typed (amount, day, method), or a payment Dues
 * already has (fromExpenseId), bare (isBare), whose amount, day, method and screenshots become the part; it is deleted as
 * that part (ExpenseDeleted.partOf), so its money counts once. Refused on a closed, settled, draft or deleted payment.
 */
export type AddPart = { readonly type: "AddPart"; readonly expenseId: string } & (
  | { readonly amount: Money; readonly paidOn: string; readonly paymentMethodId?: string | null }
  | { readonly fromExpenseId: string }
);
/** Corrects an added Payment part; the first part is CorrectExpense's. On a sent claim only its amount (owner N10). */
export type CorrectPart = { readonly type: "CorrectPart"; readonly partId: string; readonly amount?: Money; readonly paidOn?: string; readonly paymentMethodId?: string | null };
/**
 * Takes an added part off its Payment. One with a screenshot, or that came from a payment, never just goes: it is a payment
 * of its own again, the one it came from (same reference), else a new one as Intake would log it.
 */
export type RemovePart = { readonly type: "RemovePart"; readonly partId: string };
/**
 * Corrects a Bill's amount, Bill number or date after its document is attached, or a No bill's (expense-tracking, Bill
 * corrections). A change to a Bill with a document marks it "differs from the document" until ConfirmDiffers.
 */
export type CorrectBill = {
  readonly type: "CorrectBill";
  readonly billId: string;
  readonly amount?: Money;
  readonly billNo?: string | null;
  readonly billDate?: string | null;
  /** The form's remarks column; a No bill must keep one (expense-tracking, Bill kinds and remarks). */
  readonly remarks?: string | null;
  /** Why the Claimant paid more than the bill (S4): trimmed, 1 to PAID_MORE_REASON_MAX characters; null takes it away. */
  readonly paidMoreReason?: string | null;
  /** The seller and GSTIN (Bill review's vendor and GSTIN fields); a GSTIN only in the form the reader checks. */
  readonly vendor?: string | null;
  readonly gstin?: string | null;
  /** false: the values are set and still wait to be checked (Bill review). Absent or true: what is typed is confirmed. */
  readonly confirm?: boolean;
};
/** S4: the longest reason for paying more than the bill (owner, 14 Dec 2026); the bills_paid_more_reason check reads it too. */
export const PAID_MORE_REASON_MAX = 80;
/** The Claimant confirms the document shows the edited values: the "differs from the document" mark is cleared. */
export type ConfirmDiffers = { readonly type: "ConfirmDiffers"; readonly billId: string };
/** Bill review's fields (the review screen's FieldKey). A Bill with a document is confirmed once all of them are. */
export const BILL_FIELDS = ["total", "date", "billNo", "vendor", "gstin"] as const;
export type BillField = (typeof BILL_FIELDS)[number];
/**
 * What a Claimant had confirmed on a Bill, as it was (fix round 1, item 1): each confirmed field's value (total in paise) and
 * its file's checksum. A moved Bill's FieldsUnconfirmed records it, so a Move's Undo confirms again only what was seen.
 */
export type BillSeen = { readonly values: Partial<Record<BillField, string | number | null>>; readonly checksum: string | null };
const fieldValue = (b: BillState, f: BillField): string | number | null =>
  f === "total" ? (b.amount?.paise ?? null) : f === "date" ? b.billDate : f === "billNo" ? b.billNo : (b[f] ?? null);
const seenOf = (b: BillState, fields: readonly BillField[]): BillSeen => ({ values: Object.fromEntries(fields.map((f) => [f, fieldValue(b, f)])), checksum: b.checksum ?? null });
/** Still exactly as seen: no field confirmed since, no mark, the same values and file. */
const stillSeen = (b: BillState, was: BillSeen) =>
  !b.confirmed?.length && !b.differs && !b.reread && !b.newer && (b.checksum ?? null) === was.checksum && Object.entries(was.values).every(([f, v]) => fieldValue(b, f as BillField) === v);
/** Confirmed: the Claimant confirmed every review field (Bill review's "Confirm bill"). */
export const billConfirmed = (bill: BillState) => BILL_FIELDS.every((f) => bill.confirmed?.includes(f));
/** To check (GLOSSARY): a Bill with a document not yet confirmed; held or on a Draft Claim too. Home's counts and bill review's list read only this. */
export const toCheck = (bill: BillState) => bill.paperlessId !== null && !billConfirmed(bill);
/**
 * Estimated (unverified): a Bill whose amount came from reading its document and whose total is not yet confirmed (GLOSSARY
 * Estimated; the other review fields don't matter here). A Bill with no document (a No bill, an entry) carries the
 * Claimant's own amount: never estimated, and never "confirmed" either.
 */
export const estimated = (bill: BillState) => bill.paperlessId !== null && !bill.confirmed?.includes("total");
/**
 * The Claimant confirms these review fields of a Bill with a document as they stand (Bill review: a field's confirm, or
 * "Confirm bill" with every field). A Reading never changes a confirmed field again.
 */
export type ConfirmFields = { readonly type: "ConfirmFields"; readonly billId: string; readonly fields: readonly BillField[] };
/** Undoes a confirm (Bill review's "Undo confirm"): exactly these fields wait to be checked again, values unchanged. Never on a sent Bill. */
export type UnconfirmFields = { readonly type: "UnconfirmFields"; readonly billId: string; readonly fields: readonly BillField[] };
/** "Not on the bill" (GLOSSARY): the field is confirmed with no value. Only a GSTIN, or the number of a Bill that is not an Invoice. */
export type MarkNotOnBill = { readonly type: "MarkNotOnBill"; readonly billId: string; readonly field: BillField };
/** The fields a bill may not print; the rest are always on it. */
export const mayBeAbsent = (bill: Pick<BillState, "kind">, field: BillField) => field === "gstin" || (field === "billNo" && bill.kind !== "invoice");
/**
 * The values the Readings of a Bill's document fold to (task 3.2b; document-intake "Readings and proposals"): each field
 * given and not confirmed takes it; a confirmed field keeps its value ("Late Reading never overwrites"). Not the
 * Claimant's edit, so it never marks "differs from the document". Only Intake issues it; a Bill on a submitted or
 * reimbursed Claim never changes.
 */
export type ReviseExtraction = {
  readonly type: "ReviseExtraction";
  readonly billId: string;
  readonly total?: Money;
  readonly date?: string;
  readonly billNo?: string;
  readonly vendor?: string;
  readonly gstin?: string;
};
/**
 * The CorrectBill a ReviseExtraction amounts to for its amount, number and date: only fields not confirmed, and a number
 * only on an Invoice. Books' duplicate guard previews exactly this, so it asks about what would be applied.
 */
export function revision(bill: BillState, command: ReviseExtraction): CorrectBill {
  const open = (f: BillField) => readsOpen(bill, command, f);
  return {
    type: "CorrectBill",
    billId: bill.id,
    ...(open("total") && { amount: command.total }),
    ...(open("billNo") && bill.kind === "invoice" && { billNo: command.billNo }), // only an Invoice has one
    ...(open("date") && { billDate: command.date }),
  };
}
/** Whether a Reading gives this field a value the Claimant has not confirmed (null is no value). */
const readsOpen = (bill: BillState, command: ReviseExtraction, f: BillField) => command[f] != null && !bill.confirmed?.includes(f);
/**
 * The seller and GSTIN a Reading sets on its Bill, for the duplicate guard's preview: those readsOpen gives, as text only
 * (any other value is the core's to refuse).
 */
export function revisedSeller(bill: BillState, command: ReviseExtraction): Pick<BillState, "vendor" | "gstin"> {
  const open = (f: "vendor" | "gstin") => readsOpen(bill, command, f) && typeof command[f] === "string";
  return { ...(open("vendor") && { vendor: command.vendor }), ...(open("gstin") && { gstin: command.gstin }) };
}
/**
 * Closes a draft or open Expense as duplicate or written off (owner S5: a personal purchase is never logged) (expense-tracking "Closing an Expense" (D2);
 * the close code below cites it as "(D2)"). The Claimant answers for each expected Refund: it stays expected, or it is
 * written off; and chooses for each Fulfilled Bill with a document (D2), with nothing preselected. Every other live Bill is cancelled, off any draft
 * Claim first.
 */
export type CloseExpense = {
  readonly type: "CloseExpense";
  readonly expenseId: string;
  readonly reason: CloseReason;
  readonly refunds: Readonly<Record<string, "expected" | "written_off">>;
  /** One choice for each Bill with a document that is not cancelled (closeChoices lists them); omitted: none chosen. */
  readonly bills?: Readonly<Record<string, BillCloseChoice>>;
};
export type CloseReason = "duplicate" | "written_off";
/**
 * What becomes of one Fulfilled Bill with a document, or any Bill on a submitted or reimbursed Claim, as its Expense
 * closes (D2). keep: it stays where it is, and the Expense stays open with it. move: as MoveBill moves it. drop (Don't
 * claim it): off any draft Claim, then cancelled; on a reimbursed Claim it stays reimbursed and nothing more is recorded
 * (owner S1: money owed back is sorted outside Dues); on a submitted Claim it is refused until that Claim is recalled.
 * leave (Don't claim it, left on its submitted Claim): it stays there as sent.
 */
export type BillCloseChoice =
  | { readonly choice: "keep" }
  | { readonly choice: "move"; readonly toExpenseId: string }
  | { readonly choice: "drop" }
  | { readonly choice: "leave" };
/**
 * "No more invoices" on an Order (W2.9), and "Close the order?" for a leftover under ₹10 (yes is not_claiming): the
 * expected Bill (billId) is closed out and its remainder becomes an expected Refund, a ready No bill, or written off.
 * Named by its Order (expenseId) instead, Claim without a bill only: the part of the Payment nothing covers, with no Bill
 * expected (owner: take the higher value).
 */
export type CloseOrder = { readonly type: "CloseOrder"; readonly choice: CloseChoice } & ({ readonly billId: string } | { readonly expenseId: string });
export type CloseChoice = "refund_coming" | "claim_without_bill" | "not_claiming";
const CLOSE_CHOICES: readonly string[] = ["refund_coming", "claim_without_bill", "not_claiming"] satisfies CloseChoice[];
/**
 * Undoes CloseOrder from the Order page (W2.9): what it made is taken back and the remainder is expected again. Named by
 * its Order (expenseId): one small write-off its "Close the order?" made, the latest first, is open again.
 */
export type UndoCloseOrder = { readonly type: "UndoCloseOrder" } & ({ readonly billId: string } | { readonly expenseId: string });
/**
 * "Move to another payment" (W2.9): a Fulfilled Bill belongs to another of the Claimant's Expenses. While either Expense
 * still expects goods, its expected Bill takes the difference (moving it back undoes an auto-attach's split). A confirmed
 * Bill with a document is checked again where it lands (movedRecheck). confirm: the move back that is a Move's Undo (the
 * payment page), with the fields that Move unconfirmed: confirmed again, refused ("changed") once any field was since.
 */
/** always: on a Check's answer, the owner said the payee is always the bill's shop (Always), so Dues learns it (aliasLearned). */
export type MoveBill = { readonly type: "MoveBill"; readonly billId: string; readonly toExpenseId: string; readonly always?: boolean; readonly confirm?: readonly BillField[]; readonly was?: BillSeen };
/** "Detach" (W2.9): a Fulfilled Bill becomes its own invoice-only Expense, as an unmatched Invoice would (W4). */
export type DetachBill = { readonly type: "DetachBill"; readonly billId: string };
/**
 * A Check on a Bill attached to its best candidate (bill-matching "Anything else raises a Check"): couldAlsoBe names the
 * Claimant's other Expenses it could also be, in Matching's order (attachWithCheck's others). Only Intake raises it, as it
 * attaches the Bill (owner C2; tasks 3.7, 3.8): any other Actor is forbidden. Until confirmed the Bill is kept off every Claim.
 */
export type RaiseCheck = { readonly type: "RaiseCheck"; readonly billId: string; readonly couldAlsoBe: readonly string[] };
/** The Claimant confirms the Bill belongs where it is: its Check is cleared. A move to an Expense the Check names clears it too (MoveBill). */
export type ConfirmMatch = { readonly type: "ConfirmMatch"; readonly billId: string; readonly always?: boolean };
/**
 * A paperless document Intake read (document-intake; design §5, D5): the fact, never the match. Books decides under the
 * Claimant's lock what it means (Matching's propose): a Payment proof of an Expense, a Bill attached to one (with a Check
 * when another could be it), or a new Expense. Only Intake issues it. The same paperlessId again changes nothing.
 */
export type LogDocument = {
  readonly type: "LogDocument";
  readonly paperlessId: number;
  /**
   * What was read, converted. A payment's amount, or a bill's total or date, is null when it couldn't be read ("Couldn't
   * read this payment"; a bill stopped for review). expenseId: the document's Expense ID field (a Reference or an id).
   */
  readonly read:
    | (PaymentFacts & { readonly expenseId?: string | null })
    | (Omit<BillFacts, "total" | "billDate"> & { readonly total: Money | null; readonly billDate: string | null })
    /** An online order confirmation (SPEC-people §4): Payment proof of the one payment it matches, else not taken. */
    | (OrderFacts & { readonly expenseId?: null });
  /** A new Expense's kind, guessed by Intake from the payee; omitted: shop. The payee's remembered kind wins (payee_kinds). */
  readonly kind?: LogExpense["kind"];
  /** A payment's: the reader called the payee a person (payee_is_person "yes"); its kind is then asked once. */
  readonly payeeIsPerson?: boolean;
  /** A bill's kind and, for an Invoice, its number as printed. */
  readonly billKind?: "invoice" | "informal";
  readonly billNo?: string | null;
  /** A bill's seller's GSTIN as printed; its Bill takes it, and read.vendor, in this same command. */
  readonly gstin?: string | null;
  /** A payment's: the Claimant's one Payment method whose hints the confirmation shows; omitted or null: not recorded. */
  readonly paymentMethodId?: string | null;
  /** Why the reader read nothing (read.ts couldnt_read's reason), kept on the document's record. */
  readonly couldntRead?: string;
  /** paperless's SHA-256 of the file (ADR 0002), kept on the document's record for the duplicate guard's same-file rule. */
  readonly checksum?: string;
  /** paperless's version id of that file when it is not the document's first (its root); absent: the root. */
  readonly version?: number;
};
/** A leftover under this is offered "₹1 left. Close the order?"; from it up, the three-way question (decision 55). */
export const LEFTOVER_QUESTION_FROM: Money = { paise: 1000, currency: "INR" };
/** The Home Advance block (expense-tracking "Home lists and the Advance block"): red below this much left… */
export const ADVANCE_RED_BELOW: Money = { paise: 0, currency: "INR" };
/** …amber while this percentage of the total or less is left, green above it. */
export const ADVANCE_AMBER_AT_PERCENT = 15;

/**
 * What Advance left is made of, over one Claimant's Expenses of one Fund (expense-tracking "Advance balance"): the
 * amounts actually received only, so a written-off Refund or remainder (Not claiming) never raises it.
 */
export type AdvanceInputs = {
  readonly total: Money;
  readonly payments: Money;
  readonly refundsReceived: Money;
  /** Σ Reimbursements received for Claims of that Fund. */
  readonly reimbursementsReceived: Money;
};
/** Advance left = total − Σ Payments + Σ Refunds received + Σ Reimbursements received. May go below zero. */
export const advanceLeft = (a: AdvanceInputs): Money => minus(sum([a.total, a.refundsReceived, a.reimbursementsReceived]), a.payments);
export type AdvanceState = "red" | "amber" | "green" | "hidden";
/** The block's colour; hidden while the Advance is off (total null). Integer paise only: left × 100 ≤ total × 15. */
export function advanceState(total: Money | null, left: Money | null): AdvanceState {
  if (!total || !left) return "hidden";
  if (left.paise < ADVANCE_RED_BELOW.paise) return "red";
  return left.paise * 100 <= total.paise * ADVANCE_AMBER_AT_PERCENT ? "amber" : "green";
}
/** The remark a leftover's No bill starts with (FUNCTIONAL §2 Bill, W2.9); the Claimant can edit it. */
export const NO_INVOICE_REMARK = "No invoice from seller";
/** The close reasons, for decide and for the database's checks of every column that stores one. */
export const CLOSE_REASONS = ["duplicate", "written_off"] as const satisfies readonly CloseReason[];
// Every CloseReason is listed: this line stops compiling when one is missing.
const _everyCloseReason: readonly (typeof CLOSE_REASONS)[number][] = [] as CloseReason[];
/**
 * Starts a draft Claim from ready Bills (claims "Building a draft Claim"). Its Fund is theirs: each Fund files as its own
 * Claim, so Bills of two Funds are refused together. The Claim is the Bills' Claimant's, whoever starts it (an admin too).
 */
export type CreateClaim = { readonly type: "CreateClaim"; readonly billIds: readonly string[] };
/** Puts a ready Bill on a draft Claim of its own Fund and Claimant. */
export type AddBill = { readonly type: "AddBill"; readonly claimId: string; readonly billId: string };
/** Takes a Bill off its draft Claim: ready again, recording no Claim (claims "Draft edits only"). */
export type RemoveBill = { readonly type: "RemoveBill"; readonly billId: string };
/** Discards a draft Claim: every Bill on it is ready again and the Claim is gone; the audit log keeps that it existed. */
export type DiscardClaim = { readonly type: "DiscardClaim"; readonly claimId: string };
/**
 * "Sent it?" yes (claims "Submitting a Claim"): a named draft Claim becomes submitted on this date, its total stored and
 * its name frozen. Unnamed (its package never built, claims "Claim naming") it is refused: the question follows the package.
 */
export type SubmitClaim = {
  readonly type: "SubmitClaim";
  readonly claimId: string;
  readonly submittedOn: string;
  /**
   * The `linesDigest` of the files the person mailed (design §6): refused `stale_form` unless it is both the form attached
   * and the lines now, so files made in another tab before a change are never sent as these. Absent: the form attached alone decides.
   */
  readonly formDigest?: string;
};
/**
 * The form made for a draft Claim (design §6): the digest of the lines it was built from (`linesDigest`), stored so
 * SubmitClaim refuses `stale_form` once the lines no longer give it. A digest of other lines than the Claim's now is refused
 * `stale_form` here too. No paperless id yet: nothing uploads the form (tasks 4.8m).
 */
export type AttachClaimForm = {
  readonly type: "AttachClaimForm";
  readonly claimId: string;
  readonly linesDigest: string;
  /** The templates the form was made with (the build's `templates`), kept with the Claim as its copy (owner Q9). */
  readonly templates: TemplateCopy;
};
/** Back to draft for editing and resending (claims "Recall"); its name is kept. */
export type RecallClaim = { readonly type: "RecallClaim"; readonly claimId: string };
/**
 * The Reimbursement came (claims "Reimbursement completes a Claim"): the amount actually received (default the total) and
 * the date. Its Bills are reimbursed and its lines appended to the Ledger.
 */
export type MarkReimbursed = { readonly type: "MarkReimbursed"; readonly claimId: string; readonly reimbursedOn: string; readonly amount?: Money };
/**
 * "This was a Payback" (owner PB6): two Claimants hold one Bill and neither logged a Payback, so the Actor turns their own
 * side into one. Only then: the shell reads who else holds its Bills (Slice.peers).
 */
export type MarkAsPayback = { readonly type: "MarkAsPayback"; readonly expenseId: string };
/**
 * MarkAsPayback's Undo, the only way to clear the mark: refused (detail) while a Bill on it is offered or linked; withdraw or
 * undo that first. It gives back the Orderer the mark recorded (its was, paybackWas), never one the request names.
 */
export type UndoMarkAsPayback = { readonly type: "UndoMarkAsPayback"; readonly expenseId: string };
/**
 * "Link as payback?" offered by the paying Claimant (paybacks "Offer to link the colleague's Expense"; owner PB1): billId,
 * a Bill on the Actor's Payback Expense that one other Claimant holds too. Only that Bill is marked offered; nothing of
 * the colleague's moves or shows until they answer (PB1, PB4).
 */
// ponytail: the only way to name the colleague is the shared Bill; the offer by payee needs People (identity-access).
export type OfferPaybackLink = { readonly type: "OfferPaybackLink"; readonly billId: string };
/** The paying Claimant, never an admin, takes back an offer the colleague has not answered (orchestrator, 12 Dec 2026): billId, as offered. */
export type WithdrawPaybackOffer = { readonly type: "WithdrawPaybackOffer"; readonly billId: string };
/**
 * The colleague's answer to an offer ("Mickey says he paid you back ₹900 for Sample Tools: yes / no"; owner PB1): billId,
 * their own copy of the shared Bill. Yes merges it into the Payback's Bill (PB2) and closes their Expense as "paid back
 * by" the Payback, refused while that Expense holds anything else (PB3); no clears the offer. Only the colleague answers,
 * never an admin for them.
 */
export type AnswerPaybackLink = { readonly type: "AnswerPaybackLink"; readonly billId: string; readonly answer: "yes" | "no" };
/**
 * Undoes a confirmed link (paybacks "Undo of the link"), by either Claimant, never an admin: billId, their own side of it (the colleague's
 * merged copy or the Payback's Bill). Refused while the Payback's Bill is on a submitted Claim (recall reopens it); nothing
 * else the payer did to that Bill since (moved, cancelled, refunded, Checked, its Expense closed) refuses it.
 */
export type UndoPaybackLink = { readonly type: "UndoPaybackLink"; readonly billId: string };
/**
 * "Same thing" on a Possible duplicate asks "Keep which?" (duplicate-guard "Resolving a warning"; owner W3): billId and
 * otherId, the warning's two Bills, and keep, the one of them whose Expense is kept. The other Expense closes as a
 * duplicate of it: each of its live Bills with a document moves to the kept Expense, or, when the kept Expense already
 * has that document, is merged into that Bill and stays; a Bill with no document stays, uncancelled. Nothing is copied:
 * its notes are read on the kept Expense. One Claimant's pair only: across Claimants it is a Payback.
 */
export type KeepWhich = { readonly type: "KeepWhich"; readonly billId: string; readonly otherId: string; readonly keep: string };
/** Undoes KeepWhich exactly, by the Expense it closed: reopened, its Bills moved back and unmerged, its Payment proofs moved back. */
export type UndoKeepWhich = { readonly type: "UndoKeepWhich"; readonly expenseId: string };
/**
 * Delete (owner H6, 14 Dec 2026; expense-tracking "Deleting an Expense"): an Expense logged by mistake leaves every list,
 * read and check, by its Claimant or an admin for them. Soft: the rows and the audit log stay, and UndoDeleteExpense brings
 * it back. Its Bills on a Draft Claim come off it; its documents go back to paperless's inbox without Dues' fields.
 * Refused while a Bill is on a submitted or reimbursed Claim (the Ledger is never touched), in a Payback link, or on either
 * side of a Same thing: those have their own undo.
 */
export type DeleteExpense = { readonly type: "DeleteExpense"; readonly expenseId: string };
/** Undoes DeleteExpense, by the Expense it deleted: back as it was, off any Claim, its documents out of the inbox. */
export type UndoDeleteExpense = { readonly type: "UndoDeleteExpense"; readonly expenseId: string };
/**
 * "Same payment as E-x?" answered (document-intake), on the Expense that asks it (samePaymentAs). different: the question
 * is cleared. same: one Expense closes as a duplicate of the other by KeepWhich's rule, its Payment proofs moving with it:
 * the one whose amount couldn't be read when only one couldn't, else the one asking. UndoKeepWhich undoes it, and asks again.
 */
export type AnswerSamePayment = { readonly type: "AnswerSamePayment"; readonly expenseId: string; readonly answer: "same" | "different" };
/**
 * One Payment for several invoices answered (bill-matching), on the payment it is offered on (mergeWith). merge: each
 * invoice-only Expense's Bill moves onto this payment by MoveBill's own rules, and that Expense goes with it (owner N8), so
 * one Expense holds every invoice, each its own Bill and Claim line; all or nothing. separate: they stay apart, never asked
 * again for that set.
 */
export type AnswerMerge = { readonly type: "AnswerMerge"; readonly expenseId: string; readonly answer: "merge" | "separate" };
/**
 * Undo of an automatic attach (bill-matching "Dues says what an auto-attach did"), by the Bill it attached: the Expense is
 * as it was before (a split taken back by the Bill's amount now, a waiting Bill waiting again, a saved order number
 * cleared), and the document is never left linked to nothing: it becomes its own invoice-only Expense, as Intake logs a
 * bill that matches nothing. Refused once anything later depends on it (attachRefusal).
 */
export type UndoAttach = { readonly type: "UndoAttach"; readonly billId: string };
/**
 * "Move" on the same Notice: undone where it is, then onto another open Expense of the Claimant's by Intake's rules: an
 * entry's No bill takes it (AddBillToEntry's path); a Bill waiting for it takes it when it fits as Intake would match it;
 * else it is an extra Bill, and how far the Expense's Bills then exceed its Payment is reported (over): a Mismatch, never a
 * block on filing (owner Q6). All or nothing.
 */
/** always: Home's Move asks as a Check's Move does (owner, 29 Dec evening); Always teaches the payee it lands on (aliasLearned). */
export type MoveAttach = { readonly type: "MoveAttach"; readonly billId: string; readonly toExpenseId: string; readonly always?: boolean };
/**
 * The Claimant acknowledges a Notice (GLOSSARY): it is said once. Undo and Move stay open while attachRefusal allows them.
 * paperlessId: the same file twice's Notice on the Bill that holds the file, for that refused document. pair: another
 * Claimant said a pair with this Bill is different bills (owner, 28 Dec): that pair's Notice only, by its token (saidDifferentTo).
 */
export type AcknowledgeNotice = { readonly type: "AcknowledgeNotice"; readonly billId: string; readonly paperlessId?: number; readonly pair?: string };
/**
 * A newer file for a Bill's document (owner P13, N11; 22 Dec 2026): paperless says the document's newest file (checksum,
 * version) is not the one Dues holds. Only Intake finds one. The Bill keeps its first file's values and goes on no Claim
 * until its Claimant chooses; one on a Draft Claim comes off it. One on a sent Claim keeps its first file there (no swap).
 * The newer file Dues already holds, raised or kept first, changes nothing.
 */
export type FindNewerFile = { readonly type: "FindNewerFile"; readonly paperlessId: number; readonly checksum: string; readonly version: number };
/**
 * "Use the newer file": the Bill holds the newer file from now on, every review field unconfirmed, and Intake reads it
 * (an intake job): its values are reviewed as a new bill's. Refused on a sent Claim (Recall it first), and when another
 * live Bill of the Claimant's already holds that file (the same-file rule).
 */
export type UseNewerFile = { readonly type: "UseNewerFile"; readonly billId: string };
/**
 * "Keep the first file": the newer file is set aside for good; the first file is the one mailed. Also on a sent Claim,
 * and it clears the item of a newer file Dues would not use (NewerFile.refused).
 */
export type KeepFirstFile = { readonly type: "KeepFirstFile"; readonly billId: string };
/**
 * Intake's read of the newer file its Claimant chose (UseNewerFile), with what it read; none: nothing could be read. It
 * ends the read: the Bill takes the newer file and these values, all unconfirmed, or keeps its first file when the newer
 * one is the same file as another Bill's, or a bill already claimed (refused, and its Claimant and the admins told), or
 * its Expense was closed or deleted meanwhile (kept first).
 */
export type ReadNewerFile = { readonly type: "ReadNewerFile"; readonly billId: string; /** the newer file is over the most Dues reads */ readonly tooBig?: true } & Pick<ReviseExtraction, "total" | "date" | "billNo" | "vendor" | "gstin">;
/**
 * "I paid only part of this bill" (owner N18, 15 Dec 2026; paybacks "Several people paid one bill"): billId, the Actor's
 * copy; share, the part its Claimant paid and claims, more than nothing and less than the bill; null, "I paid all of it".
 * Every holder's share together is never more than the bill: refused, saying what is left, when it would be (Slice.peers).
 * Its line is then claimed at the share. Refused while the Bill is on a sent Claim, or in a Payback link (one paid it all).
 */
export type SetBillShare = { readonly type: "SetBillShare"; readonly billId: string; readonly share: Money | null };
/**
 * An admin picks who claims a bill two or more people hold (owner N19, 15 Dec 2026; two too, P9, 22 Dec; paybacks "An admin picks who
 * claims"): billId, the copy picked. Every other holder's copy (Slice.holders) is passed over: off its Draft Claim, never
 * claimed, its Claimant told by a Notice. Picking again moves the pick. Refused while another copy is on a sent Claim.
 */
export type PickWhoClaims = { readonly type: "PickWhoClaims"; readonly billId: string };
/**
 * The names a draft Claim's Bill files get in its package (claims "File names from the Fund's pattern", "Edited name kept";
 * tasks 4.8i/4.8j): the File names sheet's one save. Each stored exactly as typed, made safe only when the files are made
 * (fileNames); null, the usual name again. Only Bills on this draft, never a No bill (it has no file). Refused stale_form
 * unless linesDigest is the Claim's lines now (what the sheet read), and refused when the Claim's names after it clash, by
 * the build's one rule (claimFileNames), so a clash is never stored.
 */
export type NameBillFiles = {
  readonly type: "NameBillFiles";
  readonly claimId: string;
  readonly linesDigest: string;
  readonly names: readonly { readonly billId: string; readonly name: string | null }[];
};
/** The longest file name a Bill keeps (bills_file_name); the build cuts it to fit a file system. */
export const FILE_NAME_MAX = 500;
/** A pick's Notice on a Bill (bills.pick_notice; books.notices says each). */
export const PICK_NOTICES = ["passed_over", "passed_over_off_draft", "picked", "pick_ended"] as const;
export type PickNotice = (typeof PICK_NOTICES)[number];
/**
 * "Several people paid one bill" (owner N18): copies of one bill, each with its total and its holder's share (null: none
 * said), fit when every holder said a share and together the shares are no more than any copy's total. Then each claims
 * their own share and no copy blocks another (the duplicate guard, books.ts duplicatesOf), and no pick is needed.
 */
export function sharesFit(copies: readonly { readonly share: number | null; readonly paise: number | null }[]) {
  if (copies.some((c) => c.share === null || c.paise === null)) return false;
  return copies.reduce((t, c) => t + c.share!, 0) <= Math.min(...copies.map((c) => c.paise!));
}
/**
 * What an automatic attach did, kept with its document (documents.auto_attach) so UndoAttach restores it exactly. onto: the
 * document went onto the Bill waiting for it, whose values were before; split: a new Bill split off an Order's waiting
 * Bill (expected or delivered); added: a new Bill. moved: each amount moved onto (+) or off (−) a waiting Bill for this
 * attach, as it happened: a split's own, then each later Reading's; Undo moves each back exactly (movedBack). usedUp: the
 * waiting Bills (or the Order's line Claimed without a bill) it or a Reading used up, cancelled; Undo reopens each. reopened: those a
 * Reading reopened that something else had used up (a moved Bill); Undo uses each up again. orderRef: the order
 * number it saved. unmatched: the Expense kind and order number Intake would have logged it with on no match. notice:
 * the Notice is still to be acknowledged.
 */
export type AutoAttach = {
  readonly expenseId: string;
  readonly orderRef?: string;
  readonly unmatched: { readonly kind: LogExpense["kind"]; readonly orderRef: string | null };
  readonly notice: boolean;
  readonly moved: readonly { readonly billId: string; readonly paise: number }[];
  readonly usedUp?: readonly string[];
  readonly reopened?: readonly string[];
} & ({ readonly as: "onto"; readonly before: AttachedFields } | { readonly as: "split" } | { readonly as: "added" });
/**
 * A newer file for a Bill's document (owner P13, N11; 22 Dec 2026): the newest file in paperless, when it is not the one
 * Dues holds, by its checksum and paperless version id. offDraft: Dues took the Bill off its Draft Claim when it found it.
 */
export type NewerFile = { readonly checksum: string; readonly version: number; readonly offDraft?: true; readonly refused?: NewerFileRefusal };
/**
 * Why Dues did not use a newer file its Claimant chose: another live Bill of theirs holds it, it is a bill already claimed
 * (a Ledger line), or it is over the most Dues reads (too_big).
 */
export type NewerFileRefusal = { readonly why: "same_file" | "claimed" | "too_big"; readonly billId?: string };
/**
 * The Ledger match an admin's "It's a different bill" (owner P5a) answers: the bill number and amount it was said for, and
 * the Ledger lines (ids) it lifts, its owner's own only, never another person's.
 */
export type DifferentFor = { readonly billNo: string; readonly paise: number; readonly lines: readonly string[] };
/** The Bill fields an attach onto a waiting Bill writes over. */
export type AttachedFields = {
  readonly kind: BillKind | null;
  readonly amount: Money | null;
  readonly billNo: string | null;
  readonly billDate: string | null;
  readonly fulfilledOn: string | null;
  readonly remarks: string | null;
  readonly vendor: string | null;
  readonly gstin: string | null;
};
export type Command =
  | LogExpense
  | LogNoBillEntry
  | SplitExpectedBill
  | ExpectRefund
  | CancelBill
  | ReturnBill
  | MarkRefundReceived
  | ClaimRefundShortfall
  | UndoClaimRefundShortfall
  | CorrectExpense
  | AddPart
  | CorrectPart
  | RemovePart
  | CorrectBill
  | ConfirmDiffers
  | ConfirmFields
  | UnconfirmFields
  | MarkNotOnBill
  | ReviseExtraction
  | CloseExpense
  | CloseOrder
  | UndoCloseOrder
  | MoveBill
  | DetachBill
  | RaiseCheck
  | ConfirmMatch
  | CreateClaim
  | AddBill
  | RemoveBill
  | DiscardClaim
  | AttachClaimForm
  | SubmitClaim
  | RecallClaim
  | MarkReimbursed
  | MarkAsPayback
  | UndoMarkAsPayback
  | OfferPaybackLink
  | WithdrawPaybackOffer
  | AnswerPaybackLink
  | UndoPaybackLink
  | KeepWhich
  | UndoKeepWhich
  | AnswerSamePayment
  | AnswerMerge
  | DeleteExpense
  | UndoDeleteExpense
  | UndoAttach
  | MoveAttach
  | AcknowledgeNotice
  | FindNewerFile
  | UseNewerFile
  | KeepFirstFile
  | ReadNewerFile
  | SetBillShare
  | PickWhoClaims
  | NameBillFiles
  | LogDocument;
/** A corrected field's value before and after, for the audit log. */
export type Change<T> = { readonly from: T; readonly to: T };
export type RefundReason = "cancelled" | "returned" | "partial";

/**
 * The events about a Claim itself, each naming the same facts (ClaimRef). DraftClaimRemoved: its last Bill left, by
 * whatever command took it (D3), as a draft Claim exists only while it holds a Bill. Submitted (total stored, name frozen), recalled and reimbursed move its status.
 */
export const CLAIM_EVENTS = ["ClaimCreated", "ClaimDiscarded", "DraftClaimRemoved", "ClaimFormAttached", "ClaimSubmitted", "ClaimRecalled", "ClaimReimbursed"] as const;
export type ClaimRef = { readonly claimId: string; readonly claimantId: string; readonly fundId: string };
export type ClaimEvent = ClaimRef &
  (
    // Every other name in CLAIM_EVENTS carries ClaimRef alone, so the list and the union cannot drift apart.
    | { readonly type: Exclude<(typeof CLAIM_EVENTS)[number], "ClaimFormAttached" | "ClaimSubmitted" | "ClaimReimbursed"> }
    | { readonly type: "ClaimFormAttached"; readonly linesDigest: string; readonly templates: TemplateCopy }
    | { readonly type: "ClaimSubmitted"; readonly name: string; readonly submittedOn: string; readonly total: Money }
    | { readonly type: "ClaimReimbursed"; readonly reimbursedOn: string; readonly received: Money }
  );
export const isClaimEvent = (event: Event): event is ClaimEvent => (CLAIM_EVENTS as readonly string[]).includes(event.type);

export type Event =
  | {
      readonly type: "ExpenseLogged";
      readonly expenseId: string;
      readonly claimantId: string;
      readonly kind: LogExpense["kind"] | null;
      /** null: a payment confirmation whose amount couldn't be read (LogDocument). */
      readonly amount: Money | null;
      readonly paidOn: string | null;
      readonly payee: string | null;
      readonly vendor: string | null;
      readonly payback: boolean;
      readonly orderRef: string | null;
      readonly whatFor: string | null;
      readonly fundId: string;
      readonly purposeId: string | null;
      readonly paymentMethodId: string | null;
      readonly upiRef: string | null;
      readonly notes: string | null;
      readonly source: "manual" | "document";
      /** "Same payment as E-x?": offered only (LogDocument), never merged. */
      readonly samePaymentAs?: string;
      /** A Payback's payee (a Person); absent: the Claimant ordered it. */
      readonly ordererId?: string;
      /** The reader called the payee a person; absent: not. */
      readonly payeeIsPerson?: true;
      /** One Payment for several invoices: the invoice-only Expenses this payment equals, offered only (LogDocument). */
      readonly mergeWith?: readonly string[];
    }
  | {
      readonly type: "BillAdded";
      readonly billId: string;
      readonly expenseId: string;
      readonly kind: BillKind | null; // null until a document says what it is
      readonly amount: Money | null; // null: its payment couldn't be read (LogDocument)
      readonly fulfilledOn: string | null;
      /** A line Claimed without a bill (W2.9): the Order's What for, its remark and the expected Bill it came from; else null. */
      readonly description: string | null;
      readonly remarks: string | null;
      /** Two meanings, told apart by kind (BillState.fromBillId): a line Claimed without a bill's expected Bill, or an invoice's split source. */
      readonly fromBillId: string | null;
      /** A shortfall's No bill (A3b): the Refund received short. */
      readonly fromRefundId?: string;
      /** A Bill made from a document (LogDocument): its number, date, seller and GSTIN as read, and the paperless document. */
      readonly billNo?: string | null;
      readonly billDate?: string | null;
      readonly paperlessId?: number;
      readonly vendor?: string;
      readonly gstin?: string;
      /** The Expense a Move took its document off (MoveAttach): the duplicate guard pairs it with that one's leftover No bill. */
      readonly movedOff?: string;
      /** An Order's own line Claimed without a bill (its own source): the amount it is made at, its ceiling (BillState.personAmount). */
      readonly personAmount?: Money;
    }
  /** A document attached to a Bill still waiting for one (LogDocument): it takes the document's kind, values and amount. */
  | {
      readonly type: "BillDocumentAttached";
      readonly billId: string;
      readonly expenseId: string;
      readonly kind: BillKind;
      /** null: an entry's total couldn't be read, stopped for review (AddBillToEntry). */
      readonly amount: Money | null;
      /** The amount kept is not the document's: an entry on a Draft Claim keeps its own (AddBillToEntry). */
      readonly differs?: true;
      readonly billNo: string | null;
      /** null: an entry's No bill took a document whose date couldn't be read (AddBillToEntry). */
      readonly billDate: string | null;
      readonly fulfilledOn: string;
      readonly paperlessId: number;
      readonly remarks: string | null;
      /** The seller and GSTIN as read; absent: none read. */
      readonly vendor?: string;
      readonly gstin?: string;
      /** As BillAdded's. */
      readonly movedOff?: string;
    }
  /**
   * A payment confirmation attached to an Expense as Payment proof (LogDocument). changes: what it filled in (an invoice-only
   * Expense's paid-on, and any Payment method, payee or reference not yet recorded).
   */
  | {
      readonly type: "PaymentProofAttached";
      readonly expenseId: string;
      readonly paperlessId: number;
      readonly upiRef: string | null;
      readonly couldntRead: string | null;
      readonly changes: {
        readonly paidOn?: Change<string | null>;
        readonly paymentMethodId?: Change<string | null>;
        readonly payee?: Change<string | null>;
        readonly upiRef?: Change<string | null>;
      };
      /** The added Payment part it is the screenshot of (goFor); absent: the first part. It then fills nothing. */
      readonly partId?: string;
      /** An order confirmation (orderConfirmation), held but no payment proof itself (paysFor). */
      readonly order?: true;
    }
  /**
   * Payment parts (owner P1). paid: the Payment's total before and after, worked out once in decide: the writer stores
   * paid.to and apply takes it, so nothing sums parts outside decide.
   */
  | ({ readonly type: "PartAdded"; readonly expenseId: string; readonly partId: string; /** its screenshots move here */ readonly fromExpenseId?: string; readonly paid: Change<Money> } & PartFacts)
  | { readonly type: "PartCorrected"; readonly expenseId: string; readonly partId: string; readonly changes: { readonly [K in keyof PartFacts]?: Change<PartFacts[K]> }; readonly paid?: Change<Money> }
  /** toExpenseId: the payment its screenshots went to (the one it came from, restored, or a new one). Every fact, so Undo re-adds it exactly. */
  | ({ readonly type: "PartRemoved"; readonly expenseId: string; readonly partId: string; readonly toExpenseId?: string; readonly paid: Change<Money> } & PartFacts)
  /** The first invoice's order number, saved on the Order so later invoices match on it (bill-matching, marketplaces). */
  | { readonly type: "OrderRefSaved"; readonly expenseId: string; readonly orderRef: string }
  /** home: an Expense's own line Claimed without a bill moved off it: that Expense, whose Payment it is (owner P6); absent: home now, or no such line. */
  | { readonly type: "BillMoved"; readonly billId: string; readonly fromExpenseId: string; readonly toExpenseId: string; readonly home?: string }
  | { readonly type: "ExpectedBillReduced"; readonly billId: string; readonly expenseId: string; readonly amount: Money }
  /** A correction moved more onto an Order's expected Bill; amount is its new remainder (ExpectedBillReduced's twin). */
  | { readonly type: "ExpectedBillIncreased"; readonly billId: string; readonly expenseId: string; readonly amount: Money }
  /**
   * sameFile: taken off its Draft Claim because an upload made it a copy held by two: another Claimant's of the same file
   * (the first copy never wins), or this one's onto its entry, the file or number another Claimant's (owner Q10; paybacks
   * "Unlinked shared Bill blocks both Claimants"); its Link as payback? item says so.
   */
  | { readonly type: "BillRemovedFromClaim"; readonly billId: string; readonly expenseId: string; readonly sameFile?: true }
  | { readonly type: "BillAddedToClaim"; readonly billId: string; readonly expenseId: string; readonly claimId: string }
  | ClaimEvent
  /** Its Claim was reimbursed: its Claim line (amount) is appended to the Ledger, once per Bill (D9). */
  | { readonly type: "BillReimbursed"; readonly billId: string; readonly expenseId: string; readonly claimId: string; readonly amount: Money }
  /** Don't claim it, left on its submitted Claim by a close: it stays there as sent. */
  | { readonly type: "BillLeftOnClaim"; readonly billId: string; readonly expenseId: string; readonly reason: CloseReason }
  /** reason used_up: an invoice or a moved Bill covered what it waited for (takeOff, W4.3); money given back reopens it (moveExpected). */
  | { readonly type: "BillCancelled"; readonly billId: string; readonly expenseId: string; readonly reason: "cancelled" | "returned" | "used_up" }
  | {
      readonly type: "RefundExpected";
      readonly refundId: string;
      readonly expenseId: string;
      readonly billId: string; // the Bill it came from
      readonly amount: Money;
      readonly reason: RefundReason;
      /** A partial Refund's only (O4). */
      readonly claimAs?: ClaimAs;
      /** Recorded while its Bill was on a submitted Claim: claimed in full until that Claim is recalled. */
      readonly whileSent?: true;
    }
  /** A partial Refund recorded while sent, its Claim recalled: its Bill is claimed net from now on. */
  | { readonly type: "RefundClaimedNet"; readonly refundId: string; readonly expenseId: string }
  /** amount: what actually came back. */
  | { readonly type: "RefundReceived"; readonly refundId: string; readonly expenseId: string; readonly refundedOn: string; readonly amount: Money }
  | {
      readonly type: "ExpenseCorrected";
      readonly expenseId: string;
      readonly changes: {
        readonly amount?: Change<Money | null>;
        readonly payee?: Change<string | null>;
        readonly paidOn?: Change<string | null>;
        readonly fundId?: Change<string>;
        readonly purposeId?: Change<string | null>;
        readonly paymentMethodId?: Change<string | null>;
        readonly whatFor?: Change<string | null>;
        readonly kind?: Change<LogExpense["kind"] | null>;
        readonly payback?: Change<boolean>;
        /** null: the Claimant ("Me"). */
        readonly ordererId?: Change<string | null>;
      };
    }
  /** A name joins the team list: typed under Ordered by, or a payee answered Paying someone back. */
  | { readonly type: "PersonAdded"; readonly personId: string; readonly name: string; readonly expenseId: string; readonly claimantId: string }
  /** A payback's unlinked payee, linked to the colleague whose yes linked it (owner Q5). */
  | { readonly type: "PersonLinked"; readonly personId: string; readonly name: string; readonly claimantId: string; readonly expenseId: string }
  /** The payment's Claimant's answer for its payee (payee: as the payment names it), remembered by payeeKey. */
  | { readonly type: "PayeeKindSet"; readonly expenseId: string; readonly payee: string; readonly kind: PayeeKind }
  /** The payment's Claimant's payee (as the payment names it) stands for this shop from now on; shop "": for none, ever (SPEC-people §3). */
  /** shop "": made none, never again; was: the shop it stood for, instead: the one this answer named (words only). */
  | { readonly type: "PayeeAliasLearned"; readonly expenseId: string; readonly payee: string; readonly shop: string; readonly was?: string; readonly instead?: string }
  | {
      readonly type: "BillCorrected";
      readonly billId: string;
      readonly expenseId: string;
      /** The person's own amount on an entry's own line (CorrectBill): kept as its ceiling (BillState.personAmount). */
      readonly personAmount?: Money;
      readonly changes: {
        readonly amount?: Change<Money | null>;
        readonly billNo?: Change<string | null>;
        readonly billDate?: Change<string | null>;
        readonly remarks?: Change<string | null>;
        readonly paidMoreReason?: Change<string | null>;
        /** The Payment a saved reason was given for (S4): set and cleared with it, and set again when it is said again. */
        readonly paidMoreFor?: Change<Money | null>;
        /** Only as an entry's No bill follows its corrected date, or a document's Bill takes its first date. */
        readonly fulfilledOn?: Change<string | null>;
        /** Only from its document's Readings (ReviseExtraction). */
        readonly vendor?: Change<string | null>;
        readonly gstin?: Change<string | null>;
      };
      /** "differs from the document" after this edit: set by an edit to a Bill with a document, kept until confirmed. */
      readonly differs: boolean;
    }
  | { readonly type: "DiffersConfirmed"; readonly billId: string; readonly expenseId: string }
  /**
   * Paid more (S4), at SubmitClaim: this Bill is sent at its Payment, `amount` over its own, and stays claimed at that while
   * its Claim stands (as a partial Refund recorded while sent is claimed in full); RecallClaim clears it.
   */
  | { readonly type: "PaidMoreSent"; readonly billId: string; readonly expenseId: string; readonly amount: Money }
  /**
   * A bill after its Order's line Claimed without a bill (owner N17), at SubmitClaim: sent `amount` less, the part that line
   * already claims, and stays so while its Claim stands, whatever its Expense does after; RecallClaim clears it.
   */
  | { readonly type: "CoverSent"; readonly billId: string; readonly expenseId: string; readonly amount: Money }
  /** A Move left a Payment the person recorded with no Bill (owner N8): listed, so its `amount` is never claimed unseen. Changes nothing. */
  | { readonly type: "PaymentLeftWithoutBill"; readonly expenseId: string; readonly amount: Money }
  /**
   * A Move or a Return left the Order's sent lines Claimed without a bill differing from what its Bills now cover (owner N17,
   * coverGap) by `amount`: "claimed_twice", the lines claim money the Bills claim too; "sent_less", Bills were sent less than
   * the lines justify. The sent lines stay as sent; it is the Order's Mismatch. Listed only: changes nothing.
   */
  | { readonly type: "SentLineDiffers"; readonly expenseId: string; readonly amount: Money; readonly way: "claimed_twice" | "sent_less" }
  /**
   * A listing only (owner P15, 22 Dec 2026): a bill closed with "Don't claim it" that the sent lines Claimed without a bill
   * (sentLine in all) cover `amount` of; that much stays claimed on them (moneyWords.claimedOnSentLine).
   */
  | { readonly type: "ClaimedOnSentLine"; readonly billId: string; readonly expenseId: string; readonly amount: Money; readonly sentLine: Money }
  /**
   * A listing only (#84 fix round 2, 22 Dec 2026): a Bill other Claimants hold copies of (claimantIds, Slice.peers) returned on
   * this copy. Only this Claimant's part is expected back; the other copies never change, so the result says who else holds it.
   */
  | { readonly type: "SharedBillReturned"; readonly billId: string; readonly expenseId: string; readonly claimantIds: readonly string[] }
  /**
   * A Bill's Draft Claim line moved because its paid-more part did (S4: a corrected Payment, a recall, a Bill joining or leaving its
   * Expense, a refund or write-off), listed so no automatic money change goes unsaid. Changes nothing itself.
   */
  | { readonly type: "DraftLineChanged"; readonly billId: string; readonly expenseId: string; readonly claimId: string; readonly from: Money; readonly to: Money }
  /** Review fields the Claimant confirmed, by ConfirmFields or by correcting them (CorrectBill). */
  | { readonly type: "FieldsConfirmed"; readonly billId: string; readonly expenseId: string; readonly fields: readonly BillField[] }
  /** FieldsConfirmed's inverse (UnconfirmFields): these fields wait to be checked again. */
  | { readonly type: "FieldsUnconfirmed"; readonly billId: string; readonly expenseId: string; readonly fields: readonly BillField[]; readonly was?: BillSeen }
  | { readonly type: "CheckRaised"; readonly billId: string; readonly expenseId: string; readonly couldAlsoBe: readonly string[] }
  /** Confirmed where it is, or moved to an Expense the Check named. */
  | { readonly type: "CheckCleared"; readonly billId: string; readonly expenseId: string; readonly by: "confirmed" | "moved" }
  /** An expected Refund the Claimant will not get back: it leaves Σ Refunds and its amount joins Σ written off. */
  | { readonly type: "RefundWrittenOff"; readonly refundId: string; readonly expenseId: string; readonly amount: Money }
  | { readonly type: "ExpenseClosed"; readonly expenseId: string; readonly reason: CloseReason }
  /**
   * Delete and its Undo (owner H6): the Expense leaves, or comes back to, every list, read and check. fromDocument: each
   * document it holds (a Bill's, billId; or a Payment proof), which stays taken after the delete, so the preview names it
   * with what puts it elsewhere first, only what works now: "move" (Move to another payment, MoveBill), "undo_attach" (an
   * auto-attach's Undo); none: it stays with Dues until the delete is undone. Absent: it holds none.
   */
  | {
      readonly type: "ExpenseDeleted";
      readonly expenseId: string;
      readonly fromDocument?: readonly DeletedDocument[];
      /** Removed by MoveBill (owner N8): Intake made it from the bill that now belongs to this Expense. */
      readonly billMovedTo?: string;
      /** That bill (owner N8): its Undo moves it back onto this Expense. */
      readonly byMoveOf?: string;
      /** It became a Payment part of this Expense (AddPart from a payment): its money counts there now. */
      readonly partOf?: string;
      /** Its added Payment parts, which go with it and come back with its Undo. */
      readonly parts?: readonly string[];
    }
  | { readonly type: "ExpenseRestored"; readonly expenseId: string }
  /**
   * A close that keeps a Bill (D2): the Open amount left once the other Bills are cancelled or
   * moved joins Σ written off, with the close reason. small: "Close the order?" on under ₹10 of an Order's Payment
   * uncovered with no Bill expected (CloseOrder by its Order), which its Undo takes back (SmallWriteOffWithdrawn).
   */
  | { readonly type: "ExpenseRemainderWrittenOff"; readonly expenseId: string; readonly reason: CloseReason; readonly amount: Money; readonly small?: true }
  /** "No more invoices": the expected Bill stops waiting; amount is the remainder it held. */
  | { readonly type: "ExpectedBillClosedOut"; readonly billId: string; readonly expenseId: string; readonly choice: CloseChoice; readonly amount: Money }
  /** Not claiming: the closed-out remainder joins Σ written off. */
  | { readonly type: "RemainderWrittenOff"; readonly billId: string; readonly expenseId: string; readonly amount: Money }
  // Undo of a close: each takes back what the choice made; the expected Bill then waits again.
  | { readonly type: "RefundWithdrawn"; readonly refundId: string; readonly expenseId: string; readonly amount: Money }
  /**
   * Its row goes. repointTo: the Bill its document went to; what still pointed at this one (a Bill split off it, a document
   * parked as its same file) points there instead (repointed).
   */
  | { readonly type: "BillWithdrawn"; readonly billId: string; readonly expenseId: string; readonly amount: Money; readonly repointTo?: string }
  | { readonly type: "RemainderWriteOffWithdrawn"; readonly billId: string; readonly expenseId: string; readonly amount: Money }
  /** One small write-off taken back (UndoCloseOrder by its Order): the latest, of exactly this amount. */
  | { readonly type: "SmallWriteOffWithdrawn"; readonly expenseId: string; readonly amount: Money }
  | { readonly type: "ExpectedBillReopened"; readonly billId: string; readonly expenseId: string }
  // Payback links (owner PB1–PB6). Each changes one Claimant's books, named by expenseId, so its audit entry is theirs (D6).
  /** ordererId: its Orderer from now, the payee's Person (asPayback); was: the one before, for its Undo. Both absent in rows from before People. */
  | { readonly type: "MarkedAsPayback"; readonly expenseId: string; readonly ordererId?: string | null; readonly was?: string | null }
  /** ordererId: the Orderer given back (UndoMarkAsPayback); absent in rows from before: Me. */
  | { readonly type: "PaybackMarkUndone"; readonly expenseId: string; readonly ordererId?: string | null }
  | { readonly type: "PaybackOffered"; readonly billId: string; readonly expenseId: string }
  /** The Payback's Bill billId is no longer offered: the colleague said no, the payer withdrew it, or the link was made. */
  | { readonly type: "PaybackOfferCleared"; readonly billId: string; readonly expenseId: string; readonly reason: "declined" | "withdrawn" | "linked" }
  /** The colleague's copy billId merged into the Payback's Bill intoBillId: it stays on their Expense, out of every count. */
  | { readonly type: "BillMerged"; readonly billId: string; readonly expenseId: string; readonly intoBillId: string }
  /** The Payback's Bill billId, which had no document, takes the merged copy's (PB2 "document kept"). */
  | { readonly type: "DocumentKept"; readonly billId: string; readonly expenseId: string; readonly fromBillId: string; readonly paperlessId: number }
  /** The colleague's (claimantId) Expense closed as "paid back by" paybackExpenseId; it leaves their Advance (PB5). */
  | { readonly type: "PaybackLinked"; readonly expenseId: string; readonly paybackExpenseId: string; readonly claimantId: string }
  /**
   * The colleague's copy billId is unmerged from intoBillId. claimable: the payer had cancelled that Bill (returned it), so
   * this copy is shared with no one and its Claimant may claim it again ("B-1043 is yours to claim again"); no Check.
   */
  | { readonly type: "BillMergeUndone"; readonly billId: string; readonly expenseId: string; readonly intoBillId: string; readonly claimable?: true }
  | { readonly type: "DocumentReturned"; readonly billId: string; readonly expenseId: string; readonly fromBillId: string; readonly paperlessId: number }
  /** The colleague's (claimantId) Expense reopens: it counts in their Advance again. */
  | { readonly type: "PaybackLinkUndone"; readonly expenseId: string; readonly paybackExpenseId: string; readonly claimantId: string }
  // "Same thing" (KeepWhich, owner W3) and its Undo. Each names one Claimant's books, as both Expenses are theirs.
  | { readonly type: "BillMovedFromDuplicate"; readonly billId: string; readonly fromExpenseId: string; readonly toExpenseId: string }
  | { readonly type: "BillMoveFromDuplicateUndone"; readonly billId: string; readonly fromExpenseId: string; readonly toExpenseId: string }
  /** Its document is the kept Expense's Bill intoBillId's: one invoice is never on the books twice. */
  | { readonly type: "BillMergedAsDuplicate"; readonly billId: string; readonly expenseId: string; readonly intoBillId: string }
  | { readonly type: "BillMergeAsDuplicateUndone"; readonly billId: string; readonly expenseId: string; readonly intoBillId: string }
  /**
   * over: how much more than its Payment the kept Expense's Bills show now; null when they do not (or an amount is blank).
   * keptPaid: the kept Expense's Payment, and moved: how many Bills moved to it, as Undo will need them unchanged.
   */
  | { readonly type: "ExpenseClosedAsDuplicate"; readonly expenseId: string; readonly keptExpenseId: string; readonly over: Money | null; readonly keptPaid: Money | null; readonly moved: number }
  | { readonly type: "DuplicateReopened"; readonly expenseId: string; readonly keptExpenseId: string }
  /** A Payment proof (a document, no Bill) moved with "Same payment" to the Expense kept, and back by its Undo. */
  | { readonly type: "ProofMovedFromDuplicate"; readonly paperlessId: number; readonly fromExpenseId: string; readonly toExpenseId: string }
  | { readonly type: "ProofMoveFromDuplicateUndone"; readonly paperlessId: number; readonly fromExpenseId: string; readonly toExpenseId: string }
  /** An order confirmation that went with its Bill when the Bill's Move removed its Expense (owner Q1), and back by that Undo. */
  | { readonly type: "OrderConfirmationMoved"; readonly paperlessId: number; readonly fromExpenseId: string; readonly toExpenseId: string }
  | { readonly type: "OrderConfirmationMoveUndone"; readonly paperlessId: number; readonly fromExpenseId: string; readonly toExpenseId: string }
  /** "Same payment as E-x?" answered different: not asked again. */
  | { readonly type: "SamePaymentDeclined"; readonly expenseId: string; readonly otherId: string }
  /** The merge offered on this payment answered (AnswerMerge): asked no more, either way. */
  | { readonly type: "MergeAnswered"; readonly expenseId: string; readonly answer: "merge" | "separate"; readonly expenseIds: readonly string[] }
  // An automatic attach (bill-matching "Dues says what an auto-attach did") and its Undo and Move.
  | { readonly type: "AutoAttached"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly attach: AutoAttach }
  /** notice "pick": a pick's Notice on the Bill (BillState.pickNotice); different: the "added as a different bill" Notice. */
  | { readonly type: "NoticeAcknowledged"; readonly billId: string; readonly expenseId: string; readonly paperlessId?: number; readonly different?: true; readonly notice?: "pick"; readonly pair?: string }
  /** A Bill's file named (NameBillFiles), from and to as typed; null: the usual name. */
  | { readonly type: "BillFileNamed"; readonly billId: string; readonly expenseId: string; readonly claimId: string; readonly from: string | null; readonly to: string | null }
  /** "I paid only part of this bill": its Claimant's share, from was; null, all of it (SetBillShare). */
  | { readonly type: "BillShareSet"; readonly billId: string; readonly expenseId: string; readonly share: Money | null; readonly was: Money | null }
  /**
   * An admin picked this copy to claim the bill (PickWhoClaims); passed over before, it is claimable again. Its Claimant is
   * told; shareCleared: the share they had said, cleared (BillShareSet) as they now claim the whole bill.
   */
  | { readonly type: "PickedToClaim"; readonly billId: string; readonly expenseId: string; readonly shareCleared?: Money }
  /**
   * An admin picked pickedBillId, another holder's copy, to claim this bill: never claimed while that copy is live, and its
   * Claimant is told; offDraft: it was taken off its Draft Claim for it.
   */
  /** again: passed over before, now for the new pick of a choice made again (owner ES15): it points there, nobody is told again. */
  | { readonly type: "BillPassedOver"; readonly billId: string; readonly expenseId: string; readonly pickedBillId: string; readonly offDraft?: true; readonly again?: true }
  /**
   * The copy picked instead (pickedBillId) is no longer live (its Expense deleted, the Bill cancelled, merged or gone) or
   * changed, so the pick ends for this passed-over copy: held again under the usual rules, and its Claimant (claimantId)
   * told. On the picked copy itself (billId = pickedBillId), its "You claim this bill" ends too.
   */
  | { readonly type: "PickEnded"; readonly billId: string; readonly expenseId: string; readonly claimantId: string; readonly pickedBillId: string }
  /**
   * The document leaves the Bill for toExpenseId: a new invoice-only Expense (Undo) or the one picked (Move). over: how much
   * more than its Payment that Expense's Bills show then, as KeepWhich reports it; null when they do not.
   */
  | { readonly type: "DocumentUnlinked"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly toExpenseId: string; readonly over: Money | null }
  /**
   * The Bill the document went onto waits for one again, with its values from before. parkedTo: the Bill its document went
   * to; a document parked as its same file points there instead (it follows the document).
   */
  | { readonly type: "BillDocumentDetached"; readonly billId: string; readonly expenseId: string; readonly restored: AttachedFields; readonly parkedTo?: string }
  | { readonly type: "OrderRefCleared"; readonly expenseId: string; readonly orderRef: string }
  // A newer file for a Bill's document (owner P13): found, used, kept first, and the newer file read.
  | { readonly type: "NewerFileFound"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly newer: NewerFile }
  // Used: chosen, and Intake reads it (the Bill holds its first file meanwhile). Read: the Bill holds the newer file from now
  // on. Kept: set aside for good. Refused: not used (refused, why) and set aside, its Claimant told until they say OK (Kept).
  | { readonly type: "NewerFileUsed"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number }
  | { readonly type: "NewerFileKept"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly checksum: string }
  | { readonly type: "NewerFileRead"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly checksum: string; readonly version: number }
  | { readonly type: "NewerFileRefused"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly checksum: string; readonly refused: NewerFileRefusal }
  /**
   * An admin said the document is a different bill from the one already claimed that it matches (owner P5a): by, that
   * admin; for, the number and amount it was said for (the say-so holds only while the Bill has them).
   */
  | { readonly type: "DifferentBillAdded"; readonly billId: string; readonly expenseId: string; readonly paperlessId: number; readonly by: string; readonly for: DifferentFor };

// Follow-ups the shell enqueues in the command's transaction (design D8); a Reaction carries them out.
export type Job =
  | { readonly name: "paperless.setTags"; readonly data: SetTags }
  /** A document Intake parked, taken in again (the intake queue's first job, as paperless's webhook sends it). */
  | { readonly name: "intake"; readonly data: { readonly paperlessId: number; readonly attempt: 1 } }
  /** "₹2,500 to Sample Electronics logged. What was it for?" (document-intake "Needs-description nudge"). */
  | { readonly name: "nudge.logged"; readonly data: LoggedNudge };
/** A payment Intake logged: whose, how much and to whom (null where it couldn't be read). */
export type LoggedNudge = { readonly claimantId: string; readonly amount: Money | null; readonly to: string | null };
/** A deleted Expense's document, and what puts it elsewhere before the delete (ExpenseDeleted.fromDocument). */
export type DeletedDocument = { readonly paperlessId: number; readonly billId?: string; readonly ways: readonly ("move" | "undo_attach")[] };
/**
 * Retag documents in paperless-ngx, with the port's Annotation names (addTags, removeTags): every document of an Expense
 * (expenseId; the Reaction finds them, its Payment proofs included), one Bill's (billId, paperlessId), or one Payment proof's (paperlessId).
 */
export type SetTags = { readonly addTags: readonly string[]; readonly removeTags: readonly string[] } & (
  /** but those of exceptBillIds: left on their Claim by an earlier close, which keep the tags that close gave them */
  | { readonly expenseId: string; readonly exceptBillIds?: readonly string[]; /** Dues' custom fields written empty (Delete) */ readonly clearFields?: true }
  | { readonly billId: string; readonly paperlessId: number }
  /** A Payment proof that is not the Bill (W3 step 3: no Bill row; the Reaction finds its Expense). */
  | { readonly paperlessId: number }
  /**
   * Every document of a Claim, its Bills' and its form's, in one call, but those of exceptBillIds (cancelled or left on
   * it: not claimed); fields: custom fields to set (the Claim field).
   */
  | { readonly claimId: string; readonly fields?: Readonly<Record<string, string>>; readonly exceptBillIds?: readonly string[] }
);

export type RejectionReason =
  | "not_found"
  | "forbidden"
  | "invalid_transition"
  | "locked"
  | "blocked_duplicate"
  | "blocked_check"
  | "needs_description"
  | "needs_choice"
  | "stale_form"
  | "idempotency_conflict"
  /** NameClaim{name}: the Claim would now be named otherwise (another build of the Claimant's took that name). */
  | "name_moved"
  | "validation";
/**
 * What the duplicate guard matched (blocked_duplicate): a Ledger line, the same Bill held by another Claimant with no
 * Payback link, or the same Bill of the same Claimant already on a Claim (or going on one with it); file, LogDocument only:
 * the same file already on another of the Claimant's live Bills (billIds names it); picked: an admin picked another
 * holder's copy to claim it (PickWhoClaims), named as claimedBy.
 */
export type Duplicate = "ledger" | "shared" | "on_claim" | "file" | "picked";
/**
 * needs_choice: a close is missing a choice for these Bills (billIds, in the Expense's order), as nothing is preselected
 * (D2).
 */
export type Rejected = {
  readonly ok: false;
  readonly reason: RejectionReason;
  readonly field?: string;
  /**
   * "future": a date after today in the Claimant's zone (S3); absent: malformed or missing. KeepWhich's and DeleteExpense's
   * refusals: "claimed", a Bill of the Expense to close or delete on a submitted or reimbursed Claim; "payback", it is in a
   * Payback link (KeepWhich: it is a Payback or holds a Bill in a link; DeleteExpense: it was paid back, or holds a Bill
   * offered to link, by either Claimant, or that a copy is merged into); "kept", an earlier Same thing kept it. KeepWhich's
   * alone: "money_back", it has a Refund or a write-off; "on_draft", a Bill that would stay on it, or move where its Draft
   * Claim does not take it, is on a Draft Claim (billIds). Filing's
   * "bills_exceed_payment": the Bill's Expense, kept by a Same thing, shows more in Bills than its Payment (overCovered). UndoAttach's and
   * MoveAttach's "expected_changed": a waiting Bill can no longer take back exactly what the attach moved (movedBack).
   * Filing's and SubmitClaim's "over_payment": these Bills (billIds) of an Expense (expenseId) would claim more of it than the
   * higher of its Payment and its own Bills (claimedPast).
   * KeepWhich's "undo_close_out": the pair is a Move's invoice and the leftover No bill of the Order it left; undo that
   * Order's close-out (UndoCloseOrder) instead.
   * ImportLedgerLines' "partial_import": the batch would add rows (some or all of its own) to a Claimant with imported lines.
   * DeleteExpense's "same_thing": it was closed as a duplicate by a Same thing (UndoKeepWhich undoes that).
   * Filing's and SubmitClaim's "newer_file": a Bill (billIds) has a newer file its Claimant has not chosen on, or being read.
   * SetBillShare's "shares_exceed_bill": with the other holders' shares it would be more than the bill; left says what is not theirs;
   * "not_shared": nobody else holds the bill; "picked_to_claim": an admin picked this copy to claim the whole bill. PickWhoClaims' "shares_fit": every holder's share is said and together they
   * are no more than the bill, so nobody is blocked. "claimed" also refuses a pick of a copy whose share is on a sent Claim,
   * and any change to a picked copy's total, number or file while it is on one (billIds; sent lines never change).
   * UndoDeleteExpense's "part": it is a Payment part of another Expense now (expenseId); remove that part there instead.
   * KeepWhich's and AnswerSamePayment's "parts": the Expense to close has added Payment parts.
   * AnswerMerge's "changed": an invoice-only Expense offered is no longer as it was (gone, another Bill, a payment proof).
   * UndoDeleteExpense of an Expense a Move removed (N8): "claimed", the moved Bill (billIds) is on a submitted or reimbursed
   * Claim; "bill_gone", it is cancelled or no longer there; "money_back", it has a partial Refund, so it stays where it is.
   * NameBillFiles' "file_name_clash" (validation, field fileName): the Claim's file names after it would clash (billIds, the
   * lines claimFileNames names).
   */
  readonly detail?: "file_name_clash" | "part" | "parts" | "shares_exceed_bill" | "shares_fit" | "not_shared" | "picked_to_claim" | "future" | "claimed" | "bill_gone" | "money_back" | "on_draft" | "payback" | "kept" | "same_thing" | "bills_exceed_payment" | "over_payment" | "expected_changed" | "undo_close_out" | "partial_import" | "newer_file" | "offered" | "linked" | "changed";
  readonly blocker?: Duplicate;
  /** blocked_duplicate on another Claimant's Ledger line or Bill: only their name (duplicate-guard "Cross-Claimant disclosure"). */
  readonly claimedBy?: string;
  readonly heldBy?: string;
  readonly billIds?: readonly string[];
  /** "over_payment": the Expense the Bills (billIds) would claim past the higher of its Payment and its own Bills; "part": the Expense it is a part of. */
  readonly expenseId?: string;
  /** KeepWhich only: keeping the other Expense instead would be taken. */
  readonly keepOther?: true;
  /** LogDocument's refusal on its owner's own Ledger line: the match an admin's "It's a different bill" would answer (P5a). */
  readonly differentFor?: DifferentFor;
  /** "shares_exceed_bill" only: the bill less every other holder's share, the most this share may be. */
  readonly left?: Money;
};
export type Decision = { readonly ok: true; readonly events: readonly Event[]; readonly jobs: readonly Job[] } | Rejected;

export type BillKind = "invoice" | "informal" | "payment_proof" | "no_bill";
export type BillState = {
  id: string;
  /** The Bill's description, which its Ledger line carries (else the Expense's What for); absent: none. */
  description?: string | null;
  kind: BillKind | null;
  amount: Money | null;
  billNo: string | null;
  billDate: string | null;
  fulfilledOn: string | null;
  paperlessId: number | null;
  /** Its document's file checksum (documents.checksum), the duplicate guard's same-file rule; absent or null: none known. */
  checksum?: string | null;
  /** "differs from the document": edited after its document was attached, not yet confirmed against it. */
  differs: boolean;
  /** The seller and GSTIN its document's Readings give, or as confirmed; absent or null: none. */
  vendor?: string | null;
  gstin?: string | null;
  /** The review fields the Claimant confirmed; absent: none. */
  confirmed?: readonly BillField[];
  remarks: string | null;
  /** Why the Claimant paid more than the bill (S4); absent or null: none. paidMoreOf says when it is claimed. */
  paidMoreReason?: string | null;
  /** The Payment the reason was given for: it counts only while the Payment still equals this. Absent or null: none. */
  paidMoreFor?: Money | null;
  /** Sent at its Payment (PaidMoreSent): how much over its own amount, while its Claim stands. Absent or null: not. */
  sentPaidMore?: Money | null;
  /** Sent less the part a line Claimed without a bill claims (CoverSent), while its Claim stands. Absent or null: not. */
  sentCover?: Money | null;
  /** An Expense's own line Claimed without a bill moved off it: that Expense, whose Payment it is (BillMoved.home, P6). Absent or null: at home, or no such line. */
  home?: string | null;
  /**
   * The amount the person gave a line Claimed without a bill (CorrectBill), or an Order's own line was made at (CloseOrder):
   * a ceiling its derivation never exceeds (ownLinePaise, claimedWithoutBillBack). Absent or null: none.
   */
  personAmount?: Money | null;
  cancelled: boolean;
  /** Cancelled as used up (GLOSSARY): an invoice or a moved Bill covered it; absent or false otherwise. */
  usedUp?: boolean;
  /** How "No more invoices" closed out this expected Bill; null unless closed out (W2.9). */
  closedAs: CloseChoice | null;
  /**
   * Two meanings, told apart by kind: on a No bill, the expected Bill its leftover came from (W2.9, isLeftover); on any other
   * Bill, the delivered waiting Bill it split off (owner Q5), where a Reading gives or takes its difference. Else null.
   */
  fromBillId: string | null;
  /** The Refund received short a shortfall's No bill came from (A3b); absent or null otherwise. */
  fromRefundId?: string | null;
  /** The state of the Claim it is on; a Bill is claimed from the moment it is added, draft included. Null until Claims exist (the loader fills it then). */
  claim: ClaimStatus | null;
  /** The Claim it is on; absent or null when on none. */
  claimId?: string | null;
  /** The name its Claimant gave its file, as typed (NameBillFiles); absent or null: the usual name. */
  fileName?: string | null;
  /**
   * An open Check (bill-matching "Anything else raises a Check"): the other Expenses it could also be, in Matching's order.
   * It keeps the Bill off every Claim until confirmed or moved to one of them. Absent or null: no open Check.
   */
  couldAlsoBe?: readonly string[] | null;
  /**
   * Left on its submitted or reimbursed Claim by a close (Don't claim it): that close's reason, so no later close asks
   * again, and a recall that cancels it writes off what it covered with it. Absent or null: not left.
   */
  leftOnClaim?: CloseReason | null;
  /** The colleague's copy, merged by a confirmed link into this Payback Bill (owner PB2); absent or null: not merged. */
  paidBackInto?: string | null;
  /** A Payback Bill its Claimant offered to link (owner PB1), until the colleague answers; absent: not offered. */
  paybackOffered?: boolean;
  /** The Expense closed as a duplicate it moved from (KeepWhich); absent or null: none. */
  movedFrom?: string | null;
  /** The kept Expense's Bill with the same document it is merged into (KeepWhich); absent or null: not merged. */
  mergedInto?: string | null;
  /** What the automatic attach that gave it its document did (documents.auto_attach); absent or null: not auto-attached. */
  autoAttach?: AutoAttach | null;
  /** The Expense a Move took its document off, when it landed over the Payment or as an extra Bill (bills.moved_off). */
  movedOff?: string | null;
  /** A newer file of its document waiting for its Claimant's choice (owner P13); absent or null: none. */
  newer?: NewerFile | null;
  /** The newer file its Claimant chose not to use; absent or null: none. */
  setAside?: string | null;
  /** The newer file was chosen and is being read; absent or false: not. */
  reread?: boolean;
  /** The admin who said its document is a different bill from one already claimed (owner P5a); absent or null: none. */
  differentBy?: string | null;
  /** The number and amount that say-so was given for: it lifts the Ledger block only while the Bill has both. */
  differentFor?: DifferentFor | null;
  /** Its Claimant's Notice that an admin added it as a different bill still stands. */
  differentNotice?: boolean;
  /** "I paid only part of this bill" (SetBillShare): the part its Claimant claims; absent or null: all of it. */
  share?: Money | null;
  /** An admin picked that copy, another holder's, to claim this bill (PickWhoClaims); absent or null: not passed over. */
  pickedInstead?: string | null;
  /** A pick's Notice to its Claimant, until acknowledged (bills.pick_notice); absent or null: none. */
  pickNotice?: PickNotice | null;
};
export type ClaimStatus = "draft" | "submitted" | "reimbursed";
/** A Payment part's own facts: what was paid in that go, on which day, with which Payment method (null: not recorded). */
export type PartFacts = { readonly amount: Money; readonly paidOn: string; readonly paymentMethodId: string | null };
/** An added Payment part (payment_parts): its facts, and the payment it was (AddPart from a payment). */
export type PartState = PartFacts & { readonly id: string; readonly fromExpenseId: string | null };
/** A document held as an Expense's Payment proof; order: an order confirmation, which proves no payment (paysFor). */
export type Proof = { readonly paperlessId: number; readonly movedFrom: string | null; readonly partId?: string; readonly checksum?: string; readonly order?: true };
/**
 * The one rule for "is this proof a payment proof" (#126 fix round 1): every document held as one is, but an order
 * confirmation (invoice-first, Q7): it says what was ordered, not that it was paid. Books' candidates and core alike ask it.
 */
/** Where a moved Payment proof came from, for its Undo; null once it is back (one rule for core and the writer). */
export const movedFromOf = (e: { readonly type: string; readonly fromExpenseId: string }) => (e.type === "ProofMovedFromDuplicate" || e.type === "OrderConfirmationMoved" ? e.fromExpenseId : null);
export const paysFor = (proof: { readonly order?: boolean | null }) => !proof.order;
/**
 * A part as partsOf gives it: id null and amount, day or method possibly blank for the first, and its screenshots.
 * screenshot: the first of them Dues can show (its file's checksum is known; one from before 0036 has none), else null.
 */
export type PaymentPart = { readonly id: string | null; readonly amount: Money | null; readonly paidOn: string | null; readonly paymentMethodId: string | null; readonly fromExpenseId: string | null; readonly proofs: readonly number[]; readonly screenshot: number | null };
/**
 * The one getter for a Payment's parts (owner P1, ADR 0011): the first (the go it was recorded with: the Expense's own day
 * and method, its amount the Payment less every added part, stored nowhere), then the added ones by day.
 */
export function partsOf(expense: ExpenseState): PaymentPart[] {
  const added = [...(expense.parts ?? [])].sort((a, b) => (a.paidOn < b.paidOn ? -1 : a.paidOn > b.paidOn ? 1 : a.id < b.id ? -1 : 1));
  const shots = (id: string | null) => {
    const own = (expense.proofs ?? []).filter((p) => (p.partId ?? null) === id && paysFor(p));
    return { proofs: own.map((p) => p.paperlessId), screenshot: own.find((p) => p.checksum)?.paperlessId ?? null };
  };
  const first = expense.amount && minus(expense.amount, sum([zero, ...added.map((p) => p.amount)]));
  return [
    { id: null, amount: first, paidOn: expense.paidOn, paymentMethodId: expense.paymentMethodId, fromExpenseId: null, ...shots(null) },
    ...added.map((p) => ({ ...p, ...shots(p.id) })),
  ];
}
export type ClaimState = {
  id: string;
  claimantId: string;
  fundId: string;
  status: ClaimStatus;
  /** Given when its package is built (claims "Claim naming"), frozen once submitted; absent or null: shown as "Draft". */
  name?: string | null;
  /** The linesDigest of the form last attached (AttachClaimForm); absent or null: none attached. */
  formDigest?: string | null;
};
export type RefundState = {
  id: string;
  /** The Bill it came from. */
  billId: string | null;
  /** The amount expected. */
  amount: Money;
  reason: RefundReason;
  received: boolean;
  /** What actually came back, once received (owner decision A3); absent or null: the amount expected. */
  receivedAmount?: Money | null;
  writtenOff: boolean;
  /** A partial Refund's (O4); absent or null otherwise, and a partial one without it is claimed net. */
  claimAs?: ClaimAs | null;
  /** Recorded while its Bill was on a submitted Claim, so claimed in full only until that Claim is recalled. */
  whileSent?: boolean;
};
export type ExpenseState = {
  id: string;
  /** The Claimant whose books it is in: who logged it, whoever acts on it later (an admin included). */
  claimantId: string;
  draft: boolean;
  /** paid_back: closed by a Payback link (paidBackBy), never by CloseExpense. */
  closedReason: CloseReason | "paid_back" | null;
  /** A Payback (paybacks "Payback Expense"); absent: not one. */
  payback?: boolean;
  /** The Payback Expense it was closed as "paid back by"; absent or null: none. */
  paidBackBy?: string | null;
  /** The kept Expense it was closed as a duplicate of (KeepWhich); absent or null: none. */
  duplicateOf?: string | null;
  /** What that close found (ExpenseClosedAsDuplicate's keptPaid and moved), so its Undo sees what changed since. */
  duplicateKeptPaid?: Money | null;
  duplicateMoved?: number | null;
  /** "Same payment as E-x?" offered against that Expense (LogDocument); absent or null: none. */
  samePaymentAs?: string | null;
  /** One Payment for several invoices offered with these invoice-only Expenses (LogDocument); absent or null: none. */
  mergeWith?: readonly string[] | null;
  /** Deleted (DeleteExpense); absent or false: not. Only UndoDeleteExpense loads a deleted one. */
  deleted?: boolean;
  /** Deleted by the Move of this Bill (ExpenseDeleted.byMoveOf, N8): its Undo moves the Bill back. Absent or null: not. */
  byMoveOf?: string | null;
  /** Its Orderer, a Person; absent or null: the Claimant ("Me"). */
  ordererId?: string | null;
  /** The Orderer its latest MarkedAsPayback replaced (that event's was), loaded for UndoMarkAsPayback; absent or null: Me. */
  paybackWas?: string | null;
  /** The reader called its payee a person; absent: not. */
  payeeIsPerson?: boolean;
  /** Intake made it from a document (its Payment read off a bill, or a payment proof); absent: entered by a person. */
  source?: "document";
  /** Its shop and saved order number; absent: not loaded. */
  vendor?: string | null;
  orderRef?: string | null;
  /** Its Payment proofs (documents with no Bill), each with the Expense "Same payment" moved it from and its added part (absent: the first); absent: none. */
  proofs?: readonly Proof[];
  /** Its added Payment parts (payment_parts), in no order; read them through partsOf. Absent: none. */
  parts?: readonly PartState[];
  /** Deleted as a Payment part of that Expense (ExpenseDeleted.partOf); absent: not. */
  partOf?: string;
  kind: LogExpense["kind"] | null;
  amount: Money | null;
  payee: string | null;
  paidOn: string | null;
  whatFor: string | null;
  fundId: string;
  purposeId: string | null;
  /** Its Purpose's name, which the claim form prints (linesDigest); absent or null: none, or not loaded. */
  purposeName?: string | null;
  paymentMethodId: string | null;
  bills: BillState[];
  refunds: RefundState[];
  /** Σ written off: Refunds written off on closing, and remainders "Not claiming" closed out (W2.9). */
  writtenOff: Money;
  /** The small write-offs in writtenOff (ExpenseRemainderWrittenOff small), oldest first: each Undo takes back the last. */
  smallWriteOffs: Money[];
};
/**
 * Who holds what blocks a Bill, when that is another Claimant (duplicate-guard "Cross-Claimant disclosure"): already claimed
 * (their Ledger line, or their Bill on a submitted Claim) or held (their Bill on no Claim or a Draft Claim). Their name only.
 */
export type Whose = { readonly claimedBy: string } | { readonly heldBy: string };

/**
 * What a command touches, loaded by the shell under the Claimant's lock. newIds are fresh UUIDv7 keys from Postgres.
 * links: for LogExpense and CorrectExpense, what the Expense's Claimant may link it to.
 */
export type Slice = {
  readonly newIds: readonly string[];
  readonly expenses: Readonly<Record<string, ExpenseState>>;
  readonly links?: Links;
  /** The Claims the command names, and those holding the Bills it loads. */
  readonly claims?: Readonly<Record<string, ClaimState>>;
  /** For a Bill going onto a Claim: what the duplicate guard matched, across all Claimants (design D6: the shell's read). */
  readonly duplicates?: Readonly<Record<string, readonly Duplicate[]>>;
  /** Per Bill whose first block is another Claimant's Ledger line or Bill: that Claimant's name, and nothing else of theirs. */
  readonly whose?: Readonly<Record<string, Whose>>;
  /**
   * For the commands that read it (books.ts NEEDS_PEERS: the Payback ones, KeepWhich, DeleteExpense…), per Bill of the
   * Actor's, and for AnswerPaybackLink, the offered Bill: the other Claimants holding it too (the duplicate guard's shared
   * block, and a colleague's copy already merged into it), whether theirs is a Payback and offered to link, and nothing
   * else of theirs (owner PB4; the shell's read, D6).
   */
  readonly peers?: Readonly<Record<string, readonly { readonly claimantId: string; readonly payback: boolean; /** their copy is merged into this Bill */ readonly merged?: true; /** they offered to link theirs to this Bill */ readonly offered?: boolean; /** their share of it (SetBillShare); absent or null: none said */ readonly share?: Money | null; /** their copy is on a Claim, a draft included */ readonly onClaim?: boolean }[]>>;
  /** For commands that may end a Bill (Slice.passedOver's commands): every live copy passed over for one of its Bills (BillPassedOver). */
  readonly passedOver?: readonly { readonly billId: string; readonly expenseId: string; readonly claimantId: string; readonly pickedBillId: string }[];
  /** For PickWhoClaims: every other holder's copy of the picked Bill, passed over ones included, each Expense loaded across Claimants. */
  readonly holders?: readonly { readonly billId: string; readonly claimantId: string }[];
  /** For KeepWhich: its two Bills are an open Possible duplicate now (not answered "Different", still matching). */
  readonly warned?: boolean;
  /** For NameBillFiles: the name the Claim's files are made under now (NameClaim's rule; the shell's read). */
  readonly claimNameNow?: string;
  /** For AnswerPaybackLink and UndoPaybackLink: the other side's Bill the shell matched, its Expense loaded across Claimants. */
  readonly partner?: string;
  /** The team list and the payee kinds answered, for the commands that read them (Log*, CorrectExpense, the payback link). */
  readonly people?: People;
  /** The shop each payee (payeeKey) stands for, the Actor's (LogDocument) or the Claimant's of the commands that answer a Check. */
  readonly aliases?: Aliases;
  /** For LogDocument: Matching's view of the Actor's open Expenses (each also in expenses), and the document already taken. */
  readonly candidates?: readonly CandidateExpense[];
  readonly linked?: boolean;
  /** For LogDocument: the Actor's Expense the document's Expense ID (a Reference) names, if any. */
  readonly namedExpense?: string | null;
  /** For LogDocument: the added part whose payment (partOf) holds the UPI reference read; its screenshot is that part's. */
  readonly joinedPart?: string;
  /** For LogDocument: the document names an Expense ID that is none of the Actor's (another Claimant's, or none at all). */
  readonly namedNotMine?: boolean;
  /**
   * For LogDocument: the admin whose "It's a different bill" (P5a) lifted these Ledger lines (differentFor.lines) from the
   * bill as read (lifted: the duplicate guard's read, so duplicates holds only what still blocks), and the match a Ledger
   * refusal would note for an admin to answer (refusedFor: its owner's own lines only).
   */
  readonly differentBy?: string;
  readonly lifted?: DifferentFor;
  readonly refusedFor?: DifferentFor;
  /**
   * For LogDocument of a bill: the Actor's live Bill already holding a file with its checksum, if any. For
   * UndoDeleteExpense: a live Bill of its Claimant now holding the file one of its Bills holds.
   */
  readonly sameFile?: string;
  /** For LogDocument of an order confirmation: the Reference of the Actor's payment already holding a file with its checksum. */
  readonly orderOn?: string;
  /** For LogDocument of a bill with a checksum: other Claimants' live Bills holding that file on a Draft Claim (sameFileOff). */
  readonly firstCopies?: readonly string[];
  /** For DeleteExpense: the documents Intake parked as the same file as one of its Bills (document_problems.bill_id). */
  readonly parked?: readonly number[];
  /** For AcknowledgeNotice naming a document: the refused documents whose same file twice Notice on the Bill still stands. */
  readonly sameFileNotices?: readonly number[];
  /** For AcknowledgeNotice pair: whether that pair's "different bills" Notice on the Bill still stands. */
  readonly saidDifferent?: boolean;
  /**
   * For a command that may take a Bill's row away (a Move into an entry, MoveAttach, UndoAttach): each loaded Bill another
   * row still points at, and by what: a Bill split off it or its leftover, a document parked as the same file (repointed
   * to where its document goes), a copy merged into it or paid back into it (heldRefusal: refused).
   */
  readonly pointedAt?: readonly PointedAt[];
};
export type PointedAt = { readonly billId: string; readonly by: "split" | "parked" | "merged" | "paid_back" };
export type Links = {
  /** The Funds the command names that the Expense's Claimant has (their own and every team Fund). */
  readonly funds: Readonly<Record<string, true>>;
  /** The Purposes the command names that are the Expense's Claimant's own. */
  readonly purposes: Readonly<Record<string, { readonly fundId: string }>>;
  /** The Payment method the command names, if it is the Expense's Claimant's own. */
  readonly paymentMethods: Readonly<Record<string, { readonly archived: boolean }>>;
  /** Where a new payment goes when the command names neither Fund nor Purpose. */
  readonly fallback: { readonly fundId: string; readonly purposeId: string | null };
  /** The Expense's Claimant's IANA time zone, which decides their "today"; absent: DEFAULT_TIME_ZONE. */
  readonly timeZone?: string;
};
/** A Claimant's zone until they choose one (identity-access "Claimant time zone"); the claimants.time_zone default. */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";
/** Nothing named is had; a new payment goes into Makerspace with no Purpose. */
export const NO_LINKS: Links = { funds: {}, purposes: {}, paymentMethods: {}, fallback: { fundId: MAKERSPACE, purposeId: null } };

/**
 * The one rule for an Expense's Fund and Purpose, on every path that sets them. Absent from links is not_found, so
 * another Claimant's Fund or Purpose does not leak; a Purpose of another Fund is validation. An ended Purpose is no
 * longer anyone's default (the prompt), but an Expense may still be put in it by name.
 */
function linkOf(links: Links, base: { fundId: string; purposeId: string | null }, command: LinkFields) {
  const named = command.purposeId == null ? undefined : own(links.purposes, command.purposeId);
  if (command.purposeId != null && !named) return reject("not_found");
  if (command.fundId !== undefined && !own(links.funds, command.fundId)) return reject("not_found");
  const fundId = command.fundId ?? named?.fundId ?? base.fundId;
  const purposeId = command.purposeId !== undefined ? command.purposeId : fundId === base.fundId ? base.purposeId : null;
  if (named && named.fundId !== fundId) return rejectField("purposeId");
  return { ok: true as const, fundId, purposeId };
}
/**
 * The one rule for an Expense's Payment method, on every path that sets it: one not the Claimant's own is not_found (no
 * leak); an archived one is no longer offered (validation), though an Expense that has it keeps it.
 */
function methodOf(links: Links, current: string | null, named: string | null | undefined) {
  if (named === undefined || named === null || named === current) return { ok: true as const, paymentMethodId: named === undefined ? current : named };
  const method = typeof named === "string" ? own(links.paymentMethods, named) : undefined;
  if (!method) return reject("not_found");
  if (method.archived) return rejectField("paymentMethodId");
  return { ok: true as const, paymentMethodId: named };
}
const isText = (v: unknown) => v === undefined || v === null || typeof v === "string";
const isRemark = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
/** Has the "what for" a Bill needs before it goes on a Claim (claims "Claim eligibility of Bills"): not blank. */
export const described = (whatFor: string | null | undefined) => !!whatFor?.trim();
/**
 * The one rule for whether an Expense's Bill still fits a draft Claim of this Fund (claims "Claim eligibility of Bills",
 * "Expense moved while its Bill is on a draft"): null when it does, else what it lacks, a What for named first.
 */
export const draftMisfit = (expense: { readonly fundId: string; readonly whatFor: string | null }, fundId: string) =>
  !described(expense.whatFor) ? ("whatFor" as const) : expense.fundId !== fundId ? ("fund" as const) : null;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (s: unknown) => {
  if (typeof s !== "string" || !ISO_DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};
/** The business date ("YYYY-MM-DD") it is at `now` in an IANA zone. */
export const todayIn = (timeZone: string, now: Date): string => clockIn(timeZone, now).day;
/** The date ("YYYY-MM-DD") and clock time ("HH:MM", 24-hour) at `now` in an IANA zone; a zone the runtime does not know is the default, not a throw. */
export function clockIn(timeZone: string, now: Date): { readonly day: string; readonly time: string } {
  const parts = (zone: string) =>
    new Intl.DateTimeFormat("en", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  let formatted;
  try {
    formatted = parts(timeZone);
  } catch {
    formatted = parts(DEFAULT_TIME_ZONE);
  }
  const at = Object.fromEntries(formatted.map((p) => [p.type, p.value]));
  return { day: `${at.year}-${at.month}-${at.day}`, time: `${at.hour}:${at.minute}` };
}
/**
 * A Payment's paid-on date: a real date, not after today in the Claimant's zone (expense-tracking "Expense ownership and
 * fields", S3). Null when it is; else the refusal, a date after today saying "future" apart from a malformed one.
 */
const paidOnRefusal = (field: string, s: unknown, links: Links | undefined, now: Date): Rejected | null =>
  !isDate(s) ? rejectField(field) : (s as string) > todayIn(links?.timeZone ?? DEFAULT_TIME_ZONE, now) ? rejectField(field, "future") : null;
export const isPayment = (m: Money | undefined) =>
  m?.currency === "INR" && Number.isSafeInteger(m.paise) && m.paise > 0;
/** A Payment made of these parts, or null where its total would pass the safe range: refused as too large an amount. */
const paidTotal = (amounts: readonly Money[]) => (Number.isSafeInteger(amounts.reduce((t, m) => t + m.paise, 0)) ? sum(amounts) : null);

/** The informal bill's automatic remark (expense-tracking "Bill kinds and remarks"). */
export const INFORMAL_REMARK = "Informal/raw bill attached";

/**
 * LogDocument (document-intake, bill-matching): Matching's proposal over the Actor's open Expenses, carried out in one
 * decision, so a Check is raised with its attach and nothing can claim the Bill in between (3.8). A date that is not a
 * real one up to today in the Claimant's zone is no date.
 */
function logDocument(slice: Slice, command: LogDocument, actor: Actor, now: Date): Decision {
  if (actor.via !== "intake") return reject("forbidden");
  if (slice.linked) return ok([]); // a repeated webhook: taken already
  if (!Number.isSafeInteger(command.paperlessId) || command.paperlessId <= 0) return rejectField("paperlessId");
  if (command.checksum !== undefined && !/^[0-9a-f]{64}$/i.test(command.checksum)) return rejectField("checksum");
  const dated = (d: string | null) => (d !== null && !paidOnRefusal("date", d, slice.links, now) ? d : null);
  const read = command.read;
  const { paperlessId } = command;
  const [newId, billId] = slice.newIds as [string, string];
  const named = slice.namedExpense ? slice.expenses[slice.namedExpense] : undefined;
  const logged = (fields: Parameters<typeof paymentLogged>[3]): Event => paymentLogged(slice, [newId, billId], actor.claimantId, fields)[0]!;

  if (read.type === "payment") {
    if (read.amount !== null && !isPayment(read.amount)) return rejectField("amount");
    const paidOn = dated(read.paidOn);
    const upiRef = read.upiRef?.trim() || null;
    const proof = (expenseId: string, changes: Extract<Event, { type: "PaymentProofAttached" }>["changes"], partId?: string): Event => ({
      type: "PaymentProofAttached",
      expenseId,
      paperlessId,
      upiRef,
      couldntRead: command.couldntRead ?? null,
      changes,
      ...(partId && { partId }),
    });
    // The Expense its Expense ID names takes it as is (document-intake "Uploads with a known Expense ID").
    const proposal = named ? { type: "attachProof" as const, expenseId: named.id } : propose({ ...read, paidOn, payeeStandsFor: standsFor(slice.aliases, read.payee) }, slice.candidates ?? []);
    if (proposal.type === "attachProof") {
      const expense = slice.expenses[proposal.expenseId]!;
      const candidate = slice.candidates?.find((c) => c.id === expense.id);
      // A named upload of an added part waiting for its screenshot goes to that part (goFor), filling nothing.
      // Unnamed, matched by the reference of a payment that became one of its parts: that part's (joinedPart); else the
      // one part waiting for it that Matching found (D4).
      const partId = named ? goFor(expense, read.amount) : (expense.parts?.find((p) => p.id === slice.joinedPart)?.id ?? proposal.partId);
      // An open Expense's blanks are filled; a settled or closed one is only given its proof (the same reference again).
      const fills = !partId && deriveExpense(expense).status === "open";
      // An invoice-only Expense's paid-on is the bill's date until its payment says when it was paid (W4.4).
      const changes = fills
        ? {
            ...(paidOn && (candidate?.invoiceOnly || expense.paidOn === null) ? changed("paidOn", expense.paidOn, paidOn) : {}),
            ...(expense.paymentMethodId === null && command.paymentMethodId ? changed("paymentMethodId", null, command.paymentMethodId) : {}),
            ...(expense.payee === null && read.payee ? changed("payee", null, read.payee) : {}),
            ...(upiRef && !candidate?.upiRefs.length ? changed("upiRef", null, upiRef) : {}),
          }
        : {};
      return ok([proof(expense.id, changes, partId)]);
    }
    // A new Expense: logged at once with whatever was read (W1.4), a merge only offered (AnswerMerge acts on it).
    // The payee's kind as the Claimant answered it before wins over Intake's guess (SPEC-people §1); a Payback's payee is
    // its Orderer, a Person since that answer.
    const remembered = read.payee ? own(slice.people?.kinds ?? {}, payeeKey(read.payee)) : undefined;
    const payee = remembered === "payback" && read.payee ? personFor(slice, read.payee, slice.newIds[2]!, newId, actor.claimantId) : null;
    return ok([
      ...(payee?.added ?? []),
      ...paymentLogged(slice, [newId, billId], actor.claimantId, {
        kind: remembered && remembered !== "payback" ? remembered : (command.kind ?? "shop"),
        ...(remembered === "payback" && { payback: true }),
        ...(payee && { ordererId: payee.id }),
        ...(command.payeeIsPerson === true && { payeeIsPerson: true as const }),
        amount: read.amount,
        paidOn,
        payee: read.payee,
        vendor: null,
        orderRef: null,
        paymentMethodId: command.paymentMethodId ?? null,
        upiRef,
        ...(proposal.type === "samePaymentSuggestion" && { samePaymentAs: proposal.expenseId }),
        ...(proposal.type === "mergeSuggestion" && { mergeWith: proposal.expenseIds }),
      }),
      proof(newId, {}),
    ]);
  }

  if (read.type === "order") return orderConfirmation(slice, command, read);
  if (read.total !== null && !isPayment(read.total)) return rejectField("total");
  // duplicate-guard "Same file": a file already on another of the Claimant's live Bills is not attached again
  // (document-intake "Same file twice"), and the refusal names that Bill.
  if (slice.sameFile) return { ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [slice.sameFile] };
  const billDate = dated(read.billDate);
  const { kind, billNo, vendor, gstin } = documentBill(command);
  const remarks = kind === "informal" ? INFORMAL_REMARK : null;
  const orderRef = read.orderRef?.trim() || null;
  // The Bill's seller and GSTIN as read, in this one transaction with it (never a second command a crash could lose).
  const doc = { kind, billNo, billDate, paperlessId, remarks, ...(vendor && { vendor }), ...(gstin && { gstin }) };
  // W4.5: once linked, the document leaves paperless's Inbox and shows ready (the write-back Reaction, set semantics).
  // A bill goes on the Expense its Expense ID names only while that Expense is open (one of Matching's candidates): a
  // settled or closed one is never reopened, nor given a second Bill to claim; the bill is then matched or logged anew.
  const namedOpen = named && slice.candidates?.some((c) => c.id === named.id) ? named : undefined;
  const loggedBill = (amount: Money | null, paidOn: string | null) =>
    logged({ kind: read.platform ? "online" : (command.kind ?? "shop"), amount, paidOn, payee: null, vendor, orderRef, paymentMethodId: null, upiRef: null });
  // "Add a bill" on an entry without a bill (AddBillToEntry): never on a submitted Claim, where the bill is matched or
  // logged as any other.
  const entry = namedOpen && entryBill(namedOpen);
  if (entry && !locked(entry)) {
    // A number or seller given to a Bill on a Claim passes the guard, as a Reading's does (entryAttached). Another
    // Claimant's copy, held or claimed, never refuses the upload (owner Q10, 13 Dec 2026): the document is taken and the
    // line comes off its draft, held by two (sameFile), the Payback prompt's to settle. The Claimant's own copy still refuses.
    // "It's a different bill: add it" (owner P5a): an admin's say-so lifted the Claimant's own Ledger lines it was said for
    // (slice.lifted, the shell's guard read); every other block stands. Never the same file (refused above).
    const duplicate = entry.claim ? duplicateOf(slice, entry.id) : undefined;
    const another = duplicate && ("heldBy" in duplicate || "claimedBy" in duplicate);
    // The say-so is offered for a Ledger match alone (P5a); with another block too it could never finish, so the refusal
    // names that block (the first after the Ledger's), with no say-so. A bill reimbursed in Dues is both.
    if (duplicate && !another) {
      const rest = duplicate.blocker === "ledger" ? duplicateOf(slice, entry.id, "ledger") : undefined;
      return rest ?? (duplicate.blocker === "ledger" && slice.refusedFor ? { ...duplicate, differentFor: slice.refusedFor } : duplicate);
    }
    const attached = ontoEntry(namedOpen, entry, read.total, doc);
    const off: Event[] = another ? [{ type: "BillRemovedFromClaim", billId: entry.id, expenseId: namedOpen.id, sameFile: true }] : [];
    const addedAsDifferent: Event[] = entry.claim && slice.lifted && slice.differentBy ? [{ type: "DifferentBillAdded", billId: entry.id, expenseId: namedOpen.id, paperlessId, by: slice.differentBy, for: slice.lifted }] : [];
    // Off its draft before it takes the number, so it never sits on a Claim with another Claimant's copy of one number as a
    // whole bill (bills_on_claim_number; only copies each claiming a share below the bill may, owner N18).
    return ok([...off, attached, ...addedAsDifferent], attached.amount && !attached.differs && billDate ? [readyJob(entry.id, paperlessId)] : []);
  }
  if (!read.total || !billDate) {
    // A total or date the reader could not give (W4: any document is logged): a Bill of this document, stopped for review
    // (its blank shows "Couldn't read"; a blank date keeps it from Fulfilled), on the Expense its Expense ID names or a new
    // one. No match is tried on half a bill, and it stays in paperless's Inbox until it is ready.
    const bill = { type: "BillAdded" as const, billId, amount: read.total, fulfilledOn: billDate, description: null, fromBillId: null, ...doc };
    if (namedOpen) return ok([{ ...bill, expenseId: namedOpen.id }]);
    return ok([loggedBill(read.total, billDate), { ...bill, expenseId: newId }]);
  }
  const total = read.total;
  const proposal = propose({ ...read, total, billDate, expenseId: namedOpen?.id ?? null }, slice.candidates ?? []);
  if (proposal.type === "attach" || proposal.type === "attachWithCheck") {
    const expense = slice.expenses[proposal.expenseId]!;
    const candidate = slice.candidates!.find((c) => c.id === expense.id)!;
    const attached = attachDocument(expense, total, { ...doc, billDate }, billId);
    const attachedId = attached[attached.length - 1]!.billId;
    const savesRef = orderRef && !candidate.orderRef ? orderRef : null;
    // An automatic attach is said once and can be undone (bill-matching "Dues says what an auto-attach did"): never one
    // its Expense ID named, nor one under a Check (its own item asks). A lone fit raises no Check (below), so it is said
    // like any other, a later bill joining its Order by its order number included (owner P7, 22 Dec 2026).
    const unmatched = { kind: read.platform ? ("online" as const) : (command.kind ?? "shop"), orderRef };
    const checked = proposal.type === "attachWithCheck" && proposal.others.length > 0;
    const auto = !checked && !namedOpen ? autoAttached(expense, attached, savesRef, unmatched) : null;
    return ok([
      ...attached,
      // A Check names another Expense the bill could be; a lone fit (its order number, nothing left to cover) raises none.
      ...(checked ? [{ type: "CheckRaised" as const, billId: attachedId, expenseId: expense.id, couldAlsoBe: [...proposal.others] }] : []),
      // The first invoice's order number is saved, so later invoices match on it exactly (bill-matching, marketplaces).
      ...(savesRef ? [{ type: "OrderRefSaved" as const, expenseId: expense.id, orderRef: savesRef }] : []),
      ...(auto ? [{ type: "AutoAttached" as const, billId: attachedId, expenseId: expense.id, paperlessId, attach: auto }] : []),
    ], [readyJob(attachedId, paperlessId)]);
  }
  // No match: an invoice-only Expense, Payment method "not recorded", its Bill Fulfilled and claimable at once (W4).
  return ok([
    loggedBill(total, billDate),
    { type: "BillAdded", billId, expenseId: newId, amount: total, fulfilledOn: billDate, description: null, fromBillId: null, ...doc },
  ], [readyJob(billId, paperlessId)]);
}

/**
 * An order confirmation (SPEC-people §4; tasks 3.8b): Payment proof of the one open payment it matches (proposeForOrder),
 * filling the order number only where none is set; a kind Intake guessed (no answer remembered for the payee) becomes Online
 * order, as the Kind chip would make it (asKind). Never a Bill. No match, or two that fit, is refused, so nothing is logged:
 * whether no match should log a new online payment is the owner's open Q4.
 */
function orderConfirmation(slice: Slice, command: LogDocument, read: OrderFacts): Decision {
  if (read.amount !== null && !isPayment(read.amount)) return rejectField("amount");
  // The same file under another Paperless number (Q2, 29 Dec) is not added again; the refusal names the payment holding it.
  if (slice.orderOn) return { ok: false, reason: "blocked_duplicate", field: `order ${slice.orderOn}` };
  const orderRef = read.orderRef?.trim() || null;
  const fits = proposeForOrder({ ...read, orderRef }, slice.candidates ?? []);
  // Two or more that fit: not a guess, an open choice a Check would ask, so refused as one (blocked_check: order).
  if (fits.length > 1) return { ok: false, reason: "blocked_check", field: "order" };
  const expense = fits[0] ? slice.expenses[fits[0]] : undefined;
  if (!expense) return { ok: false, reason: "not_found", field: "order" };
  const proof: Event = { type: "PaymentProofAttached", expenseId: expense.id, paperlessId: command.paperlessId, upiRef: null, couldntRead: command.couldntRead ?? null, changes: {}, order: true };
  const saved: Event[] = orderRef && !expense.orderRef ? [{ type: "OrderRefSaved", expenseId: expense.id, orderRef }] : [];
  const guessed = expense.source === "document" && expense.kind !== "online" && !(expense.payee && own(slice.people?.kinds ?? {}, payeeKey(expense.payee)));
  const online = guessed ? asKind(slice, expense, "online", slice.newIds[0]!) : undefined;
  const kind: Event[] = online && "changes" in online ? [{ type: "ExpenseCorrected", expenseId: expense.id, changes: online.changes }, ...online.bills] : [];
  return ok([proof, ...saved, ...kind]);
}

/** A bill document's kind, number and seller as its Bill takes them (LogDocument); a vendor null shows "Unknown", review asks for it. */
function documentBill(command: LogDocument) {
  const kind = command.billKind ?? "invoice";
  return {
    kind,
    billNo: kind === "invoice" ? command.billNo?.trim() || null : null,
    vendor: command.read.type === "bill" ? command.read.vendor?.trim() || null : null,
    gstin: typeof command.gstin === "string" ? command.gstin.trim() || null : null,
  };
}

/**
 * The entry on a Draft Claim as "Add a bill" would leave it (ontoEntry: its number and seller from the document, its
 * amount kept), for the duplicate guard's preview; undefined when the Expense has no such entry.
 */
export function entryAttached(expense: ExpenseState | undefined, command: LogDocument): BillState | undefined {
  const entry = expense && entryBill(expense);
  if (entry?.claim !== "draft") return undefined;
  const { kind, billNo, vendor, gstin } = documentBill(command);
  return { ...entry, kind, billNo, paperlessId: command.paperlessId, checksum: command.checksum?.toLowerCase() ?? null, ...(vendor && { vendor }), ...(gstin && { gstin }) };
}

/**
 * What attachDocument's events did to the Expense, for its Undo: onto the waiting Bill (its values before), a split, or a new
 * Bill; and what it moved off or used up of the Bills still waiting (movesOf).
 */
function autoAttached(expense: ExpenseState, attached: readonly Event[], orderRef: string | null, unmatched: AutoAttach["unmatched"]): AutoAttach {
  const landed = attached.at(-1);
  const saved = { expenseId: expense.id, notice: true, unmatched, ...movesOf(expense, attached), ...(orderRef && { orderRef }) };
  if (landed?.type === "BillDocumentAttached") return { ...saved, as: "onto", before: attachedFields(expense.bills.find((b) => b.id === landed.billId)!) };
  // A split: the one Bill it reduced gave exactly this invoice's amount.
  const split = saved.moved.length === 1 && landed?.type === "BillAdded" && -saved.moved[0]!.paise === landed.amount?.paise;
  return { ...saved, as: split ? "split" : "added" };
}
/** What an attach and its Readings moved and used up on the Bills still waiting, kept so Undo restores it exactly. */
type AttachMoves = Pick<AutoAttach, "moved" | "usedUp" | "reopened">;
/**
 * `before` (default nothing) and each amount these events moved onto (+) or off (−) a Bill of the Expense, and after them:
 * the Bills this attach used up (`before.usedUp`, plus each they cancelled, less each they reopened), and those they
 * reopened that something else had used up (`before.reopened`, plus each such reopen, less each cancelled again). Such a
 * reopen is marked in moved (a move of nothing); used up again, the moves since that mark go, as that something else left
 * it, and the attach's own earlier moves stay, so Undo gives back no less than it took. Amount changes are in moved, so
 * Undo stays exact.
 */
function movesOf(expense: ExpenseState, events: readonly Event[], before: Partial<AttachMoves> = {}) {
  let moved = [...(before.moved ?? [])];
  let usedUp = before.usedUp ?? [];
  let reopened = before.reopened ?? [];
  const amounts = new Map(expense.bills.map((b) => [b.id, b.amount?.paise ?? 0]));
  for (const e of events) {
    if (e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") {
      moved.push({ billId: e.billId, paise: e.amount.paise - amounts.get(e.billId)! });
      amounts.set(e.billId, e.amount.paise);
    }
    if (e.type === "BillCancelled") {
      if (reopened.includes(e.billId)) {
        reopened = reopened.filter((id) => id !== e.billId);
        const mark = moved.findLastIndex((m) => m.billId === e.billId && m.paise === 0);
        moved = moved.filter((m, i) => m.billId !== e.billId || (mark >= 0 && i < mark));
      } else usedUp = [...usedUp, e.billId];
    }
    if (e.type === "ExpectedBillReopened") {
      if (usedUp.includes(e.billId)) usedUp = usedUp.filter((id) => id !== e.billId);
      else {
        reopened = [...reopened, e.billId];
        moved.push({ billId: e.billId, paise: 0 });
      }
    }
  }
  return { moved, ...(usedUp.length && { usedUp }), ...(reopened.length && { reopened }) };
}

/**
 * "Add a bill" on an entry without a bill (AddBillToEntry, expense-tracking "Entry without a bill"): the document goes onto
 * its No bill, which becomes a normal Bill in review (its values read, none confirmed), keeping the entry's remarks and
 * date. A total that couldn't be read leaves the amount blank, stopped for review ("Couldn't read"). On a Draft Claim the
 * money is what the Claimant put on it, so a document never changes it unseen (as ReviseExtraction's on_draft): the
 * entry's amount stays, marked "differs from the document" for review when the total reads otherwise or not at all.
 */
function ontoEntry(expense: ExpenseState, entry: BillState, total: Money | null, doc: AttachDoc) {
  const kept = entry.claim === "draft" ? entry.amount : total;
  const differs = entry.claim === "draft" && total?.paise !== entry.amount!.paise;
  return {
    type: "BillDocumentAttached" as const,
    billId: entry.id,
    expenseId: expense.id,
    ...doc,
    amount: kept,
    remarks: entry.remarks,
    fulfilledOn: entry.fulfilledOn!,
    ...(differs && { differs: true as const }),
  };
}
type AttachDoc = { kind: BillKind; billNo: string | null; billDate: string | null; paperlessId: number; remarks: string | null; vendor?: string; gstin?: string };
/** The entry without a bill on `target` a document arriving by a Move goes onto (ontoEntry), as "Add a bill" would: not on a sent Claim. */
const entryTaking = (target: ExpenseState) => {
  const entry = entryBill(target);
  return entry && !locked(entry) ? entry : undefined;
};
/** An entry's own No bill: not an Order's leftover, nor a shortfall's (A3b). */
const ownNoBill = (b: BillState) => b.kind === "no_bill" && b.fromBillId === null && !b.fromRefundId;
/** A line Claimed without a bill that is other money than the Expense it is on: an Order's leftover, or another Expense's own line (home). */
const movedLine = (b: BillState) => isLeftover(b) || (ownNoBill(b) && !!b.home);
/**
 * A cash entry's own No bill that lines Claimed without a bill moved onto it lower (owner N13 (b); from another cash entry
 * too, P6): its one own No bill at home, live or used up by them, beside nothing but moved lines. Undefined for any other Expense.
 */
function ownLineOf(expense: ExpenseState): BillState | undefined {
  const own = expense.bills.filter((b) => ownNoBill(b) && !b.home);
  const others = expense.bills.filter((b) => !b.cancelled && !own.includes(b));
  return own.length === 1 && own[0]!.amount && others.every(movedLine) ? own[0] : undefined;
}
/**
 * The one rule for an entry's own No bill (owner N13 (b), P6; fix rounds 3 and 4): its home's Payment, less the lines moved
 * onto it while it is at home (`movedIn`), never below ₹0.00, and never above the amount the person gave it. So it never
 * claims past its Payment, never the same money twice, and never drifts across Moves and corrections.
 */
const ownLinePaise = (line: BillState, payment: number, movedIn: number) => Math.min(line.personAmount?.paise ?? Infinity, Math.max(0, payment - movedIn));
/**
 * What `line`, an own No bill on `host` in `slice`, is due by ownLinePaise; undefined where the rule does not reach it: a line
 * on a sent Claim (it stays as sent, the rest a Mismatch), one the person cancelled, one on or from a closed or deleted
 * Expense, or one beside other money than lines moved in (ownLineOf; away, its home holds nothing else either).
 */
function ownLineDue(slice: Slice, host: ExpenseState, line: BillState): number | undefined {
  const home = line.home ? slice.expenses[line.home] : host;
  if (!home?.amount || locked(line) || (line.cancelled && !line.usedUp)) return undefined;
  if ([home, host].some((e) => e.closedReason || e.deleted)) return undefined;
  if (line.home ? !home.bills.every((b) => b.cancelled || movedLine(b)) : ownLineOf(host)?.id !== line.id) return undefined;
  const movedIn = line.home ? 0 : host.bills.reduce((t, b) => t + (b.id !== line.id && !b.cancelled ? (b.amount?.paise ?? 0) : 0), 0);
  return ownLinePaise(line, home.amount.paise, movedIn);
}
/**
 * Every own No bill on or from an Expense the command changed (`prior` before it, `after` once its events apply), derived
 * afresh by ownLineDue and listed: after any command that changes a Payment, a line's amount or where a line sits, in one
 * place (fix round 4). Lines away first, as the own line beside them at their host reads their amounts. At home, only one
 * the rule reaches: lines moved onto it now or before, back from away, or a Payment corrected under an amount the person
 * gave it; any other entry's No bill keeps its amount, or follows its Payment, as it always has (CorrectBill, CorrectExpense).
 */
function ownLinesDerived(prior: Slice, after: Slice): Event[] {
  const events: Event[] = [];
  let now = after;
  const changed = (id: string) => prior.expenses[id] !== now.expenses[id];
  const priorLines = new Map(Object.values(prior.expenses).flatMap((e) => e.bills.map((b) => [b.id, b] as const)));
  const movedOnto = (e: ExpenseState | undefined, line: BillState) => !!e?.bills.some((b) => b.id !== line.id && !b.cancelled && movedLine(b));
  const repaid = (id: string) => prior.expenses[id]?.amount?.paise !== now.expenses[id]?.amount?.paise;
  const reached = (host: ExpenseState, line: BillState) =>
    !!line.home || movedOnto(host, line) || movedOnto(prior.expenses[host.id], line) || !!priorLines.get(line.id)?.home || (!!line.personAmount && repaid(host.id));
  for (const away of [true, false]) {
    const more = Object.values(now.expenses).flatMap((host) =>
      host.bills.flatMap((line) => {
        if (!ownNoBill(line) || !!line.home !== away || !(changed(host.id) || changed(line.home ?? host.id)) || !reached(host, line)) return [];
        const due = ownLineDue(now, host, line);
        return due === undefined ? [] : ownLineTo(host, line, due);
      }),
    );
    events.push(...more);
    now = more.reduce(apply, now);
  }
  return events;
}
/**
 * Every Order's line Claimed without a bill off every sent Claim that a cover lowered or used up (takeOff) comes back, up to
 * its own amount, as far as its Payment is left uncovered: a share lowered, a bill moved away, the Payment corrected up, a
 * Claim recalled. Derived from the facts after the command, on each Expense of the actor's that it changed, so the order of
 * commands never changes the money; another person's line never moves by someone else's command, only by their own next
 * one, listed to them. Its own amount is the amount a person gave it (personAmount: typed, or what an Order's own line was
 * made at), else the expected Bill it was claimed for (fromBillId). Latest line first, as takeOff lowers it. One used up and
 * back goes onto the Draft Claim its Order's other Bills are on, as it was before. Each change is listed. Sent lines never change.
 */
function claimedWithoutBillBack(prior: Slice, after: Slice, actor: Actor): Event[] {
  const events = Object.values(after.expenses).flatMap((e) => {
    if (prior.expenses[e.id] === e || e.claimantId !== actor.claimantId || e.closedReason || e.deleted || e.draft || e.bills.some((b) => !b.cancelled && !b.fulfilledOn)) return [];
    let open = openAmount(e)?.paise ?? 0;
    const lines = e.bills.filter((b) => isLeftover(b) && !!b.amount && !locked(b) && (!b.cancelled || (b.usedUp && !b.claim)) && !refundedOf(e, b.id).paise);
    return lines.reverse().flatMap((line) => {
      const source = e.bills.find((b) => b.id === line.fromBillId && b.id !== line.id);
      const now = line.cancelled ? 0 : line.amount!.paise;
      const up = Math.min(open, (line.personAmount?.paise ?? source?.amount?.paise ?? 0) - now);
      if (up <= 0) return [];
      open -= up;
      return ownLineTo(e, line, now + up);
    });
  });
  // Used up before the command and live after it (here or by the command's own reopenUsedUp), on no Claim.
  const back = events.reduce(apply, after);
  const redrafted = Object.values(back.expenses).flatMap((e) =>
    e.bills.flatMap((b): Event[] => {
      const was = prior.expenses[e.id]?.bills.find((x) => x.id === b.id);
      const claimId = e.bills.find((x) => x.claim === "draft")?.claimId;
      return isLeftover(b) && !b.cancelled && !b.claim && was?.cancelled && was.usedUp && claimId ? [{ type: "BillAddedToClaim", billId: b.id, expenseId: e.id, claimId }] : [];
    }),
  );
  return [...events, ...redrafted];
}
/** A decision with every own No bill (ownLinesDerived) and every lowered Order's line (claimedWithoutBillBack) it touches derived again. */
function settled(slice: Slice, decision: Decision, actor: Actor): Decision {
  if (!decision.ok) return decision;
  const events = [...decision.events, ...ownLinesDerived(slice, decision.events.reduce(apply, slice))];
  return ok([...events, ...claimedWithoutBillBack(slice, events.reduce(apply, slice), actor)], [...decision.jobs]);
}
/** An own No bill at `paise`, listed: used up at ₹0.00, else reopened if it was used up, then raised or lowered to it. */
function ownLineTo(expense: ExpenseState, own: BillState, paise: number): Event[] {
  if (paise === 0) return own.cancelled ? [] : cancelBill(expense.id, own, "used_up");
  const at = { billId: own.id, expenseId: expense.id };
  return [
    ...(own.cancelled ? [{ type: "ExpectedBillReopened" as const, ...at }] : []),
    // A used-up one claimed ₹0.00, so it only goes up, whatever amount it kept.
    ...(paise === own.amount!.paise ? [] : [{ type: !own.cancelled && paise < own.amount!.paise ? ("ExpectedBillReduced" as const) : ("ExpectedBillIncreased" as const), ...at, amount: { ...own.amount!, paise } }]),
  ];
}
/**
 * A cash entry's own No bill moved off it (owner P6) is first what it is due away (ownLinePaise): its whole Payment, as lines
 * moved onto it stay, each claiming its own money, so a line never claims more or less than its own Payment. Its amount is
 * read before it lands (an Order it lands on is covered by as much).
 */
function ownLineAway(expense: ExpenseState, bill: BillState) {
  if (ownLineOf(expense)?.id !== bill.id || !expense.amount || locked(bill) || expense.closedReason || expense.deleted) return [];
  return ownLineTo(expense, bill, ownLinePaise(bill, expense.amount.paise, 0));
}
/**
 * What a Move leaves behind when it takes an Expense's last Bill (owner N8): an Expense Intake made from that very bill (its
 * Payment read off it: from a document, no payment proof, the bill's amount) goes with it, so its Payment is never claimed
 * again without a bill; a Payment the person recorded stays, listed with no bill left on it. Nothing is refused.
 */
function leftBehind(expense: ExpenseState, bill: BillState, out: readonly Event[], toExpenseId: string): Event[] {
  // An own line the moved lines used up comes back once they go (ownLinesDerived), so the Payment still has its line.
  const rest = expense.bills.some((b) => b.id !== bill.id && (!b.cancelled || (b.usedUp && ownNoBill(b) && !b.home)));
  if (rest || out.length || !expense.amount || expense.refunds.length || expense.writtenOff.paise || expense.payback || expense.paidBackBy) return [];
  const madeFromBill = expense.source === "document" && !expense.proofs?.some(paysFor) && expense.amount.paise === bill.amount!.paise;
  // Its order confirmations go with the bill (owner Q1); a payment proof never does (it would have kept the Expense).
  const orders = (expense.proofs ?? []).filter((p) => !paysFor(p)).map((p): Event => ({ type: "OrderConfirmationMoved", paperlessId: p.paperlessId, fromExpenseId: expense.id, toExpenseId }));
  return madeFromBill
    ? [...orders, { type: "ExpenseDeleted", expenseId: expense.id, billMovedTo: toExpenseId, byMoveOf: bill.id }]
    : [{ type: "PaymentLeftWithoutBill", expenseId: expense.id, amount: expense.amount }];
}
/**
 * A moved bill is checked again (owner Q6, 29 Dec 2026): a confirmed Bill with a document that a Claimant moves onto
 * another payment (MoveBill, and so a close's Move, a Check's and a merge's; DetachBill) goes through review again: every
 * field it had confirmed (any, not only all five) unconfirmed on the Bill its document lands on (billId, expenseId), with
 * their values and file as seen (BillSeen), and off its draft Claim, joining none until confirmed. One with no field
 * confirmed, or no document, moves as it is. MoveAttach never takes a confirmed field (attachRefusal).
 */
const movedRecheck = (bill: BillState, billId: string, expenseId: string): Event[] =>
  bill.paperlessId !== null && bill.confirmed?.length ? [{ type: "FieldsUnconfirmed", billId, expenseId, fields: [...bill.confirmed], was: seenOf(bill, bill.confirmed) }] : [];
/** A Bill's document with the values the Bill holds now, to land elsewhere (MoveAttach, MoveBill into an entry). */
const docOf = (bill: BillState): AttachDoc => ({ kind: bill.kind!, billNo: bill.billNo, billDate: bill.billDate, paperlessId: bill.paperlessId!, remarks: bill.remarks, ...(bill.vendor && { vendor: bill.vendor }), ...(bill.gstin && { gstin: bill.gstin }) });
const attachedFields = (b: BillState): AttachedFields => ({
  kind: b.kind,
  amount: b.amount,
  billNo: b.billNo,
  billDate: b.billDate,
  fulfilledOn: b.fulfilledOn,
  remarks: b.remarks,
  vendor: b.vendor ?? null,
  gstin: b.gstin ?? null,
});

/**
 * Why UndoAttach or MoveAttach would be refused now, on this Bill of this Expense, or null; the Notice asks the same, so
 * it never offers an Undo the command would refuse. Refused once anything later depends on the attach, as UndoKeepWhich:
 * the Bill on a submitted or reimbursed Claim (locked: recall it first); moved off that Expense, cancelled or returned,
 * with money back, under a Check, a field confirmed or edited; in a Payback offer or link, or a colleague's copy or a
 * duplicate's merged into it (heldRefusal): theirs would lose it; a split's expected Bill no longer waiting (closed out,
 * cancelled, claimed). What else points at a Bill whose row goes follows its document (repointed). A Draft Claim refuses nothing: the Bill comes off it,
 * listed.
 */
export function attachRefusal(slice: Pick<Slice, "expenses" | "peers" | "pointedAt">, expense: ExpenseState, bill: BillState): Rejected | null {
  const attach = bill.autoAttach;
  if (!attach || attach.expenseId !== expense.id || bill.paperlessId === null || expense.draft || expense.closedReason) return reject("invalid_transition");
  if (locked(bill)) return reject("locked");
  if (bill.cancelled || bill.differs || bill.confirmed?.length || openCheck(bill) || stays(expense, bill)) return reject("invalid_transition");
  if (bill.paidBackInto || bill.mergedInto || bill.movedFrom || bill.leftOnClaim) return reject("invalid_transition");
  const held = heldRefusal(slice, bill);
  if (held) return held;
  if (!Array.isArray(attach.moved)) return reject("invalid_transition"); // a record from before its moves were kept
  if (!movedBack(expense, attach)) return { ...reject("invalid_transition"), detail: "expected_changed" };
  return null;
}

/**
 * Why this Bill's document may not leave it (MoveAttach, UndoAttach, a Move into an entry), or null. Only where pointing
 * elsewhere is impossible: "payback", in a colleague's Payback offer or link (their copy is paid back into it, and stays
 * on their closed Expense until the link is undone); "kept", a copy Same thing merged into it (it stays on the Expense
 * closed as a duplicate until that Undo). Anything else that points at it follows its document (repointed).
 */
function heldRefusal(slice: Pick<Slice, "expenses" | "peers" | "pointedAt">, bill: BillState): Rejected | null {
  const by = new Set(slice.pointedAt?.filter((p) => p.billId === bill.id).map((p) => p.by));
  if (paybackLinked(slice, bill) || by.has("paid_back")) return { ...reject("invalid_transition"), detail: "payback" };
  if (by.has("merged") || Object.values(slice.expenses).some((e) => e.bills.some((b) => b.mergedInto === bill.id))) return { ...reject("invalid_transition"), detail: "kept" };
  return null;
}
/** Whether something points at this Bill by one of these ways (Slice.pointedAt). */
const pointedBy = (slice: Pick<Slice, "pointedAt">, billId: string, ...by: PointedAt["by"][]) => !!slice.pointedAt?.some((p) => p.billId === billId && by.includes(p.by));
/** A Bill whose row goes while a Bill split off it or a parked document points at it: they point at `to`, its document's Bill now. */
const repointed = (slice: Pick<Slice, "pointedAt">, billId: string, to: string) => (pointedBy(slice, billId, "split", "parked") ? { repointTo: to } : {});

/**
 * What Undo moves back onto (or off) each waiting Bill the attach moved (AutoAttach.moved), exactly: an expected one, a
 * delivered one its split took from (owner Q5), or the Order's leftover No bill; each it used up is reopened first (usedUp).
 * Null when one can no longer take it: gone, closed out, given its document, claimed, or it would reach zero or less. Goods
 * arriving since does not refuse it: the Bill still waits for its invoice.
 */
function movedBack(expense: ExpenseState, attach: AttachMoves): Event[] | null {
  const usedUp = [...new Set(attach.usedUp)];
  const reopened = expense.bills.filter((b) => usedUp.includes(b.id) && b.cancelled && !b.closedAs);
  if (reopened.length !== usedUp.length) return null;
  const bills = expense.bills.map((b) => (usedUp.includes(b.id) ? { ...b, cancelled: false } : b));
  const events: Event[] = reopened.map((b) => ({ type: "ExpectedBillReopened", billId: b.id, expenseId: expense.id }));
  if (!bills.filter((b) => usedUp.includes(b.id)).every(takesExcess)) return null;
  for (const [billId, moves] of Map.groupBy(attach.moved, (m) => m.billId)) {
    const by = -moves.reduce((t, m) => t + m.paise, 0);
    if (by === 0) continue;
    const waiting = bills.find((b) => b.id === billId);
    if (!waiting || !takesExcess(waiting)) return null;
    const amount = sum([waiting.amount!, { paise: by, currency: waiting.amount!.currency }]);
    if (amount.paise <= 0) return null;
    events.push({ type: by < 0 ? "ExpectedBillReduced" : "ExpectedBillIncreased", billId, expenseId: expense.id, amount });
  }
  // One a Reading reopened that something else had used up is used up again, at the amount it had (moved, above).
  for (const billId of attach.reopened ?? []) {
    const b = bills.find((b) => b.id === billId && takesExcess(b));
    if (!b) return null;
    events.push(...cancelBill(expense.id, b, "used_up"));
  }
  return events;
}

/**
 * The events that take an automatic attach back on its Expense, the document leaving for `to` (its Expense and new Bill):
 * each expected Bill gets back exactly what the attach and its Readings moved (movedBack; attachRefusal has checked it
 * can), then the lines Claimed without a bill are cut back as far as the Bills then exceed the Payment (leftoverCuts).
 */
function attachUndone(slice: Slice, expense: ExpenseState, bill: BillState, to: { expenseId: string; billId: string }, over: Money | null): Event[] {
  const attach = bill.autoAttach!;
  const { back, left } = takenBack(slice, expense, bill, to, over);
  return [
    ...offDraft(expense.id, [bill]),
    ...back,
    ...leftoverCuts(left),
    ...(attach.orderRef && expense.orderRef === attach.orderRef ? [{ type: "OrderRefCleared" as const, expenseId: expense.id, orderRef: attach.orderRef }] : []),
  ];
}
/** The document leaving and each waiting Bill given back what was moved (attachUndone), and the Expense `left` after them. */
function takenBack(slice: Pick<Slice, "pointedAt">, expense: ExpenseState, bill: BillState, to: { expenseId: string; billId: string }, over: Money | null) {
  const attach = bill.autoAttach!;
  const at = { billId: bill.id, expenseId: expense.id };
  const back: Event[] = [
    { type: "DocumentUnlinked", ...at, paperlessId: bill.paperlessId!, toExpenseId: to.expenseId, over },
    attach.as === "onto"
      ? { type: "BillDocumentDetached", ...at, restored: attach.before, ...(pointedBy(slice, bill.id, "parked") && { parkedTo: to.billId }) }
      : { type: "BillWithdrawn", ...at, amount: bill.amount!, ...repointed(slice, bill.id, to.billId) },
    ...movedBack(expense, attach)!,
  ];
  return { back, left: back.reduce(apply, { newIds: [], expenses: { [expense.id]: expense } }).expenses[expense.id]! };
}
/**
 * A line Claimed without a bill is claimed only for what the Payment leaves uncovered, so what Undo gave back past that comes off it
 * again, latest first, as money given back reopens one no further (reopenUsedUp): never claimed twice when Bills since
 * cover the Payment. `left`: the Expense once the attach is taken back.
 */
const leftoverCuts = (left: ExpenseState) => takeOff(left, pastPayment(left, 0), { leftoversOnly: true });
/**
 * What Undo or Move of this automatic attach would cut off lines Claimed without a bill past what it gives back (leftoverCuts), each
 * by how much: so the Notice says it before either is chosen, as the result lists it after.
 */
export type Cut = { readonly billId: string; readonly amount: Money; readonly change: "used_up" | "less" };
export function undoCuts(expense: ExpenseState, bill: BillState): Cut[] {
  const { left } = takenBack({}, expense, bill, { expenseId: expense.id, billId: bill.id }, null);
  return leftoverCuts(left).flatMap((e): Cut[] => {
    const was = left.bills.find((b) => b.id === e.billId)!.amount!;
    if (e.type === "BillCancelled") return [{ billId: e.billId, amount: was, change: "used_up" }];
    return e.type === "ExpectedBillReduced" ? [{ billId: e.billId, amount: minus(was, e.amount), change: "less" }] : [];
  });
}

/** What a bill can still cover on an Expense, as Matching reads it: its Open amount and the Bills waiting for a document. */
export const coverable = (expense: ExpenseState) => sum([deriveExpense(expense).openAmount ?? zero, ...expense.bills.filter(awaitsDocument).map((b) => b.amount!)]);
/** Matching's amount rule for a bill (proposeForBill): exactly what the Expense can still cover, or less on an online Order. */
const fitsAmount = (expense: ExpenseState, total: Money) => coverable(expense).paise === total.paise || (expense.kind === "online" && coverable(expense).paise > total.paise);
/** How far an Expense's Bills exceed its Payment: negative while the Payment leaves some uncovered; null when unknown (blank). */
const excessOf = (expense: ExpenseState) => {
  const open = openAmount(expense);
  return open && minus(zero, open).paise;
};
/**
 * How far an Expense's Bills would exceed its Payment with `more` paise more covered. A blank amount leaves what is uncovered
 * unknown, so all of `more` counts: never taken as already covered (attachDocument, a grown Reading, CloseOrder).
 */
const pastPayment = (expense: ExpenseState, more: number) => {
  const excess = excessOf(expense);
  return excess === null ? more : excess + more;
};
/**
 * The Open amount nothing covers, in paise, once `freed` more is uncovered (an expected Bill closed out): zero when the
 * Bills cover the Payment. A blank amount leaves it unknown: all of `freed`, none of the rest.
 */
const openPart = (expense: ExpenseState, freed = 0) => Math.max(0, freed - pastPayment(expense, 0));
/** How much more than its Payment an Expense's Bills show, as KeepWhich reports it; null when they do not. */
const overOf = (expense: ExpenseState) => {
  const excess = excessOf(expense);
  return excess && excess > 0 ? { ...zero, paise: excess } : null;
};

/** The documents a linked Bill's write-back moves: out of paperless's Inbox, and ready (W4.5). */
const READY_TAGS = { addTags: ["reimb:ready"], removeTags: ["inbox"] };
/** That write-back for one document, now on this Bill. */
const readyJob = (billId: string, paperlessId: number): Job => ({ name: "paperless.setTags", data: { billId, paperlessId, ...READY_TAGS } });

/** A Bill still waiting for its document: live, off any Claim, with an amount and no kind yet (a shop's, or an Order's expected Bill). */
export const awaitsDocument = (b: BillState) => !b.cancelled && !b.claim && b.paperlessId === null && b.kind === null && !!b.amount;

/**
 * A bill's document onto its Expense: onto the Bill still waiting for one (a shop's Fulfilled Bill, whatever the amount,
 * or an Order's expected Bill of exactly this amount); splitting an Order's larger expected Bill (W2.2); else as a new
 * Fulfilled Bill. The attached Bill is the last event's. Several Bills waiting (owner Q5, 14 Dec 2026): onto the one of
 * exactly this amount, else splitting a larger delivered one before the expected Bill, else onto the largest delivered one
 * whatever the amount (the excess a Mismatch, owner Q6), so one purchase is never spread over two Expenses.
 */
function attachDocument(
  expense: ExpenseState,
  total: Money,
  doc: AttachDoc & { billDate: string },
  newBillId: string,
): Extract<Event, { type: "BillDocumentAttached" | "BillAdded" | "ExpectedBillReduced" | "BillCancelled" | "BillRemovedFromClaim" }>[] {
  const waiting = expense.bills.filter(awaitsDocument);
  const several = waiting.length > 1;
  const exact = waiting.find((b) => (b.fulfilledOn && !several) || b.amount!.paise === total.paise);
  const delivered = waiting.filter((b) => b.fulfilledOn);
  const largerDelivered = delivered.find((b) => b.amount!.paise > total.paise);
  const largerExpected = waiting.find((b) => !b.fulfilledOn && b.amount!.paise > total.paise);
  const split = exact ? undefined : (largerDelivered ?? largerExpected);
  // A delivered Bill it splits is its source, so a later Reading gives or takes there, auto-attached or not.
  const added = { type: "BillAdded" as const, billId: newBillId, expenseId: expense.id, amount: total, fulfilledOn: doc.billDate, description: null, fromBillId: split?.fulfilledOn ? split.id : null, ...doc };
  if (split) return [{ type: "ExpectedBillReduced", billId: split.id, expenseId: expense.id, amount: minus(split.amount!, total) }, added];
  // Larger than every waiting Bill: the largest delivered one takes it whatever the amount.
  const largest = delivered.reduce<BillState | undefined>((top, b) => (top && top.amount!.paise >= b.amount!.paise ? top : b), undefined);
  const onto = exact ?? largest;
  const landed = onto ? { type: "BillDocumentAttached" as const, billId: onto.id, expenseId: expense.id, amount: total, fulfilledOn: onto.fulfilledOn ?? doc.billDate, ...doc } : added;
  // However far the Bills then exceed the Payment, the invoice covers goods the Order still waits for (it is more than the
  // Bill it lands on and the Payment still uncovered): that much comes off the expected Bill, used up when it is all, so the
  // Order no longer waits for them; any further excess is a Mismatch, the higher value (owner Q6).
  return [...takeOff(expense, pastPayment(expense, total.paise - (onto?.amount!.paise ?? 0))), landed];
}

/**
 * `paise` more an invoice covers than its Bill held, off the Bills still waiting for it, in turn: `splitFrom` (the delivered
 * Bill it split off), the expected Bill, then each of the Order's leftover No bills, latest first (never `grown`, the Bill
 * that grew), while it is off every sent Claim (takesExcess). Each is reduced, or used up when it is all: cancelled with no
 * Refund, as a moved Bill uses one up (MoveBill, W4.3). What is left after them is a Mismatch, never refused (owner Q6, Q9). Nothing when `paise` is zero or less.
 */
function takeOff(expense: ExpenseState, paise: number, { splitFrom, grown, leftoversOnly }: { splitFrom?: BillState; grown?: string; leftoversOnly?: boolean } = {}) {
  const leftovers = expense.bills.filter((b) => b.id !== grown && isLeftover(b) && takesExcess(b) && !refundedOf(expense, b.id).paise).reverse();
  const order = leftoversOnly ? leftovers : [splitFrom, expense.bills.find(isExpected), ...leftovers];
  const events: Extract<Event, { type: "ExpectedBillReduced" | "BillCancelled" | "BillRemovedFromClaim" }>[] = [];
  // The lines stand for what Bills on a sent Claim were sent less (CoverSent, N17): never cut below that, or it is lost.
  const fixed = expense.bills.filter((b) => isLeftover(b) && !b.cancelled && !!b.amount && !leftovers.includes(b)).reduce((t, b) => t + b.amount!.paise, 0);
  let room = leftovers.reduce((t, b) => t + b.amount!.paise, 0) - Math.max(0, sentCovers(expense) - fixed);
  let left = paise;
  for (const b of new Set(order)) {
    if (!b || left <= 0) continue;
    const cut = isLeftover(b) ? Math.min(left, b.amount!.paise, room) : left;
    if (cut <= 0) continue;
    const at = { billId: b.id, expenseId: expense.id };
    if (b.amount!.paise > cut) events.push({ type: "ExpectedBillReduced", ...at, amount: { ...b.amount!, paise: b.amount!.paise - cut } });
    else events.push(...cancelBill(expense.id, b, "used_up"));
    left -= isLeftover(b) ? cut : b.amount!.paise;
    if (isLeftover(b)) room -= cut;
  }
  return events;
}
/**
 * Every Bill on a Draft Claim whose line moved because its paid-more part (S4), the part a line Claimed without a bill
 * claims of it (N17) or its share (N18) did, however the command did it, so the preview and the result list it: on the same
 * draft, or on its Claim just recalled (from what it was sent at). ponytail: only those moves are listed; a line moved by an
 * edit to the Bill itself, or a refund netted, has its own event.
 */
function draftLinesChanged(prior: Slice, after: Slice): Event[] {
  return Object.values(after.expenses).flatMap((e) =>
    e.bills.flatMap((b): Event[] => {
      const before = Object.values(prior.expenses).find((x) => x.bills.some((y) => y.id === b.id));
      const wasBill = before?.bills.find((x) => x.id === b.id);
      if (!wasBill || !before || b.claim !== "draft" || (wasBill.claim !== "draft" && wasBill.claim !== "submitted") || wasBill.claimId !== b.claimId) return [];
      const from = claimableOf(before, wasBill);
      const to = claimableOf(e, b);
      const shareMoved = (wasBill.share?.paise ?? null) !== (b.share?.paise ?? null);
      const moved = from.more.paise !== to.more.paise || from.covered.paise !== to.covered.paise || shareMoved;
      if (!moved || !from.amount || !to.amount || from.amount.paise === to.amount.paise) return [];
      return [{ type: "DraftLineChanged", billId: b.id, expenseId: e.id, claimId: b.claimId!, from: from.amount, to: to.amount }];
    }),
  );
}
/**
 * A pick holds only while the copy picked is live and as it was picked (owner, 15 Dec 2026): each copy passed over for one
 * the command ended (its Expense deleted or closed as a duplicate, the Bill cancelled, merged or gone) or whose total, bill
 * number or file it changed is held again, told by a Notice, and listed with the command. The usual rules then apply:
 * shares, a Payback link, or a new pick. A change to a copy picked on a sent Claim is refused instead: sent lines never change.
 */
function picksEnded(prior: Slice, after: Slice): Event[] | Rejected {
  const billIn = (slice: Slice, billId: string) => {
    const e = holderOf(slice, billId);
    const b = e?.bills.find((x) => x.id === billId);
    return e && b && !b.cancelled && !b.mergedInto && !e.deleted && !e.duplicateOf && !e.paidBackBy ? b : undefined;
  };
  const ends = new Set<string>();
  const sent = new Set<string>();
  for (const id of new Set((prior.passedOver ?? []).map((p) => p.pickedBillId))) {
    const [was, now] = [billIn(prior, id), billIn(after, id)];
    // Its file is its document or, after a newer file is taken, that file's checksum (paybacks: "total, number or file").
    const changed = !!was && !!now && (was.amount?.paise !== now.amount?.paise || was.billNo !== now.billNo || was.paperlessId !== now.paperlessId || (was.checksum ?? null) !== (now.checksum ?? null));
    if (changed && locked(was)) sent.add(id);
    else if (!now || changed) ends.add(id);
  }
  if (sent.size) return { ok: false, reason: "locked", detail: "claimed", billIds: [...sent] };
  // The picked copy's own "You claim this bill" ends with it, listed like the others' (owner, 15 Dec 2026): a deleted one's
  // too, so undoing the delete never brings back a Notice that is no longer true (Notices show only for live Expenses).
  const picked = [...ends].flatMap((id): Event[] => {
    const e = holderOf(after, id);
    return e ? [{ type: "PickEnded", billId: id, expenseId: e.id, claimantId: e.claimantId, pickedBillId: id }] : [];
  });
  return [...(prior.passedOver ?? []).filter((p) => ends.has(p.pickedBillId)).map((p): Event => ({ type: "PickEnded", ...p })), ...picked];
}
/** An Order's leftover claimed as a No bill (Claim without a bill). */
export const isLeftover = (b: BillState) => b.kind === "no_bill" && b.fromBillId !== null;
/**
 * A Bill an invoice's excess may come off, or its Undo give back to: still waiting for its document, or a leftover No bill
 * off every sent Claim. One on a Draft Claim is lowered too, the change listed in the result (never claimed twice); one on a
 * submitted or reimbursed Claim stays as sent, the excess a Mismatch.
 */
const takesExcess = (b: BillState) => awaitsDocument(b) || (isLeftover(b) && !b.cancelled && !locked(b) && !!b.amount);

/**
 * Decides a command. Whatever path took a draft Claim's last Bill, the draft is removed in the same command, named last
 * (D3), so the result lists it (D1). The shell loads every Bill on each draft it loads, so "no Bill left" is the whole Claim.
 */
export function decide(slice: Slice, command: Command, actor: Actor, now: Date): Decision {
  const decision = settled(slice, decideOne(slice, command, actor, now), actor);
  if (!decision.ok) return decision;
  const after = decision.events.reduce(apply, slice);
  // A Notice is said once: whatever leaves its Undo refused spends it, so it never comes back when the refusal ends.
  const spent = Object.values(after.expenses).flatMap((e) =>
    e.bills.filter((b) => b.autoAttach?.notice && attachRefusal(after, e, b)).map((b): Event => ({ type: "NoticeAcknowledged", billId: b.id, expenseId: e.id })),
  );
  const held = new Set(Object.values(after.expenses).flatMap((e) => e.bills.map((b) => b.claimId)));
  const emptied = Object.values(after.claims ?? {})
    .filter((c) => c.status === "draft" && !held.has(c.id))
    .map((c): Event => ({ type: "DraftClaimRemoved", ...claimRef(c) }));
  // Money a returned bill leaves on the sent lines is listed once: by the bill (ClaimedOnSentLine), not again as the gap.
  const onSent = (id: string) => decision.events.reduce((t, e) => t + (e.type === "ClaimedOnSentLine" && e.expenseId === id ? e.amount.paise : 0), 0);
  const gaps = decision.events.some(takesBillOff) ? sentLinesDiffer(slice, after) : [];
  const lines = [...draftLinesChanged(slice, after), ...gaps.filter((e) => !(e.type === "SentLineDiffers" && e.way === "claimed_twice" && onSent(e.expenseId) === e.amount.paise))];
  const ended = picksEnded(slice, after);
  if (!Array.isArray(ended)) return ended;
  const jobs = [...decision.jobs, ...documentJobs(slice, after)];
  return emptied.length || spent.length || lines.length || ended.length || jobs.length > decision.jobs.length ? ok([...decision.events, ...lines, ...spent, ...emptied, ...ended], jobs) : decision;
}

/**
 * Every document a command moves onto another Expense gets that Expense's ID written again: a Bill's file (Move, Detach, Same
 * payment, Keep which and their Undo) as it is, and a Payment proof that is not the Bill (W3 step 3) out of `inbox` too
 * (attached, Same payment and its Undo, a part added or removed). The one place that sees every such move: each document's
 * Expense before and after the decision. A deleted Expense's are its own job's (DeleteExpense, clearFields).
 */
function documentJobs(before: Slice, after: Slice): Job[] {
  const bills = (slice: Slice) => new Map(Object.values(slice.expenses).flatMap((e) => e.bills.flatMap((b) => (b.paperlessId === null ? [] : [[b.id, [e.id, b.paperlessId]] as const]))));
  const proofs = (slice: Slice) => new Map(Object.values(slice.expenses).flatMap((e) => (e.proofs ?? []).map((p) => [p.paperlessId, e.id] as const)));
  const [billWas, proofWas] = [bills(before), proofs(before)];
  // A Bill only once it had a file before: a new one, or one just given a file, is its own command's to write (readyJob).
  const moved = [...bills(after)].filter(([id, [expenseId]]) => billWas.has(id) && billWas.get(id)![0] !== expenseId);
  return [
    ...moved.map(([billId, [, paperlessId]]): Job => ({ name: "paperless.setTags", data: { billId, paperlessId, addTags: [], removeTags: [] } })),
    ...[...proofs(after)].filter(([id, expenseId]) => proofWas.get(id) !== expenseId).map(([paperlessId]): Job => ({ name: "paperless.setTags", data: { paperlessId, addTags: [], removeTags: ["inbox"] } })),
  ];
}

/** A payment the document logged asks "What was it for?" by push (document-intake "Needs-description nudge"). */
function nudged(command: LogDocument, decision: Decision): Decision {
  if (!decision.ok || command.read.type !== "payment") return decision;
  const nudges = decision.events.flatMap((e): Job[] =>
    e.type === "ExpenseLogged" && !described(e.whatFor) ? [{ name: "nudge.logged", data: { claimantId: e.claimantId, amount: e.amount, to: e.payee ?? e.vendor } }] : [],
  );
  return nudges.length ? { ...decision, jobs: [...decision.jobs, ...nudges] } : decision;
}

function decideOne(slice: Slice, command: Command, actor: Actor, now: Date): Decision {
  switch (command.type) {
    case "LogDocument":
      return nudged(command, sameFileOff(slice, command, logDocument(slice, command, actor, now)));
    case "LogExpense": {
      if (!["online", "shop", "service"].includes(command.kind)) return rejectField("kind");
      if (!isPayment(command.amount)) return rejectField("amount");
      const dated = paidOnRefusal("paidOn", command.paidOn, slice.links, now);
      if (dated) return dated;
      if (!isText(command.whatFor)) return rejectField("whatFor");
      const links = slice.links ?? NO_LINKS;
      const link = linkOf(links, links.fallback, command);
      if (!link.ok) return link;
      const method = methodOf(links, null, command.paymentMethodId);
      if (!method.ok) return method;
      const [expenseId, billId, personId] = slice.newIds as [string, string, string];
      const payee = paybackPayee(slice, command, [expenseId, personId], actor.claimantId);
      return ok([
        ...payee.added,
        {
          type: "ExpenseLogged",
          expenseId,
          claimantId: actor.claimantId, // never from input (design D6)
          kind: command.kind,
          amount: command.amount,
          paidOn: command.paidOn,
          payee: command.payee ?? null,
          vendor: command.vendor ?? null,
          payback: command.payback ?? false,
          ...(payee.id && { ordererId: payee.id }),
          orderRef: command.orderRef ?? null,
          whatFor: command.whatFor ?? null,
          fundId: link.fundId,
          purposeId: link.purposeId,
          paymentMethodId: method.paymentMethodId,
          upiRef: command.upiRef ?? null,
          notes: command.notes ?? null,
          source: "manual",
        },
        // W2: an Order waits for its goods. W3: a shop or service Bill is Fulfilled at payment.
        {
          type: "BillAdded",
          billId,
          expenseId,
          kind: null,
          amount: command.amount,
          fulfilledOn: command.kind === "online" ? null : command.paidOn,
          description: null,
          remarks: null,
          fromBillId: null,
        },
      ]);
    }
    case "LogNoBillEntry": {
      if (!["online", "shop", "service"].includes(command.kind)) return rejectField("kind");
      if (!isPayment(command.amount)) return rejectField("amount");
      const dated = paidOnRefusal("paidOn", command.paidOn, slice.links, now);
      if (dated) return dated;
      if (!isText(command.whatFor)) return rejectField("whatFor");
      if (!isText(command.payee)) return rejectField("payee");
      if (command.payback !== undefined && typeof command.payback !== "boolean") return rejectField("payback");
      if (command.orderedBy !== undefined && command.orderedBy !== null && (command.payback || !isName(command.orderedBy))) return rejectField("orderedBy");
      const remarks = command.remarks === undefined ? NO_BILL_REMARK : command.remarks;
      if (!isRemark(remarks)) return rejectField("remarks"); // a No bill must have remarks (Bill kinds and remarks)
      const links = slice.links ?? NO_LINKS;
      const link = linkOf(links, links.fallback, command);
      if (!link.ok) return link;
      const method = methodOf(links, null, command.paymentMethodId);
      if (!method.ok) return method;
      const [expenseId, billId, personId] = slice.newIds as [string, string, string];
      // A Payback's Orderer is its payee; else the one picked under Ordered by (never both: refused above).
      const payee = command.payback ? paybackPayee(slice, command, [expenseId, personId], actor.claimantId) : ordererOf(slice, command.orderedBy, personId, expenseId, actor.claimantId);
      return ok([
        ...payee.added,
        {
          type: "ExpenseLogged",
          expenseId,
          claimantId: actor.claimantId, // never from input (design D6)
          kind: command.kind,
          amount: command.amount,
          paidOn: command.paidOn,
          payee: command.payee ?? null,
          vendor: command.payback ? null : (command.payee ?? null),
          payback: command.payback ?? false,
          ...(payee.id && { ordererId: payee.id }),
          orderRef: null,
          whatFor: command.whatFor ?? null,
          fundId: link.fundId,
          purposeId: link.purposeId,
          paymentMethodId: method.paymentMethodId,
          upiRef: null,
          notes: null,
          source: "manual",
        },
        // Fulfilled on the day paid. Its form line is the Expense's What for (decision 47), read through, never copied.
        { type: "BillAdded", billId, expenseId, kind: "no_bill", amount: command.amount, fulfilledOn: command.paidOn, description: null, remarks: remarks.trim(), fromBillId: null },
      ]);
    }
    case "SplitExpectedBill": {
      const found = expectedBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill, remainder } = found;
      if (!isDate(command.fulfilledOn)) return rejectField("fulfilledOn");
      // ponytail: an Invoice for the whole remainder fulfils the expected Bill itself; that is not a split.
      if (!isPayment(command.amount) || command.amount.paise >= remainder.paise) return rejectField("amount");
      const [newBillId] = slice.newIds as [string];
      return ok([
        { type: "ExpectedBillReduced", billId: bill.id, expenseId: expense.id, amount: minus(remainder, command.amount) },
        {
          type: "BillAdded",
          billId: newBillId,
          expenseId: expense.id,
          kind: null,
          amount: command.amount,
          fulfilledOn: command.fulfilledOn,
          description: null,
          remarks: null,
          fromBillId: null,
        },
      ]);
    }
    case "ExpectRefund":
      if (command.reason === "partial") return partialRefund(slice, command);
      if (command.reason !== undefined && command.reason !== "cancelled") return rejectField("reason");
      if (command.claimAs !== undefined) return rejectField("claimAs");
    // falls through
    case "CancelBill": {
      const found = expectedBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill, remainder } = found;
      if (command.type === "ExpectRefund" && (!isPayment(command.amount) || command.amount.paise > remainder.paise)) return rejectField("amount");
      const cancelled = command.type === "ExpectRefund" ? command.amount : remainder;
      const [refundId] = slice.newIds as [string];
      return ok([
        ...(cancelled.paise === remainder.paise // everything left is cancelled: the expected Bill goes, its Refund covers the remainder
          ? cancelBill(expense.id, bill, "cancelled")
          : [{ type: "ExpectedBillReduced" as const, billId: bill.id, expenseId: expense.id, amount: minus(remainder, cancelled) }]),
        { type: "RefundExpected", refundId, expenseId: expense.id, billId: bill.id, amount: cancelled, reason: "cancelled" },
      ]);
    }
    case "ReturnBill": {
      const found = findBill(slice, command.billId, "submitted");
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (bill.cancelled) return reject("invalid_transition"); // cancelled is for good, even after a recall
      if (!bill.fulfilledOn || !bill.amount) return reject("invalid_transition"); // goods never came: cancel instead
      if (bill.fromRefundId) return reject("invalid_transition"); // a shortfall's No bill stays with its Refund (A3b)
      // Part of it back already, the rest is returned all the same (owner P8, fix round 2): a person can always return the rest.
      const [refundId] = slice.newIds as [string];
      return ok(returnRest(slice, expense, bill, refundId));
    }
    case "CorrectExpense": {
      const expense = own(slice.expenses, command.expenseId);
      if (!expense) return reject("not_found");
      if (expense.closedReason) return reject("invalid_transition");
      if (command.amount !== undefined && !isPayment(command.amount)) return rejectField("amount");
      const dated = command.paidOn === undefined ? null : paidOnRefusal("paidOn", command.paidOn, slice.links, now);
      if (dated) return dated;
      if (!isText(command.whatFor)) return rejectField("whatFor");
      if (command.kind !== undefined && !PAYEE_KINDS.includes(command.kind)) return rejectField("kind");
      if (command.orderedBy !== undefined && command.orderedBy !== null && !isName(command.orderedBy)) return rejectField("orderedBy");
      const link = linkOf(slice.links ?? NO_LINKS, expense, command);
      if (!link.ok) return link;
      const method = methodOf(slice.links ?? NO_LINKS, expense.paymentMethodId, command.paymentMethodId);
      if (!method.ok) return method;
      const people = peopleChanges(slice, expense, command);
      if (!Array.isArray(people.events)) return people.events;
      // The command's amount is the first part's; the Payment is it plus the added parts (owner P1).
      const total = command.amount && paidTotal([command.amount, ...(expense.parts ?? []).map((p) => p.amount)]);
      if (total === null) return rejectField("amount");
      const changes = {
        ...changed("amount", expense.amount, total),
        ...changed("payee", expense.payee, command.payee),
        ...changed("paidOn", expense.paidOn, command.paidOn),
        ...changed("fundId", expense.fundId, link.fundId),
        ...changed("purposeId", expense.purposeId, link.purposeId),
        ...changed("paymentMethodId", expense.paymentMethodId, method.paymentMethodId),
        ...changed("whatFor", expense.whatFor, command.whatFor),
        ...people.changes,
      };
      // Keeping a value changes nothing and writes nothing.
      if (!Object.keys(changes).length && !people.events.length) return ok([]);
      // A Bill on a submitted Claim locks its Expense (design §1), all but the Payment's amount (owner N10, 15 Dec 2026): a
      // corrected Payment leaves sent lines as sent, lowers draft lines (listed) and shows any difference as a Mismatch.
      if (onSubmittedClaim(expense) && Object.keys(changes).some((k) => k !== "amount")) return reject("locked");
      const moved = paymentChanged(expense, changes.amount?.from ?? null, changes.amount?.to ?? null, changes.paidOn);
      if (!Array.isArray(moved)) return moved;
      // Its Bills leave the Claim's Fund (claims "Expense moved while its Bill is on a draft"), or lose the What for a Claim
      // needs: they come off its draft. Into another Fund, they go on that Fund's draft, made if it has none (C3).
      const after = { fundId: link.fundId, whatFor: changes.whatFor ? changes.whatFor.to : expense.whatFor };
      const misfit = (changes.fundId || changes.whatFor) && draftMisfit(after, expense.fundId);
      const off = misfit ? offDraft(expense.id, expense.bills) : [];
      const onto = misfit === "fund" ? moveOntoDraft(slice, expense.claimantId, link.fundId, expense.id, expense.bills) : [];
      if (!Array.isArray(onto)) return onto;
      const [added, rest] = [people.events.filter((e) => e.type === "PersonAdded"), people.events.filter((e) => e.type !== "PersonAdded")];
      return ok([...added, ...(Object.keys(changes).length ? [{ type: "ExpenseCorrected" as const, expenseId: expense.id, changes }] : []), ...rest, ...off, ...onto, ...moved]);
    }
    case "AddPart": {
      const expense = own(slice.expenses, command.expenseId);
      if (!expense) return reject("not_found");
      if (!recordable(expense) || !expense.amount) return reject("invalid_transition");
      const [partId] = slice.newIds as [string];
      // From a payment Dues has: it is deleted as this part, so its money counts once, here (D2).
      const from = "fromExpenseId" in command ? own(slice.expenses, command.fromExpenseId) : undefined;
      if ("fromExpenseId" in command && (!from || from.claimantId !== expense.claimantId)) return reject("not_found");
      const refused = from && (from.id === expense.id ? reject("invalid_transition") : bareRefusal(slice, from));
      if (refused) return refused;
      const typed = from ? { ok: true as const, facts: { amount: from.amount!, paidOn: from.paidOn!, paymentMethodId: from.paymentMethodId } } : partFacts(slice, null, command as Partial<PartFacts>, now);
      if (!typed.ok) return typed;
      const to = paidTotal([expense.amount, typed.facts.amount]);
      if (!to) return rejectField("amount");
      const paid = { from: expense.amount, to };
      const moved = paymentChanged(expense, paid.from, paid.to);
      if (!Array.isArray(moved)) return moved;
      return ok([
        ...(from ? [{ type: "ExpenseDeleted" as const, expenseId: from.id, partOf: expense.id }] : []),
        { type: "PartAdded", expenseId: expense.id, partId, ...typed.facts, ...(from && { fromExpenseId: from.id }), paid },
        ...moved,
      ]);
    }
    case "CorrectPart": {
      const found = findPart(slice, command.partId);
      if (!found.ok) return found;
      const { expense, part } = found;
      const typed = partFacts(slice, part, command, now);
      if (!typed.ok) return typed;
      const changes = {
        ...changed("amount", part.amount, typed.facts.amount),
        ...changed("paidOn", part.paidOn, typed.facts.paidOn),
        ...changed("paymentMethodId", part.paymentMethodId, typed.facts.paymentMethodId),
      };
      if (!Object.keys(changes).length) return ok([]);
      // On a sent claim only amounts change (owner N10): the sent lines stay as sent, any difference a Mismatch.
      if (onSubmittedClaim(expense) && Object.keys(changes).some((k) => k !== "amount")) return reject("locked");
      if (!changes.amount) return ok([{ type: "PartCorrected", expenseId: expense.id, partId: part.id, changes }]);
      const to = paidTotal([minus(expense.amount!, part.amount), typed.facts.amount]);
      if (!to) return rejectField("amount");
      const paid = { from: expense.amount!, to };
      const moved = paymentChanged(expense, paid.from, paid.to);
      if (!Array.isArray(moved)) return moved;
      return ok([{ type: "PartCorrected", expenseId: expense.id, partId: part.id, changes, paid }, ...moved]);
    }
    case "RemovePart": {
      const found = findPart(slice, command.partId);
      if (!found.ok) return found;
      const { expense, part } = found;
      const { id: partId, fromExpenseId, ...facts } = part;
      const paid = { from: expense.amount!, to: minus(expense.amount!, part.amount) };
      const shots = (expense.proofs ?? []).some((p) => p.partId === partId);
      // Money that left the account never silently goes (as UndoAttach): the payment it was comes back, as the part now
      // stands; one whose screenshot came straight from Intake becomes a payment of its own, as Intake would log it.
      let returned: Event[] = [];
      let toExpenseId: string | undefined;
      const source = fromExpenseId ? slice.expenses[fromExpenseId] : undefined;
      if (source) {
        toExpenseId = source.id;
        const restored: Event = { type: "ExpenseRestored", expenseId: source.id };
        const corrections = {
          ...changed("amount", source.amount, facts.amount),
          ...changed("paidOn", source.paidOn, facts.paidOn),
          ...changed("paymentMethodId", source.paymentMethodId, facts.paymentMethodId),
        };
        const back = apply(slice, restored).expenses[source.id]!;
        const followed = corrections.amount ? paymentChanged(back, source.amount, facts.amount, corrections.paidOn) : [];
        if (!Array.isArray(followed)) return followed;
        returned = [restored, ...(Object.keys(corrections).length ? [{ type: "ExpenseCorrected" as const, expenseId: source.id, changes: corrections }] : []), ...followed];
      } else if (shots) {
        const [newId, billId] = slice.newIds as [string, string];
        toExpenseId = newId;
        returned = paymentLogged(slice, [newId, billId], expense.claimantId, { kind: "shop", ...facts, payee: null, vendor: null, orderRef: null, upiRef: null });
      }
      const moved = paymentChanged(expense, paid.from, paid.to);
      if (!Array.isArray(moved)) return moved;
      return ok([...returned, { type: "PartRemoved", expenseId: expense.id, partId, ...facts, ...(toExpenseId && { toExpenseId }), paid }, ...moved]);
    }
    case "CorrectBill": {
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (bill.cancelled) return reject("invalid_transition");
      // ponytail: the spec defines corrections after a document is attached, and a No bill has none to wait for;
      // any other Bill (an Order's expected remainder, a Bill still waiting for its document) is refused.
      if (bill.paperlessId === null && bill.kind !== "no_bill") return reject("invalid_transition");
      if (command.amount !== undefined && !isPayment(command.amount)) return rejectField("amount");
      if (command.amount !== undefined && !leaves(command.amount, refundedOf(expense, bill.id))) return rejectField("amount");
      if (command.billNo != null && bill.kind !== "invoice") return rejectField("billNo"); // only an Invoice has one
      if (command.billDate != null && !isDate(command.billDate)) return rejectField("billDate");
      if (command.remarks !== undefined && bill.kind === "no_bill" && !command.remarks?.trim()) return rejectField("remarks");
      const reason = typeof command.paidMoreReason === "string" ? command.paidMoreReason.trim() : command.paidMoreReason;
      if (reason != null && (typeof reason !== "string" || !reason || reason.length > PAID_MORE_REASON_MAX)) return rejectField("paidMoreReason");
      if (command.vendor != null && (typeof command.vendor !== "string" || !command.vendor.trim())) return rejectField("vendor");
      if (command.gstin != null && (typeof command.gstin !== "string" || !gstinValid(command.gstin))) return rejectField("gstin");
      const read = {
        ...changed("amount", bill.amount, command.amount),
        ...changed("billNo", bill.billNo, command.billNo),
        ...changed("billDate", bill.billDate, command.billDate),
        ...changed("vendor", bill.vendor ?? null, typeof command.vendor === "string" ? command.vendor.trim() : command.vendor),
        ...changed("gstin", bill.gstin ?? null, command.gstin),
      };
      const changes = {
        ...read,
        ...changed("remarks", bill.remarks, command.remarks),
        ...changed("paidMoreReason", bill.paidMoreReason ?? null, reason),
        // Saved (or said again), a reason is for the Payment as it stands now; cleared, it goes with it.
        ...changed("paidMoreFor", bill.paidMoreFor ?? null, reason === undefined ? undefined : reason && expense.amount ? expense.amount : null),
        // A document's Bill whose date couldn't be read is Fulfilled on the date entered (W4: logged, left for review).
        ...(bill.fulfilledOn === null && bill.paperlessId !== null && command.billDate ? changed("fulfilledOn", null, command.billDate) : {}),
      };
      if (!Object.keys(changes).length) return ok([]);
      // A new number or amount on a Bill on a Claim must pass the guard it passed going on (one live Claim per Bill).
      const duplicate = bill.claim && (read.billNo || read.amount) ? duplicateOf(slice, bill.id) : undefined;
      if (duplicate) return duplicate;
      // Only a value the document shows can differ from it; a remark is the Claimant's own.
      const differs = bill.differs || (bill.paperlessId !== null && Object.keys(read).length > 0);
      const { from, to } = changes.amount ?? {};
      // An invoice that split a delivered waiting Bill gives or takes its difference there while that Bill waits (owner Q5),
      // however it was attached. Grown, it takes what it covers more off the Bills still waiting, using them up rather than
      // refusing; shrunk, it gives it back to its source, else the expected Bill (reopened if it was used up, moveExpected).
      const splitFrom = bill.kind !== "no_bill" && bill.fromBillId ? expense.bills.find((b) => b.id === bill.fromBillId && awaitsDocument(b)) : undefined;
      // A share is the bill's own part (N18): what moves is the change in what the Claimant claims of it, the share, or the
      // whole total once the share no longer counts (shareOf), never the whole total's change.
      const by = bill.fulfilledOn && from && to ? ownPartMoved(bill, { amount: to }) : 0;
      // Grown, it takes off only as much as the Bills then exceed the Payment, as an attach does (attachDocument).
      const moved = by < 0 ? takeOff(expense, pastPayment(expense, -by), { splitFrom, grown: bill.id }) : moveExpected(expense, by, splitFrom);
      // What the Claimant typed is theirs: a later Reading never overwrites it (document-intake "Late Reading never overwrites").
      const typed = bill.paperlessId === null || command.confirm === false ? [] : FIELD_OF.filter(([k, f]) => k in read && !bill.confirmed?.includes(f)).map(([, f]) => f);
      // Set, not confirmed (Bill review's edit): an edited field that was confirmed waits to be checked again; the rest stay.
      const reopened = bill.paperlessId !== null && command.confirm === false ? FIELD_OF.filter(([k, f]) => k in read && bill.confirmed?.includes(f)).map(([, f]) => f) : [];
      const confirms: Event[] = typed.length
        ? [{ type: "FieldsConfirmed", billId: bill.id, expenseId: expense.id, fields: typed }]
        : reopened.length
          ? [{ type: "FieldsUnconfirmed", billId: bill.id, expenseId: expense.id, fields: reopened }]
          : [];
      // The amount a person gives an entry's own line, or an Order's line Claimed without a bill, is theirs: whatever moves
      // later, it is never raised past it, and a lowered line comes back up to it (claimedWithoutBillBack).
      const theirs = (ownNoBill(bill) || isLeftover(bill)) && to ? { personAmount: to } : {};
      const events: Event[] = [{ type: "BillCorrected", billId: bill.id, expenseId: expense.id, changes, differs, ...theirs }, ...moved, ...confirms];
      // The Claimant typing the last open field is Confirm bill: refused as ConfirmFields refuses it while a reason is needed
      // (S4), judged on the Expense as the correction leaves it (a reopened expected Bill means none is). A correction that
      // leaves a field open is never held, nor a Reading (ReviseExtraction), which confirms nothing.
      if (typed.length && actor.via === "session") {
        const later = events.reduce(apply, slice).expenses[expense.id]!;
        const corrected = later.bills.find((b) => b.id === bill.id)!;
        if (billConfirmed(corrected) && needsReason(later, corrected)) return rejectField("paidMoreReason");
      }
      return ok(events);
    }
    case "ConfirmFields": {
      if (actor.via !== "session") return reject("forbidden"); // only the Claimant, in Bill review: never a machine
      const fields = command.fields;
      if (!Array.isArray(fields) || !fields.length || !fields.every((f) => (BILL_FIELDS as readonly unknown[]).includes(f))) return rejectField("fields");
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (bill.cancelled || bill.paperlessId === null) return reject("invalid_transition");
      const fresh = BILL_FIELDS.filter((f) => fields.includes(f) && !bill.confirmed?.includes(f));
      // Confirm bill waits for why the Claimant paid more (S4): the screen never relies on its own check alone. A field's
      // own confirm (a Check on the total first) is never held, nor is anything about money.
      if (fresh.length && billConfirmed({ ...bill, confirmed: [...(bill.confirmed ?? []), ...fresh] }) && needsReason(expense, bill)) return rejectField("paidMoreReason");
      return ok(fresh.length ? [{ type: "FieldsConfirmed", billId: bill.id, expenseId: expense.id, fields: fresh }] : []);
    }
    case "UnconfirmFields": {
      if (actor.via !== "session") return reject("forbidden"); // as ConfirmFields: only the Claimant, in Bill review
      const fields = command.fields;
      if (!Array.isArray(fields) || !fields.length || !fields.every((f) => (BILL_FIELDS as readonly unknown[]).includes(f))) return rejectField("fields");
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (bill.cancelled || bill.paperlessId === null) return reject("invalid_transition");
      if (locked(bill)) return reject("locked"); // sent lines never change
      const back = BILL_FIELDS.filter((f) => fields.includes(f) && bill.confirmed?.includes(f));
      return ok(back.length ? [{ type: "FieldsUnconfirmed", billId: bill.id, expenseId: expense.id, fields: back }] : []);
    }
    case "MarkNotOnBill": {
      if (actor.via !== "session") return reject("forbidden");
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (!(BILL_FIELDS as readonly unknown[]).includes(command.field) || !mayBeAbsent(bill, command.field)) return rejectField("field");
      if (bill.cancelled || bill.paperlessId === null) return reject("invalid_transition");
      if (locked(bill)) return reject("locked");
      const value = command.field === "gstin" ? bill.gstin : bill.billNo;
      if (value != null) return decideOne(slice, { type: "CorrectBill", billId: bill.id, [command.field]: null }, actor, now);
      if (bill.confirmed?.includes(command.field)) return ok([]);
      // The last open field is Confirm bill: held for why the Claimant paid more, as ConfirmFields and CorrectBill hold it (S4).
      if (billConfirmed({ ...bill, confirmed: [...(bill.confirmed ?? []), command.field] }) && needsReason(expense, bill)) return rejectField("paidMoreReason");
      return ok([{ type: "FieldsConfirmed", billId: bill.id, expenseId: expense.id, fields: [command.field] }]);
    }
    case "ReviseExtraction": {
      if (actor.via !== "intake") return reject("forbidden");
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (bill.cancelled || bill.paperlessId === null) return reject("invalid_transition");
      if (locked(bill)) return reject("locked");
      const open = (f: BillField) => readsOpen(bill, command, f);
      if (open("vendor") && typeof command.vendor !== "string") return rejectField("vendor");
      if (open("gstin") && typeof command.gstin !== "string") return rejectField("gstin");
      // The amount, number and date move as a correction does (the expected remainder, the duplicate guard), but are no edit.
      const revised = revision(bill, command);
      // A Draft Claim's money is what the Claimant put on it: a Reading never changes it unseen (show automatic changes).
      if (bill.claim === "draft" && changed("amount", bill.amount, revised.amount).amount) return { ...reject("locked"), detail: "on_draft" };
      const corrected = decideOne(slice, revised, actor, now);
      if (!corrected.ok) return corrected;
      const read = { ...(open("vendor") && changed("vendor", bill.vendor ?? null, command.vendor)), ...(open("gstin") && changed("gstin", bill.gstin ?? null, command.gstin)) };
      // A new seller on a Bill on a Claim must pass the guard too: it may make two Claim lines' sellers one (revisedSeller).
      const duplicate = bill.claim && Object.keys(read).length ? duplicateOf(slice, bill.id) : undefined;
      if (duplicate) return duplicate;
      const events = corrected.events.filter((e) => e.type !== "FieldsConfirmed");
      // What it moved onto or off a waiting Bill is kept with an automatic attach, so its Undo moves exactly that back.
      const attach = bill.autoAttach;
      if (attach && Array.isArray(attach.moved)) {
        const moves = movesOf(expense, events.filter((e) => !("billId" in e) || e.billId !== bill.id), attach);
        const { usedUp: _, reopened: _r, ...kept } = attach;
        if (moves.moved.length !== attach.moved.length || moves.usedUp?.length !== attach.usedUp?.length || moves.reopened?.length !== attach.reopened?.length)
          events.push({ type: "AutoAttached", billId: bill.id, expenseId: expense.id, paperlessId: bill.paperlessId, attach: { ...kept, ...moves } });
      }
      const mine = events.find((e) => e.type === "BillCorrected" && e.billId === bill.id);
      if (mine?.type === "BillCorrected") return ok(events.map((e) => (e === mine ? { ...mine, changes: { ...mine.changes, ...read }, differs: bill.differs } : e)));
      return ok(Object.keys(read).length ? [{ type: "BillCorrected", billId: bill.id, expenseId: expense.id, changes: read, differs: bill.differs }, ...events] : events);
    }
    case "ConfirmDiffers": {
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      if (!found.bill.differs) return reject("invalid_transition");
      return ok([{ type: "DiffersConfirmed", billId: found.bill.id, expenseId: found.expense.id }]);
    }
    case "CloseExpense": {
      const found = closable(slice, command.expenseId);
      if (!found.ok) return found;
      const { expense } = found;
      // Closed, its parts can't be removed, so a payment that became one could never come back (D3): remove those first.
      const joined = joinedParts(expense);
      if (joined) return joined;
      if (!CLOSE_REASONS.includes(command.reason)) return rejectField("reason");
      // One answer for each expected Refund Dues waits for, and nothing else: claimed in full is never written off (O4).
      const expected = expense.refunds.filter(awaited);
      const answers = command.refunds ?? {};
      const answered = expected.every((r) => answers[r.id] === "expected" || answers[r.id] === "written_off");
      if (!answered || Object.keys(answers).length !== expected.length) return rejectField("refunds");
      // One choice for each Bill asked about, and nothing else; none is preselected, so a missing one is named
      // (D2).
      const choices = command.bills ?? {};
      if (typeof choices !== "object" || choices === null || Array.isArray(choices)) return rejectField("bills");
      const asked = billsAsked(expense);
      if (Object.entries(choices).some(([id, c]) => !asked.some((b) => b.id === id) || !isBillChoice(c))) return rejectField("bills");
      const missing = asked.filter((b) => !Object.hasOwn(choices, b.id)).map((b) => b.id);
      if (missing.length) return { ok: false, reason: "needs_choice", billIds: missing };
      // Left on its Claim only from a submitted one; nothing on a submitted or reimbursed Claim moves (bill-matching M6).
      const choiceOf = (b: BillState) => own(choices, b.id)!.choice;
      for (const b of asked) {
        const c = choiceOf(b);
        if ((c === "leave" && b.claim !== "submitted") || (c === "move" && locked(b))) return rejectField("bills");
        if (c === "drop" && b.claim === "submitted") return reject("locked"); // recall that Claim first (closeChoices names it)
      }
      // Keep it only where closeChoices offers it, and the kept Bills' claimable total within keepAtMost, else the amounts
      // are corrected first.
      const kept = asked.filter((b) => own(choices, b.id)?.choice === "keep");
      if (!kept.every((b) => keepOffered(command.reason, expense, b))) return rejectField("bills");
      // Not kept but still covering the Payment: one this close leaves on its submitted Claim, and one dropped from a
      // reimbursed Claim (one an earlier close left there keepAtMost already takes off).
      const staying = asked.filter((b) => choiceOf(b) === "leave" || (choiceOf(b) === "drop" && b.claim === "reimbursed"));
      if (kept.length && sum([...kept, ...staying].map((b) => claimableOf(expense, b).amount!)).paise > keepAtMost(expense)!.paise) return rejectField("bills");

      const leftBefore = expense.bills.filter(stillLeftOnClaim).map((b) => b.id);
      let after = slice;
      const events: Event[] = [];
      const take = (more: readonly Event[]) => {
        events.push(...more);
        after = more.reduce(apply, after);
      };
      let used = 0; // new ids the moves took for the Fund drafts they made
      const moveJobs: Job[] = []; // a Move into an entry's write-back (MoveBill), kept with the close's
      // A Move it, by MoveBill's own rules and events (the duplicate guard first, a draft follows its Fund, an open Check
      // joins none), with every own No bill it touches derived again (settled).
      const moveOne = (from: Slice, billId: string, toExpenseId: string) => settled(from, decideOne(from, { type: "MoveBill", billId, toExpenseId }, actor, now), actor);
      // What the sent lines already claim of each bill dropped is read off the Expense as all the moves leave it, before any
      // drop, once for all of them, so the parts listed never add up past the sent lines (P15, fix rounds 2 to 4).
      const covers = closeBillChoices(command).reduce((s, [billId, c]) => {
        const moved = c.choice === "move" ? moveOne(s, billId, c.toExpenseId) : null;
        return moved?.ok ? moved.events.reduce(apply, s) : s;
      }, slice).expenses[expense.id]!;
      // One an earlier close left on its Claim stays as left: undoing that is a recall, so it is not touched here.
      for (const { id } of expense.bills.filter((b) => !b.cancelled && !stillLeftOnClaim(b))) {
        const choice = own(choices, id);
        if (choice?.choice === "keep") continue;
        if (choice?.choice === "leave") {
          take([{ type: "BillLeftOnClaim", billId: id, expenseId: expense.id, reason: command.reason }]);
          continue;
        }
        if (choice?.choice === "move") {
          const moved = moveOne({ ...after, newIds: slice.newIds.slice(used) }, id, choice.toExpenseId);
          if (!moved.ok) return moved;
          used += moved.events.filter((e) => e.type === "ClaimCreated").length;
          // The close settles the Payment its last Bill leaves (leftBehind is MoveBill's own); closed, not removed, it keeps
          // its order confirmations (owner Q1 moves them only off a removed one).
          const removal = (e: Event) => (e.type === "ExpenseDeleted" && e.expenseId === expense.id) || (e.type === "OrderConfirmationMoved" && e.fromExpenseId === expense.id);
          take(moved.events.filter((e) => e.type !== "PaymentLeftWithoutBill" && !removal(e)));
          moveJobs.push(...moved.jobs);
          continue;
        }
        // Don't claim it, and every Bill without a document: off any draft Claim first, as a return does (O3), then cancelled.
        // On a reimbursed Claim the money came: the Bill stays reimbursed, left on its Claim so no later close asks again, and
        // anything owed back is sorted outside Dues (owner S1).
        const bill = after.expenses[expense.id]!.bills.find((b) => b.id === id)!;
        take(
          bill.claim === "reimbursed"
            ? [{ type: "BillLeftOnClaim", billId: id, expenseId: expense.id, reason: command.reason }]
            : [...cancelBill(expense.id, bill, "cancelled"), ...claimedOnSentLine(covers, covers.bills.find((b) => b.id === id)!)],
        );
      }
      // A Move above gave money back and reopened a Bill used up (reopenUsedUp): one nobody chose about, so not claimed, as
      // every Bill without a document here (it is off every Claim). Never left waiting on a closed Expense.
      take(
        after.expenses[expense.id]!.bills
          .filter((b) => !b.cancelled && events.some((e) => e.type === "ExpectedBillReopened" && e.billId === b.id))
          .flatMap((b) => cancelBill(expense.id, b, "cancelled")),
      );
      take(
        expected
          .filter((r) => answers[r.id] === "written_off")
          .map((r): Event => ({ type: "RefundWrittenOff", refundId: r.id, expenseId: expense.id, amount: r.amount })),
      );
      // A kept Bill holds the Expense open (D2): only the part of the Payment nothing covers is written off, with the close
      // reason, and each Bill cancelled here is retagged on its own. Its Open amount is never blank here: keepOffered needs
      // the Payment and each kept claimable amount, and every other live Bill was cancelled or moved out above.
      if (kept.length) {
        const cancelledHere = expense.bills.filter(({ id }) => events.some((e) => e.type === "BillCancelled" && e.billId === id));
        const writeOff = writtenOffAndRetagged(after.expenses[expense.id]!, [{ reason: command.reason, bills: cancelledHere }]);
        return ok([...events, ...writeOff.events], [...moveJobs, ...writeOff.jobs]);
      }
      return ok(
        [...events, { type: "ExpenseClosed", expenseId: expense.id, reason: command.reason }],
        // Documents lose their reimb:* tag and gain none (FUNCTIONAL §3.1). The Reaction finds them by Expense ID,
        // but a Bill an earlier close left on its Claim keeps the tags that close gave it.
        [...moveJobs, { name: "paperless.setTags", data: { expenseId: expense.id, ...CLOSE_TAGS, ...(leftBefore.length && { exceptBillIds: leftBefore }) } }],
      );
    }
    case "CloseOrder": {
      const [newId] = slice.newIds as [string];
      // Claimed without a bill: the Open amount nothing else covers (openPart), so the Order claims the higher of its Payment
      // and its Bills' own total, never more (owner Q6); none, nothing to claim.
      const leftover = (expense: ExpenseState, open: number, fromBillId: string): Event => ({
        type: "BillAdded",
        billId: newId,
        expenseId: expense.id,
        kind: "no_bill",
        amount: { ...zero, paise: open },
        // ponytail: the Payment's date; the spec names none for a leftover's No bill.
        fulfilledOn: expense.paidOn,
        description: expense.whatFor,
        remarks: NO_INVOICE_REMARK,
        fromBillId,
        // Named by itself, no expected Bill holds its amount: it is kept as its own, so it comes back to it once lowered.
        ...(fromBillId === newId && { personAmount: { ...zero, paise: open } }),
      });
      if ("expenseId" in command) {
        // No Bill to close out: the leftover names itself, so Undo (UndoCloseOrder on it) and a later invoice find it.
        const found = closable(slice, command.expenseId);
        if (!found.ok) return found;
        const { expense } = found;
        if (expense.kind !== "online" || expense.draft) return reject("invalid_transition");
        // Under ₹10 only "Close the order?" is asked, whose yes is Not claiming: that much written off (decision 55).
        const open = openPart(expense);
        const small = open > 0 && open < LEFTOVER_QUESTION_FROM.paise;
        if (command.choice === "not_claiming" && small) {
          return ok([{ type: "ExpenseRemainderWrittenOff", expenseId: expense.id, reason: "written_off", amount: { ...zero, paise: open }, small: true }]);
        }
        if (command.choice !== "claim_without_bill" || open < LEFTOVER_QUESTION_FROM.paise) return rejectField("choice");
        return ok([leftover(expense, open, newId)]);
      }
      const found = expectedBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill, remainder } = found;
      if (!CLOSE_CHOICES.includes(command.choice)) return rejectField("choice");
      // A leftover under ₹10 is asked only "Close the order?", whose yes is Not claiming (decision 55).
      if (remainder.paise < LEFTOVER_QUESTION_FROM.paise && command.choice !== "not_claiming") return rejectField("choice");
      const open = openPart(expense, remainder.paise);
      if (command.choice === "claim_without_bill" && open === 0) return rejectField("choice");
      const at = { billId: bill.id, expenseId: expense.id };
      const made: Event =
        command.choice === "refund_coming"
          ? { type: "RefundExpected", refundId: newId, ...at, amount: remainder, reason: "cancelled" }
          : command.choice === "claim_without_bill"
            ? leftover(expense, open, bill.id)
            : { type: "RemainderWrittenOff", ...at, amount: remainder };
      return ok([{ type: "ExpectedBillClosedOut", ...at, choice: command.choice, amount: remainder }, made]);
    }
    case "UndoCloseOrder": {
      if ("expenseId" in command) {
        // Its latest small write-off, exactly: open again, whatever the Payment did since (never stranded, never twice).
        const expense = own(slice.expenses, command.expenseId);
        if (!expense) return reject("not_found");
        const amount = expense.smallWriteOffs.at(-1);
        if (!amount || expense.closedReason || expense.deleted) return reject("invalid_transition");
        return ok([{ type: "SmallWriteOffWithdrawn", expenseId: expense.id, amount }]);
      }
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      // Claimed without a bill with nothing closed out (CloseOrder by its Order): the No bill is taken back.
      if (bill.fromBillId === bill.id) return withdrawn(expense, bill);
      if (!bill.closedAs || !bill.amount) return reject("invalid_transition");
      const at = { billId: bill.id, expenseId: expense.id };
      const reopened: Event = { type: "ExpectedBillReopened", ...at };
      switch (bill.closedAs) {
        case "not_claiming":
          return ok([{ type: "RemainderWriteOffWithdrawn", ...at, amount: bill.amount }, reopened]);
        case "refund_coming": {
          // The close's Refund is the Bill's last: once closed out, the Bill takes no more commands that make one.
          const refund = expense.refunds.findLast((r) => r.billId === bill.id);
          if (!refund) return reject("invalid_transition");
          const status = deriveRefund(refund);
          if (status !== "expected") return reject(status === "received" ? "locked" : "invalid_transition");
          return ok([{ type: "RefundWithdrawn", refundId: refund.id, expenseId: expense.id, amount: refund.amount }, reopened]);
        }
        case "claim_without_bill": {
          // Gone (moved or detached) or returned: it is no longer this Order's leftover to take back.
          return withdrawn(expense, expense.bills.find((b) => b.fromBillId === bill.id), reopened);
        }
      }
    }
    case "MoveBill":
    case "DetachBill": {
      // A Move's Undo: the move back, then the fields that Move unconfirmed confirmed again (ConfirmFields' own rules), all
      // or nothing; anything confirmed since, a mark (differs, reread, a newer file), or a value or file not as seen
      // (was), and it is no longer exactly what the Move left.
      if (command.type === "MoveBill" && command.confirm !== undefined) {
        const { confirm, was, ...back } = command;
        if (!was || !confirm.every((f) => f in was.values)) return rejectField("was"); // confirms again only what was seen
        const at = findBill(slice, command.billId);
        if (at.ok && !stillSeen(at.bill, was)) return { ...reject("invalid_transition"), detail: "changed" };
        const moved = decideOne(slice, back, actor, now);
        if (!moved.ok) return moved;
        const again = decideOne(moved.events.reduce(apply, slice), { type: "ConfirmFields", billId: command.billId, fields: confirm }, actor, now);
        return again.ok ? ok([...moved.events, ...again.events], [...moved.jobs, ...again.jobs]) : again;
      }
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense } = found;
      if (!movable(expense, found.bill) || !found.bill.amount) return reject("invalid_transition");
      // An entry's own No bill moved away takes its whole Payment along (P6).
      const restored = command.type === "MoveBill" ? ownLineAway(expense, found.bill) : [];
      const back = restored.find((e) => e.type === "ExpectedBillIncreased" || e.type === "ExpectedBillReduced");
      const bill = back ? { ...found.bill, amount: back.amount } : found.bill;
      if (!bill.amount) return reject("invalid_transition");
      // A line Claimed without a bill moved off a cash entry leaves its own No bill to be derived afresh (ownLinesDerived, N13 (b), P6).
      const own = ownLineOf(expense);
      // With a share, only the share was ever this Payment's (N18): that much goes back to waiting, never the whole bill.
      const out = own && own.id !== bill.id ? [] : moveExpected(expense, ownNet(expense, bill));
      if (command.type === "DetachBill") {
        // Detach is on the Order page only (W2.9); a shop or service Bill moves instead (W4.3).
        if (expense.kind !== "online") return reject("invalid_transition");
        // Its date is the new Expense's paid-on, so the Payment rule applies (S3).
        const dated = bill.billDate ? paidOnRefusal("billDate", bill.billDate, slice.links, now) : null;
        if (dated) return dated;
        const [expenseId] = slice.newIds as [string];
        return ok([
          ...offDraft(expense.id, [bill]), // its new Expense has no What for, which a Claim needs
          ...out,
          {
            type: "ExpenseLogged",
            expenseId,
            claimantId: expense.claimantId, // the Order's owner, whoever detaches (an admin included)
            kind: expense.kind,
            amount: bill.amount,
            // ponytail: W4's invoice-only Expense takes the bill date; until a Reading gives one, the Order's date.
            paidOn: bill.billDate ?? expense.paidOn,
            payee: null,
            vendor: null,
            payback: false,
            orderRef: null,
            whatFor: null,
            fundId: expense.fundId,
            purposeId: expense.purposeId,
            paymentMethodId: null, // W4: an invoice-only Expense's Payment method is "not recorded"
            upiRef: null,
            notes: null,
            source: "manual",
          },
          { type: "BillMoved", billId: bill.id, fromExpenseId: expense.id, toExpenseId: expenseId },
          ...movedRecheck(bill, bill.id, expenseId),
        ]);
      }
      const target = moveTarget(slice, expense, command.toExpenseId);
      if ("ok" in target) return target;
      const emptied = leftBehind(expense, bill, out, target.id);
      // Into an entry without a bill, its document goes onto the entry's No bill (ontoEntry), as MoveAttach and "Add a bill"
      // do, so the entry is never claimed beside it; the Bill it came on leaves its Expense.
      // A Bill with no document (a No bill) has nothing to put on the entry's No bill and moves in beside it; an Order's
      // leftover lowers it (below, owner N13 (b)). Nor does a Bill with a document go onto an entry already on a submitted Claim (entryTaking).
      const entry = bill.paperlessId !== null && entryTaking(target);
      if (entry) {
        const held = heldRefusal(slice, bill);
        if (held) return held;
        const onto = ontoEntry(target, entry, bill.amount, docOf(bill));
        // A share goes with its bill (N18): the entry's Bill claims the share, never the whole bill, listed.
        const share = shareOf(bill);
        const carried: Event[] = share ? [{ type: "BillShareSet", billId: entry.id, expenseId: target.id, share, was: entry.share ?? null }] : [];
        // Over the entry's Payment, it says how far and is marked with the Expense it left, as MoveAttach's (the duplicate
        // guard warns it against a leftover No bill claimed there).
        const over = overOf([onto, ...carried].reduce(apply, { newIds: [], expenses: { [target.id]: target } }).expenses[target.id]!);
        const landed = over ? { ...onto, movedOff: expense.id } : onto;
        const at = { billId: bill.id, expenseId: expense.id };
        // Its draft Claim follows as a moved Bill's would, on the entry's Bill: the same draft in the same Fund; another
        // Fund's (made if none) past the duplicate guard on the moved Bill (C3); none into an Expense with no What for.
        const misfit = draftMisfit(target, expense.fundId);
        const recheck = movedRecheck(bill, entry.id, target.id);
        const rejoin: Event[] | Rejected =
          bill.claim !== "draft" || entry.claim || recheck.length
            ? []
            : misfit === null
              ? [{ type: "BillAddedToClaim", billId: entry.id, expenseId: target.id, claimId: bill.claimId! }]
              : misfit === "fund"
                ? moveOntoDraft(slice, target.claimantId, target.fundId, target.id, [bill])
                : [];
        if (!Array.isArray(rejoin)) return rejoin;
        return ok(
          [
            ...offDraft(expense.id, [bill]),
            // Checked again, the entry's own Bill (now holding the document) comes off its draft too (fix round 1, item 2).
            ...(recheck.length ? offDraft(target.id, [entry]) : []),
            ...out,
            { type: "DocumentUnlinked", ...at, paperlessId: bill.paperlessId!, toExpenseId: target.id, over },
            { type: "BillWithdrawn", ...at, amount: bill.amount, ...repointed(slice, bill.id, entry.id) },
            landed,
            ...recheck,
            ...carried,
            ...rejoin.map((e) => (e.type === "BillAddedToClaim" && e.billId === bill.id ? { ...e, billId: entry.id } : e)),
            ...emptied,
          ],
          landed.differs ? [] : [readyJob(entry.id, bill.paperlessId!)],
        );
      }
      // A Bill as large as what the target still expects uses its expected Bill up: cancelled, with no Refund (W4.3); any more
      // is a Mismatch shown there, never refused (owner money rule).
      // An Order's line claimed without a bill moved beside an entry's own No bill lowers it by as much, used up when that is
      // all of it, so the entry never claims the same money twice; on a sent Claim it stays as sent, the rest a Mismatch
      // (owner N13 (b), 15 Dec 2026).
      // The entry's own No bill is derived afresh from the lines on it once the Move is made (ownLinesDerived), never from
      // what each line took, so nothing drifts across move chains (fix rounds 3 and 4).
      // A cash entry's own line moved onto another Expense does the same (owner P6, 22 Dec 2026): it remembers its home,
      // so it is told from the entry's own No bill, never raised past its own Payment, and is that one again back home.
      const home = ownNoBill(bill) && (bill.home ?? expense.id) !== target.id ? (bill.home ?? expense.id) : undefined;
      const landed = { ...target, bills: [...target.bills, { ...bill, home: home ?? null }] };
      const into = ownLineOf(landed) ? [] : coveredMore(target, ownNet(expense, bill));
      const moved: Event = { type: "BillMoved", billId: bill.id, fromExpenseId: expense.id, toExpenseId: target.id, ...(home && { home }) };
      // Into another Fund, or an Expense with no What for, the Bill comes off its draft first, as CorrectExpense takes it off;
      // into another Fund, it then goes on that Fund's draft, made if none (C3).
      const misfit = draftMisfit(target, expense.fundId);
      // Checked again, it leaves its draft and joins none (movedRecheck).
      const recheck = movedRecheck(bill, bill.id, target.id);
      const off = misfit || recheck.length ? offDraft(expense.id, [bill]) : [];
      const onto = misfit === "fund" && !recheck.length ? moveOntoDraft(slice, target.claimantId, target.fundId, target.id, [bill]) : [];
      if (!Array.isArray(onto)) return onto;
      // Moved to an Expense its Check names, the Check is answered; moved anywhere else, it stays open (claims "Moved to another
      // Fund with an open Check").
      const answered: Event[] = bill.couldAlsoBe?.includes(target.id) ? [{ type: "CheckCleared", billId: bill.id, expenseId: expense.id, by: "moved" }] : [];
      // A move the Check offered teaches the payee it lands on (SPEC-people §3); any other move does not.
      const learned = answered.length ? aliasLearned(slice, target, bill, command.type === "MoveBill" && command.always === true) : [];
      // What it taught (learned) before what it left behind (emptied): the payment left with no bill ends with its next step (#126 fix round 1, 5).
      return ok([...restored, ...off, ...out, ...answered, moved, ...recheck, ...into, ...onto, ...learned, ...emptied]);
    }
    case "RaiseCheck": {
      // Only Intake raises a Check, as it attaches the Bill (owner C2); a Claimant, an admin or a token is forbidden, first.
      if (actor.via !== "intake") return reject("forbidden");
      const others = command.couldAlsoBe;
      if (!Array.isArray(others) || others.length === 0 || !others.every((id) => typeof id === "string") || new Set(others).size !== others.length) return rejectField("couldAlsoBe");
      const found = findBill(slice, command.billId);
      if (!found.ok) return found; // another Claimant's Bill is not_found for everyone, as one that does not exist
      const { expense, bill } = found;
      if (others.includes(expense.id)) return rejectField("couldAlsoBe");
      // Only a Bill the Check can be answered for: one that can move (MoveBill's own rule), off every Claim, with no Check yet.
      if (!movable(expense, bill) || bill.claim || openCheck(bill)) return reject("invalid_transition");
      // Each must be a target MoveBill takes, so the one-tap move never fails.
      for (const id of others) {
        const other = moveTarget(slice, expense, id);
        if ("ok" in other) return other;
      }
      return ok([{ type: "CheckRaised", billId: bill.id, expenseId: expense.id, couldAlsoBe: [...others] }]);
    }
    case "ConfirmMatch": {
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      if (!openCheck(found.bill)) return reject("invalid_transition");
      return ok([{ type: "CheckCleared", billId: found.bill.id, expenseId: found.expense.id, by: "confirmed" }, ...aliasLearned(slice, found.expense, found.bill, command.always === true)]);
    }
    case "MarkRefundReceived": {
      // Not refused on a closed Expense: closing may leave a Refund still expected (FUNCTIONAL §3.1).
      const found = findRefund(slice, command.refundId);
      if (!found.ok) return found;
      const { expense, refund } = found;
      if (!awaited(refund)) return reject("invalid_transition");
      if (!isDate(command.refundedOn)) return rejectField("refundedOn");
      if (command.amount !== undefined && !isPayment(command.amount)) return rejectField("amount");
      // A partial Refund is received for less than what is left of its Bill too: all of it back is a Return (O4). A
      // cancelled or returned amount may come back for more (A3).
      const bill = refund.reason === "partial" ? expense.bills.find((b) => b.id === refund.billId) : undefined;
      const others = bill && minus(refundedOf(expense, bill.id), refund.amount);
      if (bill?.amount && others && command.amount && !leaves(bill.amount, sum([others, command.amount]))) return rejectField("amount");
      return ok([{ type: "RefundReceived", refundId: refund.id, expenseId: expense.id, refundedOn: command.refundedOn, amount: command.amount ?? refund.amount }]);
    }
    case "CreateClaim": {
      const ids = command.billIds;
      if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) return rejectField("billIds");
      const found = [];
      for (const id of ids) {
        const one = claimableBill(slice, id, found[0]?.expense.fundId);
        if (!one.ok) return one;
        found.push(one);
      }
      const [first] = found as [(typeof found)[number]];
      const { claimantId, fundId } = first.expense;
      // One Claimant and one Fund per Claim (claimableBill holds each to the first's Fund): each Fund files as its own Claim.
      if (found.some(({ expense }) => expense.claimantId !== claimantId)) return reject("invalid_transition");
      return ok(ontoDraft(slice, claimantId, fundId, found.map(({ expense, bill }) => ({ billId: bill.id, expenseId: expense.id }))));
    }
    case "AddBill": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found"); // the loader scoped it: another Claimant's Claim is absent
      if (claim.status !== "draft") return reject("invalid_transition"); // draft edits only
      const found = claimableBill(slice, command.billId, claim.fundId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      if (expense.claimantId !== claim.claimantId) return reject("invalid_transition");
      return ok([{ type: "BillAddedToClaim", billId: bill.id, expenseId: expense.id, claimId: claim.id }]);
    }
    case "RemoveBill": {
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      if (found.bill.claim !== "draft") return reject("invalid_transition");
      return ok([{ type: "BillRemovedFromClaim", billId: found.bill.id, expenseId: found.expense.id }]);
    }
    case "DiscardClaim": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found");
      if (claim.status !== "draft") return reject("invalid_transition");
      return ok([
        ...Object.values(slice.expenses).flatMap((e) =>
          e.bills.filter((b) => b.claimId === claim.id).map((b): Event => ({ type: "BillRemovedFromClaim", billId: b.id, expenseId: e.id })),
        ),
        { type: "ClaimDiscarded", ...claimRef(claim) },
      ]);
    }
    case "AttachClaimForm": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found");
      if (claim.status !== "draft") return reject("invalid_transition");
      if (command.linesDigest !== linesDigest(slice, claim.id)) return reject("stale_form");
      return ok([{ type: "ClaimFormAttached", ...claimRef(claim), linesDigest: command.linesDigest, templates: command.templates }]);
    }
    case "SubmitClaim": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found");
      // A draft whose package was built (named), with a line: a draft always holds a Bill (D3), and one that holds none
      // however it was left so is never sent.
      if (claim.status !== "draft" || !claim.name) return reject("invalid_transition");
      if (!isDate(command.submittedOn)) return rejectField("submittedOn");
      const onIt = Object.values(slice.expenses).filter((e) => e.bills.some((b) => b.claimId === claim.id));
      if (!onIt.length) return reject("invalid_transition");
      // The form mailed shows the lines it was made from (design §6): any change since, by any path, sends it again first.
      // ponytail: a Claim with no form attached is not refused (no form to be stale); the claim page always attaches one.
      const now = linesDigest(slice, claim.id);
      if (command.formDigest !== undefined && (command.formDigest !== claim.formDigest || command.formDigest !== now)) return reject("stale_form");
      if (claim.formDigest && claim.formDigest !== now) return reject("stale_form");
      // A newer file not chosen on is never sent in its place, nor the first without the choice (owner P13): a recall brings one back.
      const newer = onIt.flatMap((e) => e.bills.filter((b) => b.claimId === claim.id && newerWaiting(b)).map((b) => b.id));
      if (newer.length) return { ok: false, reason: "invalid_transition", detail: "newer_file", billIds: newer };
      // Filing's over-coverage block holds for a Bill already on the draft too: a Same thing may have moved it there (W3).
      if (onIt.some(overCovered)) return { ok: false, reason: "invalid_transition", detail: "bills_exceed_payment" };
      // The last safety net (owner money rule: never claim the same money twice), whatever path lowered the Payment.
      const past = onIt.find((e) => claimedPast(e, (b) => b.claimId === claim.id));
      if (past) {
        const billIds = past.bills.filter((b) => b.claimId === claim.id).map((b) => b.id);
        return { ok: false, reason: "invalid_transition", detail: "over_payment", expenseId: past.id, billIds };
      }
      // And the duplicate guard, asked again as it was when each Bill went on: a pair may have formed since (owner money rule).
      const blocked = onIt.flatMap((e) => e.bills.filter((b) => b.claimId === claim.id && duplicateOf(slice, b.id)).map((b) => b.id));
      if (blocked.length) return { ...duplicateOf(slice, blocked[0]!)!, billIds: blocked };
      const { total } = claimView(slice, claim.id)!;
      // What each Bill paid more is sent for (S4), and what a line Claimed without a bill already claims of it (N17), is
      // fixed while the Claim stands, whatever its Expense does after.
      const paidMore = onIt.flatMap((e) =>
        e.bills.filter((b) => b.claimId === claim.id).flatMap((b): Event[] => {
          const { more, covered } = claimableOf(e, b);
          return [
            ...(more.paise ? [{ type: "PaidMoreSent" as const, billId: b.id, expenseId: e.id, amount: more }] : []),
            ...(covered.paise ? [{ type: "CoverSent" as const, billId: b.id, expenseId: e.id, amount: covered }] : []),
          ];
        }),
      );
      return ok(
        [...paidMore, { type: "ClaimSubmitted", ...claimRef(claim), name: claim.name, submittedOn: command.submittedOn, total }],
        // One call: reimb:claimed and the Claim field on its Bills' documents and its form (claims "Submitting a Claim").
        [claimTags(slice, claim.id, "reimb:claimed", { Claim: claim.name })],
      );
    }
    case "RecallClaim": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found");
      if (claim.status !== "submitted") return reject("invalid_transition"); // a reimbursed Claim is refused
      const bills = Object.values(slice.expenses).flatMap((e) => e.bills.map((b) => ({ e, b })));
      // One draft per Fund (C3): a draft of its Fund made since joins it, and goes once empty (D3).
      // Its Bills join first and it goes before this one turns draft, so two drafts of one Fund never exist at once.
      const other = Object.values(slice.claims ?? {}).find((c) => c.id !== claim.id && c.status === "draft" && c.claimantId === claim.claimantId && c.fundId === claim.fundId);
      const leftBills = bills.filter(({ b }) => b.claimId === claim.id && stillLeftOnClaim(b));
      const onIt = bills.filter(({ b }) => b.claimId === claim.id);
      const events: Event[] = [
        ...bills.filter(({ b }) => other && b.claimId === other.id).map(({ e, b }): Event => ({ type: "BillAddedToClaim", billId: b.id, expenseId: e.id, claimId: claim.id })),
        ...(other ? [{ type: "DraftClaimRemoved" as const, ...claimRef(other) }] : []),
        { type: "ClaimRecalled", ...claimRef(claim) },
        // A Bill left on it when its Expense closed (Don't claim it) is handled as on a draft: off it and cancelled.
        ...leftBills.flatMap(({ e, b }): Event[] => [
          { type: "BillRemovedFromClaim", billId: b.id, expenseId: e.id }, // off the Claim recalled (not yet a draft)
          ...cancelBill(e.id, b, "cancelled"),
        ]),
        // One returned after it was sent, a line only as sent, comes off: its expected Refund covers it, so refiled it would count twice.
        ...onIt.filter(({ b }) => b.cancelled).map(({ e, b }): Event => ({ type: "BillRemovedFromClaim", billId: b.id, expenseId: e.id })),
        // A partial Refund recorded while sent was claimed in full only because the Claim had gone: on a draft again, net (O4).
        ...onIt.flatMap(({ e, b }) =>
          partialsOn(e, b.id)
            .filter((r) => r.whileSent)
            .map((r): Event => ({ type: "RefundClaimedNet", refundId: r.id, expenseId: e.id })),
        ),
      ];
      // On an Expense a close kept open (D2), each cancelled left Bill's part is written off with its own close's reason, as
      // that close wrote off the rest, but never more than is open: a gap a later correction made stays a mismatch
      // (expense-tracking "Keep it, then a gap reopens"). Each left Bill's document loses reimb:claimed as its close would
      // have retagged it.
      // Lines Claimed without a bill back on a draft are lowerable again (N17): what the Bills now cover of them is lowered, as
      // an attach to a draft lowers it, and listed, so the draft never asks more than the Payment (filing refuses that).
      const recalled = events.reduce(apply, slice);
      const lowered = [...new Set(onIt.filter(({ b }) => isLeftover(b) && !b.cancelled).map(({ e }) => e.id))].flatMap((id) =>
        takeOff(recalled.expenses[id]!, notLowered(recalled.expenses[id]!), { leftoversOnly: true }),
      );
      events.push(...lowered);
      const after = lowered.reduce(apply, recalled);
      const writeOffs = [...new Set(leftBills.map(({ e }) => e.id))].map((id) =>
        writtenOffAndRetagged(
          after.expenses[id]!,
          // Its limit read after RefundClaimedNet: a partial Refund recorded while sent is net now, so never write off what it covers.
          leftBills.filter(({ e }) => e.id === id).map(({ b }) => ({ reason: b.leftOnClaim!, upTo: claimableOf(after.expenses[id]!, b).amount!, bills: [b] })),
        ),
      );
      return ok(
        [...events, ...writeOffs.flatMap((w) => w.events)],
        // Back to reimb:ready; the Claim field stays (claims "Recall").
        [claimTags(slice, claim.id, "reimb:ready"), ...writeOffs.flatMap((w) => w.jobs)],
      );
    }
    case "MarkReimbursed": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found");
      if (claim.status !== "submitted") return reject("invalid_transition");
      if (!isDate(command.reimbursedOn)) return rejectField("reimbursedOn");
      const { lines, total } = claimView(slice, claim.id)!;
      if (command.amount !== undefined && (!isPayment(command.amount) || command.amount.currency !== total.currency)) return rejectField("amount");
      const events: Event[] = lines.map((line) => ({ type: "BillReimbursed", billId: line.billId, expenseId: line.expenseId, claimId: claim.id, amount: line.amount }));
      events.push({ type: "ClaimReimbursed", ...claimRef(claim), reimbursedOn: command.reimbursedOn, received: command.amount ?? total });
      return ok(events, [claimTags(slice, claim.id, "reimb:reimbursed")]);
    }
    case "MarkAsPayback": {
      const expense = own(slice.expenses, command.expenseId);
      if (!expense) return reject("not_found");
      // Only for a Bill another Claimant holds too, when neither side is a Payback (PB6).
      const peers = expense.bills.flatMap((b) => slice.peers?.[b.id] ?? []);
      if (expense.payback || expense.draft || expense.closedReason || !peers.length || peers.some((p) => p.payback)) return reject("invalid_transition");
      const p = asPayback(slice, expense, slice.newIds[0]!);
      // With no payee the mark clears the Orderer: a Payback's Orderer is its payee, and the paybacks spec offers the mark without one.
      const was = expense.ordererId ?? null;
      return ok([...p.added, { type: "MarkedAsPayback", expenseId: expense.id, ordererId: p.changes.ordererId ? p.changes.ordererId.to : was, was }]);
    }
    case "UndoMarkAsPayback": {
      const expense = own(slice.expenses, command.expenseId);
      if (!expense) return reject("not_found");
      // ponytail: a payment logged as a payback from the start (ExpenseLogged.payback) reads the same as one MarkAsPayback
      // marked, so this Undo takes both; no screen logs a payback today. A marked-by field if one ever does.
      if (!expense.payback || expense.closedReason) return reject("invalid_transition");
      if (expense.bills.some((b) => b.paybackOffered)) return { ...reject("invalid_transition"), detail: "offered" };
      // A sent line never changes: the claim pack names the person paid back (r3 5).
      const sent = expense.bills.filter(locked);
      if (sent.length) return { ok: false, reason: "locked", detail: "claimed", billIds: sent.map((b) => b.id) };
      if (expense.bills.some((b) => (slice.peers?.[b.id] ?? []).some((p) => p.merged))) return { ...reject("invalid_transition"), detail: "linked" };
      return ok([{ type: "PaybackMarkUndone", expenseId: expense.id, ordererId: expense.paybackWas ?? null }]);
    }
    case "OfferPaybackLink": {
      const payback = holderOf(slice, command.billId);
      const bill = payback?.bills.find((b) => b.id === command.billId);
      const peers = bill ? (slice.peers?.[bill.id] ?? []) : [];
      if (!payback || !bill || bill.cancelled || !peers.length) return reject("not_found");
      // Never to a colleague who is the Payback too, nor again once linked, nor where a third Claimant holds a copy.
      if (!payback.payback || payback.draft || payback.closedReason || bill.paybackOffered || !oneColleague(peers) || peers.some((p) => p.payback || p.merged)) return reject("invalid_transition");
      // A share on a sent Claim would be cleared by the yes, and a sent line never changes (owner, 15 Dec 2026): recall it first.
      if (locked(bill) && shareOf(bill)) return reject("locked");
      return ok([{ type: "PaybackOffered", billId: bill.id, expenseId: payback.id }]);
    }
    case "WithdrawPaybackOffer": {
      const payback = holderOf(slice, command.billId);
      const bill = payback?.bills.find((b) => b.id === command.billId);
      if (!payback || !bill) return reject("not_found");
      if (!bill.paybackOffered) return reject("invalid_transition");
      if (actor.claimantId !== payback.claimantId) return reject("forbidden"); // only the payer, never an admin for them
      return ok([{ type: "PaybackOfferCleared", billId: bill.id, expenseId: payback.id, reason: "withdrawn" }]);
    }
    case "AnswerPaybackLink": {
      const mine = holderOf(slice, command.billId);
      const bill = mine?.bills.find((b) => b.id === command.billId);
      const payback = slice.partner ? holderOf(slice, slice.partner) : undefined;
      const into = payback?.bills.find((b) => b.id === slice.partner);
      // The offered Bill reaches the slice only while it is offered to this Bill's Claimant (the shell's gate).
      if (!mine || !bill || !payback || !into || payback.claimantId === mine.claimantId || !into.paybackOffered) return reject("not_found");
      if (actor.claimantId !== mine.claimantId) return reject("forbidden"); // the colleague answers for their own books (PB1)
      const payee = slice.people?.persons.find((p) => p.id === payback.ordererId);
      if (command.answer === "no") return ok([{ type: "PaybackOfferCleared", billId: into.id, expenseId: payback.id, reason: "declined" }]);
      if (command.answer !== "yes") return rejectField("answer");
      // Only the paid-back purchase joins the Payback (PB3); the Payback must still be open, and no third Claimant hold a copy.
      if (!payback.payback || payback.draft || payback.closedReason || into.cancelled || !oneColleague(slice.peers?.[into.id] ?? [])) return reject("invalid_transition");
      if (!linkable(mine, bill)) return reject("invalid_transition");
      // The payer's share on a sent Claim is never cleared: a sent line never changes (owner, 15 Dec 2026), as UndoPaybackLink.
      // The colleague's copy is on no Claim (linkable); a payer's sent copy without a share stays as sent, and links.
      if (locked(into) && shareOf(into)) return reject("locked");
      const kept = into.paperlessId === null && bill.paperlessId !== null;
      // The payer's Bill had no document, so every value it holds is the payer's own, never read: once it holds the
      // document they count as confirmed, so no Reading of it ever overwrites them (stricter than the colleague's own
      // confirmations, whose values are not carried: a flag never sits on a value nobody confirmed).
      const payers = kept ? BILL_FIELDS.filter((f) => valueOf(into, f) !== null && !into.confirmed?.includes(f)) : [];
      return ok(
        [
          { type: "PaybackOfferCleared", billId: into.id, expenseId: payback.id, reason: "linked" },
          // A stale offer on the colleague's own copy, cleared so an undo cannot bring it back.
          ...(bill.paybackOffered ? [{ type: "PaybackOfferCleared" as const, billId: bill.id, expenseId: mine.id, reason: "linked" as const }] : []),
          // One paid it all (owner, 15 Dec 2026): every share on the bill is cleared, so the payer claims the whole bill.
          ...[[payback, into] as const, [mine, bill] as const].flatMap(([e, b]): Event[] => (b.share ? [{ type: "BillShareSet", billId: b.id, expenseId: e.id, share: null, was: b.share }] : [])),
          { type: "BillMerged", billId: bill.id, expenseId: mine.id, intoBillId: into.id },
          ...(kept ? [{ type: "DocumentKept" as const, billId: into.id, expenseId: payback.id, fromBillId: bill.id, paperlessId: bill.paperlessId! }] : []),
          ...(payers.length ? [{ type: "FieldsConfirmed" as const, billId: into.id, expenseId: payback.id, fields: payers }] : []),
          { type: "PaybackLinked", expenseId: mine.id, paybackExpenseId: payback.id, claimantId: mine.claimantId },
          // The payee no one was linked to is the colleague who said yes (owner Q5).
          ...(payee && !payee.claimantId ? [{ type: "PersonLinked" as const, personId: payee.id, name: payee.name, claimantId: mine.claimantId, expenseId: mine.id }] : []),
        ],
        // Their Expense closes, so its documents lose their reimb:* tags as any close's do. ponytail: a kept document is
        // the Payback's Bill's now and is retagged with it too; its tags as the Payback's are open (tasks 5.6).
        [{ name: "paperless.setTags", data: { expenseId: mine.id, ...CLOSE_TAGS } }],
      );
    }
    case "UndoPaybackLink": {
      const named = holderOf(slice, command.billId)?.bills.find((b) => b.id === command.billId);
      if (!named) return reject("not_found");
      const other = slice.partner ? holderOf(slice, slice.partner)?.bills.find((b) => b.id === slice.partner) : undefined;
      // The colleague's merged copy, whichever side the Actor named.
      const merged = named.paidBackInto ? named : other?.paidBackInto === named.id ? other : undefined;
      const colleague = merged && holderOf(slice, merged.id);
      // Wherever the Payback's Bill is now: the payer may have moved it since.
      const holder = merged?.paidBackInto ? holderOf(slice, merged.paidBackInto) : undefined;
      const into = holder?.bills.find((b) => b.id === merged?.paidBackInto);
      if (!merged || !colleague?.paidBackBy || !holder || !into) return reject("invalid_transition");
      // Only the two Claimants of the link, never an admin for them (as an answer).
      if (actor.claimantId !== colleague.claimantId && actor.claimantId !== holder.claimantId) return reject("forbidden");
      if (locked(into)) return reject("locked"); // on a submitted Claim: recall it first (Unlocked by recall)
      // Nothing else the payer did to their side since refuses it: the colleague can always get their Expense back (PB1).
      // ponytail: a document the Payback's Bill shares with the merged copy came from it (DocumentKept); store which if
      // two uploads ever share one Paperless document.
      const returned = into.paperlessId !== null && into.paperlessId === merged.paperlessId;
      return ok(
        [
          ...offDraft(holder.id, onDraftClaim([into])), // shared again, so it may not stay on a Claim
          ...(returned ? [{ type: "DocumentReturned" as const, billId: into.id, expenseId: holder.id, fromBillId: merged.id, paperlessId: into.paperlessId! }] : []),
          { type: "BillMergeUndone", billId: merged.id, expenseId: colleague.id, intoBillId: into.id, ...(into.cancelled && { claimable: true as const }) },
          { type: "PaybackLinkUndone", expenseId: colleague.id, paybackExpenseId: colleague.paidBackBy, claimantId: colleague.claimantId },
        ],
        // The yes's retag mirrored: their Expense is open again and off every Claim (PB3), so its documents are reimb:ready.
        [{ name: "paperless.setTags", data: { expenseId: colleague.id, addTags: ["reimb:ready"], removeTags: ["reimb:claimed", "reimb:reimbursed"] } }],
      );
    }
    case "KeepWhich": {
      if (command.keep !== command.billId && command.keep !== command.otherId) return rejectField("keep");
      const kept = holderOf(slice, command.keep);
      const closing = holderOf(slice, command.keep === command.billId ? command.otherId : command.billId);
      if (!kept || !closing) return reject("not_found"); // a Ledger line, or another Claimant's Bill the Actor does not reach
      if (!slice.warned) return reject("invalid_transition"); // no open Possible duplicate: answered "Different", or none
      // A Move's invoice and the leftover No bill of the Order it left: closing either Expense would drop the other's purchase.
      // The answer is on the Order: undo its close-out (UndoCloseOrder), so the leftover goes and the Order waits again.
      const [a, b] = [command.billId, command.otherId].map((id) => holderOf(slice, id)?.bills.find((x) => x.id === id));
      const movedOffLeftover = (m?: BillState, l?: BillState) => !!m?.movedOff && !!l && isLeftover(l) && holderOf(slice, l.id)?.id === m.movedOff;
      if (movedOffLeftover(a, b) || movedOffLeftover(b, a)) return { ...reject("invalid_transition"), detail: "undo_close_out" };
      const decided = keepWhich(slice, kept, closing);
      // A refusal says whether keeping the other one would be taken.
      return decided.ok || !keepWhich(slice, closing, kept).ok ? decided : { ...decided, keepOther: true };
    }
    case "UndoKeepWhich": {
      const closed = own(slice.expenses, command.expenseId);
      if (!closed) return reject("not_found");
      const kept = closed.duplicateOf ? own(slice.expenses, closed.duplicateOf) : undefined;
      if (closed.closedReason !== "duplicate" || !kept || kept.draft || kept.closedReason) return reject("invalid_transition");
      // Refused once anything later depends on what it did: the kept Expense's Payment corrected (reopened, this one would
      // count the purchase again); a Bill it moved, or one it merged into, moved off the kept Expense, cancelled or returned,
      // with money back on it or in a Payback link since, or a moved one another duplicate's copy is merged into; or on a
      // submitted or reimbursed Claim (recall it first), as UndoPaybackLink.
      if ((kept.amount?.paise ?? null) !== (closed.duplicateKeptPaid?.paise ?? null)) return reject("invalid_transition");
      const moved = Object.values(slice.expenses).flatMap((e) => e.bills.filter((b) => b.movedFrom === closed.id).map((b) => ({ e, b })));
      if (moved.length !== closed.duplicateMoved) return reject("invalid_transition"); // one moved on (its movedFrom cleared)
      const incoming = new Set(Object.values(slice.expenses).flatMap((e) => e.bills.flatMap((b) => (b.mergedInto ? [b.mergedInto] : []))));
      if (moved.some(({ b }) => incoming.has(b.id))) return reject("invalid_transition");
      const merged = closed.bills.filter((b) => b.mergedInto);
      const into = merged.map((m) => ({ e: holderOf(slice, m.mergedInto!), b: holderOf(slice, m.mergedInto!)?.bills.find((b) => b.id === m.mergedInto) }));
      const since = ({ e, b }: { e?: ExpenseState; b?: BillState }) => !e || !b || e.id !== kept.id || b.cancelled || stays(e, b) || paybackLinked(slice, b);
      if ([...moved, ...into].some(since)) return reject("invalid_transition");
      if ([...moved, ...into].some(({ b }) => locked(b!))) return reject("locked");
      return ok([
        ...moved.flatMap(({ b }): Event[] => [
          // On a Draft Claim the closed Expense does not fit (it went on one since), it comes off first.
          ...(b.claim === "draft" && draftMisfit(closed, draftFundOf(slice, b, closed)) ? offDraft(kept.id, [b]) : []),
          { type: "BillMoveFromDuplicateUndone", billId: b.id, fromExpenseId: kept.id, toExpenseId: closed.id },
        ]),
        ...merged.map((b): Event => ({ type: "BillMergeAsDuplicateUndone", billId: b.id, expenseId: closed.id, intoBillId: b.mergedInto! })),
        // "Same payment"'s Payment proofs go back with it.
        ...(kept.proofs ?? []).filter((p) => p.movedFrom === closed.id).map((p): Event => ({ type: "ProofMoveFromDuplicateUndone", paperlessId: p.paperlessId, fromExpenseId: kept.id, toExpenseId: closed.id })),
        { type: "DuplicateReopened", expenseId: closed.id, keptExpenseId: kept.id },
      ]);
    }
    case "DeleteExpense": {
      // A deleted Expense never reaches here: the loader leaves it out (not_found).
      const expense = own(slice.expenses, command.expenseId);
      if (!expense) return reject("not_found");
      // A Payback link either way: paid back into one, its own Bill offered or merged into, or a colleague's offer to it.
      const payback = !!expense.paidBackBy || expense.bills.some((b) => slice.peers?.[b.id]?.some((p) => p.offered));
      const tied = tiedUp(slice, expense, payback);
      if (tied) return tied;
      if (expense.duplicateOf) return { ok: false, reason: "invalid_transition", detail: "same_thing" };
      // A part that was a payment of its own would be lost with it (r3 2): its joined parts come off first, as for Close.
      const joined = joinedParts(expense);
      if (joined) return joined;
      // Postgres keeps each of its documents taken, so Intake never logs one again while the Expense could still come back.
      const documents: DeletedDocument[] = [
        ...expense.bills
          .filter((b) => b.paperlessId !== null)
          .map((b): DeletedDocument => ({
            paperlessId: b.paperlessId!,
            billId: b.id,
            ways: [...(movable(expense, b) ? (["move"] as const) : []), ...(b.autoAttach && !attachRefusal(slice, expense, b) ? (["undo_attach"] as const) : [])],
          })),
        ...(expense.proofs ?? []).map((p): DeletedDocument => ({ paperlessId: p.paperlessId, ways: [] })),
      ];
      const parts = (expense.parts ?? []).map((p) => p.id); // they go with it, and come back with its Undo
      return ok(
        [...offDraft(expense.id, expense.bills), { type: "ExpenseDeleted", expenseId: expense.id, ...(documents.length && { fromDocument: documents }), ...(parts.length && { parts }) }],
        [
          { name: "paperless.setTags", data: { expenseId: expense.id, addTags: ["inbox"], removeTags: CLOSE_TAGS.removeTags, clearFields: true } },
          // A document refused as the same file as one of its Bills is held no longer: Intake takes it in now.
          ...(slice.parked ?? []).map((paperlessId): Job => ({ name: "intake", data: { paperlessId, attempt: 1 } })),
        ],
      );
    }
    case "UndoDeleteExpense": {
      const expense = own(slice.expenses, command.expenseId);
      if (!expense) return reject("not_found");
      if (!expense.deleted) return reject("invalid_transition");
      // Its money counts in the payment it is a part of: brought back here, it would count twice (D3).
      if (expense.partOf) return { ...reject("invalid_transition"), detail: "part", expenseId: expense.partOf };
      // One file never sits on two live Bills: another holds one of its files now (Intake took it after the delete).
      if (slice.sameFile) return { ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [slice.sameFile] };
      // Out of the inbox, Dues' fields written again. A closed one's documents carry no reimb:* tag (CLOSE_TAGS); else each
      // live Bill's is reimb:ready again, as nothing of it is on a Claim, and a cancelled one's carries none.
      // ponytail: which reimb:* tag each document had before is not kept; a Claim's write-back sets it again when it goes on one.
      const cancelled = expense.bills.filter((b) => b.cancelled && b.paperlessId !== null);
      const jobs: Job[] = expense.closedReason
        ? [{ name: "paperless.setTags", data: { expenseId: expense.id, addTags: [], removeTags: ["inbox"] } }]
        : [
            { name: "paperless.setTags", data: { expenseId: expense.id, ...READY_TAGS, ...(cancelled.length && { exceptBillIds: cancelled.map((b) => b.id) }) } },
            ...cancelled.map((b): Job => ({ name: "paperless.setTags", data: { billId: b.id, paperlessId: b.paperlessId!, addTags: [], removeTags: ["inbox"] } })),
          ];
      const restored: Event = { type: "ExpenseRestored", expenseId: expense.id };
      if (!expense.byMoveOf) return ok([restored], jobs);
      // Removed by the Move of its bill (owner N8): the bill comes back with it, as MoveBill would bring it, so its Payment is
      // never left to claim again without a bill. Refused while the bill is sent, or once it is gone.
      const moved = findBill(slice, expense.byMoveOf);
      const billIds = [expense.byMoveOf];
      if (!moved.ok && moved.reason === "locked") return { ...reject("invalid_transition"), detail: "claimed", billIds };
      if ((!moved.ok && moved.reason === "not_found") || (moved.ok && moved.bill.cancelled)) return { ...reject("invalid_transition"), detail: "bill_gone", billIds };
      if (!moved.ok) return moved; // its Expense closed since: the Move back would be refused too
      // Money back on it (a partial Refund) keeps it on its Expense (stays): no Move back, so no Undo.
      if (stays(moved.expense, moved.bill)) return { ...reject("invalid_transition"), detail: "money_back", billIds };
      const back = decideOne(apply(slice, restored), { type: "MoveBill", billId: moved.bill.id, toExpenseId: expense.id }, actor, now);
      if (!back.ok) return back;
      // The order confirmations that went with it come back too, from wherever they are after the move back (the shell
      // loads their holder): one the move back already returned (its holder went too, leftBehind) is not returned twice.
      // ponytail: one a later Same payment moved on (movedFrom rewritten) is not followed; it stays there.
      const backed = back.events.reduce(apply, apply(slice, restored));
      const orders = Object.values(backed.expenses).flatMap((e) =>
        (e.proofs ?? []).filter((p) => p.order && p.movedFrom === expense.id).map((p): Event => ({ type: "OrderConfirmationMoveUndone", paperlessId: p.paperlessId, fromExpenseId: e.id, toExpenseId: expense.id })),
      );
      return ok([restored, ...back.events, ...orders], [...jobs, ...back.jobs]);
    }
    case "AnswerSamePayment": {
      const asker = own(slice.expenses, command.expenseId);
      if (!asker) return reject("not_found");
      const other = asker.samePaymentAs ? own(slice.expenses, asker.samePaymentAs) : undefined;
      // Asked only while both are open: an earlier "same" closed one of them (its Undo asks again).
      if (!other || asker.draft || asker.closedReason || other.draft || other.closedReason) return reject("invalid_transition");
      if (command.answer === "different") return ok([{ type: "SamePaymentDeclined", expenseId: asker.id, otherId: other.id }]);
      if (command.answer !== "same") return rejectField("answer");
      // The one whose amount couldn't be read closes when only one couldn't; else the one asking.
      const closing = !other.amount && asker.amount ? other : asker;
      const kept = closing === asker ? other : asker;
      const decided = keepWhich(slice, kept, closing);
      // A refusal says whether keeping the other one would be taken, as KeepWhich's does.
      if (!decided.ok) return keepWhich(slice, closing, kept).ok ? { ...decided, keepOther: true } : decided;
      const proofs = (closing.proofs ?? []).map((p): Event => ({ type: "ProofMovedFromDuplicate", paperlessId: p.paperlessId, fromExpenseId: closing.id, toExpenseId: kept.id }));
      return ok([...proofs, ...decided.events]);
    }
    case "AnswerMerge": {
      const payment = own(slice.expenses, command.expenseId);
      if (!payment) return reject("not_found");
      if (!payment.mergeWith?.length || payment.draft || payment.closedReason) return reject("invalid_transition");
      if (command.answer !== "merge" && command.answer !== "separate") return rejectField("answer");
      const answered: Event = { type: "MergeAnswered", expenseId: payment.id, answer: command.answer, expenseIds: payment.mergeWith };
      if (command.answer === "separate") return ok([answered]);
      // Each invoice-only Expense as it was offered: its one Bill moves here and it goes with it (leftBehind), each move
      // seeing the one before; the offer no longer holding, or anything else (a payment proof since) merges nothing.
      const changed = { ...reject("invalid_transition"), detail: "changed" } as const;
      if (!mergeHolds(slice, payment)) return changed;
      // The bill this payment still waits for is these invoices: used up first, as an attach uses it (takeOff), so the
      // moves land beside nothing waiting.
      const events: Event[] = payment.bills.filter(awaitsDocument).flatMap((b) => cancelBill(payment.id, b, "used_up"));
      let at = events.reduce(apply, slice);
      let used = 0; // new ids the moves took for the Fund drafts they made, as CloseExpense's moves
      const jobs: Job[] = [];
      for (const id of payment.mergeWith) {
        const bill = own(at.expenses, id)!.bills.find((b) => !b.cancelled)!; // its one, as mergeHolds found
        const moved = settled(at, decideOne({ ...at, newIds: slice.newIds.slice(used) }, { type: "MoveBill", billId: bill.id, toExpenseId: payment.id }, actor, now), actor);
        if (!moved.ok) return moved;
        if (!moved.events.some((e) => e.type === "ExpenseDeleted" && e.expenseId === id)) return changed;
        used += moved.events.filter((e) => e.type === "ClaimCreated").length;
        events.push(...moved.events);
        // Its document's Expense ID is written back as this payment's by decide (documentJobs).
        jobs.push(...moved.jobs);
        at = moved.events.reduce(apply, at);
      }
      return ok([...events, answered], jobs);
    }
    case "UndoAttach":
    case "MoveAttach": {
      const expense = holderOf(slice, command.billId);
      const bill = expense?.bills.find((b) => b.id === command.billId);
      if (!expense || !bill) return reject("not_found");
      const refused = attachRefusal(slice, expense, bill);
      if (refused) return refused;
      const attach = bill.autoAttach!;
      const paperlessId = bill.paperlessId!;
      // The document with the values the Bill holds now.
      const doc = { ...docOf(bill), billDate: bill.billDate! };

      if (command.type === "UndoAttach") {
        // Never linked to nothing: its own invoice-only Expense, as Intake logs a bill that matches nothing (W4).
        const [expenseId, billId] = slice.newIds as [string, string];
        return ok(
          [
            ...attachUndone(slice, expense, bill, { expenseId, billId }, null),
            {
              type: "ExpenseLogged",
              expenseId,
              claimantId: expense.claimantId, // the Expense's owner, whoever undoes it (an admin included)
              kind: attach.unmatched.kind,
              amount: bill.amount,
              paidOn: bill.billDate,
              payee: null,
              vendor: bill.vendor ?? null,
              payback: false,
              orderRef: attach.unmatched.orderRef,
              whatFor: null,
              fundId: (slice.links ?? NO_LINKS).fallback.fundId,
              purposeId: (slice.links ?? NO_LINKS).fallback.purposeId,
              paymentMethodId: null,
              upiRef: null,
              notes: null,
              source: "document",
            },
            { type: "BillAdded", billId, expenseId, amount: bill.amount, fulfilledOn: bill.billDate, description: null, fromBillId: null, ...doc },
          ],
          [readyJob(billId, paperlessId)],
        );
      }
      const target = moveTarget(slice, expense, command.toExpenseId);
      if ("ok" in target) return target;
      // Another open Expense whose Open amount is known (a Payment, every live Bill's amount), so any over is reported.
      const derived = deriveExpense(target);
      if (!derived.openAmount || derived.status !== "open") return reject("invalid_transition");
      const total = bill.amount!;
      // By Intake's rules (AddBillToEntry, attachDocument), else an extra Bill.
      const entry = entryTaking(target);
      const placed = entry
        ? [ontoEntry(target, entry, total, doc)]
        : fitsAmount(target, total)
          ? attachDocument(target, total, doc, slice.newIds[0]!)
          : [{ type: "BillAdded" as const, billId: slice.newIds[0]!, expenseId: target.id, amount: total, fulfilledOn: doc.billDate, description: null, fromBillId: null, ...doc }];
      // Any over it reports is a Mismatch, as for any over-covered Expense: filing is not blocked (owner Q6, 14 Dec 2026).
      const landed = placed.at(-1) as Extract<Event, { type: "BillAdded" | "BillDocumentAttached" }>;
      const orderRef = attach.unmatched.orderRef;
      const saves: Event[] = orderRef && !target.orderRef ? [{ type: "OrderRefSaved", expenseId: target.id, orderRef }] : [];
      const to = { expenseId: target.id, billId: landed.billId };
      const after = [...attachUndone(slice, expense, bill, to, null), ...placed, ...saves].reduce(apply, slice);
      const over = overOf(after.expenses[target.id]!);
      // Landed over the Payment or as an extra Bill, it may still be the first Expense's purchase: marked with the Expense it
      // left, so a leftover No bill claimed there later warns as a Possible duplicate. A Move that fits is not marked.
      const extra = !entry && !fitsAmount(target, total);
      const attached: Event[] = over || extra ? [...placed.slice(0, -1), { ...landed, movedOff: expense.id }] : placed;
      // An entry on a Draft Claim keeping its own amount stays in paperless's Inbox for review, as from Intake.
      const held = landed.type === "BillDocumentAttached" && landed.differs;
      // It teaches the payment it lands on as a Check's Move does (SPEC-people §3), after the move itself.
      const learned = aliasLearned(slice, target, bill, command.always === true);
      return ok([...attachUndone(slice, expense, bill, to, over), ...attached, ...saves, ...learned], held ? [] : [readyJob(landed.billId, paperlessId)]);
    }
    case "FindNewerFile": {
      if (actor.via !== "intake") return reject("forbidden");
      if (!Number.isSafeInteger(command.paperlessId) || command.paperlessId <= 0) return rejectField("paperlessId");
      if (typeof command.checksum !== "string" || !/^[0-9a-f]{64}$/i.test(command.checksum)) return rejectField("checksum");
      if (!Number.isSafeInteger(command.version) || command.version <= 0) return rejectField("version");
      const checksum = command.checksum.toLowerCase();
      // The Bill that holds the document: never a copy merged into it, which shares its document.
      const found = Object.values(slice.expenses).flatMap((e) => e.bills.filter((b) => b.paperlessId === command.paperlessId && !b.mergedInto && !b.paidBackInto).map((b) => ({ e, b })))[0];
      if (!found) return reject("not_found"); // not a Bill's document, or not this Claimant's
      const { e, b } = found;
      // Nothing to choose: the file it holds, the newer file already raised or set aside, or a Bill no Claim will ever take.
      // A draft Expense's Bill is raised like any other: it may go on a Claim once the Expense is finished.
      // ponytail: a third file added while a chosen one is being read is not raised; the package refuses it (file_changed).
      if ([b.checksum, b.newer?.checksum, b.setAside].includes(checksum) || b.reread || b.cancelled || e.deleted || (e.closedReason && !locked(b))) return ok([]);
      const off: Event[] = b.claim === "draft" ? [{ type: "BillRemovedFromClaim", billId: b.id, expenseId: e.id }] : [];
      return ok([...off, { type: "NewerFileFound", billId: b.id, expenseId: e.id, paperlessId: command.paperlessId, newer: { checksum, version: command.version, ...(off.length && { offDraft: true as const }) } }]);
    }
    case "UseNewerFile": {
      const found = billById(slice, command.billId);
      if (!found) return reject("not_found");
      const { e: expense, b: bill } = found;
      if (expense.closedReason || !bill.newer || bill.newer.refused || bill.reread || bill.paperlessId === null) return reject("invalid_transition");
      if (locked(bill)) return reject("locked"); // on a sent Claim: Recall that Claim first
      // The same-file rule (document-intake "Same file twice"): another live Bill of the Claimant's holds that file already.
      if (slice.sameFile) return { ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [slice.sameFile] };
      // Back on a draft by a recall since it was found: off it again while the newer file is read.
      const off: Event[] = bill.claim === "draft" ? [{ type: "BillRemovedFromClaim", billId: bill.id, expenseId: expense.id }] : [];
      return ok([...off, { type: "NewerFileUsed", billId: bill.id, expenseId: expense.id, paperlessId: bill.paperlessId }], [{ name: "intake", data: { paperlessId: bill.paperlessId, attempt: 1 } }]);
    }
    case "KeepFirstFile": {
      // Also on a sent Claim, where the first file stays whatever is chosen, and for a newer file Dues did not use: it ends the item.
      const found = billById(slice, command.billId);
      if (!found) return reject("not_found");
      const { e, b } = found;
      if (!b.newer || b.reread || b.paperlessId === null) return reject("invalid_transition");
      return ok([{ type: "NewerFileKept", billId: b.id, expenseId: e.id, paperlessId: b.paperlessId, checksum: b.newer.checksum }]);
    }
    case "ReadNewerFile": {
      if (actor.via !== "intake") return reject("forbidden");
      const found = billById(slice, command.billId);
      if (!found) return reject("not_found");
      const { e: expense, b: bill } = found;
      const { newer, paperlessId } = bill;
      if (!bill.reread || !newer || paperlessId === null) return reject("invalid_transition");
      const base = { billId: bill.id, expenseId: expense.id, paperlessId, checksum: newer.checksum };
      // Its Expense closed or deleted since it was chosen: the read ends and the first file stays, so nothing waits on it.
      if (expense.deleted || expense.closedReason || bill.cancelled) return ok([{ type: "NewerFileKept", ...base }]);
      const refused = (r: NewerFileRefusal): Decision => ok([{ type: "NewerFileRefused", ...base, refused: r }]);
      if (command.tooBig) return refused({ why: "too_big" }); // no smaller copy comes from reading it again
      // The same-file rule again: another Bill of theirs may have taken that file since it was chosen.
      if (slice.sameFile) return refused({ why: "same_file", billId: slice.sameFile });
      const { type: _, billId: _b, tooBig: _t, ...values } = command;
      const read: Event = { type: "NewerFileRead", ...base, version: newer.version };
      if (!BILL_FIELDS.some((f) => values[f] !== undefined)) return ok([read]); // nothing read: the first file's values stay, unconfirmed, for review
      // A bill already claimed (a Ledger line the guard blocks on, the shell's read of the values as read): never taken,
      // so it is never claimed twice. An admin's say-so lifts only the lines it was said for (DifferentFor).
      if (own(slice.duplicates ?? {}, bill.id)?.includes("ledger")) return refused({ why: "claimed" });
      // Read as a new bill's: on the newer file, nothing confirmed, so every value read goes on the Bill.
      const revised = decideOne(apply(slice, read), { type: "ReviseExtraction", billId: bill.id, ...values }, actor, now);
      if (revised.ok) return ok([read, ...revised.events], [...revised.jobs]);
      if (revised.reason === "blocked_duplicate") return refused({ why: revised.blocker === "file" ? "same_file" : "claimed", ...(revised.billIds?.[0] && { billId: revised.billIds[0] }) });
      // Values Books will not take otherwise (a check): the newer file with the first file's values, unconfirmed, for review.
      return ok([read]);
    }
    case "AcknowledgeNotice": {
      // An admin's "different bill" Notice (owner P5a), and another Claimant's "different bills" (owner, 28 Dec), are said
      // also once the Bill is on a sent Claim: they change nothing there.
      const held = billById(slice, command.billId);
      if (command.pair !== undefined) return held && slice.saidDifferent ? ok([{ type: "NoticeAcknowledged", billId: held.b.id, expenseId: held.e.id, pair: command.pair }]) : reject("invalid_transition");
      if (held?.b.differentNotice && command.paperlessId === undefined && !held.b.autoAttach?.notice)
        return ok([{ type: "NoticeAcknowledged", billId: held.b.id, expenseId: held.e.id, different: true }]);
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      if (command.paperlessId !== undefined) {
        if (!Number.isInteger(command.paperlessId)) return rejectField("paperlessId");
        if (!slice.sameFileNotices?.includes(command.paperlessId)) return reject("invalid_transition");
        return ok([{ type: "NoticeAcknowledged", billId: found.bill.id, expenseId: found.expense.id, paperlessId: command.paperlessId }]);
      }
      // An auto-attach's Notice first; else the pick's (an admin picked another holder's copy to claim it).
      if (!found.bill.autoAttach?.notice && found.bill.pickNotice) return ok([{ type: "NoticeAcknowledged", billId: found.bill.id, expenseId: found.expense.id, notice: "pick" }]);
      if (!found.bill.autoAttach?.notice) return reject("invalid_transition");
      return ok([{ type: "NoticeAcknowledged", billId: found.bill.id, expenseId: found.expense.id }]);
    }
    case "NameBillFiles": {
      const claim = own(slice.claims ?? {}, command.claimId);
      if (!claim) return reject("not_found");
      // The files exist only for a draft: a sent Claim's names went with it (Take back makes it a draft again).
      if (claim.status !== "draft") return reject("invalid_transition");
      if (!Array.isArray(command.names) || !command.names.length || new Set(command.names.map((n) => n?.billId)).size !== command.names.length) return rejectField("names");
      if (command.linesDigest !== linesDigest(slice, claim.id)) return reject("stale_form");
      const view = claimView(slice, claim.id)!;
      const billOf = new Map(view.lines.map((l) => [l.billId, slice.expenses[l.expenseId]!.bills.find((b) => b.id === l.billId)!]));
      for (const { billId, name } of command.names) {
        const bill = billOf.get(billId);
        if (!bill || bill.kind === "no_bill") return reject("invalid_transition");
        if (name !== null && (typeof name !== "string" || !name.trim() || name.length > FILE_NAME_MAX)) return rejectField("fileName");
      }
      const to = new Map(command.names.map((n) => [n.billId, n.name]));
      // The build's rule on the Claim's lines after it. The Fund's pattern only names files no one named, which take a
      // number rather than clash, so the default stands in for it here.
      const lines = view.lines.map(({ billId, expenseId, amount, remark }) => {
        const e = slice.expenses[expenseId]!;
        const b = billOf.get(billId)!;
        const facts = { ...b, billId, amount, remark, whatFor: e.whatFor, paidOn: e.paidOn, vendor: b.vendor ?? e.vendor ?? null, payee: e.payee, payback: e.payback === true };
        return claimLine({ ...facts, fileName: to.has(billId) ? to.get(billId)! : (b.fileName ?? null) }, e.purposeName ?? null);
      });
      const files = claimFileNames(slice.claimNameNow ?? claim.name ?? "", lines, null);
      if (!files.ok) return { ok: false, reason: "validation", field: "fileName", detail: "file_name_clash", billIds: files.lines };
      return ok(
        command.names.flatMap(({ billId, name }) => {
          const bill = billOf.get(billId)!;
          const from = bill.fileName ?? null;
          // the same name again: nothing changes
          return name === from ? [] : [{ type: "BillFileNamed" as const, billId, expenseId: view.lines.find((l) => l.billId === billId)!.expenseId, claimId: claim.id, from, to: name }];
        }),
      );
    }
    case "SetBillShare": {
      const found = findBill(slice, command.billId);
      if (!found.ok) return found;
      const { expense, bill } = found;
      // A Payback link says one person paid it all; a passed-over copy is claimed by no one.
      if (bill.cancelled || !bill.amount || paybackLinked(slice, bill) || bill.pickedInstead) return reject("invalid_transition");
      const was = bill.share ?? null;
      if (command.share !== null && (!isPayment(command.share) || command.share.currency !== bill.amount.currency || command.share.paise >= bill.amount.paise)) return rejectField("share");
      // Never a share at or below what already came back on the bill, as a correction (CorrectBill) or a partial Refund past
      // it is refused: the Open amount would claim that money again. All of it back is a Return (ReturnBill).
      if (command.share !== null && !leaves(command.share, refundedOf(expense, bill.id))) return rejectField("share");
      if ((was?.paise ?? null) === (command.share?.paise ?? null)) return ok([]); // the same again: nothing changes
      // The copy an admin picked claims the whole bill while the pick holds (owner, 15 Dec 2026): no share on it.
      if (slice.passedOver?.some((p) => p.pickedBillId === bill.id)) return { ...reject("invalid_transition"), detail: "picked_to_claim" };
      // Every other live holder of the bill, their shares fitting or not (Slice.peers).
      const peers = slice.peers?.[bill.id] ?? [];
      if (command.share === null) {
        // Back to the whole bill on a Draft Claim while another copy is on a Claim: two Claims would hold it.
        if (bill.claim === "draft" && peers.some((p) => p.onClaim)) return { ok: false, reason: "blocked_duplicate", blocker: "on_claim" };
        return ok([{ type: "BillShareSet", billId: bill.id, expenseId: expense.id, share: null, was }, ...shareMoves(expense, bill, null)]);
      }
      if (!peers.length) return { ...reject("invalid_transition"), detail: "not_shared" }; // a share is of a bill several people hold
      // Every holder's share together is never more than the bill: what the others said is theirs, this one at most the rest.
      const left = minus(bill.amount, sum(peers.flatMap((p) => p.share ?? [])));
      if (command.share.paise > left.paise) return { ok: false, reason: "invalid_transition", detail: "shares_exceed_bill", left };
      return ok([{ type: "BillShareSet", billId: bill.id, expenseId: expense.id, share: command.share, was }, ...shareMoves(expense, bill, command.share)]);
    }
    case "PickWhoClaims": {
      const picked = holderOf(slice, command.billId);
      const bill = picked?.bills.find((b) => b.id === command.billId);
      if (!picked || !bill) return reject("not_found");
      // Two or more people (owner N19; two too, P9, 22 Dec 2026): a pair a Payback link settled has no other live holder.
      const holders = slice.holders ?? [];
      if (picked.draft || picked.closedReason || bill.cancelled || new Set([picked.claimantId, ...holders.map((h) => h.claimantId)]).size < 2) return reject("invalid_transition");
      // An admin decides, one who holds a copy too, either copy (owner E2, 28 Dec 2026); a holder who is not an admin never.
      if (!isAdmin(actor)) return reject("forbidden");
      const others = holders.flatMap(({ billId }) => {
        const expense = holderOf(slice, billId);
        const copy = expense?.bills.find((b) => b.id === billId);
        return expense && copy ? [{ expense, copy }] : [];
      });
      // Every holder said a share and they fit the bill: each claims their own, so nobody is blocked and nothing is picked.
      if (sharesFit([bill, ...others.map((o) => o.copy)].map((b) => ({ share: b.share?.paise ?? null, paise: b.amount?.paise ?? null })))) return { ...reject("invalid_transition"), detail: "shares_fit" };
      // A sent line never changes: another copy on a sent Claim, or the picked one's share there (clearing it would move it).
      const sent = [...others.filter((o) => locked(o.copy)).map((o) => o.copy), ...(shareOf(bill) && locked(bill) ? [bill] : [])];
      if (sent.length) return { ok: false, reason: "locked", detail: "claimed", billIds: sent.map((b) => b.id) };
      const passing = others.filter((o) => o.copy.pickedInstead !== bill.id);
      if (!passing.length && !bill.pickedInstead) return reject("invalid_transition"); // picked already
      return ok([
        // The one picked claims the whole bill (owner, 15 Dec 2026): any share of theirs is cleared, listed and told.
        // Cleared as SetBillShare(null) clears it: what the Payment covers moves by as much (shareMoves), listed.
        ...(bill.share ? [{ type: "BillShareSet" as const, billId: bill.id, expenseId: picked.id, share: null, was: bill.share }, ...shareMoves(picked, bill, null)] : []),
        { type: "PickedToClaim", billId: bill.id, expenseId: picked.id, ...(bill.share && { shareCleared: bill.share }) },
        ...passing.flatMap(({ expense, copy }): Event[] => copy.pickedInstead ? [{ type: "BillPassedOver", billId: copy.id, expenseId: expense.id, pickedBillId: bill.id, again: true }] : [
          ...(copy.claim === "draft" ? offDraft(expense.id, [copy]) : []),
          { type: "BillPassedOver", billId: copy.id, expenseId: expense.id, pickedBillId: bill.id, ...(copy.claim === "draft" && { offDraft: true as const }) },
          // What of it the copy's sent lines Claimed without a bill already claim stays claimed there, listed as Don't claim it
          // lists it (P15): the sent lines never change, so the person is told, never silently.
          ...claimedOnSentLine(expense, copy),
        ]),
      ]);
    }
    case "ClaimRefundShortfall":
    case "UndoClaimRefundShortfall": {
      const found = findRefund(slice, command.refundId);
      if (!found.ok) return found;
      const { expense, refund } = found;
      if (expense.draft || expense.closedReason) return reject("invalid_transition");
      const noBill = expense.bills.find((b) => b.fromRefundId === refund.id);
      if (command.type === "UndoClaimRefundShortfall") return withdrawn(expense, noBill);
      const short = shortfall(refund);
      if (!short || noBill) return reject("invalid_transition"); // once per Refund, while its No bill stands
      // Only while the gap is still open: a correction may have covered it already (P1-2).
      const open = openAmount(expense);
      if (!open || minus(open, short).paise < 0) return reject("invalid_transition");
      const [billId] = slice.newIds as [string];
      return ok([
        {
          type: "BillAdded",
          billId,
          expenseId: expense.id,
          kind: "no_bill",
          amount: short,
          // ponytail: the Payment's date, as a leftover's No bill takes; the decision names none.
          fulfilledOn: expense.paidOn,
          description: expense.whatFor,
          remarks: `Refund short by ${formatRupees(short)}`,
          fromBillId: null,
          fromRefundId: refund.id,
        },
      ]);
    }
  }
}

/**
 * "Paid for these together?" still holds, the one rule for AnswerMerge's merge and so for the page that asks it: the
 * payment still waits for its bill, and each invoice-only Expense offered, still the same Claimant's, has its one Bill, together within ±₹1 of
 * the payment (Matching's own tolerance), so no amount is claimed past what was paid.
 */
function mergeHolds(slice: Slice, payment: ExpenseState): boolean {
  if (!payment.mergeWith?.length || !payment.amount || !payment.bills.some(awaitsDocument)) return false;
  const offered = payment.mergeWith.map((id) => own(slice.expenses, id));
  if (offered.some((e) => !e || e.claimantId !== payment.claimantId)) return false; // gone, or not the same Claimant's
  const bills = offered.map((e) => e!.bills.filter((b) => !b.cancelled));
  if (bills.some((b) => b.length !== 1 || !b[0]!.amount)) return false;
  return Math.abs(minus(payment.amount, sum(bills.map((b) => b[0]!.amount!))).paise) <= MATCHING.proofTolerancePaise;
}

/**
 * The one eligibility rule for a Bill going onto a Claim (claims "Claim eligibility of Bills"), on every path that adds
 * one: ready only; then blocked, in the spec's order, by an open Check, then as fileBlock says. A Bill of a Fund other
 * than the Claim's (fundId; a new Claim's is its first Bill's) is refused as invalid_transition.
 */
export function claimableBill(slice: Slice, billId: string, fundId: string | undefined) {
  const found = readyBill(slice, billId);
  if (!found.ok) return found;
  const block = blockOf(slice, found.expense, found.bill);
  if (block?.reason === "no_amount") return rejectField("amount");
  if (block?.reason === "bills_exceed_payment" || block?.reason === "over_payment") {
    const named = block.reason === "over_payment" && { expenseId: block.expenseId, billIds: block.billIds };
    return { ok: false as const, reason: "invalid_transition" as const, detail: block.reason, ...named };
  }
  if (block) return { ok: false as const, ...block };
  if (draftMisfit(found.expense, fundId ?? found.expense.fundId) === "fund") return reject("invalid_transition"); // a Claim of another Fund
  return found;
}

/** Why filing would not take a ready Bill now (Home's Ready to file shows it beside the Bill). */
export type FileBlock =
  | ({ readonly reason: "blocked_duplicate"; readonly blocker: Duplicate } & Partial<Whose>)
  | { readonly reason: "needs_description"; readonly field: "whatFor" }
  | { readonly reason: "no_amount" }
  /** A Same thing's kept Expense whose Bills show more than its Payment, by how much: corrected first (W3). */
  | { readonly reason: "bills_exceed_payment"; readonly amount: Money }
  /** Filed, these Bills would claim more of their Expense than the higher of its Payment and its own Bills (claimedPast). */
  | { readonly reason: "over_payment"; readonly expenseId: string; readonly billIds: readonly string[] };

/**
 * Home's question of claimableBill's rule, for a Bill on Ready to file: why filing would not take it now, null when it
 * would; undefined when it is not on Ready to file at all (not ready, not an open Expense's, or held by an open Check,
 * which its Check match item shows).
 */
export function fileBlock(slice: Slice, billId: string): FileBlock | null | undefined {
  const found = readyBill(slice, billId);
  return found.ok ? blockOf(slice, found.expense, found.bill) : undefined;
}

/** The Bill when it is ready and no open Check holds it. */
function readyBill(slice: Slice, billId: string) {
  const found = findBill(slice, billId);
  if (!found.ok) return found;
  if (deriveBill(found.bill) !== "ready") return reject("invalid_transition"); // already on a Claim is claimed, not ready
  if (openCheck(found.bill)) return reject("blocked_check");
  if (newerWaiting(found.bill)) return { ok: false as const, reason: "invalid_transition" as const, detail: "newer_file" as const, billIds: [found.bill.id] };
  return found;
}

/** A newer file waits for its Claimant's choice, or is being read (owner P13): the Bill goes on no Claim meanwhile. One Dues refused does not wait. */
export const newerWaiting = (bill: BillState) => (!!bill.newer && !bill.newer.refused) || !!bill.reread;

/** A Bill by its id, on any Expense of the slice (closed, draft or deleted alike), with that Expense; findBill refuses those. */
const billById = (slice: Slice, billId: string) => Object.values(slice.expenses).flatMap((e) => e.bills.filter((b) => b.id === billId).map((b) => ({ e, b })))[0];

/**
 * In the spec's order after an open Check: the duplicate guard's first match (its rule only), a missing "what for" (the
 * UI offers the inline field and tries again), an amount that could not be read (no line to put on the form), and a
 * kept Expense's Bills showing more than its Payment.
 */
function blockOf(slice: Slice, expense: ExpenseState, bill: BillState): FileBlock | null {
  const duplicate = duplicateOf(slice, bill.id);
  if (duplicate) {
    const { ok: _, ...block } = duplicate;
    return block;
  }
  if (!described(expense.whatFor)) return { reason: "needs_description", field: "whatFor" };
  if (!claimableOf(expense, bill).amount) return { reason: "no_amount" };
  const over = overCovered(expense);
  if (over) return { reason: "bills_exceed_payment", amount: over };
  // Never the same money twice: checked here, so such a Bill never reaches a Draft to strand the rest of it at SubmitClaim.
  return claimedPast(expense, (b) => b.id === bill.id || b.claim === "draft") ? { reason: "over_payment", expenseId: expense.id, billIds: [bill.id] } : null;
}

/**
 * How much more than its Payment a Same thing's kept Expense shows in Bills, while that is at least one moved Bill's
 * claimable amount, or null. Two Expenses of one purchase joined, a moved Bill could claim that purchase twice, so none is
 * filed or sent until the amounts are put right (blockOf, SubmitClaim); a smaller excess is a Mismatch only.
 * Any other Expense whose Bills exceed its Payment, a Move's or a Reading's included, is a Mismatch item and files, each Bill
 * at its own amount (owner Q6 and Q9, 14 Dec 2026).
 */
function overCovered(expense: ExpenseState): Money | null {
  const over = overOf(expense);
  // Only an excess as large as a moved Bill's claimable amount could be that Bill claimed twice; less is a Mismatch.
  const excessCoversMovedBill = over && expense.bills.some((b) => b.movedFrom && !b.cancelled && claimableOf(expense, b).amount!.paise <= over.paise);
  return excessCoversMovedBill ? over : null;
}

/**
 * Whether filing would take the Expense's claims (its lines on a sent Claim and those `filing`) past the higher of its
 * Payment and its own Bills (every live Bill but a leftover No bill): the same money claimed twice (blockOf, SubmitClaim).
 */
function claimedPast(expense: ExpenseState, filing: (b: BillState) => boolean) {
  if (!expense.amount) return false;
  let claimed = 0;
  let own = 0;
  for (const b of expense.bills) {
    const line = claimableOf(expense, b);
    const on = filing(b) || locked(b);
    if (on) claimed += line.amount?.paise ?? 0;
    // A bill a line Claimed without a bill already claims whole adds nothing: filed, it would be that money again (N17).
    if (on && !locked(b) && line.covered.paise && line.amount?.paise === 0) return true;
    // Its own Bills at their own amounts, less what came back: what one paid more claims is the Payment's money, never a
    // second time (S4), and the part a line claimed without a bill already claims counts as the bill's (N17).
    // A share is the bill's own part (N18): never let through on the whole bill's total.
    if (!b.cancelled && !isLeftover(b) && b.fulfilledOn && b.amount) own += ownNet(expense, b);
  }
  return claimed > Math.max(expense.amount.paise, own);
}

/** The first match the duplicate guard found for this Bill, in the spec's order (passing over `except`), as a refusal naming it. */
function duplicateOf(slice: Slice, billId: string, except?: "ledger") {
  const duplicates = own(slice.duplicates ?? {}, billId) ?? [];
  const whose = own(slice.whose ?? {}, billId);
  for (const blocker of ["picked", "ledger", "shared", "on_claim"] as const)
    if (blocker !== except && duplicates.includes(blocker)) return { ok: false as const, reason: "blocked_duplicate" as const, blocker, ...(blocker !== "on_claim" && whose) };
  return undefined;
}

/**
 * A document's Bill that makes another Claimant's copy of its file held by two takes that copy off its Draft Claim (the
 * first copy never wins, paybacks "Unlinked shared Bill blocks both Claimants"; never off a submitted Claim, which the shell
 * never names): listed on that Claimant's Link as payback? item, never in the uploader's result (owner PB4).
 */
function sameFileOff(slice: Slice, command: LogDocument, decision: Decision): Decision {
  if (!decision.ok || !slice.firstCopies?.length) return decision;
  const holds = decision.events.some((e) => (e.type === "BillAdded" || e.type === "BillDocumentAttached") && e.paperlessId === command.paperlessId);
  if (!holds) return decision;
  const off = slice.firstCopies.flatMap((billId): Event[] => {
    const expense = Object.values(slice.expenses).find((e) => e.bills.some((b) => b.id === billId && b.claim === "draft"));
    return expense ? [{ type: "BillRemovedFromClaim", billId, expenseId: expense.id, sameFile: true }] : [];
  });
  return ok([...decision.events, ...off], [...decision.jobs]);
}

/**
 * A Claim as its read model shows it: its lines (each one Bill at its claimable amount, with its remark), their exact
 * sum, and the total, rounded up to the rupee (claims "Total rounded up"). Null when the Claim is not in the slice.
 */
export function claimView(slice: Slice, claimId: string) {
  const claim = own(slice.claims ?? {}, claimId);
  if (!claim) return null;
  // A cancelled line is never counted on a Draft (cancelBill takes it off first; this is the second guard). On a sent Claim
  // one returned since stays as sent, a line the university pays (ReturnBill).
  const lines = Object.values(slice.expenses).flatMap((e) =>
    e.bills
      .filter((b) => b.claimId === claimId && !(b.cancelled && claim.status === "draft"))
      .map((b) => {
        const line = claimable(e, b.id);
        // Never a line without an amount: claimableBill refuses one, and no correction blanks an amount.
        if (!line.amount) throw new Error(`Bill ${b.id} is on a Claim without an amount`);
        // Its own remark and the refund's on one line are joined with "; " (owner K5). An Informal bill with none of its own
        // (its kind set after it was made) prints the automatic one, as the filed forms do; a remark the Claimant wrote is kept.
        const own = b.remarks ?? (b.kind === "informal" ? INFORMAL_REMARK : null);
        const remark = [own, line.remark].filter(Boolean).join("; ") || null;
        return { billId: b.id, expenseId: e.id, amount: line.amount, remark };
      }),
  );
  lines.sort((a, b) => (a.billId < b.billId ? -1 : a.billId > b.billId ? 1 : 0)); // Bill keys are UUIDv7: in the order made
  const amounts = lines.map((l) => l.amount);
  return { lines, sum: sum(amounts), total: claimTotal(amounts) };
}

/** A Claim line's facts as claimForPackage reads them, which the engine reads the same from its Bill and Payment. */
export type LineFacts = {
  readonly billId: string;
  readonly kind?: BillState["kind"] | null;
  readonly description?: string | null;
  readonly whatFor?: string | null;
  readonly amount: Money;
  readonly remark: string | null;
  readonly billNo: string | null;
  readonly billDate: string | null;
  readonly paidOn: string | null;
  readonly vendor: string | null;
  readonly payee?: string | null;
  readonly payback: boolean;
  readonly fileName?: string | null;
};
/**
 * The one rule from a Claim line's facts to the line the form prints and its file is named from (ClaimLine): the package
 * build (packageLines) and NameBillFiles' clash check both read it. purpose: the Purpose's name, null for none.
 */
export function claimLine(l: LineFacts, purpose: string | null): ClaimLine {
  // As claimView's amount guard: neither is ever on a draft (filing and the move rule block a Bill without them).
  if (!l.kind) throw new Error(`Bill ${l.billId} is on a Claim without a kind`);
  const what = [l.description, l.whatFor].find(described);
  if (!what) throw new Error(`Bill ${l.billId} is on a Claim without a What for`);
  // {person}: the colleague a Payback paid (FUNCTIONAL §2 Person); no Orderer is stored yet.
  return { billId: l.billId, kind: l.kind, what, amount: l.amount, remark: l.remark, billNo: l.billNo, billDate: l.billDate, paidOn: l.paidOn, purpose, vendor: l.vendor, person: l.payback ? (l.payee ?? null) : null, fileName: l.fileName ?? null };
}

/**
 * SHA-256 of a Claim's lines as its form and files carry them (design §6; claims "Claim form"): each line's amount and
 * remark, the Bill's and Payment's fields the form and file names read (the Purpose by its name), the Bill's file (its
 * Paperless id and checksum) and the name its Claimant gave it (NameBillFiles), in claimView's order. The one rule for "this form is these
 * lines": the package build returns it (claimForPackage), AttachClaimForm stores it, SubmitClaim compares it (stale_form).
 * Null when the Claim is not in the slice.
 */
export function linesDigest(slice: Slice, claimId: string) {
  const view = claimView(slice, claimId);
  if (!view) return null;
  const lines = view.lines.map(({ billId, expenseId, amount, remark }) => {
    const e = slice.expenses[expenseId]!;
    const b = e.bills.find((x) => x.id === billId)!;
    // The bill's file is its document and that document's version (a newer file keeps the Paperless id); the Purpose by the
    // name the form prints.
    const file = [b.paperlessId, b.checksum ?? null];
    return [billId, amount.paise, remark, b.kind, b.description ?? null, b.billNo, b.billDate, b.vendor ?? null, e.whatFor ?? null, e.purposeName ?? null, e.paidOn, e.vendor ?? null, e.payee ?? null, e.payback === true, file, b.fileName ?? null];
  });
  return createHash("sha256").update(JSON.stringify(lines)).digest("hex");
}

const claimRef = (claim: ClaimState): ClaimRef => ({ claimId: claim.id, claimantId: claim.claimantId, fundId: claim.fundId });
/**
 * A Claim's documents move to one reimb:* state, the others removed, in one call; never those of its Bills cancelled or
 * left on it, which are not claimed.
 */
const claimTags = (slice: Slice, claimId: string, tag: string, fields?: Record<string, string>): Job => {
  const except = Object.values(slice.expenses).flatMap((e) => e.bills.filter((b) => b.claimId === claimId && (b.cancelled || b.leftOnClaim)).map((b) => b.id));
  return {
    name: "paperless.setTags",
    data: {
      claimId,
      addTags: [tag],
      removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"].filter((t) => t !== tag),
      ...(fields && { fields }),
      ...(except.length && { exceptBillIds: except }),
    },
  };
};
/** A close's well-formed Bill choices, as [billId, choice], for the core and the shell; anything malformed is decide's to refuse. */
export const closeBillChoices = (command: CloseExpense) =>
  Object.entries(typeof command.bills === "object" && command.bills !== null ? command.bills : {}).filter((e): e is [string, BillCloseChoice] => isBillChoice(e[1]));

/** The Refund and its Expense, or not_found when it is not in the Actor's slice (the loader scoped it). */
function findRefund(slice: Slice, refundId: string) {
  for (const expense of Object.values(slice.expenses)) {
    const refund = expense.refunds.find((r) => r.id === refundId);
    if (refund) return { ok: true as const, expense, refund };
  }
  return reject("not_found");
}

/**
 * How much less came back than was expected (A3b), when that gap is in the Open amount: none for a Refund not yet
 * received, received in full or more, or handled outside Dues (O4).
 */
function shortfall(refund: RefundState): Money | null {
  if (!refund.received || !refund.receivedAmount || outsideDues(refund)) return null;
  const short = minus(refund.amount, refund.receivedAmount);
  return short.paise > 0 ? short : null;
}

const ok = (events: Event[], jobs: Job[] = []): Decision => ({ ok: true, events, jobs });
type BillRef = { readonly billId: string; readonly expenseId: string };
/**
 * Puts Bills on their Claimant's draft Claim of this Fund, made from the first new id when the Fund has none: one draft
 * per Fund (C3), so a Bill has one way onto a draft. The shell loads that draft when the command could need it.
 */
const ontoDraft = (slice: Slice, claimantId: string, fundId: string, bills: readonly BillRef[]): Event[] => {
  const draft = Object.values(slice.claims ?? {}).find((c) => c.status === "draft" && c.claimantId === claimantId && c.fundId === fundId);
  const claimId = draft?.id ?? slice.newIds[0]!;
  return [
    ...(draft ? [] : [{ type: "ClaimCreated", claimId, claimantId, fundId } as const]),
    ...bills.map(({ billId, expenseId }): Event => ({ type: "BillAddedToClaim", billId, expenseId, claimId })),
  ];
};
/** The Bills on a Draft Claim, of these. */
export const onDraftClaim = (bills: readonly BillState[]) => bills.filter((b) => b.claim === "draft");
/**
 * Each of these Bills on a Draft Claim goes on its Claimant's draft of another Fund (filed under expenseId), as ontoDraft
 * puts it: a Bill added to a draft, so the duplicate guard's block refuses the whole command first. A Bill with an open
 * Check joins no draft (claims "Claim eligibility of Bills"): it leaves its old one and waits for the Check.
 */
const moveOntoDraft = (slice: Slice, claimantId: string, fundId: string, expenseId: string, bills: readonly BillState[]) => {
  const joining = onDraftClaim(bills).filter((b) => !openCheck(b));
  for (const b of joining) {
    const duplicate = duplicateOf(slice, b.id);
    if (duplicate) return duplicate;
  }
  return joining.length ? ontoDraft(slice, claimantId, fundId, joining.map((b) => ({ billId: b.id, expenseId }))) : [];
};
/** Each of these Bills on a Draft Claim comes off it: ready again, recording no Claim (claims "Draft edits only"). */
const offDraft = (expenseId: string, bills: readonly BillState[]): Extract<Event, { type: "BillRemovedFromClaim" }>[] =>
  onDraftClaim(bills).map((b) => ({ type: "BillRemovedFromClaim", billId: b.id, expenseId }));
/**
 * The one way a Bill is cancelled: off its Draft Claim first (the Draft goes with its last line, decide), so a cancelled Bill
 * never sits on a draft to be claimed beside what cancelled it (owner money rule: never the same money twice). Every
 * BillCancelled is made here.
 */
const cancelBill = (expenseId: string, bill: BillState, reason: "cancelled" | "returned" | "used_up"): Extract<Event, { type: "BillCancelled" | "BillRemovedFromClaim" }>[] => [
  ...offDraft(expenseId, [bill]),
  { type: "BillCancelled", billId: bill.id, expenseId, reason },
];

/**
 * A Bill on a submitted Claim locks it and its Expense's fields (design §1). Recalled to draft, it no longer does. Only a
 * return and a partial Refund reach one on a submitted Claim, and a close asks about it.
 */
// ponytail: reimbursed counts as submitted; the spec names only submitted.
export const locked = (bill: BillState) => bill.claim === "submitted" || bill.claim === "reimbursed";
/** A Bill with an open Check (bill-matching "Anything else raises a Check"). */
export const openCheck = (bill: BillState) => !!bill.couldAlsoBe?.length;
/**
 * Where a Bill of `from` may move (MoveBill, and every Expense a Check names): an Expense in the Actor's slice (else
 * not_found: the loader scoped it, another Claimant's is absent), not `from`, not a draft, not closed, the same Claimant's.
 * ponytail: a Bill never moves between two Claimants, an admin's move included; no spec allows it (D5 names only Payback
 * and duplicate resolution). invalid_transition, not forbidden: the Actor may act on both, the move is what is refused.
 */
function moveTarget(slice: Slice, from: ExpenseState, id: string): ExpenseState | Rejected {
  const target = own(slice.expenses, id);
  if (!target) return reject("not_found");
  if (target.id === from.id || target.draft || target.closedReason || target.claimantId !== from.claimantId) return reject("invalid_transition");
  return target;
}
const onSubmittedClaim = (expense: ExpenseState) => expense.bills.some(locked);

/**
 * Money back on a Fulfilled Bill (owner decision O4), less than what is left of it, claimed as the Claimant chooses. On
 * a submitted Claim the Bill stays claimed at what it was sent for, so the Refund is claimed in full ("net" is refused)
 * and any money owed back is sorted outside Dues (owner S1); on a reimbursed Claim it is locked.
 */
function partialRefund(slice: Slice, command: ExpectRefund): Decision {
  const found = findBill(slice, command.billId, "submitted");
  if (!found.ok) return found;
  const { expense, bill } = found;
  if (bill.cancelled || !bill.fulfilledOn || !bill.amount) return reject("invalid_transition"); // Fulfilled Bills only
  if (bill.fromRefundId) return reject("invalid_transition"); // a shortfall's No bill: its gap is already a Refund's
  if (command.claimAs !== undefined && !CLAIM_AS.includes(command.claimAs)) return rejectField("claimAs");
  // Never more than is left; all that is left back is the Return of the rest (ReturnBill), never refused (owner P8, fix round 2).
  // With a share, only the share was the Claimant's (N18): never more of it back than that.
  const left = minus(ownPart(bill) ?? zero, refundedOf(expense, bill.id));
  if (!isPayment(command.amount) || command.amount.paise > left.paise) return rejectField("amount");
  const sent = bill.claim === "submitted";
  if (sent && command.claimAs === "net") return rejectField("claimAs");
  const [refundId] = slice.newIds as [string];
  if (command.amount.paise === left.paise) return ok(returnRest(slice, expense, bill, refundId));
  const expected: Event = { type: "RefundExpected", refundId, expenseId: expense.id, billId: bill.id, amount: command.amount, reason: "partial", claimAs: command.claimAs ?? (sent ? "full" : "net"), ...(sent && { whileSent: true as const }) };
  return ok(keptOnSentLine(expense, bill, [expected]));
}
/**
 * Money coming back on a Bill (a partial Refund, or the Return of the rest): what of it the sent lines Claimed without a
 * bill already claim, the bill unable to claim that much less, is listed after `events` (owner P8): the Open amount falls by
 * it, never silently.
 */
function keptOnSentLine(expense: ExpenseState, bill: BillState, events: Event[]): Event[] {
  const after = events.reduce(apply, { newIds: [], expenses: { [expense.id]: expense } }).expenses[expense.id]!;
  const [was, now] = [openAmount(expense), openAmount(after)];
  const kept = was && now ? was.paise - now.paise : 0;
  const total = sentLineTotal(expense);
  return [...events, ...(kept > 0 && total ? [{ type: "ClaimedOnSentLine" as const, billId: bill.id, expenseId: expense.id, amount: { ...total, paise: kept }, sentLine: total }] : [])];
}

/**
 * A Fulfilled Bill sent back, all that is left of it (W2.5): off any draft Claim, cancelled for good, and what is not back yet
 * expected: the bill, paid more included (S4), less its partial Refunds, however much of it a line Claimed without a bill
 * covers (N17), so none is lost (owner P8, 22 Dec 2026). On a submitted Claim it stays on it, a line the university pays; any
 * money owed back is sorted outside Dues (owner S1). A part back claimed in full stays so on its line, but the Open amount
 * counts it once the rest is returned (countedRefundAmounts), so all that came back covers the Payment. Never a ₹0.00 Refund; what a line Claimed without a bill then
 * claims is listed (SentLineDiffers).
 */
function returnRest(slice: Slice, expense: ExpenseState, bill: BillState, refundId: string): Event[] {
  // With a share, the share is what of it was the Claimant's (N18): that comes back to them, never the other Claimants' part.
  const back = minus(sum([ownPart(bill) ?? zero, claimableOf(expense, bill).more]), refundedOf(expense, bill.id));
  // Their copies never change; the result says who else holds the bill (a copy merged into this one is no longer theirs),
  // and each of them is asked to record their own part by an Attention item (reminders), derived, never written here.
  const others = (slice.peers?.[bill.id] ?? []).filter((p) => !p.merged).map((p) => p.claimantId);
  return keptOnSentLine(expense, bill, [
    ...cancelBill(expense.id, bill, "returned"),
    ...(back.paise > 0 ? [{ type: "RefundExpected" as const, refundId, expenseId: expense.id, billId: bill.id, amount: back, reason: "returned" as const }] : []),
    ...(others.length ? [{ type: "SharedBillReturned" as const, billId: bill.id, expenseId: expense.id, claimantIds: others }] : []),
  ]);
}
/**
 * Whether a Bill moves or detaches, on its own side (MoveBill, DetachBill, closeChoices): only a Fulfilled Bill, as the
 * expected remainder is the Order's own and cancelled is for good, and none that stays with its Expense.
 */
const movable = (expense: ExpenseState, bill: BillState) => !bill.cancelled && !!bill.fulfilledOn && !!bill.amount && !stays(expense, bill);
/**
 * A Bill that is not returned, moved or detached: one with money back on it, whose partial Refunds stay with its Expense
 * (undecided, O4), or a shortfall's No bill, which stays with its Refund so the difference is claimed once (A3b).
 */
const stays = (expense: ExpenseState, bill: BillState) => !!bill.fromRefundId || refundedOf(expense, bill.id).paise > 0;
/** The partial Refunds on a Bill (O4), however it is claimed. */
type Refunded = { readonly refunds: readonly { readonly reason: string; readonly billId: string | null; readonly amount: Money }[] };
const partialsOn = <E extends Refunded>(expense: E, billId: string) => expense.refunds.filter((r) => r.reason === "partial" && r.billId === billId) as E["refunds"];
/** Σ partial Refunds on a Bill: what has come back on it, expected or received. Exported: the payment page's share probe (one rule). */
export const refundedOf = (expense: Refunded, billId: string) => sum(partialsOn(expense, billId).map((r) => r.amount));
/** Some of a Bill of this amount is left after this much back: all of it back is a Return, not a partial Refund. */
const leaves = (amount: Money, back: Money) => minus(amount, back).paise > 0;

/**
 * Undo of a No bill a choice made, a leftover's ("No more invoices", Claim without a bill) or a shortfall's (Claim the
 * difference): taken off a draft Claim, then withdrawn. Gone (moved, detached), returned, locked, or with money back on it
 * (which stays with it, O4), it is not this choice's to take back.
 */
function withdrawn(expense: ExpenseState, noBill: BillState | undefined, ...then: Event[]): Decision {
  if (!noBill || noBill.cancelled || !noBill.amount) return reject("invalid_transition");
  if (locked(noBill)) return reject("locked");
  if (refundedOf(expense, noBill.id).paise) return reject("invalid_transition");
  return ok([
    ...offDraft(expense.id, [noBill]),
    { type: "BillWithdrawn", billId: noBill.id, expenseId: expense.id, amount: noBill.amount },
    ...then,
  ]);
}
/**
 * A partial Refund claimed in full (O4; owner, 4 Dec 2026: "will manage the difference outside of Dues"): recorded for
 * history only. Outside the Open amount, never waited for, received or written off, so never in Advance left.
 */
const outsideDues = (refund: RefundState) => refund.reason === "partial" && refund.claimAs === "full";
/** A Refund Dues waits for: expected, and not claimed in full. It holds settling back and is answered on closing. */
export const awaited = (refund: RefundState) => deriveRefund(refund) === "expected" && !outsideDues(refund);

/**
 * PR #83's people-facing words, in one place: proposed, for the owner to approve; the app-wide word sheet replaces them.
 */
export const moneyWords = {
  /** The claim remark of a bill a line Claimed without a bill already claims part of (N17). */
  coverRemark: (bill: Money, covered: Money) => `Bill ${formatRupees(bill)}; ${moneyWords.claimedWithoutBill(covered)}`,
  /** The part of a bill a line Claimed without a bill already claims (N17): said alone beside "Part of bill" (N18). */
  claimedWithoutBill: (covered: Money) => `${formatRupees(covered)} claimed earlier without a bill`,
  /** ClaimedOnSentLine: "Don't claim it" on a bill the sent line covers (P15). */
  claimedOnSentLine: (e: { readonly amount: Money; readonly sentLine: Money }) => `${formatRupees(e.amount)} of this bill was already claimed on the ${formatRupees(e.sentLine)} sent`,
  /**
   * RefundExpected whileSent: part of a bill on a sent claim returned (P8), claimed in full while that claim stands. "Asks",
   * not "paid": a bill on a paid claim takes no refund (locked).
   */
  refundWhileSent: (e: { readonly amount: Money }) =>
    `${formatRupees(e.amount)} comes back from the shop. Your sent claim already asks the university for it, so settle it with them outside Dues.`,
};

/**
 * PR #84's people-facing words (several people paid one bill, N18/N19), in one place: drafts, for the owner's word sheet to replace.
 */
export const shareWords = {
  /** A shared bill's other holder recorded it as returned (reminders "shared_returned"): who, and which bill of yours. */
  returned: (name: string | null, reference: string) =>
    `${name ?? "Someone"} recorded bill ${reference} as returned. If your part came back too, record it on your payment.`,
};

/**
 * A Bill's claimable amount (owner decision O4), what its Claim line reads: its amount less the partial Refunds on it
 * claimed net, with the remark "₹200.00 refunded" when there are any. Null while its amount is blank.
 */
export function claimable(expense: ExpenseState, billId: string): { amount: Money | null; remark: string | null } {
  const bill = expense.bills.find((b) => b.id === billId);
  const { amount: raw, net, more, covered } = bill ? claimableOf(expense, bill) : { amount: null, net: zero, more: zero, covered: zero };
  // Never a claim line below ₹0.00. ponytail: the line only; the Open amount (claimableOf) keeps any excess so it is never lost.
  const amount = raw && raw.paise < 0 ? { ...raw, paise: 0 } : raw;
  // S4's remark: "Bill ₹300.00; paid ₹350.00: Driver charged a night fare", before the refund's.
  // N18's: "Part of bill ₹6,000.00", the bill's total beside a line claiming only its Claimant's share.
  const part = bill && shareOf(bill) ? `Part of bill ${formatRupees(bill.amount!)}` : null;
  const paid = bill && more.paise ? `Bill ${formatRupees(bill.amount!)}; paid ${formatRupees(expense.amount!)}: ${bill.paidMoreReason}` : null;
  // Beside "Part of bill", the bill's total is said once (N18 with N17).
  const sentBefore = !bill || !covered.paise ? null : part ? moneyWords.claimedWithoutBill(covered) : moneyWords.coverRemark(bill.amount!, covered);
  const refunded = amount && net.paise ? `${formatRupees(net)} refunded` : null;
  return { amount, remark: [part, paid, sentBefore, refunded].filter(Boolean).join("; ") || null };
}
/** What of a Bill came back or was written off in Dues (its partial Refunds), so is no longer claimed. */
const netOff = (expense: ExpenseState, billId: string) => sum(partialsOn(expense, billId).filter((r) => !outsideDues(r)).map((r) => r.amount));
/** Whether this is its Expense's only live Bill (S4: only then can it claim the Payment). */
const onlyLiveBill = (expense: ExpenseState, bill: BillState) => !expense.bills.some((b) => b.id !== bill.id && !b.cancelled);
/** A saved reason that still counts: given for the Payment as it stands (S4). A corrected Payment needs it said again. */
export const reasonCounts = (expense: ExpenseState, bill: BillState) =>
  !!bill.paidMoreReason && !!expense.amount && bill.paidMoreFor?.paise === expense.amount.paise;
/**
 * Its Claimant's share when they paid only part of the Bill (SetBillShare), else null. A share no longer less than the bill
 * (its total corrected down since) counts for nothing, as bills_on_claim_number reads it: never more claimed than the bill.
 */
const shareOf = (bill: BillState) => (bill.share && bill.amount && bill.share.paise < bill.amount.paise ? bill.share : null);
/** What of a Bill is its Claimant's: their share (shareOf), else all of it. */
const ownPart = (bill: BillState) => shareOf(bill) ?? bill.amount;
/** Its own part less what came back or was written off in Dues (netOff), in paise: what of it its Expense's Payment covers. */
const ownNet = (expense: ExpenseState, bill: BillState) => (ownPart(bill)?.paise ?? 0) - netOff(expense, bill.id).paise;
/** How much less of a Bill is its Claimant's once `change` (a share, a total) is made, in paise: what its Payment covers less. */
const ownPartMoved = (bill: BillState, change: Partial<BillState>) => (ownPart(bill)?.paise ?? 0) - (ownPart({ ...bill, ...change })?.paise ?? 0);
/**
 * A share said, changed or cleared on a Fulfilled Bill moves what its Payment covers by the change in its own part, as a
 * corrected total does (moveExpected): less, the Bill used up or the line lowered for it comes back; more, it is covered.
 */
const shareMoves = (expense: ExpenseState, bill: BillState, share: Money | null) =>
  bill.fulfilledOn ? moveExpected(expense, ownPartMoved(bill, { share })) : [];
const claimableOf = (expense: ExpenseState, bill: BillState) => {
  const net = netOff(expense, bill.id);
  const more = paidMoreOf(expense, bill);
  const covered = coverOf(expense, bill);
  const own = ownPart(bill);
  return { amount: own && minus(sum([own, more]), sum([net, covered])), net, more, covered };
};
/**
 * What of a bill a line Claimed without a bill already claims (owner N17, 15 Dec 2026), so it claims only what it adds: claim
 * the higher of bill and payment, never twice. The lines' amount, less what the Payment leaves of them once the Bills are in
 * (coverPool), is what the Bills with a document after the last such line claim less in all. One on a sent Claim takes what
 * it was sent less (CoverSent), whatever changed since, and that comes off first; the rest is shared among the others in turn
 * as they arrived, each up to its whole amount (it then claims ₹0.00, and filing stops it, claimedPast) while every line is
 * sent; a line still lowerable is lowered instead.
 */
// ponytail: "after" is the Expense's Bill order (made order, UUIDv7); a Bill moved in from another Expense keeps its own place.
function coverOf(expense: ExpenseState, bill: BillState): Money {
  if (locked(bill)) return bill.sentCover ?? zero;
  const at = coverPool(expense);
  if (!at || !at.later.includes(bill)) return zero;
  // A bill's own part is its share when its Claimant paid only part (N18): never covered past it.
  const net = (b: BillState) => ownNet(expense, b);
  let pool = at.pool - sentCovers(expense);
  for (const b of at.later.filter((b) => !locked(b))) {
    const upTo = Math.max(0, Math.min(pool, net(b)));
    // A line off every sent Claim that would cover a bill whole is lowered instead (takeOff): the bill claims in full.
    const take = upTo === net(b) && at.lowerable ? 0 : upTo;
    if (b === bill) return { ...zero, paise: take };
    pool -= take;
  }
  return zero;
}
/**
 * What the lines Claimed without a bill stand for that the Bills now cover (N17): their amount, less what the Payment leaves of
 * them once the Bills are in, never below zero; the Bills after the last line that claim less by it; and whether a line is
 * still off every sent Claim (lowerable). Null with no line, or a blank Payment.
 */
function coverPool(expense: ExpenseState) {
  if (!expense.amount) return null;
  const leftovers = expense.bills.filter((b) => isLeftover(b) && !b.cancelled && !!b.amount);
  if (!leftovers.length) return null;
  const own = expense.bills.filter((b) => !b.cancelled && !isLeftover(b) && b.fulfilledOn && !!b.amount);
  const lastLine = expense.bills.indexOf(leftovers.at(-1)!);
  const later = own.filter((b) => b.paperlessId !== null && expense.bills.indexOf(b) > lastLine);
  const linesPaise = leftovers.reduce((t, b) => t + b.amount!.paise, 0);
  // Each at its own part (a share, N18), as the Open amount counts it: the Payment never pays for another holder's part.
  const billsPaise = own.reduce((t, b) => t + ownNet(expense, b), 0);
  const pool = Math.max(0, Math.min(linesPaise, linesPaise + billsPaise - expense.amount.paise));
  return { pool, later, lowerable: leftovers.some((b) => !locked(b)) };
}
/**
 * How far what the Bills claim less (coverOf) is from what the sent lines now stand for (coverPool), once every line is sent
 * (a lowerable one is lowered instead): more, bills were sent less than the lines justify ("sent_less"); less, the lines claim
 * money the Bills claim too ("claimed_twice"). Either way the sent lines stay as sent and it is the Order's Mismatch (N17).
 */
function coverGap(expense: ExpenseState): number {
  const at = coverPool(expense);
  if (!at || at.lowerable) return 0;
  return at.later.reduce((t, b) => t + coverOf(expense, b).paise, 0) - at.pool;
}
/**
 * What of the lines Claimed without a bill the Bills cover (coverPool) that is neither cover (coverOf) nor lowered yet: with a
 * line lowerable, a bill it would cover whole claims in full and the line is to be lowered instead (takeOff), as on an attach.
 */
function notLowered(expense: ExpenseState): number {
  const at = coverPool(expense);
  if (!at || !at.lowerable) return 0;
  return at.pool - at.later.reduce((t, b) => t + coverOf(expense, b).paise, 0);
}
/**
 * The gap a Bill leaving its Expense (takesBillOff) opened between what sent lines claim and what the Bills now cover (coverGap), listed in its
 * preview and result (SentLineDiffers): money claimed twice, or sent short, is never silent.
 */
function sentLinesDiffer(prior: Slice, after: Slice): Event[] {
  return Object.values(after.expenses).flatMap((e): Event[] => {
    const was = prior.expenses[e.id];
    const gap = coverGap(e);
    if (!was || gap === 0 || gap === coverGap(was)) return [];
    return [{ type: "SentLineDiffers", expenseId: e.id, amount: { ...zero, paise: Math.abs(gap) }, way: gap > 0 ? "sent_less" : "claimed_twice" }];
  });
}
/**
 * A Bill leaving its Expense, by whatever command (Move, Detach, Return, an attach undone or moved, a KeepWhich undone, or
 * passed over for another Claimant's copy by an admin's pick): each is
 * checked for a gap it opens between sent lines and the Bills (sentLinesDiffer), in one place.
 */
const takesBillOff = (e: Event) =>
  (e.type === "BillPassedOver" && !e.again) || e.type === "BillMoved" || e.type === "BillMoveFromDuplicateUndone" || e.type === "DocumentUnlinked" || (e.type === "BillCancelled" && e.reason === "returned");
/**
 * What of a bill not claimed ("Don't claim it") the sent lines Claimed without a bill already claim (owner P15, 22 Dec
 * 2026), listed so the person knows that money stays claimed on them; nothing when no sent line covers it.
 */
function claimedOnSentLine(expense: ExpenseState, bill: BillState): Event[] {
  const { covered } = claimableOf(expense, bill);
  const sentLine = sentLineTotal(expense);
  if (!covered.paise || !sentLine) return [];
  return [{ type: "ClaimedOnSentLine", billId: bill.id, expenseId: expense.id, amount: covered, sentLine }];
}
/** Σ the lines Claimed without a bill on a submitted or reimbursed Claim, or null with none. */
function sentLineTotal(expense: ExpenseState): Money | null {
  const sent = expense.bills.filter((b) => isLeftover(b) && !b.cancelled && locked(b) && !!b.amount);
  return sent.length ? sum(sent.map((b) => b.amount!)) : null;
}
/** What lines Claimed without a bill back for Bills sent less (CoverSent): never lowered below it while those stay sent. */
const sentCovers = (expense: ExpenseState) => expense.bills.reduce((t, b) => t + (locked(b) ? (b.sentCover?.paise ?? 0) : 0), 0);
/**
 * Paid more than the bill (owner S4: claim the higher; never the same money twice; never lose money silently): how much
 * over its own amount a Bill is claimed. On a submitted or reimbursed Claim, what it was sent for (PaidMoreSent). Else,
 * for its Expense's only live Bill with a reason saved, what of the Payment nothing else covers (its own amount, Refunds,
 * written off): so with a write-off it claims only what that left, and claimed plus written off never passes the Payment.
 */
function paidMoreOf(expense: ExpenseState, bill: BillState): Money {
  if (locked(bill)) return bill.sentPaidMore ?? zero;
  // With a share the line is the share, never more (owner, 15 Dec 2026): who paid more raises their share within what is left.
  if (!reasonCounts(expense, bill) || bill.cancelled || !bill.amount || !expense.amount || !onlyLiveBill(expense, bill) || shareOf(bill)) return zero;
  const left = minus(expense.amount, sum([minus(bill.amount, netOff(expense, bill.id)), ...countedRefundAmounts(expense), expense.writtenOff]));
  return left.paise > 0 ? left : zero;
}
/** Confirm bill needs a reason (S4): the Payment is higher than the Bill, its Expense's only live Bill, none counts, and no share is said. */
const needsReason = (expense: ExpenseState, bill: BillState) =>
  !reasonCounts(expense, bill) && !shareOf(bill) && !!bill.amount && !!expense.amount && expense.amount.paise > bill.amount.paise && onlyLiveBill(expense, bill);

/** { [field]: { from, to } } when the command gives a value that differs from the current one, else nothing. */
function changed<K extends string, T>(field: K, from: T, to: T | undefined): { [P in K]?: Change<T> } {
  if (to === undefined || isDeepStrictEqual(from, to)) return {};
  return { [field]: { from, to } } as { [P in K]?: Change<T> };
}
export const reject = (reason: Rejected["reason"]): Rejected => ({ ok: false, reason });

/**
 * The one PB3 rule, for AnswerPaybackLink's yes and the Paid you back? item: only the paid-back purchase joins a Payback,
 * so the colleague's Expense must be open and hold that one Bill and nothing else (no Refund, no write-off), off every
 * Claim and under no Check.
 */
export const linkable = (expense: ExpenseState, bill: BillState) =>
  !expense.draft && !expense.closedReason && expense.bills.length === 1 && !expense.refunds.length && !expense.writtenOff.paise && !bill.cancelled && !bill.claim && !openCheck(bill);
/**
 * KeepWhich's one rule (owner W3): keep `kept`, close `closing` as its duplicate. Refused, with a plain reason, when
 * `closing` has anything a close would have to answer: a Bill on a submitted or reimbursed Claim, a Refund, a write-off;
 * any part in a Payback (it is a Payback, or holds a Bill offered to link or a colleague's copy is merged into); kept by
 * an earlier Same thing (its Undo would find its Expense closed); or a Bill
 * on a Draft Claim it could not stay on (only a moved Bill stays on its draft, where the kept Expense fits it). Nothing is
 * retagged: a moved document stays live, a merged one is the kept Bill's, and a Bill that stays has none.
 */
function keepWhich(slice: Slice, kept: ExpenseState, closing: ExpenseState): Decision {
  if (kept.id === closing.id || kept.claimantId !== closing.claimantId || kept.draft || kept.closedReason) return reject("invalid_transition");
  const found = closable(slice, closing.id);
  if (!found.ok) return found;
  // Its parts' screenshots would point at a closed payment (D3).
  // ponytail: closing a payment that has parts as a duplicate waits for a real case; remove its parts first.
  if (closing.parts?.length) return { ...reject("invalid_transition"), detail: "parts" };
  const live = closing.bills.filter((b) => !b.cancelled);
  const tied = tiedUp(slice, closing, !!closing.payback);
  if (tied?.detail === "claimed") return tied;
  if (closing.refunds.length || closing.writtenOff.paise) return { ok: false, reason: "invalid_transition", detail: "money_back" };
  if (tied) return tied;
  const intoOf = (b: BillState) => (b.paperlessId === null ? undefined : kept.bills.find((k) => !k.cancelled && k.paperlessId === b.paperlessId));
  const moves = (b: BillState) => b.paperlessId !== null && !intoOf(b);
  const stuck = onDraftClaim(live).filter((b) => !moves(b) || draftMisfit(kept, draftFundOf(slice, b, kept)));
  if (stuck.length) return { ok: false, reason: "invalid_transition", detail: "on_draft", billIds: stuck.map((b) => b.id) };
  const events: Event[] = live.flatMap((b): Event[] => {
    const into = intoOf(b);
    if (into) return [{ type: "BillMergedAsDuplicate", billId: b.id, expenseId: closing.id, intoBillId: into.id }];
    return moves(b) ? [{ type: "BillMovedFromDuplicate", billId: b.id, fromExpenseId: closing.id, toExpenseId: kept.id }] : [];
  });
  const open = openAmount(events.reduce(apply, slice).expenses[kept.id]!);
  const over = open && open.paise < 0 ? minus(zero, open) : null;
  const moved = events.filter((e) => e.type === "BillMovedFromDuplicate").length;
  return ok([...events, { type: "ExpenseClosedAsDuplicate", expenseId: closing.id, keptExpenseId: kept.id, over, keptPaid: kept.amount, moved }]);
}
/**
 * The refusals KeepWhich and DeleteExpense share, in this order, or null: a Bill on a submitted or reimbursed Claim
 * ("claimed", naming them); a part in a Payback (payback, as each reads it, or a Bill of its own offered to link or a
 * colleague's copy merged into); kept by an earlier Same thing, a Bill moved to it or an Expense closed as its duplicate,
 * whose Undo needs it ("kept").
 */
function tiedUp(slice: Slice, expense: ExpenseState, payback: boolean): Rejected | null {
  const claimed = expense.bills.filter((b) => locked(b) || stillLeftOnClaim(b));
  if (claimed.length) return { ok: false, reason: "locked", detail: "claimed", billIds: claimed.map((b) => b.id) };
  if (payback || expense.bills.some((b) => paybackLinked(slice, b))) return { ok: false, reason: "invalid_transition", detail: "payback" };
  if (expense.bills.some((b) => b.movedFrom) || Object.values(slice.expenses).some((e) => e.duplicateOf === expense.id)) return { ok: false, reason: "invalid_transition", detail: "kept" };
  return null;
}
/** A Bill in a Payback link: offered to link, or a colleague's copy merged into it (Slice.peers). */
const paybackLinked = (slice: Pick<Slice, "peers">, bill: BillState) => !!bill.paybackOffered || !!slice.peers?.[bill.id]?.some((p) => p.merged);
/** The Fund of the Draft Claim a Bill is on, as the slice has it; else this Expense's (the Bill's own draft is of its Fund). */
const draftFundOf = (slice: Slice, bill: BillState, expense: ExpenseState) => slice.claims?.[bill.claimId!]?.fundId ?? expense.fundId;
/** Exactly one other Claimant holds the Bill (Slice.peers): three Claimants holding one Bill are refused (owner, 12 Dec 2026). */
const oneColleague = (peers: readonly { readonly claimantId: string }[]) => new Set(peers.map((p) => p.claimantId)).size === 1;
/** The Expense in the slice holding this Bill, whatever its state. */
const holderOf = (slice: Slice, billId: string) => Object.values(slice.expenses).find((e) => e.bills.some((b) => b.id === billId));

/**
 * The Bill and its open Expense (not draft, not closed), or not_found when it is not in the Actor's slice (the loader
 * scoped it). A Bill on a submitted Claim is locked for every command (design §1) but those that allow "submitted".
 */
function findBill(slice: Slice, billId: string, allow?: "submitted") {
  for (const expense of Object.values(slice.expenses)) {
    const bill = expense.bills.find((b) => b.id === billId);
    if (!bill) continue;
    if (expense.draft || expense.closedReason) return reject("invalid_transition");
    if (locked(bill) && !(allow && bill.claim === allow)) return reject("locked");
    return { ok: true as const, expense, bill };
  }
  return reject("not_found");
}

/**
 * An entry without a bill (W1): its one live Bill is its own No bill (not an Order's leftover) for the whole Payment.
 * The entry's Amount is its Payment's: a corrected Payment carries its No bill with it, as an Order's carries its expected
 * Bill (moveExpected), so the Open amount stays where it was. A corrected Bill is a Bill correction, as for any Bill.
 */
// ponytail: derived, not stored: a shop Expense whose one Bill is a whole-amount No bill reads as an entry too.
function entryBill(expense: ExpenseState) {
  const live = expense.bills.filter((b) => !b.cancelled);
  const bill = live[0];
  // A cash line moved in from another entry (home, P6) is that entry's, never this one's own No bill.
  if (live.length !== 1 || bill?.kind !== "no_bill" || bill.fromBillId !== null || bill.fromRefundId || bill.home) return undefined;
  return bill.amount && expense.amount && bill.amount.paise === expense.amount.paise ? bill : undefined;
}

/** The page's "record" rule (act.ts): a payment takes parts, and their corrections, only while open. */
const recordable = (expense: ExpenseState) => deriveExpense(expense).status === "open";
/** An added part of a recordable payment in the slice, with that payment; the first part is no part here (CorrectExpense's). */
function findPart(slice: Slice, partId: string) {
  const expense = Object.values(slice.expenses).find((e) => e.parts?.some((p) => p.id === partId));
  if (!expense) return reject("not_found");
  if (!recordable(expense)) return reject("invalid_transition");
  return { ok: true as const, expense, part: expense.parts!.find((p) => p.id === partId)! };
}
/** A part's facts as typed over its current ones (part null: a new one, every fact given): the rules LogExpense's Payment keeps. */
function partFacts(slice: Slice, part: PartFacts | null, typed: Partial<PartFacts>, now: Date) {
  const amount = typed.amount ?? part?.amount;
  if (!isPayment(amount)) return rejectField("amount");
  const paidOn = typed.paidOn ?? part?.paidOn;
  const dated = paidOnRefusal("paidOn", paidOn, slice.links, now);
  if (dated) return dated;
  const method = methodOf(slice.links ?? NO_LINKS, part?.paymentMethodId ?? null, typed.paymentMethodId);
  if (!method.ok) return method;
  return { ok: true as const, facts: { amount: amount!, paidOn: paidOn!, paymentMethodId: method.paymentMethodId ?? null } };
}
/**
 * A payment that can become a part of another (D2), or why not: open, of a known amount and day, holding nothing else: no
 * Bill with a document or on a Claim, no Refund or write-off, no payback or Same thing (tiedUp), no proof a Same payment
 * moved to it, no parts of its own. Its bill to come, which has no document, goes with it.
 */
export function bareRefusal(slice: Slice, expense: ExpenseState): Rejected | null {
  if (!recordable(expense) || !expense.amount || !expense.paidOn) return reject("invalid_transition");
  const tied = tiedUp(slice, expense, !!expense.payback || !!expense.paidBackBy);
  if (tied) return tied;
  const holds =
    expense.bills.some((b) => b.paperlessId !== null || b.claim) || expense.refunds.length || expense.writtenOff.paise || expense.parts?.length || expense.proofs?.some((p) => p.movedFrom);
  return holds ? reject("invalid_transition") : null;
}
/**
 * Which part a named upload's screenshot is of (D4, goFor): the one added part with no screenshot yet whose amount is the
 * amount read; else the first part (undefined), as before parts.
 */
function goFor(expense: ExpenseState, amount: Money | null): string | undefined {
  const waiting = partsOf(expense).filter((p) => p.id && !p.proofs.length && amount && p.amount?.paise === amount.paise);
  return waiting.length === 1 ? waiting[0]!.id! : undefined;
}
/**
 * The one way Ordered by names its Person (SPEC-people §2), for CorrectExpense and "+ Payment with no bill": null or the
 * Claimant's own name (whoever else shares it) is Me (id null); any other name is personFor's.
 */
function ordererOf(slice: Slice, orderedBy: string | null | undefined, newId: string, expenseId: string, claimantId: string): { readonly id: string | null; readonly added: Event[] } {
  if (!orderedBy || named(slice.people, orderedBy).some((p) => p.claimantId === claimantId)) return { id: null, added: [] };
  return personFor(slice, orderedBy, newId, expenseId, claimantId);
}
/** A payment logged as a Payback ("Paying someone back"): its payee is a Person and its Orderer; else none. */
const paybackPayee = (slice: Slice, command: { readonly payback?: boolean; readonly payee?: string }, ids: readonly [string, string], claimantId: string) =>
  command.payback === true && isName(command.payee) ? personFor(slice, command.payee, ids[1], ids[0], claimantId) : { id: null, added: [] };
/**
 * The Person a typed name names, never refused: the unlinked Person of that name, else the one linked Person of that name,
 * else a new unlinked one (PersonAdded). Names are unique only among unlinked Persons: two Claimants may share one.
 */
function personFor(slice: Slice, name: string, newId: string, expenseId: string, claimantId: string): { readonly id: string; readonly added: Event[] } {
  const same = named(slice.people, name);
  const found = same.find((p) => !p.claimantId) ?? (same.length === 1 ? same[0] : undefined);
  return found ? { id: found.id, added: [] } : { id: newId, added: [{ type: "PersonAdded", personId: newId, name: name.trim(), expenseId, claimantId }] };
}
type KindChanges = Pick<Extract<Event, { type: "ExpenseCorrected" }>["changes"], "kind" | "payback" | "ordererId">;
/**
 * The one way a payment becomes a Payback (paybacks spec: payee the colleague, Orderer the colleague): payback and its
 * Orderer, the payee's Person, set together; a payee new to the list joins it (PersonAdded, newId). MarkAsPayback, the Kind
 * chip and the What for? step all come here.
 */
function asPayback(slice: Slice, expense: ExpenseState, newId: string): { readonly changes: KindChanges; readonly added: Event[] } {
  const person = expense.payee?.trim() ? personFor(slice, expense.payee, newId, expense.id, expense.claimantId) : null;
  const changes: KindChanges = { ...changed("payback", !!expense.payback, true), ...changed("ordererId", expense.ordererId ?? null, person?.id ?? null) };
  return { changes, added: changes.ordererId ? (person?.added ?? []) : [] };
}
/**
 * A Kind chip's answer on one payment (SPEC-people §1): its kind; "payback" makes it a Payback (asPayback), and leaving it
 * makes the Claimant the Orderer again; its one bill still to come with no document is Fulfilled at payment unless it is an
 * Order's, as when it was logged. Refused while it is in a Payback link (offered or merged).
 */
function asKind(slice: Slice, expense: ExpenseState, to: PayeeKind, newId: string): { readonly changes: KindChanges; readonly added: Event[]; readonly bills: Event[] } | Rejected {
  const p = to === "payback" ? asPayback(slice, expense, newId) : null;
  const kind = p ? expense.kind : (to as LogExpense["kind"]);
  const changes: KindChanges = {
    ...changed("kind", expense.kind, kind),
    ...(p ? p.changes : { ...changed("payback", !!expense.payback, false), ...(expense.payback && changed("ordererId", expense.ordererId ?? null, null)) }),
  };
  const linking = expense.bills.some((b) => b.paybackOffered || (slice.peers?.[b.id] ?? []).some((x) => x.merged));
  if (changes.payback && linking) return reject("invalid_transition");
  const live = expense.bills.filter((b) => !b.cancelled);
  const waiting = changes.kind && live.length === 1 && live[0]!.paperlessId === null && !live[0]!.claim ? live[0]! : undefined;
  const fulfilledOn = kind === "online" ? null : expense.paidOn;
  const bills: Event[] =
    waiting && waiting.fulfilledOn !== fulfilledOn ? [{ type: "BillCorrected", billId: waiting.id, expenseId: expense.id, changes: { fulfilledOn: { from: waiting.fulfilledOn, to: fulfilledOn } }, differs: waiting.differs }] : [];
  return { changes, added: p?.added ?? [], bills };
}
/**
 * CorrectExpense's Kind chip and Ordered by (SPEC-people §1, §2), one way each: the kind remembered for the payee
 * (PayeeKindSet); a person payee answered for the first time gives the same answer to the Claimant's other open payments to
 * them that no one answered yet and that are not Paybacks; Ordered by names a Person (personFor), the Claimant's own name or
 * null is Me. changes: this payment's; events: the Persons added first, then the rest, in order.
 */
function peopleChanges(slice: Slice, expense: ExpenseState, command: CorrectExpense): { readonly changes: KindChanges; readonly events: Event[] | Rejected } {
  const ids = slice.newIds.slice(1); // the first is a Fund's new draft's (moveOntoDraft)
  const payee = expense.payee?.trim() || null;
  const memory = slice.people?.kinds ?? {};
  let changes: KindChanges = {};
  const events: Event[] = [];
  if (command.kind !== undefined) {
    const mine = asKind(slice, expense, command.kind, ids[0]!);
    if (!("changes" in mine)) return { changes, events: mine };
    changes = mine.changes;
    let seen = mine.added.reduce(apply, slice); // the payee's Person, once
    const answered = payee ? own(memory, payeeKey(payee)) : undefined;
    const others = payee && expense.payeeIsPerson && answered === undefined
      ? Object.values(slice.expenses).filter((e) => e.id !== expense.id && e.claimantId === expense.claimantId && e.payeeIsPerson && !e.payback && e.payee && payeeKey(e.payee) === payeeKey(payee) && !e.closedReason && !e.deleted && !onSubmittedClaim(e))
      : [];
    const theirs: Event[] = [];
    for (const e of others) {
      const t = asKind(seen, e, command.kind, ids[0]!);
      if (!("changes" in t)) continue; // one in a Payback link keeps its kind; the Edit sheet answers it on its own
      seen = t.added.reduce(apply, seen);
      if (Object.keys(t.changes).length) theirs.push(...t.added, { type: "ExpenseCorrected", expenseId: e.id, changes: t.changes }, ...t.bills);
    }
    events.push(
      ...mine.added,
      ...(payee && answered !== command.kind ? [{ type: "PayeeKindSet" as const, expenseId: expense.id, payee, kind: command.kind }] : []),
      ...mine.bills,
      ...theirs,
    );
  }
  if (command.orderedBy !== undefined) {
    if (changes.payback?.to ?? expense.payback) return { changes, events: rejectField("orderedBy") };
    const person = ordererOf(slice, command.orderedBy, ids[1]!, expense.id, expense.claimantId);
    // Against the Orderer it has now, so a Kind change in the same save (leaving a Payback: Me) never drops what was picked.
    const { ordererId: _, ...rest } = changes;
    const change = changed("ordererId", expense.ordererId ?? null, person.id);
    changes = { ...rest, ...change };
    if (change.ordererId) events.unshift(...person.added);
  }
  return { changes, events };
}
/** A payment Intake logs from what it read, with its one Bill to come (W1.4): LogDocument's new payment, and a removed part's. */
function paymentLogged(
  slice: Slice,
  [expenseId, billId]: readonly [string, string],
  claimantId: string,
  fields: Pick<Extract<Event, { type: "ExpenseLogged" }>, "kind" | "amount" | "paidOn" | "payee" | "vendor" | "orderRef" | "paymentMethodId" | "upiRef"> &
    Partial<Pick<Extract<Event, { type: "ExpenseLogged" }>, "payback" | "ordererId" | "payeeIsPerson">> & { samePaymentAs?: string; mergeWith?: readonly string[] },
): Event[] {
  const { fallback } = slice.links ?? NO_LINKS;
  return [
    { type: "ExpenseLogged", expenseId, claimantId, payback: false, whatFor: null, fundId: fallback.fundId, purposeId: fallback.purposeId, notes: null, source: "document", ...fields },
    { type: "BillAdded", billId, expenseId, kind: null, amount: fields.amount, fulfilledOn: fields.kind === "online" ? null : fields.paidOn, description: null, remarks: null, fromBillId: null },
  ];
}
/**
 * The one rule for what a new Payment total does to its Bills, on every path that changes it (CorrectExpense, the part
 * commands): from and to are the totals; paidOn, the first part's new day, only CorrectExpense's. An entry's No bill carries
 * its Payment's amount and date (refused when its Refunds would leave nothing); a bill to come with no document that waits
 * for exactly what was paid follows it, an Order's or a shop's, arrived or not (owner, 23 Dec 2026), but only as the
 * Payment's only Bill not cancelled, with nothing used up to bring back (payment round 3); otherwise moveExpected runs, so
 * lowered then raised is the before state. A Payment that couldn't be read gives its amount to its Bill still waiting with none.
 */
function paymentChanged(expense: ExpenseState, from: Money | null, to: Money | null, paidOn?: Change<string | null>): Event[] | Rejected {
  // An entry's sent No bill stays as sent: the Payment no longer carries to it.
  const entry = entryTaking(expense);
  if (entry && to && !leaves(to, refundedOf(expense, entry.id))) return rejectField("amount");
  if (entry) {
    const carried = { ...(to && { amount: { from, to } }), ...(paidOn && { fulfilledOn: paidOn }) };
    return Object.keys(carried).length ? [{ type: "BillCorrected", billId: entry.id, expenseId: expense.id, changes: carried, differs: entry.differs }] : [];
  }
  if (ownLineOf(expense)) return []; // lines moved onto a cash entry keep their money; its own line is derived afresh (ownLinesDerived, P6)
  if (!to) return [];
  // "Couldn't read this payment", amount entered (document-intake): its Bill still waiting with no amount takes it.
  if (!from) return expense.bills.filter((b) => !b.amount && !b.cancelled && b.paperlessId === null).map((b): Event => ({ type: "BillCorrected", billId: b.id, expenseId: expense.id, changes: { amount: { from: null, to } }, differs: false }));
  const live = expense.bills.filter((b) => !b.cancelled);
  const follows = live.length === 1 && !expense.bills.some(reopenable) ? live.find((b) => deriveBill(b) === "expected" && b.paperlessId === null && b.amount?.paise === from.paise) : undefined;
  if (follows) return to.paise === from.paise ? [] : [{ type: to.paise < from.paise ? "ExpectedBillReduced" : "ExpectedBillIncreased", billId: follows.id, expenseId: expense.id, amount: to }];
  return moveExpected(expense, to.paise - from.paise);
}
/**
 * `by` paise given back to an open Expense with no Bill waiting, past any excess it removes, reopen the Bills used up
 * (GLOSSARY), as takeOff used them in reverse: the leftover No bill up to its own amount (it is claimed without a bill, so
 * never more than was uncovered), then the rest onto the expected Bill, else the delivered one, at exactly that amount
 * (never its old amount plus it). Anything left with no Bill to take it shows in the Open amount.
 */
/** A Bill used up that a larger Payment can bring back (reopenUsedUp). */
const reopenable = (b: BillState) => !!b.cancelled && !!b.usedUp && !b.claim && !!b.amount;
function reopenUsedUp(expense: ExpenseState, by: number): Event[] {
  if (expense.closedReason) return [];
  const usedUp = expense.bills.filter(reopenable);
  const leftover = usedUp.findLast(isLeftover);
  const waiting = usedUp.findLast((b) => !b.fulfilledOn) ?? usedUp.findLast((b) => !isLeftover(b));
  let left = by - Math.max(0, excessOf(expense) ?? 0);
  const events: Event[] = [];
  for (const b of [leftover, waiting]) {
    if (!b || left <= 0) continue;
    const paise = b === leftover ? Math.min(b.amount!.paise, left) : left;
    const at = { billId: b.id, expenseId: expense.id };
    events.push({ type: "ExpectedBillReopened", ...at });
    if (paise !== b.amount!.paise) events.push({ type: paise < b.amount!.paise ? "ExpectedBillReduced" : "ExpectedBillIncreased", ...at, amount: { ...b.amount!, paise } });
    left -= paise;
  }
  return events;
}
/** An Order's expected Bill: not cancelled, goods not yet arrived, not on a draft Claim, with an amount. */
export const isExpected = (bill: BillState) => !bill.cancelled && !bill.fulfilledOn && !bill.claim && !!bill.amount;

function expectedBill(slice: Slice, billId: string) {
  const found = findBill(slice, billId);
  if (!found.ok) return found;
  if (!isExpected(found.bill)) return reject("invalid_transition");
  return { ...found, remainder: found.bill.amount! };
}

/**
 * While an Order still expects goods, a corrected Payment or Fulfilled Bill moves its difference onto the expected Bill:
 * an Order expects one Bill for the full Payment (W2.1), and mismatch waits until nothing is expected (FUNCTIONAL §3.1).
 * `by` is how many paise more are expected. More (`by` > 0) goes onto `bill`, the expected one unless named; with no Bill
 * waiting, it reopens the one an invoice used up, at exactly what came back, so it is never stranded (owner: never lose
 * money silently). Less (`by` < 0) is more covered (coveredMore): what was uncovered first, then off the Bills still
 * waiting, `bill` aside; any more a Mismatch, never refused (owner money rule).
 */
function moveExpected(expense: ExpenseState, by: number, bill = expense.bills.find(isExpected)): Event[] {
  if (by < 0) return coveredMore(expense, -by);
  if (!bill) return by > 0 ? reopenUsedUp(expense, by) : [];
  if (by === 0) return [];
  return [{ type: "ExpectedBillIncreased", billId: bill.id, expenseId: expense.id, amount: sum([bill.amount!, { paise: by, currency: bill.amount!.currency }]) }];
}
/**
 * `paise` more covered on an Expense (a smaller Payment, a Bill moved in): off the Bills still waiting only as far as its
 * Bills then exceed the Payment, as an attach takes it (takeOff); the rest is a Mismatch, never refused (owner money rule).
 */
const coveredMore = (expense: ExpenseState, paise: number) => takeOff(expense, pastPayment(expense, paise));

export const rejectField = (field: string, detail?: Rejected["detail"]): Rejected => ({ ok: false, reason: "validation", field, ...(detail && { detail }) });

export function apply(slice: Slice, event: Event): Slice {
  switch (event.type) {
    case "ExpenseLogged":
      return {
        ...slice,
        expenses: {
          ...slice.expenses,
          [event.expenseId]: {
            id: event.expenseId,
            claimantId: event.claimantId,
            draft: false,
            closedReason: null,
            kind: event.kind,
            amount: event.amount,
            payee: event.payee,
            paidOn: event.paidOn,
            whatFor: event.whatFor,
            fundId: event.fundId,
            purposeId: event.purposeId,
            paymentMethodId: event.paymentMethodId,
            ...(event.samePaymentAs && { samePaymentAs: event.samePaymentAs }),
            ...(event.mergeWith && { mergeWith: event.mergeWith }),
            ...(event.source === "document" && { source: event.source }),
            ...(event.payback && { payback: true }),
            ...(event.ordererId && { ordererId: event.ordererId }),
            ...(event.payeeIsPerson && { payeeIsPerson: true }),
            bills: [],
            refunds: [],
            writtenOff: zero, smallWriteOffs: [],
          },
        },
      };
    case "BillAdded": {
      const expense = slice.expenses[event.expenseId]!;
      const bill: BillState = {
        id: event.billId,
        kind: event.kind,
        amount: event.amount,
        billNo: event.billNo ?? null,
        billDate: event.billDate ?? null,
        fulfilledOn: event.fulfilledOn,
        paperlessId: event.paperlessId ?? null,
        differs: false,
        ...(event.vendor && { vendor: event.vendor }),
        ...(event.gstin && { gstin: event.gstin }),
        remarks: event.remarks,
        cancelled: false,
        closedAs: null,
        fromBillId: event.fromBillId,
        claim: null,
        ...(event.fromRefundId && { fromRefundId: event.fromRefundId }),
        ...(event.personAmount && { personAmount: event.personAmount }),
      };
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, bills: [...expense.bills, bill] } } };
    }
    case "ExpectedBillReduced":
    case "ExpectedBillIncreased":
      return updateBill(slice, event.expenseId, event.billId, { amount: event.amount });
    case "BillDocumentAttached": {
      const { type: _, billId, expenseId, ...attached } = event;
      return updateBill(slice, expenseId, billId, attached);
    }
    case "PaymentProofAttached": {
      const expense = slice.expenses[event.expenseId]!;
      const { upiRef: _, ...changes } = event.changes;
      const proofs = [...(expense.proofs ?? []), { paperlessId: event.paperlessId, movedFrom: null, ...(event.partId && { partId: event.partId }), ...(event.order && { order: event.order }) }];
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, ...after(changes), proofs } } };
    }
    case "PartAdded": {
      const { type: _, expenseId, partId: id, fromExpenseId, paid, ...facts } = event;
      const expense = slice.expenses[expenseId]!;
      const parts = [...(expense.parts ?? []), { id, ...facts, fromExpenseId: fromExpenseId ?? null }];
      const moved = fromExpenseId ? proofsMoved(slice.expenses[fromExpenseId]!, expense, () => true, id) : { [expenseId]: expense };
      return { ...slice, expenses: { ...slice.expenses, ...moved, [expenseId]: { ...moved[expenseId]!, parts, amount: paid.to } } };
    }
    case "PartCorrected": {
      const expense = slice.expenses[event.expenseId]!;
      const parts = expense.parts!.map((p) => (p.id === event.partId ? { ...p, ...after(event.changes) } : p));
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, parts, ...(event.paid && { amount: event.paid.to }) } } };
    }
    case "PartRemoved": {
      const expense = slice.expenses[event.expenseId]!;
      const parts = expense.parts!.filter((p) => p.id !== event.partId);
      const moved = event.toExpenseId ? proofsMoved(expense, slice.expenses[event.toExpenseId]!, (p) => p.partId === event.partId) : { [expense.id]: expense };
      const { parts: _, ...rest } = moved[expense.id]!;
      return { ...slice, expenses: { ...slice.expenses, ...moved, [expense.id]: { ...rest, ...(parts.length && { parts }), amount: event.paid.to } } };
    }
    case "OrderRefSaved":
    case "OrderRefCleared": {
      const expense = slice.expenses[event.expenseId]!;
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, orderRef: event.type === "OrderRefSaved" ? event.orderRef : null } } };
    }
    case "SamePaymentDeclined": {
      const expense = slice.expenses[event.expenseId]!;
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, samePaymentAs: null } } };
    }
    case "MergeAnswered": {
      const expense = slice.expenses[event.expenseId]!;
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, mergeWith: null } } };
    }
    case "ProofMovedFromDuplicate":
    case "ProofMoveFromDuplicateUndone":
    case "OrderConfirmationMoved":
    case "OrderConfirmationMoveUndone": {
      // The one document moves from the Expense that holds it, with its flag, as the writer moves its one row. An event
      // naming another holder is a bug: it fails here, never a silent copy (a copy without its flag would count as payment proof).
      const from = slice.expenses[event.fromExpenseId];
      const held = from?.proofs?.find((p) => p.paperlessId === event.paperlessId);
      if (!from || !held) throw new Error(`${event.type}: ${event.fromExpenseId} does not hold document ${event.paperlessId}`);
      const to = slice.expenses[event.toExpenseId]!;
      const proof = { paperlessId: event.paperlessId, movedFrom: movedFromOf(event), ...(held.order && { order: held.order }) };
      return {
        ...slice,
        expenses: {
          ...slice.expenses,
          [from.id]: { ...from, proofs: (from.proofs ?? []).filter((p) => p.paperlessId !== event.paperlessId) },
          [to.id]: { ...to, proofs: [...(to.proofs ?? []), proof] },
        },
      };
    }
    case "AutoAttached":
      return updateBill(slice, event.expenseId, event.billId, { autoAttach: event.attach });
    case "BillShareSet":
      return updateBill(slice, event.expenseId, event.billId, { share: event.share });
    case "BillFileNamed":
      return updateBill(slice, event.expenseId, event.billId, { fileName: event.to });
    case "PickedToClaim":
      return updateBill(slice, event.expenseId, event.billId, { pickedInstead: null, pickNotice: "picked" });
    case "BillPassedOver":
      return updateBill(slice, event.expenseId, event.billId, { pickedInstead: event.pickedBillId, ...(!event.again && { pickNotice: event.offDraft ? "passed_over_off_draft" : "passed_over" }) });
    case "PickEnded": // another Claimant's copy, not in the slice: written, not read again
      return slice.expenses[event.expenseId] ? updateBill(slice, event.expenseId, event.billId, { pickedInstead: null, pickNotice: "pick_ended" }) : slice;
    case "NoticeAcknowledged": {
      if (event.notice === "pick") return updateBill(slice, event.expenseId, event.billId, { pickNotice: null });
      if (event.pair !== undefined) return { ...slice, saidDifferent: false };
      if (event.paperlessId !== undefined) return { ...slice, sameFileNotices: slice.sameFileNotices?.filter((p) => p !== event.paperlessId) };
      if (event.different) return updateBill(slice, event.expenseId, event.billId, { differentNotice: false });
      const bill = slice.expenses[event.expenseId]!.bills.find((b) => b.id === event.billId)!;
      return updateBill(slice, event.expenseId, event.billId, { autoAttach: { ...bill.autoAttach!, notice: false } });
    }
    case "DocumentUnlinked":
      return updateBill(slice, event.expenseId, event.billId, { autoAttach: null });
    case "BillDocumentDetached":
      return updateBill(slice, event.expenseId, event.billId, { ...event.restored, paperlessId: null, differs: false, confirmed: [], autoAttach: null });
    case "BillRemovedFromClaim":
      return updateBill(slice, event.expenseId, event.billId, { claim: null, claimId: null });
    case "BillAddedToClaim":
      return updateBill(slice, event.expenseId, event.billId, { claim: "draft", claimId: event.claimId });
    case "BillLeftOnClaim":
      return updateBill(slice, event.expenseId, event.billId, { leftOnClaim: event.reason });
    case "ClaimCreated":
      return { ...slice, claims: { ...slice.claims, [event.claimId]: { id: event.claimId, claimantId: event.claimantId, fundId: event.fundId, status: "draft" } } };
    case "ClaimSubmitted":
      return claimMoved({ ...slice, claims: { ...slice.claims, [event.claimId]: { ...slice.claims![event.claimId]!, name: event.name } } }, event.claimId, "submitted");
    case "ClaimRecalled":
      return claimMoved(slice, event.claimId, "draft");
    case "ClaimFormAttached":
      return { ...slice, claims: { ...slice.claims, [event.claimId]: { ...slice.claims![event.claimId]!, formDigest: event.linesDigest } } };
    case "PaidMoreSent":
      return updateBill(slice, event.expenseId, event.billId, { sentPaidMore: event.amount });
    case "CoverSent":
      return updateBill(slice, event.expenseId, event.billId, { sentCover: event.amount });
    case "DraftLineChanged":
    case "PaymentLeftWithoutBill":
    case "SentLineDiffers":
    case "ClaimedOnSentLine":
    case "SharedBillReturned":
      return slice;
    case "ClaimReimbursed":
      return claimMoved(slice, event.claimId, "reimbursed");
    case "BillReimbursed":
      return updateBill(slice, event.expenseId, event.billId, { claim: "reimbursed" });
    case "ClaimDiscarded":
    case "DraftClaimRemoved": {
      const { [event.claimId]: _gone, ...claims } = slice.claims ?? {};
      return { ...slice, claims };
    }
    case "BillCancelled":
      return updateBill(slice, event.expenseId, event.billId, { cancelled: true, ...(event.reason === "used_up" && { usedUp: true }) });
    case "RefundExpected": {
      const expense = slice.expenses[event.expenseId]!;
      const refund: RefundState = {
        id: event.refundId,
        billId: event.billId,
        amount: event.amount,
        reason: event.reason,
        received: false,
        writtenOff: false,
        ...(event.claimAs && { claimAs: event.claimAs }),
        ...(event.whileSent && { whileSent: true }),
      };
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, refunds: [...expense.refunds, refund] } } };
    }
    case "RefundClaimedNet": {
      const expense = slice.expenses[event.expenseId]!;
      const refunds = expense.refunds.map((r) => (r.id === event.refundId ? { ...r, claimAs: "net" as const, whileSent: false } : r));
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, refunds } } };
    }
    case "RefundReceived": {
      const expense = slice.expenses[event.expenseId]!;
      const refunds = expense.refunds.map((r) => (r.id === event.refundId ? { ...r, received: true, receivedAmount: event.amount } : r));
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, refunds } } };
    }
    case "BillCorrected":
      return updateBill(slice, event.expenseId, event.billId, { ...after(event.changes), differs: event.differs, ...(event.personAmount && { personAmount: event.personAmount }) });
    case "DiffersConfirmed":
      return updateBill(slice, event.expenseId, event.billId, { differs: false });
    case "FieldsConfirmed": {
      const bill = slice.expenses[event.expenseId]!.bills.find((b) => b.id === event.billId)!;
      return updateBill(slice, event.expenseId, event.billId, { confirmed: [...(bill.confirmed ?? []), ...event.fields] });
    }
    case "FieldsUnconfirmed": {
      const bill = slice.expenses[event.expenseId]!.bills.find((b) => b.id === event.billId)!;
      return updateBill(slice, event.expenseId, event.billId, { confirmed: (bill.confirmed ?? []).filter((f) => !event.fields.includes(f)) });
    }
    case "NewerFileFound":
      return updateBill(slice, event.expenseId, event.billId, { newer: event.newer });
    case "NewerFileUsed":
      return updateBill(slice, event.expenseId, event.billId, { reread: true });
    case "NewerFileKept":
      return updateBill(slice, event.expenseId, event.billId, { newer: null, reread: false, setAside: event.checksum });
    case "NewerFileRead":
      return updateBill(slice, event.expenseId, event.billId, { newer: null, reread: false, checksum: event.checksum, confirmed: [], differs: false });
    case "NewerFileRefused": {
      const newer = slice.expenses[event.expenseId]!.bills.find((b) => b.id === event.billId)!.newer!;
      return updateBill(slice, event.expenseId, event.billId, { newer: { ...newer, refused: event.refused }, reread: false, setAside: event.checksum });
    }
    case "DifferentBillAdded":
      return updateBill(slice, event.expenseId, event.billId, { differentBy: event.by, differentFor: event.for, differentNotice: true });
    case "CheckRaised":
      return updateBill(slice, event.expenseId, event.billId, { couldAlsoBe: event.couldAlsoBe });
    case "CheckCleared":
      return updateBill(slice, event.expenseId, event.billId, { couldAlsoBe: null });
    case "RefundWrittenOff": {
      const expense = slice.expenses[event.expenseId]!;
      const refunds = expense.refunds.map((r) => (r.id === event.refundId ? { ...r, writtenOff: true } : r));
      const writtenOff = sum([expense.writtenOff, event.amount]);
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, refunds, writtenOff } } };
    }
    case "ExpenseRemainderWrittenOff": {
      const expense = slice.expenses[event.expenseId]!;
      const small = event.small ? [...expense.smallWriteOffs, event.amount] : expense.smallWriteOffs;
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, writtenOff: sum([expense.writtenOff, event.amount]), smallWriteOffs: small } } };
    }
    case "SmallWriteOffWithdrawn": {
      const expense = slice.expenses[event.expenseId]!;
      const smallWriteOffs = expense.smallWriteOffs.slice(0, -1);
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, writtenOff: minus(expense.writtenOff, event.amount), smallWriteOffs } } };
    }
    case "ExpenseClosed": {
      const expense = slice.expenses[event.expenseId]!;
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, closedReason: event.reason } } };
    }
    case "ExpenseDeleted":
    case "ExpenseRestored": {
      const { partOf: _, ...expense } = slice.expenses[event.expenseId]!;
      const partOf = event.type === "ExpenseDeleted" && event.partOf;
      return {
        ...slice,
        expenses: { ...slice.expenses, [event.expenseId]: { ...expense, deleted: event.type === "ExpenseDeleted", byMoveOf: (event.type === "ExpenseDeleted" && event.byMoveOf) || null, ...(partOf && { partOf }) } },
      };
    }
    case "ExpenseCorrected": {
      const expense = slice.expenses[event.expenseId]!;
      // a Purpose changed here has no name loaded: its lines' digest then differs from any form made before (stale_form)
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, ...after(event.changes), ...(event.changes.purposeId && { purposeName: null }) } } };
    }
    case "PersonAdded":
      return { ...slice, people: { kinds: {}, ...slice.people, persons: [...(slice.people?.persons ?? []), { id: event.personId, name: event.name, claimantId: null }] } };
    case "PersonLinked":
      return { ...slice, people: { kinds: {}, ...slice.people, persons: (slice.people?.persons ?? []).map((p) => (p.id === event.personId ? { ...p, claimantId: event.claimantId } : p)) } };
    case "PayeeKindSet":
      return { ...slice, people: { persons: [], ...slice.people, kinds: { ...slice.people?.kinds, [payeeKey(event.payee)]: event.kind } } };
    case "PayeeAliasLearned":
      return { ...slice, aliases: { ...slice.aliases, [payeeKey(event.payee)]: event.shop } };
    case "MarkedAsPayback":
    case "PaybackMarkUndone": // the mark's Undo gives back the Orderer it had
      return { ...slice, expenses: { ...slice.expenses, [event.expenseId]: { ...slice.expenses[event.expenseId]!, payback: event.type === "MarkedAsPayback", ordererId: event.ordererId ?? null, ...(event.type === "MarkedAsPayback" && { paybackWas: event.was ?? null }) } } };
    case "PaybackOffered":
    case "PaybackOfferCleared":
      return updateBill(slice, event.expenseId, event.billId, { paybackOffered: event.type === "PaybackOffered" });
    case "BillMerged":
    case "BillMergeUndone":
      return updateBill(slice, event.expenseId, event.billId, { paidBackInto: event.type === "BillMerged" ? event.intoBillId : null });
    case "DocumentKept":
    case "DocumentReturned":
      return updateBill(slice, event.expenseId, event.billId, { paperlessId: event.type === "DocumentKept" ? event.paperlessId : null });
    case "PaybackLinked":
    case "PaybackLinkUndone": {
      const linked = event.type === "PaybackLinked";
      const colleague = slice.expenses[event.expenseId]!;
      return { ...slice, expenses: { ...slice.expenses, [colleague.id]: { ...colleague, closedReason: linked ? "paid_back" : null, paidBackBy: linked ? event.paybackExpenseId : null } } };
    }
    case "BillMergedAsDuplicate":
    case "BillMergeAsDuplicateUndone":
      return updateBill(slice, event.expenseId, event.billId, { mergedInto: event.type === "BillMergedAsDuplicate" ? event.intoBillId : null });
    case "ExpenseClosedAsDuplicate":
    case "DuplicateReopened": {
      const closed = event.type === "ExpenseClosedAsDuplicate";
      const expense = slice.expenses[event.expenseId]!;
      const found = closed ? { duplicateOf: event.keptExpenseId, duplicateKeptPaid: event.keptPaid, duplicateMoved: event.moved } : { duplicateOf: null, duplicateKeptPaid: null, duplicateMoved: null };
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, closedReason: closed ? "duplicate" : null, ...found } } };
    }
    case "BillMoved":
    case "BillMovedFromDuplicate":
    case "BillMoveFromDuplicateUndone": {
      const from = slice.expenses[event.fromExpenseId]!;
      const to = slice.expenses[event.toExpenseId]!;
      const found = from.bills.find((b) => b.id === event.billId)!;
      // Moved on, it is no longer the kept Expense's by a Same thing (its Undo counts one fewer, and refuses).
      const bill = { ...found, movedFrom: event.type === "BillMovedFromDuplicate" ? event.fromExpenseId : null, home: (event.type === "BillMoved" && event.home) || null };
      return {
        ...slice,
        expenses: {
          ...slice.expenses,
          [from.id]: { ...from, bills: from.bills.filter((b) => b.id !== bill.id) },
          [to.id]: { ...to, bills: [...to.bills, bill] },
        },
      };
    }
    case "ExpectedBillClosedOut":
      return updateBill(slice, event.expenseId, event.billId, { cancelled: true, closedAs: event.choice });
    case "ExpectedBillReopened":
      return updateBill(slice, event.expenseId, event.billId, { cancelled: false, usedUp: undefined, closedAs: null });
    case "RemainderWrittenOff":
    case "RemainderWriteOffWithdrawn": {
      const expense = slice.expenses[event.expenseId]!;
      const writtenOff = event.type === "RemainderWrittenOff" ? sum([expense.writtenOff, event.amount]) : minus(expense.writtenOff, event.amount);
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, writtenOff } } };
    }
    case "RefundWithdrawn": {
      const expense = slice.expenses[event.expenseId]!;
      const refunds = expense.refunds.filter((r) => r.id !== event.refundId);
      return { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, refunds } } };
    }
    case "BillWithdrawn": {
      const expense = slice.expenses[event.expenseId]!;
      const bills = expense.bills.filter((b) => b.id !== event.billId);
      const withdrawn = { ...slice, expenses: { ...slice.expenses, [expense.id]: { ...expense, bills } } };
      const to = event.repointTo;
      if (!to) return withdrawn;
      const expenses = Object.fromEntries(Object.entries(withdrawn.expenses).map(([id, e]) => [id, { ...e, bills: e.bills.map((b) => (b.fromBillId === event.billId ? { ...b, fromBillId: to } : b)) }]));
      return { ...withdrawn, expenses };
    }
  }
}

/** The Payment proofs `which` picks move from one Expense to another, onto its added part partId (absent: its first). */
function proofsMoved(from: ExpenseState, to: ExpenseState, which: (p: NonNullable<ExpenseState["proofs"]>[number]) => boolean, partId?: string) {
  const moving = (from.proofs ?? []).filter(which).map(({ partId: _, ...p }) => ({ ...p, ...(partId && { partId }) }));
  return { [from.id]: { ...from, proofs: (from.proofs ?? []).filter((p) => !which(p)) }, [to.id]: { ...to, proofs: [...(to.proofs ?? []), ...moving] } };
}
/** A Claim and every Bill on it take this status. */
function claimMoved(slice: Slice, claimId: string, status: ClaimStatus): Slice {
  const claims = { ...slice.claims, [claimId]: { ...slice.claims![claimId]!, status } };
  const expenses = Object.fromEntries(
    // Back on a draft, a Bill is claimed as its Expense now stands (PaidMoreSent and CoverSent hold only while sent).
    Object.entries(slice.expenses).map(([id, e]) => [id, { ...e, bills: e.bills.map((b) => (b.claimId === claimId ? { ...b, claim: status, ...(status === "draft" && { sentPaidMore: null, sentCover: null }) } : b)) }]),
  );
  return { ...slice, claims, expenses };
}

/** A Bill's value for a review field; null: none. */
const valueOf = (bill: BillState, field: BillField) =>
  ({ total: bill.amount, date: bill.billDate, billNo: bill.billNo, vendor: bill.vendor ?? null, gstin: bill.gstin ?? null })[field];

/** CorrectBill's fields as Bill review names them. */
export const FIELD_OF = [["amount", "total"], ["billNo", "billNo"], ["billDate", "date"], ["vendor", "vendor"], ["gstin", "gstin"]] as const;

/** Each corrected field's value after the change. */
const after = (changes: Readonly<Record<string, Change<unknown>>>) =>
  Object.fromEntries(Object.entries(changes).map(([field, change]) => [field, change.to]));

function updateBill(slice: Slice, expenseId: string, billId: string, change: Partial<BillState>): Slice {
  const expense = slice.expenses[expenseId]!;
  const bills = expense.bills.map((b) => (b.id === billId ? { ...b, ...change } : b));
  return { ...slice, expenses: { ...slice.expenses, [expenseId]: { ...expense, bills } } };
}

// Status, Open amount, "why it's open" and Bill status are derived on read and never stored (design D3).
export type BillStatus = "expected" | "ready" | "claimed" | "reimbursed" | "cancelled";
/** deleted: only the audit log ever reads it; every other read leaves a deleted Expense out. */
export type ExpenseStatus = "draft" | "open" | "settled" | "closed" | "deleted";
/**
 * The first of the six reasons an open Expense is open, in this order; null for any other status, and null for an open
 * Expense none of them fits (see whyOpen).
 */
export type OpenReason =
  | { readonly code: "awaiting_goods" | "refund_owed" | "bill_missing" | "in_claim" | "ready_to_file" }
  | { readonly code: "mismatch"; readonly amount: Money };

export function deriveBill(bill: BillState): BillStatus {
  if (bill.cancelled) return "cancelled";
  if (bill.claim === "reimbursed") return "reimbursed";
  if (bill.claim) return "claimed"; // draft or submitted: removal from a draft sets it back to null, so ready again
  if (bill.fulfilledOn && (bill.paperlessId !== null || bill.kind === "no_bill")) return "ready";
  return "expected";
}

/**
 * A Bill's status as people read it (owner N9, 15 Dec 2026): one an invoice or a moved Bill used up is "covered by another
 * bill", never "cancelled"; an entry's own No bill a moved line Claimed without a bill used up is "claimed on the moved line"
 * (no bill covered it, N13). The Expense and Order page read models take a Bill's status from here; the audit trail keeps
 * deriveBill's. The words are the spec's (FUNCTIONAL W2.9).
 */
export type ShownBillStatus = BillStatus | "covered_by_another_bill" | "claimed_on_moved_line";
export const shownBill = (bill: BillState): ShownBillStatus =>
  bill.cancelled && bill.usedUp ? (ownNoBill(bill) ? "claimed_on_moved_line" : "covered_by_another_bill") : deriveBill(bill);

export type RefundStatus = "expected" | "received" | "written_off";
export const deriveRefund = (refund: RefundState): RefundStatus =>
  refund.received ? "received" : refund.writtenOff ? "written_off" : "expected";

/**
 * Open amount = Payment − Σ claimable amounts of Bills (not cancelled) − Σ Refunds (not written off) − Σ written off;
 * null while any of those amounts is blank. A written-off Refund counts once, in written off; a received one at what came
 * back (A3). A partial Refund claimed net counts here and in its Bill's claimable amount, so it moves nothing; one on a
 * Bill claimed in full is outside Dues and counts in neither (O4).
 */
/**
 * The Refunds the Open amount counts: not written off, not claimed in full; once received, at what came back (A3). A part
 * claimed in full counts once the rest of its Bill is returned (returnRest, owner P8): the Bill then covers nothing, the
 * money back all of it.
 */
const countedRefundAmounts = (expense: ExpenseState) =>
  expense.refunds
    .filter((r) => !r.writtenOff && (!outsideDues(r) || expense.refunds.some((x) => x.reason === "returned" && x.billId === r.billId)))
    .map((r) => (r.received && r.receivedAmount) || r.amount);
function openAmount(expense: ExpenseState): Money | null {
  const covering = [
    ...expense.bills.filter((b) => !b.cancelled).map((b) => claimableOf(expense, b).amount),
    ...countedRefundAmounts(expense),
    expense.writtenOff,
  ];
  if (!expense.amount || covering.some((m) => m === null)) return null;
  return minus(expense.amount, sum(covering as Money[]));
}

function whyOpen(expense: ExpenseState, open: Money | null): OpenReason | null {
  const live = expense.bills.filter((b) => !b.cancelled);
  if (live.some((b) => !b.fulfilledOn)) return { code: "awaiting_goods" };
  if (expense.refunds.some(awaited)) return { code: "refund_owed" };
  if (live.some((b) => b.paperlessId === null && b.kind !== "no_bill")) return { code: "bill_missing" };
  // The signed Open amount: positive when Bills, Refunds and written off fall short of the Payment.
  if (open && open.paise !== 0) return { code: "mismatch", amount: open };
  if (live.some((b) => deriveBill(b) === "claimed")) return { code: "in_claim" };
  // Owner decision S1 (27 Nov 2026): nothing left to wait for and at least one Bill to put on a Claim. Reimbursed and
  // cancelled Bills do not hold it back. A blank amount (no Open amount) fits none of the six: null.
  if (open?.paise === 0 && live.some((b) => deriveBill(b) === "ready")) return { code: "ready_to_file" };
  return null;
}

/** The one derivation of an Expense: status, Open amount, why it is open, and each Bill's status in the Expense's order. */
export function deriveExpense(expense: ExpenseState): {
  status: ExpenseStatus;
  openAmount: Money | null;
  reason: OpenReason | null;
  bills: BillStatus[];
} {
  const open = openAmount(expense);
  const bills = expense.bills.map(deriveBill);
  const at = (status: ExpenseStatus, reason: OpenReason | null = null) => ({ status, openAmount: open, reason, bills });
  if (expense.deleted) return at("deleted");
  if (expense.closedReason) return at("closed");
  if (expense.draft) return at("draft");
  const settled =
    open?.paise === 0 && bills.every((b) => b === "reimbursed" || b === "cancelled") && !expense.refunds.some(awaited);
  return settled ? at("settled") : at("open", whyOpen(expense, open));
}

/**
 * The Bills a close asks about (D2): each Fulfilled one with a document, not cancelled, and any on a submitted or
 * reimbursed Claim (a No bill too), but never one an earlier close left on its Claim (stillLeftOnClaim). One not yet
 * Fulfilled is cancelled as before, so a Move in the same close finds no expected Bill that stays.
 */
const billsAsked = (expense: ExpenseState) =>
  expense.bills.filter((b) => !b.cancelled && !stillLeftOnClaim(b) && ((!!b.fulfilledOn && b.paperlessId !== null) || locked(b)));
/**
 * Left on its submitted Claim (Leave on Claim) or its reimbursed one (Don't claim it) by a close, and not since
 * cancelled: no later close asks about it again; only a recall of a submitted Claim undoes it.
 */
const stillLeftOnClaim = (bill: BillState) => !!bill.leftOnClaim && !bill.cancelled;
/**
 * On an Expense a close keeps open (D2), the one rule for what Bills cancelled for a close no longer cover: each part
 * writes off at most `upTo` (default all) of what is still open, with its own close reason, and retags its Bills'
 * documents one by one as that close retags them. Nothing is written off on a closed Expense, nor blind while an amount
 * is blank.
 */
const writtenOffAndRetagged = (expense: ExpenseState, byClose: readonly { reason: CloseReason; upTo?: Money; bills: readonly BillState[] }[]) => {
  let open = expense.closedReason ? null : openAmount(expense);
  const events: Event[] = [];
  const jobs: Job[] = [];
  for (const { reason, upTo, bills } of byClose) {
    for (const { id, paperlessId } of bills) if (paperlessId !== null) jobs.push({ name: "paperless.setTags", data: { billId: id, paperlessId, ...CLOSE_TAGS } });
    if (!open || open.paise <= 0) continue;
    const amount = upTo && upTo.paise < open.paise ? upTo : open;
    events.push({ type: "ExpenseRemainderWrittenOff", expenseId: expense.id, reason, amount });
    open = minus(open, amount);
  }
  return { events, jobs };
};
/** The one shape check for a Bill's close choice (D2), for the core and the shell. */
export const isBillChoice = (c: unknown): c is BillCloseChoice => {
  const { choice, toExpenseId } = (typeof c === "object" && c !== null ? c : {}) as { choice?: unknown; toExpenseId?: unknown };
  return choice === "keep" || choice === "drop" || choice === "leave" || (choice === "move" && typeof toExpenseId === "string");
};
/** Close and Delete refuse a payment with a part that was a payment of its own (D3, r3 2): remove those parts first. */
const joinedParts = (expense: ExpenseState): Rejected | null => (expense.parts?.some((p) => p.fromExpenseId) ? { ...reject("invalid_transition"), detail: "parts" } : null);

/** The one rule for whether an Expense may be closed now, for CloseExpense and closeChoices: draft or open. */
function closable(slice: Slice, expenseId: string) {
  const expense = own(slice.expenses, expenseId);
  if (!expense) return reject("not_found");
  const { status } = deriveExpense(expense);
  if (status !== "draft" && status !== "open") return reject("invalid_transition");
  return { ok: true as const, expense };
}
/** A closed document loses its reimb:* tag and gains none (FUNCTIONAL §3.1; owner S5: no personal tag). */
const CLOSE_TAGS = { removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags: [] as string[] };
/**
 * keepAtMost: the most a close's kept Bills' claimable amounts may total, so its Open amount ends at ₹0.00, never below:
 * the Payment less the Refunds the Open amount counts, what is already written off and the Bills an earlier close left on
 * their Claim, and ₹0.00 when those reach the Payment. A Refund this close writes off still counts, as it moves into
 * Σ written off. Null while the Payment is blank.
 */
const keepAtMost = (expense: ExpenseState) => {
  if (!expense.amount) return null;
  const leftOn = expense.bills.filter(stillLeftOnClaim).map((b) => claimableOf(expense, b).amount!);
  const left = minus(expense.amount, sum([...countedRefundAmounts(expense), expense.writtenOff, ...leftOn]));
  return left.paise > 0 ? left : zero;
};
/**
 * Whether a close may keep this Bill (D2), for CloseExpense and closeChoices alike: never for a duplicate, whose invoice
 * belongs to another payment (Move it or Don't claim it); never while the Payment or its claimable amount is blank, as
 * what is left is unknown; never when nothing of the Payment is left to keep (keepAtMost ₹0.00): the amounts are
 * corrected first.
 */
const keepOffered = (reason: CloseReason, expense: ExpenseState, bill: BillState) =>
  reason !== "duplicate" && !!claimableOf(expense, bill).amount && (keepAtMost(expense)?.paise ?? 0) > 0;
/**
 * What the close sheet asks (D2), so it renders without guessing: each Bill with a
 * document and the choices it may take for this close reason (Keep not for a duplicate, nor while an amount is blank, nor with nothing left to keep; Move
 * only where MoveBill would take it, on the Bill's side; its target is the sheet's to pick), the most the kept Bills'
 * claimable amounts may total (keepAtMost; over it the close is refused, to correct the amounts first), and each
 * expected Refund to answer. The refusal CloseExpense would give when the Expense can't be closed.
 */
export function closeChoices(slice: Slice, expenseId: string, reason: CloseReason) {
  const found = closable(slice, expenseId);
  if (!found.ok) return found;
  if (!CLOSE_REASONS.includes(reason)) return rejectField("reason");
  const { expense } = found;
  return {
    ok: true as const,
    bills: billsAsked(expense).map((b) => ({
      billId: b.id,
      choices: [
        ...(keepOffered(reason, expense, b) ? (["keep"] as const) : []),
        ...(!expense.draft && !locked(b) && movable(expense, b) ? (["move"] as const) : []),
        b.claim === "submitted" ? ("leave" as const) : ("drop" as const),
      ] as BillCloseChoice["choice"][],
      // On a submitted Claim, Don't claim it is "recall that Claim first": RecallClaim, then drop.
      ...(b.claim === "submitted" && { recallFirst: b.claimId! }),
    })),
    keepAtMost: keepAtMost(expense),
    refunds: expense.refunds.filter(awaited).map((r) => r.id),
  };
}

/**
 * What Books shows on the Order page (W2.9) and which of its commands `decide` accepts now: the Fulfilled Bills with
 * Move and Detach, the Refunds with Refund received, "Still expected" with Item cancelled and No more invoices (a
 * leftover under LEFTOVER_QUESTION_FROM is asked "Close the order?", whose yes is Not claiming), and a closed-out
 * remainder with its Undo. Null when the Expense is not in the Actor's slice, or is not an online Order.
 */
export function orderPage(slice: Slice, expenseId: string, actor: Actor, now: Date) {
  const expense = slice.expenses[expenseId];
  if (expense?.kind !== "online") return null;
  // One validator: a command is offered only when decide would take it (a probe id stands in for new keys).
  const accepts = (command: Command) => decide({ ...slice, newIds: ["probe"] }, command, actor, now).ok;
  const offered = <T extends Command["type"]>(commands: [T, Command][]) => commands.filter(([, c]) => accepts(c)).map(([type]) => type);
  const today = now.toISOString().slice(0, 10);
  const expected = expense.bills.find(isExpected);
  const closed = expense.bills.find((b) => b.closedAs);
  return {
    // An Order's expected remainder is "Still expected", not a Bill; a closed-out one is shown with its choice.
    bills: expense.bills
      .filter((b) => b.fulfilledOn)
      .map((b) => ({
        id: b.id,
        status: shownBill(b),
        // Move needs a target to check; the Bill's own side is Detach's, so both are offered or neither.
        commands: accepts({ type: "DetachBill", billId: b.id }) ? (["MoveBill", "DetachBill"] as const) : [],
      })),
    refunds: expense.refunds.map((r) => ({
      id: r.id,
      // Claimed in full, the money back is handled outside Dues: never expected (O4).
      status: outsideDues(r) ? ("handled_outside" as const) : deriveRefund(r),
      commands: offered([
        ["MarkRefundReceived", { type: "MarkRefundReceived", refundId: r.id, refundedOn: today }],
        ["ClaimRefundShortfall", { type: "ClaimRefundShortfall", refundId: r.id }],
        ["UndoClaimRefundShortfall", { type: "UndoClaimRefundShortfall", refundId: r.id }],
      ]),
    })),
    stillExpected: expected
      ? {
          billId: expected.id,
          amount: expected.amount!,
          ask: expected.amount!.paise < LEFTOVER_QUESTION_FROM.paise ? ("close_order" as const) : ("three_way" as const),
          choices: (CLOSE_CHOICES as CloseChoice[]).filter((choice) => accepts({ type: "CloseOrder", billId: expected.id, choice })),
          commands: offered([
            ["ExpectRefund", { type: "ExpectRefund", billId: expected.id, amount: { paise: 1, currency: "INR" } }],
            ["CloseOrder", { type: "CloseOrder", billId: expected.id, choice: "not_claiming" }],
          ]),
        }
      : null,
    closedOut: closed
      ? {
          billId: closed.id,
          choice: closed.closedAs!,
          amount: closed.amount!,
          commands: offered([["UndoCloseOrder", { type: "UndoCloseOrder", billId: closed.id }]]),
        }
      : null,
  };
}
