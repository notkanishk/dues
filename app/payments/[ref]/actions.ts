"use server";

import { homeActor, homeBooks } from "@/app/_home/load";
import { claimants } from "@/src/claimants";
import { type PayResult, payAct } from "./act";
import { partSources as sources, moveTargets as targets } from "./load";

/** The payment page's one way to change anything: the signed-in person, on their own payment (ref, the address's). */
export async function act(ref: string, command: unknown, fingerprint?: string, key?: string): Promise<PayResult> {
  const actor = await homeActor();
  if (typeof ref !== "string") return { ok: false };
  const ctx = { profile: await claimants().profile(actor), now: new Date() };
  return payAct(homeBooks(), actor, ctx, ref, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined);
}

/** Move to another payment's picker (owner H2): the signed-in person's other open payments, read once when it opens. */
export async function moveTargets(ref: string) {
  if (typeof ref !== "string") return null;
  return targets(homeBooks(), await homeActor(), ref);
}

/** Add a part's "Already in Dues?" list (payment parts D2): read once when the sheet opens. */
export async function partSources(ref: string) {
  if (typeof ref !== "string") return null;
  return sources(homeBooks(), await homeActor(), ref);
}
