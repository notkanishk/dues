import { webBoss } from "@/app/web-boss";
import { sendIntake, webhook } from "@/src/intake/jobs";

// paperless's webhook, on "Document Added" and "Document Updated" alike (design §11, task 3.8; owner P4): the shared
// secret, then the document's intake job. Intake is right for either: the body does not say which.
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return webhook(request, process.env.PAPERLESS_WEBHOOK_SECRET, async (id) => sendIntake(await webBoss(), id));
}
