import type { Books } from "@/app/_home/view";
import type { Actor } from "@/src/books/core";
import { todayIn } from "@/src/books/core";
import { type PaymentView, paymentView } from "./view";

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`payment: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/**
 * One payment's page from Books: the person's OWN payment by the number shown (an admin's too: brief 23 Dec), or null
 * (not found, not theirs, deleted), which the route answers with the not-found page.
 */
export async function readPayment(books: Books, actor: Actor, ref: string, profile: { readonly name: string; readonly timeZone: string }, now: Date): Promise<PaymentView | null> {
  const id = await books.ownExpenseId(actor, ref);
  if (!id.ok) return null;
  const read = await books.expense(actor, id.id);
  if (!read.ok) return null;
  const [home, funds, prompt, purposes, methods] = await Promise.all([books.home(actor, "own"), books.funds(actor), books.prompt(actor), books.purposes(actor), books.paymentMethods(actor)]).then(
    ([h, f, p, pu, m]) => [must(h), must(f).funds, must(p), must(pu).purposes, must(m).paymentMethods] as const,
  );
  const { ok: _h, ...lists } = home;
  const { ok: _p, ...offered } = prompt;
  // An admin's lists are everyone's (D6): the page keeps only the person's own.
  const mine = <T extends { readonly claimantId: string }>(l: readonly T[]) => l.filter((x) => x.claimantId === actor.claimantId);
  return paymentView({ name: profile.name, today: todayIn(profile.timeZone, now), expense: read.expense, home: lists, funds, prompt: offered, purposes: mine(purposes), methods: mine(methods) });
}
