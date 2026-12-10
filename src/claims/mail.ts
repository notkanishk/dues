// The mail paths that need no Gmail: a zip and an .eml the Claimant sends themselves (design §6 Claim package; claims
// "Dues never sends mail"). Pure: bytes in, bytes out. Nothing here sends, and nothing may.
import PizZip from "pizzip";
import type { ClaimPackage } from "./claims";
import { ZIP_DATE } from "./form";

/** One Bill's file as stored: what the Claimant uploaded or Paperless holds. */
export type BillFile = { readonly billId: string; readonly bytes: Uint8Array; readonly contentType: string };
/** design §6 `file_missing`: a Claim line that has a file is missing it; a package without it is never built. Names the lines. */
export type FileMissing = { readonly ok: false; readonly code: "file_missing"; readonly lines: readonly string[] };
/** The Fund has no mail template, so there is no To, Subject or body for an .eml. */
export type NoMail = { readonly ok: false; readonly code: "no_mail" };

const FORM_NAME = "Claim form.pdf";
// ponytail: the types Bills come in; any other type keeps the package name as is. Add a row when a new type is accepted.
const EXTENSION: Readonly<Record<string, string>> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/gif": ".gif" };

type Attachment = { readonly name: string; readonly bytes: Uint8Array; readonly type: string };

/** The form PDF, then every Bill file in package order under its package name plus its extension; or the lines whose file is missing. */
function attachments(pkg: ClaimPackage, formPdf: Uint8Array, files: readonly BillFile[]): { readonly ok: true; readonly all: readonly Attachment[] } | FileMissing {
  const byBill = new Map(files.map((f) => [f.billId, f]));
  const all: Attachment[] = [{ name: FORM_NAME, bytes: formPdf, type: "application/pdf" }];
  const missing: string[] = [];
  for (const l of pkg.groups.flatMap((g) => g.lines)) {
    if (l.file === null) continue; // a No bill has no file
    const f = byBill.get(l.billId);
    if (!f) {
      missing.push(l.billId);
      continue;
    }
    const type = f.contentType.split(";")[0].trim().toLowerCase();
    const ext = EXTENSION[type] ?? "";
    all.push({ name: l.file.toLowerCase().endsWith(ext) ? l.file : l.file + ext, bytes: f.bytes, type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream" });
  }
  return missing.length ? { ok: false, code: "file_missing", lines: missing } : { ok: true, all };
}

/**
 * The zip for the Claimant to download: the form PDF, every Bill file under its package file name, and mail.txt (To, CC,
 * Subject, body, for copying; left out when the Fund has no mail). Refused, naming each, when a Bill file is missing.
 * Same input, same bytes (entries dated 1980-01-01 local, as the form's .docx).
 */
export function mailZip(pkg: ClaimPackage, formPdf: Uint8Array, files: readonly BillFile[]): { readonly ok: true; readonly zip: Uint8Array } | FileMissing {
  const made = attachments(pkg, formPdf, files);
  if (!made.ok) return made;
  const zip = new PizZip();
  for (const a of made.all) zip.file(a.name, a.bytes, { date: ZIP_DATE });
  if (pkg.mail) zip.file("mail.txt", `To: ${pkg.mail.to.join(", ")}\nCC: ${pkg.mail.cc.join(", ")}\nSubject: ${pkg.mail.subject}\n\n${pkg.mail.body}`, { date: ZIP_DATE });
  return { ok: true, zip: zip.generate({ type: "uint8array", compression: "DEFLATE" }) };
}

const CRLF = "\r\n";
// A boundary is safe if no part line can start with it. Every part is base64, whose alphabet has no "_", so "=_" never begins a line:
// one fixed boundary is collision-free and gives the same bytes for the same input.
const BOUNDARY = "=_dues-claim-mail";
/** Base64 in lines of 76 characters. */
const base64 = (bytes: Uint8Array) => (Buffer.from(bytes).toString("base64").match(/.{1,76}/g) ?? []).join(CRLF);
/** A header value on one line: no line break can start another header. */
const oneLine = (s: string) => s.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, " ").trim();
/** An address list, one address to a line so no line runs long. */
const addresses = (list: readonly string[]) => list.map(oneLine).join(`,${CRLF} `);
/** RFC 2047: printable ASCII as is; otherwise UTF-8 base64 words, cut between characters, each at most 75 characters. */
function subject(s: string): string {
  const one = oneLine(s);
  if (/^[\x20-\x7e]*$/.test(one)) return one;
  const words: string[] = [];
  let chunk = "";
  for (const ch of one) {
    if (Buffer.byteLength(chunk + ch) > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join(`${CRLF} `);
}
/** RFC 2231: a plain quoted name when ASCII, else `filename*=UTF-8''` percent-encoded. */
const filename = (name: string) =>
  /^[\x20-\x7e]*$/.test(name)
    ? `filename="${name.replace(/["\\]/g, "\\$&")}"`
    : `filename*=UTF-8''${encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/**
 * The .eml the Claimant opens in their mail app and sends themselves: an unsent draft (X-Unsent) with To, Cc, Subject,
 * the body as UTF-8 text, then the form PDF and every Bill file as attachments. No Date or Message-ID: the mail app adds
 * them. Refused when the Fund has no mail, or, naming each, when a Bill file is missing. Same input, same bytes.
 */
export function mailEml(pkg: ClaimPackage, formPdf: Uint8Array, files: readonly BillFile[]): { readonly ok: true; readonly eml: Uint8Array } | FileMissing | NoMail {
  if (!pkg.mail) return { ok: false, code: "no_mail" };
  const made = attachments(pkg, formPdf, files);
  if (!made.ok) return made;
  const { to, cc, subject: subj, body } = pkg.mail;
  const part = (headers: string[], bytes: Uint8Array) => `${headers.join(CRLF)}${CRLF}${CRLF}${base64(bytes)}`;
  const parts = [
    part(["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"], Buffer.from(body.replace(/\r?\n/g, CRLF))),
    ...made.all.map((a) => part([`Content-Type: ${a.type}`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; ${filename(a.name)}`], a.bytes)),
  ];
  const head = ["X-Unsent: 1", `To: ${addresses(to)}`, ...(cc.length ? [`Cc: ${addresses(cc)}`] : []), `Subject: ${subject(subj)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${BOUNDARY}"`];
  const eml = head.join(CRLF) + CRLF + CRLF + parts.map((p) => `--${BOUNDARY}${CRLF}${p}${CRLF}`).join("") + `--${BOUNDARY}--${CRLF}`;
  return { ok: true, eml: new TextEncoder().encode(eml) };
}
