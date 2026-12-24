import type { Books } from "@/app/_home/view";
import { type ClaimView, claimView, type LineExpense } from "@/app/claims/[id]/view";
import { type Actor, isAdmin, todayIn } from "@/src/books/core";
import type { Look } from "../../look-load";
import { lookPayment } from "../../view";

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`claim look: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/**
 * A look at another person's sent claim (everyone spec 25 Dec): found in books.claims without recording, then the funds,
 * purposes and name, then the one audited read (claimForPackage) last, then always shown. A row's payment comes from that same read, never books.expense (each
 * would record a look). Refused, missing, a claim not sent yet or the admin's own: nothing read, nothing recorded.
 */
export async function readClaimLook(books: Books, admin: Actor, id: string, profile: { readonly name: string; readonly timeZone: string }, nameOf: (claimantId: string) => Promise<string>, now: Date): Promise<Look<ClaimView>> {
  if (!isAdmin(admin)) return { state: "denied" };
  const found = must(await books.claims(admin)).claims.find((c) => c.id === id);
  if (!found || found.status === "draft") return { state: "missing" };
  if (found.claimantId === admin.claimantId) return { state: "own" };
  // every other read first: one that throws records no look (fix round 2)
  const [funds, purposes, name] = await Promise.all([books.funds(admin).then((r) => must(r).funds), books.purposes(admin).then((r) => must(r).purposes), nameOf(found.claimantId)]);
  const read = await books.claimForPackage(admin, id); // the one "Read" row, last
  if (!read.ok) return { state: "missing" };
  const c = read.claim;
  const expenses = new Map<string, LineExpense>();
  for (const l of c.lines) {
    const e = expenses.get(l.expenseId);
    const bill = { id: l.billId, reference: l.reference, kind: l.kind };
    if (e) expenses.set(l.expenseId, { ...e, bills: [...e.bills, bill] });
    else expenses.set(l.expenseId, { reference: l.expenseReference, paidOn: l.paidOn, vendor: l.expenseVendor, payee: l.payee, whatFor: l.whatFor, purposeId: l.purposeId, bills: [bill] });
  }
  return {
    state: "shown",
    name,
    view: claimView({
      name: profile.name,
      today: todayIn(profile.timeZone, now),
      status: c.status,
      submittedOn: c.submittedOn,
      reimbursedOn: c.reimbursedOn,
      received: c.received,
      fund: funds.find((f) => f.id === c.fundId)?.name ?? "",
      claim: { id: c.id, name: c.name ?? null, total: c.total, lines: c.lines },
      file: null,
      expenses,
      paymentHref: lookPayment,
      purposes: new Map(purposes.map((p) => [p.id, p.name])),
      linesDigest: null,
      naming: null,
      profile: { fullName: "", employeeCode: "", designation: "" },
    }),
  };
}
