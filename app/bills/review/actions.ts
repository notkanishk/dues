"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { type ActResult, billReview, type ReviewBatch, type ReviewCommand } from "@/src/review/bill-review";
import { claimants } from "@/src/claimants";

async function actor() {
  const a = await claimants().authenticate({ headers: await headers() });
  if (typeof a === "string") redirect("/login");
  return a;
}

/** The screen's one way to change a Bill: the seam's answer, refusals untouched. */
export async function act(command: ReviewCommand): Promise<ActResult> {
  return billReview().act(await actor(), command);
}

/** After a command failed (offline, server error): the Bills as recorded, in the same visit, so its steps stay. */
export async function reload(visit: string): Promise<ReviewBatch> {
  return billReview().load(await actor(), visit);
}
