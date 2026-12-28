import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Page, PageText } from "@/src/reading/page-text";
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
});
