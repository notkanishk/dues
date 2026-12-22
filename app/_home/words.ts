// Every Home string (bill review's pattern: app/bills/review/words.ts). Words come from the owner's word sheet
// (private WORDS-22dec, B1–B9, by number) and, where it has none, the Home spec's drafts; all are pending the owner's yes.
// Plain words only: "bill", never "invoice"; no code words on screen (word sheet rule 3).
import { formatRupees, type Money } from "@/src/money/money";
import { BILL_LIMIT } from "@/src/review/state";
import { LIMIT_WORDS } from "../bills/review/words";

/** A sentence as parts: plain words, an amount (Amount style) or a Dues number (Mono). */
export type Seg = string | { readonly a: string } | { readonly m: string };
export type Line = readonly Seg[];

export const A = (m: Money): Seg => ({ a: formatRupees(m) });
export const M = (ref: string): Seg => ({ m: ref });
/** The words of a line, as the live region says them. */
export const plain = (l: Line) => l.map((s) => (typeof s === "string" ? s : "a" in s ? s.a : s.m)).join("");
export const plainAll = (ls: readonly Line[]) => ls.map(plain).join(" ");
const cap = (l: Seg[]): Seg[] => (typeof l[0] === "string" ? [l[0].charAt(0).toUpperCase() + l[0].slice(1), ...l.slice(1)] : l);

export const NOTHING = "Nothing for you to do.";
export const DUES = "Dues";
export const ACCOUNT = (name: string) => `${name}, account`;
export const SIGN_OUT = "Sign out";

// ---- Status line (spec, pending) ----
export const NEEDS_YOU = "Needs you";
export const status = (n: number) => (n === 0 ? "Nothing needs you" : n === 1 ? "1 thing needs you" : `${n} things need you`);

// ---- Sections and lists (B1 #1, #3, #5; spec) ----
export const DONE_FOR_YOU = "Done for you";
export const WAITING = "Waiting for a bill";
export const READY = "Ready to claim";
export const SENT = "Sent, waiting for money";
export const SENT_SHORT = "Sent";
export const EMPTY = { waiting: "No payment is waiting for a bill.", ready: "Nothing is ready to claim.", sent: "No claim is waiting for money." };
export const DAYS = "days";
export const DAY = "day";
export const sentOn = (date: string) => `Sent ${date}`;
export const sentFrom = (fund: string, bills: number) => `${fund}, ${bills} ${bills === 1 ? "bill" : "bills"}`;
/** A Ready row's line (spec draft "5 bills, 1 to check."): how many bills, and how many are not confirmed yet. */
export const readyLine = (bills: number, toCheck: number) => `${bills} ${bills === 1 ? "bill" : "bills"}${toCheck ? `, ${toCheck} to check` : ""}.`;
export const BILL_MISSING = "Bill still missing"; // #28, the mark line on a Waiting row over 14 days

// ---- The Advance block (board; B1 #6) ----
export const LEFT = "Left";
export const OUT = "Out";
export const ADVANCE = "Advance";
export const RESERVE = "15%";
export const advanceName = (fund: string) => `${fund} advance`;
/** "13.6% left of ₹50,000.00"; red: "₹300.00 of your own money spent" (#6). */
export const advanceLine = (left: Money, total: Money): Line => {
  if (left.paise < 0) return [A({ ...left, paise: -left.paise }), " of your own money spent"];
  const pct = Math.round((left.paise * 1000) / total.paise) / 10;
  return [`${pct}% left of `, A(total)];
};

// ---- Add buttons and the two sheets (Q4; spec drafts) ----
export const PAYMENT = "Payment";
export const PAYMENT_NO_BILL = "Payment with no bill"; // #7
export const SHEET = {
  pay: { title: "Payment", sub: "For a payment whose bill comes later.", to: "e.g. Sample Tools", whatFor: "e.g. Solder wire, 2 rolls" },
  nobill: { title: "Payment with no bill", sub: "For cash with no paper, like an auto fare.", to: "e.g. Auto", whatFor: "e.g. Auto to Sample Tools" },
} as const;
export const FIELD = { amount: "What you paid", to: "Paid to", on: "Paid on", whatFor: "What for?", fund: "Claim from" };
export const AMOUNT_PLACEHOLDER = "0.00";
export const ALSO = "This also happens";
export const TYPE_FIRST = "Type what you paid first.";
export const AMOUNT_ERROR = "Type what you paid, like 260 or 260.50.";
export const DATE_ERROR = "Choose the day you paid, today or before.";
export const CANCEL = "Cancel";
export const ADD_PAYMENT = "Add payment";
export const PAYMENT_ADDED = "Payment added.";
export const ADD_ITS_BILL = "Add its bill when you have it.";
/** The Bill limit, bill review's own words (warn, never block). */
export const LIMIT = { tag: LIMIT_WORDS.tag(formatRupees(BILL_LIMIT)), why: LIMIT_WORDS.why };
/** The sheet's "This also happens", present or past (word sheet rule 7). */
export function sheetLines(p: { noBill: boolean; amount: Money; fund: string; advanceLeft: Money | null; purpose: string | null }, past: boolean): Line[] {
  const out: Line[] = [];
  if (p.noBill) out.push([A(p.amount), past ? ` went on your next claim from ${p.fund}, with no bill.` : ` goes on your next claim from ${p.fund}, with no bill.`]);
  else out.push(["It waits under Waiting for a bill until you add its bill."]);
  if (p.purpose) out.push([past ? `It went under ${p.purpose}.` : `It goes under ${p.purpose}.`]);
  if (p.advanceLeft) {
    const left = p.advanceLeft.paise - p.amount.paise;
    out.push(left >= 0 ? [A({ ...p.amount, paise: left }), " left of your advance."] : [A({ ...p.amount, paise: -left }), " of your own money spent."]);
  }
  return out;
}

// ---- The What for? sheet, one payment after another (owner question 3; board 5.8) ----
export const WHAT_FOR = { title: "What for?", to: (payee: string) => `to ${payee}`, of: (i: number, n: number) => `${i} of ${n}`, later: "Later", save: "Save", placeholder: "e.g. Solder wire, 2 rolls" };
export const whatForSaved = (n: number) => `Saved what ${n === 1 ? "1 payment was" : `${n} payments were`} for.`;
export const WHAT_FOR_EMPTY = "Type what it was for, or choose Later.";

// ---- Answers on Home (Q2, Q9) ----
export const GO_AHEAD = "Go ahead";
export const UNDO = "Undo";
export const UNDONE: Line = ["Undone. It is back under Needs you."];
export const FAILED = "That didn't go through. Nothing changed. Try again.";
export const OFFLINE = "You're offline. Nothing changed.";
export const LOAD_FAILED = "Dues couldn't load your payments. Try again.";
export const TRY_AGAIN = "Try again";

// ---- Needs you (B3) ----
export type Refs = { readonly bill: (id: string) => string | null; readonly expense: (id: string) => string | null };
const someone = (name: string | null) => name ?? "Someone";
/** Lead-in (owner question 5): the payment named first, "₹6,400.00 for Soldering stations" or "₹2,500.00 to Sample Tools". */
export const lead = (p: { amount: Money | null; whatFor: string | null; payee: string | null } | null): Seg[] =>
  !p?.amount ? [] : p.whatFor ? [A(p.amount), ` for ${p.whatFor}`] : p.payee ? [A(p.amount), ` to ${p.payee}`] : [A(p.amount)];
const ago = (days: number) => `${days} ${days === 1 ? "day" : "days"} ago`;

export const NEED = {
  paidYouBack: (name: string | null, amount: Money | null, vendor: string | null) => ({
    title: `Did ${name ?? "they"} pay you back?`, // #49
    text: [...(amount ? [A(amount)] : ["What they paid"]), vendor ? ` for ${vendor}.` : "."] as Line,
    answers: ["Yes", "No"] as const,
  }),
  samePayment: (ref: string, other: string, p: { amount: Money | null; payee: string | null } | null) => ({
    title: "Same payment twice?", // #34
    text: [M(ref), " and ", M(other), " look like one payment", ...(p?.amount ? [": ", A(p.amount), p.payee ? ` to ${p.payee}.` : "."] : ["."])] as Line,
    answers: ["Same", "Different"] as const,
  }),
  duplicate: (ref: string, other: string | null, by: { claimed?: string | null; held?: string | null }) => ({
    title: "Same bill twice?", // #37, #38
    text: (by.claimed !== undefined ? [`${someone(by.claimed)} already claimed a bill like `, M(ref), "."] : by.held !== undefined ? [`${someone(by.held)} has a bill like `, M(ref), "."] : [M(ref), " looks like ", M(other ?? ""), "."]) as Line,
  }),
  checkMatch: (bill: string, on: string, could: readonly string[]) => ({
    title: "Right payment?", // #32
    text: ["Bill ", M(bill), " went on ", M(on), ". It could be ", ...could.flatMap((r, i) => [...(i ? [i === could.length - 1 ? " or " : ", "] : []), M(r)]), "."] as Line,
    yes: (ref: string) => `Yes, ${ref}`,
    move: (ref: string) => `Move to ${ref}`,
  }),
  payback: {
    title: (name: string | null) => `${someone(name)} has this bill too`, // #39
    offer: (name: string | null): Line => [`You paid ${name ?? "them"} back for it.`], // #40
    ask: (name: string | null) => `Ask ${name ?? "them"} to confirm`,
    waiting: (name: string | null): Line => [`Waiting for ${name ? `${name}'s` : "their"} answer. ${NOTHING}`], // #41, #92
    mark: (): Line => ["Did one of you pay the other back?"], // #42
    shareOrPick: (): Line => ["How much of it did you pay? Or ask an admin to choose who claims it."], // #90
    both: (name: string | null): Line => [`You and ${name ?? "they"} both say you paid the other back. One of you changes it.`], // #44
    fix: (name: string | null): Line => [`${someone(name)} says they paid you back, but your payment has other bills on it. Move them to another payment first.`], // #45
    notOpen: (name: string | null): Line => [`${someone(name)} can't confirm it while your payment is closed or not confirmed.`], // #46
    picked: (): Line => ["An admin chose who claims this bill. To change that, ask an admin."], // #48
    sayShare: (left: Money | null): Line => ["How much of it did you pay?", ...(left ? [" ", A(left), " of the bill is left."] : [])], // #91
    tooMuch: (): Line => ["Your parts add up to more than the bill. One of you changes yours."], // #93
    offDraft: " It came off your next claim until this is sorted.", // #47
  },
  mismatch: (amount: Money, payee: string | null) => ({
    title: "Doesn't add up", // #30, #31
    text: (amount.paise >= 0
      ? [A(amount), ` of what you paid${payee ? ` ${payee}` : ""} has no bill or refund. Add a bill, record a refund, or correct what you paid.`]
      : ["The bills come to ", A({ ...amount, paise: -amount.paise }), ` more than you paid${payee ? ` ${payee}` : ""}. Correct a bill or what you paid.`]) as Line,
  }),
  couldntRead: (l: Seg[]) => ({ title: "Couldn't read the amount", text: [...l, ...(l.length ? [". "] : []), "Type it in."] as Line }), // #33
  needsDescription: (n: number) => ({
    title: n === 1 ? "Say what 1 payment was for" : `Say what ${n} payments were for`, // #35
    text: [n === 1 ? "Dues needs it for the claim form." : "Dues needs them for the claim form."] as Line,
    open: "What for?",
  }),
  draftWaiting: (ref: string) => ({ title: "Confirm this payment", text: [M(ref), " came in and isn't confirmed yet."] as Line }), // #25
  goodsLate: (l: Seg[], days: number) => ({ title: "Not arrived yet", text: cap([...l, ...(l.length ? [`, paid ${ago(days)}. `] : [`Paid ${ago(days)}. `]), "Add its bill when it arrives, or mark the item cancelled."]) as Line }), // #26
  refundOwed: (days: number) => ({ title: "Refund not back yet", text: [`Expected ${ago(days)}. Mark it received when it lands.`] as Line }), // #27
  invoiceWaiting: (l: Seg[], days: number) => ({ title: "Bill still missing", text: cap([...l, ...(l.length ? [`, paid ${ago(days)}. `] : [`Paid ${ago(days)}. `]), "Add the bill."]) as Line }), // #28
  claimUnpaid: (label: string, days: number) => ({ title: `No money yet for claim ${label}`, text: [`Sent ${ago(days)}. Ask Finance, then mark the money received.`] as Line }), // #36
};

// ---- Done for you (B4) ----
export const OK = "OK";
export const OK_ALL = "OK to all";
export const MESSAGE_CLEARED = "Message cleared.";
export const messages = (n: number) => `${n} messages`;
export const cleared = (n: number): Line => [`${n} messages cleared. ${NOTHING}`];
export const DONE = {
  /** #52: "₹2,100.00 bill added to Sample Tools, Solder. Still waiting for ₹2,770.00." */
  billAdded: (amount: Money, vendor: string | null, whatFor: string | null, still: Money | null): Line => [
    A(amount),
    ` bill added to ${[vendor, whatFor].filter(Boolean).join(", ") || "your payment"}.`,
    ...(still ? [" Still waiting for ", A(still), "."] : [` ${NOTHING}`]),
  ],
  /** #53–#58, one line each. */
  changed: (amount: Money, change: "used_up" | "less" | "more", noBill: boolean): Line =>
    noBill
      ? change === "used_up"
        ? ["The ", A(amount), " you claimed with no bill comes off: this bill includes it."]
        : [A(amount), change === "less" ? " less claimed with no bill: this bill includes it." : " more claimed with no bill: this bill no longer includes it."]
      : change === "used_up"
        ? ["No longer waiting for ", A(amount), ": this bill includes it."]
        : change === "less"
          ? ["Waiting for ", A(amount), " less: this bill includes it."]
          : ["Waiting for ", A(amount), " again: this bill no longer includes it."],
  /** #59: what Undo also takes off, said before it counts. */
  cut: (amount: Money, ref: string | null): Line => ["Undo also takes ", A(amount), " off what you claim with no bill", ...(ref ? [" on ", M(ref)] : []), ": later bills include it."],
  sameFile: (ref: string) => ({ title: "You sent this file twice", text: ["It is already bill ", M(ref), `, so Dues kept one. ${NOTHING}`] as Line }), // #61
  pickedOther: (name: string | null, ref: string, offDraft: boolean) => ({ title: `${someone(name)} claims bill ${ref}`, text: [`An admin chose ${name ?? "someone else"} to claim the whole bill.${offDraft ? " It came off your next claim." : ""} ${NOTHING}`] as Line }), // #62, #63
  pickedYou: (by: string | null, ref: string, cleared: Money | null) => ({
    title: `You claim all of bill ${ref}`, // #64
    text: [`${by ? `${by} (admin)` : "An admin"} chose you to claim the whole bill.`, ...(cleared ? [" Your part of ", A(cleared), " no longer counts."] : [])] as Line, // #65
  }),
  pickEnded: (ref: string) => ({ title: `The admin's choice for ${ref} no longer stands`, text: ["Say how much you paid, or ask an admin to choose again."] as Line }), // #66
};

// ---- What a change does, present before it counts and past after (B9) ----
export type Tense = "now" | "past";
const t = (tense: Tense, now: string, past: string) => (tense === "now" ? now : past);
/** One event as a line, or null for the answer's own event. Ids are named by their Dues number where it is known. */
export function changeLine(e: { type: string } & Record<string, unknown>, refs: Refs, tense: Tense, ctx: { name?: string | null } = {}): Line | null {
  const B = (id: unknown): Seg => (typeof id === "string" && refs.bill(id) ? M(refs.bill(id)!) : "a bill");
  const E = (id: unknown): Seg => (typeof id === "string" && refs.expense(id) ? M(refs.expense(id)!) : "a payment");
  const amt = (m: unknown) => A(m as Money);
  const line = (l: Seg[]): Line => cap(l);
  switch (e.type) {
    case "BillAddedToClaim": return line([B(e.billId), t(tense, " goes on your next claim.", " went on your next claim.")]); // #108
    case "BillRemovedFromClaim": return line([B(e.billId), t(tense, " comes off your next claim.", " came off your next claim.")]); // #109
    case "DraftLineChanged": return line([B(e.billId), t(tense, " on your next claim changes from ", " on your next claim changed from "), amt(e.from), " to ", amt(e.to), "."]); // #110
    case "ExpectedBillReduced": return line([E(e.expenseId), t(tense, " waits for ", " now waits for "), amt(e.amount), " less."]); // #111
    case "ExpectedBillIncreased": return line([E(e.expenseId), t(tense, " waits for ", " now waits for "), amt(e.amount), " more."]); // #112
    case "ExpectedBillReopened": return line([E(e.expenseId), t(tense, " waits for its bill again.", " now waits for its bill again.")]); // #112
    case "BillCancelled": return line([B(e.billId), t(tense, " is cancelled.", " was cancelled.")]); // #114
    case "BillMoved": case "BillMovedFromDuplicate": return line([B(e.billId), t(tense, " moves to ", " moved to "), E(e.toExpenseId), "."]); // #117
    case "ExpenseClosed": return line([E(e.expenseId), t(tense, " is closed.", " was closed.")]); // #118
    case "ExpenseClosedAsDuplicate": return line([E(e.expenseId), t(tense, " is closed as the same payment as ", " was closed as the same payment as "), E(e.keptExpenseId), "."]); // #118
    case "ProofMovedFromDuplicate": return line([t(tense, "Its payment screenshot moves to ", "Its payment screenshot moved to "), E(e.toExpenseId), "."]);
    case "PaybackLinked": return line([E(e.expenseId), t(tense, ` is closed: ${ctx.name ?? "they"} paid you back.`, ` was closed: ${ctx.name ?? "they"} paid you back.`)]); // #123, from this side
    case "BillMerged": case "BillMergedAsDuplicate": return line([t(tense, "Your copy of ", "Your copy of "), B(e.billId), t(tense, " joins the other one.", " joined the other one.")]); // #123
    case "BillDocumentDetached": case "DocumentUnlinked": return line([t(tense, "The bill comes off ", "The bill came off "), E(e.expenseId), "."]);
    case "ExpenseLogged": return line([t(tense, "The bill becomes a payment of its own.", "The bill became a payment of its own.")]);
    // the answer's own event, or one the line above already says
    case "PaybackOfferCleared": case "SamePaymentDeclined": case "CheckCleared": case "PaybackOffered": case "ExpenseCorrected": case "NoticeAcknowledged": case "BillAdded": case "DuplicateResolved":
      return null;
    default: // never dropped silently: every automatic change is said (Q9)
      return line([E(e.expenseId ?? e.toExpenseId), t(tense, " changes too.", " changed too.")]);
  }
}

/** The result of an answer, past tense, ending with the next step (word sheet rule 1). */
export const RESULT = {
  paidBackNo: (name: string | null): Line => [`You said ${name ?? "they"} has not paid you back. Nothing changed. ${NOTHING}`],
  paidBackYes: (name: string | null, amount: Money | null): Line => [`${someone(name)} paid you back`, ...(amount ? [" ", A(amount)] : []), "."],
  different: (a: string, b: string): Line => [M(a), " and ", M(b), ` stay two payments. ${NOTHING}`],
  confirmed: (bill: string, on: string): Line => ["Bill ", M(bill), " stays on ", M(on), `. ${NOTHING}`],
  offered: (name: string | null): Line => [`Dues asked ${name ?? "them"} to confirm. Waiting for ${name ? `${name}'s` : "their"} answer. ${NOTHING}`],
  billOff: (amount: Money, vendor: string | null): Line => ["The ", A(amount), ` bill came off ${vendor ?? "your payment"}.`],
  end: NOTHING,
};
