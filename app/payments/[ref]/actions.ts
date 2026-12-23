"use server";

import { homeActor, homeBooks } from "@/app/_home/load";
import { type PayResult, payAct } from "./act";

/** The payment page's one way to change anything: the signed-in person, on their own payment (ref, the address's). */
export async function act(ref: string, command: unknown, fingerprint?: string, key?: string): Promise<PayResult> {
  const actor = await homeActor();
  if (typeof ref !== "string") return { ok: false };
  return payAct(homeBooks(), actor, ref, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined);
}
