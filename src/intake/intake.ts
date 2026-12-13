// Intake (design §5, document-intake; tasks 3.7, 3.8): one paperless document in, one Books command out. It hides
// fetching the document, owner → Claimant, the reader call and its retry, converting what was read, the Payment method
// hints; Books decides under the Claimant's lock what the document means (LogDocument, design D5).
import { desc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { createBooks, Result } from "@/src/books/books";
import type { Actor, LogDocument, LogExpense } from "@/src/books/core";
import type { DocumentFacts } from "@/src/books/matching";
import { claimants, documents } from "@/src/db/schema";
import type { DocumentId, Paperless, PaperlessDocument } from "@/src/paperless/paperless";
import type { RawExtraction } from "@/src/reading/extractor";
import type { PageText } from "@/src/reading/page-text";
import { printedDate, printedRupees } from "@/src/reading/printed";
import { READ_RETRY, type reader } from "@/src/reading/read";

export type IntakeOutcome =
  | { kind: "logged"; events: Extract<Result, { ok: true }>["events"] }
  /** linked: taken already (a repeated webhook); own_upload: a document Dues made (a Claim form). */
  | { kind: "skipped"; reason: "linked" | "own_upload" }
  /** Nothing created: no Claimant owns it (document-intake "Unknown owner"), or paperless no longer has it. */
  | { kind: "parked"; reason: "unknown_owner" | "not_found" }
  /** Ask again after afterMs, as this attempt (a read attempt counts only when the reader was asked). */
  | { kind: "retry"; afterMs: number; attempt: number }
  /** Books refused the command: a bug, or a document Books cannot take; left for an admin (it keeps `inbox`). */
  | { kind: "rejected"; reason: string; field?: string };

export type IntakeDeps = {
  db: NodePgDatabase;
  books: Pick<ReturnType<typeof createBooks>, "execute" | "paymentMethods">;
  paperless: Paperless;
  /** One per worker process (read.ts): it holds the signed-out state. */
  reader: ReturnType<typeof reader>;
  pageText: PageText;
  now: () => Date;
};

/** paperless's own document type for a Claim form Dues uploaded (FUNCTIONAL §5). */
const CLAIM_FORM = "Claim form";
/** Marketplaces whose payments are online orders (W1.4: Amazon, Robu, Blinkit → online). */
// ponytail: a fixed list until payee memory (3.8b) remembers each payee's type.
const MARKETPLACES = ["amazon", "flipkart", "robu", "blinkit", "zepto", "swiggy instamart", "bigbasket"];
/** The longest side of an image sent to the reader, and how many pages of a PDF it sees (design §3 rendering). */
const MAX_SIDE = 2048;
const READER_PAGES = 4;

export function createIntake({ db, books, paperless, reader: billReader, pageText, now }: IntakeDeps) {
  return {
    /**
     * Takes one paperless document, safe to call any number of times for it. `attempt` counts this document's reads
     * from 1 (never pg-boss's retry count). Throws only on a bug or paperless refusing the service account: the job's
     * own retry and dead letter log it, and it is not counted as a read.
     */
    async handleDocument(paperlessId: DocumentId, attempt = 1): Promise<IntakeOutcome> {
      if (await taken(db, paperlessId)) return { kind: "skipped", reason: "linked" };
      const got = await paperless.getDocument(paperlessId);
      if (got.status === "not_found") return { kind: "parked", reason: "not_found" };
      if (got.status === "unavailable") return { kind: "retry", afterMs: READ_RETRY.afterMs.transient, attempt };
      if (got.status !== "ok") throw new Error(`intake: paperless ${got.status} for document ${paperlessId}`);
      const doc = got.value;
      if (doc.type === CLAIM_FORM) return { kind: "skipped", reason: "own_upload" };
      const claimantId = await claimantOf(db, doc.ownerUsername);
      if (!claimantId) return { kind: "parked", reason: "unknown_owner" };
      const actor: Actor = { claimantId, roles: ["claimant"], via: "intake" };

      const file = await paperless.download(paperlessId, "original");
      if (file.status === "unavailable") return { kind: "retry", afterMs: READ_RETRY.afterMs.transient, attempt };
      if (file.status !== "ok") throw new Error(`intake: paperless ${file.status} downloading document ${paperlessId}`);
      const pages = await pageText.read({ bytes: file.value, mime: doc.mime, checksum: doc.checksum });
      const textLayer = Array.isArray(pages) && pages.some((p) => p.words.length > 0);
      const outcome = await billReader.read({ images: await imagesOf(file.value, doc.mime, textLayer), pages }, attempt);
      if (outcome.kind === "retry") return { kind: "retry", afterMs: outcome.afterMs, attempt: attempt + 1 };

      const at = now();
      const invoice = outcome.kind === "reading" ? outcome.extraction.invoices[0] : undefined; // ponytail: the first invoice of a file only
      const command = await commandFor(doc, invoice, at, actor);
      const result = await books.execute(actor, outcome.kind === "couldnt_read" ? { ...command, couldntRead: outcome.reason } : command);
      return result.ok ? { kind: "logged", events: result.events } : { kind: "rejected", reason: result.reason, ...(result.field && { field: result.field }) };
    },
  };

  /** What was read, as Books' LogDocument. A document with no readable amount is a "Couldn't read" payment (W1). */
  async function commandFor(doc: PaperlessDocument, invoice: RawExtraction["invoices"][number] | undefined, at: Date, actor: Actor): Promise<LogDocument> {
    const today = at.toISOString().slice(0, 10);
    const amount = invoice?.grand_total ? printedRupees(invoice.grand_total) : null;
    const read = dateOf(invoice?.bill_date ?? null, today);
    const date = read && read <= today ? read : doc.created; // a misread future date is no date
    const name = invoice?.vendor_name?.trim() || null;
    const base = { type: "LogDocument" as const, paperlessId: doc.id };
    if (invoice && invoice.kind !== "payment_confirmation" && amount) {
      const field = doc.fields["Expense ID"];
      const facts: DocumentFacts = {
        type: "bill",
        total: amount,
        billDate: date,
        vendor: name,
        platform: null, // ponytail: the reader names the seller only; a marketplace is matched by its own name
        orderRef: orderRefIn(doc.text),
        expenseId: typeof field === "string" && field.trim() ? field.trim() : null,
      };
      return { ...base, read: facts, billKind: invoice.kind === "handwritten_bill" ? "informal" : "invoice", billNo: invoice.bill_number };
    }
    const facts: DocumentFacts = {
      type: "payment",
      amount: amount && amount.paise > 0 ? amount : null,
      paidOn: date,
      payee: name,
      payeeStandsFor: [],
      upiRef: invoice?.bill_number?.trim() || null, // on a payment confirmation the reader's bill number is its reference
      // ponytail: when Dues took it, not when paperless did; a read retried for hours drifts out of the 10 minutes.
      receivedAt: at.toISOString(),
    };
    return { ...base, read: facts, kind: kindOf(name), paymentMethodId: await methodOf(actor, doc.text) };
  }

  /** The Claimant's one active Payment method whose hints the confirmation shows; none, or more than one: not recorded. */
  async function methodOf(actor: Actor, text: string) {
    const listed = await books.paymentMethods(actor);
    if (!listed.ok) return null;
    const lower = text.toLowerCase();
    const shows = (h: { bank: string | null; cardLast4: string | null; upiHandle: string | null }) =>
      (!!h.cardLast4 && new RegExp(`(?:[x*•]{2,}|ending(?: in)?)\\s*${h.cardLast4}\\b`, "i").test(text)) ||
      (!!h.upiHandle && lower.includes(h.upiHandle.toLowerCase())) ||
      (!!h.bank && lower.includes(h.bank.toLowerCase()));
    const found = listed.paymentMethods.filter((m) => !m.archived && shows(m.hints));
    return found.length === 1 ? found[0]!.id : null;
  }
}

/** A printed date's one reading, or null when it has none or two (03/04 is either; the fold chooses neither). */
const dateOf = (printed: string | null, today: string) => {
  const found = printed ? printedDate(printed, today) : [];
  return found.length === 1 ? found[0]!.iso : null;
};

const kindOf = (payee: string | null): LogExpense["kind"] => (payee && MARKETPLACES.some((m) => payee.toLowerCase().includes(m)) ? "online" : "shop");

/** An order number printed with its label (Amazon's "Order Number: 402-…"), at least 6 characters; else null. */
export function orderRefIn(text: string): string | null {
  const m = /\border\s*(?:number|no\.?|id)\s*[:#]?\s*#?\s*([A-Z0-9][A-Z0-9-]{5,})/i.exec(text);
  return m ? m[1]! : null;
}

/**
 * The reader's images (design §3 rendering): a photo or screenshot as a JPEG at most 2048 px on its longer side; a PDF's
 * first 4 pages, at 100 dpi beside its text layer, else 200 dpi (pdftoppm, in the worker image). Anything it cannot
 * render is no image, never a throw: the reader then reads the text layer alone, or answers couldn't read.
 */
export async function imagesOf(bytes: Uint8Array, mime: string, textLayer: boolean): Promise<Uint8Array[]> {
  if (mime === "application/pdf") {
    const pages: Uint8Array[] = [];
    for (let n = 1; n <= READER_PAGES; n++) {
      const page = await poppler(["pdftoppm", "-jpeg", "-r", textLayer ? "100" : "200", "-f", `${n}`, "-l", `${n}`, "-singlefile", "-"], bytes);
      if (!page?.length) break; // past the last page, or no pdftoppm
      pages.push(page);
    }
    return pages;
  }
  if (!mime.startsWith("image/")) return [];
  try {
    return [await new Bun.Image(bytes).resize(MAX_SIDE, MAX_SIDE, { fit: "inside" }).jpeg().bytes()];
  } catch {
    return mime === "image/jpeg" ? [bytes] : []; // not an image Bun can decode: the reader gets what it can use
  }
}

/** A poppler tool's stdout for these bytes on stdin; null when it fails or is not installed. */
async function poppler(argv: string[], input: Uint8Array): Promise<Uint8Array | null> {
  try {
    const child = Bun.spawn(argv, { stdin: input, stdout: "pipe", stderr: "ignore" });
    const out = new Uint8Array(await new Response(child.stdout).arrayBuffer());
    return (await child.exited) === 0 ? out : null;
  } catch {
    return null;
  }
}

const taken = async (db: NodePgDatabase, paperlessId: DocumentId) =>
  (await db.select({ id: documents.paperlessId }).from(documents).where(eq(documents.paperlessId, paperlessId))).length > 0;

/**
 * The Claimant a paperless username stands for: their email, or its local part (paperless's OIDC sign-in makes one of
 * the two its username). Exactly one, else none: a document is never filed under a guessed Claimant.
 */
async function claimantOf(db: NodePgDatabase, username: string | null) {
  if (!username?.trim()) return null;
  const u = username.trim().toLowerCase();
  const rows = await db
    .select({ id: claimants.id })
    .from(claimants)
    .where(sql`lower(${claimants.email}) = ${u} or lower(split_part(${claimants.email}, '@', 1)) = ${u}`)
    .limit(2);
  return rows.length === 1 ? rows[0]!.id : null;
}

/** "signed_out" while the latest document Intake took was left unread because the reader is signed out (PR #56). */
export async function readerStatus(db: NodePgDatabase): Promise<"ok" | "signed_out"> {
  const [latest] = await db.select({ couldntRead: documents.couldntRead }).from(documents).orderBy(desc(documents.createdAt)).limit(1);
  return latest?.couldntRead === "signed_out" ? "signed_out" : "ok";
}
