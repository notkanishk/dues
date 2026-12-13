// Money is integer paise plus a currency code (platform-foundations; FUNCTIONAL §10).
// ponytail: `number`, not `bigint`: safe integers reach ₹90 lakh crore, far past any Dues amount, and keep JSON and pg simple.
export type Money = { readonly paise: number; readonly currency: "INR" };

export const zero: Money = { paise: 0, currency: "INR" };

/** A stored row's paise and currency as Money; none while the amount is null. The currency is cast, not checked: Dues writes only INR. */
export const money = (paise: number | null, currency: string): Money | null => (paise === null ? null : { paise, currency: currency as "INR" });

// Indian grouping ("1,00,000"), Western ("100,000") or plain digits; mixed or short groups ("1,50") are not amounts.
const RUPEES = /^₹?\s*(\d{1,2}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/;

/** Reads typed or printed rupees ("2,500.50", "₹1,23,456.7") as paise, by string digits only. Null if it is not an amount. */
export function parseRupees(text: string): Money | null {
  const m = RUPEES.exec(text.trim());
  if (!m) return null;
  const paise = Number(m[1].replaceAll(",", "") + (m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(paise) ? { paise, currency: "INR" } : null;
}

/** The marks an amount may carry around its figures, only before or after them: "Rs.", "INR", "₹" either side, a closing "/-"
 *  (comp 471). A mark inside the figures ("1rs80") stays, so the amount is refused, not misread. */
export const stripCurrency = (t: string) => t.replace(/^\s*(?:rs\.?|inr|₹)\s*/i, "").replace(/\s*(?:rs\.?|inr|₹)?\s*(?:\/-)?\s*$/i, "");
/** A typed or printed amount: its marks stripped, then parseRupees. */
export const parseAmount = (t: string) => parseRupees(stripCurrency(t).trim());

/** Exact sum; throws if the total leaves the safe-integer range (it never should). */
export function sum(amounts: readonly Money[]): Money {
  const paise = amounts.reduce((total, m) => total + m.paise, 0);
  if (!Number.isSafeInteger(paise)) throw new RangeError("Money sum out of range");
  return { paise, currency: "INR" };
}

/** Exact difference a − b; may go below zero (a signed Open amount). */
export const minus = (a: Money, b: Money): Money => sum([a, { paise: -b.paise, currency: b.currency }]);

const indian = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** Whole rupees and the paise remainder, both integers (no division that can leave a fraction). Throws on paise that are not a safe integer. */
function split(paise: number): { sign: string; rupees: number; rest: string } {
  if (!Number.isSafeInteger(paise)) throw new RangeError("Money paise must be a safe integer");
  const abs = Math.abs(paise);
  const rest = abs % 100;
  return { sign: paise < 0 ? "-" : "", rupees: (abs - rest) / 100, rest: String(rest).padStart(2, "0") };
}

/** "₹1,23,456.70": ₹, Indian grouping, always two decimals, paise exactly as stored. */
export function formatRupees(m: Money): string {
  const { sign, rupees, rest } = split(m.paise);
  return `${sign}₹${indian.format(rupees)}.${rest}`;
}

/** paperless's monetary custom field (the Amount field): "INR2500.00", currency code then plain rupees, paise exactly as stored. */
export function monetary(m: Money): string {
  const { sign, rupees, rest } = split(m.paise);
  return `${m.currency}${sign}${rupees}.${rest}`;
}

/** A Claim line's amount as the form prints it: "1180.25/-", no ₹ and no grouping, paise exactly as stored. */
export function formAmount(m: Money): string {
  const { sign, rupees, rest } = split(m.paise);
  return `${sign}${rupees}.${rest}/-`;
}

/** The form's Claim total as the filed forms print it: "69,524.00/-", Indian grouping, no ₹. */
export const formTotal = (m: Money): string => `${formatRupees(m).replace("₹", "")}/-`;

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
 * A Claim total in words for the form and {total_in_words}, as the university's filed forms write it:
 * "Two Thousand Three Hundred Sixty-One Rupees Only", no full stop (the template adds punctuation).
 * Only a Claim total is put in words, and it is always whole rupees (claimTotal), so paise are refused, not dropped.
 */
export function amountInWords(total: Money): string {
  const { sign, rupees, rest } = split(total.paise);
  if (sign || rest !== "00") throw new RangeError("Only a whole-rupee Claim total is put in words");
  return `${rupees === 0 ? "Zero" : rupeeWords(rupees).join(" ")} Rupees Only`;
}

/** A Claim's total: Σ Claim lines rounded up to whole rupees. The only rounded figure in Dues. */
export function claimTotal(lines: readonly Money[]): Money {
  const { paise } = sum(lines);
  if (paise < 0) throw new RangeError("Claim total below zero");
  const rest = paise % 100;
  const total = rest > 0 ? paise - rest + 100 : paise;
  if (!Number.isSafeInteger(total)) throw new RangeError("Claim total out of range");
  return { paise: total, currency: "INR" };
}
