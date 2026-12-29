// Settings' one way to change anything (settings spec 28 Dec 2026, Home's pattern: app/_home/act.ts). Every Books command
// runs Home's server path: previewed first, worded, fingerprinted, and executed only with that fingerprint back. The
// profile is Claimants', with no side effects, so it saves at once. Own only: a command may name only what the person's
// own Settings lists, so an admin's reach to others' methods, trips and private funds (D6) never runs from here.
import { z } from "zod";
import type { AnyCommand } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { same } from "../_shared/same";
import type { Line } from "../_shared/words";
import { FAILED } from "../_home/words";
import { previewThenExecute, type Word } from "../_home/act";
import { type Deps, readSettings } from "./load";
import { alsoLines, resultLines, type SettingsView } from "./view";
import * as W from "./words";

export type SettingsResult =
  | { readonly ok: true; readonly state: "preview"; readonly lines: readonly Line[]; readonly fingerprint: string }
  | { readonly ok: true; readonly state: "done"; readonly lines: readonly Line[] }
  | { readonly ok: false; readonly said: string; readonly field?: string };

const id = z.string().min(1).max(64);
const text = z.string().max(2000);
const mail = z.object({ to: z.array(z.string().max(320)).max(50), cc: z.array(z.string().max(320)).max(50), subject: text, body: z.string().max(20000) }).strict();
const fund = { fundId: id };
/** The client's commands are a hope, not a check: only these shapes reach Books, which checks the rest. */
const COMMAND = z.discriminatedUnion("type", [
  z.object({ type: z.literal("CreatePaymentMethod"), label: text }).strict(),
  z.object({ type: z.literal("EditPaymentMethod"), paymentMethodId: id, label: text }).strict(),
  z.object({ type: z.literal("ArchivePaymentMethod"), paymentMethodId: id }).strict(),
  z.object({ type: z.literal("CreateFund"), name: text, notes: text.nullable().optional() }).strict(),
  z.object({ type: z.literal("EditFund"), ...fund, name: text.optional(), notes: text.nullable().optional(), mail: mail.nullable().optional(), whatForHint: text.nullable().optional() }).strict(),
  z.object({ type: z.literal("SetPersonalVersion"), ...fund, mail: mail.nullable().optional(), whatForHint: text.nullable().optional() }).strict(),
  z.object({ type: z.literal("ResetToTeamVersion"), ...fund }).strict(),
  z.object({ type: z.literal("SetAdvance"), ...fund, total: z.object({ paise: z.number().int(), currency: z.literal("INR") }).strict().nullable() }).strict(),
  z.object({ type: z.literal("ShareFund"), ...fund }).strict(),
  z.object({ type: z.literal("ArchiveFund"), ...fund }).strict(),
  z.object({ type: z.literal("UnarchiveFund"), ...fund }).strict(),
  z.object({ type: z.literal("HideFund"), ...fund, hidden: z.boolean() }).strict(),
  z.object({ type: z.literal("OrderFunds"), fundIds: z.array(id).max(500) }).strict(),
  z.object({ type: z.literal("CreatePurpose"), name: text, fundId: id }).strict(),
  z.object({ type: z.literal("EndPurpose"), purposeId: id }).strict(),
]);
const PROFILE = z.object({ type: z.literal("UpdateProfile"), fullName: text.nullable().optional(), employeeCode: text.nullable().optional(), designation: text.nullable().optional(), timeZone: z.string().max(100).optional(), nudgeAt: z.string().max(5).optional() }).strict();
const STEP = z.array(COMMAND).min(1).max(8);

/** Own only: every id a command names is one the person's own Settings lists. */
function own(v: SettingsView, c: z.infer<typeof COMMAND>) {
  const methods = v.methods.rows.map((m) => m.id);
  const funds = v.funds.map((f) => f.id);
  if ("paymentMethodId" in c) return methods.includes(c.paymentMethodId);
  if ("purposeId" in c) return v.trips.rows.some((t) => t.id === c.purposeId);
  if (c.type === "OrderFunds") return c.fundIds.every((f) => funds.includes(f));
  if (c.type === "CreatePurpose") return v.trips.funds.some((f) => f.id === c.fundId);
  if ("fundId" in c) return funds.includes(c.fundId);
  return true;
}

/** A refusal in true words; a refused field is said under that field. */
const FIELD_WORDS: Record<string, string> = { label: W.NEEDS_NAME, name: W.NEEDS_NAME, fullName: W.TOO_LONG, employeeCode: W.TOO_LONG, designation: W.TOO_LONG, timeZone: W.BAD_ZONE, nudgeAt: W.BAD_TIME, mail: W.BAD_MAIL, total: W.BAD_ADVANCE };
const refused = (r: { reason: string; field?: string }): SettingsResult => {
  if (r.reason === "validation" && r.field && FIELD_WORDS[r.field]) return { ok: false, said: FIELD_WORDS[r.field]!, field: r.field };
  return { ok: false, said: W.REFUSED[r.reason as keyof typeof W.REFUSED] ?? FAILED };
};

/** The view with the person's own stopped methods and ended trips too, so a replay names what that save stopped or ended. */
async function named(deps: Deps, actor: Actor, v: SettingsView): Promise<SettingsView> {
  const [m, p] = await Promise.all([deps.books.paymentMethods(actor), deps.books.purposes(actor)]);
  const mine = <T extends { id: string; claimantId: string }>(all: readonly T[], shown: readonly { id: string }[]) => all.filter((x) => x.claimantId === actor.claimantId && !shown.some((r) => r.id === x.id));
  return {
    ...v,
    methods: { rows: [...v.methods.rows, ...(m.ok ? mine(m.paymentMethods, v.methods.rows) : [])] },
    trips: { ...v.trips, rows: [...v.trips.rows, ...(p.ok ? mine(p.purposes, v.trips.rows).map((t) => ({ ...t, line: "" })) : [])] },
  };
}

/**
 * Preview, then (only with the fingerprint of the preview the books give now) execute. key makes a repeated execute of
 * one command harmless; a step of several (a fund's sheet) sets values only, so running it again changes nothing more.
 */
export async function act(deps: Deps, actor: Actor, raw: unknown, fingerprint?: string, key?: string): Promise<SettingsResult> {
  const profile = PROFILE.safeParse(raw);
  if (profile.success) {
    const { type: _t, ...changes } = profile.data;
    const r = await deps.profiles.updateProfile(actor, changes);
    if (!r.ok) return refused(r);
    const left = W.missing(await deps.profiles.profile(actor));
    return { ok: true, state: "done", lines: [[W.DETAILS_SAVED], [left ? W.addWhenYouHave(left) : W.FORM_READY]] };
  }
  const step = STEP.safeParse(raw);
  if (!step.success) return { ok: false, said: FAILED };
  const commands = step.data as AnyCommand[];
  const v = await readSettings(deps, actor);
  const one = commands.length === 1 ? key : undefined;
  // A save that went through but whose answer was lost: say what it did, never "already done". Before the own check,
  // which a method stopped or a trip ended by that save no longer passes. books.keyed is the person's own keys only.
  if (one) {
    const seen = await deps.books.keyed(actor, one);
    if (seen && same(seen.command, commands[0])) return { ok: true, state: "done", lines: resultLines(await named(deps, actor, v), commands, seen.result.events, []) };
  }
  if (!step.data.every((c) => own(v, c))) return refused({ reason: "not_found" });
  const word: Word = (_c, each, _refs, tense) => alsoLines(v, each.flatMap((x) => x.events), tense);
  const ran = await previewThenExecute(deps.books, actor, commands, fingerprint, one, [], null, word);
  if (ran.state === "refused") return refused(ran);
  if (ran.state === "preview") return { ok: true, state: "preview", lines: ran.lines, fingerprint: ran.fingerprint };
  return { ok: true, state: "done", lines: resultLines(v, commands, ran.events, ran.past) };
}
