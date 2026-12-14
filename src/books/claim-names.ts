// Claim naming inside Books (claims "Claim naming"; tasks 4.5, 4.6): a draft's name is given when its package is built,
// stored with its month, and frozen once submitted. The rule is the pure `claimName`; this is its command, as Purposes.
import { and, eq } from "drizzle-orm";
import { claimName, type Named } from "@/src/claims/claims";
import { claimNames, claims, funds } from "@/src/db/schema";
import type { Tx } from "./books";
import { type Actor, isAdmin, type Rejected, reject, rejectField } from "./core";
import { isUuid } from "./funds";

/**
 * Names a draft Claim as its package build does: kept in the same month, renamed in a later one, frozen once submitted.
 * `name`: the name the package was built under; another name now (another build took it in between) is `name_moved`
 * and stores nothing, so the build is redone rather than stored under a name it does not carry.
 */
export type NameClaim = { readonly type: "NameClaim"; readonly claimId: string; readonly name?: string };
export const isNameClaim = (command: { type: string }): command is NameClaim => command.type === "NameClaim";
export type ClaimNamed = { readonly type: "ClaimNamed"; readonly claimId: string; readonly claimantId: string; readonly name: string; readonly month: string; readonly previous: string | null };

/** A Fund with no claim-name pattern is named as Makerspace is (its seeded pattern, FUNCTIONAL §2): open owner question, tasks 4.6. */
export const DEFAULT_CLAIM_NAME = "{Month}{n}";

type ClaimRow = Pick<typeof claims.$inferSelect, "id" | "claimantId" | "status" | "name" | "nameMonth" | "submittedOn">;
/** The Claim the Actor reaches (absent: not_found), its Fund's pattern, its Claimant's zone and every name ever given them. */
export type NameSlice = { readonly claim: ClaimRow | null; readonly pattern: string | null; readonly zone: string; readonly others: readonly Named[]; readonly expected?: string };

/** Pure: the name a build gives, as an event; none when it keeps the name it has. */
export function decideClaimName(slice: NameSlice, at: Date): { readonly ok: true; readonly events: readonly ClaimNamed[] } | Rejected {
  const { claim } = slice;
  if (!claim) return reject("not_found");
  if (claim.status !== "draft") return reject("invalid_transition");
  const previous = claim.name && claim.nameMonth ? { name: claim.name, month: claim.nameMonth } : null;
  const named = claimName({ pattern: slice.pattern ?? DEFAULT_CLAIM_NAME, zone: slice.zone, builtAt: at, submittedOnce: claim.submittedOn !== null, previous, others: slice.others });
  // An unknown variable, or a pattern with no {n} whose name is taken: the Fund's pattern is at fault.
  if (!named.ok) return rejectField("claimNamePattern");
  if (slice.expected !== undefined && named.name !== slice.expected) return reject("name_moved");
  if (named.name === previous?.name) return { ok: true, events: [] };
  return { ok: true, events: [{ type: "ClaimNamed", claimId: claim.id, claimantId: claim.claimantId, name: named.name, month: named.month, previous: claim.name }] };
}

// ---- Shell ---------------------------------------------------------------------------------------------------------

const reached = (tx: Tx, actor: Actor, claimId: string) =>
  isUuid(claimId) ? tx.select().from(claims).where(and(eq(claims.id, claimId), isAdmin(actor) ? undefined : eq(claims.claimantId, actor.claimantId))) : Promise.resolve([]);

/** Whose lock (D5): the Claim's Claimant, whose other names {n} counts. */
export async function claimNameOwners(tx: Tx, actor: Actor, command: NameClaim) {
  const [row] = await reached(tx, actor, command.claimId);
  return [row?.claimantId ?? actor.claimantId];
}

export async function loadNameSlice(tx: Tx, actor: Actor, command: NameClaim, zoneOf: (claimantId: string) => Promise<string>): Promise<NameSlice> {
  const [claim] = await reached(tx, actor, command.claimId);
  if (!claim) return { claim: null, pattern: null, zone: "", others: [] };
  const [fund] = await tx.select({ pattern: funds.claimNamePattern }).from(funds).where(eq(funds.id, claim.fundId));
  const others: Named[] = await tx.select({ name: claimNames.name, month: claimNames.month }).from(claimNames).where(eq(claimNames.claimantId, claim.claimantId));
  return { claim, pattern: fund?.pattern ?? null, zone: await zoneOf(claim.claimantId), others, expected: command.name };
}

/** Audit entries (D2): the Claim's Claimant owns it; from and to are its label before and after. */
export const claimNameEntries = (events: readonly ClaimNamed[]) =>
  events.map((event) => ({ ownerId: event.claimantId, event: event.type, entity: "claim", entityId: event.claimId, fromState: event.previous ?? "Draft", toState: event.name, payload: event }));

/** The Claim takes the name, and claim_names keeps it for good in the same transaction: never given again (claimName). */
export async function writeClaimName(tx: Tx, event: ClaimNamed, at: Date) {
  await tx.update(claims).set({ name: event.name, nameMonth: event.month }).where(eq(claims.id, event.claimId));
  await tx.insert(claimNames).values({ claimantId: event.claimantId, name: event.name, month: event.month, givenAt: at });
}
