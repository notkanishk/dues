import type { Books } from "@/app/_home/view";
import { type Actor, todayIn } from "@/src/books/core";
import { type EveryoneView, everyoneView } from "./view";

/** The Everyone page from Books: one read, no audit row (the list shows no record's detail). null: refused (not an admin). */
export async function readEveryone(books: Pick<Books, "everyone">, actor: Actor, profile: { readonly name: string; readonly timeZone: string }, now = new Date()): Promise<EveryoneView | null> {
  const r = await books.everyone(actor, now);
  if (!r.ok) return null;
  const { ok: _ok, ...read } = r;
  return everyoneView({ name: profile.name, today: todayIn(profile.timeZone, now), zone: profile.timeZone, read });
}
