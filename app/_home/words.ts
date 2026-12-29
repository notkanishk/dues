// Every Home string (bill review's pattern: app/bills/review/words.ts). Words come from the owner's word sheet
// (private WORDS-22dec, B1–B9, by number) and, where it has none, the Home spec's drafts; all are pending the owner's yes.
// Plain words only: "bill", never "invoice"; no code words on screen (word sheet rule 3).
import type { Result } from "@/src/books/books";
import { formatRupees, minus, type Money } from "@/src/money/money";
import { BILL_LIMIT } from "@/src/review/state";
import { LIMIT_WORDS } from "../bills/review/words";

import type { Line, Part } from "../_shared/words";
export { ALSO, type Line, type Part, plain, plainAll } from "../_shared/words";

export const amountPart = (m: Money): Part => ({ a: formatRupees(m) });
export const refPart = (ref: string): Part => ({ m: ref });
const cap = (l: Part[]): Part[] => (typeof l[0] === "string" ? [l[0].charAt(0).toUpperCase() + l[0].slice(1), ...l.slice(1)] : l);

export const NOTHING = "Nothing for you to do.";
export const DUES = "Dues";
export const ACCOUNT = (name: string) => `${name}, account`;
export const SIGN_OUT = "Sign out";
export const SETTINGS = "Settings";
/** Home's foot, and a finished payment's or claim's foot (finished spec, word sheet 34). */
export const FINISHED = "Finished";
export const FINISHED_FINE = "Payments and claims that are done";
/** Home's foot for an admin, and a look's foot (everyone spec, word sheet 1). */
export const EVERYONE = "Everyone";
export const EVERYONE_FINE = "Other people's payments and claims";
export const HOME = "Home";
export const HOME_FINE = "Everything that needs you";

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
/** A Ready row's line (round 4 draft "5 bills: 1 to check, 2 need your answer."): how many bills, how many are not
 * confirmed yet, and how many can't be claimed until the person answers. */
export const readyLine = (bills: number, toCheck: number, answer = 0, whose = "your") => {
  // A count and its words never part at a wrap (no "2" left at a line end). whose: "an" on the Everyone page (word sheet 46).
  const why = [...(toCheck ? [`${toCheck}\u00a0to check`] : []), ...(answer ? [`${answer}\u00a0${answer === 1 ? "needs" : "need"} ${whose} answer`] : [])];
  return `${bills} ${bills === 1 ? "bill" : "bills"}${why.length ? `: ${why.join(", ")}` : ""}.`;
};
/** A Waiting row's line when some of the payment already has its bill (round 4 draft). */
/** A Waiting row whose Orderer is someone else (SPEC-people §5): who has the bill. */
export const billWith = (name: string) => `Bill with ${name}`;
export const hasItsBill = (has: Money, of: Money): Line => [amountPart(has), " of ", amountPart(of), " has its bill."];
export const BILL_MISSING = "Bill still missing"; // #28, the mark line on a Waiting row over 14 days

// ---- The Advance block (board; B1 #6) ----
export const LEFT = "Left";
export const OUT = "Out";
export const ADVANCE = "Advance";
export const RESERVE = "15%";
export const advanceName = (fund: string) => `${fund} advance`;
/** "13.6% left of ₹50,000.00"; red: "₹300.00 of your own money spent" (#6). */
export const advanceLine = (left: Money, total: Money): Line => {
  if (left.paise < 0) return [amountPart(minus({ ...left, paise: 0 }, left)), " of your own money spent"];
  const pct = Math.round((left.paise * 1000) / total.paise) / 10;
  return [`${pct}% left of `, amountPart(total)];
};

/** Under the tube when the lists don't add up to what's out (positive: Out holds more; negative: the bills ask for more). Draft words. */
export const outGap = (off: Money): Line =>
  off.paise > 0
    ? [amountPart(off), " of what's out is on none of these lists: a refund still to come, a claim paid short, or a closed payment."]
    : ["Your bills come to ", amountPart({ ...off, paise: -off.paise }), " more than you paid; the claim asks for the bills."];

// ---- Add buttons and the two sheets (Q4; spec drafts) ----
export const PAYMENT = "Payment";
export const PAYMENT_NO_BILL = "Payment with no bill"; // #7
export const SHEET = {
  pay: { title: "Payment", sub: "For a payment whose bill comes later.", to: "e.g. Sample Tools", whatFor: "e.g. Solder wire, 2 rolls" },
  nobill: { title: "Payment with no bill", sub: "For cash with no paper, like an auto fare.", to: "e.g. Auto", whatFor: "e.g. Auto to Sample Tools" },
} as const;
export const FIELD = { amount: "What you paid", to: "Paid to", on: "Paid on", whatFor: "What for?", fund: "Claim from", kind: "Kind of payment", paidWith: "Paid with", orderedBy: "Ordered by" };
/** The sheet's kinds of payment, in the order the chips show; the fourth makes a Payback (SPEC-people §1, owner Q2). */
export const KIND = { shop: "Shop", online: "Online order", service: "Service", payback: "Paying someone back" } as const;
/** How "From now on, Dues treats payments to Daisy as …" names each kind. */
const KIND_AS = { shop: "a shop", online: "an online order", service: "a service", payback: "paying someone back" } as const;
export const AMOUNT_PLACEHOLDER = "0.00";
export const AMOUNT_ERROR = "Type what you paid, like 260 or 260.50.";
export const DATE_ERROR = "Choose the day you paid, today or before.";
export const CANCEL = "Cancel";
export const ADD_PAYMENT = "Add payment";
export const PAYMENT_ADDED = "Payment added.";
/** A retry whose first save went through (A4): what was saved, and which later changes were not. */
export const replaySaved = (amount: Money, payee: string | null): Line => ["Payment added: ", amountPart(amount), payee ? ` to ${payee}.` : "."];
export const replayWhatFor = (whatFor: string): Line => [`Saved what it was for: ${whatFor}.`];
export const notSaved = (fields: readonly string[]): Line => [`Your later change to ${fields.join(" and ")} was not saved.`];
export const ADD_ITS_BILL = "Add its bill when you have it.";
/** The Bill limit, bill review's own words (warn, never block). */
export const LIMIT = { tag: LIMIT_WORDS.tag(formatRupees(BILL_LIMIT)), why: LIMIT_WORDS.why };
// ---- The What for? sheet, one payment after another (owner question 3; board 5.8) ----
export const WHAT_FOR = { title: "What for?", to: (payee: string) => `to ${payee}`, of: (i: number, n: number) => `${i} of ${n}`, later: "Later", save: "Save", placeholder: "e.g. Solder wire, 2 rolls" };
/** Ordered by (SPEC-people §2): Me, the three picked last, Someone else with its Name field; Trip or event with None. */
export const ORDERED = { label: "Ordered by", me: "Me", someone: "Someone else", name: "Name", none: "None", trip: "Trip or event" };
export const whatForSaved = (n: number) => `Saved what ${n === 1 ? "1 payment was" : `${n} payments were`} for.`;
export const WHAT_FOR_EMPTY = "Type what it was for, or choose Later.";

// ---- Answers on Home (Q2, Q9) ----
export const GO_AHEAD = "Go ahead";
/** A Check's answer whose payee is not the bill's shop (Q1, 29 Dec): it asks, in place of Go ahead; neither is pre-chosen. */
export const ALWAYS = { ask: (payee: string, shop: string) => `Is ${payee} always ${shop}?`, always: "Always", once: "Only this time" } as const;
export const UNDO = "Undo";
/** Said before Go ahead on a change no Undo can reverse (Different bills, Move). */
export const NO_UNDO = "There's no Undo for this.";
/** After an answer changed other payments (no Undo): how one goes back (fix round 1, 4). */
export const CHANGE_BACK = "To change one back, open it and use Edit.";
export const UNDONE: Line = ["Undone. It is back under Needs you."];
export const FAILED = "That didn't go through. Nothing changed. Try again.";
export const OFFLINE = "You're offline. Nothing changed.";
export const LOAD_FAILED = "Dues couldn't load your payments. Try again.";
export const TRY_AGAIN = "Try again";

// ---- Needs you (B3) ----
/** billAmount: what a Bill waited for before the change, so "waits for ₹X less" says the difference (unknown: null). */
/**
 * whose: a person's name by their payment's or their own id, for words about other people (an admin's pick); none: "your".
 * mine: the read marks that payment as the acting admin's own copy (owner E2), so a pick's lines say "You"; never inferred.
 */
export type Refs = { readonly bill: (id: string) => string | null; readonly expense: (id: string) => string | null; readonly paid?: (expenseId: string) => Money | null; readonly payee?: (expenseId: string) => string | null; readonly purpose: (id: string) => string | null; readonly billAmount?: (id: string) => Money | null; readonly whose?: (id: string) => string | null; readonly mine?: (id: string) => boolean };
export const someone = (name: string | null) => name ?? "Someone";
/** Lead-in (owner question 5): the payment named first, "₹6,400.00 for Soldering stations" or "₹2,500.00 to Sample Tools". */
export const lead = (p: { amount: Money | null; whatFor: string | null; payee: string | null } | null): Part[] =>
  !p?.amount ? [] : p.whatFor ? [amountPart(p.amount), ` for ${p.whatFor}`] : p.payee ? [amountPart(p.amount), ` to ${p.payee}`] : [amountPart(p.amount)];
/** How long ago, for every screen. */
export const ago = (days: number) => (days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);

export const NEED = {
  /** Spec Q3 (pending words): bill review's own row. */
  checkBills: (n: number) => ({
    title: `Check ${n} ${n === 1 ? "bill" : "bills"}`,
    text: [`Dues read ${n} new ${n === 1 ? "bill" : "bills"}. Confirm what it read before ${n === 1 ? "it" : "they"} can be claimed.`] as Line,
  }),
  paidYouBack: (name: string | null, amount: Money | null, vendor: string | null) => ({
    title: `Did ${name ?? "they"} pay you back?`, // #49
    text: [...(amount ? [amountPart(amount)] : ["What they paid"]), vendor ? ` for ${vendor}.` : "."] as Line,
    answers: ["Yes", "No"] as const,
  }),
  samePayment: (ref: string, other: string, p: { amount: Money | null; payee: string | null } | null) => ({
    title: "Same payment twice?", // #34
    text: [refPart(ref), " and ", refPart(other), " look like one payment", ...(p?.amount ? [": ", amountPart(p.amount), p.payee ? ` to ${p.payee}.` : "."] : ["."])] as Line,
    answers: ["Same", "Different"] as const,
  }),
  /** "Same" refused: the one that would close was paid in several goes (payment parts; its parts come off on its page). */
  samePaymentParts: (ref: string, n: number) => `${ref} was paid in ${n} goes, so it can't close as the same payment. Remove its parts on ${ref} first.`,
  duplicate: (ref: string, other: string | null, by: { claimed?: string | null; held?: string | null }) => ({
    title: "Same bill twice?", // #37, #38
    text: (by.claimed !== undefined ? [`${someone(by.claimed)} already claimed a bill like `, refPart(ref), "."] : by.held !== undefined ? [`${someone(by.held)} has a bill like `, refPart(ref), "."] : [refPart(ref), " looks like ", refPart(other ?? ""), "."]) as Line,
  }),
  checkMatch: (bill: string, on: string, could: readonly string[]) => ({
    title: "Right payment?", // #32
    text: ["Bill ", refPart(bill), " went on ", refPart(on), ". It could be ", ...could.flatMap((r, i) => [...(i ? [i === could.length - 1 ? " or " : ", "] : []), refPart(r)]), "."] as Line,
    yes: (ref: string) => `Yes, ${ref}`,
    move: (ref: string) => `Move to ${ref}`,
  }),
  payback: {
    title: (name: string | null) => `${someone(name)} has this bill too`, // #39
    offer: (name: string | null): Line => [`You paid ${name ?? "them"} back for it.`], // #40
    ask: (name: string | null) => `Ask ${name ?? "them"} to confirm`,
    withdraw: "Withdraw",
    /** Withdraw refused (28 Dec): each with what to do next. */
    answered: "This question was already answered or withdrawn. Nothing changed. Reload Home to see where it stands.",
    notYours: "Only the person who asked can withdraw this question. Nothing changed. Reload Home to see yours.",
    /** OfferPaybackLink refused (a withdrawn offer's Undo, or a page from before): r2, 28 Dec. */
    cantAsk: (name: string | null) => `Couldn't ask ${name ?? "them"}: the bill changed since. Reload Home to see where it stands.`,
    waiting: (name: string | null): Line => [`Waiting for ${name ? `${name}'s` : "their"} answer. ${NOTHING}`], // #41, #92
    mark: (): Line => ["You both have it, and neither of you has said who paid the other back."], // #42, said as what is wrong until Home has its buttons
    shareOrPick: (count: number | null = null): Line => [heldByMany(count)], // #90 (word sheet B3, 27 Dec)
    both: (name: string | null): Line => [name ? `You and ${name} both say you paid the other back. One of you changes it.` : "You both say you paid the other back. One of you changes it."], // #44
    fix: (name: string | null): Line => [`${someone(name)} says they paid you back, but your payment has other bills on it. Move them to another payment first.`], // #45
    notOpen: (name: string | null): Line => [`${someone(name)} can't confirm it while your payment is closed or not confirmed.`], // #46
    picked: (): Line => ["An admin chose who claims this bill. To change that, ask an admin."], // #48
    sayShare: (left: Money | null): Line => ["How much of it did you pay?", ...SHARES.left(left)], // #91
    tooMuch: (): Line => ["Your parts add up to more than the bill. One of you changes yours."], // #93
    offDraft: " It came off your next claim until this is sorted.", // #47
  },
  mismatch: (amount: Money, payee: string | null) => ({
    title: "Doesn't add up", // #30, #31
    text: (amount.paise >= 0
      ? [amountPart(amount), ` of what you paid${payee ? ` ${payee}` : ""} has no bill or refund. Add a bill, record a refund, or correct what you paid.`]
      : ["The bills come to ", amountPart(minus({ ...amount, paise: 0 }, amount)), ` more than you paid${payee ? ` ${payee}` : ""}. Correct a bill or what you paid.`]) as Line,
  }),
  couldntRead: (l: Part[]) => ({ title: "Couldn't read the amount", text: [...l, ...(l.length ? [". "] : []), "Type it in."] as Line }), // #33
  needsDescription: (n: number) => ({
    title: n === 1 ? "Say what 1 payment was for" : `Say what ${n} payments were for`, // #35
    text: [n === 1 ? "Dues needs it for the claim form." : "Dues needs them for the claim form."] as Line,
    open: "What for?",
  }),
  draftWaiting: (ref: string) => ({ title: "Confirm this payment", text: [refPart(ref), " came in and isn't confirmed yet."] as Line }), // #25
  goodsLate: (l: Part[], days: number) => ({ title: "Not arrived yet", text: cap([...l, ...(l.length ? [`, paid ${ago(days)}. `] : [`Paid ${ago(days)}. `]), "Add its bill when it arrives, or mark the item cancelled."]) as Line }), // #26
  refundOwed: (days: number) => ({ title: "Refund not back yet", text: [`Expected ${ago(days)}. Mark it received when it lands.`] as Line }), // #27
  /** orderer: the Orderer when not the Claimant, who is asked for the bill (SPEC-people §5); shop: the bill's shop, if known. */
  invoiceWaiting: (l: Part[], days: number, orderer: string | null = null, shop: string | null = null) => ({
    title: "Bill still missing",
    text: cap([...l, ...(l.length ? [`, paid ${ago(days)}. `] : [`Paid ${ago(days)}. `]), orderer ? `Ask ${orderer} for the ${shop ? `${shop} ` : ""}bill.` : "Add the bill."]) as Line,
  }), // #28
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
    amountPart(amount),
    ` bill added to ${[vendor, whatFor].filter(Boolean).join(", ") || "your payment"}.`,
    ...(still ? [" Still waiting for ", amountPart(still), "."] : [` ${NOTHING}`]),
  ],
  /** #53–#58, one line each. */
  changed: (amount: Money, change: "used_up" | "less" | "more", noBill: boolean): Line =>
    noBill
      ? change === "used_up"
        ? ["The ", amountPart(amount), " you claimed with no bill comes off: this bill includes it."]
        : [amountPart(amount), change === "less" ? " less claimed with no bill: this bill includes it." : " more claimed with no bill: this bill no longer includes it."]
      : change === "used_up"
        ? ["No longer waiting for ", amountPart(amount), ": this bill includes it."]
        : change === "less"
          ? ["Waiting for ", amountPart(amount), " less: this bill includes it."]
          : ["Waiting for ", amountPart(amount), " again: this bill no longer includes it."],
  /** #59: what Undo also takes off, said before it counts. */
  cut: (amount: Money, ref: string | null): Line => ["Undo also takes ", amountPart(amount), " off what you claim with no bill", ...(ref ? [" on ", refPart(ref)] : []), ": later bills include it."],
  sameFile: (ref: string) => ({ title: "You sent this file twice", text: ["It is already bill ", refPart(ref), `, so Dues kept one. ${NOTHING}`] as Line }), // #61
  pickedOther: (name: string | null, ref: string, offDraft: boolean) => ({ title: `${someone(name)} claims bill ${ref}`, text: [`An admin chose ${name ?? "someone else"} to claim the whole bill.${offDraft ? " It came off your next claim." : ""} ${NOTHING}`] as Line }), // #62, #63
  pickedYou: (by: string | null, ref: string, cleared: Money | null, amount: Money | null = null) => ({
    title: `You claim all of bill ${ref}`, // #64
    text: [`${by ? `${by} (admin)` : "An admin"} chose you to claim the whole `, ...(amount ? [amountPart(amount), "."] : ["bill."]), ...(cleared ? [" Your part of ", amountPart(cleared), " no longer counts."] : [])] as Line, // #65
  }),
  /** Move on the invoice-added notice (bill-matching, MoveAttach): the button, the move itself, and how far it lands over. */
  MOVE: "Move",
  /** The bill by its own amount (null: not known, the line still says the move). */
  moved: (amount: Money | null, from: string, to: string, past: boolean): Line => ["The ", ...(amount ? [amountPart(amount), " "] : []), past ? "bill moved from " : "bill moves from ", refPart(from), " to ", refPart(to), "."],
  /** It landed keeping the payment's own amount (differs): the bill is to check. */
  toCheck: (to: string): Line => ["The bill on ", refPart(to), " waits for you to check it."],
  /** Move and a Check's move have no Undo (MoveBill back is no exact reverse): the result's next step, named as the payment page's own. */
  moveBack: (to: string): Line => ["To move it back, open ", refPart(to), " and use Move to another payment."],
  over: (to: string, by: Money, past: boolean): Line => ["The bills on ", refPart(to), past ? " now come to " : " come to ", amountPart(by), " more than you paid."],
  pickEnded: (ref: string) => ({ title: `The admin's choice for ${ref} no longer stands`, text: ["Say how much you paid, or ask an admin to choose again."] as Line }), // #66
};

// ---- What a change does, present before it counts and past after (B9) ----
export type Tense = "now" | "past";
const t = (tense: Tense, now: string, past: string) => (tense === "now" ? now : past);
/** Any event Books can return. */
export type ChangeEvent = Extract<Result, { ok: true }>["events"][number];
/**
 * One event as a line, or null for the answer's own event. Ids are named by their Dues number where it is known.
 * logged: the event is a sheet's own new payment, so its only line is the Purpose it goes under, if any.
 */
/** Word sheet B3 (27 Dec): a bill three or more people hold, by how many when known. */
const MANY = ["Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
export const peopleHave = (count: number | null) => `${(count && MANY[count - 3]) || "More than two"} people have this bill.`;
export const heldByMany = (count: number | null) => `${peopleHave(count)} Ask an admin to choose who claims it.`;
/** Shares' sentences, Home's and the payment page's: parts over the bill, and what is left of it (only above nothing). */
export const SHARES = {
  tooMuch: "Your parts add up to more than the bill.",
  left: (left: Money | null, of = " of the bill is left."): Line => (left && left.paise > 0 ? [" ", amountPart(left), of] : []),
};
/** A Same bill twice with a bill someone already claimed: saying Different there is an admin's step (P5a). */
export const ASK_ADMIN_DIFFERENT = "Ask an admin if these are different bills.";
/**
 * Home's rows the payment's page answers (owner H3/H4/PS10, 28 Dec): what is wrong, then where to answer it. A Same bill
 * twice unless the other side is already claimed.
 */
export const OPEN = {
  duplicate: (ref: string, other: string | null, by: { claimed?: string | null; held?: string | null }): Line => [...NEED.duplicate(ref, other, by).text, " Open the payment."],
  mark: (): Line => [...NEED.payback.mark(), " Open the payment if you paid them back."],
  /** a draft payment can't be marked yet (the engine refuses it) */
  confirmFirst: (): Line => [...NEED.payback.mark(), " Confirm this payment first."],
  sayShare: (left: Money | null): Line => ["Open the payment to say how much of it you paid.", ...SHARES.left(left)],
  shareOrPick: (count: number | null = null): Line => [`${peopleHave(count)} Open the payment to say how much of it you paid, or ask an admin to choose who claims it.`],
  tooMuch: (): Line => [`${SHARES.tooMuch} Open the payment to lower yours, or ask the others to lower theirs.`],
};
/** A refund Dues now waits for (word sheet B9), here and on the payment's page. */
export const refundAwaited = (amount: Money, past: boolean): Line => [past ? "Dues now waits for a " : "Dues waits for a ", amountPart(amount), " refund."];
/** again: the amount a reopened bill waits for, when nothing later in the same step moves it (word sheet B9). */
/** self: the payment the command itself corrects (CorrectExpense), so another one's change is said as such. */
export function changeLine(e: ChangeEvent, refs: Refs, tense: Tense, ctx: { name?: string | null; logged?: boolean; was?: Money | null; again?: Money | null; self?: string } = {}): Line | null {
  const B = (id: string): Part => (refs.bill(id) ? refPart(refs.bill(id)!) : "a bill");
  const E = (id: string | null | undefined): Part => (id && refs.expense(id) ? refPart(refs.expense(id)!) : "a payment");
  const line = (l: Part[]): Line => cap(l);
  const whose = (id: string) => refs.whose?.(id) ?? null;
  const yours = (id: string) => (whose(id) ? `${whose(id)}'s` : "your");
  switch (e.type) {
    case "BillAddedToClaim": return line([B(e.billId), t(tense, " goes on your next claim.", " went on your next claim.")]); // #108
    case "BillRemovedFromClaim": return line([B(e.billId), t(tense, ` comes off ${yours(e.expenseId)} next claim.`, ` came off ${yours(e.expenseId)} next claim.`)]); // #109; everyone #56
    // An admin's pick (everyone word sheet 52 to 58): the people by name.
    case "PickedToClaim": {
      const amount = refs.billAmount?.(e.billId);
      const who = whose(e.expenseId);
      // word sheet B9 (27 Dec): the bill by its number; with none read, the whole bill by its amount
      const tail: Part[] = refs.bill(e.billId) ? [" all of ", B(e.billId), "."] : [" the whole bill", ...(amount ? [", ", amountPart(amount)] : []), "."];
      if (refs.mine?.(e.expenseId)) return [t(tense, "You claim", "You now claim"), ...tail]; // the admin's own copy (owner E2, 28 Dec 2026)
      return tense === "now" ? [`${who ?? "Someone"} claims`, ...tail] : [`You chose ${who ?? "someone"} to claim`, ...tail]; // #52, #60
    }
    case "BillShareSet": { // a part cleared (#53); a part set (word sheet B9), all of the bill when it is the whole
      if (!e.share) return e.was ? line([`${yours(e.expenseId)} part of `, amountPart(e.was), " no longer counts."]) : line([E(e.expenseId), t(tense, " changes too.", " changed too.")]);
      const who = whose(e.expenseId);
      if (refs.billAmount?.(e.billId)?.paise === e.share.paise) return [`${who ?? "You"} ${t(tense, "", "now ")}${who ? "claims" : "claim"} all of `, B(e.billId), "."];
      return line([`${yours(e.expenseId)} part of `, B(e.billId), t(tense, " is ", " is now "), amountPart(e.share), "."]);
    }
    // #55; the admin's own copy by its marker (E2); passed over before, now for a new pick: nothing new to say (ES15)
    case "BillPassedOver": return e.again ? null : [refs.mine?.(e.expenseId) ? "You do not claim it." : `${whose(e.expenseId) ?? "Someone"} does not claim it.`];
    case "ClaimedOnSentLine": return [amountPart(e.amount), ` of it stays on a claim ${whose(e.expenseId) ?? "you"} already sent, claimed with no bill.`]; // #58
    case "DraftLineChanged": return line([B(e.billId), t(tense, ` on ${yours(e.expenseId)} next claim changes from `, ` on ${yours(e.expenseId)} next claim changed from `), amountPart(e.from), " to ", amountPart(e.to), "."]); // #110; everyone: the person by name
    case "ExpectedBillReduced": case "ExpectedBillIncreased": {
      // e.amount is the bill's new amount; the line says by how much it moved, and with no amount from before only the new one.
      const by = ctx.was ? Math.abs(e.amount.paise - ctx.was.paise) : null;
      const tail: Part[] = by === null ? [amountPart(e.amount), " for its bill."] : [amountPart({ ...e.amount, paise: by }), e.type === "ExpectedBillReduced" ? " less." : " more."];
      return line([E(e.expenseId), t(tense, " waits for ", " now waits for "), ...tail]); // #111, #112
    }
    case "ExpectedBillReopened": return line([E(e.expenseId), t(tense, " waits for ", " now waits for "), ...(ctx.again ? [amountPart(ctx.again), " again."] : ["its bill again."])]); // #112; word sheet B9
    case "RefundExpected": // claimed in full (O4): Dues does not wait for it, so the generic line stays
      return e.reason === "partial" && e.claimAs === "full" ? line([E(e.expenseId), t(tense, " changes too.", " changed too.")]) : refundAwaited(e.amount, tense === "past");
    case "PaymentLeftWithoutBill": // word sheet B8
      return line([E(e.expenseId), t(tense, " keeps the ", " kept the "), amountPart(e.amount), ` ${whose(e.expenseId) ?? "you"} paid, now with no bill. Add a bill, or claim it with no bill.`]);
    case "BillCancelled": return line([B(e.billId), t(tense, " is cancelled.", " was cancelled.")]); // #114
    case "BillMoved": case "BillMovedFromDuplicate": return line([B(e.billId), t(tense, " moves to ", " moved to "), E(e.toExpenseId), "."]); // #117
    // A moved bill is checked again (owner Q6, 29 Dec); bill review's own unconfirm is its screen's (ITSELF)
    case "FieldsUnconfirmed": return line([B(e.billId), t(tense, " goes back to To check: ", " went back to To check: "), "confirm it again before it can be claimed."]);
    case "ExpenseClosed": return line([E(e.expenseId), t(tense, " is closed.", " was closed.")]); // #118
    case "ExpenseClosedAsDuplicate": return line([E(e.expenseId), t(tense, " is closed as the same payment as ", " was closed as the same payment as "), E(e.keptExpenseId), "."]); // #118
    case "OrderRefSaved": return line([E(e.expenseId), t(tense, " gets order number ", " now has order number "), e.orderRef, "."]);
    // The order confirmation follows its bill (owner Q1, 29 Dec 2026)
    case "OrderConfirmationMoved": return line([t(tense, "The order confirmation goes with it to ", "The order confirmation went with it to "), E(e.toExpenseId), "."]);
    case "OrderConfirmationMoveUndone": return line([t(tense, "The order confirmation goes back with it to ", "The order confirmation went back with it to "), E(e.toExpenseId), "."]);
    case "ProofMovedFromDuplicate": return line([t(tense, "Its proof of payment moves to ", "Its proof of payment moved to "), E(e.toExpenseId), "."]);
    case "PaybackLinked": return line([E(e.expenseId), t(tense, ` is closed: ${ctx.name ?? "they"} paid you back.`, ` was closed: ${ctx.name ?? "they"} paid you back.`)]); // #123, from this side
    case "BillMerged": case "BillMergedAsDuplicate": return line(["Your copy of ", B(e.billId), t(tense, " joins the other one.", " joined the other one.")]); // #123
    case "BillDocumentDetached": case "DocumentUnlinked": return line([t(tense, "The bill comes off ", "The bill came off "), E(e.expenseId), "."]);
    case "ExpenseLogged": {
      if (!ctx.logged) return line([t(tense, "The bill becomes a payment of its own.", "The bill became a payment of its own.")]);
      const purpose = e.purposeId && refs.purpose(e.purposeId);
      return purpose ? [t(tense, `It goes under ${purpose}.`, `It went under ${purpose}.`)] : null;
    }
    // Payment parts (owner P1, 28 Dec): one payment paid in several goes. A payment joined as a part is said by its ExpenseDeleted.
    case "ExpenseDeleted":
      return e.partOf ? line([E(e.expenseId), t(tense, " becomes part of ", " became part of "), E(e.partOf), t(tense, " and leaves your lists.", " and left your lists.")]) : line([E(e.expenseId), t(tense, " changes too.", " changed too.")]);
    case "PartAdded": return e.fromExpenseId ? null : line([amountPart(e.amount), t(tense, " goes on ", " went on "), E(e.expenseId), " as another part."]);
    case "PartCorrected": return e.paid ? line(["What you paid on ", E(e.expenseId), t(tense, " changes to ", " changed to "), amountPart(e.paid.to), "."]) : line(["A part of ", E(e.expenseId), t(tense, " changes.", " changed.")]);
    case "PartRemoved": return line([amountPart(e.amount), t(tense, " comes off ", " came off "), E(e.expenseId), "."]);
    // A claim's own events (claim page part 2): plain words, never draft, submit, recall or line.
    case "ClaimCreated": return line([t(tense, "Your next claim starts.", "Your next claim started.")]);
    case "ClaimDiscarded": return line([t(tense, "This claim goes.", "This claim is gone.")]);
    case "DraftClaimRemoved": return line([t(tense, `${yours(e.claimantId)} next claim has no bills left, so it goes.`, `${yours(e.claimantId)} next claim had no bills left, so it is gone.`)]); // everyone #57
    case "ClaimSubmitted": return line(["Claim ", refPart(e.name), t(tense, " moves to Sent, waiting for money.", " is sent, waiting for money.")]);
    case "ClaimRecalled": return line([t(tense, "It goes back to not sent, so you can change its bills.", "It went back to not sent, so you can change its bills.")]);
    case "ClaimReimbursed": return line([amountPart(e.received), t(tense, " comes in, and the claim is finished.", " came in, and the claim is finished.")]);
    case "BillReimbursed": return line([B(e.billId), t(tense, " is marked Money received.", " was marked Money received.")]);
    case "PaidMoreSent": return line([B(e.billId), t(tense, " goes at what you paid, ", " went at what you paid, "), amountPart(e.amount), " more than its bill."]);
    case "CoverSent": return line([B(e.billId), t(tense, " goes ", " went "), amountPart(e.amount), " less: that much is already claimed with no bill."]);
    case "RefundClaimedNet": return line([E(e.expenseId), t(tense, " is claimed less its refund from now on.", " is now claimed less its refund.")]);
    case "RefundWrittenOff": return line([t(tense, "Dues stops waiting for the ", "Dues stopped waiting for the "), amountPart(e.amount), " refund."]); // #115
    case "ExpenseRemainderWrittenOff": return line([amountPart(e.amount), " of ", E(e.expenseId), " won't be claimed: its payment is closed."]);
    case "RemainderWrittenOff": return line([amountPart(e.amount), " of ", E(e.expenseId), " won't be claimed."]); // #116
    // the answer's own event, or one the line above already says
    // a withdrawn offer: true whether or not the other person was being shown the question (their copy may not link), 28 Dec
    // People (SPEC-people §1, §2, §6): the same words before Go ahead and after.
    case "PersonAdded": return [`${e.name} ${t(tense, "joins", "joined")} the names everyone can pick.`];
    case "PersonLinked": return [`From now on, Dues knows ${e.name} is you.`];
    case "PayeeKindSet": return [`From now on, Dues treats payments to ${e.payee} as ${KIND_AS[e.kind]}.`];
    // SPEC-people §3, Q1 29 Dec: learned only on Always; made none by another shop, never silently (a row from before says nothing)
    case "PayeeAliasLearned":
      return e.shop ? [`From now on, Dues knows ${e.payee} is ${e.shop}.`] : e.was && e.instead ? [`Dues no longer takes ${e.payee} as ${e.was}: this one ${t(tense, "is", "was")} ${e.instead}.`] : null;
    case "ExpenseCorrected": {
      if (!e.changes.kind && !e.changes.payback) return null; // the sheet's own correction
      // another payment to the payee taking the answer (fix round 1, 4): by reference, with what changes, its Orderer too
      const to = refs.payee?.(e.expenseId) ?? null;
      const other = ctx.self !== e.expenseId;
      const kind = e.changes.kind;
      if (other && !e.changes.payback?.to && kind?.from && kind.to) return line([E(e.expenseId), ` to ${to ?? "them"}`, t(tense, " changes from ", " changed from "), `${KIND[kind.from]} to ${KIND[kind.to]}.`]);
      if (!e.changes.payback?.to) return other ? line([E(e.expenseId), ` to ${to ?? "them"}`, t(tense, " changes too.", " changed too.")]) : null;
      const paid = refs.paid?.(e.expenseId);
      const head: Part[] = other ? [E(e.expenseId), ` to ${to ?? "them"}`, t(tense, " becomes a payback", " became a payback"), ...(e.changes.ordererId?.to && to ? [`, ordered by ${to}`] : []), ": Dues waits for a "] : [E(e.expenseId), t(tense, " becomes a payback: Dues waits for a ", " became a payback: Dues waits for a ")];
      return line([...head, ...(paid ? [amountPart(paid), " "] : []), "bill from any shop."]);
    }
    case "PaybackOfferCleared": if (e.reason === "withdrawn") return line([`${ctx.name ?? "They"} won't be asked whether you paid them back.`]); return null;
    case "SamePaymentDeclined": case "CheckCleared": case "PaybackOffered": case "NoticeAcknowledged": case "BillAdded": case "DuplicateResolved":
      return null;
    default: // never dropped silently: every automatic change is said (Q9)
      return line([E("expenseId" in e ? e.expenseId : "toExpenseId" in e ? e.toExpenseId : null), t(tense, " changes too.", " changed too.")]);
  }
}

/** The result of an answer, past tense, ending with the next step (word sheet rule 1). */
export const RESULT = {
  paidBackNo: (name: string | null): Line => [name ? `You said ${name} has not paid you back. Nothing changed. ${NOTHING}` : `You said you were not paid back. Nothing changed. ${NOTHING}`],
  paidBackYes: (name: string | null, amount: Money | null): Line => [`${someone(name)} paid you back`, ...(amount ? [" ", amountPart(amount)] : []), "."],
  different: (a: string, b: string): Line => [refPart(a), " and ", refPart(b), ` stay two payments. ${NOTHING}`],
  /** more: other lines follow (what it taught), the ending after them. */
  confirmed: (bill: string, on: string, more = false): Line => ["Bill ", refPart(bill), " stays on ", refPart(on), more ? "." : `. ${NOTHING}`],
  withdrawn: (name: string | null): Line => [`You withdrew your question to ${name ?? "them"}.`],
  offered: (name: string | null): Line => [`Dues asked ${name ?? "them"} to confirm. Waiting for ${name ? `${name}'s` : "their"} answer. ${NOTHING}`],
  billOff: (amount: Money, vendor: string | null): Line => ["The ", amountPart(amount), ` bill came off ${vendor ?? "your payment"}.`],
  end: NOTHING,
};
