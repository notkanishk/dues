import type { Viewport } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { appConfig, claimants } from "@/src/claimants";
import { billReview } from "@/src/review/bill-review";
import { fixtureAddress } from "@/src/review/fixture";
import { Review } from "./review";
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

/** Bill review. Slice A answers from the in-memory fixture, so it exists only where the demo sign-in does (Q14). */
export default async function BillReviewPage({ searchParams }: { searchParams: Promise<Query> }) {
  if (appConfig().oidc !== null) notFound();
  const actor = await claimants().authenticate({ headers: await headers() });
  if (typeof actor === "string") redirect(actor === "forbidden" ? "/login?refused=1" : "/login");
  const q = await searchParams;
  fixtureAddress(actor, { batch: q.batch, sim: q.sim, reset: q.reset === "1", bill: q.bill });
  const batch = await billReview().load(actor);
  if (!batch.bills.length) redirect("/"); // Q5: an empty batch has no screen
  return <Review batch={batch} start={q.bill ?? null} />;
}

