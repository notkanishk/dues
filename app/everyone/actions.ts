"use server";

import { homeActor, homeBooks } from "@/app/_home/load";
import { type ChooseResult, choose } from "./act";

/** "Choose who claims": with no fingerprint, or a stale one, it previews; with the preview's, it executes once. Admins only (act). */
export async function chooseWhoClaims(billId: unknown, fingerprint?: unknown): Promise<ChooseResult> {
  const actor = await homeActor();
  return choose(homeBooks(), actor, typeof billId === "string" ? billId : "", typeof fingerprint === "string" ? fingerprint : undefined);
}
