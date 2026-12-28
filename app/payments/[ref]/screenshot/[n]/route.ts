import { homeActor, homeBooks } from "@/app/_home/load";
import { db } from "@/src/db";
import { paperlessFromEnv } from "@/src/paperless/http";
import { pageImages } from "@/src/review/pages";
import { screenshotOf } from "../../load";

let images: ReturnType<typeof pageImages> | undefined;

/** A part's screenshot (payment parts): the signed-in person's own payment only; private, never shared caches. */
export async function GET(_req: Request, { params }: { params: Promise<{ ref: string; n: string }> }) {
  const actor = await homeActor();
  const { ref, n } = await params;
  const got = await screenshotOf({ books: homeBooks(), db, images: (images ??= pageImages(paperlessFromEnv())) }, actor, ref, Number(n));
  if (!got) return new Response(null, { status: 404 });
  return new Response(got.bytes as Uint8Array<ArrayBuffer>, { headers: { "content-type": got.mime, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff" } });
}
