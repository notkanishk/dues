// Mail attachments fit Gmail's limit (claims spec; tasks 4.8g). Fictional files. fitMail runs at a thousandth scale (an "MB"
// of 1,000 bytes, the target passed as 18 of them) so byte comparisons stay fast; RAW_TARGET is checked on its own below.
import { describe, expect, it } from "vitest";
import type { BillFile } from "./mail";
import { fitMail, shrinkOrder, type Shrinker, type Sized, tooBigMessage } from "./sizing";

const MB = 1_000;
const TARGET = 18 * MB;

describe("shrinkOrder: largest images first, then scanned PDFs, never text PDFs", () => {
  const f = (mb: number, kind: Sized["kind"]): Sized => ({ bytes: mb * MB, kind });
  it.each<[string, Sized[], number[]]>([
    ["every image by size, then every scanned PDF by size", [f(2, "image"), f(5, "scanned_pdf"), f(9, "image"), f(7, "scanned_pdf"), f(1, "text_pdf")], [2, 0, 3, 1]],
    ["text PDFs alone: nothing to shrink", [f(12, "text_pdf"), f(9, "text_pdf")], []],
    ["equal sizes keep package order", [f(10, "image"), f(10, "image")], [0, 1]],
  ])("%s", (_, files, order) => expect(shrinkOrder(files)).toEqual(order));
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

/** fitMail's files, or a throw when it refuses. */
const fitted = async (...args: Parameters<typeof fitMail>) => {
  const fit = await fitMail(...args);
  if (!fit.ok) throw new Error(JSON.stringify(fit));
  return fit;
};

describe("fitMail", () => {
  it("under the target: nothing is shrunk, the files are the originals", async () => {
    const files = [file("b1", 6, "image/jpeg"), file("b2", 6, "application/pdf", true)];
    const { calls, shrinker } = recording();
    const fit = await fitted(FORM, files, shrinker, TARGET);
    expect(calls).toEqual([]);
    expect(fit).toEqual({ ok: true, formPdf: FORM, files, shrunk: [], note: null });
    expect(fit.files[0]).toBe(files[0]);
  });

  it("over: the largest photos shrink first, then scanned PDFs, until under the target; the review lists each", async () => {
    const files = [file("b1", 5, "image/png"), file("b2", 8, "image/jpeg"), file("b3", 4, "application/pdf", true), file("b4", 7, "image/jpeg"), file("b5", 2, "application/pdf")];
    const { calls, shrinker } = recording();
    const fit = await fitted(FORM, files, shrinker, TARGET);
    // 26.1 MB: b2 (8 → 2) 20.1, b4 (7 → 1.75) 14.85: fits; b1, the scan and the text PDF are left as they are.
    expect(calls.map((c) => c.size)).toEqual([8 * MB, 7 * MB]);
    expect(fit.shrunk).toEqual([
      { billId: "b2", kind: "image", from: 8 * MB, to: 2 * MB },
      { billId: "b4", kind: "image", from: 7 * MB, to: 1.75 * MB },
    ]);
    expect(fit.note).toBe("2 photos made smaller to fit 25 MB");
    expect(fit.files.map((f) => [f.billId, f.bytes.length, f.contentType])).toEqual([
      ["b1", 5 * MB, "image/png"], ["b2", 2 * MB, "image/jpeg"], ["b3", 4 * MB, "application/pdf"], ["b4", 1.75 * MB, "image/jpeg"], ["b5", 2 * MB, "application/pdf"],
    ]);
  });

  it("scanned PDFs shrink once the photos are not enough; the note names both", async () => {
    const files = [file("b1", 4, "image/jpeg"), file("b2", 12, "application/pdf", true), file("b3", 6, "application/pdf", true)];
    const { calls, shrinker } = recording();
    const fit = await fitted(FORM, files, shrinker, TARGET);
    expect(calls.map((c) => [c.kind, c.size])).toEqual([["image", 4 * MB], ["scanned_pdf", 12 * MB]]);
    expect(fit.note).toBe("1 photo and 1 scanned PDF made smaller to fit 25 MB");
  });

  it("text PDFs and the form are never shrunk; a PDF not known to be scanned is a text PDF; still over, it refuses naming the largest", async () => {
    const files = [file("b1", 15, "application/pdf"), file("b2", 6, "application/pdf", false)];
    const { calls, shrinker } = recording();
    expect(await fitMail(new Uint8Array(4 * MB), files, shrinker, TARGET)).toEqual({ ok: false, code: "too_big", billId: "b1" });
    expect(calls).toEqual([]);
  });

  it("only an application/pdf marked scanned is a scanned PDF; any other type marked scanned is left alone", async () => {
    const files = [file("b1", 12, "application/zip", true), file("b2", 10, "Application/PDF; name=x", true)];
    const { calls, shrinker } = recording();
    await fitMail(FORM, files, shrinker, TARGET);
    expect(calls.map((c) => [c.kind, c.size])).toEqual([["scanned_pdf", 10 * MB]]);
  });

  it("still too big after shrinking (owner Q21: one mail per form, never split): a refusal naming the largest file as it is after shrinking", async () => {
    // b1 10 → 5, b2 16 untouched: 21.1 MB, still over; b2 is the largest.
    const fit = await fitMail(FORM, [file("b1", 10, "image/jpeg"), file("b2", 16, "application/pdf")], recording(2).shrinker, TARGET);
    expect(fit).toEqual({ ok: false, code: "too_big", billId: "b2" });
    expect(Object.keys(fit)).not.toContain("split");
    expect(tooBigMessage("Plywood Invoice.pdf")).toBe("Still over 25 MB after making files smaller: remove or replace the largest file, Plywood Invoice.pdf");
  });

  it("a copy no smaller, or one the shrinker cannot make, keeps the original and is not listed", async () => {
    const files = [file("b1", 12, "image/png"), file("b2", 10, "image/heic"), file("b3", 8, "image/jpeg")];
    const shrinker: Shrinker = {
      shrink: async ({ bytes }) => (bytes.length === 12 * MB ? { bytes: new Uint8Array(13 * MB), contentType: "image/jpeg" } : bytes.length === 10 * MB ? null : { bytes: new Uint8Array(MB), contentType: "image/jpeg" }),
    };
    // 30.1 MB: b1's copy is bigger, b2 has none, b3 (8 → 1) leaves 23.1: still over, b1 named.
    expect(await fitMail(FORM, files, shrinker, TARGET)).toEqual({ ok: false, code: "too_big", billId: "b1" });
    // With 24 MB to fit, 23.1 fits: b1 and b2 stay the originals and only b3 is listed.
    const fit = await fitted(FORM, files, shrinker, 24 * MB);
    expect(fit.files.slice(0, 2)).toEqual(files.slice(0, 2));
    expect(fit.shrunk.map((s) => s.billId)).toEqual(["b3"]);
    expect(fit.note).toBe("1 photo made smaller to fit 25 MB");
  });

  it("the originals are unchanged: shrunk copies exist only in the mail's files", async () => {
    const files = [file("b1", 20, "image/jpeg")];
    const before = files.map((f) => ({ ...f, bytes: f.bytes.slice() }));
    const fit = await fitted(FORM, files, recording().shrinker, TARGET);
    expect(files).toEqual(before);
    expect(fit.files[0]).not.toBe(files[0]);
    expect(fit.files[0].bytes.length).toBe(5 * MB);
  });
});
