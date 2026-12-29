// Every string of one payment's page (payment spec 23 Dec; word sheet WORDS-22dec by number where it has one, else the
// spec's drafts, all pending the owner's yes). Home's words where the same thing is said. Plain words: "bill", never "invoice".
import { formatRupees, type Money } from "@/src/money/money";
import * as HW from "../../_home/words";
import { ago, amountPart, type Line, NOTHING, refPart, refundAwaited } from "../../_home/words";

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
  /** Settled with no bill paid by the university: its bills cancelled, no money still to come back (brief 23 Dec, new words). */
  nothingLeft: () => ({ title: "Nothing left to claim", text: [`Its bills were cancelled and no money is still to come back. ${NOTHING}`] as Line }),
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
        : ["The bills come to ", amountPart(by), " more than you paid. If you paid the rest in another go, add a part. Else correct a bill or what you paid."]) as Line,
    };
  },
  refund: (amount: Money, from: string | null) => ({ title: "Refund to come", text: [amountPart(amount), ` is coming back from ${from ?? "the shop"}. Mark it received when it lands.`] as Line }),
  notArrived: "Not arrived yet",
  needsBill: "Needs a bill",
  ready: () => ({ title: "Ready to claim", text: ["Nothing is missing on this payment. Prepare the claim from Home."] as Line }),
  onClaim: () => ({ title: "On a claim, waiting for money", text: [NOTHING] as Line }), // word sheet B2: a bill on a sent claim
  /** Every claimed bill on the next claim, none sent (sheet B1 "Not sent yet" family). */
  nextClaim: () => ({ title: "On your next claim", text: STATUS.ready().text }),
  nothing: () => ({ title: "Nothing needs you", text: [NOTHING] as Line }),
};
/**
 * The same table on a look at another person's payment (everyone spec 25 Dec, word sheet 66 to 72): N is the person, in
 * the third person, and every status ends "Nothing for you to do." The titles are the page's own but "Nothing needs N".
 */
export const LOOK_STATUS = {
  closedPaidBack: (by: string, n: string) => ({ title: "Closed", text: [`${by} paid ${n} back, so this payment is closed. ${NOTHING}`] as Line }),
  closedWrittenOff: (n: string) => ({ title: "Closed", text: [`${n} closed it without claiming the rest. ${NOTHING}`] as Line }),
  check: (count: number, one: { amount: Money | null; ref: string } | null, n: string) => ({
    title: `${count} ${count === 1 ? "bill" : "bills"} to check`, // a state, not an order (fix round 2)
    text: (one
      ? [...(one.amount ? [amountPart(one.amount), " on bill "] : ["Bill "]), refPart(one.ref), ` is what Dues read. ${n} confirms it before the bill can be claimed. ${NOTHING}`]
      : [`Dues read ${count} bills on this payment. ${n} confirms what it read before they can be claimed. ${NOTHING}`]) as Line,
  }),
  mismatch: (open: Money, n: string) => {
    const by: Money = { ...open, paise: Math.abs(open.paise) };
    return {
      title: STATUS.mismatch(open).title,
      text: (open.paise > 0 ? [amountPart(by), ` of what ${n} paid has no bill or refund. ${NOTHING}`] : ["The bills come to ", amountPart(by), ` more than ${n} paid. ${NOTHING}`]) as Line,
    };
  },
  refund: (amount: Money, from: string | null) => ({ title: "Refund to come", text: [amountPart(amount), ` is coming back from ${from ?? "the shop"}. ${NOTHING}`] as Line }),
  waiting: (days: number) => [`Paid ${ago(days)}. No bill has come for it yet. ${NOTHING}`] as Line,
  ready: () => ({ title: "Ready to claim", text: [`Nothing is missing on this payment. ${NOTHING}`] as Line }),
  nextClaim: (n: string) => ({ title: `On ${n}'s next claim`, text: LOOK_STATUS.ready().text }),
  nothing: (n: string) => ({ title: `Nothing needs ${n}`, text: [NOTHING] as Line }),
};
/** The Bill limit's why on a look (everyone spec 25 Dec): bill review's own warning, the person named instead of "you". */
export const LOOK_LIMIT_WHY = (n: string) => `Finance usually turns down a single bill this large. ${n} can still claim it.`;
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
  claimed: "On a sent claim.", // word sheet B2
  nextClaim: "On your next claim.", // a draft claim (sheet B1)
  lookNextClaim: (n: string) => `On ${n}'s next claim.`,
  reimbursed: "Money received.",
  cancelled: "Item cancelled.",
  closedOut: "No more bills coming.",
  // FUNCTIONAL W2.9 (N9, N13); word sheet #22, #23 name the bill or the money when the read gives them: it does not yet.
  covered: "Included in another bill.",
  movedLine: "Included in money you moved here.",
  /** The same on a look: who moved it, by name (fix round 2). */
  lookMovedLine: (n: string) => `Included in money ${n} moved here.`,
};
export const billFine = (no: string | null, date: string | null): Line => [...(no ? ["No. ", refPart(no)] : []), ...(no && date ? [", "] : []), ...(date ? [short(date)] : [])];
/** A bill's claim line on a look: "N claims ₹2,100.00, less the ₹480.00 refund." (word sheet 72). */
export const theyClaim = (n: string, claimable: Money, less: Money | null): Line => [`${n} claims `, amountPart(claimable), ...(less ? [", less the ", amountPart(less), " refund."] : ["."])];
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
export const DETAIL = { paidOn: "Paid on", paidWith: "Paid with", upi: "UPI reference", fund: "Claim from", purpose: "Trip or event", orderedBy: "Ordered by", order: "Order number", note: "Note" };

export { HOME } from "../../_home/words";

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
export const FIELD_NAMES = { amount: "what you paid", payee: "paid to", paidOn: "paid on", whatFor: "what for", fundId: "claim from", purposeId: "trip or event", paymentMethodId: "paid with", kind: "kind of payment", orderedBy: "ordered by" } as const;

// ---- What a change does on this page, present before and past after (word sheet B9) ----
/** The payment's own change, said whenever what you paid changes, so "Nothing else changes." never follows it. */
export const paidChange = (from: Money | null, to: Money): Line => ["What you paid: ", ...(from ? [amountPart(from), " to "] : []), amountPart(to), "."];
export const billToCome = (to: Money, past: boolean): Line => [past ? "The bill to come changed to " : "The bill to come changes to ", amountPart(to), "."];
/** Word sheet #111: "E-12 waits for ₹100.00 less." */
export const waitsLess = (on: string | null, by: Money, past: boolean): Line => [...(on ? [refPart(on)] : ["This payment"]), past ? " now waits for " : " waits for ", amountPart(by), " less."];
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

// ---- Payment parts (owner P1, 28 Dec; design section 4, proposed words) ----
export const PARTS = {
  goes: (n: number) => `Paid in ${n} goes`,
  screenshot: "Screenshot",
  /** Its More item, and the Add sheet. */
  more: { name: "Add a part", line: "You paid for this in more than one go." },
  title: "Add a part",
  add: "Add part",
  already: "Already in Dues?",
  /** One of them, as a choice (r2 14): "E-214, ₹3,000.00, paid 19 Dec". */
  pick: (ref: string, amount: Money, on: string) => `${ref}, ${formatRupees(amount)}, paid ${short(on)}`,
  /** The parts list in Details, for screen readers (r2 15: "Paid in 2 goes" is said once, under the amount). */
  list: "Parts",
  /** A payment that became a part, in place of its bills (r2 12): "The bill is on E-213." */
  billOn: "The bill is on ",
  paid: (on: string) => `paid ${short(on)}`,
  loading: "Finding your payments…",
  /** A typed part like a payment Dues has: a warning, never a block. */
  alsoIs: (ref: string, amount: Money, on: string): Line => [refPart(ref), " is also ", amountPart(amount), ` paid ${short(on)}. If it is this part, pick it above.`],
  isPaidIn: (n: number): Line => [`This payment is paid in ${n} goes.`],
  becomes: (ref: string | null, past: boolean): Line => [...(ref ? [refPart(ref)] : ["That payment"]), past ? " became part of this payment and left your lists." : " becomes part of this payment and leaves your lists."],
  billGoes: (ref: string, past: boolean): Line => [refPart(ref), past ? "'s bill to come went with it." : "'s bill to come goes with it."],
  added: "Part added",
  paidIn: (total: Money, n: number): Line => [amountPart(total), ` paid in ${n} goes.`],
  /** A part's own sheet; the first part's amount is the Edit sheet's "First go". */
  sheet: (on: string) => `Part paid ${short(on)}`,
  firstGo: "First go",
  remove: "Remove this part",
  comesOff: (amount: Money, on: string, past: boolean): Line => [amountPart(amount), ` paid ${short(on)} ${past ? "came" : "comes"} off this payment.`],
  ownAgain: (ref: string | null): Line => [...(ref ? [refPart(ref)] : ["It"]), " is a payment of its own again."],
  ownNew: (past: boolean): Line => [past ? "It became a payment of its own, with its screenshot." : "It becomes a payment of its own, with its screenshot."],
  /** A part off or smaller under bills that stay (r2 13): the status change it makes, said before and after. */
  shortNow: (by: Money, bills: number, past: boolean): Line => [past ? "It no longer adds up: " : "It will no longer add up: ", bills === 1 ? "the bill is " : "the bills come to ", amountPart(by), " more than you paid."],
  removed: "Part removed",
  goWith: (n: number, past: boolean): Line => [`Its ${n} parts ${past ? "went" : "go"} with it.`],
  partOf: (ref: string) => ({ title: `Part of ${ref}`, text: [`It is one of the goes ${ref} was paid in. ${NOTHING}`] as Line }),
  /** Close, Same and Keep refused for its parts (detail parts). */
  removeFirst: (ref: string, n: number) => `${ref} was paid in ${n} goes. Remove its parts first.`,
  removeFirstToDelete: (ref: string, n: number) => `${ref} was paid in ${n} goes. Remove its joined parts first, then delete it.`,
  undoPart: (ref: string, of: string) => `Can't bring ${ref} back here: it is part of ${of}. Remove that part on ${of} instead.`,
};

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

// ---- Part 2: a bill's More (spec "Under a bill's More"; word sheet B5, B6, B9) ----
/** Each item's name and the one line saying when to use it (spec table; #69, #71). */
export const BILL_MORE = {
  cancel: { name: "Item cancelled", line: "The shop cancelled this item." },
  return: { name: "Item returned", line: "You sent this item back." },
  refund: { name: "Refund coming", line: "Part of this bill's money is coming back." },
  detach: { name: "Make it its own payment", line: "This bill was paid for separately." },
  move: { name: "Move to another payment", line: "This bill belongs to another payment of yours." },
  noMore: { name: "No more bills coming", line: "Nothing else will arrive for this money." },
} as const;
/** Move to another payment (owner H2, 28 Dec): the picker, its result and why the engine refuses. */
export const MOVE = {
  pick: "Which payment is it for?",
  waiting: "Waiting for a bill",
  all: "Show all open payments",
  others: "Other open payments",
  none: "None of your other payments is waiting for a bill.",
  noneOpen: "You have no other open payments.",
  loading: "Finding your payments…",
  paid: (on: string) => `Paid ${short(on)}`,
  done: "Bill moved",
  /** Its Undo: the bill back where it was. */
  back: (bill: string, ref: string): Line => [refPart(bill), " is back on ", refPart(ref), "."],
  refundStays: `Money came back on this bill, so it stays with this payment. ${NOTHING}`,
  cant: "That payment can't take this bill now. Pick another one.",
  /** Its Undo refused (fix round 1, item 3): each ends with the next step. */
  undoChanged: "This bill changed after it moved, so Undo can't put it back exactly. Check it on the payment it is on now, or move it again from there.",
  undoPaidMore: "You paid more than this bill, so Undo can't confirm it again by itself. Move it here again from the payment it is on now, then say why you paid more when you check it.",
};
/** Refund coming: how much, and how the bill is claimed (#83, #84). net, before an amount is typed: no figure to show. */
export const REFUND_COMING = {
  amount: "How much is coming back",
  error: "Type how much is coming back first.",
  claimAs: "How to claim the bill",
  tooMuch: "That's more than is left of this bill.",
  net: (claim: Money | null, back: Money | null): Line => (claim && back ? ["Claim ", amountPart(claim), " (less the ", amountPart(back), " refund)"] : ["Claim it less the refund"]),
  full: (bill: Money): Line => ["Claim the full bill (", amountPart(bill), ")"],
};
/** No more bills coming: the question and its three answers (#72–#77). */
export const NO_MORE = {
  ask: (left: Money): Line => [amountPart(left), " of this order has no bill. What happened?"],
  askSmall: (left: Money): Line => [amountPart(left), " left over. Close the order without claiming it?"],
  /** left: all the rest, which the refund is for (CloseOrder refund_coming). */
  refund: { name: "Refund coming", line: (left: Money): Line => ["The rest, ", amountPart(left), ", is coming back."] },
  /** what the engine adds with no bill (its preview: the part nothing else covers), which can be less than the rest */
  claim: { name: "Claim it with no bill", line: (adds: Money): Line => ["You still paid it. ", amountPart(adds), " goes on your next claim with no bill."] },
  drop: { name: "Don't claim it", line: (_left: Money): Line => ["You cover it yourself. Nothing is claimed."] },
};
/** The ₹20.00 a refund came back short (#85; spec "Claim the ₹20.00"). */
export const claimShort = (amount: Money) => `Claim the ${formatRupees(amount)}`;
export const SHORT_CLAIMED = { title: "Ready to claim", line: (amount: Money): Line => ["You claim the ", amountPart(amount), " the shop kept, with no bill."] };
export const UNDONE = "Undone.";

// ---- The Close sheet (spec "The Close sheet") ----
export const CLOSE = {
  name: "Close this payment",
  line: "You won't claim the rest, or it is the same as another payment.",
  title: "Close this payment",
  why: "Why",
  reasons: { written_off: "I won't claim the rest", duplicate: "Same as another payment" },
  bill: (ref: string, amount: Money | null): Line => ["Bill ", refPart(ref), ...(amount ? [", ", amountPart(amount)] : [])],
  choices: { keep: "Still claim it", drop: "Don't claim it", leave: "Leave it on the sent claim" },
  refund: (amount: Money): Line => ["Refund of ", amountPart(amount)],
  refundChoices: { expected: "Still expect it", written_off: "Stop waiting for it" },
  answerFirst: "Answer each question first.",
  go: "Close payment",
  closed: (ref: string): Line => [refPart(ref), " was closed."],
  tooMuch: "The bills you still claim come to more than is left of what you paid. Correct a bill or what you paid first.",
  // r2, item 8: one sentence per refusal (proposed words)
  cantKeep: (bill: string) => `"Still claim it" isn't possible for ${bill} now. Choose another answer for it.`,
  cantLeave: (bill: string) => `${bill} isn't on a claim you've sent, so it can't stay on one. Choose another answer for it.`,
  /** Answers that change nothing: nothing is sent (r2, item 4). */
  nothing: "Nothing changes.",
  /** A kept bill holds the payment open (r2, item 4; proposed words). */
  staysOpen: (ref: string, bills: readonly string[], past: boolean): Line => [
    refPart(ref),
    past ? " stayed open for " : " stays open for ",
    ...bills.flatMap((b, i): Line => [...(i ? [i === bills.length - 1 ? " and " : ", "] : []), refPart(b)]),
    ".",
  ],
};

// ---- What these steps change (word sheet B9 #109, #114–#118; the rest proposed) ----
export const PART2 = {
  toComeCancelled: (past: boolean): Line => [past ? "The bill to come was cancelled." : "The bill to come is cancelled."],
  refundExpected: refundAwaited,
  /** A part back on a bill claimed in full: Dues neither waits for it nor counts it (r2, item 2; proposed words). */
  untracked: (whole: Money | null, back: Money): Line => [...(whole ? ["You claim the whole ", amountPart(whole), ". "] : ["You claim the whole bill. "]), "The ", amountPart(back), " coming back is not tracked by Dues."],
  refundStopped: (amount: Money, past: boolean): Line => [past ? "Dues stopped waiting for the " : "Dues stops waiting for the ", amountPart(amount), " refund."],
  notClaimed: (amount: Money, on: string | null): Line => [amountPart(amount), ...(on ? [" of ", refPart(on)] : []), " won't be claimed."],
  claimableAgain: (amount: Money, on: string | null): Line => [amountPart(amount), ...(on ? [" of ", refPart(on)] : []), " can be claimed again."],
  noBillAdded: (amount: Money, past: boolean): Line => [amountPart(amount), past ? " will go on your next claim with no bill." : " goes on your next claim with no bill."],
  noBillTaken: (amount: Money): Line => [amountPart(amount), " no longer goes on your next claim."],
  leftOnClaim: (bill: string | null, past: boolean): Line => [...(bill ? [refPart(bill)] : ["The bill"]), past ? " stayed on the claim you sent." : " stays on the claim you sent."],
  sentAlready: (amount: Money, sent: Money): Line => [amountPart(amount), " of this bill already went to the university inside the ", amountPart(sent), ` you sent with no bill. ${NOTHING}`], // Q4
  sharedReturned: (bill: string | null, past: boolean): Line => ["The others who have ", ...(bill ? [refPart(bill)] : ["this bill"]), past ? " were asked about their part." : " are asked about their part."],
  ownPayment: (bill: string | null, made: string | null, past: boolean): Line => [
    ...(bill ? [refPart(bill)] : ["The bill"]),
    past ? " became a payment of its own" : " becomes a payment of its own",
    ...(past && made ? [", ", refPart(made)] : []),
    ".",
  ],
};

// ---- Home's questions answered on this page, under their bill (owner H3/H4/PS10, 28 Dec; proposed words) ----
export const ASK = {
  duplicate: {
    title: "Same bill twice?",
    /** other: the bill (or claim) it looks like; the person keeps one payment and the other closes. */
    text: (ref: string, other: string | null): Line => [refPart(ref), " looks like ", ...(other ? [refPart(other)] : ["another bill"]), ". If they are one bill, keep one payment and the other closes."],
    keepThis: "Keep this payment",
    keepOther: (ref: string | null) => (ref ? `Keep ${ref}` : "Keep the other payment"),
    otherCloses: (ref: string | null): Line => [...(ref ? [refPart(ref)] : ["The other payment"]), " closes as the same payment."],
    thisCloses: "This payment closes as the same payment.",
    done: "Same bill",
    /** "Different" (duplicate-guard "Resolving a warning"): remembered for good, so no Undo, and the preview says so. */
    different: "Different bills",
    differentLine: `Dues won't ask about these two again. ${HW.NO_UNDO}`,
    differentDone: "You said these are different bills. Dues won't ask about them again.",
    /** Their bill was claimed since the page asked (r2 4): an admin's step now (P5a). */
    claimedNow: `The other bill was claimed just now, so Dues can't take Different bills here. ${HW.ASK_ADMIN_DIFFERENT}`,
    /** On a pair with another person's bill: their warning ends too, and they are told (owner, 28 Dec). */
    told: (name: string, past: boolean) => (past ? `${name}'s warning about this pair went away too, and ${name} was told.` : `${name}'s warning about this pair goes away too, and ${name} is told.`),
    /** A Keep the engine refuses with a reason (spec: a plain reason, and whether keeping the other one works). closing: this payment or the other. */
    cant: (closingThis: boolean, detail: string | undefined, keepOther: boolean): string => {
      const who = closingThis ? "This payment" : "The other payment";
      const why =
        detail === "claimed" ? "a bill on it is on a claim you've sent"
        : detail === "on_draft" ? "a bill on it is on your next claim"
        : detail === "money_back" ? "it has money back or an amount not claimed on it"
        : detail === "payback" ? "it is you paying someone back"
        : detail === "kept" ? "another payment was closed into it, and that one's Undo needs it open"
        : "its bill came from an order you closed out. Undo that close-out instead"; // undo_close_out
      // paid in several goes (payment parts): its parts come off on its own page, where removal is open
      if (detail === "parts") return `${who} was paid in more than one go, so it can't close as the same payment. ${keepOther ? `Keep ${who.toLowerCase()} instead.` : `Remove its parts on ${closingThis ? "this page" : "its page"} first.`}`;
      return `${who} can't close as the same payment: ${why}. ${keepOther ? `Keep ${who.toLowerCase()} instead.` : "Keeping the other one doesn't work either."}`;
    },
  },
  payback: {
    mark: (name: string | null) => `I paid ${name ?? "them"} back for it`,
    line: (name: string | null): Line => [`This payment becomes you paying ${name ?? "them"} back. Then ${name ?? "they"} ${name ? "confirms" : "confirm"} it.`],
    marked: (ref: string | null, past: boolean): Line => [...(ref ? [refPart(ref)] : ["This payment"]), past ? " was marked as you paying them back." : " is marked as you paying them back."],
    /** Home's next step after it: the row "You paid … back for it." with its "Ask … to confirm" button */
    next: (name: string | null) => `Next, on Home, ask ${name ?? "them"} to confirm it.`,
    unmarked: (ref: string | null): Line => [...(ref ? [refPart(ref)] : ["This payment"]), " is no longer you paying them back."],
    /** UndoMarkAsPayback refused (detail): asked to confirm, confirmed, the payment closed, or not marked at all (r3 4) */
    cantUndo: (name: string | null, detail: string | undefined) =>
      detail === "offered" ? `You asked ${name ?? "them"} to confirm it. Wait for ${name ? `${name}'s` : "their"} answer first.`
      : detail === "linked" ? `${name ?? "They"} confirmed it, so it stays. ${NOTHING}`
      : detail === "closed" ? `This payment is closed, so it stays as you paying them back. ${NOTHING}`
      : detail === "claimed" ? `A bill on it is on a claim you've sent, so it stays as you paying them back. ${NOTHING}`
      : detail === "not_payback" ? `This payment isn't marked as you paying them back. ${NOTHING}`
      : undefined,
  },
  share: {
    shareOrPick: (): Line => [`${HW.peopleHave(null)} Say how much of it you paid, or ask an admin to choose who claims it.`],
    /** can: a lower part of yours would be taken now */
    tooMuchNow: (name: string | null, can: boolean, left: Money | null): Line => [
      `${HW.SHARES.tooMuch} ${can ? `Lower yours, or ask ${name ?? "the others"} to lower theirs.` : `Ask ${name ?? "the others"} to lower theirs.`}`,
      ...(can ? HW.SHARES.left(left, " is left for yours.") : []),
    ],
    /**
     * A part refused for a reason other than parts over the bill (r3 3; proposed words): the engine's refusal (SetBillShare's
     * detail, field or reason) in plain words, with its next step. null: parts over the bill, said by tooMuchNow and askThem.
     */
    cant: (why: string): Line | null =>
      why === "shares_exceed_bill" ? null
      : why === "locked" ? [`Your bill is on a claim you've sent, so your part can't change now. ${NOTHING}`]
      : why === "picked_to_claim" ? HW.NEED.payback.picked()
      : why === "not_shared" ? [`Nobody else has this bill now, so there is no part to say. ${NOTHING}`]
      : why === "share" ? [`What came back on this bill leaves no part of it to say. ${NOTHING}`]
      : ["Your part of this bill can't be said now."], // a payback link, a cancelled or passed-over bill: no next step is known
    /** no part of yours would be taken: the others' parts take the rest */
    askThem: (name: string | null) => ` Ask ${name ?? "the others"} to lower theirs.`,
    label: "Your part",
    error: "Type how much of it you paid first.",
    tooMuch: "That's more than is left of the bill.",
    bad: "Your part must be less than the bill, and more than any refund on it.",
  },
};

// ---- Add the bill (owner P2 = A, 28 Dec 2026): the waiting status's main button, and what it says after ----
export const ADD_BILL = {
  action: "Add the bill",
  sending: "Sending your bill to Paperless.",
  sent: `Dues sent your bill to Paperless. It shows here once Dues has read it. ${NOTHING}`,
  down: "Couldn't send it. Paperless didn't answer. Try again in a minute.",
  /** The person's own document (their Paperless owner's, or held: their bill in Dues that has the file); any other is notThisPayment. */
  duplicate: (n: number, held: { bill: string; payment: string } | null) =>
    held
      ? `This file is already in Paperless as document #${n}: bill ${held.bill} on payment ${held.payment}. Nothing was sent. Open payment ${held.payment} to see it.`
      : `This file is already in Paperless as your document #${n}. Nothing was sent. If it doesn't show in Dues soon, ask an admin.`,
  /** Held, but not as this person's: a colleague's, or Dues' own upload for another payment. No number, no claim whose. */
  notThisPayment: "This file is already in Paperless. Nothing was sent. Ask an admin if it belongs on this payment.",
  /** Sent, but not made the person's in Paperless (the handover): the partial result's title and words. */
  notYoursTitle: "Bill sent, not yet yours in Paperless",
  notYours: `Dues sent your bill to Paperless, but couldn't make it yours there. An admin sorts this out. ${NOTHING}`,
  /** A stale page: the payment no longer waits for a bill. */
  notWaiting: "This payment already has its bill, or was closed. Nothing was sent. Reload the page to see it.",
  tooBig: "That file is over 20 MB. Choose a smaller file, or take a photo instead.",
  wrongType: "Dues takes a PDF or a photo (JPEG, PNG or WebP). Choose one of those.",
} as const;

/**
 * One payment for several bills (bill-matching "One Payment for several invoices"; task 9.5): asked on the payment when
 * what was paid equals two or three bills from one shop, each logged on its own. Nothing moves until a yes (draft words).
 */
export const MERGE = {
  title: "Paid for these together?",
  text: (paid: Money | null, others: readonly { readonly ref: string; readonly amount: Money | null }[]): Line => [
    ...(paid ? ["This payment of ", amountPart(paid)] : ["This payment"]),
    " matches ",
    ...others.flatMap((o, i): Line => [...(i === 0 ? [] : i === others.length - 1 ? [" and "] : [", "]), refPart(o.ref), ...(o.amount ? [" (", amountPart(o.amount), ")"] : [])]),
    " from the same shop.",
  ],
  merge: "Put their bills here",
  mergeLine: (n: number): Line => [`Each bill stays its own line on a claim, and ${n === 2 ? "both" : "the"} other payments leave your lists. ${HW.NO_UNDO}`],
  separate: "Keep them apart",
  separateLine: `Dues won't ask about these again. ${HW.NO_UNDO}`,
  done: "Bills put here",
  separateDone: "Kept apart",
  separateSaid: "Dues won't ask about these again.",
  /** An invoice's own payment, gone with its bill (ExpenseDeleted by the move). */
  gone: (ref: string | null, bill: string | null, past: boolean): Line => [
    ...(ref ? [refPart(ref)] : ["The other payment"]),
    past ? " left your lists: its bill " : " leaves your lists: its bill ",
    ...(bill ? [refPart(bill), " "] : []),
    past ? "is on this payment now." : "goes on this payment.",
  ],
  /** This payment's bill to come, used up by them. */
  covered: (past: boolean): Line => [past ? "This payment no longer waits for a bill: these are its bills." : "This payment stops waiting for a bill: these are its bills."],
  /** The engine refused: one of them, or this payment, changed since it was asked (a bill added, an amount corrected, not yours). */
  changed: "This payment or one of those changed since Dues asked, so their bills can't go here.",
  /** The engine refused: one of their bills is on a claim sent since (locked). */
  locked: "One of their bills is on a claim you've sent, so it can't go here. Take that claim back first.",
};
