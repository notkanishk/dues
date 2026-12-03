import { describe, expect, it } from "vitest";
import type { RawExtraction } from "./extractor";
import { locate, type Located } from "./locator";
import type { Page, Quad, Word } from "./page-text";

// The Locator (design §3a, task 3.2g): a table of fictional pages and invoices to boxes.
// Fictional layout: each character 6 pt wide, words 12 pt tall, a 6 pt gap between words, lines start at x 10.
// So on a line at y, the words "Total" "4" "331" "00" sit at x 10-40, 46-52, 58-76, 82-94.

const source = { name: "canned", model: "cartoon", version: "1" };
const rect = (x0: number, y0: number, x1: number, y1: number): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

function line(y: number, ...texts: string[]): Word[] {
  let x = 10;
  return texts.map((text) => { const w = { text, quad: rect(x, y, x + 6 * text.length, y + 12) }; x += 6 * text.length + 6; return w; });
}
const page = (...lines: Word[][]): Page => ({ width: 300, height: 400, source, words: lines.flat() });

type Invoice = RawExtraction["invoices"][number];
const invoice = (fields: Partial<Invoice>): Invoice => ({
  kind: "tax_invoice", vendor_name: "Courage Hardware", vendor_gstin: null, bill_number: null, bill_number_label: null,
  bill_date: null, bill_date_label: null, grand_total: null, grand_total_label: null, ...fields,
});
const at = (x0: number, y0: number, x1: number, y1: number, pageIndex = 0): Located =>
  ({ status: "located", boxes: [{ page: pageIndex, quad: rect(x0, y0, x1, y1) }], source });
const no: Located = { status: "not_located" };

describe("locate: amounts", () => {
  it.each<[string, Partial<Invoice>, Page[], Located]>([
    ["a handwritten total split into words gives one box over all of them",
      { grand_total: "4331-00", grand_total_label: "Total" }, [page(line(100, "Total", "4", "331", "00"))], at(46, 100, 94, 112)],
    ["rupees and paise in separate columns give one box",
      { grand_total: "4,331.00" }, [page(line(100, "Grand", "Total", "4,331", ".00"))], at(82, 100, 136, 112)],
    ["a partial digit match is not a match: the 4 is missing from the page",
      { grand_total: "4,331.00" }, [page(line(100, "Total", "331", "00"))], no],
    ["a partial digit match is not a match: the value is only the end of a printed number",
      { grand_total: "331.00" }, [page(line(100, "Total", "4331.00"))], no],
    ["digit look-alikes O/0, l/1, S/5, B/8, Z/2 are folded",
      { grand_total: "2,851.00" }, [page(line(100, "Total", "Z,B5l.OO"))], at(46, 100, 94, 112)],
    ["a handwritten 2270-00 matches 2,270.00 printed",
      { grand_total: "2270-00" }, [page(line(100, "Total", "₹2,270.00"))], at(46, 100, 100, 112)],
    ["a currency mark and /- around the amount stay in the word's box",
      { grand_total: "2270" }, [page(line(100, "Total", "Rs.2270/-"))], at(46, 100, 100, 112)],
    ["an amount inside a word that is not an amount is not a match",
      { grand_total: "4331" }, [page(line(100, "Ref", "INV4331"))], no],
    ["a value split across two lines is not a match",
      { grand_total: "4331.00" }, [page(line(100, "Total", "4"), line(130, "331.00"))], no],
    ["the same amount printed twice: pick keeps the one under the printed label",
      { grand_total: "500.00", grand_total_label: "Grand Total" },
      [page(line(100, "Sub", "Total", "500.00"), line(130, "Grand", "Total", "500.00"))], at(82, 130, 118, 142)],
    ["a total on the second page carries that page's index",
      { grand_total: "99.00" }, [page(line(100, "Dexter", "Lab")), page(line(50, "Total", "99.00"))], at(46, 50, 76, 62, 1)],
    ["never a box without a match: a value that is not printed",
      { grand_total: "123.00" }, [page(line(100, "Total", "456.00"))], no],
    ["never a box without a match: no value", { grand_total: null }, [page(line(100, "Total", "456.00"))], no],
    ["no pages, nothing located", { grand_total: "456.00" }, [], no],
  ])("%s", (_, fields, pages, expected) => {
    expect(locate(invoice(fields), pages).grand_total).toEqual(expected);
  });

  it("a degenerate sliver box, far narrower than the value needs at that line height, is not located and draws no box", () => {
    const sliver: Page = { width: 300, height: 400, source, words: [
      { text: "Total", quad: rect(10, 100, 70, 130) },
      { text: "4331.00", quad: rect(80, 100, 86, 130) }, // 7 characters in 6 pt at a 30 pt line height
    ] };
    expect(locate(invoice({ grand_total: "4331.00" }), [sliver]).grand_total).toEqual(no);
  });

  it("a sliver does not hide a full box of the same value elsewhere", () => {
    const pages: Page[] = [{ width: 300, height: 400, source, words: [
      { text: "4331.00", quad: rect(80, 100, 86, 130) },
      ...line(200, "Total", "4331.00"),
    ] }];
    expect(locate(invoice({ grand_total: "4331.00" }), pages).grand_total).toEqual(at(46, 200, 88, 212));
  });
});

describe("locate: dates", () => {
  it.each<[string, Partial<Invoice>, Page[], Located]>([
    ["the same date printed twice under different labels gives one box under the bill-date label",
      { bill_date: "12/11/2026", bill_date_label: "Invoice Date" },
      [page(line(100, "Invoice", "Date", "12/11/2026"), line(130, "Ack", "Date", "12/11/2026"))], at(88, 100, 148, 112)],
    ["the same, with the acknowledgement printed first",
      { bill_date: "12/11/2026", bill_date_label: "Invoice Date" },
      [page(line(100, "Ack", "Date", "12/11/2026"), line(130, "Invoice", "Date", "12/11/2026"))], at(88, 130, 148, 142)],
    ["spaced date separators", { bill_date: "12/11/2026" }, [page(line(100, "Date", "12", "/", "11", "/", "2026"))], at(40, 100, 124, 112)],
    ["spaced date separators, the other way round", { bill_date: "12 / 11 / 2026" }, [page(line(100, "Date", "12/11/2026"))], at(40, 100, 100, 112)],
    ["separators of another kind", { bill_date: "12-11-2026" }, [page(line(100, "Date:", "12.11.2026"))], at(46, 100, 106, 112)],
    ["a month name", { bill_date: "3 Dec 2026" }, [page(line(100, "Date", "3", "Dec", "2026"))], at(40, 100, 100, 112)],
    ["a different date is not a match", { bill_date: "12/11/2026" }, [page(line(100, "Date", "11/12/2026"))], no],
    ["a date is not fuzzy", { bill_date: "12/11/2026" }, [page(line(100, "Date", "12/11/2025"))], no],
  ])("%s", (_, fields, pages, expected) => {
    expect(locate(invoice(fields), pages).bill_date).toEqual(expected);
  });
});

describe("locate: bill number and GSTIN", () => {
  // Compared on letters and digits only, look-alikes folded; 1 edit allowed at 8+ characters, 2 at 14+.
  it.each<[string, Partial<Invoice>, Page[], Located]>([
    ["letters and digits only", { bill_number: "CRG/2026/42" }, [page(line(100, "Bill", "No", "CRG-2026-42"))], at(58, 100, 124, 112)],
    ["spaced", { bill_number: "CRG-2026-42" }, [page(line(100, "No.", "CRG", "-", "2026", "-", "42"))], at(34, 100, 124, 112)],
    ["look-alikes folded", { bill_number: "CRG-2026-0042" }, [page(line(100, "No", "CRG-2O26-OO42"))], at(28, 100, 106, 112)],
    ["1 edit at 8 characters", { bill_number: "DL-123456" }, [page(line(100, "No", "DL-123457"))], at(28, 100, 82, 112)],
    ["no edit below 8 characters", { bill_number: "DL-12345" }, [page(line(100, "No", "DL-12346"))], no],
    ["not 2 edits below 14 characters", { bill_number: "CRG-2026-0042" }, [page(line(100, "No", "CRG-2026-0099"))], no],
    ["2 edits at 14 characters", { bill_number: "CRG-2026-0000042" }, [page(line(100, "No", "CRG-2026-0000099"))], at(28, 100, 124, 112)],
    ["pick by label", { bill_number: "DL-123456", bill_number_label: "Invoice No" },
      [page(line(100, "Order", "No", "DL-123456"), line(130, "Invoice", "No", "DL-123456"))], at(76, 130, 130, 142)],
    ["an exact match beats a fuzzy one", { bill_number: "DL-123456" },
      [page(line(100, "No", "DL-123457"), line(130, "No", "DL-123456"))], at(28, 130, 82, 142)],
    ["not printed", { bill_number: "DL-12345" }, [page(line(100, "No", "MK-99999"))], no],
  ])("bill number: %s", (_, fields, pages, expected) => {
    expect(locate(invoice(fields), pages).bill_number).toEqual(expected);
  });

  it.each<[string, Partial<Invoice>, Page[], Located]>([
    ["exact", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN:", "29ABCDE1234F1ZW"))], at(52, 100, 142, 112)],
    ["2 edits at 15 characters", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "29ABCDE1284F1ZV"))], at(46, 100, 136, 112)],
    ["3 edits is not a match", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "29ABCDE9284F1ZV"))], no],
    ["look-alikes folded", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "Z9A8CDEl234FlZW"))], at(46, 100, 136, 112)],
  ])("GSTIN: %s", (_, fields, pages, expected) => {
    expect(locate(invoice(fields), pages).vendor_gstin).toEqual(expected);
  });
});

describe("locate: property", () => {
  // Never a box unless every one of the value's digits is covered by the words inside it.
  function rng(seed: number) {
    return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  }
  const digits = (s: string) => s.replace(/\D/g, "");
  const inside = (q: Quad, box: Quad) => q.every(([x, y]) => x >= box[0][0] && x <= box[2][0] && y >= box[0][1] && y <= box[2][1]);

  it("over 500 random pages, a located total's box holds exactly the value's digits", () => {
    const random = rng(20261204);
    const int = (n: number) => Math.floor(random() * n);
    let located = 0;
    for (let run = 0; run < 500; run++) {
      const value = `${1 + int(99999)}.${String(int(100)).padStart(2, "0")}`;
      const chunks: string[] = [];
      for (let s = value.replace(".", ""), i = 0; i < s.length; ) { const n = 1 + int(3); chunks.push(s.slice(i, i + n)); i += n; }
      if (random() < 0.3) chunks.splice(int(chunks.length), 1); // sometimes part of the value is missing
      const noise = Array.from({ length: int(4) }, () => String(int(1000)));
      const words = [...noise.slice(0, 2), ...chunks, ...noise.slice(2)];
      const p = page(line(100, "Total", ...words));
      const found = locate(invoice({ grand_total: value }), [p]).grand_total;
      if (found.status !== "located") continue;
      located++;
      const within = p.words.filter((w) => inside(w.quad, found.boxes[0].quad)).map((w) => w.text).join("");
      expect(digits(within)).toBe(digits(value));
    }
    expect(located).toBeGreaterThan(100); // the property was exercised, not skipped
  });
});
