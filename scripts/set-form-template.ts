// Sets a Fund's form template file (owner F1, 12 Dec 2026): stores the Word file in Dues and points the Fund's team
// version at it, as the admin named, through Books (the audit log names that admin, the file's key, size and checksum,
// never its bytes). The admin must be signed in to Dues: their roles are read from their newest live session, as the app
// reads them, and anyone else is refused. There is no screen for it yet. Run where DATABASE_URL reaches the Dues database:
//   bun scripts/set-form-template.ts <fund id> <form.docx> <admin's claimant id>
// On a host, where the image has no scripts/ (as the reader canary, scripts/reader-canary.ts), as root in /opt/dues:
//   bun build scripts/set-form-template.ts --target=bun --external=pg-native --outfile=set-form-template.js
//   docker compose --env-file .image.env exec -T worker bun -e 'await Bun.write("/tmp/form.docx", Bun.stdin)' < form.docx
//   docker compose --env-file .image.env exec -T worker bun run - <fund id> /tmp/form.docx <admin's claimant id> < set-form-template.js
//   docker compose --env-file .image.env exec -T worker bun -e 'require("fs").rmSync("/tmp/form.docx")'
// The real form never goes into this repository; keep it outside it.
import { readFileSync } from "node:fs";
import { createBooks } from "../src/books/books";
import { isAdmin } from "../src/books/core";
import { sessionActor } from "../src/claimants/claimants";
import { db, pool } from "../src/db/index";

/** Stores the file and sets it on the Fund as the admin; throws, having changed nothing, unless that admin is signed in. */
export async function setFormTemplate(fundId: string, file: Uint8Array, adminId: string): Promise<string> {
  const now = () => new Date();
  const admin = await sessionActor(db, adminId, now());
  if (!admin || !isAdmin(admin)) throw new Error(`${adminId} is not an admin signed in to Dues: sign in as that admin, then run this again`);
  const books = createBooks({ db, now, enqueue: async () => {} });
  const stored = await books.storeFormTemplate(admin, file);
  if (!stored.ok) throw new Error(`not stored: ${JSON.stringify(stored)}`);
  const result = await books.execute(admin, { type: "EditFund", fundId, formTemplate: stored.id });
  if (!result.ok) throw new Error(`not set: ${JSON.stringify(result)}`);
  return result.events.length ? `Fund ${fundId} now uses form template ${stored.id}` : `Fund ${fundId} already uses form template ${stored.id}`;
}

if (import.meta.main) {
  const [fundId, path, adminId] = process.argv.slice(2);
  if (!fundId || !path || !adminId) {
    console.error("usage: bun scripts/set-form-template.ts <fund id> <form.docx> <admin's claimant id>");
    process.exit(2);
  }
  try {
    console.log(await setFormTemplate(fundId, new Uint8Array(readFileSync(path)), adminId));
  } finally {
    await pool.end();
  }
}
