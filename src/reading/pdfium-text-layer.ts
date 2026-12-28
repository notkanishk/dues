import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import { MAX_BYTES, type Page, type PageTextConfig, type PageTextSource, type Unavailable, type Word } from "./page-text";

// The pdfium-text-layer Adapter behind the PageText port (design §3a). Its own file, so the port and the canned fake
// load no WASM.

/** The configured sources, built in order. */
// ponytail: here while the text layer is the only built source; moves beside the config when ppocr-onnx joins (3.2m).
export function fromConfig(config: PageTextConfig): PageTextSource[] {
  return config.map((entry) => {
    switch (entry.name) {
      case "pdfium-text-layer": return pdfiumTextLayer();
    }
  });
}

const require = createRequire(import.meta.url);
const wasmPath = require.resolve(/* turbopackIgnore: true */ "@embedpdf/pdfium/pdfium.wasm");
const pdfiumVersion: string = JSON.parse(readFileSync(new URL("../package.json", `file://${wasmPath}`), "utf8")).version;
let pdfium: Promise<WrappedPdfiumModule> | undefined;

function loadPdfium() {
  pdfium ??= init({ wasmBinary: readFileSync(wasmPath).buffer } as never).then((m) => (m.PDFiumExt_Init(), m));
  return pdfium;
}

// Text render modes 3 (drawn nowhere) and 7 (clip only): invisible, the mark of an OCR layer added over a scan.
const INVISIBLE = new Set([3, 7]);
/** Over this many pages the document is unreadable, not cut short: no bill is that long, and a cut would hide pages. */
export const MAX_PAGES = 200;
// FPDF_PageToDevice gives whole device pixels: mapping onto a page this many times larger keeps 0.001 pt.
const SCALE = 1000;

/**
 * The PDF's own text layer and nothing else: a source typed by its name, so a composite or OCR source (which finds words on
 * a scan) cannot stand in where only the text layer may tell a scan (the Claim package's attachment sizing).
 */
export type TextLayer = PageTextSource & { readonly source: { readonly name: "pdfium-text-layer" } };

const unreadable: Unavailable = { status: "unavailable", reason: "unreadable" };

/**
 * The PDF's own text layer through PDFium: each character's loose box (its full cell, so a value's box has a steady
 * line height), grouped into words at whitespace and line ends. Boxes are in the page as displayed: the crop box,
 * origin its top-left, y down, turned by /Rotate. Invisible text is left out: that is someone else's OCR over a scan
 * (paperless's archive PDF), not a born-digital layer, so such a page falls to the next source. Text off the page is
 * left out and text over its edge is clipped.
 */
export function pdfiumTextLayer(): TextLayer {
  const source = { name: "pdfium-text-layer" as const, model: "pdfium", version: pdfiumVersion };
  return {
    source,
    async read({ bytes, mime }) {
      if (mime !== "application/pdf") return { status: "unavailable", reason: "unsupported" };
      if (bytes.length > MAX_BYTES) return unreadable;
      // ponytail: no timeout in-process; the web reads through a child with one (page-text.ts childTextLayer). The worker's comes with 3.2l/3.2m.
      let m: WrappedPdfiumModule | undefined;
      let data = 0, rect = 0, xy = 0, doc = 0, page = 0, text = 0;
      try {
        m = await loadPdfium();
        const pdf = m;
        const heap = () => (pdf.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8; // emscripten types are not installed
        const { malloc } = pdf.pdfium.wasmExports;
        data = malloc(bytes.length);
        rect = malloc(16);
        xy = malloc(8);
        if (!data || !rect || !xy) return unreadable;
        heap().set(bytes, data);
        doc = pdf.FPDF_LoadMemDocument(data, bytes.length, "");
        if (!doc) return unreadable;
        const count = pdf.FPDF_GetPageCount(doc);
        if (count > MAX_PAGES) return unreadable;
        const pages: Page[] = [];
        for (let index = 0; index < count; index++) {
          page = pdf.FPDF_LoadPage(doc, index);
          if (!page) return unreadable;
          text = pdf.FPDFText_LoadPage(page);
          if (!text) return unreadable;
          const width = pdf.FPDF_GetPageWidthF(page); // as displayed: the crop box, turned by /Rotate
          const height = pdf.FPDF_GetPageHeightF(page);
          if (Math.max(width, height) * SCALE > 2 ** 31 - 1) return unreadable; // device pixels are 32-bit ints
          const shown = page;
          const toPage = (x: number, y: number) => {
            pdf.FPDF_PageToDevice(shown, 0, 0, Math.round(width * SCALE), Math.round(height * SCALE), 0, x, y, xy, xy + 4);
            const [dx, dy] = new Int32Array(heap().buffer, xy, 2);
            return [dx / SCALE, dy / SCALE];
          };
          const words: Word[] = [];
          let word: { text: string; x0: number; y0: number; x1: number; y1: number } | undefined;
          const end = () => { if (word) words.push({ text: word.text, quad: [[word.x0, word.y0], [word.x1, word.y0], [word.x1, word.y1], [word.x0, word.y1]] }); word = undefined; };
          for (let i = 0; i < pdf.FPDFText_CountChars(text); i++) {
            const char = String.fromCodePoint(pdf.FPDFText_GetUnicode(text, i));
            const object = pdf.FPDFText_GetTextObject(text, i);
            if (/\s/.test(char) || !object || INVISIBLE.has(pdf.FPDFTextObj_GetTextRenderMode(object))) { end(); continue; }
            pdf.FPDFText_GetLooseCharBox(text, i, rect);
            const [l, t, r, b] = new Float32Array(heap().buffer, rect, 4); // FS_RECTF, PDF user space (y up)
            const [[ax, ay], [bx, by]] = [toPage(l, t), toPage(r, b)];
            const box = { x0: Math.max(0, Math.min(ax, bx)), y0: Math.max(0, Math.min(ay, by)), x1: Math.min(width, Math.max(ax, bx)), y1: Math.min(height, Math.max(ay, by)) };
            if (box.x1 <= box.x0 || box.y1 <= box.y0) { end(); continue; } // off the page
            if (!word) word = { text: char, ...box };
            else Object.assign(word, { text: word.text + char, x0: Math.min(word.x0, box.x0), y0: Math.min(word.y0, box.y0), x1: Math.max(word.x1, box.x1), y1: Math.max(word.y1, box.y1) });
          }
          end();
          pdf.FPDFText_ClosePage(text);
          text = 0;
          pdf.FPDF_ClosePage(page);
          page = 0;
          pages.push({ width, height, source, words });
        }
        return pages;
      } catch {
        pdfium = undefined; // an aborted module is not reused: the next read loads a fresh one
        m = undefined;
        return unreadable;
      } finally {
        try {
          if (m) {
            if (text) m.FPDFText_ClosePage(text);
            if (page) m.FPDF_ClosePage(page);
            if (doc) m.FPDF_CloseDocument(doc);
            for (const p of [xy, rect, data]) if (p) m.pdfium.wasmExports.free(p);
          }
        } catch {
          pdfium = undefined;
        }
      }
    },
  };
}
