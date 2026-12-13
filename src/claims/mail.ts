// The mail paths that need no Gmail: a zip and an .eml the Claimant sends themselves (design §6 Claim package; claims
// "Dues never sends mail"). Pure: bytes in, bytes out. Nothing here sends, and nothing may.
import PizZip from "pizzip";
import { type ClaimPackage, type FileNameClash, plainLine } from "./claims";
import { ZIP_DATE } from "./form";
import type { MailFiles } from "./sizing";

/** One Bill's file as stored: what the Claimant uploaded or Paperless holds. */
export type BillFile = {
  readonly billId: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
  /** A PDF with no text layer (PageText found no words on any page, as intake decides): attachment sizing may shrink it. Absent: a text PDF, never shrunk. */
  readonly scanned?: boolean;
};
/** design §6 `file_missing`: a Claim line that has a file is missing it; a package without it is never built. Names the lines. */
export type FileMissing = { readonly ok: false; readonly code: "file_missing"; readonly lines: readonly string[] };
/** The Fund has no mail template, so there is no To, Subject or body for an .eml. */
export type NoMail = { readonly ok: false; readonly code: "no_mail" };

const MAIL_NAME = "mail.txt";
/** Two entries a mail app or file system would take for one file: case and Unicode form ignored. */
const entryKey = (name: string) => name.normalize("NFC").toLowerCase();
// ponytail: the types Bills come in; any other type keeps the package name as is. Add a row when a new type is accepted.
const EXTENSION: Readonly<Record<string, string>> = { "application/pdf": ".pdf", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "image/gif": ".gif" };

type Attachment = { readonly name: string; readonly bytes: Uint8Array; readonly type: string };

/** The form PDF, then every Bill file in package order under its package name plus its extension; or the lines whose file is missing. */
function attachments(pkg: ClaimPackage, formPdf: Uint8Array, files: readonly BillFile[]): { readonly ok: true; readonly all: readonly Attachment[] } | FileMissing | FileNameClash {
  const byBill = new Map(files.map((f) => [f.billId, f]));
  const form = `${pkg.form}.pdf`;
  const all: Attachment[] = [{ name: form, bytes: formPdf, type: "application/pdf" }];
  const missing: string[] = [];
  const clash: string[] = [];
  const taken = new Set([entryKey(form), entryKey(MAIL_NAME)]);
  for (const l of pkg.groups.flatMap((g) => g.lines)) {
    if (l.file === null) continue; // a No bill has no file
    const f = byBill.get(l.billId);
    if (!f) {
      missing.push(l.billId);
      continue;
    }
    const type = f.contentType.split(";")[0].trim().toLowerCase();
    const ext = EXTENSION[type] ?? "";
    const name = l.file + ext;
    // fileNames made the names unique; this is the last guard, on the entry names themselves (a type with no known extension).
    if (taken.has(entryKey(name))) clash.push(l.billId);
    taken.add(entryKey(name));
    all.push({ name, bytes: f.bytes, type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : "application/octet-stream" });
  }
  if (missing.length) return { ok: false, code: "file_missing", lines: missing };
  return clash.length ? { ok: false, code: "file_name_clash", lines: clash } : { ok: true, all };
}

/**
 * The zip for the Claimant to download: the form PDF, every Bill file under its package file name, and mail.txt (To, CC,
 * Subject, body, for copying; left out when the Fund has no mail). Refused, naming each, when a Bill file is missing.
 * Same input, same bytes (entries dated 1980-01-01 local, as the form's .docx). Takes only `fitMail`'s output, never raw files.
 */
export function mailZip(pkg: ClaimPackage, { formPdf, files }: MailFiles): { readonly ok: true; readonly zip: Uint8Array } | FileMissing | FileNameClash {
  const made = attachments(pkg, formPdf, files);
  if (!made.ok) return made;
  const zip = new PizZip();
  for (const a of made.all) zip.file(a.name, a.bytes, { date: ZIP_DATE });
  if (pkg.mail) zip.file(MAIL_NAME, `To: ${oneLine(pkg.mail.to.join(", "))}\nCC: ${oneLine(pkg.mail.cc.join(", "))}\nSubject: ${oneLine(pkg.mail.subject)}\n\n${pkg.mail.body}`, { date: ZIP_DATE });
  return { ok: true, zip: zip.generate({ type: "uint8array", compression: "DEFLATE" }) };
}

const CRLF = "\r\n";
// A boundary is safe if no part line can start with it. Every part is base64, whose alphabet has no "_", so "=_" never begins a line:
// one fixed boundary is collision-free and gives the same bytes for the same input.
const BOUNDARY = "=_dues-claim-mail";
/** Base64 in lines of 76 characters. */
const base64 = (bytes: Uint8Array) => (Buffer.from(bytes).toString("base64").match(/.{1,76}/g) ?? []).join(CRLF);
/** A header value on one line: no line break can start another header. */
const oneLine = plainLine;
const ascii = (s: string) => /^[\x20-\x7e]*$/.test(s);
/** A header line break: CRLF and one space, which a reader unfolds to that space. */
const FOLD = `${CRLF} `;
/** Header lines stay at most this long where they can (RFC 5322 §2.2.1); no line ever nears 998. */
const WIDTH = 78;
/** RFC 2047: UTF-8 base64 words cut between characters, each at most 60 characters (36 bytes), so a line with its name or "Subject: " stays under 78. */
function encodedWords(s: string): string[] {
  const words: string[] = [];
  let chunk = "";
  for (const ch of s) {
    if (Buffer.byteLength(chunk + ch) > 36) {
      words.push(chunk);
      chunk = "";
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`);
}
/**
 * An address list, one address to a line. A display name that is not ASCII becomes encoded words, the address after them
 * on its own line. ponytail: an address part that is not ASCII is left as typed (RFC 6532 mail apps read it); a plain ASCII
 * display name is left as typed too, quoting for specials is the caller's. Refuse if the Fund ever allows such addresses.
 */
const addresses = (list: readonly string[]) =>
  list
    .map((entry) => {
      const one = oneLine(entry);
      const named = /^(.*?)\s*<([^<>]*)>$/.exec(one);
      const name = named?.[1].replace(/^"(.*)"$/, "$1") ?? "";
      if (!named || !name) return one;
      if (!ascii(name)) return [...encodedWords(name), `<${named[2]}>`].join(FOLD);
      // An ASCII name holding a special (a comma above all) is quoted, or it reads as more than one recipient.
      return /[()<>[\]:;@\\,."]/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}" <${named[2]}>` : one;
    })
    .join(`,${FOLD}`);
/** The Subject value: ASCII folded at spaces; else (or when a word is too long to fold) encoded words, one per line. */
function subjectHeader(s: string): string {
  const one = oneLine(s);
  if (ascii(one)) {
    const lines = ["Subject:"];
    for (const word of ` ${one}`.split(/(?= )/)) {
      if (lines.at(-1)!.length + word.length > WIDTH && lines.at(-1) !== "Subject:") lines.push("");
      lines[lines.length - 1] += word;
    }
    if (lines.every((l) => l.length <= WIDTH)) return lines.join(CRLF).slice("Subject: ".length);
  }
  return encodedWords(one).join(FOLD);
}
/** A parameter's value for Content-Type name: quoted when ASCII, else encoded words (not strictly RFC 2047, but what mail apps read). */
const nameParam = (name: string) => `name="${ascii(name) ? name.replace(/["\\]/g, "\\$&") : encodedWords(name).join(FOLD)}"`;
/**
 * The Content-Disposition filename parameters: a quoted name when ASCII (a name is cut to 120 characters, so at most a
 * 150-character line; ponytail: fold ASCII too when that matters), else RFC 2231 `filename*=UTF-8''` percent-encoded, in
 * numbered continuations `filename*0*=`, `filename*1*=` of at most 48 characters each when it is long.
 */
function dispositionParams(name: string): string[] {
  if (ascii(name)) return [`filename="${name.replace(/["\\]/g, "\\$&")}"`];
  const segments: string[] = [];
  let segment = "";
  for (const ch of name) {
    const pct = encodeURIComponent(ch).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    if (segment.length + pct.length > 48) (segments.push(segment), (segment = ""));
    segment += pct;
  }
  segments.push(segment);
  return segments.length === 1 ? [`filename*=UTF-8''${segments[0]}`] : segments.map((x, i) => `filename*${i}*=${i === 0 ? "UTF-8''" : ""}${x}`);
}
/** A header from its value and parameters, each parameter on a folded line of its own. */
const header = (name: string, value: string, params: string[]) => `${name}: ${[value, ...params].join(`;${FOLD}`)}`;

/**
 * The .eml the Claimant opens in their mail app and sends themselves: an unsent draft (X-Unsent) with To, Cc, Subject,
 * the body as UTF-8 text, then the form PDF and every Bill file as attachments. No Date or Message-ID: the mail app adds
 * them. Refused when the Fund has no mail, or, naming each, when a Bill file is missing. Same input, same bytes. Takes only
 * `fitMail`'s output, never raw files.
 */
export function mailEml(pkg: ClaimPackage, { formPdf, files }: MailFiles): { readonly ok: true; readonly eml: Uint8Array } | FileMissing | FileNameClash | NoMail {
  if (!pkg.mail) return { ok: false, code: "no_mail" };
  const made = attachments(pkg, formPdf, files);
  if (!made.ok) return made;
  const { to, cc, subject: subj, body } = pkg.mail;
  const part = (headers: string[], bytes: Uint8Array) => `${headers.join(CRLF)}${CRLF}${CRLF}${base64(bytes)}`;
  const parts = [
    part(["Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64"], Buffer.from(body.replace(/\r?\n/g, CRLF))),
    ...made.all.map((a) => part([header("Content-Type", a.type, [nameParam(a.name)]), "Content-Transfer-Encoding: base64", header("Content-Disposition", "attachment", dispositionParams(a.name))], a.bytes)),
  ];
  const head = ["X-Unsent: 1", `To: ${addresses(to)}`, ...(cc.length ? [`Cc: ${addresses(cc)}`] : []), `Subject: ${subjectHeader(subj)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${BOUNDARY}"`];
  const eml = head.join(CRLF) + CRLF + CRLF + parts.map((p) => `--${BOUNDARY}${CRLF}${p}${CRLF}`).join("") + `--${BOUNDARY}--${CRLF}`;
  return { ok: true, eml: new TextEncoder().encode(eml) };
}
