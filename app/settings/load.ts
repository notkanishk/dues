import type { Actor } from "@/src/books/core";
import type { Claimants } from "@/src/claimants/claimants";
import type { Books } from "../_home/view";
import { type SettingsView, settingsView } from "./view";

export type Deps = { readonly books: Books; readonly profiles: Pick<Claimants, "profile" | "updateProfile"> };

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`settings: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/**
 * Settings' one read, the page's and its action's: always the person's own (funds they have, their own trips and methods).
 * A refused claims read never stops the page: it only leaves each fund's preview switch unchecked.
 */
export async function readSettings({ books, profiles }: Deps, actor: Actor, now = new Date()): Promise<SettingsView> {
  const [profile, funds, purposes, prompt, claims] = await Promise.all([profiles.profile(actor), books.funds(actor, "prompt"), books.purposes(actor), books.prompt(actor), books.claims(actor)]);
  const { ok: _ok, ...offered } = must(prompt);
  return settingsView({ profile, claimantId: actor.claimantId, funds: must(funds).funds, purposes: must(purposes).purposes, prompt: offered, claims: claims.ok ? claims.claims : null, now });
}
