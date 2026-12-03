import { describe, expect, it } from "vitest";
import {
  cannedPageText, fromConfig, PageTextConfig, pageText, pdfiumTextLayer,
  type Page, type PageCache, type PageTextSource, type Quad,
} from "./page-text";

// PageText (design §3a, task 3.2e): words with boxes in page points, origin top-left, y down.
// Fictional PDFs are written by hand below: Helvetica (a standard font, no embedding), one content stream per page.

/** A minimal PDF, one 300 x 200 pt page per content stream. */
function fictionalPdf(...pages: string[]): Uint8Array {
  const n = pages.length;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] /Count ${n} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objs.map((obj, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

const text = (x: number, y: number, s: string, mode = 0) => `BT ${mode} Tr /F1 10 Tf ${x} ${y} Td (${s}) Tj ET`;
const doc = (bytes: Uint8Array, mime = "application/pdf", checksum = "c0ffee") => ({ bytes, mime, checksum });
const left = (q: Quad) => Math.min(...q.map((p) => p[0]));
const right = (q: Quad) => Math.max(...q.map((p) => p[0]));
const top = (q: Quad) => Math.min(...q.map((p) => p[1]));
const bottom = (q: Quad) => Math.max(...q.map((p) => p[1]));

const ocr = { name: "fake-ocr", model: "cartoon", version: "1" };
const box = (x0: number, y0: number, x1: number, y1: number): Quad => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const ocrPage = (word: string): Page => ({ width: 300, height: 200, source: ocr, words: [{ text: word, quad: box(10, 10, 60, 22), conf: 0.9 }] });

/** Counts reads, so a test can see whether the cache answered. */
function counted(source: PageTextSource) {
  const calls = { n: 0 };
  return { calls, source: { source: source.source, read: (d: Parameters<PageTextSource["read"]>[0]) => (calls.n++, source.read(d)) } };
}

describe("pdfium-text-layer", () => {
  it("returns words with boxes in page points, origin top-left", async () => {
    const pages = await pdfiumTextLayer().read(doc(fictionalPdf(text(20, 150, "Total 4 331 00"))));
    if (!Array.isArray(pages)) throw new Error(`unavailable: ${pages.reason}`);
    expect(pages).toHaveLength(1);
    const [page] = pages;
    expect([page.width, page.height]).toEqual([300, 200]);
    expect(page.source).toEqual({ name: "pdfium-text-layer", model: "pdfium", version: "2.15.1" });
    expect(page.words.map((w) => w.text)).toEqual(["Total", "4", "331", "00"]);
    // Helvetica advance widths (AFM, per 1000 em): T 611, o 556, t 278, a 556, l 222, space 278, digits 556; at 10 pt.
    const xs = page.words.map((w) => [left(w.quad), right(w.quad)]);
    const expected = [[20, 42.23], [45.01, 50.57], [53.35, 70.03], [72.81, 83.93]];
    xs.forEach(([l, r], i) => { expect(l).toBeCloseTo(expected[i][0], 2); expect(r).toBeCloseTo(expected[i][1], 2); });
    // Baseline at PDF y 150 is 50 from the top; each box straddles it and is about one line of 10 pt type tall.
    for (const w of page.words) {
      expect(top(w.quad)).toBeLessThan(50);
      expect(bottom(w.quad)).toBeGreaterThan(50);
      expect(bottom(w.quad) - top(w.quad)).toBeGreaterThan(10);
      expect(bottom(w.quad) - top(w.quad)).toBeLessThan(13);
    }
  });

  it("leaves out invisible text: an OCR layer someone else added is not a born-digital text layer", async () => {
    const pdf = fictionalPdf(`${text(20, 150, "Courage Hardware")} ${text(20, 100, "4331.00", 3)}`);
    const pages = await pdfiumTextLayer().read(doc(pdf));
    if (!Array.isArray(pages)) throw new Error("unavailable");
    expect(pages[0].words.map((w) => w.text)).toEqual(["Courage", "Hardware"]);
  });

  it("is unavailable for an image, and for bytes that are not a PDF", async () => {
    expect(await pdfiumTextLayer().read(doc(new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg"))).toEqual({ status: "unavailable", reason: "unsupported" });
    expect(await pdfiumTextLayer().read(doc(new TextEncoder().encode("not a pdf")))).toEqual({ status: "unavailable", reason: "unreadable" });
  });
});

describe("canned PageText", () => {
  it("answers every read with the pages it was given", async () => {
    const pages = [ocrPage("Mickey")];
    const source = cannedPageText(ocr, pages);
    expect(source.source).toEqual(ocr);
    expect(await source.read(doc(new Uint8Array()))).toEqual(pages);
    expect(await cannedPageText(ocr, { status: "unavailable", reason: "unreadable" }).read(doc(new Uint8Array())))
      .toEqual({ status: "unavailable", reason: "unreadable" });
  });
});

describe("PageText routing", () => {
  it("uses the text layer where a page has one, and the next source for the other pages", async () => {
    const pdf = fictionalPdf(text(20, 150, "Dexter's Lab Supplies"), ""); // page 2 is blank: a scan, as far as text goes
    const pages = await pageText([pdfiumTextLayer(), cannedPageText(ocr, [ocrPage("ignored"), ocrPage("Scanned")])]).read(doc(pdf));
    if (!Array.isArray(pages)) throw new Error("unavailable");
    expect(pages.map((p) => p.source.name)).toEqual(["pdfium-text-layer", "fake-ocr"]);
    expect(pages.map((p) => p.words.map((w) => w.text).join(" "))).toEqual(["Dexter's Lab Supplies", "Scanned"]);
  });

  it("does not call the next source when the text layer covers every page", async () => {
    const next = counted(cannedPageText(ocr, [ocrPage("never")]));
    await pageText([pdfiumTextLayer(), next.source]).read(doc(fictionalPdf(text(20, 150, "Courage"))));
    expect(next.calls.n).toBe(0);
  });

  it("sends a photo past the text layer to the next source", async () => {
    const pages = await pageText([pdfiumTextLayer(), cannedPageText(ocr, [ocrPage("Photo")])])
      .read(doc(new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg"));
    expect(pages).toEqual([ocrPage("Photo")]);
  });

  it("is unavailable when no source can read the document", async () => {
    expect(await pageText([pdfiumTextLayer()]).read(doc(new Uint8Array([0x89, 0x50]), "image/png")))
      .toEqual({ status: "unavailable", reason: "unsupported" });
  });
});

describe("PageText cache", () => {
  const store = (): PageCache & { keys: string[] } => {
    const map = new Map<string, Page[]>();
    return { keys: [], get: (k) => map.get(k), set(k, v) { this.keys.push(k); map.set(k, v); } };
  };

  it("keeps each source's pages per (document checksum, source name, model, version)", async () => {
    const cache = store();
    const v1 = counted(cannedPageText(ocr, [ocrPage("Mickey")]));
    const photo = (checksum: string) => doc(new Uint8Array([0xff, 0xd8]), "image/jpeg", checksum);
    await pageText([v1.source], cache).read(photo("aa11"));
    expect(await pageText([v1.source], cache).read(photo("aa11"))).toEqual([ocrPage("Mickey")]);
    expect(v1.calls.n).toBe(1);
    expect(cache.keys).toEqual(["aa11/fake-ocr/cartoon/1"]);

    await pageText([v1.source], cache).read(photo("bb22")); // another document
    const minnie = [{ ...ocrPage("Minnie"), source: { ...ocr, version: "2" } }];
    const v2 = counted(cannedPageText({ ...ocr, version: "2" }, minnie)); // the source changed: read again
    expect(await pageText([v2.source], cache).read(photo("aa11"))).toEqual(minnie);
    expect(v2.calls.n).toBe(1);
    expect(cache.keys).toEqual(["aa11/fake-ocr/cartoon/1", "bb22/fake-ocr/cartoon/1", "aa11/fake-ocr/cartoon/2"]);
  });

  it("does not keep an unavailable answer", async () => {
    const cache = store();
    await pageText([cannedPageText(ocr, { status: "unavailable", reason: "unreadable" })], cache).read(doc(new Uint8Array()));
    expect(cache.keys).toEqual([]);
  });
});

describe("pageText config", () => {
  it("builds the configured sources in order; the default is the text layer", () => {
    expect(fromConfig(PageTextConfig.parse([{ name: "pdfium-text-layer" }])).map((s) => s.source.name)).toEqual(["pdfium-text-layer"]);
  });

  it("rejects a source that is not built", () => {
    expect(PageTextConfig.safeParse([{ name: "ppocr-onnx", tier: "small" }]).success).toBe(false); // 3.2m
    expect(PageTextConfig.safeParse([]).success).toBe(false);
  });
});

describe("ppocr-onnx (deferred to 3.2l/3.2m: the OCR worker, its memory bounds and model files)", () => {
  it.todo("returns word boxes from CTC character positions, not proportional line splits: a fictional line holding two table cells ('Total' and '4331.00' in the next cell) gives the second cell's word box over that cell");
  it.todo("on a fictional raster, a word box lands on its word and is not shifted by the ~10 px page pad");
});
