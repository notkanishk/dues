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
/** One word at a chosen x, for layouts the even spacing of `line` cannot give. */
const word = (x: number, y: number, text: string): Word => ({ text, quad: rect(x, y, x + 6 * text.length, y + 12) });

type Invoice = RawExtraction["invoices"][number];
const invoice = (fields: Partial<Invoice>): Invoice => ({
  kind: "tax_invoice", vendor_name: "Courage Hardware", vendor_gstin: null, bill_number: null, bill_number_label: null,
  bill_date: null, bill_date_label: null, grand_total: null, grand_total_label: null, ...fields,
});
const at = (x0: number, y0: number, x1: number, y1: number, pageIndex = 0, exact = true): Located =>
  ({ status: "located", exact, boxes: [{ page: pageIndex, quad: rect(x0, y0, x1, y1) }], source }) as Located; // the box alone: see unlab
/** Located on a printed value a few characters away from the read one (bill number, GSTIN). */
const fuzzy = (x0: number, y0: number, x1: number, y1: number): Located => at(x0, y0, x1, y1, 0, false);
const no: Located = { status: "not_located" };
/** The box alone: whether it is labelled is tabled in "locate: labelled". */
const unlab = (l: Located) => ({ ...l, labelled: undefined });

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
    ["digit look-alikes O/0, l/1, S/5, B/8, Z/2 are folded; a match only after folding is not exact",
      { grand_total: "2,851.00" }, [page(line(100, "Total", "Z,B5l.OO"))], fuzzy(46, 100, 94, 112)],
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
    // Compared as paise (review of 4 Dec 2026): a printed number without a decimal point is whole rupees.
    ["rupees and paise are not a whole number with the same digits",
      { grand_total: "43.31" }, [page(line(100, "Qty", "4331"))], no],
    ["a total is not a PIN code with the same digits",
      { grand_total: "5,600.01" }, [page(line(100, "Townsville", "560001"))], no],
    ["a whole-rupee total is not a quantity with the same digits; it is the amount printed with paise",
      { grand_total: "500" }, [page(line(100, "Qty", "5.00"), line(130, "Total", "500.00"))], at(46, 130, 82, 142)],
    ["a whole-rupee total locates on the same amount printed with paise",
      { grand_total: "1,000" }, [page(line(100, "Total", "1,000.00"))], at(46, 100, 94, 112)],
    ["words join across a decimal point only at a paise column: Qty 2 and 5.50 are not 25.50",
      { grand_total: "25.50" }, [page(line(100, "Qty", "2", "5.50"))], no],
    // Runs read left to right on a line, with small gaps only (review of 4 Dec 2026).
    ["two numbers far apart on a line are not one value",
      { grand_total: "2,550.00" }, [page([word(10, 100, "Widget"), word(100, 100, "2"), word(400, 100, "550.00")])], no],
    ["words out of reading order in the content stream are read left to right",
      { grand_total: "4331" }, [page([word(58, 100, "331"), word(46, 100, "4"), word(10, 100, "Total")])], at(46, 100, 76, 112)],
    ["words that only follow each other in the content stream are not one value",
      { grand_total: "4331" }, [page([word(300, 100, "43"), word(10, 100, "31"), word(150, 100, "Other")])], no],
    ["a box never covers a word outside the value",
      { grand_total: "4331" }, [{ width: 300, height: 400, source, words: [
        { text: "4", quad: rect(10, 100, 16, 112) }, { text: "331", quad: rect(30, 106, 48, 118) },
        { text: "Qty", quad: rect(18, 110, 28, 122) }, // a line of its own, but inside the box "4" "331" would draw
      ] }], no],
    ["look-alikes fold only inside a word that holds a digit: Sl. is not 51",
      { grand_total: "51" }, [page(line(100, "Sl.", "Item"))], no],
    ["pick weighs the label words nearest the value: Total, not Sub Total, on one line",
      { grand_total: "500", grand_total_label: "Total" }, [page(line(100, "Sub", "Total", "500", "|", "Total", "500"))], at(142, 100, 160, 112)],
    // Several bare-digit words are one amount only in valid grouping (review of 4 Dec 2026, round 2): a first word of
    // 1-3 digits, then 3-digit (Western) or 2-digit-then-3 (Indian) rupee words, then optionally 2 digits of paise.
    ["a PIN code in two words is not a total with the same digits",
      { grand_total: "5,600.01" }, [page(line(100, "Bengaluru", "560", "001"))], no],
    ["a PIN code in two words is not a total with the same digits, again",
      { grand_total: "4,000.01" }, [page(line(100, "Mumbai", "400", "001"))], no],
    ["a serial number and a 00 are not a hundred", { grand_total: "100" }, [page(line(100, "1", "00", "Widget"))], no],
    ["page numbers are not an amount", { grand_total: "12" }, [page(line(100, "Page", "1", "2"))], no],
    ["a phone number is not an amount", { grand_total: "804331" }, [page(line(100, "Ph", "080", "4331", "00"))], no],
    ["Indian grouping in words is one amount", { grand_total: "1,00,000.50" }, [page(line(100, "Total", "1", "00", "000", "50"))], at(46, 100, 112, 112)],
    // Currency words and marks around the value (round 2).
    ["a currency word between label and value does not count against the label",
      { grand_total: "1000", grand_total_label: "Total" }, [page(line(100, "Sub", "Total", "1,000.00"), line(130, "Total", "Rs.", "1,000.00"))], at(70, 130, 118, 142)],
    ["INR glued after the amount", { grand_total: "1416" }, [page(line(100, "Total", "1,416.00INR"))], at(46, 100, 112, 112)],
    ["a trailing dash after the amount", { grand_total: "4331" }, [page(line(100, "Total", "4,331.00-"))], at(46, 100, 100, 112)],
    ["a trailing point after the amount", { grand_total: "4331" }, [page(line(100, "Total", "4331."))], at(46, 100, 76, 112)],
    ["a space after the thousands comma", { grand_total: "1416" }, [page(line(100, "Total", "1,", "416.00"))], at(46, 100, 100, 112)],
    ["a space after the decimal point", { grand_total: "1416.00" }, [page(line(100, "Total", "1,416.", "00"))], at(46, 100, 100, 112)],
    // A printed negative amount is a deduction or a credit, never the total paid: it does not ground a total.
    ["a negative printed amount is not the total", { grand_total: "1366" }, [page(line(100, "Total", "-1,366.00"))], no],
  ])("%s", (_, fields, pages, expected) => {
    expect(unlab(locate(invoice(fields), pages).grand_total)).toEqual(expected);
  });

  it("a degenerate sliver box, far narrower than the value needs at that line height, is not located and draws no box", () => {
    const sliver: Page = { width: 300, height: 400, source, words: [
      { text: "Total", quad: rect(10, 100, 70, 130) },
      { text: "4331.00", quad: rect(80, 100, 86, 130) }, // 7 characters in 6 pt at a 30 pt line height
    ] };
    expect(unlab(locate(invoice({ grand_total: "4331.00" }), [sliver]).grand_total)).toEqual(no);
  });

  it("a sliver does not hide a full box of the same value elsewhere", () => {
    const pages: Page[] = [{ width: 300, height: 400, source, words: [
      { text: "4331.00", quad: rect(80, 100, 86, 130) },
      ...line(200, "Total", "4331.00"),
    ] }];
    expect(unlab(locate(invoice({ grand_total: "4331.00" }), pages).grand_total)).toEqual(at(46, 200, 88, 212));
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
    ["a date glued to its label: the box is on the date", { bill_date: "12/11/2026" }, [page(line(100, "Date:12/11/2026"))], at(40, 100, 100, 112)],
  ])("%s", (_, fields, pages, expected) => {
    expect(unlab(locate(invoice(fields), pages).bill_date)).toEqual(expected);
  });
});

describe("locate: bill number and GSTIN", () => {
  // Compared on letters and digits only, look-alikes folded; 1 substitution allowed at 8+ characters, 2 at 14+.
  // Never a character more or less: part of a value is no match (review of 4 Dec 2026). A fuzzy match says so.
  it.each<[string, Partial<Invoice>, Page[], Located]>([
    ["letters and digits only", { bill_number: "CRG/2026/42" }, [page(line(100, "Bill", "No", "CRG-2026-42"))], at(58, 100, 124, 112)],
    ["spaced", { bill_number: "CRG-2026-42" }, [page(line(100, "No.", "CRG", "-", "2026", "-", "42"))], at(34, 100, 124, 112)],
    ["look-alikes folded, not exact", { bill_number: "CRG-2026-0042" }, [page(line(100, "No", "CRG-2O26-OO42"))], fuzzy(28, 100, 106, 112)],
    ["a look-alike under 8 characters locates, not exact: INV-8123 read, INV-B123 printed",
      { bill_number: "INV-8123" }, [page(line(100, "No", "INV-B123"))], fuzzy(28, 100, 76, 112)],
    ["case and spacing are not folding: exact", { bill_number: "crg-2026-42" }, [page(line(100, "No", "CRG", "2026", "42"))], at(28, 100, 94, 112)],
    ["1 edit at 8 characters, located as fuzzy", { bill_number: "DL-123456" }, [page(line(100, "No", "DL-123457"))], fuzzy(28, 100, 82, 112)],
    ["a character missing is part of the value, not a match", { bill_number: "DL-123456" }, [page(line(100, "No", "DL-12345"))], no],
    ["no edit below 8 characters", { bill_number: "DL-12345" }, [page(line(100, "No", "DL-12346"))], no],
    ["not 2 edits below 14 characters", { bill_number: "CRG-2026-0042" }, [page(line(100, "No", "CRG-2026-0099"))], no],
    ["2 edits at 14 characters", { bill_number: "CRG-2026-0000042" }, [page(line(100, "No", "CRG-2026-0000099"))], fuzzy(28, 100, 124, 112)],
    ["pick by label", { bill_number: "DL-123456", bill_number_label: "Invoice No" },
      [page(line(100, "Order", "No", "DL-123456"), line(130, "Invoice", "No", "DL-123456"))], at(76, 130, 130, 142)],
    ["an exact match beats a fuzzy one", { bill_number: "DL-123456" },
      [page(line(100, "No", "DL-123457"), line(130, "No", "DL-123456"))], at(28, 130, 82, 142)],
    ["not printed", { bill_number: "DL-12345" }, [page(line(100, "No", "MK-99999"))], no],
  ])("bill number: %s", (_, fields, pages, expected) => {
    expect(unlab(locate(invoice(fields), pages).bill_number)).toEqual(expected);
  });

  it.each<[string, Partial<Invoice>, Page[], Located]>([
    ["exact", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN:", "29ABCDE1234F1ZW"))], at(52, 100, 142, 112)],
    ["2 edits at 15 characters", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "29ABCDE1284F1ZV"))], fuzzy(46, 100, 136, 112)],
    ["2 characters missing is part of the value, not a match", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "29ABCDE1234F1"))], no],
    ["a character more is not a match", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "29ABCDE1234F1ZWX"))], no],
    ["glued to its label: the box is on the GSTIN", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN:29ABCDE1234F1ZW"))], at(46, 100, 136, 112)],
    ["3 edits is not a match", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "29ABCDE9284F1ZV"))], no],
    ["look-alikes folded, not exact", { vendor_gstin: "29ABCDE1234F1ZW" }, [page(line(100, "GSTIN", "Z9A8CDEl234FlZW"))], fuzzy(46, 100, 136, 112)],
  ])("GSTIN: %s", (_, fields, pages, expected) => {
    expect(unlab(locate(invoice(fields), pages).vendor_gstin)).toEqual(expected);
  });
});

describe("locate: labelled", () => {
  // labelled: the reader's label words, and only they, sit just before the picked box on its line (a currency word
  // aside, within 3 line heights), or end the line just above a box that starts its line; no other number in between.
  const labelled = (fields: Partial<Invoice>, pages: Page[]) => {
    const found = locate(invoice(fields), pages);
    return Object.fromEntries(Object.entries(found).map(([k, l]) => [k, l.status === "located" ? l.labelled : null]));
  };
  it.each<[string, Partial<Invoice>, Page[], boolean | null]>([
    ["the reader's label just before the total", { grand_total: "₹4,720.00", grand_total_label: "Grand Total" }, [page(line(100, "Grand", "Total", "₹4,720.00"))], true],
    ["a currency word between label and value", { grand_total: "4,720.00", grand_total_label: "Total" }, [page(line(100, "Total", "Rs.", "4,720.00"))], true],
    // Bounded geometry (review round 3): at most 3 line heights of gap on the line; only the line just above.
    ["a total more than 3 line heights right of its label is not under it", { grand_total: "4,720.00", grand_total_label: "Grand Total" },
      [page([word(10, 100, "Grand"), word(46, 100, "Total"), word(250, 100, "4,720.00")])], false],
    ["a total within 3 line heights of its label", { grand_total: "4,720.00", grand_total_label: "Grand Total" },
      [page([word(10, 100, "Grand"), word(46, 100, "Total"), word(100, 100, "4,720.00")])], true],
    ["a label two line heights above is not the line just above", { grand_total: "4,720.00", grand_total_label: "Total" },
      [page([word(100, 100, "Total")], [word(100, 140, "4,720.00")])], false],
    ["a header over a column of two numbers labels neither", { grand_total: "1,200.00", grand_total_label: "Total" },
      [page([word(10, 100, "Item"), word(200, 100, "Total")], [word(200, 115, "1,200.00")], [word(200, 130, "3,520.00")])], false],
    ["a count and its unit break the label: Total 3 Nos 4,720.00", { grand_total: "4,720.00", grand_total_label: "Total" },
      [page(line(100, "Total", "3", "Nos", "4,720.00"))], false],
    ["a count followed by its unit is not labelled: Total 12 Nos", { grand_total: "12", grand_total_label: "Total" },
      [page(line(100, "Total", "12", "Nos", "4,720.00"))], false],
    ["the reader's (INR) is dropped as the page's is", { grand_total: "4,720.00", grand_total_label: "Total Amount (INR)" },
      [page(line(100, "Total", "Amount", "(INR)", "4,720.00"))], true],
    ["the reader's Rs. is dropped as the page's is", { grand_total: "4,720.00", grand_total_label: "Total Rs." },
      [page(line(100, "Total", "Rs.", "4,720.00"))], true],
    ["Sub Total is not Grand Total", { grand_total: "₹4,000.00", grand_total_label: "Grand Total" }, [page(line(100, "Sub", "Total", "₹4,000.00"))], false],
    ["Sub Total under its own label is labelled (the fold judges the label)", { grand_total: "₹4,000.00", grand_total_label: "Sub Total" }, [page(line(100, "Sub", "Total", "₹4,000.00"))], true],
    ["a number between label and value: GST 18%", { grand_total: "₹720.00", grand_total_label: "GST" }, [page(line(100, "GST", "18%", "₹720.00"))], false],
    ["a tax amount read as Total", { grand_total: "₹720.00", grand_total_label: "Total" }, [page(line(100, "GST", "18%", "₹720.00"))], false],
    ["a quantity and a rate read as a total", { grand_total: "4,331", grand_total_label: "Total" }, [page(line(100, "Qty", "4", "331"))], false],
    ["no label read", { grand_total: "₹4,720.00", grand_total_label: null }, [page(line(100, "Grand", "Total", "₹4,720.00"))], false],
    ["the label directly above a value that starts its line", { grand_total: "4,720.00", grand_total_label: "Total" },
      [page([word(100, 100, "Total")], [word(100, 130, "4,720.00")])], true],
    ["a label above but not over the value", { grand_total: "4,720.00", grand_total_label: "Total" },
      [page([word(10, 100, "Total")], [word(200, 130, "4,720.00")])], false],
    ["a date under Due Date is not under Date", { bill_date: "3 May 2026", bill_date_label: "Date" },
      [page(line(80, "Date:", "03/04/2026"), line(100, "Due", "Date:", "3", "May", "2026"))], false],
    ["an Order No. is not under Invoice No.", { bill_number: "ORD-7781", bill_number_label: "Invoice No." }, [page(line(60, "Order", "No.", "ORD-7781"))], false],
  ])("%s", (_, fields, pages, expected) => {
    const field = Object.keys(fields).find((k) => !k.endsWith("_label"))!;
    expect(labelled(fields, pages)[field]).toBe(expected);
  });
});

describe("locate: property", () => {
  // Oracle in paise: a total is located when all of it is printed together on one line, and its box is the union of
  // exactly its words; exact when no look-alike was folded. Pages mix decimal and handwritten forms, look-alikes, gaps, missing parts, noise
  // numbers and content-stream order. Paise never 00 here, so no part of a value is itself the value (tabled above).
  function rng(seed: number) {
    return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  }
  const looks: Record<string, string> = { "0": "O", "1": "l", "5": "S", "8": "B", "2": "Z" };

  it("over 1000 random pages, a total is located when it is wholly printed, over exactly its words, exact unless folded", () => {
    const random = rng(20261204);
    const int = (n: number) => Math.floor(random() * n);
    const counts = { located: 0, not: 0 };
    for (let run = 0; run < 1000; run++) {
      const paise = (1 + int(99999)) * 100 + 1 + int(99);
      const rupees = String(Math.floor(paise / 100)), cents = String(paise % 100).padStart(2, "0");
      const value = random() < 0.5 ? `${rupees}.${cents}` : `${rupees}-${cents}`;
      const decimal = random() < 0.5; // printed 4331.25, or handwritten 4 331 25
      // rupees as one word, or in words grouped Western (4 331 000) or Indian (43 31 000): bare digits only group so
      const style = int(3), chunks: string[] = [];
      for (let rest = rupees; rest; ) {
        const n = style === 0 ? rest.length : style === 1 || chunks.length === 0 ? 3 : 2;
        chunks.unshift(rest.slice(-n)); rest = rest.slice(0, -n);
      }
      // the paise as their own column, or on the rupees when those are one word (4 331.25 is two numbers)
      if (!decimal) chunks.push(cents);
      else if (chunks.length > 1 || random() < 0.5) chunks.push(`.${cents}`); else chunks[0] += `.${cents}`;
      let folded = false;
      const printed = chunks.map((c) => {
        const at = [...c].findIndex((ch) => looks[ch]);
        if (!(random() < 0.3 && at >= 0 && c.replace(/\D/g, "").length > 1)) return c;
        folded = true;
        return c.slice(0, at) + looks[c[at]] + c.slice(at + 1);
      });
      const missing = random() < 0.2 && printed.length > 1;
      if (missing) printed.splice(int(printed.length), 1);
      const gapAt = random() < 0.2 && printed.length > 1 ? 1 + int(printed.length - 1) : -1;

      const valueWords: Word[] = [];
      let x = 46;
      printed.forEach((text, i) => { if (i === gapAt) x += 60; valueWords.push(word(x, 100, text)); x += 6 * text.length + 6; });
      const noise: Word[] = [word(x + 100, 100, String(int(1000)))];
      for (let k = 0; k < int(4); k++) {
        const n = int(10_000_000);
        noise.push(word(10, 200 + 30 * k, "Qty"), word(46, 200 + 30 * k, n === paise ? "7" : `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`));
      }
      const words = [word(10, 100, "Total"), ...valueWords, ...noise];
      for (let i = words.length - 1; i > 0; i--) { const j = int(i + 1); [words[i], words[j]] = [words[j], words[i]]; }

      const found = locate(invoice({ grand_total: value }), [{ width: 1000, height: 400, source, words }]).grand_total;
      if (!missing && gapAt < 0) {
        const xs = valueWords.map((w) => w.quad), right = xs[xs.length - 1][1][0];
        expect(unlab(found), `${value} printed ${printed.join(" ")}`).toEqual(at(xs[0][0][0], 100, right, 112, 0, !folded)); // exact only unfolded
        counts.located++;
      } else {
        expect(unlab(found), `${value} printed ${printed.join(" ")}${gapAt >= 0 ? ` gap before ${gapAt}` : ""}`).toEqual(no);
        counts.not++;
      }
    }
    expect(counts.located).toBeGreaterThan(400); // both sides of the property were exercised
    expect(counts.not).toBeGreaterThan(200);
  });
});
