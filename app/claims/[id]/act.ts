// One claim's page's way to change anything (claim spec 23 Dec, parts 1 and 2; brief: the payment page's pattern). Its own
// allow-list (Home's is never widened); each command checked to touch only the signed-in person's OWN claim (the one in the
// address) and their own bills, an admin's included. Then Home's path: preview, fingerprint, execute (previewThenExecute),
// worded here.
import { z } from "zod";
import { changeAt, previewThenExecute, type Ran, readExpenses, refsFor, type Word } from "@/app/_home/act";
import { type Books, shortDate } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { AnyCommand } from "@/src/books/books";
import type { Actor, AddBill, DiscardClaim, MarkReimbursed, RecallClaim, RemoveBill, SubmitClaim } from "@/src/books/core";
import type { Money } from "@/src/money/money";
import { fileNow } from "@/src/books/reminders";
import { currentDigest, ownClaim, ownDraft } from "./load";
import { checkHref } from "./view";
import * as W from "./words";

export type ClaimCommand = AddBill | RemoveBill | DiscardClaim | SubmitClaim | RecallClaim | MarkReimbursed;
/** gone: the claim was removed (its last bill off, or every bill): the page goes Home with the lines as a toast. */
export type ClaimResult =
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly HW.Line[]; readonly fingerprint: string }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly HW.Line[]; readonly gone: boolean }
  | { readonly ok: false; readonly said?: string; readonly href?: string; readonly link?: string };

const id = z.string().min(1).max(64);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** What came: more than nothing ("Type how much came first."); more than the claim is said, never refused. */
const received = z.object({ paise: z.number().int().positive().max(1e13), currency: z.literal("INR") }).strict();
/** The client's commands are a hope, not a check: only these shapes, and only on the person's own claim, reach Books. */
const COMMAND = z.discriminatedUnion("type", [
  z.object({ type: z.literal("AddBill"), claimId: id, billId: id }).strict(),
  z.object({ type: z.literal("RemoveBill"), billId: id }).strict(),
  z.object({ type: z.literal("DiscardClaim"), claimId: id }).strict(),
  z.object({ type: z.literal("SubmitClaim"), claimId: id, submittedOn: date }).strict(),
  z.object({ type: z.literal("RecallClaim"), claimId: id }).strict(),
  z.object({ type: z.literal("MarkReimbursed"), claimId: id, reimbursedOn: date, amount: received }).strict(),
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

/** What wordOn knows of the claim: its fund's name and its own name, how many bills, its total, each line's amount. */
type Known = { readonly funds: ReadonlyMap<string, string>; readonly name: string | null; readonly count: number; readonly total: Money | null; readonly lines: ReadonlyMap<string, Money> };
/**
 * This page's words: a bill going back to Ready, the claim going, sending, taking back and the money are said as the page
 * says them (spec, "Every action"); whatever else a command changes, as Home says it.
 */
export const wordOn =
  ({ funds, name, count, total, lines }: Known): Word =>
  (commands, each, refs, tense) =>
    commands.flatMap((command, i) => {
      const events = each[i]!.events;
      const past = tense === "past";
      const ref = (billId: string) => refs.bill(billId) ?? "A bill";
      const refsOf = (es: Events) => es.flatMap((e) => (e.type === "BillRemovedFromClaim" ? [ref(e.billId)] : []));
      const amounts = new Map<string, Money | null>();
      // a line of this claim whose amount moves is said in this claim's terms; anything else as Home says it
      const rest = (skip: readonly string[], es: Events = events) =>
        es.flatMap((e, i) => {
          if (skip.includes(e.type)) return [];
          const was = "billId" in e ? lines.get(e.billId) : undefined;
          if (e.type === "DraftLineChanged" && lines.has(e.billId)) return [W.lineMoves(ref(e.billId), e.from, e.to, past)];
          if ((e.type === "ExpectedBillReduced" || e.type === "ExpectedBillIncreased") && was && was.paise !== e.amount.paise) return [W.lineMoves(ref(e.billId), was, e.amount, past)];
          return changeAt(command, es, i, refs, tense, undefined, false, amounts);
        });
      const said = (e: Events[number] | undefined) => (e ? (HW.changeLine(e, refs, tense) ?? []) : []);
      switch (command.type) {
        case "DiscardClaim":
          return [W.backToReady(refsOf(events), past), W.claimGoes(past), ...(name ? [W.nameNotReused(name)] : []), ...rest(["BillRemovedFromClaim", "ClaimDiscarded"])];
        case "SubmitClaim":
          return [said(events.find((e) => e.type === "ClaimSubmitted")), W.billsFixed(count), [W.NAME_FIXED], ...rest(["ClaimSubmitted"])].filter((l) => l.length);
        case "RecallClaim": {
          // a next claim of the same fund joins this one (its bills come over, it goes); a bill comes off this claim, not "your next"
          const over = events.flatMap((e) => (e.type === "BillAddedToClaim" ? [ref(e.billId)] : []));
          const gone = events.find((e) => e.type === "DraftClaimRemoved");
          const off = events.flatMap((e) => (e.type === "BillRemovedFromClaim" ? [W.offThis(ref(e.billId), past)] : []));
          return [
            said(events.find((e) => e.type === "ClaimRecalled")),
            W.keepsName(past),
            ...(over.length ? [W.comesOver(over, funds.get(gone?.type === "DraftClaimRemoved" ? gone.fundId : "") ?? "", past)] : []),
            ...off,
            ...rest(["ClaimRecalled", "BillAddedToClaim", "DraftClaimRemoved", "BillRemovedFromClaim"]),
            [W.SEND_AGAIN],
          ].filter((l) => l.length);
        }
        case "MarkReimbursed": {
          const diff = total ? W.moneyDiff(command.amount ?? total, total) : null;
          const marked = events.filter((e) => e.type === "BillReimbursed").length;
          return [...(diff ? [diff] : []), W.billsMarked(marked, past), ...rest(["BillReimbursed", "ClaimReimbursed"]), [W.CANT_CHANGE]];
        }
      }
      const goes = events.find((e) => e.type === "DraftClaimRemoved");
      if (command.type === "RemoveBill" && goes?.type === "DraftClaimRemoved")
        return [W.backToReady(refsOf(events), past), W.draftGoes(funds.get(goes.fundId) ?? "", past), ...rest(["BillRemovedFromClaim", "DraftClaimRemoved"])];
      return rest(["BillAddedToClaim", "BillRemovedFromClaim"]);
    });

const done = (command: ClaimCommand, events: Events, past: readonly HW.Line[]): ClaimResult => {
  // a claim of this page's goes only by its own removal; a next claim joining a claim taken back is not this one
  const gone = command.type === "DiscardClaim" || (command.type === "RemoveBill" && events.some((e) => e.type === "DraftClaimRemoved"));
  const end = command.type === "DiscardClaim" ? [[W.AGAIN_FROM_HOME]] : command.type === "SubmitClaim" ? [[W.UNTIL_MONEY]] : [];
  return { ok: true, state: "done", lines: [...past, ...end], gone };
};
/** Any value with its keys in one order, nested too, so a command stored and read back compares as sent. */
const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)])) : v;
/** The same command, every field (brief r2: a key replays only the exact command it ran). */
const same = (a: AnyCommand, b: ClaimCommand) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));

/** What only the page's action knows: today in the person's zone, and the digest of the files made on this visit. */
export type Context = { readonly today?: string; readonly made?: string | null };

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. claimId: the claim in the address,
 * which must be the person's own and the one the command names; a bill command's claim must be being prepared and every
 * bill it names theirs (a ready bill of the claim's fund, or a bill on it); Take back and Money received need it sent.
 * "Yes, I sent it" needs the files of this visit made from the claim's bills as they are now, and no bill on it to check.
 * key: one per action, reused until it succeeds; a key that already ran (its answer lost) says what it did, from what ran,
 * instead of trying again.
 */
export async function claimAct(books: Books, actor: Actor, claimId: string, raw: unknown, fingerprint?: string, key?: string, ctx: Context = {}): Promise<ClaimResult> {
  const command = parseClaimCommand(raw);
  if (!command) return { ok: false };
  const [funds, seen, claim] = await Promise.all([fundsBy(books, actor), key ? books.keyed(actor, key) : null, ownClaim(books, actor, claimId)]);
  const known = (c: typeof claim): Known => ({ funds, name: c?.name ?? null, count: c?.lines.length ?? 0, total: c?.total ?? null, lines: new Map(c?.lines.map((l) => [l.billId, l.amount] as const)) });
  if (seen && same(seen.command, command)) {
    const events = seen.result.events;
    const refs = await refsFor(books, actor, events);
    return done(command, events, wordOn({ ...known(claim), name: null })([command], [{ events }], refs, "past", null));
  }
  if (!claim || ("claimId" in command && command.claimId !== claimId)) return { ok: false };
  const on = "submittedOn" in command ? command.submittedOn : "reimbursedOn" in command ? command.reimbursedOn : null;
  if (on && ctx.today && on > ctx.today) return { ok: false, said: W.LATER_DAY };
  if (command.type === "MarkReimbursed" && claim.submittedOn && command.reimbursedOn < claim.submittedOn) return { ok: false, said: W.beforeSent(shortDate(claim.submittedOn)) };

  if (command.type === "RecallClaim" || command.type === "MarkReimbursed") {
    if (claim.status !== "submitted") return { ok: false };
  } else {
    const file = await ownDraft(books, actor, claimId);
    if (!file?.draft) return { ok: false };
    const onIt = new Set(file.draft.billIds);
    const ready = new Set(file.bills.map((b) => b.billId));
    if (command.type === "AddBill" && !ready.has(command.billId)) return { ok: false };
    if (command.type === "RemoveBill" && !onIt.has(command.billId)) return { ok: false };
    const adding = command.type === "AddBill" ? file.bills.find((b) => b.billId === command.billId) : undefined;
    if (adding?.toCheck) {
      const r = adding.reference ?? "";
      return { ok: false, said: W.notChecked(r), href: checkHref(r), link: W.BLOCK.check.link };
    }
    if (command.type === "SubmitClaim") {
      // core doesn't check a bill to check; this page does (brief), naming each with where it is checked
      const refOf = new Map(claim.lines.map((l) => [l.billId, l.reference]));
      const toCheck = file.draft.toCheck.map((b) => refOf.get(b.billId) ?? "");
      if (toCheck.length) return { ok: false, said: W.SEND_REFUSED.toCheck(toCheck), href: checkHref(toCheck[0]!), link: W.BLOCK.check.link };
      if (!ctx.made) return { ok: false, said: W.SEND_REFUSED.makeFirst };
      if ((await currentDigest(books, actor, claimId)) !== ctx.made) return { ok: false, said: W.SEND_REFUSED.changed };
    }
    const ran = await previewThenExecute(books, actor, [command], fingerprint, key, [], null, wordOn(known(claim)));
    if (ran.state === "refused") return refusedSaid(books, actor, ran, adding ?? (command.type === "SubmitClaim" ? claim.lines.find((l) => ran.billIds?.includes(l.billId)) : undefined), command.type === "SubmitClaim");
    return ran.state === "preview" ? { ok: true, ...ran } : done(command, ran.events, ran.past);
  }
  const ran = await previewThenExecute(books, actor, [command], fingerprint, key, [], null, wordOn(known(claim)));
  if (ran.state === "refused") return { ok: false };
  return ran.state === "preview" ? { ok: true, ...ran } : done(command, ran.events, ran.past);
}

/**
 * A bill the books refuse since the page was read (a tick, or "Yes, I sent it"): said in plain words naming it, with where it
 * is put right. Any other refusal is the generic failure.
 */
async function refusedSaid(books: Books, actor: Actor, ran: Extract<Ran, { state: "refused" }>, bill: { readonly expenseId: string; readonly reference?: string | null } | undefined, sending: boolean): Promise<ClaimResult> {
  const why = ran.detail ?? ran.reason;
  const ref = bill?.reference ?? "";
  if (!bill) return { ok: false };
  if (sending && why === "newer_file") return { ok: false, said: W.REFUSED.changed(ref), href: checkHref(ref), link: W.BLOCK.newer_file.link };
  if (!(why in W.TICK_REFUSED)) return { ok: false };
  const pay = (await readExpenses(books, actor, [bill.expenseId])).get(bill.expenseId)?.reference;
  return { ok: false, said: W.TICK_REFUSED[why as keyof typeof W.TICK_REFUSED](ref), ...(pay ? { href: `/payments/${pay}`, link: W.BLOCK.over_payment.link } : {}) };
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
  const billIds = fileNow(file); // never a bill to check
  if (!billIds.length) return { ok: false };
  const command = { type: "CreateClaim" as const, billIds };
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
