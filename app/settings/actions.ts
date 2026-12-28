"use server";

import { claimants } from "@/src/claimants";
import { homeActor, homeBooks } from "../_home/load";
import { act as run, type SettingsResult } from "./act";

/** Settings' one way to change anything: with no fingerprint, or a stale one, it previews; key makes a repeated save harmless. */
export async function act(command: unknown, fingerprint?: string, key?: string): Promise<SettingsResult> {
  const actor = await homeActor();
  return run({ books: homeBooks(), profiles: claimants() }, actor, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined);
}
