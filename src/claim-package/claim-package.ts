// The Claim package build (design §6; claims "Claim naming", "Claim form", "Mail attachments fit Gmail's limit"): the one
// function a web route or a job calls to turn a draft Claim into its form, Bill files and mail. It reads through Books and
// the Paperless port and fills through src/claims' pure parts; it lives outside src/claims because it reaches Postgres and
// Paperless (src/claims stays pure: claims.test.ts "No send path"). Nothing here sends mail; nothing calls it yet.
import type { createBooks } from "@/src/books/books";
import type { ClaimNamed } from "@/src/books/claim-names";
import type { Actor } from "@/src/books/core";
import { build, type ClaimLine, type ClaimantProfile } from "@/src/claims/claims";
import { type PdfConverter, renderForm } from "@/src/claims/form";
import { type BillFile, mailEml, mailZip } from "@/src/claims/mail";
import { fitMail, type Shrinker } from "@/src/claims/sizing";
import type { Paperless } from "@/src/paperless/paperless";
import type { PageText } from "@/src/reading/page-text";

export type PackageDeps = {
  readonly books: Pick<ReturnType<typeof createBooks>, "preview" | "execute" | "claimForPackage" | "fundTemplates" | "formTemplateFile" | "purposes">;
  /** The Claim's Claimant's profile as the form prints it (Claimants' `profile`). */
  readonly profile: (claimantId: string) => Promise<ClaimantProfile>;
  readonly paperless: Pick<Paperless, "getDocument" | "download">;
  readonly converter: PdfConverter;
  readonly shrinker: Shrinker;
  /** Tells a scanned PDF (no words on any page) from a text PDF, for attachment sizing. */
  readonly pageText: PageText;
  /**
   * The bundled generic form (src/claims/claim-form.docx), filled when the Fund has no form file of its own, so filing works
   * before the owner stores theirs (tasks 4.8's open question, answered: the generic template, not a refusal). The caller
   * reads it: the production image ships no src/, so it must copy the file in when the caller is built.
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
  const command = { type: "NameClaim", claimId } as const;
  // ponytail: preview, build, then store; a second build of the same Claimant naming in between moves {n}, so rebuild. 3 tries.
  for (let tries = 1; ; tries++) {
    const naming = await deps.books.preview(actor, command);
    if (!naming.ok) return naming;
    const read = await deps.books.claimForPackage(actor, claimId);
    if (!read.ok) return read;
    const name = (naming.events[0] as ClaimNamed | undefined)?.name ?? read.claim.name!;
    const built = await assemble(deps, actor, read.claim, name);
    if (!built.ok) return built;
    const stored = await deps.books.execute(actor, command);
    if (!stored.ok) return stored;
    if (((stored.events[0] as ClaimNamed | undefined)?.name ?? name) === name) return built;
    if (tries === 3) throw new Error(`claim package: the name of ${claimId} kept moving`);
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
    if (!l.kind) throw new Error(`Bill ${l.billId} is on a Claim without a kind`); // as claimView's amount guard: never on a ready Bill
    return {
      billId: l.billId,
      kind: l.kind,
      what: l.description ?? l.whatFor ?? "", // filing blocks a Bill with no What for (needs_description)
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

  const documentOf = new Map(claim.lines.map((l) => [l.billId, l.document?.paperlessId ?? null]));
  const files: BillFile[] = [];
  const missing: string[] = [];
  for (const line of pkg.groups.flatMap((g) => g.lines)) {
    if (line.file === null) continue; // a No bill has no file
    const file = await billFile(deps, line.billId, documentOf.get(line.billId) ?? null);
    if (file === "missing") missing.push(line.billId);
    else if (file === "unavailable") return { ok: false, code: "paperless_unavailable" } as PaperlessUnavailable;
    else files.push(file);
  }
  if (missing.length) return { ok: false as const, code: "file_missing" as const, lines: missing };

  const fit = await fitMail(rendered.pdf, files, deps.shrinker, deps.target);
  if (!fit.ok) return fit;
  const zip = mailZip(pkg, fit);
  if (!zip.ok) return zip;
  const eml = pkg.mail ? mailEml(pkg, fit) : null;
  if (eml && !eml.ok) return eml;
  return {
    ok: true as const,
    name,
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

/** One Bill's original from Paperless, its type, and whether it is a scan; or why not. */
async function billFile(deps: PackageDeps, billId: string, paperlessId: number | null): Promise<BillFile | "missing" | "unavailable"> {
  if (paperlessId === null) return "missing";
  const [doc, bytes] = await Promise.all([deps.paperless.getDocument(paperlessId), deps.paperless.download(paperlessId, "original")]);
  if (doc.status === "not_found" || bytes.status === "not_found") return "missing";
  if (doc.status !== "ok" || bytes.status !== "ok") return "unavailable";
  const contentType = doc.value.mime;
  if (contentType !== "application/pdf") return { billId, bytes: bytes.value, contentType };
  const pages = await deps.pageText.read({ bytes: bytes.value, mime: contentType, checksum: doc.value.checksum });
  return { billId, bytes: bytes.value, contentType, scanned: Array.isArray(pages) && pages.length > 0 && pages.every((p) => p.words.length === 0) };
}
