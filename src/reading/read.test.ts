import { describe, expect, it, vi } from "vitest";
import { canned } from "./canned";
import type { ExtractInput, ExtractResult, Extractor } from "./extractor";
import type { Page, Quad, Source } from "./page-text";
import { READ_RETRY, reader } from "./read";

// The reader call (tasks 3.1a, 3.2c, 3.2d): what Intake calls to read one document. Fictional bills only.

const quad = (x: number, y: number, w = 40, h = 10): Quad => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const page = (source: Source, words: [string, number, number][]): Page => ({
  width: 600, height: 800, source, words: words.map(([text, x, y]) => ({ text, quad: quad(x, y) })),
});
const ocr: Source = { name: "ppocr-onnx", model: "PP-OCRv6-small", version: "6.0" };
const textLayer: Source = { name: "pdfium-text-layer", model: "pdfium", version: "7000" };
const image = new TextEncoder().encode("fake jpeg");

const readIt: ExtractResult = {
  status: "read",
  extraction: { invoices: [{
    kind: "receipt", vendor_name: "Courage's Corner Store", vendor_gstin: null, bill_number: "CC-17", bill_number_label: "Bill No.",
    bill_date: "02/12/2026", bill_date_label: "Date", grand_total: "450.00", grand_total_label: "Total",
  }] },
};

/** An Extractor that records what it was asked, then answers as `canned` would. */
function recording(...results: [ExtractResult, ...ExtractResult[]]) {
  const inner = canned(...results);
  const calls: ExtractInput[] = [];
  const extractor: Extractor = { source: inner.source, extract: (input) => (calls.push(input), inner.extract(input)) };
  return { extractor, calls };
}

describe("reader: what the Extractor is given (3.1a)", () => {
  it("a raster bill: the PageText (OCR) text goes beside the image, line by line in reading order", async () => {
    const { extractor, calls } = recording(readIt);
    // Words out of order on purpose: the second line first, and right before left.
    const scan = page(ocr, [["450.00", 200, 60], ["Total", 20, 60], ["Corner", 120, 20], ["Courage's", 20, 20]]);
    await reader(extractor).read({ images: [image], pages: [scan] }, 1);

    expect(calls).toHaveLength(1);
    expect(calls[0].images).toEqual([image]);
    expect(calls[0].textLayer).toBe("Courage's Corner\nTotal 450.00");
  });

  it("a text PDF: its text layer goes beside the image, as before", async () => {
    const { extractor, calls } = recording(readIt);
    const pdf = [page(textLayer, [["Dexter's", 20, 20], ["Lab", 110, 20]]), page(textLayer, [["Total", 20, 20], ["99.00", 110, 20]])];
    await reader(extractor).read({ images: [image, image], pages: pdf }, 1);
    expect(calls[0].textLayer).toBe("Dexter's Lab\n\nTotal 99.00");
  });

  it("no words on any page, or PageText could not read it: the image goes alone", async () => {
    const { extractor, calls } = recording(readIt);
    await reader(extractor).read({ images: [image], pages: [page(ocr, [])] }, 1);
    await reader(extractor).read({ images: [image], pages: { status: "unavailable", reason: "unreadable" } }, 1);
    expect(calls.map((c) => "textLayer" in c)).toEqual([false, false]);
  });
});

describe("reader: outcomes (3.2c)", () => {
  const input = { images: [image], pages: [] };

  it("read: one call to the one reader, and the extraction to store as a Reading", async () => {
    const { extractor, calls } = recording(readIt);
    expect(await reader(extractor).read(input, 1)).toEqual({ kind: "reading", extraction: readIt.extraction });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["quota", 2 * 60 * 60_000],
    ["transient", 2 * 60_000],
    ["timeout", 10 * 60_000],
    ["version", 6 * 60 * 60_000],
    ["not_installed", 6 * 60 * 60_000],
  ] as const)("unavailable (%s): read again later, after that reason's delay", async (reason, afterMs) => {
    const { extractor } = recording({ status: "unavailable", reason });
    expect(await reader(extractor).read(input, 1)).toEqual({ kind: "retry", afterMs });
    expect(READ_RETRY.afterMs[reason]).toBe(afterMs);
  });

  it("unavailable on the last attempt: couldn't read, no more retries", async () => {
    const { extractor } = recording({ status: "unavailable", reason: "transient" });
    const read = reader(extractor);
    expect(await read.read(input, READ_RETRY.attempts - 1)).toEqual({ kind: "retry", afterMs: 2 * 60_000 });
    expect(await read.read(input, READ_RETRY.attempts)).toEqual({ kind: "couldnt_read", reason: "unavailable", cause: "transient" });
    expect(READ_RETRY.attempts).toBe(4);
  });

  it("couldn't read after the last attempt keeps why the reader was unavailable", async () => {
    const { extractor } = recording({ status: "unavailable", reason: "not_installed" });
    expect(await reader(extractor).read(input, READ_RETRY.attempts)).toEqual({ kind: "couldnt_read", reason: "unavailable", cause: "not_installed" });
  });

  it.each([0, -1, 1.5, Number.NaN])("attempt %s is not a read count (they start at 1): rejected, the Extractor not called", async (attempt) => {
    const { extractor, calls } = recording(readIt);
    await expect(reader(extractor).read(input, attempt)).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });

  it("refused: says so once in the log, so someone signs in", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const read = reader(recording({ status: "refused" }).extractor);
      await read.read(input, 1);
      await read.read(input, 1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0].join(" ")).toMatch(/signed out.*dues-claude-login/i);
    } finally {
      warn.mockRestore();
    }
  });

  it("refused: couldn't read, and no document reaches the reader again until someone signs in (a new worker)", async () => {
    const { extractor, calls } = recording({ status: "refused" }, readIt);
    const read = reader(extractor);
    expect(await read.read(input, 1)).toEqual({ kind: "couldnt_read", reason: "signed_out" });
    expect(await read.read(input, 1)).toEqual({ kind: "couldnt_read", reason: "signed_out" });
    expect(calls).toHaveLength(1);
    // dues-claude-login recreates the worker, which builds a fresh reader.
    expect(await reader(extractor).read(input, 1)).toEqual({ kind: "reading", extraction: readIt.extraction });
  });

  it.each(["suspicious", "invalid", "model_refusal"] as const)("contract_mismatch (%s): couldn't read, no Reading, no retry", async (reason) => {
    const { extractor, calls } = recording({ status: "contract_mismatch", reason });
    expect(await reader(extractor).read(input, 1)).toEqual({ kind: "couldnt_read", reason });
    expect(calls).toHaveLength(1);
  });
});
