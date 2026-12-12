import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canned } from "../src/reading/canned";
import type { ExtractResult, RawExtraction } from "../src/reading/extractor";
import { locate } from "../src/reading/locator";
import { pageText } from "../src/reading/page-text";
import { pdfiumTextLayer } from "../src/reading/pdfium-text-layer";
import { compare, score, table, type Scores } from "./gate";

// The gold-set gate (task 3.2k, ADR 0007 swap rule), over a fictional gold set of two text PDFs.
const gold = fileURLToPath(new URL("../test/fixtures/evals/gold", import.meta.url));

type Invoice = RawExtraction["invoices"][number];
const read = (...invoices: Invoice[]): ExtractResult => ({ status: "read", extraction: { invoices } });
const courage: Invoice = {
  kind: "tax_invoice", vendor_name: "Courage Hardware", vendor_gstin: "29ABCDE1234F1ZW", bill_number: "INV-0042",
  bill_number_label: "Invoice No", bill_date: "12/11/2026", bill_date_label: "Date", grand_total: "4,331.00", grand_total_label: "Grand Total",
};
const dexter: Invoice = {
  kind: "receipt", vendor_name: "Dexter Lab Supplies", vendor_gstin: null, bill_number: "77",
  bill_number_label: "Bill No", bill_date: "03-12-2026", bill_date_label: "Date", grand_total: "250.00", grand_total_label: "Total",
};
// Bills are read in folder order: courage-hardware, then dexter-lab.
const combination = (...results: [ExtractResult, ...ExtractResult[]]) => ({ pageText: pageText([pdfiumTextLayer()]), extractor: canned(...results), locate });

describe("score", () => {
  it("counts a right reading located in full as value right and box right on every field", async () => {
    const s = await score(gold, combination(read(courage), read(dexter)));
    expect(s.grand_total).toEqual({ invoices: 2, value: 2, boxes: 2, box: 2, not_located: 0, wrong: 0 });
    expect(s.vendor_gstin).toEqual({ invoices: 2, value: 2, boxes: 1, box: 1, not_located: 0, wrong: 0 });
    expect(s.kind).toEqual({ invoices: 2, value: 2, boxes: 0, box: 0, not_located: 0, wrong: 0 });
    expect(s.vendor_name.value).toBe(2);
  });

  it("scores a sliver as wrong, never as box right", async () => {
    const sliver: typeof locate = (invoice, pages) => {
      const found = locate(invoice, pages);
      const t = found.grand_total;
      if (t.status === "located") {
        const [[x0, y0], , [, y1]] = t.boxes[0].quad;
        found.grand_total = { ...t, boxes: [{ page: 0, quad: [[x0, y0], [x0 + 5, y0], [x0 + 5, y1], [x0, y1]] }] };
      }
      return found;
    };
    const s = await score(gold, { ...combination(read(courage), read(dexter)), locate: sliver });
    expect(s.grand_total).toMatchObject({ box: 0, wrong: 2 });
  });

  it("counts a wrong value, a value not located, and a box drawn for a value that is not printed", async () => {
    const s = await score(gold, combination(
      read({ ...courage, grand_total: "4,331.50", bill_number: "INV-9999" }),
      read({ ...dexter, vendor_gstin: "77" }), // the bill number, boxed as a GSTIN the bill does not print
    ));
    expect(s.grand_total).toMatchObject({ value: 1, box: 1, not_located: 1, wrong: 0 });
    expect(s.bill_number).toMatchObject({ value: 1, box: 1, not_located: 1 });
    expect(s.vendor_gstin).toMatchObject({ value: 1, boxes: 1, box: 1, wrong: 1 });
  });

  it("scores a bill the reader could not read as wrong and not located", async () => {
    const s = await score(gold, combination(read(courage), { status: "unavailable", reason: "quota" }));
    expect(s.bill_date).toMatchObject({ invoices: 2, value: 1, box: 1, not_located: 1 });
  });
});

describe("table and compare", () => {
  it("prints aggregates only, never a bill's values", async () => {
    const out = table(await score(gold, combination(read(courage), read(dexter))));
    for (const value of ["Courage", "Dexter", "4,331", "250", "29ABCDE", "INV-0042", "12/11/2026", "courage-hardware"]) expect(out).not.toContain(value);
    expect(out).toMatch(/grand_total\s+2\s+2\s+2\s+2\s+0\s+0/);
  });

  it("fails a candidate below the baseline on any field, and a gold set that changed size", async () => {
    const base = await score(gold, combination(read(courage), read(dexter)));
    expect(compare(base, base)).toEqual([]);
    const worse: Scores = { ...base, bill_date: { ...base.bill_date, box: 1, not_located: 1 }, kind: { ...base.kind, value: 1 } };
    expect(compare(worse, base)).toEqual(["kind: value right 1 < 2", "bill_date: box right 1 < 2"]);
    expect(compare({ ...base, grand_total: { ...base.grand_total, box: 1, wrong: 1 } }, base)).toEqual(["grand_total: box right 1 < 2", "grand_total: wrong 1 > 0"]);
    expect(compare({ ...base, kind: { ...base.kind, invoices: 3 } }, base)).toEqual(["kind: the gold set has 3 invoices, the baseline 2; record the current combination again"]);
  });
});
