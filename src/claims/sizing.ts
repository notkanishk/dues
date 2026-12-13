// Mail attachments fit Gmail's limit (claims spec; design §6 attachment sizing). The order is pure; shrinking is a
// Seam (Shrinker), so the mail's files are copies and the originals, in paperless or wherever the caller read them, never change.
import type { BillFile } from "./mail";

/** Raw bytes of attachments per mail: base64 adds about a third and Gmail's 25 MB applies to the encoded mail (design Open Question 14: confirm with one real ~22 MB draft). */
export const RAW_TARGET = 18_000_000;

export type SizeKind = "image" | "scanned_pdf" | "text_pdf";
export type Sized = { readonly id: string; readonly bytes: number; readonly kind: SizeKind };
/** One file made smaller for the mail, for the filing review. */
export type Shrunk = { readonly billId: string; readonly kind: "image" | "scanned_pdf"; readonly from: number; readonly to: number };
/** Makes a smaller copy of an image or a scanned PDF; null when it cannot. Never changes the bytes it is given. */
export type Shrinker = { shrink(file: { readonly bytes: Uint8Array; readonly contentType: string }, kind: "image" | "scanned_pdf"): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> };

const RANK = { image: 0, scanned_pdf: 1 } as const;

/** Over the target: every image, largest first, then every scanned PDF, largest first; text PDFs never. Under it: nothing. */
export function shrinkOrder(files: readonly Sized[], target = RAW_TARGET): string[] {
  if (files.reduce((sum, f) => sum + f.bytes, 0) <= target) return [];
  return files
    .filter((f) => f.kind !== "text_pdf")
    .sort((a, b) => RANK[a.kind as keyof typeof RANK] - RANK[b.kind as keyof typeof RANK] || b.bytes - a.bytes)
    .map((f) => f.id);
}

/** A Bill file's kind: a PDF is scanned only when the caller knows it has no text layer; anything else that is a PDF is left alone. */
const kindOf = (f: BillFile): SizeKind => (f.contentType.toLowerCase().startsWith("image/") ? "image" : f.scanned ? "scanned_pdf" : "text_pdf");
const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The mail's Bill files made to fit (claims "Mail attachments fit Gmail's limit"): with the form PDF, over the target, files
 * are shrunk in `shrinkOrder` until the total fits; a copy is kept only when smaller. Returns the files for the mail (originals
 * where nothing was shrunk), each file shrunk, the filing review's line ("3 photos made smaller to fit 25 MB"; null when none),
 * and `split`: still over the target, so Dues offers to split the Claim into two mails.
 */
export async function fitMail(formPdf: Uint8Array, files: readonly BillFile[], shrinker: Shrinker, target = RAW_TARGET) {
  // ponytail: the mail's body and headers are left out of the total; they are a few KB beside the 7 MB of margin.
  let total = formPdf.length + files.reduce((sum, f) => sum + f.bytes.length, 0);
  const out = [...files];
  const shrunk: Shrunk[] = [];
  for (const id of shrinkOrder(files.map((f, i) => ({ id: String(i), bytes: f.bytes.length, kind: kindOf(f) })), target - formPdf.length)) {
    if (total <= target) break;
    const original = files[Number(id)];
    const kind = kindOf(original) as Shrunk["kind"];
    const copy = await shrinker.shrink(original, kind);
    if (!copy || copy.bytes.length >= original.bytes.length) continue;
    out[Number(id)] = { ...original, bytes: copy.bytes, contentType: copy.contentType };
    total -= original.bytes.length - copy.bytes.length;
    shrunk.push({ billId: original.billId, kind, from: original.bytes.length, to: copy.bytes.length });
  }
  const photos = shrunk.filter((s) => s.kind === "image").length;
  const scans = shrunk.length - photos;
  const what = [photos && counted(photos, "photo"), scans && counted(scans, "scanned PDF")].filter(Boolean).join(" and ");
  return { files: out, shrunk, note: what ? `${what} made smaller to fit 25 MB` : null, split: total > target };
}
