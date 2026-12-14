// intake-resend (owner N1, 15 Dec 2026): sends a paperless document an admin's item says Dues could not take to Intake
// again, once its cause is fixed (paperless's webhook fires on Document Added only). It is in the image, beside worker.js;
// on the host, as root in /opt/dues (deploy/README.md, books.ts RESEND_COMMAND):
//   docker compose --env-file .image.env exec worker bun intake-resend.js <paperless document number>
// Exits 0 when sent, 1 when nothing was sent (taken already, no note on it, or a job already waiting), 2 on a bad number.
import { PgBoss } from "pg-boss";
import { createBooks } from "../src/books/books";
import { db, pool } from "../src/db/index";
import { createIntakeQueues, documentNumber, resendIntake } from "../src/intake/jobs";

const paperlessId = documentNumber(process.argv[2]);
if (paperlessId === null) {
  console.error("usage: intake-resend.js <paperless document number>, the number in the admin's item (Paperless document #12: 12)");
  process.exit(2);
}
// Only send and createQueue: no maintenance or schedules from this short-lived process.
const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
boss.on("error", (err) => console.error("pg-boss", err));
let sent = false;
try {
  await boss.start();
  await createIntakeQueues(boss); // as the worker does: idempotent
  const books = createBooks({ db, now: () => new Date(), enqueue: async () => {} }); // reads only
  const result = await resendIntake(books, boss, paperlessId);
  console.log(result.message);
  sent = result.sent;
} finally {
  await boss.stop({ graceful: false });
  await pool.end();
}
process.exit(sent ? 0 : 1);
