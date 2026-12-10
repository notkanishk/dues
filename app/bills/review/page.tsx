import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { cache } from "react";
import { billReview } from "@/src/review/bill-review";
import { reviewActor } from "./gate";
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

type Query = { bill?: string; batch?: string; sim?: string; reset?: string };

/** The batch the address asks for, behind the route's gate. Once per request: the title and the page share it, so
 *  ?reset=1 is applied once and both read the same batch. */
const batchOf = cache(async (query: string) => {
  const q = JSON.parse(query) as Query;
  const actor = await reviewActor();
  billReview().address?.(actor, { batch: q.batch, sim: q.sim, reset: q.reset === "1", bill: q.bill });
  return billReview().load(actor);
});
async function batchFor(searchParams: Promise<Query>) {
  const q = await searchParams;
  return { q, batch: await batchOf(JSON.stringify({ bill: q.bill, batch: q.batch, sim: q.sim, reset: q.reset })) };
}

/** The first load's tab title, as the screen then keeps it: the bill on the bench (the asked one, else the first). */
export async function generateMetadata({ searchParams }: { searchParams: Promise<Query> }): Promise<Metadata> {
  const { q, batch } = await batchFor(searchParams);
  if (!batch.bills.length) return {};
  if (batch.bills.every((b) => b.confirmed)) return { title: W.TITLE_END };
  return { title: W.TITLE((batch.bills.find((b) => b.ref === q.bill) ?? batch.bills[0]).ref) };
}

/** Bill review. Slice A answers from the in-memory fixture, so it exists only where the demo sign-in does (Q14). */
export default async function BillReviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  const { q, batch } = await batchFor(searchParams);
  if (!batch.bills.length) redirect("/"); // Q5: an empty batch has no screen
  return <Review batch={batch} start={q.bill ?? null} />;
}

