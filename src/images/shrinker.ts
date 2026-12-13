import type { Shrinker } from "@/src/claims/sizing";
import { jpegWithin } from "./jpeg";

// The image Adapter of the claims Shrinker Seam (design §6 attachment sizing), outside src/claims as the Gotenberg Adapter is:
// claims code stays pure and imports no runtime image API.

/** The longest side of a photo in the mail, as the reader sees it (design §3 rendering). */
const MAX_SIDE = 2048;

/**
 * A photo as a JPEG at most 2048 px on its longer side, never upscaled; null when Bun cannot decode it. ponytail: scanned
 * PDFs get null (left as they are) until a tool in the worker image can rebuild one smaller (owner question, tasks 4.8h).
 */
export const shrinker: Shrinker = {
  async shrink({ bytes }, kind) {
    if (kind !== "image") return null;
    const jpeg = await jpegWithin(bytes, MAX_SIDE);
    return jpeg && { bytes: jpeg, contentType: "image/jpeg" };
  },
};
