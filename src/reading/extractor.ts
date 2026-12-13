import { z } from "zod";

// The Extractor port (design §3, ADR 0006): a bill's pages in, values as printed out.
// Invariants: no conversion, no confidence, no Claimant data; a file may hold several invoices;
// unreadable fields are null, never guessed.

const printed = z.string().nullable();

/** RawExtraction, contract 2 (frozen, task 1.6). Values exactly as printed, each with its printed label. */
export const RawExtraction = z.strictObject({
  invoices: z.array(
    z.strictObject({
      kind: z.enum(["tax_invoice", "ecommerce_invoice", "receipt", "handwritten_bill", "payment_confirmation", "other"]),
      vendor_name: printed,
      vendor_gstin: printed,
      bill_number: printed,
      bill_number_label: printed,
      bill_date: printed,
      bill_date_label: printed,
      grand_total: printed,
      grand_total_label: printed,
    }),
  ),
});
export type RawExtraction = z.infer<typeof RawExtraction>;

export type ExtractInput = {
  /** Rendered page images (JPEG), at most 4 (design §3 rendering rules). */
  images: Uint8Array[];
  /** The PDF text layer, for a text PDF; PageText text for a raster bill (design §3a). */
  textLayer?: string;
  /** The contract to read into: today always RawExtraction (contract 2). */
  schema: typeof RawExtraction;
};

export type ExtractResult =
  | { status: "read"; extraction: RawExtraction }
  /**
   * Try again later; bounded retry belongs to the caller. quota: a usage limit; version: the reader cannot
   * run this model or rejects how it was called; not_installed: the reader's program, or the dir it runs in,
   * is missing or unusable in this deployment. version and not_installed are deploy faults, retried only
   * 6 h apart (READ_RETRY in read.ts) so a redeploy can fix them before the attempts run out.
   */
  | { status: "unavailable"; reason: "quota" | "transient" | "version" | "timeout" | "not_installed" }
  /** Signed out, expired or revoked: skip this reader until someone signs in again. */
  | { status: "refused" }
  /** No usable reading. suspicious: the bill tried to make the reader do more than read; never use it. */
  | { status: "contract_mismatch"; reason: "invalid" | "model_refusal" | "suspicious" };

/** Who reads (design §3 "Readings"): its name, model and version make one Reading per document. */
export type ReaderSource = { name: string; model: string; version: string };

/**
 * A reader's model family, one vote in the fold (design §3 "Readings"): the claude-cli Adapter is Anthropic's; otherwise
 * the model's own name says, self-declared for a Claude Code Reading. "unknown" is never a second vote.
 * ponytail: three families by name prefix; a new provider adds its row here.
 */
export function familyOf({ name, model }: Pick<ReaderSource, "name" | "model">) {
  const m = model.trim().toLowerCase();
  if (name === "claude-cli" || /^claude\b/.test(m)) return "anthropic";
  if (/^(gpt|chatgpt|o\d)\b/.test(m)) return "openai";
  if (/^gemini\b/.test(m)) return "google";
  return "unknown";
}
export type Extractor = { readonly source: ReaderSource; extract(input: ExtractInput): Promise<ExtractResult> };
