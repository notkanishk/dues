import { z } from "zod";

// The Extractor port (design §3, ADR 0006): a bill's pages in, values as printed out.
// Invariants: no conversion, no confidence, no Claimant data; a file may hold several invoices;
// unreadable fields are null, never guessed.

const printed = z.string().nullable();

/**
 * RawExtraction, contract 2 (frozen, task 1.6). Values exactly as printed, each with its printed label. One addition
 * (28 Dec 2026, SPEC-people §1), optional so every earlier Reading still parses: payee_is_person, whether a payment's payee
 * is a person rather than a shop; absent or "unknown" counts as a shop, never asked. One more kind (29 Dec 2026, SPEC-people §4):
 * order_confirmation, an online order's confirmation, Payment proof of the payment it matches, never a bill.
 */
export const RawExtraction = z.strictObject({
  invoices: z.array(
    z.strictObject({
      kind: z.enum(["tax_invoice", "ecommerce_invoice", "receipt", "handwritten_bill", "payment_confirmation", "order_confirmation", "other"]),
      vendor_name: printed,
      vendor_gstin: printed,
      bill_number: printed,
      bill_number_label: printed,
      bill_date: printed,
      bill_date_label: printed,
      grand_total: printed,
      grand_total_label: printed,
      payee_is_person: z.enum(["yes", "no", "unknown"]).optional(),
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

export type Extractor = { readonly source: ReaderSource; extract(input: ExtractInput): Promise<ExtractResult> };
