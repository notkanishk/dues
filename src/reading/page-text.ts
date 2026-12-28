import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { POPPLER_TIMEOUT_MS, poppler } from "@/src/images/jpeg";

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

/** Over this, a document is refused unread: no bill is that big, and copying it (into the WASM heap, off paperless) is not free. */
export const MAX_BYTES = 50 * 1024 * 1024;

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

/** Page text children at once, per text layer (fix round 3, item B). */
const CHILDREN = 2;

/**
 * The PDF text layer read in a child process (`argv`: the command that reads a PDF on stdin and writes its pages as JSON),
 * stopped past `timeoutMs`: a crafted PDF holds only that process, never the web server. Stopped, failed or not JSON: unreadable.
 */
export function childTextLayer(argv: readonly string[], timeoutMs = POPPLER_TIMEOUT_MS): PageTextSource & { readonly source: { readonly name: "pdfium-text-layer" } } {
  const unreadable: Unavailable = { status: "unavailable", reason: "unreadable" };
  // At most CHILDREN read at once; the rest wait their turn here (a batch of bills asks for all of them on one load).
  let running = 0;
  const waiting: (() => void)[] = [];
  const turn = () => (running < CHILDREN ? (running++, Promise.resolve()) : new Promise<void>((r) => waiting.push(r)));
  const done = () => { const next = waiting.shift(); if (next) next(); else running--; }; // a waiter takes this one's place
  return {
    source: { name: "pdfium-text-layer", model: "pdfium", version: "lazy" },
    async read({ bytes, mime }) {
      if (mime !== "application/pdf") return { status: "unavailable", reason: "unsupported" };
      if (bytes.length > MAX_BYTES) return unreadable;
      await turn();
      const out = await poppler([...argv], bytes, timeoutMs).finally(done); // ponytail: poppler's runner runs any command; one helper for a child with a time limit
      try {
        const r = out && JSON.parse(new TextDecoder().decode(out));
        return Array.isArray(r) || r?.status === "unavailable" ? r : unreadable;
      } catch {
        return unreadable;
      }
    },
  };
}

/**
 * The PDF text layer as the web server reads it (the claim page's sizing, bill review's boxes): in a child process with a
 * time limit (scripts/page-text.ts; page-text.js beside the server in the image).
 * ponytail: the version is "lazy", so the claim package's sizing never caches by it; give it pdfium's own if a cache needs it.
 */
export const lazyTextLayer = childTextLayer([
  process.execPath,
  existsSync(join(/* turbopackIgnore: true */ process.cwd(), "page-text.js")) ? "page-text.js" : "scripts/page-text.ts",
]);

/** The fake: answers every read with what it was given. */
export function cannedPageText(source: Source, result: Page[] | Unavailable): PageTextSource {
  return { source, read: async () => result };
}

// ---- config ----

/** `pageText`, in order. Only built sources parse; `ppocr-onnx` ({name, tier}) joins with task 3.2m. Built by `fromConfig`. */
export const PageTextConfig = z.array(z.discriminatedUnion("name", [z.strictObject({ name: z.literal("pdfium-text-layer") })])).min(1);
export type PageTextConfig = z.infer<typeof PageTextConfig>;
export const defaultPageTextConfig: PageTextConfig = [{ name: "pdfium-text-layer" }];
