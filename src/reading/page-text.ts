import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import { z } from "zod";

// PageText (design §3a, ADR 0007): a document's pages as words with boxes, from whichever source can read them.
// ponytail: geometry is float page points, and that is safe: a box is a measurement compared only with tolerances
// (line overlap, sliver width), never summed into money, never an exact fact. Money never touches this file.

export type Point = readonly [x: number, y: number];
/** Corners top-left, top-right, bottom-right, bottom-left, in page points, origin top-left, y down. */
export type Quad = readonly [Point, Point, Point, Point];
export type Word = { text: string; quad: Quad; conf?: number };
export type Source = { name: string; model: string; version: string };
export type Page = { width: number; height: number; source: Source; words: Word[] };
/** unsupported: this source does not read this kind of file; unreadable: it should, but the bytes would not open. */
export type Unavailable = { status: "unavailable"; reason: "unsupported" | "unreadable" };
/** checksum: the stored document's checksum, the cache key's first part. */
export type PageDocument = { bytes: Uint8Array; mime: string; checksum: string };

/** The port. Pages come back in document order. */
export type PageText = { read(doc: PageDocument): Promise<Page[] | Unavailable> };
/** One Adapter behind the port, with what it is (part of the cache key). */
export type PageTextSource = PageText & { source: Source };
/** Where read pages are kept (a table, later). Never holds an unavailable answer. */
export type PageCache = {
  get(key: string): Page[] | undefined | Promise<Page[] | undefined>;
  set(key: string, pages: Page[]): void | Promise<void>;
};

/**
 * Reads with the sources in order: each page comes from the first source that finds words on it, so a born-digital
 * page uses its text layer and the others fall to OCR. Unavailable only when no source reads the document.
 */
export function pageText(sources: readonly PageTextSource[], cache?: PageCache): PageText {
  return {
    async read(doc) {
      let pages: Page[] | undefined;
      let missed: Unavailable = { status: "unavailable", reason: "unsupported" };
      for (const source of sources) {
        if (pages?.every((p) => p.words.length > 0)) break;
        const read = await readCached(source, doc, cache);
        if (!Array.isArray(read)) { missed = read; continue; }
        // ponytail: the next source reads the whole document, even pages already covered; pass the page list when OCR lands (3.2m).
        pages = pages ? pages.map((p, i) => (p.words.length > 0 || !read[i]?.words.length ? p : read[i])) : read;
      }
      return pages ?? missed;
    },
  };
}

async function readCached(source: PageTextSource, doc: PageDocument, cache?: PageCache) {
  const { name, model, version } = source.source;
  const key = `${doc.checksum}/${name}/${model}/${version}`;
  const kept = await cache?.get(key);
  if (kept) return kept;
  const read = await source.read(doc);
  if (Array.isArray(read)) await cache?.set(key, read);
  return read;
}

/** The fake: answers every read with what it was given. */
export function cannedPageText(source: Source, result: Page[] | Unavailable): PageTextSource {
  return { source, read: async () => result };
}

// ---- config ----

/** `pageText`, in order. Only built sources parse; `ppocr-onnx` ({name, tier}) joins with task 3.2m. */
export const PageTextConfig = z.array(z.discriminatedUnion("name", [z.strictObject({ name: z.literal("pdfium-text-layer") })])).min(1);
export type PageTextConfig = z.infer<typeof PageTextConfig>;
export const defaultPageTextConfig: PageTextConfig = [{ name: "pdfium-text-layer" }];

export function fromConfig(config: PageTextConfig): PageTextSource[] {
  return config.map((entry) => {
    switch (entry.name) {
      case "pdfium-text-layer": return pdfiumTextLayer();
    }
  });
}

// ---- pdfium-text-layer ----

const require = createRequire(import.meta.url);
const wasmPath = require.resolve("@embedpdf/pdfium/pdfium.wasm");
const pdfiumVersion: string = JSON.parse(readFileSync(new URL("../package.json", `file://${wasmPath}`), "utf8")).version;
let pdfium: Promise<WrappedPdfiumModule> | undefined;

function loadPdfium() {
  pdfium ??= init({ wasmBinary: readFileSync(wasmPath).buffer } as never).then((m) => (m.PDFiumExt_Init(), m));
  return pdfium;
}

const INVISIBLE = 3; // text render mode 3: drawn nowhere, the mark of an OCR layer added over a scan

/**
 * The PDF's own text layer through PDFium: each character's loose box (its full cell, so a value's box has a steady
 * line height), grouped into words at whitespace and line ends. Invisible text is left out: that is someone else's
 * OCR over a scan (paperless's archive PDF), not a born-digital layer, so such a page falls to the next source.
 */
export function pdfiumTextLayer(): PageTextSource {
  const source = { name: "pdfium-text-layer", model: "pdfium", version: pdfiumVersion };
  return {
    source,
    async read({ bytes, mime }) {
      if (mime !== "application/pdf") return { status: "unavailable", reason: "unsupported" };
      const m = await loadPdfium();
      const heap = () => (m.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8; // emscripten types are not installed
      const data = m.pdfium.wasmExports.malloc(bytes.length);
      const rect = m.pdfium.wasmExports.malloc(16);
      heap().set(bytes, data);
      const doc = m.FPDF_LoadMemDocument(data, bytes.length, "");
      try {
        if (!doc) return { status: "unavailable", reason: "unreadable" };
        const pages: Page[] = [];
        for (let index = 0; index < m.FPDF_GetPageCount(doc); index++) {
          const page = m.FPDF_LoadPage(doc, index);
          const text = m.FPDFText_LoadPage(page);
          const width = m.FPDF_GetPageWidthF(page);
          const height = m.FPDF_GetPageHeightF(page);
          // ponytail: page rotation is ignored (boxes are in the unrotated page); handle /Rotate when a rotated bill shows up.
          const words: Word[] = [];
          let word: { text: string; x0: number; y0: number; x1: number; y1: number } | undefined;
          const end = () => { if (word) words.push({ text: word.text, quad: [[word.x0, word.y0], [word.x1, word.y0], [word.x1, word.y1], [word.x0, word.y1]] }); word = undefined; };
          for (let i = 0; i < m.FPDFText_CountChars(text); i++) {
            const char = String.fromCodePoint(m.FPDFText_GetUnicode(text, i));
            const object = m.FPDFText_GetTextObject(text, i);
            if (/\s/.test(char) || !object || m.FPDFTextObj_GetTextRenderMode(object) === INVISIBLE) { end(); continue; }
            m.FPDFText_GetLooseCharBox(text, i, rect);
            const [l, t, r, b] = new Float32Array(heap().buffer, rect, 4); // FS_RECTF, PDF space (y up)
            const box = { x0: l, y0: height - t, x1: r, y1: height - b };
            if (!word) word = { text: char, ...box };
            else Object.assign(word, { text: word.text + char, x0: Math.min(word.x0, box.x0), y0: Math.min(word.y0, box.y0), x1: Math.max(word.x1, box.x1), y1: Math.max(word.y1, box.y1) });
          }
          end();
          m.FPDFText_ClosePage(text);
          m.FPDF_ClosePage(page);
          pages.push({ width, height, source, words });
        }
        return pages;
      } finally {
        if (doc) m.FPDF_CloseDocument(doc);
        m.pdfium.wasmExports.free(rect);
        m.pdfium.wasmExports.free(data);
      }
    },
  };
}
