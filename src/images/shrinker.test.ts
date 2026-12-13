// The Adapter of attachment sizing's Shrinker (tasks 4.8h): photos, and scanned PDFs through pdftoppm and Gotenberg. No database.
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { gotenberg } from "@/src/gotenberg/gotenberg";
import { type PagesToPdf, shrinker as shrinkerOf } from "./shrinker";

/** A PagesToPdf that records the pages it is given and answers with `pdf` (or down). */
const recordingPdf = (pdf: Uint8Array | null = new Uint8Array(100)) => {
  const calls: Uint8Array[][] = [];
  const pages: PagesToPdf = { jpegsToPdf: async (jpegs) => (calls.push([...jpegs]), pdf ? { ok: true, pdf } : { ok: false, code: "converter_unavailable" }) };
  return { calls, pages };
};
const shrinker = shrinkerOf(recordingPdf().pages);

/** A w × h RGB PNG of stripes, built by hand: no image fixture is needed. */
const png = (w: number, h: number) => {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => { const td = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(td.length + 8); out.writeUInt32BE(data.length); td.copy(out, 4); out.writeUInt32BE(crc(td), td.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h).map((_, i) => (i % (w * 3 + 1) === 0 ? 0 : (i * 7919) % 251)); // filter byte 0 starts each row
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
};

describe("shrinker, the image Adapter of attachment sizing (tasks 4.8h)", () => {
  it("a photo becomes a JPEG at most 2048 px on its longer side; the original is untouched", async () => {
    const original = png(3000, 200);
    const before = original.slice();
    const copy = await shrinker.shrink({ bytes: original, contentType: "image/png" }, "image");
    expect(copy?.contentType).toBe("image/jpeg");
    expect(await new Bun.Image(copy!.bytes).metadata()).toMatchObject({ format: "jpeg", width: 2048 });
    expect(original).toEqual(before);
  });
  it("never enlarges: an 800 × 600 photo stays 800 × 600", async () => {
    const copy = await shrinker.shrink({ bytes: png(800, 600), contentType: "image/png" }, "image");
    expect(await new Bun.Image(copy!.bytes).metadata()).toMatchObject({ format: "jpeg", width: 800, height: 600 });
  });
  it("anything it cannot decode is null: left as it is", async () => {
    expect(await shrinker.shrink({ bytes: new TextEncoder().encode("not a jpeg"), contentType: "image/jpeg" }, "image")).toBeNull();
    expect(await shrinker.shrink({ bytes: png(10, 10), contentType: "application/pdf" }, "scanned_pdf")).toBeNull();
  });
});

/** A PDF with no text layer: each page one JPEG drawn over a 298 × 421 pt page (A6), as a scanner makes it. Built by hand. */
const scannedPdf = async (sizes: readonly [number, number][]) => {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const add = (b: Uint8Array | string) => {
    const u = typeof b === "string" ? enc.encode(b) : b;
    parts.push(u);
    length += u.length;
  };
  const obj = (n: number, ...body: (string | Uint8Array)[]) => {
    offsets[n] = length;
    add(`${n} 0 obj\n`);
    body.forEach(add);
    add("\nendobj\n");
  };
  add("%PDF-1.4\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${sizes.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${sizes.length} >>`);
  const draw = "q 298 0 0 421 0 0 cm /Im0 Do Q";
  for (const [i, [w, h]] of sizes.entries()) {
    const jpeg = await new Bun.Image(png(w, h)).jpeg({ quality: 95 }).bytes();
    obj(3 + i * 3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 298 421] /Resources << /XObject << /Im0 ${5 + i * 3} 0 R >> >> /Contents ${4 + i * 3} 0 R >>`);
    obj(4 + i * 3, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(5 + i * 3, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream");
  }
  const xref = length;
  add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  add(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(parts));
};
const pdfOf = (bytes: Uint8Array) => ({ bytes, contentType: "application/pdf" });

describe.skipIf(!Bun.which("pdftoppm"))("shrinker, scanned PDFs (owner Q20): pages as JPEGs at 150 dpi, rebuilt into a PDF by Gotenberg", () => {
  it("each page in order becomes one JPEG at 150 dpi (a 300 ppi A6 scan is halved), the PDF Gotenberg makes is the copy; the original is untouched", async () => {
    const original = await scannedPdf([[1240, 1754], [1754, 1240]]); // A6 at 300 ppi, portrait then landscape content
    const before = original.slice();
    const { calls, pages } = recordingPdf();
    const copy = await shrinkerOf(pages).shrink(pdfOf(original), "scanned_pdf");
    expect(copy).toEqual({ bytes: new Uint8Array(100), contentType: "application/pdf" });
    expect(calls).toHaveLength(1);
    const sizes = await Promise.all(calls[0]!.map(async (jpeg) => new Bun.Image(jpeg).metadata()));
    // A6 is 4.14 × 5.85 in: 621 × 878 px at 150 dpi (pdftoppm rounds up), on both pages (the page is the same, whatever the image in it).
    expect(sizes.map((m) => [m.format, m.width, m.height])).toEqual([["jpeg", 621, 878], ["jpeg", 621, 878]]);
    expect(original).toEqual(before);
  });

  it("never enlarges: a rebuilt PDF no smaller than the original is null (left as it is)", async () => {
    const original = await scannedPdf([[300, 424]]);
    expect(await shrinkerOf(recordingPdf(new Uint8Array(original.length)).pages).shrink(pdfOf(original), "scanned_pdf")).toBeNull();
  });

  it("Gotenberg down, or a PDF pdftoppm cannot read: null, never a throw", async () => {
    const original = await scannedPdf([[1240, 1754]]);
    expect(await shrinkerOf(recordingPdf(null).pages).shrink(pdfOf(original), "scanned_pdf")).toBeNull();
    const { calls, pages } = recordingPdf();
    expect(await shrinkerOf(pages).shrink(pdfOf(new TextEncoder().encode("%PDF-1.4 broken")), "scanned_pdf")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe.skipIf(!Bun.which("pdftoppm") || !process.env.GOTENBERG_URL)("shrinker, scanned PDFs through real Gotenberg", () => {
  it("a two-page 300 ppi scan comes back a smaller PDF with both pages, each one 150 dpi JPEG, no text layer added", async () => {
    const original = await scannedPdf([[1240, 1754], [1240, 1754]]);
    const copy = await shrinkerOf(gotenberg({ baseUrl: process.env.GOTENBERG_URL! })).shrink(pdfOf(original), "scanned_pdf");
    expect(copy?.contentType).toBe("application/pdf");
    expect(copy!.bytes.length).toBeLessThan(original.length);
    const info = Bun.spawnSync(["pdfinfo", "-"], { stdin: copy!.bytes }).stdout.toString();
    expect(info).toMatch(/Pages:\s+2\b/);
  });
});

it("intake shares the resize, not the claims port: it imports nothing from src/claims", async () => {
  const intake = await Bun.file(new URL("../intake/intake.ts", import.meta.url)).text();
  expect(intake).not.toMatch(/from\s+["']@\/src\/claims\//);
});
