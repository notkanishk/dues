import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Page, PageText } from "@/src/reading/page-text";
import { pageJpeg } from "@/src/images/jpeg";
import { pdfiumTextLayer } from "@/src/reading/pdfium-text-layer";
import { pageImages, type ReadPaperless } from "./pages";

// Round 2, item 4: a bill's file as pages, read only, rendered with pdftoppm and cached per checksum. Fictional bill.
const pdf = new Uint8Array(await readFile(join(import.meta.dirname, "../../test/fixtures/evals/gold/courage-hardware/document.pdf")));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const counting = (bytes: Uint8Array | null) => {
  const calls: unknown[][] = [];
  const p: ReadPaperless = {
    async download(...a) {
      calls.push(a);
      return bytes ? { status: "ok", value: bytes } : { status: "unavailable", reason: "network" };
    },
  };
  return { p, calls };
};

describe("bill review's page images", () => {
  it("renders a PDF's pages once per checksum, from the root's own file", async () => {
    const { p, calls } = counting(pdf);
    const imgs = pageImages(p, await mkdtemp(join(tmpdir(), "pages-")));
    const first = await imgs.pages(41, sha(pdf));
    expect(first?.pages.length).toBeGreaterThan(0);
    expect(first!.pages[0].width).toBeGreaterThan(first!.pages[0].height / 3);
    expect(await imgs.pages(41, sha(pdf))).toEqual(first);
    expect(calls).toEqual([[41, "original", 41]]); // fetched once, read only
    const page = await imgs.page(sha(pdf), 1);
    expect(page?.mime).toBe("image/jpeg");
    expect(page?.bytes.length).toBeGreaterThan(1000);
    expect(await imgs.page(sha(pdf), first!.pages.length + 1)).toBeNull();
  });
  it("a file it can't fetch is no pages (the screen says it couldn't show it); a path-like checksum is refused", async () => {
    const { p } = counting(null);
    const imgs = pageImages(p, await mkdtemp(join(tmpdir(), "pages-")));
    expect(await imgs.pages(42, "a".repeat(64))).toBeNull();
    expect(await imgs.page("../etc", 1)).toBeNull();
    expect(await pageImages(null).pages(42, "b".repeat(64))).toBeNull();
  });
  it("a render that loses the race to another's copy leaves no temp folder behind", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pages-"));
    await mkdir(join(dir, sha(pdf)));
    await writeFile(join(dir, sha(pdf), "1"), "the other render's page"); // its copy, still being written
    await pageImages(counting(pdf).p, dir).pages(43, sha(pdf));
    expect(await readdir(dir)).toEqual([sha(pdf)]);
  });
  it("reads the file's page text with its pages, once per checksum, and a newer file by its own version", async () => {
    const { p, calls } = counting(pdf);
    const words: Page[] = [{ width: 595, height: 842, source: { name: "canned", model: "cartoon", version: "1" }, words: [] }];
    const reads: string[] = [];
    const text: PageText = { read: async (doc) => (reads.push(doc.mime), words) };
    const imgs = pageImages(p, await mkdtemp(join(tmpdir(), "pages-")), text);
    expect((await imgs.pages(44, sha(pdf), 47))?.text).toEqual(words);
    expect((await imgs.pages(44, sha(pdf), 47))?.text).toEqual(words);
    expect([calls, reads]).toEqual([[[44, "original", 47]], ["application/pdf"]]);
  });

  // ---- fix round 2 (28 Dec) ----
  it("Paperless down: a copy kept before page text was asked for still shows, and is not wiped", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pages-"));
    await pageImages(counting(pdf).p, dir).pages(45, sha(pdf)); // kept with no page text
    const text: PageText = { read: async () => [] };
    const down = pageImages(counting(null).p, dir, text);
    expect((await down.pages(45, sha(pdf)))?.pages.length).toBeGreaterThan(0);
    expect(await down.page(sha(pdf), 1)).not.toBeNull();
    expect((await pageImages(counting(pdf).p, dir, text).pages(45, sha(pdf)))?.text).toEqual([]); // up again: made again, with text
  });
  it("the page image and its text are the same page box (the crop box), so boxes sit where the words are", async () => {
    const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /CropBox [0 0 300 800] >>"];
    let src = "%PDF-1.4\n";
    const at = objs.map((o, i) => { const n = src.length; src += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; });
    const x = src.length;
    src += `xref\n0 4\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
    const cropped = new TextEncoder().encode(src);
    const r = await pageImages(counting(cropped).p, await mkdtemp(join(tmpdir(), "pages-")), pdfiumTextLayer()).pages(46, sha(cropped));
    const [img, txt] = [r!.pages[0]!, (r!.text as Page[])[0]!];
    expect(txt.width / txt.height).toBeCloseTo(300 / 800, 2);
    expect(img.width / img.height).toBeCloseTo(txt.width / txt.height, 2);
  });

  // ---- fix round 3 (28 Dec) ----
  it("item B: a page text read that failed or ran out of time is never kept as no text; the next load reads again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pages-"));
    const words: Page[] = [{ width: 595, height: 842, source: { name: "canned", model: "cartoon", version: "1" }, words: [] }];
    const answers: (() => Promise<Page[] | { status: "unavailable"; reason: "unreadable" }>)[] = [
      async () => ({ status: "unavailable", reason: "unreadable" }),
      async () => { throw new Error("child gone"); },
      async () => words,
    ];
    const text: PageText = { read: () => answers.shift()!() };
    const imgs = pageImages(counting(pdf).p, dir, text);
    expect((await imgs.pages(48, sha(pdf)))?.text).toBeNull();
    expect((await imgs.pages(48, sha(pdf)))?.text).toBeNull();
    expect((await imgs.pages(48, sha(pdf)))?.text).toEqual(words);
    expect(answers).toHaveLength(0);
  });
  it("item B: a file the text layer does not read (unsupported) is kept as no text, read once", async () => {
    const jpg = (await pageJpeg(pdf, 1, 30))!; // a photo of a bill
    let reads = 0;
    const text: PageText = { read: async () => (reads++, { status: "unavailable", reason: "unsupported" }) };
    const imgs = pageImages(counting(jpg).p, await mkdtemp(join(tmpdir(), "pages-")), text);
    expect((await imgs.pages(49, sha(jpg)))?.text).toBeNull();
    expect((await imgs.pages(49, sha(jpg)))?.text).toBeNull();
    expect(reads).toBe(1);
  });
});
