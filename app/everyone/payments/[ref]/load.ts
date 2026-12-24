import type { Books } from "@/app/_home/view";
import { readPaymentView } from "@/app/payments/[ref]/load";
import type { PaymentView } from "@/app/payments/[ref]/view";
import { type Actor, isAdmin } from "@/src/books/core";
import type { Look } from "../../look-load";

/**
 * A look at another person's payment (everyone spec 25 Dec): found without recording (anyExpenseId), then every other read
 * the page needs, then the one audited read (books.expense) last, so a read that throws records no look (fix round 2).
 * Refused, missing, a draft, deleted or the admin's own: nothing read, nothing recorded.
 */
export async function readPaymentLook(books: Books, admin: Actor, ref: string, profile: { readonly name: string; readonly timeZone: string }, nameOf: (claimantId: string) => Promise<string>, now: Date): Promise<Look<PaymentView>> {
  if (!isAdmin(admin)) return { state: "denied" };
  const found = await books.anyExpenseId(admin, ref);
  if (!found.ok) return { state: "missing" };
  if (found.claimantId === admin.claimantId) return { state: "own" };
  const name = await nameOf(found.claimantId);
  const view = await readPaymentView(books, admin, async () => ((r) => (r.ok ? r.expense : null))(await books.expense(admin, found.id)), found.claimantId, profile, now, { name }); // the one "Read" row, last
  return view ? { state: "shown", name, view } : { state: "missing" };
}
