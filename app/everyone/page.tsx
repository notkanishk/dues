import type { Metadata, Viewport } from "next";
import { homeActor, homeBooks } from "@/app/_home/load";
import { claimants } from "@/src/claimants";
import { Everyone } from "./everyone";
import { readEveryone } from "./load";
import { Denied } from "./look";
import * as W from "./words";
import "../_home/home.css";
import "./everyone.css";

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#111312" },
    { media: "(prefers-color-scheme: light)", color: "#E8E6EE" },
  ],
};

export const metadata: Metadata = { title: `${W.EVERYONE} · Dues` };

type Props = { searchParams: Promise<{ open?: string | string[] }> };

/** Everyone (everyone spec 25 Dec): an admin's list of other people's open payments and claims; ?open= says who is open. */
export default async function EveryonePage({ searchParams }: Props) {
  const actor = await homeActor();
  const profile = await claimants().profile(actor);
  const view = await readEveryone(homeBooks(), actor, profile);
  // ponytail: refused renders the "Not an admin" state with 200; a real 403 needs experimental.authInterrupts (noted in the PR)
  if (!view) return <Denied name={profile.name} />;
  const open = (await searchParams).open;
  return <Everyone view={view} open={typeof open === "string" ? open.split(",").filter(Boolean) : []} />;
}
