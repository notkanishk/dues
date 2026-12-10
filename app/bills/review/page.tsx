import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { cache } from "react";
import { billReview } from "@/src/review/bill-review";
import { initial } from "./controller";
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
const batchOf = cache(async (bill?: string, batch?: string, sim?: string, reset?: string) => {
  const actor = await reviewActor();
  billReview().address?.(actor, { batch, sim, reset: reset === "1", bill });
  return billReview().load(actor);
});
async function batchFor(searchParams: Promise<Query>) {
  const q = await searchParams;
  return { q, batch: await batchOf(q.bill, q.batch, q.sim, q.reset) };
}

/** The first load's tab title, as the screen then keeps it: the bill on the bench, chosen as the screen chooses it. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<Query> }): Promise<Metadata> {
  const { q, batch } = await batchFor(searchParams);
  if (!batch.bills.length) return {};
  const s = initial(batch, q.bill ?? null);
  return { title: s.done ? W.TITLE_END : W.TITLE(s.bills[s.idx].ref) };
}

/** Bill review. Slice A answers from the in-memory fixture, so it exists only where the demo sign-in does (Q14). */
export default async function BillReviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  const { q, batch } = await batchFor(searchParams);
  if (!batch.bills.length) redirect("/"); // Q5: an empty batch has no screen
  return <Review batch={batch} start={q.bill ?? null} />;
}

