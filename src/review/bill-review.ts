// Bill review's seam (build spec "The seam: BillReview"). The screen talks only to this; slice A answers it with an
// in-memory fixture, slice B with the readings store and the audit log, behind the same interface.
import type { Actor } from "@/src/books/core";
import type { Money } from "@/src/money/money";
import { fixtureReview } from "./fixture";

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
  readonly sourceUrl: string | null; // "Open in paperless"
  readonly fields: Readonly<Record<FieldKey, ReviewField>>;
  readonly confirmed: boolean;
  readonly reopened: boolean;
};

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
  | { readonly type: "undo-last"; readonly visit: string; readonly steps: number }; // the newest `steps` entries of this visit

export type UndoEntry = {
  readonly kind: "field-confirm" | "bill-confirm" | "reopen" | "edit" | "absent" | "mark" | "from-page";
  readonly field: FieldKey | null;
  readonly ref: string;
};

/** A Bill as recorded at one moment: what the Ledger compares. */
export type BillSnap = {
  readonly ref: string;
  readonly fields: Readonly<Record<FieldKey, ReviewField>>;
  readonly confirmed: boolean;
  readonly reopened: boolean;
};
/** One step of this visit, and each Bill it touched: as it was just before the step, and just after it. */
export type HistoryStep = { readonly entry: UndoEntry; readonly bills: readonly { readonly before: BillSnap; readonly after: BillSnap }[] };

export type Refusal =
  | { readonly why: "stale" }
  | { readonly why: "locked" }
  | { readonly why: "stops"; readonly count: number }
  | { readonly why: "unseen" }
  | { readonly why: "reading" }
  | { readonly why: "invalid"; readonly field: FieldKey }
  | { readonly why: "nothing-to-undo" }
  | { readonly why: "gone" };

export type ActResult =
  | { readonly ok: true; readonly bills: readonly ReviewBill[]; readonly step?: HistoryStep; readonly undone?: readonly UndoEntry[] }
  | { readonly ok: false; readonly refusal: Refusal; readonly bills: readonly ReviewBill[] };

export interface BillReview {
  /** The Claimant's batch. With `visit`, the same visit continues (the re-ask after a failed command keeps its steps). */
  load(actor: Actor, visit?: string): Promise<ReviewBatch>;
  act(actor: Actor, command: ReviewCommand): Promise<ActResult>;
}

/** Slice A: the fixture. Slice B returns the store adapter here. */
export const billReview = (): BillReview => fixtureReview;
