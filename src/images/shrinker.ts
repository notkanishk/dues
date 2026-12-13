import type { ConverterUnavailable } from "@/src/claims/form";
import type { Shrinker } from "@/src/claims/sizing";
import { jpegWithin, pageJpeg, poppler } from "./jpeg";

// The Adapter of the claims Shrinker Seam (design §6 attachment sizing), outside src/claims as the Gotenberg Adapter is:
// claims code stays pure and imports no runtime image API.

/** The longest side of a photo in the mail, as the reader sees it (design §3 rendering). */
const MAX_SIDE = 2048;
/**
 * A scanned PDF's pages are rendered at 150 dpi, JPEG quality 75 (owner Q20): an A4 page is 1240 × 1754 px, so 8 pt print
 * is about 17 px tall, still sharp to read and to read again; scanners save at 200–300 dpi, so this is a half to a ninth of
 * the pixels. Lower (100 dpi) blurs small print and handwriting; quality 75 is libjpeg's default trade, no visible blocking on text.
 */
const SCAN_DPI = 150;
const SCAN_QUALITY = 75;
/** More pages than any bill: a PDF past this is left as it is rather than rendered page by page. */
const MAX_SCAN_PAGES = 100;
/**
 * The longest side of a rendered page: an A4 page at 150 dpi is 1754 px, so only an outsized page (a poster, a bogus page size)
 * renders below 150 dpi, and no page can ask pdftoppm for a bitmap big enough to exhaust memory. Not `pdftoppm -scale-to`: that
 * sets the long side exactly, so it would enlarge every ordinary page to 2200 px.
 */
const MAX_PAGE_PX = 2200;

/** Rebuilds a PDF from JPEG pages, in order: the Gotenberg Adapter's `jpegsToPdf`; tests use a fake. */
export type PagesToPdf = { jpegsToPdf(pages: readonly Uint8Array[]): Promise<{ readonly ok: true; readonly pdf: Uint8Array } | ConverterUnavailable> };

/**
 * A scanned PDF's every page as a JPEG at SCAN_DPI (lower for a page over MAX_PAGE_PX), in order; null if any page will not
 * render (a copy never drops a page).
 */
async function scanPages(pdf: Uint8Array): Promise<Uint8Array[] | null> {
  // -f/-l: one "Page N size: W x H pts" line per page, past the last page ignored.
  const info = new TextDecoder().decode((await poppler(["pdfinfo", "-f", "1", "-l", `${MAX_SCAN_PAGES}`, "-"], pdf)) ?? new Uint8Array());
  const count = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1] ?? 0);
  if (count < 1 || count > MAX_SCAN_PAGES) return null;
  const longest = new Map([...info.matchAll(/^Page\s+(\d+) size:\s+([\d.]+) x ([\d.]+) pts/gm)].map((m) => [Number(m[1]), Math.max(Number(m[2]), Number(m[3]))]));
  const pages: Uint8Array[] = [];
  for (let n = 1; n <= count; n++) {
    const pts = longest.get(n);
    if (!pts) return null;
    const page = await pageJpeg(pdf, n, Math.min(SCAN_DPI, Math.floor((MAX_PAGE_PX * 72) / pts)), SCAN_QUALITY);
    if (!page) return null;
    pages.push(page);
  }
  return pages;
}

/**
 * Smaller copies for the mail: a photo as a JPEG at most 2048 px on its longer side, never upscaled; a scanned PDF (no text
 * layer, so nothing is lost) as its pages at 150 dpi rebuilt into a PDF by Gotenberg. Null when it cannot, or when the copy is
 * not smaller: never an enlarged file. The original bytes are only read.
 */
export function shrinker(pdfs: PagesToPdf): Shrinker {
  return {
    async shrink({ bytes }, kind) {
      if (kind === "image") {
        const jpeg = await jpegWithin(bytes, MAX_SIDE);
        return jpeg && { bytes: jpeg, contentType: "image/jpeg" };
      }
      const pages = await scanPages(bytes);
      // Any failure (Gotenberg's 400/422 thrown as an Adapter bug, down, a timeout) leaves the PDF as it was: fitMail goes on.
      const rebuilt = pages && (await pdfs.jpegsToPdf(pages).catch(() => null));
      return rebuilt?.ok && rebuilt.pdf.length < bytes.length ? { bytes: rebuilt.pdf, contentType: "application/pdf" } : null;
    },
  };
}
