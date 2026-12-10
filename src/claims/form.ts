// The Claim form: the Fund's .docx template filled from a built package, and its PDF (design §6 Claim package).
import Docxtemplater from "docxtemplater";
import PizZip from "pizzip";
import { formAmount } from "@/src/money/money";
import type { ClaimPackage, TemplateInvalid } from "./claims";

/** design §6 `converter_unavailable`: the PDF converter could not be reached or failed; try again later. */
export type ConverterUnavailable = { readonly ok: false; readonly code: "converter_unavailable" };
/**
 * design §6 Seam: .docx to PDF. The Gotenberg Adapter is `src/gotenberg`; tests use a fake.
 * ponytail: `merge(pdfs)` waits for the package that merges Bill files (attachments, tasks 4.8g/h).
 */
export type PdfConverter = { convert(docx: Uint8Array): Promise<{ readonly ok: true; readonly pdf: Uint8Array } | ConverterUnavailable> };

/**
 * Every part of the filled .docx is dated this, so the same input gives the same bytes (zip entries carry a time).
 * Local midnight, not UTC: pizzip writes the date's local fields, and UTC 1980-01-01 is before the DOS epoch west of UTC.
 */
const ZIP_DATE = new Date(1980, 0, 1);

/** A docxtemplater error carries `properties`; pizzip's, for a file that is not a zip, says so in its message. */
const isTemplateError = (error: unknown) =>
  typeof error === "object" && error !== null && ("properties" in error || /zip|central directory/i.test((error as Error).message));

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
    total: formAmount(pkg.total),
    totalInWords: pkg.totalInWords,
  };
  const unknown = new Set<string>();
  try {
    const doc = new Docxtemplater(new PizZip(template), {
      paragraphLoop: true,
      nullGetter: (part) => (unknown.add(part.value), ""),
    });
    doc.render(data);
    if (unknown.size) return { ok: false, code: "template_invalid", unknown: [...unknown] };
    const zip = doc.getZip();
    for (const file of Object.values(zip.files)) file.date = ZIP_DATE;
    return { ok: true, docx: zip.generate({ type: "uint8array", compression: "DEFLATE" }) };
  } catch (error) {
    // A template that does not parse: docxtemplater names each broken tag; a file that is not a .docx names none.
    // Anything else is a bug here, and is thrown.
    if (!isTemplateError(error)) throw error;
    const errors: { properties?: { xtag?: string } }[] = (error as { properties?: { errors?: [] } }).properties?.errors ?? [];
    return { ok: false, code: "template_invalid", unknown: [...new Set(errors.flatMap((e) => e.properties?.xtag ?? []))] };
  }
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
