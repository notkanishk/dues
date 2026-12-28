"use server";

import { type ActResult, act as run, readExpenses } from "./act";
import { homeActor, homeBooks } from "./load";
import { type WhatForPay, whatForPay as payOf } from "./view";

/** Home's one way to change anything: with no fingerprint, or a stale one, it previews; key makes a repeated execute harmless. */
export async function act(command: unknown, fingerprint?: string, key?: string): Promise<ActResult> {
  const actor = await homeActor();
  return run(homeBooks(), actor, command, typeof fingerprint === "string" ? fingerprint : undefined, typeof key === "string" ? key : undefined);
}

/** The What for? step's next payment, read fresh after each answer (an answer may have answered it too); null: gone. */
export async function whatForPay(expenseId: unknown): Promise<WhatForPay | null> {
  if (typeof expenseId !== "string") return null;
  const e = (await readExpenses(homeBooks(), await homeActor(), [expenseId])).get(expenseId);
  return e ? payOf(e) : null;
}
