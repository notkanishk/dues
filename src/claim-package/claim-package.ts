// The Claim package build (design §6; claims "Claim naming", "Claim form", "Mail attachments fit Gmail's limit"): the one
// function a web route or a job calls to turn a draft Claim into its form, Bill files and mail. It reads through Books and
// the Paperless port and fills through src/claims' pure parts; it lives outside src/claims because it reaches Postgres and
// Paperless (src/claims stays pure: claims.test.ts "No send path"). Nothing here sends mail; nothing calls it yet.
import type { createBooks } from "@/src/books/books";
import { type Actor, described } from "@/src/books/core";
import { sha256Of, type TemplateCopy } from "@/src/books/funds";
import { DEFAULT_CLAIM_NAME } from "@/src/books/claim-names";
import { build, type ClaimLine, type ClaimantProfile, type MailClaim, type PackageClaim } from "@/src/claims/claims";
import { sampleClaim } from "@/src/claims/sample";
import { type PdfConverter, renderForm } from "@/src/claims/form";
import { type BillFile, mailEml, mailZip } from "@/src/claims/mail";
import { fitMail, fits, type Shrinker } from "@/src/claims/sizing";
import type { Paperless } from "@/src/paperless/paperless";
import type { TextLayer } from "@/src/reading/pdfium-text-layer";

export type PackageDeps = {
  readonly books: Pick<ReturnType<typeof createBooks>, "preview" | "execute" | "claimForPackage" | "formTemplateFile" | "purposes" | "claims">;
  /** The Claim's Claimant's profile as the form prints it (Claimants' `profile`). */
  readonly profile: (claimantId: string) => Promise<ClaimantProfile>;
  readonly paperless: Pick<Paperless, "getDocument" | "download">;
  readonly converter: PdfConverter;
  readonly shrinker: Shrinker;
  /**
   * The PDF text layer alone (`pdfiumTextLayer()`), never the composite `pageText` (its type refuses any other source): an
   * OCR source would find words on a scan and make it a text PDF, which sizing never shrinks. Tells a scanned PDF (no words
   * on any page), read only when the mail is over the target.
   */
  readonly textLayer: TextLayer;
  /**
   * The bundled generic form (src/claims/claim-form.docx), filled when the Fund has no form file of its own, so filing works
   * before the owner stores theirs (tasks 4.8's open question, answered: the generic template, not a refusal). The caller
   * reads it from `src/claims/claim-form.docx` under its working directory, where the Dockerfile copies it in the image.
   */
  readonly genericForm: Uint8Array;
  /** Attachment sizing's raw target; tests only. */
  readonly target?: number;
};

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
    const read = await deps.books.claimForPackage(actor, claimId);
    if (!read.ok) return read;
    const naming = await nameNow(deps.books, actor, read.claim);
    if (!naming.ok) return naming;
    // A draft goes with its last Bill (D3), so none is empty; should one be, it is never built or named.
    if (!read.claim.lines.length) return { ok: false as const, reason: "invalid_transition" as const };
    const { name } = naming;
    if (name === null) throw new Error(`claim package: ${claimId} kept no name and was given none`); // decideClaimName names an unnamed draft
    const built = await assemble(deps, actor, read.claim, name);
    if (!built.ok) return built;
    const stored = await deps.books.execute(actor, { type: "NameClaim", claimId, name });
    if (stored.ok) return built;
    if (stored.reason !== "name_moved" || tries === 3) return stored;
  }
}

/**
 * The Fund sheet's preview (SPEC fund preview 29 Dec §2): page 1's PDF of this Fund's form, filled from the fixed sample
 * or, with `last`, from the person's OWN newest Claim of the Fund (any state; an admin's own too), with their details.
 * Reads only: never names, attaches, executes or audits. The mail and the file-name pattern are left out of the build, so
 * neither can stop the form; the claim comes back for the sheet's mail even when the form is refused.
 */
export async function previewForm(deps: Pick<PackageDeps, "books" | "profile" | "converter" | "genericForm">, actor: Actor, fundId: string, last: boolean) {
  const form = await deps.books.formTemplateFile(actor, fundId);
  if (!form.ok) return { ok: false as const, reason: "not_found" as const };
  let claim: PackageClaim, profile: ClaimantProfile;
  if (last) {
    const list = await deps.books.claims(actor);
    // Oldest first (ids are UUIDv7), so the last of this Fund's own is the newest.
    const newest = list.ok ? list.claims.findLast((c) => c.claimantId === actor.claimantId && c.fundId === fundId) : undefined;
    if (!newest) return { ok: false as const, reason: "no_claim" as const };
    const [read, purposes] = await Promise.all([deps.books.claimForPackage(actor, newest.id), deps.books.purposes(actor)]);
    if (!read.ok || !purposes.ok) return { ok: false as const, reason: "claim_gone" as const };
    // the name Make the files would give it now (a sent claim refuses naming and keeps its own)
    const naming = await nameNow(deps.books, actor, read.claim);
    // The preview shows the form and the mail, never the bill files: their stored names (which may clash) are left out.
    claim = { claimName: (naming.ok ? naming.name : read.claim.name) ?? newest.label, lines: packageLines(read.claim, new Map(purposes.purposes.map((p) => [p.id, p.name]))).map((l) => ({ ...l, fileName: null })) };
    profile = await deps.profile(actor.claimantId);
  } else ({ claim, profile } = sampleClaim(form.templates.claimNamePattern ?? DEFAULT_CLAIM_NAME));
  const mailClaim: MailClaim = { claimant: profile.fullName, claimName: claim.claimName, lines: claim.lines };
  const pkg = build(claim, { mail: null, fileNamePattern: null }, profile);
  if (!pkg.ok) return { ok: true as const, claim: mailClaim, form: pkg };
  const rendered = await renderForm(pkg, form.template ?? deps.genericForm, deps.converter);
  return { ok: true as const, claim: mailClaim, form: rendered.ok ? { ok: true as const, pdf: rendered.pdf, builtIn: !form.template } : rendered };
}

/** The name Make the files gives a Claim now: NameClaim's ClaimNamed, else the name it keeps (null: none). Reads only. */
export async function nameNow(books: PackageDeps["books"], actor: Actor, claim: Pick<ClaimRead, "id" | "name">) {
  const naming = await books.preview(actor, { type: "NameClaim", claimId: claim.id });
  if (!naming.ok) return naming;
  const event = naming.events[0];
  return { ok: true as const, name: event?.type === "ClaimNamed" ? event.name : (claim.name ?? null) };
}

/** The form's lines of a Claim as claimForPackage reads it: what a build is made from (the claim page's names too). */
export function packageLines(claim: Pick<ClaimRead, "lines">, purposeName: ReadonlyMap<string, string>) {
  return claim.lines.map((l): ClaimLine => {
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
      fileName: l.fileName,
    };
  });
}

type ClaimRead = Extract<Awaited<ReturnType<PackageDeps["books"]["claimForPackage"]>>, { ok: true }>["claim"];

async function assemble(deps: PackageDeps, actor: Actor, claim: ClaimRead, name: string) {
  const [form, purposes, profile] = await Promise.all([
    // The Claim's Claimant's version of the Fund and its form file, in one read, whoever builds it (an admin builds another
    // Claimant's Claim as theirs).
    deps.books.formTemplateFile(actor, claim.fundId, claim.claimantId),
    deps.books.purposes(actor),
    deps.profile(claim.claimantId),
  ]);
  if (!form.ok) return form;
  if (!purposes.ok) return purposes;
  const purposeName = new Map(purposes.purposes.map((p) => [p.id, p.name]));
  const lines = packageLines(claim, purposeName);
  const pkg = build({ claimName: name, lines }, form.templates, profile);
  if (!pkg.ok) return pkg;
  const formFile = form.template ?? deps.genericForm;
  const { formTemplate, ...rest } = form.templates;
  const copy: TemplateCopy = { ...rest, form: { key: formTemplate ?? "built-in", sha256: sha256Of(formFile) } };
  const rendered = await renderForm(pkg, formFile, deps.converter);
  if (!rendered.ok) return rendered;

  const lineOf = new Map(claim.lines.map((l) => [l.billId, l]));
  const files: BillFile[] = [];
  const refused = { file_missing: [] as string[], file_not_claimants: [] as string[], file_changed: [] as string[], file_too_big: [] as string[] };
  for (const line of pkg.groups.flatMap((g) => g.lines)) {
    if (line.file === null) continue; // a No bill has no file
    const file = await billFile(deps, line.billId, claim.claimantId, lineOf.get(line.billId)!.document);
    if (file === "unavailable") return { ok: false as const, code: "paperless_unavailable" as const };
    if (typeof file === "string") refused[file].push(line.billId);
    else files.push(file);
  }
  for (const code of ["file_missing", "file_not_claimants", "file_changed", "file_too_big"] as const) if (refused[code].length) return { ok: false as const, code, lines: refused[code] };

  const fit = await fitMail(rendered.pdf, await markScans(deps, rendered.pdf, files), deps.shrinker, deps.target);
  if (!fit.ok) return fit;
  const zip = mailZip(pkg, fit);
  if (!zip.ok) return zip;
  const eml = pkg.mail ? mailEml(pkg, fit) : null;
  if (eml && !eml.ok) return eml;
  return {
    ok: true as const,
    name,
    /** Books' digest of the lines this package was built from, for the caller to attach with the form (AttachClaimForm). */
    linesDigest: claim.linesDigest,
    /** The templates this package was made with, the form by the bytes filled: attached with the form as the Claim's copy (owner Q9). */
    templates: copy,
    package: pkg,
    /** Whose the mail is and whether the builder may edit the Fund: where an unknown variable in it is fixed. */
    mailFrom: form.mailFrom,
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

/** version: paperless's version id of the file Dues holds (null: the root); setAside: a newer file the Claimant chose not to use. */
type TakenDocument = { readonly paperlessId: number; readonly claimantId: string; readonly checksum: string | null; readonly version: number | null; readonly setAside: string | null };

/**
 * One Bill's original from Paperless and its type; or why not. Only a document Dues took for the
 * Claim's Claimant, and only the bytes Dues took. Paperless's original download is its newest version: when that is not
 * the file Dues holds (a new version added since), the Bill is `file_changed` unless its Claimant chose "Keep the first
 * file" for exactly that newer file (owner P13), and then the file Dues holds is downloaded by its version.
 */
async function billFile(deps: PackageDeps, billId: string, claimantId: string, document: TakenDocument | null): Promise<BillFile | "file_missing" | "file_not_claimants" | "file_changed" | "file_too_big" | "unavailable"> {
  if (document === null) return "file_missing";
  if (document.claimantId !== claimantId) return "file_not_claimants";
  const doc = await deps.paperless.getDocument(document.paperlessId);
  if (doc.status === "not_found") return "file_missing";
  if (doc.status !== "ok") return "unavailable";
  // ponytail: a document with no checksum of its own (only LogDocument stores one: anything taken before 0036 or by another
  // path has none) is checked against Paperless's root checksum instead.
  const held = (document.checksum ?? doc.value.checksum).toLowerCase();
  const newest = doc.value.newest.checksum.toLowerCase();
  if (newest !== held && newest !== document.setAside) return "file_changed"; // never a file its Claimant hasn't chosen
  const bytes = await deps.paperless.download(document.paperlessId, "original", newest === held ? undefined : (document.version ?? document.paperlessId));
  if (bytes.status === "not_found") return "file_missing";
  if (bytes.status === "too_big") return "file_too_big";
  if (bytes.status !== "ok") return "unavailable";
  const checksum = sha256Of(bytes.value);
  if (checksum !== held) return "file_changed";
  return { billId, bytes: bytes.value, contentType: doc.value.mime };
}

/**
 * Marks each scanned PDF (no words on any page of its text layer) for sizing, only when the mail is over the target: under
 * it nothing is shrunk, so no PDF is parsed. A PDF whose text layer cannot be read (malformed: the text layer answers
 * `unreadable`) is not known to be scanned, so it is a text PDF and goes out unshrunk (claims "leave text PDFs alone"),
 * with a warning naming its Bill. A text layer that throws is a bug and is not caught.
 */
async function markScans(deps: PackageDeps, formPdf: Uint8Array, files: readonly BillFile[]) {
  if (fits(formPdf, files, deps.target)) return files;
  const marked: BillFile[] = [];
  for (const f of files) {
    if (f.contentType !== "application/pdf") { marked.push(f); continue; }
    const pages = await deps.textLayer.read({ bytes: f.bytes, mime: f.contentType, checksum: sha256Of(f.bytes) });
    if (!Array.isArray(pages)) console.warn(`claim package: Bill ${f.billId}'s PDF text layer is ${pages.reason}; sent unshrunk as a text PDF`);
    marked.push({ ...f, scanned: Array.isArray(pages) && pages.length > 0 && pages.every((p) => p.words.length === 0) });
  }
  return marked;
}
