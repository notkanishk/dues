import type { RawExtraction } from "./extractor";
import type { Page, Quad, Source, Word } from "./page-text";

// The Locator (design §3a, ADR 0007): finds a printed value among PageText words and returns its box. Pure.
// Invariants: never a box without a match; a box covers the whole value (the union of every word it spans);
// a match on part of the value is no match; a sliver box is no match; one box per field.

type Invoice = RawExtraction["invoices"][number];
export type Field = "grand_total" | "bill_date" | "bill_number" | "vendor_gstin";
export type Located =
  | { status: "located"; boxes: [{ page: number; quad: Quad }]; source: Source }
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

/** Digit look-alikes O/0, l/1, S/5, B/8, Z/2, folded the same way on both sides; then upper case. */
const fold = (s: string) => s.replaceAll("l", "1").toUpperCase().replace(/[OSBZ]/g, (c) => ({ O: "0", S: "5", B: "8", Z: "2" })[c]!);

/**
 * How a kind of value compares. key: a word's or value's comparable text, null if it cannot be part of this kind of
 * value (a run of words joins their keys); edits: how far a run may be from the value.
 */
type Kind = { key(text: string): string | null; edits(length: number): number };

/** Amounts compare on digits only, so `4` `331` `00`, `4,331.00` and `4331-00` are one value; no edits. */
const amount: Kind = {
  key(text) {
    const bare = fold(text.trim().replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/(\/-|:)$/, ""));
    return /^[\d,.\-\s]*$/.test(bare) ? bare.replace(/\D/g, "") : null;
  },
  edits: () => 0,
};
// ponytail: digits only means 43.31 would match a printed 4331; compare the decimal point too if the gate ever shows it.

/** Dates keep their separators but not their spacing or kind: `12 / 11 / 2026` is `12-11-2026`; no edits. */
const date: Kind = { key: (text) => fold(text.replace(/[\s,]/g, "")).replace(/[-./]/g, "/"), edits: () => 0 };

/** Bill numbers and GSTINs compare on letters and digits only: 1 edit at 8+ characters, 2 at 14+. */
const id: Kind = {
  key: (text) => fold(text).replace(/[^0-9A-Z]/g, ""),
  edits: (length) => (length >= 14 ? 2 : length >= 8 ? 1 : 0),
};

// A box narrower than this share of its height per character of the value is a sliver, not the value.
// ponytail: one constant; tune on the gold set (task 3.2k).
const SLIVER = 0.2;

type Candidate = { page: number; start: number; quad: Quad; distance: number; label: number };

function find(value: string | null, label: string | null, kind: Kind, pages: readonly Page[]): Located {
  const target = value === null ? null : kind.key(value.replace(/\s/g, " "));
  const length = target?.replace(/[^0-9A-Z]/g, "").length ?? 0;
  if (!target || length === 0) return { status: "not_located" };
  const allowed = kind.edits(length);
  const candidates: Candidate[] = [];

  pages.forEach((page, p) => {
    const keys = page.words.map((w) => kind.key(w.text));
    for (let i = 0; i < page.words.length; i++) {
      if (!keys[i]) continue; // a run starts and ends on a word that holds part of the value
      let joined = "";
      for (let j = i; j < page.words.length && keys[j] !== null && sameLine(page.words[i], page.words[j]); j++) {
        joined += keys[j];
        if (joined.length > target.length + allowed) break;
        if (!keys[j]) continue;
        const distance = allowed === 0 ? (joined === target ? 0 : 1) : edits(joined, target);
        if (distance > allowed) continue;
        const quad = union(page.words.slice(i, j + 1));
        const [w, h] = [quad[1][0] - quad[0][0], quad[3][1] - quad[0][1]];
        if (w <= 0 || h <= 0 || w < length * h * SLIVER) continue;
        candidates.push({ page: p, start: i, quad, distance, label: labelFit(label, page.words, i) });
      }
    }
  });

  // pick: the closest match; among equals, the one whose preceding text best fits the printed label; then the first.
  const best = candidates.sort((a, b) => a.distance - b.distance || b.label - a.label || a.page - b.page || a.start - b.start)[0];
  return best
    ? { status: "located", boxes: [{ page: best.page, quad: best.quad }], source: pages[best.page].source }
    : { status: "not_located" };
}

const bounds = (q: Quad) => {
  const xs = q.map((pt) => pt[0]), ys = q.map((pt) => pt[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};

/** Two words share a line when they overlap by at least half the shorter one's height. */
function sameLine(a: Word, b: Word) {
  const [p, q] = [bounds(a.quad), bounds(b.quad)];
  return Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) >= Math.min(p.y1 - p.y0, q.y1 - q.y0) / 2;
}

function union(words: readonly Word[]): Quad {
  const b = words.map((w) => bounds(w.quad));
  const [x0, y0, x1, y1] = [Math.min(...b.map((r) => r.x0)), Math.min(...b.map((r) => r.y0)), Math.max(...b.map((r) => r.x1)), Math.max(...b.map((r) => r.y1))];
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/** How many of the label's words appear before the match: on its line, or on the line above when it starts a line. */
function labelFit(label: string | null, words: readonly Word[], start: number) {
  const wanted = label?.toLowerCase().match(/[a-z]+/g);
  if (!wanted || start === 0) return 0;
  const lineBefore = (end: number) => words.slice(0, end).filter((w) => sameLine(w, words[end]));
  const onLine = lineBefore(start);
  const before = onLine.length > 0 ? onLine : [...lineBefore(start - 1), words[start - 1]];
  const seen = new Set(before.flatMap((w) => w.text.toLowerCase().match(/[a-z]+/g) ?? []));
  return wanted.filter((w) => seen.has(w)).length;
}

/** Levenshtein distance. */
function edits(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
