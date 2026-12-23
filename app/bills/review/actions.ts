"use server";

import { type ActResult, malformed, parseCommand, type ReviewBatch, type ReviewCommand } from "@/src/review/bill-review";
import { reviewActor } from "./gate";
import { billReview } from "./live";

/** The screen's one way to change a Bill: the seam's answer, refusals untouched. With no fingerprint, or a stale one, a
 *  command that also changes something else comes back as its preview (Home's path); its fingerprint runs it. */
export async function act(command: ReviewCommand, fingerprint?: string): Promise<ActResult> {
  const actor = await reviewActor();
  const cmd = parseCommand(command); // the client's types are a hope, not a check
  return cmd ? billReview().act(actor, cmd, typeof fingerprint === "string" ? fingerprint : undefined) : malformed;
}

/** After a command failed (offline, server error): the Bills as recorded, in the same visit, so its steps stay. */
export async function reload(visit: string): Promise<ReviewBatch> {
  const actor = await reviewActor();
  return billReview().load(actor, typeof visit === "string" ? visit : undefined);
}
