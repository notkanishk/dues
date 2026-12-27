import type { Books } from "@/app/_home/view";
import { type Actor, todayIn } from "@/src/books/core";
import { takes } from "./act";
import { type EveryoneView, everyoneView } from "./view";

/**
 * The Everyone page from Books: one read, no audit row (the list shows no record's detail). null: refused (not an admin).
 * "Choose who claims" stays only on a bill the engine's preview takes for at least one holder (spec Need 3): each holder
 * asked once, every row of that bill answered alike; a bill chosen already, the same for "Choose again", its row gone with
 * it. "It's a different bill: add it" stays only where Books' dry-run takes it (not the admin's own document, not one with no
 * owner or match). Previews and dry-runs write nothing; one that throws hides its button only.
 */
export async function readEveryone(books: Pick<Books, "everyone" | "preview" | "differentBill">, actor: Actor, profile: { readonly name: string; readonly timeZone: string }, now = new Date()): Promise<EveryoneView | null> {
  const r = await books.everyone(actor, now);
  if (!r.ok) return null;
  const { ok: _ok, ...read } = r;
  const groups = new Map(read.people.flatMap((p) => p.needs.flatMap((n) => ("choose" in n && n.choose ? [[n.choose.holders.map((h) => h.billId).sort().join(), n.choose.holders] as const] : []))));
  const chooses = new Map(await Promise.all([...groups].map(async ([key, holders]) => [key, (await Promise.all(holders.map((h) => takes(() => books.preview(actor, { type: "PickWhoClaims", billId: h.billId }))))).some(Boolean)] as const)));
  const may = (c: { holders: readonly { billId: string }[] }) => chooses.get(c.holders.map((h) => h.billId).sort().join());
  // A bill chosen already stays only while the engine would give it to another holder ("Choose again", owner ES15).
  const people = read.people.map((p) => ({ ...p, needs: p.needs.filter((n) => n.rule !== "chosen" || may(n.choose)).map((n) => (n.rule !== "chosen" && "choose" in n && n.choose && !may(n.choose) ? { ...n, choose: null } : n)) }));
  const view = everyoneView({ name: profile.name, today: todayIn(profile.timeZone, now), zone: profile.timeZone, read: { ...read, people } });
  const different = new Set((await Promise.all(view.nobody.map(async (d) => (d.different !== null && (await takes(() => books.differentBill(actor, d.different!, { confirm: false }))) ? [d.different] : [])))).flat());
  return { ...view, nobody: view.nobody.map((d) => (d.different !== null && !different.has(d.different) ? { ...d, different: null } : d)) };
}
