// Claim form .docx and PDF (design §6 Claim package; tasks 4.7, 4.8). Fictional data, Cartoon Network names.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gotenberg } from "@/src/gotenberg/gotenberg";
import { parseRupees, type Money } from "@/src/money/money";
import { pdfiumTextLayer } from "@/src/reading/pdfium-text-layer";
import { build, type ClaimLine, type ClaimPackage } from "./claims";
import { fillForm, renderForm, type PdfConverter } from "./form";

const TEMPLATE = new Uint8Array(readFileSync(new URL("./claim-form.docx", import.meta.url)));
const rupees = (text: string): Money => parseRupees(text) ?? (() => { throw new Error(text); })();
let billCount = 0;
const line = (over: Partial<ClaimLine> = {}): ClaimLine => ({
  billId: `b${++billCount}`,
  kind: "invoice",
  what: "Solder",
  amount: rupees("180.00"),
  remark: null,
  billNo: "GPB-1042",
  billDate: "2026-11-12",
  paidOn: "2026-11-10",
  purpose: null,
  vendor: "Gizmo Parts Bazaar",
  person: "Dexter",
  fileName: null,
  ...over,
});
const packageOf = (lines: ClaimLine[]): ClaimPackage => {
  const built = build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern: null }, { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" });
  if (!built.ok) throw new Error(JSON.stringify(built));
  return built;
};
/** The Claim of the golden tests: two Purposes, a line of no Purpose between them (it prints first), a No bill, a refund remark. */
const GOLDEN_LINES = (): ClaimLine[] => [
  line({ billId: "g1", purpose: "Robotics club", what: "Servo motors MG996R", amount: rupees("1,180.25"), billNo: "GPB-1042", billDate: "2026-11-03" }),
  line({ billId: "g2", what: "Solder wire 0.8 mm", amount: rupees("180.00"), billNo: "CC-77", billDate: "2026-11-04", remark: "₹20.00 refunded" }),
  line({ billId: "g3", purpose: "O-week", what: "Banner print", amount: rupees("1,000.00"), billNo: "PP/2026/118", billDate: "2026-11-05" }),
  line({ billId: "g4", purpose: "Robotics club", what: "Wheels", amount: rupees("240.50"), billNo: "GPB-1077", billDate: "2026-11-09" }),
  line({ billId: "g5", kind: "no_bill", purpose: "O-week", what: "Auto to hardware market", amount: rupees("60.00"), billNo: null, billDate: null, remark: "No bill (cash)" }),
];

const xmlOf = (docx: Uint8Array) => new PizZip(docx).file("word/document.xml")!.asText();
/** The document's text, one paragraph per line, table cells joined by " | ". */
const textOf = (docx: Uint8Array) =>
  xmlOf(docx)
    .replace(/<\/w:p>(?=<\/w:tc>)/g, "")
    .replace(/<\/w:tc>(?!<\/w:tr>)/g, " | ")
    .replace(/<\/w:(p|tr)>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(lt|gt|quot|apos|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e]!)
    .split("\n")
    .filter((l) => l.trim());
const filled = (pkg: ClaimPackage) => {
  const result = fillForm(pkg, TEMPLATE);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.docx;
};

describe("Claim form .docx", () => {
  afterEach(() => vi.useRealTimers());

  it("Golden: the filled word/document.xml (a line break after each paragraph and row, for readable diffs)", async () => {
    await expect(xmlOf(filled(packageOf(GOLDEN_LINES()))).replace(/<\/w:(p|tr)>/g, "$&\n")).toMatchFileSnapshot("./__golden__/claim-form.document.xml");
  });

  it("Form content: profile, lines grouped by Purpose (a heading per named Purpose, none for no Purpose), numbered in order, the rounded total and its words", () => {
    expect(textOf(filled(packageOf(GOLDEN_LINES())))).toEqual([
      "Contingency Reimbursement Form",
      "Name of the Employee: Johnny Bravo        Date of Submission: ",
      "Employee Code: LAB-0042",
      "Designation: Junior Research Fellow",
      "S.No | Date | Bill No | Description/ Nature of Expense/ Details | Amount Rs. | Receipt Attached Y/N | Remarks",
      "1 | 04/11/26 | CC-77 | Solder wire 0.8 mm | 180.00/- | Y | ₹20.00 refunded",
      " | Robotics club",
      "2 | 03/11/26 | GPB-1042 | Servo motors MG996R | 1180.25/- | Y | ",
      "3 | 09/11/26 | GPB-1077 | Wheels | 240.50/- | Y | ",
      " | O-week",
      "4 | 05/11/26 | PP/2026/118 | Banner print | 1000.00/- | Y | ",
      "5 | - | - | Auto to hardware market | 60.00/- | N | No bill (cash)",
      "Total | 2,661.00/- | ",
      "Total Amount in Words: Two Thousand Six Hundred Sixty-One Rupees Only.",
      "Employee Signature:                Checked by:                Approved by:                Accounts:",
    ]);
  });

  it("A Claim with no Purpose has no heading row", () => {
    const text = textOf(filled(packageOf([line({ what: "Flux pen", amount: rupees("99.99") })])));
    expect(text.filter((l) => l.startsWith(" | "))).toEqual([]);
    expect(text).toContain("1 | 12/11/26 | GPB-1042 | Flux pen | 99.99/- | Y | ");
    expect(text).toContain("Total | 100.00/- | ");
  });

  it("Text is written as text: markup characters and braces in a description come out as typed", () => {
    const text = textOf(filled(packageOf([line({ what: "Wire <22 AWG> & {spare} \"red\"" })])));
    expect(text).toContain("1 | 12/11/26 | GPB-1042 | Wire <22 AWG> & {spare} \"red\" | 180.00/- | Y | ");
  });

  it("Same input, byte-identical .docx, whenever it is filled", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
    const first = filled(packageOf(GOLDEN_LINES()));
    vi.setSystemTime(new Date("2027-03-01T23:59:58Z"));
    const second = filled(packageOf(GOLDEN_LINES()));
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
  });

  it("Same input, byte-identical .docx in any time zone (zip dates are local time)", () => {
    const hashIn = (TZ: string) => {
      const run = spawnSync("bun", [fileURLToPath(new URL("../../test/form-hash.ts", import.meta.url))], { env: { ...process.env, TZ }, encoding: "utf8", timeout: 10_000 });
      if (run.status !== 0) throw new Error(run.stderr);
      return run.stdout.trim();
    };
    const hashes = ["UTC", "Asia/Kolkata", "America/New_York"].map(hashIn);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(hashes).size).toBe(1);
  });

  it("A template naming a tag Dues does not fill refuses the fill (template_invalid), naming it", () => {
    const zip = new PizZip(TEMPLATE);
    zip.file("word/document.xml", xmlOf(TEMPLATE).replace("Designation: ", "Approver: {approver} Designation: "));
    expect(fillForm(packageOf([line()]), zip.generate({ type: "uint8array" }))).toEqual({ ok: false, code: "template_invalid", unknown: ["approver"] });
  });

  it("A template with a broken tag refuses the fill (template_invalid), never throws", () => {
    const zip = new PizZip(TEMPLATE);
    zip.file("word/document.xml", xmlOf(TEMPLATE).replace("{fullName}", "{fullName"));
    expect(fillForm(packageOf([line()]), zip.generate({ type: "uint8array" }))).toMatchObject({ ok: false, code: "template_invalid" });
    expect(fillForm(packageOf([line()]), new Uint8Array([1, 2, 3]))).toMatchObject({ ok: false, code: "template_invalid" });
  });

  it("A corrupt template (bad compressed data, or no word/document.xml) refuses the fill (template_invalid), never throws", () => {
    const deflated = new PizZip(TEMPLATE).generate({ type: "uint8array", compression: "DEFLATE" });
    const at = Buffer.from(deflated).indexOf(Buffer.from("word/document.xml")) + "word/document.xml".length;
    const corrupt = deflated.slice();
    corrupt.fill(0xff, at + 20, at + 60); // pako throws a plain string for this
    expect(fillForm(packageOf([line()]), corrupt)).toEqual({ ok: false, code: "template_invalid", unknown: [] });
    const noBody = new PizZip(TEMPLATE);
    noBody.remove("word/document.xml");
    expect(fillForm(packageOf([line()]), noBody.generate({ type: "uint8array" }))).toEqual({ ok: false, code: "template_invalid", unknown: [] });
  });
});

describe("Claim form .docx failures", () => {
  afterEach(() => vi.restoreAllMocks());

  it("An error that is not the template's is thrown, never reported as template_invalid", () => {
    vi.spyOn(Docxtemplater.prototype, "render").mockImplementation(() => { throw new RangeError("a bug"); });
    expect(() => fillForm(packageOf([line()]), TEMPLATE)).toThrow("a bug");
  });
});

describe("Claim form PDF", () => {
  const PDF = new TextEncoder().encode("%PDF-1.7 fake");

  it("The PDF is made from that same .docx", async () => {
    const seen: Uint8Array[] = [];
    const converter: PdfConverter = { convert: async (docx) => (seen.push(docx), { ok: true, pdf: PDF }) };
    const pkg = packageOf(GOLDEN_LINES());
    const result = await renderForm(pkg, TEMPLATE, converter);
    expect(result).toMatchObject({ ok: true, pdf: PDF });
    if (!result.ok) return;
    expect(seen).toEqual([result.docx]);
    expect(Buffer.from(result.docx).equals(Buffer.from(filled(pkg)))).toBe(true);
  });

  it("Converter down: converter_unavailable", async () => {
    const converter: PdfConverter = { convert: async () => ({ ok: false, code: "converter_unavailable" }) };
    expect(await renderForm(packageOf([line()]), TEMPLATE, converter)).toEqual({ ok: false, code: "converter_unavailable" });
  });

  it("A template_invalid fill never reaches the converter", async () => {
    const converter: PdfConverter = { convert: async () => { throw new Error("called"); } };
    expect(await renderForm(packageOf([line()]), new Uint8Array([1]), converter)).toMatchObject({ ok: false, code: "template_invalid" });
  });
});

// design §6: one golden test through real Gotenberg, a field-by-field text check of the PDF against the Claim data.
// Runs only with GOTENBERG_URL set (Gotenberg 9.9.1, the image of deploy/compose.yaml).
describe.skipIf(!process.env.GOTENBERG_URL)("Claim form PDF through real Gotenberg", () => {
  const pdfText = async (pdf: Uint8Array) => {
    const pages = await pdfiumTextLayer().read({ bytes: pdf, mime: "application/pdf", checksum: "" });
    if (!Array.isArray(pages)) throw new Error(JSON.stringify(pages));
    return { pages: pages.length, text: pages.map((p) => p.words.map((w) => w.text).join(" ")).join(" ") };
  };
  // Whitespace removed: a field LibreOffice wraps inside its cell is still the field (spike 1.2 normalised whitespace too).
  const words = (s: string) => s.replace(/\s+/g, "");
  /** The fields not found, each looked for after the one before it. */
  const notInOrder = (text: string, fields: string[]) => {
    const flat = words(text);
    let at = 0;
    return fields.filter((field) => {
      const found = flat.indexOf(words(field), at);
      if (found < 0) return true;
      at = found + words(field).length;
      return false;
    });
  };
  const rendered = async (lines: ClaimLine[]) => {
    const pkg = packageOf(lines);
    const result = await renderForm(pkg, TEMPLATE, gotenberg({ baseUrl: process.env.GOTENBERG_URL! }));
    if (!result.ok) throw new Error(JSON.stringify(result));
    return { pkg, ...(await pdfText(result.pdf)) };
  };

  it("Every row's date, bill no, description, amount, receipt and remark, in order, then the total and the amount in words; one page", async () => {
    const { pkg, pages, text } = await rendered(GOLDEN_LINES());
    expect(pages).toBe(1);
    expect(pkg.totalInWords).toBe("Two Thousand Six Hundred Sixty-One Rupees Only");
    // Each field as the form prints it from the Claim data (fictional), found after the one before it.
    expect(
      notInOrder(text, [
        "Johnny Bravo", "LAB-0042", "Junior Research Fellow",
        "1", "04/11/26", "CC-77", "Solder wire 0.8 mm", "180.00/-", "Y", "₹20.00 refunded",
        "Robotics club",
        "2", "03/11/26", "GPB-1042", "Servo motors MG996R", "1180.25/-", "Y",
        "3", "09/11/26", "GPB-1077", "Wheels", "240.50/-", "Y",
        "O-week",
        "4", "05/11/26", "PP/2026/118", "Banner print", "1000.00/-", "Y",
        "5", "-", "-", "Auto to hardware market", "60.00/-", "N", "No bill (cash)",
        "Total", "2,661.00/-",
        "Two Thousand Six Hundred Sixty-One Rupees Only.",
      ]),
    ).toEqual([]);
  });

  it("Eighteen rows with long descriptions: two pages, no row cut across them, every field in order", async () => {
    const lines = Array.from({ length: 18 }, (_, i) =>
      line({ billId: `l${i}`, what: `Laser-cut acrylic panel set ${i + 1}, 3 mm clear, with mounting hardware and spare standoffs for the robot chassis`, amount: rupees(`${100 + i}.${String(i).padStart(2, "0")}`), billNo: `AC-${300 + i}`, billDate: `2026-11-${String(i + 1).padStart(2, "0")}` }),
    );
    const { pages, text } = await rendered(lines);
    expect(pages).toBe(2);
    const rows = lines.flatMap((l, i) => [String(i + 1), `${String(i + 1).padStart(2, "0")}/11/26`, `AC-${300 + i}`, l.what, `${100 + i}.${String(i).padStart(2, "0")}/-`, "Y"]);
    expect(notInOrder(text, [...rows, "Total", "1,955.00/-", "One Thousand Nine Hundred Fifty-Five Rupees Only."])).toEqual([]);
  });
});
