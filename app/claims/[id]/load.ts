import { readExpenses } from "@/app/_home/act";
import { linesDigest, packageLines } from "@/src/claim-package/claim-package";
import type { Books } from "@/app/_home/view";
import type { Actor } from "@/src/books/core";
import { type ClaimView, claimView, type ProfileFields } from "./view";

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`claim: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/**
 * The person's OWN claim being prepared, by its id (brief 23 Dec: own only, an admin's too), or null (not found, not theirs,
 * sent: part 2), which the route answers with the not-found page. Found through the person's own Home lists (the fund's
 * draft), so another's claim is never read at all.
 */
export async function ownDraft(books: Pick<Books, "home">, actor: Actor, id: string) {
  const home = must(await books.home(actor, "own"));
  const file = home.readyToFile.find((f) => f.draft?.claimId === id);
  return file ?? null;
}

export async function readClaimPage(books: Books, actor: Actor, id: string, profile: { readonly name: string } & Partial<ProfileFields>): Promise<ClaimView | null> {
  const file = await ownDraft(books, actor, id);
  if (!file) return null;
  const read = await books.claimForPackage(actor, id);
  if (!read.ok || read.claim.claimantId !== actor.claimantId || read.claim.status !== "draft") return null;
  const c = read.claim;
  const [expenses, funds, purposes, naming] = await Promise.all([
    readExpenses(books, actor, [...c.lines.map((l) => l.expenseId), ...file.bills.map((b) => b.expenseId)]),
    books.funds(actor).then((r) => must(r).funds),
    books.purposes(actor).then((r) => must(r).purposes),
    books.preview(actor, { type: "NameClaim", claimId: id }),
  ]);
  const purposeName = new Map(purposes.map((p) => [p.id, p.name]));
  let digest: string | null = null;
  try {
    digest = linesDigest(packageLines(c, purposeName));
  } catch {} // a line the build would refuse: no digest, so made files never pass as current
  const named = naming.ok ? naming.events.find((e) => e.type === "ClaimNamed") : undefined;
  return claimView({
    name: profile.name,
    fund: funds.find((f) => f.id === c.fundId)?.name ?? "",
    claim: { id: c.id, name: c.name ?? null, total: c.total, lines: c.lines },
    file,
    expenses,
    purposes: purposeName,
    linesDigest: digest,
    naming: named?.type === "ClaimNamed" ? { name: named.name, previous: named.previous } : null,
    profile: { fullName: profile.fullName ?? "", employeeCode: profile.employeeCode ?? "", designation: profile.designation ?? "" },
  });
}
