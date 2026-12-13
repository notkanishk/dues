// The Claim form: the Fund's .docx template filled from a built package, and its PDF (design §6 Claim package).
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";
import { formAmount, formTotal } from "@/src/money/money";
import type { ClaimPackage, TemplateInvalid } from "./claims";

/** design §6 `converter_unavailable`: the PDF converter could not be reached or failed; try again later. */
export type ConverterUnavailable = { readonly ok: false; readonly code: "converter_unavailable" };
/**
 * design §6 Seam: .docx to PDF. The Gotenberg Adapter is `src/gotenberg`; tests use a fake.
 * ponytail: `merge(pdfs)` waits for the package that merges Bill files (attachments, tasks 4.8g/h).
 */
export type PdfConverter = { convert(docx: Uint8Array): Promise<{ readonly ok: true; readonly pdf: Uint8Array } | ConverterUnavailable> };

/**
 * Every part of the filled .docx and every entry of the mail zip (mail.ts) is dated this, so the same input gives the same bytes (zip entries carry a time).
 * Local midnight, not UTC: pizzip writes the date's local fields, and UTC 1980-01-01 is before the DOS epoch west of UTC.
 */
export const ZIP_DATE = new Date(1980, 0, 1);

/** Tags docxtemplater names in a template error (it carries `properties`); none for a file it could not read. */
const brokenTags = (error: unknown): string[] => {
  const errors: { properties?: { xtag?: string } }[] =
    (typeof error === "object" && error !== null && (error as { properties?: { errors?: [] } }).properties?.errors) || [];
  return [...new Set(errors.flatMap((e) => e.properties?.xtag ?? []))];
};
const invalid = (unknown: string[]): TemplateInvalid => ({ ok: false, code: "template_invalid", unknown });

const hasDocument = (zip: PizZip) => zip.file("word/document.xml") !== null;
/** A Word .docx Dues can take as a form template: a zip holding word/document.xml (tags are checked when it is filled). */
export const isDocx = (file: Uint8Array) => {
  try {
    return hasDocument(new PizZip(file));
  } catch {
    return false; // pizzip throws plain errors, even strings
  }
};

/** "2026-11-03" as the form prints it, "03/11/26" (the spike's form); a blank as "-". */
const formDate = (iso: string | null) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}` : "-");

/**
 * The form .docx: the template's tags filled from the package (profile, lines grouped by Purpose and numbered in order,
 * the rounded total and its words). Tags: {fullName} {employeeCode} {designation} {total} {totalInWords}, and the loop
 * {#groups}{#purpose}{purpose}{/purpose}{#lines}{sno} {date} {billNo} {what} {amount} {receipt} {remark}{/lines}{/groups};
 * a Purpose heading shows only for a named Purpose. Refused (template_invalid) for a tag Dues does not fill or a template
 * that does not parse, naming the tags at fault. Same input, same bytes.
 */
export function fillForm(pkg: ClaimPackage, template: Uint8Array): { readonly ok: true; readonly docx: Uint8Array } | TemplateInvalid {
  let sno = 0;
  const data = {
    ...pkg.profile,
    groups: pkg.groups.map((g) => ({
      purpose: g.purpose ?? "", // "" is false to {#purpose}: no heading row
      lines: g.lines.map((l) => ({
        sno: String(++sno),
        date: formDate(l.date),
        billNo: l.billNo ?? "-",
        what: l.what,
        amount: formAmount(l.amount),
        receipt: l.noBill ? "N" : "Y",
        remark: l.remark ?? "",
      })),
    })),
    total: formTotal(pkg.total),
    totalInWords: pkg.totalInWords,
  };
  const unknown = new Set<string>();
  // Reading the template: anything thrown here is the template's (pizzip and pako throw plain errors, even strings).
  let doc: Docxtemplater<PizZip>;
  try {
    const zip = new PizZip(template);
    if (!hasDocument(zip)) return invalid([]);
    doc = new Docxtemplater(zip, { paragraphLoop: true, nullGetter: (part) => (unknown.add(part.value), "") });
  } catch (error) {
    return invalid(brokenTags(error));
  }
  // Filling it: docxtemplater names each broken tag; anything else is a bug here, and is thrown.
  try {
    doc.render(data);
  } catch (error) {
    if (typeof error === "object" && error !== null && "properties" in error) return invalid(brokenTags(error));
    throw error;
  }
  if (unknown.size) return invalid([...unknown]);
  const zip = doc.getZip();
  for (const file of Object.values(zip.files)) file.date = ZIP_DATE;
  return { ok: true, docx: zip.generate({ type: "uint8array", compression: "DEFLATE" }) };
}

/** The form .docx and the PDF made from that same .docx (design §6 Direction: one template, so they cannot drift). */
export async function renderForm(
  pkg: ClaimPackage,
  template: Uint8Array,
  converter: PdfConverter,
): Promise<{ readonly ok: true; readonly docx: Uint8Array; readonly pdf: Uint8Array } | TemplateInvalid | ConverterUnavailable> {
  const filled = fillForm(pkg, template);
  if (!filled.ok) return filled;
  const converted = await converter.convert(filled.docx);
  return converted.ok ? { ok: true, docx: filled.docx, pdf: converted.pdf } : converted;
}
