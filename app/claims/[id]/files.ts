// "Make the files" (claim spec 23 Dec part 1; brief): the package build for the person's OWN claim being prepared, handed
// to the page whole and kept nowhere. Paperless is only read. What the page shows (the file list, the mail, the form's
// first page) and the files themselves (one zip, which the page opens into a folder, a share or a download) come back in
// one answer; nothing is stored between the build and the page's "Save the files".
import PizZip from "pizzip";
import type { Actor } from "@/src/books/core";
import { buildClaimPackage, type PackageDeps } from "@/src/claim-package/claim-package";
import type { ClaimPackage, FileNameClash } from "@/src/claims/claims";
import type { MailFrom } from "@/src/books/funds";
import type { Books } from "@/app/_home/view";
import { ownDraft } from "./load";
import { clashGroups } from "./names";
import * as W from "./words";

export type FilesDeps = PackageDeps & {
  readonly books: PackageDeps["books"] & Pick<Books, "home" | "claim" | "funds">;
  /** The form's first page as a JPEG for the paper on screen; null when it can't be drawn (the page offers "Open the form"). */
  readonly pageImage: (pdf: Uint8Array) => Promise<Uint8Array | null>;
};
export type MadeFile = {
  readonly name: string;
  readonly size: number;
  /** Its size before Dues made it smaller. */
  readonly was: number | null;
  /** The bill it is the file of; null for the form and mail.txt. */
  readonly billId: string | null;
  /** The name its Claimant gave it (renamed), and whether Dues changed what was typed; null: the usual name. */
  readonly typed: { readonly text: string; readonly changed: boolean } | null;
};
export type Made =
  | {
      readonly ok: true;
      readonly name: string;
      /** The claim's name with the slash as a hyphen: the folder's and the zip's name. */
      readonly folder: string;
      /** The bills this build was made from (part 2 sends it with "Yes, I sent it"). */
      readonly linesDigest: string;
      readonly note: string | null;
      readonly mail: ClaimPackage["mail"];
      readonly unknownInMail: ClaimPackage["unknownInMail"];
      readonly mailFrom: MailFrom;
      readonly form: string;
      readonly files: readonly MadeFile[];
      readonly zip: Uint8Array;
      readonly page: Uint8Array | null;
    }
  | { readonly ok: false; readonly said: string; readonly profile?: true };

type Refusal = { readonly ok: false; readonly reason?: string; readonly field?: string; readonly code?: string; readonly lines?: readonly string[]; readonly billId?: string; readonly fields?: readonly string[]; readonly unknown?: readonly string[]; readonly groups?: FileNameClash["groups"] };

export async function makeFiles(deps: FilesDeps, actor: Actor, claimId: string): Promise<Made> {
  const file = await ownDraft(deps.books, actor, claimId);
  if (!file) return { ok: false, said: W.REFUSED.gone };
  const read = await deps.books.claim(actor, claimId);
  if (!read.ok || read.claim.claimantId !== actor.claimantId) return { ok: false, said: W.REFUSED.gone };
  const refOf = new Map(read.claim.lines.map((l) => [l.billId, l.reference]));
  const typedOf = new Map(read.claim.lines.map((l) => [l.billId, l.fileName]));
  // A bill not yet checked never goes on a claim (brief r2): one that became to check on it holds the build until it is checked or off.
  const toCheck = file.draft?.toCheck ?? [];
  if (toCheck.length) return { ok: false, said: W.REFUSED.toCheck(toCheck.map((b) => refOf.get(b.billId) ?? "")) };
  const built = await buildClaimPackage(deps, actor, claimId);
  if (!built.ok) {
    const funds = await deps.books.funds(actor);
    const fund = (funds.ok ? funds.funds.find((f) => f.id === read.claim.fundId)?.name : null) ?? "";
    return refused(built as Refusal, (id) => refOf.get(id) ?? "", fund);
  }
  // The form made is the one "Yes, I sent it" sends (design §6): Books refuses SubmitClaim once the lines no longer give it.
  const attached = await deps.books.execute(actor, { type: "AttachClaimForm", claimId, linesDigest: built.linesDigest, templates: built.templates });
  if (!attached.ok) return { ok: false, said: attached.reason === "stale_form" ? W.SEND_REFUSED.changed : W.REFUSED.failed };
  const zip = new PizZip(built.zip);
  // Each bill's file by its name in the package (the form and mail.txt are no bill's); then everything by the bill.
  const billOf = new Map(built.package.groups.flatMap((g) => g.lines.flatMap((l) => (l.file === null ? [] : [[l.file, l.billId] as const]))));
  const was = new Map(built.shrunk.map((s) => [s.billId, s.from]));
  const files = Object.values(zip.files).map((e): MadeFile => {
    const billId = billOf.get(e.name.replace(/\.[^.]+$/, "")) ?? null;
    const text = billId ? typedOf.get(billId) : null;
    return { name: e.name, size: e.asUint8Array().length, was: billId ? (was.get(billId) ?? null) : null, billId, typed: text ? { text, changed: built.package.renamed.some((r) => r.billId === billId) } : null };
  });
  return {
    ok: true,
    name: built.name,
    folder: built.name.replaceAll("/", "-"),
    linesDigest: built.linesDigest,
    note: built.note,
    mail: built.mail,
    unknownInMail: built.package.unknownInMail,
    mailFrom: built.mailFrom,
    form: `${built.package.form}.pdf`,
    files,
    zip: built.zip,
    page: await deps.pageImage(built.formPdf),
  };
}

/** A refusal in this page's words (spec table; brief: what happened and what to do, never the generic failure). */
function refused(r: Refusal, ref: (billId: string) => string, fund: string): Made {
  const first = ref(r.lines?.[0] ?? r.billId ?? "");
  switch (r.code ?? r.reason) {
    case "missing_profile_field":
      return { ok: false, said: W.REFUSED.profile((r.fields ?? []) as W.ProfileField[]), profile: true };
    case "template_invalid":
      return { ok: false, said: W.REFUSED.template(fund) };
    case "file_name_pattern_invalid":
      return { ok: false, said: W.REFUSED.fileNames(fund, r.unknown ?? []) };
    case "converter_unavailable":
      return { ok: false, said: W.REFUSED.converter };
    case "paperless_unavailable":
      return { ok: false, said: W.REFUSED.paperless };
    case "file_missing":
      return { ok: false, said: W.REFUSED.missing(first) };
    case "file_changed":
      return { ok: false, said: W.REFUSED.changed(first) };
    case "file_not_claimants":
      return { ok: false, said: W.REFUSED.notYours(first) };
    case "file_too_big":
      return { ok: false, said: W.REFUSED.fileTooBig(first) };
    case "too_big":
      return { ok: false, said: W.REFUSED.tooBig(first) };
    case "file_name_clash":
      return { ok: false, said: W.REFUSED.clash(clashGroups(r, ref)) };
    case "name_moved":
      return { ok: false, said: W.REFUSED.nameMoved };
    case "validation":
      if (r.field === "claimNamePattern") return { ok: false, said: W.REFUSED.namePattern(fund) };
  }
  return { ok: false, said: W.REFUSED.failed };
}
