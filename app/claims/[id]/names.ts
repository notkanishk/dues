// File names on the claim page (SPEC file names 29 Dec §3, §4, §7): the sheet's live lines, the action's check and its
// result all read the build's one rule (claimFileNames). Pure, and free of server code, so the sheet runs it as you type.
import type { Line } from "@/app/_home/words";
import { type ClaimLine, claimFileNames, type FileNameClash } from "@/src/claims/claims";
import * as W from "./words";

/** What the page reads to name a draft's files: its name (or the one Make the files gives it), the Fund's pattern, its lines. */
export type Names = { readonly claimName: string; readonly pattern: string | null; readonly lines: readonly ClaimLine[] };
/** A bill's name as it would be stored: as typed, or null for the usual name. */
export type Values = ReadonlyMap<string, string | null>;

const linesWith = (names: Names, values: Values) => names.lines.map((l) => (values.has(l.billId) ? { ...l, fileName: values.get(l.billId)! } : l));
/** The build's names for these values (none given: as stored). */
export const filesOf = (names: Names, values: Values = new Map()) => claimFileNames(names.claimName, linesWith(names, values), names.pattern);
const nameAt = (files: ReturnType<typeof filesOf>, names: Names, billId: string) => {
  if (!files.ok) return null;
  const file = files.names[names.lines.findIndex((l) => l.billId === billId)];
  return file && "name" in file ? file.name : null;
};

/**
 * A line's usual name: the build's with only its own name null (number included), the others as given; while those clash
 * among themselves, as if each clashing one had its usual name too (resetting is the way out of a clash).
 */
export const usualName = (names: Names, values: Values, billId: string) => {
  const own = new Map([...values, [billId, null]]);
  const files = filesOf(names, own);
  return nameAt(files.ok ? files : filesOf(names, new Map([...own, ...files.lines.map((b) => [b, null] as const)])), names, billId) ?? "";
};

/**
 * The one rule for "edited" (SPEC §4): each field typed in (texts, by bill) as it is stored. Empty, or equal to its usual
 * name once trimmed and composed: null. Otherwise as typed. A field not typed in keeps what is stored.
 */
export function valuesOf(names: Names, texts: ReadonlyMap<string, string>): Values {
  const typed = (t: string) => (t.trim() ? t : null);
  const raw = new Map(names.lines.map((l) => [l.billId, texts.has(l.billId) ? typed(texts.get(l.billId)!) : l.fileName] as const));
  const values = new Map<string, string | null>(raw);
  for (const [billId, text] of texts) if (text.trim() && text.trim().normalize("NFC") === usualName(names, raw, billId)) values.set(billId, null);
  return values;
}

export type Change = { readonly billId: string; readonly name: string | null };
/** What saving these values changes: each bill named otherwise than stored, in the lines' order. */
export const changesOf = (names: Names, values: Values): Change[] =>
  names.lines.flatMap((l) => (values.has(l.billId) && values.get(l.billId) !== l.fileName ? [{ billId: l.billId, name: values.get(l.billId)! }] : []));

export type Outcome =
  | {
      readonly ok: true;
      /** Each changed bill: the name its file gets, and what was typed when making it safe changed it (null: as typed, or the usual name). */
      readonly mine: readonly { readonly billId: string; readonly usual: boolean; readonly name: string; readonly typed: string | null }[];
      /** Every other file whose name moves because of them (a number). */
      readonly others: readonly { readonly billId: string; readonly name: string }[];
    }
  | FileNameClash;
/** What the changes do to the files, from the build's names before and after (preview and result alike). */
export function outcomeOf(names: Names, changes: readonly Change[]): Outcome {
  const after = filesOf(names, new Map(changes.map((c) => [c.billId, c.name])));
  if (!after.ok) return after;
  const before = filesOf(names);
  const changed = new Set(changes.map((c) => c.billId));
  return {
    ok: true,
    mine: changes.map((c) => ({ billId: c.billId, usual: c.name === null, name: nameAt(after, names, c.billId) ?? "", typed: after.renamed.find((r) => r.billId === c.billId)?.typed ?? null })),
    // ponytail: names stored that clash already give no before; then no other file is said to move
    others: names.lines.flatMap((l) => {
      const now = nameAt(after, names, l.billId);
      return !changed.has(l.billId) && now !== null && before.ok && nameAt(before, names, l.billId) !== now ? [{ billId: l.billId, name: now }] : [];
    }),
  };
}

type Ref = (billId: string) => string;
/** "This also happens" in the sheet, before Save: each other file that gets a number, and the files in hand going out of date. */
export const alsoLines = (outcome: Outcome, ref: Ref, inHand: boolean): Line[] => [
  ...(outcome.ok ? outcome.others.map((o) => W.NAMES.numbered(ref(o.billId), o.name)) : []),
  ...(inHand ? [[W.NAMES.inHand]] : []),
];
/** The result, said once saved: each name, then each other file numbered (the page adds what comes next). */
export const savedLines = (outcome: Extract<Outcome, { ok: true }>, ref: Ref): Line[] => [
  ...outcome.mine.map((m) => (m.usual ? W.NAMES.usualAgain(ref(m.billId), m.name) : m.typed !== null ? W.NAMES.namedSafe(ref(m.billId), m.name, m.typed) : W.NAMES.named(ref(m.billId), m.name))),
  ...outcome.others.map((o) => W.NAMES.named(ref(o.billId), o.name)),
];
/** A clash's groups by bill number, every line named, for its words (W.clashSaid, W.REFUSED.clash). */
export const clashGroups = (clash: Pick<FileNameClash, "groups">, ref: Ref): W.Clashes => (clash.groups ?? []).map((g) => ({ name: g.name, refs: g.lines.map(ref) }));
/** A clash in this sheet's words. */
export const clashWords = (clash: FileNameClash, ref: Ref) => W.clashSaid(clashGroups(clash, ref));
