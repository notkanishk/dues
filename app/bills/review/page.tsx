import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { cache } from "react";
import { initial } from "./controller";
import { reviewActor } from "./gate";
import { billReview } from "./live";
import { Review } from "./review";
import * as W from "./words";
import "./review.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

type Query = { bill?: string };

/** The person's bills to check, behind the route's gate. Once per request: the title and the page share it. */
const batchOf = cache(async () => billReview().load(await reviewActor()));
async function batchFor(searchParams: Promise<Query>) {
  const q = await searchParams;
  return { q, batch: await batchOf() };
}

/** The first load's tab title, as the screen then keeps it: the bill on the bench, chosen as the screen chooses it. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<Query> }): Promise<Metadata> {
  const { q, batch } = await batchFor(searchParams);
  if (!batch.bills.length) return {};
  const s = initial(batch, q.bill ?? null);
  return { title: s.done ? W.TITLE_END : W.TITLE(s.bills[s.idx].ref) };
}

/** Bill review on the person's real bills: the ones Home counts as to check (decided 23 Dec). */
export default async function BillReviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  const { q, batch } = await batchFor(searchParams);
  if (!batch.bills.length) redirect("/"); // Q5: an empty batch has no screen
  return <Review batch={batch} start={q.bill ?? null} />;
}

