import { db } from "@/src/db";
import { paperlessFromEnv } from "@/src/paperless/http";
import { lazyTextLayer } from "@/src/reading/page-text";
import { createReadings } from "@/src/reading/store";
import { pageImages } from "@/src/review/pages";
import { homeBooks } from "../../_home/load";
import { storeReview } from "./store";

/** The live route's seam: the person's real bills through Books; files through Dues' own Paperless account (PAPERLESS_URL,
 *  PAPERLESS_TOKEN), read only, with their text layer and stored Readings for where each value is. Without Paperless every
 *  bill shows its read values and says its file can't be shown. */
let live: { review: ReturnType<typeof storeReview> } | undefined;
function made() {
  return { review: storeReview({ db, books: homeBooks(), images: pageImages(paperlessFromEnv(), undefined, lazyTextLayer), readings: createReadings(db) }) };
}
export const billReview = () => (live ??= made()).review;

