import type { Actor } from "@/src/books/core";


/** What a look page's loader found: refused (not an admin), missing (not found, deleted, a claim not sent), the admin's own (to its own page), or shown. */
export type Look<V> = { readonly state: "denied" | "missing" | "own" } | { readonly state: "shown"; readonly name: string; readonly view: V };

/** A look's owner, by name, as Dues names them (an admin may read another's profile; it records nothing). */
export const nameOf = (claimants: { profile(actor: Actor, claimantId: string): Promise<{ name: string } | { ok: false }> }, actor: Actor) => async (claimantId: string) => {
  const p = await claimants.profile(actor, claimantId);
  return "name" in p ? p.name : "";
};
