// Every string of one claim's page (claim spec 23 Dec, part 1; word sheet WORDS-22dec by number where it has one, else the
// spec's drafts, all pending the owner's yes). Home's words where the same thing is said. Plain words: "bill", never "invoice".
import { formatRupees, type Money } from "@/src/money/money";
import { amountPart, type Line, refPart } from "../../_home/words";

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

// ---- Bar and head ----
export const BACK_HOME = "Dues, back to Home";
export const SPOKEN = "Claim from ";
export const NOT_SENT = "Not sent yet";
export const CLAIM_TOTAL = "Claim total";
export const roundedUp = (exact: Money): Line => [amountPart(exact), " rounded up to the rupee"];
export const NEXT = { make: "Next: make the files", save: "Next: save the files" };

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
/** Step 2's question, not yet available in part 1: a quiet line, no button. */
export const SENT = { label: "Did you send it?", later: "Once you have sent it, you will mark it sent here. Not ready yet." };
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
  namePattern: (fund: string) => `The ${fund} claim name can't be made as it is. Ask an admin to fix the fund's claim name.`,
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
  clash: (refs: readonly string[]) => `Two files would get the same name, for bills ${list(refs)}. Take one of them off this claim, or ask an admin.`,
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

// ---- Foot ----
export const HOME = "Home";
export const HOME_FINE = "Everything that needs you";
