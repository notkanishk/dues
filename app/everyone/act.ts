// "Choose who claims" (everyone spec 25 Dec, Need 5): the Everyone page's one command, PickWhoClaims, with Home's guarantee.
// A choice previews on the server and fingerprints its lines; only a call that brings that fingerprint back, while the books
// still preview the same, executes, and then says the same events in the past tense. Not Home's previewThenExecute: its
// words read each payment through books.expense, which records a look at another person's payment (spec "Never"). These
// words come from books.holders, which records nothing.
import { changesBeyond, fingerprintOf } from "@/app/_home/act";
import type { Books } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import type { Line } from "@/app/_shared/words";
import { type Actor, isAdmin } from "@/src/books/core";
import * as W from "./words";

export type ChooseResult =
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly Line[]; readonly fingerprint: string }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly Line[] }
  | { readonly ok: false; readonly line: Line };

type Held = Extract<Awaited<ReturnType<Books["holders"]>>, { ok: true }>;
type Events = readonly HW.ChangeEvent[];

/** A Books answer that may throw (preview throws when owners move under it, books.ts preview): a throw is a refusal. */
export const takes = async (p: () => Promise<{ ok: boolean }>) => {
  try {
    return (await p()).ok;
  } catch {
    return false;
  }
};

/** Every Dues number, amount and name the pick's events can name: the holders' payments and their bills. The admin's own
 * copy, by the read's marker (you), is "you", never by name (owner E2, 28 Dec 2026). */
function refsOf(holders: Held["holders"]): HW.Refs {
  const bills = new Map(holders.flatMap((h) => h.bills.map((b) => [b.id, b] as const)));
  const names = new Map(holders.filter((h) => !h.you).flatMap((h) => [[h.expenseId, h.name] as const, [h.claimantId, h.name] as const]));
  const mine = new Set(holders.filter((h) => h.you).flatMap((h) => [h.expenseId, h.claimantId]));
  const payments = new Map(holders.map((h) => [h.expenseId, h.payment] as const));
  return { bill: (id) => bills.get(id)?.reference ?? null, expense: (id) => payments.get(id) ?? null, purpose: () => null, billAmount: (id) => bills.get(id)?.amount ?? null, whose: (id) => names.get(id) ?? null, mine: (id) => mine.has(id) };
}

/**
 * The pick's lines in the sheet's order: who claims first, then each change as the engine made it, each person passed over
 * before what came off their claim; last, who Dues tells (each person a pick event names, A to Z). One function for both tenses.
 */
function words(events: Events, refs: HW.Refs, tense: HW.Tense): Line[] {
  const picked = events.filter((e) => e.type === "PickedToClaim");
  const rest = events.filter((e) => e.type !== "PickedToClaim");
  const ordered = rest.flatMap((e, i): HW.ChangeEvent[] => {
    const next = rest[i + 1];
    if (e.type === "BillRemovedFromClaim" && next?.type === "BillPassedOver" && next.billId === e.billId) return [next, e];
    const before = rest[i - 1];
    if (e.type === "BillPassedOver" && before?.type === "BillRemovedFromClaim" && before.billId === e.billId) return [];
    return [e];
  });
  // told: every other holder the pick changes; never the admin, nor a copy passed over again (its notice stands, ES15)
  const told = [...new Set(events.flatMap((e) => (e.type === "PickedToClaim" || (e.type === "BillPassedOver" && !e.again) ? [refs.whose?.(e.expenseId) ?? ""] : [])))].filter(Boolean);
  return [...changesBeyond({ type: "PickWhoClaims", billId: "" }, [...picked, ...ordered], refs, tense), [W.CHOOSE.told(told.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })), tense)]];
}

/** A refusal in the sheet's words (rows 61 to 63); one the sheet has no row for: Home's "That didn't go through". */
function refusal(r: { reason: string; detail?: string; billIds?: readonly string[] }, billId: string, held: Held | null): Line {
  const holder = (id: string) => held?.holders.find((h) => h.billId === id);
  if (r.reason === "locked" && r.detail === "claimed") {
    const o = holder(r.billIds?.find((id) => id !== billId) ?? r.billIds?.[0] ?? "");
    if (o) return [W.CHOOSE.onSent(o.you ? null : o.name)];
  }
  if (r.detail === "shares_fit") return [W.CHOOSE.fit];
  const chosen = held?.chosen === billId ? holder(billId) : undefined;
  if (r.reason === "invalid_transition" && !r.detail && chosen) return [W.CHOOSE.already(chosen.you ? null : chosen.name)];
  return [W.FAILED];
}

/**
 * Choose billId's holder to claim the bill. No fingerprint, or one the books no longer preview: the preview, nothing changed.
 * An admin by session only, checked here before the engine is asked anything (it answers other refusals first).
 */
export async function choose(books: Books, actor: Actor, billId: string, fingerprint?: string): Promise<ChooseResult> {
  if (!isAdmin(actor) || typeof billId !== "string") return { ok: false, line: [W.FAILED] };
  const read = await books.holders(actor, billId);
  const held = read.ok ? read : null;
  const refs = refsOf(held?.holders ?? []);
  const command = { type: "PickWhoClaims" as const, billId };
  const p = await books.previewAll(actor, [command]);
  if (!p.ok) return { ok: false, line: refusal(p, billId, held) };
  const lines = words(p.each[0]!.events, refs, "now");
  const now = fingerprintOf(lines, [command]);
  if (fingerprint !== now) return { ok: true, state: "preview", lines, fingerprint: now };
  const r = await books.executeAll(actor, [command]);
  if (!r.ok) return { ok: false, line: refusal(r, billId, held) };
  // While the engine would give the bill to another holder, the way to change it (owner ES15); else nothing to do.
  const again = await Promise.all((held?.holders ?? []).filter((h) => h.billId !== billId).map((h) => takes(() => books.preview(actor, { type: "PickWhoClaims", billId: h.billId }))));
  return { ok: true, state: "done", lines: [...words(r.each[0]!.events, refs, "past"), [again.some(Boolean) ? W.CHOOSE.changeIt : W.NOTHING]] };
}
