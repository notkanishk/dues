import { parseRupees } from "../money/money";
import { amountText, dashPaise, printedRupees, upper, type Fold } from "./printed";
import type { RawExtraction } from "./extractor";
import type { Page, Quad, Source, Word } from "./page-text";

// The Locator (design §3a, ADR 0007): finds a printed value among PageText words and returns its box. Pure.
// Invariants: never a box without a match; a box covers the whole value (the union of every word it spans);
// a match on part of the value is no match; a sliver box is no match; one box per field.

type Invoice = RawExtraction["invoices"][number];
export type Field = "grand_total" | "bill_date" | "bill_number" | "vendor_gstin";
/**
 * exact: the printed value is the read value before look-alikes are folded; false when it matches only folded, or is a
 * few characters away (bill number, GSTIN). labelled: the reader's label words, and only they, sit just before the box
 * (see `labelBefore`); the fold judges whether that label is the field's own.
 */
export type Located =
  | { status: "located"; exact: boolean; labelled: boolean; boxes: [{ page: number; quad: Quad }]; source: Source }
  | { status: "not_located" };

/** Each field's value, as printed in the invoice, located on the pages (page index from 0). */
export function locate(invoice: Invoice, pages: readonly Page[]): Record<Field, Located> {
  return {
    grand_total: find(invoice.grand_total, invoice.grand_total_label, amount, pages),
    bill_date: find(invoice.bill_date, invoice.bill_date_label, date, pages),
    bill_number: find(invoice.bill_number, invoice.bill_number_label, id, pages),
    vendor_gstin: find(invoice.vendor_gstin, null, id, pages),
  };
}

/**
 * Digit look-alikes O/0, l/1, S/5, B/8, Z/2, folded the same way on both sides, only inside a word that already holds
 * a digit (`Sl.` stays letters); then upper case.
 */
const fold = (text: string) =>
  text.split(/(\s+)/).map((w) => (/\d/.test(w) ? w.replaceAll("l", "1").toUpperCase().replace(/[OSBZ]/g, (c) => ({ O: "0", S: "5", B: "8", Z: "2" })[c]!) : w.toUpperCase())).join("");

/**
 * How a kind of value compares. key: a word's comparable text, null if it cannot be part of this kind of value.
 * match: the read value's test over a run of keys, giving the substitutions it took (0 exact), or null for no match;
 * length: the value's letters and digits, for the sliver check.
 */
type Match = { length: number; test(keys: readonly string[]): number | null };
type Kind = { key(text: string, f?: Fold): string | null; match(value: string, f?: Fold): Match | null };

/**
 * Amounts compare as integer paise. A printed number without a decimal point is whole rupees. Words join as one
 * number (`4,331` `.00`), with a decimal point only at the start of the last word (a paise column) and a word ending
 * in a comma joined to the next (`1,` `416.00`). Several bare-digit words are rupees only in valid grouping, joined
 * with commas (`4` `331` is 4,331; `560` `001` is 5,60,001, never 5,600.01); a last word of 2 digits is the paise
 * (handwritten `4` `331` `00`). A printed negative amount is a deduction or a credit, never the total: no key.
 */
const amount: Kind = {
  key: (text, f = fold) => amountText(text, f),
  match(value, f = fold) {
    const read = printedRupees(value, f);
    if (!read) return null;
    const digits = `${Math.floor(read.paise / 100)}${String(read.paise % 100).padStart(2, "0")}`;
    return { length: digits.length, test: (keys) => (paiseOf(keys) === read.paise ? 0 : null) };
  },
};

/** The paise a run of amount keys prints, or null if they are not one amount. */
function paiseOf(keys: readonly string[]): number | null {
  const words: string[] = [];
  for (const k of keys.filter(Boolean)) if (words.at(-1)?.endsWith(",")) words[words.length - 1] += k; else words.push(k);
  if (words.length === 1) return parseRupees(dashPaise(words[0]))?.paise ?? null;
  // a last word of 2 digits is never a rupee group (both groupings end in 3), so it is the paise.
  // ponytail: so `Qty 14 16` is ₹14.16; two adjacent 2-digit cells need a layout model to tell apart.
  const last = words[words.length - 1], paise = /^(\d{2}|\.\d{1,2})$/.test(last);
  const rupees = paise ? words.slice(0, -1) : words;
  if (rupees.some((w) => w.includes(".")) || (rupees.length > 1 && rupees.some((w) => !/^\d+$/.test(w)))) return null;
  return parseRupees(rupees.join(",") + (paise ? `.${last.replace(".", "")}` : ""))?.paise ?? null;
}

/** Dates keep their separators but not their spacing or kind: `12 / 11 / 2026` is `12-11-2026`; never fuzzy. */
const date: Kind = {
  key: (text, f = fold) => f(text).replace(/[\s,]/g, "").replace(/[-./]/g, "/"),
  match(value, f = fold) {
    const read = date.key(value, f)!;
    return { length: read.replace(/[^0-9A-Z]/g, "").length, test: (keys) => (keys.join("") === read ? 0 : null) };
  },
};

/**
 * Bill numbers and GSTINs compare on letters and digits only, as many as the read value: up to 1 substitution at
 * 8+ characters, 2 at 14+. Never a character more or less: that is part of a value, which is no match.
 */
const maxEdits = (length: number) => (length >= 14 ? 2 : length >= 8 ? 1 : 0);
const id: Kind = {
  key: (text, f = fold) => f(text).replace(/[^0-9A-Z]/g, ""),
  match(value, f = fold) {
    const read = id.key(value, f)!;
    return {
      length: read.length,
      test(keys) {
        const text = keys.join("");
        if (text.length !== read.length) return null;
        let subs = 0;
        for (let i = 0; i < text.length; i++) if (text[i] !== read[i]) subs++;
        return subs <= maxEdits(read.length) ? subs : null;
      },
    };
  },
};

// A box narrower than this share of its height per character of the value is a sliver, not the value.
// ponytail: one constant; tune on the gold set (task 3.2k).
const SLIVER = 0.2;
// Words of one value, or a label and its value on one line, sit closer than this many line heights apart.
const GAP = 3;
// A label on the line above sits at most this many line heights above its value.
const ABOVE = 1.5;
// ponytail: a value is never longer than this many words; a cap on the run scan, not a rule.
const MAX_WORDS = 12;

type Candidate = { page: number; line: number; start: number; end: number; quad: Quad; edits: number; exact: boolean; label: number; labelled: boolean };

function find(value: string | null, label: string | null, kind: Kind, pages: readonly Page[]): Located {
  const match = value === null ? null : kind.match(value.replace(/\s/g, " "));
  const plain = value === null ? null : kind.match(value.replace(/\s/g, " "), upper);
  if (!match || match.length === 0) return { status: "not_located" };
  const candidates: Candidate[] = [];
  const wanted = label === null ? null : labelWords(label);

  pages.forEach((page, p) => {
    const words = page.words.flatMap(unglue);
    const lines = linesOf(words);
    lines.forEach((line, l) => {
      const keys = line.map((w) => kind.key(w.text));
      const plainKeys = line.map((w) => kind.key(w.text, upper));
      for (let i = 0; i < line.length; i++) {
        if (!keys[i]) continue; // a run starts and ends on a word that holds part of the value
        for (let j = i; j < line.length && j < i + MAX_WORDS && keys[j] !== null; j++) {
          if (j > i && apart(line[j - 1], line[j])) break;
          if (!keys[j]) continue;
          const edits = match.test(keys.slice(i, j + 1) as string[]);
          if (edits === null) continue;
          const run = line.slice(i, j + 1);
          const quad = union(run);
          const box = bounds(quad), [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
          if (w <= 0 || h <= 0 || w < match.length * h * SLIVER) continue;
          if (words.some((other) => !run.includes(other) && covered(other, box))) continue;
          const unfolded = plainKeys.slice(i, j + 1);
          const exact = edits === 0 && !!plain && !unfolded.includes(null) && plain.test(unfolded as string[]) === 0;
          const before = labelBefore(lines, l, i, j, box);
          candidates.push({ page: p, line: l, start: i, end: j, quad, edits, exact, label: labelFit(wanted, before), labelled: !!wanted?.length && before.join(" ") === wanted.join(" ") });
        }
      }
    });
  });

  // pick: the closest match, unfolded before folded; among equals, the one whose preceding text best fits the printed label; then the first,
  // and of runs from one word the longest (`4` `331` is ₹4,331 too, but `4` `331` `00` is the whole printed value).
  const best = candidates.sort((a, b) =>
    a.edits - b.edits || +b.exact - +a.exact || b.label - a.label || a.page - b.page || a.line - b.line || a.start - b.start || b.end - a.end)[0];
  return best
    ? { status: "located", exact: best.exact, labelled: best.labelled, boxes: [{ page: best.page, quad: best.quad }], source: pages[best.page].source }
    : { status: "not_located" };
}

const bounds = (q: Quad) => {
  const xs = q.map((pt) => pt[0]), ys = q.map((pt) => pt[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};
const rect = (x0: number, y0: number, x1: number, y1: number): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

/**
 * A label glued to its value (`GSTIN:29ABCDE1234F1ZW`, `Date:12/11/2026`) splits at the colon into two words.
 * ponytail: the split is proportional to character count inside one word box; per-character boxes from PageText if
 * the gold set (3.2k) shows glued values boxed short.
 */
function unglue(word: Word): Word[] {
  const m = /^([A-Za-z][A-Za-z .]*:)(\S*\d\S*)$/.exec(word.text);
  if (!m) return [word];
  const b = bounds(word.quad), cut = b.x0 + ((b.x1 - b.x0) * m[1].length) / word.text.length;
  return [{ ...word, text: m[1], quad: rect(b.x0, b.y0, cut, b.y1) }, { ...word, text: m[2], quad: rect(cut, b.y0, b.x1, b.y1) }];
}

/** Two words share a line when they overlap by at least half the shorter one's height. */
function sameLine(a: Word, b: Word) {
  const [p, q] = [bounds(a.quad), bounds(b.quad)];
  return Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) >= Math.min(p.y1 - p.y0, q.y1 - q.y0) / 2;
}

/** Words in lines, top to bottom, each line left to right (content-stream order is not reading order). */
export function linesOf(words: readonly Word[]): Word[][] {
  const lines: Word[][] = [];
  for (const w of [...words].sort((a, b) => bounds(a.quad).y0 - bounds(b.quad).y0)) {
    const line = lines.find((l) => sameLine(l[0], w));
    if (line) line.push(w); else lines.push([w]);
  }
  for (const line of lines) line.sort((a, b) => bounds(a.quad).x0 - bounds(b.quad).x0);
  return lines;
}

/** Too far apart on a line to be one value or a label and its value. */
function apart(left: Word, right: Word) {
  const [a, b] = [bounds(left.quad), bounds(right.quad)];
  return b.x0 - a.x1 >= GAP * Math.max(a.y1 - a.y0, b.y1 - b.y0);
}

/** More than half of the word's area lies inside the box. */
function covered(word: Word, box: ReturnType<typeof bounds>) {
  const w = bounds(word.quad);
  const overlap = Math.max(0, Math.min(w.x1, box.x1) - Math.max(w.x0, box.x0)) * Math.max(0, Math.min(w.y1, box.y1) - Math.max(w.y0, box.y0));
  return overlap > ((w.x1 - w.x0) * (w.y1 - w.y0)) / 2;
}

function union(words: readonly Word[]): Quad {
  const b = words.map((w) => bounds(w.quad));
  return rect(Math.min(...b.map((r) => r.x0)), Math.min(...b.map((r) => r.y0)), Math.max(...b.map((r) => r.x1)), Math.max(...b.map((r) => r.y1)));
}

/** A label's words, lower case, with currency words and brackets dropped: `Total Amount (INR)` is `total amount`. */
export const labelWords = (text: string) => (text.toLowerCase().match(/[a-z]+/g) ?? []).filter((w) => w !== "inr" && w !== "rs");
const CURRENCY = /^\(?(₹|rs\.?|inr)\)?$/i;
/** A count's unit: `3 Nos` is a quantity, and a label across it labels nothing. */
const UNIT = /^(nos|pcs?|qty|units?)$/;
const hasDigit = (w: Word) => /\d/.test(w.text);

/**
 * The label words just before the run line[start..end], as `labelWords`; [] when there is none. On its line: back
 * from the run to a number, a currency word bridging, the nearest word within GAP line heights and the label's words
 * close together. When the run starts its line: the end of the line immediately above, at most ABOVE line heights up
 * and over the run, unless it heads a column of two or more numbers. A count and its unit (`3 Nos`) label nothing.
 */
function labelBefore(lines: readonly Word[][], l: number, start: number, end: number, box: ReturnType<typeof bounds>): string[] {
  const line = lines[l], next = line[end + 1];
  if (next && !apart(line[end], next) && labelWords(next.text).some((w) => UNIT.test(w))) return [];
  const above = start === 0;
  const before = above ? (lines[l - 1] ?? []) : line.slice(0, start);
  const label: Word[] = [];
  let right: Word | undefined = above ? undefined : line[start];
  for (const w of [...before].reverse()) {
    if (hasDigit(w)) break;
    if (CURRENCY.test(w.text)) { right = w; continue; } // a currency word is neither label nor other
    if (right && apart(w, right)) break;
    label.push(w);
    right = w;
  }
  if (!label.length) return [];
  if (above) {
    const b = bounds(union(label));
    if (b.x1 <= box.x0 || b.x0 >= box.x1 || box.y0 - b.y1 > ABOVE * (box.y1 - box.y0)) return [];
    let numbers = 0; // a column header: numbers under it on following lines, each close below the last
    for (let k = l, y = b.y1; k < lines.length; k++) {
      const cell = lines[k].find((w) => { const c = bounds(w.quad); return c.x1 > b.x0 && c.x0 < b.x1; });
      if (!cell || !hasDigit(cell) || bounds(cell.quad).y0 - y > ABOVE * (bounds(cell.quad).y1 - bounds(cell.quad).y0)) break;
      numbers++;
      y = bounds(cell.quad).y1;
    }
    if (numbers >= 2) return [];
  }
  const words = label.reverse().flatMap((w) => labelWords(w.text));
  return words.some((w) => UNIT.test(w)) ? [] : words;
}

/**
 * Every amount on the pages under a label, in reading order (page, line, left to right), and each line's label words:
 * what the fold judges a total against page-wide. An amount is the longest run from a labelled word that is one amount.
 */
export function pageLabels(pages: readonly Page[]): { amounts: { paise: number; label: string }[]; lines: string[] } {
  const amounts: { paise: number; label: string }[] = [], texts: string[] = [];
  for (const page of pages) {
    const lines = linesOf(page.words.flatMap(unglue));
    lines.forEach((line, l) => {
      texts.push(line.flatMap((w) => labelWords(w.text)).join(" "));
      const keys = line.map((w) => amount.key(w.text));
      for (let i = 0; i < line.length; i++) {
        if (!keys[i] || !/\d/.test(keys[i]!)) continue;
        let found: { end: number; paise: number } | undefined;
        for (let j = i; j < line.length && j < i + MAX_WORDS && keys[j] !== null; j++) {
          if (j > i && apart(line[j - 1], line[j])) break;
          const paise = keys[j] ? paiseOf(keys.slice(i, j + 1) as string[]) : null;
          if (paise !== null) found = { end: j, paise };
        }
        if (!found) continue;
        const label = labelBefore(lines, l, i, found.end, bounds(union(line.slice(i, found.end + 1))));
        if (label.length) amounts.push({ paise: found.paise, label: label.join(" ") });
      }
    });
  }
  return { amounts, lines: texts };
}

/** How well the label fits the words before the match: each label word found counts 1, each other word costs 1, so `Total 500` beats `Sub Total 500` for the label Total. */
function labelFit(wanted: readonly string[] | null, seen: readonly string[]) {
  if (!wanted) return 0;
  const hits = seen.filter((t) => wanted.includes(t)).length;
  return hits - (seen.length - hits);
}
