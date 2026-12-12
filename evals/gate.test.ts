import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canned } from "../src/reading/canned";
import type { ExtractResult, RawExtraction } from "../src/reading/extractor";
import { locate } from "../src/reading/locator";
import { pageText, type Quad } from "../src/reading/page-text";
import { pdfiumTextLayer } from "../src/reading/pdfium-text-layer";
import { compare, gate, load, score, table, type Scores } from "./gate";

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

/** A copy of the gold set, its expected.json files edited (or replaced with raw text) per bill folder. */
const copies: string[] = [];
afterEach(() => { for (const d of copies.splice(0)) rmSync(d, { recursive: true, force: true }); });
function goldWith(edit: Record<string, (expected: any) => unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "dues-gold-"));
  copies.push(dir);
  cpSync(gold, dir, { recursive: true });
  for (const [bill, change] of Object.entries(edit)) {
    const file = join(dir, bill, "expected.json"), expected = JSON.parse(readFileSync(file, "utf8"));
    const out = change(expected);
    writeFileSync(file, typeof out === "string" ? out : JSON.stringify(out ?? expected));
  }
  return dir;
}

/** locate, with one field's box (if located) redrawn on its page from its rect [x0, y0, x1, y1]. */
type Rect = [number, number, number, number];
const boxed = (field: "vendor_gstin" | "bill_number" | "bill_date" | "grand_total", redraw: (r: Rect) => Rect, page?: number): typeof locate => (invoice, pages) => {
  const found = locate(invoice, pages);
  const t = found[field];
  if (t.status === "located") {
    const q = t.boxes[0].quad, xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    const [x0, y0, x1, y1] = redraw([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    found[field] = { ...t, boxes: [{ page: page ?? t.boxes[0].page, quad: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] }] };
  }
  return found;
};

describe("score", () => {
  it("counts a right reading located in full as value right and box right on every field", async () => {
    const s = await score(gold, combination(read(courage), read(dexter)));
    expect(s.grand_total).toEqual({ bills: 2, value: 2, boxes: 2, box: 2, not_located: 0, wrong: 0 });
    expect(s.vendor_gstin).toEqual({ bills: 2, value: 2, boxes: 1, box: 1, not_located: 0, wrong: 0 });
    expect(s.kind).toEqual({ bills: 2, value: 2, boxes: 0, box: 0, not_located: 0, wrong: 0 });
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

  it("scores a box over half of a short value as wrong: no slack against a text-layer reference box", async () => {
    // Each bill number box loses 2.56pt at each end, under a quarter line height: dexter-lab's "77" (11.12pt wide) keeps only its middle 6pt.
    const s = await score(gold, { ...combination(read(courage), read(dexter)), locate: boxed("bill_number", ([x0, y0, x1, y1]) => [x0 + 2.56, y0, x1 - 2.56, y1]) });
    expect(s.bill_number).toMatchObject({ box: 0, wrong: 2 });
  });

  it("keeps a bounded slack for a hand-drawn reference box, but never scores a zero-width line", async () => {
    const hand = goldWith({ "dexter-lab": (e) => { e.invoices[0].boxes.bill_number = { page: 0, rect: [55, 40.55, 60, 52.24], source: "hand" }; } });
    const loose = await score(hand, { ...combination(read(courage), read(dexter)), locate: boxed("bill_number", () => [56, 41.5, 59, 51.5]) });
    expect(loose.bill_number).toMatchObject({ box: 1, wrong: 1 }); // dexter's within a quarter line; courage's text-layer box is not covered
    const line = await score(hand, { ...combination(read(courage), read(dexter)), locate: boxed("bill_number", () => [57.5, 40.55, 57.5, 52.24]) });
    expect(line.bill_number).toMatchObject({ box: 0, wrong: 2 });
  });

  it("scores a box on the wrong page, or reaching more than a line height past the value, as wrong", async () => {
    const otherPage = await score(gold, { ...combination(read(courage), read(dexter)), locate: boxed("grand_total", (r) => r, 1) });
    expect(otherPage.grand_total).toMatchObject({ box: 0, wrong: 2 });
    const overLarge = await score(gold, { ...combination(read(courage), read(dexter)), locate: boxed("grand_total", ([x0, y0, x1, y1]) => [x0 - 15, y0, x1, y1]) });
    expect(overLarge.grand_total).toMatchObject({ box: 0, wrong: 2 });
  });

  it("checks every box a value is located in, not only the first", async () => {
    const twoBoxes: typeof locate = (invoice, pages) => {
      const found = locate(invoice, pages), t = found.grand_total;
      if (t.status === "located") (t.boxes as { page: number; quad: Quad }[]).push({ page: 1, quad: t.boxes[0].quad });
      return found;
    };
    const s = await score(gold, { ...combination(read(courage), read(dexter)), locate: twoBoxes });
    expect(s.grand_total).toMatchObject({ box: 0, wrong: 2 });
  });

  it("counts an invoice the reader invents as wrong on every field it gives a value for", async () => {
    const s = await score(gold, combination(read(courage), read(dexter, { ...dexter, vendor_gstin: null })));
    expect(s.grand_total).toEqual({ bills: 2, value: 2, boxes: 2, box: 2, not_located: 0, wrong: 1 });
    expect(s.kind).toMatchObject({ bills: 2, value: 2, wrong: 1 });
    expect(s.vendor_gstin).toMatchObject({ bills: 2, wrong: 0 });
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

  it("refuses to score when the reader could not read a bill, naming how many and which by position", async () => {
    await expect(score(gold, combination(read(courage), { status: "unavailable", reason: "quota" })))
      .rejects.toThrow("the reader could not read 1 of 2 gold bills (bill 2): nothing recorded or compared");
    await expect(score(gold, combination({ status: "contract_mismatch", reason: "invalid" }, { status: "unavailable", reason: "quota" })))
      .rejects.toThrow("could not read 2 of 2 gold bills (bill 1, bill 2)");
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
    expect(compare({ ...base, kind: { ...base.kind, bills: 3 } }, base)).toEqual(["kind: the gold set has 3 bills, the baseline 2; record the current combination again"]);
  });
});

describe("the command", () => {
  const VALUES = ["Courage", "Dexter", "4,331", "250", "29ABCDE", "INV-0042", "12/11/2026", "courage-hardware", "dexter-lab"];
  const run = (dir: string) => spawnSync(process.execPath, [fileURLToPath(new URL("./gate.ts", import.meta.url)), "--gold", dir], { encoding: "utf8" });

  it.each([
    ["missing", (dir: string) => unlinkSync(join(dir, "courage-hardware", "expected.json")), "no expected.json"],
    ["malformed", (dir: string) => writeFileSync(join(dir, "courage-hardware", "expected.json"), '{"invoices": [{"vendor_name": "Courage Hardware", "grand_total": "4,331'), "expected.json is not JSON"],
  ])("names a %s expected.json by position only, never its folder or values, and stops", (_, breakIt, problem) => {
    const dir = goldWith({});
    breakIt(dir);
    const { status, stdout, stderr } = run(dir);
    expect(status).not.toBe(0);
    expect(stdout + stderr).toContain(`gold bill 1 of 2: ${problem}`);
    for (const value of VALUES) expect(stdout + stderr).not.toContain(value);
    expect(stdout + stderr).not.toMatch(/\bat \S+ \(|gate\.ts:\d+/); // no stack trace
  });
});

describe("expected.json", () => {
  it.each([
    ["a printed value with no reference box", (e: any) => { delete e.invoices[0].boxes.bill_date; }],
    ["a reference box for a value not printed", (e: any) => { e.invoices[0].boxes.vendor_gstin = { page: 0, rect: [1, 1, 9, 9] }; }],
    ["a zero-width reference box", (e: any) => { e.invoices[0].boxes.bill_number.rect[2] = e.invoices[0].boxes.bill_number.rect[0]; }],
  ])("refuses %s", (_, edit) => {
    expect(() => load(goldWith({ "dexter-lab": edit }))).toThrow("gold bill 2 of 2: expected.json does not match the format");
  });
});

describe("gate", () => {
  const output = () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {}), error = vi.spyOn(console, "error").mockImplementation(() => {});
    return () => { const out = [...log.mock.calls, ...error.mock.calls].flat().join("\n"); log.mockRestore(); error.mockRestore(); return out; };
  };
  const run = (dir: string, record: boolean, ...results: [ExtractResult, ...ExtractResult[]]) =>
    gate({ gold: dir, combination: combination(...results), name: "test combination", baseline: join(dir, "baseline.json"), record });

  it("records a baseline, then passes the same combination against it", async () => {
    const dir = goldWith({}), said = output();
    expect(await run(dir, true, read(courage), read(dexter))).toBe(0);
    expect(await run(dir, false, read(courage), read(dexter))).toBe(0);
    expect(said()).toContain("pass: not below test combination on any field");
  });

  it("records nothing when the reader could not read a bill", async () => {
    const dir = goldWith({}), said = output();
    expect(await run(dir, true, read(courage), { status: "unavailable", reason: "quota" })).toBe(2);
    expect(said()).toContain("the reader could not read 1 of 2 gold bills (bill 2)");
    expect(existsSync(join(dir, "baseline.json"))).toBe(false);
  });

  it("refuses a baseline that misses a key", async () => {
    const dir = goldWith({}), said = output();
    await run(dir, true, read(courage), read(dexter));
    const file = join(dir, "baseline.json"), baseline = JSON.parse(readFileSync(file, "utf8"));
    delete baseline.scores.bill_date.wrong;
    writeFileSync(file, JSON.stringify(baseline));
    expect(await run(dir, false, read(courage), read(dexter))).toBe(2);
    expect(said()).toContain("baseline.json does not match the format: record the current combination again");
  });

  it("refuses to compare once the gold set changed, but not for renamed folders", async () => {
    const dir = goldWith({}), said = output(), outside = mkdtempSync(join(tmpdir(), "dues-baseline-"));
    copies.push(outside);
    const baseline = join(outside, "baseline.json");
    const at = (gold: string, record: boolean, ...order: Invoice[]) => gate({ gold, combination: combination(read(order[0]), read(order[1])), name: "test combination", baseline, record });
    expect(await at(dir, true, courage, dexter)).toBe(0);
    renameSync(join(dir, "courage-hardware"), join(dir, "zz-courage")); // now read second
    expect(await at(dir, false, dexter, courage)).toBe(0);
    const edited = goldWith({ "dexter-lab": (e) => { e.invoices[0].grand_total = "250.50"; } });
    expect(await at(edited, false, courage, dexter)).toBe(2);
    expect(said()).toContain("gold set changed: record the current combination again");
  });
});
