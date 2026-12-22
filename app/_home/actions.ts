"use server";

import { type ActResult, act as run } from "./act";
import { homeActor, homeBooks } from "./load";

/** Home's one way to change anything: with no fingerprint, or a stale one, it previews; key makes a repeated execute harmless. */
export async function act(command: unknown, fingerprint?: string, key?: string): Promise<ActResult> {
  const actor = await homeActor();
  return run(homeBooks(), actor, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined);
}
