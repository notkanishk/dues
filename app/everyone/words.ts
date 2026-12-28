// Every string of the Everyone page and its looks (everyone spec 25 Dec, section 7, by row). Existing words are imported from
// where they live; the rest are new and pending the owner's yes. Third person, by name: "you" is always the admin. Plain
// words: "bill", never "invoice"; "choose", never "pick"; "part", never "share".
import { ago, amountPart, heldByMany, type Line, NOTHING, type Part, refPart } from "../_home/words";
import type { Money } from "@/src/money/money";

export { DUES, ACCOUNT, SIGN_OUT, EVERYONE, NOTHING, FAILED, OFFLINE, GO_AHEAD, CANCEL, WAITING, READY, SENT, DAY, DAYS, BILL_MISSING, sentOn, sentFrom, hasItsBill, readyLine, lead } from "../_home/words";
export { BACK_HOME } from "../payments/[ref]/words";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- Head (rows 4 to 10) ----
export const openCount = (n: number) => `${count(n, "person has", "people have")} something open.`;
export const closedCount = (n: number) => `${n} ${n === 1 ? "has" : "have"} nothing open.`;
export const NOBODY_ELSE = ["Nobody else has a payment or a claim yet.", NOTHING];
export const OWN_ON_HOME = "Your own payments and claims are on Home.";
export const NOT_LISTED = "Someone with no payment and no claim yet is not listed.";
export const NOTHING_OPEN = ["Nobody has anything open.", NOTHING];

// ---- Belongs to nobody yet (rows 11 to 15) ----
export const NOBODY = "Belongs to nobody yet";
export const NO_DOCUMENT = `No document is stuck. ${NOTHING}`;
export const since = (day: string) => `Since ${day}`;

// ---- People (rows 17 to 23) ----
export const PEOPLE = "People";
export const A_TO_Z = "A to Z";
/** Nothing counted (only a chosen bill open, owner ES15): what is true, never a bare full stop. */
export const NOTHING_FOR_THEM = "Nothing for them to do.";
export const countLine = (needs: number, waiting: number, ready: number, sent: number) => {
  const parts = [needs && `${count(needs, "thing needs", "things need")} them`, waiting && `${waiting} waiting for a bill`, ready && `${ready} ready to claim`, sent && `${sent} sent`].filter(Boolean);
  return parts.length ? `${parts.join(", ")}.` : NOTHING_FOR_THEM;
};
export const nothingOpen = (names: readonly string[]) => `Nothing open: ${names.join(", ")}.`;
export const needsName = (name: string) => `Needs ${name}`;
/** A person's bills an admin chose who claims (owner ES15): a quiet group, no count. */
export const CHOSEN = "Chosen by an admin";
export const answersOwn = (name: string) => `${name} answers these on their own Home.`;
export const PAYMENT_SPOKEN = (ref: string) => `Payment ${ref}, `;
export const CLAIM_SPOKEN = "Claim ";

// ---- Needs rows for another person (rows 24 to 44): the title is Home's when it has no "you"; the sentence is the fact ----
export const SOMEONE = "Someone";
const someone = (name: string | null) => name ?? SOMEONE;
export const NEED = {
  paidBack: (n: string, o: string | null, amount: Money | null, vendor: string | null, you = false) => ({
    title: `Did ${you ? "you" : someone(o)} pay ${n} back?`,
    text: [...(amount ? [amountPart(amount)] : ["What they paid"]), vendor ? ` for ${vendor}.` : ".", ` Only ${n} can answer.`] as Line,
  }),
  heldToo: (o: string | null) => `${someone(o)} has this bill too`,
  /** The admin's own copy, by the read's marker (owner E2, 28 Dec 2026). */
  heldTooYou: "You have this bill too",
  /** "Same bill twice?" when the other copy is the admin's own (the read's marker, owner E2). */
  duplicateYou: (ref: string, claimed: boolean): Line => [claimed ? "You already claimed a bill like " : "You have a bill like ", refPart(ref), "."],
  /** Every such row's lead-in: "Bill B-431, ₹2,100.00 from Sample Tools." */
  billLead: (ref: string, amount: Money | null, shop: string | null): Part[] => ["Bill ", refPart(ref), ...(amount ? [", ", amountPart(amount)] : []), shop ? ` from ${shop}. ` : ". "],
  payback: {
    offer: (n: string, o: string | null) => `${n} paid ${someone(o)} back for it, and has not asked ${o ?? "them"} to confirm.`,
    waiting: (o: string | null) => `Waiting for ${o ? `${o}'s` : "their"} answer.`,
    mark: () => "Neither of them has said who paid the other back.",
    shareOrPick: (count: number | null) => heldByMany(count), // word sheet B3 (27 Dec): by how many, when the holders are read
    both: (n: string, o: string | null) => `${n} and ${someone(o)} both say they paid the other back.`,
    fix: (n: string, o: string | null) => `${someone(o)} says they paid ${n} back, but ${n}'s payment has other bills on it.`,
    notOpen: (n: string, o: string | null) => `${someone(o)} can't confirm it while ${n}'s payment is closed or not confirmed.`,
    picked: (n: string, o: string | null) => `An admin chose ${o ?? "someone else"} to claim it. ${n} does not claim it.`,
    /** The other holder is the admin looking (the read's marker, owner E2): the same lines with you. */
    you: {
      offer: (n: string) => `${n} paid you back for it, and has not asked you to confirm.`,
      waiting: () => "Waiting for your answer.",
      both: (n: string) => `${n} and you both say you paid the other back.`,
      fix: (n: string) => `You say you paid ${n} back, but ${n}'s payment has other bills on it.`,
      notOpen: (n: string) => `You can't confirm it while ${n}'s payment is closed or not confirmed.`,
      picked: (n: string) => `An admin chose you to claim it. ${n} does not claim it.`,
    },
    sayShare: (n: string, left: Money | null): Part[] => [`${n} has not said how much of it they paid.`, ...(left ? [" ", amountPart(left), " of the bill is left."] : [])],
    tooMuch: (bill: Money | null): Part[] => ["Their parts add up to more than the ", ...(bill ? [amountPart(bill), " bill."] : ["bill."])], // word sheet B7
    offDraft: (n: string) => ` It came off ${n}'s next claim until this is sorted.`,
  },
  mismatch: (n: string, amount: Money, payee: string | null) => ({
    title: "Doesn't add up",
    text: (amount.paise >= 0
      ? [amountPart(amount), ` of what ${n} paid${payee ? ` ${payee}` : ""} has no bill or refund.`]
      : ["The bills come to ", amountPart({ ...amount, paise: -amount.paise }), ` more than ${n} paid${payee ? ` ${payee}` : ""}.`]) as Line,
  }),
  couldntRead: (l: Part[]) => ({ title: "Couldn't read the amount", text: (l.length ? [...l, "."] : [NOTHING]) as Line }),
  needsDescription: (k: number) => ({
    title: k === 1 ? "1 payment doesn't say what it was for" : `${k} payments don't say what they were for`,
    text: [k === 1 ? "Dues needs it for the claim form." : "Dues needs them for the claim form."] as Line,
  }),
  draftWaiting: (ref: string) => ({ title: "A payment isn't confirmed", text: [refPart(ref), " came in and isn't confirmed yet."] as Line }),
  late: (title: string, l: Part[], days: number) => ({ title, text: (l.length ? [...l, `, paid ${ago(days)}.`] : [`Paid ${ago(days)}.`]) as Line }),
  refundOwed: (days: number) => ({ title: "Refund not back yet", text: [`Expected ${ago(days)}.`] as Line }),
  claimUnpaid: (label: string, days: number) => ({ title: `No money yet for claim ${label}`, text: [`Sent ${ago(days)}.`] as Line }),
  checkBills: (n: string, k: number) => ({
    title: `${count(k, "bill")} to check`,
    text: [`Dues read ${count(k, "new bill")}. ${n} confirms what it read before ${k === 1 ? "it" : "they"} can be claimed.`] as Line,
  }),
};
export const NOT_ARRIVED = "Not arrived yet";

// ---- Choose who claims (rows 48 to 63) ----
/** Names as a list: "Mickey Mouse and Dexter", "Blossom, Dexter and Mickey Mouse". */
const and = (names: readonly string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
export const CHOOSE = {
  button: "Choose who claims",
  /** A bill already chosen, while it can still go to another holder (owner ES15, 28 Dec 2026). */
  again: "Choose again",
  question: "Who claims this bill?",
  /** The admin's own copy, in the chooser and the result (owner E2, 28 Dec 2026). */
  you: "You",
  claimsNow: (name: string) => `${name}, claims now`,
  /** A chosen bill's row: who claims it. */
  claims: (name: string | null) => (name ? `${name} claims this bill.` : "You claim this bill."),
  /** A result's last line while the bill can still go to another holder. */
  changeIt: "To change it, choose again.",
  told: (names: readonly string[], tense: "now" | "past") => `Dues ${tense === "now" ? "tells" : "told"} ${and(names)} under Done for you.`,
  /** o null: the admin's own copy (owner E2). */
  onSent: (o: string | null) => (o ? `Can't choose yet: ${o}'s copy is on a claim already sent. Nothing changed. ${o} takes that claim back first.` : "Can't choose yet: your copy is on a claim already sent. Nothing changed. You take that claim back first."),
  fit: "Nothing to choose: each of them said their part, and the parts fit the bill. Nothing changed.",
  already: (p: string | null) => (p ? `${p} already claims this bill. Nothing changed.` : "You already claim this bill. Nothing changed."),
};

// ---- It's a different bill: add it (row 16; Books' own words) ----
export const DIFFERENT = "It's a different bill: add it";
/** An admin's quiet step on a document whose note ends in sending it again (28 Dec): what intake-resend does. */
export const SEND_AGAIN = "Send again";
/** Once an admin said so, until Dues takes the document in (new words, pending the owner's yes). */
export const ADDING = `Dues is adding it. ${NOTHING}`;

// ---- A look (rows 64, 65; the foot, row 1) ----
export const LOOK = {
  payment: (name: string) => `${name}'s payment`,
  claim: (name: string) => `${name}'s claim`,
  looking: ["You are looking.", "Nothing here can be changed."],
  recorded: "Dues recorded that you looked.",
  /** A sent claim's last step on a look (POLISH M3): Home's own words for the state, never the person's button. */
  noMoney: "No money yet",
};

// ---- Not an admin (row 73) ----
export const DENIED = "Everyone is for admins";
