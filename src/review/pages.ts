// A Bill's file as page images for bill review (round 2, 23 Dec, item 4): read through Dues' own Paperless account, read
// only, and rendered on our server with poppler (pdftoppm); an image file is shown as it is. Cached on disk per file
// checksum, so a file is fetched and rendered once.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageJpeg } from "@/src/images/jpeg";
import type { Paperless } from "@/src/paperless/paperless";
import type { Page, PageText } from "@/src/reading/page-text";

/** Bill review only ever reads: a download, never annotate or upload. */
export type ReadPaperless = Pick<Paperless, "download">;
export type PageSize = { readonly width: number; readonly height: number };
/** text: the file's page text, where the bill's values are found (null: none could be read); absent: never asked for. */
export type Rendered = { readonly mime: string; readonly pages: readonly PageSize[]; readonly text?: readonly Page[] | null };

/** ponytail: a long file shows its first 20 pages; a bill is one to three. Raise if a real bill runs longer. */
export const MAX_PAGES = 20;
const DPI = 150;
const SHOWN = /^image\/(png|jpeg|webp|gif)$/;

const sizeOf = async (bytes: Uint8Array): Promise<PageSize | null> => {
  try {
    const m = await new Bun.Image(bytes).metadata();
    return { width: m.width, height: m.height };
  } catch {
    return null;
  }
};

/** text: read each file's page text too, kept with its pages (bill review's boxes); none for a payment's screenshot. */
export function pageImages(paperless: ReadPaperless | null, dir = join(/* turbopackIgnore: true */ tmpdir(), "dues-pages"), text?: PageText) {
  const inFlight = new Map<string, Promise<Rendered | null>>();
  const at = (checksum: string) => join(/* turbopackIgnore: true */ dir, checksum);

  /** replace: a copy kept before page text was asked for is there; it goes only once this render has succeeded. */
  async function render(paperlessId: number, checksum: string, version: number | null, replace: boolean): Promise<Rendered | null> {
    if (!paperless) return null;
    // The file its checksum names: the root's own, or a later file by its paperless version (a newer file, P13).
    const got = await paperless.download(paperlessId, "original", version ?? paperlessId);
    if (got.status !== "ok") return null;
    const bytes = got.value;
    const files: { bytes: Uint8Array; size: PageSize }[] = [];
    let mime = "image/jpeg";
    const isPdf = new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-";
    if (isPdf) {
      for (let n = 1; n <= MAX_PAGES; n++) {
        const page = await pageJpeg(bytes, n, DPI);
        const size = page && (await sizeOf(page));
        if (!page || !size) break;
        files.push({ bytes: page, size });
      }
    } else {
      const size = await sizeOf(bytes);
      const m = size && (await new Bun.Image(bytes).metadata()).format;
      if (!size || !m || !SHOWN.test(`image/${m}`)) return null;
      mime = `image/${m}`;
      files.push({ bytes, size });
    }
    if (!files.length) return null;
    const out = at(checksum);
    const tmp = `${out}.${process.pid}.${Date.now()}`;
    const read = text && (await text.read({ bytes, mime: isPdf ? "application/pdf" : mime, checksum }).catch(() => null));
    const rendered: Rendered = { mime, pages: files.map((f) => f.size), ...(text && { text: Array.isArray(read) ? read : null }) };
    // A read that failed or ran out of time is never kept as no text: kept without it, the next load reads again (round 3, item B).
    // ponytail: that load renders the pages again too; keep pages and text apart if a failing file is ever common.
    const failed = !!text && !Array.isArray(read) && read?.reason !== "unsupported";
    try {
      await mkdir(tmp, { recursive: true });
      await Promise.all(files.map((f, i) => writeFile(join(/* turbopackIgnore: true */ tmp, String(i + 1)), f.bytes)));
      await writeFile(join(/* turbopackIgnore: true */ tmp, "meta.json"), JSON.stringify(failed ? { mime, pages: rendered.pages } : rendered));
      if (replace) await rm(out, { recursive: true, force: true });
      await rename(tmp, out).catch(() => {}); // another render won the race: its copy is the same file
    } finally {
      await rm(tmp, { recursive: true, force: true }); // gone once renamed; left behind by a lost race or a failed write
    }
    return rendered;
  }

  return {
    /** The file's pages, rendered once per checksum; null when it cannot be fetched or shown. version: a later file's, null the root's. */
    async pages(paperlessId: number, checksum: string | null, version: number | null = null): Promise<Rendered | null> {
      if (!checksum || !/^[0-9a-f]{64}$/.test(checksum)) return null;
      let kept: Rendered | null = null;
      try {
        kept = JSON.parse(await readFile(join(/* turbopackIgnore: true */ at(checksum), "meta.json"), "utf8")) as Rendered;
        if (!text || "text" in kept) return kept; // a copy kept before page text was asked for is made again, once
      } catch {}
      let p = inFlight.get(checksum);
      if (!p) {
        p = render(paperlessId, checksum, version, !!kept).catch(() => null).finally(() => inFlight.delete(checksum));
        inFlight.set(checksum, p);
      }
      return (await p) ?? kept; // a render that failed (Paperless down) leaves the copy kept, shown without boxes

    },
    /** One rendered page's bytes and type, from the cache only; null when it was never rendered. */
    async page(checksum: string, n: number): Promise<{ bytes: Uint8Array; mime: string } | null> {
      if (!/^[0-9a-f]{64}$/.test(checksum) || !Number.isSafeInteger(n) || n < 1 || n > MAX_PAGES) return null;
      try {
        const meta = JSON.parse(await readFile(join(/* turbopackIgnore: true */ at(checksum), "meta.json"), "utf8")) as Rendered;
        return { bytes: new Uint8Array(await readFile(join(/* turbopackIgnore: true */ at(checksum), String(n)))), mime: meta.mime };
      } catch {
        return null;
      }
    },
  };
}
export type PageImages = ReturnType<typeof pageImages>;
