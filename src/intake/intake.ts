// Intake (design §5, document-intake; tasks 3.7, 3.8): one paperless document in, one Books command out. It hides
// fetching the document, owner → Claimant, the reader call and its retry, converting what was read, the Payment method
// hints; Books decides under the Claimant's lock what the document means (LogDocument, design D5).
import type { createBooks, ParkedReason, RefusedReason, Result } from "@/src/books/books";
import { type Actor, DEFAULT_TIME_ZONE, type LogDocument, type LogExpense, type Rejected, type ReviseExtraction, todayIn } from "@/src/books/core";
import { jpegWithin, pageJpeg } from "@/src/images/jpeg";
import type { DocumentId, Paperless, PaperlessDocument } from "@/src/paperless/paperless";
import type { Money } from "@/src/money/money";
import type { RawExtraction } from "@/src/reading/extractor";
import { fold, type InvoiceProposal } from "@/src/reading/fold";
import type { PageText } from "@/src/reading/page-text";
import { READ_RETRY, type reader } from "@/src/reading/read";
import { clip, type createReadings, MAX_ID, MAX_NAME } from "@/src/reading/store";

export type IntakeOutcome =
  /** Books changed something: the document is taken, or, taken already, a newer file of it was found or read (owner P13). */
  | { kind: "logged"; events: Extract<Result, { ok: true }>["events"] }
  /** linked: taken already, its file unchanged (a repeated webhook, or paperless's "updated"); own_upload: a document Dues made (a Claim form). */
  | { kind: "skipped"; reason: "linked" | "own_upload" }
  /**
   * Nothing created, and an admin is shown why: no paperless owner, or one with no email; an owner whose email no
   * Claimant has, or several share (document-intake "Unknown owner"); paperless no longer has it, or paperless stayed down
   * past PAPERLESS_RETRY; its file is over MAX_BYTES (too_big).
   */
  | { kind: "parked"; reason: ParkedReason }
  /** Ask again after afterMs, as this read attempt and paperless outage count (a read attempt counts only when the reader was asked). */
  | { kind: "retry"; afterMs: number; attempt: number; outages: number }
  /** The reader is signed out: nothing is logged; the document waits for the sweep at the next sign-in (jobs.ts sweepSignedOut). */
  | { kind: "deferred"; reason: "signed_out" }
  /**
   * Books refused the command: a bug, or a document Books cannot take; left for an admin (it keeps `inbox`). blocker and
   * billIds: what the duplicate guard matched (blocked_duplicate); for the same file, the Claimant's Bill that holds it.
   */
  | { kind: "rejected"; reason: Rejected["reason"]; field?: string; blocker?: Rejected["blocker"]; billIds?: readonly string[] };

export type IntakeDeps = {
  books: Pick<ReturnType<typeof createBooks>, "execute" | "paymentMethods" | "heldFile" | "documentNotTaken" | "documentSkipped" | "fileHeldBy" | "documentHeldBy" | "setReaderSignedOut">;
  /** Claimants' `claimantsForPaperlessUser`: the Claimants with exactly this email, at most two (none, one, or several). */
  claimantsFor: (email: string) => Promise<string[]>;
  paperless: Paperless;
  /** One per worker process (read.ts): it holds the signed-out state. */
  reader: ReturnType<typeof reader>;
  /** The Readings store: each Reading is kept, and what is logged is the fold over all of a document's Readings. */
  readings: Pick<ReturnType<typeof createReadings>, "add" | "of" | "earlierReading">;
  pageText: PageText;
  now: () => Date;
};

/** A refusal as stored for an admin: its reason, with the field it names or the duplicate guard's blocker (books.ts DOCUMENT_WORDS). */
const refused = ({ reason, field, blocker }: Extract<IntakeOutcome, { kind: "rejected" }>): RefusedReason => (field || blocker ? `${reason}: ${field || blocker}` : reason);

/** How often, and how far apart, a document is fetched again while paperless is unavailable (READ_RETRY's shape): about 10 hours. */
export const PAPERLESS_RETRY = { attempts: 20, afterMs: 30 * 60_000 } as const;
/** paperless's own document type for a Claim form Dues uploaded (FUNCTIONAL §5). */
const CLAIM_FORM = "Claim form";
/** Marketplaces whose payments are online orders (W1.4: Amazon, Robu, Blinkit → online). */
// ponytail: a fixed list until payee memory (3.8b) remembers each payee's type.
const MARKETPLACES = ["amazon", "flipkart", "robu", "blinkit", "zepto", "swiggy instamart", "bigbasket"];
/** The longest side of an image sent to the reader, and how many pages of a PDF it sees (design §3 rendering). */
const MAX_SIDE = 2048;
const READER_PAGES = 4;

export function createIntake({ books, claimantsFor, paperless, reader: billReader, readings, pageText, now }: IntakeDeps) {
  return {
    /**
     * Takes one paperless document, safe to call any number of times for it. `attempt` counts this document's reads
     * from 1 (never pg-boss's retry count); `outages`, the times paperless was unavailable for it. Every outcome but
     * logged, skipped and retry is noted for an admin. Throws only on a bug or paperless refusing the service account:
     * the job's own retry and dead letter note it, and it is not counted as a read.
     */
    async handleDocument(paperlessId: DocumentId, attempt = 1, outages = 0): Promise<IntakeOutcome> {
      const outcome = await take(paperlessId, attempt, outages);
      if (outcome.kind === "skipped") await books.documentSkipped(paperlessId); // e.g. a Claim form that once waited on the reader
      if (outcome.kind === "deferred") await books.setReaderSignedOut(true);
      // The same file twice: the admin's note names the Bill that holds it, and its Claimant is told (a Notice).
      if (outcome.kind === "rejected" && outcome.blocker === "file" && outcome.billIds?.[0]) await books.documentHeldBy(paperlessId, outcome.billIds[0]);
      else if (outcome.kind === "parked" || outcome.kind === "rejected" || outcome.kind === "deferred") await books.documentNotTaken(paperlessId, outcome.kind === "rejected" ? refused(outcome) : outcome.reason);
      return outcome;
    },
  };

  async function take(paperlessId: DocumentId, attempt: number, outages: number): Promise<IntakeOutcome> {
    const signedOut: IntakeOutcome = { kind: "deferred", reason: "signed_out" };
    const down = (): IntakeOutcome =>
      outages + 1 >= PAPERLESS_RETRY.attempts ? { kind: "parked", reason: "paperless_unavailable" } : { kind: "retry", afterMs: PAPERLESS_RETRY.afterMs, attempt, outages: outages + 1 };
    const held = await books.heldFile(paperlessId);
    if (held) return again(paperlessId, held, attempt, outages, down, signedOut);
    const got = await paperless.getDocument(paperlessId);
    if (got.status === "not_found") return { kind: "parked", reason: "not_found" };
    if (got.status === "unavailable") return down();
    if (got.status !== "ok") throw new Error(`intake: paperless ${got.status} for document ${paperlessId}`);
    const doc = got.value;
    if (doc.type === CLAIM_FORM) return { kind: "skipped", reason: "own_upload" };
    if (doc.owner === null) return { kind: "parked", reason: "no_owner" };
    if (!doc.ownerEmail) return { kind: "parked", reason: "owner_no_email" };
    const [claimantId, another] = await claimantsFor(doc.ownerEmail);
    if (!claimantId) return { kind: "parked", reason: "unknown_owner" };
    if (another) return { kind: "parked", reason: "owner_email_shared" };
    const actor: Actor = { claimantId, roles: ["claimant"], via: "intake" };
    // A file already on one of the Claimant's Bills is never downloaded or read again (a read is paid); Books checks it
    // again under the lock (LogDocument).
    const heldBy = await books.fileHeldBy(claimantId, doc.checksum);
    if (heldBy) return { kind: "rejected", reason: "blocked_duplicate", blocker: "file", billIds: [heldBy] };
    // Only a document that would be read waits on a signed-out reader; a Claim form, an unowned or a held file never does.
    // A file read before for someone else waits too (#79: kept, so nothing is taken while the reader is out).
    if (billReader.signedOut) return signedOut;
    // The same file this reader already read for another document (someone else's copy): its Reading is reused, not paid
    // for again.
    const earlier = await readings.earlierReading(doc.checksum, billReader.source);

    const file = await paperless.download(paperlessId, "original");
    if (file.status === "unavailable") return down();
    // Over MAX_BYTES: no retry makes it smaller, so it is parked for an admin, never retried or dead-lettered.
    if (file.status === "too_big") return { kind: "parked", reason: "too_big" };
    if (file.status !== "ok") throw new Error(`intake: paperless ${file.status} downloading document ${paperlessId}`);
    const pages = await pageText.read({ bytes: file.value, mime: doc.mime, checksum: doc.checksum });
    const textLayer = Array.isArray(pages) && pages.some((p) => p.words.length > 0);
    // The file is still downloaded when reused: the fold locates the values on its pages (page text is cached by checksum).
    const outcome = earlier ? ({ kind: "reading", extraction: earlier } as const) : await billReader.read({ images: await imagesOf(file.value, doc.mime, textLayer), pages }, attempt);
    if (outcome.kind === "retry") return { kind: "retry", afterMs: outcome.afterMs, attempt: attempt + 1, outages };
    if (outcome.kind === "couldnt_read" && outcome.reason === "signed_out") return signedOut; // nothing logged: swept once signed in

    const at = now();
    const today = todayIn(DEFAULT_TIME_ZONE, at); // ponytail: the project's zone; Books judges the date again in the Claimant's
    if (outcome.kind === "reading") {
      await books.setReaderSignedOut(false); // a read succeeded: the reader is signed in
      // ponytail: a reused Reading is stored as the reader's Reading of this document, with no link to the one it was
      // copied from; add a link if a wrong Reading ever needs tracing to its copies. The reuse key ignores the page-text
      // source (fine with one page-text config).
      await readings.add({ paperlessId, checksum: doc.checksum, source: billReader.source, claimantId, extraction: outcome.extraction });
    }
    // ponytail: the first invoice of a file only
    const read = outcome.kind === "reading" ? valuesOf(fold({ readings: await readings.of(paperlessId, claimantId), pages: Array.isArray(pages) ? pages : [], validators: [], today })[0]) : undefined;
    const command = await commandFor(doc, read, today, at, actor);
    return outcomeOf(await books.execute(actor, outcome.kind === "couldnt_read" ? { ...command, couldntRead: outcome.reason } : command));
  }

  /**
   * A document Dues has taken, called again (owner P4: paperless's "Document Updated" fires for Dues' own write-back too).
   * Only a Bill's document with a checksum is looked at, by one getDocument: its newest file the one Dues holds, or one
   * already raised or set aside, changes nothing; another is a newer file (FindNewerFile, owner P13). A newer file its
   * Claimant chose is read here instead (reread). Nothing is downloaded or read otherwise, so no call leads to another.
   */
  async function again(paperlessId: DocumentId, held: NonNullable<Awaited<ReturnType<IntakeDeps["books"]["heldFile"]>>>, attempt: number, outages: number, down: () => IntakeOutcome, signedOut: IntakeOutcome): Promise<IntakeOutcome> {
    const linked: IntakeOutcome = { kind: "skipped", reason: "linked" };
    if (!held.billId || !held.checksum) return linked; // a Payment proof, or taken before checksums were kept
    const actor: Actor = { claimantId: held.claimantId, roles: ["claimant"], via: "intake" };
    const got = await paperless.getDocument(paperlessId);
    if (got.status === "not_found") return linked;
    if (got.status === "unavailable") return down();
    if (got.status !== "ok") throw new Error(`intake: paperless ${got.status} for document ${paperlessId}`);
    if (held.reread) return reread(paperlessId, { ...held, billId: held.billId, checksum: held.checksum }, got.value, actor, attempt, outages, down, signedOut);
    const { checksum, version } = got.value.newest;
    if ([held.checksum, held.newer?.checksum, held.keptFirst].includes(checksum.toLowerCase())) return linked;
    return outcomeOf(await books.execute(actor, { type: "FindNewerFile", paperlessId, checksum, version }));
  }

  /**
   * The newer file its Claimant chose (UseNewerFile), read as a new bill's: the file Dues now holds, by its version, and
   * only its own Readings folded (a Reading of the same file for any document is reused). Its values go on the Bill, every
   * field unconfirmed; one the reader leaves blank keeps the first file's value, for review. The read ends either way.
   */
  async function reread(paperlessId: DocumentId, held: { claimantId: string; billId: string; checksum: string; version: number | null }, doc: PaperlessDocument, actor: Actor, attempt: number, outages: number, down: () => IntakeOutcome, signedOut: IntakeOutcome): Promise<IntakeOutcome> {
    const done = (values: Omit<ReviseExtraction, "type" | "billId" | "reread"> = {}) => books.execute(actor, { type: "ReviseExtraction", billId: held.billId, reread: true, ...values });
    if (billReader.signedOut) return signedOut;
    const file = await paperless.download(paperlessId, "original", held.version ?? undefined);
    if (file.status === "unavailable") return down();
    if (file.status === "too_big" || file.status === "not_found") return outcomeOf(await done()); // values kept, for review
    if (file.status !== "ok") throw new Error(`intake: paperless ${file.status} downloading document ${paperlessId}`);
    const pages = await pageText.read({ bytes: file.value, mime: doc.mime, checksum: held.checksum });
    const textLayer = Array.isArray(pages) && pages.some((p) => p.words.length > 0);
    const earlier = await readings.earlierReading(held.checksum, billReader.source);
    const outcome = earlier ? ({ kind: "reading", extraction: earlier } as const) : await billReader.read({ images: await imagesOf(file.value, doc.mime, textLayer), pages }, attempt);
    if (outcome.kind === "retry") return { kind: "retry", afterMs: outcome.afterMs, attempt: attempt + 1, outages };
    if (outcome.kind === "couldnt_read") return outcome.reason === "signed_out" ? signedOut : outcomeOf(await done());
    await books.setReaderSignedOut(false);
    await readings.add({ paperlessId, checksum: held.checksum, source: billReader.source, claimantId: held.claimantId, extraction: outcome.extraction });
    const today = todayIn(DEFAULT_TIME_ZONE, now());
    const read = valuesOf(fold({ readings: await readings.of(paperlessId, held.claimantId, held.checksum), pages: Array.isArray(pages) ? pages : [], validators: [], today })[0]);
    const values = {
      ...(read?.total && { total: read.total }),
      ...(read?.date && read.date <= today && { date: read.date }),
      ...(read?.billNo && { billNo: read.billNo }),
      ...(read?.vendor && { vendor: read.vendor }),
      ...(read?.gstin && { gstin: read.gstin }),
    };
    const revised = await done(values);
    // Values Books will not take (the guard, a check): the read still ends, the first file's values left for review.
    return outcomeOf(revised.ok ? revised : await done());
  }

  function outcomeOf(result: Result): IntakeOutcome {
    if (result.ok) return { kind: "logged", events: result.events };
    return { kind: "rejected", reason: result.reason, ...(result.field && { field: result.field }), ...(result.blocker && { blocker: result.blocker }), ...(result.billIds && { billIds: result.billIds }) };
  }

  /**
   * What was read, as Books' LogDocument. The document's kind decides the path, never whether a total was read: a bill
   * (an invoice, receipt or handwritten bill; an "other" paperless does not call Payment proof) goes to matching, its
   * blanks left for review; a payment confirmation is a payment (W1). A document the reader could not read at all is
   * what paperless's own type says: an Invoice or Informal bill is a bill, anything else a payment.
   */
  async function commandFor(doc: PaperlessDocument, invoice: Values | undefined, today: string, at: Date, actor: Actor): Promise<LogDocument> {
    const amount = invoice?.total ?? null;
    const read = invoice?.date ?? null;
    const date = read && read <= today ? read : doc.created; // a misread future date is no date; Books refuses a future fallback
    const name = invoice?.vendor ?? null;
    const field = doc.fields["Expense ID"];
    const expenseId = typeof field === "string" && field.trim() ? field.trim() : null;
    const base = { type: "LogDocument" as const, paperlessId: doc.id, checksum: doc.checksum };
    const isBill = invoice
      ? invoice.kind !== "payment_confirmation" && (invoice.kind !== "other" || doc.type !== "Payment proof")
      : doc.type === "Invoice" || doc.type === "Informal bill";
    if (isBill) {
      return {
        ...base,
        read: {
          type: "bill",
          total: amount && amount.paise > 0 ? amount : null,
          billDate: date,
          vendor: name,
          platform: null, // ponytail: the reader names the seller only; a marketplace is matched by its own name
          orderRef: orderRefIn(doc.text),
          expenseId,
        },
        billKind: (invoice ? invoice.kind === "handwritten_bill" : doc.type === "Informal bill") ? "informal" : "invoice",
        billNo: invoice?.billNo ?? null,
        gstin: invoice?.gstin ?? null,
      };
    }
    return {
      ...base,
      read: {
        type: "payment",
        amount: amount && amount.paise > 0 ? amount : null,
        paidOn: date,
        payee: name,
        payeeStandsFor: [],
        upiRef: invoice?.billNo ?? null, // on a payment confirmation the reader's bill number is its reference
        // ponytail: when Dues took it, not when paperless did; a read retried for hours drifts out of the 10 minutes.
        receivedAt: at.toISOString(),
        expenseId,
      },
      kind: kindOf(name),
      paymentMethodId: await methodOf(actor, doc.text),
    };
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

/** One invoice's values as the Readings fold them (null: none, or Readings that differ), clipped to what Dues keeps. */
type Values = { kind: InvoiceProposal["kind"]; total: Money | null; date: string | null; billNo: string | null; vendor: string | null; gstin: string | null };
const valuesOf = (p: InvoiceProposal | undefined): Values | undefined =>
  p && {
    kind: p.kind,
    total: p.fields.grand_total.value && p.fields.grand_total.value.paise > 0 ? p.fields.grand_total.value : null,
    date: p.fields.bill_date.value,
    billNo: clip(p.fields.bill_number.value, MAX_ID),
    vendor: clip(p.fields.vendor_name.value, MAX_NAME),
    gstin: clip(p.fields.vendor_gstin.value, MAX_ID),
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
      const page = await pageJpeg(bytes, n, textLayer ? 100 : 200);
      if (!page) break; // past the last page, or no pdftoppm
      pages.push(page);
    }
    return pages;
  }
  if (!mime.startsWith("image/")) return [];
  const jpeg = await jpegWithin(bytes, MAX_SIDE, true);
  if (jpeg) return [jpeg];
  return mime === "image/jpeg" ? [bytes] : []; // not an image Bun can decode: the reader gets what it can use
}

