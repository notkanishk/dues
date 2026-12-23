// One claim's page's way to change anything (claim spec 23 Dec, part 1; brief: the payment page's pattern). Its own
// allow-list, exactly part 1's commands (Home's is never widened); each checked to touch only the signed-in person's OWN
// claim being prepared (the one in the address) and their own bills, an admin's included. Then Home's path: preview,
// fingerprint, execute (previewThenExecute), worded here.
import { z } from "zod";
import { changesBeyond, previewThenExecute, refsFor, type Word } from "@/app/_home/act";
import type { Books } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { AnyCommand } from "@/src/books/books";
import type { Actor, AddBill, DiscardClaim, RemoveBill } from "@/src/books/core";
import { ownDraft } from "./load";
import * as W from "./words";

export type ClaimCommand = AddBill | RemoveBill | DiscardClaim;
/** gone: the claim was removed (its last bill off, or every bill): the page goes Home with the lines as a toast. */
export type ClaimResult =
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly HW.Line[]; readonly fingerprint: string }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly HW.Line[]; readonly gone: boolean }
  | { readonly ok: false };

const id = z.string().min(1).max(64);
/** The client's commands are a hope, not a check: only these shapes, and only on the person's own claim, reach Books. */
const COMMAND = z.discriminatedUnion("type", [
  z.object({ type: z.literal("AddBill"), claimId: id, billId: id }).strict(),
  z.object({ type: z.literal("RemoveBill"), billId: id }).strict(),
  z.object({ type: z.literal("DiscardClaim"), claimId: id }).strict(),
]);
export const parseClaimCommand = (c: unknown): ClaimCommand | null => {
  const r = COMMAND.safeParse(c);
  return r.success ? (r.data as ClaimCommand) : null;
};

type Events = readonly HW.ChangeEvent[];
const fundsBy = async (books: Books, actor: Actor) => {
  const r = await books.funds(actor);
  return new Map(r.ok ? r.funds.map((f) => [f.id, f.name] as const) : []);
};

/**
 * This page's words: a bill going back to Ready and the claim going are said as the page says them (spec, "Every action");
 * whatever else a command changes, as Home says it. name: the claim's name, said when every bill comes off.
 */
const wordOn =
  (funds: ReadonlyMap<string, string>, name: string | null): Word =>
  (commands, each, refs, tense) =>
    commands.flatMap((command, i) => {
      const events = each[i]!.events;
      const past = tense === "past";
      const refsOf = (es: Events) => es.flatMap((e) => (e.type === "BillRemovedFromClaim" ? [refs.bill(e.billId) ?? "A bill"] : []));
      const rest = (skip: readonly string[]) => changesBeyond(command, events.filter((e) => !skip.includes(e.type)), refs, tense);
      if (command.type === "DiscardClaim")
        return [W.backToReady(refsOf(events), past), W.claimGoes(past), ...(name ? [W.nameNotReused(name)] : []), ...rest(["BillRemovedFromClaim", "ClaimDiscarded"])];
      const gone = events.find((e) => e.type === "DraftClaimRemoved");
      if (command.type === "RemoveBill" && gone?.type === "DraftClaimRemoved")
        return [W.backToReady(refsOf(events), past), W.draftGoes(funds.get(gone.fundId) ?? "", past), ...rest(["BillRemovedFromClaim", "DraftClaimRemoved"])];
      return rest(["BillAddedToClaim", "BillRemovedFromClaim"]);
    });

const done = (command: ClaimCommand, events: Events, past: readonly HW.Line[]): ClaimResult => {
  const gone = command.type === "DiscardClaim" || events.some((e) => e.type === "DraftClaimRemoved");
  return { ok: true, state: "done", lines: command.type === "DiscardClaim" ? [...past, [W.AGAIN_FROM_HOME]] : past, gone };
};
const target = (c: AnyCommand) => ("billId" in c ? c.billId : "claimId" in c ? c.claimId : null);

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. claimId: the claim in the address,
 * which must be the person's own claim being prepared and the one the command names; every bill it names is theirs (a
 * ready bill of the claim's fund, or a bill on it). key: one per action, reused until it succeeds; a key that already ran
 * (its answer lost) says what it did, from what ran, instead of trying again.
 */
export async function claimAct(books: Books, actor: Actor, claimId: string, raw: unknown, fingerprint?: string, key?: string): Promise<ClaimResult> {
  const command = parseClaimCommand(raw);
  if (!command) return { ok: false };
  const funds = await fundsBy(books, actor);
  const seen = key ? await books.keyed(actor, key) : null;
  if (seen && seen.command.type === command.type && target(seen.command) === target(command)) {
    const events = seen.result.events;
    const refs = await refsFor(books, actor, events);
    return done(command, events, wordOn(funds, null)([command], [{ events }], refs, "past", null));
  }
  const file = await ownDraft(books, actor, claimId);
  if (!file?.draft) return { ok: false };
  const onIt = new Set(file.draft.billIds);
  const ready = new Set(file.bills.map((b) => b.billId));
  const mine =
    command.type === "AddBill" ? command.claimId === claimId && ready.has(command.billId) : command.type === "RemoveBill" ? onIt.has(command.billId) : command.claimId === claimId;
  if (!mine) return { ok: false };
  const read = command.type === "DiscardClaim" ? await books.claim(actor, claimId) : null;
  const name = read?.ok ? (read.claim.name ?? null) : null;
  const ran = await previewThenExecute(books, actor, [command], fingerprint, key, [], null, wordOn(funds, name));
  if (ran.state === "refused") return { ok: false };
  if (ran.state === "preview") return { ok: true, ...ran };
  return done(command, ran.events, ran.past);
}

export type Prepared = { readonly ok: true; readonly claimId: string; readonly said: string | null } | { readonly ok: false };
/**
 * Home's "Prepare claim" for one fund: opens the fund's claim being prepared as it is (no command: a bill taken off is never
 * put back), else CreateClaim with every bill of the fund that can be claimed now. key: one per press, reused until it
 * succeeds, so a double press or a retry after a lost answer makes one claim. said: the toast, when a claim was made.
 */
export async function prepareClaim(books: Books, actor: Actor, fundId: string, key: string): Promise<Prepared> {
  const fundName = async () => (await fundsBy(books, actor)).get(fundId) ?? "";
  const madeBy = async (command: AnyCommand, events: Events): Promise<Prepared> => {
    const made = events.find((e) => e.type === "ClaimCreated" || e.type === "BillAddedToClaim");
    const claimId = made && "claimId" in made ? made.claimId : null;
    return claimId && command.type === "CreateClaim" ? { ok: true, claimId, said: W.prepared(command.billIds.length, await fundName()) } : { ok: false };
  };
  const seen = await books.keyed(actor, key);
  if (seen?.command.type === "CreateClaim") return madeBy(seen.command, seen.result.events);
  const home = await books.home(actor, "own");
  const file = home.ok ? home.readyToFile.find((f) => f.fundId === fundId) : undefined;
  if (!file) return { ok: false };
  if (file.draft) return { ok: true, claimId: file.draft.claimId, said: null };
  if (!file.canFile) return { ok: false };
  const command = { type: "CreateClaim" as const, billIds: [...file.billIds] };
  const r = await books.execute(actor, command, { idempotencyKey: key });
  return r.ok ? madeBy(command, r.events) : { ok: false };
}

export type DetailsResult = { readonly ok: true } | { readonly ok: false; readonly tooLong?: true };
const DETAILS = z.object({ fullName: z.string().max(500), employeeCode: z.string().max(500), designation: z.string().max(500) }).strict();
/**
 * "Your details for the form" (brief: missing_profile_field had no way to be filled): the three fields the form prints, on
 * the signed-in person's own profile only (updateProfile is called with no other Claimant, an admin's too).
 */
export async function saveDetails(update: (actor: Actor, changes: z.infer<typeof DETAILS>) => Promise<{ readonly ok: boolean; readonly reason?: string }>, actor: Actor, raw: unknown): Promise<DetailsResult> {
  const r = DETAILS.safeParse(raw);
  if (!r.success) return { ok: false };
  const saved = await update(actor, r.data);
  return saved.ok ? { ok: true } : saved.reason === "validation" ? { ok: false, tooLong: true } : { ok: false };
}
