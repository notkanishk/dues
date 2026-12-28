import type { FieldKey, UndoEntry } from "@/src/review/bill-review";

// Every word bill review shows or says (build spec "Words"), as app/login/words.ts does for the login. No string
// for the Claimant lives anywhere else. Words marked "new" came with the 10 Dec picks and are listed for the owner.

export const J = " · "; // the joiner (Q23)

export const NAMES: Record<FieldKey, string> = { total: "Total", date: "Date", billNo: "Bill number", vendor: "Vendor", gstin: "GSTIN" };
export const NAMES_LOWER: Record<FieldKey, string> = { total: "total", date: "date", billNo: "bill number", vendor: "vendor", gstin: "GSTIN" };

export const STATE = {
  located: "On the page",
  check: "Check this",
  unlocated: "Not found on page",
  missing: "Nothing read",
  conflict: "Not what you paid",
  confirmed: "Confirmed",
} as const;
export const MARKED = "Marked by you";
export const NOTE = {
  marked: "marked by you",
  placed: "placed by you",
  differs: "differs from the document",
  absent: "not on the bill",
  equals: "same as you paid",
  onPage: "on the page",
  nothingRead: "nothing read",
  part: "part of what you paid",
} as const;
export const daysFrom = (n: number) => `${n} days from when you paid`;
/** A value that is not one the document gives, not yet confirmed (28 Dec). */
export const DIFFERS = "Differs from the document";
/** Keep: the values kept, each as "CRG-0043 as the bill number" (28 Dec). */
export const kept = (each: readonly (readonly [value: string, name: string])[]) => {
  const parts = each.map(([v, k]) => `${v} as the ${k}`);
  return `Kept ${parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}. Nothing for you to do.`;
};
/** Differs, with no field to name (fix round 2): one line for the bill, its Keep, and what Keep did. True with no Readings and when every value matches them (round 3). */
export const UNNAMED = { line: "Changed by hand after the bill came in.", keep: "Keep these values", kept: (ref: string) => `Kept the values of ${ref}. Nothing for you to do.` };
/** An edit that leaves every value one the bill prints clears the mark: said, after the bill, before and after it runs (fix round 2, item 4). */
export const differsCleared = (tense: "now" | "past") => (tense === "now" ? " will no longer differ from the document." : " no longer differs from the document.");
/** A newer file in Paperless (28 Dec): the result of each choice, and Books' refusals of Use. Its title, text and choices are Books' own. */
export const NEWER = {
  used: (ref: string) => `Chose the newer file for ${ref}. Dues is reading it; check this bill again once it’s read.`,
  kept: (ref: string) => `Kept the first file for ${ref}. Nothing for you to do.`,
  locked: "This bill is on a claim you’ve sent, so the first file stays on it. To use the newer file, take that claim back first.",
  sameFile: "Dues didn’t use the newer file: another of your bills already has it. Keep the first file to clear this.",
  chosen: "The file for this bill was already chosen. Nothing for you to do.",
  page: (ref: string, n: number) => `Newer file of bill ${ref}, p.${n}`,
};
export const notPayment = (payment: string) => `not the ${payment} you paid`;
export const gap = (diff: string, less: boolean) => `${diff} ${less ? "less" : "more"}`;
export const differsBy = (payment: string, gapText: string) => `${gapText} than the ${payment} you paid`;
/** A Payment with no method recorded (a real one may have none) says only its day. */
export const equalsPayment = (day: string, method: string) => `same as you paid ${day}${method ? `, ${method}` : ""}`;

export const READING = "Reading the bill…";
export const READING_SPOKEN = "reading the bill"; // mid-sentence, in a name or the live line: no capital, no ellipsis
export const FAILED = "Couldn’t read this bill. Type the total; the page is on the left.";
export const FAILED_PHONE = "Couldn’t read this bill. Type the total."; // Q7
export const UNSEEN = "You can’t confirm a bill you can’t see.";
export const NOTHING_READ = "Nothing read";
export const DASH = "—";
export const NOT_ON_BILL = "Not on the bill";
export const choose = (n: number) => `Choose ${Array.from({ length: n - 1 }, (_, i) => i + 1).join(", ")} or ${n}`;

// Key caps, as the hints print them
export const KEY = { enter: "↵", esc: "Esc", space: "Space", help: "?", point: "L", edit: "E", notBill: "N" } as const;
export const AMOUNT_PLACEHOLDER = "0.00";

// Primary (always with "↵")
export const PRIMARY = {
  cancel: "Cancel pointing",
  done: "All bills reviewed",
  next: "Next bill",
  choose: "Choose which file to use", // a newer file waits: the primary points at the choice (fix round 2, item 1)
  confirm: "Confirm bill",
  type: (k: FieldKey) => `Type the ${NAMES_LOWER[k]}`,
  take: (text: string) => `Use 1${J}${text}`,
  usePage: (text: string) => `Use page value${J}${text}`,
  confirmField: (k: FieldKey, v: string) => `Confirm ${NAMES_LOWER[k]}${J}${v}`,
  check: (k: FieldKey) => `Check ${NAMES_LOWER[k]}`,
  bill: (again: boolean, total: string, differs: boolean) => `Confirm ${again ? "again" : "bill"}${J}${total}${differs ? `${J}not what you paid` : ""}`,
  /** S4: paid more, the reason saved: the primary names what is claimed. */
  claim: (again: boolean, paid: string) => `Confirm ${again ? "again" : "bill"}${J}claim ${paid}`,
};

// S4: paid more than the bill (owner, 14 Dec 2026: the build spec's words). `gap` and `paid` are formatted amounts.
export const PAID = {
  more: (gap: string) => `you paid ${gap} more`, // the evidence, after its state word
  billMore: (gap: string) => `${gap} more than you paid`,
  confirmedMore: (gap: string) => `You paid ${gap} more`, // a confirmed Bill's second line
  confirmedBillMore: (gap: string) => `The bill is ${gap} more than you paid`,
  question: "Why did you pay more?",
  help: (paid: string) => `You claim the ${paid} you paid, with this reason.`,
  ask: "Say why you paid more",
  first: "Say why you paid more first.",
  spokenMore: (gap: string) => `you paid ${gap} more than the bill`, // the total's group name
  spokenBillMore: (gap: string) => `the bill is ${gap} more than you paid`,
};

// Status line
export const toCheck = (n: number) => `${n} to check first`;
export const STATUS = {
  badAmount: "Type an amount like 1,180.00",
  pickDate: "Pick a date",
  notAmount: "That isn’t an amount",
  notDate: "That isn’t a date",
  notGstin: "That isn’t a GSTIN",
  nothing: "Nothing there",
  marked: "Marked on the page. The value is unchanged.",
  disagree: "The page says something else here. The value is unchanged.",
  reopened: "Edited after confirming · confirm again",
  confirmUndone: "Confirm undone",
  nothingToUndo: "Nothing to undo",
  // Q6
  failed: "Couldn’t save that. Try again.",
  stale: "This bill changed somewhere else. Check it again.",
  locked: "This bill is on a claim you’ve sent. Nothing for you to do.",
  loadFailed: "Couldn’t load your bills.",
  tryAgain: "Try again",
};
/** Why a value for this field was refused, typed or taken from the page. */
export const NOT_VALID: Record<FieldKey, string> = { total: STATUS.notAmount, date: STATUS.notDate, gstin: STATUS.notGstin, vendor: STATUS.nothing, billNo: STATUS.nothing };
/** A step on this field the bill no longer allows (a choice, a mark, a confirm): new, 10 Dec. */
export const cantDo = (k: FieldKey) => `Can’t do that to the ${NAMES_LOWER[k]}`;
export const setFromPage = (k: FieldKey, v: string, again: boolean) => `${NAMES[k]} set from the page: ${v}${again ? `${J}confirm again` : ""}`;
export const skipped = (ref: string) => `Skipped ${ref} for later`;
export const UNDO_CONFIRM = "Undo confirm";

/** An undo step's name, from its audit log entry: "date edit, B-432". */
export function stepName(e: UndoEntry): string {
  const f = e.field ? NAMES_LOWER[e.field] : "";
  const what = {
    "field-confirm": `${f} confirm`,
    "bill-confirm": "bill confirm",
    reopen: "back to review",
    edit: `${f} edit`,
    absent: `${f} not on the bill`,
    mark: `${f} mark`,
    "from-page": `${f} from the page`,
    reason: "reason edit",
  }[e.kind];
  return `${what}, ${e.ref}`;
}
export const undone = (name: string) => `Undone: ${name}`;
export const undoneN = (n: number) => `Undone: ${n} changes`;

// Bar
export const BAR = {
  review: (ref: string) => `Review bill ${ref}`,
  count: (i: number, n: number) => `Bills ${i} of ${n}`, // question A: plain text, no back link
  marks: "Bills",
  home: "Dues, Home", // the wordmark is the way Home (P2, round 2)
  keys: "Keyboard shortcuts",
};
export const billWord = { confirmed: "confirmed", review: "to review", stops: "has things to check" } as const;
export const markLabel = (ref: string, word: string, over?: string) => [ref, word, over].filter(Boolean).join(", ");
export const TITLE = (ref: string) => `Review bill ${ref}${J}Dues`;
export const TITLE_END = `All bills reviewed${J}Dues`;
export const segTitle = (ref: string, total: string | null, word: string) => `${ref}, ${total ?? "nothing read"}, ${word}`;

// Bills in one file, pages
export const INVOICES = "Bills in this file";
export const pageWord = (n: number) => `p.${n}`;
export const pageRange = (a: number, b: number) => (a === b ? `p.${a}` : `p.${a}–${b}`);
export const invoiceChip = (i: number, n: number, pages: string) => `Bill ${i} of ${n}${J}${pages}`;
export const TALLY_MISSING = "one total missing";
export const TALLY = { plus: " + ", equals: (sum: string) => ` = ${sum} ` };

export const payLine = (amount: string, date: string, method: string) => [`Paid ${amount}`, date, method].filter(Boolean).join(J);

// Pointing captions
export const caption = {
  opposite: (k: FieldKey, coarse: boolean) => `${coarse ? "Tap" : "Click"} the opposite corner of the ${NAMES_LOWER[k]}`,
  noText: (k: FieldKey, coarse: boolean) => `Dues can’t read text here. Drag around the ${NAMES_LOWER[k]}, or ${coarse ? "tap" : "click"} two corners, to mark it`,
  text: (k: FieldKey, coarse: boolean) => `${coarse ? "Tap" : "Click"} the ${NAMES_LOWER[k]} on the bill, or ${coarse ? "tap" : "click"} two corners around it`,
  keys: `${J}arrows to move, Enter to take`,
  esc: `${J}Esc to cancel`,
};
export const POINTING_ENDED = "Pointing ended";
export const NO_TEXT_CHIP = "Dues can’t read text here."; // Q10

// Rows, candidates
export const ACT = { point: "Point to it", edit: "Edit", editTotal: "Edit total", notBill: "Not on the bill", keep: (v: string) => `Keep ${v}` };
export const pageSays = (page: string, reader: string) => ({ a: "Page says ", page, b: `${J}Dues read `, reader });
export const USE_PAGE = "Use the page value";
export const KEEP_READER = "Keep what Dues read";

// Slots
export const FILE_NOT_SHOWN = "Dues couldn’t show the bill’s file"; // brief 23 Dec: plain words for a file it can’t fetch
export const OPEN_PAPERLESS = "Open in Paperless";

// Toast
/** With `claim` when what is claimed is not the figure on screen (S4: paid more): said again in the result. */
export const confirmedToast = (ref: string, claim?: string) => `Confirmed ${ref}${claim ? `${J}claim ${claim}` : ""}`;
export const UNDO = "Undo";

// The Bill limit (12 Dec; owner's words). Every form takes the limit formatted: no figure is typed here.
export const LIMIT_WORDS = {
  tag: (limit: string) => `Over ${limit}`,
  why: "Finance usually turns down a single bill this large. You can still claim it.",
  spoken: (limit: string) => `over ${limit}`, // the last part of a name or the arrival
  // the Bill on screen says "Total …"; another Bill is named
  crossed: (over: boolean, limit: string, ref?: string) => `${ref ? `${ref}'s total` : "Total"} is ${over ? "now" : "no longer"} over ${limit}`,
  // several Bills at once (undo-last): [now over, no longer over], each in batch order
  crossedN: ([up, down]: [string[], string[]], limit: string) =>
    [
      [up, "now"],
      [down, "no longer"],
    ]
      .filter(([refs]) => refs.length)
      .map(([refs, w]) => `${refs.length} ${refs.length === 1 ? "bill is" : "bills are"} ${w} over ${limit}: ${(refs as string[]).join(", ")}`)
      .join(". "),
};

// Spoken only
export const arrival = (ref: string, n: number, confirmed: boolean, reading = false, over?: string) =>
  `Bill ${ref}, ${reading ? READING_SPOKEN : n ? `${n} to check` : confirmed ? "confirmed" : "ready to confirm"}${over ? `, ${over}` : ""}`;

// End of the batch
export const END = {
  heading: "All bills reviewed.",
  over: (n: number, limit: string, list: string) => `${n} ${n === 1 ? "is" : "are"} over ${limit}: ${list}`,
  differs: (n: number, list: string) => `${n} ${n === 1 ? "isn’t" : "aren’t"} what you paid: ${list}`,
  claim: "Prepare claim", // Home's own button: one phrase app-wide (27 Dec)
  ready: (n: number) => `${n} ${n === 1 ? "bill is" : "bills are"} ready to claim`,
  nothing: "Nothing for you to do.", // new, slice A only
};
export const UNDO_LAST = "Undo the last change";

// The undo history (Q15 opt 1; new words)
export const UNDO_HISTORY = {
  title: "Undo",
  close: "Close",
  group: "Undo back to",
  opened: "When you opened this page",
  undoN: (n: number) => `Undo ${n} ${n === 1 ? "change" : "changes"}`,
  again: " again goes one further back",
  now: ", now ",
  after: ", after ",
};

// Keys dialog
export const KEYS_TITLE = "Keys";
export const KEY_ROWS: readonly (readonly [string, string])[] = [
  ["Enter", "Do the next obvious thing"],
  ["⌘/Ctrl Enter", "Confirm bill from anywhere, if clean"],
  ["↑ ↓  Tab", "Move between fields"],
  ["1 2 3", "Use a numbered value"],
  ["E  F2", "Edit the focused value"],
  ["L", "Point to it on the page"],
  ["N", "Not on the bill"],
  ["Z", "Whole page / zoom to the field"],
  ["J  K", "Next / previous bill"],
  ["PgDn  PgUp", "Next / previous page"],
  ["S", "Skip for later"],
  ["⌘/Ctrl Z", "Undo the last change"],
  ["?", "This list"],
  ["Esc", "Cancel edit, stop pointing, zoom out"],
];
export const cmdZ = (mac: boolean) => (mac ? "⌘Z" : "Ctrl Z");
export const cmdZSpoken = (mac: boolean) => (mac ? "Command Z" : "Control Z");
export const SINGLE_KEYS = "Single-key shortcuts";

// Phone
export const PHONE = { view: "View whole bill", layer: "Whole bill", point: (k: FieldKey) => `Point to the ${NAMES_LOWER[k]}`, next: (ref: string) => `Next${J}${ref}` };

// Names for assistive tech
export const ARIA = {
  rail: "Fields",
  editTotal: (v: string) => `Edit total, ${v}`,
  totalNothing: "Total, nothing read",
  total: "Total",
  totalEditor: "Total in rupees",
  dateEditor: "Bill date",
  asPrinted: (k: FieldKey) => `${NAMES[k]} as printed on the page`,
  candidateCrop: (k: FieldKey, n: number[]) => `${NAMES[k]}, ${ARIA.candidates(n)}, as printed`,
  /** The visible tag stays in the name (WCAG 2.5.3); "1/2" alone is read "one slash two", so the numbers follow in words. */
  candidates: (n: number[]) => (n.length > 1 ? `${n.join("/")}, candidates ${n.slice(0, -1).join(", ")} and ${n.at(-1)}` : `candidate ${n[0]}`),
  onPage: (n: number) => `, p.${n}`,
  pageAlt: (ref: string, n: number) => `Bill ${ref}, p.${n}`,
  chooseCandidates: "choose between candidates",
  nothingRead: "nothing read",
  /** A total's Payment and the gap: "not what you paid ₹1,180.00 · ₹30.00 less". */
  payDiff: (payment: string, gap: string) => `not what you paid ${payment}${J}${gap}`,
  tag: { total: "Total", tick: "✓", you: "you" },
};

/** R3-8: what the one status line says now. A new status, else a new toast, then the arrival if it is new;
 *  an arrival already said is never tacked onto a later message. */
export type Heard = { s?: number; t?: number; a?: string; limitCrossedN?: number };
export function spoken(seen: Heard, now: Heard & { status: string; toast?: string; limitCrossed?: string }): string {
  const st = !!now.status && now.s !== seen.s, toast = !!now.toast && now.t !== seen.t, arrived = !!now.a && now.a !== seen.a;
  const crossed = !!now.limitCrossed && now.limitCrossedN !== seen.limitCrossedN; // the Bill limit crossed by an answer: said last, spoken only
  return [st && now.status, !st && toast && now.toast, arrived && now.a, crossed && now.limitCrossed]
    .filter((x): x is string => !!x)
    .map((x) => x.replace(/\.$/, ""))
    .join(". ");
}
