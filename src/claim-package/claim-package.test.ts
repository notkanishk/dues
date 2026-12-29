// The Claim package build through its one function, on a real Postgres with fake converter, Paperless and shrinker
// (claims "Claim naming", "Claim form", "Mail attachments fit Gmail's limit"; tasks 4.5, 4.7, 4.8). Fresh Claimants in
// every test; invented shops, numbers and amounts; cartoon names.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { count, eq } from "drizzle-orm";
import PizZip from "pizzip";
import { describe, expect, it, vi } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db } from "@/src/db/index";
import { sha256Of } from "@/src/books/funds";
import { auditLog, bills, claims, documents } from "@/src/db/schema";
import { gotenberg } from "@/src/gotenberg/gotenberg";
import type { Paperless } from "@/src/paperless/paperless";
import type { Page, PageDocument, PageTextSource } from "@/src/reading/page-text";
import { pdfiumTextLayer, type TextLayer } from "@/src/reading/pdfium-text-layer";
import { buildClaimPackage, type PackageDeps, previewForm } from "./claim-package";
import { named } from "@/test/people";

let now = new Date("2026-11-20T10:00:00.000Z");
const books = createBooks({ db, now: () => now, enqueue: async () => {} });
const GENERIC = new Uint8Array(readFileSync("src/claims/claim-form.docx"));
const PROFILE = { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" };
const MAIL = { to: ["accounts@example.org"], cc: [], subject: "Reimbursement {claim_name}", body: "Please find {claim_name} for {total}.\n{breakdown}" };
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result) => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const documentXml = (docx: Uint8Array) => new PizZip(docx).file("word/document.xml")!.asText();

/** A Fund of the Actor's own with the mail above, no form file and the default patterns unless given. */
const fund = async (actor: Actor, fields: Record<string, unknown> = {}) => {
  const event = ok(await books.execute(actor, { type: "CreateFund", name: `Toontown grant ${randomUUID().slice(0, 6)}`, mail: MAIL, ...fields })).events[0];
  if (event?.type !== "FundCreated") throw new Error("expected FundCreated");
  return event.fundId;
};
/** A paperless document id no other test or run has used: the same document on two Bills is a shared duplicate. */
const newDoc = () => 1_000_000 + Math.floor(Math.random() * 1_000_000_000);
/** The fake Paperless's file for a document: 400 bytes of its own, the id first (ids 251 apart once made one file, a same-file pair). */
const fileOf = (id: number) => Uint8Array.from({ length: 400 }, (_, i) => (i < 4 ? (id >>> (8 * i)) & 255 : (i + id) % 251));
/**
 * A shop Expense in this Fund whose Bill is a document in Paperless, taken by Dues for the Claimant with that file's
 * checksum (no command attaches one yet: as claims.test.ts).
 */
const billed = async (actor: Actor, fundId: string, paise: number, whatFor: string, set: Partial<typeof bills.$inferInsert> = {}, log: { payee?: string; payback?: boolean } = {}) => {
  const doc = newDoc();
  // By type, not position: a Payback may first add its payee to the team list (PersonAdded), depending on earlier rows.
  const { events } = ok(
    await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-12", payee: "Gizmo Parts Bazaar", whatFor, fundId, ...log }),
  );
  const added = events.find((e) => e.type === "BillAdded");
  if (!events.some((e) => e.type === "ExpenseLogged") || added?.type !== "BillAdded") throw new Error("expected an Expense");
  await db.update(bills).set({ kind: "invoice", billNo: `GPB-${doc}`, billDate: "2026-11-12", paperlessId: doc, ...set }).where(eq(bills.id, added.billId));
  await db.insert(documents).values({ paperlessId: doc, claimantId: actor.claimantId, billId: added.billId, checksum: sha256Of(fileOf(doc)) });
  return added.billId;
};
const noBill = async (actor: Actor, fundId: string, paise: number) => {
  const added = ok(await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(paise), paidOn: "2026-11-13", whatFor: "Auto to hardware market", fundId })).events[1];
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  return added.billId;
};
const draft = async (actor: Actor, ...billIds: string[]) => {
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
  return created.claimId;
};
const labelOf = async (actor: Actor, claimId: string) => {
  const read = await books.claim(actor, claimId);
  if (!read.ok) throw new Error("expected the Claim");
  return read.claim.label;
};

/** Paperless holding every document as a 400-byte PDF; none at all when `gone`. */
const paperlessWith = (gone = false): PackageDeps["paperless"] => ({
  async getDocument(id) {
    const newest = { checksum: sha256Of(fileOf(id)), version: id }; // no newer version
    return gone ? { status: "not_found" } : { status: "ok", value: { id, owner: null, ownerEmail: null, ownedByDues: false, checksum: "0".repeat(64), mime: "application/pdf", text: "", type: null, tags: [], fields: {}, created: "2026-11-12", newest } };
  },
  async download(id, kind) {
    if (kind !== "original") throw new Error("the mail carries originals");
    return gone ? { status: "not_found" } : { status: "ok", value: fileOf(id) };
  },
});
const converted: Uint8Array[] = [];
const converter: PackageDeps["converter"] = { convert: async (docx) => (converted.push(docx), { ok: true, pdf: new TextEncoder().encode("%PDF-fake") }) };
const noShrink: PackageDeps["shrinker"] = { shrink: async () => null };
/** Words on every page: a text PDF; none: a scan. */
const TEXT_LAYER = { name: "pdfium-text-layer" as const, model: "", version: "fake" };
/** The text layer as a fake source: words on every page (a text PDF); none (a scan); each read's document kept in `read`. */
const pagesWith = (words: number, read: PageDocument[] = []): TextLayer => ({
  source: TEXT_LAYER,
  read: async (doc) => (read.push(doc), [{ width: 595, height: 842, source: TEXT_LAYER, words: Array(words).fill({ text: "x", quad: [[0, 0], [1, 0], [1, 1], [0, 1]] }) } as Page]),
});
const deps = (over: Partial<PackageDeps> = {}): PackageDeps => ({
  books,
  profile: async () => PROFILE,
  paperless: paperlessWith(),
  converter,
  shrinker: noShrink,
  textLayer: pagesWith(5),
  genericForm: GENERIC,
  ...over,
});
const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
};

/** A name stored on a bill as NameBillFiles keeps it; straight to the row, so names that clash (stored before a later
 * month renamed the claim, or on a bill moved onto the draft) can be set up too: NameBillFiles itself never stores a clash. */
const storeName = (billId: string, fileName: string) => db.update(bills).set({ fileName }).where(eq(bills.id, billId));

describe("Claim package build (tasks 4.5–4.8)", () => {
  it("names the draft at build and returns the form PDF, the Bill files under their names, the filled mail, the zip and the .eml", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const solder = await billed(mickey, fundId, 18_050, "Solder");
    const auto = await noBill(mickey, fundId, 6_000);
    const claimId = await draft(mickey, solder, auto);
    expect(await labelOf(mickey, claimId)).toBe("Draft");

    const built = must(await buildClaimPackage(deps(), mickey, claimId));
    expect(built.name).toBe("2026/November1");
    expect(await labelOf(mickey, claimId)).toBe("2026/November1");
    // No form file on the Fund: the bundled generic template, filled from the Claim.
    expect(documentXml(converted.at(-1)!)).toContain("Solder");
    expect(text(built.formPdf)).toBe("%PDF-fake");
    expect(built.package.groups.flatMap((g) => g.lines.map((l) => [l.what, l.file, l.remark]))).toEqual([
      ["Solder", "Solder Invoice", null],
      ["Auto to hardware market", null, "No bill (cash)"],
    ]);
    expect(built.files.map((f) => [f.billId, f.bytes.length, f.contentType])).toEqual([[solder, 400, "application/pdf"]]);
    expect(built.mail).toEqual({ ...MAIL, subject: "Reimbursement 2026/November1", body: expect.stringContaining("Please find 2026/November1 for ₹241.00.") });
    expect(Object.keys(new PizZip(built.zip).files)).toEqual(["November_Reimbursement_Form-1.pdf", "Solder Invoice.pdf", "mail.txt"]);
    expect(text(built.eml!)).toContain("Subject: Reimbursement 2026/November1");
  });

  it("numbers the Claimant's Claims of a month across Funds; another Claimant starts at 1", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const first = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    const second = await draft(mickey, await billed(mickey, await fund(mickey), 20_000, "Wheels"));
    const his = await draft(dexter, await billed(dexter, await fund(dexter), 30_000, "Servo"));
    expect(must(await buildClaimPackage(deps(), mickey, first)).name).toBe("2026/November1");
    expect(must(await buildClaimPackage(deps(), mickey, second)).name).toBe("2026/November2");
    expect(must(await buildClaimPackage(deps(), dexter, his)).name).toBe("2026/November1");
    // Rebuilt in the same month: the same name.
    expect(must(await buildClaimPackage(deps(), mickey, second)).name).toBe("2026/November2");
  });

  it("renamed when rebuilt in a later month before submission; frozen once submitted, through a recall", async () => {
    now = new Date("2026-11-30T10:00:00.000Z");
    const mickey = await named("Mickey");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    expect(must(await buildClaimPackage(deps(), mickey, claimId)).name).toBe("2026/November1");
    now = new Date("2026-12-02T10:00:00.000Z");
    const rebuilt = must(await buildClaimPackage(deps(), mickey, claimId));
    expect(rebuilt.name).toBe("2026/December1");
    expect(rebuilt.package.form).toBe("December_Reimbursement_Form-1");
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-12-02" }));
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    now = new Date("2027-01-05T10:00:00.000Z");
    expect(must(await buildClaimPackage(deps(), mickey, claimId)).name).toBe("2026/December1");
  });

  it("an Informal bill's line carries \"Informal/raw bill attached\" unless the Claimant wrote its remark", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const raw = await billed(mickey, fundId, 10_000, "Wheels", { kind: "informal", billNo: null, remarks: null });
    const own = await billed(mickey, fundId, 20_000, "Servo", { kind: "informal", billNo: null, remarks: "Handwritten, signed by the seller" });
    const built = must(await buildClaimPackage(deps(), mickey, await draft(mickey, raw, own)));
    expect(built.package.groups.flatMap((g) => g.lines.map((l) => l.remark))).toEqual(["Informal/raw bill attached", "Handwritten, signed by the seller"]);
  });

  it("fills the Fund's own form file when one is set", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    // The generic file's parts with a body of its own, so the form shows which file was filled.
    const zip = new PizZip(GENERIC);
    zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Duckburg form {fullName} {total}</w:t></w:r></w:p></w:body></w:document>`);
    const file = zip.generate({ type: "uint8array" });
    const stored = await books.storeFormTemplate(await named("Scrooge", ["claimant", "admin"]), file);
    if (!stored.ok) throw new Error("expected a stored template");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey, { formTemplate: stored.id }), 10_000, "Solder"));
    const built = must(await buildClaimPackage(deps(), mickey, claimId));
    expect(documentXml(converted.at(-1)!)).toContain("Duckburg form Johnny Bravo 100.00/-");
    // the copy names the file filled, by its key and the sha256 of its bytes (4.8f)
    expect(built.templates.form).toEqual({ key: stored.id, sha256: createHash("sha256").update(file).digest("hex") });
  });

  it("the general Claim read keeps its lines as before: no payee, Payback or document, which only the package reads", async () => {
    const mickey = await named("Mickey");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    const read = await books.claim(mickey, claimId);
    if (!read.ok) throw new Error("expected the Claim");
    expect(Object.keys(read.claim.lines[0]!).sort()).toEqual(["amount", "billId", "expenseId", "fileName", "kind", "purposeId", "reference", "remark", "whatFor"]);
  });

  it("returns a digest of the lines it read: the same on a rebuild, another once a line changes", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const solder = await billed(mickey, await fund(mickey), 10_000, "Solder");
    const claimId = await draft(mickey, solder);
    const first = must(await buildClaimPackage(deps(), mickey, claimId)).linesDigest;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(must(await buildClaimPackage(deps(), mickey, claimId)).linesDigest).toBe(first);
    await db.update(bills).set({ remarks: "Signed by the seller" }).where(eq(bills.id, solder));
    expect(must(await buildClaimPackage(deps(), mickey, claimId)).linesDigest).not.toBe(first);
  });

  it("a Bill on the Claim with no kind is a bug, thrown, never a form line", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const solder = await billed(mickey, await fund(mickey), 10_000, "Solder");
    const claimId = await draft(mickey, solder);
    await db.update(bills).set({ kind: null }).where(eq(bills.id, solder));
    await expect(buildClaimPackage(deps(), mickey, claimId)).rejects.toThrow(`Bill ${solder} is on a Claim without a kind`);
    expect(await labelOf(mickey, claimId)).toBe("Draft");
  });

  it("a partial Refund claimed net puts the Bill on the form less the refund, with the refund's remark; claimed in full, at the whole amount", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const net = await billed(mickey, fundId, 100_000, "Solder");
    const full = await billed(mickey, fundId, 50_000, "Wheels");
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: net, amount: rupees(20_000), reason: "partial" }));
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: full, amount: rupees(10_000), reason: "partial", claimAs: "full" }));
    const built = must(await buildClaimPackage(deps(), mickey, await draft(mickey, net, full)));
    expect(built.package.groups.flatMap((g) => g.lines.map((l) => [l.what, l.amount, l.remark]))).toEqual([
      ["Solder", rupees(80_000), "₹200.00 refunded"],
      ["Wheels", rupees(50_000), null],
    ]);
    expect(built.mail?.body).toContain("Please find 2026/November1 for ₹1,300.00.");
  });

  it("a Payback's Bill file is named with the colleague it paid ({person}); a Bill of the Claimant's own has none", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey, { fileNamePattern: "{what} {person} {kind}" });
    const paidBack = await billed(mickey, fundId, 30_000, "Servo", {}, { payee: "Dexter", payback: true });
    const own = await billed(mickey, fundId, 10_000, "Solder");
    const built = must(await buildClaimPackage(deps(), mickey, await draft(mickey, paidBack, own)));
    expect(built.package.groups.flatMap((g) => g.lines.map((l) => l.file))).toEqual(["Servo Dexter Invoice", "Solder Invoice"]);
  });

  it("a stored name reaches the build, made safe and listed in renamed; two stored that clash refuse naming both lines (4.8i/4.8j)", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const [flux, kit, other] = [await billed(mickey, fundId, 18_050, "Solder"), await billed(mickey, fundId, 9_000, "Rivets"), await billed(mickey, fundId, 7_000, "Wire")];
    const claimId = await draft(mickey, flux, kit, other);
    await storeName(flux, "Solder: flux");
    const built = must(await buildClaimPackage(deps(), mickey, claimId));
    expect(built.package.renamed).toEqual([{ billId: flux, typed: "Solder: flux", used: "Solder flux" }]);
    expect(built.zip && Object.keys(new PizZip(built.zip).files)).toContain("Solder flux.pdf");
    await storeName(kit, "Club Kit");
    await storeName(other, "club kit");
    expect(await buildClaimPackage(deps(), mickey, claimId)).toMatchObject({ ok: false, code: "file_name_clash", lines: [kit, other] });
  });

  it("an admin building Mickey's Claim gets Mickey's version of the Fund: his mail and his form file, not the admin's", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const fundId = await fund(mickey);
    ok(await books.execute(mickey, { type: "ShareFund", fundId }));
    const formWith = async (words: string) => {
      const zip = new PizZip(GENERIC);
      zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${words} {total}</w:t></w:r></w:p></w:body></w:document>`);
      const stored = await books.storeFormTemplate(minnie, zip.generate({ type: "uint8array" }));
      if (!stored.ok) throw new Error("expected a stored template");
      return stored.id;
    };
    ok(await books.execute(mickey, { type: "SetPersonalVersion", fundId, mail: { ...MAIL, subject: "Mickey's {claim_name}" }, formTemplate: await formWith("Mickey form") }));
    ok(await books.execute(minnie, { type: "SetPersonalVersion", fundId, mail: { ...MAIL, subject: "Minnie's {claim_name}" }, formTemplate: await formWith("Minnie form") }));
    const claimId = await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"));
    const built = must(await buildClaimPackage(deps(), minnie, claimId));
    expect(built.mail?.subject).toBe("Mickey's 2026/November1");
    expect(documentXml(converted.at(-1)!)).toContain("Mickey form");
    // Only an admin reads another Claimant's version.
    const dexter = await named("Dexter");
    expect(await books.fundTemplates(dexter, fundId, mickey.claimantId)).toEqual({ ok: false, reason: "forbidden" });
    expect(await books.formTemplateFile(dexter, fundId, mickey.claimantId)).toEqual({ ok: false, reason: "forbidden" });
    // An id that is no Claimant's is not found, not a database error.
    expect(await books.fundTemplates(minnie, fundId, "not-a-claimant")).toEqual({ ok: false, reason: "not_found" });
    expect(await books.formTemplateFile(minnie, fundId, "not-a-claimant")).toEqual({ ok: false, reason: "not_found" });
  });

  it("a PDF with no words on any page goes to the shrinker as a scan; one with words never does", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    const asked: string[] = [];
    const shrinker: PackageDeps["shrinker"] = { shrink: async (_, kind) => (asked.push(kind), { bytes: new Uint8Array(10), contentType: "application/pdf" }) };
    const scanned = must(await buildClaimPackage(deps({ shrinker, textLayer: pagesWith(0), target: 100 }), mickey, claimId));
    expect(asked).toEqual(["scanned_pdf"]);
    expect(scanned.note).toBe("1 scanned PDF made smaller to fit 25 MB");
    expect(await buildClaimPackage(deps({ shrinker, textLayer: pagesWith(5), target: 100 }), mickey, claimId)).toMatchObject({ ok: false, code: "too_big" });
  });

  it("reads the text layer only when the mail is over the target, keyed by the file's own SHA-256", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    const read: PageDocument[] = [];
    must(await buildClaimPackage(deps({ textLayer: pagesWith(5, read) }), mickey, claimId));
    expect(read).toEqual([]);
    await buildClaimPackage(deps({ textLayer: pagesWith(5, read), target: 100 }), mickey, claimId);
    expect(read.map((d) => d.checksum)).toEqual([sha256Of(read[0]!.bytes)]);
  });

  it("only the text layer tells a scan: another page source does not typecheck", () => {
    const ocr: PageTextSource = { ...pagesWith(5), source: { name: "ppocr-onnx", model: "", version: "" } };
    // @ts-expect-error an OCR source would find words on a scan and make it a text PDF
    expect(deps({ textLayer: ocr }).textLayer).toBe(ocr);
  });

  it("over the target, a PDF whose text layer cannot be read is not known to be scanned: it goes out unshrunk, with a warning naming its Bill", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const claimId = await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"), await billed(mickey, fundId, 20_000, "Wheels"));
    const shrinker: PackageDeps["shrinker"] = { shrink: async () => ({ bytes: new Uint8Array(10), contentType: "application/pdf" }) };
    let reads = 0;
    // The first PDF's bytes do not open; the second is a scan.
    const textLayer: TextLayer = { source: TEXT_LAYER, read: async () => (reads++ === 0 ? { status: "unavailable", reason: "unreadable" } : pagesWith(0).read({ bytes: new Uint8Array(), mime: "application/pdf", checksum: "" })) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const built = must(await buildClaimPackage(deps({ shrinker, textLayer, target: 9 + 400 + 10 }), mickey, claimId));
      expect(built.shrunk).toHaveLength(1);
      const unshrunk = built.files.find((f) => f.billId !== built.shrunk[0]!.billId)!;
      expect(unshrunk.bytes.length).toBe(400);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(unshrunk.billId));
    } finally {
      warn.mockRestore();
    }
  });

  it("through the real PDF text layer, a malformed PDF is never shrunk as a scan", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const solder = await billed(mickey, await fund(mickey), 10_000, "Solder");
    const asked: string[] = [];
    const shrinker: PackageDeps["shrinker"] = { shrink: async (_, kind) => (asked.push(kind), null) };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // fileOf's 400 bytes are no PDF at all: PDFium fails to open them.
      expect(await buildClaimPackage(deps({ shrinker, textLayer: pdfiumTextLayer(), target: 100 }), mickey, await draft(mickey, solder))).toEqual({ ok: false, code: "too_big", billId: solder });
      expect(asked).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("a text layer that throws is a bug, thrown, never a refusal", async () => {
    const mickey = await named("Mickey");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    const broken: TextLayer = { source: TEXT_LAYER, read: async () => { throw new Error("wiring: no pdfium"); } };
    await expect(buildClaimPackage(deps({ textLayer: broken, target: 100 }), mickey, claimId)).rejects.toThrow("wiring: no pdfium");
  });

  it("a document taken with no checksum of its own is checked against Paperless's root checksum", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const solder = await billed(mickey, await fund(mickey), 10_000, "Solder");
    await db.update(documents).set({ checksum: null }).where(eq(documents.billId, solder));
    const claimId = await draft(mickey, solder);
    const rootIs = (checksum: (id: number) => string): PackageDeps["paperless"] => ({
      ...paperlessWith(),
      getDocument: async (id) => {
        const doc = await paperlessWith().getDocument(id);
        return doc.status === "ok" ? { status: "ok", value: { ...doc.value, checksum: checksum(id) } } : doc;
      },
    });
    expect(await buildClaimPackage(deps({ paperless: rootIs(() => "0".repeat(64)) }), mickey, claimId)).toEqual({ ok: false, code: "file_changed", lines: [solder] });
    must(await buildClaimPackage(deps({ paperless: rootIs((id) => sha256Of(fileOf(id)).toUpperCase()) }), mickey, claimId));
  });

  it("\"Keep the first file\": the first file is mailed, by its version, though Paperless's newest is the newer one (owner P13)", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const solder = await billed(mickey, await fund(mickey), 10_000, "Solder");
    const [{ paperlessId }] = (await db.select({ paperlessId: documents.paperlessId }).from(documents).where(eq(documents.billId, solder))) as [{ paperlessId: number }];
    const newer = "9".repeat(64);
    await db.update(documents).set({ setAside: newer }).where(eq(documents.billId, solder));
    const asked: (number | undefined)[] = [];
    const paperless: PackageDeps["paperless"] = {
      getDocument: async (id) => {
        const doc = await paperlessWith().getDocument(id);
        return doc.status === "ok" ? { status: "ok", value: { ...doc.value, newest: { checksum: newer, version: id + 7 } } } : doc;
      },
      // The newest serves the newer file; the root's own version, the first.
      download: async (id, _kind, version) => (asked.push(version), { status: "ok", value: version === id ? fileOf(id) : fileOf(id + 1) }),
    };
    const built = must(await buildClaimPackage(deps({ paperless }), mickey, await draft(mickey, solder)));
    expect(asked).toEqual([paperlessId]);
    expect(built.files.map((f) => sha256Of(f.bytes))).toEqual([sha256Of(fileOf(paperlessId))]);
  });

  describe("another build of the Claimant's takes the name in between", () => {
    /** Books where, before each NameClaim is stored, another of the Claimant's drafts (one per Fund) is named first. */
    const racing = async (actor: Actor, rivals: number) => {
      const others: string[] = [];
      for (let i = 0; i < rivals; i++) others.push(await draft(actor, await billed(actor, await fund(actor), 5_000, "Servo")));
      const raced: PackageDeps["books"] = {
        ...books,
        async execute(who, command) {
          const other = command.type === "NameClaim" ? others.shift() : undefined;
          if (other) ok(await books.execute(actor, { type: "NameClaim", claimId: other }));
          return books.execute(who, command);
        },
      };
      return raced;
    };
    it("rebuilt under the next name; a refusal on the rebuild names nothing", async () => {
      now = new Date("2026-11-20T10:00:00.000Z");
      const mickey = await named("Mickey");
      const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
      let calls = 0;
      const flaky: PackageDeps["converter"] = { convert: async (docx) => (++calls === 1 ? converter.convert(docx) : { ok: false, code: "converter_unavailable" }) };
      expect(await buildClaimPackage(deps({ books: await racing(mickey, 1), converter: flaky }), mickey, claimId)).toEqual({ ok: false, code: "converter_unavailable" });
      expect(await labelOf(mickey, claimId)).toBe("Draft");
      expect(must(await buildClaimPackage(deps({ books: await racing(mickey, 1) }), mickey, claimId)).name).toBe("2026/November3");
    });
    it("still moving after 3 builds: refused, nothing named", async () => {
      now = new Date("2026-11-20T10:00:00.000Z");
      const mickey = await named("Mickey");
      const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
      expect(await buildClaimPackage(deps({ books: await racing(mickey, 3) }), mickey, claimId)).toEqual({ ok: false, reason: "name_moved" });
      expect(await labelOf(mickey, claimId)).toBe("Draft");
    });
  });

  describe("refused: nothing is named, the Claim still shows \"Draft\"", () => {
    const refused = async (over: Partial<PackageDeps>, before?: (billId: string) => Promise<void>) => {
      now = new Date("2026-11-20T10:00:00.000Z");
      const mickey = await named("Mickey");
      const billId = await billed(mickey, await fund(mickey), 10_000, "Solder");
      await before?.(billId);
      const claimId = await draft(mickey, billId);
      const result = await buildClaimPackage(deps(over), mickey, claimId);
      expect(await labelOf(mickey, claimId)).toBe("Draft");
      return result;
    };
    it("the converter is down", async () => {
      expect(await refused({ converter: { convert: async () => ({ ok: false, code: "converter_unavailable" }) } })).toEqual({ ok: false, code: "converter_unavailable" });
    });
    it("a profile field the form prints is blank", async () => {
      expect(await refused({ profile: async () => ({ ...PROFILE, designation: " " }) })).toEqual({ ok: false, code: "missing_profile_field", fields: ["designation"] });
    });
    it("a Bill's document is gone from Paperless", async () => {
      expect(await refused({ paperless: paperlessWith(true) })).toEqual({ ok: false, code: "file_missing", lines: [expect.any(String)] });
    });
    it("a Bill's document was taken for another Claimant", async () => {
      const result = await refused({}, async (billId) => void (await db.update(documents).set({ claimantId: randomUUID() }).where(eq(documents.billId, billId))));
      expect(result).toEqual({ ok: false, code: "file_not_claimants", lines: [expect.any(String)] });
    });
    it("Paperless serves other bytes than the file Dues took (a new version, or changed)", async () => {
      const changed: PackageDeps["paperless"] = { ...paperlessWith(), download: async (id) => ({ status: "ok", value: fileOf(id + 1) }) };
      expect(await refused({ paperless: changed })).toEqual({ ok: false, code: "file_changed", lines: [expect.any(String)] });
    });
    it("Paperless has a newer file the Claimant has not chosen on: refused before any download (owner P13)", async () => {
      const downloads: (number | undefined)[] = [];
      const newer: PackageDeps["paperless"] = {
        getDocument: async (id) => {
          const doc = await paperlessWith().getDocument(id);
          return doc.status === "ok" ? { status: "ok", value: { ...doc.value, newest: { checksum: "9".repeat(64), version: id + 1 } } } : doc;
        },
        download: async (id, _kind, version) => (downloads.push(version), { status: "ok", value: fileOf(id) }),
      };
      expect(await refused({ paperless: newer })).toEqual({ ok: false, code: "file_changed", lines: [expect.any(String)] });
      expect(downloads).toEqual([]);
    });
    it("a Bill's file is over the size Dues downloads", async () => {
      const huge: PackageDeps["paperless"] = { ...paperlessWith(), download: async () => ({ status: "too_big" }) };
      expect(await refused({ paperless: huge })).toEqual({ ok: false, code: "file_too_big", lines: [expect.any(String)] });
    });
    it("Paperless is down", async () => {
      const down: PackageDeps["paperless"] = { getDocument: async () => ({ status: "unavailable", reason: "network" }), download: async () => ({ status: "unavailable", reason: "network" }) };
      expect(await refused({ paperless: down })).toEqual({ ok: false, code: "paperless_unavailable" });
    });
  });

  it("a Claim with no Bills is not built, and nothing is named (a draft goes with its last Bill, D3; this guards the build itself)", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const [empty] = await db.insert(claims).values({ claimantId: mickey.claimantId, fundId: await fund(mickey) }).returning();
    expect(await buildClaimPackage(deps(), mickey, empty!.id)).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await labelOf(mickey, empty!.id)).toBe("Draft");
  });
  it("another Claimant's Claim is not found; a submitted one is not rebuilt", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 10_000, "Solder"));
    expect(await buildClaimPackage(deps(), dexter, claimId)).toEqual({ ok: false, reason: "not_found" });
    must(await buildClaimPackage(deps(), mickey, claimId));
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-20" }));
    expect(await buildClaimPackage(deps(), mickey, claimId)).toEqual({ ok: false, reason: "invalid_transition" });
  });

  // One build through real Gotenberg 9.9.1 on the dev stack: the form PDF is a PDF and rides in the zip.
  it.skipIf(!process.env.GOTENBERG_URL)("through real Gotenberg", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const claimId = await draft(mickey, await billed(mickey, await fund(mickey), 18_050, "Solder"));
    const built = must(await buildClaimPackage(deps({ converter: gotenberg({ baseUrl: process.env.GOTENBERG_URL! }) }), mickey, claimId));
    expect(text(built.formPdf.slice(0, 5))).toBe("%PDF-");
    expect(new PizZip(built.zip).file("November_Reimbursement_Form-1.pdf")!.asUint8Array()).toEqual(built.formPdf);
  }, 60_000);
});

// The Fund sheet's preview (SPEC fund preview 29 Dec §2, §8.3–8.7): page 1 of the form from the sample or the person's
// newest Claim of the Fund, reading only; never naming, attaching or auditing anything.
describe("Fund preview form (previewForm)", () => {
  const storedForm = async (words: string) => {
    const zip = new PizZip(GENERIC);
    zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${words} {fullName} {total}</w:t></w:r></w:p></w:body></w:document>`);
    const stored = await books.storeFormTemplate(await named("Scrooge", ["claimant", "admin"]), zip.generate({ type: "uint8array" }));
    if (!stored.ok) throw new Error("expected a stored template");
    return stored.id;
  };

  it("the sample on a fund with no form file fills the built-in form with Goofy's bills; with a stored file, that file", async () => {
    const mickey = await named("Mickey");
    const plain = must(await previewForm(deps(), mickey, await fund(mickey), false));
    expect(plain.claim).toMatchObject({ claimant: "Goofy Goof", claimName: "2026/November1" });
    expect(plain.form).toMatchObject({ ok: true, builtIn: true });
    expect(documentXml(converted.at(-1)!)).toContain("Goofy Goof");
    expect(new PizZip(converted.at(-1)!).file("word/styles.xml")!.asText()).toBe(new PizZip(GENERIC).file("word/styles.xml")!.asText());
    const own = must(await previewForm(deps(), mickey, await fund(mickey, { formTemplate: await storedForm("Duckburg form") }), false));
    expect(own.form).toMatchObject({ ok: true, builtIn: false });
    expect(documentXml(converted.at(-1)!)).toContain("Duckburg form Goofy Goof 3,811.00/-");
  });

  it("last: the person's newest Claim of that fund, with their own details; none is no_claim; an admin never gets another's", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const fundId = await fund(mickey);
    ok(await books.execute(mickey, { type: "ShareFund", fundId }));
    expect(await previewForm(deps(), mickey, fundId, true)).toEqual({ ok: false, reason: "no_claim" });
    const older = await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"));
    must(await buildClaimPackage(deps(), mickey, older));
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId: older, submittedOn: "2026-11-20" }));
    await draft(mickey, await billed(mickey, fundId, 25_050, "Servo"), await billed(mickey, fundId, 1_000, "Wire"));
    const last = must(await previewForm(deps(), mickey, fundId, true));
    // an unnamed draft shows the name Make the files would give it now, never "Draft"
    expect(last.claim).toMatchObject({ claimant: "Johnny Bravo", claimName: "2026/November2" });
    expect(last.claim.lines.map((l) => l.what)).toEqual(["Servo", "Wire"]);
    expect(documentXml(converted.at(-1)!)).toContain("Johnny Bravo");
    // the sent one, read the same way as a draft's
    const sentOnly = await named();
    const sentFund = await fund(sentOnly);
    const sent = await draft(sentOnly, await billed(sentOnly, sentFund, 10_000, "Solder"));
    const built = must(await buildClaimPackage(deps(), sentOnly, sent));
    ok(await books.execute(sentOnly, { type: "SubmitClaim", claimId: sent, submittedOn: "2026-11-20" }));
    expect(must(await previewForm(deps(), sentOnly, sentFund, true)).claim).toMatchObject({ claimName: built.name, lines: [{ what: "Solder" }] });
    // the admin's own: none in this fund, though Mickey's are there for an admin to read
    expect(await previewForm(deps(), minnie, fundId, true)).toEqual({ ok: false, reason: "no_claim" });
  });

  it("last: a draft named last month shows the name Make the files would give it now, and stays as it was", async () => {
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const claimId = await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"));
    now = new Date("2026-10-20T10:00:00.000Z");
    expect(must(await buildClaimPackage(deps(), mickey, claimId)).name).toBe("2026/October1");
    now = new Date("2026-11-20T10:00:00.000Z");
    expect(must(await previewForm(deps(), mickey, fundId, true)).claim.claimName).toBe("2026/November1");
    expect(await labelOf(mickey, claimId)).toBe("2026/October1"); // read only
    expect(must(await buildClaimPackage(deps(), mickey, claimId)).name).toBe("2026/November1");
  });

  it("last with a blank employee code: the form refusal names it and the claim still comes back", async () => {
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"));
    const read = must(await previewForm(deps({ profile: async () => ({ ...PROFILE, employeeCode: " " }) }), mickey, fundId, true));
    expect(read.form).toEqual({ ok: false, code: "missing_profile_field", fields: ["employeeCode"] });
    expect(read.claim.lines).toHaveLength(1);
  });

  it("a mail with {claimnt} and a file-name pattern with an unknown variable still make the form", async () => {
    const mickey = await named("Mickey");
    const fundId = await fund(mickey, { mail: { ...MAIL, body: "Dear {claimnt}" }, fileNamePattern: "{shop} {what}" });
    await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"));
    expect(must(await previewForm(deps(), mickey, fundId, false)).form).toMatchObject({ ok: true });
    expect(must(await previewForm(deps(), mickey, fundId, true)).form).toMatchObject({ ok: true });
  });

  it("a last claim whose stored file names clash still makes the form: the preview shows no bill files, so it reads no names", async () => {
    now = new Date("2026-11-20T10:00:00.000Z");
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    const [kit, other] = [await billed(mickey, fundId, 9_000, "Rivets"), await billed(mickey, fundId, 7_000, "Wire")];
    const claimId = await draft(mickey, kit, other);
    await storeName(kit, "Club Kit");
    await storeName(other, "club kit");
    expect(await buildClaimPackage(deps(), mickey, claimId)).toMatchObject({ ok: false, code: "file_name_clash" });
    expect(must(await previewForm(deps(), mickey, fundId, true)).form).toMatchObject({ ok: true });
  });

  it("converter down is the form's refusal; no preview path runs a command or writes an audit row; another's fund is not found", async () => {
    const mickey = await named("Mickey");
    const fundId = await fund(mickey);
    await draft(mickey, await billed(mickey, fundId, 10_000, "Solder"));
    const execute = vi.spyOn(books, "execute");
    const audit = async () => (await db.select({ n: count() }).from(auditLog).where(eq(auditLog.actorId, mickey.claimantId)))[0]!.n;
    const before = await audit();
    const down = deps({ converter: { convert: async () => ({ ok: false, code: "converter_unavailable" }) } });
    expect(must(await previewForm(down, mickey, fundId, false)).form).toEqual({ ok: false, code: "converter_unavailable" });
    expect(must(await previewForm(down, mickey, fundId, true)).form).toEqual({ ok: false, code: "converter_unavailable" });
    expect(await previewForm(deps(), await named(), fundId, false)).toEqual({ ok: false, reason: "not_found" });
    expect(execute).not.toHaveBeenCalled();
    expect(await audit()).toBe(before);
    execute.mockRestore();
  });
});
