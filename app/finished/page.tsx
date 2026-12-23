import type { Metadata, Viewport } from "next";
import { homeActor, homeBooks } from "@/app/_home/load";
import { claimants } from "@/src/claimants";
import { Finished } from "./finished";
import { readFinished } from "./load";
import * as W from "./words";
import "../_home/home.css";
import "./finished.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

export const metadata: Metadata = { title: `${W.FINISHED} · Dues` };

type Props = { searchParams: Promise<{ q?: string | string[] }> };

/** Finished (finished spec 23 Dec): the person's own payments and claims that are done; the search from ?q=, so a link or a reload arrives filtered. */
export default async function FinishedPage({ searchParams }: Props) {
  const actor = await homeActor();
  const q = (await searchParams).q;
  const view = await readFinished(homeBooks(), actor, await claimants().profile(actor));
  return <Finished view={view} q={typeof q === "string" ? q : ""} />;
}
