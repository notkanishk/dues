import { db } from "@/src/db";
import { paperlessHttp } from "@/src/paperless/http";
import { pageImages } from "@/src/review/pages";
import { homeBooks } from "../../_home/load";
import { storeReview } from "./store";

/** The live route's seam: the person's real bills through Books; files through Dues' own Paperless account (PAPERLESS_URL,
 *  PAPERLESS_TOKEN), read only. Without them every bill shows its read values and says its file can't be shown. */
let live: { review: ReturnType<typeof storeReview> } | undefined;
function made() {
  const { PAPERLESS_URL, PAPERLESS_TOKEN } = process.env;
  const images = pageImages(PAPERLESS_URL && PAPERLESS_TOKEN ? paperlessHttp({ baseUrl: PAPERLESS_URL, token: PAPERLESS_TOKEN }) : null);
  return { review: storeReview({ db, books: homeBooks(), images }) };
}
export const billReview = () => (live ??= made()).review;

