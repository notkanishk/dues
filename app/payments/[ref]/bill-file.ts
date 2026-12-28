// "Add the bill" (owner P2 = A, 28 Dec 2026): the one check of a picked file, run by the page before it sends and by the
// action before Paperless. The kinds Intake reads (intake.ts imagesOf): a PDF, or a photo Bun's image decoder opens.
// Judged by the file's first bytes, never its name or the browser's type.

/** The largest bill Dues sends (Next's serverActions.bodySizeLimit leaves room for it and the form around it). */
export const MAX_BILL_BYTES = 20 * 1024 * 1024;

const KINDS: readonly { mime: string; is: (b: Uint8Array) => boolean }[] = [
  { mime: "application/pdf", is: (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 }, // %PDF
  { mime: "image/jpeg", is: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", is: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: "image/webp", is: (b) => String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP" },
];

/** The file's kind by its first 12 bytes and its size: its mime, or why it is refused. */
export const billFile = (size: number, head: Uint8Array): { mime: string } | "too_big" | "wrong_type" =>
  size > MAX_BILL_BYTES ? "too_big" : (KINDS.find((k) => k.is(head)) ? { mime: KINDS.find((k) => k.is(head))!.mime } : "wrong_type");

/** The same check on a File, as the page and the action both have one. */
export const checkBillFile = async (file: Blob) => billFile(file.size, new Uint8Array(await file.slice(0, 12).arrayBuffer()));
