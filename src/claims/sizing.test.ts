// Mail attachments fit Gmail's limit (claims spec; tasks 4.8g). Fictional files. fitMail runs at a thousandth scale (an "MB"
// of 1,000 bytes, the target passed as 18 of them) so byte comparisons stay fast; RAW_TARGET is checked on its own below.
import { describe, expect, it } from "vitest";
import type { BillFile } from "./mail";
import { fitMail, RAW_TARGET, shrinkOrder, type Shrinker, type Sized } from "./sizing";

const MB = 1_000;
const TARGET = 18 * MB;

describe("shrinkOrder: largest images first, then scanned PDFs, never text PDFs", () => {
  const f = (id: string, mb: number, kind: Sized["kind"]): Sized => ({ id, bytes: mb * MB, kind });
  it.each<[string, Sized[], string[]]>([
    ["under the target: nothing", [f("photo", 6, "image"), f("scan", 6, "scanned_pdf")], []],
    ["exactly the target: nothing", [f("photo", 18, "image")], []],
    ["over: every image by size, then every scanned PDF by size", [f("small", 2, "image"), f("scan", 5, "scanned_pdf"), f("big", 9, "image"), f("scan2", 7, "scanned_pdf"), f("text", 1, "text_pdf")], ["big", "small", "scan2", "scan"]],
    ["text PDFs alone over the target: nothing to shrink", [f("text", 12, "text_pdf"), f("text2", 9, "text_pdf")], []],
    ["equal sizes keep package order", [f("a", 10, "image"), f("b", 10, "image")], ["a", "b"]],
  ])("%s", (_, files, order) => expect(shrinkOrder(files, TARGET)).toEqual(order));
});

/** A file of `mb` MB; a fill byte tells copies apart. */
const file = (billId: string, mb: number, contentType: string, scanned?: boolean): BillFile => ({ billId, bytes: new Uint8Array(mb * MB).fill(billId.length), contentType, ...(scanned !== undefined && { scanned }) });
const FORM = new Uint8Array(MB / 10);
/** Records each call; a file shrinks to a quarter, as JPEG for a photo. */
const recording = (factor = 4) => {
  const calls: { size: number; contentType: string; kind: string }[] = [];
  const shrinker: Shrinker = {
    async shrink({ bytes, contentType }, kind) {
      calls.push({ size: bytes.length, contentType, kind });
      return { bytes: new Uint8Array(Math.floor(bytes.length / factor)), contentType: kind === "image" ? "image/jpeg" : contentType };
    },
  };
  return { calls, shrinker };
};

describe("fitMail", () => {
  it("under the target: nothing is shrunk, the files are the originals", async () => {
    const files = [file("b1", 6, "image/jpeg"), file("b2", 6, "application/pdf", true)];
    const { calls, shrinker } = recording();
    const fit = await fitMail(FORM, files, shrinker, TARGET);
    expect(calls).toEqual([]);
    expect(fit).toEqual({ files, shrunk: [], note: null, split: false });
    expect(fit.files[0]).toBe(files[0]);
  });

  it("over: the largest photos shrink first, then scanned PDFs, until under the target; the review lists each", async () => {
    const files = [file("b1", 5, "image/png"), file("b2", 8, "image/jpeg"), file("b3", 4, "application/pdf", true), file("b4", 7, "image/jpeg"), file("b5", 2, "application/pdf")];
    const { calls, shrinker } = recording();
    const fit = await fitMail(FORM, files, shrinker, TARGET);
    // 26.1 MB: b2 (8 → 2) 20.1, b4 (7 → 1.75) 14.85: fits; b1, the scan and the text PDF are left as they are.
    expect(calls.map((c) => c.size)).toEqual([8 * MB, 7 * MB]);
    expect(fit.shrunk).toEqual([
      { billId: "b2", kind: "image", from: 8 * MB, to: 2 * MB },
      { billId: "b4", kind: "image", from: 7 * MB, to: 1.75 * MB },
    ]);
    expect(fit.note).toBe("2 photos made smaller to fit 25 MB");
    expect(fit.split).toBe(false);
    expect(fit.files.map((f) => [f.billId, f.bytes.length, f.contentType])).toEqual([
      ["b1", 5 * MB, "image/png"], ["b2", 2 * MB, "image/jpeg"], ["b3", 4 * MB, "application/pdf"], ["b4", 1.75 * MB, "image/jpeg"], ["b5", 2 * MB, "application/pdf"],
    ]);
  });

  it("scanned PDFs shrink once the photos are not enough; the note names both", async () => {
    const files = [file("b1", 4, "image/jpeg"), file("b2", 12, "application/pdf", true), file("b3", 6, "application/pdf", true)];
    const { calls, shrinker } = recording();
    const fit = await fitMail(FORM, files, shrinker, TARGET);
    expect(calls.map((c) => [c.kind, c.size])).toEqual([["image", 4 * MB], ["scanned_pdf", 12 * MB]]);
    expect(fit.note).toBe("1 photo and 1 scanned PDF made smaller to fit 25 MB");
    expect(fit.split).toBe(false);
  });

  it("text PDFs and the form are never shrunk; a PDF not known to be scanned is a text PDF", async () => {
    const files = [file("b1", 15, "application/pdf"), file("b2", 6, "application/pdf", false)];
    const { calls, shrinker } = recording();
    const fit = await fitMail(new Uint8Array(4 * MB), files, shrinker, TARGET);
    expect(calls).toEqual([]);
    expect(fit.files).toEqual(files);
    expect(fit.split).toBe(true);
  });

  it("still too big after shrinking: Dues offers to split the Claim into two mails", async () => {
    const files = [file("b1", 10, "image/jpeg"), file("b2", 16, "application/pdf")];
    const fit = await fitMail(FORM, files, recording(2).shrinker, TARGET);
    expect(fit.shrunk.map((s) => s.billId)).toEqual(["b1"]);
    expect(fit.split).toBe(true);
  });

  it("a copy no smaller, or one the shrinker cannot make, keeps the original and is not listed", async () => {
    const files = [file("b1", 12, "image/png"), file("b2", 10, "image/heic")];
    const shrinker: Shrinker = { shrink: async ({ bytes }) => (bytes.length === 12 * MB ? { bytes: new Uint8Array(13 * MB), contentType: "image/jpeg" } : null) };
    const fit = await fitMail(FORM, files, shrinker, TARGET);
    expect(fit.files).toEqual(files);
    expect(fit.shrunk).toEqual([]);
    expect(fit.note).toBeNull();
    expect(fit.split).toBe(true);
  });

  it("the originals are unchanged: shrunk copies exist only in the mail's files", async () => {
    const files = [file("b1", 20, "image/jpeg")];
    const before = files.map((f) => ({ ...f, bytes: f.bytes.slice() }));
    const fit = await fitMail(FORM, files, recording().shrinker, TARGET);
    expect(files).toEqual(before);
    expect(fit.files[0]).not.toBe(files[0]);
    expect(fit.files[0].bytes.length).toBe(5 * MB);
  });

  it("the target is about 18 MB raw: base64 adds a third, and Gmail's 25 MB applies to the encoded mail", () => {
    expect(RAW_TARGET).toBe(18_000_000);
    expect((RAW_TARGET * 4) / 3).toBeLessThan(25_000_000);
  });
});
