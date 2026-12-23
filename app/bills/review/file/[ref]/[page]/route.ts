import { reviewActor } from "../../../gate";
import { billReview } from "../../../live";

/** One page of a Bill's file for bill review: the signed-in person's own Bills only; private, never shared caches. */
export async function GET(_req: Request, { params }: { params: Promise<{ ref: string; page: string }> }) {
  const actor = await reviewActor();
  const { ref, page } = await params;
  const got = await billReview().file(actor, ref, Number(page));
  if (!got) return new Response(null, { status: 404 });
  return new Response(got.bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": got.mime, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
}
