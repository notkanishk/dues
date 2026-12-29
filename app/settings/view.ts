// Settings as data (settings spec 28 Dec 2026): Books' and Claimants' reads in, the page's rows out, and what a change
// does beyond itself, worded from the engine's own events and its own `preselect` (pure, so tested without a database).
// Always the person's own: an admin's Settings leaves out every other person's methods, trips and private funds (owner
// question 3), so every row here is one the person may act on.
import type { AnyCommand } from "@/src/books/books";
import type { Mail } from "@/src/books/funds";
import { DEFAULT_CLAIM_NAME } from "@/src/books/claim-names";
import { preselect, startingMethod } from "@/src/books/purposes";
import type { Money } from "@/src/money/money";
import type { Books, PromptRead } from "../_home/view";
import type { Line } from "../_shared/words";
import * as W from "./words";

type Ok<T> = Extract<Awaited<T>, { ok: true }>;
export type FundRead = Ok<ReturnType<Books["funds"]>>["funds"][number];
export type ClaimRead = Pick<Ok<ReturnType<Books["claims"]>>["claims"][number], "id" | "fundId" | "claimantId" | "name">;
export type PurposeRead = Ok<ReturnType<Books["purposes"]>>["purposes"][number];
export type ProfileRead = { readonly name: string; readonly fullName: string; readonly employeeCode: string; readonly designation: string; readonly timeZone: string; readonly nudgeAt: string };

/** What a fund's sheet shows and edits: the team's mail for an editor, the person's own copy (or the team's) for anyone else. */
export type FundRow = {
  readonly id: string;
  readonly name: string;
  readonly notes: string;
  readonly team: boolean;
  readonly archived: boolean;
  readonly hidden: boolean;
  readonly advance: Money | null;
  readonly mayEdit: boolean;
  readonly first: boolean;
  readonly line: string;
  readonly mail: Mail | null;
  readonly hint: string;
  /** The person has their own copy of the mail (an editor too: one made before they could edit), offered "Use the team's again". */
  readonly mine: boolean;
  /** That copy holds a mail, so their claims use it, not the team's (the rule `templatesOf` gives as `mailFrom.mine`). */
  readonly ownMail: boolean;
  /** Not an editor: whether the team changed the mail since they made their copy. */
  readonly teamUpdated: boolean;
  /**
   * The person's own newest claim of this fund, any state (name null while unnamed); null: none yet; "unchecked": the
   * claims couldn't be read. For the preview's switch.
   */
  readonly lastClaim: { readonly name: string | null } | null | "unchecked";
  /** The fund's claim-name pattern, for the sample's name. */
  readonly namePattern: string;
};
export type SettingsView = {
  readonly name: string;
  readonly you: { readonly fullName: string; readonly employeeCode: string; readonly designation: string; readonly timeZone: string; readonly time: string; readonly nudgeAt: string };
  readonly methods: { readonly rows: readonly { readonly id: string; readonly label: string }[] };
  /** In the person's own order (the chip order on payments), those not in use included. */
  readonly funds: readonly FundRow[];
  /** The person's own active trips, alphabetical; funds: what a new trip may claim from, in order (Claim from chips). */
  readonly trips: { readonly rows: readonly { readonly id: string; readonly name: string; readonly fundId: string; readonly line: string }[]; readonly funds: readonly { readonly id: string; readonly chip: string }[] };
};

const byName = <T>(key: (x: T) => string) => (a: T, b: T) => key(a).localeCompare(key(b), "en", { sensitivity: "base" });

export function settingsView(raw: { readonly profile: ProfileRead; readonly claimantId: string; readonly funds: readonly FundRead[]; readonly purposes: readonly PurposeRead[]; readonly prompt: PromptRead; readonly claims: readonly ClaimRead[] | null; readonly now: Date }): SettingsView {
  const { profile, prompt } = raw;
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: profile.timeZone }).format(raw.now).toLowerCase().replace(/\s/g, "\u00a0"); // "4:12 pm", never torn
  const fundName = new Map(raw.funds.map((f) => [f.id, f.name]));
  // oldest first (UUIDv7 ids), so the last one set per fund is the newest; an admin's list holds others' too: own only
  const lastClaim = new Map((raw.claims ?? []).filter((c) => c.claimantId === raw.claimantId).map((c) => [c.fundId, { name: c.name ?? null }]));
  return {
    name: profile.name,
    you: { fullName: profile.fullName, employeeCode: profile.employeeCode, designation: profile.designation, timeZone: profile.timeZone, time, nudgeAt: profile.nudgeAt },
    methods: { rows: prompt.paymentMethods },
    funds: raw.funds.map((f) => {
      const team = f.sharing === "team";
      const first = !f.archived && f.id === prompt.preselectedFundId;
      const used = f.mayEditTeam ? f.teamVersion : f.effective;
      return {
        id: f.id,
        name: f.name,
        notes: f.notes ?? "",
        team,
        archived: f.archived,
        hidden: f.hidden,
        advance: f.advance,
        mayEdit: f.mayEditTeam,
        first,
        line: W.fundLine({ team, first, advance: f.advance, hidden: f.hidden }),
        mail: used.mail,
        hint: used.whatForHint ?? "",
        mine: !!f.myVersion,
        ownMail: !!f.myVersion?.mail,
        teamUpdated: !f.mayEditTeam && f.teamUpdated,
        lastClaim: raw.claims ? (lastClaim.get(f.id) ?? null) : "unchecked",
        namePattern: f.effective.claimNamePattern ?? DEFAULT_CLAIM_NAME,
      };
    }),
    trips: {
      rows: raw.purposes
        .filter((p) => p.claimantId === raw.claimantId && p.active)
        .sort(byName((p) => p.name))
        .map((p) => ({ id: p.id, name: p.name, fundId: p.fundId, line: W.claimFrom(fundName.get(p.fundId) ?? "") })),
      funds: prompt.funds.map((f) => ({ id: f.id, chip: f.name })),
    },
  };
}

// ---- what a change does beyond itself ----------------------------------------------------------------------------

type Ev = { readonly type: string } & Record<string, unknown>;
type Choices = { readonly funds: readonly Pick<FundRow, "id" | "name" | "team" | "archived" | "hidden">[]; readonly trips: readonly { readonly id: string; readonly name: string; readonly fundId: string }[] };

/** The engine's own preselection over the funds offered and the trips in them (purposes.ts choicesOf). */
const chosen = (c: Choices) => {
  const offered = c.funds.filter((f) => !f.hidden && !f.archived).map((f) => f.id);
  return preselect(offered, c.trips.filter((t) => offered.includes(t.fundId)));
};
/** The choices after the events, as the engine writes them. */
function after(c: Choices, events: readonly Ev[]): Choices {
  let { funds, trips } = c;
  for (const e of events) {
    const fundId = e.fundId as string;
    if (e.type === "FundArchived" || e.type === "FundUnarchived") funds = funds.map((f) => (f.id === fundId ? { ...f, archived: e.type === "FundArchived" } : f));
    if (e.type === "FundHidden") funds = funds.map((f) => (f.id === fundId ? { ...f, hidden: e.hidden as boolean } : f));
    if (e.type === "FundShared") funds = funds.map((f) => (f.id === fundId ? { ...f, team: true } : f));
    if (e.type === "FundsOrdered") {
      const ids = e.fundIds as string[];
      funds = [...funds].sort((a, b) => (ids.includes(a.id) ? ids.indexOf(a.id) : ids.length) - (ids.includes(b.id) ? ids.indexOf(b.id) : ids.length));
    }
    if (e.type === "PurposeEnded") trips = trips.filter((t) => t.id !== e.purposeId);
  }
  return { funds, trips };
}

/** The methods after the events: a new one joins, a rename takes its new label, a stopped one goes. */
const methodsAfter = (rows: SettingsView["methods"]["rows"], events: readonly Ev[]) =>
  events.reduce(
    (ms, e) =>
      e.type === "PaymentMethodCreated" ? [...ms, { id: e.paymentMethodId as string, label: e.label as string }]
      : e.type === "PaymentMethodArchived" ? ms.filter((m) => m.id !== e.paymentMethodId)
      : e.type === "PaymentMethodEdited" ? ms.map((m) => (m.id === e.paymentMethodId ? { ...m, label: (e.changes as { label?: { to: string } }).label?.to ?? m.label } : m))
      : ms,
    rows,
  );

/**
 * "This also happens" (tense "now") and the same changes in the past for the result, one line per change, in order. Only
 * what changes is said: the preselection line comes from `preselect` before and after.
 */
export function alsoLines(v: SettingsView, events: readonly Ev[], tense: "now" | "past"): Line[] {
  const past = tense === "past";
  const fund = (id: unknown) => v.funds.find((f) => f.id === id);
  const tripsIn = (id: unknown) => (v.trips.rows.filter((t) => t.fundId === id).map((t) => [W.FUND.trip(t.name, past)]) as Line[]);
  const lines: Line[] = events.flatMap((e): Line[] => {
    const f = fund(e.fundId);
    switch (e.type) {
      case "AdvanceTurnedOn":
        return past ? [] : [[W.FUND.advanceOn(f!.name)]];
      case "AdvanceTurnedOff":
        return past ? [] : [[W.FUND.advanceOff(f!.name)]];
      case "AdvanceTotalChanged":
        return past ? [] : [W.FUND.advanceChanged(f!.name, e.to as Money, e.from as Money)];
      case "FundShared":
        return past ? [] : [[W.FUND.shared(f!.name)]];
      case "FundArchived":
        return past ? tripsIn(f!.id) : [[W.FUND.noOne(f!.name, f!.team)], [W.FUND.pastKeep], ...tripsIn(f!.id)];
      case "FundHidden":
        return !e.hidden ? [] : past ? tripsIn(f!.id) : [[W.FUND.leaves(f!.name, f!.team)], ...tripsIn(f!.id)];
      case "PurposeEnded": {
        const t = v.trips.rows.find((x) => x.id === e.purposeId);
        return past || !t ? [] : [[W.TRIP.stopGoing(t.name)], [W.TRIP.keep]];
      }
      case "PaymentMethodArchived": {
        const m = v.methods.rows.find((x) => x.id === e.paymentMethodId)!;
        return past ? [] : [[W.METHOD.keep(m.label)], [W.METHOD.cantChoose]];
      }
      default:
        return [];
    }
  });
  // the method new payments start with, by the engine's own rule before and after; said only when there is one and then
  // none, or none and then one (another "Cash" taking over looks the same)
  const was = startingMethod(v.methods.rows);
  const will = startingMethod(methodsAfter(v.methods.rows, events));
  if (was && !will) lines.push([W.METHOD.cash(was.label, past)]);
  if (!was && will) lines.push([W.METHOD.starts(will.label, past)]);
  const choices: Choices = { funds: v.funds, trips: v.trips.rows };
  const before = chosen(choices);
  const now = chosen(after(choices, events));
  if (before.fundId !== now.fundId || before.purposeId !== now.purposeId) {
    const to = now.purposeId ? v.trips.rows.find((t) => t.id === now.purposeId)?.name : fund(now.fundId)?.name;
    if (to) lines.push([W.FUND.goesTo(to, past)]);
  } else {
    const moved = events.find((e) => e.type === "FundsOrdered");
    const f = moved && fund((moved.fundIds as string[])[0]);
    if (f && !f.hidden && !f.archived) lines.push([W.FUND.showsFirst(past)]);
  }
  return lines;
}

/**
 * The result, said once it is done (spec rule 7): the first sentence, then the changes beyond it in the past tense, then
 * what is left to say and the next step, or "Nothing for you to do.".
 */
export function resultLines(v: SettingsView, commands: readonly AnyCommand[], events: readonly Ev[], past: readonly Line[]): Line[] {
  const fund = (id: unknown) => v.funds.find((f) => f.id === id)?.name ?? "";
  const heads: Line[] = [];
  const tails: string[] = [];
  let next: string = W.NOTHING;
  for (const e of events) {
    switch (e.type) {
      case "PaymentMethodCreated": {
        // the first Cash starts new payments by itself: said as done, so nothing is left to choose
        const [head, choose] = W.METHOD.added(e.label as string);
        return past.length ? [head!, ...past, [W.NOTHING]] : [head!, choose!];
      }
      case "PaymentMethodEdited": {
        const label = (e.changes as { label?: { from: string; to: string } }).label;
        if (label) heads.push([W.METHOD.renamed(label.from, label.to)]);
        break;
      }
      case "PaymentMethodArchived":
        heads.push([W.METHOD.stopped(v.methods.rows.find((m) => m.id === e.paymentMethodId)?.label ?? "")]);
        tails.push(W.PAST_KEEP_IT);
        break;
      case "FundCreated":
        return [[W.FUND.added((e.fields as { name: string }).name)], [W.FUND.addedNext]];
      case "FundEdited":
      case "PersonalVersionSet":
      case "PersonalVersionReset": {
        const name = (e.changes as { name?: { to: string } } | undefined)?.name?.to ?? fund(e.fundId);
        if (!heads.some((h) => h[0] === W.FUND.saved(name))) heads.push([W.FUND.saved(name)]);
        break;
      }
      case "AdvanceTurnedOn":
        heads.push(W.FUND.turnedOn(fund(e.fundId), e.total as Money));
        next = W.FUND.seeHome;
        break;
      case "AdvanceTotalChanged":
        heads.push(W.FUND.changed(fund(e.fundId), e.to as Money));
        next = W.FUND.seeHome;
        break;
      case "AdvanceTurnedOff":
        heads.push([W.FUND.turnedOff(fund(e.fundId))]);
        break;
      case "FundShared":
        heads.push([W.FUND.everyoneNow(fund(e.fundId))]);
        break;
      case "FundArchived":
        heads.push([W.FUND.stopped(fund(e.fundId))]);
        tails.push(W.PAST_KEEP_IT);
        break;
      case "FundUnarchived":
        heads.push([W.FUND.inUse(fund(e.fundId))]);
        break;
      case "FundHidden":
        heads.push([e.hidden ? W.FUND.hid(fund(e.fundId)) : W.FUND.back(fund(e.fundId))]);
        break;
      case "FundsOrdered":
        heads.push([W.FUND.first(fund((e.fundIds as string[])[0]))]);
        break;
      case "PurposeCreated": {
        const alone = v.trips.rows.length === 0;
        return [[W.TRIP.added(e.name as string)], [alone ? W.TRIP.onlyOne : W.TRIP.chooseIt]];
      }
      case "PurposeEnded":
        heads.push([W.TRIP.ended(v.trips.rows.find((t) => t.id === e.purposeId)?.name ?? "")]);
        tails.push(W.TRIP.keep);
        break;
    }
  }
  // nothing changed (a save of what was there): said as saved, for the fund the step names
  if (!heads.length) {
    const named = commands.find((c): c is Extract<AnyCommand, { fundId: string }> => "fundId" in c);
    heads.push(named ? [W.FUND.saved(fund(named.fundId))] : [W.NOTHING]);
    if (!named) return heads;
  }
  // the first sentence bold on its own, any others with it; then the past lines; then the rest and the next step
  const [first, ...more] = heads;
  return [first!, ...more, ...past, [[...tails, next].join(" ")]];
}
