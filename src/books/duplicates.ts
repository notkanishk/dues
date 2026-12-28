// The duplicate guard's warnings (duplicate-guard "Warn rules", "Resolving a warning"): computed on read, as Reminders'
// items are. Nothing is stored per warning; a warning exists while its pair matches and is not remembered as different.
// Pure rules first, then the shell's loads, the ResolveDuplicate command and its write, as for Payment methods.
import { and, eq, isNotNull, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { auditLog, bills, claimants, claims, documents, duplicatePairs, expenses, ledgerLines, live } from "@/src/db/schema";
import { billNoForms, billSeller, compareBills, maySameSeller, normaliseBillNo, type Seller, vendorKey } from "./bill-numbers";
import type { Tx } from "./books";
import { type Actor, isAdmin, type Rejected, reject, rejectField, sharesFit } from "./core";
import { isUuid } from "./funds";
import { type Money, money } from "@/src/money/money";

/** The warn rules' thresholds, named in one place (design §1 Config). */
export const DUPLICATES = {
  /** Same amount and a similar vendor this many days apart or fewer, with no number to compare: a Possible duplicate. */
  windowDays: 7,
} as const;
const DAY = 86_400_000;

/** A Bill or a Ledger line as the warn rules see it. */
export type Seen = {
  readonly id: string;
  readonly kind: "bill" | "ledger";
  readonly claimantId: string;
  /** A Bill's Expense, or a Ledger line's Bill's; null for a Ledger line with no Bill behind it. */
  readonly expenseId: string | null;
  /** The Bill it is (a Bill) or records (a Ledger line; null for imported history). */
  readonly of: string | null;
  readonly billNo: string | null;
  readonly paise: number;
  /** Its business date (a Bill: its bill date, else its Expense's paid-on); null: unknown. */
  readonly date: string | null;
  /** Who was paid, as written (a Ledger line: its Bill's Expense's); null: unknown (as on imported Ledger lines). */
  readonly vendor: string | null;
  /** A Bill's seller as stored, when it has a GSTIN or a name; absent or null: none stored (a Ledger line stores none). */
  readonly seller?: Seller | null;
  /** A Bill a Move (MoveAttach) brought here: the Expense it took the document off. */
  readonly movedOff?: string | null;
  /** A Bill that is an Order's leftover claimed as a No bill (Claim without a bill). */
  readonly leftover?: boolean | null;
};
/** One Bill's Possible duplicate: the Bill it is about (always the Claimant's own) and the Bill or Ledger line it meets. */
export type DuplicateWarning = { readonly billId: string; readonly claimantId: string; readonly otherId: string; readonly otherClaimantId: string };

/** A pair stored once, whichever way round it is named: (a, b) and (b, a) are one key. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/**
 * "Similar vendor" (duplicate-guard "Warn rules"; proposed 10 Dec 2026, for the owner to confirm): the two names are
 * the same once case, spaces, punctuation and the words in SUFFIXES (Pvt Ltd, & Co…) are dropped, or one contains the
 * other and is 4 or more characters long. Unknown on either side is not similar (owner, 10 Dec 2026: "Ledger covered"
 * matches by vendor), so a vendor left out never learns of another Claimant's payment of that amount.
 */
export function similarVendor(a: string | null, b: string | null) {
  const [x, y] = [vendorKey(a ?? ""), vendorKey(b ?? "")].sort((p, q) => p.length - q.length) as [string, string];
  if (!x) return false;
  return x === y || (x.length >= 4 && y.includes(x));
}

/** A Bill's stored seller, its GSTIN and name, as one selection for every read of it. */
export const sellerColumns = { vendor: bills.vendor, gstin: bills.gstin };

/**
 * Whom an Expense was paid to, the warn rules' stand-in for a seller where a Bill stores none, and the Paid you back?
 * item's vendor: the vendor, else the payee, but a Payback's payee is
 * the colleague paid back, never the seller (paybacks "Payback Expense"), so its seller is unknown until a Bill names it.
 * Read as the colleague's seller, it made every Payback a known other seller of the shared Bill, so the pair warned as a
 * Possible duplicate and showed the payer the colleague's Bill id (owner PB4).
 */
/** An Order's leftover claimed as a No bill (Claim without a bill); null on a Ledger line with no Bill behind it. */
const leftover = sql<boolean | null>`${bills.kind} = 'no_bill' and ${bills.fromBillId} is not null`;
const vendorOrPayee = sql<string | null>`coalesce(${expenses.vendor}, case when ${expenses.payback} then null else ${expenses.payee} end)`;

const numbered = (s: Seen) => normaliseBillNo(s.billNo ?? "") !== "";
const withinWindow = (a: string | null, b: string | null) => !!a && !!b && Math.abs(Date.parse(a) - Date.parse(b)) <= DUPLICATES.windowDays * DAY;
/**
 * Whether two items warn: by the number rules when both have a number ("warn" only: a block refuses where the check
 * runs, never as an item), else by the ±7-day rule (an empty or separator-only number is no number).
 * A Bill's stored seller speaks for it; else its Expense's vendor stands in (vendorOrPayee). Two sellers may be one when
 * the block rules say so (maySameSeller: the same GSTIN or name, or nothing known to compare) or their names are similar;
 * else they are two different sellers ("No match" needs both known and different).
 */
function warns(a: Seen, b: Seen) {
  if (numbered(a) && numbered(b)) {
    const [sa, sb] = [a.seller ?? { vendor: a.vendor }, b.seller ?? { vendor: b.vendor }];
    const same = maySameSeller(sa, sb) || similarVendor(sa.vendor ?? null, sb.vendor ?? null);
    const sellerProxy = (s: Seen) => (same ? null : { vendor: s.id });
    return compareBills({ ...a, seller: sellerProxy(a) }, { ...b, seller: sellerProxy(b) }) === "warn";
  }
  return a.paise === b.paise && withinWindow(a.date, b.date) && similarVendor(a.vendor, b.vendor);
}

/**
 * A Move's invoice and the leftover No bill later claimed on the Expense it was moved off, whatever the amounts: the Move gave
 * that Expense its expected amount back, so if the invoice was its purchase after all, one purchase is claimed twice.
 */
const movedOffLeftover = (a: Seen, b: Seen) => !!a.movedOff && a.movedOff === b.expenseId && !!b.leftover;

/**
 * Every open warning among these Bills and Ledger lines, across all Claimants, but the pairs remembered as different.
 * Each is about a Bill: a Bill and a Ledger line warn on the Bill; two Bills of one Claimant warn once, on the newer
 * (the larger UUIDv7); two Claimants' Bills warn each Claimant on their own. Two Ledger lines warn nobody (no Bill to be
 * about: history is nobody's to resolve); never two Bills of one Expense, or a Bill and its own Ledger line.
 */
export function possibleDuplicates(seen: readonly Seen[], different: ReadonlySet<string>): DuplicateWarning[] {
  // Only candidates are compared: a warning needs the same amount (the ±7-day rule) or a shared form of the number (the
  // number rules). ponytail: still every pair within one amount, fine while no amount recurs thousands of times.
  const buckets = new Map<string, number[]>();
  const put = (key: string, i: number) => (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(i);
  seen.forEach((s, i) => {
    put(`paise:${s.paise}`, i);
    for (const form of billNoForms(s.billNo)) put(`no:${form}`, i);
    if (s.movedOff) put(`off:${s.movedOff}`, i);
    if (s.leftover && s.expenseId) put(`off:${s.expenseId}`, i);
  });
  const candidates = new Set<number>();
  for (const at of buckets.values()) for (const [k, i] of at.entries()) for (const j of at.slice(k + 1)) candidates.add(i * seen.length + j);
  const out: DuplicateWarning[] = [];
  for (const pair of [...candidates].sort((x, y) => x - y)) {
    const [a, b] = [seen[Math.floor(pair / seen.length)]!, seen[pair % seen.length]!];
    if (a.kind === "ledger" && b.kind === "ledger") continue; // two Ledger lines warn nobody
    if ((a.of && a.of === b.of) || (a.expenseId && a.expenseId === b.expenseId)) continue;
    if (different.has(pairKey(a.id, b.id)) || !(warns(a, b) || movedOffLeftover(a, b) || movedOffLeftover(b, a))) continue;
    const bills = [a, b].filter((s) => s.kind === "bill");
    const about = bills.length === 2 && a.claimantId === b.claimantId ? [a.id > b.id ? a : b] : bills;
    for (const s of about) {
      const other = s === a ? b : a;
      out.push({ billId: s.id, claimantId: s.claimantId, otherId: other.id, otherClaimantId: other.claimantId });
    }
  }
  // Rows arrive in no fixed order: sort, so the same books give the same list.
  return out.sort((x, y) => (x.billId === y.billId ? (x.otherId < y.otherId ? -1 : 1) : x.billId < y.billId ? -1 : 1));
}

/**
 * "Different" (duplicate-guard "Resolving a warning"): the pair never warns again, for either Claimant. "Same thing" is
 * core's KeepWhich ("Keep which?", owner W3), which closes one Expense as a duplicate; any close as duplicate (CloseExpense
 * too) ends the warning, as that Expense's Bills are no longer read, even one it leaves on its submitted Claim. billId: a
 * Bill the Actor reaches; otherId:
 * the Bill or Ledger line it meets, anyone's.
 */
export type ResolveDuplicate = { readonly type: "ResolveDuplicate"; readonly billId: string; readonly otherId: string; readonly as: "different" };
export const isDuplicateCommand = (command: { type: string }): command is ResolveDuplicate => command.type === "ResolveDuplicate";
/**
 * claimantId: the Bill's, whoever resolved it. by: who said it. told: the other side's Claimant when it is another
 * Claimant's Bill, whose warning ends too: told by a Notice (owner, 28 Dec).
 */
export type DuplicateEvent = { readonly type: "DuplicateResolved"; readonly as: "different"; readonly billId: string; readonly otherId: string; readonly claimantId: string; readonly by: string; readonly told?: string };
/** The Bill named, if the Actor reaches it (absent = not_found, so existence does not leak), and whether its pair warns now. */
export type DuplicateSlice = {
  readonly bill: { readonly id: string; readonly claimantId: string } | null;
  readonly warned: boolean;
  /**
   * The other side's Claimant and what it is, when the pair warns: their audit entry names it (D6). claimed: a Ledger line or
   * a Bill on a submitted Claim (openWarnings).
   */
  readonly other?: { readonly claimantId: string; readonly entity: "bill" | "ledger_line"; readonly claimed: boolean };
};

/** Pure: refusals first, so a refused command writes nothing. */
export function decideDuplicate(slice: DuplicateSlice, command: ResolveDuplicate, actor: Actor): { readonly ok: true; readonly events: readonly DuplicateEvent[] } | Rejected {
  if (!slice.bill) return reject("not_found");
  if (command.as !== "different") return rejectField("as");
  if (!slice.warned) return reject("invalid_transition"); // no warning, or one already resolved
  const theirs = slice.other && slice.other.claimantId !== slice.bill.claimantId ? slice.other : undefined;
  // another Claimant's claimed bill or Ledger line: an admin's step (P5a), also when it was claimed since the page asked
  if (theirs?.claimed && !isAdmin(actor)) return { ...reject("invalid_transition"), detail: "claimed" };
  const told = theirs?.entity === "bill" ? theirs.claimantId : undefined;
  return { ok: true, events: [{ type: "DuplicateResolved", as: "different", billId: slice.bill.id, otherId: command.otherId, claimantId: slice.bill.claimantId, by: actor.claimantId, ...(told && { told }) }] };
}

// ---- Shell ---------------------------------------------------------------------------------------------------------

type Q = Pick<NodePgDatabase, "select">;

/**
 * Every open warning now, across all Claimants (design D6: the guard's own read, never returned whole; only what a
 * warning names leaves Books): each Bill with an amount on a confirmed Expense that is not closed (or left on its submitted
 * Claim by a close other than as a duplicate), neither cancelled nor reimbursed (its Ledger line stands for it then), and
 * every Ledger line; less the pairs remembered as different. With
 * each Ledger line's Claim name, which names it to its own Claimant, and which Bills are on a submitted Claim.
 */
export async function openWarnings(q: Q) {
  const billRows = await q
    .select({
      id: bills.id,
      expenseId: bills.expenseId,
      claimantId: expenses.claimantId,
      claimId: bills.claimId,
      claimStatus: claims.status,
      billNo: bills.billNo,
      paise: bills.amountPaise,
      date: sql<string | null>`coalesce(${bills.billDate}, ${expenses.paidOn})::text`,
      vendor: vendorOrPayee,
      stored: sellerColumns,
      movedOff: bills.movedOff,
      leftover,
    })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .leftJoin(claims, eq(bills.claimId, claims.id))
    .where(
      and(
        isNull(bills.cancelledAt),
        isNotNull(bills.amountPaise),
        eq(expenses.draft, false),
        isNull(expenses.paidBackBy), // a colleague's copy merged into a Payback is that Payback's Bill now (owner PB2)
        live, // a deleted Expense warns of nothing (DeleteExpense)
        // A Bill a close left on its submitted Claim is still claimed, so still checked; but not one closed as a duplicate:
        // that close is "same thing", which ends the warning (duplicate-guard "Resolving a warning").
        or(isNull(expenses.closedReason), and(isNotNull(bills.leftOnClaim), ne(bills.leftOnClaim, "duplicate"))),
        or(isNull(claims.status), ne(claims.status, "reimbursed")),
      ),
    );
  // A Ledger line of a Bill is dated and named as that Bill's Expense is when it stores no bill date (reimbursement copies
  // only what was read); one with no Bill behind it (imported history) keeps what it stores, so its vendor is unknown.
  const lines = await q
    .select({
      id: ledgerLines.id,
      claimantId: ledgerLines.claimantId,
      claimName: ledgerLines.claimName,
      expenseId: bills.expenseId,
      of: ledgerLines.billId,
      billNo: ledgerLines.billNo,
      paise: ledgerLines.amountPaise,
      date: sql<string | null>`coalesce(${ledgerLines.billDate}, ${expenses.paidOn})::text`,
      vendor: vendorOrPayee,
      // A reimbursed Bill is its Ledger line here, so a Move's mark and a leftover travel with it.
      movedOff: bills.movedOff,
      leftover,
    })
    .from(ledgerLines)
    .leftJoin(bills, eq(ledgerLines.billId, bills.id))
    .leftJoin(expenses, eq(bills.expenseId, expenses.id));
  const pairs = await q.select({ a: duplicatePairs.a, b: duplicatePairs.b }).from(duplicatePairs);
  const seen: Seen[] = [
    ...billRows.map(({ claimId: _, claimStatus: __, stored, ...r }): Seen => ({ ...r, kind: "bill", of: r.id, paise: r.paise!, seller: billSeller(stored) ? stored : null })),
    ...lines.map(({ claimName: _, ...l }): Seen => ({ ...l, kind: "ledger" })),
  ];
  return {
    warnings: possibleDuplicates(seen, new Set(pairs.map((p) => pairKey(p.a, p.b)))),
    claimNames: new Map(lines.map((l) => [l.id, l.claimName])),
    /** The Bills on a submitted Claim: with the Ledger lines, what is already claimed; any other Bill (a Draft Claim's too) is only held. */
    onClaim: new Set(billRows.filter((r) => r.claimId && r.claimStatus !== "draft").map((r) => r.id)),
  };
}

/**
 * One side of a Bill another Claimant holds too, with no confirmed Payback link (paybacks "Unlinked shared Bill blocks both
 * Claimants"): whether each side is a Payback and offered to link (owner PB1, PB6), the other side's Payment (what an offer
 * says was paid back) and this side's vendor. The other side's ids stay here: Books passes on only who (owner PB4).
 */
export type SharedBill = DuplicateWarning & {
  readonly payback: boolean;
  readonly offered: boolean;
  readonly vendor: string | null;
  readonly otherPayback: boolean;
  readonly otherOffered: boolean;
  /** The other side's Expense is neither a draft nor closed. Only this boolean of it passes, never its ids or details (PB4). */
  readonly otherOpen: boolean;
  readonly otherPayment: Money | null;
  /** How many Claimants hold the other side's Bill besides its own: more than one, and no link may be made (three holders). */
  readonly otherHolders: number;
  /** This side was taken off its Draft Claim when the other side arrived, and the pair is unanswered since (takenOffDraft); absent: not. */
  readonly takenOffDraft?: boolean;
  /** Either side is on a submitted or reimbursed Claim: claimed already, so no link settles it (only the Claim guard's block). */
  readonly claimed: boolean;
  /** The other side's share (SetBillShare's check, Slice.peers only; never shown): absent or null, none said. */
  readonly otherShare?: Money | null;
  /** The other side's copy is on a Claim, a draft included (SetBillShare's check, Slice.peers only; never shown). */
  readonly otherOnClaim?: boolean;
  /** An admin picked this side's copy to claim the whole bill (owner N19): it is asked nothing. */
  readonly picked?: true;
  /** An admin picked the other side's copy, and this side arrived after: blocked, told so (owner, 15 Dec 2026). */
  readonly otherPicked?: true;
  /**
   * Shares (owner N18) among this copy's holders. own: this side said its share. others: none, some or all of the other
   * holders said theirs. left: this copy's total less the others' shares (null: total unknown). unsaid: the other holders
   * who have not said theirs, by id, sorted. fit: every share is said and they fit the bill, so nobody is blocked and no
   * one is asked (the pair is kept for Slice.peers: a share's change is still bounded by the others). Absent: none read.
   */
  readonly shares?: { readonly own: boolean; readonly others: "none" | "some" | "all"; readonly left: Money | null; readonly unsaid: readonly string[]; readonly fit: boolean };
};

/**
 * A Bill that still holds its number and its file for the duplicate guard, one rule for the number rules and the same-file
 * rule: not cancelled, not merged into another, its Expense neither paid back (a colleague's copy is the Payback's Bill
 * now, owner PB2) nor closed as a duplicate (a Bill left there is that duplicate's). Reads `bills` joined to `expenses`.
 * uploaderHoldsFile: the same, a paid-back copy included, still its Claimant's own file (the same-file refusal, books.ts
 * fileHolder); anyoneHoldsFile: the guard's, across Claimants.
 */
export const uploaderHoldsFile = and(isNull(bills.cancelledAt), isNull(bills.mergedInto), isNull(expenses.duplicateOf), live);
export const anyoneHoldsFile = and(uploaderHoldsFile, isNull(expenses.paidBackBy), isNull(bills.pickedInstead));

/** A Bill as the duplicate guard's block reads it: whose, its number, amount and seller, and its file's checksum. */
export type Held = { readonly id: string; readonly claimantId: string; readonly billNo: string | null; readonly paise: number | null; readonly seller: Seller | null; readonly checksum: string | null };
/** A bill arriving, as the guard reads it: a Bill's, or (no id) one not yet any Bill's. */
export type Incoming = Omit<Held, "id"> & { readonly id?: string };

/**
 * The duplicate guard's block between two Bills, the one rule every path asks (duplicate-guard "Block rules"): the number
 * rules block (both numbered, one amount, sellers as maySameSeller reads them), or two Claimants hold one file (one
 * checksum, owner Q10, 13 Dec 2026), whatever either reading says. The Claimant's own same file is refused at attach
 * instead (document-intake "Same file twice").
 */
export function heldTwice(a: Incoming, b: Held) {
  return a.id !== b.id && matchRules.some((rule) => {
    const key = rule.keyOf(a);
    return key !== null && key === rule.keyOf(b) && rule.holds(a, b);
  });
}

/**
 * heldTwice's rules, each with the key two bills must share before it can hold (one source for heldTwice and
 * heldTwiceAmong's index): one file across two Claimants, or the number rules' block between two numbered bills of one amount.
 */
const matchRules: readonly { keyOf: (b: Incoming) => string | null; holds: (a: Incoming, b: Held) => boolean }[] = [
  { keyOf: (b) => (b.checksum ? `file:${b.checksum}` : null), holds: (a, b) => a.claimantId !== b.claimantId },
  {
    keyOf: (b) => (b.billNo !== null && b.paise !== null ? `amount:${b.paise}` : null),
    holds: (a, b) => a.paise !== null && b.paise !== null && compareBills({ billNo: a.billNo, paise: a.paise, seller: a.seller }, { billNo: b.billNo, paise: b.paise, seller: b.seller }) === "block",
  },
];
const matchKeys = (b: Incoming) => matchRules.map((rule) => rule.keyOf(b)).filter((key) => key !== null);

/**
 * heldTwice over many rows: the rows it holds twice with a bill, in their order, each found by a key it shares with the bill
 * (matchKeys) instead of a scan of every row, which is Bills × rows on an admin's Everyone view.
 */
export function heldTwiceAmong<T extends Held>(rows: readonly T[]) {
  const rowsByKey = Map.groupBy(
    rows.flatMap((row, index) => matchKeys(row).map((key) => ({ key, index }))),
    (r) => r.key,
  );
  return (a: Incoming): T[] => {
    const indexes = new Set(matchKeys(a).flatMap((key) => (rowsByKey.get(key) ?? []).map((r) => r.index)));
    return [...indexes].sort((x, y) => x - y).map((i) => rows[i]!).filter((b) => heldTwice(a, b));
  };
}

/**
 * Every live Bill (anyoneHoldsFile) the guard could match with one of these: a numbered one of the same amount, or one holding
 * the same file. One read, unscoped on purpose (design D6), with what both the Claim guard and the Payback prompt need.
 */
export async function liveBillsLike(q: Q, held: readonly Pick<Held, "billNo" | "paise" | "checksum">[], holds: SQL | undefined = anyoneHoldsFile) {
  const paise = [...new Set(held.flatMap((h) => (h.billNo !== null && h.paise !== null ? [h.paise] : [])))];
  const sums = [...new Set(held.flatMap((h) => h.checksum ?? []))];
  // One array parameter each (= any), so a long list never runs into Postgres's parameter limit.
  return paise.length || sums.length
    ? liveBills(q, or(paise.length ? and(isNotNull(bills.billNo), sql`${bills.amountPaise} = any(${sql.param(paise)}::bigint[])`) : undefined, sums.length ? sql`${documents.checksum} = any(${sql.param(sums)}::text[])` : undefined), holds)
    : [];
}
const liveBills = (q: Q, where: SQL | undefined, holds: SQL | undefined = anyoneHoldsFile) =>
  q
    .select({
      id: bills.id,
      expenseId: bills.expenseId,
      claimantId: expenses.claimantId,
      billNo: bills.billNo,
      paise: bills.amountPaise,
      seller: sellerColumns,
      checksum: documents.checksum,
      claimId: bills.claimId,
      submitted: sql<boolean>`${claims.status} is distinct from 'draft' and ${claims.id} is not null`,
      name: claimants.name,
      payback: expenses.payback,
      offered: bills.paybackOffered,
      vendor: vendorOrPayee,
      payment: expenses.amountPaise,
      currency: expenses.currency,
      share: bills.sharePaise,
      open: sql<boolean>`not ${expenses.draft} and ${expenses.closedReason} is null`,
      // An admin picked this copy to claim the bill (owner N19): a live copy is passed over for it.
      picked: sql<boolean>`exists (select 1 from bills p join expenses pe on pe.id = p.expense_id where p.picked_instead = ${bills.id} and pe.deleted_at is null)`,
    })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .leftJoin(documents, eq(documents.paperlessId, bills.paperlessId))
    .leftJoin(claims, eq(claims.id, bills.claimId))
    .leftJoin(claimants, eq(claimants.id, expenses.claimantId))
    .where(and(where, holds));

/**
 * Each of these Bills another Claimant holds too, with no confirmed Payback link: two Claimants' live Bills the guard blocks
 * on (heldTwice), as the Claim guard's `shared` block reads them (books.ts duplicatesOf). One entry for each of these
 * Bills' sides, so each is asked. Unscoped on purpose (design D6). A linked pair's merged copy sits on a paid-back Expense,
 * so it is never here (paybacks "Payback is not a duplicate"); nor is a Same thing's merged copy, or a Bill left on the
 * Expense it closed as a duplicate. A pair whose shares fit is here, marked (shares.fit): blocked by nothing, asked nothing.
 */
// ponytail: three reads per call (these Bills, what they match, what those match, for otherHolders), each by amount or
// checksum (documents_checksum_idx), bounded by the Bills asked about; Home's and the attention list's Everyone view asks
// about every Claimant's Bills. An index on bills (amount_paise) where bill_no is not null if that read slows.
export async function sharedBills(q: Q, billIds: readonly string[]): Promise<SharedBill[]> {
  if (!billIds.length) return [];
  const asked = await liveBills(q, sql`${bills.id} = any(${sql.param([...billIds])}::uuid[])`);
  const near = await liveBillsLike(q, asked);
  const rows = [...new Map([...near, ...(await liveBillsLike(q, near))].map((r) => [r.id, r])).values()];
  const heldTwiceWith = heldTwiceAmong(rows);
  const pairsOf = (a: Held) => heldTwiceWith(a).filter((b) => a.claimantId !== b.claimantId);
  const holdersOf = new Map<string, number>();
  const holders = (b: Held) => {
    if (!holdersOf.has(b.id)) holdersOf.set(b.id, new Set(pairsOf(b).map((c) => c.claimantId)).size);
    return holdersOf.get(b.id)!;
  };
  const out = asked.flatMap((a) => {
    const pairs = pairsOf(a);
    const said = pairs.filter((b) => b.share !== null);
    const shares = {
      own: a.share !== null,
      others: said.length === 0 ? ("none" as const) : said.length === pairs.length ? ("all" as const) : ("some" as const),
      left: money(a.paise === null ? null : a.paise - said.reduce((t, b) => t + b.share!, 0), a.currency),
      unsaid: [...new Set(pairs.filter((b) => b.share === null).map((b) => b.claimantId))].sort(),
      fit: sharesFit([a, ...pairs]), // each claims their own share
    };
    return pairs.map(
      (b): Omit<SharedBill, "takenOffDraft"> => ({
        billId: a.id,
        claimantId: a.claimantId,
        otherId: b.id,
        otherClaimantId: b.claimantId,
        payback: a.payback,
        offered: a.offered,
        vendor: a.vendor,
        otherPayback: b.payback,
        otherOffered: b.offered,
        otherOpen: b.open,
        otherPayment: money(b.payment, b.currency),
        otherHolders: holders(b),
        claimed: a.submitted || b.submitted,
        otherShare: money(b.share, b.currency),
        otherOnClaim: b.claimId !== null,
        shares,
        ...(a.picked && { picked: true as const }),
        ...(b.picked && { otherPicked: true as const }),
      }),
    );
  });
  const expenseOf = new Map([...asked, ...rows].map((r) => [r.id, r.expenseId]));
  const off = await takenOffDraft(q, out.map((p) => ({ ...p, expenseId: expenseOf.get(p.billId)!, otherExpenseId: expenseOf.get(p.otherId)! })));
  return out.map((p, i) => ({ ...p, takenOffDraft: off[i]! })).sort((x, y) => (x.billId === y.billId ? (x.otherId < y.otherId ? -1 : 1) : x.billId < y.billId ? -1 : 1));
}

/**
 * Each of these Bills, still live, whose copy another Claimant recorded as returned (ReturnBill, or the rest of it back): this
 * Bill and who returned theirs, by id. Matched as the guard matches two holders' copies (heldTwice). Unscoped on purpose
 * (design D6): only that someone returned it, and who, ever reaches the other holder (reminders "shared_returned").
 */
export async function returnedCopies(q: Q, billIds: readonly string[]): Promise<{ billId: string; returnedBy: string }[]> {
  if (!billIds.length) return [];
  const asked = await liveBills(q, sql`${bills.id} = any(${sql.param([...billIds])}::uuid[])`);
  const returned = heldTwiceAmong(await liveBillsLike(q, asked, and(eq(bills.cancelReason, "returned"), isNull(bills.mergedInto), isNull(expenses.duplicateOf), live)));
  return asked.flatMap((a) => returned(a).filter((b) => b.claimantId !== a.claimantId).map((b) => ({ billId: a.id, returnedBy: b.claimantId })));
}

/**
 * "Taken off your draft" (paybacks "Taken off the draft is said once"), derived from the audit log (D2; never stored, D3):
 * this side's latest move on or off a Claim is a BillRemovedFromClaim with sameFile, made in the command that brought the
 * other side (the other side has an audit entry at that moment), and no answer to the pair since (an offer cleared on
 * either Bill: a no, a withdrawal, a link; a link or its Undo on either Expense). A pair that comes apart and forms again
 * with another Bill is not said again.
 */
// One read of the pairs' audit entries, by audit_log_entity_id_idx.
async function takenOffDraft(q: Q, pairs: readonly { billId: string; expenseId: string; otherId: string; otherExpenseId: string }[]) {
  if (!pairs.length) return [];
  const ids = [...new Set(pairs.flatMap((p) => [p.billId, p.otherId, p.expenseId, p.otherExpenseId]))];
  const rows = await q
    .select({ id: auditLog.id, at: auditLog.at, event: auditLog.event, entityId: auditLog.entityId, sameFile: sql<boolean>`coalesce((${auditLog.payload} ->> 'sameFile')::boolean, false)` })
    .from(auditLog)
    .where(sql`${auditLog.entityId} = any(${sql.param(ids)}::uuid[])`);
  const entriesById = Map.groupBy(rows, (r) => r.entityId);
  const entriesOf = (...ids: string[]) => ids.flatMap((id) => entriesById.get(id) ?? []);
  return pairs.map((p) => {
    const moves = entriesOf(p.billId).filter((r) => r.event === "BillRemovedFromClaim" || r.event === "BillAddedToClaim");
    const last = moves.reduce<(typeof rows)[number] | undefined>((x, r) => (!x || r.id > x.id ? r : x), undefined);
    if (last?.event !== "BillRemovedFromClaim" || !last.sameFile) return false;
    if (!entriesOf(p.otherId).some((r) => r.at.getTime() === last.at.getTime())) return false;
    return !entriesOf(...new Set([p.billId, p.otherId, p.expenseId, p.otherExpenseId])).some(
      (r) =>
        r.id > last.id &&
        ((r.event === "PaybackOfferCleared" && (r.entityId === p.billId || r.entityId === p.otherId)) ||
          ((r.event === "PaybackLinked" || r.event === "PaybackLinkUndone") && (r.entityId === p.expenseId || r.entityId === p.otherExpenseId))),
    );
  });
}

/** The Bill, with its Claimant, if the Actor reaches it: their own, or any for an admin by session (D6). */
async function reachedBill(q: Q, actor: Actor, billId: string) {
  if (!isUuid(billId)) return null;
  const [row] = await q
    .select({ id: bills.id, claimantId: expenses.claimantId })
    .from(bills)
    .innerJoin(expenses, eq(bills.expenseId, expenses.id))
    .where(and(eq(bills.id, billId), isAdmin(actor) ? undefined : eq(expenses.claimantId, actor.claimantId)));
  return row ?? null;
}

/**
 * Whose locks (D5): the Bill's Claimant and the other side's, in ID order (design: cross-Claimant duplicate resolution
 * takes both). The other side is read unscoped, only to lock; nothing about it is returned.
 */
export async function duplicateOwners(tx: Tx, actor: Actor, command: ResolveDuplicate): Promise<string[]> {
  const bill = await reachedBill(tx, actor, command.billId);
  if (!bill) return [actor.claimantId];
  const other = isUuid(command.otherId)
    ? ((await tx.select({ id: expenses.claimantId }).from(bills).innerJoin(expenses, eq(bills.expenseId, expenses.id)).where(eq(bills.id, command.otherId)))[0] ??
      (await tx.select({ id: ledgerLines.claimantId }).from(ledgerLines).where(eq(ledgerLines.id, command.otherId)))[0])
    : undefined;
  return [...new Set([bill.claimantId, ...(other ? [other.id] : [])])].sort();
}

export async function loadDuplicateSlice(tx: Tx, actor: Actor, command: ResolveDuplicate): Promise<DuplicateSlice> {
  const bill = await reachedBill(tx, actor, command.billId);
  if (!bill) return { bill: null, warned: false };
  const { warnings, claimNames, onClaim } = await openWarnings(tx);
  const w = warnings.find((w) => pairKey(w.billId, w.otherId) === pairKey(bill.id, command.otherId));
  if (!w) return { bill, warned: false };
  const other = { claimantId: w.billId === bill.id ? w.otherClaimantId : w.claimantId, entity: claimNames.has(command.otherId) ? ("ledger_line" as const) : ("bill" as const), claimed: claimNames.has(command.otherId) || onClaim.has(command.otherId) };
  return { bill, warned: true, other };
}

/**
 * Audit entries (D2): the Bill's Claimant owns it, whoever acts. A pair across two Claimants is also the other's: a second
 * entry, on their Bill or Ledger line, owned by them, with the same actor (D6).
 */
export const duplicateEntries = (events: readonly DuplicateEvent[], other: DuplicateSlice["other"]) =>
  events.flatMap((event) => {
    const entry = { event: event.type, fromState: "possible_duplicate", toState: event.as, payload: event };
    return [
      { ...entry, ownerId: event.claimantId, entity: "bill", entityId: event.billId },
      ...(other && other.claimantId !== event.claimantId ? [{ ...entry, ownerId: other.claimantId, entity: other.entity, entityId: event.otherId }] : []),
    ];
  });

/** A pair's token: names one pair to the told Claimant without the other side's id (PB4). */
const pairToken = sql<string>`md5(${duplicatePairs.a}::text || ${duplicatePairs.b}::text)`;
/**
 * The "different bills" Notices to this Claimant still standing (owner, 28 Dec): one per pair another Claimant said is
 * different, on a live Bill of theirs, until its OK (NoticeAcknowledged with the pair's token). duplicate_pairs is append-only
 * (0024), so the OK is read from the audit log (D2). Who said it by name only (PB4).
 */
export async function saidDifferentTo(q: Q, claimantId: string, billId?: string) {
  return q
    .select({ billId: bills.id, expenseId: bills.expenseId, reference: bills.reference, by: claimants.name, pair: pairToken })
    .from(duplicatePairs)
    .innerJoin(bills, or(eq(bills.id, duplicatePairs.a), eq(bills.id, duplicatePairs.b)))
    .innerJoin(expenses, eq(expenses.id, bills.expenseId))
    .leftJoin(claimants, eq(claimants.id, duplicatePairs.saidBy))
    .where(
      and(
        eq(duplicatePairs.told, claimantId),
        eq(expenses.claimantId, claimantId),
        live,
        billId ? eq(bills.id, billId) : undefined,
        sql`not exists (select 1 from ${auditLog} where ${auditLog.entityId} = ${bills.id} and ${auditLog.event} = 'NoticeAcknowledged' and ${auditLog.payload} ->> 'pair' = ${pairToken})`,
      ),
    )
    .orderBy(bills.reference, duplicatePairs.createdAt, claimants.name);
}

export async function writeDuplicate(tx: Tx, event: DuplicateEvent, at: Date) {
  const [a, b] = [event.billId, event.otherId].sort() as [string, string];
  await tx.insert(duplicatePairs).values({ a, b, createdAt: at, saidBy: event.by, told: event.told ?? null });
}
