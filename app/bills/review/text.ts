// The screen's words for the seam's codes: what src/review/state.ts derives, said as the comp says it.
import { formatRupees, type Money } from "@/src/money/money";
import type { FieldKey, ReviewBill } from "@/src/review/bill-review";
import { BILL_LIMIT, billMore, blockedReason, type Ctx, dayDiff, disp, type Focus, isStop, MONTHS, overLimit, paidMore, payRel, pendingOf, reasonOnly, shownConf, stops, worst, ymd } from "@/src/review/state";
import * as W from "./words";

/** "14 Nov 2026" */
export const fmtD = (iso: string) => {
  const [y, m, d] = ymd(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};
/** "14 Nov" */
export const dayMonth = (iso: string) => {
  const [, m, d] = ymd(iso);
  return `${d} ${MONTHS[m - 1]}`;
};

/** How the total stands to the Payment, in words: "part of what you paid", "same as you paid 14 Nov, UPI", "₹30.00 less than the ₹1,180.00 you paid". */
export function payText(b: ReviewBill, bills: readonly ReviewBill[]): string {
  const r = payRel(b, bills);
  if (r.k === "part") return W.NOTE.part;
  if (r.k === "eq") return W.equalsPayment(dayMonth(b.payment.date), b.payment.method.split(W.J)[0]);
  if (r.k === "diff") return W.differsBy(formatRupees(b.payment.amount), W.gap(formatRupees(r.by), r.less));
  return "";
}

export function valueText(b: ReviewBill, k: FieldKey): string | null {
  const f = b.fields[k];
  if (f.value === null) return shownConf(b, f) && f.absent ? W.NOT_ON_BILL : null;
  return k === "total" ? formatRupees(f.value as Money) : k === "date" ? fmtD(f.value as string) : (f.value as string);
}

export function stateText(b: ReviewBill, k: FieldKey, bills: readonly ReviewBill[]): string {
  const f = b.fields[k];
  const ds = disp(b, k, bills);
  // Dues has no position for an unlocated value: no location words at all (round 2, item 8), unless the Claimant marked one.
  if (ds === "unlocated") return f.marked ? W.MARKED : f.differs ? W.DIFFERS : "";
  if (ds === "confirmed") {
    const p: string[] = [W.STATE.confirmed];
    if (f.marked) p.push(W.NOTE.marked);
    else if (f.placed) p.push(W.NOTE.placed);
    if (f.differs) p.push(W.NOTE.differs);
    if (f.absent) p.push(W.NOTE.absent);
    if (k === "total" && payRel(b, bills).k === "eq") p.push(W.NOTE.equals);
    if (k === "date" && f.value !== null && dayDiff(f.value as string, b.payment.date) > 10) p.push(W.daysFrom(Math.round(dayDiff(f.value as string, b.payment.date))));
    return p.join(W.J);
  }
  if (ds === "conflict") return [W.STATE.conflict, f.marked ? W.NOTE.marked : f.state === "unlocated" ? "" : f.state === "missing" ? W.NOTE.nothingRead : W.NOTE.onPage].filter(Boolean).join(W.J);
  return W.STATE[ds];
}

export function evText(b: ReviewBill, bills: readonly ReviewBill[], phone = false): string {
  const f = b.fields.total;
  const ds = disp(b, "total", bills);
  const r = payRel(b, bills);
  if (b.reading === "failed" && !f.confirmed) return phone ? W.FAILED_PHONE : W.FAILED;
  if (b.reading === "reading" && !f.confirmed) return W.READING;
  if (ds === "confirmed") return stateText(b, "total", bills);
  if (ds === "conflict") return [payText(b, bills), f.marked ? W.NOTE.marked : f.state === "unlocated" ? "" : W.NOTE.onPage].filter(Boolean).join(W.J);
  if (ds === "missing") return W.NOTHING_READ;
  const line = [ds === "unlocated" ? (f.marked ? W.MARKED : f.differs ? W.DIFFERS : "") : W.STATE[ds], r.k === "eq" || r.k === "part" ? payText(b, bills) : gapWords(b, bills)].filter(Boolean).join(W.J);
  return line.charAt(0).toUpperCase() + line.slice(1); // with no location words, the Payment words lead
}

/** S4: how the total of a Bill that is its Payment's only Bill stands to it, when they differ; "" otherwise.
 *  ev: after the evidence's state word · confirmed: a confirmed total's second line · spoken: in the total's group name. */
export function gapWords(b: ReviewBill, bills: readonly ReviewBill[], form: "ev" | "confirmed" | "spoken" = "ev"): string {
  const r = payRel(b, bills);
  if (r.k !== "diff" || !(paidMore(b, bills) || billMore(b, bills))) return "";
  const [paid, bill] = { ev: [W.PAID.more, W.PAID.billMore], confirmed: [W.PAID.confirmedMore, W.PAID.confirmedBillMore], spoken: [W.PAID.spokenMore, W.PAID.spokenBillMore] }[form];
  return (r.less ? paid : bill)(formatRupees(r.by));
}
/** A confirmed total that differs from its Payment, said under "Confirmed": the tally's words for one of several Bills in a file. */
export const confirmedSecond = (b: ReviewBill, bills: readonly ReviewBill[]) =>
  b.invoiceOf ? (payRel(b, bills).k === "diff" ? payText(b, bills) : "") : gapWords(b, bills, "confirmed");

export const billWord = (b: ReviewBill, bills: readonly ReviewBill[]) =>
  b.confirmed ? W.billWord.confirmed : worst(b, bills) === "located" ? W.billWord.review : W.billWord.stops;

export const blockedText = (why: "unseen" | "reading") => (why === "unseen" ? W.UNSEEN : W.READING);

/** The Bill limit as the screen writes it, and its spoken last part when this Bill is over it. */
export const BILL_LIMIT_TEXT = formatRupees(BILL_LIMIT);
export const overWords = (b: ReviewBill) => (overLimit(b) ? W.LIMIT_WORDS.spoken(BILL_LIMIT_TEXT) : undefined);

export const arrival = (b: ReviewBill, ctx: Ctx) => W.arrival(b.ref, stops(b, ctx).length, b.confirmed, b.reading === "reading" && !b.confirmed, overWords(b));
/** The bar's mark for a Bill, by name. */
export const markName = (b: ReviewBill, bills: readonly ReviewBill[]) => W.markLabel(b.ref, billWord(b, bills), overWords(b));

export type Primary = { label: string; disabled?: boolean; hint?: string };
export function primaryInfo(b: ReviewBill, ctx: Ctx, ui: { focus: Focus | null; locating: FieldKey | null; done: boolean }): Primary {
  if (ui.locating) return { label: W.PRIMARY.cancel };
  if (ui.done) return { label: W.PRIMARY.done, disabled: true };
  if (b.confirmed && !stops(b, ctx).length) return { label: b.newer ? W.PRIMARY.choose : W.PRIMARY.next };
  const why = blockedReason(b);
  if (why) return { label: why === "reading" ? W.READING : W.PRIMARY.confirm, disabled: true, hint: blockedText(why) };
  const k = ui.focus;
  // S4: the reason is the stop in hand; Enter puts the caret in its field, so the primary is never disabled for it
  const ask = { label: W.PAID.ask, hint: W.toCheck(stops(b, ctx).length) };
  if (k && k !== "confirm" && isStop(b, k, ctx)) {
    if (k === "total" && reasonOnly(b, ctx)) return ask;
    const f = b.fields[k];
    const pend = pendingOf(b, k, ctx);
    if (f.state === "missing") return { label: W.PRIMARY.type(k) };
    if (f.candidates && !f.confirmed) return { label: W.PRIMARY.take(f.candidates[0].text) };
    if (pend) return { label: W.PRIMARY.usePage(pend.text) };
    return { label: W.PRIMARY.confirmField(k, valueText(b, k) ?? "") };
  }
  const st = stops(b, ctx);
  if (st.length) return st[0] === "total" && reasonOnly(b, ctx) ? ask : { label: W.PRIMARY.check(st[0]), hint: W.toCheck(st.length) };
  if (paidMore(b, ctx.bills)) return { label: W.PRIMARY.claim(b.reopened, formatRupees(b.payment.amount)) };
  return { label: W.PRIMARY.bill(b.reopened, formatRupees(b.fields.total.value as Money), payRel(b, ctx.bills).k === "diff") };
}

/** A value as the screen writes it, for any field. */
export const shown = (k: FieldKey, v: Money | string) => (k === "total" ? formatRupees(v as Money) : k === "date" ? fmtD(v as string) : (v as string));
