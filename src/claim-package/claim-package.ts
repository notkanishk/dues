// The Claim package build (design §6; claims "Claim naming", "Claim form", "Mail attachments fit Gmail's limit"): the one
// function a web route or a job calls to turn a draft Claim into its form, Bill files and mail. It reads through Books and
// the Paperless port and fills through src/claims' pure parts; it lives outside src/claims because it reaches Postgres and
// Paperless (src/claims stays pure: claims.test.ts "No send path"). Nothing here sends mail; nothing calls it yet.
import type { createBooks } from "@/src/books/books";
import { type Actor, described } from "@/src/books/core";
import { sha256Of } from "@/src/books/funds";
import { build, type ClaimLine, type ClaimantProfile } from "@/src/claims/claims";
import { type PdfConverter, renderForm } from "@/src/claims/form";
import { type BillFile, mailEml, mailZip } from "@/src/claims/mail";
import { fitMail, RAW_TARGET, type Shrinker } from "@/src/claims/sizing";
import type { Paperless } from "@/src/paperless/paperless";
import type { PageTextSource } from "@/src/reading/page-text";

export type PackageDeps = {
  readonly books: Pick<ReturnType<typeof createBooks>, "preview" | "execute" | "claimForPackage" | "fundTemplates" | "formTemplateFile" | "purposes">;
  /** The Claim's Claimant's profile as the form prints it (Claimants' `profile`). */
  readonly profile: (claimantId: string) => Promise<ClaimantProfile>;
  readonly paperless: Pick<Paperless, "getDocument" | "download">;
  readonly converter: PdfConverter;
  readonly shrinker: Shrinker;
  /**
   * The PDF text layer alone (`pdfiumTextLayer()`), never the composite `pageText`: an OCR source would find words on a scan
   * and make it a text PDF, which sizing never shrinks. Tells a scanned PDF (no words on any page), read only when the mail
   * is over the target.
   */
  readonly textLayer: PageTextSource;
  /**
   * The bundled generic form (src/claims/claim-form.docx), filled when the Fund has no form file of its own, so filing works
   * before the owner stores theirs (tasks 4.8's open question, answered: the generic template, not a refusal). The caller
   * reads it from `src/claims/claim-form.docx` under its working directory, where the Dockerfile copies it in the image.
   */
  readonly genericForm: Uint8Array;
  /** Attachment sizing's raw target; tests only. */
  readonly target?: number;
};

export type PaperlessUnavailable = { readonly ok: false; readonly code: "paperless_unavailable" };

/**
 * Builds a draft Claim's package: names it (claims "Claim naming": kept in the same month, renamed in a later one, frozen once
 * submitted), fills the form from the Fund's form file or the generic one and renders its PDF, downloads each Bill's original
 * from Paperless under its package name, fits them to one mail, and makes the zip and, when the Fund has a mail, the .eml.
 * The name is stored only once everything else is built, so a refused build leaves the Claim as it was ("Draft" if never named).
 */
export async function buildClaimPackage(deps: PackageDeps, actor: Actor, claimId: string) {
  // ponytail: preview, build, then store under the name built; a build of the same Claimant's naming in between moves {n}
  // (name_moved, nothing stored), so rebuild. 3 tries, then that refusal.
  for (let tries = 1; ; tries++) {
    const naming = await deps.books.preview(actor, { type: "NameClaim", claimId });
    if (!naming.ok) return naming;
    const read = await deps.books.claimForPackage(actor, claimId);
    if (!read.ok) return read;
    const event = naming.events[0];
    const name = event?.type === "ClaimNamed" ? event.name : (read.claim.name ?? null);
    if (name === null) throw new Error(`claim package: ${claimId} kept no name and was given none`); // decideClaimName names an unnamed draft
    const built = await assemble(deps, actor, read.claim, name);
    if (!built.ok) return built;
    const stored = await deps.books.execute(actor, { type: "NameClaim", claimId, name });
    if (stored.ok) return built;
    if (stored.reason !== "name_moved" || tries === 3) return stored;
  }
}

type ClaimRead = Extract<Awaited<ReturnType<PackageDeps["books"]["claimForPackage"]>>, { ok: true }>["claim"];

async function assemble(deps: PackageDeps, actor: Actor, claim: ClaimRead, name: string) {
  const [templates, form, purposes, profile] = await Promise.all([
    // The Claim's Claimant's version of the Fund, whoever builds it (an admin builds another Claimant's Claim as theirs).
    deps.books.fundTemplates(actor, claim.fundId, claim.claimantId),
    deps.books.formTemplateFile(actor, claim.fundId, claim.claimantId),
    deps.books.purposes(actor),
    deps.profile(claim.claimantId),
  ]);
  if (!templates.ok) return templates;
  if (!form.ok) return form;
  if (!purposes.ok) return purposes;
  const purposeName = new Map(purposes.purposes.map((p) => [p.id, p.name]));
  const lines = claim.lines.map((l): ClaimLine => {
    // As claimView's amount guard: neither is ever on a draft (filing and the move rule block a Bill without them).
    if (!l.kind) throw new Error(`Bill ${l.billId} is on a Claim without a kind`);
    const what = [l.description, l.whatFor].find(described);
    if (!what) throw new Error(`Bill ${l.billId} is on a Claim without a What for`);
    return {
      billId: l.billId,
      kind: l.kind,
      what,
      amount: l.amount,
      remark: l.remark,
      billNo: l.billNo,
      billDate: l.billDate,
      paidOn: l.paidOn,
      purpose: l.purposeId ? (purposeName.get(l.purposeId) ?? null) : null,
      vendor: l.vendor,
      // {person}: the colleague a Payback paid (FUNCTIONAL §2 Person); no Orderer is stored yet.
      person: l.payback ? l.payee : null,
      fileName: null, // ponytail: no edited name is stored yet (bills.file_name waits on the filing review, tasks 4.8j)
    };
  });
  const pkg = build({ claimName: name, lines }, templates.templates, profile);
  if (!pkg.ok) return pkg;
  const rendered = await renderForm(pkg, form.template ?? deps.genericForm, deps.converter);
  if (!rendered.ok) return rendered;

  const lineOf = new Map(claim.lines.map((l) => [l.billId, l]));
  const files: BillFile[] = [];
  const refused = { file_missing: [] as string[], file_not_claimants: [] as string[], file_changed: [] as string[] };
  for (const line of pkg.groups.flatMap((g) => g.lines)) {
    if (line.file === null) continue; // a No bill has no file
    const file = await billFile(deps, line.billId, claim.claimantId, lineOf.get(line.billId)!.document);
    if (file === "unavailable") return { ok: false, code: "paperless_unavailable" } as PaperlessUnavailable;
    if (typeof file === "string") refused[file].push(line.billId);
    else files.push(file);
  }
  for (const code of ["file_missing", "file_not_claimants", "file_changed"] as const) if (refused[code].length) return { ok: false as const, code, lines: refused[code] };
  const scans = await markScans(deps, rendered.pdf, files);
  if (!scans.ok) return scans;

  const fit = await fitMail(rendered.pdf, scans.files, deps.shrinker, deps.target);
  if (!fit.ok) return fit;
  const zip = mailZip(pkg, fit);
  if (!zip.ok) return zip;
  const eml = pkg.mail ? mailEml(pkg, fit) : null;
  if (eml && !eml.ok) return eml;
  return {
    ok: true as const,
    name,
    /**
     * SHA-256 of the lines this package was built from (design §6 `AttachClaimForm{paperlessId, linesDigest}`), for the
     * caller to record with the form, so a later change to the lines can be told (`stale_form`, not enforced yet).
     */
    linesDigest: sha256Of(new TextEncoder().encode(JSON.stringify(lines))),
    package: pkg,
    docx: rendered.docx,
    formPdf: rendered.pdf,
    /** The Bill files the mail carries: shrunk copies where sizing shrank them, originals otherwise. */
    files: fit.files,
    shrunk: fit.shrunk,
    note: fit.note,
    mail: pkg.mail,
    zip: zip.zip,
    /** null: the Fund has no mail, so there is no .eml (the zip is still built, without mail.txt). */
    eml: eml?.eml ?? null,
  };
}

type TakenDocument = { readonly paperlessId: number; readonly claimantId: string; readonly checksum: string | null };

/**
 * One Bill's original from Paperless and its type; or why not. Only a document Dues took for the
 * Claim's Claimant, and only the bytes Dues took: Paperless's original download is its newest version, while the checksum
 * Dues keeps (Intake's, from `getDocument`) is the root version's, so a document given a new version since is `file_changed`.
 */
async function billFile(deps: PackageDeps, billId: string, claimantId: string, document: TakenDocument | null): Promise<BillFile | "file_missing" | "file_not_claimants" | "file_changed" | "unavailable"> {
  if (document === null) return "file_missing";
  if (document.claimantId !== claimantId) return "file_not_claimants";
  const [doc, bytes] = await Promise.all([deps.paperless.getDocument(document.paperlessId), deps.paperless.download(document.paperlessId, "original")]);
  if (doc.status === "not_found" || bytes.status === "not_found") return "file_missing";
  if (doc.status !== "ok" || bytes.status !== "ok") return "unavailable";
  // ponytail: a document taken before 0036 has no checksum of its own; Paperless's root checksum stands in.
  const checksum = sha256Of(bytes.value);
  if (checksum !== (document.checksum ?? doc.value.checksum).toLowerCase()) return "file_changed";
  return { billId, bytes: bytes.value, contentType: doc.value.mime };
}

/**
 * Marks each scanned PDF (no words on any page of its text layer) for sizing, only when the mail is over the target: under
 * it nothing is shrunk, so no PDF is parsed. A PDF whose text layer cannot be read is `file_unreadable`, naming its line.
 */
async function markScans(deps: PackageDeps, formPdf: Uint8Array, files: readonly BillFile[]) {
  if (formPdf.length + files.reduce((n, f) => n + f.bytes.length, 0) <= (deps.target ?? RAW_TARGET)) return { ok: true as const, files };
  if (deps.textLayer.source.name !== "pdfium-text-layer") throw new Error(`claim package: scans are told by the PDF text layer only, not ${deps.textLayer.source.name}`);
  const marked: BillFile[] = [];
  const unreadable: string[] = [];
  for (const f of files) {
    if (f.contentType !== "application/pdf") { marked.push(f); continue; }
    const pages = await deps.textLayer.read({ bytes: f.bytes, mime: f.contentType, checksum: sha256Of(f.bytes) }).catch(() => null);
    if (!Array.isArray(pages)) unreadable.push(f.billId);
    else marked.push({ ...f, scanned: pages.length > 0 && pages.every((p) => p.words.length === 0) });
  }
  return unreadable.length ? { ok: false as const, code: "file_unreadable" as const, lines: unreadable } : { ok: true as const, files: marked };
}
