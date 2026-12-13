// The image Adapter of attachment sizing's Shrinker (tasks 4.8h). Pure: no database, so it runs in every suite.
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { shrinker } from "./shrinker";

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
  it("anything it cannot decode, and every scanned PDF, is null: left as it is", async () => {
    expect(await shrinker.shrink({ bytes: new TextEncoder().encode("not a jpeg"), contentType: "image/jpeg" }, "image")).toBeNull();
    expect(await shrinker.shrink({ bytes: png(10, 10), contentType: "application/pdf" }, "scanned_pdf")).toBeNull();
  });
});

it("intake shares the resize, not the claims port: it imports nothing from src/claims", async () => {
  const intake = await Bun.file(new URL("../intake/intake.ts", import.meta.url)).text();
  expect(intake).not.toMatch(/from\s+["']@\/src\/claims\//);
});
