// Claims: the pure parts (design §6 Claim package hides them). Money only through src/money.
import type { Mail } from "@/src/books/funds";
import { claimTotal, formatRupees, type Money } from "@/src/money/money";

const ONES = "Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen".split(" ");
const TENS = ",,Twenty,Thirty,Forty,Fifty,Sixty,Seventy,Eighty,Ninety".split(",");

/** 1..999 in words ("Six Hundred Forty-Three"); never "and". */
function hundreds(n: number): string[] {
  const words = n >= 100 ? [ONES[Math.floor(n / 100)], "Hundred"] : [];
  const rest = n % 100;
  if (rest >= 20) words.push(TENS[Math.floor(rest / 10)] + (rest % 10 ? `-${ONES[rest % 10]}` : ""));
  else if (rest > 0) words.push(ONES[rest]);
  return words;
}

/** Whole rupees in the Indian system: crore, lakh, thousand, hundred; above 99 crore the crores read on ("One Hundred Twenty-Three Crore"). */
function rupeeWords(n: number): string[] {
  if (n >= 1_00_00_000) return [...rupeeWords(Math.floor(n / 1_00_00_000)), "Crore", ...rupeeWords(n % 1_00_00_000)];
  const parts: [number, string][] = [
    [Math.floor(n / 1_00_000), "Lakh"],
    [Math.floor(n / 1000) % 100, "Thousand"],
    [n % 1000, ""],
  ];
  return parts.flatMap(([k, unit]) => (k ? [...hundreds(k), ...(unit ? [unit] : [])] : []));
}

/**
 * A Claim total in words for the form and {total_in_words}: "Rupees Two Thousand Three Hundred Sixty-One Only".
 * Only a Claim total is put in words, and it is always whole rupees (claimTotal), so paise are refused, not dropped.
 */
export function amountInWords(total: Money): string {
  if (!Number.isSafeInteger(total.paise) || total.paise < 0 || total.paise % 100 !== 0) throw new RangeError("Only a whole-rupee Claim total is put in words");
  const rupees = total.paise / 100;
  return `Rupees ${rupees === 0 ? "Zero" : rupeeWords(rupees).join(" ")} Only`;
}

export type Filled<T> = { readonly ok: true } & T;
/** A template naming a variable Dues does not fill is refused, never sent with the braces left in. */
export type Unknown = { readonly ok: false; readonly unknown: readonly string[] };

/** Fills every {name} from `values`; a {name} with no value refuses the whole fill, naming each once in order. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): Filled<{ text: string }> | Unknown {
  const unknown = new Set<string>();
  const text = template.replace(/\{(\w+)\}/g, (raw, name: string) => (Object.hasOwn(values, name) ? values[name] : (unknown.add(name), raw)));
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
