import { describe, expect, it } from "vitest";
import type { Money } from "../money/money";
import { familyOf, type RawExtraction } from "./extractor";
import { fold, type Confirmed, type FieldProposal, type FoldInput, type Reading } from "./fold";
import { printedRupees } from "./printed";
import type { Located } from "./locator";
import type { Page, Word } from "./page-text";
import { defaultValidatorConfig, validatorsFrom } from "./validators";

// The Readings fold (design §3 "Readings", task 3.2a): Readings so far + PageText pages + configured validators +
// what the Claimant confirmed → the proposal, per field: converted value, boxes, signals, clean or a stop and why.

type Invoice = RawExtraction["invoices"][number];
const rupees = (paise: number): Money => ({ paise, currency: "INR" });
const all = validatorsFrom(defaultValidatorConfig);
const today = "2026-12-04";

/** One line of words at height y, laid left to right, 6 points a character. */
function line(y: number, ...texts: string[]): Word[] {
  let x = 10;
  return texts.map((text) => {
    const w: Word = { text, quad: [[x, y], [x + text.length * 6, y], [x + text.length * 6, y + 10], [x, y + 10]] };
    x += text.length * 6 + 6;
    return w;
  });
}
/** Words at chosen x, or laid on after the previous one: [x, text] or text. */
const at = (y: number, ...cells: ([number, string] | string)[]): Word[] => {
  let x = 10;
  return cells.map((c) => {
    const [x0, text] = typeof c === "string" ? [x, c] : c;
    x = x0 + text.length * 6 + 6;
    return { text, quad: [[x0, y], [x0 + text.length * 6, y], [x0 + text.length * 6, y + 10], [x0, y + 10]] };
  });
};
const page = (...lines: Word[][]): Page => ({ width: 600, height: 800, source: { name: "canned", model: "cartoon", version: "1" }, words: lines.flat() });

/** A fictional printed tax invoice: every value the readers below read is on it. */
const printed = page(
  line(20, "Courage", "Hardware"),
  line(40, "GSTIN:", "29ABCDE1234F1ZW"),
  line(60, "Invoice", "No.", "CRG-0042"),
  line(80, "Date:", "12", "Nov", "2026"),
  line(100, "Grand", "Total", "₹4,331.00"),
);

const invoice = (fields: Partial<Invoice> = {}): Invoice => ({
  kind: "tax_invoice", vendor_name: "Courage Hardware", vendor_gstin: "29ABCDE1234F1ZW",
  bill_number: "CRG-0042", bill_number_label: "Invoice No.", bill_date: "12 Nov 2026", bill_date_label: "Date",
  grand_total: "₹4,331.00", grand_total_label: "Grand Total", ...fields,
});
const reading = (id: string, family: string, ...invoices: Invoice[]): Reading => ({ id, family, reader: id, extraction: { invoices } });

/** A Payment of this many paise on this date, matched to the document's Expense. */
const paid = (paise: number, date = "2026-11-12") => ({ amount: rupees(paise), date });
const one = (readings: Reading[], pages: Page[] = [printed], confirmed?: Confirmed[], payment = paid(433100)) => {
  const [proposal] = fold({ readings, pages, validators: all, confirmed, today, payment });
  return proposal;
};
function open<F extends FieldProposal<any>>(f: F): Exclude<F, { status: "confirmed" }> {
  if (f.status === "confirmed") throw new Error("expected an unconfirmed field");
  return f as Exclude<F, { status: "confirmed" }>;
}

describe("one Reading of a printed bill", () => {
  it("every value found on the page and passing its validators is clean, with its box", () => {
    const p = one([reading("r1", "anthropic", invoice())]);
    expect(p.kind).toBe("tax_invoice");
    for (const f of Object.values(p.fields)) expect(open(f)).toMatchObject({ status: "clean", reasons: [] });
    expect(open(p.fields.grand_total).value).toEqual(rupees(433100));
    expect(open(p.fields.bill_date).value).toBe("2026-11-12");
    expect(open(p.fields.grand_total).located.status).toBe("located");
    expect(open(p.fields.grand_total).signals).toEqual({ "grounded-in-text": "pass", plausibility: "pass" });
    expect(open(p.fields.vendor_gstin).signals).toEqual({ "grounded-in-text": "pass", "gstin-check-digit": "pass" });
    expect(p.twoReadingsAgree).toBe(false);
  });

  it("a null total is never clean", () => {
    const total = open(one([reading("r1", "anthropic", invoice({ grand_total: null }))]).fields.grand_total);
    expect(total).toMatchObject({ status: "stop", value: null, reasons: ["missing"] });
  });

  it("a total that does not convert stops, and no value is guessed", () => {
    const total = open(one([reading("r1", "anthropic", invoice({ grand_total: "4,33l.OO" }))]).fields.grand_total);
    expect(total.status).toBe("stop");
    expect(total.value).toBeNull();
    expect(total.reasons).toContain("unconverted");
  });

  it("a value not found on the page stops and has no box", () => {
    const total = open(one([reading("r1", "anthropic", invoice({ grand_total: "₹5,000.00" }))]).fields.grand_total);
    expect(total.status).toBe("stop");
    expect(total.value).toEqual(rupees(500000));
    expect(total.located).toEqual({ status: "not_located" });
    expect(total.reasons).toContain("not_located");
  });

  it("an ambiguous numeric date is not resolved: no value, both dates as candidates, day-first first", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(80, "Date:", "03/04/2026"))];
    const date = open(one([reading("r1", "anthropic", invoice({ bill_date: "03/04/2026" }))], pages).fields.bill_date);
    expect(date).toMatchObject({ status: "stop", value: null });
    expect(date.reasons).toContain("ambiguous_date");
    expect(date.candidates.map((c) => c.value)).toEqual(["2026-04-03", "2026-03-04"]);
  });

  it("a month-first receipt date converts to its only real date but always stops", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(80, "Date:", "12/25/2026"))];
    const date = open(one([reading("r1", "anthropic", invoice({ kind: "receipt", bill_date: "12/25/2026" }))], pages).fields.bill_date);
    expect(date).toMatchObject({ status: "stop", value: "2026-12-25" });
    expect(date.reasons).toContain("month_first");
  });

  it("a GSTIN is optional: none read is clean; a wrong check character stops", () => {
    expect(open(one([reading("r1", "anthropic", invoice({ vendor_gstin: null }))]).fields.vendor_gstin)).toMatchObject({ status: "clean", value: null });
    const bad = open(one([reading("r1", "anthropic", invoice({ vendor_gstin: "29ABCDE1234F1ZX" }))],
      [page(line(40, "GSTIN:", "29ABCDE1234F1ZX"))]).fields.vendor_gstin);
    expect(bad.status).toBe("stop");
    expect(bad.reasons).toContain("gstin-check-digit");
  });

  it("a bill number under a label that is not an invoice label stops (label risk)", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Reference", "Number", "CRG-0042"))];
    const n = open(one([reading("r1", "anthropic", invoice({ bill_number_label: "Reference Number" }))], pages).fields.bill_number);
    expect(n.status).toBe("stop");
    expect(n.reasons).toContain("label_risk");
  });

  it("a bill number is required on an invoice, not on a Payment proof", () => {
    expect(open(one([reading("r1", "anthropic", invoice({ bill_number: null, bill_number_label: null }))]).fields.bill_number).reasons).toEqual(["missing"]);
    const proof = one([reading("r1", "anthropic", invoice({ kind: "payment_confirmation", bill_number: null, bill_number_label: null }))]);
    expect(open(proof.fields.bill_number)).toMatchObject({ status: "clean", value: null });
  });

  it("a vendor not found in the page text stops", () => {
    const vendor = open(one([reading("r1", "anthropic", invoice({ vendor_name: "Dexter Labs Supply" }))]).fields.vendor_name);
    expect(vendor.status).toBe("stop");
    expect(vendor.reasons).toContain("not_located");
  });
});

describe("handwritten bills", () => {
  const hand = invoice({ kind: "handwritten_bill", grand_total: "2270-00", bill_number: null, bill_number_label: null, vendor_gstin: null });
  const pages = [page(line(20, "Courage", "Hardware"), line(80, "Date:", "12", "Nov", "2026"), line(100, "Total", "2270-00"))];

  it("2270-00 reads as ₹2,270.00, and every field stops, even found on the page", () => {
    const p = one([reading("r1", "anthropic", hand)], pages);
    expect(open(p.fields.grand_total).value).toEqual(rupees(227000));
    expect(open(p.fields.grand_total).located.status).toBe("located");
    for (const f of Object.values(p.fields)) {
      expect(open(f).status).toBe("stop");
      expect(open(f).reasons).toContain("handwritten");
    }
  });

  it("whatever the agreement: two families agreeing never clear it, and no 'Two readings agree'", () => {
    const p = one([reading("r1", "anthropic", hand), reading("r2", "google", { ...hand, grand_total: "₹2,270.00" })], pages);
    expect(open(p.fields.grand_total).status).toBe("stop");
    expect(p.twoReadingsAgree).toBe(false);
  });

  it("one reader calling it handwritten is enough", () => {
    const p = one([reading("r1", "anthropic", invoice()), reading("r2", "google", invoice({ kind: "handwritten_bill" }))]);
    expect(p.kind).toBe("handwritten_bill");
    expect(open(p.fields.grand_total).reasons).toContain("handwritten");
  });
});

describe("several Readings", () => {
  it("readings that differ on the total stop with both values, each with who read it, and neither is taken", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(100, "Total", "₹700.00"))];
    const total = open(one([reading("r1", "anthropic", invoice({ grand_total: "₹700.00" })), reading("r2", "google", invoice({ grand_total: "₹7,000.00" }))], pages).fields.grand_total);
    expect(total).toMatchObject({ status: "stop", value: null });
    expect(total.reasons).toContain("readings_differ");
    expect(total.candidates.map((c) => [c.value.paise, c.readings])).toEqual([[70000, ["r1"]], [700000, ["r2"]]]);
    expect(total.candidates[0].located.status).toBe("located");
    expect(total.candidates[1].located.status).toBe("not_located");
  });

  it("compared after conversion: 2270-00 and ₹2,270.00 agree; SI 0042 and si0042 agree", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "SI", "0042"), line(80, "Date:", "12", "Nov", "2026"), line(100, "Grand", "Total", "₹2,270.00"))];
    const p = one([
      reading("r1", "anthropic", invoice({ grand_total: "2270-00", bill_number: "SI 0042", vendor_gstin: null })),
      reading("r2", "google", invoice({ grand_total: "₹2,270.00", bill_number: "si0042", vendor_gstin: null })),
    ], pages, undefined, paid(227000));
    expect(open(p.fields.grand_total)).toMatchObject({ status: "clean", value: rupees(227000) });
    expect(open(p.fields.bill_number).reasons).not.toContain("readings_differ");
    expect(open(p.fields.bill_number).candidates).toHaveLength(1);
  });

  it("dates are compared as dates: 12 Nov 2026 and 12-Nov-2026 agree; 14-Nov-2026 differs and stops", () => {
    const same = one([reading("r1", "anthropic", invoice()), reading("r2", "google", invoice({ bill_date: "12-Nov-2026" }))]);
    expect(open(same.fields.bill_date)).toMatchObject({ status: "clean", value: "2026-11-12" });
    const p = one([reading("r1", "anthropic", invoice()), reading("r2", "google", invoice({ bill_date: "14-Nov-2026" }))]);
    expect(open(p.fields.bill_date)).toMatchObject({ status: "stop", value: null });
    expect(open(p.fields.bill_date).reasons).toContain("readings_differ");
  });

  it("cross-family agreement alone never removes a stop; it shows 'Two readings agree' on a printed total that stops", () => {
    const missing = [page(line(20, "Courage", "Hardware"))]; // total not on the page: a stop
    const p = one([reading("r1", "anthropic", invoice()), reading("r2", "google", invoice())], missing);
    expect(open(p.fields.grand_total).status).toBe("stop");
    expect(open(p.fields.grand_total).signals["cross-family-agreement"]).toBe("pass");
    expect(p.twoReadingsAgree).toBe(true);
  });

  it("two readers of one family are one vote: no 'Two readings agree'", () => {
    const p = one([reading("r1", "anthropic", invoice()), reading("r2", "anthropic", invoice())], [page(line(20, "Courage", "Hardware"))]);
    expect(p.twoReadingsAgree).toBe(false);
  });

  it("'Two readings agree' never shows on a total that does not stop", () => {
    expect(one([reading("r1", "anthropic", invoice()), reading("r2", "google", invoice())]).twoReadingsAgree).toBe(false);
  });

  it("a field one reader could not read is filled by the other, like a single Reading", () => {
    const p = one([reading("r1", "anthropic", invoice({ grand_total: null })), reading("r2", "google", invoice())]);
    expect(open(p.fields.grand_total)).toMatchObject({ status: "clean", value: rupees(433100) });
  });

  it("vendors that differ never stop: the one found on the page is shown", () => {
    const p = one([reading("r1", "anthropic", invoice({ vendor_name: "Courage Hardwares Pvt" })), reading("r2", "google", invoice())]);
    expect(open(p.fields.vendor_name)).toMatchObject({ status: "clean", value: "Courage Hardware" });
  });

  it("is order-independent", () => {
    const rs = [
      reading("r1", "anthropic", invoice({ grand_total: "₹700.00" })),
      reading("r2", "google", invoice({ bill_date: "03/04/2026", vendor_name: "Courage Hardwares" })),
      reading("r3", "meta", invoice({ grand_total: null, bill_number: "CRG 0042" })),
    ];
    const base = fold({ readings: rs, pages: [printed], validators: all, today });
    for (const order of [[1, 0, 2], [2, 1, 0], [0, 2, 1]]) expect(fold({ readings: order.map((i) => rs[i]), pages: [printed], validators: all, today })).toEqual(base);
  });

  it("Readings that hold a different number of invoices stop every field", () => {
    const [first, second] = fold({ readings: [reading("r1", "anthropic", invoice(), invoice()), reading("r2", "google", invoice())], pages: [printed], validators: all, today });
    for (const p of [first, second]) for (const f of Object.values(p.fields)) expect(open(f).reasons).toContain("invoice_count_differs");
  });

  it("no Readings, no proposal", () => {
    expect(fold({ readings: [], pages: [printed], validators: all, today })).toEqual([]);
  });
});

describe("differing Readings (task 6.5)", () => {
  const provider = (inv: Invoice): Reading => ({ id: "claude-cli/opus/1", family: "anthropic", reader: "claude-cli", extraction: { invoices: [inv] } });
  const mine = (inv: Invoice): Reading => ({ id: "claude-code/gpt/1", family: "openai", reader: "your Claude Code", extraction: { invoices: [inv] } });
  const sevenHundred = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(80, "Date:", "12", "Nov", "2026"), line(100, "Grand", "Total", "₹700.00"))];

  it("each candidate is named by who read it: the provider's name, 'your Claude Code' for the Claimant's own", () => {
    const total = open(one([provider(invoice({ grand_total: "₹700.00" })), mine(invoice({ grand_total: "₹7,000.00" }))], sevenHundred).fields.grand_total);
    expect(total.candidates.map((c) => [c.value.paise, c.readers])).toEqual([[70000, ["claude-cli"]], [700000, ["your Claude Code"]]]);
    const same = open(one([provider(invoice()), mine(invoice())]).fields.bill_number);
    expect(same.candidates.map((c) => c.readers)).toEqual([["claude-cli", "your Claude Code"]]);
  });

  it.each([
    ["total", { grand_total: "₹4,331.00" }, { grand_total: "₹4,313.00" }, "grand_total"],
    ["date", { bill_date: "12 Nov 2026" }, { bill_date: "13 Nov 2026" }, "bill_date"],
    ["bill number", { bill_number: "CRG-0042" }, { bill_number: "CRG-0043" }, "bill_number"],
    ["GSTIN", { vendor_gstin: "29ABCDE1234F1ZW" }, { vendor_gstin: "29ABCDE1234F2ZW" }, "vendor_gstin"],
  ] as const)("a differing %s stops, and nothing is taken", (_, a, b, f) => {
    const field = open(one([provider(invoice(a)), mine(invoice(b))]).fields[f]);
    expect(field).toMatchObject({ status: "stop", value: null });
    expect(field.reasons).toContain("readings_differ");
    expect(field.candidates).toHaveLength(2);
  });

  it("a differing vendor never stops: the page's is shown, the other kept as a candidate (on record)", () => {
    const vendor = open(one([provider(invoice()), mine(invoice({ vendor_name: "Courage Hardwares Pvt" }))]).fields.vendor_name);
    expect(vendor).toMatchObject({ status: "clean", value: "Courage Hardware" });
    expect(vendor.candidates.map((c) => c.value)).toEqual(["Courage Hardware", "Courage Hardwares Pvt"]);
  });

  it("bill numbers compare ignoring spaces and case only: SI 0042 = si0042, INV/1/23 ≠ INV/12/3 (decisions round 3.3)", () => {
    const n = open(one([provider(invoice({ bill_number: "SI 0042" })), mine(invoice({ bill_number: "si0042" }))]).fields.bill_number);
    expect(n.reasons).not.toContain("readings_differ");
    expect(n.candidates).toHaveLength(1);
    const m = open(one([provider(invoice({ bill_number: "INV/1/23" })), mine(invoice({ bill_number: "INV/12/3" }))]).fields.bill_number);
    expect(m).toMatchObject({ status: "stop", value: null });
    expect(m.reasons).toContain("readings_differ");
  });

  it("a differing total with one candidate on the page: it is choice 1 and Enter takes it", () => {
    const total = open(one([mine(invoice({ grand_total: "₹7,000.00" })), provider(invoice({ grand_total: "₹700.00" }))], sevenHundred).fields.grand_total);
    expect(total.candidates.map((c) => c.value.paise)).toEqual([70000, 700000]);
    expect(total.choose).toBe(false);
  });

  it("a total found on the page counts only under a total label: a line item's amount is no default", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(80, "Date:", "12", "Nov", "2026"),
      line(90, "Drill", "bits", "₹700.00"), line(100, "Grand", "Total", "₹7,000.00"))];
    const total = open(one([provider(invoice({ grand_total: "₹700.00" })), mine(invoice({ grand_total: "₹7,100.00" }))], pages).fields.grand_total);
    expect(total.choose).toBe(true);
  });

  it("a differing total with one candidate equal to the Payment: it is choice 1, though not on the page", () => {
    const blank = [page(line(20, "Courage", "Hardware"))];
    const total = open(one([provider(invoice({ grand_total: "₹700.00" })), mine(invoice({ grand_total: "₹7,000.00" }))], blank, undefined, paid(700000)).fields.grand_total);
    expect(total.candidates.map((c) => c.value.paise)).toEqual([700000, 70000]);
    expect(total.choose).toBe(false);
  });

  it("a differing total with both or neither on the page or equal to the Payment: no default, 'Choose 1 or 2'", () => {
    const both = open(one([provider(invoice({ grand_total: "₹700.00" })), mine(invoice({ grand_total: "₹7,000.00" }))], sevenHundred, undefined, paid(700000)).fields.grand_total);
    expect(both.choose).toBe(true);
    const neither = open(one([provider(invoice({ grand_total: "₹800.00" })), mine(invoice({ grand_total: "₹8,000.00" }))], sevenHundred).fields.grand_total);
    expect(neither.choose).toBe(true);
  });

  it("only a differing total can leave Enter without a choice", () => {
    const p = one([provider(invoice({ bill_date: "12 Nov 2026", bill_number: "CRG-0042" })), mine(invoice({ bill_date: "13 Nov 2026", bill_number: "CRG-0043" }))]);
    for (const f of Object.values(p.fields)) expect(open(f).choose).toBe(false);
  });

  it("differing dates: the one nearest the Payment date first (review design §2.6)", () => {
    const date = open(one([provider(invoice({ bill_date: "02 Nov 2026" })), mine(invoice({ bill_date: "12 Nov 2026" }))], [printed], undefined, paid(433100, "2026-11-03")).fields.bill_date);
    expect(date.candidates.map((c) => c.value)).toEqual(["2026-11-02", "2026-11-12"]);
  });

  it("differing bill numbers: the one with an invoice label first (review design §2.6)", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(50, "Reference", "Number", "8830015527"), line(60, "Invoice", "No.", "CRG-0042"))];
    const n = open(one([provider(invoice({ bill_number: "8830015527", bill_number_label: "Reference Number" })), mine(invoice())], pages).fields.bill_number);
    expect(n.candidates.map((c) => c.value)).toEqual(["CRG-0042", "8830015527"]);
  });

  it("'Two readings agree' never on an agreeing date or bill number whose total does not stop", () => {
    const p = one([provider(invoice({ bill_date: "12 Nov 2026" })), mine(invoice({ bill_date: "12-Nov-2026" }))]);
    expect(open(p.fields.grand_total).status).toBe("clean");
    expect(p.twoReadingsAgree).toBe(false);
  });

  it("'Two readings agree' never on a Payment proof, though two families read its total alike", () => {
    const blank = [page(line(20, "Courage", "Hardware"))];
    const proofOf = invoice({ kind: "payment_confirmation", bill_number: null, bill_number_label: null });
    expect(one([provider(proofOf), mine(proofOf)], blank).twoReadingsAgree).toBe(false);
    expect(one([provider(invoice({ kind: "payment_confirmation" })), mine(invoice())], blank).twoReadingsAgree).toBe(false);
  });

  it("'Two readings agree' needs two known families: an unknown model's Reading is no second vote", () => {
    const blank = [page(line(20, "Courage", "Hardware"))];
    expect(one([provider(invoice()), { ...mine(invoice()), family: "unknown" }], blank).twoReadingsAgree).toBe(false);
    expect(one([provider(invoice()), mine(invoice())], blank).twoReadingsAgree).toBe(true);
  });
});

describe("configured validators", () => {
  it("only the configured ones run; a value not on the page still stops without them", () => {
    const p = fold({ readings: [reading("r1", "anthropic", invoice({ grand_total: "₹5,000.00" }))], pages: [printed], validators: [], today })[0];
    expect(open(p.fields.grand_total).signals).toEqual({});
    expect(open(p.fields.grand_total).status).toBe("stop");
  });
});

describe("confirmed fields", () => {
  it("a late Reading never overwrites a confirmed total; it stays only as history", () => {
    const p = one([reading("r1", "anthropic", invoice()), reading("r2", "google", invoice({ grand_total: "₹9,999.00" }))], [printed],
      [{ grand_total: rupees(433100) }]);
    expect(p.fields.grand_total).toEqual({ status: "confirmed", value: rupees(433100) });
    expect(open(p.fields.bill_date).status).toBe("clean"); // the rest still folds
  });

  it("over 500 random Reading sequences, confirmed fields never change and money stays integer paise", () => {
    let seed = 20261204;
    const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)];
    const totals = ["₹4,331.00", "2270-00", "₹700.00", "7,000", "1180.25", "₹1,23,456.7", "-50.00", "4,33l.OO", null];
    const dates = ["12 Nov 2026", "03/04/2026", "12/25/2026", "31/02/2026", "2026-11-14", null];
    const numbers = ["CRG-0042", "crg 0042", "SI-0042", null];
    const kinds = ["tax_invoice", "receipt", "handwritten_bill", "payment_confirmation", "other"] as const;
    const confirmed: Confirmed = { grand_total: rupees(118025), bill_date: "2026-11-12", bill_number: "CRG-0042" };
    const moneyIn = (f: FieldProposal<Money>) => f.status === "confirmed" ? [f.value] : [f.value, ...f.candidates.map((c) => c.value)];

    for (let run = 0; run < 500; run++) {
      const readings = Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => reading(`r${i}`, pick(["anthropic", "google", "meta"]),
        invoice({ kind: pick(kinds), grand_total: pick(totals), bill_date: pick(dates), bill_number: pick(numbers) })));
      const [p] = fold({ readings, pages: [printed], validators: all, confirmed: [confirmed], today });
      expect(p.fields.grand_total).toEqual({ status: "confirmed", value: confirmed.grand_total });
      expect(p.fields.bill_date).toEqual({ status: "confirmed", value: confirmed.bill_date });
      expect(p.fields.bill_number).toEqual({ status: "confirmed", value: confirmed.bill_number });
      const [free] = fold({ readings, pages: [printed], validators: all, today });
      for (const m of moneyIn(free.fields.grand_total)) if (m) expect(Number.isSafeInteger(m.paise) && m.paise > 0).toBe(true);
      if (free.fields.grand_total.status !== "confirmed" && free.fields.grand_total.value === null) expect(free.fields.grand_total.status).toBe("stop");
    }
  });
});

describe("labels on the page (review of 4 Dec 2026)", () => {
  const head = [line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(80, "Date:", "12", "Nov", "2026")];
  const bill = page(...head, line(100, "Sub", "Total", "₹4,000.00"), line(120, "GST", "18%", "₹720.00"), line(140, "Grand", "Total", "₹4,720.00"));
  const total = (rs: Reading[], pages = [bill]) => open(one(rs, pages, undefined, paid(472000)).fields.grand_total);

  it("the Grand Total under its label is clean", () => {
    expect(total([reading("r1", "anthropic", invoice({ grand_total: "₹4,720.00", vendor_gstin: null }))])).toMatchObject({ status: "clean", value: rupees(472000) });
  });

  it.each<[string, Partial<Invoice>]>([
    ["a sub-total read as the Grand Total", { grand_total: "₹4,000.00" }],
    ["a sub-total under its own label", { grand_total: "₹4,000.00", grand_total_label: "Sub Total" }],
    ["the tax read as Total", { grand_total: "₹720.00", grand_total_label: "Total" }],
    ["the tax under its own label", { grand_total: "₹720.00", grand_total_label: "GST 18%" }],
  ])("%s stops (label risk)", (_, fields) => {
    const t = total([reading("r1", "anthropic", invoice({ vendor_gstin: null, ...fields }))]);
    expect(t.status).toBe("stop");
    expect(t.reasons).toContain("label_risk");
  });

  it("two families agreeing on the sub-total still stop", () => {
    const t = total([reading("r1", "anthropic", invoice({ grand_total: "₹4,000.00", vendor_gstin: null })), reading("r2", "google", invoice({ grand_total: "4000.00", vendor_gstin: null }))]);
    expect(t.status).toBe("stop");
    expect(t.reasons).toContain("label_risk");
  });

  it("a quantity and a rate are not a total: Qty 4 331 is not ₹4,331", () => {
    const pages = [page(...head, line(100, "Qty", "4", "331"), line(140, "Total", "₹9,999.00"))];
    const t = total([reading("r1", "anthropic", invoice({ grand_total: "4,331", grand_total_label: "Total", vendor_gstin: null }))], pages);
    expect(t.status).toBe("stop");
    expect(t.reasons).toContain("label_risk");
  });

  const due = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(80, "Date:", "03/04/2026"), line(90, "Due", "Date:", "3", "May", "2026"), line(140, "Grand", "Total", "₹4,331.00"))];
  it.each([["Date"], ["Due Date"], [null]])("a bill date read off the Due Date line stops, the reader's label %s", (label) => {
    const d = open(one([reading("r1", "anthropic", invoice({ bill_date: "3 May 2026", bill_date_label: label, vendor_gstin: null }))], due).fields.bill_date);
    expect(d.status).toBe("stop");
    expect(d.reasons).toContain("label_risk");
  });

  it("an Order No. read as the Invoice No. stops", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Order", "No.", "ORD-7781"), line(80, "Date:", "12", "Nov", "2026"), line(140, "Grand", "Total", "₹4,331.00"))];
    const n = open(one([reading("r1", "anthropic", invoice({ bill_number: "ORD-7781", bill_number_label: "Invoice No.", vendor_gstin: null }))], pages).fields.bill_number);
    expect(n.status).toBe("stop");
    expect(n.reasons).toContain("label_risk");
  });

  it("an E-Way Bill No. is not the bill number", () => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "E-Way", "Bill", "No.", "381009876543"), line(80, "Date:", "12", "Nov", "2026"), line(140, "Grand", "Total", "₹4,331.00"))];
    const n = open(one([reading("r1", "anthropic", invoice({ bill_number: "381009876543", bill_number_label: "E-Way Bill No.", vendor_gstin: null }))], pages).fields.bill_number);
    expect(n.status).toBe("stop");
    expect(n.reasons).toContain("label_risk");
  });
});

describe("totals page-wide, dates and bill numbers by name (review round 3)", () => {
  const head = [at(20, "Courage", "Hardware"), at(60, "Invoice", "No.", "CRG-0042"), at(80, "Date:", "12", "Nov", "2026")];
  const total = (fields: Partial<Invoice>, ...lines: Word[][]) =>
    open(one([reading("r1", "anthropic", invoice({ vendor_gstin: null, grand_total: "₹4,720.00", ...fields }))], [page(...head, ...lines)], undefined, paid(472000)).fields.grand_total);
  const grand = at(140, "Grand", "Total", "₹4,720.00");

  it.each<[string, Partial<Invoice>, Word[][], string]>([
    ["a pre-tax Total before the Grand Total, read as the total", { grand_total: "₹4,000.00", grand_total_label: "Total" },
      [at(100, "Total", "₹4,000.00"), at(120, "CGST", "9%", "₹360.00"), grand], "several_totals"],
    ["Total, then Discount, then Net Amount: the Total read", { grand_total: "₹4,720.00", grand_total_label: "Total" },
      [at(100, "Total", "₹4,720.00"), at(120, "Discount", "₹720.00"), at(140, "Net", "Amount", "₹4,000.00")], "several_totals"],
    ["Grand Total printed twice, the smaller and last read", { grand_total: "₹4,270.00" },
      [at(100, "Grand", "Total", "₹4,720.00"), at(500, "Grand", "Total", "₹4,270.00")], "several_totals"],
    ["a Total header over one item, nothing to its left, with a Grand Total", { grand_total: "₹1,200.00", grand_total_label: "Total" },
      [at(100, [10, "Item"], [300, "Total"]), at(115, [300, "₹1,200.00"]), at(130, [10, "Bolt"]), grand], "several_totals"],
    ["two families agree on the pre-tax Total", { grand_total: "₹4,000.00", grand_total_label: "Total" },
      [at(100, "Total", "₹4,000.00"), grand], "several_totals"],
    ["Total Savings", { grand_total: "₹500.00", grand_total_label: "Total Savings" }, [at(100, "Total", "Savings", "₹500.00"), grand], "label_risk"],
    ["Total MRP", { grand_total: "₹5,220.00", grand_total_label: "Total MRP" }, [at(100, "Total", "MRP", "₹5,220.00"), grand], "label_risk"],
    ["Total Items", { grand_total: "5", grand_total_label: "Total Items" }, [at(100, "Total", "Items", "5"), grand], "label_risk"],
    ["Total Tendered", { grand_total: "₹5,000.00", grand_total_label: "Total Tendered" },
      [at(100, "Grand", "Total", "₹4,720.00"), at(120, "Total", "Tendered", "₹5,000.00"), at(140, "Change", "₹280.00")], "label_risk"],
    ["Amount Paid, an advance", { grand_total: "₹1,000.00", grand_total_label: "Amount Paid" },
      [at(100, "Grand", "Total", "₹4,720.00"), at(120, "Amount", "Paid", "₹1,000.00"), at(140, "Balance", "Due", "₹3,720.00")], "label_risk"],
    ["Total Due, with a previous balance", { grand_total: "₹6,720.00", grand_total_label: "Total Due" },
      [at(100, "Grand", "Total", "₹4,720.00"), at(120, "Previous", "Balance", "₹2,000.00"), at(140, "Total", "Due", "₹6,720.00")], "label_risk"],
    ["Total Payable Amount is not on the list", { grand_total: "4,720.00", grand_total_label: "Total Payable Amount" },
      [at(140, "Total", "Payable", "Amount", "4,720.00")], "label_risk"],
    ["a Total far left of an unrelated amount far right", { grand_total: "₹1,200.00", grand_total_label: "Total" },
      [at(100, [10, "Total"], [400, "₹1,200.00"])], "label_risk"],
    ["a Total header far above", { grand_total: "₹1,200.00", grand_total_label: "Total" },
      [at(100, [300, "Total"]), at(400, [300, "₹1,200.00"])], "label_risk"],
    ["a Total header over a column of item amounts", { grand_total: "₹1,200.00", grand_total_label: "Total" },
      [at(100, [10, "Item"], [300, "Total"]), at(115, [300, "₹1,200.00"]), at(130, [300, "₹3,520.00"])], "label_risk"],
    ["a Tally total row: the count read", { grand_total: "3", grand_total_label: "Total" },
      [at(140, [10, "Total"], [200, "3"], [230, "Nos"], [400, "₹4,720.00"])], "label_risk"],
    ["a Tally total row, close: the count read", { grand_total: "3", grand_total_label: "Total" }, [at(140, "Total", "3", "Nos", "₹4,720.00")], "label_risk"],
    ["a Tally total row, close: the amount read, an accepted over-stop", { grand_total: "₹4,720.00", grand_total_label: "Total" },
      [at(140, "Total", "3", "Nos", "₹4,720.00")], "label_risk"],
    ["a Tally HSN summary Total row: the taxable value read", { grand_total: "4,000.00", grand_total_label: "Total" },
      [at(140, [10, "Total"], [300, "₹4,720.00"]), at(200, [10, "HSN/SAC"], [100, "Taxable"], [200, "CGST"]), at(215, [10, "7318"], [100, "4,000.00"], [200, "360.00"]),
        at(230, [10, "Total"], [100, "4,000.00"], [200, "360.00"])], "label_risk"],
  ])("%s stops", (_, fields, lines, reason) => {
    const t = total(fields, ...lines);
    expect(t.status).toBe("stop");
    expect(t.reasons).toContain(reason);
  });

  it("two families agreeing on a pre-tax Total still stop", () => {
    const pages = [page(...head, at(100, "Total", "₹4,000.00"), grand)];
    const wrong = invoice({ grand_total: "₹4,000.00", grand_total_label: "Total", vendor_gstin: null });
    const t = open(one([reading("r1", "anthropic", wrong), reading("r2", "google", wrong)], pages).fields.grand_total);
    expect(t.status).toBe("stop");
    expect(t.reasons).toContain("several_totals");
  });

  it("a page subtotal labelled Total on page 1 is not the Total on page 2", () => {
    const pages = [page(...head, at(300, "Total", "₹2,000.00")), page(at(100, "Total", "₹4,720.00"))];
    const read = (v: string) => open(one([reading("r1", "anthropic", invoice({ grand_total: v, grand_total_label: "Total", vendor_gstin: null }))], pages, undefined, paid(472000)).fields.grand_total);
    expect(read("₹2,000.00").reasons).toContain("several_totals");
    expect(read("₹4,720.00")).toMatchObject({ status: "clean", value: rupees(472000) });
  });

  it.each<[string, Partial<Invoice>, Word[][]]>([
    ["the Grand Total after a pre-tax Total, largest and last", {}, [at(100, "Total", "₹4,000.00"), at(120, "CGST", "9%", "₹360.00"), grand]],
    ["Grand Total (₹)", { grand_total: "4,720.00", grand_total_label: "Grand Total (₹)" }, [at(140, "Grand", "Total", "(₹)", "4,720.00")]],
    ["Total Amount (INR)", { grand_total: "4,720.00", grand_total_label: "Total Amount (INR)" }, [at(140, "Total", "Amount", "(INR)", "4,720.00")]],
    ["TOTAL:", { grand_total: "4,720.00", grand_total_label: "TOTAL" }, [at(140, "TOTAL:", "4,720.00")]],
    ["Net Payable", { grand_total: "4,720.00", grand_total_label: "Net Payable" }, [at(140, "Net", "Payable", "4,720.00")]],
    ["Grand-Total read, Grand Total printed", { grand_total: "4,720.00", grand_total_label: "Grand-Total" }, [at(140, "Grand", "Total", "4,720.00")]],
    ["a Total Savings line does not count against the Grand Total", {}, [at(100, "Total", "Savings", "₹500.00"), grand]],
  ])("%s is clean", (_, fields, lines) => {
    expect(total(fields, ...lines)).toMatchObject({ status: "clean", reasons: [] });
  });

  const dated = (fields: Partial<Invoice>, ...lines: Word[][]) => open(one([reading("r1", "anthropic", invoice({ vendor_gstin: null, ...fields }))],
    [page(at(20, "Courage", "Hardware"), at(60, "Invoice", "No.", "CRG-0042"), ...lines, at(300, "Grand", "Total", "₹4,331.00"))]).fields.bill_date);
  const invoiceDate = at(80, "Invoice", "Date:", "12", "Nov", "2026");
  it.each<[string, Partial<Invoice>, Word[][]]>([
    ["Date of Supply", { bill_date: "01 Oct 2026", bill_date_label: "Date of Supply" }, [invoiceDate, at(100, "Date", "of", "Supply:", "01", "Oct", "2026")]],
    ["a Challan's Date read as Date", { bill_date: "01 Oct 2026", bill_date_label: "Date" }, [invoiceDate, at(100, "Challan", "No", "C-9", "Date:", "01", "Oct", "2026")]],
    ["PO Date", { bill_date: "01 Oct 2026", bill_date_label: "PO Date" }, [invoiceDate, at(100, "PO", "Date:", "01", "Oct", "2026")]],
    ["Payment Date", { bill_date: "01 Oct 2026", bill_date_label: "Payment Date" }, [invoiceDate, at(100, "Payment", "Date:", "01", "Oct", "2026")]],
    ["the buyer's order Dated (Tally)", { bill_date: "1-Oct-26", bill_date_label: "Dated" },
      [at(80, [10, "Invoice"], "No.", [300, "Dated"]), at(95, [300, "12-Nov-26"]), at(110, [10, "Buyer's"], "Order", "No.", [300, "Dated"]), at(125, [300, "1-Oct-26"])]],
    ["Valid Till", { bill_date: "01 Oct 2026", bill_date_label: "Valid Till" }, [invoiceDate, at(100, "Valid", "Till:", "01", "Oct", "2026")]],
    ["Printed On", { bill_date: "01 Oct 2026", bill_date_label: "Printed On" }, [invoiceDate, at(100, "Printed", "On:", "01", "Oct", "2026")]],
    ["a bare Date beside an Invoice Date", { bill_date: "01 Oct 2026", bill_date_label: "Date" }, [invoiceDate, at(100, "Date:", "01", "Oct", "2026")]],
  ])("a bill date under %s stops (label risk)", (_, fields, lines) => {
    const d = dated(fields, ...lines);
    expect(d.status).toBe("stop");
    expect(d.reasons).toContain("label_risk");
  });

  it("the Invoice Date is clean beside a Due Date", () => {
    expect(dated({ bill_date_label: "Invoice Date" }, invoiceDate, at(100, "Due", "Date:", "3", "Dec", "2026"))).toMatchObject({ status: "clean", value: "2026-11-12" });
  });

  const numbered = (fields: Partial<Invoice>, ...lines: Word[][]) => open(one([reading("r1", "anthropic", invoice({ vendor_gstin: null, ...fields }))],
    [page(at(20, "Courage", "Hardware"), at(80, "Date:", "12", "Nov", "2026"), ...lines, at(300, "Grand", "Total", "₹4,331.00"))]).fields.bill_number);
  it.each<[string, Partial<Invoice>, Word[][]]>([
    ["Proforma Invoice No.", { bill_number: "PI-9", bill_number_label: "Proforma Invoice No." }, [at(60, "Proforma", "Invoice", "No.", "PI-9")]],
    ["Against Invoice No. on a credit note", { bill_number: "CRG-0042", bill_number_label: "Against Invoice No." },
      [at(60, "Credit", "Note", "No.", "CN-1"), at(70, "Against", "Invoice", "No.", "CRG-0042")]],
    ["Original Invoice No.", { bill_number: "CRG-0042", bill_number_label: "Original Invoice No." }, [at(60, "Original", "Invoice", "No.", "CRG-0042")]],
    ["Challan Bill No.", { bill_number: "CH-991", bill_number_label: "Challan Bill No." }, [at(60, "Challan", "Bill", "No.", "CH-991")]],
    ["Debit Note against Bill No.", { bill_number: "DN-4", bill_number_label: "Debit Note Bill No." }, [at(60, "Debit", "Note", "Bill", "No.", "DN-4")]],
  ])("a bill number under %s stops (label risk)", (_, fields, lines) => {
    const n = numbered(fields, ...lines);
    expect(n.status).toBe("stop");
    expect(n.reasons).toContain("label_risk");
  });

  it("a receipt's own Bill No. stays clean (by design, owner question)", () => {
    const n = numbered({ kind: "receipt", bill_number: "B-12345", bill_number_label: "Bill No." }, at(60, "Receipt", "No.", "R-77"), at(70, "Bill", "No.", "B-12345"));
    expect(n).toMatchObject({ status: "clean", value: "B-12345" });
  });
});

describe("the fold's own plausibility, whatever validators are configured", () => {
  const dated = (printed: string, paidOn: string) => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(80, "Date:", ...printed.split(" ")), line(100, "Grand", "Total", "₹4,331.00"))];
    return open(fold({ readings: [reading("r1", "anthropic", invoice({ bill_date: printed, vendor_gstin: null }))], pages, validators: [], today, payment: paid(433100, paidOn) })[0].fields.bill_date);
  };
  it.each<[string, string | null, string | null]>([
    ["4 Dec 2026", "2026-12-04", null], // today
    ["5 Dec 2026", "2026-12-05", "implausible_date"], // after today
    ["13 Nov 2031", "2031-11-13", "implausible_date"],
    ["4 Jun 2025", "2025-06-04", null], // 18 months before today, not older
    ["3 Jun 2025", "2025-06-03", "implausible_date"],
    ["26/11/14", "2014-11-26", "implausible_date"],
    ["13/11/99", null, "unconverted"], // a two-digit year after this one: no date
  ])("%s", (printed, value, reason) => {
    const d = dated(printed, value ?? "2026-11-12"); // paid that day: only plausibility is under test
    expect(d.value).toBe(value);
    if (reason) expect(d).toMatchObject({ status: "stop" }), expect(d.reasons).toContain(reason);
    else expect(d).toMatchObject({ status: "clean", reasons: [] });
  });

  it.each<[string, string | null]>([
    ["₹0.00", "implausible_total"],
    ["₹10,00,00,000.00", null],
    ["₹10,00,00,000.01", "implausible_total"],
  ])("a total of %s", (printed, reason) => {
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(80, "Date:", "12", "Nov", "2026"), line(100, "Grand", "Total", printed))];
    const t = open(fold({ readings: [reading("r1", "anthropic", invoice({ grand_total: printed, vendor_gstin: null }))], pages, validators: [], today, payment: paid(10_00_00_000_00) })[0].fields.grand_total);
    if (reason) expect(t.status).toBe("stop"), expect(t.reasons).toContain(reason);
    else expect(t).toMatchObject({ status: "clean", reasons: [] });
  });

  it.each([["-"], ["Hard"], ["Co"]])("a vendor %s is not found on the page: whole words, at least 3 letters", (name) => {
    const v = open(one([reading("r1", "anthropic", invoice({ vendor_name: name }))]).fields.vendor_name);
    expect(v.status).toBe("stop");
    expect(v.reasons).toContain("not_located");
  });
});

describe("Readings as data", () => {
  it("duplicate Reading ids stop every field, whatever the order", () => {
    const a = reading("x", "anthropic", invoice({ bill_number: "crg-0042" })), b = reading("x", "google", invoice());
    const ab = fold({ readings: [a, b], pages: [printed], validators: all, today });
    expect(fold({ readings: [b, a], pages: [printed], validators: all, today })).toEqual(ab);
    for (const f of Object.values(ab[0].fields)) expect(open(f).reasons).toContain("duplicate_reading");
    expect(ab[0].twoReadingsAgree).toBe(false);
  });

  it("[] means nothing read: no Readings, or Readings with no invoices", () => {
    expect(fold({ readings: [reading("r1", "anthropic"), reading("r2", "google")], pages: [printed], validators: all, today })).toEqual([]);
  });

  it("a field confirmed as none stays none; a later Reading never proposes a value for it", () => {
    const p = one([reading("r1", "anthropic", invoice())], [printed], [{ vendor_gstin: null, bill_number: null }]);
    expect(p.fields.vendor_gstin).toEqual({ status: "confirmed", value: null });
    expect(p.fields.bill_number).toEqual({ status: "confirmed", value: null });
  });
});

describe("property: decoys on the page", () => {
  it("over 1,000 random bills with decoy totals, dates and labels, a clean field is one the whole page backs, and order never matters", () => {
    let seed = 20261205;
    const random = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
    const pick = <T,>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)];
    const maybe = () => random() < 0.4;
    const shuffle = <T,>(xs: readonly T[]) => xs.map((x) => [random(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
    const kinds = ["tax_invoice", "tax_invoice", "tax_invoice", "tax_invoice", "receipt", "handwritten_bill", "payment_confirmation", "other"] as const;
    const seen = { total: 0, date: 0, number: 0 };
    const yOf = (l: Located) => (l.status === "located" ? l.boxes[0].quad[0][1] : null);
    // the oracle's own word for a total label (design §3 "Readings"), whole label, currency words and brackets dropped
    const ALLOWED = ["grand total", "total amount", "net amount", "net payable", "amount payable", "invoice total", "total payable", "bill amount", "total"];
    const words = (label: string | null) => (label ?? "").toLowerCase().match(/[a-z]+/g)?.filter((w) => w !== "inr" && w !== "rs").join(" ") ?? "";
    const cell = (x: number, y: number, text: string): Word => ({ text, quad: [[x, y], [x + text.length * 6, y], [x + text.length * 6, y + 10], [x, y + 10]] });

    for (let run = 0; run < 1000; run++) {
      const grand = pick(["₹4,720.00", "₹4,720.00", "₹4,72O.00"]), dated = pick(["12 Nov 2026", "12 Nov 2026", "03/04/2026", "26/11/14", "13 Nov 2031", "15/10/2026"]);
      // total-labelled amounts in reading order, as the oracle sees them: [y, paise]
      const totals: [number, number][] = [];
      const lines: Word[][] = [
        line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "CRG-0042"), line(70, "Order", "No.", "ORD-7781"),
        line(80, "Invoice", "Date:", ...dated.split(" ")), line(90, "Due", "Date:", "3", "May", "2026"),
        // a column header Total over item amounts labels none of them
        [cell(10, 100, "Item"), cell(300, 100, "Total")], [cell(300, 115, "₹1,200.00")], [cell(300, 130, "₹2,800.00")],
      ];
      if (maybe()) lines.push(line(150, "Date", "of", "Supply:", "01", "Oct", "2026"));
      if (maybe()) lines.push(line(155, "PO", "Date:", "15/10/2026"));
      if (maybe()) lines.push(line(160, "Challan", "No", "C-9", "Date:", "1", "Oct", "2026"));
      if (maybe()) { lines.push(line(170, "Total", "₹4,000.00")); totals.push([170, 400000]); } // pre-tax
      if (maybe()) lines.push(line(180, "Total", "Savings", "₹500.00"));
      if (maybe()) { lines.push(line(190, "Discount", "₹720.00"), line(195, "Net", "Amount", "₹4,000.00")); totals.push([195, 400000]); }
      lines.push(line(200, "Grand", "Total", grand)); totals.push([200, 472000]);
      if (random() < 0.25) { lines.push(line(220, "Grand", "Total", "₹4,270.00")); totals.push([220, 427000]); }
      if (random() < 0.25) { lines.push(line(240, "Total", "4,000.00", "360.00")); totals.push([240, 400000]); } // a Tally HSN summary row
      const pages = [page(...lines)];
      const distinct = new Set(totals.map(([, v]) => v)), max = Math.max(...distinct), last = totals[totals.length - 1][1];
      const expected = distinct.size === 1 ? [...distinct][0] : max === last ? max : null;

      const readings = Array.from({ length: pick([1, 1, 1, 2, 3, 4]) }, (_, r) => reading(`r${r}`, pick(["anthropic", "google", "meta"]),
        ...Array.from({ length: pick([1, 1, 1, 1, 1, 1, 2, 0]) }, () => invoice({
          kind: pick(kinds), vendor_gstin: null,
          grand_total: pick(["₹4,720.00", "₹4,720.00", "₹4,720.00", "₹4,720.00", "₹4,720.00", "4720", "₹4,000.00", "₹720.00", "₹1,200.00", "₹500.00", "₹4,270.00", "360.00", "4,33l.OO", null]),
          grand_total_label: pick(["Grand Total", "Grand Total", "Grand Total", "Grand Total", "Grand Total", "Total", "Net Amount", "Total Savings", "Sub Total", "Discount", "GST", null]),
          bill_date: pick([dated, dated, dated, "3 May 2026", "01 Oct 2026", "15/10/2026", "1 Oct 2026", null]),
          bill_date_label: pick(["Invoice Date", "Invoice Date", "Date", "Date of Supply", "PO Date", "Due Date", null]),
          bill_number: pick(["CRG-0042", "CRG-0042", "ORD-7781", null]), bill_number_label: pick(["Invoice No.", "Invoice No.", "Order No.", null]),
        }))));
      // the matched Payment: none yet, the bill's own amount, a pre-tax amount, an Order this Bill completes, an Order or
      // a one-Bill Expense with room left
      const payment: FoldInput["payment"] = pick([null, paid(472000), paid(472000), paid(472000), paid(472000), paid(472000, "2026-11-25"), paid(400000),
        { ...paid(1000000), otherBills: rupees(528000) }, { ...paid(1000000), otherBills: rupees(0) }, { ...paid(1000000), otherBills: rupees(400000) }, paid(1000000)]);
      const input = { readings, pages, validators: all, today, payment };
      const out = fold(input);
      expect(fold({ ...input, readings: shuffle(readings) })).toEqual(out);
      const counts = new Set(readings.map((r) => r.extraction.invoices.length));

      out.forEach((p, i) => {
        const t = open(p.fields.grand_total), d = open(p.fields.bill_date), n = open(p.fields.bill_number);
        const mine = readings.flatMap((r) => (r.extraction.invoices[i] ? [r.extraction.invoices[i]] : []));
        if (t.status === "clean") {
          seen.total++;
          expect(p.kind).not.toBe("handwritten_bill");
          expect(p.kind).not.toBe("payment_confirmation"); // its Payment is not a second witness
          expect([...counts]).toEqual([1]); // one invoice in the document
          expect(payment).not.toBeNull();
          // the Payment is spent exactly: what it leaves after the other confirmed Bills is this total, no more
          const left = payment!.amount.paise - (payment!.otherBills?.paise ?? 0);
          expect(t.value!.paise).toBe(left);
          expect(t.value!.paise).toBe(expected); // the unique, or the largest and last, total-labelled amount on the page
          for (const r of mine) if (r.grand_total != null) expect(printedRupees(r.grand_total)?.paise).toBe(t.value!.paise);
          expect(mine.some((r) => r.grand_total != null && ALLOWED.includes(words(r.grand_total_label)))).toBe(true);
          expect(t.located).toMatchObject({ status: "located", exact: true, labelled: true });
        }
        if (d.status === "clean" && d.value !== null) {
          seen.date++;
          expect([...counts]).toEqual([1]); // one invoice in the document
          expect(p.kind).not.toBe("payment_confirmation"); // its Payment date is its own reading, no second witness
          // the page always has two date labels, so only a label naming the invoice or bill is clean
          expect(mine.some((r) => r.bill_date != null && /\b(invoice|inv|bill) dated?\b|\bdate of (invoice|bill)\b/.test(words(r.bill_date_label)))).toBe(true);
          expect(yOf(d.located)).toBe(80);
          expect(d.value >= "2025-06-04" && d.value <= today).toBe(true);
          expect(Math.abs(Date.parse(d.value) - Date.parse(payment!.date))).toBeLessThanOrEqual(10 * 86_400_000);
        }
        if (n.status === "clean" && n.value !== null && p.kind !== "payment_confirmation") {
          seen.number++;
          expect(yOf(n.located)).toBe(60);
        }
      });
    }
    expect(seen.total).toBeGreaterThan(10); // the clean side of each property was exercised
    expect(seen.date).toBeGreaterThan(10);
    expect(seen.number).toBeGreaterThan(10);
  });
});

describe("the Payment decides a clean total (redesign, owner Q42, 12 Dec 2026)", () => {
  // Round 4's wrong-clean layouts: each passed every page-label rule with a wrong total. Paid: the bill's true total.
  const head = [at(20, "Courage", "Hardware"), at(60, "Invoice", "No.", "CRG-0042"), at(80, "Invoice", "Date:", "12", "Nov", "2026")];
  const paid = { amount: rupees(472000), date: "2026-11-12" };
  const read = (fields: Partial<Invoice>, pages: Page[], payment: FoldInput["payment"] = paid) =>
    fold({ readings: [reading("r1", "anthropic", invoice({ vendor_gstin: null, bill_date_label: "Invoice Date", grand_total: "₹4,720.00", ...fields }))], pages, validators: all, today, payment })[0];

  it.each<[string, Partial<Invoice>, Page[]]>([
    ["A: a pre-tax Net Amount by its label, the Grand Total far across the row", { grand_total: "₹4,000.00", grand_total_label: "Net Amount" },
      [page(...head, at(140, [10, "Net"], "Amount", "₹4,000.00", [200, "Grand"], "Total", [520, "₹4,720.00"]))]],
    ["C: a Net Payable that includes a previous balance", { grand_total: "₹6,720.00", grand_total_label: "Net Payable" },
      [page(...head, at(100, "Grand", "Total", "₹4,720.00"), at(120, "Previous", "Balance", "₹2,000.00"), at(140, "Net", "Payable", "₹6,720.00"))]],
    ["D: an order summary on page 2", { grand_total: "₹9,440.00", grand_total_label: "Grand Total" },
      [page(...head, at(140, "Grand", "Total", "₹4,720.00")), page(at(20, "Order", "Summary"), at(40, "Grand", "Total", "₹9,440.00"))]],
  ])("%s: clean on the page, stops on the Payment", (_, fields, pages) => {
    const p = read(fields, pages);
    expect(open(p.fields.grand_total)).toMatchObject({ status: "stop" });
    expect(open(p.fields.grand_total).reasons).toEqual(["conflict"]); // the page alone passed it
  });

  const twoInvoices = [
    page(at(20, "Courage", "Hardware"), at(60, "Invoice", "No.", "CRG-0042"), at(80, "Invoice", "Date:", "12", "Nov", "2026"), at(140, "Grand", "Total", "₹2,360.00")),
    page(at(20, "Courage", "Hardware"), at(60, "Invoice", "No.", "CRG-0043"), at(80, "Invoice", "Date:", "12", "Nov", "2026"), at(140, "Grand", "Total", "₹4,720.00")),
  ];
  const second = invoice({ vendor_gstin: null, bill_number: "CRG-0043", bill_date_label: "Invoice Date", grand_total: "₹4,720.00" });
  it.each<[string, Partial<Invoice>]>([
    ["E: the first invoice gets the second's total", { grand_total: "₹4,720.00" }],
    ["F: both get the same total", { grand_total: "₹4,720.00", bill_number: "CRG-0043" }],
    ["each gets its own", { grand_total: "₹2,360.00" }],
  ])("%s: several invoices in one document always stop every total", (_, fields) => {
    const readings = [reading("r1", "anthropic", invoice({ vendor_gstin: null, bill_date_label: "Invoice Date", ...fields }), second)];
    const out = fold({ readings, pages: twoInvoices, validators: all, today, payment: { amount: rupees(708000), date: "2026-11-12", otherBills: rupees(0) } });
    expect(out).toHaveLength(2);
    for (const p of out) expect(open(p.fields.grand_total).reasons).toContain("several_invoices");
  });

  const bill = [page(...head, at(140, "Grand", "Total", "₹4,720.00"))];
  it("the Grand Total equal to the Payment is clean", () => {
    expect(open(read({}, bill).fields.grand_total)).toMatchObject({ status: "clean", value: rupees(472000), reasons: [] });
  });

  it("no Payment matched yet: the total and the date stop (invoice-first bills get one look)", () => {
    const r = reading("r1", "anthropic", invoice({ vendor_gstin: null, bill_date_label: "Invoice Date", grand_total: "₹4,720.00" }));
    for (const p of [fold({ readings: [r], pages: bill, validators: all, today })[0], read({}, bill, null)]) {
      expect(open(p.fields.grand_total)).toMatchObject({ status: "stop", reasons: ["no_payment"] });
      expect(open(p.fields.bill_date)).toMatchObject({ status: "stop", reasons: ["no_payment"] });
      expect(open(p.fields.bill_number).status).toBe("clean"); // only total and date compare with the Payment
    }
  });

  it("a total that differs from the Payment by a paisa stops", () => {
    expect(open(read({}, bill, { ...paid, amount: rupees(471999) }).fields.grand_total).reasons).toEqual(["conflict"]);
  });

  it("an Order: the confirmed Bills and this total sum exactly to the Payment is clean; room left or too much stops", () => {
    const order = (other: number) => open(read({}, bill, { amount: rupees(1000000), date: "2026-11-12", otherBills: rupees(other) }).fields.grand_total);
    expect(order(0).reasons).toEqual(["conflict"]); // ₹4,720.00 of a ₹10,000.00 Payment: room left
    expect(order(527999).reasons).toEqual(["conflict"]);
    expect(order(528000)).toMatchObject({ status: "clean", reasons: [] }); // ₹5,280.00 + ₹4,720.00 = the Payment
    expect(order(528001).reasons).toEqual(["conflict"]);
  });

  it("a one-Bill Expense: otherBills ₹0.00 is the same as none, the total must equal the Payment", () => {
    expect(open(read({}, bill, { ...paid, otherBills: rupees(0) }).fields.grand_total)).toMatchObject({ status: "clean", reasons: [] });
    expect(open(read({}, bill, { amount: rupees(1000000), date: "2026-11-12" }).fields.grand_total).reasons).toEqual(["conflict"]);
  });

  it("one Reader calling it a Payment proof is enough: total and date stop even when the kinds disagree", () => {
    const both = fold({ readings: [
      reading("r1", "anthropic", invoice({ vendor_gstin: null, bill_date_label: "Invoice Date", grand_total: "₹4,720.00", kind: "payment_confirmation" })),
      reading("r2", "openai", invoice({ vendor_gstin: null, bill_date_label: "Invoice Date", grand_total: "₹4,720.00", kind: "tax_invoice" })),
    ], pages: bill, validators: all, today, payment: paid })[0];
    expect(open(both.fields.grand_total).reasons).toContain("no_payment");
    expect(open(both.fields.bill_date).reasons).toContain("no_payment");
  });

  it("a negative otherBills never balances a total above the Payment", () => {
    const p = read({}, bill, { amount: rupees(372000), date: "2026-11-12", otherBills: rupees(-100000) });
    expect(open(p.fields.grand_total)).toMatchObject({ status: "stop", reasons: ["conflict"] });
  });

  it("a Payment proof's total and date stop even equal to the Payment: its Payment comes from its own reading, no second witness", () => {
    const p = read({ kind: "payment_confirmation" }, bill);
    expect(open(p.fields.grand_total)).toMatchObject({ status: "stop", value: rupees(472000), reasons: ["no_payment"] });
    expect(open(p.fields.bill_date)).toMatchObject({ status: "stop", reasons: ["no_payment"] });
  });

  it.each<[string, string | null]>([
    ["2026-11-02", null], ["2026-11-22", null], ["2026-11-01", "conflict"], ["2026-11-23", "conflict"],
  ])("a bill date with the Payment on %s", (date, reason) => {
    const d = open(read({}, bill, { ...paid, date }).fields.bill_date);
    if (reason) expect(d.reasons).toEqual([reason]);
    else expect(d).toMatchObject({ status: "clean", reasons: [] });
  });

  it.each(["", "garbage", "12/11/2026", "2026-02-30"])("a Payment date that is not an ISO day (%j) stops the bill date; month-first is never guessed", (date) => {
    // dated 4 Dec 2026: "12/11/2026" read month-first is 11 Dec, a week away, so only refusing it stops
    const dec = [page(at(20, "Courage", "Hardware"), at(60, "Invoice", "No.", "CRG-0042"), at(80, "Invoice", "Date:", "4", "Dec", "2026"), at(140, "Grand", "Total", "₹4,720.00"))];
    const d = open(read({ bill_date: "4 Dec 2026" }, dec, { ...paid, date }).fields.bill_date);
    expect(d).toMatchObject({ status: "stop", value: "2026-12-04", reasons: ["conflict"] });
    expect(open(read({ bill_date: "4 Dec 2026" }, dec, { ...paid, date: "2026-12-01" }).fields.bill_date).status).toBe("clean");
  });

  it("several invoices in one document stop every date too, not only the total", () => {
    const readings = [reading("r1", "anthropic", invoice({ vendor_gstin: null, bill_date_label: "Invoice Date", grand_total: "₹2,360.00" }), second)];
    const out = fold({ readings, pages: twoInvoices, validators: all, today, payment: { amount: rupees(708000), date: "2026-11-12" } });
    for (const p of out) expect(open(p.fields.bill_date).reasons).toContain("several_invoices");
  });

  it("agreeing with the Payment never clears a page stop", () => {
    const t = open(read({ grand_total: "₹4,720.00", grand_total_label: "Total" },
      [page(...head, at(100, "Grand", "Total", "₹4,720.00"), at(120, "Total", "₹4,720.00"))]).fields.grand_total);
    expect(t.reasons).toEqual(["several_totals"]);
  });
});

// Not this branch (3.2b's other parts; src/books, migrations and Intake are owned elsewhere).
describe("Readings store and wiring (3.2b)", () => {
  it.todo('Readings table: "store each extractor\'s result for a document as an append-only Reading recording the extractor name, model, version, whether it was pulled or pushed and by whom" (document-intake, Readings and proposals)');
  it.todo('"treat a repeated submission from the same extractor version as the same Reading": unique on (document, extractor name, model, version) (design §3)');
  it.todo('Books ReviseExtraction: "Books accepts a revised extraction for a document and updates only unconfirmed fields" (ADR 0006)');
  it.todo('"a value the Claimant confirmed, or a Bill on a submitted Claim, MUST NOT change" (document-intake): a Bill on a submitted Claim passes all its fields as confirmed');
  it.todo('"Reading arrives while the Bill is open": "the values on screen stay as they are" and "that field becomes a stop before the Bill can be confirmed" (review UI over this fold)');
});

describe("model family (design §3 \"Readings\"): from the reader's name and its self-declared model", () => {
  it.each([
    ["claude-cli", "claude-opus-5-5", "anthropic"],
    ["claude-cli", "opus", "anthropic"],
    ["claude-code", "claude-sonnet-5", "anthropic"],
    ["claude-code", "Claude Opus 5.5", "anthropic"],
    ["claude-code", "gpt-5.2", "openai"],
    ["claude-code", "o4-mini", "openai"],
    ["claude-code", "gemini-3-pro", "google"],
    ["claude-code", "glm-5", "unknown"],
    ["claude-code", "", "unknown"],
    ["canned", "none", "unknown"],
  ])("%s %s is %s", (name, model, family) => {
    expect(familyOf({ name, model })).toBe(family);
  });
});
