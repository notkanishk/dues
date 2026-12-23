import type { Books } from "@/app/_home/view";
import type { Actor } from "@/src/books/core";
import { type FinishedView, finishedView } from "./view";

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`finished: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/** The Finished page from Books: the person's OWN finished payments and claims (an admin's too: spec Q13), with fund names. One read per visit. */
export async function readFinished(books: Pick<Books, "finished" | "funds">, actor: Actor, profile: { readonly name: string }): Promise<FinishedView> {
  const [finished, funds] = await Promise.all([books.finished(actor), books.funds(actor)]).then(([f, u]) => [must(f), must(u).funds] as const);
  const { ok: _ok, ...read } = finished;
  return finishedView({ name: profile.name, read, funds });
}
