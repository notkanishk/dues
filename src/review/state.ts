// Pure derivations over the seam's Bills, shared by the screen, the fixture and later the store adapter.
// Ported rule for rule from the comp (bench.html 692-723, 757-758, 787-800); only `S.sim` became data on the Bill.
// Codes only: the screen puts them in words (app/bills/review/text.ts).
import { formatRupees, type Money, parseRupees, sum } from "@/src/money/money";
import { gstinValid } from "@/src/reading/validators";
import { FIELD_KEYS, type FieldKey, type Place, type ReviewBill, type ReviewField } from "./bill-review";

/** "Page and reader disagree": the screen's open choice for one field of one Bill. Nothing is recorded until it is chosen. */
export type Pending = { readonly ref: string; readonly key: FieldKey; readonly value: Money | string; readonly text: string; readonly at: Place; readonly readerText: string };
export type Ctx = { readonly bills: readonly ReviewBill[]; readonly pending?: Pending | null };
export type Disp = ReviewField["state"] | "conflict" | "confirmed";

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const ymd = (iso: string) => iso.split("-").map(Number);
export const dayDiff = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 864e5);
const p2 = (n: number | string) => String(n).padStart(2, "0");

/** The marks an amount may carry around its figures: "Rs.", "INR", "₹", a closing "/-" (comp 471). */
export const stripCurrency = (t: string) => t.replace(/rs\.?|inr|₹|\/-\s*$/gi, "");
/** A typed or printed amount: its marks stripped, then the app's one parser. */
export const parseAmount = (t: string) => parseRupees(stripCurrency(t).trim());
/** "18,643.42": an amount's figures without the mark, as the editor and the printed pages write them.
 *  A declaration, so the fixture can draw its pages with it while this module is still loading (they import each other). */
export function figures(m: Money) {
  return formatRupees(m).replace("₹", "");
}
export const isMoney = (v: unknown): v is Money => typeof v === "object" && v !== null && "paise" in v;
export const paise = (v: Money | string | null) => (isMoney(v) ? v.paise : null);

/** The ways a date is printed, for finding a typed date on the page (comp 478). */
export function dateForms(iso: string): string[] {
  const [y, m, d] = ymd(iso);
  return [`${p2(d)}-${MONTHS[m - 1]}-${y}`, `${p2(d)}/${p2(m)}/${y}`, `${d} ${MONTHS_LONG[m - 1]} ${y}`, `${d} ${MONTHS[m - 1]} ${y}`, `${p2(d)}/${p2(m)}/${String(y).slice(2)}`].map((s) => s.toLowerCase());
}
/** A printed date ("14-Nov-2026", "06/11/2026", "21.11.2026") as ISO; null if it is not a date (comp 479-482). */
export function parseDateText(raw: string): string | null {
  const t = raw.trim();
  let m = /^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ,]*(\d{4})$/.exec(t);
  if (m) {
    const i = MONTHS_LONG.findIndex((x) => x.toLowerCase().startsWith(m![2].slice(0, 3).toLowerCase()));
    if (i >= 0) return validIso(`${m[3]}-${p2(i + 1)}-${p2(m[1])}`);
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t);
  if (m) return validIso(`${m[3].length === 2 ? `20${m[3]}` : m[3]}-${p2(m[2])}-${p2(m[1])}`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return validIso(t);
  return null;
}
export const validIso = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
};
/** A GSTIN as the page prints it, normalised, if it is one (the reader's own check, src/reading/validators.ts). */
export function asGstin(text: string): string | null {
  const t = text.replace(/\s/g, "").toUpperCase();
  return gstinValid(t) ? t : null;
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** The Bill's pages carry a text layer (the page's words), so a value can be pointed at by its words. */
export const hasText = (b: ReviewBill) => !!b.pages?.some((p) => p.words !== null);

/** The Bills paid by one Payment: this one and the other invoices in its file. */
export const sameExpense = (b: ReviewBill, bills: readonly ReviewBill[]) => bills.filter((m) => m.expenseRef === b.expenseRef);

/** How a Bill's total stands to its Payment: the invoices of one file together. `by` is the gap, `less` its side. */
export type PayRel = { k: "none" | "part" | "eq" } | { k: "diff"; by: Money; less: boolean };
export function payRel(b: ReviewBill, bills: readonly ReviewBill[]): PayRel {
  const p = b.payment.amount.paise;
  if (paise(b.fields.total.value) === null) return { k: "none" };
  const t = b.invoiceOf ? sum(sameExpense(b, bills).flatMap((m) => (isMoney(m.fields.total.value) ? [m.fields.total.value] : []))).paise : paise(b.fields.total.value)!;
  if (t === p) return { k: b.invoiceOf ? "part" : "eq" };
  return { k: "diff", by: { paise: Math.abs(p - t), currency: "INR" }, less: t < p };
}

export function conflict(b: ReviewBill, k: FieldKey, bills: readonly ReviewBill[]): boolean {
  const f = b.fields[k];
  if (f.value === null) return false;
  if (k === "total") return payRel(b, bills).k === "diff";
  if (k === "date") return dayDiff(f.value as string, b.payment.date) > 10;
  return false;
}
/** On a reopened Bill, fields the bill confirm ticked look unconfirmed until it is confirmed again (R5-3). */
export const shownConf = (b: ReviewBill, f: ReviewField) => f.confirmed && !(b.reopened && f.byBill);
export const disp = (b: ReviewBill, k: FieldKey, bills: readonly ReviewBill[]): Disp =>
  shownConf(b, b.fields[k]) ? "confirmed" : conflict(b, k, bills) ? "conflict" : b.fields[k].state;

export const pendingOf = (b: ReviewBill, k: FieldKey, ctx: Ctx) => (ctx.pending && ctx.pending.ref === b.ref && ctx.pending.key === k ? ctx.pending : null);

/** An open choice is a stop even on a confirmed field, so no one-key confirm passes it (R6-1). */
export function isStop(b: ReviewBill, k: FieldKey, ctx: Ctx): boolean {
  const f = b.fields[k];
  if (pendingOf(b, k, ctx)) return true;
  if (f.confirmed) return false;
  const d = disp(b, k, ctx.bills);
  return d === "check" || d === "unlocated" || d === "conflict" || (d === "missing" && f.required);
}
export const stops = (b: ReviewBill, ctx: Ctx): FieldKey[] => (b.reading === "reading" ? [] : FIELD_KEYS.filter((k) => isStop(b, k, ctx)));

export function worst(b: ReviewBill, bills: readonly ReviewBill[]): Disp {
  if (b.confirmed) return "confirmed";
  const order: Disp[] = ["conflict", "check", "unlocated", "missing", "located"];
  const ds = FIELD_KEYS.filter((k) => !b.fields[k].confirmed && (b.fields[k].state !== "missing" || b.fields[k].required)).map((k) => disp(b, k, bills));
  return order.find((x) => ds.includes(x)) ?? "located";
}
/** Why a Bill cannot be confirmed now, in its refusal's words; "" when it can. */
export function blockedReason(b: ReviewBill): "" | "unseen" | "reading" {
  if (b.pages === null || b.pages.some((p) => p.src === null)) return "unseen";
  if (b.reading === "reading") return "reading";
  return "";
}
export type Focus = FieldKey | "confirm";
export const defaultStart = (b: ReviewBill, ctx: Ctx): Focus => (b.confirmed ? "confirm" : (stops(b, ctx)[0] ?? "confirm"));
/** The same value, as the comp compares a pointed value with the one read (835). */
export const sameValue = (a: Money | string | null, b: Money | string) =>
  a !== null && (isMoney(a) || isMoney(b) ? paise(a) === paise(b) : String(a).toLowerCase() === String(b).toLowerCase());

/** The Bill limit (GLOSSARY): Finance usually turns down a single Bill over it. A warning, never a stop.
 *  ponytail: one limit for the one Fund. A per-Fund limit (a possible later change, not decided) would touch:
 *  `BILL_LIMIT` and `overLimit` here (the Bill's Fund picks the limit); `BILL_LIMIT_TEXT` and `overWords` in
 *  app/bills/review/text.ts (one figure today, then the Bill's own); the rail's "Over …" tag (rail.tsx), the crossing
 *  line in controller.ts `send`, and the end's one "are over …" line in review.tsx `endWords` (one limit named for all). */
export const BILL_LIMIT: Money = { paise: 1_000_000, currency: "INR" };
/** The Total the hero shows is over the limit: strictly greater, and only once there is a figure to judge. */
export const overLimit = (b: ReviewBill) => !(b.reading === "reading" && !b.fields.total.confirmed) && (paise(b.fields.total.value) ?? 0) > BILL_LIMIT.paise;
