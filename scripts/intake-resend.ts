// intake-resend (owner N1, 15 Dec 2026): sends a paperless document an admin's item says Dues could not take to Intake
// again, once its cause is fixed (a fix in Dues, or in paperless before its workflow fires on Document Updated). It is in the image, beside worker.js;
// on the host, as root in /opt/dues (deploy/README.md, books.ts RESEND_COMMAND):
//   docker compose --env-file .image.env exec worker bun intake-resend.js <paperless document number> [why]
// Exits 0 when sent, 1 when nothing was sent (taken already, no note on it, or a job already waiting), 2 on a bad number.
// With `why` it sends nothing and prints the error the document's failed job kept (60 days): 0 when one is kept, else 1.
import { PgBoss } from "pg-boss";
import { createBooks } from "../src/books/books";
import { db, pool } from "../src/db/index";
import { createIntakeQueues, documentNumber, resendIntake, whyNotTaken } from "../src/intake/jobs";

const paperlessId = documentNumber(process.argv[2]);
const why = process.argv[3] === "why";
if (paperlessId === null || (process.argv[3] !== undefined && !why)) {
  console.error("usage: intake-resend.js <paperless document number> [why], the number in the admin's item (Paperless document #12: 12)");
  process.exit(2);
}
// Only send and createQueue: no maintenance or schedules from this short-lived process.
const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
boss.on("error", (err) => console.error("pg-boss", err));
let sent = false;
try {
  await boss.start();
  await createIntakeQueues(boss); // as the worker does: idempotent
  if (why) {
    const error = await whyNotTaken(boss, paperlessId);
    console.log(error ?? `No error is kept for Paperless document #${paperlessId} (none failed in the last 60 days).`);
    sent = error !== null;
  } else {
    const books = createBooks({ db, now: () => new Date(), enqueue: async () => {} }); // reads only
    const result = await resendIntake(books, boss, paperlessId);
    console.log(result.message);
    sent = result.sent;
  }
} finally {
  await boss.stop({ graceful: false });
  await pool.end();
}
process.exit(sent ? 0 : 1);
