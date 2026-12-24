import type { Books } from "@/app/_home/view";
import { readPaymentView } from "@/app/payments/[ref]/load";
import { type Actor, isAdmin } from "@/src/books/core";
import type { Look } from "../../look-load";

/**
 * A look at another person's payment (everyone spec 25 Dec): found without recording (anyExpenseId), then the one audited
 * read (books.expense), then always shown. Refused, missing, deleted or the admin's own: nothing read, nothing recorded.
 */
export async function readPaymentLook(books: Books, admin: Actor, ref: string, profile: { readonly name: string; readonly timeZone: string }, nameOf: (claimantId: string) => Promise<string>, now: Date): Promise<Look<Awaited<ReturnType<typeof readPaymentView>>>> {
  if (!isAdmin(admin)) return { state: "denied" };
  const found = await books.anyExpenseId(admin, ref);
  if (!found.ok) return { state: "missing" };
  if (found.claimantId === admin.claimantId) return { state: "own" };
  const read = await books.expense(admin, found.id); // the one "Read" row
  if (!read.ok) return { state: "missing" };
  const name = await nameOf(found.claimantId);
  return { state: "shown", name, view: await readPaymentView(books, admin, read.expense, found.claimantId, profile, now, { name }) };
}
