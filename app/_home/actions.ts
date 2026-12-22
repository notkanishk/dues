"use server";

import { type ActResult, act as run } from "./act";
import { homeActor, homeBooks } from "./load";

/** Home's one way to change anything: confirm false previews an answer first; key makes a double press harmless. */
export async function act(command: unknown, confirm: boolean, key?: string): Promise<ActResult> {
  const actor = await homeActor();
  return run(homeBooks(), actor, command, confirm === true, typeof key === "string" ? key : undefined);
}
