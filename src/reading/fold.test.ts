import { describe, expect, it } from "vitest";
import type { Money } from "../money/money";
import type { RawExtraction } from "./extractor";
import { fold, printedDate, type Confirmed, type FieldProposal, type Reading } from "./fold";
import { printedRupees } from "./locator";
import type { Page, Word } from "./page-text";
import { defaultValidatorConfig, validatorsFrom } from "./validators";

// The Readings fold (design §3 "Readings", task 3.2a): Readings so far + PageText pages + configured validators +
// what the Claimant confirmed → the proposal, per field: converted value, boxes, signals, clean or a stop and why.

type Invoice = RawExtraction["invoices"][number];
const rupees = (paise: number): Money => ({ paise, currency: "INR" });
const all = validatorsFrom(defaultValidatorConfig);

/** One line of words at height y, laid left to right, 6 points a character. */
function line(y: number, ...texts: string[]): Word[] {
  let x = 10;
  return texts.map((text) => {
    const w: Word = { text, quad: [[x, y], [x + text.length * 6, y], [x + text.length * 6, y + 10], [x, y + 10]] };
    x += text.length * 6 + 6;
    return w;
  });
}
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
const reading = (id: string, family: string, ...invoices: Invoice[]): Reading => ({ id, family, extraction: { invoices } });

const one = (readings: Reading[], pages: Page[] = [printed], confirmed?: Confirmed[]) => {
  const [proposal] = fold({ readings, pages, validators: all, confirmed });
  return proposal;
};
function open<F extends FieldProposal<any>>(f: F): Exclude<F, { status: "confirmed" }> {
  if (f.status === "confirmed") throw new Error("expected an unconfirmed field");
  return f as Exclude<F, { status: "confirmed" }>;
}

describe("conversion of printed values", () => {
  it.each<[string, number | null]>([
    ["2270-00", 227000], // handwritten: ₹2,270.00 (design §3; intake "Printed values converted by Dues")
    ["₹2,270.00", 227000],
    ["₹1,23,456.70", 12345670],
    ["Rs. 4,331.00/-", 433100],
    ["INR 500", 50000],
    ["₹ 1180.25", 118025],
    ["-500.00", null], // a deduction or a credit, never the total
    ["4,3310", null], // short or mixed groups are not an amount
    ["1O0.00", null], // no look-alike folding when converting: that would be a guess
    ["", null],
  ])("%s → %s paise", (text, paise) => {
    expect(printedRupees(text)?.paise ?? null).toBe(paise);
  });

  it.each<[string, { iso: string; monthFirst: boolean }[]]>([
    ["14-Nov-2026", [{ iso: "2026-11-14", monthFirst: false }]],
    ["17 November 2026", [{ iso: "2026-11-17", monthFirst: false }]],
    ["14th Nov 2026", [{ iso: "2026-11-14", monthFirst: false }]],
    ["Nov 14, 2026", [{ iso: "2026-11-14", monthFirst: false }]],
    ["14-Nov-26", [{ iso: "2026-11-14", monthFirst: false }]],
    ["2026-11-14", [{ iso: "2026-11-14", monthFirst: false }]],
    ["13/11/26", [{ iso: "2026-11-13", monthFirst: false }]],
    ["13 / 04 / 2026", [{ iso: "2026-04-13", monthFirst: false }]],
    ["04.04.2026", [{ iso: "2026-04-04", monthFirst: false }]],
    // day-first is the Indian reading; month-first is listed, never chosen
    ["03/04/2026", [{ iso: "2026-04-03", monthFirst: false }, { iso: "2026-03-04", monthFirst: true }]],
    ["12/11/2026 10:32 AM", [{ iso: "2026-11-12", monthFirst: false }, { iso: "2026-12-11", monthFirst: true }]],
    // a month-first receipt: only the month-first reading is a date
    ["12/25/2026", [{ iso: "2026-12-25", monthFirst: true }]],
    ["31/02/2026", []],
    ["Nov 2026", []],
    ["yesterday", []],
  ])("%s", (text, dates) => {
    expect(printedDate(text)).toEqual(dates);
  });
});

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
    const pages = [page(line(20, "Courage", "Hardware"), line(60, "Invoice", "No.", "SI", "0042"), line(80, "Date:", "12", "Nov", "2026"), line(100, "Total", "₹2,270.00"))];
    const p = one([
      reading("r1", "anthropic", invoice({ grand_total: "2270-00", bill_number: "SI 0042", vendor_gstin: null })),
      reading("r2", "google", invoice({ grand_total: "₹2,270.00", bill_number: "si0042", vendor_gstin: null })),
    ], pages);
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
    const base = fold({ readings: rs, pages: [printed], validators: all });
    for (const order of [[1, 0, 2], [2, 1, 0], [0, 2, 1]]) expect(fold({ readings: order.map((i) => rs[i]), pages: [printed], validators: all })).toEqual(base);
  });

  it("Readings that hold a different number of invoices stop every field", () => {
    const [first, second] = fold({ readings: [reading("r1", "anthropic", invoice(), invoice()), reading("r2", "google", invoice())], pages: [printed], validators: all });
    for (const p of [first, second]) for (const f of Object.values(p.fields)) expect(open(f).reasons).toContain("invoice_count_differs");
  });

  it("no Readings, no proposal", () => {
    expect(fold({ readings: [], pages: [printed], validators: all })).toEqual([]);
  });
});

describe("configured validators", () => {
  it("only the configured ones run; a value not on the page still stops without them", () => {
    const p = fold({ readings: [reading("r1", "anthropic", invoice({ grand_total: "₹5,000.00" }))], pages: [printed], validators: [] })[0];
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
      const [p] = fold({ readings, pages: [printed], validators: all, confirmed: [confirmed] });
      expect(p.fields.grand_total).toEqual({ status: "confirmed", value: confirmed.grand_total });
      expect(p.fields.bill_date).toEqual({ status: "confirmed", value: confirmed.bill_date });
      expect(p.fields.bill_number).toEqual({ status: "confirmed", value: confirmed.bill_number });
      const [free] = fold({ readings, pages: [printed], validators: all });
      for (const m of moneyIn(free.fields.grand_total)) if (m) expect(Number.isSafeInteger(m.paise) && m.paise > 0).toBe(true);
      if (free.fields.grand_total.status !== "confirmed" && free.fields.grand_total.value === null) expect(free.fields.grand_total.status).toBe("stop");
    }
  });
});

// Not this branch (3.2b's other parts; src/books, migrations and Intake are owned elsewhere).
describe("Readings store and wiring (3.2b)", () => {
  it.todo('Readings table: "store each extractor\'s result for a document as an append-only Reading recording the extractor name, model, version, whether it was pulled or pushed and by whom" (document-intake, Readings and proposals)');
  it.todo('"treat a repeated submission from the same extractor version as the same Reading": unique on (document, extractor name, model, version) (design §3)');
  it.todo('Books ReviseExtraction: "Books accepts a revised extraction for a document and updates only unconfirmed fields" (ADR 0006)');
  it.todo('"a value the Claimant confirmed, or a Bill on a submitted Claim, MUST NOT change" (document-intake): a Bill on a submitted Claim passes all its fields as confirmed');
  it.todo('Intake wiring: the claude-cli Reading is stored with family "anthropic"; a Claude Code Reading\'s family comes from its self-declared model ("Model name is self-declared": one Claimant, one family, one vote)');
  it.todo('"Reading arrives while the Bill is open": "the values on screen stay as they are" and "that field becomes a stop before the Bill can be confirmed" (review UI over this fold)');
});
