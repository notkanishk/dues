// Claims: the pure parts (design §6 Claim package hides them). Money only through src/money.
import type { FundTemplates, Mail } from "@/src/books/funds";
import { amountInWords, claimTotal, formatRupees, type Money } from "@/src/money/money";

export type Filled<T> = { readonly ok: true } & T;
/** A template naming a variable Dues does not fill is refused, never sent with the braces left in. */
export type Unknown = { readonly ok: false; readonly unknown: readonly string[] };

/** A variable in any template: {name}, letters, digits, _ and -. Text in braces that is not one is left alone. */
const VARIABLE = /\{([\w-]+)\}/g;

/** A variable with the spaces either side of it, so an empty value can take one with it. */
const SPACED_VARIABLE = /( ?)\{([\w-]+)\}( ?)/g;

/**
 * Fills every {name} from `values`; a {name} with no value refuses the whole fill, naming each once in order. A value that
 * is "" takes one space with it ("Claim {date_range} for" reads "Claim for", never with a double space). The refusal
 * carries the text filled around each unknown, left as typed, for a preview to show and mark (SPEC fund preview §2).
 */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): Filled<{ text: string }> | (Unknown & { text: string }) {
  const unknown = new Set<string>();
  const text = template.replace(SPACED_VARIABLE, (raw, before: string, name: string, after: string) => {
    if (!Object.hasOwn(values, name)) return unknown.add(name), raw;
    const value = values[name]!;
    return value === "" ? (before && after ? " " : "") : before + value + after;
  });
  return unknown.size ? { ok: false, unknown: [...unknown], text } : { ok: true, text };
}

/** What the mail variables are made from: the Claim's lines as the package has them. */
export type MailClaim = {
  readonly claimant: string;
  readonly claimName: string;
  readonly lines: readonly Pick<ClaimLine, "amount" | "what" | "kind" | "purpose" | "billDate" | "paidOn">[];
};

/**
 * Map.groupBy for this file: its rules run in the browser too (the claim page's names, the fund sheet's mail), and Next's
 * default targets (Chrome 111, Safari 16.4, Firefox 111) lack Map.groupBy (Chrome 117, Safari 17.4, Firefox 119).
 */
const groupBy = <T, K>(items: readonly T[], key: (item: T) => K) => {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
};

/** Lines of no Purpose together and first; then each Purpose in the order first met (the form's and the breakdown's order). */
const byPurpose = <T extends { readonly purpose: string | null }>(items: readonly T[]) =>
  [...groupBy(items, (i) => i.purpose)].sort((a, b) => Number(b[0] === null) - Number(a[0] === null)); // stable

const DATE_PART = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" } as const;
/**
 * {date_range} (owner K2): the earliest to the latest Bill date, "3–28 Nov 2026", "28 Oct – 3 Nov 2026",
 * "28 Dec 2026 – 3 Jan 2027", or one date alone; lines with no date are left out, none at all is "".
 * When no line has a Bill date (every line a No bill), the lines' Payment dates instead.
 */
function dateRange(dates: readonly string[]): string {
  if (!dates.length) return "";
  const sorted = [...dates].sort(); // "YYYY-MM-DD" sorts as text
  const [from, to] = [sorted[0], sorted.at(-1)!].map((d) => new Date(`${d}T00:00:00Z`));
  const parts = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat("en", DATE_PART).formatToParts(d).map((p) => [p.type, p.value]));
  const [a, b] = [parts(from), parts(to)];
  if (from.getTime() === to.getTime()) return `${b.day} ${b.month} ${b.year}`;
  if (a.year !== b.year) return `${a.day} ${a.month} ${a.year} – ${b.day} ${b.month} ${b.year}`;
  if (a.month !== b.month) return `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
  return `${a.day}–${b.day} ${b.month} ${b.year}`;
}

/**
 * {breakdown} (owner H9, as the filed mails): one line per run (a blank line between) of form rows sharing a Purpose, numbered by the form's S.No,
 * no amounts: "Bills 3–4 – Servo, Wheels – for Robotics club." Lines of no Purpose are each their own line ("Bill 1 – Solder.");
 * a No bill keeps "(no bill)". Form order is byPurpose's, so each named Purpose is one run.
 */
function breakdown(lines: MailClaim["lines"]): string {
  let sno = 0;
  return byPurpose(lines)
    .flatMap(([purpose, same]) => (purpose === null ? same.map((l) => [l]) : [same]).map((run) => [purpose, run] as const))
    .map(([purpose, run]) => {
      const [from, to] = [sno + 1, (sno += run.length)];
      const what = run.map((l) => `${l.what}${l.kind === "no_bill" ? " (no bill)" : ""}`).join(", ");
      return `${from === to ? `Bill ${from}` : `Bills ${from}–${to}`} – ${what}${purpose === null ? "" : ` – for ${purpose}`}`.replace(/\.$/, "") + ".";
    })
    .join("\n\n");
}

/**
 * The Fund's mail filled for one Claim: subject and body from the template and nothing else; To and CC as the Fund
 * (or the Claimant's version of it) has them. Not ok, naming each, if subject or body holds a variable Dues does not fill; its mail then keeps each as typed.
 */
export function fillMail(mail: Mail, claim: MailClaim): Filled<{ mail: Mail }> | (Unknown & { mail: Mail }) {
  const total = claimTotal(claim.lines.map((l) => l.amount));
  const values = {
    claimant: claim.claimant,
    claim_name: claim.claimName,
    total: formatRupees(total),
    total_in_words: amountInWords(total),
    bill_count: String(claim.lines.length),
    date_range: dateRange(claim.lines.some((l) => l.billDate) ? claim.lines.flatMap((l) => l.billDate ?? []) : claim.lines.flatMap((l) => l.paidOn ?? [])),
    purpose: byPurpose(claim.lines).flatMap(([p]) => (p === null ? [] : [p])).join(", "),
    breakdown: breakdown(claim.lines),
  };
  const subject = fillTemplate(mail.subject, values);
  const body = fillTemplate(mail.body, values);
  const filled = { ...mail, subject: subject.text, body: body.text };
  if (!subject.ok || !body.ok) return { ok: false, unknown: [...new Set([...(subject.ok ? [] : subject.unknown), ...(body.ok ? [] : body.unknown)])], mail: filled };
  return { ok: true, mail: filled };
}

/** A named Claim's name and the month it was named in ("2026-11"), in the Claimant's zone. */
export type Named = { readonly name: string; readonly month: string };

export type NameInput = {
  /** The Fund's claim-name pattern, e.g. "{Month}{n}"; variables {Month} (month name) and {n} (sequence). */
  readonly pattern: string;
  /** The Claimant's IANA time zone. */
  readonly zone: string;
  /** When the package is built. */
  readonly builtAt: Date;
  /** Marked submitted at least once (submitted, reimbursed, or recalled since): the name is frozen. */
  readonly submittedOnce: boolean;
  /** This Claim's name from an earlier build, if any. */
  readonly previous: Named | null;
  /** Every name ever given to the same Claimant's Claims, of every Fund, whether or not that Claim still exists (claim_names). */
  readonly others: readonly Named[];
};

/**
 * The name a Claim takes when its package is built: "{year}/" plus the Fund's pattern, {n} being its place among the
 * Claimant's names given that month, of Claims kept or deleted since (never reused). Kept on a rebuild in the same or an
 * earlier month, renamed in a later month, frozen once submitted.
 */
export function claimName(input: NameInput): Filled<Named> | Unknown | { readonly ok: false; readonly clash: string } {
  const { previous } = input;
  if (input.submittedOnce) {
    if (!previous) throw new Error("A submitted Claim always has a name");
    return { ok: true, ...previous };
  }
  const at = Object.fromEntries(
    new Intl.DateTimeFormat("en", { timeZone: input.zone, year: "numeric", month: "2-digit" }).formatToParts(input.builtAt).map((p) => [p.type, p.value]),
  );
  const month = `${at.year}-${at.month}`;
  // "YYYY-MM" compares in order as text; only a later month renames (a zone change can make it earlier).
  if (previous && previous.month >= month) return { ok: true, ...previous };
  const monthName = new Intl.DateTimeFormat("en", { timeZone: input.zone, month: "long" }).format(input.builtAt);
  const taken = new Set(input.others.map((o) => o.name));
  // ponytail: count + 1 of every name given this month, stepping past one taken in a month a rename moved; never reused.
  for (let n = input.others.filter((o) => o.month === month).length + 1; ; n++) {
    const filled = fillTemplate(input.pattern, { Month: monthName, n: String(n) });
    if (!filled.ok) return { ok: false, unknown: filled.unknown };
    const name = `${at.year}/${filled.text}`;
    if (!taken.has(name)) return { ok: true, name, month };
    if (!input.pattern.includes("{n}")) return { ok: false, clash: name };
  }
}

/** How a Claim is shown: its name, or "Draft" while its package was never built. */
export const claimLabel = (name: string | null): string => name ?? "Draft";

/** One Claim line as the package is built from it: one Bill at its claimable amount (claims "Claim eligibility of Bills"). */
export type ClaimLine = {
  readonly billId: string;
  readonly kind: "invoice" | "informal" | "payment_proof" | "no_bill";
  /** The Bill's description, defaulting to the Expense's "what for": the form line's text and {what}. */
  readonly what: string;
  readonly amount: Money;
  /** What the form's remarks column prints, e.g. "No bill (cash)" or "₹200.00 refunded". */
  readonly remark: string | null;
  readonly billNo: string | null;
  readonly billDate: string | null;
  /** The Expense's Payment date: {date_range} uses it only when no line has a Bill date. */
  readonly paidOn: string | null;
  /** The Purpose's name; null: no Purpose. */
  readonly purpose: string | null;
  /** For file names only, never the form (invoice data only). */
  readonly vendor: string | null;
  readonly person: string | null;
  /** A name the Claimant edited at the filing review, kept as typed (made safe). */
  readonly fileName: string | null;
};
/** One line of the form and the mail breakdown: invoice data only (no payee, Orderer, Payment method or Payback). */
export type FormLine = {
  readonly billId: string;
  readonly date: string | null;
  readonly billNo: string | null;
  readonly what: string;
  readonly amount: Money;
  readonly remark: string | null;
  /** A No bill: the breakdown marks it "no bill"; it has no file. */
  readonly noBill: boolean;
  /** The file's name in the package; null for a No bill. */
  readonly file: string | null;
};
export type PackageClaim = { readonly claimName: string; readonly lines: readonly ClaimLine[] };
/** What the form prints of the Claimant (claims "Profile data used"); the caller supplies it. */
export type ClaimantProfile = { readonly fullName: string; readonly employeeCode: string; readonly designation: string };
/** The profile fields the Claim form prints, and the one rule for a complete profile: none of them blank. */
/** Control characters (C0, C1), line and paragraph separators and bidi controls (each a space); zero-width characters (dropped). */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff]/g;
/** Text that prints on one line (Claim form, mail headers, profile): each control a space, zero-width gone, single spaces, trimmed. */
export const plainLine = (s: string) => s.replace(ZERO_WIDTH, "").replace(CONTROLS, " ").replace(/ {2,}/g, " ").trim();
export const PROFILE_FIELDS = ["fullName", "employeeCode", "designation"] as const satisfies readonly (keyof ClaimantProfile)[];
export const blankProfileFields = (profile: Partial<Record<(typeof PROFILE_FIELDS)[number], string | null>>) => PROFILE_FIELDS.filter((field) => !profile[field]?.trim());
export const profileComplete = (profile: Parameters<typeof blankProfileFields>[0]) => blankProfileFields(profile).length === 0;
/** One Purpose's lines on the form and in the breakdown; purpose null: the lines of no Purpose. */
export type FormGroup = { readonly purpose: string | null; readonly lines: readonly FormLine[] };
export type ClaimPackage = {
  readonly ok: true;
  readonly profile: ClaimantProfile;
  /** The form's file name in the package, without ".pdf" (owner F5). */
  readonly form: string;
  readonly groups: readonly FormGroup[];
  readonly total: Money;
  readonly totalInWords: string;
  /** The mail filled, each unknown variable left as typed (owner Q14). */
  readonly mail: Mail | null;
  /** The mail's unknown variables, for the claim page to mark; none when it has none or there is no mail. */
  readonly unknownInMail: readonly string[];
  /** Edited file names that making them safe changed, for the filing review to show (platform-foundations "Automatic changes are shown"). */
  readonly renamed: readonly Renamed[];
};
/** design §6 `template_invalid`: the Fund's Word form can't be filled (a tag Dues does not fill, or a broken file). */
export type TemplateInvalid = { readonly ok: false; readonly code: "template_invalid"; readonly unknown: readonly string[] };
/** design §6 `file_name_pattern_invalid`: the Fund's file-name pattern names a variable Dues does not fill. */
export type FileNamePatternInvalid = { readonly ok: false; readonly code: "file_name_pattern_invalid"; readonly unknown: readonly string[] };
/** design §6 `missing_profile_field`: a profile field the form prints is blank; the Claimant fills it in. */
export type MissingProfileField = { readonly ok: false; readonly code: "missing_profile_field"; readonly fields: readonly (keyof ClaimantProfile)[] };
/** design §6 `file_name_clash`: two names edited at the filing review are one file name (case and Unicode form ignored); the Claimant fixes one there. */
/** groups (fileNames): each name the clashing lines share; a group of one met the form's name or mail.txt. */
export type FileNameClash = { readonly ok: false; readonly code: "file_name_clash"; readonly lines: readonly string[]; readonly groups?: readonly { readonly name: string; readonly lines: readonly string[] }[] };
/** An edited file name as typed and as used, when making it safe changed it. */
export type Renamed = { readonly billId: string; readonly typed: string; readonly used: string };
/** One line's file in the package: a No bill has none. */
export type FileName = { readonly file: null } | { readonly name: string };

/** {kind} in a file name (claims "File names from the Fund's pattern"); a No bill has no file. */
const FILE_KIND = { invoice: "Invoice", informal: "Bill", payment_proof: "Payment", no_bill: null } as const;
const FILE_VARIABLES = ["purpose", "what", "vendor", "person", "n", "kind"];
// A Fund with no file-name pattern names files as Makerspace does: open owner question, tasks.md 4.8j.
const DEFAULT_FILE_NAME = "{purpose} - {what} {kind}";
const BRACKETS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };

/**
 * A pattern filled, an empty part dropped with its separator: the literal before a kept part joins it to the kept part
 * before it, so "{purpose} - {what} {kind}" without a Purpose is "Solder Invoice". A part in brackets, "({vendor})",
 * keeps its brackets when filled and drops them with it when empty.
 */
function fillName(pattern: string, values: Readonly<Record<string, string>>): string {
  const parts = pattern.split(VARIABLE);
  const filled: string[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const open = parts[i - 1].at(-1) ?? "";
    let value = values[parts[i]] ?? "";
    if (BRACKETS[open] && parts[i + 1].startsWith(BRACKETS[open])) {
      parts[i - 1] = parts[i - 1].slice(0, -1);
      parts[i + 1] = parts[i + 1].slice(1);
      if (value) value = open + value + BRACKETS[open];
    }
    filled[i] = value;
  }
  let out = parts[0];
  let kept = false;
  for (let i = 1; i < parts.length; i += 2) {
    if (!filled[i]) continue;
    out += (kept ? parts[i - 1] : "") + filled[i];
    kept = true;
  }
  return kept && filled[parts.length - 2] ? out + parts[parts.length - 1] : out;
}

const MAX_CHARS = 120;
const MAX_BYTES = 200; // under the 255-byte name limit of ext4 and APFS, with room for a number and an extension
/** Within both caps: 120 characters and 200 UTF-8 bytes (a Devanagari letter is 3 bytes). */
const UTF8 = new TextEncoder(); // not Buffer: the claim page runs these rules too
const fits = (name: string) => Array.from(name).length <= MAX_CHARS && UTF8.encode(name).length <= MAX_BYTES;
/** The longest start of the name that fits, cut between characters (never inside one). */
const cut = (name: string, tail = "") => {
  const chars = Array.from(name);
  while (!fits(chars.join("") + tail)) chars.pop();
  return chars.join("");
};
/** NFC; path separators, Windows/macOS-illegal and C0 control characters become spaces; C1 and bidi controls go; single spaces; no leading dots, no trailing dots or spaces. */
const clean = (name: string) =>
  name
    .normalize("NFC")
    .replace(/[/\\:*?"<>|\x00-\x1f\x7f]/g, " ")
    .replace(/[\x80-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/ {2,}/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
/** A Windows reserved base name (CON, PRN, AUX, NUL, COM1–9, LPT1–9, any case) gets " file". */
const unreserved = (name: string) => name.replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i, "$1 file");
/** A file extension Dues puts on a Bill file itself (mail.ts) is never part of a name: the Claimant may type it, the pattern may end in it. */
const noExtension = (name: string) => clean(name.replace(/(\.(pdf|jpe?g|png|webp|heic|gif))+$/i, ""));
/** A name every file system takes: clean, cut to fit (120 characters, 200 bytes) and re-trimmed, no known extension, not reserved. */
export const safeName = (name: string) => unreserved(noExtension(clean(cut(clean(name)))));
/** The name a Bill's file gets from a name typed or filled: made safe, the kind word (Invoice, Bill, Payment) if that leaves nothing. */
export const madeName = (raw: string, kind: ClaimLine["kind"]) => safeName(raw) || (FILE_KIND[kind] ?? "");
/** Month names as claimName writes them. */
const MONTH_NAMES = Array.from({ length: 12 }, (_, m) => new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(Date.UTC(2026, m, 1)));
const MONTH_CLAIM = new RegExp(`^(.*(?:${MONTH_NAMES.join("|")}))[ -]?(\\d+)$`);
/**
 * The form's file name, without its extension, as the owner's past filings named it (owner F5): a month's Claim
 * "2026/December1" is "December_Reimbursement_Form-1"; any other, an event's ("2026/Monstropolis Expo26", "2026/Duckburg trip"), is
 * "Monstropolis_Expo26_Reimbursement_Form", "Duckburg_trip_Reimbursement_Form". The year before the "/" is dropped, spaces become "_",
 * and the file-name rules apply as to every name in the package.
 */
const formName = (claimName: string) => {
  const own = clean(claimName.slice(claimName.lastIndexOf("/") + 1));
  const month = MONTH_CLAIM.exec(own);
  const tail = `_Reimbursement_Form${month ? `-${month[2]}` : ""}`;
  // The base is cut so the tail that makes it the form's name always stays.
  return safeName(clean(cut((month ? month[1]! : own).replace(/ /g, "_"), tail)) + tail);
};

/**
 * Every line's file name in the package (claims "File names from the Fund's pattern"): none for a No bill; an edited
 * name kept, made safe; otherwise the pattern filled and made safe, the kind word if that leaves nothing. Names are unique
 * in a Claim, case and Unicode form ignored (the Claimant's file system may ignore them): edited names are reserved first,
 * two that clash refuse; a generated name meeting another, or an edited one, takes the next free number, in one style:
 * where the pattern puts {n}, else after the name. A known file extension is dropped from every name (mail.ts adds it by file
 * type), and the form's name and "mail" are reserved for the package's own files: generated, numbered; edited, refused. Also lists every edited name that came out different.
 */
export function fileNames(lines: readonly ClaimLine[], pattern: string, form: string): { readonly ok: true; readonly names: readonly FileName[]; readonly renamed: readonly Renamed[] } | FileNameClash {
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  /** Names the mail package already holds (mail.ts): the form and mail.txt. */
  const RESERVED = new Set([key(form), "mail"]);
  const slots = lines.map((line) => {
    const kind = FILE_KIND[line.kind];
    if (kind === null) return null;
    const values = { purpose: line.purpose ?? "", what: line.what, vendor: line.vendor ?? "", person: line.person ?? "", kind };
    const raw = line.fileName ?? fillName(pattern, { ...values, n: "" });
    const made = safeName(raw);
    // An edited name made empty is the kind word, not the pattern: the Claimant chose not to have the pattern's name.
    return { line, values, name: madeName(raw, line.kind), edited: line.fileName !== null && made !== "", numberInPattern: line.fileName === null && made !== "" && pattern.includes("{n}") };
  });
  const withFile = slots.filter((s) => s !== null);
  const edited = groupBy(
    withFile.filter((s) => s.edited),
    (s) => key(s.name),
  );
  const clashes = withFile.filter((s) => s.edited && (edited.get(key(s.name))!.length > 1 || RESERVED.has(key(s.name))));
  if (clashes.length) {
    const groups = [...groupBy(clashes, (s) => key(s.name)).values()].map((same) => ({ name: same[0]!.name, lines: same.map((s) => s.line.billId) }));
    return { ok: false, code: "file_name_clash", lines: clashes.map((s) => s.line.billId), groups };
  }
  const generated = withFile.filter((s) => !s.edited);
  const shared = new Set([...groupBy(generated, (s) => key(s.name))].filter(([, same]) => same.length > 1).map(([k]) => k));
  const needsNumber = (name: string) => shared.has(key(name)) || edited.has(key(name)) || RESERVED.has(key(name));
  const taken = new Set([...edited.keys(), ...generated.filter((s) => !needsNumber(s.name)).map((s) => key(s.name))]);
  const next = new Map<string, number>();
  const names = slots.map((s): FileName => {
    if (s === null) return { file: null };
    if (s.edited || !needsNumber(s.name)) return { name: s.name };
    // Steps one number at a time past taken names: O(lines²) at worst, fine for a Claim's few dozen Bills.
    for (let n = next.get(key(s.name)) ?? 1; ; n++) {
      // Where the pattern puts {n}, unless that no longer fits; then after the name, which is already cut.
      const inPattern = s.numberInPattern ? clean(fillName(pattern, { ...s.values, n: String(n) })) : "";
      const name = inPattern && fits(inPattern) ? unreserved(noExtension(inPattern)) : `${s.name} ${n}`;
      if (taken.has(key(name))) continue;
      taken.add(key(name));
      next.set(key(s.name), n + 1);
      return { name };
    }
  });
  const renamed = lines.flatMap((l, i) => {
    const file = names[i];
    return l.fileName !== null && "name" in file && file.name !== l.fileName.normalize("NFC") ? [{ billId: l.billId, typed: l.fileName, used: file.name }] : [];
  });
  return { ok: true, names, renamed };
}

/** The Claim's file names (fileNames) under its name and the Fund's pattern (null: the default): the build's, and the claim page's. */
export const claimFileNames = (claimName: string, lines: readonly ClaimLine[], pattern: string | null) => fileNames(lines, pattern ?? DEFAULT_FILE_NAME, formName(claimName));

/**
 * The package's data, built from a Claim, the Claimant's effective templates and profile (design §6 `build`, without the
 * PDF): the profile for the form; the lines grouped by Purpose for the form and the mail breakdown, each with its file
 * name (none for a No bill); the total rounded up and in words; the filled mail (null when the Fund has none); the edited
 * file names that making them safe changed. A mail variable Dues does not fill is left as typed and listed (owner Q14).
 * Refused, naming each, when the file-name pattern names a variable Dues does not fill, when a profile field the form prints is blank, or when two edited file names are the same. Stores nothing.
 */
export function build(
  claim: PackageClaim,
  templates: Pick<FundTemplates, "mail" | "fileNamePattern">,
  profile: ClaimantProfile,
): ClaimPackage | FileNamePatternInvalid | MissingProfileField | FileNameClash {
  const pattern = templates.fileNamePattern ?? DEFAULT_FILE_NAME;
  const unknown = [...new Set([...pattern.matchAll(VARIABLE)].map((m) => m[1]).filter((v) => !FILE_VARIABLES.includes(v)))];
  if (unknown.length) return { ok: false, code: "file_name_pattern_invalid", unknown };
  // An unknown mail variable prints as typed and is marked at filing, never refused (owner Q14).
  const mail = templates.mail && fillMail(templates.mail, { claimant: profile.fullName, claimName: claim.claimName, lines: claim.lines });
  const blank = blankProfileFields(profile);
  if (blank.length) return { ok: false, code: "missing_profile_field", fields: blank };
  const form = formName(claim.claimName);
  const files = claimFileNames(claim.claimName, claim.lines, pattern);
  if (!files.ok) return files;

  // The lines of no Purpose together and first, with no heading; then each Purpose in the order first met (spec claims "File one Claim per Fund", Claim form).
  const formLines = claim.lines.map((l, i) => {
    const file = files.names[i];
    const line: FormLine = { billId: l.billId, date: l.billDate, billNo: l.billNo, what: l.what, amount: l.amount, remark: l.remark, noBill: l.kind === "no_bill", file: "name" in file ? file.name : null };
    return { purpose: l.purpose, line };
  });
  const groups = byPurpose(formLines).map(([purpose, same]) => ({ purpose, lines: same.map((f) => f.line) }));
  const total = claimTotal(claim.lines.map((l) => l.amount));
  return { ok: true, profile, form, groups, total, totalInWords: amountInWords(total), mail: mail ? mail.mail : null, unknownInMail: mail && !mail.ok ? mail.unknown : [], renamed: files.renamed };
}
