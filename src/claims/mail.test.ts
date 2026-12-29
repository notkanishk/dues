// Mail paths without a send: the zip and the .eml the Claimant sends themselves (claims "Dues never sends mail"; tasks 4.8d).
// Fictional data, Cartoon Network names.
import PizZip from "pizzip";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseRupees, type Money } from "@/src/money/money";
import { build, type ClaimLine, type ClaimPackage } from "./claims";
import { mailEml, mailZip, type BillFile } from "./mail";
import { fitMail, type MailFiles, RAW_TARGET } from "./sizing";

const rupees = (text: string): Money => parseRupees(text) ?? (() => { throw new Error(text); })();
const line = (billId: string, over: Partial<ClaimLine> = {}): ClaimLine => ({
  billId, kind: "invoice", what: "Solder", amount: rupees("180.00"), remark: null, billNo: "GPB-1042", billDate: "2026-11-12", paidOn: "2026-11-10",
  purpose: null, vendor: "Gizmo Parts Bazaar", person: "Dexter", fileName: null, ...over,
});
const MAIL = { to: ["accounts@example.org", "dean@example.org"], cc: ["lab@example.org"], subject: "Reimbursement {claim_name}", body: "Dear Sir,\nPlease find {claim_name} for {total}.\n\nThanks,\n{claimant}" };
const packageOf = (lines: ClaimLine[], mail: typeof MAIL | null = MAIL, fileNamePattern: string | null = null): ClaimPackage => {
  const built = build({ claimName: "2026/November1", lines }, { mail, fileNamePattern }, { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" });
  if (!built.ok) throw new Error(JSON.stringify(built));
  return built;
};
/** Distinct non-text bytes, long enough that base64 runs past one 76-character line. */
const bytes = (seed: number, length = 300) => Uint8Array.from({ length }, (_, i) => (i * 31 + seed * 7 + 200) % 256);
const FORM = bytes(1, 500);
const LINES = [
  line("b1", { what: "Servo motors", fileName: "Café Invoice" }),
  line("b2", { what: "Banner print", fileName: "बिजली बिल" }),
  line("b3", { kind: "no_bill", what: "Auto", amount: rupees("60.00"), billNo: null, billDate: null }),
  line("b4", { what: "Wheels", kind: "informal" }),
];
const FILES: BillFile[] = [
  { billId: "b1", bytes: bytes(2), contentType: "application/pdf" },
  { billId: "b2", bytes: bytes(3), contentType: "image/jpeg" },
  { billId: "b4", bytes: bytes(4, 10), contentType: "image/png" },
];
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const must = <T extends { ok: boolean }>(r: T) => { if (!r.ok) throw new Error(JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
/** Test-only: these fixtures are far under RAW_TARGET, so they stand in for fitMail's output as they are. */
const fitted = (formPdf: Uint8Array, files: readonly BillFile[]) => ({ formPdf, files }) as MailFiles;
const zipOf = (pkg: ClaimPackage, formPdf: Uint8Array, files: readonly BillFile[]) => mailZip(pkg, fitted(formPdf, files));
const emlOf = (pkg: ClaimPackage, formPdf: Uint8Array, files: readonly BillFile[]) => mailEml(pkg, fitted(formPdf, files));

describe("mail zip with attachment sizing (tasks 4.8g)", () => {
  it("carries the shrunk copy under the extension of its new type; the originals stay as they were", async () => {
    const before = FILES.map((f) => f.bytes.slice());
    // 1,110 bytes over a target of 1,000: the largest photo (b2, 300) becomes a 150-byte PNG, and that fits.
    const fit = await fitMail(FORM, FILES, { shrink: async ({ bytes }) => ({ bytes: bytes.slice(0, bytes.length / 2), contentType: "image/png" }) }, 1_000);
    if (!fit.ok) throw new Error(JSON.stringify(fit));
    expect(fit.note).toBe("1 photo made smaller to fit 25 MB");
    const zip = new PizZip(must(mailZip(packageOf(LINES), fit)).zip);
    expect(Object.keys(zip.files)).toEqual(["November_Reimbursement_Form-1.pdf", "Café Invoice.pdf", "बिजली बिल.png", "Wheels Bill.png", "mail.txt"]);
    expect(zip.file("बिजली बिल.png")!.asUint8Array()).toEqual(FILES[1].bytes.slice(0, 150));
    expect(FILES.map((f) => f.bytes)).toEqual(before);
  });

  it("files of exactly RAW_TARGET make an .eml under Gmail's 25,000,000 bytes: base64 in 76-character lines with CRLF is about ×1.368", async () => {
    const third = Math.floor((RAW_TARGET - FORM.length) / 3);
    const big = FILES.map((f, i) => ({ ...f, bytes: bytes(i + 2, i === 2 ? RAW_TARGET - FORM.length - 2 * third : third) }));
    const fit = await fitMail(FORM, big, { shrink: async () => { throw new Error("nothing to shrink"); } });
    if (!fit.ok) throw new Error(JSON.stringify(fit));
    expect(fit.formPdf.length + fit.files.reduce((n, f) => n + f.bytes.length, 0)).toBe(RAW_TARGET);
    expect(must(mailEml(packageOf(LINES), fit)).eml.length).toBeLessThan(25_000_000);
  });

  it("the zip and the .eml take only fitMail's output, never the raw files", () => {
    // @ts-expect-error raw originals are not MailFiles: they must go through fitMail first
    expect(() => mailZip(packageOf(LINES), { formPdf: FORM, files: FILES })).not.toThrow();
  });
});

describe("mail zip", () => {
  const pkg = packageOf(LINES);
  const zip = new PizZip(must(zipOf(pkg, FORM, FILES)).zip);

  it("holds the form, each Bill file under its package name with its extension, and mail.txt, and nothing else", () => {
    expect(Object.keys(zip.files)).toEqual(["November_Reimbursement_Form-1.pdf", "Café Invoice.pdf", "बिजली बिल.jpg", "Wheels Bill.png", "mail.txt"]);
  });
  it("carries every file's bytes unchanged", () => {
    expect(zip.file("November_Reimbursement_Form-1.pdf")!.asUint8Array()).toEqual(FORM);
    expect(zip.file("Café Invoice.pdf")!.asUint8Array()).toEqual(FILES[0].bytes);
    expect(zip.file("बिजली बिल.jpg")!.asUint8Array()).toEqual(FILES[1].bytes);
    expect(zip.file("Wheels Bill.png")!.asUint8Array()).toEqual(FILES[2].bytes);
  });
  it("mail.txt has To, CC, Subject and the body to copy", () => {
    expect(zip.file("mail.txt")!.asText()).toBe(
      "To: accounts@example.org, dean@example.org\nCC: lab@example.org\nSubject: Reimbursement 2026/November1\n\nDear Sir,\nPlease find 2026/November1 for ₹600.00.\n\nThanks,\nJohnny Bravo",
    );
  });
  it("mail.txt keeps To, CC and Subject to one line each, whatever the values hold", () => {
    const evil = packageOf(LINES, { ...MAIL, to: ["a@example.org\r\nBcc: x@example.org"], cc: ["c@example.org\nBcc: z@example.org"], subject: "Hi\r\nBcc: y@example.org" });
    const txt = new PizZip(must(zipOf(evil, FORM, FILES)).zip).file("mail.txt")!.asText();
    const head = txt.split("\n\n")[0].split("\n");
    expect(head).toHaveLength(3);
    expect(head.map((l) => l.split(":")[0])).toEqual(["To", "CC", "Subject"]);
  });
  it("mail.txt headers hold no NEL, line or paragraph separator, or bidi control", () => {
    const evil = packageOf(LINES, { ...MAIL, to: ["a@example.org\u0085Bcc: x@example.org"], cc: ["c@example.org\u2029"], subject: "Hi\u0085Bcc: y\u202E" });
    const head = new PizZip(must(zipOf(evil, FORM, FILES)).zip).file("mail.txt")!.asText().split("\n\n")[0];
    expect(head).not.toMatch(/[\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
  });
  it("is byte-identical for the same input", () => {
    expect(must(zipOf(pkg, FORM, FILES)).zip).toEqual(must(zipOf(packageOf(LINES), FORM, [...FILES])).zip);
  });
  it("a Fund with no mail template still gets the files, without mail.txt", () => {
    const names = Object.keys(new PizZip(must(zipOf(packageOf(LINES, null), FORM, FILES)).zip).files);
    expect(names).not.toContain("mail.txt");
    expect(names).toHaveLength(4);
  });
  it("refuses, naming the line, when a Bill file is missing", () => {
    expect(zipOf(pkg, FORM, FILES.filter((f) => f.billId !== "b2"))).toEqual({ ok: false, code: "file_missing", lines: ["b2"] });
  });
});

/** A tiny MIME reader: headers (unfolded) and body of a message or part, parts of a multipart. */
const split = (raw: string) => {
  const at = raw.indexOf("\r\n\r\n");
  const headers = new Map<string, string>();
  for (const h of raw.slice(0, at).replace(/\r\n[ \t]+/g, " ").split("\r\n")) headers.set(h.slice(0, h.indexOf(":")).toLowerCase(), h.slice(h.indexOf(":") + 1).trim());
  return { headers, body: raw.slice(at + 4) };
};
const unb64 = (body: string) => Uint8Array.from(Buffer.from(body.replace(/\r\n/g, ""), "base64"));
const parse = (eml: Uint8Array) => {
  const raw = text(eml);
  const top = split(raw);
  const boundary = /boundary="([^"]+)"/.exec(top.headers.get("content-type")!)![1];
  const chunks = top.body.split(`--${boundary}`);
  const parts = chunks.slice(1, -1).map((c) => split(c.replace(/^\r\n/, "").replace(/\r\n$/, "")));
  return { raw, top, boundary, parts, epilogue: chunks.at(-1) };
};
/** RFC 2047: whitespace between two encoded words is dropped, any other kept. */
const decodeWords = (s: string) => s.replace(/(\?=)\s+(?==\?UTF-8\?B\?)/g, "$1").replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8"));
/** The file name in a Content-Disposition (unfolded): plain, `filename*=` or numbered `filename*0*=` continuations (RFC 2231). */
const dispositionName = (d: string) => {
  const plain = /filename="([^"]*)"/.exec(d);
  if (plain) return plain[1];
  const pieces = [...d.matchAll(/filename\*(?:\d+\*)?=([^;]+)/g)].map((p) => p[1]);
  return decodeURIComponent(pieces.join("").replace(/^UTF-8''/, ""));
};

describe("attachment names", () => {
  const names = (lines: ClaimLine[], files: BillFile[], pattern: string | null = null) => {
    const pkg = packageOf(lines, MAIL, pattern);
    const zip = Object.keys(new PizZip(must(zipOf(pkg, FORM, files)).zip).files);
    const raw = text(must(emlOf(pkg, FORM, files)).eml);
    const eml = [...raw.matchAll(/filename="([^"]+)"/g)].map((x) => x[1]);
    return { zip, eml };
  };
  const pdf = (billId: string): BillFile => ({ billId, bytes: bytes(9), contentType: "application/pdf" });
  it("a Bill named as the form does not overwrite it: it is numbered, in the zip and the .eml", () => {
    const got = names([line("c1", { what: "November_Reimbursement_Form-1" })], [pdf("c1")], "{what}");
    expect(got.zip).toEqual(["November_Reimbursement_Form-1.pdf", "November_Reimbursement_Form-1 1.pdf", "mail.txt"]);
    expect(got.eml).toEqual(["November_Reimbursement_Form-1.pdf", "November_Reimbursement_Form-1 1.pdf"]);
  });
  it("an edited \"Solder Invoice.pdf\" and a generated \"Solder Invoice\" are two entries, each once", () => {
    const got = names([line("s1", { fileName: "Solder Invoice.pdf" }), line("s2")], [pdf("s1"), pdf("s2")]);
    expect(got.zip).toEqual(["November_Reimbursement_Form-1.pdf", "Solder Invoice.pdf", "Solder Invoice 1.pdf", "mail.txt"]);
    expect(got.eml).toEqual(got.zip.filter((n) => n !== "mail.txt"));
  });
  it("an edited name that is the form's is refused by the build, not packaged over the form", () => {
    expect(build({ claimName: "2026/Monstropolis Expo26", lines: [line("f1", { fileName: "monstropolis_expo26_reimbursement_form" })] }, { mail: MAIL, fileNamePattern: null }, { fullName: "J", employeeCode: "1", designation: "d" })).toMatchObject({ ok: false, code: "file_name_clash", lines: ["f1"] });
  });
  it("\"photo.jpeg\" of a JPEG becomes \"photo.jpg\", and an extension of another type is kept as part of the name", () => {
    const got = names([line("p1", { fileName: "photo.jpeg" }), line("p2", { fileName: "scan.pdf" })], [{ billId: "p1", bytes: bytes(1), contentType: "image/jpeg" }, { billId: "p2", bytes: bytes(2), contentType: "image/png" }]);
    expect(got.zip).toEqual(["November_Reimbursement_Form-1.pdf", "photo.jpg", "scan.png", "mail.txt"]);
  });
  it("a Bill file whose final name is mail.txt (any case) is refused, never packaged over mail.txt", () => {
    for (const fileName of ["mail.txt", "MAIL.TXT"]) {
      const pkg = packageOf([line("m1", { fileName })]);
      const file: BillFile = { billId: "m1", bytes: bytes(3), contentType: "text/plain" };
      expect(zipOf(pkg, FORM, [file])).toEqual({ ok: false, code: "file_name_clash", lines: ["m1"] });
      expect(emlOf(pkg, FORM, [file])).toEqual({ ok: false, code: "file_name_clash", lines: ["m1"] });
    }
  });
});

describe("mail .eml", () => {
  const pkg = packageOf(LINES);
  const eml = must(emlOf(pkg, FORM, FILES)).eml;
  const m = parse(eml);
  const disposition = (i: number) => m.parts[i].headers.get("content-disposition")!;

  it("is a draft with To, Cc, Subject, MIME and a multipart/mixed body; no Date, no Message-ID", () => {
    expect(m.top.headers.get("x-unsent")).toBe("1");
    expect(m.top.headers.get("to")).toBe("accounts@example.org, dean@example.org");
    expect(m.top.headers.get("cc")).toBe("lab@example.org");
    expect(m.top.headers.get("subject")).toBe("Reimbursement 2026/November1");
    expect(m.top.headers.get("mime-version")).toBe("1.0");
    expect(m.top.headers.has("date")).toBe(false);
    expect(m.top.headers.has("message-id")).toBe(false);
    expect(m.epilogue).toBe("--\r\n");
  });
  it("has the body as UTF-8 text first, then the form and each Bill file with the right type and bytes, none for the No bill", () => {
    expect(m.parts).toHaveLength(4 + 1);
    expect(m.parts[0].headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(text(unb64(m.parts[0].body))).toBe("Dear Sir,\r\nPlease find 2026/November1 for ₹600.00.\r\n\r\nThanks,\r\nJohnny Bravo");
    expect(m.parts.slice(1).map((p) => p.headers.get("content-type")!.split(";")[0])).toEqual(["application/pdf", "application/pdf", "image/jpeg", "image/png"]);
    expect(m.parts.slice(1).map((p) => unb64(p.body))).toEqual([FORM, FILES[0].bytes, FILES[1].bytes, FILES[2].bytes]);
    for (const p of m.parts) expect(p.headers.get("content-transfer-encoding")).toBe("base64");
  });
  it("names ASCII files plainly and non-ASCII files by RFC 2231", () => {
    expect(disposition(1)).toBe('attachment; filename="November_Reimbursement_Form-1.pdf"');
    expect(disposition(2)).toBe("attachment; filename*=UTF-8''Caf%C3%A9%20Invoice.pdf");
    expect(dispositionName(disposition(3))).toBe("बिजली बिल.jpg");
    expect(disposition(4)).toBe('attachment; filename="Wheels Bill.png"');
  });
  it("uses CRLF only, ASCII only, base64 lines of at most 76 characters, and a boundary only at part starts", () => {
    expect(m.raw.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(m.raw).toMatch(/^[\x20-\x7e\r\n]*$/);
    for (const l of m.raw.split("\r\n")) expect(l.length).toBeLessThanOrEqual(78);
    for (const p of m.parts) for (const l of p.body.split("\r\n")) expect(l.length).toBeLessThanOrEqual(76);
    expect(m.parts.some((p) => p.body.length > 76)).toBe(true);
    expect(m.raw.split("\r\n").filter((l) => l.startsWith(`--${m.boundary}`))).toHaveLength(m.parts.length + 1);
  });
  it("encodes a non-ASCII subject as RFC 2047 words of at most 75 characters", () => {
    const sent = packageOf(LINES, { ...MAIL, subject: "Café bill – बिजली बिल, {claim_name} and a subject long enough to need more than one encoded word" });
    const raw = text(must(emlOf(sent, FORM, FILES)).eml);
    const subject = /^Subject: ((?:.|\r\n )+)\r\n/m.exec(raw)![1];
    const words = subject.replace(/\r\n /g, " ").split(" ");
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) expect(w).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    for (const l of subject.split("\r\n")) expect(l.length).toBeLessThanOrEqual(75);
    expect(decodeWords(subject)).toBe("Café bill – बिजली बिल, 2026/November1 and a subject long enough to need more than one encoded word");
  });
  it("folds a 1100-character subject: no header line over 78 characters, and unfolded it is the subject", () => {
    for (const long of ["word ".repeat(220).trim(), "x".repeat(1100), "बिजली ".repeat(180).trim()]) {
      const raw = text(must(emlOf(packageOf(LINES, { ...MAIL, subject: long }), FORM, FILES)).eml);
      for (const l of raw.slice(0, raw.indexOf("\r\n\r\n")).split("\r\n")) expect(l.length).toBeLessThanOrEqual(78);
      expect(decodeWords(split(raw).headers.get("subject")!)).toBe(long);
    }
  });
  it("quotes an ASCII display name holding a comma or other special, so it stays one recipient", () => {
    const sent = packageOf(LINES, { ...MAIL, to: ["Bravo, Johnny <johnny@example.org>", "Dexter (lab) <dexter@example.org>"] });
    const to = split(text(must(emlOf(sent, FORM, FILES)).eml)).headers.get("to")!;
    expect(to).toContain('"Bravo, Johnny" <johnny@example.org>');
    expect(to).toContain('"Dexter (lab)" <dexter@example.org>');
  });
  it("encodes a non-ASCII display name in To and Cc as RFC 2047 words, the address staying plain", () => {
    const sent = packageOf(LINES, { ...MAIL, to: ["Minnie Mouse <minnie@example.org>", "बिजली विभाग <accounts@example.org>"], cc: ["Café Lab <lab@example.org>"] });
    const raw = text(must(emlOf(sent, FORM, FILES)).eml);
    const h = split(raw).headers;
    expect(raw.slice(0, raw.indexOf("\r\n\r\n"))).toMatch(/^[\x20-\x7e\r\n]*$/);
    expect(decodeWords(h.get("to")!)).toBe("Minnie Mouse <minnie@example.org>, बिजली विभाग <accounts@example.org>");
    expect(decodeWords(h.get("cc")!)).toBe("Café Lab <lab@example.org>");
    expect(h.get("to")).toContain("<accounts@example.org>");
  });
  it("splits a 120-character Hindi file name over RFC 2231 continuations and encoded words, no header line over 78", () => {
    const hindi = "क".repeat(40) + "ख".repeat(40) + "ग".repeat(40); // 120 characters
    const lines = [line("h1", { what: hindi }), line("h2")];
    const pkg = packageOf(lines, MAIL, "{what}");
    const raw = text(must(emlOf(pkg, FORM, [{ billId: "h1", bytes: bytes(5), contentType: "application/pdf" }, { billId: "h2", bytes: bytes(6), contentType: "image/png" }])).eml);
    for (const l of raw.split("\r\n")) expect(l.length).toBeLessThanOrEqual(78);
    const part = parse(new TextEncoder().encode(raw)).parts[2];
    const disp = part.headers.get("content-disposition")!;
    const pieces = [...disp.matchAll(/filename\*(\d+)\*=/g)];
    expect(pieces.map((p) => p[1])).toEqual(pieces.map((_, i) => String(i)));
    expect(pieces.length).toBeGreaterThan(1);
    const used = `${pkg.groups[0].lines[0].file}.pdf`; // a name is cut to 200 bytes first (66 of these characters)
    expect(used.length).toBeGreaterThan(60);
    expect(dispositionName(disp)).toBe(used);
    expect(decodeWords(/name="([^"]+)"/.exec(part.headers.get("content-type")!)![1])).toBe(used);
  });
  it("cannot be made to carry a header by a line break in the subject or an address", () => {
    const evil = packageOf(LINES, { ...MAIL, to: ["a@example.org\r\nBcc: x@example.org"], subject: "Hi\r\nBcc: y@example.org" });
    const parsed = parse(must(emlOf(evil, FORM, FILES)).eml);
    expect(parsed.top.headers.has("bcc")).toBe(false);
  });
  it("omits Cc when there is none, and refuses when the Fund has no mail", () => {
    expect(text(must(emlOf(packageOf(LINES, { ...MAIL, cc: [] }), FORM, FILES)).eml)).not.toMatch(/^Cc:/m);
    expect(emlOf(packageOf(LINES, null), FORM, FILES)).toEqual({ ok: false, code: "no_mail" });
  });
  it("refuses, naming the line, when a Bill file is missing", () => {
    expect(emlOf(pkg, FORM, FILES.slice(1))).toEqual({ ok: false, code: "file_missing", lines: ["b1"] });
  });
  it("is byte-identical for the same input", () => {
    expect(must(emlOf(packageOf(LINES), FORM, [...FILES])).eml).toEqual(eml);
  });
});

describe("Dues never sends mail (claims \"No send path\"; tasks 4.8c)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("building the package, the zip and the .eml makes no network call", () => {
    const fetched = vi.spyOn(globalThis, "fetch");
    must(zipOf(packageOf(LINES), FORM, FILES));
    must(emlOf(packageOf(LINES), FORM, FILES));
    expect(fetched).not.toHaveBeenCalled();
  });

  it("no source file holds a way to send mail: no SMTP or mail library, no Gmail send endpoint", () => {
    const roots = ["../", "../../app/"].map((r) => fileURLToPath(new URL(r, import.meta.url)));
    const files = roots.flatMap((root) => (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)).map((f) => join(root, f)));
    const SEND = /nodemailer|smtp|sendmail|\/messages\/send|\/drafts\/send|\bsendMessage\b/i;
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((f) => SEND.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});
