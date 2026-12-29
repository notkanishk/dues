import { isNull, type SQLWrapper, sql } from "drizzle-orm";
import { type AutoAttach, type DifferentFor, type NewerFile, BILL_FIELDS, CLOSE_REASONS, DEFAULT_TIME_ZONE, PAID_MORE_REASON_MAX, PICK_NOTICES } from "../books/core";
import type { TemplateCopy } from "../books/funds";
import { type AnyPgColumn, bigint, customType, boolean, char, check, date, foreignKey, index, integer, jsonb, pgSequence, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

// Keys and References (ADR 0005). The key is a UUIDv7 from Postgres's own uuidv7(), so every
// writer (app, psql, imports) gets the same time-ordered key without app code.
// The Reference is a type letter plus one global sequence per type, unpadded. Only the database
// issues it: a BEFORE INSERT trigger (in the migration) takes the next value and refuses a supplied
// one, a CHECK keeps the format, and a BEFORE UPDATE trigger refuses any change once issued.
// The column has no default; the app sends DEFAULT (null) and the trigger fills it.
const key = () => uuid("id").primaryKey().default(sql`uuidv7()`);
const reference = () =>
  text("reference")
    .notNull()
    .unique()
    .$defaultFn(() => sql`default`);
const referenceFormat = (letter: string) => sql.raw(`reference ~ '^${letter}-[1-9][0-9]*$'`);
// The close reasons as an SQL list, so each column that stores one is checked against core's one list.
const closeReasons = sql.raw(CLOSE_REASONS.map((r) => `'${r}'`).join(", "));

// Money is integer paise plus a currency code (platform-foundations). bigint in the database;
// read as a JS number, exact up to 2^53 paise. Nullable on Expenses and Bills: a payment whose
// amount can't be read is still recorded, amount blank (document-intake, reminders).
const amountPaise = () => bigint("amount_paise", { mode: "number" });
const currency = () => char("currency", { length: 3 }).notNull().default("INR");
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const expenseReferenceSeq = pgSequence("expense_reference_seq");

// Facts only; status, Open amount and "why it's open" are derived on read (design D3).
export const expenses = pgTable(
  "expenses",
  {
    id: key(),
    reference: reference(),
    // Every Payment names a real person; one with Payments is never deleted (task 2.7, migration 0060).
    claimantId: uuid("claimant_id")
      .notNull()
      .references((): AnyPgColumn => claimants.id, { onDelete: "restrict" }),
    paidOn: date("paid_on"),
    amountPaise: amountPaise(),
    currency: currency(),
    kind: text("kind"),
    payee: text("payee"),
    vendor: text("vendor"),
    payback: boolean("payback").notNull().default(false),
    orderRef: text("order_ref"),
    whatFor: text("what_for"),
    // Every Expense is claimed from a Fund (expense-tracking "Expense ownership and fields"). No default: every write
    // names one (Books' default is the prompt's preselection); migration 0009 back-filled older Expenses with Makerspace.
    fundId: uuid("fund_id")
      .notNull()
      .references((): AnyPgColumn => funds.id),
    // Optional; a Purpose of the same Fund and the same Claimant (expenses_purpose_fk).
    purposeId: uuid("purpose_id"),
    // Optional ("not recorded"); one of the same Claimant's own Payment methods (expenses_payment_method_fk).
    paymentMethodId: uuid("payment_method_id"),
    upiRef: text("upi_ref"),
    source: text("source"),
    notes: text("notes"),
    draft: boolean("draft").notNull().default(false),
    closedReason: text("closed_reason"),
    // Closed as "paid back by" this Payback Expense once the colleague confirmed the link (owner PB1); null again once the
    // link is undone. Another Claimant's Expense.
    paidBackBy: uuid("paid_back_by").references((): AnyPgColumn => expenses.id),
    // Closed as a duplicate of this kept Expense by "Same thing" (KeepWhich, owner W3); null again once that is undone. Its
    // notes are read on the kept Expense, never copied.
    duplicateOf: uuid("duplicate_of").references((): AnyPgColumn => expenses.id),
    // What that close found, so Undo can tell what changed since: the kept Expense's Payment (null: it had none) and how many
    // of this Expense's Bills it moved there.
    duplicateKeptPaise: bigint("duplicate_kept_paise", { mode: "number" }),
    duplicateMoved: integer("duplicate_moved"),
    // "Same payment as E-x?" (document-intake): logged from a confirmation with no readable reference within 10 minutes of
    // this one's. Only offered: nothing merges until the Claimant says so.
    samePaymentAs: uuid("same_payment_as").references((): AnyPgColumn => expenses.id),
    // One Payment for several invoices (bill-matching): the invoice-only Expenses this payment equals, as Intake found them.
    // Only offered: AnswerMerge merges them into this one, or declines and clears it for good.
    mergeWith: uuid("merge_with").array(),
    // Deleted (DeleteExpense, owner H6): gone from every read and command until UndoDeleteExpense; the row and the audit stay.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Deleted by the Move of this Bill (owner N8): Intake made it from that bill, and its Undo moves the bill back. No foreign
    // key: a Bill withdrawn since leaves it pointing at nothing, and the Undo says the bill is gone.
    removedByMoveOf: uuid("removed_by_move_of"),
    // Who placed the order (identity-access "People for Orderers and Payback payees"): a Person; null: the Claimant ("Me").
    // A Payback's is its payee. The one place the Orderer is set and read.
    ordererId: uuid("orderer_id").references((): AnyPgColumn => persons.id),
    // The reader called the payee a person, not a shop (3.8a): such a payee's kind is asked once (payee_kinds).
    payeeIsPerson: boolean("payee_is_person").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    check("expenses_reference_format", referenceFormat("E")),
    check("expenses_kind", sql`${t.kind} in ('online', 'shop', 'service')`),
    check("expenses_source", sql`${t.source} in ('manual', 'document', 'amazon', 'back-fill')`),
    check("expenses_closed_reason", sql`${t.closedReason} in (${closeReasons})`),
    // Not "closed_reason = 'duplicate'" alone: with no reason that is NULL, which a check lets through (0031).
    check("expenses_duplicate_of", sql`${t.duplicateOf} is null or ${t.closedReason} is not distinct from 'duplicate'`),
    foreignKey({
      name: "expenses_purpose_fk",
      columns: [t.purposeId, t.fundId, t.claimantId],
      foreignColumns: [purposes.id, purposes.fundId, purposes.claimantId],
    }),
    foreignKey({
      name: "expenses_payment_method_fk",
      columns: [t.paymentMethodId, t.claimantId],
      foreignColumns: [paymentMethods.id, paymentMethods.claimantId],
    }),
  ],
);

// Payment parts (owner P1, 28 Dec 2026; ADR 0011): each go a Payment was paid in after its first. The first part is the
// Expense's own paid_on and payment method, its amount derived (amount_paise − Σ these), stored nowhere. No reference:
// parts are named by day and amount. from_expense_id: the payment it was (AddPart from a payment), deleted as its part.
export const paymentParts = pgTable(
  "payment_parts",
  {
    id: key(),
    expenseId: uuid("expense_id")
      .notNull()
      .references((): AnyPgColumn => expenses.id),
    claimantId: uuid("claimant_id").notNull(),
    amountPaise: bigint("amount_paise", { mode: "number" }).notNull(),
    currency: currency(),
    paidOn: date("paid_on").notNull(),
    paymentMethodId: uuid("payment_method_id"),
    fromExpenseId: uuid("from_expense_id").references((): AnyPgColumn => expenses.id),
    createdAt: createdAt(),
  },
  (t) => [
    check("payment_parts_amount", sql`${t.amountPaise} > 0`),
    index("payment_parts_expense_id_idx").on(t.expenseId),
    foreignKey({ name: "payment_parts_payment_method_fk", columns: [t.paymentMethodId, t.claimantId], foreignColumns: [paymentMethods.id, paymentMethods.claimantId] }),
  ],
);

/** Not deleted (DeleteExpense): the one filter on Expenses for it. Only the lock's owner read and UndoDeleteExpense go without. */
export const live = isNull(expenses.deletedAt);

// Every paperless document Intake has taken (document-intake, design D4): one row per document, so a repeated webhook
// is a no-op. A Payment proof names the Expense it proves (expense_id, with its reference); a bill names its Bill
// (bill_id), which carries the document itself (bills.paperless_id). couldnt_read: the reader's reason when it read
// nothing (a signed-out reader writes no row: the document waits until it is signed in). auto_attach: what an automatic
// attach did, so UndoAttach restores it exactly, and whether its Notice still stands (tasks 3.6a/3.6b). moved_from: a
// Payment proof moved here by "Same payment" from the Expense it closed, which its Undo moves back.
export const documents = pgTable(
  "documents",
  {
    paperlessId: integer("paperless_id").primaryKey(),
    claimantId: uuid("claimant_id").notNull(),
    expenseId: uuid("expense_id").references((): AnyPgColumn => expenses.id),
    billId: uuid("bill_id").references((): AnyPgColumn => bills.id),
    upiRef: text("upi_ref"),
    couldntRead: text("couldnt_read"),
    autoAttach: jsonb("auto_attach").$type<AutoAttach>(),
    movedFrom: uuid("moved_from").references((): AnyPgColumn => expenses.id),
    // paperless's SHA-256 of the original file (ADR 0002), lower case, as Intake read it; null for documents taken before
    // 0036. The duplicate guard's "same file" rule reads it.
    checksum: text("checksum"),
    // A newer file for a Bill's document (owner P13, N11; 22 Dec 2026). version: paperless's version id of the file Dues
    // holds (null, and only null: the document's first file, its root, as for every document taken before 0047). newer: the
    // newest file in paperless when it is not that one (NewerFile), until the Claimant chooses; setAside: a newer file
    // not used (kept first, or refused when read), so it is never raised again; reread: the newer file was chosen and
    // Intake reads it next, the Bill holding the first file until that read is taken.
    version: integer("version"),
    newer: jsonb("newer").$type<NewerFile>(),
    setAside: text("set_aside"),
    reread: boolean("reread").notNull().default(false),
    // A Payment proof's Payment part (owner P1, 28 Dec 2026): null, the first part (the go the payment was recorded with).
    partId: uuid("part_id").references((): AnyPgColumn => paymentParts.id),
    // An order confirmation held as a Payment proof (invoice-first, #126 fix round 1): no payment proof itself (paysFor).
    orderConfirmation: boolean("order_confirmation").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    check("documents_names_one", sql`num_nonnulls(${t.expenseId}, ${t.billId}) = 1`),
    index("documents_expense_id_idx").on(t.expenseId),
    index("documents_bill_id_idx").on(t.billId), // a Bill's auto-attach record, read by the commands and Notices that need it
    index("documents_created_at_idx").on(t.createdAt),
    index("documents_checksum_idx").on(t.checksum),
  ],
);

// paperless documents Intake could not take (document-intake "Unknown owner"; design §5 Parked): one row per document,
// its latest reason, shown to an admin in plain words (books.ts documentNote, never the code) until the document is taken (documents).
// bill_id: for the same file twice (document-intake), the Claimant's Bill that holds the file; notice: whether its Notice
// to that Bill's Claimant still stands (acknowledged once, never raised again for the same Bill).
export const documentProblems = pgTable("document_problems", {
  paperlessId: integer("paperless_id").primaryKey(),
  reason: text("reason").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  billId: uuid("bill_id").references((): AnyPgColumn => bills.id),
  notice: boolean("notice").notNull().default(false),
  // "It's a different bill: add it" (owner P5a, 22 Dec 2026): the admin who said a document refused as already claimed is
  // a different bill; its next intake takes it despite that match (never the same file). Null: no one has.
  differentBy: uuid("different_by"),
  // The match a refusal as already claimed was noted for (its number and amount, and its owner's own Ledger lines): the
  // say-so lifts those lines only, and only while the document read again still matches exactly that. Null: none noted.
  differentFor: jsonb("different_for").$type<DifferentFor>(),
  // The Claimant Intake took it to be, once known (owner P5a: an admin never says so of their own document). Null: unknown.
  claimantId: uuid("claimant_id"),
});

// The bill reader's sign-in (owner H3, 14 Dec 2026): a row while it is signed out, set when a read is refused for it and
// removed when the worker starts (dues-claude-login recreates it) or a read succeeds. An admin sees one item while it stands.
export const readerSignedOut = pgTable("reader_signed_out", {
  one: boolean("one").primaryKey().default(true), // one row at most
  since: timestamp("since", { withTimezone: true }).notNull(),
}, (t) => [check("reader_signed_out_one_row", sql`${t.one}`)]);

// Readings (design §3 "Readings", task 3.2b): one reader's account of a document, append-only. `extraction` is the
// RawExtraction (contract 2) as read: values and labels as printed, never page text or the prompt. A repeat by the same
// reader (name, model, version) is the same Reading. `by`: always provider (Intake pulled it); claude_code, a Claimant's
// own pushed Reading, is no longer accepted (owner Q15, 14 Dec 2026) but the check keeps it; `claimant_id`: whose document it is.
export const readings = pgTable(
  "readings",
  {
    id: key(),
    paperlessId: integer("paperless_id").notNull(),
    checksum: text("checksum").notNull(),
    extractor: text("extractor").notNull(),
    model: text("model").notNull(),
    version: text("version").notNull(),
    family: text("family").notNull(), // ponytail: unused since one reader reads (owner, 14 Dec 2026); written "". Drop it in a migration when one is due.
    by: text("by").notNull(),
    claimantId: uuid("claimant_id").notNull(),
    extraction: jsonb("extraction").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    check("readings_by", sql`${t.by} in ('provider', 'claude_code')`),
    // Per file too: a newer file of the same document is read again by the same reader (owner P13).
    unique("readings_one_per_reader").on(t.paperlessId, t.checksum, t.extractor, t.model, t.version),
  ],
);

export const billReferenceSeq = pgSequence("bill_reference_seq");

// Status (expected, ready, claimed, reimbursed, cancelled) is derived from these facts (design D3).
/** Postgres's SQLSTATE for an exclusion constraint refusing a row, as bills_on_claim_number does (migration 0046 last defined it). */
export const EXCLUSION_VIOLATION = "23P01";

export const bills = pgTable(
  "bills",
  {
    id: key(),
    reference: reference(),
    expenseId: uuid("expense_id").notNull().references(() => expenses.id),
    // Null until a document says what the Bill is: an online Order's expected Bill and a shop or
    // service Bill wait for their document (W2, W3); the spec names no kind for them.
    kind: text("kind"),
    billNo: text("bill_no"), // as the vendor printed it; never the Reference
    billDate: date("bill_date"),
    amountPaise: amountPaise(),
    currency: currency(),
    description: text("description"),
    fulfilledOn: date("fulfilled_on"),
    paperlessId: integer("paperless_id"),
    // "differs from the document": edited after its document was attached, until the Claimant confirms it (expense-tracking).
    differsFromDocument: boolean("differs_from_document").notNull().default(false),
    // The seller and GSTIN as read or confirmed (Bill review's vendor and GSTIN fields); null: none.
    vendor: text("vendor"),
    gstin: text("gstin"),
    // The review fields the Claimant confirmed (BILL_FIELDS): a Reading never changes these (document-intake "Late Reading
    // never overwrites"). All of them: the Bill is confirmed; otherwise its amount is estimated.
    confirmedFields: text("confirmed_fields").array().notNull().default(sql`'{}'`),
    remarks: text("remarks"),
    // Why the Claimant paid more than the bill (S4): its Expense's only live Bill is then claimed at the Payment (paidMoreOf).
    paidMoreReason: text("paid_more_reason"),
    // The Payment the reason was given for (S4): the reason counts only while the Payment still equals it; cleared with it.
    paidMoreForPaise: bigint("paid_more_for_paise", { mode: "number" }),
    // Sent at its Payment (S4, PaidMoreSent): how much over its own amount, fixed while its Claim stands; cleared by a recall.
    sentPaidMorePaise: bigint("sent_paid_more_paise", { mode: "number" }),
    // Sent less the part a line Claimed without a bill claims (CoverSent, owner N17), while its Claim stands; null: not.
    sentCoverPaise: bigint("sent_cover_paise", { mode: "number" }),
    // An Expense's own line Claimed without a bill moved off it: that Expense, whose Payment it is (owner P6). Null: at home,
    // or no such line.
    homeExpenseId: uuid("home_expense_id").references(() => expenses.id),
    // The amount the person gave an entry's own line Claimed without a bill (CorrectBill): a ceiling the line's derivation
    // never exceeds, whatever moves later (fix round 4). Null: none.
    personAmountPaise: bigint("person_amount_paise", { mode: "number" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    // Why it was cancelled: returned is for good (expense-tracking, Return before submission); cancelled may be undone (2.13d);
    // used_up, an invoice or a moved Bill covered it, so money given back reopens it.
    cancelReason: text("cancel_reason"),
    // "No more invoices" (W2.9): how an Order's expected Bill was closed out; set while closed out, cleared by undo.
    closedAs: text("closed_as"),
    // A leftover's No bill (Claim without a bill) names the expected Bill it came from, so undo finds it; itself when it was
    // claimed with no Bill expected (CloseOrder by its Order).
    fromBillId: uuid("from_bill_id").references((): AnyPgColumn => bills.id),
    // A shortfall's No bill (Claim the difference, owner decision A3b) names the Refund received short; one per Refund.
    fromRefundId: uuid("from_refund_id").references((): AnyPgColumn => refunds.id),
    // The Claim it is on (claims "Bill lifecycle": added, it records that Claim). One column, so one Claim at a time.
    claimId: uuid("claim_id").references((): AnyPgColumn => claims.id),
    // The admin who said its document is a different bill from the one already claimed that it matches (owner P5a): the
    // duplicate guard no longer stops it on that claimed bill. differentNotice: its Claimant's Notice of it still stands.
    // differentFor: the number and amount it was said for; a Bill whose number or amount differs from them is checked
    // against the Ledger again (a correction never carries the say-so to another match).
    differentBy: uuid("different_by"),
    differentFor: jsonb("different_for").$type<DifferentFor>(),
    differentNotice: boolean("different_notice").notNull().default(false),
    // Don't claim it, left on its submitted or reimbursed Claim by a close: that close's reason, so no later close asks again
    // (a recall that cancels it writes off what it covered with it). Null: not left.
    leftOnClaim: text("left_on_claim"),
    // An open Check (bill-matching "Anything else raises a Check"): the other Expenses it could also be, in Matching's
    // order. Null: none open. Kept off every Claim until confirmed or moved to one of them.
    couldAlsoBe: uuid("could_also_be").array(),
    // The colleague's copy of a shared Bill, merged by a confirmed Payback link into this Payback Bill (owner PB2): it stays
    // on their closed Expense, out of every guard and Claim, until the link is undone. Null: not merged.
    paidBackInto: uuid("paid_back_into").references((): AnyPgColumn => bills.id),
    // The paying Claimant offered to link this Payback Bill to the colleague holding it too (owner PB1); cleared by their
    // answer. Nothing of the colleague's changes until they say yes.
    paybackOffered: boolean("payback_offered").notNull().default(false),
    // "Same thing" (KeepWhich, owner W3): the Expense closed as a duplicate this Bill moved from, so Undo moves it back.
    // Null again once it moves on (MoveBill, a close's Move it): Undo then counts one fewer than it moved, and refuses.
    movedFrom: uuid("moved_from").references((): AnyPgColumn => expenses.id),
    // "Same thing": this Bill's document is the kept Expense's Bill's, so it is merged into that Bill and stays on its closed
    // Expense, out of every guard, until Undo. Null: not merged.
    mergedInto: uuid("merged_into").references((): AnyPgColumn => bills.id),
    // The Expense a Move (MoveAttach) took this Bill's document off: the duplicate guard warns it against that Expense's
    // leftover No bill (Claim without a bill), one purchase perhaps claimed twice. Null: not moved there by a Move.
    movedOff: uuid("moved_off").references((): AnyPgColumn => expenses.id),
    // "I paid only part of this bill" (owner N18): the part its Claimant paid and claims; null: all of it. Every holder's
    // share together is never more than the bill (the duplicate guard), and bills_on_claim_number leaves out a share below
    // the bill (migration 0046).
    sharePaise: bigint("share_paise", { mode: "number" }),
    // An admin picked another holder's copy to claim this bill (owner N19): that copy. Out of every guard, as no longer held,
    // and never claimed while that copy is live (PickEnded clears it; its row gone, the database does). Null: not passed over.
    pickedInstead: uuid("picked_instead").references((): AnyPgColumn => bills.id, { onDelete: "set null" }),
    // A pick's Notice to this Bill's Claimant, until they acknowledge it (books.notices): passed_over, another copy was
    // picked (passed_over_off_draft: and this one was taken off its Draft Claim); picked, this one was; pick_ended, the
    // copy picked instead is gone. Null: none.
    pickNotice: text("pick_notice", { enum: PICK_NOTICES }),
    // The name its Claimant gave its file on the claim page (NameBillFile), exactly as typed; the build makes it safe
    // (fileNames). Null: the usual name from the Fund's pattern. Kept with the Bill when it leaves or moves its Claim.
    fileName: text("file_name"),
    createdAt: createdAt(),
  },
  (t) => [
    check("bills_reference_format", referenceFormat("B")),
    check("bills_kind", sql`${t.kind} in ('invoice', 'informal', 'payment_proof', 'no_bill')`),
    check("bills_cancel_reason", sql`${t.cancelReason} in ('cancelled', 'returned', 'used_up')`),
    check("bills_closed_as", sql`${t.closedAs} in ('refund_coming', 'claim_without_bill', 'not_claiming')`),
    check("bills_left_on_claim", sql`${t.leftOnClaim} in (${closeReasons})`),
    check("bills_paid_more_reason", sql`char_length(${t.paidMoreReason}) between 1 and ${sql.raw(String(PAID_MORE_REASON_MAX))}`),
    check("bills_paid_more_for", sql`${t.paidMoreForPaise} is null or (${t.paidMoreForPaise} > 0 and ${t.paidMoreReason} is not null)`),
    check("bills_sent_paid_more", sql`${t.sentPaidMorePaise} is null or (${t.sentPaidMorePaise} > 0 and ${t.paidMoreReason} is not null)`),
    check("bills_sent_cover", sql`${t.sentCoverPaise} is null or ${t.sentCoverPaise} > 0`),
    check("bills_person_amount", sql`${t.personAmountPaise} is null or ${t.personAmountPaise} > 0`),
    check("bills_confirmed_fields", sql`${t.confirmedFields} <@ array[${sql.raw(BILL_FIELDS.map((f) => `'${f}'`).join(", "))}]::text[]`),
    check("bills_share", sql`${t.sharePaise} is null or ${t.sharePaise} > 0`),
    check("bills_pick_notice", sql`${t.pickNotice} in (${sql.raw(PICK_NOTICES.map((n) => `'${n}'`).join(", "))})`),
    check("bills_file_name", sql`${t.fileName} is null or (btrim(${t.fileName}) <> '' and char_length(${t.fileName}) <= 500)`),
    check("bills_could_also_be", sql`cardinality(${t.couldAlsoBe}) > 0`), // a Check names at least one; none open is null
    unique("bills_id_expense_id_unique").on(t.id, t.expenseId), // target of write_offs' (bill_id, expense_id) key
    unique("bills_from_refund_id_unique").on(t.fromRefundId),
    index("bills_claim_id_idx").on(t.claimId), // a Claim's lines (claim, DiscardClaim)
    index("bills_picked_instead_idx").on(t.pickedInstead).where(sql`${t.pickedInstead} is not null`), // a pick's passed-over copies (PickEnded)
    // Design D5: the duplicate guard's block, backed by the database, so two Claimants putting one Bill on a Claim at once
    // fail closed, is the exclusion constraint bills_on_claim_number (migration 0046 last defined it), which drizzle cannot express: the
    // same number as normaliseBillNo reads it, 4+ characters, the same amount, and sellers (billSeller) that may be one; a
    // looser backstop than the guard (maySameSeller), which also finds one seller by name when a GSTIN is on one side only.
    // A vendor of company-form words only (SUFFIXES) is an unknown seller in both.
  ],
);

export const refundReferenceSeq = pgSequence("refund_reference_seq");

// expected until refunded_on is set, then received.
export const refunds = pgTable(
  "refunds",
  {
    id: key(),
    reference: reference(),
    expenseId: uuid("expense_id").notNull().references(() => expenses.id),
    billId: uuid("bill_id").references(() => bills.id), // the Bill it came from; null for one no command made
    amountPaise: amountPaise().notNull(),
    currency: currency(),
    reason: text("reason").notNull(),
    refundedOn: date("refunded_on"),
    // What actually came back (owner decision A3); set with refunded_on, and amount_paise stays what was expected.
    receivedPaise: bigint("received_paise", { mode: "number" }),
    // How a partial Refund's Bill is claimed (owner decision O4): net of it, or in full with the money back handled outside Dues.
    claimAs: text("claim_as"),
    // Recorded while its Bill was on a submitted Claim, so claimed in full only until that Claim is recalled (then net).
    whileSent: boolean("while_sent").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    check("refunds_reference_format", referenceFormat("R")),
    check("refunds_received", sql`(${t.refundedOn} is null) = (${t.receivedPaise} is null) and ${t.receivedPaise} > 0`),
    check("refunds_claim_as", sql`(${t.reason} = 'partial') = (${t.claimAs} is not null) and ${t.claimAs} in ('net', 'full')`),
    check("refunds_while_sent", sql`not ${t.whileSent} or ${t.claimAs} = 'full'`),
    check("refunds_reason", sql`${t.reason} in ('cancelled', 'returned', 'partial')`),
    unique("refunds_id_expense_id_unique").on(t.id, t.expenseId), // target of write_offs' (refund_id, expense_id) key
  ],
);

// Every written-off amount, one row each; Σ amount_paise per Expense is the "Σ written off" of the Open amount (FUNCTIONAL §1).
// A row names exactly one of: a Refund written off on closing (refund_id), the expected Bill whose remainder "Not
// claiming" closed (bill_id, W2.9; undo of Not claiming removes that row), or the close reason of a close that kept a
// Bill and wrote off the Open amount left (close_reason; expense-tracking "Closing an Expense" (D2)). Migration 0019
// loosened write_offs_names_one from two kinds to these three. small_write_off: a close_reason row "Close the order?" wrote
// off for under ₹10 of an Order's Payment uncovered with no Bill expected (CloseOrder by its Order); its Undo removes the latest.
export const writeOffs = pgTable(
  "write_offs",
  {
    id: key(),
    expenseId: uuid("expense_id").notNull().references(() => expenses.id),
    refundId: uuid("refund_id").unique(), // a Refund is written off once, and only on its own Expense (the key below)
    billId: uuid("bill_id").unique(), // an expected Bill's remainder likewise, once and on its own Expense
    closeReason: text("close_reason"),
    smallWriteOff: boolean("small_write_off").notNull().default(false),
    amountPaise: amountPaise().notNull(),
    currency: currency(),
    createdAt: createdAt(),
  },
  (t) => [
    check("write_offs_amount", sql`${t.amountPaise} > 0`),
    check("write_offs_names_one", sql`num_nonnulls(${t.refundId}, ${t.billId}, ${t.closeReason}) = 1`),
    check("write_offs_close_reason", sql`${t.closeReason} in (${closeReasons})`),
    check("write_offs_small_write_off", sql`not ${t.smallWriteOff} or ${t.closeReason} = 'written_off'`),
    foreignKey({ name: "write_offs_refund_expense_fk", columns: [t.refundId, t.expenseId], foreignColumns: [refunds.id, refunds.expenseId] }),
    foreignKey({ name: "write_offs_bill_expense_fk", columns: [t.billId, t.expenseId], foreignColumns: [bills.id, bills.expenseId] }),
    index("write_offs_expense_id_idx").on(t.expenseId),
  ],
);

// Append-only (design D2): one row per event Books decides, written before the state rows in the
// same transaction. who = actor, whose = owner, what = command and event, when = at, plus from-state and to-state.
// Triggers in the migration refuse UPDATE and DELETE (platform-foundations: never edited or deleted).
// An idempotency key, when given, is used once (design D4).
export const auditLog = pgTable(
  "audit_log",
  {
    id: key(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid("actor_id").notNull(),
    // The Claimant whose books the entry changes: the actor, unless an admin acted on another Claimant's data (identity-access).
    ownerId: uuid("owner_id").notNull(),
    command: text("command").notNull(),
    event: text("event").notNull(),
    entity: text("entity").notNull(),
    entityId: uuid("entity_id").notNull(),
    fromState: text("from_state"),
    toState: text("to_state"),
    payload: jsonb("payload"),
    idempotencyKey: text("idempotency_key"),
  },
  (t) => [
    uniqueIndex("audit_log_idempotency_key").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    // A pair's entries for "taken off your draft" (duplicates.ts takenOffDraft), on every Home and attention list read:
    // a scan of the whole log otherwise, which only grows.
    index("audit_log_entity_id_idx").on(t.entityId),
  ],
);

// Idempotency keys (design D4): the first result of a keyed command, returned again on replay.
// The command is kept so the same key with a different command is refused (idempotency_conflict).
export const idempotencyKeys = pgTable("idempotency_keys", {
  key: text("key").primaryKey(),
  claimantId: uuid("claimant_id").notNull(),
  command: jsonb("command").notNull(),
  result: jsonb("result").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull(),
});

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({ dataType: () => "bytea", fromDriver: (b) => new Uint8Array(b), toDriver: (b) => Buffer.from(b) });
/** The one file type a form template is (claims "a Word file with placeholders"). */
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
/** A form template's size cap: a Word form with a logo is well under 1 MB. */
export const FORM_TEMPLATE_MAX_BYTES = 5 * 1024 * 1024;

// A Fund's form template as a file (owner F1, 12 Dec 2026: stored in Dues). Never changed once written: a new file is a new
// row, the same bytes are the same row (sha256, computed by Postgres). Funds and personal versions name one by its key.
export const formTemplates = pgTable(
  "form_templates",
  {
    id: key(),
    content: bytea("content").notNull(),
    contentType: text("content_type").notNull().default(DOCX),
    sha256: text("sha256")
      .notNull()
      .unique()
      .generatedAlwaysAs(sql`encode(sha256(content), 'hex')`),
    createdAt: createdAt(),
  },
  (t) => [
    check("form_templates_content_type", sql`${t.contentType} = ${sql.raw(`'${DOCX}'`)}`),
    check("form_templates_size", sql`octet_length(${t.content}) <= ${sql.raw(String(FORM_TEMPLATE_MAX_BYTES))}`),
  ],
);

// Funds (claims "Funds define how a Claim is made", identity-access "Fund sharing and edit rights"). A Fund's row is its
// team version; a private Fund is one whose team flag is off. No creator only for Makerspace, which the migration seeds.
// mail is {to: string[], cc: string[], subject, body}. Notes stay here: no template query selects them.
export const funds = pgTable(
  "funds",
  {
    id: key(),
    creatorId: uuid("creator_id"),
    name: text("name").notNull(),
    mail: jsonb("mail"),
    notes: text("notes"),
    formTemplate: uuid("form_template").references(() => formTemplates.id),
    fileNamePattern: text("file_name_pattern"),
    claimNamePattern: text("claim_name_pattern"),
    whatForHint: text("what_for_hint"),
    team: boolean("team").notNull().default(false),
    archived: boolean("archived").notNull().default(false),
    // Goes up when a field "my version" can override changes, so a personal version can tell it is behind.
    teamVersion: integer("team_version").notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [check("funds_creator_or_team", sql`${t.creatorId} is not null or ${t.team}`)],
);

// "My version": one Claimant's override of a team Fund's mail, form, file-name pattern or hint. Null = the team's.
export const fundVersions = pgTable(
  "fund_versions",
  {
    fundId: uuid("fund_id").notNull().references(() => funds.id),
    claimantId: uuid("claimant_id").notNull(),
    mail: jsonb("mail"),
    formTemplate: uuid("form_template").references(() => formTemplates.id),
    fileNamePattern: text("file_name_pattern"),
    whatForHint: text("what_for_hint"),
    // The team version this one was last set against; behind it means "Team version updated. Compare".
    basedOn: integer("based_on").notNull(),
  },
  (t) => [primaryKey({ columns: [t.fundId, t.claimantId] })],
);

// Each Claimant's own order and hiding of Funds (expense-tracking, "Funds on the upload prompt"), and their own Advance
// on it (identity-access "Advance is a personal amount on a Fund"): one total, null while off. Never a top-up row: an
// edit replaces the total and the audit log keeps the history. Advance left is derived on read, never stored (D3).
export const fundSettings = pgTable(
  "fund_settings",
  {
    claimantId: uuid("claimant_id").notNull(),
    fundId: uuid("fund_id").notNull().references(() => funds.id),
    position: integer("position"),
    hidden: boolean("hidden").notNull().default(false),
    advancePaise: bigint("advance_paise", { mode: "number" }),
  },
  (t) => [primaryKey({ columns: [t.claimantId, t.fundId] }), check("fund_settings_advance_paise", sql`${t.advancePaise} >= 0`)],
);

// Purposes (expense-tracking "Purpose"): an optional group inside a Fund, one Claimant's own. Ending one ("End trip")
// clears active; its Expenses keep it. (id, fund_id, claimant_id) is the target of the Expense's link, so the database
// itself refuses a Purpose of another Fund or another Claimant on an Expense.
export const purposes = pgTable(
  "purposes",
  {
    id: key(),
    claimantId: uuid("claimant_id").notNull(),
    fundId: uuid("fund_id").notNull().references(() => funds.id),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [unique("purposes_link_target").on(t.id, t.fundId, t.claimantId), index("purposes_claimant_id_idx").on(t.claimantId)],
);

// Payment methods (identity-access "Claimant-defined Payment methods"): one Claimant's own labels, none hard-coded, each
// with optional match hints for reading a payment confirmation. Archived: no longer offered; Expenses that used it keep it.
export const paymentMethods = pgTable(
  "payment_methods",
  {
    id: key(),
    claimantId: uuid("claimant_id").notNull(),
    label: text("label").notNull(),
    hintBank: text("hint_bank"),
    hintCardLast4: text("hint_card_last4"),
    hintUpiHandle: text("hint_upi_handle"),
    archived: boolean("archived").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    check("payment_methods_card_last4", sql`${t.hintCardLast4} ~ '^[0-9]{4}$'`),
    unique("payment_methods_link_target").on(t.id, t.claimantId), // so the database refuses another Claimant's method on an Expense
    index("payment_methods_claimant_id_idx").on(t.claimantId),
  ],
);

// Claimants (identity-access "Sign-in through Zitadel"): one row per person who signed in with the `claimant` role, keyed
// on the Zitadel subject, never on email. Name and email are refreshed at every sign-in. Demo subjects are `demo:<id>`.
// Full name, employee code and designation are the Claimant's own (identity-access "Claimant profile"); null when blank.
// Only the first sign-in writes one: the full name, from the sign-in name (PR1).
// Only expenses.claimant_id references this table (task 2.7). The other claimant_id columns stay unlinked on purpose:
// every person comes from sign-in, and Payments carry their Bills, Refunds and write-offs.
export const claimants = pgTable("claimants", {
  id: key(),
  sub: text("sub").notNull().unique(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  timeZone: text("time_zone").notNull().default(DEFAULT_TIME_ZONE),
  // The daily nudge's time, HH:MM in time_zone (identity-access "Notification preferences").
  nudgeAt: text("nudge_at").notNull().default("09:00"),
  // The Claimant's own date (in time_zone) of the last daily nudge claimed for them: at most one a day.
  nudgedOn: date("nudged_on"),
  fullName: text("full_name"),
  employeeCode: text("employee_code"),
  designation: text("designation"),
  createdAt: createdAt(),
}, (t) => [check("claimants_nudge_at", sql`${t.nudgeAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`)]);

// Web Push subscriptions (design §9 Notifier): one row per device that turned reminders on, keyed by the push service's
// endpoint. A Claimant has push on while any row is theirs; a row the push service says is gone (404/410) is deleted.
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    endpoint: text("endpoint").primaryKey(),
    claimantId: uuid("claimant_id")
      .notNull()
      .references(() => claimants.id, { onDelete: "cascade" }),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("push_subscriptions_claimant_id_idx").on(t.claimantId)],
);

/** A name's key in SQL: in any case, every run of whitespace one space, trimmed. core.ts payeeKey is the same rule in JS. */
export const nameKey = (name: SQLWrapper) => sql`btrim(regexp_replace(lower(${name}), '\\s+', ' ', 'g'))`;

// People (identity-access "People for Orderers and Payback payees", owner 28 Dec): one team list, names visible to all.
// Filled only by a Claimant's first sign-in (linked), a name typed under "Ordered by", and a payee answered "Paying someone
// back". Each Claimant has their own Person from sign-in; a colleague's yes to a payback link may link an unlinked one to
// them too (owner Q5). Names (nameKey) are unique only among unlinked Persons: two Claimants may share one. No foreign key
// to claimants, as above.
export const persons = pgTable(
  "persons",
  {
    id: key(),
    name: text("name").notNull(),
    upiHandle: text("upi_handle"),
    // A Claimant may go by several names (a payee typed "Dex" and linked by Dexter's yes, owner Q5).
    claimantId: uuid("claimant_id"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("persons_name_key").on(nameKey(t.name)).where(sql`${t.claimantId} is null`)],
);

// Payee kind (3.8a/b): what each Claimant answered a payee is, by its key (payeeKey: the name, trimmed, any case). Set only
// by a Kind chip (CorrectExpense.kind); read by Intake's guess and by "ask or not". Each Claimant's answers are their own.
export const payeeKinds = pgTable(
  "payee_kinds",
  {
    claimantId: uuid("claimant_id").notNull(),
    payee: text("payee").notNull(),
    kind: text("kind").notNull(),
  },
  (t) => [primaryKey({ columns: [t.claimantId, t.payee] }), check("payee_kinds_kind", sql`${t.kind} in ('online', 'shop', 'service', 'payback')`)],
);

// Aliases (SPEC-people §3; bill-matching "Confirmed matches teach payee aliases"): per Claimant, the one shop a payee
// (payeeKey) stands for; shop "": answers named two shops, so none, never again. Written only by PayeeAliasLearned (an
// answer to a Check); Matching reads it as the shop's name.
export const payeeAliases = pgTable(
  "payee_aliases",
  {
    claimantId: uuid("claimant_id").notNull(),
    payee: text("payee").notNull(),
    shop: text("shop").notNull(),
  },
  (t) => [primaryKey({ columns: [t.claimantId, t.payee] })],
);

// Server-side sessions (ADR 0010): the cookie holds a random token, this table only its SHA-256 (hex). Roles are read
// once at sign-in. A session ends 7 days after last use, 30 days after sign-in, or when the Zitadel token's lifetime
// passes (zitadel_expires_at; null for a demo session, which is refused wherever OIDC settings exist).
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    claimantId: uuid("claimant_id")
      .notNull()
      .references(() => claimants.id, { onDelete: "cascade" }),
    roles: text("roles").array().notNull(),
    source: text("source").notNull(),
    zitadelExpiresAt: timestamp("zitadel_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check("sessions_source", sql`(${t.source} = 'zitadel' and ${t.zitadelExpiresAt} is not null) or (${t.source} = 'demo' and ${t.zitadelExpiresAt} is null)`),
    index("sessions_claimant_id_idx").on(t.claimantId),
  ],
);

// Claims (claims "Claim record"): one Claimant's, of one Fund. Status is stored (draft, submitted, reimbursed); a
// Bill's membership is bills.claim_id. Name and the month it was named in stay null until the package is built
// (claims "Claim naming"); until then the Claim shows as "Draft". Submitted: the latest submitted-on date and the total
// rounded up, stored; reimbursed: the date and the amount received. The template snapshot and the form document arrive
// with the package (task 4.8).
export const claims = pgTable(
  "claims",
  {
    id: key(),
    claimantId: uuid("claimant_id").notNull(),
    fundId: uuid("fund_id")
      .notNull()
      .references(() => funds.id),
    status: text("status").notNull().default("draft"),
    name: text("name"),
    nameMonth: text("name_month"),
    submittedOn: date("submitted_on"), // the latest submission; kept through a recall
    totalPaise: bigint("total_paise", { mode: "number" }), // Σ lines rounded up, as submitted
    reimbursedOn: date("reimbursed_on"),
    receivedPaise: bigint("received_paise", { mode: "number" }),
    // The linesDigest of the form last attached (AttachClaimForm, design §6): SubmitClaim refuses stale_form when the
    // lines no longer give it. Null: no form attached.
    formDigest: text("form_digest"),
    // The effective templates the form last attached was made with (owner Q9, 29 Dec 2026: "keep a copy with each claim"):
    // mail as written, the form file by its key and the sha256 of the bytes filled (form_templates rows never change: 0056's
    // trigger), so a later template edit or deploy changes no Claim's record. Replaced with each new form on a draft; a sent
    // Claim's is never touched. Null: no form attached since 0056.
    templateCopy: jsonb("template_copy").$type<TemplateCopy>(),
    // The templateCopy the Claim was first sent with (owner, 29 Dec 2026: "keep the first-sent copy too"): set by its first
    // ClaimSubmitted and never replaced by a recall, a new form or a resend. Null: never sent since 0057.
    firstSentCopy: jsonb("first_sent_copy").$type<TemplateCopy>(),
    currency: currency(),
    createdAt: createdAt(),
  },
  (t) => [
    check("claims_status", sql`${t.status} in ('draft', 'submitted', 'reimbursed')`),
    // Never submitted unnamed, nor without its date and total; reimbursed exactly when its date and amount are set.
    check("claims_submitted", sql`${t.status} = 'draft' or (${t.name} is not null and ${t.submittedOn} is not null and ${t.totalPaise} is not null)`),
    check("claims_reimbursed", sql`(${t.status} = 'reimbursed') = (${t.reimbursedOn} is not null) and (${t.reimbursedOn} is null) = (${t.receivedPaise} is null)`),
    check("claims_named", sql`(${t.name} is null) = (${t.nameMonth} is null)`),
    index("claims_claimant_id_idx").on(t.claimantId),
    // One draft per Fund (claims "Claim record", C3): a Claimant's Bills of a Fund go on its one draft.
    uniqueIndex("claims_one_draft_per_fund").on(t.claimantId, t.fundId).where(sql`${t.status} = 'draft'`),
  ],
);

// Every name ever given to a Claimant's Claim (claims "Claim naming"), written as it is given (NameClaim): {n} counts
// past these, so a name is never given again, whatever deleted its Claim (discarded, emptied, or removed on a recall).
export const claimNames = pgTable(
  "claim_names",
  {
    claimantId: uuid("claimant_id").notNull(),
    name: text("name").notNull(),
    month: text("month").notNull(),
    givenAt: timestamp("given_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.claimantId, t.name] })],
);

// The Ledger (design D9; duplicate-guard "Ledger of submitted Claim lines"): every Claim line ever reimbursed, and
// imported history with no Bill behind it. Append-only: triggers in the migration refuse UPDATE, DELETE and TRUNCATE.
export const ledgerLines = pgTable(
  "ledger_lines",
  {
    id: key(),
    claimantId: uuid("claimant_id").notNull(),
    claimName: text("claim_name").notNull(),
    billNo: text("bill_no"),
    billDate: date("bill_date"),
    description: text("description"),
    amountPaise: amountPaise().notNull(),
    currency: currency(),
    billId: uuid("bill_id").references(() => bills.id),
    checksum: text("checksum"),
    source: text("source").notNull(),
    // An imported row's key (ledger-import.ts importKeys): its normalised content and its position in its Claim.
    importKey: text("import_key"),
    createdAt: createdAt(),
  },
  (t) => [
    check("ledger_lines_source", sql`${t.source} in ('claim', 'import')`),
    check("ledger_lines_import_key", sql`${t.importKey} is null or ${t.source} = 'import'`),
    // A re-run imports nothing twice (design "Import of existing claim history"): one row per key per Claimant.
    uniqueIndex("ledger_lines_import_key_unique").on(t.claimantId, t.importKey).where(sql`${t.importKey} is not null`),
    index("ledger_lines_bill_no_idx").on(t.billNo),
    // A Bill is in the Ledger once (design §1 invariant; D5): a Claim's lines are appended only when it is reimbursed.
    uniqueIndex("ledger_lines_bill_id_unique").on(t.billId).where(sql`${t.billId} is not null`),
  ],
);

// "Different", remembered per pair forever (duplicate-guard "Resolving a warning"): a Bill and another Bill or a Ledger
// line, stored once whichever way round it was named (a < b), so (a, b) and (b, a) are one pair. Each warning itself is
// computed on read (duplicates.ts). No foreign keys: either side may be a Bill or a Ledger line. saidBy: who said it
// (null before 28 Dec); told: the other Claimant whose live Bill it was, while their Notice of it stands (owner, 28 Dec).
export const duplicatePairs = pgTable(
  "duplicate_pairs",
  {
    a: uuid("a").notNull(),
    b: uuid("b").notNull(),
    createdAt: createdAt(),
    saidBy: uuid("said_by"),
    told: uuid("told"),
  },
  (t) => [primaryKey({ columns: [t.a, t.b] }), check("duplicate_pairs_ordered", sql`${t.a} < ${t.b}`)],
);
