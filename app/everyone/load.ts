import type { Books } from "@/app/_home/view";
import { type Actor, todayIn } from "@/src/books/core";
import { type EveryoneView, everyoneView } from "./view";

/**
 * The Everyone page from Books: one read, no audit row (the list shows no record's detail). null: refused (not an admin).
 * "Choose who claims" stays only on a bill the engine's preview takes for at least one holder (spec Need 3): each holder
 * asked once, every row of that bill answered alike. Previews write nothing.
 */
export async function readEveryone(books: Pick<Books, "everyone" | "preview">, actor: Actor, profile: { readonly name: string; readonly timeZone: string }, now = new Date()): Promise<EveryoneView | null> {
  const r = await books.everyone(actor, now);
  if (!r.ok) return null;
  const { ok: _ok, ...read } = r;
  const groups = new Map(read.people.flatMap((p) => p.needs.flatMap((n) => ("choose" in n && n.choose ? [[n.choose.holders.map((h) => h.billId).sort().join(), n.choose.holders] as const] : []))));
  const takes = new Map(await Promise.all([...groups].map(async ([key, holders]) => [key, (await Promise.all(holders.map((h) => books.preview(actor, { type: "PickWhoClaims", billId: h.billId })))).some((p) => p.ok)] as const)));
  const people = read.people.map((p) => ({ ...p, needs: p.needs.map((n) => ("choose" in n && n.choose && !takes.get(n.choose.holders.map((h) => h.billId).sort().join()) ? { ...n, choose: null } : n)) }));
  return everyoneView({ name: profile.name, today: todayIn(profile.timeZone, now), zone: profile.timeZone, read: { ...read, people } });
}
