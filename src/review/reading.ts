// A real Bill's fields as bill review shows them (brief 28 Dec, gap 1): Books holds each value and whether it is confirmed;
// the fold over the file's stored Readings and its page text (src/reading/fold.ts foldFile) says where each value was found,
// what is in doubt, and the values to choose from. Pure: the store reads, this only puts them together.
import { formatRupees, type Money } from "@/src/money/money";
import type { FoldField, InvoiceProposal } from "@/src/reading/fold";
import type { Located } from "@/src/reading/locator";
import type { Page, Quad } from "@/src/reading/page-text";
import { FIELD_KEYS, type Candidate, type FieldKey, type Place, type Rect, type ReviewField } from "./bill-review";
import { MONTHS, ymd } from "./state";

type Value = Money | string | null;
export type Values = Record<FieldKey, Value>;
const FOLD: Record<FieldKey, FoldField> = { total: "grand_total", date: "bill_date", billNo: "bill_number", vendor: "vendor_name", gstin: "vendor_gstin" };
/** The fold's stops the screen judges itself against the Payment (state.ts payRel, conflict): never a doubt about the page. */
const PAYMENT = new Set(["conflict", "no_payment", "several_invoices"]);

const same = (a: Value, b: unknown) => a !== null && JSON.stringify(a) === JSON.stringify(b);
/** Each value the document gives for a field: its Readings' candidates (an ambiguous date gives two). */
const read = (p: InvoiceProposal | undefined, k: FieldKey) => {
  const f = p?.fields[FOLD[k]];
  return f && f.status !== "confirmed" ? f : undefined;
};

/** A box on a page as percent of it, [x, y, w, h]. */
export function rectOf(quad: Quad, p: Page): Rect {
  const xs = quad.map(([x]) => x), ys = quad.map(([, y]) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  const pc = (n: number, of: number) => Math.round((n / of) * 10_000) / 100;
  return [pc(x, p.width), pc(y, p.height), pc(Math.max(...xs) - x, p.width), pc(Math.max(...ys) - y, p.height)];
}

/** A Located box as a Place: percent of its page, pages from 1. Null when it was not found, or its page has no size or is not shown. */
function placeOf(l: Located, pages: readonly Page[]): Place | null {
  if (l.status !== "located") return null;
  const { page, quad } = l.boxes[0];
  const p = pages[page];
  if (!p?.width || !p.height) return null;
  return { page: page + 1, rect: rectOf(quad, p) };
}

/** A value as the screen writes it ("4 Mar 2026"). */
const text = (k: FieldKey, v: Money | string) => {
  if (k === "total") return formatRupees(v as Money);
  if (k !== "date") return v as string;
  const [y, m, d] = ymd(v as string);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

/**
 * The fields whose value is not one the document gives: what "differs from the document" is about. With page text, a value
 * the document gives is one the Locator found on its page (it boxes no vendor name: that one is the Readings'): the auto-clear's
 * rule. Without page text ([]), any Reading's value counts: the field the screen marks.
 * null: nothing read, so no field can be named (the Bill says it as a whole).
 */
// ponytail: Books keeps one "differs" per Bill; the field it concerns is found here by comparing with the Readings.
export function differsAt(values: Values, p: InvoiceProposal | undefined, pages: readonly Page[]): FieldKey[] | null {
  if (!p) return null;
  const onPage = pages.some((x) => x.words.length > 0);
  const gives = (k: FieldKey) => (read(p, k)?.candidates ?? []).filter((c) => !onPage || k === "vendor" || c.located.status === "located");
  return FIELD_KEYS.filter((k) => values[k] !== null && !gives(k).some((c) => same(values[k], c.value)));
}

export type ReadInput = {
  values: Values;
  confirmed: readonly FieldKey[];
  required: (k: FieldKey) => boolean;
  /** Books' "differs from the document" for the Bill. */
  differs: boolean;
  proposal: InvoiceProposal | undefined;
  pages: readonly Page[];
};

export function readFields({ values, confirmed, required, differs, proposal, pages }: ReadInput): Record<FieldKey, ReviewField> {
  // the field shown as differing: any Reading's value, located or not (round 3, item C); only the auto-clear asks for a located one
  const off = new Set(differs ? (differsAt(values, proposal, []) ?? []) : []);
  return Object.fromEntries(
    FIELD_KEYS.map((k): [FieldKey, ReviewField] => {
      const value = values[k];
      const ok = confirmed.includes(k);
      const p = read(proposal, k);
      // a choice only between values found on the page: no box is drawn for a value that was not located
      const located = (p?.candidates ?? []).flatMap((c): Candidate[] => {
        const box = placeOf(c.located, pages);
        return box ? [{ value: c.value as Money | string, text: text(k, c.value as Money | string), sub: `printed ${c.printed}`, printedLabel: "", box, labelWord: null }] : [];
      });
      const candidates = !ok && located.length > 1 ? located : null;
      const mine = located.find((c) => same(value, c.value));
      const doubt = !!p && (p.reasons.some((r) => !PAYMENT.has(r)) || !!candidates);
      const state: ReviewField["state"] = candidates ? "check" : value === null ? "missing" : mine ? (doubt ? "check" : "located") : "unlocated";
      // the printed value, kept when the value held is not the one on the page
      const printedBox = value !== null && !mine && p ? placeOf(p.located, pages) : null;
      return [
        k,
        {
          required: required(k), state, value, box: mine?.box ?? null, labelWord: null, printedBox, hint: null, candidates,
          confirmed: ok, byBill: false, marked: false, placed: false, differs: off.has(k), absent: ok && value === null,
        },
      ];
    }),
  ) as Record<FieldKey, ReviewField>;
}
