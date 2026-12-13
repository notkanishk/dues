// Imports the maintainer's claim history into the Ledger (design "Import of existing claim history into the Ledger";
// duplicate-guard "Ledger import") through Books' ImportLedgerLines, as the admin named, who must be signed in to Dues (as
// scripts/set-form-template.ts). A dry run by default: it reports the row count, each Claim's rows and total, colliding
// rows and rows it cannot read, and writes nothing. Only --commit writes, and only when every row was read. The maintainer
// runs it; compare the dry run's counts and totals with the source first. The Ledger is append-only: an import cannot be
// taken back, so the report's first line names whose Ledger and which database, and a file that would add rows to a
// Claimant with imported lines, unless it is a full re-run (an edited, reordered or inserted row), is refused without
// --allow-partial.
// Run where DATABASE_URL reaches the Dues database (it refuses to run without it):
//   bun scripts/import-ledger.ts <ledger.csv> <claimant id> <admin's claimant id> [--commit] [--allow-partial]
// On a host, as set-form-template.ts (build it to one file, pipe the CSV in, remove it after). The real history file never
// goes into this repository; keep it outside it.
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { createBooks } from "../src/books/books";
import { isAdmin } from "../src/books/core";
import { isUuid } from "../src/books/funds";
import { type LedgerImported, parseLedgerCsv, type Unparseable } from "../src/books/ledger-import";
import { sessionActor } from "../src/claimants/claimants";
import { db, pool } from "../src/db/index";
import { claimants } from "../src/db/schema";
import { formatRupees } from "../src/money/money";

const OVERLAP = {
  first: () => "First import for this Claimant",
  rerun: () => "Re-run: every row is imported already",
  partial: (r: LedgerImported) => `Partial: ${r.rows - r.imported} of ${r.rows} rows ${r.rows - r.imported === 1 ? "is" : "are"} imported already; --commit refuses this without --allow-partial`,
  none_stored: () => "This Claimant has imported lines already, none of them these rows; --commit refuses this without --allow-partial",
} satisfies Record<LedgerImported["overlap"], (r: LedgerImported) => string>;
const REASON: Partial<Record<Unparseable["reason"], string>> = {
  ambiguous_locale: "date (a numeric date in this file reads only month first, so no slash, dash or dot date in it is taken; write dates as YYYY-MM-DD)",
};

/**
 * The report, as lines, the first naming the Claimant and the database; throws, having written nothing, without
 * DATABASE_URL, unless that admin is signed in, on a --commit with unreadable rows, or on a partial or all-new one (to a
 * Claimant with imported lines) without allowPartial.
 */
export async function importLedger(csv: string, claimantId: string, adminId: string, commit: boolean, allowPartial = false): Promise<string[]> {
  // ponytail: checked here, not in src/db/index.ts, which the app also imports; pg would otherwise fall back to localhost.
  if (!process.env.DATABASE_URL) throw new Error("not imported: DATABASE_URL is not set; set it to the Dues database, then run this again");
  const url = new URL(process.env.DATABASE_URL);
  const now = () => new Date();
  const admin = await sessionActor(db, adminId, now());
  if (!admin || !isAdmin(admin)) throw new Error(`${adminId} is not an admin signed in to Dues: sign in as that admin, then run this again`);
  const [who] = isUuid(claimantId) ? await db.select({ name: claimants.name, email: claimants.email }).from(claimants).where(eq(claimants.id, claimantId)) : [];
  if (!who) throw new Error(`not imported: no Claimant ${claimantId} in the database at ${url.host}${url.pathname}`);
  const { rows, unparseable } = parseLedgerCsv(csv);
  if (commit && unparseable.length) throw new Error(`not imported: ${unparseable.length} rows cannot be read; fix them (see the dry run), then run this again`);
  const books = createBooks({ db, now, enqueue: async () => {} });
  const result = await books.execute(admin, { type: "ImportLedgerLines", claimantId, rows, dryRun: !commit, allowPartial });
  if (!result.ok && result.detail === "partial_import")
    throw new Error("not imported: this Claimant has imported lines already and this file is no full re-run of them (an edited, reordered or inserted row?); see the dry run, and add --allow-partial only if that is meant");
  if (!result.ok) throw new Error(`not imported: ${JSON.stringify(result)}`);
  const report = result.events[0];
  if (report?.type !== "LedgerImported") throw new Error("expected a report");
  const unread = [...unparseable, ...report.unparseable];
  return [
    `For ${who.name} <${who.email}>, database ${url.host}${url.pathname}`,
    `${commit ? "Imported" : "Dry run, nothing written"}: ${report.rows} rows read, ${report.imported} ${commit ? "new" : "would be new"}`,
    OVERLAP[report.overlap](report),
    ...(report.undated ? [`${report.undated} row${report.undated === 1 ? " has" : "s have"} no date (still imported)`] : []),
    ...report.perClaim.map((c) => `${c.claimName}: ${c.rows} row${c.rows === 1 ? "" : "s"}, ${formatRupees(c.total)}`),
    ...report.collisions.map((lines) => `Same bill number and amount on lines ${lines.join(", ")} (flagged, still imported)`),
    ...unread.map((u) => `Cannot read line ${u.line}: ${REASON[u.reason] ?? u.reason}`),
  ];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const [commit, allowPartial] = [args.includes("--commit"), args.includes("--allow-partial")];
  const [path, claimantId, adminId] = args.filter((a) => a !== "--commit" && a !== "--allow-partial");
  if (!path || !claimantId || !adminId) {
    console.error("usage: bun scripts/import-ledger.ts <ledger.csv> <claimant id> <admin's claimant id> [--commit] [--allow-partial]");
    process.exit(2);
  }
  try {
    console.log((await importLedger(readFileSync(path, "utf8"), claimantId, adminId, commit, allowPartial)).join("\n"));
  } finally {
    await pool.end();
  }
}
