import { RawExtraction, type ExtractResult, type Extractor } from "./extractor";
import { linesOf } from "./locator";
import type { Page, Unavailable } from "./page-text";

// The reader call (tasks 3.1a, 3.2c, 3.2d): the one thing Intake calls to read a document. It hides the
// Extractor's outcomes behind three answers: a Reading to store, a time to read again, or "couldn't read".

/** How often, and after how long, a document is read again when the reader is `unavailable`. */
export const READ_RETRY = {
  /** Reads of one document, the first included; past this it is "couldn't read". */
  attempts: 4,
  afterMs: {
    quota: 2 * 60 * 60_000, // a usage limit; subscription windows run for hours
    transient: 2 * 60_000, // an outage, a crash, an overlong output
    timeout: 10 * 60_000, // the run took over 3 minutes: give the service room before the next
    version: 6 * 60 * 60_000, // a deploy fault (model or flags): only a redeploy fixes it
    not_installed: 6 * 60 * 60_000, // a deploy fault (no CLI, no /run/dues-reader)
  },
} as const;

export type ReadOutcome =
  /** Store this as a Reading. */
  | { kind: "reading"; extraction: RawExtraction }
  /** Read this document again after `afterMs`, as attempt + 1. */
  | { kind: "retry"; afterMs: number }
  /**
   * Store no Reading; the document shows "couldn't read". signed_out: the reader answered `refused`;
   * unavailable: out of attempts, `cause` the last attempt's reason; suspicious: the bill tried to make the
   * reader do more than read.
   */
  | { kind: "couldnt_read"; reason: "unavailable"; cause: Extract<ExtractResult, { status: "unavailable" }>["reason"] }
  | { kind: "couldnt_read"; reason: "signed_out" | "invalid" | "model_refusal" | "suspicious" };

export type ReadInput = {
  /** Rendered page images (JPEG), at most 4. */
  images: Uint8Array[];
  /** The document's PageText: a text PDF's text layer, a raster bill's OCR. Its words go beside the images. */
  pages: Page[] | Unavailable;
};

/**
 * Build one per worker process. Once the Extractor answers `refused` this reader sends it nothing more:
 * signing in again (`dues-claude-login`) recreates the worker, and with it a fresh reader.
 * `attempt` counts this document's reads, from 1 (not pg-boss's retry count, which starts at 0); anything
 * else is a RangeError.
 */
export function reader(extractor: Extractor) {
  let signedOut = false;
  return {
    /** True once the Extractor answered `refused`: nothing is read until a fresh reader (after dues-claude-login). */
    get signedOut() {
      return signedOut;
    },
    /** Who reads: stored with each Reading. */
    source: extractor.source,
    async read(input: ReadInput, attempt: number): Promise<ReadOutcome> {
      if (!Number.isInteger(attempt) || attempt < 1) throw new RangeError(`attempt counts reads from 1, got ${attempt}`);
      if (signedOut) return { kind: "couldnt_read", reason: "signed_out" };
      const text = textOf(input.pages);
      const result = await extractor.extract({ images: input.images, schema: RawExtraction, ...(text && { textLayer: text }) });
      switch (result.status) {
        case "read": return { kind: "reading", extraction: result.extraction };
        case "refused":
          if (!signedOut) console.warn("bill reader: signed out; no bill is read until someone runs dues-claude-login");
          signedOut = true;
          return { kind: "couldnt_read", reason: "signed_out" };
        case "contract_mismatch": return { kind: "couldnt_read", reason: result.reason };
        case "unavailable":
          return attempt < READ_RETRY.attempts
            ? { kind: "retry", afterMs: READ_RETRY.afterMs[result.reason] }
            : { kind: "couldnt_read", reason: "unavailable", cause: result.reason };
      }
    },
  };
}

/** The pages' words, a line of text per line of words, pages apart by a blank line; "" when there are none. */
function textOf(pages: Page[] | Unavailable) {
  if (!Array.isArray(pages)) return "";
  return pages.map((p) => linesOf(p.words).map((line) => line.map((w) => w.text).join(" ")).join("\n")).join("\n\n").trim();
}
