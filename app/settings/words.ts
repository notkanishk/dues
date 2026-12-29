// Every Settings string (settings spec 28 Dec 2026, section by section). Words are the spec's; where it has none, drafts
// marked "draft". Plain words only; names in examples are cartoons.
import { blankProfileFields } from "@/src/claims/claims";
import { formatRupees, type Money } from "@/src/money/money";
import { amountPart, type Line, NOTHING, SETTINGS } from "../_home/words";

export { NOTHING, SETTINGS };
export const LOAD_FAILED = "Dues couldn't load your settings.";
export const TRY_AGAIN = "Try again";
export const EDIT = "Edit";
export const ADD = "Add";
export const SAVE = "Save";
export const NAME = "Name";
export const MORE = "More";
export const STOP_USING = "Stop using";

// ---- the refusals (draft: the engine's reasons in true words) ----
export const REFUSED = {
  not_found: "Dues can't find that any more. Nothing changed.",
  forbidden: "Only the person who added it, or an admin, can change that. Nothing changed.",
  invalid_transition: "That was already done. Nothing changed.",
} as const;
export const NEEDS_NAME = "Give it a name.";
export const TOO_LONG = "Keep it under 120 characters.";
export const BAD_ZONE = "Choose a time zone from the list, like Asia/Kolkata.";
export const BAD_MAIL = "Write each address in full, separated by commas.";
export const BAD_ADVANCE = "Type the amount Finance gave you, like 50000.";
export const BAD_TIME = "Choose a time, like 09:00.";

// ---- You ----
export const YOU = "You";
export const YOU_EDIT = "Edit your details";
export const YOU_FINE = "Your claim form prints your full name, employee code and designation.";
export const PROFILE = { fullName: "Full name", employeeCode: "Employee code", designation: "Designation", timeZone: "Time zone" } as const;
export const NOT_ADDED = "Not added yet";
export const thereNow = (time: string) => `${time} there now`;
export const YOUR_DETAILS = "Your details";
export const useDevice = (zone: string) => `Use this device's: ${zone}`;
export const ZONE_FINE = "Dues uses it to know which day is today.";
/** Form fields, in row order, as words: "employee code", "full name and designation". */
export const fieldWords = (fields: readonly ReturnType<typeof blankProfileFields>[number][]) => {
  const names = fields.map((f) => PROFILE[f].toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
};
/** The blank form fields as words. */
export const missing = (p: Parameters<typeof blankProfileFields>[0]) => fieldWords(blankProfileFields(p));
export const DETAILS_SAVED = "Saved your details.";
export const FORM_READY = `Your claim form has everything it needs. ${NOTHING}`;
export const addWhenYouHave = (what: string) => `Add your ${what} when you have it.`;
/** Home's nudge (spec section 7). */
export const NUDGE = { title: "Finish your details", text: (what: string): Line => [`Your claim form needs your ${what}.`] };

// ---- Paid with ----
export const PAID_WITH = "Paid with";
export const RENAME = "Rename";
export const METHODS_EMPTY = "Add how you pay, like Cash or a card, so each payment says what you paid with. One named Cash is chosen for you on new payments.";
export const ADD_METHOD = "Add how you pay";
export const METHOD_PLACEHOLDER = "e.g. Cash, HDFC card, UPI";
export const METHOD = {
  added: (l: string): Line[] => [[`Added ${l}.`], ["Choose it under Paid with on your next payment."]],
  renamed: (from: string, to: string) => `Renamed ${from} to ${to}.`,
  keep: (l: string) => `Past payments keep ${l}.`,
  cantChoose: "New payments can't choose it. To use it again, add it again.",
  cash: (l: string, past: boolean) => (past ? `New payments no longer start with ${l}.` : `New payments stop starting with ${l}.`),
  starts: (l: string, past: boolean) => (past ? `New payments now start with ${l}.` : `New payments start with ${l}.`),
  stopped: (l: string) => `Stopped using ${l}.`,
};

// ---- Claim from ----
export const CLAIM_FROM = "Claim from";
export const NOT_IN_USE = "Not in use";
export const PAST_KEEP_IT = "Past payments keep it.";
export const USE_AGAIN = "Use again";
/** A fund sheet's More while typed changes are unsaved (brief r2 item 3): it waits for them. */
export const SAVE_FIRST = "Save your changes first.";
export const editFund = (name: string) => `Edit ${name}`;
/** A row button's spoken name, with what it acts on: "Stop using Cash". */
export const named = (action: string, what: string) => `${action} ${what}`;
export const ADD_FUND = "Add a fund";
export const NOTES = "Notes";
export const NOTES_FINE = "Shown in Dues only, never in the claim mail or form.";
export const CLAIM_MAIL = "Claim mail";
/** Settings' section for a non-editor's mail; the claim page names it too (claims/[id]/words fixMailIn). */
export const YOUR_COPY = "Your copy of";
export const MY_MAIL = `${YOUR_COPY} the ${CLAIM_MAIL.toLowerCase()}`;
export const MY_MAIL_FINE = "Only you use your copy.";
/** An editor who also holds an own copy (made before they could edit): it, not the mail above, goes on their claims. */
export const OWN_COPY_USED = "Your claims use your own copy, not this mail.";
export const MAIL = { to: "To", cc: "CC", subject: "Subject", body: "Message", hint: "Hint for What for?" } as const;
export const MAIL_FINE = "Separate addresses with commas.";
export const USE_TEAMS_AGAIN = "Use the team's again";
export const TEAM_CHANGED = "The team changed this fund's mail since you made your copy.";
export const USE_TEAMS = "Use the team's";
export const KEEP_MINE = "Keep mine";
export const YOUR_ADVANCE = "Your advance";
export const ADVANCE_FINE = "What Finance gave you ahead for this fund. Leave empty if none.";
export const MAKE_FIRST = "Make first";
export const HIDE = "Hide from my payments";
export const SHOW = "Show on my payments";
export const SHARE = "Let everyone use it";
/** A row's second line: what is true, in this order, sentence case (spec section 5). */
export const fundLine = (f: { team: boolean; first: boolean; advance: Money | null; hidden: boolean }) => {
  const parts = [f.team ? "everyone" : "only you", ...(f.first ? ["first on new payments"] : []), ...(f.advance ? [`advance ${formatRupees(f.advance)}`] : []), ...(f.hidden ? ["hidden from your payments"] : [])];
  const s = parts.join(", ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
export const FUND = {
  advanceOn: (f: string) => `Home shows your ${f} advance and what is left.`,
  advanceOff: (f: string) => `Home stops showing your ${f} advance.`,
  advanceChanged: (f: string, to: Money, was: Money): Line => [`Your ${f} advance becomes `, amountPart(to), " (was ", amountPart(was), ")."],
  shared: (f: string) => `Everyone can choose ${f} on their payments. It can't be made yours alone again.`,
  noOne: (f: string, team: boolean) => (team ? `No one can choose ${f} on new payments.` : `You can't choose ${f} on new payments.`),
  pastKeep: "Past payments and claims keep it.",
  leaves: (f: string, team: boolean) => `${f} leaves your Claim from choices.${team ? " Others still see it." : ""}`,
  trip: (t: string, past: boolean) => (past ? `${t} stopped being offered too.` : `${t} stops being offered too.`),
  goesTo: (to: string, past: boolean) => `New payments ${past ? "now go" : "go"} to ${to} unless you choose another.`,
  showsFirst: (past: boolean) => (past ? "It now shows first under Claim from." : "It shows first under Claim from."),
  // the results (toasts)
  added: (f: string) => `Added ${f}. Only you can claim from it.`,
  addedNext: "Choose it under Claim from on your next payment.",
  saved: (f: string) => `Saved ${f}.`,
  turnedOn: (f: string, m: Money): Line => [`Turned on your ${f} advance: `, amountPart(m), "."],
  changed: (f: string, m: Money): Line => [`Changed your ${f} advance to `, amountPart(m), "."],
  turnedOff: (f: string) => `Turned off your ${f} advance.`,
  seeHome: "See it on Home.",
  everyoneNow: (f: string) => `Everyone can now use ${f}.`,
  stopped: (f: string) => `Stopped using ${f}.`,
  inUse: (f: string) => `${f} is in use again.`,
  hid: (f: string) => `Hid ${f} from your payments.`,
  back: (f: string) => `${f} is back on your payments.`,
  first: (f: string) => `${f} is now first.`,
};

// ---- A fund's preview (SPEC fund preview 29 Dec §3, §4) ----
export const PREVIEW = {
  show: "Show",
  edit: "Edit",
  title: "Preview",
  sample: "Sample",
  useLast: "Use my last claim",
  none: (fund: string) => `You have no claim from ${fund} yet.`,
  bills: (name: string | null) => `The bills of ${name ?? "your next claim"}, in this mail and form.`,
  gone: "That claim is gone, so this shows the sample again.",
  unchecked: "Dues couldn't check your claims just now.",
  noMail: (editor: boolean) => `No claim mail yet. Write it under ${editor ? CLAIM_MAIL : MY_MAIL}.`,
  updating: "Updating",
  notUpdated: "Not updated",
  making: "Making the form",
  builtIn: "The built-in form. This fund has no form of its own yet.",
  converter: "Dues couldn't make the form just now. Try again in a minute.",
  profile: (fields: Parameters<typeof fieldWords>[0]) => `${NUDGE.text(fieldWords(fields))[0]} Close this and add ${fields.length > 1 ? "them" : "it"} under You.`,
  fundGone: "Dues can't find this fund any more. Close this to see your funds.",
};

// ---- Trips and events ----
export const TRIPS = "Trips and events";
export const END = "End";
export const TRIPS_EMPTY = "Going on a trip or running an event? Add it here. While it's the only one running, new payments go to it.";
export const ADD_TRIP = "Add a trip or event";
export const TRIP_PLACEHOLDER = "e.g. Robotics fest 2027";
export const claimFrom = (fund: string) => `Claim from ${fund}`;
export const TRIP = {
  stopGoing: (t: string) => `New payments stop going to ${t}.`,
  keep: "Its payments keep it.",
  added: (t: string) => `Added ${t}.`,
  onlyOne: "New payments go to it until you end it.",
  chooseIt: "Choose it on your next payment.",
  ended: (t: string) => `Ended ${t}.`,
};

// ---- Reminders (reminders "Web Push delivery"; draft) ----
export const REMINDERS = "Reminders";
export const REMINDERS_FINE = "Dues can remind you on this device: when it logs a payment, and once a day when something needs you.";
export const ON_THIS_DEVICE = "Reminders on this device";
export const DAILY_AT = "Daily reminder at";
export const REMINDERS_ON = "Reminders are on for this device.";
export const REMINDERS_OFF = "Reminders are off for this device.";
export const dailyAt = (time: string) => `Daily reminder set for ${time}.`;
/** The browser said no (or was told no before): how to allow it. */
export const BLOCKED = "Your browser blocks notifications from Dues. Allow them in this site's settings in your browser, then turn this on again.";
export const NO_PUSH = "This browser can't show reminders. On an iPhone or iPad, add Dues to your Home Screen and open it from there.";
export const PUSH_FAILED = "Dues couldn't change reminders on this device. Try again.";
