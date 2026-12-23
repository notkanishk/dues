import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { homeActor, homeBooks } from "@/app/_home/load";
import { claimants } from "@/src/claimants";
import { Claim } from "./claim";
import { readClaimPage } from "./load";
import * as W from "./words";
import "../../_home/home.css";
import "./claim.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

type Params = { params: Promise<{ id: string }> };

/** The person's own claim being prepared, once per request; null: not found, not theirs, or not being prepared. */
const load = cache(async (id: string) => {
  const actor = await homeActor();
  return readClaimPage(homeBooks(), actor, id, await claimants().profile(actor));
});

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const view = await load((await params).id);
  return view ? { title: `${W.SPOKEN}${view.fund} · Dues` } : {};
}

/** One claim's page (claim spec 23 Dec, part 1): always the person's own, an admin's too (brief 23 Dec). */
export default async function ClaimPage({ params }: Params) {
  const view = await load((await params).id);
  if (!view) notFound();
  return <Claim view={view} />;
}
