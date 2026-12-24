import type { Metadata, Viewport } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { homeActor, homeBooks } from "@/app/_home/load";
import { Claim } from "@/app/claims/[id]/claim";
import { claimants } from "@/src/claimants";
import { Denied } from "../../look";
import { nameOf } from "../../look-load";
import * as W from "../../words";
import { readClaimLook } from "./load";
import "../../../_home/home.css";
import "../../../claims/[id]/claim.css";
import "../../everyone.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

// Static: generateMetadata never reads the claim, so a title never records a look.
export const metadata: Metadata = { title: `${W.EVERYONE} · Dues` };

type Params = { params: Promise<{ id: string }> };

/** Once per request (React cache): one opening, one "Read" row. */
const load = cache(async (id: string) => {
  const actor = await homeActor();
  const profile = await claimants().profile(actor);
  return { profile, look: await readClaimLook(homeBooks(), actor, id, profile, nameOf(claimants(), actor), new Date()) };
});

/** A look at another person's sent claim (everyone spec 25 Dec): admins only; the claim's own page with nothing to change. */
export default async function ClaimLookPage({ params }: Params) {
  const id = (await params).id;
  const { profile, look } = await load(id);
  if (look.state !== "shown") {
    if (look.state === "denied") return <Denied name={profile.name} />;
    if (look.state === "own") redirect(`/claims/${encodeURIComponent(id)}`);
    notFound();
  }
  return <Claim view={look.view} look={{ name: look.name }} />;
}
