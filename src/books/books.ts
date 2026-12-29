// Books' imperative shell (design §1, D2–D6): one transaction per command, around the pure core.
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, getTableColumns, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { auditLog, bills, claimants as claimantsTable, EXCLUSION_VIOLATION, claims, documentProblems, documents, readerSignedOut, expenses, paymentParts, formTemplates, funds as fundsTable, idempotencyKeys, ledgerLines, nameKey, payeeAliases, payeeKinds, paymentMethods, persons, purposes, refunds, writeOffs, live } from "@/src/db/schema";
import { claimLabel } from "@/src/claims/claims";
import { PAPERLESS_RETRY } from "@/src/intake/intake";
import { MAX_BYTES } from "@/src/reading/page-text";
import { compareBills } from "./bill-numbers";
import { decideDuplicate, duplicateEntries, type DuplicateEvent, duplicateOwners, type Held, type Incoming, heldTwice, heldTwiceAmong, isDuplicateCommand, uploaderHoldsFile, liveBillsLike, loadDuplicateSlice, openWarnings, pairKey, type ResolveDuplicate, returnedCopies, saidDifferentTo, sellerColumns, sharedBills, writeDuplicate } from "./duplicates";
import { type AttentionExpense, type AttentionItem, type AttentionSnapshot, attentionItems, homeLists, notices, readyFigures, waitingForInvoice } from "./reminders";
import { formatRupees, type Money, money, sum, zero } from "@/src/money/money";
import type { CandidateExpense } from "./matching";
import {
  type Actor,
  apply,
  type BillField,
  billConfirmed,
  type BillKind,
  type BillState,
  type BillStatus,
  type ClaimAs,
  coverable,
  claimable,
  type ClaimState,
  type ClaimStatus,
  claimView,
  linesDigest,
  closeChoices,
  type CloseExpense,
  type Duplicate,
  type NewerFileRefusal,
  closeBillChoices,
  isPayment,
  type CloseChoice,
  type CloseReason,
  type Command,
  decide,
  orderPage,
  deriveBill,
  shownBill,
  awaitsDocument,
  deriveExpense,
  deriveRefund,
  type Event,
  isAdmin,
  isClaimEvent,
  locked,
  type ExpenseState,
  partsOf,
  movedFromOf,
  paysFor,
  type ExpenseStatus,
  fileBlock,
  type Job,
  type Links,
  type LogDocument,
  type LogExpense,
  type LogNoBillEntry,
  type CorrectBill,
  type CorrectExpense,
  DEFAULT_TIME_ZONE,
  NO_LINKS,
  onDraftClaim,
  own,
  reasonCounts,
  type RefundReason,
  type RefundStatus,
  type Rejected,
  type ReviseExtraction,
  type ReadNewerFile,
  type DifferentFor,
  type PointedAt,
  entryAttached,
  revision,
  revisedSeller,
  type Slice,
  type People,
  type PayeeKind,
  payeeKey,
  type Aliases,
  standsFor,
  type Whose,
  sharesFit,
  shareWords,
} from "./core";
import { advancesOf, decideFund, formTemplateOf, fundEntries, type FundCommand, type FundEvent, fundOwners, isFundCommand, listFunds, sha256Of, loadFundSlice, isUuid, templatesOf, visible, writeFund } from "./funds";
import { decideLedgerImport, type ImportLedgerLines, isLedgerImportCommand, type LedgerImported, ledgerImportEntries, ledgerImportOwners, loadLedgerImportSlice, writeLedgerImport } from "./ledger-import";
import { claimNameEntries, claimNameOwners, type ClaimNamed, decideClaimName, isNameClaim, loadNameSlice, type NameClaim, writeClaimName } from "./claim-names";
import { decidePurpose, isPurposeCommand, listPurposes, preselectedOf, promptOf, loadPurposeSlice, type PurposeCommand, type PurposeEvent, purposeEntries, purposeOwners, writePurpose } from "./purposes";
import {
  decidePaymentMethod,
  isPaymentMethodCommand,
  listPaymentMethods,
  loadPaymentMethodSlice,
  type PaymentMethodCommand,
  type PaymentMethodEvent,
  paymentMethodEntries,
  paymentMethodOwners,
  writePaymentMethod,
} from "./payment-methods";

export type Tx = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];
/**
 * What a command did, or would do (preview, D1): its events and its follow-up jobs (as a paperless-ngx tag change), so
 * the result names every change, not only the preview (platform-foundations "Automatic changes are shown").
 */
export type Result =
  | { readonly ok: true; readonly events: readonly (Event | FundEvent | PurposeEvent | PaymentMethodEvent | DuplicateEvent | LedgerImported | ClaimNamed | DifferentBillSaid)[]; readonly jobs: readonly Job[] }
  | Rejected;
type Ok = Extract<Result, { ok: true }>;
/** A list's result (executeAll, previewAll): each command's, in order; or the first refusal, and then nothing changed. */
export type ListResult = { readonly ok: true; readonly each: readonly Ok[] } | Rejected;
/** Ends a list's transaction without keeping it: a preview, or a command refused after others wrote. */
class Rollback extends Error {
  constructor(readonly result: ListResult) {
    super("rollback");
  }
}
export type Deps = {
  readonly db: NodePgDatabase;
  readonly now: () => Date;
  /** Writes a follow-up job in the command's transaction (the real queue, or a recording list in tests). */
  readonly enqueue: (tx: Tx, job: Job) => Promise<void>;
};

/** A Claimant's writes run one at a time (design D5). Held until the transaction ends. */
export const lockClaimant = (tx: Tx, claimantId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`claimant:${claimantId}`}, 0))`);

const notFound: Rejected = { ok: false, reason: "not_found" };
const forbidden: Rejected = { ok: false, reason: "forbidden" };
/**
 * The role gate (identity-access): only `claimant` opens Books; `admin` never opens it alone, it only widens the scope (D6).
 * Anything else is forbidden from every command and query before a row is read, so not even existence leaks.
 */
const mayEnter = (actor: Actor) => actor.roles.includes("claimant");
/** The one Claimant filter on Expenses: the Actor's own. Alone, for what is personal to everyone, admins included (the Advance). */
const ownExpenses = (actor: Actor) => eq(expenses.claimantId, actor.claimantId);
/**
 * The ownership filter: an admin signed in by session passes it (D6); anyone else sees only their own Expenses. An MCP
 * token carries its issuing Claimant's scope and nothing more, and Intake acts as the document owner's Claimant.
 */
const scope = (actor: Actor) => (isAdmin(actor) ? undefined : ownExpenses(actor));
/** A Fund's personal version is its Claimant's to read, and an admin's (D6). */
const mayReadVersionOf = (actor: Actor, claimantId: string) => claimantId === actor.claimantId || isAdmin(actor);
/** The same ownership filter on Claims: the Actor's own, or every Claimant's for an admin by session. */
const claimScope = (actor: Actor) => (isAdmin(actor) ? undefined : eq(claims.claimantId, actor.claimantId));
const conflict: Rejected = { ok: false, reason: "idempotency_conflict" };

/**
 * The one place Books loads rows. Scoped to the Actor's Claimant: another Claimant's Expense is
 * simply absent, so callers answer not_found and existence does not leak (design D6). An admin's scope is everyone's.
 * everyones: unscoped, for paybackSide's gated read and its Claims only. withDocuments: each Expense's documents.
 * withDeleted: a deleted Expense too, which is otherwise gone from every read and command; only its Undo loads it.
 */
async function loadExpenses(q: NodePgDatabase | Tx, actor: Actor, ids: readonly string[], { everyones = false, withDocuments = false, withDeleted = false } = {}) {
  const wanted = ids.filter(isUuid);
  if (wanted.length === 0) return [];
  // Each Purpose's name rides along (the claim form prints it; linesDigest hashes it): no extra query.
  const rows = await q
    .select({ ...getTableColumns(expenses), purposeName: sql<string | null>`(select ${purposes.name} from ${purposes} where ${purposes.id} = ${expenses.purposeId})` })
    .from(expenses)
    .where(and(inArray(expenses.id, wanted), everyones ? undefined : scope(actor), withDeleted ? undefined : live));
  if (rows.length === 0) return [];
  const found = rows.map((r) => r.id);
  // Each Bill with the status of the Claim it is on, if any: a Bill is claimed from the moment it is added, draft included.
  // And its document's auto-attach record (documents.auto_attach), in the same read: decide spends a Notice whenever any
  // command leaves its Undo refused, so every command needs it. paperless_id is unique: at most one row per Bill.
  const billRows = await q
    .select({
      bill: bills,
      claimStatus: claims.status,
      autoAttach: documents.autoAttach,
      newer: documents.newer,
      setAside: documents.setAside,
      reread: documents.reread,
      checksum: sql<string | null>`(select ${documents.checksum} from ${documents} where ${documents.paperlessId} = ${bills.paperlessId})`,
    })
    .from(bills)
    .leftJoin(claims, eq(bills.claimId, claims.id))
    .leftJoin(documents, and(eq(documents.paperlessId, bills.paperlessId), eq(documents.billId, bills.id)))
    .where(inArray(bills.expenseId, found))
    .orderBy(bills.id);
  const refundRows = await q.select().from(refunds).where(inArray(refunds.expenseId, found)).orderBy(refunds.id);
  const writeOffRows = await q.select().from(writeOffs).where(inArray(writeOffs.expenseId, found));
  // Each Expense's Payment proofs, for every command (loadSlice) and the reads that show them.
  const proofRows = withDocuments ? await q.select().from(documents).where(inArray(documents.expenseId, found)) : [];
  // Its added Payment parts, and the payment each was (a deleted one is part of its Expense: partOf).
  const partRows = await q.select().from(paymentParts).where(or(inArray(paymentParts.expenseId, found), inArray(paymentParts.fromExpenseId, found)));
  // Each row's own, by one lookup: a scan per Expense is Expenses × Bills, seconds on an admin's Everyone view.
  const billsOf = Map.groupBy(billRows, (r) => r.bill.expenseId);
  const refundsOf = Map.groupBy(refundRows, (r) => r.expenseId);
  const writeOffsOf = Map.groupBy(writeOffRows, (w) => w.expenseId);
  const proofsOf = Map.groupBy(proofRows, (d) => d.expenseId);
  const partsOfRow = Map.groupBy(partRows, (p) => p.expenseId);
  const writtenOffRefunds = new Set(writeOffRows.map((w) => w.refundId));
  return rows.map((row) => {
    // Each Bill carries its database-issued reference with its state, so reads never pair two arrays by position.
    const ownBills: (BillState & { reference: string; cancelReason: string | null; description: string | null })[] = (billsOf.get(row.id) ?? [])
      .map(({ bill: b, claimStatus, autoAttach, checksum, newer, setAside, reread }) => ({
        id: b.id,
        reference: b.reference,
        cancelReason: b.cancelReason,
        description: b.description,
        kind: b.kind as BillKind | null,
        amount: money(b.amountPaise, b.currency),
        billNo: b.billNo,
        billDate: b.billDate,
        fulfilledOn: b.fulfilledOn,
        paperlessId: b.paperlessId,
        checksum,
        differs: b.differsFromDocument,
        vendor: b.vendor,
        gstin: b.gstin,
        confirmed: b.confirmedFields as BillField[], // the bills_confirmed_fields check keeps them review fields
        remarks: b.remarks,
        paidMoreReason: b.paidMoreReason,
        sentPaidMore: money(b.sentPaidMorePaise, b.currency),
        sentCover: money(b.sentCoverPaise, b.currency),
        home: b.homeExpenseId,
        personAmount: money(b.personAmountPaise, b.currency),
        paidMoreFor: money(b.paidMoreForPaise, b.currency),
        cancelled: b.cancelledAt !== null,
        usedUp: b.cancelReason === "used_up",
        closedAs: b.closedAs as CloseChoice | null, // the bills_closed_as check keeps it one of these
        fromBillId: b.fromBillId,
        fromRefundId: b.fromRefundId,
        claim: claimStatus as ClaimStatus | null, // the claims_status check keeps it one of these
        claimId: b.claimId,
        fileName: b.fileName,
        couldAlsoBe: b.couldAlsoBe,
        leftOnClaim: b.leftOnClaim as CloseReason | null, // the bills_left_on_claim check keeps it one of these
        paidBackInto: b.paidBackInto,
        paybackOffered: b.paybackOffered,
        movedFrom: b.movedFrom,
        mergedInto: b.mergedInto,
        movedOff: b.movedOff,
        share: money(b.sharePaise, b.currency),
        pickedInstead: b.pickedInstead,
        pickNotice: b.pickNotice,
        autoAttach,
        newer,
        setAside,
        reread: reread === true,
        differentBy: b.differentBy,
        differentFor: b.differentFor,
        differentNotice: b.differentNotice,
      }));
    const ownRefunds = (refundsOf.get(row.id) ?? [])
      .map((r) => ({
        id: r.id,
        reference: r.reference,
        billId: r.billId,
        refundedOn: r.refundedOn,
        expectedSince: r.createdAt, // a Refund is expected from when it is recorded (reminders "Refund owed")
        amount: money(r.amountPaise, r.currency)!,
        reason: r.reason as RefundReason,
        received: r.refundedOn !== null,
        receivedAmount: money(r.receivedPaise, r.currency), // null until received
        claimAs: r.claimAs as ClaimAs | null, // the refunds_claim_as check keeps it one of these, on a partial Refund only
        whileSent: r.whileSent,
        writtenOff: writtenOffRefunds.has(r.id),
      }));
    const ownWriteOffs = writeOffsOf.get(row.id) ?? [];
    // Oldest first (UUIDv7 keys), so UndoCloseOrder by its Order takes back the latest (SmallWriteOffWithdrawn).
    const smallWriteOffs = ownWriteOffs.filter((w) => w.smallWriteOff).sort((a, b) => (a.id < b.id ? -1 : 1)).map((w) => money(w.amountPaise, w.currency)!);
    const state: ExpenseState = {
      id: row.id,
      claimantId: row.claimantId,
      draft: row.draft,
      // The expenses_closed_reason check keeps it one of these; a Payback link closes it with no reason stored (paidBackBy).
      closedReason: row.paidBackBy ? "paid_back" : (row.closedReason as CloseReason | null),
      payback: row.payback,
      paidBackBy: row.paidBackBy,
      duplicateOf: row.duplicateOf,
      duplicateKeptPaid: money(row.duplicateKeptPaise, row.currency),
      duplicateMoved: row.duplicateMoved,
      samePaymentAs: row.samePaymentAs,
      mergeWith: row.mergeWith,
      deleted: row.deletedAt !== null,
      byMoveOf: row.removedByMoveOf,
      ...(row.source === "document" && { source: "document" as const }),
      vendor: row.vendor,
      orderRef: row.orderRef,
      proofs: (proofsOf.get(row.id) ?? []).map((d) => ({ paperlessId: d.paperlessId, movedFrom: d.movedFrom, ...(d.partId && { partId: d.partId }), ...(d.checksum && { checksum: d.checksum }), ...(d.orderConfirmation && { order: true as const }) })),
      ...(partsOfRow.has(row.id) && {
        parts: partsOfRow.get(row.id)!.map((p) => ({ id: p.id, amount: money(p.amountPaise, p.currency)!, paidOn: p.paidOn, paymentMethodId: p.paymentMethodId, fromExpenseId: p.fromExpenseId })),
      }),
      ...(row.deletedAt && partRows.some((p) => p.fromExpenseId === row.id) && { partOf: partRows.find((p) => p.fromExpenseId === row.id)!.expenseId }),
      kind: row.kind as ExpenseState["kind"], // the expenses_kind check
      ordererId: row.ordererId,
      payeeIsPerson: row.payeeIsPerson,
      amount: money(row.amountPaise, row.currency),
      payee: row.payee,
      paidOn: row.paidOn,
      whatFor: row.whatFor,
      fundId: row.fundId,
      purposeId: row.purposeId,
      purposeName: row.purposeName,
      paymentMethodId: row.paymentMethodId,
      bills: ownBills,
      refunds: ownRefunds,
      writtenOff: sum(ownWriteOffs.map((w) => money(w.amountPaise, w.currency)!)), // Σ written off (FUNCTIONAL §1), every row summed
      smallWriteOffs,
    };
    return { row, bills: ownBills, refunds: ownRefunds, state };
  });
}

type Touched = [number, string[], string[]?, Awaited<ReturnType<typeof holdersOf>>?];
/**
 * What a command touches (namedBy), with the Expenses an own line Claimed without a bill ties to those (owner P6, fix round
 * 4): where such a line of theirs sits away, and the homes of such lines on them, so the core derives every line the command
 * changes again (ownLinesDerived), under the same locks. PickWhoClaims' also gives its holders (holdersOf), read once.
 */
async function touches(tx: Tx, command: Command): Promise<Touched> {
  const [count, ids, claimIds, holders] = await namedBy(tx, command);
  const known = ids.filter(isUuid);
  if (!known.length) return [count, ids, claimIds, holders];
  const { rows } = await tx.execute<{ id: string }>(sql`
    select ${bills.expenseId} as id from ${bills} where ${inArray(bills.homeExpenseId, known)}
    union select ${bills.homeExpenseId} from ${bills} where ${inArray(bills.expenseId, known)} and ${bills.homeExpenseId} is not null`);
  return [count, [...new Set([...ids, ...rows.map((r) => r.id)])], claimIds, holders];
}

/** The other live payments of this one's Claimant to the same person payee (payeeKey): those a first answer also answers. */
async function samePayee(tx: Tx, expenseId: string) {
  const rows = await tx.execute<{ id: string }>(sql`
    select o.id from expenses e join expenses o on o.claimant_id = e.claimant_id and o.id <> e.id
      and ${nameKey(sql`o.payee`)} = ${nameKey(sql`e.payee`)} and o.payee_is_person and not o.payback and o.deleted_at is null
    where e.id = ${expenseId} and e.payee_is_person`);
  return rows.rows.map((r) => r.id);
}

/** The team list, and the payee kinds this Claimant answered (SPEC-people §1, §2): what the people commands read. */
async function peopleOf(tx: NodePgDatabase | Tx, claimantId: string | undefined): Promise<People> {
  const list = await tx.select({ id: persons.id, name: persons.name, claimantId: persons.claimantId }).from(persons);
  const kinds = claimantId ? await tx.select().from(payeeKinds).where(eq(payeeKinds.claimantId, claimantId)) : [];
  return { persons: list, kinds: Object.fromEntries(kinds.map((k) => [k.payee, k.kind as PayeeKind])) };
}
/** The shop each of this Claimant's payees stands for (SPEC-people §3), by payeeKey. */
async function aliasesOf(tx: NodePgDatabase | Tx, claimantId: string): Promise<Aliases> {
  const rows = await tx.select({ payee: payeeAliases.payee, shop: payeeAliases.shop }).from(payeeAliases).where(eq(payeeAliases.claimantId, claimantId));
  return Object.fromEntries(rows.map((r) => [r.payee, r.shop]));
}
/** The commands that can answer a Check, or Home's Move, so learn an alias (aliasLearned): the named Bill's or Expense's Claimant's aliases load with them. */
const LEARNS = new Set<Command["type"]>(["ConfirmMatch", "MoveBill", "CloseExpense", "AnswerMerge", "UndoDeleteExpense", "MoveAttach"]);
const PEOPLE = new Set<Command["type"]>(["LogExpense", "LogNoBillEntry", "LogDocument", "CorrectExpense", "MarkAsPayback", "AnswerPaybackLink"]);

// How many new rows each command may create, which Expenses it names, and which Claims it names.
async function namedBy(tx: Tx, command: Command): Promise<Touched> {
  switch (command.type) {
    case "CreateClaim":
      return [1, Array.isArray(command.billIds) ? (await Promise.all(command.billIds.map((id) => expenseOf(tx, bills, id)))).flat() : []];
    case "AddBill":
      return [0, await expenseOf(tx, bills, command.billId), [command.claimId]];
    case "RemoveBill":
      return [0, await expenseOf(tx, bills, command.billId)];
    case "DiscardClaim":
    case "NameBillFiles":
    case "AttachClaimForm":
    case "SubmitClaim":
    case "RecallClaim":
    case "MarkReimbursed":
      return [0, await expensesOn(tx, [command.claimId]), [command.claimId]];
    case "LogExpense":
    case "LogNoBillEntry":
    case "LogDocument": // the Actor's own: its candidates load under the Actor's lock (loadSlice); a third key for a Payback's payee
      return [3, []];
    case "MoveBill":
      // Both Expenses load under their owners' locks (design D5): a Claimant owns both or it is not_found. An admin's may be
      // two Claimants; the core refuses that move, but only after loading both, so both are locked. Into another Fund, a
      // Bill on a Draft Claim may need that Fund's new draft (C3).
      return [1, [...(await expenseOf(tx, bills, command.billId)), command.toExpenseId]];
    case "ExpectRefund":
    case "ReturnBill":
    case "DetachBill":
    case "SplitExpectedBill":
    case "CancelBill":
      return [1, await expenseOf(tx, bills, command.billId)];
    case "CloseOrder": // by its expected Bill, or by the Order for what nothing covers
      return [1, "billId" in command ? await expenseOf(tx, bills, command.billId) : [command.expenseId]];
    case "UndoCloseOrder": // by its closed-out Bill, or by the Order for its latest small write-off
      return [0, "billId" in command ? await expenseOf(tx, bills, command.billId) : [command.expenseId]];
    case "CorrectBill":
    case "ConfirmDiffers":
    case "ConfirmFields":
    case "UnconfirmFields":
    case "MarkNotOnBill":
    case "ReviseExtraction":
    case "ConfirmMatch":
      return [0, await expenseOf(tx, bills, command.billId)];
    case "RaiseCheck": // the Expenses it names load under their owners' locks, as MoveBill's target does
      return [0, [...(await expenseOf(tx, bills, command.billId)), ...(Array.isArray(command.couldAlsoBe) ? command.couldAlsoBe : [])]];
    case "ClaimRefundShortfall":
      return [1, await expenseOf(tx, refunds, command.refundId)];
    case "MarkRefundReceived":
    case "UndoClaimRefundShortfall":
      return [0, await expenseOf(tx, refunds, command.refundId)];
    case "CorrectExpense": {
      // Into another Fund, its Bills on a Draft Claim may need that Fund's new draft (C3); a Person may join the list for a
      // Payback's payee and for Ordered by. A Kind chip also loads the Claimant's other payments to that person payee (§1).
      const others = command.kind !== undefined && isUuid(command.expenseId) ? await samePayee(tx, command.expenseId) : [];
      return [3, [command.expenseId, ...others]];
    }
    case "AddPart": {
      // From a payment: it too, and any closed as its duplicate (a Same thing kept it: not bare).
      if (!("fromExpenseId" in command) || !isUuid(command.fromExpenseId)) return [1, [command.expenseId]];
      const closed = await tx.select({ id: expenses.id }).from(expenses).where(eq(expenses.duplicateOf, command.fromExpenseId));
      return [1, [command.expenseId, command.fromExpenseId, ...closed.map((r) => r.id)]];
    }
    case "CorrectPart":
    case "RemovePart": {
      // Its payment, and the payment it was, which RemovePart gives back (or two new keys, for a payment of its own).
      const [part] = isUuid(command.partId) ? await tx.select().from(paymentParts).where(eq(paymentParts.id, command.partId)) : [];
      return [command.type === "RemovePart" ? 2 : 0, part ? [part.expenseId, ...(part.fromExpenseId ? [part.fromExpenseId] : [])] : []];
    }
    case "MarkAsPayback": // its payee may join the list (asPayback)
      return [1, [command.expenseId]];
    case "UndoMarkAsPayback":
      return [0, [command.expenseId]];
    case "OfferPaybackLink":
    case "WithdrawPaybackOffer":
    case "AnswerPaybackLink":
    case "UndoPaybackLink": // the other side's Expense joins through paybackSide, never here
      return [0, await expenseOf(tx, bills, command.billId)];
    case "KeepWhich": {
      // Both Expenses under their owner's lock (a Ledger line has none), and any closed as a duplicate of either, so the
      // core sees an Expense an earlier Same thing kept.
      const named = [...(await expenseOf(tx, bills, command.billId)), ...(await expenseOf(tx, bills, command.otherId))];
      const closed = named.length ? await tx.select({ id: expenses.id }).from(expenses).where(inArray(expenses.duplicateOf, named)) : [];
      return [0, [...named, ...closed.map((r) => r.id)]];
    }
    case "UndoKeepWhich": {
      // The kept Expense, and any Expense with a copy merged into a Bill it moved (which refuses the undo). A Bill it moved
      // is on the kept Expense until it moves on (movedFrom cleared). ponytail: a Bill it merged into that moved off the kept
      // Expense is not loaded; Undo refuses it as missing exactly as it would loaded elsewhere, so no lookup follows it.
      if (!isUuid(command.expenseId)) return [0, []];
      const [kept] = await tx.select({ id: expenses.duplicateOf }).from(expenses).where(eq(expenses.id, command.expenseId));
      const moved = tx.select({ id: bills.id }).from(bills).where(eq(bills.movedFrom, command.expenseId));
      const merging = await tx.selectDistinct({ id: bills.expenseId }).from(bills).where(inArray(bills.mergedInto, moved));
      return [0, [command.expenseId, ...(kept?.id ? [kept.id] : []), ...merging.map((r) => r.id)]];
    }
    case "AcknowledgeNotice":
    case "UseNewerFile":
    case "KeepFirstFile":
    case "ReadNewerFile":
      return [0, await expenseOf(tx, bills, command.billId)];
    case "FindNewerFile": {
      // The Bill its document names (documents.bill_id): never a copy merged into it.
      if (!Number.isSafeInteger(command.paperlessId)) return [0, []];
      const [doc] = await tx.select({ billId: documents.billId }).from(documents).where(eq(documents.paperlessId, command.paperlessId));
      return [0, doc?.billId ? await expenseOf(tx, bills, doc.billId) : []];
    }
    case "SetBillShare": // the other holders' shares are Slice.peers, their Claimants locked (ownersOf)
      return [0, await expenseOf(tx, bills, command.billId)];
    case "PickWhoClaims": {
      // every holder's Expense, each under its owner's lock (an admin's scope is everyone's)
      const holders = await holdersOf(tx, command.billId);
      return [0, [...(await expenseOf(tx, bills, command.billId)), ...holders.map((h) => h.expenseId)], [], holders];
    }
    case "UndoAttach":
    case "MoveAttach": {
      // Any Expense with a duplicate's copy merged into the Bill, which refuses it. Undo: the keys of the document's own
      // invoice-only Expense and Bill; Move: the target, and an extra Bill's key.
      const merging = isUuid(command.billId) ? await tx.selectDistinct({ id: bills.expenseId }).from(bills).where(eq(bills.mergedInto, command.billId)) : [];
      const named = [...(await expenseOf(tx, bills, command.billId)), ...merging.map((r) => r.id)];
      return command.type === "MoveAttach" ? [1, [...named, command.toExpenseId]] : [2, named];
    }
    case "AnswerSamePayment": {
      // The Expense it asks about, and any closed as a duplicate of either (an earlier Same thing kept it: refused).
      if (!isUuid(command.expenseId)) return [0, []];
      const [asker] = await tx.select({ other: expenses.samePaymentAs }).from(expenses).where(eq(expenses.id, command.expenseId));
      const named = [command.expenseId, ...(asker?.other ? [asker.other] : [])];
      const closed = await tx.select({ id: expenses.id }).from(expenses).where(inArray(expenses.duplicateOf, named));
      return [0, [...named, ...closed.map((r) => r.id)]];
    }
    case "AnswerMerge": {
      // The payment and the invoice-only Expenses offered with it, each under its owner's lock; each move may take a new id
      // for a Fund's new draft, as MoveBill's.
      if (!isUuid(command.expenseId)) return [0, []];
      const [payment] = await tx.select({ with: expenses.mergeWith }).from(expenses).where(eq(expenses.id, command.expenseId));
      const offered = payment?.with ?? [];
      return [offered.length, [command.expenseId, ...offered]];
    }
    case "DeleteExpense": {
      // And any Expense closed as its duplicate: a Same thing kept it, which refuses the delete.
      if (!isUuid(command.expenseId)) return [0, []];
      const closed = await tx.select({ id: expenses.id }).from(expenses).where(eq(expenses.duplicateOf, command.expenseId));
      return [0, [command.expenseId, ...closed.map((r) => r.id)]];
    }
    case "UndoDeleteExpense": {
      // And the Expense now holding the bill whose Move removed it (owner N8): the Undo moves that bill back, as MoveBill would.
      if (!isUuid(command.expenseId)) return [0, []];
      // And wherever the order confirmations that went with it are now (owner Q1): they come back with it.
      const [row] = await tx.select({ billId: expenses.removedByMoveOf }).from(expenses).where(eq(expenses.id, command.expenseId));
      if (!row?.billId) return [0, [command.expenseId]];
      const orders = await tx.selectDistinct({ id: documents.expenseId }).from(documents).where(and(eq(documents.movedFrom, command.expenseId), eq(documents.orderConfirmation, true)));
      return [1, [command.expenseId, ...(await expenseOf(tx, bills, row.billId)), ...orders.flatMap((r) => (r.id ? [r.id] : []))]];
    }
    case "CloseExpense": {
      // Each Move it choice loads its target under its owner's lock, as MoveBill does, and may take a new id for a Fund's new
      // draft (C3).
      const moves = closeMoves(command);
      return [moves.length, [command.expenseId, ...moves.map(([, to]) => to)]];
    }
  }
}

/**
 * A close's Move it choices (expense-tracking "Closing an Expense" (D2)), as [billId, toExpenseId], by the core's own shape
 * check; anything malformed is the core's to refuse.
 */
const closeMoves = (command: CloseExpense) => closeBillChoices(command).flatMap(([billId, c]) => (c.choice === "move" ? [[billId, c.toExpenseId] as const] : []));

/**
 * The other side of a Payback link the Actor answers or undoes, reached across Claimants (design D6: with the duplicate
 * guard's reads, the only cross-Claimant load), or null. AnswerPaybackLink: the Payback Bill offered to the Actor's own
 * billId, only while the two are a shared match. UndoPaybackLink: the other side of the confirmed link the Actor's own
 * billId is in. Read before the lock for its owner, and again under it for the slice. The offer itself reaches nothing of
 * the colleague's (owner PB4): its gate is Slice.peers.
 */
async function paybackSide(tx: Tx, actor: Actor, command: Command): Promise<{ billId: string; expenseId: string; claimantId: string } | null> {
  if ((command.type !== "AnswerPaybackLink" && command.type !== "UndoPaybackLink") || !isUuid(command.billId)) return null;
  const [mine] = await tx.select({ into: bills.paidBackInto }).from(bills).innerJoin(expenses, eq(bills.expenseId, expenses.id)).where(and(eq(bills.id, command.billId), scope(actor)));
  if (!mine) return null;
  const other =
    command.type === "AnswerPaybackLink"
      ? (await sharedBills(tx, [command.billId])).find((w) => w.otherOffered && w.otherPayback)?.otherId
      : (mine.into ??
        (
          await tx
            .select({ id: bills.id })
            .from(bills)
            .innerJoin(expenses, eq(bills.expenseId, expenses.id))
            .where(and(eq(bills.paidBackInto, command.billId), isNotNull(expenses.paidBackBy)))
        )[0]?.id); // at most one: an offer is refused once a copy is merged, or while a third Claimant holds one

  if (!other) return null;
  const [row] = await tx.select({ billId: bills.id, expenseId: expenses.id, claimantId: expenses.claimantId }).from(bills).innerJoin(expenses, eq(bills.expenseId, expenses.id)).where(eq(bills.id, other));
  return row ?? null;
}

/**
 * Slice.peers for these Bills: the other Claimants holding each (sharedBills, their shares fitting or not), whether theirs
 * is a Payback and offered to link, their share and whether it is on a Claim, and a colleague's copy already merged into
 * it. Nothing else of theirs (owner PB4).
 */
async function peersOf(tx: NodePgDatabase | Tx, billIds: readonly string[]): Promise<NonNullable<Slice["peers"]>> {
  if (!billIds.length) return {};
  const shared = (await sharedBills(tx, billIds)).map((r) => ({ billId: r.billId, claimantId: r.otherClaimantId, payback: r.otherPayback, offered: r.otherOffered, share: r.otherShare, onClaim: r.otherOnClaim }));
  const merged = await tx
    .select({ billId: bills.paidBackInto, claimantId: expenses.claimantId })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .where(and(inArray(bills.paidBackInto, [...billIds]), isNotNull(expenses.paidBackBy)));
  const all = [...shared, ...merged.map((m) => ({ billId: m.billId!, claimantId: m.claimantId, payback: false, merged: true as const }))];
  return Object.fromEntries(Map.groupBy(all, (r) => r.billId).entries().map(([id, rs]) => [id, rs.map(({ billId: _, ...p }) => p)]));
}

/**
 * Whose lock a command takes (design D5): the owners of the Expenses it touches, in ID order, so two Claimants are
 * always locked the same way round. The Actor's own when it touches none of theirs: a new Expense is the Actor's, and
 * anything else is not_found. Read before the lock, so `attempt` checks it again under the lock.
 */
async function ownersOf(tx: Tx, actor: Actor, command: Command): Promise<string[]> {
  const [, expenseIds, claimIds = []] = await touches(tx, command);
  const named = claimIds.filter(isUuid);
  const wanted = [...expenseIds, ...named].filter(isUuid);
  const rows = [
    ...(expenseIds.length
      ? await tx.select({ id: expenses.id, owner: expenses.claimantId }).from(expenses).where(and(inArray(expenses.id, expenseIds.filter(isUuid)), scope(actor)))
      : []),
    ...(named.length ? await tx.select({ id: claims.id, owner: claims.claimantId }).from(claims).where(and(inArray(claims.id, named), claimScope(actor))) : []),
  ];
  // Gathered in the command's order, so the sort alone fixes the lock order, never the database's row order.
  const owner = new Map(rows.map((r) => [r.id, r.owner]));
  const side = await paybackSide(tx, actor, command); // both Claimants of a Payback link, in ID order
  // LOCKS_PEERS decide on who else holds the Actor's Bills, so they hold those Claimants' locks too.
  // ponytail: a Claimant who adds a copy after this read is not locked; the guard blocks their Claim on it either way.
  const peerLocks =
    LOCKS_PEERS.has(command.type) && owner.size
      ? Object.values(await peersOf(tx, (await tx.select({ id: bills.id }).from(bills).where(inArray(bills.expenseId, [...owner.keys()]))).map((r) => r.id))).flatMap((ps) => ps.map((p) => p.claimantId))
      : [];
  // Any command may end a pick of a Bill, writing to each passed-over copy (PickEnded): their Claimants' locks too.
  const passedLocks = owner.size ? (await passedOverOf(tx, [...owner.keys()])).map((p) => p.claimantId) : [];
  // LogDocument takes another Claimant's first copy of its file off their draft (firstCopiesOf), so it holds their lock too.
  const copies = command.type === "LogDocument" ? await firstCopiesOf(tx, actor, command) : [];
  const copyLocks = copies.length ? [actor.claimantId, ...copies.map((c) => c.claimantId)] : [];
  const owners = [...new Set([...wanted.flatMap((id) => owner.get(id) ?? []), ...(side ? [side.claimantId] : []), ...peerLocks, ...passedLocks, ...copyLocks])];
  return owners.length ? owners.sort() : [actor.claimantId];
}

/**
 * The commands that can put a Bill on a Draft Claim, and the Bills each may put there (claims "WHEN a Bill is added to a
 * draft Claim"): CorrectExpense's and MoveBill's Bills on a Draft Claim included, which another Fund's draft takes (the
 * core runs the guard only then). Null for any other command.
 */
function billsOntoDraft(command: Command, expenses: Slice["expenses"]): readonly string[] | null {
  switch (command.type) {
    case "CreateClaim":
      return command.billIds;
    case "AddBill":
    case "MoveBill":
      return [command.billId];
    case "CorrectExpense":
      return onDraftClaim(own(expenses, command.expenseId)?.bills ?? []).map((b) => b.id);
    case "CloseExpense": // its moved Bills, as MoveBill's
      return closeMoves(command).map(([billId]) => billId);
    case "RecallClaim": // none, but its Fund's draft, if one was made since, joins it (C3)
      return [];
    case "AnswerMerge": // the offered invoices' Bills, each moved here as MoveBill's
      return (own(expenses, command.expenseId)?.mergeWith ?? []).flatMap((id) => own(expenses, id)?.bills.filter((b) => !b.cancelled).map((b) => b.id) ?? []);
    case "UndoDeleteExpense": { // the bill a Move took from it moves back, as MoveBill's (N8)
      const moved = expenses[command.expenseId]?.byMoveOf;
      return moved ? [moved] : null;
    }
    default:
      return null;
  }
}

/** The commands that decide on who else holds the Actor's Bills (Slice.peers), so hold those Claimants' locks (ownersOf). */
const LOCKS_PEERS = new Set<Command["type"]>(["MarkAsPayback", "UndoMarkAsPayback", "OfferPaybackLink", "SetBillShare"]);
/** The commands whose Bills' peers the core reads (Slice.peers): LOCKS_PEERS, and what would take a colleague's copy away. */
// ReturnBill and ExpectRefund (the rest back is a return): who else holds a returned Bill is listed (SharedBillReturned).
const NEEDS_PEERS = new Set<Command["type"]>([...LOCKS_PEERS, "CorrectExpense", "AddPart", "KeepWhich", "UndoKeepWhich", "AnswerSamePayment", "UndoAttach", "MoveAttach", "DeleteExpense", "ReturnBill", "ExpectRefund"]);
/** The commands that may take a Bill's row away (a Move into an entry, MoveAttach, UndoAttach), or say whether one would (DeleteExpense's ways): Slice.pointedAt. */
const TAKES_ROWS = new Set<Command["type"]>(["MoveBill", "AnswerMerge", "CloseExpense", "MoveAttach", "UndoAttach", "DeleteExpense"]);
/**
 * Slice.pointedAt for these Bills: each another row still points at, and by what (a Bill split off it or its leftover, a
 * document parked as the same file, a copy merged into it or paid back into it), so the core decides, never the database.
 */
async function pointedAtOf(tx: NodePgDatabase | Tx, ids: readonly string[]): Promise<PointedAt[]> {
  if (!ids.length) return [];
  const { rows } = await tx.execute<PointedAt>(sql`
    select ${bills.fromBillId} as "billId", 'split' as by from ${bills} where ${inArray(bills.fromBillId, [...ids])} and ${bills.fromBillId} <> ${bills.id}
    union select ${bills.mergedInto}, 'merged' from ${bills} where ${inArray(bills.mergedInto, [...ids])}
    union select ${bills.paidBackInto}, 'paid_back' from ${bills} where ${inArray(bills.paidBackInto, [...ids])}
    union select ${documentProblems.billId}, 'parked' from ${documentProblems} where ${inArray(documentProblems.billId, [...ids])}`);
  return rows;
}
async function loadSlice(tx: Tx, actor: Actor, command: Command): Promise<Slice> {
  const [count, expenseIds, claimIds = [], picking] = await touches(tx, command);
  // Keys come from Postgres's uuidv7() (ADR 0005), fetched first so the audit rows can name them.
  const { rows } = await tx.execute<{ id: string }>(sql`select uuidv7() as id from generate_series(1, ${count})`);
  // Every command loads its Expenses' documents, so decide sees each one any command moves (documentJobs) and no command
  // can move one it never loaded: one indexed read.
  const loaded = await loadExpenses(tx, actor, expenseIds, { withDocuments: true, withDeleted: command.type === "UndoDeleteExpense" || command.type === "ReadNewerFile" || command.type === "RemovePart" });
  const expenses = Object.fromEntries(loaded.map((e) => [e.state.id, e.state]));
  const side = await paybackSide(tx, actor, command);
  if (side && !own(expenses, side.expenseId)) for (const e of await loadExpenses(tx, actor, [side.expenseId], { everyones: true })) expenses[e.state.id] = e.state;
  // Another Claimant's first copy of the document's file, on their draft, with its draft and that draft's Bills (D3).
  const firstCopies = command.type === "LogDocument" ? await firstCopiesOf(tx, actor, command) : [];
  for (const e of await loadExpenses(tx, actor, firstCopies.map((c) => c.expenseId), { everyones: true })) expenses[e.state.id] = e.state;
  const across = !!side || firstCopies.length > 0;
  // UndoMarkAsPayback gives back the Orderer the latest mark recorded (its was), read from the audit log (D2), never the request.
  const marked = command.type === "UndoMarkAsPayback" ? own(expenses, command.expenseId) : undefined;
  if (marked) {
    const [mark] = await tx.select({ payload: auditLog.payload }).from(auditLog).where(and(eq(auditLog.event, "MarkedAsPayback"), eq(auditLog.entityId, marked.id))).orderBy(desc(auditLog.id)).limit(1);
    expenses[marked.id] = { ...marked, paybackWas: (mark?.payload as { was?: string | null } | undefined)?.was ?? null };
  }
  // A document's Expenses (its candidates, the entry it is added to) load before the Claims, so every draft any command can
  // take a line off is loaded with all its Bills and the core removes one left empty (D3), whoever's it is.
  const document = command.type === "LogDocument" ? await documentSlice(tx, actor, command) : undefined;
  for (const e of document?.loaded ?? []) expenses[e.state.id] = e.state;
  // The team list for the commands that name or link a Person, with the payment's Claimant's payee kinds.
  // A plain LogExpense or LogNoBillEntry names no Person: only a payback's payee does, or the entry's Ordered by.
  const needsPeople = PEOPLE.has(command.type) && !((command.type === "LogExpense" || command.type === "LogNoBillEntry") && !command.payback && !("orderedBy" in command && command.orderedBy));
  const people = needsPeople ? await peopleOf(tx, command.type === "CorrectExpense" || command.type === "MarkAsPayback" ? own(expenses, command.expenseId)?.claimantId : actor.claimantId) : undefined;
  // Who else holds each of the Actor's Bills (an answer: the offered Bill), read under the locks; nothing else of theirs (PB4).
  const peers =
    NEEDS_PEERS.has(command.type)
      ? await peersOf(tx, loaded.flatMap((e) => e.state.bills.map((b) => b.id)))
      : command.type === "AnswerPaybackLink" && side
        ? await peersOf(tx, [side.billId])
        : undefined;
  // The Claims it names, those holding its Bills, and where it may put Bills on a draft (billsOntoDraft), every draft of
  // their Claimant: at most one per Fund (C3)...
  // The other side of a Payback link brings its own Claims and their drafts' Bills, all its owner's and so locked (D5).
  const wanted = [...new Set([...claimIds.filter(isUuid), ...Object.values(expenses).flatMap((e) => e.bills.flatMap((b) => b.claimId ?? []))])];
  const adding = billsOntoDraft(command, expenses);
  const fundDraft =
    adding && loaded.length
      ? and(eq(claims.status, "draft"), inArray(claims.claimantId, loaded.map((e) => e.state.claimantId)))
      : undefined;
  const claimRows =
    wanted.length || fundDraft ? await tx.select().from(claims).where(and(or(wanted.length ? inArray(claims.id, wanted) : undefined, fundDraft), across ? undefined : claimScope(actor))) : [];
  // ...and every Bill on each of those drafts, so the core sees when one is left with none (D3), and on each Claim it
  // names (its lines). All are its owner's, so locked.
  const drafts = claimRows.filter((c) => c.status === "draft" || claimIds.includes(c.id)).map((c) => c.id);
  const rest = (await expensesOn(tx, drafts)).filter((id) => !own(expenses, id));
  if (rest.length) for (const e of await loadExpenses(tx, actor, rest, { everyones: across })) expenses[e.state.id] = e.state;
  const claimStates = Object.fromEntries(
    claimRows.map((c): [string, ClaimState] => [c.id, claimStateOf(c)]),
  );
  // SubmitClaim asks the guard again for every Bill on the draft: the last safety net (owner money rule).
  const submitting = command.type === "SubmitClaim" ? Object.values(expenses).flatMap((e) => e.bills.filter((b) => b.claimId === command.claimId).map((b) => b.id)) : [];
  const guard = adding?.length
    ? await duplicatesOf(tx, Object.values(expenses), adding)
    : submitting.length
      ? await duplicatesOf(tx, Object.values(expenses), submitting)
      : command.type === "CorrectBill" || command.type === "ReviseExtraction"
      ? await duplicatesOf(tx, Object.values(expenses).map((e) => (command.type === "CorrectBill" ? corrected(e, command) : corrected(e, revisionOf(e, command), command))), [command.billId])
      : command.type === "ReadNewerFile"
        ? await duplicatesOf(tx, Object.values(expenses).map((e) => asNewerFile(e, command)), [command.billId])
        : undefined;
  // What the Expense's Claimant may link it to: a new one is the Actor's, and goes where the Actor's prompt preselects
  // when it names neither; a corrected one stays its owner's (an admin's included).
  let links: Links | undefined;
  if (command.type === "LogDocument" && document) {
    links = await linksFor(tx, actor.claimantId, { paymentMethodId: command.paymentMethodId }, await preselectedOf(tx, actor));
    // "Add a bill" on an entry on a Draft Claim gives a Claim line its number and seller: the guard runs on it (entryAttached).
    const named = document.namedExpense ? own(expenses, document.namedExpense) : undefined;
    const onto = entryAttached(named, command);
    // An admin's say-so on this document (owner P5a) is the bill's as read, for the match it was said for (never on the
    // admin's own document): the guard lifts only those lines.
    const said = document.differentBy && document.differentBy !== actor.claimantId && document.differentFor ? { differentBy: document.differentBy, differentFor: document.differentFor } : {};
    const entryGuard = named && onto ? await duplicatesOf(tx, [{ ...named, bills: named.bills.map((b) => (b.id === onto.id ? { ...onto, ...said } : b)) }], [onto.id]) : undefined;
    const lifted = onto && entryGuard?.lifted[onto.id];
    const mine = onto && entryGuard?.ownLines[onto.id];
    const pair = (lines: readonly string[]): DifferentFor | undefined => (onto?.billNo && onto.amount ? { billNo: onto.billNo, paise: onto.amount.paise, lines } : undefined);
    return {
      newIds: rows.map((r) => r.id),
      expenses,
      claims: claimStates,
      links,
      ...(people && { people }),
      aliases: document.aliases,
      candidates: document.candidates,
      linked: document.linked,
      namedExpense: document.namedExpense,
      ...(document.joinedPart && { joinedPart: document.joinedPart }),
      namedNotMine: document.namedNotMine,
      ...(lifted && { differentBy: document.differentBy, lifted: pair(lifted) }),
      ...(mine && { refusedFor: pair(mine) }),
      ...(document.sameFile && { sameFile: document.sameFile }),
      ...(document.orderOn && { orderOn: document.orderOn }),
      ...(firstCopies.length && { firstCopies: firstCopies.map((c) => c.billId) }),
      ...(entryGuard && { duplicates: entryGuard.duplicates, whose: entryGuard.whose }),
    };
  }
  if (command.type === "LogExpense" || command.type === "LogNoBillEntry") {
    links = await linksFor(tx, actor.claimantId, command, await preselectedOf(tx, actor));
  } else if (command.type === "CorrectExpense") {
    const owner = own(expenses, command.expenseId)?.claimantId;
    if (owner) links = await linksFor(tx, owner, command);
  } else if (command.type === "AddPart" || command.type === "CorrectPart") {
    // A part's method is its payment's Claimant's own, its day up to their today.
    const owner = command.type === "AddPart" ? own(expenses, command.expenseId)?.claimantId : Object.values(expenses).find((e) => e.parts?.some((p) => p.id === command.partId))?.claimantId;
    if (owner) links = await linksFor(tx, owner, { paymentMethodId: "paymentMethodId" in command ? command.paymentMethodId : undefined });
  } else if (command.type === "UndoAttach" || command.type === "RemovePart") {
    // The document's own invoice-only Expense, or a removed part's payment of its own, goes where Intake would put it: its
    // owner's preselected Fund and Purpose.
    const owner = Object.values(expenses).find((e) => (command.type === "UndoAttach" ? e.bills.some((b) => b.id === command.billId) : e.parts?.some((p) => p.id === command.partId)))?.claimantId;
    if (owner) links = { ...NO_LINKS, fallback: await preselectedOf(tx, { claimantId: owner, roles: ["claimant"], via: "intake" }) };
  } else if (command.type === "DetachBill") {
    // The new Expense's paid-on is the Bill's date: judged in its owner's zone, as a Payment is.
    const owner = Object.values(expenses).find((e) => e.bills.some((b) => b.id === command.billId))?.claimantId;
    if (owner) links = { ...NO_LINKS, timeZone: await zoneOf(tx, owner) };
  }
  // "Same thing" answers an open Possible duplicate only (duplicate-guard "Resolving a warning"): the pair must warn now.
  const warned =
    command.type === "KeepWhich" ? (await openWarnings(tx)).warnings.some((w) => pairKey(w.billId, w.otherId) === pairKey(command.billId, command.otherId)) : undefined;
  // A same file twice Notice is acknowledged on the Bill that holds the file (loaded, so scoped, above).
  const sameFileNotices =
    command.type === "AcknowledgeNotice" && command.paperlessId !== undefined && isUuid(command.billId)
      ? (await tx.select({ id: documentProblems.paperlessId }).from(documentProblems).where(and(eq(documentProblems.billId, command.billId), documentProblems.notice))).map((r) => r.id)
      : undefined;
  // Another Claimant's "different bills" Notice on this Bill, for that pair (owner, 28 Dec): its own Claimant is the one told.
  const ack = command.type === "AcknowledgeNotice" && command.pair !== undefined ? command : undefined;
  const toldOf = ack && Object.values(expenses).find((e) => e.bills.some((b) => b.id === ack.billId));
  const saidDifferent = ack ? !!toldOf && (await saidDifferentTo(tx, toldOf.claimantId, ack.billId)).some((r) => r.pair === ack.pair) : undefined;
  // Delete: the documents Intake parked as the same file as one of its Bills, taken in once it is gone. Its Undo: a live Bill
  // of its Claimant that holds one of its Bills' files now.
  const deleting = command.type === "DeleteExpense" ? own(expenses, command.expenseId) : undefined;
  const parked = deleting?.bills.length
    ? (await tx.select({ id: documentProblems.paperlessId }).from(documentProblems).where(inArray(documentProblems.billId, deleting.bills.map((b) => b.id))).orderBy(documentProblems.paperlessId)).map((r) => r.id)
    : undefined;
  const restoring = command.type === "UndoDeleteExpense" ? own(expenses, command.expenseId) : undefined;
  // "Use the newer file", and its read: a live Bill of its Claimant's that already holds the newer file (the same-file rule).
  const usingId = command.type === "UseNewerFile" || command.type === "ReadNewerFile" ? command.billId : undefined;
  const using = usingId ? Object.values(expenses).find((e) => e.bills.some((b) => b.id === usingId && b.newer)) : undefined;
  const newerFile = using?.bills.find((b) => b.id === usingId)?.newer?.checksum;
  const sameFile = restoring ? await heldElsewhere(tx, restoring) : using && newerFile ? await fileHolder(tx, using.claimantId, newerFile) : undefined;
  const holders = picking?.map((h) => ({ billId: h.id, claimantId: h.claimantId }));
  // Any command may end a Bill or change its total, number or file, which ends any pick of it (picksEnded): the copies
  // passed over for its Expenses' Bills.
  const passedOver = await passedOverOf(tx, Object.keys(expenses));
  const pointedAt = TAKES_ROWS.has(command.type) ? await pointedAtOf(tx, Object.values(expenses).flatMap((e) => e.bills.map((b) => b.id))) : undefined;
  const learner = !LEARNS.has(command.type) ? undefined : "billId" in command ? Object.values(expenses).find((e) => e.bills.some((b) => b.id === command.billId))?.claimantId : "expenseId" in command ? own(expenses, command.expenseId)?.claimantId : undefined;
  const aliases = learner ? await aliasesOf(tx, learner) : undefined;
  return { ...(aliases && { aliases }), newIds: rows.map((r) => r.id), expenses, claims: claimStates, ...(warned !== undefined && { warned }), ...(sameFileNotices && { sameFileNotices }), ...(saidDifferent !== undefined && { saidDifferent }), ...(parked?.length && { parked }), ...(sameFile && { sameFile }), ...(pointedAt?.length && { pointedAt }), ...(links && { links }), ...(people && { people }), ...(peers && { peers }), ...(holders && { holders }), ...(passedOver?.length && { passedOver }), ...(side && { partner: side.billId }), ...(guard && { duplicates: guard.duplicates, whose: guard.whose }) };
}

/**
 * The Expense as a CorrectBill would leave the Bill, for the duplicate guard: its new number and amount while it is on a
 * Claim (off one, the guard runs when it goes on, so the Bill is given no number and skipped). A malformed value is the
 * core's to refuse, never a query's.
 */
const corrected = (expense: ExpenseState, command: CorrectBill, reading?: ReviseExtraction): ExpenseState => ({
  ...expense,
  bills: expense.bills.map((b) => {
    if (b.id !== command.billId) return b;
    if (!b.claimId) return { ...b, billNo: null };
    const billNo = command.billNo === null || typeof command.billNo === "string" ? command.billNo : b.billNo;
    return { ...b, billNo, amount: isPayment(command.amount) ? command.amount! : b.amount, ...(reading && revisedSeller(b, reading)) };
  }),
});

/**
 * The Expense as a ReadNewerFile would leave the Bill, for the duplicate guard: the values read, as a new bill's (nothing
 * confirmed), with its number whether or not it is on a Claim, so a bill already claimed is refused when read (core.ts).
 */
const asNewerFile = (expense: ExpenseState, command: ReadNewerFile): ExpenseState => ({
  ...expense,
  bills: expense.bills.map((b) => {
    if (b.id !== command.billId) return b;
    const reading: ReviseExtraction = { ...command, type: "ReviseExtraction" };
    const r = revision({ ...b, confirmed: [] }, reading);
    return { ...b, billNo: typeof r.billNo === "string" ? r.billNo : b.billNo, amount: isPayment(r.amount) ? r.amount! : b.amount, ...revisedSeller({ ...b, confirmed: [] }, reading) };
  }),
});

/** What a ReviseExtraction would apply to this Expense's Bill (none of it when the Bill is elsewhere). */
const revisionOf = (expense: ExpenseState, command: ReviseExtraction): CorrectBill => {
  const bill = expense.bills.find((b) => b.id === command.billId);
  return bill ? revision(bill, command) : { type: "CorrectBill", billId: command.billId };
};

/** A Claim's figures as stored: submitted-on, reimbursed-on and the amount received; null until then. */
const claimFigures = (row: typeof claims.$inferSelect) => ({
  submittedOn: row.submittedOn,
  reimbursedOn: row.reimbursedOn,
  received: money(row.receivedPaise, row.currency),
});

/** A Claim row as the core sees it. */
const claimStateOf = (row: typeof claims.$inferSelect): ClaimState => ({
  id: row.id,
  claimantId: row.claimantId,
  fundId: row.fundId,
  status: row.status as ClaimStatus, // the claims_status check keeps it one of these
  name: row.name,
  formDigest: row.formDigest,
});

/**
 * The duplicate guard's part of Claim eligibility (claims "Claim eligibility of Bills"), across all Claimants: a Ledger line
 * the number rules block on, another Claimant's live Bill they block on or that holds the same file (owner Q10, 13 Dec
 * 2026; no Payback link exists yet, so every such Bill is unlinked), or any other live Bill they block on that is on a Claim or going on one in this command, the Claimant's
 * own included (duplicate-guard "Block rules": another Bill of any Claimant). Only "block" refuses: a "warn" is a
 * Possible duplicate attention item, read on its own (duplicates.ts). Unscoped on purpose (design D6); only which rule matched
 * leaves here, and, when the first block is another Claimant's Ledger line or Bill, that Claimant's name only (whose; design
 * blocked_duplicate{claimedBy}): already claimed (a Ledger line, or a Bill on a submitted Claim), else held.
 */
// ponytail: two reads per call, whatever the Bills: every live Bill they could match (liveBillsLike: a numbered one of the
// same amount, or one holding the same file) and the Ledger lines of their amounts; heldTwice judges each pair here. A
// stored normalised number with an index if the Ledger outgrows that. A Bill's seller is its GSTIN and name (maySameSeller:
// the same by either); a Ledger line's is unknown (it stores none). This guard is stricter than the bills_on_claim_number
// constraint behind it (design D5), which reads one key per seller (billSeller) and so misses a GSTIN on one side only.
// The Claimant's own same file is refused at attach (documentSlice); the Amazon shipment rule (sameShipment) waits for
// Amazon picks (tasks 5.2). A colleague's copy merged into a Payback, a copy merged by "Same thing" and a Bill left on a
// closed duplicate block nothing (anyoneHoldsFile).
// Each group is the Bills one command would put on a Claim together (on_claim counts the others going on with it).
async function duplicatesOf(q: NodePgDatabase | Tx, loaded: readonly ExpenseState[], ...groups: (readonly string[])[]) {
  const out: Record<string, Duplicate[]> = {};
  const whose: Record<string, Whose> = {};
  // Per Bill: the Ledger lines a say-so lifted (lifted), and its owner's own lines that still block (ownLines).
  const lifted: Record<string, string[]> = {};
  const ownLines: Record<string, string[]> = {};
  const grouped = new Set(groups.flat());
  const asked = loaded.flatMap((expense) =>
    expense.bills
      .filter((b) => grouped.has(b.id))
      .map((bill) => ({ expense, lift: saidDifferent(bill) ? bill.differentFor!.lines : [], share: bill.share?.paise ?? null, pickedInstead: bill.pickedInstead ?? null, held: { id: bill.id, claimantId: expense.claimantId, billNo: bill.billNo, paise: bill.amount?.paise ?? null, seller: { vendor: bill.vendor, gstin: bill.gstin }, checksum: bill.checksum ?? null } satisfies Held })),
  );
  if (!asked.length) return { duplicates: out, whose, lifted, ownLines };
  const amounts = [...new Set(asked.flatMap(({ held }) => (held.billNo !== null && held.paise !== null ? [held.paise] : [])))];
  const lines = amounts.length
    ? await q
        .select({ id: ledgerLines.id, billNo: ledgerLines.billNo, paise: ledgerLines.amountPaise, claimantId: ledgerLines.claimantId, name: claimantsTable.name })
        .from(ledgerLines)
        .leftJoin(claimantsTable, eq(claimantsTable.id, ledgerLines.claimantId))
        .where(and(inArray(ledgerLines.amountPaise, amounts), isNotNull(ledgerLines.billNo)))
    : [];
  const near = await liveBillsLike(q, asked.map((a) => a.held));
  const heldTwiceWith = heldTwiceAmong(near);
  const linesOf = Map.groupBy(lines, (l) => l.paise);
  for (const group of groups) {
    const inGroup = new Set(group);
    for (const { expense, share, pickedInstead, held, lift } of asked.filter((a) => inGroup.has(a.held.id))) {
      const { billNo, paise } = held;
      const matched = billNo === null || paise === null ? [] : (linesOf.get(paise) ?? []).filter((l) => compareBills({ billNo, paise, seller: held.seller }, { billNo: l.billNo, paise: l.paise, seller: null }) === "block");
      // An admin said it is a different bill from the one already claimed that it matches (owner P5a): the lines it was
      // said for block no more while it has the number and amount said for (saidDifferent); every other line still does.
      // Only the bill's own Claimant's lines are ever lifted: a say-so that outlived a wait (its document's owner since
      // changed in paperless) never lifts another person's claimed bill (final verify of round 4).
      const isOwn = (l: { claimantId: string }) => l.claimantId === expense.claimantId;
      const liftable = (l: { id: string; claimantId: string }) => lift.includes(l.id) && isOwn(l);
      const ledger = matched.filter((l) => !liftable(l));
      if (matched.length > ledger.length) lifted[held.id] = matched.filter(liftable).map((l) => l.id).sort();
      // Every own line it matches, the lifted ones too: a say-so then covers them all, so a line added between a refusal
      // and its re-take never makes the say-so and the refusal take turns. Sorted: one match, one record (noteDocument).
      if (ledger.some(isOwn)) ownLines[held.id] = matched.filter(isOwn).map((l) => l.id).sort();
      const others = heldTwiceWith(held);
      const across = others.filter((o) => o.claimantId !== expense.claimantId);
      // Several people paid it (owner N18): every holder's share said and together within the bill, so each claims their
      // own and no other holder's copy, on a Claim or not, blocks it. Never against a copy an admin picked: it claims the
      // whole bill, so a holder who arrives after the pick is blocked as shared, and the picked copy by none of them.
      const byShares = across.length > 0 && !across.some((o) => o.picked) && sharesFit([{ share, paise: held.paise }, ...across]);
      const pickedHere = near.some((o) => o.id === held.id && o.picked);
      // An admin picked another holder to claim it (owner N19): never claimed, whatever else matches.
      const picked = pickedInstead ? others.find((o) => o.id === pickedInstead) : undefined;
      const found: Duplicate[] = [
        ...(pickedInstead ? (["picked"] as const) : []),
        ...(ledger.length ? (["ledger"] as const) : []),
        ...(across.length && !byShares && !pickedHere ? (["shared"] as const) : []),
        ...(others.some((o) => (o.claimId !== null || inGroup.has(o.id)) && !(byShares && o.claimantId !== expense.claimantId)) ? (["on_claim"] as const) : []),
      ];
      if (found.length) out[held.id] = found;
      // The first block's other Claimant, by name only: their Ledger line (imported history or a reimbursed Claim's) is
      // claimed; their Bill is claimed once on a submitted Claim, else held. The Claimant's own line names no one.
      const theirs = others.filter((o) => o.claimantId !== expense.claimantId && o.name);
      const claimed = theirs.find((o) => o.submitted);
      if (picked?.name) whose[held.id] = { claimedBy: picked.name };
      else if (ledger.length) {
        const name = ledger.some((l) => l.claimantId === expense.claimantId) ? null : ledger.find((l) => l.name)?.name;
        if (name) whose[held.id] = { claimedBy: name };
      } else if (claimed) whose[held.id] = { claimedBy: claimed.name! };
      else if (theirs[0]) whose[held.id] = { heldBy: theirs[0].name! };
    }
  }
  return { duplicates: out, whose, lifted, ownLines };
}

/** An admin's "It's a different bill" (owner P5a) holds while the Bill has the number and amount it was said for. */
const saidDifferent = (bill: BillState) => !!bill.differentBy && bill.differentFor?.billNo === bill.billNo && bill.differentFor.paise === bill.amount?.paise;

/**
 * What the duplicate guard blocks each Bill of every Fund's File on, asked as filing that File asks it: duplicatesOf on
 * the Bills its CreateClaim would send (Ready to file's billIds), as loadSlice does. Those are the Bills fileBlock passes
 * before the guard, less what the guard blocks; leaving those out lifts no block on the rest, since a block only lifts
 * as Bills leave (on_claim counts the others going on), so one question per Fund gives filing's answer.
 *
 * Asked for every Claimant shown at once (an admin's Everyone view): one File per Claimant and Fund, in one duplicatesOf,
 * whose answer for a Bill reads only its own group, so it is each Claimant's answer.
 *
 * ponytail: each Claimant gets their own slice because fileBlock finds a Bill by scanning it, Bills × Expenses per
 * Claimant; index the slice by Bill id if one Claimant's books grow that large.
 */
async function fileBlockers(q: NodePgDatabase, claimants: readonly (readonly ExpenseState[])[]) {
  const groups = claimants.flatMap((loaded) => {
    const slice = { newIds: [], expenses: Object.fromEntries(loaded.map((e) => [e.id, e])) };
    const ready = loaded.flatMap((e) => e.bills.filter((b) => fileBlock(slice, b.id) === null).map((b) => ({ fundId: e.fundId, billId: b.id })));
    return [...Map.groupBy(ready, (r) => r.fundId).values().map((g) => g.map((r) => r.billId))];
  });
  const found = await duplicatesOf(q, claimants.flat(), ...groups);
  return { blockers: found.duplicates, whose: found.whose };
}

/**
 * LogDocument's slice (design D5: Matching decides under the Claimant's lock): every open Expense of the Actor's, with
 * Matching's view of each (CandidateExpense), whether the document is taken already, and the Expense its Expense ID names.
 * A payment's reference also finds the Actor's Expense that already holds it, open or not: the same reference is the same
 * Payment (document-intake "Same reference means same Payment"), so a settled one takes the proof rather than a twin.
 */
// ponytail: loads all of the Actor's open Expenses for each document; narrow by amount and date window if it slows.
async function documentSlice(tx: Tx, actor: Actor, command: LogDocument) {
  const [taken] = await tx.select({ id: documents.paperlessId }).from(documents).where(eq(documents.paperlessId, command.paperlessId));
  const mine = and(eq(expenses.claimantId, actor.claimantId), live); // a deleted Expense matches nothing
  const named = command.read.expenseId?.trim();
  const namedRow = await namedExpenseOf(tx, actor, command);
  const ref = command.read.type === "payment" ? command.read.upiRef?.trim() : undefined;
  const order = command.read.type === "bill" ? command.read.orderRef?.trim() : undefined;
  // An Expense closed as a duplicate stands for the one kept (KeepWhich), and a payment that became a part (partOf) for the
  // payment it is a part of, the screenshot going to that part (joinedPart): the reference goes there. A joined go's order
  // number goes to its payment the same way (a live Expense's own is matched as its orderRef already).
  const referenced =
    ref || order
      ? await tx
          .select({ id: sql<string>`coalesce(${paymentParts.expenseId}, ${expenses.duplicateOf}, ${expenses.id})`, partId: paymentParts.id })
          .from(expenses)
          .leftJoin(paymentParts, eq(paymentParts.fromExpenseId, expenses.id))
          .where(
            and(
              eq(expenses.claimantId, actor.claimantId),
              or(live, isNotNull(paymentParts.id)),
              eq(expenses.draft, false),
              ref
                ? or(eq(expenses.upiRef, ref), inArray(expenses.id, tx.select({ id: documents.expenseId }).from(documents).where(eq(documents.upiRef, ref))))
                : and(isNotNull(paymentParts.id), eq(expenses.orderRef, order!)),
            ),
          )
      : [];
  const openIds = await tx
    .select({ id: expenses.id })
    .from(expenses)
    .where(and(mine, isNull(expenses.closedReason), eq(expenses.draft, false), isNull(expenses.paidBackBy), isNull(expenses.duplicateOf)));
  const namedLive = namedRow?.live ? namedRow : undefined;
  const ids = [...new Set([...openIds, ...referenced, ...(namedLive ? [namedLive] : [])].map((r) => r.id))];
  const loaded = await loadExpenses(tx, actor, ids, { withDocuments: true }); // which parts already have a screenshot (goFor)
  const open = new Set(openIds.map((r) => r.id));
  const isReferenced = (id: string) => referenced.some((r) => r.id === id);
  // A reference finds a settled payment too (it takes the proof); a bill goes only on an open one, as by its own order number.
  const matchable = loaded.filter((e) => (ref && isReferenced(e.state.id)) || (open.has(e.state.id) && deriveExpense(e.state).status === "open"));
  const matchableIds = matchable.map((e) => e.state.id);
  const proofs = matchableIds.length ? await tx.select().from(documents).where(inArray(documents.expenseId, matchableIds)).orderBy(documents.createdAt) : [];
  // An order confirmation is no payment proof (invoice-first, Q7 29 Dec): a payment logged from its invoice stays waiting for
  // its screenshot, which still finds it. The proof says what it is (paysFor), never its reading.
  const paid = proofs.filter((p) => paysFor({ order: p.orderConfirmation }));
  // Each joined go's shops (vendor and payee), on the part it became: a screenshot paid to one is paid for that part only.
  const goShops = matchableIds.length
    ? await tx
        .select({ partId: paymentParts.id, vendor: expenses.vendor, payee: expenses.payee })
        .from(paymentParts)
        .innerJoin(expenses, eq(expenses.id, paymentParts.fromExpenseId))
        .where(and(eq(paymentParts.claimantId, actor.claimantId), eq(expenses.claimantId, actor.claimantId), inArray(paymentParts.expenseId, matchableIds)))
    : [];
  const aliases = await aliasesOf(tx, actor.claimantId);
  const candidates = matchable.map(({ row, state }): CandidateExpense => {
    const own = paid.filter((p) => p.expenseId === row.id);
    const noRef = own.filter((p) => !p.upiRef);
    return {
      id: row.id,
      kind: state.kind ?? "shop",
      paidOn: row.paidOn,
      payment: state.amount,
      openAmount: coverable(state), // what a bill can still cover; a blank amount matches no bill
      payee: row.payee,
      vendor: row.vendor,
      payeeStandsFor: standsFor(aliases, row.payee),
      orderRef: order && isReferenced(row.id) ? order : row.orderRef, // the joined go's, when the bill names it
      payback: row.payback,
      invoiceOnly: row.source === "document" && own.length === 0,
      upiRefs: [...new Set([row.upiRef, ...own.map((p) => p.upiRef), ...(ref && isReferenced(row.id) ? [ref] : [])].filter((r): r is string => !!r))],
      proofReceivedAt: noRef.length ? noRef[noRef.length - 1]!.createdAt.toISOString() : null,
      waitingParts: partsOf(state).flatMap((p) => {
        if (!p.id || !p.amount || !p.paidOn || p.proofs.length) return [];
        const shops = goShops.flatMap((g) => (g.partId === p.id ? [g.vendor, g.payee].filter((s): s is string => !!s) : []));
        return [{ id: p.id, amount: p.amount, paidOn: p.paidOn, ...(shops.length && { shops }) }];
      }),
    };
  });
  const sameFile = command.read.type === "bill" && command.checksum ? await fileHolder(tx, actor.claimantId, command.checksum) : undefined;
  // The same order confirmation under another Paperless number (Q2, 29 Dec): the payment already holding that file, by Reference.
  const [orderHeld] =
    command.read.type === "order" && command.checksum
      ? await tx
          .select({ reference: expenses.reference })
          .from(documents)
          .innerJoin(expenses, eq(expenses.id, documents.expenseId))
          .where(and(eq(expenses.claimantId, actor.claimantId), holdsOrder, eq(documents.checksum, command.checksum.toLowerCase()), ne(documents.paperlessId, command.paperlessId)))
          .limit(1)
      : [];
  const [said] = await tx.select({ by: documentProblems.differentBy, for: documentProblems.differentFor }).from(documentProblems).where(eq(documentProblems.paperlessId, command.paperlessId));
  const joinedPart = (ref && referenced.find((r) => r.partId)?.partId) || undefined; // a screenshot's part; a bill goes on the payment
  return { loaded, aliases, candidates, linked: !!taken, joinedPart, namedExpense: namedLive?.id ?? null, namedNotMine: !!named && !namedRow, sameFile, orderOn: orderHeld?.reference, differentBy: said?.by ?? undefined, differentFor: said?.for ?? undefined };
}

/**
 * For LogDocument of a bill: another Claimant's live Bills on a Draft Claim the guard holds twice with it (heldTwice): its
 * file by checksum, and for "Add a bill" onto the Claimant's entry on a draft, its number too, as the entry's guard reads
 * it (entryAttached), so a match by number alone takes the first copy off as a file match does. With their Expense and
 * Claimant. Read before the lock for whose locks, and again under them for the slice (the core's sameFileOff).
 */
async function firstCopiesOf(q: Tx, actor: Actor, command: LogDocument) {
  if (command.read?.type !== "bill") return [];
  const row = await namedExpenseOf(q, actor, command);
  const onto = row?.live ? entryAttached((await loadExpenses(q, actor, [row.id]))[0]?.state, command) : undefined;
  const incoming: Incoming = {
    ...(onto && { id: onto.id }),
    claimantId: actor.claimantId,
    billNo: onto?.billNo ?? null,
    paise: onto?.amount?.paise ?? null,
    seller: onto ? { vendor: onto.vendor ?? null, gstin: onto.gstin ?? null } : null,
    checksum: typeof command.checksum === "string" ? command.checksum.toLowerCase() : null,
  };
  return (await liveBillsLike(q, [incoming]))
    .filter((o) => o.claimantId !== actor.claimantId && o.claimId !== null && !o.submitted && heldTwice(incoming, o))
    .map((o) => ({ billId: o.id, expenseId: o.expenseId, claimantId: o.claimantId }))
    .sort((a, b) => (a.billId < b.billId ? -1 : 1));
}

/**
 * The Claimant's Expense the document's Expense ID (an id or a Reference) names, with whether it is live. Read deleted or
 * not: the Claimant's own deleted Expense is named as absent, so neither matched nor "isn't one of yours".
 */
async function namedExpenseOf(q: Tx, actor: Actor, command: LogDocument) {
  const named = command.read.expenseId?.trim();
  if (!named) return undefined;
  const [row] = await q
    .select({ id: expenses.id, live: sql<boolean>`${live}` })
    .from(expenses)
    .where(and(eq(expenses.claimantId, actor.claimantId), isUuid(named) ? eq(expenses.id, named) : eq(expenses.reference, named)));
  return row;
}

/**
 * duplicate-guard "Same file": the Claimant's Bill that holds a file with this checksum (uploaderHoldsFile), if any, or their
 * copy on an Expense paid back by a colleague's Payback: the Payback's Bill holds it for the guard (PB2), yet it is still
 * the Claimant's own file, so a second upload of it is refused, never a new Bill held twice with the Payback. Only the
 * Claimant's own: another Claimant's copy is taken in and held by two, the shared block and the Payback prompt (owner Q10,
 * 13 Dec 2026; duplicatesOf, sharedBills).
 */
async function fileHolder(q: NodePgDatabase | Tx, claimantId: string, checksum: string) {
  const [row] = await q
    .select({ id: bills.id })
    .from(documents)
    .innerJoin(bills, eq(bills.paperlessId, documents.paperlessId))
    .innerJoin(expenses, eq(expenses.id, bills.expenseId))
    .where(and(eq(expenses.claimantId, claimantId), eq(documents.checksum, checksum.toLowerCase()), uploaderHoldsFile))
    .limit(1);
  return row?.id;
}

/** A live Bill of this Expense's Claimant, none of its own, holding a file one of its Bills holds (UndoDeleteExpense). */
async function heldElsewhere(tx: Tx, expense: ExpenseState) {
  const ids = expense.bills.flatMap((b) => b.paperlessId ?? []);
  if (!ids.length) return undefined;
  const files = await tx.select({ checksum: documents.checksum }).from(documents).where(and(inArray(documents.paperlessId, ids), isNotNull(documents.checksum)));
  for (const { checksum } of files) {
    const holder = await fileHolder(tx, expense.claimantId, checksum!);
    if (holder) return holder;
  }
  return undefined;
}

/** The jobs on this Claimant's own documents (each SetTags' Expense, Bill or Claim, as the state has it): what a colleague is shown. */
export function ownJobs(state: Slice, jobs: readonly Job[], claimantId: string): Job[] {
  const ownerOf = (job: Job) => {
    if (job.name === "nudge.logged") return job.data.claimantId;
    if (job.name !== "paperless.setTags") return undefined;
    const data = job.data;
    if ("claimId" in data) return state.claims?.[data.claimId]?.claimantId;
    if ("billId" in data) return Object.values(state.expenses).find((e) => e.bills.some((b) => b.id === data.billId))?.claimantId;
    if (!("expenseId" in data)) return Object.values(state.expenses).find((e) => e.proofs?.some((p) => p.paperlessId === data.paperlessId))?.claimantId;
    return state.expenses[data.expenseId]?.claimantId;
  };
  return jobs.filter((j) => ownerOf(j) === claimantId);
}

/** The Fund, Purpose and Payment method the command names, if the Expense's Claimant has them (else absent: not_found), and the default. */
async function linksFor(tx: Tx, claimantId: string, command: Pick<LogExpense, "fundId" | "purposeId" | "paymentMethodId">, fallback = NO_LINKS.fallback): Promise<Links> {
  const [fund] = isUuid(command.fundId)
    ? await tx.select({ id: fundsTable.id }).from(fundsTable).where(and(eq(fundsTable.id, command.fundId), visible({ claimantId })))
    : [];
  const [purpose] = isUuid(command.purposeId)
    ? await tx.select().from(purposes).where(and(eq(purposes.id, command.purposeId), eq(purposes.claimantId, claimantId)))
    : [];
  // The Expense's Claimant's own, an admin's correction included: never the admin's.
  const [method] = isUuid(command.paymentMethodId)
    ? await tx
        .select({ id: paymentMethods.id, archived: paymentMethods.archived })
        .from(paymentMethods)
        .where(and(eq(paymentMethods.id, command.paymentMethodId), eq(paymentMethods.claimantId, claimantId)))
    : [];
  return {
    funds: fund ? { [fund.id]: true } : {},
    purposes: purpose ? { [purpose.id]: { fundId: purpose.fundId } } : {},
    paymentMethods: method ? { [method.id]: { archived: method.archived } } : {},
    fallback,
    timeZone: await zoneOf(tx, claimantId),
  };
}

/** Their "today" is in their zone; a Claimant with no row (Books tests' Actors) has the default. */
async function zoneOf(tx: NodePgDatabase | Tx, claimantId: string): Promise<string> {
  const [zone] = await tx.select({ timeZone: claimantsTable.timeZone }).from(claimantsTable).where(eq(claimantsTable.id, claimantId));
  return zone?.timeZone ?? DEFAULT_TIME_ZONE;
}

/**
 * Whose items and lists a viewer reads (owner M4): their own by default; "everyone" widens an admin by session to every
 * Claimant's and changes nothing for anyone else.
 */
export type View = "own" | "everyone";
const viewer = (actor: Actor, view: View): Actor => (view === "everyone" ? actor : { ...actor, roles: actor.roles.filter((r) => r !== "admin") });

/**
 * What Reminders reads (design §8 "attentionSnapshot"): one snapshot per Claimant in the viewer's scope, in the order their
 * first Expense, Claim or record was made, with that Claimant's zone, and every id's Reference (a Claim's: its label).
 * ponytail: loads all of the view's Expenses on each read (an admin's Everyone view: every Claimant's) in one `inArray`, which Postgres caps
 * at 65,535 ids. Narrow to open ones, or page, before that or if it slows.
 */
async function attentionSnapshots(q: NodePgDatabase, actor: Actor, view: View) {
  actor = viewer(actor, view);
  const ids = (await q.select({ id: expenses.id }).from(expenses).where(scope(actor))).map((r) => r.id);
  const loaded = (await loadExpenses(q, actor, ids)).sort((a, b) => (a.state.id < b.state.id ? -1 : 1));
  const claimRows = await q.select().from(claims).where(claimScope(actor)).orderBy(claims.id);
  const references = new Map<string, string>();
  for (const { row, bills: billRows, refunds: refundRows } of loaded) for (const x of [row, ...billRows, ...refundRows]) references.set(x.id, x.reference);
  for (const r of claimRows) references.set(r.id, claimLabel(r.name));
  const claimantIds = [...new Set([...loaded.map((e) => e.state.claimantId), ...claimRows.map((r) => r.claimantId)])];
  const zones = new Map(
    claimantIds.length ? (await q.select({ id: claimantsTable.id, timeZone: claimantsTable.timeZone }).from(claimantsTable).where(inArray(claimantsTable.id, claimantIds))).map((r) => [r.id, r.timeZone]) : [],
  );
  const loadedOf = Map.groupBy(loaded, (e) => e.state.claimantId);
  const claimsOf = Map.groupBy(claimRows, (r) => r.claimantId);
  const snapshots = claimantIds.map((claimantId) => {
    const snapshot: AttentionSnapshot = {
      expenses: (loadedOf.get(claimantId) ?? []).map((e): AttentionExpense => ({ ...e.state, refunds: e.refunds, loggedAt: e.row.createdAt })),
      claims: (claimsOf.get(claimantId) ?? []).map((r) => ({ ...claimStateOf(r), submittedOn: r.submittedOn })),
    };
    return { claimantId, zone: zones.get(claimantId) ?? DEFAULT_TIME_ZONE, snapshot };
  });
  return { snapshots, claimRows, referenceOf: (id: string) => references.get(id)! };
}
type Snapshots = Awaited<ReturnType<typeof attentionSnapshots>>;

/**
 * A newer file's item as the Claimant reads it (NEWER_FILE_WORDS): the bill, what to do, and its choices; one Dues did
 * not use has only "Keep the first file", which clears it. referenceOf: the other Bill a same-file refusal names.
 */
function newerFileItem(item: Extract<AttentionItem, { rule: "newer_file" }>, claimantId: string, reference: string, referenceOf: (id: string) => string | undefined) {
  const bill = billWords(reference, item.amount);
  if (item.refused) {
    const other = item.refused.billId ? referenceOf(item.refused.billId) : undefined;
    const text = NEWER_FILE_WORDS.refused(item.refused.why, other === undefined ? undefined : `bill ${other}`);
    return { ...item, claimantId, reference, title: NEWER_FILE_WORDS.refusedTitle(bill), text, choices: [NEWER_FILE_WORDS.keep] as const };
  }
  const text = item.claim !== "none" ? NEWER_FILE_WORDS[item.claim]() : item.offDraft ? NEWER_FILE_WORDS.offDraft(bill) : NEWER_FILE_WORDS.none(bill);
  return { ...item, claimantId, reference, title: NEWER_FILE_WORDS.title(bill), text, choices: [NEWER_FILE_WORDS.use, NEWER_FILE_WORDS.keep] as const };
}

/** What each rule's item is about: the id whose Reference it carries. A new rule must name one here. */
const SUBJECT = {
  draft_waiting: "expenseId",
  goods_late: "billId",
  refund_owed: "refundId",
  invoice_waiting: "expenseId",
  mismatch: "expenseId",
  check_match: "billId",
  couldnt_read: "expenseId",
  same_payment: "expenseId",
  claim_unpaid: "claimId",
  possible_duplicate: "billId",
  link_as_payback: "billId",
  paid_you_back: "billId",
  newer_file: "billId",
  shared_returned: "billId",
} as const satisfies { [R in Exclude<AttentionItem["rule"], "needs_description">]: keyof Extract<AttentionItem, { rule: R }> };
const subjectOf = (item: Exclude<AttentionItem, { rule: "needs_description" }>) => (item as Record<string, unknown>)[SUBJECT[item.rule]] as string;

/** The Expenses holding Bills on these Claims. Unscoped, as expenseOf: loadExpenses applies the Actor's scope next. */
async function expensesOn(q: NodePgDatabase | Tx, claimIds: readonly string[]) {
  const wanted = claimIds.filter(isUuid);
  if (!wanted.length) return [];
  return (await q.selectDistinct({ id: bills.expenseId }).from(bills).where(inArray(bills.claimId, wanted))).map((r) => r.id);
}

// Unscoped on purpose: loadExpenses applies the Actor's scope next, so another Claimant's Bill or Refund loads nothing.
async function expenseOf(tx: Tx, table: typeof bills | typeof refunds, id: string) {
  if (!isUuid(id)) return [];
  return (await tx.select({ id: table.expenseId }).from(table).where(eq(table.id, id))).map((r) => r.id);
}

/**
 * PickWhoClaims' other holders (owner N19): every live copy another Claimant holds of the picked Bill (heldTwice), and
 * every copy passed over for it or for the copy picked before it, with that copy, so picking again moves the pick.
 * Unscoped on purpose (design D6): only an admin's pick reaches them.
 */
async function holdersOf(tx: Tx, billId: string) {
  if (!isUuid(billId)) return [];
  const [picked] = await tx
    .select({ id: bills.id, claimantId: expenses.claimantId, billNo: bills.billNo, paise: bills.amountPaise, seller: sellerColumns, checksum: documents.checksum, pickedInstead: bills.pickedInstead })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .leftJoin(documents, eq(documents.paperlessId, bills.paperlessId))
    .where(and(eq(bills.id, billId), live));
  if (!picked) return [];
  const held = heldTwiceAmong(await liveBillsLike(tx, [picked]))(picked).filter((b) => b.claimantId !== picked.claimantId);
  const anchors = [picked.id, ...(picked.pickedInstead ? [picked.pickedInstead] : [])];
  const passed = await tx
    .select({ id: bills.id, expenseId: bills.expenseId, claimantId: expenses.claimantId })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .where(and(or(inArray(bills.pickedInstead, anchors), inArray(bills.id, anchors)), live));
  const all = [...held.map((b) => ({ id: b.id, expenseId: b.expenseId, claimantId: b.claimantId })), ...passed].filter((b) => b.id !== picked.id);
  return [...new Map(all.map((b) => [b.id, b])).values()];
}

/**
 * Who holds a bill, for "Choose who claims" (everyone spec 25 Dec): the copy named and every other holder's (holdersOf), A to Z
 * by name, each with its payment's Reference and that payment's bills (the words of a pick name them), and the copy chosen now.
 * you: the copy is the asking admin's own (owner E2, 28 Dec 2026). Null with fewer than two people. Unscoped and writes no
 * Read row: only an admin's read reaches it.
 */
async function holdersWith(tx: Tx, billId: string, me: string) {
  if (!isUuid(billId)) return null;
  const ids = [billId, ...(await holdersOf(tx, billId)).map((h) => h.id)];
  const copies = await tx
    .select({ billId: bills.id, reference: bills.reference, pickedInstead: bills.pickedInstead, expenseId: bills.expenseId, payment: expenses.reference, claimantId: expenses.claimantId, name: claimantsTable.name, email: claimantsTable.email })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .innerJoin(claimantsTable, eq(claimantsTable.id, expenses.claimantId))
    .where(and(inArray(bills.id, ids), live));
  if (new Set(copies.map((c) => c.claimantId)).size < 2) return null;
  const all = await tx
    .select({ id: bills.id, expenseId: bills.expenseId, reference: bills.reference, paise: bills.amountPaise, currency: bills.currency })
    .from(bills)
    .where(inArray(bills.expenseId, [...new Set(copies.map((c) => c.expenseId))]));
  return {
    chosen: copies.find((c) => copies.some((o) => o.pickedInstead === c.billId))?.billId ?? null,
    holders: copies
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.email.localeCompare(b.email))
      .map(({ pickedInstead: _p, email: _e, ...c }) => ({ ...c, you: c.claimantId === me, bills: all.filter((b) => b.expenseId === c.expenseId).map((b) => ({ id: b.id, reference: b.reference, amount: money(b.paise, b.currency) })) })),
  };
}

/** The live copies passed over for a Bill of these Expenses (BillPassedOver), each with its Claimant. Unscoped (design D6). */
async function passedOverOf(tx: Tx, expenseIds: readonly string[]) {
  const ids = expenseIds.filter(isUuid);
  if (!ids.length) return [];
  const picked = alias(bills, "picked_bills");
  const rows = await tx
    .select({ billId: bills.id, expenseId: bills.expenseId, claimantId: expenses.claimantId, pickedBillId: bills.pickedInstead })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .innerJoin(picked, eq(picked.id, bills.pickedInstead))
    .where(and(inArray(picked.expenseId, ids), live));
  return rows.map((r) => ({ ...r, pickedBillId: r.pickedBillId! }));
}

/**
 * What a Bill's Claim line reads, for every read model that shows it: the amount less partial Refunds claimed net (O4) and
 * the part a line Claimed without a bill already claims (N17), with its remark.
 */
const claimLine = (expense: ExpenseState, billId: string) => {
  const { amount, remark } = claimable(expense, billId);
  return { claimable: amount, claimRemark: remark };
};

/** An event would change a Claimant whose lock is not held (an admin moved the Bill after the owners were read): rerun. */
class OwnersMoved extends Error {}

/**
 * The audit entry's owner: the Claimant an event names (a Claim's), else of the Expense it
 * changes (a moved Bill belongs where it lands).
 */
const ownerOfEvent = (slice: Slice, event: Event) =>
  "claimantId" in event ? event.claimantId : slice.expenses["expenseId" in event ? event.expenseId : event.toExpenseId]!.claimantId;

type Entity = "expense" | "bill" | "refund" | "claim";
function entityOf(event: Event): [Entity, string] {
  if (isClaimEvent(event)) return ["claim", event.claimId];
  switch (event.type) {
    case "BillReimbursed":
      return ["bill", event.billId];
    case "ExpenseLogged":
    case "PaymentProofAttached":
    case "OrderRefSaved":
    case "ExpenseCorrected":
    case "ExpenseClosed":
    case "ExpenseDeleted":
    case "ExpenseRestored":
    case "PaymentLeftWithoutBill":
    case "SentLineDiffers":
    case "ClaimedOnSentLine":
    case "SharedBillReturned":
    case "ExpenseRemainderWrittenOff":
    case "SmallWriteOffWithdrawn":
    case "PaybackLinked":
    case "PaybackLinkUndone":
    case "MarkedAsPayback":
    case "PaybackMarkUndone":
    case "ExpenseClosedAsDuplicate":
    case "DuplicateReopened":
    case "OrderRefCleared":
    case "SamePaymentDeclined":
    case "MergeAnswered":
    case "PartAdded":
    case "PartCorrected":
    case "PartRemoved":
    case "PersonAdded":
    case "PersonLinked":
    case "PayeeKindSet":
    case "PayeeAliasLearned":
      return ["expense", event.expenseId];
    case "ProofMovedFromDuplicate":
    case "ProofMoveFromDuplicateUndone":
    case "OrderConfirmationMoved":
    case "OrderConfirmationMoveUndone":
      return ["expense", event.toExpenseId];
    case "AutoAttached":
    case "NoticeAcknowledged":
    case "DocumentUnlinked":
    case "BillDocumentDetached":
    case "NewerFileFound":
    case "NewerFileUsed":
    case "NewerFileKept":
    case "NewerFileRead":
    case "NewerFileRefused":
    case "DifferentBillAdded":
      return ["bill", event.billId];
    case "BillMovedFromDuplicate":
    case "BillMoveFromDuplicateUndone":
    case "BillMergedAsDuplicate":
    case "BillMergeAsDuplicateUndone":
      return ["bill", event.billId];
    case "PaybackOffered":
    case "PaybackOfferCleared":
    case "BillFileNamed":
    case "BillShareSet":
    case "PickedToClaim":
    case "BillPassedOver":
    case "PickEnded":
    case "BillMerged":
    case "BillMergeUndone":
    case "DocumentKept":
    case "DocumentReturned":
      return ["bill", event.billId];
    case "BillAdded":
    case "BillDocumentAttached":
    case "BillMoved":
    case "ExpectedBillReduced":
    case "ExpectedBillIncreased":
    case "BillRemovedFromClaim":
    case "BillCancelled":
    case "BillCorrected":
    case "DiffersConfirmed":
    case "FieldsConfirmed":
    case "FieldsUnconfirmed":
    case "CheckRaised":
    case "CheckCleared":
    case "ExpectedBillClosedOut":
    case "ExpectedBillReopened":
    case "RemainderWrittenOff":
    case "RemainderWriteOffWithdrawn":
    case "BillWithdrawn":
    case "BillAddedToClaim":
    case "BillLeftOnClaim":
    case "PaidMoreSent":
    case "CoverSent":
    case "DraftLineChanged":
      return ["bill", event.billId];
    case "RefundExpected":
    case "RefundReceived":
    case "RefundWrittenOff":
    case "RefundWithdrawn":
    case "RefundClaimedNet":
      return ["refund", event.refundId];
  }
}

function stateOf(slice: Slice, entity: Entity, id: string): ExpenseStatus | BillStatus | RefundStatus | ClaimStatus | null {
  if (entity === "claim") return slice.claims?.[id]?.status ?? null;
  if (entity === "expense") {
    const expense = slice.expenses[id];
    return expense ? deriveExpense(expense).status : null;
  }
  if (entity === "refund") {
    const refund = Object.values(slice.expenses).flatMap((e) => e.refunds).find((r) => r.id === id);
    return refund ? deriveRefund(refund) : null;
  }
  for (const expense of Object.values(slice.expenses)) {
    const bill = expense.bills.find((b) => b.id === id);
    if (bill) return deriveBill(bill);
  }
  return null;
}

/**
 * The admin's one item while the bill reader is signed out (owner H3, 14 Dec 2026). dues-claude-login is a root command
 * on the Dues host (deploy/host/bootstrap.sh), so whoever runs the server signs it in, not any admin.
 */
export const READER_SIGNED_OUT = {
  title: "The bill reader is signed out",
  text: "No documents are read until it is signed in again: whoever runs the Dues server runs dues-claude-login on it, and the documents that waited are then read.",
} as const;
/** Intake's reason for a document that waits on a signed-out reader (read.ts couldnt_read); the sweep marks it QUEUED. */
const SIGNED_OUT = "signed_out";
const QUEUED = "queued";
/** What an admin reads for a document waiting on the reader, signed out or queued by the sweep: never the raw codes. */
export const WAITING_TO_BE_READ = "Waiting to be read";

/**
 * The note on a document whose Expense ID is not one of its Claimant's. ponytail: stored as these words, not a code, since
 * rows already hold them; documentNote reads it as a code all the same.
 */
export const NAMED_NOT_MINE = "Expense ID on the bill isn't one of yours";

/** Why Intake parked a document (intake.ts take): nothing was created from it. */
export type ParkedReason = "no_owner" | "owner_no_email" | "unknown_owner" | "owner_email_shared" | "not_found" | "paperless_unavailable" | "too_big";
/** A LogDocument refusal as Intake stores it: its reason, with the field or the duplicate guard's blocker when it has one. */
export type RefusedReason = Rejected["reason"] | `${Rejected["reason"]}: ${string}`;
/**
 * Every reason Intake or Books stores in document_problems (reason is text: no migration). same_file: the same file twice,
 * its holding Bill in bill_id (rows from before 15 Dec 2026 say "same file as <Reference>"; bill_id decides, not the text).
 */
export type DocumentReason = typeof SIGNED_OUT | typeof QUEUED | ParkedReason | HandoverReason | "failed" | "same_file" | typeof NAMED_NOT_MINE | RefusedReason;
/**
 * A bill a person added from Dues (owner P2 = A, 28 Dec 2026) that Dues sent to Paperless but could not make theirs there:
 * Paperless refused the change of owner (refused), no Paperless user has their email (no_user) or several do
 * (email_shared), or it failed another way (failed). Noted with that person by Add the bill; Intake notes "failed",
 * with no one, for a document Dues' own account still owns.
 */
export type HandoverReason = "handover_refused" | "handover_no_user" | "handover_email_shared" | "handover_failed";
/** Intake's reasons about a document's owner: while Dues still owns a bill it is handing over, these are not the news. */
const OWNER_REASONS: readonly ParkedReason[] = ["no_owner", "owner_no_email", "unknown_owner", "owner_email_shared"];
const HANDOVER_REASONS: readonly HandoverReason[] = ["handover_refused", "handover_no_user", "handover_email_shared", "handover_failed"];

/** LogDocument's refusals of an order confirmation that matches no payment, or two (core.ts orderConfirmation), as Intake stores them. */
const NO_PAYMENT = "not_found: order";
const TWO_PAYMENTS = "blocked_check: order";
/** Its refusal as the same file as a payment's order confirmation, followed by that payment's Reference (core.ts orderConfirmation). */
const ORDER_ON = "blocked_duplicate: order ";
/** That refusal read once the payment is gone (deleted or closed: no longer holding): never stored, so it never names it. */
const ORDER_GONE = "order_gone";
/** The one rule for a payment still holding its order confirmation against a second copy (orderOn): live and not closed. */
/** A payment that still holds an order confirmation: not deleted, not closed. One rule, for the guard and for Everyone's note. */
const holdsOrderOf = (t: { deletedAt: AnyPgColumn; closedReason: AnyPgColumn }) => and(isNull(t.deletedAt), isNull(t.closedReason));
const holdsOrder = holdsOrderOf(expenses);
/**
 * Who acts on a document Dues will not take again by itself: a fix in Dues re-takes nothing until the document is sent
 * again, by the admin's Send again on this note (Everyone) or the same root command on the Dues host (scripts/intake-resend.ts,
 * deploy/README.md, for operators). A fix in paperless is picked up by itself once its workflow also fires on Document
 * Updated (owner P4, FUNCTIONAL §5); until then Send again is the way. The note names the button, never the command (r2).
 */
export const WHOEVER_RUNS_DUES = "whoever runs the Dues server";
/** What that person types, as root in /opt/dues on the host, followed by the paperless document's number. */
export const RESEND_COMMAND = "docker compose --env-file .image.env exec worker bun intake-resend.js";
const RESEND = "choose Send again";
/** How long Intake keeps asking an unavailable paperless before it parks the document (PAPERLESS_RETRY), in whole hours. */
const PAPERLESS_HOURS = Math.round(((PAPERLESS_RETRY.attempts - 1) * PAPERLESS_RETRY.afterMs) / 3_600_000);
const BAD_AMOUNT = (id: number) => `The bill reader read an amount Dues can't use, so Dues didn't log it, and Dues can't log a bill by hand yet. To have it read again, ${RESEND}.`;
const NOT_TWICE = `Nothing to do if it is that bill; if it is a different one, ${WHOEVER_RUNS_DUES} looks into it.`;
/**
 * The admin's words for each reason with words of its own (owner N1, 15 Dec 2026: "give correct and clear information
 * always"): what is true now, and what fixes it and who acts, or that nothing is needed. Never the code. Keyed by the
 * stored codes, so a code renamed in DocumentReason fails the typecheck here.
 */
const DOCUMENT_WORDS: { readonly [R in ParkedReason | HandoverReason | "failed" | typeof NO_PAYMENT | typeof TWO_PAYMENTS | `validation: ${"amount" | "total"}` | `blocked_duplicate: ${Exclude<Duplicate, "file">}` | typeof ORDER_GONE]: (id: number, name: string | null) => string } = {
  // Each fix ends in the resend, which takes it in once its owner is the person (a resend while Dues owns it changes nothing).
  handover_refused: (id, name) =>
    `Dues sent it to Paperless for ${name ?? "its owner"}, but Paperless didn't let Dues make it theirs. Set its owner in Paperless to ${name ?? "the person who paid"}, then ${RESEND}. So it doesn't happen again, give Dues' Paperless account permission to change owners.`,
  handover_no_user: (id, name) =>
    `No Paperless user has ${name ? `${name}'s` : "its owner's"} email, so Dues couldn't make it theirs there. Make one with that email, set it as this document's owner, then ${RESEND}.`,
  handover_email_shared: (id, name) =>
    `More than one Paperless user has ${name ? `${name}'s` : "its owner's"} email, so Dues couldn't tell which is theirs. Give each Paperless user their own email, set ${name ? `${name}'s` : "the right one"} as this document's owner, then ${RESEND}.`,
  handover_failed: (id, name) => `Dues sent it to Paperless for ${name ?? "its owner"}, but couldn't make it theirs there. Set its owner in Paperless to ${name ?? "the person who paid"}, then ${RESEND}.`,
  no_owner: (id) => `It has no owner in Paperless. Set its owner to the person who paid, then ${RESEND}.`,
  owner_no_email: (id) => `Its owner in Paperless has no email, so Dues can't tell who they are. A Paperless admin adds the email they sign in to Dues with to their Paperless user, then ${RESEND}.`,
  // A Claimant exists only once they sign in with the claimant role (claimants.ts openSession), which sets their email.
  unknown_owner: (id) => `Its owner's email in Paperless matches no one in Dues. The owner signs in to Dues once with that email (given access to Dues first, if they have none), or set its owner to someone who has; then ${RESEND}.`,
  // Each sign-in sets the Claimant's email from their sign-in account (openSession).
  owner_email_shared: (id) =>
    `Its owner's email in Paperless belongs to more than one person in Dues, so Dues can't tell whose it is. Whoever manages Dues sign-in gives each person their own email, and anyone whose email changed signs in to Dues once; then ${RESEND}.`,
  // paperless answers not found for a document the service account may not see (tasks 3.13), as for a deleted one.
  not_found: (id) => `Paperless says there is no such document. If it was deleted, nothing to do. If not, Dues' Paperless account isn't allowed to see it: a Paperless admin gives that account access, then ${RESEND}.`,
  // It ends when a smaller file is taken in: one added to this document as a new version is downloaded (the newest) and
  // read on the next call, which Paperless makes by itself once its "Document Updated" trigger is on (owner P4).
  too_big: (id, name) =>
    `Its file is over ${MAX_MB} MB, the most Dues reads, so Dues didn't read it. ${name ?? "Its owner"} adds a smaller copy (a lighter scan or photo) to this same document in Paperless as a new version; if Dues hasn't added it within a few minutes, ${RESEND}. This note goes once Dues adds it.`,
  // An order confirmation is only ever Payment proof (SPEC-people §4); one matching no payment logs none (owner Q4 open).
  [NO_PAYMENT]: (id, name) =>
    `It is an order confirmation, and no payment of ${name ? `${name}'s` : "its owner's"} matches it (amount, date and shop, or its order number), so Dues didn't add it. Once its payment is in Dues, ${RESEND}.`,
  [TWO_PAYMENTS]: (id, name) =>
    `It is an order confirmation, and two payments of ${name ? `${name}'s` : "its owner's"} fit it (amount, date and shop), so Dues didn't guess which and didn't add it. Once one of them has its order number, ${RESEND}.`,
  // The payment holding the same file went (#126 fix round 1, P2): this copy is no longer the same money twice.
  [ORDER_GONE]: () => `It is an order confirmation whose same file was on another payment, so Dues didn't add it. That payment is gone now (deleted or closed), so ${RESEND} and Dues adds it to the payment it fits.`,
  paperless_unavailable: (id) => `Dues couldn't reach Paperless for about ${PAPERLESS_HOURS} hours and stopped trying. Once Paperless works, ${RESEND}.`,
  // The dead job keeps the error 60 days (whyNotTaken); the worker's log has its kind only.
  failed: (id) =>
    `Dues hit an error adding it, still after every retry, and stopped trying. Whoever runs the Dues server reads the error (kept 60 days) with: ${RESEND_COMMAND} ${id} why and fixes its cause; then ${RESEND}.`,
  // isPayment refused what was read. ponytail: Intake passes only a rupee total above zero (valuesOf, parseRupees), so
  // these come only if that changes; a second read that differs logs the bill with its amount blank, for its owner.
  "validation: amount": BAD_AMOUNT,
  "validation: total": BAD_AMOUNT,
  // LogDocument refuses a duplicate only on the bill an Expense ID puts on an entry on a Claim (core.ts logDocument), and
  // only the Claimant's own copy: another Claimant's is taken. Blocks are near-certain matches (duplicate-guard).
  "blocked_duplicate: ledger": () => `Dues didn't add it: its number and amount match a bill already claimed before, so it would be claimed twice. Nothing to do if it is that bill. If it is a different bill, choose “${DIFFERENT_BILL_WORDS.action}”.`,
  "blocked_duplicate: on_claim": () => `Dues didn't add it: its number and amount match another bill of its owner's already on a claim, so it would be claimed twice. ${NOT_TWICE}`,
  "blocked_duplicate: shared": () => `Dues didn't add it: its number and amount match a bill someone else in Dues already has. ${NOT_TWICE}`,
  // picked comes only from a bill an admin chose another holder for (owner N19). Intake's new bills carry no pick, so this is a safety net.
  "blocked_duplicate: picked": () => `Dues didn't add it: an admin chose another person to claim this bill, so it isn't claimed here. Nothing to do.`,
};

/** Whether a note's words end in sending the document again (an admin's Send again, the resend command): a near-certain duplicate's never. */
export const resends = (reason: string) => Object.hasOwn(DOCUMENT_WORDS, reason) && !reason.startsWith("blocked_duplicate:");

/** "bill B-12 (₹640.00)": a bill as the words name it, its amount after it when it has one (WORDS-22dec rules 1, 5). */
const MAX_MB = MAX_BYTES / 1024 / 1024;
const billWords = (reference: string, amount: Money | null) => (amount ? `bill ${reference} (${formatRupees(amount)})` : `bill ${reference}`);
const capital = (words: string) => words[0]!.toUpperCase() + words.slice(1);

/**
 * The words for a newer file of a Bill's document (owner P13, N11; WORDS-22dec rules: the bill and the next step first, an
 * ending that says what to do), by where the Bill is (reminders newer_file), and for one Dues did not use (refused). An
 * admin's line for one on a sent Claim, or not used, names the person. bill: billWords.
 */
export const NEWER_FILE_WORDS = {
  title: (bill: string) => `${capital(bill)} has a newer file in Paperless`,
  none: (bill: string) => `Use the newer file, or keep the first file. Until you choose, ${bill} can't go on a claim.`,
  offDraft: (bill: string) => `It came off your next claim. Use the newer file, or keep the first file. Until you choose, ${bill} can't go on a claim.`,
  submitted: () => "It's on a claim you've sent, so the first file stays on it. To use the newer file, take that claim back first; or keep the first file.",
  reimbursed: () => "It's on a claim that has been paid, so the first file stays. Keep the first file to clear this.",
  use: "Use the newer file",
  keep: "Keep the first file",
  refusedTitle: (bill: string) => `${capital(bill)} keeps its first file`,
  /** other: the bill that already holds the newer file (same_file), when Dues can name it. */
  refused: (why: NewerFileRefusal["why"], other?: string) =>
    why === "too_big"
      ? `Dues didn't use the newer file: it is over ${MAX_MB} MB, the most Dues reads. The first file stays. To use a smaller copy, add it to the same document in Paperless as a new version; or choose "Keep the first file" to clear this.`
      : `${why === "same_file" ? `Dues didn't use the newer file: it is the same file as ${other ?? "another bill"}, already in Dues.` : "Dues didn't use the newer file: its number and amount match a bill already claimed, so it would be claimed twice."} The first file stays. Choose "Keep the first file" to clear this.`,
  admin: (bill: string, paperlessId: number, name: string) => ({
    title: `Newer file for ${name}'s ${bill}`,
    text: `${name}'s ${bill} is on a claim already sent, so Dues keeps the first file on it and didn't swap in the newer file of Paperless document #${paperlessId}. ${name} is told. Nothing for you to do.`,
  }),
  adminRefused: (bill: string, paperlessId: number, name: string, why: NewerFileRefusal["why"]) => ({
    title: `Newer file not used for ${name}'s ${bill}`,
    text: `Dues didn't use the newer file of Paperless document #${paperlessId} for ${name}'s ${bill}: ${why === "same_file" ? `it is the same file as another of ${name}'s bills` : why === "too_big" ? `it is over ${MAX_MB} MB, the most Dues reads` : "its number and amount match a bill already claimed"}. The first file stays, and ${name} is told. Nothing for you to do.`,
  }),
} as const;

/**
 * "It's a different bill: add it" (owner P5a, 22 Dec 2026; WORDS-22dec): an admin's action on a document refused because
 * its number and amount match a bill its owner already claimed. changes: what it does, listed before confirm; done: what
 * it did, after (rule 7). notice: what its owner reads once it is added, naming the admin.
 */
/** Another Claimant said a pair with the person's bill is different bills (owner, 28 Dec): who, by name only (PB4), and the bill of theirs. */
export const SAID_DIFFERENT_WORDS = {
  title: "Different bills",
  text: (name: string, reference: string) => `${name} said your bill ${reference} and a bill of theirs are different bills. Dues stopped asking about them. If they are the same, tell an admin.`,
};

export const DIFFERENT_BILL_WORDS = {
  action: "It's a different bill: add it",
  changes: (paperlessId: number, name: string) => [
    `Dues adds Paperless document #${paperlessId} to ${name}'s bill, though its number and amount match a bill ${name} already claimed.`,
    `${name} is told you said it's a different bill, and your name is kept with it.`,
  ],
  done: (paperlessId: number, name: string) => [
    `Dues started adding Paperless document #${paperlessId} to ${name}'s bill, though its number and amount match a bill ${name} already claimed.`,
    `Your name was kept with it, and ${name} is told once it is added.`,
  ],
  notice: (bill: string, admin: string) => ({
    title: `${capital(bill)} was added`,
    text: `Its number and amount match a bill you already claimed, but ${admin} said it's a different bill, so Dues added it. Nothing for you to do.`,
  }),
} as const;
/** The only refusal "It's a different bill: add it" answers: the Claimant's own copy of a bill already claimed (the Ledger). */
const CLAIMED_BEFORE: DocumentReason = "blocked_duplicate: ledger";

/**
 * A document_problems row as an admin reads it. heldBy: the same file twice, the Bill that holds it (its Reference). name:
 * the person Intake took it to be, when known.
 */
export function documentNote({ paperlessId, reason, heldBy, name = null }: { paperlessId: number; reason: string; heldBy: { reference: string; released: boolean } | null; name?: string | null }) {
  const doc = `Paperless document #${paperlessId}`;
  if (reason === SIGNED_OUT || reason === QUEUED) return { title: WAITING_TO_BE_READ, text: `${doc} is waiting for the bill reader; nothing to do, Dues adds it once it is read.` };
  // DeleteExpense queued its intake job (core.ts "held no longer"): the document is taken on that job. Until then the delete
  // can be undone (UndoDeleteExpense), and the file is held again.
  if (heldBy?.released)
    return { title: "Being added", text: `The expense holding bill ${heldBy.reference}, the same file, was deleted (its owner can still undo that), so Dues is adding ${doc} now; nothing to do.` };
  if (heldBy) return { title: `Same file as bill ${heldBy.reference}`, text: `${doc} is the same file as bill ${heldBy.reference}, already in Dues, so it wasn't added twice; nothing to do, its owner was told in Dues.` };
  // The same order confirmation twice (Q2, 29 Dec): the payment holding it, by Reference, stored with the refusal.
  const orderOn = reason.startsWith(ORDER_ON) ? reason.slice(ORDER_ON.length) : null;
  if (orderOn) return { title: `Couldn't add ${doc}`, text: `This order confirmation is already on ${orderOn}. Nothing for you to do.` };
  if (reason === NAMED_NOT_MINE)
    return { title: `Check ${doc}`, text: "Dues added it, but its Expense ID field names no expense of its owner's, so Dues ignored that field and matched it as usual; check it went to the right expense." };
  const words = Object.hasOwn(DOCUMENT_WORDS, reason) ? DOCUMENT_WORDS[reason as keyof typeof DOCUMENT_WORDS](paperlessId, name) : `Dues couldn't add it: ${WHOEVER_RUNS_DUES} looks into it.`;
  return { title: `Couldn't add ${doc}`, text: words };
}

/**
 * A note on a paperless document for an admin (document_problems: its latest reason). unlessTaken: only while no Bill or
 * Expense has it (a late job's note never lands on a document already logged). heldBy: the same file twice, the Bill that
 * holds the file, whose Claimant gets a Notice: raised once per holding Bill, so a repeat after it was acknowledged stays quiet.
 */
async function noteDocument(q: NodePgDatabase | Tx, paperlessId: number, reason: DocumentReason, at: Date, { unlessTaken = false, heldBy = null as string | null, claimantId = null as string | null, differentFor = undefined as DifferentFor | null | undefined } = {}) {
  // An admin's say-so (different_by) stands only for the match it was said for: a refusal noted for another match (or
  // none: differentFor null) ends it. A note that judged no match (differentFor undefined: waiting for the reader,
  // parked, failed, the same file) keeps both, so the say-so holds when the document is taken again.
  const judged = differentFor !== undefined;
  await q.execute(sql`
    insert into ${documentProblems} (paperless_id, reason, updated_at, bill_id, notice, claimant_id, different_for)
    select ${paperlessId}, ${reason}, ${at.toISOString()}, ${heldBy}::uuid, ${heldBy !== null}, ${claimantId}::uuid, ${differentFor ? JSON.stringify(differentFor) : null}::jsonb
    where ${unlessTaken ? sql`not exists (select 1 from ${documents} where ${documents.paperlessId} = ${paperlessId})` : sql`true`}
    on conflict (paperless_id) do update set reason = excluded.reason, updated_at = excluded.updated_at, bill_id = excluded.bill_id,
      claimant_id = excluded.claimant_id,
      different_for = ${judged ? sql`excluded.different_for` : sql`${documentProblems}.different_for`},
      different_by = ${judged ? sql`case when ${documentProblems}.different_for = excluded.different_for then ${documentProblems}.different_by end` : sql`${documentProblems}.different_by`},
      notice = excluded.notice and (${documentProblems}.notice or ${documentProblems}.bill_id is distinct from excluded.bill_id)
    where not (${documentProblems}.reason in (${sql.join(HANDOVER_REASONS.map((r) => sql`${r}`), sql`, `)}) and excluded.claimant_id is null and excluded.reason in (${sql.join([...OWNER_REASONS, ...HANDOVER_REASONS].map((r) => sql`${r}`), sql`, `)}))`);
}

/**
 * The document is taken (documents): a repeat of it is a no-op from now on. Its Claimant is the Expense's. A document
 * unlinked earlier in the same command (DocumentUnlinked, `unlinked`) is taken anew with the file it held, so the
 * same-file rule follows it through every Move and Undo.
 */
async function takeDocument(tx: Tx, paperlessId: number, expenseId: string, link: Omit<typeof documents.$inferInsert, "paperlessId" | "claimantId" | "createdAt">, at: Date, unlinked: Unlinked) {
  const [{ claimantId }] = (await tx.select({ claimantId: expenses.claimantId }).from(expenses).where(eq(expenses.id, expenseId))) as [{ claimantId: string }];
  await tx.insert(documents).values({ paperlessId, claimantId, checksum: null, ...unlinked.get(paperlessId), ...link, createdAt: at });
  await tx.delete(documentProblems).where(eq(documentProblems.paperlessId, paperlessId)); // taken: no longer an admin's
}

/**
 * A Bill's row going while a Bill split off it or a document parked as its same file points at it (BillWithdrawn's
 * repointTo): they point at the Bill its document went to, written earlier in the command, then the row goes.
 */
async function withdrawLast(tx: Tx, billId: string, to: string) {
  await tx.update(bills).set({ fromBillId: to }).where(eq(bills.fromBillId, billId));
  await tx.update(documentProblems).set({ billId: to }).where(eq(documentProblems.billId, billId));
  await tx.delete(bills).where(eq(bills.id, billId));
}

/** One command's unlinked documents, by paperless ID: the file each held (and a newer one's state), for the attach that takes it anew. */
type Unlinked = Map<number, Pick<typeof documents.$inferInsert, "checksum" | "version" | "newer" | "setAside" | "reread">>;

async function write(tx: Tx, event: Event, at: Date, unlinked: Unlinked) {
  switch (event.type) {
    case "ClaimSubmitted":
      // The latest submission's date; the name was given at the package build and is frozen from here (claims "Claim naming").
      // The first send (never sent before: submitted-on, which a recall keeps) keeps the form's template copy; a resend never
      // replaces it, even when the first send had none (owner, 29 Dec 2026).
      await tx
        .update(claims)
        .set({ status: "submitted", submittedOn: event.submittedOn, totalPaise: event.total.paise, firstSentCopy: sql`case when ${claims.submittedOn} is null then ${claims.templateCopy} else ${claims.firstSentCopy} end` })
        .where(eq(claims.id, event.claimId));
      // Its Bills' Notices are spent by decide (NoticeAcknowledged), so a recall does not bring them back.
      return;
    case "ClaimFormAttached":
      await tx.update(claims).set({ formDigest: event.linesDigest, templateCopy: event.templates }).where(eq(claims.id, event.claimId));
      return;
    case "ClaimRecalled":
      // A draft's total is derived (D3), so the stored one goes; submitted-on stays until the resubmission (claims "Recall").
      await tx.update(claims).set({ status: "draft", totalPaise: null }).where(eq(claims.id, event.claimId));
      // Back on a draft, its Bills are claimed as their Expenses now stand (PaidMoreSent and CoverSent hold only while sent).
      await tx.update(bills).set({ sentPaidMorePaise: null, sentCoverPaise: null }).where(eq(bills.claimId, event.claimId));
      return;
    case "PaidMoreSent":
      await tx.update(bills).set({ sentPaidMorePaise: event.amount.paise }).where(eq(bills.id, event.billId));
      return;
    case "CoverSent":
      await tx.update(bills).set({ sentCoverPaise: event.amount.paise }).where(eq(bills.id, event.billId));
      return;
    case "DraftLineChanged":
    case "PaymentLeftWithoutBill":
    case "SentLineDiffers":
    case "ClaimedOnSentLine":
    case "SharedBillReturned":
      return; // a listing only: the line is derived (D3)
    case "ClaimReimbursed":
      await tx.update(claims).set({ status: "reimbursed", reimbursedOn: event.reimbursedOn, receivedPaise: event.received.paise }).where(eq(claims.id, event.claimId));
      return;
    case "BillReimbursed":
      // Its Claim line into the Ledger (D9): append-only, and once per Bill (ledger_lines_bill_id_unique).
      await tx.execute(sql`
        insert into ledger_lines (claimant_id, claim_name, bill_no, bill_date, description, amount_paise, currency, bill_id, source, created_at)
        select c.claimant_id, c.name, b.bill_no, b.bill_date, coalesce(b.description, e.what_for), ${event.amount.paise}, ${event.amount.currency}, b.id, 'claim', ${at}
        from bills b join claims c on c.id = b.claim_id join expenses e on e.id = b.expense_id
        where b.id = ${event.billId}`);
      return;
    case "ExpenseLogged":
      // No reference: the database issues it (ADR 0005).
      await tx.insert(expenses).values({
        id: event.expenseId,
        claimantId: event.claimantId,
        paidOn: event.paidOn,
        amountPaise: event.amount?.paise ?? null,
        currency: event.amount?.currency ?? "INR",
        kind: event.kind,
        payee: event.payee,
        vendor: event.vendor,
        payback: event.payback,
        orderRef: event.orderRef,
        whatFor: event.whatFor,
        fundId: event.fundId,
        purposeId: event.purposeId,
        paymentMethodId: event.paymentMethodId,
        upiRef: event.upiRef,
        notes: event.notes,
        source: event.source,
        samePaymentAs: event.samePaymentAs ?? null,
        ordererId: event.ordererId ?? null,
        payeeIsPerson: event.payeeIsPerson ?? false,
        mergeWith: event.mergeWith ? [...event.mergeWith] : null,
        createdAt: at,
      });
      return;
    case "PersonAdded":
      await tx.insert(persons).values({ id: event.personId, name: event.name, createdAt: at });
      return;
    case "PersonLinked":
      await tx.update(persons).set({ claimantId: event.claimantId }).where(eq(persons.id, event.personId));
      return;
    case "PayeeAliasLearned": {
      const claimantId = (await tx.select({ id: expenses.claimantId }).from(expenses).where(eq(expenses.id, event.expenseId)))[0]!.id;
      await tx.insert(payeeAliases).values({ claimantId, payee: payeeKey(event.payee), shop: event.shop }).onConflictDoUpdate({ target: [payeeAliases.claimantId, payeeAliases.payee], set: { shop: event.shop } });
      return;
    }
    case "PayeeKindSet": {
      const claimantId = (await tx.select({ id: expenses.claimantId }).from(expenses).where(eq(expenses.id, event.expenseId)))[0]!.id;
      const row = { claimantId, payee: payeeKey(event.payee), kind: event.kind };
      await tx.insert(payeeKinds).values(row).onConflictDoUpdate({ target: [payeeKinds.claimantId, payeeKinds.payee], set: { kind: row.kind } });
      return;
    }
    case "BillAdded":
      await tx.insert(bills).values({
        id: event.billId,
        expenseId: event.expenseId,
        kind: event.kind,
        amountPaise: event.amount?.paise ?? null,
        currency: event.amount?.currency ?? "INR",
        fulfilledOn: event.fulfilledOn,
        description: event.description,
        remarks: event.remarks,
        fromBillId: event.fromBillId,
        fromRefundId: event.fromRefundId ?? null,
        movedOff: event.movedOff ?? null,
        personAmountPaise: event.personAmount?.paise ?? null,
        billNo: event.billNo ?? null,
        billDate: event.billDate ?? null,
        paperlessId: event.paperlessId ?? null,
        vendor: event.vendor ?? null,
        gstin: event.gstin ?? null,
        createdAt: at,
      });
      if (event.paperlessId !== undefined) await takeDocument(tx, event.paperlessId, event.expenseId, { billId: event.billId }, at, unlinked);
      return;
    case "BillDocumentAttached":
      await tx
        .update(bills)
        .set({ kind: event.kind, amountPaise: event.amount?.paise ?? null, ...(event.differs && { differsFromDocument: true }), billNo: event.billNo, billDate: event.billDate, fulfilledOn: event.fulfilledOn, paperlessId: event.paperlessId, remarks: event.remarks, ...(event.vendor && { vendor: event.vendor }), ...(event.gstin && { gstin: event.gstin }), ...(event.movedOff && { movedOff: event.movedOff }) })
        .where(eq(bills.id, event.billId));
      await takeDocument(tx, event.paperlessId, event.expenseId, { billId: event.billId }, at, unlinked);
      return;
    case "PaymentProofAttached": {
      await takeDocument(tx, event.paperlessId, event.expenseId, { expenseId: event.expenseId, upiRef: event.upiRef, couldntRead: event.couldntRead, partId: event.partId ?? null, orderConfirmation: !!event.order }, at, unlinked);
      const { paidOn, paymentMethodId, payee, upiRef } = event.changes;
      if (paidOn || paymentMethodId || payee || upiRef)
        await tx
          .update(expenses)
          .set({ ...(paidOn && { paidOn: paidOn.to }), ...(paymentMethodId && { paymentMethodId: paymentMethodId.to }), ...(payee && { payee: payee.to }), ...(upiRef && { upiRef: upiRef.to }) })
          .where(eq(expenses.id, event.expenseId));
      return;
    }
    // Payment parts: the total is decide's (paid.to), never summed here.
    case "PartAdded": {
      const [{ claimantId }] = (await tx.select({ claimantId: expenses.claimantId }).from(expenses).where(eq(expenses.id, event.expenseId))) as [{ claimantId: string }];
      await tx.insert(paymentParts).values({ id: event.partId, expenseId: event.expenseId, claimantId, amountPaise: event.amount.paise, currency: event.amount.currency, paidOn: event.paidOn, paymentMethodId: event.paymentMethodId, fromExpenseId: event.fromExpenseId ?? null, createdAt: at });
      await tx.update(expenses).set({ amountPaise: event.paid.to.paise }).where(eq(expenses.id, event.expenseId));
      if (event.fromExpenseId) await tx.update(documents).set({ expenseId: event.expenseId, partId: event.partId }).where(eq(documents.expenseId, event.fromExpenseId));
      return;
    }
    case "PartCorrected": {
      const { amount, paidOn, paymentMethodId } = event.changes;
      await tx
        .update(paymentParts)
        .set({ ...(amount && { amountPaise: amount.to.paise }), ...(paidOn && { paidOn: paidOn.to }), ...(paymentMethodId && { paymentMethodId: paymentMethodId.to }) })
        .where(eq(paymentParts.id, event.partId));
      if (event.paid) await tx.update(expenses).set({ amountPaise: event.paid.to.paise }).where(eq(expenses.id, event.expenseId));
      return;
    }
    case "PartRemoved":
      if (event.toExpenseId) await tx.update(documents).set({ expenseId: event.toExpenseId, partId: null }).where(eq(documents.partId, event.partId));
      await tx.delete(paymentParts).where(eq(paymentParts.id, event.partId));
      await tx.update(expenses).set({ amountPaise: event.paid.to.paise }).where(eq(expenses.id, event.expenseId));
      return;
    case "OrderRefSaved":
    case "OrderRefCleared":
      await tx.update(expenses).set({ orderRef: event.type === "OrderRefSaved" ? event.orderRef : null }).where(eq(expenses.id, event.expenseId));
      return;
    case "SamePaymentDeclined":
      await tx.update(expenses).set({ samePaymentAs: null }).where(eq(expenses.id, event.expenseId));
      return;
    case "MergeAnswered":
      await tx.update(expenses).set({ mergeWith: null }).where(eq(expenses.id, event.expenseId));
      return;
    case "ProofMovedFromDuplicate":
    case "ProofMoveFromDuplicateUndone":
    case "OrderConfirmationMoved":
    case "OrderConfirmationMoveUndone":
      await tx.update(documents).set({ expenseId: event.toExpenseId, movedFrom: movedFromOf(event) }).where(eq(documents.paperlessId, event.paperlessId));
      return;
    case "AutoAttached":
      await tx.update(documents).set({ autoAttach: event.attach }).where(eq(documents.paperlessId, event.paperlessId));
      return;
    case "NewerFileFound":
      await tx.update(documents).set({ newer: event.newer }).where(eq(documents.paperlessId, event.paperlessId));
      return;
    case "NewerFileUsed":
      // Intake reads it next (queueAwaitingReader finds it too); the Bill holds its first file until that read is taken.
      await tx.update(documents).set({ reread: true }).where(eq(documents.paperlessId, event.paperlessId));
      return;
    case "NewerFileRead":
      // The Bill holds the newer file from now on (the same-file rule and the package read it): reviewed as a new bill's.
      await tx.update(documents).set({ checksum: event.checksum, version: event.version, newer: null, reread: false }).where(eq(documents.paperlessId, event.paperlessId));
      await tx.update(bills).set({ confirmedFields: [], differsFromDocument: false }).where(eq(bills.id, event.billId));
      return;
    case "NewerFileKept":
      await tx.update(documents).set({ setAside: event.checksum, newer: null, reread: false }).where(eq(documents.paperlessId, event.paperlessId));
      return;
    case "NewerFileRefused":
      // Set aside, as kept first; the newer file stays named, with why, until its Claimant says OK (KeepFirstFile).
      await tx
        .update(documents)
        .set({ setAside: event.checksum, reread: false, newer: sql`${documents.newer} || ${JSON.stringify({ refused: event.refused })}::jsonb` })
        .where(eq(documents.paperlessId, event.paperlessId));
      return;
    case "DifferentBillAdded":
      await tx.update(bills).set({ differentBy: event.by, differentFor: event.for, differentNotice: true }).where(eq(bills.id, event.billId));
      return;
    case "NoticeAcknowledged":
      if (event.notice === "pick") {
        await tx.update(bills).set({ pickNotice: null }).where(eq(bills.id, event.billId));
        return;
      }
      if (event.paperlessId !== undefined) {
        await tx.update(documentProblems).set({ notice: false }).where(and(eq(documentProblems.paperlessId, event.paperlessId), eq(documentProblems.billId, event.billId)));
        return;
      }
      if (event.different) {
        await tx.update(bills).set({ differentNotice: false }).where(eq(bills.id, event.billId));
        return;
      }
      if (event.pair !== undefined) return; // its audit entry is the OK (saidDifferentTo): duplicate_pairs is append-only
      await tx.update(documents).set({ autoAttach: sql`jsonb_set(${documents.autoAttach}, '{notice}', 'false')` }).where(eq(documents.billId, event.billId));
      return;
    case "DocumentUnlinked": {
      // The attach that follows takes it anew, on its new Bill, with the file it holds (takeDocument).
      const [gone] = await tx
        .delete(documents)
        .where(eq(documents.paperlessId, event.paperlessId))
        .returning({ checksum: documents.checksum, version: documents.version, newer: documents.newer, setAside: documents.setAside, reread: documents.reread });
      if (gone) unlinked.set(event.paperlessId, gone);
      return;
    }
    case "BillDocumentDetached": {
      const r = event.restored;
      await tx
        .update(bills)
        .set({ kind: r.kind, amountPaise: r.amount?.paise ?? null, billNo: r.billNo, billDate: r.billDate, fulfilledOn: r.fulfilledOn, remarks: r.remarks, vendor: r.vendor, gstin: r.gstin, paperlessId: null, differsFromDocument: false, confirmedFields: [], movedOff: null })
        .where(eq(bills.id, event.billId));
      return;
    }
    case "BillMoved": // moved on, it is no longer the kept Expense's by a Same thing
      await tx.update(bills).set({ expenseId: event.toExpenseId, movedFrom: null, homeExpenseId: event.home ?? null }).where(eq(bills.id, event.billId));
      return;
    case "ExpectedBillReduced":
    case "ExpectedBillIncreased":
      await tx.update(bills).set({ amountPaise: event.amount.paise }).where(eq(bills.id, event.billId));
      return;
    case "BillRemovedFromClaim":
      await tx.update(bills).set({ claimId: null }).where(eq(bills.id, event.billId));
      return;
    case "BillAddedToClaim":
      await tx.update(bills).set({ claimId: event.claimId }).where(eq(bills.id, event.billId));
      return;
    case "ClaimCreated":
      await tx.insert(claims).values({ id: event.claimId, claimantId: event.claimantId, fundId: event.fundId, createdAt: at });
      return;
    // Its Bills came off it first (BillRemovedFromClaim); the audit log keeps that it existed (design D2).
    case "ClaimDiscarded":
    case "DraftClaimRemoved":
      await tx.delete(claims).where(eq(claims.id, event.claimId));
      return;
    case "BillCancelled":
      await tx.update(bills).set({ cancelledAt: at, cancelReason: event.reason }).where(eq(bills.id, event.billId));
      return;
    case "BillLeftOnClaim":
      await tx.update(bills).set({ leftOnClaim: event.reason }).where(eq(bills.id, event.billId));
      return;
    case "RefundExpected":
      await tx.insert(refunds).values({
        id: event.refundId,
        expenseId: event.expenseId,
        billId: event.billId,
        amountPaise: event.amount.paise,
        currency: event.amount.currency,
        reason: event.reason,
        claimAs: event.claimAs ?? null,
        whileSent: event.whileSent ?? false,
        createdAt: at,
      });
      return;
    case "RefundReceived":
      await tx.update(refunds).set({ refundedOn: event.refundedOn, receivedPaise: event.amount.paise }).where(eq(refunds.id, event.refundId));
      return;
    case "BillCorrected": {
      const { amount, billNo, billDate, remarks, paidMoreReason, paidMoreFor, fulfilledOn, vendor, gstin } = event.changes;
      await tx
        .update(bills)
        .set({
          ...(amount && { amountPaise: amount.to?.paise ?? null }),
          ...(billNo && { billNo: billNo.to }),
          ...(billDate && { billDate: billDate.to }),
          ...(remarks && { remarks: remarks.to }),
          ...(paidMoreReason && { paidMoreReason: paidMoreReason.to }),
          ...(paidMoreFor && { paidMoreForPaise: paidMoreFor.to?.paise ?? null }),
          ...(fulfilledOn && { fulfilledOn: fulfilledOn.to }),
          ...(vendor && { vendor: vendor.to }),
          ...(gstin && { gstin: gstin.to }),
          ...(event.personAmount && { personAmountPaise: event.personAmount.paise }),
          differsFromDocument: event.differs,
        })
        .where(eq(bills.id, event.billId));
      return;
    }
    case "DiffersConfirmed":
      await tx.update(bills).set({ differsFromDocument: false }).where(eq(bills.id, event.billId));
      return;
    case "FieldsConfirmed":
      // event.fields are review fields only, none confirmed yet (decide)
      await tx.update(bills).set({ confirmedFields: sql`${bills.confirmedFields} || ${`{${event.fields.join(",")}}`}::text[]` }).where(eq(bills.id, event.billId));
      return;
    case "FieldsUnconfirmed":
      await tx.update(bills).set({ confirmedFields: sql`array(select f from unnest(${bills.confirmedFields}) f where f <> all(${`{${event.fields.join(",")}}`}::text[]))` }).where(eq(bills.id, event.billId));
      return;
    case "CheckRaised":
      await tx.update(bills).set({ couldAlsoBe: [...event.couldAlsoBe] }).where(eq(bills.id, event.billId));
      return;
    case "CheckCleared":
      await tx.update(bills).set({ couldAlsoBe: null }).where(eq(bills.id, event.billId));
      return;
    case "RefundWrittenOff":
      await tx.insert(writeOffs).values({
        expenseId: event.expenseId,
        refundId: event.refundId,
        amountPaise: event.amount.paise,
        currency: event.amount.currency,
        createdAt: at,
      });
      return;
    case "ExpectedBillClosedOut":
      await tx.update(bills).set({ cancelledAt: at, cancelReason: "cancelled", closedAs: event.choice }).where(eq(bills.id, event.billId));
      return;
    case "ExpectedBillReopened":
      await tx.update(bills).set({ cancelledAt: null, cancelReason: null, closedAs: null }).where(eq(bills.id, event.billId));
      return;
    case "RemainderWrittenOff":
      await tx.insert(writeOffs).values({
        expenseId: event.expenseId,
        billId: event.billId,
        amountPaise: event.amount.paise,
        currency: event.amount.currency,
        createdAt: at,
      });
      return;
    case "ExpenseRemainderWrittenOff":
      await tx.insert(writeOffs).values({
        expenseId: event.expenseId,
        closeReason: event.reason,
        smallWriteOff: event.small ?? false,
        amountPaise: event.amount.paise,
        currency: event.amount.currency,
        createdAt: at,
      });
      return;
    // Undo takes the row back; the audit log keeps that it existed (design D2).
    case "RemainderWriteOffWithdrawn":
      await tx.delete(writeOffs).where(eq(writeOffs.billId, event.billId));
      return;
    case "SmallWriteOffWithdrawn": {
      // The latest small write-off of the Expense: the one decide took back (ExpenseState.smallWriteOffs, oldest first).
      const [latest] = await tx
        .select({ id: writeOffs.id })
        .from(writeOffs)
        .where(and(eq(writeOffs.expenseId, event.expenseId), eq(writeOffs.smallWriteOff, true)))
        .orderBy(desc(writeOffs.id))
        .limit(1);
      await tx.delete(writeOffs).where(eq(writeOffs.id, latest!.id));
      return;
    }
    case "RefundWithdrawn":
      await tx.delete(refunds).where(eq(refunds.id, event.refundId));
      return;
    case "RefundClaimedNet":
      await tx.update(refunds).set({ claimAs: "net", whileSent: false }).where(eq(refunds.id, event.refundId));
      return;
    case "BillWithdrawn":
      if (event.repointTo) return; // last, once its document's Bill is written (withdrawLast)
      await tx.delete(bills).where(eq(bills.id, event.billId));
      return;
    case "ExpenseClosed":
      await tx.update(expenses).set({ closedReason: event.reason }).where(eq(expenses.id, event.expenseId));
      return;
    case "MarkedAsPayback":
    case "PaybackMarkUndone":
      // payback and its Orderer together (asPayback); the mark's Undo gives back the Orderer it had
      await tx.update(expenses).set({ payback: event.type === "MarkedAsPayback", ordererId: event.ordererId ?? null }).where(eq(expenses.id, event.expenseId));
      return;
    case "ExpenseDeleted":
    case "ExpenseRestored":
      await tx.update(expenses).set({ deletedAt: event.type === "ExpenseDeleted" ? at : null, removedByMoveOf: (event.type === "ExpenseDeleted" && event.byMoveOf) || null }).where(eq(expenses.id, event.expenseId));
      return;
    case "PaybackOffered":
    case "PaybackOfferCleared":
      await tx.update(bills).set({ paybackOffered: event.type === "PaybackOffered" }).where(eq(bills.id, event.billId));
      return;
    case "BillShareSet":
      await tx.update(bills).set({ sharePaise: event.share?.paise ?? null }).where(eq(bills.id, event.billId));
      return;
    case "BillFileNamed":
      await tx.update(bills).set({ fileName: event.to }).where(eq(bills.id, event.billId));
      return;
    case "PickedToClaim":
      await tx.update(bills).set({ pickedInstead: null, pickNotice: "picked" }).where(eq(bills.id, event.billId));
      return;
    case "BillPassedOver":
      await tx.update(bills).set({ pickedInstead: event.pickedBillId, ...(!event.again && { pickNotice: event.offDraft ? "passed_over_off_draft" : "passed_over" }) }).where(eq(bills.id, event.billId));
      return;
    case "PickEnded":
      await tx.update(bills).set({ pickedInstead: null, pickNotice: "pick_ended" }).where(eq(bills.id, event.billId));
      return;
    case "BillMerged":
    case "BillMergeUndone":
      await tx.update(bills).set({ paidBackInto: event.type === "BillMerged" ? event.intoBillId : null }).where(eq(bills.id, event.billId));
      return;
    case "DocumentKept":
    case "DocumentReturned":
      await tx.update(bills).set({ paperlessId: event.type === "DocumentKept" ? event.paperlessId : null }).where(eq(bills.id, event.billId));
      return;
    case "PaybackLinked":
    case "PaybackLinkUndone":
      await tx.update(expenses).set({ paidBackBy: event.type === "PaybackLinked" ? event.paybackExpenseId : null }).where(eq(expenses.id, event.expenseId));
      return;
    case "BillMovedFromDuplicate":
    case "BillMoveFromDuplicateUndone":
      await tx.update(bills).set({ expenseId: event.toExpenseId, movedFrom: event.type === "BillMovedFromDuplicate" ? event.fromExpenseId : null }).where(eq(bills.id, event.billId));
      return;
    case "BillMergedAsDuplicate":
    case "BillMergeAsDuplicateUndone":
      await tx.update(bills).set({ mergedInto: event.type === "BillMergedAsDuplicate" ? event.intoBillId : null }).where(eq(bills.id, event.billId));
      return;
    case "ExpenseClosedAsDuplicate":
    case "DuplicateReopened": {
      const closed = event.type === "ExpenseClosedAsDuplicate";
      await tx
        .update(expenses)
        .set(
          closed
            ? { closedReason: "duplicate", duplicateOf: event.keptExpenseId, duplicateKeptPaise: event.keptPaid?.paise ?? null, duplicateMoved: event.moved }
            : { closedReason: null, duplicateOf: null, duplicateKeptPaise: null, duplicateMoved: null },
        )
        .where(eq(expenses.id, event.expenseId));
      return;
    }
    case "ExpenseCorrected": {
      const { amount, payee, paidOn, fundId, purposeId, paymentMethodId, whatFor, kind, payback, ordererId } = event.changes;
      await tx
        .update(expenses)
        .set({
          ...(amount && { amountPaise: amount.to?.paise ?? null }),
          ...(payee && { payee: payee.to }),
          ...(paidOn && { paidOn: paidOn.to }),
          ...(fundId && { fundId: fundId.to }),
          ...(purposeId && { purposeId: purposeId.to }),
          ...(paymentMethodId && { paymentMethodId: paymentMethodId.to }),
          ...(whatFor && { whatFor: whatFor.to }),
          ...(kind && { kind: kind.to }),
          ...(payback && { payback: payback.to }),
          ...(ordererId && { ordererId: ordererId.to }),
        })
        .where(eq(expenses.id, event.expenseId));
      return;
    }
  }
}

// The audit insert meets a racing key first (audit_log_idempotency_key); idempotency_keys_pkey is kept as the backstop.
// bills_on_claim_number: two Claimants put one Bill on a Claim at once (D5); the rerun sees the other's and is refused.
// It is an exclusion constraint (as migration 0046 last defined it), so it fails with EXCLUSION_VIOLATION, the others with 23505.
// form_templates_sha256_unique: two admins store the same bytes at once; the rerun finds the other's file and stores nothing.
// persons_name_key: two people add one new name at once; the rerun reads the other's Person and uses it (personFor).
const KEY_CONSTRAINTS = ["audit_log_idempotency_key", "idempotency_keys_pkey", "bills_on_claim_number", "form_templates_sha256_unique", "persons_name_key"];
const isKeyRace = (e: unknown) => {
  const cause = (e as { cause?: { code?: string; constraint?: string } })?.cause;
  return (cause?.code === "23505" || cause?.code === EXCLUSION_VIOLATION) && KEY_CONSTRAINTS.includes(cause.constraint ?? "");
};

// 40P01 deadlock_detected, 40001 serialization_failure: Postgres rolled the transaction back; a rerun may succeed.
const isRetryable = (e: unknown) => ["40P01", "40001"].includes((e as { cause?: { code?: string } })?.cause?.code ?? "");

/** What a command will do once its audit rows are in: the events, their audit entries and the writes, or a rejection. */
type Staged =
  | {
      readonly ok: true;
      readonly events: readonly (Event | FundEvent | PurposeEvent | PaymentMethodEvent | DuplicateEvent | LedgerImported | ClaimNamed | DifferentBillSaid)[];
      readonly entries: readonly Omit<typeof auditLog.$inferInsert, "at" | "actorId" | "command" | "idempotencyKey">[];
      readonly jobs: readonly Job[]; // only an Expense command makes any
      readonly commit: () => Promise<void>;
    }
  | Rejected;

async function stageExpense(tx: Tx, actor: Actor, command: Command, owners: string[], at: Date, enqueue: Deps["enqueue"]): Promise<Staged> {
  const loaded = await loadSlice(tx, actor, command);
  // File names reserve the form's, which is the Claim's name now: NameClaim's rule, as Make the files names it (nameNow).
  const naming = command.type === "NameBillFiles" ? decideClaimName(await loadNameSlice(tx, actor, { type: "NameClaim", claimId: command.claimId }, (id) => zoneOf(tx, id)), at) : null;
  const slice: Slice = naming?.ok && naming.events[0] ? { ...loaded, claimNameNow: naming.events[0].name } : loaded;
  // Nothing is decided on a Claimant whose lock is not held: a Bill changed owner after the owners were read. Rerun.
  if ([...Object.values(slice.expenses), ...Object.values(slice.claims ?? {})].some((e) => !owners.includes(e.claimantId))) throw new OwnersMoved();
  const decision = decide(slice, command, actor, at);
  if (!decision.ok) return decision; // a rejected command changes nothing

  // One audit entry per event, with the states before and after it.
  let state = slice;
  const entries = decision.events.map((event) => {
    const [entity, entityId] = entityOf(event);
    const fromState = stateOf(state, entity, entityId);
    state = apply(state, event);
    return {
      ownerId: ownerOfEvent(state, event),
      event: event.type,
      entity,
      entityId,
      fromState,
      toState: stateOf(state, entity, entityId),
      payload: event,
    };
  });
  // And nothing is written to one: what a command creates is the Actor's or a locked owner's (checked, not assumed).
  if (entries.some((e) => !owners.includes(e.ownerId))) throw new OwnersMoved();
  // The colleague of a Payback link is shown only what changed in their own books (owner PB4): a "no", which changes only
  // the payer's, and their undo, whose changes to the payer's Bill, draft and document stay in the payer's audit.
  // So is the uploader whose file took another Claimant's first copy off their draft: that change is theirs (sameFileOff).
  const colleague =
    (command.type === "LogDocument" && !!slice.firstCopies?.length) ||
    (command.type === "AnswerPaybackLink" && command.answer === "no") ||
    (command.type === "UndoPaybackLink" && decision.events.some((e) => e.type === "PaybackLinkUndone" && e.claimantId === actor.claimantId));
  return {
    ok: true,
    events: colleague ? decision.events.filter((_, i) => entries[i]!.ownerId === actor.claimantId) : decision.events,
    entries,
    jobs: colleague ? ownJobs(state, decision.jobs, actor.claimantId) : decision.jobs,
    commit: async () => {
      const unlinked: Unlinked = new Map();
      for (const event of decision.events) await write(tx, event, at, unlinked);
      for (const event of decision.events) if (event.type === "BillWithdrawn" && event.repointTo) await withdrawLast(tx, event.billId, event.repointTo);
      // The Bill stays, waiting again; a document parked as its same file follows the document (its Bill written above).
      for (const event of decision.events) if (event.type === "BillDocumentDetached" && event.parkedTo) await tx.update(documentProblems).set({ billId: event.parkedTo }).where(eq(documentProblems.billId, event.billId));
      for (const job of decision.jobs) await enqueue(tx, job);
      // The document is matched as if it named nothing; an admin is told, once it is taken (document-intake).
      if (command.type === "LogDocument" && slice.namedNotMine && !slice.linked) await noteDocument(tx, command.paperlessId, NAMED_NOT_MINE, at);
      // The file's checksum on its record, for the same-file rule (a repeat of a taken document changes nothing).
      if (command.type === "LogDocument" && command.checksum && !slice.linked)
        await tx
          .update(documents)
          .set({ checksum: command.checksum.toLowerCase(), ...(Number.isSafeInteger(command.version) && { version: command.version }) })
          .where(eq(documents.paperlessId, command.paperlessId));
    },
  };
}

async function stageFund(tx: Tx, actor: Actor, command: FundCommand, at: Date): Promise<Staged> {
  const slice = await loadFundSlice(tx, actor, command);
  const decision = decideFund(slice, command, actor);
  if (!decision.ok) return decision;
  return {
    ok: true,
    events: decision.events,
    entries: fundEntries(slice, decision.events, actor),
    jobs: [],
    commit: async () => {
      for (const event of decision.events) await writeFund(tx, event, at, command);
    },
  };
}

async function stagePurpose(tx: Tx, actor: Actor, command: PurposeCommand, at: Date): Promise<Staged> {
  const slice = await loadPurposeSlice(tx, actor, command);
  const decision = decidePurpose(slice, command, actor);
  if (!decision.ok) return decision;
  return {
    ok: true,
    events: decision.events,
    entries: purposeEntries(slice, decision.events),
    jobs: [],
    commit: async () => {
      for (const event of decision.events) await writePurpose(tx, event, at);
    },
  };
}

async function stagePaymentMethod(tx: Tx, actor: Actor, command: PaymentMethodCommand, at: Date): Promise<Staged> {
  const slice = await loadPaymentMethodSlice(tx, actor, command);
  const decision = decidePaymentMethod(slice, command, actor);
  if (!decision.ok) return decision;
  return {
    ok: true,
    events: decision.events,
    entries: paymentMethodEntries(slice, decision.events),
    jobs: [],
    commit: async () => {
      for (const event of decision.events) await writePaymentMethod(tx, event, at);
    },
  };
}

async function stageDuplicate(tx: Tx, actor: Actor, command: ResolveDuplicate, at: Date): Promise<Staged> {
  const slice = await loadDuplicateSlice(tx, actor, command);
  const decision = decideDuplicate(slice, command, actor);
  if (!decision.ok) return decision;
  return {
    ok: true,
    events: decision.events,
    entries: duplicateEntries(decision.events, slice.other),
    jobs: [],
    commit: async () => {
      for (const event of decision.events) await writeDuplicate(tx, event, at);
    },
  };
}

async function stageClaimName(tx: Tx, actor: Actor, command: NameClaim, at: Date): Promise<Staged> {
  const decision = decideClaimName(await loadNameSlice(tx, actor, command, (id) => zoneOf(tx, id)), at);
  if (!decision.ok) return decision;
  return {
    ok: true,
    events: decision.events,
    entries: claimNameEntries(decision.events),
    jobs: [],
    commit: async () => {
      for (const event of decision.events) await writeClaimName(tx, event, at);
    },
  };
}

async function stageLedgerImport(tx: Tx, actor: Actor, command: ImportLedgerLines, at: Date): Promise<Staged> {
  const slice = await loadLedgerImportSlice(tx, command);
  const decision = decideLedgerImport(slice, command, actor);
  if (!decision.ok) return decision;
  return {
    ok: true,
    events: [decision.event],
    entries: ledgerImportEntries(decision.event),
    jobs: [],
    commit: () => writeLedgerImport(tx, slice, decision.event, at),
  };
}

/**
 * "It's a different bill: add it" (owner P5a): an admin says a document refused because its number and amount match a
 * bill its owner already claimed (the Ledger) is a different bill. dryRun: what it would do, nothing changed. Otherwise
 * the say-so is kept on the document and it is sent to Intake again, which takes it despite that match (core.ts
 * logDocument) and tells its owner. Only an admin by session, never on their own document, never for the same file or any
 * other refusal. Audited in the owner's books, under the admin's name.
 */
export type SayDifferentBill = { readonly type: "SayDifferentBill"; readonly paperlessId: number; readonly dryRun?: boolean };
/** claimantId: the document's owner, as Intake took it to be. */
export type DifferentBillSaid = { readonly type: "DifferentBillSaid"; readonly paperlessId: number; readonly claimantId: string; readonly dryRun: boolean };
const isSayDifferentBill = (command: { type: string }): command is SayDifferentBill => command.type === "SayDifferentBill";
const problemOwner = async (q: NodePgDatabase | Tx, paperlessId: unknown) =>
  Number.isSafeInteger(paperlessId) ? ((await q.select({ claimantId: documentProblems.claimantId }).from(documentProblems).where(eq(documentProblems.paperlessId, paperlessId as number)))[0]?.claimantId ?? null) : null;

async function stageSayDifferentBill(tx: Tx, actor: Actor, command: SayDifferentBill, enqueue: Deps["enqueue"]): Promise<Staged> {
  if (!isAdmin(actor) || actor.via !== "session") return { ok: false, reason: "forbidden" };
  if (!Number.isSafeInteger(command.paperlessId) || command.paperlessId <= 0) return { ok: false, reason: "validation", field: "paperlessId" };
  const [problem] = await tx.select({ reason: documentProblems.reason, claimantId: documentProblems.claimantId, for: documentProblems.differentFor, by: documentProblems.differentBy }).from(documentProblems).where(eq(documentProblems.paperlessId, command.paperlessId)).for("update");
  if (!problem) return { ok: false, reason: "not_found" };
  // A refusal noted before its owner or its match was kept (claimant_id, different_for) is sent again first
  // (intake-resend), which notes them. Only a match with its owner's own claimed bill is said for, never another person's.
  if (problem.reason !== CLAIMED_BEFORE || !problem.claimantId || !problem.for?.lines?.length) return { ok: false, reason: "invalid_transition" };
  if (problem.claimantId === actor.claimantId) return { ok: false, reason: "forbidden" }; // never one's own document
  // Said once, until Intake takes it: a second say-so would only queue the same take-in again and write a second
  // audit row. A new refusal for another match clears different_by (noteDocument), so one more say-so is still possible.
  if (problem.by) return { ok: false, reason: "invalid_transition" };
  const event: DifferentBillSaid = { type: "DifferentBillSaid", paperlessId: command.paperlessId, claimantId: problem.claimantId, dryRun: command.dryRun === true };
  const jobs: Job[] = event.dryRun ? [] : [{ name: "intake", data: { paperlessId: command.paperlessId, attempt: 1 } }];
  return {
    ok: true,
    events: [event],
    entries: event.dryRun ? [] : [{ ownerId: problem.claimantId, event: event.type, entity: "claimant", entityId: problem.claimantId, fromState: null, toState: null, payload: event }],
    jobs,
    commit: async () => {
      if (event.dryRun) return;
      await tx.update(documentProblems).set({ differentBy: actor.claimantId }).where(eq(documentProblems.paperlessId, command.paperlessId));
      for (const job of jobs) await enqueue(tx, job);
    },
  };
}

export type AnyCommand = Command | FundCommand | PurposeCommand | PaymentMethodCommand | ResolveDuplicate | ImportLedgerLines | NameClaim | SayDifferentBill;
const ownersFor = async (tx: Tx, actor: Actor, command: AnyCommand) =>
  isSayDifferentBill(command)
    ? [await problemOwner(tx, command.paperlessId)].filter((id): id is string => id !== null)
    : isLedgerImportCommand(command)
    ? ledgerImportOwners(command)
    : isNameClaim(command)
    ? claimNameOwners(tx, actor, command)
    : isDuplicateCommand(command)
    ? duplicateOwners(tx, actor, command)
    : isFundCommand(command)
      ? fundOwners(tx, actor, command)
      : isPurposeCommand(command)
        ? purposeOwners(tx, actor, command)
        : isPaymentMethodCommand(command)
          ? paymentMethodOwners(tx, actor, command)
          : ownersOf(tx, actor, command);

export function createBooks({ db, now, enqueue }: Deps) {
  /**
   * A read entry (decision X2; identity-access "Admin sees everything"): written when the Actor opened another
   * Claimant's Expense, Order or Claim, which only an admin by session can, before the data is returned; an own read writes
   * nothing. `command` is the query, `event` is "Read"; the entity is the Expense (or the Claim), so it lists among its changes.
   * ponytail: the read entry is written outside the owner's lock, so it can sort just after an owner change the admin
   * did not see; load and audit under `lockClaimant(owner)` if exact ordering ever matters.
   */
  const auditRead = async (actor: Actor, query: "expense" | "order" | "claim", read: { id: string; claimantId: string }) => {
    if (read.claimantId === actor.claimantId) return;
    const entity = query === "claim" ? "claim" : "expense";
    await db.insert(auditLog).values({ at: now(), actorId: actor.claimantId, ownerId: read.claimantId, command: query, event: "Read", entity, entityId: read.id });
  };

  /**
   * One Claim the Actor reaches, audited as read: each line with its kind, What for and Purpose, and its Expense and Bill,
   * from which `claim` and `claimForPackage` add what each shows.
   */
  const readClaim = async (actor: Actor, id: string) => {
    if (!mayEnter(actor)) return forbidden;
    if (!isUuid(id)) return notFound;
    const [row] = await db.select().from(claims).where(and(eq(claims.id, id), claimScope(actor)));
    if (!row) return notFound;
    const loaded = await loadExpenses(db, actor, await expensesOn(db, [id]));
    const state = claimStateOf(row);
    const slice: Slice = { newIds: [], expenses: Object.fromEntries(loaded.map((e) => [e.state.id, e.state])), claims: { [id]: state } };
    const view = claimView(slice, id)!;
    await auditRead(actor, "claim", row);
    return {
      ok: true as const,
      claim: {
        ...state,
        ...claimFigures(row),
        label: claimLabel(row.name),
        sum: view.sum,
        // Derived while a draft (D3); as submitted once submitted (claims "Total rounded up").
        total: money(row.totalPaise, row.currency) ?? view.total,
        /** The lines' digest now (design §6): a form made from these lines is current while formDigest is this. */
        linesDigest: linesDigest(slice, id)!,
      },
      lines: view.lines.map((line) => {
        const { state: expense, bills: expenseBills, row: paid } = loaded.find((e) => e.state.id === line.expenseId)!;
        const bill = expenseBills.find((b) => b.id === line.billId)!;
        return { line: { ...line, kind: bill.kind, whatFor: expense.whatFor, purposeId: expense.purposeId, fileName: bill.fileName ?? null }, expense, bill, expenseReference: paid.reference };
      }),
    };
  };

  /** items' rules over one snapshot read (items; everyone reads the same snapshot for its lists too). */
  const itemsOver = async (actor: Actor, now: Date, view: View, { snapshots, referenceOf }: Snapshots) => {
    // ponytail: openWarnings reads every Claimant's open Bills and every Ledger line on each call; index by amount and number
    // form if it slows. sharedBills reads only what the shown Bills could match.
    const { warnings, claimNames, onClaim } = await openWarnings(db);
    const billIds = snapshots.flatMap(({ snapshot }) => snapshot.expenses.flatMap((e) => e.bills.map((b) => b.id)));
    const shared = await sharedBills(db, billIds);
    const returned = await returnedCopies(db, billIds);
    const byClaimant = Map.groupBy(warnings, (w) => w.claimantId);
    const sharedBy = Map.groupBy(shared, (w) => w.claimantId);
    const others = [...new Set([...warnings.map((w) => w.otherClaimantId), ...shared.flatMap((w) => [w.otherClaimantId, ...(w.shares?.unsaid ?? [])]), ...returned.map((r) => r.returnedBy)])];
    const names = new Map(others.length ? (await db.select({ id: claimantsTable.id, name: claimantsTable.name }).from(claimantsTable).where(inArray(claimantsTable.id, others))).map((r) => [r.id, r.name]) : []);
    // A shared or duplicate Bill's own payment (its Claimant's), so a page can open it; nothing of the other side's.
    const payOf = new Map(snapshots.flatMap(({ snapshot }) => snapshot.expenses.flatMap((e) => e.bills.map((b) => [b.id, e.id] as const))));
    const items = snapshots.flatMap(({ claimantId, zone, snapshot }) =>
      // Each Claimant's own Bills only: attentionItems finds the Bill among their Expenses.
      attentionItems({ ...snapshot, duplicates: byClaimant.get(claimantId) ?? [], shared: sharedBy.get(claimantId) ?? [], returned }, now, zone).map((item) =>
        item.rule === "needs_description"
          ? { ...item, claimantId, references: item.expenseIds.map(referenceOf) }
          : item.rule === "possible_duplicate"
            ? item.otherClaimantId === claimantId
              ? { ...item, claimantId, expenseId: payOf.get(item.billId)!, reference: referenceOf(item.billId), otherReference: claimNames.get(item.otherId) ?? referenceOf(item.otherId) }
              : // Another Claimant's side, named only by whom (duplicate-guard "Cross-Claimant disclosure"), not even by their id.
                {
                  rule: item.rule,
                  title: item.title,
                  billId: item.billId,
                  expenseId: payOf.get(item.billId)!,
                  otherId: item.otherId,
                  claimantId,
                  reference: referenceOf(item.billId),
                  ...(item.otherClaimantId === actor.claimantId && { you: true as const }), // holdersWith's marker: the other is the one reading (owner E2)
                  ...(claimNames.has(item.otherId) || onClaim.has(item.otherId) ? { claimedBy: names.get(item.otherClaimantId) ?? null } : { heldBy: names.get(item.otherClaimantId) ?? null }),
                }
            : item.rule === "link_as_payback"
              ? // Only that another Claimant holds it, and who (paybacks "Other Claimant's details hidden"; owner PB4): no
                // id or state of theirs. The commands name the Actor's own Bill or Expense.
                { rule: item.rule, title: item.title, billId: item.billId, expenseId: payOf.get(item.billId)!, claimantId, reference: referenceOf(item.billId), heldBy: names.get(item.otherClaimantId) ?? null, ...(item.otherClaimantId === actor.claimantId && { you: true as const }), next: item.next, ...(item.takenOffDraft && { takenOffDraft: true as const }), ...(item.offered && { offered: true as const }), ...(item.left && { left: item.left }), ...(item.yetToSay && { yetToSay: item.yetToSay.map((id) => names.get(id) ?? null).sort() }) }
              : item.rule === "paid_you_back"
                ? // "Mickey says he paid you back ₹900 for Sample Tools: yes / no" (owner PB1): the payer's name and Payment, shown
                  // because they offered; the vendor is this Claimant's own.
                  { rule: item.rule, title: item.title, billId: item.billId, claimantId, reference: referenceOf(item.billId), paidBackBy: names.get(item.otherClaimantId) ?? null, ...(item.otherClaimantId === actor.claimantId && { you: true as const }), amount: item.amount, vendor: item.vendor }
                : item.rule === "same_payment"
                  ? { ...item, claimantId, reference: referenceOf(item.expenseId), otherReference: referenceOf(item.otherId) }
                  : item.rule === "newer_file"
                    ? newerFileItem(item, claimantId, referenceOf(item.billId), referenceOf)
                    : item.rule === "shared_returned"
                    ? // Who returned it by name only, never their id or bill (PB4); the bill named is this Claimant's own.
                      { rule: item.rule, title: item.title, billId: item.billId, claimantId, reference: referenceOf(item.billId), returnedBy: names.get(item.returnedBy) ?? null, text: shareWords.returned(names.get(item.returnedBy) ?? null, referenceOf(item.billId)) }
                    : { ...item, claimantId, reference: referenceOf(subjectOf(item)) },
      ),
    );
    // An admin's Everyone view also lists the documents Intake could not take: they belong to no Claimant yet.
    const everyone = isAdmin(viewer(actor, view));
    // The same file twice whose holding Bill's Expense was deleted: the file is held no longer, and is taken on its next intake.
    // A second order confirmation's note names its payment only while that payment still holds the file: in the same query.
    const held = alias(expenses, "held");
    const orderHolder = db.select({ one: sql`1` }).from(held).where(and(eq(held.reference, sql`substr(${documentProblems.reason}, ${ORDER_ON.length + 1})`), holdsOrderOf(held)));
    const problems = everyone
      ? await db
          .select({ paperlessId: documentProblems.paperlessId, reason: documentProblems.reason, since: documentProblems.updatedAt, differentBy: documentProblems.differentBy, reference: bills.reference, released: isNotNull(expenses.deletedAt), name: claimantsTable.name, orderHeld: sql<boolean>`exists (${orderHolder})` })
          .from(documentProblems)
          .leftJoin(bills, eq(bills.id, documentProblems.billId))
          .leftJoin(expenses, eq(expenses.id, bills.expenseId))
          .leftJoin(claimantsTable, eq(claimantsTable.id, documentProblems.claimantId))
          .orderBy(documentProblems.paperlessId)
      : [];
    // One item while the reader is signed out (owner H3): it stands for every document waiting on it, which stay
    // recorded for the sweep at sign-in but are not listed one by one. ponytail: Dues learns of a sign-out only when a
    // read is refused, so with nothing to read, no item; a periodic `dues-claude-status` check would show it sooner.
    const signedOut = everyone && (await db.select({ one: readerSignedOut.one }).from(readerSignedOut)).length > 0;
    // bill_id is set only for the same file twice (documentHeldBy), and follows the holding Bill through a withdraw.
    const notTaken = problems
      .filter((p) => !(signedOut && p.reason === SIGNED_OUT))
      .map((p) => (p.reason.startsWith(ORDER_ON) && !p.orderHeld ? { ...p, reason: ORDER_GONE } : p))
      .map((p) => ({
        rule: "document_not_taken" as const,
        ...documentNote({ paperlessId: p.paperlessId, reason: p.reason, heldBy: p.reference === null ? null : { reference: p.reference, released: p.released === true }, name: p.name }),
        paperlessId: p.paperlessId,
        since: p.since,
        // claimed before (CLAIMED_BEFORE): the one an admin may answer "It's a different bill" (Everyone), never its raw code;
        // adding: an admin said so, and it stays listed until Intake takes it in (the page offers no second say-so)
        claimedBefore: p.reason === CLAIMED_BEFORE,
        adding: p.reason === CLAIMED_BEFORE && p.differentBy !== null,
        resend: resends(p.reason),
        claimantId: null,
      }));
    const reader = signedOut ? [{ rule: "reader_signed_out" as const, ...READER_SIGNED_OUT, claimantId: null }] : [];
    // A newer file Dues would not swap in, its Bill on a sent or paid Claim, or would not use (owner P13): an admin is
    // told too, by name.
    const kept = everyone ? items.flatMap((i) => (i.rule === "newer_file" && (i.claim !== "none" || i.refused) ? [i] : [])) : [];
    const keptNames = kept.length ? new Map((await db.select({ id: claimantsTable.id, name: claimantsTable.name }).from(claimantsTable).where(inArray(claimantsTable.id, kept.map((i) => i.claimantId)))).map((r) => [r.id, r.name])) : new Map<string, string>();
    const adminKept = kept.map((i) => {
      const [bill, name] = [billWords(i.reference, i.amount), keptNames.get(i.claimantId)!]; // every item's Claimant has a row
      const words = i.refused ? NEWER_FILE_WORDS.adminRefused(bill, i.paperlessId, name, i.refused.why) : NEWER_FILE_WORDS.admin(bill, i.paperlessId, name);
      return { rule: "newer_file_kept" as const, ...words, billId: i.billId, paperlessId: i.paperlessId, claimantId: null };
    });
    return [...items, ...reader, ...notTaken, ...adminKept];
  };

  /** Home's three lists over one snapshot read: per Claimant (lists) and as home returns them (read). */
  const homeOver = async ({ snapshots, referenceOf }: Snapshots) => {
    // One duplicatesOf for every Claimant shown: two reads, however many Claimants the Everyone view holds.
    const blocked = await fileBlockers(db, snapshots.map(({ snapshot }) => snapshot.expenses));
    const lists = snapshots.map(({ claimantId, snapshot }) => ({ claimantId, ...homeLists({ ...snapshot, ...blocked }) }));
    return {
      lists,
      read: {
        waitingForInvoice: lists.flatMap((l) => l.waitingForInvoice.map((w) => ({ ...w, claimantId: l.claimantId, reference: referenceOf(w.expenseId) }))),
        readyToFile: lists.flatMap((l) =>
          l.readyToFile.map((f) => ({
            ...f,
            claimantId: l.claimantId,
            bills: f.bills.map((b) => ({ ...b, reference: referenceOf(b.billId) })),
            draft: f.draft && { ...f.draft, label: referenceOf(f.draft.claimId), bills: f.draft.billIds.map((billId) => ({ billId, reference: referenceOf(billId) })) },
          })),
        ),
        filedAwaitingMoney: lists.flatMap((l) => l.filedAwaitingMoney.map((c) => ({ ...c, claimantId: l.claimantId, label: referenceOf(c.claimId) }))),
        toCheck: lists.flatMap((l) => l.toCheck),
      },
    };
  };

  const stage = (tx: Tx, actor: Actor, command: AnyCommand, owners: string[], at: Date, queue: Deps["enqueue"]) =>
    isSayDifferentBill(command)
      ? stageSayDifferentBill(tx, actor, command, queue)
      : isLedgerImportCommand(command)
      ? stageLedgerImport(tx, actor, command, at)
      : isNameClaim(command)
      ? stageClaimName(tx, actor, command, at)
      : isDuplicateCommand(command)
      ? stageDuplicate(tx, actor, command, at)
      : isFundCommand(command)
        ? stageFund(tx, actor, command, at)
        : isPurposeCommand(command)
          ? stagePurpose(tx, actor, command, at)
          : isPaymentMethodCommand(command)
            ? stagePaymentMethod(tx, actor, command, at)
            : stageExpense(tx, actor, command, owners, at, queue);
  /** The owners' locks, taken in order (design D5): what is read under them is what a write would decide on. */
  const lockOwners = async (tx: Tx, actor: Actor, command: AnyCommand) => {
    const owners = await ownersFor(tx, actor, command);
    for (const owner of owners) await lockClaimant(tx, owner);
    return owners;
  };

  /**
   * One step: the commands in order, in one transaction, each deciding on what the ones before it wrote. Kept only when
   * `keep` and every one passes; a preview, or a refusal anywhere, rolls the whole of it back. A key is for a list of one.
   */
  async function attempt(actor: Actor, commands: readonly AnyCommand[], keep: boolean, key: string | undefined): Promise<ListResult> {
    try {
      return await db.transaction(async (tx) => {
        const each: Ok[] = [];
        for (const [i, command] of commands.entries()) {
          const owners = await lockOwners(tx, actor, command);

          // A key is the requester's (the Actor's), not the owner's: the same key from anyone else is a conflict.
          if (key !== undefined) {
            const [seen] = await tx.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key));
            if (seen) {
              const same = seen.claimantId === actor.claimantId && isDeepStrictEqual(seen.command, JSON.parse(JSON.stringify(command)));
              const stored = seen.result as Ok; // only an Ok result is stored
              return same ? { ok: true, each: [{ ...stored, jobs: stored.jobs ?? [] }] } : conflict; // one stored before results named their jobs named none
            }
          }

          const at = now();
          const staged = await stage(tx, actor, command, owners, at, keep ? enqueue : async () => {});
          if (!staged.ok) throw new Rollback(staged); // a rejected command changes nothing, nor do the ones before it

          if (keep) {
            // Audit rows first (design D2). The audit log holds a key once (schema), so the command's first entry carries it.
            const entries = staged.entries.map((e, n) => ({ ...e, at, actorId: actor.claimantId, command: command.type, idempotencyKey: n === 0 ? (key ?? null) : null }));
            if (entries.length) await tx.insert(auditLog).values(entries); // a command that changes nothing writes nothing
          }
          // The next command decides on this one's writes; a preview's last has no next.
          if (keep || i < commands.length - 1) await staged.commit();
          const result: Ok = { ok: true, events: staged.events, jobs: staged.jobs };
          if (keep && key !== undefined) await tx.insert(idempotencyKeys).values({ key, claimantId: actor.claimantId, command, result, at });
          each.push(result);
        }
        if (!keep) throw new Rollback({ ok: true, each });
        return { ok: true, each };
      });
    } catch (e) {
      if (e instanceof Rollback) return e.result;
      throw e;
    }
  }

  /**
   * Every write. Typed rejections; throws when the database fails, or with OwnersMoved when owners still moved under it
   * after 3 tries, and then nothing is written.
   */
  async function executeAll(actor: Actor, commands: readonly AnyCommand[], opts: { idempotencyKey?: string } = {}): Promise<ListResult> {
    if (!mayEnter(actor)) return forbidden;
    if (opts.idempotencyKey !== undefined && commands.length !== 1) return { ok: false, reason: "validation", field: "idempotencyKey" };
    for (let tries = 1; ; tries++) {
      try {
        return await attempt(actor, commands, true, opts.idempotencyKey);
      } catch (e) {
        // Two Actors raced on one new key, a Bill changed owner before the lock, or Postgres chose this transaction as a
        // deadlock's or a serialization failure's victim: it rolled back whole; rerun it, deciding afresh (idempotent).
        // ponytail: 3 tries, then the error reaches the caller; a backoff or more tries if owners ever churn that fast.
        if (tries < 3 && (isKeyRace(e) || isRetryable(e) || e instanceof OwnersMoved)) continue;
        throw e;
      }
    }
  }
  /** What a list of commands would do, in order (each sees the ones before it): the same decide as executeAll, then rolled back. */
  async function previewAll(actor: Actor, commands: readonly AnyCommand[]): Promise<ListResult> {
    if (!mayEnter(actor)) return forbidden;
    return attempt(actor, commands, false, undefined);
  }
  const one = (r: ListResult): Result => (r.ok ? r.each[0]! : r);
  /** One command: a list of one (executeAll). */
  const execute = async (actor: Actor, command: AnyCommand, opts: { idempotencyKey?: string } = {}) => one(await executeAll(actor, [command], opts));

  return {
    execute,
    /**
     * One step of several commands (Bill review's undo, a restore): all or none, in one transaction (executeAll), and
     * its preview (previewAll). Each result is the matching command's; a refusal is the first command refused.
     */
    executeAll,
    previewAll,

    /**
     * What the Actor's own idempotency key already saved: the command and its result, or null (unknown, or another's key).
     * So a retry after a lost answer can say what went through (Home round 3, A4). Writes nothing.
     */
    async keyed(actor: Actor, key: string): Promise<{ readonly command: AnyCommand; readonly result: Extract<Result, { ok: true }> } | null> {
      if (!mayEnter(actor)) return null;
      const [seen] = await db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.key, key), eq(idempotencyKeys.claimantId, actor.claimantId)));
      return seen ? { command: seen.command as AnyCommand, result: seen.result as Extract<Result, { ok: true }> } : null;
    },

    /**
     * What the Actor's own last keyed DeleteExpense of this Expense did (its events), or null when none is on record: so
     * the payment page's Undo runs only when that Delete was Undo-able, decided here, never on the client's word (round 3).
     */
    async keyedDelete(actor: Actor, expenseId: string): Promise<Extract<Result, { ok: true }>["events"] | null> {
      if (!mayEnter(actor)) return null;
      const [seen] = await db
        .select({ result: idempotencyKeys.result })
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.claimantId, actor.claimantId), sql`${idempotencyKeys.command}->>'type' = 'DeleteExpense'`, sql`${idempotencyKeys.command}->>'expenseId' = ${expenseId}`))
        .orderBy(desc(idempotencyKeys.at))
        .limit(1);
      return seen ? (seen.result as Extract<Result, { ok: true }>).events : null;
    },

    /**
     * What a command would do, before the Claimant confirms (platform-foundations "Automatic changes are shown", D1): the
     * same decide over the same slice as execute, returning its events and jobs or its refusal. Writes nothing and audits nothing;
     * an idempotency key plays no part. ponytail: no rerun when owners move under it (execute's OwnersMoved); it throws.
     */
    async preview(actor: Actor, command: AnyCommand): Promise<Result> {
      return one(await previewAll(actor, [command]));
    },

    /**
     * Settings → Funds: every Fund the Actor can use (an admin's: every Fund), in their order, with the team version, theirs
     * and what is in effect. view "prompt": only the Funds the Actor has, an admin's too (settings spec 28 Dec, owner question 3).
     */
    async funds(actor: Actor, view: "settings" | "prompt" = "settings") {
      if (!mayEnter(actor)) return forbidden;
      return { ok: true as const, funds: await listFunds(db, actor, view) };
    },

    /**
     * The upload and payment prompt (expense-tracking "Funds on the upload prompt", "Purpose"): the Funds in the Actor's
     * order, none hidden or archived, each with its "What for?" hint in effect; the Actor's active Purposes; and what is
     * preselected, which is where LogExpense puts a payment that names neither.
     */
    async prompt(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      return { ok: true as const, ...(await promptOf(db, actor)) };
    },

    /**
     * The Home Advance blocks (expense-tracking "Home lists and the Advance block"): for each Fund the Actor has, in
     * their order, their own Advance total, Advance left (derived on read) and red / amber / green, or hidden while off.
     */
    async advances(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      // Never another Claimant's, an admin's by session included: an Advance is personal (identity-access).
      return { ok: true as const, advances: await advancesOf(db, actor, ownExpenses(actor)) };
    },

    /**
     * The team list of People (identity-access "People for Orderers and Payback payees"), every name A to Z, and the Persons
     * the Actor picked last under Ordered by, latest first, at most three (SPEC-people §2).
     */
    async people(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      const list = await db.select({ id: persons.id, name: persons.name, claimantId: persons.claimantId }).from(persons).orderBy(sql`lower(${persons.name})`);
      // ponytail: "picked last" is the latest payment that names them, not the moment of the pick; a picked_at if that ever differs.
      const recent = await db
        .select({ name: persons.name })
        .from(expenses)
        .innerJoin(persons, eq(persons.id, expenses.ordererId))
        .where(and(eq(expenses.claimantId, actor.claimantId), eq(expenses.payback, false), isNull(expenses.deletedAt)))
        .groupBy(persons.id, persons.name)
        .orderBy(sql`max(${expenses.id}::text) desc`)
        .limit(3);
      return { ok: true as const, persons: list, picked: recent.map((r) => r.name) };
    },

    /** Settings → Purposes: the Actor's own Purposes, active and ended (an admin's by session: every Claimant's, D6). */
    async purposes(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      return { ok: true as const, purposes: await listPurposes(db, actor) };
    },

    /** Settings → Payment methods: the Actor's own, archived included, with their hints (an admin's by session: every Claimant's, D6). */
    async paymentMethods(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      return { ok: true as const, paymentMethods: await listPaymentMethods(db, actor) };
    },

    /**
     * The effective templates for a Claim of this Fund (design §6); never its notes. Whose version: the Actor's, or, for an
     * admin building another Claimant's Claim, that Claimant's (`forClaimantId`; anyone else naming another is forbidden).
     */
    async fundTemplates(actor: Actor, fundId: string, forClaimantId = actor.claimantId) {
      if (!mayEnter(actor) || !mayReadVersionOf(actor, forClaimantId)) return forbidden;
      const read = await templatesOf(db, actor, fundId, forClaimantId);
      return read ? { ok: true as const, templates: read.templates } : notFound;
    },

    /** StoreFormTemplate through execute (an admin only, audited), then the file's key, new or the same bytes' (owner F1). */
    async storeFormTemplate(actor: Actor, file: Uint8Array) {
      const result = await execute(actor, { type: "StoreFormTemplate", file });
      if (!result.ok) return result;
      const [row] = await db.select({ id: formTemplates.id }).from(formTemplates).where(eq(formTemplates.sha256, sha256Of(file)));
      return { ok: true as const, id: row!.id };
    },

    /** The effective templates for a Claim of this Fund with the form file they name, read once for the package build; template null when none is set. Whose: as fundTemplates. */
    async formTemplateFile(actor: Actor, fundId: string, forClaimantId = actor.claimantId) {
      if (!mayEnter(actor) || !mayReadVersionOf(actor, forClaimantId)) return forbidden;
      const read = await formTemplateOf(db, actor, fundId, forClaimantId);
      return read ? { ok: true as const, ...read } : notFound;
    },

    /** The Actor's Claims (an admin's by session: every Claimant's, D6), oldest first, each shown by its name or "Draft". */
    async claims(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      const rows = await db.select().from(claims).where(claimScope(actor)).orderBy(claims.id);
      return { ok: true as const, claims: rows.map((r) => ({ ...claimStateOf(r), ...claimFigures(r), label: claimLabel(r.name) })) };
    },

    /**
     * The Finished page (finished spec 23 Dec): the Actor's OWN closed and settled Expenses with their Bills, and their own
     * reimbursed Claims with their Bills' References. Never another Claimant's, an admin's by session included (spec Q13),
     * so nothing is audited (auditRead logs only another's). Status is deriveExpense's, never a second definition in SQL.
     */
    async finished(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      // ponytail: loads every live, confirmed payment the person ever made, then derives; fine for hundreds. A first cut in
      // SQL (no open bill or awaited refund), or one year at a time, when someone's list grows past that.
      const ids = await db.select({ id: expenses.id }).from(expenses).where(and(ownExpenses(actor), live, eq(expenses.draft, false)));
      const loaded = await loadExpenses(db, actor, ids.map((r) => r.id));
      const payments = loaded.flatMap(({ row, bills: billStates, state }) => {
        const status = deriveExpense(state).status;
        // Closed only with its reason (deriveExpense says closed only when one is set): the type carries it, so a reader
        // never has to invent one.
        const how =
          status === "closed" && state.closedReason
            ? { status: "closed" as const, closedReason: state.closedReason }
            : status === "settled"
              ? { status: "settled" as const, closedReason: null }
              : null;
        if (!how) return [];
        return [
          {
            id: row.id,
            reference: row.reference,
            kind: row.kind,
            ...how,
            amount: state.amount,
            paidOn: row.paidOn,
            payee: row.payee,
            vendor: row.vendor,
            whatFor: row.whatFor,
            fundId: row.fundId,
            bills: billStates.map((b) => ({ reference: b.reference, status: shownBill(b), billNo: b.billNo, vendor: b.vendor ?? null, description: b.description, amount: b.amount })),
          },
        ];
      });
      const rows = await db.select().from(claims).where(and(eq(claims.claimantId, actor.claimantId), eq(claims.status, "reimbursed")));
      const refs = rows.length ? await db.select({ claimId: bills.claimId, reference: bills.reference }).from(bills).where(inArray(bills.claimId, rows.map((r) => r.id))).orderBy(bills.id) : [];
      const refsOf = Map.groupBy(refs, (b) => b.claimId);
      return {
        ok: true as const,
        payments,
        claims: rows.map((r) => ({
          id: r.id,
          name: claimLabel(r.name),
          fundId: r.fundId,
          total: money(r.totalPaise, r.currency)!, // claims_submitted: set once sent
          received: money(r.receivedPaise, r.currency)!, // claims_reimbursed: set exactly when reimbursed
          reimbursedOn: r.reimbursedOn!,
          bills: (refsOf.get(r.id) ?? []).map((b) => b.reference),
        })),
      };
    },

    /**
     * One Claim (claims "Claim record"): its lines, each one Bill at its claimable amount with its remark, What for and
     * Purpose; the exact sum and the total rounded up to the rupee, both derived on read while it is a draft (D3).
     */
    async claim(actor: Actor, id: string) {
      const read = await readClaim(actor, id);
      if (!read.ok) return read;
      const { claim, lines } = read;
      return { ok: true as const, claim: { ...claim, lines: lines.map(({ line, bill }) => ({ ...line, reference: bill.reference })) } };
    },

    /**
     * The Claim as the package build reads it (design §6), and only it: `claim`'s lines plus the invoice data the form
     * prints and file names use, the payee and Payback ({person}), and the Bill's document with the Claimant and checksum
     * Dues took it with (null when no document is taken for the Bill), so a Bill file is checked before it is mailed.
     */
    async claimForPackage(actor: Actor, id: string) {
      const read = await readClaim(actor, id);
      if (!read.ok) return read;
      const { claim, lines } = read;
      const ids = lines.flatMap(({ bill }) => (bill.paperlessId === null ? [] : [bill.paperlessId]));
      const taken = ids.length
        ? await db
            .select({ paperlessId: documents.paperlessId, claimantId: documents.claimantId, checksum: documents.checksum, version: documents.version, setAside: documents.setAside })
            .from(documents)
            .where(inArray(documents.paperlessId, ids))
        : [];
      const document = new Map(taken.map((d) => [d.paperlessId, d]));
      return {
        ok: true as const,
        claim: {
          ...claim,
          lines: lines.map(({ line, expense, bill, expenseReference }) => ({
            ...line,
            reference: bill.reference,
            expenseReference,
            expenseVendor: expense.vendor ?? null,
            description: bill.description ?? null,
            billNo: bill.billNo,
            billDate: bill.billDate,
            paidOn: expense.paidOn,
            vendor: bill.vendor ?? expense.vendor ?? null,
            payee: expense.payee,
            payback: expense.payback === true,
            document: bill.paperlessId === null ? null : (document.get(bill.paperlessId) ?? null),
          })),
        },
      };
    },

    /**
     * Intake's own reads and notes (design §5), before any Claimant is known, so with no Actor: whether a paperless
     * document is taken already (a repeated webhook), and why one could not be taken, for an admin (`items`, Everyone view)
     * until it is. Only Intake calls them.
     */
    async documentTaken(paperlessId: number) {
      return (await db.select({ id: documents.paperlessId }).from(documents).where(eq(documents.paperlessId, paperlessId))).length > 0;
    },
    /**
     * claimantId: the person Intake took it to be, when it got that far (the admin's words name them; owner P5a).
     * differentFor: a refusal's match (null: a refusal with none); undefined for a note that judged no match (noteDocument).
     */
    async documentNotTaken(paperlessId: number, reason: DocumentReason, claimantId: string | null = null, differentFor?: DifferentFor | null) {
      await noteDocument(db, paperlessId, reason, now(), { unlessTaken: true, claimantId, differentFor });
    },
    /**
     * "It's a different bill: add it" (owner P5a) as an admin's screen asks it (SayDifferentBill): confirm false lists what
     * it would do and changes nothing; confirm true does it and lists what it did. Both name the document's owner.
     */
    async differentBill(actor: Actor, paperlessId: number, { confirm }: { confirm: boolean }) {
      const result = await execute(actor, { type: "SayDifferentBill", paperlessId, dryRun: !confirm });
      if (!result.ok) return result;
      const said = result.events[0] as DifferentBillSaid;
      const [owner] = await db.select({ name: claimantsTable.name }).from(claimantsTable).where(eq(claimantsTable.id, said.claimantId));
      const name = owner?.name ?? "its owner";
      return { ok: true as const, action: DIFFERENT_BILL_WORDS.action, changes: confirm ? DIFFERENT_BILL_WORDS.done(paperlessId, name) : DIFFERENT_BILL_WORDS.changes(paperlessId, name) };
    },
    /** The reason Dues noted on a paperless document it could not take, or null when it has none (intake-resend). */
    async documentProblem(paperlessId: number) {
      return (await db.select({ reason: documentProblems.reason }).from(documentProblems).where(eq(documentProblems.paperlessId, paperlessId)))[0]?.reason ?? null;
    },
    /**
     * Intake skipped the document (taken already, or Dues' own Claim form): it waits on the reader no longer. Any other
     * note stays, such as NAMED_NOT_MINE, written once the document was taken.
     */
    async documentSkipped(paperlessId: number) {
      await db.delete(documentProblems).where(and(eq(documentProblems.paperlessId, paperlessId), inArray(documentProblems.reason, [SIGNED_OUT, QUEUED])));
    },
    /** The bill reader's sign-in (owner H3): set when a read is refused for it; cleared at worker start and on a read. */
    async setReaderSignedOut(signedOut: boolean) {
      if (signedOut) await db.insert(readerSignedOut).values({ since: now() }).onConflictDoNothing();
      else await db.delete(readerSignedOut);
    },
    /**
     * The sweep at sign-in (jobs.ts sweepSignedOut): takes the documents waiting on the reader, and those a crashed sweep
     * marked queued but may never have sent, and marks them queued. A second send for one whose job still waits is dropped
     * by pg-boss (sendIntake's singletonKey, the queue's `short` policy). ponytail: the mark and the sends are not one
     * transaction, so a job running at the sweep can get one more, which Intake skips once the first has taken the
     * document; if that ever costs a second read, send the jobs inside the marking transaction (pg-boss's `db` option, as
     * reactions/paperless.ts enqueueTo does).
     */
    async queueAwaitingReader() {
      const rows = await db.update(documentProblems).set({ reason: QUEUED, updatedAt: now() }).where(inArray(documentProblems.reason, [SIGNED_OUT, QUEUED])).returning({ id: documentProblems.paperlessId });
      // And every newer file its Claimant chose that is not read yet (owner P13): it is read on the next job for it.
      const rereads = await db.select({ id: documents.paperlessId }).from(documents).where(eq(documents.reread, true));
      return [...new Set([...rows, ...rereads].map((r) => r.id))].sort((a, b) => a - b);
    },
    /**
     * A document Dues has taken, as Intake reads it when paperless calls again (owner P4, P13): whose it is, the Bill it is
     * (null: a Payment proof), the file Dues holds (checksum and version; a null checksum: taken before 0036) and what is
     * known of a newer one. Null: not taken.
     */
    async heldFile(paperlessId: number) {
      const [row] = await db
        .select({ claimantId: documents.claimantId, billId: documents.billId, checksum: documents.checksum, version: documents.version, newer: documents.newer, setAside: documents.setAside, reread: documents.reread })
        .from(documents)
        .where(eq(documents.paperlessId, paperlessId));
      return row ?? null;
    },
    /** The person's own Bill holding this paperless document, by its Reference and its payment's; null: none of theirs. */
    async ownDocumentBill(actor: Actor, paperlessId: number) {
      const [row] = await db
        .select({ bill: bills.reference, payment: expenses.reference })
        .from(documents)
        .innerJoin(bills, eq(bills.id, documents.billId))
        .innerJoin(expenses, eq(expenses.id, bills.expenseId))
        .where(and(eq(documents.paperlessId, paperlessId), ownExpenses(actor), live));
      return row ?? null;
    },
    /** The Claimant's Bill that already holds a file with this checksum (the same-file rule, before the reader is asked). */
    async fileHeldBy(claimantId: string, checksum: string) {
      return (await fileHolder(db, claimantId, checksum)) ?? null;
    },
    /** The same file twice (document-intake): an admin's note naming the Bill that holds the file, and a Notice to its Claimant. */
    async documentHeldBy(paperlessId: number, billId: string) {
      const [holder] = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, billId));
      if (!holder) throw new Error(`books: no Bill ${billId} holds document ${paperlessId}`);
      await noteDocument(db, paperlessId, "same_file", now(), { unlessTaken: true, heldBy: billId });
    },

    /**
     * The Everyone page (everyone spec 25 Dec, §4): an admin by session only (anyone else is forbidden). Every OTHER Claimant
     * with a payment or a Claim, with their attention items and Home's three lists, and the items that belong to no Claimant
     * yet, from ONE snapshot read. Writes no Read entry: nothing is opened here, so a row's words come from the snapshot,
     * never from expense or claim (which record a look). Never the admin's own rows, never an Advance, nothing finished.
     * pay: the payment a row names (a bill's row: the payment holding the bill); billAmount: the bill's own; could: a Check's
     * other payments by their References. All for the words.
     */
    async everyone(actor: Actor, now: Date) {
      if (!mayEnter(actor) || !isAdmin(actor)) return forbidden;
      const snap = await attentionSnapshots(db, actor, "everyone");
      const others = snap.snapshots.filter((x) => x.claimantId !== actor.claimantId);
      const [items, { lists }, fundRows, people] = await Promise.all([
        itemsOver(actor, now, "everyone", snap),
        homeOver(snap),
        listFunds(db, actor, "settings"),
        others.length ? db.select({ id: claimantsTable.id, name: claimantsTable.name, email: claimantsTable.email }).from(claimantsTable).where(inArray(claimantsTable.id, others.map((x) => x.claimantId))) : [],
      ]);
      const expenseOf = new Map(snap.snapshots.flatMap((x) => x.snapshot.expenses.map((e) => [e.id, e] as const)));
      const billOf = new Map([...expenseOf.values()].flatMap((e) => e.bills.map((b) => [b.id, { expenseId: e.id, amount: b.amount }] as const)));
      const pay = (id: string | undefined) => {
        const e = id ? expenseOf.get(id) : undefined;
        return e ? { draft: e.draft, reference: snap.referenceOf(e.id), amount: e.amount, whatFor: e.whatFor, payee: e.vendor ?? e.payee, paidOn: e.paidOn } : null;
      };
      const who = new Map(people.map((p) => [p.id, p]));
      // A bill another person holds too: its holders, for "Choose who claims" (the page asks the engine whether it may). A
      // bill an admin chose who claims (a copy passed over for it, read from the snapshot) stays listed, "Choose again"
      // (owner ES15, 28 Dec 2026), unless another person's item lists it already (the same items as shared).
      const shared = [...new Set(items.flatMap((i) => (i.rule === "link_as_payback" && i.claimantId !== actor.claimantId ? [i.billId] : [])))];
      const listed = new Set(shared);
      // Only a pick that can still change, by the snapshot: the copy chosen and every copy passed over for it read, none on a
      // sent claim, reimbursed, cancelled or on a finished payment. The page asks the engine of those alone (load.ts).
      const copies = [...expenseOf.values()].flatMap((e) => e.bills.map((b) => ({ id: b.id, pickedInstead: b.pickedInstead ?? null, open: !locked(b) && !b.cancelled && !e.closedReason })));
      const picks = [...new Set(copies.flatMap((c) => c.pickedInstead ?? []))].filter((x) => copies.some((c) => c.id === x) && copies.every((c) => (c.id !== x && c.pickedInstead !== x) || c.open));
      const [choose, chosen] = shared.length || picks.length
        ? await db.transaction(async (tx) => {
            const of = (ids: string[]) => Promise.all(ids.map(async (id) => [id, await holdersWith(tx, id, actor.claimantId)] as const));
            return [new Map(await of(shared)), (await of(picks)).flatMap(([, h]) => (h ? [h] : []))] as const;
          })
        : [new Map<string, never>(), []];
      const needsOf = (claimantId: string) =>
        items.flatMap((i) => {
          if (i.claimantId !== claimantId) return [];
          const bill = "billId" in i && typeof i.billId === "string" ? billOf.get(i.billId) : undefined;
          const could = i.rule === "check_match" ? i.couldAlsoBe.map(snap.referenceOf) : [];
          return [{ ...i, pay: pay("expenseId" in i && typeof i.expenseId === "string" ? i.expenseId : bill?.expenseId), billAmount: bill?.amount ?? null, could, ...(i.rule === "link_as_payback" && { choose: choose.get(i.billId) ?? null }) }];
        });
      // A bill chosen already, on each other holder's row: their copy, its holders and who claims it now.
      const chosenOf = (claimantId: string) =>
        chosen.flatMap((c) => {
          const own = c.holders.find((h) => h.claimantId === claimantId);
          if (!own || c.holders.some((h) => listed.has(h.billId))) return [];
          return [{ rule: "chosen" as const, billId: own.billId, claimantId, reference: own.reference, pay: pay(own.expenseId), billAmount: billOf.get(own.billId)?.amount ?? null, could: [] as string[], choose: c }];
        });
      return {
        ok: true as const,
        people: others.map(({ claimantId, snapshot }) => {
          const l = lists.find((x) => x.claimantId === claimantId)!;
          const slice = { newIds: [], expenses: Object.fromEntries(snapshot.expenses.map((e) => [e.id, e])) };
          return {
            claimantId,
            name: who.get(claimantId)?.name ?? "",
            email: who.get(claimantId)?.email ?? "",
            needs: [needsOf(claimantId), chosenOf(claimantId)].flat(),
            toCheck: l.toCheck.length,
            waiting: l.waitingForInvoice.map((w) => {
              const e = expenseOf.get(w.expenseId)!;
              return { expenseId: e.id, reference: snap.referenceOf(e.id), payee: e.payee, vendor: e.vendor ?? null, whatFor: e.whatFor, fundId: e.fundId, paidOn: e.paidOn, paid: e.amount, waits: w.amount };
            }),
            ready: l.readyToFile.flatMap((f) => ((r) => (r.bills ? [{ fundId: f.fundId, ...r }] : []))(readyFigures(f))),
            sent: l.filedAwaitingMoney.map(({ claimId }) => {
              const row = snap.claimRows.find((r) => r.id === claimId)!;
              // Its lines as readClaim derives them, from the snapshot already read; its total as stored once sent.
              const view = claimView({ ...slice, claims: { [claimId]: claimStateOf(row) } }, claimId);
              return { claimId, label: snap.referenceOf(claimId), fundId: row.fundId, bills: view?.lines.length ?? 0, total: money(row.totalPaise, row.currency) ?? view?.total ?? null, submittedOn: row.submittedOn };
            }),
          };
        }),
        nobody: items.filter((i) => i.claimantId === null),
        funds: fundRows.map((f) => ({ id: f.id, name: f.name })),
      };
    },

    /** Whom the Actor's own Different bills told (DuplicateResolved.told, from the engine's events), by name only (PB4). */
    async toldName(actor: Actor, event: DuplicateEvent) {
      if (!mayEnter(actor) || event.by !== actor.claimantId || !event.told) return null;
      const [told] = await db.select({ name: claimantsTable.name }).from(claimantsTable).where(eq(claimantsTable.id, event.told));
      return told?.name ?? null;
    },

    /** Who holds a bill, for "Choose who claims" (holdersWith): an admin by session only; writes no Read row. */
    async holders(actor: Actor, billId: string) {
      if (!mayEnter(actor) || !isAdmin(actor)) return forbidden;
      const held = await db.transaction((tx) => holdersWith(tx, billId, actor.claimantId));
      return held ? { ok: true as const, ...held } : notFound;
    },

    /**
     * The attention list (reminders spec; design §8 `items(actor, now)`): every item whose condition holds at `now`, each
     * aged in its Claimant's zone and carrying that Claimant and the Reference of what it is about (the grouped Needs
     * description: each Expense's). The viewer's own; an admin by session sees every Claimant's (D6) only on the Everyone view
     * (owner M4). Nothing is stored.
     * A Possible duplicate names what its Bill meets: by its Reference (a Ledger line: its Claim's name) when it is the
     * same Claimant's, else only by whom it is already claimed (a Ledger line, or a Bill on a submitted Claim) or else held (a Draft Claim's too)
     * (duplicate-guard "Cross-Claimant disclosure"; owner, 12 Dec 2026: W2).
     */
    async items(actor: Actor, now: Date, view: View = "own") {
      if (!mayEnter(actor)) return forbidden;
      return { ok: true as const, items: await itemsOver(actor, now, view, await attentionSnapshots(db, actor, view)) };
    },

    /**
     * The Actor's own Notices (GLOSSARY; reminders `notices`), each with its Bill's Reference: read beside the attention list,
     * never part of it. Loads only the Expenses with a Notice standing, and any whose duplicate's copy is merged into one
     * of its Bills (which refuses the Undo it offers).
     */
    async notices(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      const standing = await db
        .select({ billId: bills.id, expenseId: bills.expenseId })
        .from(documents)
        .innerJoin(bills, eq(documents.billId, bills.id))
        .innerJoin(expenses, eq(bills.expenseId, expenses.id))
        .where(and(ownExpenses(actor), sql`(${documents.autoAttach} ->> 'notice')::boolean`));
      const billIds = standing.map((r) => r.billId);
      const merging = billIds.length ? await db.selectDistinct({ expenseId: bills.expenseId }).from(bills).where(inArray(bills.mergedInto, billIds)) : [];
      const loaded = await loadExpenses(db, actor, [...new Set([...standing, ...merging].map((r) => r.expenseId))], { withDocuments: true });
      const reference = new Map(loaded.flatMap((e) => e.bills.map((b) => [b.id, b.reference])));
      const said = notices(loaded.map((e) => e.state), await peersOf(db, billIds), await pointedAtOf(db, billIds));
      // The same file twice: the refused document, and the Bill of theirs that holds the file (document-intake).
      const sameFile = await db
        .select({ paperlessId: documentProblems.paperlessId, billId: bills.id, reference: bills.reference })
        .from(documentProblems)
        .innerJoin(bills, eq(bills.id, documentProblems.billId))
        .innerJoin(expenses, eq(expenses.id, bills.expenseId))
        .where(and(ownExpenses(actor), live, documentProblems.notice))
        .orderBy(documentProblems.paperlessId);
      // A bill an admin added as a different bill from the one already claimed (owner P5a), until acknowledged.
      const different = await db
        .select({ billId: bills.id, expenseId: bills.expenseId, reference: bills.reference, paise: bills.amountPaise, currency: bills.currency, admin: claimantsTable.name })
        .from(bills)
        .innerJoin(expenses, eq(expenses.id, bills.expenseId))
        .leftJoin(claimantsTable, eq(claimantsTable.id, bills.differentBy))
        .where(and(ownExpenses(actor), live, eq(bills.differentNotice, true)))
        .orderBy(bills.reference);
      // Another Claimant said a pair with a bill of theirs is different bills (owner, 28 Dec), until acknowledged: one per pair.
      const saidDifferent = await saidDifferentTo(db, actor.claimantId);
      // A pick's Notices (owner N19): passed over, with who claims it by name only (PB4); picked, with the admin who
      // picked; or the pick ended, the copy picked gone.
      const pickedBills = alias(bills, "picked_bills");
      const pickedExpenses = alias(expenses, "picked_expenses");
      const picks = await db
        .select({ billId: bills.id, expenseId: bills.expenseId, reference: bills.reference, pick: bills.pickNotice, claimedBy: claimantsTable.name })
        .from(bills)
        .innerJoin(expenses, eq(expenses.id, bills.expenseId))
        .leftJoin(pickedBills, eq(pickedBills.id, bills.pickedInstead))
        .leftJoin(pickedExpenses, eq(pickedExpenses.id, pickedBills.expenseId))
        .leftJoin(claimantsTable, eq(claimantsTable.id, pickedExpenses.claimantId))
        .where(and(ownExpenses(actor), live, isNotNull(bills.pickNotice)))
        .orderBy(bills.id);
      // Who picked: the actor of the Bill's latest PickedToClaim, read from the audit log (D2), never stored.
      const pickedIds = picks.filter((p) => p.pick === "picked").map((p) => p.billId);
      const pickers = pickedIds.length
        ? await db
            .select({ billId: auditLog.entityId, name: claimantsTable.name, payload: auditLog.payload })
            .from(auditLog)
            .innerJoin(claimantsTable, eq(claimantsTable.id, auditLog.actorId))
            .where(and(eq(auditLog.event, "PickedToClaim"), inArray(auditLog.entityId, pickedIds)))
            .orderBy(auditLog.id)
        : [];
      // The latest last, so it wins; with the share it cleared (PickedToClaim.shareCleared), as they claim the whole bill now.
      const pickedBy = new Map(pickers.map((r) => [r.billId, { name: r.name, shareCleared: (r.payload as { shareCleared?: Money } | null)?.shareCleared }]));
      return {
        ok: true as const,
        notices: [
          ...said.map((n) => ({ ...n, reference: reference.get(n.billId)! })),
          ...sameFile.map((r) => ({ notice: "same_file" as const, title: "Same file twice" as const, ...r })),
          ...different.map(({ billId, expenseId, reference, paise, currency, admin }) => ({
            notice: "different_bill" as const,
            ...DIFFERENT_BILL_WORDS.notice(billWords(reference, money(paise, currency)), admin ?? "an admin"),
            billId,
            expenseId,
            reference,
          })),
          ...saidDifferent.map(({ billId, expenseId, reference, by, pair }) => ({ notice: "said_different" as const, title: SAID_DIFFERENT_WORDS.title, text: SAID_DIFFERENT_WORDS.text(by ?? "Someone", reference), billId, expenseId, reference, pair })),
          ...picks.map(({ pick, claimedBy, ...r }) =>
            pick === "picked"
              ? { notice: "picked_you" as const, title: "You claim this bill" as const, ...r, pickedBy: pickedBy.get(r.billId)?.name ?? null, ...(pickedBy.get(r.billId)?.shareCleared && { shareCleared: pickedBy.get(r.billId)!.shareCleared }) }
              : pick === "pick_ended"
                ? { notice: "pick_ended" as const, title: "The pick for this bill ended" as const, ...r }
                : { notice: "picked_other" as const, title: "Someone else claims this bill" as const, ...r, claimedBy, ...(pick === "passed_over_off_draft" && { takenOffDraft: true as const }) },
          ),
        ],
      };
    },

    /**
     * Home's three lists (expense-tracking "Home lists and the Advance block") as data, each entry with its Claimant and
     * References: Waiting for invoice, Ready to file (one File per Claimant and Fund) and Filed awaiting money. Same view as items.
     */
    async home(actor: Actor, view: View = "own") {
      if (!mayEnter(actor)) return forbidden;
      return { ok: true as const, ...(await homeOver(await attentionSnapshots(db, actor, view))).read };
    },

    /**
     * The Actor's OWN open payments, from Home's snapshot read (an admin's own too): each with what the payment page's Move
     * to another payment shows, and whether it is in Waiting for invoice (waitingForInvoice, the one rule). Read on demand.
     */
    async openPayments(actor: Actor) {
      if (!mayEnter(actor)) return forbidden;
      const { snapshots, referenceOf } = await attentionSnapshots(db, actor, "own");
      const payments = snapshots.flatMap(({ snapshot }) =>
        snapshot.expenses
          .filter((e) => deriveExpense(e).status === "open")
          .map((e) => ({ id: e.id, reference: referenceOf(e.id), amount: e.amount, payee: e.vendor ?? e.payee, whatFor: e.whatFor, paidOn: e.paidOn, waiting: waitingForInvoice(e) })),
      );
      return { ok: true as const, payments };
    },

    /**
     * A payment's page (payment spec, 23 Dec): one of the Actor's OWN Expenses by the Reference shown ("E-213"), never
     * another Claimant's, an admin's by session included; its id, or not_found. withDeleted: a deleted one too (its Undo).
     */
    async ownExpenseId(actor: Actor, reference: string, { withDeleted = false } = {}) {
      if (!mayEnter(actor)) return forbidden;
      const [row] = await db
        .select({ id: expenses.id })
        .from(expenses)
        .where(and(eq(expenses.reference, reference), ownExpenses(actor), withDeleted ? undefined : live));
      return row ? { ok: true as const, id: row.id } : notFound;
    },

    /**
     * A look at another person's payment (everyone spec 25 Dec): any live, confirmed Expense by its Reference, for an admin by session
     * only; its id and owner, or not_found. Records nothing: the look page's one audited read is books.expense after it.
     */
    async anyExpenseId(actor: Actor, reference: string) {
      if (!mayEnter(actor) || !isAdmin(actor)) return forbidden;
      // a draft is not confirmed yet: not found, as an unsent claim is (spec Q11)
      const [row] = await db.select({ id: expenses.id, claimantId: expenses.claimantId }).from(expenses).where(and(eq(expenses.reference, reference), live, eq(expenses.draft, false)));
      return row ? { ok: true as const, id: row.id, claimantId: row.claimantId } : notFound;
    },

    /**
     * One Expense with its Bills; status, Open amount, why it is open and Bill status derived on read (design D3).
     * withDeleted: a deleted one too (status "deleted"), so a page can name what its Delete did.
     */
    async expense(actor: Actor, id: string, { withDeleted = false } = {}) {
      if (!mayEnter(actor)) return forbidden;
      const [found] = await loadExpenses(db, actor, [id], { withDeleted, withDocuments: true });
      if (!found) return notFound;
      const { row, bills: billStates, refunds: refundStates, state } = found;
      const derived = deriveExpense(state);
      // Closed as "paid back by" the paying Claimant: named, nothing else of their Payback (paybacks "Link confirmed").
      const [paidBackBy] = row.paidBackBy
        ? await db.select({ name: claimantsTable.name }).from(expenses).innerJoin(claimantsTable, eq(claimantsTable.id, expenses.claimantId)).where(eq(expenses.id, row.paidBackBy))
        : [];
      // "Same thing" moves no notes (owner W3): those of each Expense closed as a duplicate of this one are read here, marked as its.
      const duplicateNotes = await db
        .select({ expenseId: expenses.id, reference: expenses.reference, notes: sql<string>`${expenses.notes}` })
        .from(expenses)
        .where(and(eq(expenses.duplicateOf, row.id), isNotNull(expenses.notes)))
        .orderBy(expenses.id);
      // A payment that became a part (AddPart from a payment): the one it is part of, by its number.
      const [partOf] = state.partOf ? await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, state.partOf)) : [];
      // Its Orderer by name (null: Me), and whether its person payee's kind is still to ask (SPEC-people §1, §2).
      const orderer = row.ordererId ? (await db.select({ name: persons.name }).from(persons).where(eq(persons.id, row.ordererId)))[0] : undefined;
      const answered = row.payeeIsPerson && row.payee?.trim()
        ? await db.select({ kind: payeeKinds.kind }).from(payeeKinds).where(and(eq(payeeKinds.claimantId, row.claimantId), eq(payeeKinds.payee, payeeKey(row.payee))))
        : [];
      // One Payment for several invoices offered here: those invoice-only Expenses, by number and amount, while still there.
      const mergeWith = row.mergeWith?.length
        ? (await db.select({ expenseId: expenses.id, reference: expenses.reference, paise: expenses.amountPaise, currency: expenses.currency }).from(expenses).where(and(inArray(expenses.id, row.mergeWith), eq(expenses.claimantId, row.claimantId), isNull(expenses.deletedAt))).orderBy(expenses.id)).map(({ paise, currency, ...m }) => ({ ...m, amount: money(paise, currency) }))
        : [];
      await auditRead(actor, "expense", row); // after every other read: a read that throws records no look
      return {
        ok: true as const,
        expense: {
          id: row.id,
          reference: row.reference,
          status: derived.status,
          closedReason: state.closedReason,
          paidBackBy: paidBackBy?.name ?? null,
          openAmount: derived.openAmount,
          reason: derived.reason,
          amount: state.amount,
          /** Its Payment parts (partsOf): the first, then the added ones by day, each with its screenshots. */
          parts: partsOf(state),
          partOf: partOf ?? null,
          kind: row.kind,
          paidOn: row.paidOn,
          payee: row.payee,
          vendor: row.vendor,
          payback: row.payback,
          /** Ordered by, a Person's name; null: the Claimant ("Me"). A Payback's is its payee. */
          orderer: orderer?.name ?? null,
          /** A person payee whose kind its Claimant has not answered yet: the What for? step asks it (Kind of payment). */
          askKind: !!row.payeeIsPerson && !!row.payee?.trim() && !answered.length,
          orderRef: row.orderRef,
          whatFor: row.whatFor,
          fundId: row.fundId,
          purposeId: row.purposeId,
          paymentMethodId: row.paymentMethodId,
          upiRef: row.upiRef,
          notes: row.notes,
          duplicateNotes,
          mergeWith,
          source: row.source,
          bills: billStates.map((b) => ({
            id: b.id,
            reference: b.reference,
            kind: b.kind,
            amount: b.amount,
            billNo: b.billNo,
            billDate: b.billDate,
            differs: b.differs,
            vendor: b.vendor ?? null,
            gstin: b.gstin ?? null,
            // Every review field confirmed (Bill review's Confirm bill); otherwise its amount is estimated when it has a document.
            confirmed: billConfirmed(b),
            remarks: b.remarks, // the form's remarks column; a No bill always has one
            paidMoreReason: b.paidMoreReason ?? null, // why the Claimant paid more than the bill (S4)
            paidMoreReasonCounts: reasonCounts(state, b), // false once the Payment moves from the one it was given for: ask again
            fulfilledOn: b.fulfilledOn,
            cancelReason: b.cancelReason,
            closedAs: b.closedAs, // set on a remainder "No more invoices" closed out, so it is not read as Item cancelled
            status: shownBill(b),
            claim: b.claim, // the claim it is on: draft (the next claim), submitted (sent) or reimbursed; null when on none
            ...claimLine(state, b.id),
          })),
          refunds: refundStates.map((r) => ({
            id: r.id,
            reference: r.reference,
            amount: r.amount,
            receivedAmount: r.receivedAmount, // what actually came back; null until received
            reason: r.reason,
            claimAs: r.claimAs, // a partial Refund's, else null (O4)
            billId: r.billId,
            refundedOn: r.refundedOn,
            status: deriveRefund(r),
          })),
        },
      };
    },

    /**
     * The close sheet (expense-tracking "Closing an Expense" (D2)), so it renders without guessing: for this close
     * reason, each Bill with a document, with its Reference, amount, status and the choices it may take (none
     * preselected), the most kept Bills may total, and each expected Refund to answer; or the refusal CloseExpense would
     * give now (locked on a submitted Claim, invalid_transition when closed or settled).
     */
    async closeChoices(actor: Actor, id: string, reason: CloseReason) {
      if (!mayEnter(actor)) return forbidden;
      const [found] = await loadExpenses(db, actor, [id]);
      if (!found) return notFound;
      await auditRead(actor, "expense", found.row);
      const read = closeChoices({ newIds: [], expenses: { [found.state.id]: found.state } }, found.state.id, reason);
      if (!read.ok) return read;
      return {
        ok: true as const,
        bills: read.bills.map(({ billId, ...asked }) => {
          const b = found.bills.find((x) => x.id === billId)!;
          return { billId, reference: b.reference, amount: b.amount, status: shownBill(b), ...asked }; // choices, and recallFirst on a submitted Claim
        }),
        keepAtMost: read.keepAtMost,
        refunds: read.refunds.map((refundId) => {
          const r = found.refunds.find((x) => x.id === refundId)!;
          return { refundId, reference: r.reference, amount: r.amount };
        }),
      };
    },

    /**
     * The Order page from Books (W2.9), for an online Expense (else not_found): the Payment first, each Fulfilled Bill and each Refund with the commands open
     * now, "Still expected" with the leftover question, and a closed-out remainder with its Undo.
     */
    async order(actor: Actor, id: string) {
      if (!mayEnter(actor)) return forbidden;
      const [found] = await loadExpenses(db, actor, [id]);
      if (!found) return notFound;
      const { row, bills: billStates, refunds: refundStates, state } = found;
      const page = orderPage({ newIds: [], expenses: { [state.id]: state } }, state.id, actor, now());
      if (!page) return notFound; // only an online Expense has an Order page
      await auditRead(actor, "order", row);
      const derived = deriveExpense(state);
      const billOf = (billId: string) => billStates.find((b) => b.id === billId)!;
      const refundOf = (refundId: string) => refundStates.find((r) => r.id === refundId)!;
      return {
        ok: true as const,
        order: {
          // ponytail: Payment method and proof join with those entities (tasks 2.21, Phase 2).
          payment: {
            id: row.id,
            reference: row.reference,
            amount: state.amount,
            paidOn: row.paidOn,
            payee: row.payee,
            orderRef: row.orderRef,
            upiRef: row.upiRef,
            whatFor: row.whatFor,
          },
          status: derived.status,
          openAmount: derived.openAmount,
          reason: derived.reason,
          bills: page.bills.map(({ id: billId, status, commands }) => {
            const b = billOf(billId);
            return {
              id: b.id,
              reference: b.reference,
              kind: b.kind,
              amount: b.amount,
              // Its "Sold by" as read or typed; null: unknown.
              seller: b.vendor,
              description: b.description,
              remarks: b.remarks,
              billNo: b.billNo,
              billDate: b.billDate,
              differs: b.differs,
              fulfilledOn: b.fulfilledOn,
              status,
              ...claimLine(state, b.id),
              commands,
            };
          }),
          refunds: page.refunds.map(({ id: refundId, status, commands }) => {
            const r = refundOf(refundId);
            return { id: r.id, reference: r.reference, amount: r.amount, receivedAmount: r.receivedAmount, reason: r.reason, claimAs: r.claimAs, refundedOn: r.refundedOn, status, commands };
          }),
          // Every id goes with its Reference (ADR 0005).
          stillExpected: page.stillExpected && { ...page.stillExpected, reference: billOf(page.stillExpected.billId).reference },
          closedOut: page.closedOut && { ...page.closedOut, reference: billOf(page.closedOut.billId).reference },
        },
      };
    },
  };
}
