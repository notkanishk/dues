import { describe, expect, it } from "vitest";
import type { RawExtraction } from "@/src/reading/extractor";
import { foldFile } from "@/src/reading/fold";
import type { Page, Word } from "@/src/reading/page-text";
import type { FieldKey } from "./bill-review";
import { differsAt, readFields } from "./reading";

// A real Bill's fields as bill review shows them (brief 28 Dec, gap 1): Books' values and confirms, with the fold over the
// file's stored Readings and page text for where each was found, the doubt, and the choices. Invented shop, cartoon names.

const w = (text: string, x: number, y: number): Word => ({ text, quad: [[x, y], [x + text.length * 6, y], [x + text.length * 6, y + 10], [x, y + 10]] });
const page: Page = {
  width: 600, height: 800, source: { name: "canned", model: "cartoon", version: "1" },
  words: [
    w("Courage", 10, 20), w("Hardware", 70, 20),
    w("GSTIN:", 10, 40), w("29ABCDE1234F1ZX", 60, 40),
    w("Invoice", 10, 60), w("No.", 60, 60), w("CRG-0042", 90, 60),
    w("Date:", 10, 80), w("03/04/2026", 60, 80),
    w("Grand", 10, 100), w("Total", 50, 100), w("₹4,331.00", 86, 100),
  ],
};
const invoice: RawExtraction["invoices"][number] = {
  kind: "tax_invoice", vendor_name: "Courage Hardware", vendor_gstin: "29ABCDE1234F1ZX", bill_number: "CRG-0042", bill_number_label: "Invoice No.",
  bill_date: "03/04/2026", bill_date_label: "Date", grand_total: "₹4,331.00", grand_total_label: "Grand Total",
};
const [proposal] = foldFile({ readings: [{ id: "r1", extraction: { invoices: [invoice] } }], pages: [page], today: "2026-12-28", payment: { amount: { paise: 433100, currency: "INR" }, date: "2026-04-03" } });
const values = { total: { paise: 433100, currency: "INR" as const }, date: "2026-04-03", billNo: "CRG-0042", vendor: "Courage Hardware", gstin: "29ABCDE1234F1ZX" };
const base = { values, confirmed: [] as FieldKey[], required: (k: FieldKey) => k !== "gstin", differs: false, proposal, pages: [page] };

describe("a real Bill's fields from its Readings", () => {
  it("a value read and found on the page has its box (percent of the page, pages from 1); clean is on the page, a failed check is Check this", () => {
    const f = readFields(base);
    expect(f.total).toMatchObject({ state: "located", value: values.total, box: { page: 1, rect: [14.33, 12.5, 9, 1.25] }, candidates: null, differs: false });
    expect(f.gstin).toMatchObject({ state: "check", box: { page: 1 } }); // the check digit fails
  });

  it("an ambiguous date read gives both dates to choose from, each where it is printed", () => {
    const f = readFields(base);
    expect(f.date.state).toBe("check");
    expect(f.date.candidates?.map((c) => [c.value, c.text, c.box.page])).toEqual([["2026-04-03", "3 Apr 2026", 1], ["2026-03-04", "4 Mar 2026", 1]]);
    expect(readFields({ ...base, confirmed: ["date"] }).date.candidates).toBeNull(); // a confirmed date is no longer a choice
  });

  it("a value that is not what the document gives: no box, the printed one kept; marked differs only where the Bill differs", () => {
    const typed = { ...values, billNo: "CRG-0043" };
    const f = readFields({ ...base, values: typed, confirmed: ["billNo"], differs: true });
    expect(f.billNo).toMatchObject({ state: "unlocated", box: null, printedBox: { page: 1 }, differs: true });
    expect(f.total.differs).toBe(false);
    expect(differsAt(typed, proposal, [page])).toEqual(["billNo"]);
    expect(differsAt({ ...typed, date: "2026-03-04" }, proposal, [page])).toEqual(["billNo"]); // a date the document could mean is no difference
    expect(readFields({ ...base, values: typed }).billNo.differs).toBe(false); // the Bill holds no difference: none drawn
  });

  it("no Readings, or no page text: values stand, nothing is drawn", () => {
    const f = readFields({ ...base, proposal: undefined, pages: [] });
    expect(f.total).toMatchObject({ state: "unlocated", box: null, printedBox: null, candidates: null });
    expect(readFields({ ...base, values: { ...values, gstin: null } }).gstin).toMatchObject({ state: "missing", value: null });
  });

  it("fix round 2: nothing read is no field to name, never every filled one; a held difference marks no field", () => {
    expect(differsAt({ ...values, gstin: null }, undefined, [page])).toBeNull();
    const f = readFields({ ...base, proposal: undefined, differs: true });
    expect(Object.values(f).some((x) => x.differs)).toBe(false);
  });

  it("fix round 2: with page text, only a value found on the page is one the document gives", () => {
    // the reader gave a bill number the page doesn't print (not located): kept, it still differs from the document
    const [offPage] = foldFile({ readings: [{ id: "r1", extraction: { invoices: [{ ...invoice, bill_number: "CRG-0099" }] } }], pages: [page], today: "2026-12-28", payment: null });
    const typed = { ...values, billNo: "CRG-0099" };
    expect(differsAt(typed, offPage, [page])).toEqual(["billNo"]);
    expect(differsAt(typed, offPage, [])).toEqual([]); // no page text: the Readings alone say what the document gives
  });

  it("fix round 3, item C: a value equal to a Reading's that was not located shows no Differs; only the auto-clear asks for a located one", () => {
    const [offPage] = foldFile({ readings: [{ id: "r1", extraction: { invoices: [{ ...invoice, bill_number: "CRG-0099" }] } }], pages: [page], today: "2026-12-28", payment: null });
    const typed = { ...values, billNo: "CRG-0099" };
    expect(readFields({ ...base, values: typed, differs: true, proposal: offPage }).billNo.differs).toBe(false);
    expect(differsAt(typed, offPage, [page])).toEqual(["billNo"]); // the clear still waits for a located one
  });
});
