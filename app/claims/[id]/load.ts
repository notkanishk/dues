import { readExpenses } from "@/app/_home/act";
import type { Books } from "@/app/_home/view";
import { type Actor, DEFAULT_TIME_ZONE, todayIn } from "@/src/books/core";
import { packageLines } from "@/src/claim-package/claim-package";
import type { Names } from "./names";
import { type ClaimView, claimView, type ProfileFields } from "./view";

const must = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`claim: a read was refused: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/**
 * The Actor with the admin role taken off (what Books' "own" view does): an admin's own page never reaches another's claim, so
 * Books never records a look the page then answers with not-found (the false record, FACTS-everyone §3).
 */
const own = (actor: Actor): Actor => ({ ...actor, roles: actor.roles.filter((r) => r !== "admin") });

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

/** The person's OWN claim, any state, or null (not found, or another's: an admin's look too). */
export async function ownClaim(books: Pick<Books, "claim">, actor: Actor, id: string) {
  const read = await books.claim(own(actor), id);
  return read.ok && read.claim.claimantId === actor.claimantId ? read.claim : null;
}

type ClaimRead = Extract<Awaited<ReturnType<Books["claimForPackage"]>>, { ok: true }>["claim"];
/**
 * What the File names sheet and its action read (SPEC file names §7): the claim's name (claimName: the one it has, or the
 * one Make the files gives it), its Claimant's file-name pattern for the Fund, by the rule the build reads it, and its lines.
 */
export async function namesOf(books: Pick<Books, "fundTemplates">, actor: Actor, c: ClaimRead, purposes: ReadonlyMap<string, string>, claimName: string): Promise<Names> {
  const t = await books.fundTemplates(actor, c.fundId, c.claimantId);
  return { claimName, pattern: t.ok ? t.templates.fileNamePattern : null, lines: packageLines(c, purposes) };
}

/**
 * The person's OWN claim by its id: being prepared (with the fund's other ready bills), sent or finished (its bills only).
 * null: not found, or another's (an admin's look too), which the route answers with the not-found page.
 */
export async function readClaimPage(books: Books, admin: Actor, id: string, profile: { readonly name: string; readonly timeZone?: string } & Partial<ProfileFields>, now = new Date()): Promise<ClaimView | null> {
  const actor = own(admin);
  const read = await books.claimForPackage(actor, id);
  if (!read.ok || read.claim.claimantId !== actor.claimantId) return null;
  const c = read.claim;
  const file = c.status === "draft" ? await ownDraft(books, actor, id) : null;
  if (c.status === "draft" && !file) return null;
  const [expenses, funds, purposes, naming] = await Promise.all([
    readExpenses(books, actor, [...c.lines.map((l) => l.expenseId), ...(file?.bills ?? []).map((b) => b.expenseId)]),
    books.funds(actor).then((r) => must(r).funds),
    books.purposes(actor).then((r) => must(r).purposes),
    file ? books.preview(actor, { type: "NameClaim", claimId: id }) : null,
  ]);
  const named = naming?.ok ? naming.events.find((e) => e.type === "ClaimNamed") : undefined;
  const purposeName = new Map(purposes.map((p) => [p.id, p.name]));
  const names = file ? await namesOf(books, actor, c, purposeName, (named?.type === "ClaimNamed" ? named.name : c.name) ?? "") : null;
  return claimView({
    name: profile.name,
    today: todayIn(profile.timeZone ?? DEFAULT_TIME_ZONE, now),
    status: c.status,
    submittedOn: c.submittedOn,
    reimbursedOn: c.reimbursedOn,
    received: c.received,
    fund: funds.find((f) => f.id === c.fundId)?.name ?? "",
    claim: { id: c.id, name: c.name ?? null, total: c.total, lines: c.lines },
    file,
    expenses,
    purposes: purposeName,
    linesDigest: c.linesDigest,
    naming: named?.type === "ClaimNamed" ? { name: named.name, previous: named.previous } : null,
    profile: { fullName: profile.fullName ?? "", employeeCode: profile.employeeCode ?? "", designation: profile.designation ?? "" },
    names,
  });
}
