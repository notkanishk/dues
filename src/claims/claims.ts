// Claims: the pure parts (design §6 Claim package hides them). Money only through src/money.
import type { FundTemplates, Mail } from "@/src/books/funds";
import { amountInWords, claimTotal, formatRupees, type Money } from "@/src/money/money";

export type Filled<T> = { readonly ok: true } & T;
/** A template naming a variable Dues does not fill is refused, never sent with the braces left in. */
export type Unknown = { readonly ok: false; readonly unknown: readonly string[] };

/** Fills every {name} from `values`; a {name} with no value refuses the whole fill, naming each once in order. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): Filled<{ text: string }> | Unknown {
  const unknown = new Set<string>();
  const text = template.replace(/\{([\w-]+)\}/g, (raw, name: string) => (Object.hasOwn(values, name) ? values[name] : (unknown.add(name), raw)));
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
export type PackageLine = {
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
  /** A name the Claimant edited at the filing review, kept as typed. */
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
export type PackageClaim = { readonly claimant: string; readonly claimName: string; readonly lines: readonly PackageLine[] };

/** {kind} in a file name (claims "File names from the Fund's pattern"); a No bill has no file. */
const FILE_KIND = { invoice: "Invoice", informal: "Bill", payment_proof: "Payment", no_bill: null } as const;
const FILE_VARIABLES = ["purpose", "what", "vendor", "person", "n", "kind"];
// ponytail: a Fund with no file-name pattern names files as Makerspace does (owner question: is that the default?).
const DEFAULT_FILE_NAME = "{purpose} - {what} {kind}";

/**
 * A pattern filled, an empty part dropped with its separator: the literal before a kept part joins it to the kept part
 * before it, so "{purpose} - {what} {kind}" without a Purpose is "Solder Invoice". ponytail: separators only; a part in
 * brackets, "({vendor})", leaves its closing bracket behind when empty.
 */
function fillName(pattern: string, values: Readonly<Record<string, string>>): string {
  const parts = pattern.split(/\{(\w+)\}/);
  let out = parts[0];
  let kept = false;
  for (let i = 1; i < parts.length; i += 2) {
    const value = values[parts[i]];
    if (!value) continue;
    out += (kept ? parts[i - 1] : "") + value;
    kept = true;
  }
  return kept && values[parts[parts.length - 2]] ? out + parts[parts.length - 1] : out;
}

/**
 * The package's data, built from a Claim and the Claimant's effective templates (design §6 `build`, without the PDF):
 * the lines grouped by Purpose for the form and the mail breakdown, each with its file name (none for a No bill); the
 * total rounded up and in words; the filled mail (null when the Fund has none). Refused, naming each, when the file-name
 * pattern or the mail names a variable Dues does not fill. Stores nothing.
 */
export function build(claim: PackageClaim, templates: Pick<FundTemplates, "mail" | "fileNamePattern">) {
  const pattern = templates.fileNamePattern ?? DEFAULT_FILE_NAME;
  const unknownFile = [...new Set([...pattern.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((v) => !FILE_VARIABLES.includes(v)))];
  const mail = templates.mail && fillMail(templates.mail, { claimant: claim.claimant, claimName: claim.claimName, lines: claim.lines.map((l) => l.amount) });
  const unknown = [...new Set([...unknownFile, ...(mail && !mail.ok ? mail.unknown : [])])];
  if (unknown.length) return { ok: false as const, unknown };

  // {n} only on a clash, in one style: where the pattern puts {n}, else after the name.
  const numbered = pattern.includes("{n}") ? pattern : `${pattern} {n}`;
  const valuesOf = (l: PackageLine, n: string) => ({ purpose: l.purpose ?? "", what: l.what, vendor: l.vendor ?? "", person: l.person ?? "", n, kind: FILE_KIND[l.kind] ?? "" });
  const plain = claim.lines.map((l) => (FILE_KIND[l.kind] === null ? null : (l.fileName ?? fillName(pattern, valuesOf(l, "")))));
  // A clash ignores case, as the Claimant's file system may. An edited name is never numbered; one it meets is.
  const key = (name: string) => name.toLowerCase();
  const uses = new Map<string, number>();
  for (const name of plain) if (name !== null) uses.set(key(name), (uses.get(key(name)) ?? 0) + 1);
  const counter = new Map<string, number>();
  const files = claim.lines.map((l, i) => {
    const name = plain[i];
    if (name === null || l.fileName !== null || uses.get(key(name))! < 2) return name;
    const n = (counter.get(key(name)) ?? 0) + 1;
    counter.set(key(name), n);
    return fillName(numbered, valuesOf(l, String(n)));
  });

  // Grouped by Purpose in the order first met, the lines of no Purpose together (owner question: where that group goes).
  const groups = new Map<string | null, { purpose: string | null; lines: FormLine[] }>();
  claim.lines.forEach((l, i) => {
    const group = groups.get(l.purpose) ?? groups.set(l.purpose, { purpose: l.purpose, lines: [] }).get(l.purpose)!;
    group.lines.push({ billId: l.billId, date: l.billDate, billNo: l.billNo, what: l.what, amount: l.amount, remark: l.remark, noBill: l.kind === "no_bill", file: files[i] });
  });
  const total = claimTotal(claim.lines.map((l) => l.amount));
  return { ok: true as const, groups: [...groups.values()], total, totalInWords: amountInWords(total), mail: mail && mail.ok ? mail.mail : null };
}
