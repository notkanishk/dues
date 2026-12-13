// Imports the maintainer's claim history into the Ledger (design "Import of existing claim history into the Ledger";
// duplicate-guard "Ledger import") through Books' ImportLedgerLines, as the admin named, who must be signed in to Dues (as
// scripts/set-form-template.ts). A dry run by default: it reports the row count, each Claim's rows and total, colliding
// rows and rows it cannot read, and writes nothing. Only --commit writes, and only when every row was read. The maintainer
// runs it; compare the dry run's counts and totals with the source first. Run where DATABASE_URL reaches the Dues database:
//   bun scripts/import-ledger.ts <ledger.csv> <claimant id> <admin's claimant id> [--commit]
// On a host, as set-form-template.ts (build it to one file, pipe the CSV in, remove it after). The real history file never
// goes into this repository; keep it outside it.
import { readFileSync } from "node:fs";
import { createBooks } from "../src/books/books";
import { isAdmin } from "../src/books/core";
import { parseLedgerCsv } from "../src/books/ledger-import";
import { sessionActor } from "../src/claimants/claimants";
import { db, pool } from "../src/db/index";
import { formatRupees } from "../src/money/money";

/** The report, as lines; throws, having written nothing, unless that admin is signed in, or on a --commit with unreadable rows. */
export async function importLedger(csv: string, claimantId: string, adminId: string, commit: boolean): Promise<string[]> {
  const now = () => new Date();
  const admin = await sessionActor(db, adminId, now());
  if (!admin || !isAdmin(admin)) throw new Error(`${adminId} is not an admin signed in to Dues: sign in as that admin, then run this again`);
  const { rows, unparseable } = parseLedgerCsv(csv);
  if (commit && unparseable.length) throw new Error(`not imported: ${unparseable.length} rows cannot be read; fix them (see the dry run), then run this again`);
  const books = createBooks({ db, now, enqueue: async () => {} });
  const result = await books.execute(admin, { type: "ImportLedgerLines", claimantId, rows, dryRun: !commit });
  if (!result.ok) throw new Error(`not imported: ${JSON.stringify(result)}`);
  const report = result.events[0];
  if (report?.type !== "LedgerImported") throw new Error("expected a report");
  const unread = [...unparseable, ...report.unparseable];
  return [
    `${commit ? "Imported" : "Dry run, nothing written"}: ${report.rows} rows read, ${report.imported} ${commit ? "new" : "would be new"}`,
    ...report.perClaim.map((c) => `${c.claimName}: ${c.rows} row${c.rows === 1 ? "" : "s"}, ${formatRupees(c.total)}`),
    ...report.collisions.map((lines) => `Same bill number and amount on lines ${lines.join(", ")} (flagged, still imported)`),
    ...unread.map((u) => `Cannot read line ${u.line}: ${u.reason}`),
  ];
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const commit = args.includes("--commit");
  const [path, claimantId, adminId] = args.filter((a) => a !== "--commit");
  if (!path || !claimantId || !adminId) {
    console.error("usage: bun scripts/import-ledger.ts <ledger.csv> <claimant id> <admin's claimant id> [--commit]");
    process.exit(2);
  }
  try {
    console.log((await importLedger(readFileSync(path, "utf8"), claimantId, adminId, commit)).join("\n"));
  } finally {
    await pool.end();
  }
}
