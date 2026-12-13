// Import of existing claim history into the Ledger (design "Import of existing claim history into the Ledger", D9;
// duplicate-guard "Ledger import"): the history file's rows, read purely, and ImportLedgerLines, an admin's command.
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { claimants, ledgerLines } from "@/src/db/schema";
import { type Money, sum } from "@/src/money/money";
import { parseAmount, parseDateText } from "@/src/review/state";
import { normaliseBillNo } from "./bill-numbers";
import type { Tx } from "./books";
import { type Actor, isAdmin, type Rejected, reject, rejectField } from "./core";
import { isUuid } from "./funds";

/** One history row: its line in the file, an ISO date or none, the Bill number or none, the amount in paise, its Claim's name. */
export type LedgerRow = {
  readonly line: number;
  readonly date: string | null;
  readonly billNo: string | null;
  readonly description: string | null;
  readonly amountPaise: number;
  readonly claimName: string;
};
/** A row that cannot be taken, by its line and the first column at fault ("header": the file has not all five columns). */
export type Unparseable = { readonly line: number; readonly reason: "header" | "columns" | "date" | "bill_no" | "amount" | "claim" };

const COLUMNS = ["date", "bill_no", "description", "amount", "claim"] as const;
const tidy = (s: string | null) => s?.trim().replace(/\s+/g, " ") || null;

/** RFC 4180 records: commas and newlines inside quotes, "" for a quote; each with the line it starts on. */
function records(text: string) {
  const out: { line: number; fields: string[] }[] = [];
  let [fields, field, quoted, line, start] = [[] as string[], "", false, 1, 1];
  const end = () => {
    fields.push(field);
    if (fields.length > 1 || fields[0] !== "") out.push({ line: start, fields }); // a blank line is no record
    [fields, field] = [[], ""];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
      if (c === "\n") line++;
    } else if (c === '"') quoted = true;
    else if (c === ",") fields.push(field), (field = "");
    else if (c === "\n") end(), (start = ++line);
    else if (c !== "\r") field += c;
  }
  end();
  return out;
}

/** The one validator of a row, for the parser's output and for any other caller of ImportLedgerLines: the column at fault, or null. */
export function invalidRow(row: LedgerRow): Unparseable["reason"] | null {
  if (row.date !== null && (typeof row.date !== "string" || parseDateText(row.date) !== row.date)) return "date";
  if (row.billNo !== null && (typeof row.billNo !== "string" || !tidy(row.billNo))) return "bill_no";
  if (!Number.isSafeInteger(row.amountPaise) || row.amountPaise <= 0) return "amount";
  if (typeof row.claimName !== "string" || !tidy(row.claimName)) return "claim";
  return null;
}

/**
 * The history file (FUNCTIONAL "Ledger line (history)": date, bill_no, description, amount, claim, found by the header) as
 * rows: dates as review reads a printed one (ISO, 05/04/2025, 5-Apr-2025), amounts as typed ones (₹, Rs and grouping
 * allowed), exact paise. A row it cannot read is named, never guessed at or dropped silently.
 */
export function parseLedgerCsv(text: string): { rows: LedgerRow[]; unparseable: Unparseable[] } {
  const [header, ...body] = records(text.replace(/^﻿/, ""));
  const at = COLUMNS.map((c) => header?.fields.findIndex((h) => h.trim().toLowerCase() === c) ?? -1);
  if (at.includes(-1)) return { rows: [], unparseable: [{ line: header?.line ?? 1, reason: "header" }] };
  const [date, billNo, description, amount, claim] = at as [number, number, number, number, number];
  const rows: LedgerRow[] = [];
  const unparseable: Unparseable[] = [];
  for (const { line, fields } of body) {
    if (fields.length !== header!.fields.length) {
      unparseable.push({ line, reason: "columns" });
      continue;
    }
    const day = tidy(fields[date]!);
    const row = {
      line,
      date: day && (parseDateText(day) ?? day), // kept as written when it is no date, so the validator names it
      billNo: tidy(fields[billNo]!),
      description: tidy(fields[description]!),
      amountPaise: parseAmount(fields[amount]!)?.paise ?? NaN,
      claimName: tidy(fields[claim]!) ?? "",
    };
    const reason = invalidRow(row);
    if (reason) unparseable.push({ line, reason });
    else rows.push(row);
  }
  return { rows, unparseable };
}

/**
 * Each row's key: a hash of its normalised content (spaces tidied) and its position among the rows of its Claim, so two
 * identical rows of one Claim stay two lines and a re-run imports nothing twice.
 * ponytail: a row inserted mid-Claim in the source shifts the later rows' positions and so their keys; the dry run's
 * `imported` count shows it before a real run.
 */
export function importKeys(rows: readonly LedgerRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const claim = tidy(r.claimName) ?? "";
    const position = (seen.get(claim) ?? 0) + 1;
    seen.set(claim, position);
    const content = [r.date, tidy(r.billNo), tidy(r.description), r.amountPaise, claim, position];
    return createHash("sha256").update(JSON.stringify(content)).digest("hex");
  });
}

/** Rows the guard would take for one Bill (the D4 block tier, sellers unknown): the same number, 4+ characters, the same amount. */
function collisions(rows: readonly LedgerRow[]) {
  const groups = Map.groupBy(
    rows.filter((r) => r.billNo && normaliseBillNo(r.billNo).length >= 4),
    (r) => `${normaliseBillNo(r.billNo!)}|${r.amountPaise}`,
  );
  return [...groups.values()].filter((g) => g.length > 1).map((g) => g.map((r) => r.line));
}

export type ImportLedgerLines = { readonly type: "ImportLedgerLines"; readonly claimantId: string; readonly rows: readonly LedgerRow[]; readonly dryRun: boolean };
export const isLedgerImportCommand = (command: { type: string }): command is ImportLedgerLines => command.type === "ImportLedgerLines";

/**
 * The batch's report, a dry run's and a real run's alike: rows it takes, how many are new (imported, or would be), each
 * Claim's row count and exact total in order first met, rows that collide with each other (flagged, not rejected: history
 * is recorded as it happened), and rows it cannot take (a dry run only: a real run with any is refused).
 */
export type LedgerImported = {
  readonly type: "LedgerImported";
  readonly claimantId: string;
  readonly dryRun: boolean;
  readonly rows: number;
  readonly imported: number;
  readonly perClaim: readonly { readonly claimName: string; readonly rows: number; readonly total: Money }[];
  readonly collisions: readonly (readonly number[])[];
  readonly unparseable: readonly Unparseable[];
};

export type LedgerImportSlice = { readonly exists: boolean; readonly rows: readonly LedgerRow[]; readonly keys: readonly string[]; readonly stored: ReadonlySet<string> };

/** The Claimant whose Ledger it is: their lock (D5), so two imports of one history never race. */
export const ledgerImportOwners = (command: ImportLedgerLines) => (isUuid(command.claimantId) ? [command.claimantId] : []);

/** The valid rows, their keys and which of those are stored already, read under the Claimant's lock. */
export async function loadLedgerImportSlice(tx: Tx, command: ImportLedgerLines): Promise<LedgerImportSlice> {
  const exists = isUuid(command.claimantId) && (await tx.select({ id: claimants.id }).from(claimants).where(eq(claimants.id, command.claimantId))).length > 0;
  const rows = Array.isArray(command.rows) ? command.rows.filter((r) => !invalidRow(r)) : [];
  const keys = importKeys(rows);
  const stored = exists && keys.length ? await tx.select({ key: ledgerLines.importKey }).from(ledgerLines).where(and(eq(ledgerLines.claimantId, command.claimantId), inArray(ledgerLines.importKey, keys))) : [];
  return { exists, rows, keys, stored: new Set(stored.map((s) => s.key!)) };
}

/** Only an admin by session imports (design: admin Actor), for a Claimant who exists. */
export function decideLedgerImport(slice: LedgerImportSlice, command: ImportLedgerLines, actor: Actor): { ok: true; event: LedgerImported } | Rejected {
  if (!isAdmin(actor)) return reject("forbidden");
  if (!slice.exists) return reject("not_found");
  if (!Array.isArray(command.rows)) return rejectField("rows");
  const unparseable = command.rows.flatMap((r) => {
    const reason = invalidRow(r);
    return reason ? [{ line: r.line, reason }] : [];
  });
  if (unparseable.length && command.dryRun !== true) return rejectField("rows");
  const perClaim = [...Map.groupBy(slice.rows, (r) => tidy(r.claimName)!)].map(([claimName, rows]) => ({ claimName, rows: rows.length, total: sum(rows.map((r) => ({ paise: r.amountPaise, currency: "INR" as const }))) }));
  return {
    ok: true,
    event: {
      type: "LedgerImported",
      claimantId: command.claimantId,
      dryRun: command.dryRun === true,
      rows: slice.rows.length,
      imported: slice.keys.filter((k) => !slice.stored.has(k)).length,
      perClaim,
      collisions: collisions(slice.rows),
      unparseable,
    },
  };
}

/** One audit entry per batch, on the Claimant, and none for a dry run or a batch that adds nothing. */
export const ledgerImportEntries = (event: LedgerImported) =>
  event.dryRun || event.imported === 0 ? [] : [{ ownerId: event.claimantId, event: event.type, entity: "claimant", entityId: event.claimantId, fromState: null, toState: null, payload: event }];

/** Appends the new rows as `source = import` lines; a stored key is skipped (the unique index makes a racing re-run harmless). */
export async function writeLedgerImport(tx: Tx, slice: LedgerImportSlice, event: LedgerImported, at: Date) {
  if (event.dryRun || event.imported === 0) return;
  const values = slice.rows.map((r, i) => ({
    claimantId: event.claimantId,
    claimName: tidy(r.claimName)!,
    billNo: tidy(r.billNo),
    billDate: r.date,
    description: tidy(r.description),
    amountPaise: r.amountPaise,
    source: "import",
    importKey: slice.keys[i]!,
    createdAt: at,
  }));
  await tx
    .insert(ledgerLines)
    .values(values.filter((v) => !slice.stored.has(v.importKey)))
    .onConflictDoNothing({ target: [ledgerLines.claimantId, ledgerLines.importKey], where: sql`${ledgerLines.importKey} is not null` });
}
