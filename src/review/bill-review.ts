// Bill review's seam (build spec "The seam: BillReview"). The screen talks only to this; the tests and the fixture
// answer it in memory (src/review/fixture.ts), the live route with the real bills through Books (app/bills/review/store.ts).
import type { Actor } from "@/src/books/core";
import type { Money } from "@/src/money/money";

export type FieldKey = "total" | "date" | "billNo" | "vendor" | "gstin";
export const FIELD_KEYS: readonly FieldKey[] = ["total", "date", "billNo", "vendor", "gstin"];
/** Percent of the page, origin top left: [x, y, w, h]. */
export type Rect = readonly [number, number, number, number];
/** A rectangle on one page of the Bill. `page` counts from 1, in the file's own numbering. */
export type Place = { readonly page: number; readonly rect: Rect };
/** `id` is unique within the Bill, not only the page. */
export type Word = { readonly id: string; readonly text: string; readonly rect: Rect };

export type Page = {
  readonly number: number; // from 1, in the file's own numbering
  readonly src: string | null; // this page as an image; null: its preview failed
  readonly width: number;
  readonly height: number; // intrinsic pixels
  readonly words: readonly Word[] | null; // null: no text layer
};

export type Candidate = {
  readonly value: Money | string;
  readonly text: string;
  readonly sub: string;
  readonly printedLabel: string;
  readonly box: Place;
  readonly labelWord: string | null;
};

export type ReviewField = {
  readonly required: boolean;
  readonly state: "located" | "check" | "unlocated" | "missing";
  readonly value: Money | string | null; // total: Money · date: "YYYY-MM-DD" · the rest: text
  readonly box: Place | null;
  readonly labelWord: string | null; // Word.id of its printed label
  readonly printedBox: Place | null; // the printed value, kept when a typed value is not on the page
  readonly hint: string | null;
  readonly candidates: readonly Candidate[] | null;
  readonly confirmed: boolean;
  readonly byBill: boolean; // ticked by the bill confirm, not one by one
  readonly marked: boolean; // region marked by the Claimant
  readonly placed: boolean; // value taken from the page by pointing
  readonly differs: boolean; // typed value is not on the page
  readonly absent: boolean; // "Not on the bill"
};

export type ReviewBill = {
  readonly ref: string;
  readonly expenseRef: string;
  readonly version: number;
  readonly invoiceOf: { readonly index: number; readonly count: number; readonly pages: readonly [first: number, last: number] } | null;
  readonly payment: { readonly amount: Money; readonly date: string; readonly method: string };
  readonly reading: "ready" | "reading" | "failed";
  readonly pages: readonly Page[] | null; // this Bill's pages, in order · null: no preview at all
  readonly sourceUrl: string | null; // "Open in Paperless"
  readonly fields: Readonly<Record<FieldKey, ReviewField>>;
  readonly confirmed: boolean;
  readonly reopened: boolean;
  /** S4: why the Claimant paid more than the bill, as saved; null: none. Kept when the gap goes, and used again if it comes back. */
  readonly reason: string | null;
  /** Books' "differs from the document" for the whole Bill; each field's `differs` says where, when Dues can tell. Absent: no. */
  readonly differs?: boolean;
  /**
   * A newer file of the bill's document in Paperless, waiting for the Claimant's choice (owner P13): what Books says of it,
   * the choices' words (use: null when Dues won't use it, so only keeping the first file clears it), and its pages.
   * Absent or null: none.
   */
  readonly newer?: { readonly title: string; readonly text: string; readonly use: string | null; readonly keep: string; readonly pages: readonly Page[] | null } | null;
};

/** Steps after which a Bill's earlier undo steps are gone: Books has no way back past them (fix round 2, item 3). */
export const ENDS_UNDO: ReadonlySet<ReviewCommand["type"]> = new Set(["keep-value", "use-newer", "keep-first"]);

export type ReviewBatch = { readonly visit: string; readonly bills: readonly ReviewBill[] };

/** Every command on a Bill names the visit it belongs to, so `undo-last` reaches only that visit's steps. */
type On = { readonly ref: string; readonly version: number; readonly visit: string };
export type ReviewCommand =
  | (On & { readonly type: "set"; readonly field: FieldKey; readonly value: Money | string; readonly from: "typed" })
  | (On & { readonly type: "set"; readonly field: FieldKey; readonly value: Money | string; readonly from: "page"; readonly at: Place })
  | (On & { readonly type: "pick"; readonly field: FieldKey; readonly choice: number }) // candidate, from 1
  | (On & { readonly type: "mark"; readonly field: FieldKey; readonly at: Place }) // region only; the value stays
  | (On & { readonly type: "absent"; readonly field: FieldKey })
  | (On & { readonly type: "confirm-field"; readonly field: FieldKey })
  | (On & { readonly type: "confirm-bill" })
  | (On & { readonly type: "undo-confirm" })
  | (On & { readonly type: "reason"; readonly reason: string }) // S4: why the Claimant paid more, trimmed, not blank
  | (On & { readonly type: "keep-value" }) // the values that differ from the document are the ones kept: the mark goes
  | (On & { readonly type: "use-newer" }) // a newer file: use it (Dues reads it), or keep the first
  | (On & { readonly type: "keep-first" })
  | { readonly type: "undo-last"; readonly visit: string; readonly steps: number }; // the newest `steps` entries of this visit

export type UndoEntry = {
  readonly kind: "field-confirm" | "bill-confirm" | "reopen" | "edit" | "absent" | "mark" | "from-page" | "reason";
  readonly field: FieldKey | null;
  readonly ref: string;
};

/** A Bill as recorded at one moment: what the undo history compares. */
export type BillSnap = {
  readonly ref: string;
  readonly fields: Readonly<Record<FieldKey, ReviewField>>;
  readonly confirmed: boolean;
  readonly reopened: boolean;
  readonly reason: string | null;
};
/** One step of this visit, and each Bill it touched: as it was just before the step, and just after it. */
export type HistoryStep = { readonly entry: UndoEntry; readonly bills: readonly { readonly before: BillSnap; readonly after: BillSnap }[] };

export type Refusal =
  | { readonly why: "stale" }
  | { readonly why: "locked" }
  | { readonly why: "stops"; readonly count: number }
  | { readonly why: "unseen" }
  | { readonly why: "reading" }
  | { readonly why: "reason" } // S4: a confirm of a Bill paid more than its total, with no reason saved
  | { readonly why: "invalid"; readonly field: FieldKey; readonly what: "value" | "action" } // a value it cannot take, or a step it cannot take
  | { readonly why: "malformed" } // the command itself did not parse
  | { readonly why: "nothing-to-undo" }
  | { readonly why: "newer-file"; readonly because: "locked" | "same_file" | "chosen" } // Books won't use the newer file: a sent claim, a file another bill holds, or a choice already made
  | { readonly why: "gone" };

/** One sentence, as Home words it: text, amounts ({ a }) and Dues numbers ({ m }). */
export type Line = readonly (string | { readonly a: string } | { readonly m: string })[];
export type ActResult =
  /**
   * lines: what else the command changed, in the past tense (round 2: as Home's result lists them). preview: nothing ran;
   * the command also changes these (present tense), and sent again with this fingerprint it runs (Home's path).
   */
  | { readonly ok: true; readonly bills: readonly ReviewBill[]; readonly step?: HistoryStep; readonly undone?: readonly UndoEntry[]; readonly lines?: readonly Line[]; readonly preview?: { readonly lines: readonly Line[]; readonly fingerprint: string } }
  | { readonly ok: false; readonly refusal: Refusal; readonly bills: readonly ReviewBill[] };

const KINDS = ["set", "pick", "mark", "absent", "confirm-field", "confirm-bill", "undo-confirm", "undo-last", "reason", "keep-value", "use-newer", "keep-first"] as const;
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
/** Own keys only, so `__proto__`, `constructor` and the like never resolve to anything inherited. */
const own = (o: Obj, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);
const int = (x: unknown, min: number): x is number => Number.isSafeInteger(x) && (x as number) >= min;
/** Text no longer than `max`: a reference or a visit is short, a typed value a line at most. */
const str = (x: unknown, max = 64): x is string => typeof x === "string" && x.length <= max;
export const VALUE_MAX = 200;
/** S4: a reason is a short line (owner, 14 Dec 2026: up to 80 characters). */
export const REASON_MAX = 80;
function asMoney(x: unknown): Money | null {
  return isObj(x) && int(own(x, "paise"), Number.MIN_SAFE_INTEGER) && own(x, "currency") === "INR" ? { paise: own(x, "paise") as number, currency: "INR" } : null;
}
function asPlace(x: unknown): Place | null {
  if (!isObj(x)) return null;
  const page = own(x, "page");
  const r = own(x, "rect");
  // each index read on its own: every() skips the holes of a sparse array
  if (!int(page, 1) || !Array.isArray(r) || r.length !== 4) return null;
  const rect = [r[0], r[1], r[2], r[3]];
  if (!rect.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return { page, rect: rect as [number, number, number, number] };
}
const asField = (x: unknown): FieldKey | null => (FIELD_KEYS.find((k) => k === x) ?? null);

/** A command as it arrives from outside, checked shape and types and rebuilt from its own known keys; null if malformed.
 *  Values are checked for type only (a total is Money, the rest text); whether a value is acceptable is the adapter's rule. */
export function parseCommand(x: unknown): ReviewCommand | null {
  if (!isObj(x)) return null;
  const type = KINDS.find((k) => k === own(x, "type"));
  const visit = own(x, "visit");
  if (!type || !str(visit)) return null;
  if (type === "undo-last") {
    const steps = own(x, "steps");
    return int(steps, 1) ? { type, visit, steps } : null;
  }
  const ref = own(x, "ref");
  const version = own(x, "version");
  if (!str(ref) || !int(version, 0)) return null;
  const on = { ref, version, visit };
  if (type === "confirm-bill" || type === "undo-confirm" || type === "keep-value" || type === "use-newer" || type === "keep-first") return { type, ...on };
  if (type === "reason") {
    const raw = own(x, "reason");
    const reason = typeof raw === "string" ? raw.trim() : "";
    return reason && reason.length <= REASON_MAX ? { type, ...on, reason } : null;
  }
  const field = asField(own(x, "field"));
  if (!field) return null;
  switch (type) {
    case "absent":
    case "confirm-field":
      return { type, ...on, field };
    case "pick": {
      const choice = own(x, "choice");
      return int(choice, 1) ? { type, ...on, field, choice } : null;
    }
    case "mark": {
      const at = asPlace(own(x, "at"));
      return at ? { type, ...on, field, at } : null;
    }
    case "set": {
      const raw = own(x, "value");
      const value = field === "total" ? asMoney(raw) : str(raw, VALUE_MAX) ? raw : null;
      const from = own(x, "from");
      if (value === null) return null;
      if (from === "typed") return { type, ...on, field, value, from };
      const at = asPlace(own(x, "at"));
      return from === "page" && at ? { type, ...on, field, value, from, at } : null;
    }
  }
}
/** The answer to a command that did not parse. */
export const malformed: ActResult = { ok: false, refusal: { why: "malformed" }, bills: [] };

export interface BillReview {
  /** The Claimant's batch. With `visit`, the same visit continues (the re-ask after a failed command keeps its steps). */
  load(actor: Actor, visit?: string): Promise<ReviewBatch>;
  /** fingerprint: the preview's, brought back to run a command whose preview listed other changes. */
  act(actor: Actor, command: ReviewCommand, fingerprint?: string): Promise<ActResult>;
  /** Demo and tests only (the fixture's): what the address asks for (?batch=pages, ?sim=…, ?reset=1), set before `load`. The store has none. */
  address?(actor: Actor, q: { batch?: string; sim?: string; reset?: boolean; bill?: string }): void;
}
