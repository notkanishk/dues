import type { Money } from "../money/money";
import type { RawExtraction } from "./extractor";
import { locate, printedRupees, type Field, type Located } from "./locator";
import type { Page } from "./page-text";
import { validate, validDate, type ReadingView, type Validator, type ValidatorName } from "./validators";

// The Readings fold (design §3 "Readings", ADR 0006): every Reading of a document so far, its PageText pages, the
// configured validators and what the Claimant confirmed, in; per invoice, per field, the proposal out. Pure and
// order-independent. Invariants: a confirmed field is returned as confirmed, whatever the Readings say; conversion never
// guesses (an ambiguous date has no value, only candidates); a field is clean only when nothing doubts it; handwritten
// bills, null totals and Readings that differ always stop; agreement adds a signal, never removes a stop.

type Invoice = RawExtraction["invoices"][number];
type Kind = Invoice["kind"];

/**
 * A Reading as the fold sees it. `family`: the reader's model family, set by the Adapter that read it (claude-cli:
 * "anthropic"); a Claude Code Reading's family comes from its self-declared model, so one Claimant's one family is one
 * vote. `id` names the reader on a differing stop ("your Claude Code").
 */
export type Reading = { id: string; family: string; extraction: RawExtraction };
export type FoldField = Field | "vendor_name";
type Values = { grand_total: Money; bill_date: string; bill_number: string; vendor_gstin: string; vendor_name: string };
/** The values the Claimant confirmed on one invoice's Bill: Money, ISO date, strings as confirmed. */
export type Confirmed = Partial<Values>;
/** Why a field stops: the fold's own reasons, or a configured validator that failed it. */
export type Reason =
  | "missing" | "unconverted" | "not_located" | "not_exact" | "readings_differ" | "ambiguous_date" | "month_first"
  | "label_risk" | "handwritten" | "invoice_count_differs" | ValidatorName;
/** One value the Readings give, with the printed form that best locates it and the Readings (by id) that gave it. */
export type Candidate<T> = { value: T; printed: string; located: Located; readings: string[] };
export type FieldProposal<T> =
  | { status: "confirmed"; value: T }
  | {
      status: "clean" | "stop";
      /** The one value the Readings give; null when none, or when they give more than one (see candidates). */
      value: T | null;
      located: Located;
      candidates: Candidate<T>[];
      signals: Partial<Record<ValidatorName, "pass" | "fail">>;
      reasons: Reason[];
    };
export type InvoiceProposal = {
  kind: Kind;
  fields: { [F in FoldField]: FieldProposal<Values[F]> };
  /** "Two readings agree": on a printed bill's total that stops, readers of two model families read it alike. */
  twoReadingsAgree: boolean;
};
export type FoldInput = {
  readings: readonly Reading[];
  pages: readonly Page[];
  validators: readonly [ValidatorName, Validator][];
  /** Per invoice, in Reading order: what the Claimant confirmed. */
  confirmed?: readonly Confirmed[];
};

const MONTHS = "january february march april may june july august september october november december".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number) => {
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return y >= 1000 && validDate(iso) ? iso : null;
};
const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
const month = (word: string) => {
  const w = word.toLowerCase();
  return w.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(w) || (w === "sept" && m === "september")) + 1 : 0;
};

/**
 * A printed date's real readings, Indian day-first first. Month in words, a four-digit year first, or a day over 12
 * gives one; `03/04/2026` gives both, and the fold chooses neither; `12/25/2026` (a month-first receipt) gives only its
 * month-first reading, marked so. A time after the date is ignored. Never fuzzy: anything else is no date.
 */
export function printedDate(printed: string): { iso: string; monthFirst: boolean }[] {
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

type Read<T> = { value: T; key: string; monthFirst: boolean };
/** Each field's printed value converted, with the key it is compared by (after conversion, design §3). */
const convert: { [F in FoldField]: (printed: string) => Read<Values[F]>[] } = {
  grand_total: (p) => {
    const money = printedRupees(p);
    return money ? [{ value: money, key: String(money.paise).padStart(20, "0"), monthFirst: false }] : [];
  },
  bill_date: (p) => printedDate(p).map(({ iso, monthFirst }) => ({ value: iso, key: iso, monthFirst })),
  // bill numbers and GSTINs compare ignoring spaces and case (decisions round 3.3)
  bill_number: (p) => (p.trim() ? [{ value: p.trim(), key: p.replace(/\s/g, "").toUpperCase(), monthFirst: false }] : []),
  vendor_gstin: (p) => (p.trim() ? [{ value: p.trim(), key: p.replace(/\s/g, "").toUpperCase(), monthFirst: false }] : []),
  vendor_name: (p) => (p.trim() ? [{ value: p.trim(), key: letters(p), monthFirst: false }] : []),
};
const letters = (text: string) => text.toUpperCase().replace(/[^0-9A-Z]/g, "");
const LABEL: Partial<Record<FoldField, keyof Invoice>> = { grand_total: "grand_total_label", bill_date: "bill_date_label", bill_number: "bill_number_label" };

/** design (Bill review UX §2.1): total, date and vendor always; a bill number on an invoice, not on an Informal bill or Payment proof; GSTIN never. */
const required = (field: FoldField, kind: Kind) =>
  field === "vendor_gstin" ? false : field === "bill_number" ? kind !== "payment_confirmation" && kind !== "handwritten_bill" : true;
/**
 * design (Bill review UX §2.2): a bill number is clean only under an invoice label ("Invoice No", "Bill No", "Inv #",
 * "Tax Invoice No"); a Payment proof's is the UPI reference, the `upi-reference` validator's.
 * ponytail: judged on the label the reader printed; "no other identifier on the page has a better label" needs a page
 * scan of labels, not built (owner question).
 */
const invoiceLabel = (label: string | null) => !!label && /\b(invoice|inv|bill)\b/i.test(label);

const rank = (l: Located) => (l.status !== "located" ? 2 : l.exact ? 0 : 1);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The proposal, one per invoice (Readings align by invoice position). No Readings, no proposal. */
export function fold({ readings, pages, validators, confirmed = [] }: FoldInput): InvoiceProposal[] {
  const counts = readings.map((r) => r.extraction.invoices.length);
  const countsDiffer = new Set(counts).size > 1;
  const pageText = pages.map((p) => letters(p.words.map((w) => w.text).join(""))); // ponytail: content-stream order; a vendor split across lines out of order is "not found", a safe stop
  return Array.from({ length: Math.max(0, ...counts) }, (_, i) => {
    const held = readings
      .flatMap((r) => (r.extraction.invoices[i] ? [{ id: r.id, family: r.family, invoice: r.extraction.invoices[i], located: locate(r.extraction.invoices[i], pages) }] : []))
      .sort((a, b) => byText(a.id, b.id));
    const kinds = new Set(held.map((h) => h.invoice.kind));
    const kind: Kind = kinds.has("handwritten_bill") ? "handwritten_bill" : kinds.size === 1 ? [...kinds][0] : "other";
    const onPage = (vendor: string) => pageText.some((t) => t.includes(letters(vendor)));

    function gather<F extends FoldField>(field: F) {
      const byKey = new Map<string, { value: Values[F]; monthFirst: boolean; readings: Set<string>; forms: { printed: string; label: string; located: Located }[] }>();
      const keySets = new Set<string>();
      let unconverted = false, ambiguous = false, monthFirst = false;
      for (const h of held) {
        const printed = h.invoice[field];
        if (printed === null) continue;
        const reads = convert[field](printed);
        if (!reads.length) { unconverted = true; continue; }
        ambiguous ||= reads.length > 1;
        monthFirst ||= reads.length === 1 && reads[0].monthFirst;
        keySets.add(reads.map((r) => r.key).join("|"));
        const located: Located = field === "vendor_name" ? { status: "not_located" } : h.located[field as Field];
        const label = LABEL[field] ? (h.invoice[LABEL[field]] ?? "") : "";
        for (const r of reads) {
          const c = byKey.get(r.key) ?? { value: r.value, monthFirst: r.monthFirst, readings: new Set(), forms: [] };
          c.readings.add(h.id);
          c.forms.push({ printed, label, located });
          byKey.set(r.key, c);
        }
      }
      const candidates = [...byKey].map(([key, c]) => {
        const best = c.forms.sort((a, b) => rank(a.located) - rank(b.located) || byText(a.printed, b.printed) || byText(a.label, b.label))[0];
        return { key, monthFirst: c.monthFirst, label: best.label, found: field === "vendor_name" ? onPage(best.printed) : false,
          candidate: { value: c.value, printed: best.printed, located: best.located, readings: [...c.readings].sort(byText) } as Candidate<Values[F]> };
      }).sort((a, b) =>
        +b.found - +a.found || rank(a.candidate.located) - rank(b.candidate.located) || +a.monthFirst - +b.monthFirst ||
        b.candidate.readings.length - a.candidate.readings.length || byText(a.key, b.key));
      // vendor: differing names never stop; the one found on the page is shown (decisions round 3.3)
      const single = field === "vendor_name" ? candidates[0] : candidates.length === 1 ? candidates[0] : undefined;
      return { candidates, single, unconverted, ambiguous, monthFirst, differ: keySets.size > 1 };
    }

    const g = {
      grand_total: gather("grand_total"), bill_date: gather("bill_date"), bill_number: gather("bill_number"),
      vendor_gstin: gather("vendor_gstin"), vendor_name: gather("vendor_name"),
    };
    // what the validators see: one printed value per field where the Readings give one, else none
    const shown = (f: FoldField) => g[f].single?.candidate.printed ?? null;
    const invoice: Invoice = {
      kind, vendor_name: shown("vendor_name"), vendor_gstin: shown("vendor_gstin"),
      bill_number: shown("bill_number"), bill_number_label: g.bill_number.single?.label || null,
      bill_date: shown("bill_date"), bill_date_label: g.bill_date.single?.label || null,
      grand_total: shown("grand_total"), grand_total_label: g.grand_total.single?.label || null,
    };
    const no: Located = { status: "not_located" };
    const located = {
      grand_total: g.grand_total.single?.candidate.located ?? no, bill_date: g.bill_date.single?.candidate.located ?? no,
      bill_number: g.bill_number.single?.candidate.located ?? no, vendor_gstin: g.vendor_gstin.single?.candidate.located ?? no,
    };
    const views: ReadingView[] = held.map((h) => {
      const dates = h.invoice.bill_date === null ? [] : printedDate(h.invoice.bill_date);
      return { family: h.family, proposal: { invoice: h.invoice, total: h.invoice.grand_total === null ? null : printedRupees(h.invoice.grand_total), date: dates.length === 1 ? dates[0].iso : null } };
    });
    const signals = validate(validators, {
      invoice, total: g.grand_total.single?.candidate.value ?? null, date: g.bill_date.single?.candidate.value ?? null,
    }, views, located);

    function field<F extends FoldField>(f: F): FieldProposal<Values[F]> {
      const done = confirmed[i]?.[f];
      if (done !== undefined) return { status: "confirmed", value: done as Values[F] };
      const { candidates, single, unconverted, ambiguous, monthFirst, differ } = g[f] as ReturnType<typeof gather<F>>;
      const mine = Object.fromEntries(Object.entries(signals).flatMap(([name, s]) => (s?.[f as Field] ? [[name, s[f as Field]]] : [])));
      const reasons: Reason[] = [];
      if (countsDiffer) reasons.push("invoice_count_differs");
      if (kind === "handwritten_bill") reasons.push("handwritten");
      if (!candidates.length && !unconverted && required(f, kind)) reasons.push("missing");
      if (unconverted) reasons.push("unconverted");
      if (differ && f !== "vendor_name") reasons.push("readings_differ");
      if (ambiguous) reasons.push("ambiguous_date");
      if (monthFirst) reasons.push("month_first");
      if (single && f === "vendor_name" && !single.found) reasons.push("not_located");
      if (single && f !== "vendor_name") {
        const l = single.candidate.located;
        if (l.status !== "located") reasons.push("not_located"); else if (!l.exact) reasons.push("not_exact");
      }
      if (single && f === "bill_number" && kind !== "payment_confirmation" && !invoiceLabel(single.label)) reasons.push("label_risk");
      for (const [name, s] of Object.entries(mine)) if (s === "fail") reasons.push(name as ValidatorName);
      return {
        status: reasons.length ? "stop" : "clean", value: single?.candidate.value ?? null, located: single?.candidate.located ?? no,
        candidates: candidates.map((c) => c.candidate), signals: mine, reasons,
      };
    }

    const fields = {
      grand_total: field("grand_total"), bill_date: field("bill_date"), bill_number: field("bill_number"),
      vendor_gstin: field("vendor_gstin"), vendor_name: field("vendor_name"),
    };
    const total = fields.grand_total;
    return {
      kind, fields,
      twoReadingsAgree: total.status === "stop" && kind !== "handwritten_bill" && total.signals["cross-family-agreement"] === "pass",
    };
  });
}
