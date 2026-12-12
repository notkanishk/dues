import { parseRupees } from "../money/money";

// Printed values converted (design §3), shared by the Locator, the validators and the fold. Pure; never a guess.

/** How a word's text is folded before it is compared. */
export type Fold = (text: string) => string;
/** No look-alike folding. */
export const upper: Fold = (text) => text.toUpperCase();

/** Handwritten `4331-00` is ₹4,331.00. */
export const dashPaise = (text: string) => text.replace(/-(\d{2})$/, ".$1");

/**
 * A word's amount text without its currency marks (`₹`, `Rs.`, `INR`, `/-`), folded; null if it cannot be part of an
 * amount. A printed negative amount is a deduction or a credit, never the total: null.
 */
export function amountText(text: string, f: Fold = upper) {
  const t = text.trim();
  if (t.startsWith("-")) return null;
  const bare = f(t.replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/(\/-|[-:.]|inr)$/i, ""));
  return /^[\d,.-]*$/.test(bare) ? bare : null;
}

/**
 * Printed rupees as Money: `₹2,270.00`, `Rs. 500/-`, handwritten `2270-00`. No look-alike folding by default: folding
 * is for finding a value on the page, never for converting one.
 */
export const printedRupees = (text: string, f: Fold = upper) => parseRupees(dashPaise(amountText(text.replace(/\s/g, ""), f) ?? ""));

/** A yyyy-mm-dd that is a real day. */
export const validDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

const MONTHS = "january february march april may june july august september october november december".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number) => {
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return y >= 1000 && validDate(iso) ? iso : null;
};
const month = (word: string) => {
  const w = word.toLowerCase();
  return w.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(w) || (w === "sept" && m === "september")) + 1 : 0;
};

/**
 * A printed date's real readings, Indian day-first first. Month in words, a four-digit year first, or a day over 12
 * gives one; `03/04/2026` gives both, and the fold chooses neither; `12/25/2026` (a month-first receipt) gives only its
 * month-first reading, marked so. A time after the date is ignored. Never fuzzy: anything else is no date.
 * `today` (ISO): a two-digit year is 2000 to today's year, else no date; without it, any 20yy.
 */
export function printedDate(printed: string, today?: string): { iso: string; monthFirst: boolean }[] {
  const thisYear = today ? Number(today.slice(0, 4)) : Infinity;
  const year = (y: string) => (y.length !== 2 ? Number(y) : 2000 + Number(y) <= thisYear ? 2000 + Number(y) : 0);
  const t = printed.trim().replace(/[\s,]+\d{1,2}:\d{2}(:\d{2})?\s*([ap]\.?m\.?)?$/i, "");
  const dates = (...found: [string | null, boolean][]) =>
    found.flatMap(([iso, monthFirst]) => (iso ? [{ iso, monthFirst }] : [])).filter((d, i, all) => all.findIndex((o) => o.iso === d.iso) === i);
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})\s*([-./])\s*(\d{1,2})\s*\2\s*(\d{1,2})$/.exec(t))) return dates([isoOf(+m[1], +m[3], +m[4]), false]);
  if ((m = /^(\d{1,2})\s*([-./])\s*(\d{1,2})\s*\2\s*(\d{2}|\d{4})$/.exec(t))) {
    const y = year(m[4]);
    return dates([isoOf(y, +m[3], +m[1]), false], [isoOf(y, +m[1], +m[3]), true]);
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-./,]*([a-z]+)\.?[\s\-./,']*(\d{2}|\d{4})$/i.exec(t))) return dates([month(m[2]) ? isoOf(year(m[3]), month(m[2]), +m[1]) : null, false]);
  if ((m = /^([a-z]+)\.?[\s\-./]*(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{2}|\d{4})$/i.exec(t))) return dates([month(m[1]) ? isoOf(year(m[3]), month(m[1]), +m[2]) : null, false]);
  return [];
}
