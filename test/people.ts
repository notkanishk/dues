// The one way tests make a person (task 2.7): an Actor with their Claimant row, as sign-in leaves them. Payments need the
// row (expenses.claimant_id references claimants), and Books reads its name and time zone. Fictional names only.
import { randomUUID } from "node:crypto";
import type { Actor } from "@/src/books/core";
import { db } from "@/src/db";
import { claimants } from "@/src/db/schema";

/** `row` sets anything else on the Claimant's row: a time zone, a nudge time. */
export const named = async (
  name = "Mickey",
  roles: readonly string[] = ["claimant"],
  row: Partial<typeof claimants.$inferInsert> = {},
): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: `test:${actor.claimantId}`, name, email: `${actor.claimantId}@example.org`, ...row });
  return actor;
};
