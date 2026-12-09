"use server";

import { type ActResult, billReview, type ReviewBatch, type ReviewCommand } from "@/src/review/bill-review";
import { reviewActor } from "./gate";

/** The screen's one way to change a Bill: the seam's answer, refusals untouched. */
export async function act(command: ReviewCommand): Promise<ActResult> {
  return billReview().act(await reviewActor(), command);
}

/** After a command failed (offline, server error): the Bills as recorded, in the same visit, so its steps stay. */
export async function reload(visit: string): Promise<ReviewBatch> {
  return billReview().load(await reviewActor(), visit);
}
