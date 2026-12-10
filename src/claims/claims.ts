// Claims: the pure parts (design §6 Claim package hides them). Money only through src/money.
import type { FundTemplates, Mail } from "@/src/books/funds";
import { amountInWords, claimTotal, formatRupees, type Money } from "@/src/money/money";

export type Filled<T> = { readonly ok: true } & T;
/** A template naming a variable Dues does not fill is refused, never sent with the braces left in. */
export type Unknown = { readonly ok: false; readonly unknown: readonly string[] };

/** A variable in any template: {name}, letters, digits, _ and -. Text in braces that is not one is left alone. */
const VARIABLE = /\{([\w-]+)\}/g;

/** Fills every {name} from `values`; a {name} with no value refuses the whole fill, naming each once in order. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): Filled<{ text: string }> | Unknown {
  const unknown = new Set<string>();
  const text = template.replace(VARIABLE, (raw, name: string) => (Object.hasOwn(values, name) ? values[name] : (unknown.add(name), raw)));
  return unknown.size ? { ok: false, unknown: [...unknown] } : { ok: true, text };
}

/** What the mail variables are made from. */
export type MailClaim = { readonly claimant: string; readonly claimName: string; readonly lines: readonly Money[] };

/**
 * The Fund's mail filled for one Claim: subject and body from the template and nothing else; To and CC as the Fund
 * (or the Claimant's version of it) has them. Refused, naming each, if subject or body holds a variable Dues does not fill.
 */
export function fillMail(mail: Mail, claim: MailClaim): Filled<{ mail: Mail }> | Unknown {
  const total = claimTotal(claim.lines);
  // ponytail: {date_range}, {purpose}, {breakdown} wait for their formats (owner); until then they refuse like unknowns.
  const values = {
    claimant: claim.claimant,
    claim_name: claim.claimName,
    total: formatRupees(total),
    total_in_words: amountInWords(total),
    bill_count: String(claim.lines.length),
  };
  const subject = fillTemplate(mail.subject, values);
  const body = fillTemplate(mail.body, values);
  if (!subject.ok || !body.ok) return { ok: false, unknown: [...new Set([...(subject.ok ? [] : subject.unknown), ...(body.ok ? [] : body.unknown)])] };
  return { ok: true, mail: { ...mail, subject: subject.text, body: body.text } };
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
  /** The same Claimant's other named Claims, of every Fund. */
  readonly others: readonly Named[];
};

/**
 * The name a Claim takes when its package is built: "{year}/" plus the Fund's pattern, {n} being its place among the
 * Claimant's Claims named that month. Kept on a rebuild in the same or an earlier month, renamed in a later month, frozen once submitted.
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
  // ponytail: count + 1, stepping past a name a rename left standing; names are never reused while they stand.
  for (let n = input.others.filter((o) => o.month === month).length + 1; ; n++) {
    const filled = fillTemplate(input.pattern, { Month: monthName, n: String(n) });
    if (!filled.ok) return filled;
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
/** One Purpose's lines on the form and in the breakdown; purpose null: the lines of no Purpose. */
export type FormGroup = { readonly purpose: string | null; readonly lines: readonly FormLine[] };
export type ClaimPackage = {
  readonly ok: true;
  readonly profile: ClaimantProfile;
  readonly groups: readonly FormGroup[];
  readonly total: Money;
  readonly totalInWords: string;
  readonly mail: Mail | null;
};
/** design §6 `template_invalid`: the file-name pattern or the mail names a variable Dues does not fill. */
export type TemplateInvalid = { readonly ok: false; readonly code: "template_invalid"; readonly unknown: readonly string[] };
/** Two names edited at the filing review are the same file name (case ignored); the Claimant fixes one there. */
export type FileNameClash = { readonly ok: false; readonly code: "file_name_clash"; readonly lines: readonly string[] };

/** {kind} in a file name (claims "File names from the Fund's pattern"); a No bill has no file. */
const FILE_KIND = { invoice: "Invoice", informal: "Bill", payment_proof: "Payment", no_bill: null } as const;
const FILE_VARIABLES = ["purpose", "what", "vendor", "person", "n", "kind"];
// ponytail: a Fund with no file-name pattern names files as Makerspace does (owner question: is that the default?).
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

/** A name every file system takes: no separators, Windows/macOS-illegal or control characters, leading dots, trailing dots or spaces, runs of spaces. */
const safeName = (name: string) =>
  name
    .replace(/[/\\:*?"<>|\x00-\x1f\x7f]/g, "")
    .replace(/ {2,}/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");

/**
 * The package's data, built from a Claim, the Claimant's effective templates and profile (design §6 `build`, without the
 * PDF): the profile for the form; the lines grouped by Purpose for the form and the mail breakdown, each with its file
 * name (none for a No bill); the total rounded up and in words; the filled mail (null when the Fund has none). Refused,
 * naming each, when the file-name pattern or the mail names a variable Dues does not fill, or when two edited file names
 * are the same. Stores nothing.
 */
export function build(
  claim: PackageClaim,
  templates: Pick<FundTemplates, "mail" | "fileNamePattern">,
  profile: ClaimantProfile,
): ClaimPackage | TemplateInvalid | FileNameClash {
  const pattern = templates.fileNamePattern ?? DEFAULT_FILE_NAME;
  const unknownFile = [...pattern.matchAll(VARIABLE)].map((m) => m[1]).filter((v) => !FILE_VARIABLES.includes(v));
  const mail = templates.mail && fillMail(templates.mail, { claimant: profile.fullName, claimName: claim.claimName, lines: claim.lines.map((l) => l.amount) });
  const unknown = [...new Set([...unknownFile, ...(mail && !mail.ok ? mail.unknown : [])])];
  if (unknown.length) return { ok: false, code: "template_invalid", unknown };

  // File names are unique in a Claim, case ignored (the Claimant's file system may ignore it). Edited names are kept
  // and reserved first; then generated names used as they are; a generated name meeting another, or an edited one,
  // takes the next free number, in one style: where the pattern puts {n}, else after the name. A name made empty
  // becomes the kind word.
  const key = (name: string) => name.toLowerCase();
  const kindOf = (l: ClaimLine) => FILE_KIND[l.kind] ?? "Bill";
  const numberedPattern = pattern.includes("{n}") ? pattern : `${pattern} {n}`;
  const valuesOf = (l: ClaimLine, n: string) => ({ purpose: l.purpose ?? "", what: l.what, vendor: l.vendor ?? "", person: l.person ?? "", n, kind: FILE_KIND[l.kind] ?? "" });
  const edited = claim.lines.map((l) => (FILE_KIND[l.kind] !== null && l.fileName !== null ? safeName(l.fileName) : ""));
  // An edited name made empty is the kind word, not the pattern: the Claimant chose not to have the pattern's name.
  const generated = claim.lines.map((l) => (l.fileName === null ? safeName(fillName(pattern, valuesOf(l, ""))) : ""));
  const plain = claim.lines.map((l, i) => (FILE_KIND[l.kind] === null || edited[i] ? null : generated[i] || kindOf(l)));
  const editedBy = new Map<string, string[]>();
  edited.forEach((name, i) => {
    if (!name) return;
    const ids = editedBy.get(key(name));
    if (ids) ids.push(claim.lines[i].billId);
    else editedBy.set(key(name), [claim.lines[i].billId]);
  });
  const clashing = [...editedBy.values()].filter((ids) => ids.length > 1).flat();
  if (clashing.length) return { ok: false, code: "file_name_clash", lines: clashing };
  const uses = new Map<string, number>();
  for (const name of plain) if (name !== null) uses.set(key(name), (uses.get(key(name)) ?? 0) + 1);
  const needsNumber = (name: string) => uses.get(key(name))! > 1 || editedBy.has(key(name));
  const taken = new Set([...editedBy.keys(), ...plain.filter((n): n is string => n !== null && !needsNumber(n)).map(key)]);
  const next = new Map<string, number>();
  const files = claim.lines.map((l, i) => {
    const name = plain[i];
    if (name === null) return FILE_KIND[l.kind] === null ? null : edited[i];
    if (!needsNumber(name)) return name;
    // ponytail: steps one number at a time past taken names; O(lines²) at worst, fine for a Claim's few dozen Bills.
    for (let n = next.get(key(name)) ?? 1; ; n++) {
      const numbered = !generated[i] ? `${kindOf(l)} ${n}` : safeName(fillName(numberedPattern, valuesOf(l, String(n))));
      if (taken.has(key(numbered))) continue;
      taken.add(key(numbered));
      next.set(key(name), n + 1);
      return numbered;
    }
  });

  // Grouped by Purpose in the order first met, the lines of no Purpose together (owner question: where that group goes).
  const groups = new Map<string | null, { purpose: string | null; lines: FormLine[] }>();
  claim.lines.forEach((l, i) => {
    let group = groups.get(l.purpose);
    if (!group) {
      group = { purpose: l.purpose, lines: [] };
      groups.set(l.purpose, group);
    }
    group.lines.push({ billId: l.billId, date: l.billDate, billNo: l.billNo, what: l.what, amount: l.amount, remark: l.remark, noBill: l.kind === "no_bill", file: files[i] });
  });
  const total = claimTotal(claim.lines.map((l) => l.amount));
  return { ok: true, profile, groups: [...groups.values()], total, totalInWords: amountInWords(total), mail: mail && mail.ok ? mail.mail : null };
}
