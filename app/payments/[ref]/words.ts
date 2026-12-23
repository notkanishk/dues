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
  arrived: (on: string) => `Arrived ${short(on)}. Needs a bill.`,
  toCheck: "Not confirmed yet.",
  ready: "Ready to claim.",
  claimed: "On a claim.",
  reimbursed: "Money received.",
  cancelled: "Item cancelled.",
  covered: "Covered by another bill.", // FUNCTIONAL W2.9 (N9)
  movedLine: "Claimed on the moved line.", // FUNCTIONAL W2.9 (N13)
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
export const cameBack = (amount: Money, on: string, short_: Money | null): Line => [amountPart(amount), ` came back on ${short(on)}`, ...(short_ ? [", ", amountPart(short_), " less than expected."] : ["."])];

// ---- The Edit sheet ----
export const SHEET = { title: "Edit payment", save: "Save changes", changeFirst: "Change something first.", amountFirst: "Type what you paid first.", nothingElse: "Nothing else changes.", changed: "Payment changed.", takeOff: (name: string) => `Take ${name} off this payment` };

// ---- Refusals (word sheet B7 #98, B8 #105–#107) ----
export const REFUSED = {
  locked: "It's on a claim you've sent. Take that claim back first.",
  undoClaimed: (ref: string) => `Can't bring ${ref} back: its bill is on a claim you've sent. Take that claim back first.`,
  undoGone: (ref: string) => `Can't bring ${ref} back: its bill was cancelled. ${NOTHING}`,
};
