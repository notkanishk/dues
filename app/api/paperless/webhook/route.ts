import { PgBoss } from "pg-boss";
import { createIntakeQueues, sendIntake, webhook } from "@/src/intake/jobs";

// paperless's webhook, on "Document Added" and "Document Updated" alike (design §11, task 3.8; owner P4): the shared
// secret, then the document's intake job. Intake is right for either: the body does not say which.
export const dynamic = "force-dynamic";

// One sender per web process, started on the first webhook; a failed start is tried again on the next.
let started: Promise<PgBoss> | undefined;
function boss() {
  started ??= (async () => {
    const b = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
    b.on("error", (err) => console.error("pg-boss", err));
    await b.start();
    await createIntakeQueues(b);
    return b;
  })().catch((err) => {
    started = undefined;
    throw err;
  });
  return started;
}

export async function POST(request: Request) {
  return webhook(request, process.env.PAPERLESS_WEBHOOK_SECRET, async (id) => sendIntake(await boss(), id));
}
