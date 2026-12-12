// Sets a Fund's form template file (owner F1, 12 Dec 2026): stores the Word file in Dues and points the Fund's team
// version at it, as the admin named, through Books (the audit log names that admin and the file's key, never its bytes).
// There is no screen for it yet. Run where DATABASE_URL reaches the Dues database and the file is at hand:
//   bun scripts/set-form-template.ts <fund id> <form.docx> <admin's claimant id>
// The real form never goes into this repository; keep it outside it.
import { readFileSync } from "node:fs";
import { createBooks } from "../src/books/books";
import { db, pool } from "../src/db/index";

const [fundId, path, adminId] = process.argv.slice(2);
if (!fundId || !path || !adminId) {
  console.error("usage: bun scripts/set-form-template.ts <fund id> <form.docx> <admin's claimant id>");
  process.exit(2);
}
const books = createBooks({ db, now: () => new Date(), enqueue: async () => {} });
// ponytail: the maintainer at the server stands in for the admin's session; a Settings → Funds upload replaces this script.
const admin = { claimantId: adminId, roles: ["claimant", "admin"], via: "session" } as const;
try {
  const stored = await books.storeFormTemplate(admin, new Uint8Array(readFileSync(path)));
  if (!stored.ok) throw new Error(`not stored: ${JSON.stringify(stored)}`);
  const result = await books.execute(admin, { type: "EditFund", fundId, formTemplate: stored.id });
  if (!result.ok) throw new Error(`not set: ${JSON.stringify(result)}`);
  console.log(result.events.length ? `Fund ${fundId} now uses form template ${stored.id}` : `Fund ${fundId} already uses form template ${stored.id}`);
} finally {
  await pool.end();
}
