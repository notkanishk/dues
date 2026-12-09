"use server";

import { type ActResult, billReview, malformed, parseCommand, type ReviewBatch, type ReviewCommand } from "@/src/review/bill-review";
import { reviewActor } from "./gate";

/** The screen's one way to change a Bill: the seam's answer, refusals untouched. */
export async function act(command: ReviewCommand): Promise<ActResult> {
  const actor = await reviewActor();
  const cmd = parseCommand(command); // the client's types are a hope, not a check
  return cmd ? billReview().act(actor, cmd) : malformed;
}

/** After a command failed (offline, server error): the Bills as recorded, in the same visit, so its steps stay. */
export async function reload(visit: string): Promise<ReviewBatch> {
  const actor = await reviewActor();
  return billReview().load(actor, typeof visit === "string" ? visit : undefined);
}
