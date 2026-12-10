// Mail paths without a send: the zip and the .eml the Claimant sends themselves (claims "Dues never sends mail"; tasks 4.8d).
// Fictional data, Cartoon Network names.
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";
import { parseRupees, type Money } from "@/src/money/money";
import { build, type ClaimLine, type ClaimPackage } from "./claims";
import { mailEml, mailZip, type BillFile } from "./mail";

const rupees = (text: string): Money => parseRupees(text) ?? (() => { throw new Error(text); })();
const line = (billId: string, over: Partial<ClaimLine> = {}): ClaimLine => ({
  billId, kind: "invoice", what: "Solder", amount: rupees("180.00"), remark: null, billNo: "GPB-1042", billDate: "2026-11-12",
  purpose: null, vendor: "Gizmo Parts Bazaar", person: "Dexter", fileName: null, ...over,
});
const MAIL = { to: ["accounts@example.org", "dean@example.org"], cc: ["lab@example.org"], subject: "Reimbursement {claim_name}", body: "Dear Sir,\nPlease find {claim_name} for {total}.\n\nThanks,\n{claimant}" };
const packageOf = (lines: ClaimLine[], mail: typeof MAIL | null = MAIL): ClaimPackage => {
  const built = build({ claimName: "2026/November1", lines }, { mail, fileNamePattern: null }, { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" });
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

describe("mail zip", () => {
  const pkg = packageOf(LINES);
  const zip = new PizZip(must(mailZip(pkg, FORM, FILES)).zip);

  it("holds the form, each Bill file under its package name with its extension, and mail.txt, and nothing else", () => {
    expect(Object.keys(zip.files)).toEqual(["Claim form.pdf", "Café Invoice.pdf", "बिजली बिल.jpg", "Wheels Bill.png", "mail.txt"]);
  });
  it("carries every file's bytes unchanged", () => {
    expect(zip.file("Claim form.pdf")!.asUint8Array()).toEqual(FORM);
    expect(zip.file("Café Invoice.pdf")!.asUint8Array()).toEqual(FILES[0].bytes);
    expect(zip.file("बिजली बिल.jpg")!.asUint8Array()).toEqual(FILES[1].bytes);
    expect(zip.file("Wheels Bill.png")!.asUint8Array()).toEqual(FILES[2].bytes);
  });
  it("mail.txt has To, CC, Subject and the body to copy", () => {
    expect(zip.file("mail.txt")!.asText()).toBe(
      "To: accounts@example.org, dean@example.org\nCC: lab@example.org\nSubject: Reimbursement 2026/November1\n\nDear Sir,\nPlease find 2026/November1 for ₹600.00.\n\nThanks,\nJohnny Bravo",
    );
  });
  it("is byte-identical for the same input", () => {
    expect(must(mailZip(pkg, FORM, FILES)).zip).toEqual(must(mailZip(packageOf(LINES), FORM, [...FILES])).zip);
  });
  it("a Fund with no mail template still gets the files, without mail.txt", () => {
    const names = Object.keys(new PizZip(must(mailZip(packageOf(LINES, null), FORM, FILES)).zip).files);
    expect(names).not.toContain("mail.txt");
    expect(names).toHaveLength(4);
  });
  it("refuses, naming the line, when a Bill file is missing", () => {
    expect(mailZip(pkg, FORM, FILES.filter((f) => f.billId !== "b2"))).toEqual({ ok: false, code: "file_missing", lines: ["b2"] });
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
const decodeWords = (s: string) => s.replace(/=\?UTF-8\?B\?([^?]+)\?=\s*/g, (_, b) => Buffer.from(b, "base64").toString("utf8"));

describe("mail .eml", () => {
  const pkg = packageOf(LINES);
  const eml = must(mailEml(pkg, FORM, FILES)).eml;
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
    expect(m.parts.slice(1).map((p) => p.headers.get("content-type"))).toEqual(["application/pdf", "application/pdf", "image/jpeg", "image/png"]);
    expect(m.parts.slice(1).map((p) => unb64(p.body))).toEqual([FORM, FILES[0].bytes, FILES[1].bytes, FILES[2].bytes]);
    for (const p of m.parts) expect(p.headers.get("content-transfer-encoding")).toBe("base64");
  });
  it("names ASCII files plainly and non-ASCII files by RFC 2231", () => {
    expect(disposition(1)).toBe('attachment; filename="Claim form.pdf"');
    expect(disposition(2)).toBe("attachment; filename*=UTF-8''Caf%C3%A9%20Invoice.pdf");
    expect(decodeURIComponent(/filename\*=UTF-8''(.+)$/.exec(disposition(3))![1])).toBe("बिजली बिल.jpg");
    expect(disposition(4)).toBe('attachment; filename="Wheels Bill.png"');
  });
  it("uses CRLF only, ASCII only, base64 lines of at most 76 characters, and a boundary only at part starts", () => {
    expect(m.raw.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(m.raw).toMatch(/^[\x20-\x7e\r\n]*$/);
    for (const p of m.parts) for (const l of p.body.split("\r\n")) expect(l.length).toBeLessThanOrEqual(76);
    expect(m.parts.some((p) => p.body.length > 76)).toBe(true);
    expect(m.raw.split("\r\n").filter((l) => l.startsWith(`--${m.boundary}`))).toHaveLength(m.parts.length + 1);
  });
  it("encodes a non-ASCII subject as RFC 2047 words of at most 75 characters", () => {
    const sent = packageOf(LINES, { ...MAIL, subject: "Café bill – बिजली बिल, {claim_name} and a subject long enough to need more than one encoded word" });
    const raw = text(must(mailEml(sent, FORM, FILES)).eml);
    const subject = /^Subject: ((?:.|\r\n )+)\r\n/m.exec(raw)![1];
    const words = subject.replace(/\r\n /g, " ").split(" ");
    expect(words.length).toBeGreaterThan(1);
    for (const w of words) expect(w).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
    for (const l of subject.split("\r\n")) expect(l.length + 1).toBeLessThanOrEqual(76);
    expect(decodeWords(subject)).toBe("Café bill – बिजली बिल, 2026/November1 and a subject long enough to need more than one encoded word");
  });
  it("cannot be made to carry a header by a line break in the subject or an address", () => {
    const evil = packageOf(LINES, { ...MAIL, to: ["a@example.org\r\nBcc: x@example.org"], subject: "Hi\r\nBcc: y@example.org" });
    const parsed = parse(must(mailEml(evil, FORM, FILES)).eml);
    expect(parsed.top.headers.has("bcc")).toBe(false);
  });
  it("omits Cc when there is none, and refuses when the Fund has no mail", () => {
    expect(text(must(mailEml(packageOf(LINES, { ...MAIL, cc: [] }), FORM, FILES)).eml)).not.toMatch(/^Cc:/m);
    expect(mailEml(packageOf(LINES, null), FORM, FILES)).toEqual({ ok: false, code: "no_mail" });
  });
  it("refuses, naming the line, when a Bill file is missing", () => {
    expect(mailEml(pkg, FORM, FILES.slice(1))).toEqual({ ok: false, code: "file_missing", lines: ["b1"] });
  });
  it("is byte-identical for the same input", () => {
    expect(must(mailEml(packageOf(LINES), FORM, [...FILES])).eml).toEqual(eml);
  });
});
