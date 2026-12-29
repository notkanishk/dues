// Every string of one claim's page (claim spec 23 Dec, part 1; word sheet WORDS-22dec by number where it has one, else the
// spec's drafts, all pending the owner's yes). Home's words where the same thing is said. Plain words: "bill", never "invoice".
import { formatRupees, type Money } from "@/src/money/money";
import { ago, amountPart, type Line, refPart } from "../../_home/words";
import type { MailFrom } from "@/src/books/funds";
import { CLAIM_MAIL, USE_TEAMS_AGAIN, YOUR_COPY } from "../../settings/words";

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// ---- Bar and head ----
export const BACK_HOME = "Dues, back to Home";
export const SPOKEN = "Claim from ";
export const NOT_SENT = "Not sent yet";
export const CLAIM_TOTAL = "Claim total";
export const roundedUp = (exact: Money): Line => [amountPart(exact), " rounded up to the rupee"];
export const NEXT = { make: "Next: make the files", save: "Next: save the files", send: "Next: say when you sent it", money: "Next: mark the money received" };
export const SENT_TAG = "Sent, waiting for money";
export const RECEIVED_TAG = "Money received";
export const shortTag = (short: Money): Line => ["Money received, ", amountPart(short), " short"];

// ---- The bills ----
export const TABLE = { caption: "Bills on this claim", seat: "On this claim", date: "Date", paidTo: "Paid to", amount: "Amount" };
export const seatName = (ref: string, whatFor: string | null) => `${ref}${whatFor ? `, ${whatFor}` : ""}, on this claim`;
export const cantYet = (ref: string) => `${ref} can't go on this claim yet`;
export const NO_BILL = "no bill";
export const onForm = (remark: string) => `On the form: ${remark}`;
export const onClaim = (count: number) => `${n(count, "bill")} on this claim`;
/** "2 bills not on this claim, 1 to check." A count and its words never part at a wrap. */
export const notOn = (off: number, check: number, answer: number) => {
  const why = [...(check ? [`${check}\u00a0to check`] : []), ...(answer ? [`${answer}\u00a0${answer === 1 ? "needs" : "need"} your answer`] : [])];
  return `${n(off, "bill")} not on this claim${why.length ? `, ${why.join(", ")}` : ""}.`;
};
export const TAKE_ALL_OFF = "Take all bills off";
/** Why a ready bill can't go on yet, and where it is put right (brief: plain words, a link to where it is fixed). */
export const BLOCK = {
  check: { words: "Dues read this bill. Check it first.", link: "Check the bill" },
  newer_file: { words: "This bill has a newer file. Choose which file to use first.", link: "Check the bill" },
  needs_description: { words: "Say what this payment was for first.", link: "Say what for" },
  no_amount: { words: "This bill has no amount yet.", link: "Open the payment" },
  blocked_duplicate: { words: "This bill looks like one already claimed. Settle that first.", link: "Open the payment" },
  bills_exceed_payment: { words: "Its bills come to more than you paid. Correct that first.", link: "Open the payment" },
  over_payment: { words: "This bill is more than you paid. Correct that first.", link: "Open the payment" },
} as const;

// ---- The steps ----
export const STEPS = "Steps";
export const MAKE = {
  title: "Make the files",
  again: "Make the files again",
  text: (files: number) => `Dues fills the form and collects the ${n(files, "bill file")}.`,
  stale: "The bills changed, so the files made before are out of date.",
  staleNames: "A file name changed, so the files made before are out of date.",
  making: "Making the files. This can take half a minute.",
  button: "Make the files",
  working: "Working",
  made: "Files made",
  madeText: (files: number, size: string) => `The form and ${n(files, "bill file")}, ${size}.`,
  earlier: "Files made earlier",
  earlierText: "Dues does not keep them. Make them again to save another copy.",
  remake: "Make them again",
};
export const naming = (name: string, previous: string | null): Line =>
  previous ? ["This claim's name changes from ", refPart(previous), " to ", refPart(name), "."] : ["This claim gets the name ", refPart(name), "."];
export const SEND = { title: "Send them yourself", save: "Save the files" };
export const MONEY = "Mark the money received";
/** Step 2's question (part 2; word sheet B6): "Yes" asks the day, lists what also happens, then Go ahead; "Not yet" closes the question, changing nothing. */
export const SENT = {
  label: "Did you send it?",
  yes: "Yes",
  notYet: "Not yet",
  title: "You sent it",
  on: "Sent on",
  /** A later visit (claim named, no files made on this one): step 1 is next, and this says why (polish 23 Dec, decided). */
  already: "Already sent them? Make the files again here, then say so.",
};
/** A date field's one error: never a later day. */
export const LATER_DAY = "Choose today or an earlier day.";
/** Money received's day: never before the claim was sent. */
export const beforeSent = (on: string) => `It was sent ${on}. Choose that day or a later one.`;
// ---- Sent, and the money (part 2) ----
export const sentOn = (on: string) => `Sent ${on}`;
export const daysAgo = (days: number) => `${ago(days)}.`.replace(/^./, (c) => c.toUpperCase());
export const TAKE_BACK = "Take back";
export const takeBackTitle = (name: string) => `Take claim ${name} back to change it?`; // #82
export const SEND_AGAIN = "Send it again after you change it.";
export const MONEY_TEXT = "When it reaches your account.";
export const late = (days: number) => `No money after ${days} days. Ask Finance, then mark it here.`;
export const MONEY_BLOCK = { button: "Money received", on: "Received on", amount: "How much came", first: "Type how much came first." };
/** The difference between what came and the claim, said before Go ahead (warn, never block). */
export const moneyDiff = (received: Money, total: Money): Line | null => {
  const d = received.paise - total.paise;
  if (!d) return null;
  const by = amountPart({ ...total, paise: Math.abs(d) });
  return d < 0 ? [by, " less than the ", amountPart(total), " claim. Dues does not keep track of the ", by, "."] : [by, " more than the ", amountPart(total), " claim."];
};
export const billsMarked = (count: number, past: boolean): Line => [
  count === 1 ? `Its bill ${past ? "was" : "is"} marked Money received.` : `Its ${count} bills ${past ? "were" : "are"} marked Money received.`,
];
export const CANT_CHANGE = "This can't be changed in Dues afterwards.";
/** The finished claim's step 3. */
export const receivedOn = (amount: Money, on: string): Line => [amountPart(amount), ` received ${on}`];
export const MONEY_DONE = (on: string) => `Money received ${on}`;
export const whole = (amount: Money): Line => [amountPart(amount), ", the whole claim. Nothing for you to do."];
export const short = (received: Money, total: Money): Line => {
  const by = amountPart({ ...total, paise: total.paise - received.paise });
  return [by, " less than the ", amountPart(total), " you claimed. Dues does not keep track of the ", by, ". Ask Finance about it."];
};
export const more = (received: Money, total: Money): Line => [amountPart({ ...total, paise: received.paise - total.paise }), " more than the ", amountPart(total), " you claimed."];
/** The same two on a look at another person's claim (everyone spec 25 Dec): N named, nothing asked of the admin. */
export const shortFor = (name: string, received: Money, total: Money): Line => {
  const by = amountPart({ ...total, paise: total.paise - received.paise });
  return [by, " less than the ", amountPart(total), ` ${name} claimed. Dues does not keep track of the `, by, ". Nothing for you to do."];
};
export const moreFor = (name: string, received: Money, total: Money): Line => [amountPart({ ...total, paise: received.paise - total.paise }), " more than the ", amountPart(total), ` ${name} claimed. Nothing for you to do.`];
// ---- Yes, I sent it: also happens, and its refusals ----
export const billsFixed = (count: number): Line => [`${count === 1 ? "Its bill" : `Its ${count} bills`} can't change until the money comes or you take the claim back.`];
export const NAME_FIXED = "Its name is fixed from now on.";
export const UNTIL_MONEY = "Nothing for you to do until it comes.";
export const keepsName = (past: boolean): Line => [past ? "It kept its name." : "It keeps its name."];
/** Take back: a next claim of the same fund joins this one, and goes. */
export const comesOver = (refs: readonly string[], fund: string, past: boolean): Line => [
  ...(refs.length === 1 ? [refPart(refs[0]!), past ? " came over" : " comes over"] : [`${refs.length} bills ${past ? "came" : "come"} over`]),
  ` from your next claim from ${fund}, ${past ? "which is gone" : "which then goes"}.`,
];
export const offThis = (ref: string, past: boolean): Line => [refPart(ref), past ? " came off this claim." : " comes off this claim."];
/** A line of this claim whose amount moves (#110 in this claim's terms: never "your next claim" on its own page). */
export const lineMoves = (ref: string, from: Money, to: Money, past: boolean): Line => [refPart(ref), past ? " on this claim changed from " : " on this claim changes from ", amountPart(from), " to ", amountPart(to), "."];
export const SEND_REFUSED = {
  makeFirst: "Make the files first, then send them.",
  changed: "The bills changed since the files were made. Make the files again, then send them.",
  toCheck: (refs: readonly string[]) =>
    refs.length === 1
      ? `Bill ${refs[0]} isn't checked yet, so the claim can't be sent. Check it, or take it off this claim.`
      : `Bills ${list(refs)} aren't checked yet, so the claim can't be sent. Check them, or take them off this claim.`,
};
export const YOUR_DETAILS = "Your details";
/** Fine under Save the files: what it saves. */
export const holds = (files: number, mail: boolean) => `The form, ${n(files, "bill file")}${mail ? " and mail.txt" : ""}.`;
export type Way = "folder" | "share" | "zip";
/** Step 2's sentence for what this device can do (owner Q10), before and after "Save the files". */
export const how = (way: Way, count: number, folder: string): Line =>
  way === "folder"
    ? [`Choose a folder. Dues saves the ${n(count, "file")} in a new folder there, `, refPart(folder), ". Then attach them to your own mail. Dues never sends mail."]
    : way === "share"
      ? [`Your phone asks where the ${n(count, "file")} go: your mail app, or a folder. Dues never sends mail.`]
      : ["This browser can't save into a folder, so you get one file, ", refPart(`${folder}.zip`), `, with the ${n(count, "file")} inside. Dues never sends mail.`];
export const saved = (way: Way, count: number, folder: string): Line =>
  way === "folder"
    ? [`${n(count, "file")} saved in `, refPart(folder), ". Attach them to your mail and send it."]
    : way === "share"
      ? [`${n(count, "file")} handed to your phone. Send the mail from there.`]
      : [refPart(`${folder}.zip`), " is in your downloads. Open it, attach the files to your mail and send it."];
export const NOT_SAVED = "No files were saved. Try again.";

// ---- Mail, form, files ----
export const MAIL = { title: "Mail", fine: "For your own mail", to: "To", cc: "CC", subject: "Subject", copy: "Copy", copied: "Copied", body: "Copy body" };
export const copyName = (what: string) => `Copy ${what}`;
/** The mark under a mail with a variable Dues does not fill (owner Q14), the claim page's and the Fund sheet's. */
export const notVariables = (names: readonly string[]) => `${names.length === 1 ? "Not a variable" : "Not variables"}: ${names.map((x) => `{${x}}`).join(", ")}`;
/** The claim page's: where the unknown variables are fixed, by Settings' own section names: the person's copy, the fund's mail, or an admin (review P1). */
/** Who can fix a fund's mail, file names or claim name: its editors (settings words `forbidden`). The form file is an admin's only. */
const askFix = (fund: string, what: string) => `Ask the person who added the ${fund} fund, or an admin, to fix its ${what}.`;
export const fixMailIn = (fund: string, count: number, from: MailFrom) => {
  const mail = `the ${fund} fund's ${CLAIM_MAIL.toLowerCase()}`;
  if (!from.mine && !from.mayEdit) return askFix(fund, CLAIM_MAIL.toLowerCase());
  // an editor edits the team's mail in Settings, never their own copy: the way out is the team's again
  if (from.mine && from.mayEdit) return `Your claims use your own copy of ${mail}. In Settings, under ${CLAIM_MAIL}, choose ${USE_TEAMS_AGAIN}.`;
  return `Fix ${count === 1 ? "it" : "them"} in Settings, in ${from.mine ? `${YOUR_COPY.toLowerCase()} ` : ""}${mail}.`;
};
export const COPY_WHAT = { to: "To", cc: "CC", subject: "the subject", body: "the body" };
export const FORM = { title: "Form", open: "Open the form", page: "The filled form, page 1" };
export const formRounded = (total: Money): Line => ["Rounded up to ", amountPart(total)];
export const FILES = { title: "Files", smaller: "made smaller" };
export const filesFine = (count: number, size: string) => `${n(count, "file")}, ${size}`;
export const was = (size: string) => `was ${size}`;
export const noFile = (whatFor: readonly string[]) => `${whatFor.join(", ")} ${whatFor.length === 1 ? "has no bill, so it has" : "have no bill, so they have"} no file.`;
export const NO_MAIL = "This fund has no mail set up. Write your own.";
/** 2.9 MB, 212 KB, 1 KB: decimal units, as a file manager shows them. */
export const size = (bytes: number) => (bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

// ---- Live region and results ----
export const went = (ref: string, on: boolean, total: Money): string => `${ref} ${on ? "went on" : "came off"} your next claim. Claim total ${formatRupees(total)}.`;
export const OUT_OF_DATE = "The files made before are out of date.";
export const madeSaid = (files: number, name: string) => `Files made: the form and ${n(files, "bill file")}. Claim ${name}. Save them, then send them yourself.`;
export const MAKING = "Making the files.";
export const COPIED = "Copied.";

// ---- When a tick is refused (brief r2: plain words naming the bill, with the link to where it is put right) ----
export const notChecked = (ref: string) => `Bill ${ref} isn't checked yet, so it can't go on a claim. Check it first.`;
export const TICK_REFUSED = {
  over_payment: (ref: string) => `Bill ${ref} would claim more than you paid. Correct its payment first.`,
  bills_exceed_payment: (ref: string) => `Bill ${ref}'s payment has bills for more than you paid. Correct that first.`,
  blocked_duplicate: (ref: string) => `Bill ${ref} looks like one already claimed. Settle that on its payment first.`,
};

// ---- Asks first (This also happens) ----
export const TAKE_OFF = (ref: string) => `Take ${ref} off`;
export const PUT_ON = (ref: string) => `Put ${ref} on this claim`;
export const backToReady = (refs: readonly string[], past: boolean): Line =>
  refs.length === 1 ? [refPart(refs[0]), past ? " went back to Ready to claim." : " goes back to Ready to claim."] : [`${refs.length} bills ${past ? "went" : "go"} back to Ready to claim.`];
export const draftGoes = (fund: string, past: boolean): Line => [past ? `Your next claim from ${fund} had no bills left, so it is gone.` : `Your next claim from ${fund} has no bills left, so it goes.`];
export const claimGoes = (past: boolean): Line => [past ? "This claim is gone." : "This claim goes."];
export const nameNotReused = (name: string): Line => ["Its name, ", refPart(name), ", is not used again."];
export const AGAIN_FROM_HOME = "Prepare the claim again from Home.";

// ---- Prepare claim (Home's Ready row) ----
export const PREPARE = "Prepare claim";
export const prepared = (count: number, fund: string) => `${n(count, "bill")} went on your next claim from ${fund}.`;

// ---- When "Make the files" is refused (spec table; brief: each in plain words, what happened and what to do) ----
const FIELD = { fullName: "full name", employeeCode: "employee code", designation: "designation" } as const;
export type ProfileField = keyof typeof FIELD;
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
export const REFUSED = {
  gone: "Dues couldn't find this claim being prepared. Nothing changed. Open Home.",
  failed: "That didn't go through. Nothing changed. Try again.",
  profile: (fields: readonly ProfileField[]) => `Dues couldn't fill the form: your ${list(fields.map((f) => FIELD[f]))} ${fields.length === 1 ? "is" : "are"} missing. Add ${fields.length === 1 ? "it" : "them"} under Your details, then make the files.`,
  template: (fund: string) => `The ${fund} form can't be filled as it is. Ask an admin to fix the fund's form.`,
  fileNames: (fund: string, unknown: readonly string[]) =>
    `The ${fund} fund's file names use ${list(unknown.map((x) => `{${x}}`))}, which Dues doesn't fill. ${askFix(fund, "file names")}`,
  namePattern: (fund: string) => `The ${fund} claim name can't be made as it is. ${askFix(fund, "claim name")}`,
  converter: "Dues couldn't turn the form into a PDF just now. Nothing changed. Try again in a minute.",
  paperless: "Dues couldn't fetch the bill files just now. Nothing changed. Try again in a minute.",
  missing: (ref: string) => `The file for bill ${ref} is missing. Add it again from that payment, or take ${ref} off this claim.`,
  changed: (ref: string) => `Bill ${ref} has a newer file. Choose which file to use in bill checking, then make the files.`,
  notYours: (ref: string) => `The file for bill ${ref} was sent in by someone else, so Dues won't put it in your claim. Take ${ref} off this claim, or ask an admin.`,
  fileTooBig: (ref: string) => `The file for bill ${ref} is too big for Dues to fetch. Take ${ref} off this claim, or ask an admin.`,
  tooBig: (ref: string) => `The files are still too big for one mail after Dues made them smaller. The largest is bill ${ref}'s: take ${ref} off this claim, or replace its file.`,
  nameMoved: "Another of your claims took this name while Dues was making the files. Nothing changed. Make the files again.",
  toCheck: (refs: readonly string[]) =>
    refs.length === 1
      ? `Bill ${refs[0]} isn't checked yet, so Dues won't make the files. Check it, or take it off this claim.`
      : `Bills ${list(refs)} aren't checked yet, so Dues won't make the files. Check them, or take them off this claim.`,
  /** A clash of the names Dues keeps, found when making the files: the sheet's words, saying where to change them. */
  clash: (groups: Clashes) => `${clashSaid(groups, " under File names")} Then make the files.`,
};

// ---- Your details (the form's profile fields; brief: a small sheet, plain words) ----
export const DETAILS = {
  title: "Your details for the form",
  sub: "The form prints these under your name. Dues keeps them for your next claims.",
  fullName: "Full name, as on your ID",
  employeeCode: "Employee code",
  designation: "Designation, like Research Scholar",
  save: "Save details",
  saved: "Your details are saved. Make the files.",
  tooLong: "Keep each one under 120 letters.",
};


// ---- File names (SPEC file names 29 Dec §2: the sheet, its lines and its results) ----
export const NAMES = {
  open: "File names",
  title: "File names",
  sub: "The files Dues makes get these names. Change any of them; Dues keeps your name with the bill.",
  /** The field's label: the bill's number, then its What for, as the seat names it. */
  label: (ref: string, whatFor: string | null): Line => [refPart(ref), whatFor ? `, ${whatFor}` : ""],
  yours: "Your name.",
  usual: "Use the usual name",
  willBe: (name: string): Line => ["The file will be named ", refPart(name), "."],
  empty: (name: string): Line => ["Left empty, it gets the usual name, ", refPart(name), "."],
  numbered: (ref: string, name: string): Line => [refPart(ref), "'s file will be named ", refPart(name), ", so no two files share a name."],
  inHand: "The files made before go out of date. Make them again after saving.",
  save: "Save names",
  none: "No bill on this claim has a file, so there are no names to change.",
  clash: (refs: readonly string[], name: string, where = "") =>
    refs.length === 2 ? `${refs[0]} and ${refs[1]} would both be named ${name}. Change one of them${where}.` : `${list(refs)} would all be named ${name}. Change all but one${where}.`,
  reserved: (ref: string, name: string, where = "") => `${ref}'s file can't be named ${name}: the form or mail.txt has that name. Change it${where}.`,
  changed: "This claim changed since this page was read. Nothing was saved. Close this and open File names again.",
  // The result (past): each name changed, then any other file numbered because of it.
  named: (ref: string, name: string): Line => [refPart(ref), "'s file is now named ", refPart(name), "."],
  namedSafe: (ref: string, name: string, typed: string): Line => [refPart(ref), "'s file is now named ", refPart(name), ". You typed ", refPart(typed), "."],
  usualAgain: (ref: string, name: string): Line => [refPart(ref), "'s file has its usual name again, ", refPart(name), "."],
  outOfDate: "The files made before are out of date. Make the files again.",
  /** Save with every name already stored: the sheet had nothing to send, or Books changed nothing (a retry, another tab's). */
  already: "These are already the files' names. Nothing for you to do.",
  /** The Files list: a file whose name its Claimant gave, and what they typed when Dues changed it. */
  renamed: "renamed",
  typedAs: "typed as",
};

/** A file-name clash, by group: bills sharing a name, or one bill on the form's or mail.txt's. */
export type Clashes = readonly { readonly name: string; readonly refs: readonly string[] }[];
/** The one wording of a clash, a sentence per group: the sheet says it on Save, Make the files adds where to change them. */
export const clashSaid = (groups: Clashes, where = "") =>
  groups.map((g) => (g.refs.length === 1 ? NAMES.reserved(g.refs[0]!, g.name, where) : NAMES.clash(g.refs, g.name, where))).join(" ");
