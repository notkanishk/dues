// Every string of one payment's page (payment spec 23 Dec; word sheet WORDS-22dec by number where it has one, else the
// spec's drafts, all pending the owner's yes). Home's words where the same thing is said. Plain words: "bill", never "invoice".
import { formatRupees, type Money } from "@/src/money/money";
import { amountPart, type Line, NOTHING, refPart } from "../../_home/words";

export { amountPart, refPart, NOTHING };

const dayMonth = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const dayMonthYear = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "8 Dec" and "9 Dec 2026", from a business date. */
export const short = (d: string) => dayMonth.format(new Date(`${d}T00:00:00Z`));
export const long = (d: string) => dayMonthYear.format(new Date(`${d}T00:00:00Z`));

// ---- Bar and head ----
export const BACK_HOME = "Dues, back to Home";
/** Read aloud before the label line: "Order E-213: " or "Payment E-213: ". */
export const spoken = (online: boolean, ref: string) => `${online ? "Order" : "Payment"} ${ref}: `;

// ---- The status (spec table; B2 #12–#17, #21, #25, #30, #31) ----
export const STATUS = {
  closedPaidBack: (name: string) => ({ title: "Closed", text: [`${name} paid you back, so this payment is closed. ${NOTHING}`] as Line }),
  closedDuplicate: () => ({ title: "Closed", text: [`It is the same payment as another one, which stays. ${NOTHING}`] as Line }),
  closedWrittenOff: () => ({ title: "Closed", text: [`You closed it without claiming the rest. ${NOTHING}`] as Line }),
  settled: () => ({ title: "Money received", text: [`The university paid the claim this payment was on. ${NOTHING}`] as Line }),
  check: (n: number, one: { amount: Money | null; ref: string } | null) => ({
    title: `Check ${n} ${n === 1 ? "bill" : "bills"}`,
    text: (one
      ? [...(one.amount ? [amountPart(one.amount), " on bill "] : ["Bill "]), refPart(one.ref), " is what Dues read. Confirm it before the bill can be claimed."]
      : [`Dues read ${n} bills on this payment. Confirm what it read before they can be claimed.`]) as Line,
  }),
  mismatch: (open: Money) => {
    const by: Money = { ...open, paise: Math.abs(open.paise) };
    return {
      title: `Doesn't add up by ${formatRupees(by)}`,
      text: (open.paise > 0
        ? [amountPart(by), " of what you paid has no bill or refund. Add a bill, record a refund, or correct what you paid."]
        : ["The bills come to ", amountPart(by), " more than you paid. Correct a bill or what you paid."]) as Line,
    };
  },
  refund: (amount: Money, from: string | null) => ({ title: "Refund to come", text: [amountPart(amount), ` is coming back from ${from ?? "the shop"}. Mark it received when it lands.`] as Line }),
  notArrived: "Not arrived yet",
  needsBill: "Needs a bill",
  ready: () => ({ title: "Ready to claim", text: ["Nothing is missing on this payment. Prepare the claim from Home."] as Line }),
  onClaim: () => ({ title: "On a claim", text: [NOTHING] as Line }),
  nothing: () => ({ title: "Nothing needs you", text: [NOTHING] as Line }),
};
export const MAIN = { check: "Check the bill", correct: "Correct what you paid", refund: "Refund received" };
export const MORE = "More";

// ---- Bills (spec "Words still pending" 2, 4) ----
export const BILLS = "Bills";
export const BILLS_AND_REFUNDS = "Bills and refunds";
export const NO_BILLS = "No bill on this payment.";
export const BILL_TO_COME = "Bill to come";
export const NO_BILL = "No bill";
export const billTitle = (ref: string): Line => ["Bill ", refPart(ref)];
export const BILL_STATE = {
  notArrived: "Not arrived yet.",
  arrived: (on: string) => `Arrived ${short(on)}.`,
  toCheck: "Not confirmed yet.",
  ready: "Ready to claim.",
  claimed: "On a claim.",
  reimbursed: "Money received.",
  cancelled: "Item cancelled.",
  // FUNCTIONAL W2.9 (N9, N13); word sheet #22, #23 name the bill or the money when the read gives them: it does not yet.
  covered: "Included in another bill.",
  movedLine: "Included in money you moved here.",
};
export const billFine = (no: string | null, date: string | null): Line => [...(no ? ["No. ", refPart(no)] : []), ...(no && date ? [", "] : []), ...(date ? [short(date)] : [])];
export const youClaim = (claimable: Money, less: Money | null): Line => ["You claim ", amountPart(claimable), ...(less ? [", less the ", amountPart(less), " refund."] : ["."])];
export const REFUND = {
  toCome: "Refund to come",
  received: "Refund received",
  stopped: "Refund",
  notBack: "Not back yet.",
  cameBack: (on: string) => `Came back ${short(on)}.`,
  stoppedLine: "Dues stopped waiting for it.",
};
export const moreFor = (ref: string | null) => (ref ? `More for bill ${ref}` : "More for the bill to come");

// ---- Details ----
export const DETAILS = "Details";
export const EDIT = "Edit";
export const EDIT_LABEL = "Edit this payment";
export const DETAIL = { paidOn: "Paid on", paidWith: "Paid with", upi: "UPI reference", fund: "Claim from", purpose: "Trip or event", order: "Order number", note: "Note" };

// ---- Foot ----
export const HOME = "Home";
export const HOME_FINE = "Everything that needs you";

// ---- The payment's More (part 1: Delete only) ----
export const DELETE = { name: "Delete", line: "It was added by mistake.", title: "Delete this payment" };
export const DELETED = "Deleted";
export const deleted = (ref: string): Line => [refPart(ref), " was deleted."];
export const restored = (ref: string): Line => [refPart(ref), " is back as it was."];

// ---- Refund received ----
export const REFUND_BLOCK = { on: "Came back on", amount: "How much came back", error: "Type how much came back first.", title: "Refund received" };
export const cameBack = (amount: Money, on: string): Line => [amountPart(amount), ` came back on ${short(on)}.`];

// ---- The Edit sheet ----
export const SHEET = { title: "Edit payment", save: "Save changes", changeFirst: "Change something first.", amountFirst: "Type what you paid first.", nothingElse: "Nothing else changes.", changed: "Payment changed.", takeOff: (name: string) => `Take ${name} off this payment` };
/** The fields a retried save names as not saved ("Your later change to paid to was not saved."). */
export const FIELD_NAMES = { amount: "what you paid", payee: "paid to", paidOn: "paid on", whatFor: "what for", fundId: "claim from", purposeId: "trip or event", paymentMethodId: "paid with" } as const;

// ---- What a change does on this page, present before and past after (word sheet B9) ----
/** The payment's own change, said whenever what you paid changes, so "Nothing else changes." never follows it. */
export const paidChange = (from: Money | null, to: Money): Line => ["What you paid: ", ...(from ? [amountPart(from), " to "] : []), amountPart(to), "."];
export const billToCome = (to: Money, past: boolean): Line => [past ? "The bill to come changed to " : "The bill to come changes to ", amountPart(to), "."];
/** Any other bill's new amount (round 3): "B-12 on E-31 changes to ₹5,000.00." */
export const billChange = (bill: string | null, on: string | null, to: Money, past: boolean): Line => [
  ...(bill ? [refPart(bill)] : ["A bill"]),
  ...(on ? [" on ", refPart(on)] : []),
  past ? " changed to " : " changes to ",
  amountPart(to),
  ".",
];
/** Money claimed with no bill, on the next claim (on: null) or on a payment: "₹2,000.00 claimed with no bill on your next claim changes to ₹1,000.00." */
export const noBillChange = (from: Money | null, to: Money, on: string | null, past: boolean): Line => [
  ...(from ? [amountPart(from), " claimed with no bill"] : ["What you claimed with no bill"]),
  ...(on ? [" on ", refPart(on)] : [" on your next claim"]),
  past ? " changed to " : " changes to ",
  amountPart(to),
  ".",
];
/** The next claim left empty goes with its last bill (round 3 words). */
export const draftGone = (past: boolean): Line => [past ? "Your next claim was removed: nothing else was on it." : "Your next claim is removed: nothing else is on it."];
/** A refund back for less leaves the difference open (word sheet (a)): the same sentence before (present) and after (past). */
export const keptBack = (amount: Money, by: string | null, ref: string, past: boolean): Line => [
  `${by ?? "The shop"} ${past ? "kept" : "keeps"} `,
  amountPart(amount),
  `, which ${past ? "was" : "is"} left to sort out on `,
  refPart(ref),
  ".",
];

// ---- Refusals (word sheet B7 #98, B8 #105–#107) ----
export const REFUSED = {
  locked: "It's on a claim you've sent. Take that claim back first.",
  undoClaimed: (ref: string) => `Can't bring ${ref} back: its bill is on a claim you've sent. Take that claim back first.`,
  undoGone: (ref: string) => `Can't bring ${ref} back: its bill was cancelled. ${NOTHING}`,
  // #107; the read does not say which order holds the bill now.
  // the reader took one of its documents in again after the Delete: another live bill holds that file now
  undoTaken: (ref: string) => `Can't bring ${ref} back: one of its bills came in again since, as a new payment. ${NOTHING}`,
  undoNotExact: (ref: string) => `Can't bring ${ref} back: deleting it also changed your next claim, and Undo can't change that back. ${NOTHING}`,
  undoMoneyBack: (ref: string) => `Can't bring ${ref} back: a refund on its bill keeps it with the order it moved to. ${NOTHING}`,
};
