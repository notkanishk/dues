// Mail attachments fit Gmail's limit (claims spec; design §6 attachment sizing). The order is pure; shrinking is a
// Seam (Shrinker), so the mail's files are copies and the originals, in paperless or wherever the caller read them, never change.
import type { BillFile } from "./mail";

/**
 * Raw bytes of attachments per mail, the form PDF counted. Gmail's 25 MB applies to the encoded mail, and base64 in 76-character
 * lines with CRLF is about ×1.368: 18 MB of files is about 24.63 MB encoded, leaving about 0.37 MB for the body and the headers
 * (a few KB; `mail.test.ts` builds the .eml from files of exactly this size and checks it). Design Open Question 14: confirm with
 * one real ~22 MB draft.
 */
export const RAW_TARGET = 18_000_000;

export type SizeKind = "image" | "scanned_pdf" | "text_pdf";
export type Sized = { readonly bytes: number; readonly kind: SizeKind };
/** One file made smaller for the mail, for the filing review. */
export type Shrunk = { readonly billId: string; readonly kind: "image" | "scanned_pdf"; readonly from: number; readonly to: number };
/** Makes a smaller copy of an image or a scanned PDF; null when it cannot. Never changes the bytes it is given. */
export type Shrinker = { shrink(file: { readonly bytes: Uint8Array; readonly contentType: string }, kind: "image" | "scanned_pdf"): Promise<{ readonly bytes: Uint8Array; readonly contentType: string } | null> };

declare const fitted: unique symbol;
/** The form PDF and Bill files a mail carries, as `fitMail` made them fit: the only input `mailZip` and `mailEml` take. */
export type MailFiles = { readonly formPdf: Uint8Array; readonly files: readonly BillFile[]; readonly [fitted]: true };

const RANK = { image: 0, scanned_pdf: 1, text_pdf: 2 } as const;

/** Indices of the files to shrink, in order: every image, largest first, then every scanned PDF, largest first; text PDFs never. */
export function shrinkOrder(files: readonly Sized[]): number[] {
  return files
    .map((_, i) => i)
    .filter((i) => files[i].kind !== "text_pdf")
    .sort((a, b) => RANK[files[a].kind] - RANK[files[b].kind] || files[b].bytes - files[a].bytes || a - b);
}

/** A Bill file's kind: an image; a scanned PDF only when it is application/pdf and the caller knows it has no text layer; else left alone. */
function kindOf(f: BillFile): SizeKind {
  const type = f.contentType.split(";")[0].trim().toLowerCase();
  return type.startsWith("image/") ? "image" : type === "application/pdf" && f.scanned === true ? "scanned_pdf" : "text_pdf";
}
const mailBytes = (formPdf: Uint8Array, files: readonly BillFile[]) => formPdf.length + files.reduce((sum, f) => sum + f.bytes.length, 0);
/** The form PDF and the files fit one mail as they are: nothing needs shrinking (so no file need be read to choose). */
export const fits = (formPdf: Uint8Array, files: readonly BillFile[], target = RAW_TARGET) => mailBytes(formPdf, files) <= target;
const counted = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Still over the target after every shrink (owner Q21, 14 Dec 2026: one mail per form, never split): names the largest Bill file. */
export type TooBig = { readonly ok: false; readonly code: "too_big"; readonly billId: string };
/** What the filing step shows for `too_big`, with the largest file's name in the package. */
export const tooBigMessage = (fileName: string) => `Still over 25 MB after making files smaller: remove or replace the largest file, ${fileName}`;

/**
 * The mail's files made to fit (claims "Mail attachments fit Gmail's limit"): with the form PDF, while over the target, files
 * are shrunk in `shrinkOrder`; a copy is kept only when smaller. Returns the form PDF and the files for the mail (originals
 * where nothing was shrunk) as `MailFiles`, each file shrunk, and the filing review's line ("3 photos made smaller to fit 25 MB";
 * null when none); or, still over the target, `too_big` naming the largest file as it is after shrinking.
 */
export async function fitMail(formPdf: Uint8Array, files: readonly BillFile[], shrinker: Shrinker, target = RAW_TARGET) {
  let total = mailBytes(formPdf, files);
  const out = [...files];
  const shrunk: Shrunk[] = [];
  const kinds = files.map(kindOf);
  for (const i of shrinkOrder(files.map((f, i) => ({ bytes: f.bytes.length, kind: kinds[i] })))) {
    if (total <= target) break;
    const original = files[i];
    const kind = kinds[i] as Shrunk["kind"];
    const copy = await shrinker.shrink(original, kind);
    if (!copy || copy.bytes.length >= original.bytes.length) continue;
    out[i] = { ...original, bytes: copy.bytes, contentType: copy.contentType };
    total -= original.bytes.length - copy.bytes.length;
    shrunk.push({ billId: original.billId, kind, from: original.bytes.length, to: copy.bytes.length });
  }
  // ponytail: a form PDF over the target on its own (it is under 100 KB) with no Bill files would name nothing; it cannot happen.
  if (total > target) return { ok: false, code: "too_big", billId: out.reduce((a, b) => (b.bytes.length > a.bytes.length ? b : a)).billId } as TooBig;
  const photos = shrunk.filter((s) => s.kind === "image").length;
  const scans = shrunk.length - photos;
  const what = [photos && counted(photos, "photo"), scans && counted(scans, "scanned PDF")].filter(Boolean).join(" and ");
  const mail = { formPdf, files: out } as unknown as MailFiles;
  return { ok: true as const, ...mail, shrunk, note: what ? `${what} made smaller to fit 25 MB` : null };
}
