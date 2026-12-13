// The one Bun image resize, shared by intake's reader images (design §3 rendering) and attachment sizing's image Adapter (design §6).

/**
 * A JPEG at most `maxSide` px on its longer side; null when Bun cannot decode the bytes. Never larger than the source unless
 * `enlarge` (the reader's images keep their long-standing upscale to `maxSide`; a mail's copy must only ever shrink).
 */
export async function jpegWithin(bytes: Uint8Array, maxSide: number, enlarge = false): Promise<Uint8Array | null> {
  try {
    return await new Bun.Image(bytes).resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: !enlarge }).jpeg().bytes();
  } catch {
    return null;
  }
}
