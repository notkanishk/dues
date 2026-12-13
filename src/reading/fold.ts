import type { Money } from "../money/money";
import type { RawExtraction } from "./extractor";
import { labelWords, locate, pageLabels, type Field, type Located } from "./locator";
import type { Page } from "./page-text";
import { printedDate, printedRupees, validDate } from "./printed";
import { validate, type ReadingView, type Validator, type ValidatorName } from "./validators";

// The Readings fold (design §3 "Readings", ADR 0006): every Reading of a document so far, its PageText pages, the
// configured validators and what the Claimant confirmed, in; per invoice, per field, the proposal out. Pure and
// order-independent. Invariants: a confirmed field is returned as confirmed, whatever the Readings say; conversion never
// guesses (an ambiguous date has no value, only candidates); a field is clean only when nothing doubts it; handwritten
// bills, null totals and Readings that differ always stop; agreement adds a signal, never removes a stop; a value is
// clean only under its own label on the page; a total or date is clean only on a one-invoice document, a total only when
// it spends the matched Payment exactly, a date only within 10 days of it (owner Q42, 12 Dec 2026: page labels alone cannot guarantee a total).

type Invoice = RawExtraction["invoices"][number];
type Kind = Invoice["kind"];

/**
 * A Reading as the fold sees it. `family`: the reader's model family (`familyOf`), one vote. `reader`: who read it, as
 * the Claimant is told on a differing stop: "your Claude Code" for their own, a provider's name otherwise.
 */
export type Reading = { id: string; family: string; reader: string; extraction: RawExtraction };
export type FoldField = Field | "vendor_name";
type Values = { grand_total: Money; bill_date: string; bill_number: string; vendor_gstin: string; vendor_name: string };
/** The values the Claimant confirmed on one invoice's Bill: Money, ISO date, strings as confirmed; null is "none". */
export type Confirmed = { [F in keyof Values]?: Values[F] | null };
/** Why a field stops: the fold's own reasons, or a configured validator that failed it. */
export type Reason =
  | "missing" | "unconverted" | "not_located" | "not_exact" | "readings_differ" | "ambiguous_date" | "month_first"
  | "label_risk" | "several_totals" | "handwritten" | "invoice_count_differs" | "implausible_date" | "implausible_total" | "duplicate_reading"
  | "several_invoices" | "no_payment" | "conflict"
  | ValidatorName;
/** One value the Readings give, with the printed form that best locates it, the Readings (by id) that gave it and who read them. */
export type Candidate<T> = { value: T; printed: string; located: Located; readings: string[]; readers: string[] };
export type FieldProposal<T> =
  | { status: "confirmed"; value: T | null }
  | {
      status: "clean" | "stop";
      /** The one value the Readings give; null when none, or when they give more than one (see candidates). */
      value: T | null;
      located: Located;
      candidates: Candidate<T>[];
      signals: Partial<Record<ValidatorName, "pass" | "fail">>;
      reasons: Reason[];
      /**
       * Enter takes no candidate ("Choose 1 or 2"): the Readings differ on the total and not exactly one candidate equals
       * the Payment or is found exactly on the page. Otherwise candidates[0] is choice 1 (review design §2.6).
       */
      choose: boolean;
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
  /** Today's date (ISO yyyy-mm-dd), for the bill date's plausibility. */
  today: string;
  /**
   * The Payment matched to the document's Expense (Bill review UX §2.2), from outside this document; none yet
   * (invoice-first): every unconfirmed total and date stops (`no_payment`). A Payment proof's total and date always stop
   * (`no_payment`), when any Reader calls it one: its Payment comes from its own reading. `otherBills` (≥ 0; absent on a one-Bill Expense) is the sum of
   * the Expense's other Bills' totals, confirmed Bills only. The total is clean only when `otherBills` + total equals
   * `amount` exactly: a Bill that leaves room stops. The date must be within `PAYMENT_DAYS` of `date`, an ISO
   * yyyy-mm-dd; any other form never compares. Otherwise `conflict`.
   */
  payment?: { amount: Money; date: string; otherBills?: Money } | null;
};

/** A bill date older than this many months before today stops. ponytail: the owner may move it. */
export const OLDEST_BILL_MONTHS = 18;
/** A total above ₹10,00,00,000.00 stops, as one of ₹0.00 or less does. */
export const MAX_TOTAL_PAISE = 10_00_00_000_00;
/** A bill date more than this many days from the Payment's stops (Bill review UX §2.2). */
export const PAYMENT_DAYS = 10;
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
const oldest = (today: string) => {
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - OLDEST_BILL_MONTHS, d)).toISOString().slice(0, 10);
};

type Read<T> = { value: T; key: string; monthFirst: boolean };
/** Each field's printed value converted, with the key it is compared by (after conversion, design §3). */
const convert: { [F in FoldField]: (printed: string, today: string) => Read<Values[F]>[] } = {
  grand_total: (p) => {
    const money = printedRupees(p);
    return money ? [{ value: money, key: String(money.paise).padStart(20, "0"), monthFirst: false }] : [];
  },
  bill_date: (p, today) => printedDate(p, today).map(({ iso, monthFirst }) => ({ value: iso, key: iso, monthFirst })),
  // bill numbers and GSTINs compare ignoring spaces and case only (decisions round 3.3): INV/1/23 is not INV/12/3
  bill_number: (p) => (p.trim() ? [{ value: p.trim(), key: p.replace(/\s/g, "").toUpperCase(), monthFirst: false }] : []),
  vendor_gstin: (p) => (p.trim() ? [{ value: p.trim(), key: p.replace(/\s/g, "").toUpperCase(), monthFirst: false }] : []),
  vendor_name: (p) => (p.trim() ? [{ value: p.trim(), key: letters(p), monthFirst: false }] : []),
};
const letters = (text: string) => text.toUpperCase().replace(/[^0-9A-Z]/g, "");
const LABEL: Partial<Record<FoldField, keyof Invoice>> = { grand_total: "grand_total_label", bill_date: "bill_date_label", bill_number: "bill_number_label" };

/** design (Bill review UX §2.1): total, date and vendor always; a bill number on an invoice, not on an Informal bill or Payment proof; GSTIN never. */
const required = (field: FoldField, kind: Kind) =>
  field === "vendor_gstin" ? false : field === "bill_number" ? kind !== "payment_confirmation" && kind !== "handwritten_bill" : true;
/** A label as the page's label words are compared: lower case, currency words and brackets dropped. */
const said = (label: string | null) => labelWords(label ?? "").join(" ");
/**
 * design (Bill review UX §2.2): a bill number is clean only under an invoice label ("Invoice No", "Bill No", "Inv #",
 * "Tax Invoice No"); a Payment proof's is the UPI reference, the `upi-reference` validator's. The reader's label must
 * also be the one on the page before the box (the Locator's `labelled`). A receipt's own "Bill No." is clean by design
 * (owner Q38).
 */
const invoiceLabel = (label: string | null) => /\b(invoice|inv|bill)\b/.test(said(label)) &&
  !/\b(against|original|proforma|credit note|debit note|ref|reference|order|po|e ?way|ack\w*|challan)\b/.test(said(label));
/** Total labels more specific than a bare `total` (design §3 "Readings"); a label is a total's only as a whole. */
const TOTALS = ["grand total", "total amount", "net amount", "net payable", "amount payable", "invoice total", "total payable", "bill amount"];
const totalLabel = (label: string | null) => [...TOTALS, "total"].includes(said(label));
/** A bill date's label names the invoice or bill; a bare Date or Dated is judged page-wide in the fold. */
const bareDate = (label: string | null) => /^dated?$/.test(said(label));
const dateLabel = (label: string | null) => (bareDate(label) || /\b(invoice|inv|bill) dated?\b|\bdate of (invoice|bill)\b/.test(said(label))) &&
  !/\b(due|deliver\w*|ack\w*|order|dispatch\w*|e ?way|supply|po|challan|payment|valid\w*|printed)\b/.test(said(label));
/** Whether a field's label is its own; the Locator says whether the box sits under the reader's label. */
const ownLabel: Partial<Record<FoldField, (label: string | null) => boolean>> = { grand_total: totalLabel, bill_date: dateLabel, bill_number: invoiceLabel };
const labelled = (l: Located) => l.status === "located" && l.labelled;
/** Upper-case words of letters and digits, one space apart, padded: a vendor matches the page only on whole words. */
const wordsOf = (text: string) => ` ${text.toUpperCase().replace(/[^0-9A-Z]+/g, " ").trim()} `;

const rank = (l: Located) => (l.status !== "located" ? 2 : l.exact ? 0 : 1);
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The proposal, one per invoice (Readings align by invoice position). `[]` means nothing read: no Readings, or Readings
 * with no invoices; the caller tells that apart from a document it has not read. Reading ids are unique; duplicates
 * stop every field (`duplicate_reading`). Several invoices in the document stop every total and date (`several_invoices`).
 */
export function fold({ readings, pages, validators, confirmed = [], today, payment = null }: FoldInput): InvoiceProposal[] {
  const counts = readings.map((r) => r.extraction.invoices.length);
  const countsDiffer = new Set(counts).size > 1;
  const duplicate = new Set(readings.map((r) => r.id)).size < readings.length;
  const pageText = pages.map((p) => wordsOf(p.words.map((w) => w.text).join(" "))); // ponytail: content-stream order; a vendor split across lines out of order is "not found", a safe stop
  // page-wide (design §3 "Readings"): every total-labelled amount in reading order; whether a more specific total label
  // than a bare Total is printed anywhere; how many date labels are
  const labels = pageLabels(pages);
  const totals = labels.amounts.filter((a) => totalLabel(a.label)).map((a) => a.paise);
  const specificTotal = labels.lines.some((t) => TOTALS.some((s) => ` ${t} `.includes(` ${s} `)));
  const dateLabels = labels.lines.reduce((n, t) => n + (t.match(/\bdated?\b/g)?.length ?? 0), 0);
  /** The one distinct total on the document, or the largest that is also the last. */
  const theTotal = (paise: number) =>
    (new Set(totals).size === 1 && totals[0] === paise) || (Math.max(...totals) === paise && totals.at(-1) === paise);
  return Array.from({ length: Math.max(0, ...counts) }, (_, i) => {
    const held = readings
      .flatMap((r) => (r.extraction.invoices[i] ? [{ id: r.id, family: r.family, reader: r.reader, invoice: r.extraction.invoices[i], located: locate(r.extraction.invoices[i], pages) }] : []))
      .sort((a, b) => byText(a.id, b.id) || byText(JSON.stringify([a.family, a.invoice]), JSON.stringify([b.family, b.invoice])));
    const kinds = new Set(held.map((h) => h.invoice.kind));
    const kind: Kind = kinds.has("handwritten_bill") ? "handwritten_bill" : kinds.size === 1 ? [...kinds][0] : "other";
    // any Reader calling it a Payment proof is enough: its Payment would be its own reading, no second witness
    const proof = kinds.has("payment_confirmation");
    /** The total spends the matched Payment exactly, with the Expense's other Bills; never on a Payment proof. */
    const pays = (paise: number) => {
      const others = payment?.otherBills?.paise ?? 0;
      return !!payment && !proof && others >= 0 && others + paise === payment.amount.paise;
    };
    const onPage = (vendor: string) => (vendor.match(/[a-z]/gi)?.length ?? 0) >= 3 && pageText.some((t) => t.includes(wordsOf(vendor)));
    /**
     * Which candidate leads, lowest first (review design §2.6): the vendor found on the page; the total that equals the
     * Payment or is found exactly on the page under a total label (task 6.5); the date nearest the Payment's; the bill number with an invoice label.
     */
    const lead = (field: FoldField, value: unknown, label: string, located: Located, found: boolean) => {
      if (field === "vendor_name") return +!found;
      // a line item's amount found exactly is no total: the box must sit under the reader's total label
      if (field === "grand_total") return +!(pays((value as Money).paise) || (located.status === "located" && located.exact && located.labelled && totalLabel(label)));
      if (field === "bill_date") return payment && validDate(payment.date) ? days(value as string, payment.date) : 0;
      if (field === "bill_number") return +!invoiceLabel(label);
      return 0;
    };

    function gather<F extends FoldField>(field: F) {
      const byKey = new Map<string, { value: Values[F]; monthFirst: boolean; readings: Set<string>; readers: Set<string>; forms: { printed: string; label: string; located: Located }[] }>();
      const keySets = new Set<string>();
      let unconverted = false, ambiguous = false, monthFirst = false;
      for (const h of held) {
        const printed = h.invoice[field];
        if (printed === null) continue;
        const reads = convert[field](printed, today);
        if (!reads.length) { unconverted = true; continue; }
        ambiguous ||= reads.length > 1;
        monthFirst ||= reads.length === 1 && reads[0].monthFirst;
        keySets.add(reads.map((r) => r.key).join("|"));
        const located: Located = field === "vendor_name" ? { status: "not_located" } : h.located[field as Field];
        const label = LABEL[field] ? (h.invoice[LABEL[field]] ?? "") : "";
        for (const r of reads) {
          const c = byKey.get(r.key) ?? { value: r.value, monthFirst: r.monthFirst, readings: new Set(), readers: new Set(), forms: [] };
          c.readings.add(h.id);
          c.readers.add(h.reader);
          c.forms.push({ printed, label, located });
          byKey.set(r.key, c);
        }
      }
      const candidates = [...byKey].map(([key, c]) => {
        const best = c.forms.sort((a, b) =>
          rank(a.located) - rank(b.located) || +labelled(b.located) - +labelled(a.located) || byText(a.printed, b.printed) || byText(a.label, b.label))[0];
        const found = field === "vendor_name" ? onPage(best.printed) : false;
        return { key, monthFirst: c.monthFirst, label: best.label, found, lead: lead(field, c.value, best.label, best.located, found),
          candidate: { value: c.value, printed: best.printed, located: best.located, readings: [...c.readings].sort(byText), readers: [...c.readers].sort(byText) } as Candidate<Values[F]> };
      }).sort((a, b) =>
        a.lead - b.lead || rank(a.candidate.located) - rank(b.candidate.located) || +a.monthFirst - +b.monthFirst ||
        b.candidate.readings.length - a.candidate.readings.length || byText(a.key, b.key));
      // vendor: differing names never stop; the one found on the page is shown (decisions round 3.3)
      const single = field === "vendor_name" ? candidates[0] : candidates.length === 1 ? candidates[0] : undefined;
      const differ = keySets.size > 1;
      const choose = field === "grand_total" && differ && candidates.filter((c) => c.lead === 0).length !== 1;
      return { candidates, single, unconverted, ambiguous, monthFirst, differ, choose };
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
      const dates = h.invoice.bill_date === null ? [] : printedDate(h.invoice.bill_date, today);
      return { family: h.family, proposal: { invoice: h.invoice, total: h.invoice.grand_total === null ? null : printedRupees(h.invoice.grand_total), date: dates.length === 1 ? dates[0].iso : null } };
    });
    const signals = validate(validators, {
      invoice, total: g.grand_total.single?.candidate.value ?? null, date: g.bill_date.single?.candidate.value ?? null,
    }, views, located);

    function field<F extends FoldField>(f: F): FieldProposal<Values[F]> {
      const done = confirmed[i];
      if (done && f in done) return { status: "confirmed", value: (done[f] ?? null) as Values[F] | null };
      const { candidates, single, unconverted, ambiguous, monthFirst, differ, choose } = g[f] as ReturnType<typeof gather<F>>;
      const mine = Object.fromEntries(Object.entries(signals).flatMap(([name, s]) => (s?.[f as Field] ? [[name, s[f as Field]]] : [])));
      const reasons: Reason[] = [];
      if (duplicate) reasons.push("duplicate_reading");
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
      const own = ownLabel[f];
      const at = single?.candidate.located.status === "located";
      if (single && own && at && !(f === "bill_number" && kind === "payment_confirmation") &&
        !(own(single.label) && labelled(single.candidate.located) && !(f === "bill_date" && bareDate(single.label) && dateLabels > 1))) reasons.push("label_risk");
      if (single && at && f === "grand_total" &&
        ((said(single.label) === "total" && specificTotal) || !theTotal((single.candidate.value as Money).paise))) reasons.push("several_totals");
      if (single && f === "grand_total") {
        const paise = (single.candidate.value as Money).paise;
        if (paise <= 0 || paise > MAX_TOTAL_PAISE) reasons.push("implausible_total");
      }
      if (single && f === "bill_date") {
        const date = single.candidate.value as string;
        if (date > today || date < oldest(today)) reasons.push("implausible_date");
      }
      // the Payment is the second witness (owner Q42): page labels alone let wrong totals through
      if ((f === "grand_total" || f === "bill_date") && counts.some((n) => n > 1)) reasons.push("several_invoices");
      if (f === "grand_total") {
        if (!payment || proof) reasons.push("no_payment");
        else if (single && !pays((single.candidate.value as Money).paise)) reasons.push("conflict");
      }
      if (f === "bill_date") {
        if (!payment || proof) reasons.push("no_payment");
        // a Payment date that is not an ISO day never compares: no month-first parse, and NaN never passes
        else if (single && !(validDate(payment.date) && days(single.candidate.value as string, payment.date) <= PAYMENT_DAYS)) reasons.push("conflict");
      }
      for (const [name, s] of Object.entries(mine)) if (s === "fail") reasons.push(name as ValidatorName);
      return {
        status: reasons.length ? "stop" : "clean", value: single?.candidate.value ?? null, located: single?.candidate.located ?? no,
        candidates: candidates.map((c) => c.candidate), signals: mine, reasons, choose,
      };
    }

    const fields = {
      grand_total: field("grand_total"), bill_date: field("bill_date"), bill_number: field("bill_number"),
      vendor_gstin: field("vendor_gstin"), vendor_name: field("vendor_name"),
    };
    const total = fields.grand_total;
    return {
      kind, fields,
      twoReadingsAgree: total.status === "stop" && !duplicate && kind !== "handwritten_bill" && total.signals["cross-family-agreement"] === "pass",
    };
  });
}
