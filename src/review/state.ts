// Pure derivations over the seam's Bills, shared by the screen, the fixture and later the store adapter.
// Ported rule for rule from the comp (bench.html 692-723, 757-758, 787-800); only `S.sim` became data on the Bill.
import * as W from "@/app/bills/review/words";
import { formatRupees, type Money, parseRupees } from "@/src/money/money";
import { gstinValid } from "@/src/reading/validators";
import { FIELD_KEYS, type FieldKey, type Place, type ReviewBill, type ReviewField } from "./bill-review";

/** "Page and reader disagree": the screen's open choice for one field of one Bill. Nothing is recorded until it is chosen. */
export type Pending = { readonly ref: string; readonly key: FieldKey; readonly value: Money | string; readonly text: string; readonly at: Place; readonly readerText: string };
export type Ctx = { readonly bills: readonly ReviewBill[]; readonly pending?: Pending | null };
export type Disp = ReviewField["state"] | "conflict" | "confirmed";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ymd = (iso: string) => iso.split("-").map(Number);
export const fmtD = (iso: string) => {
  const [y, m, d] = ymd(iso);
  return `${d} ${MON[m - 1]} ${y}`;
};
export const fmtDs = (iso: string) => {
  const [, m, d] = ymd(iso);
  return `${d} ${MON[m - 1]}`;
};
export const dayDiff = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 864e5);
const p2 = (n: number | string) => String(n).padStart(2, "0");

/** A typed or printed amount: "Rs." and a closing "/-" stripped first (comp 471), then the app's one parser. */
export const parseAmount = (t: string) => parseRupees(t.replace(/rs\.?|inr|\/-\s*$/gi, "").trim());
export const isMoney = (v: unknown): v is Money => typeof v === "object" && v !== null && "paise" in v;
export const inr = formatRupees;
export const paise = (v: Money | string | null) => (isMoney(v) ? v.paise : null);

/** The ways a date is printed, for finding a typed date on the page (comp 478). */
export function dateForms(iso: string): string[] {
  const [y, m, d] = ymd(iso);
  return [`${p2(d)}-${MON[m - 1]}-${y}`, `${p2(d)}/${p2(m)}/${y}`, `${d} ${MONL[m - 1]} ${y}`, `${d} ${MON[m - 1]} ${y}`, `${p2(d)}/${p2(m)}/${String(y).slice(2)}`].map((s) => s.toLowerCase());
}
/** A printed date ("14-Nov-2026", "06/11/2026", "21.11.2026") as ISO; null if it is not a date (comp 479-482). */
export function parseDateText(raw: string): string | null {
  const t = raw.trim();
  let m = /^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ,]*(\d{4})$/.exec(t);
  if (m) {
    const i = MONL.findIndex((x) => x.toLowerCase().startsWith(m![2].slice(0, 3).toLowerCase()));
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

export const mates = (b: ReviewBill, bills: readonly ReviewBill[]) => bills.filter((m) => m.expenseRef === b.expenseRef);

export function payRel(b: ReviewBill, bills: readonly ReviewBill[]): { k: "none" | "part" | "eq" | "diff"; t: string } {
  const p = b.payment.amount.paise;
  const v = paise(b.fields.total.value);
  if (v === null) return { k: "none", t: "" };
  const diff = (a: number) => W.differsBy(inr(b.payment.amount), inr({ paise: Math.abs(p - a), currency: "INR" }), a < p);
  if (b.invoiceOf) {
    const sum = mates(b, bills).reduce((a, m) => a + (paise(m.fields.total.value) ?? 0), 0);
    return sum === p ? { k: "part", t: W.NOTE.part } : { k: "diff", t: diff(sum) };
  }
  return v === p ? { k: "eq", t: W.equalsPayment(fmtDs(b.payment.date), b.payment.method.split(W.J)[0]) } : { k: "diff", t: diff(v) };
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

export function valueText(b: ReviewBill, k: FieldKey): string | null {
  const f = b.fields[k];
  if (f.value === null) return shownConf(b, f) && f.absent ? W.NOT_ON_BILL : null;
  return k === "total" ? inr(f.value as Money) : k === "date" ? fmtD(f.value as string) : (f.value as string);
}

export function stateText(b: ReviewBill, k: FieldKey, bills: readonly ReviewBill[]): string {
  const f = b.fields[k];
  const ds = disp(b, k, bills);
  if (ds === "unlocated" && f.marked) return W.MARKED;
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
  if (ds === "conflict") return `${W.STATE.conflict}${W.J}${f.marked ? W.NOTE.marked : f.state === "unlocated" ? W.NOTE.notFound : f.state === "missing" ? W.NOTE.nothingRead : W.NOTE.onPage}`;
  return W.STATE[ds];
}

export function evText(b: ReviewBill, bills: readonly ReviewBill[], phone = false): string {
  const f = b.fields.total;
  const ds = disp(b, "total", bills);
  const r = payRel(b, bills);
  if (b.reading === "failed" && !f.confirmed) return phone ? W.FAILED_PHONE : W.FAILED;
  if (b.reading === "reading" && !f.confirmed) return W.READING;
  if (ds === "confirmed") return stateText(b, "total", bills);
  if (ds === "conflict") return [r.t, f.marked ? W.NOTE.marked : f.state === "unlocated" ? W.NOTE.notFound : W.NOTE.onPage].join(W.J);
  if (ds === "missing") return W.NOTHING_READ;
  return [W.STATE[ds], r.k === "eq" || r.k === "part" ? r.t : ""].filter(Boolean).join(W.J);
}

export function worst(b: ReviewBill, bills: readonly ReviewBill[]): Disp {
  if (b.confirmed) return "confirmed";
  const order: Disp[] = ["conflict", "check", "unlocated", "missing", "located"];
  const ds = FIELD_KEYS.filter((k) => !b.fields[k].confirmed && (b.fields[k].state !== "missing" || b.fields[k].required)).map((k) => disp(b, k, bills));
  return order.find((x) => ds.includes(x)) ?? "located";
}
export const billWord = (b: ReviewBill, bills: readonly ReviewBill[]) =>
  b.confirmed ? W.billWord.confirmed : worst(b, bills) === "located" ? W.billWord.review : W.billWord.stops;

/** Why a Bill cannot be confirmed now, in its refusal's words; "" when it can. */
export function blockedReason(b: ReviewBill): "" | "unseen" | "reading" {
  if (b.pages === null || b.pages.some((p) => p.src === null)) return "unseen";
  if (b.reading === "reading") return "reading";
  return "";
}
export const blockedText = (why: "unseen" | "reading") => (why === "unseen" ? W.UNSEEN : W.READING);

export type Focus = FieldKey | "confirm";
export const defaultStart = (b: ReviewBill, ctx: Ctx): Focus => (b.confirmed ? "confirm" : (stops(b, ctx)[0] ?? "confirm"));
export const arrival = (b: ReviewBill, ctx: Ctx) => W.arrival(b.ref, stops(b, ctx).length, b.confirmed);

export type Primary = { label: string; disabled?: boolean; hint?: string };
export function primaryInfo(b: ReviewBill, ctx: Ctx, ui: { focus: Focus | null; locating: FieldKey | null; done: boolean }): Primary {
  if (ui.locating) return { label: W.PRIMARY.cancel };
  if (ui.done) return { label: W.PRIMARY.done, disabled: true };
  if (b.confirmed && !stops(b, ctx).length) return { label: W.PRIMARY.next };
  const why = blockedReason(b);
  if (why) return { label: why === "reading" ? W.READING : W.PRIMARY.confirm, disabled: true, hint: blockedText(why) };
  const k = ui.focus;
  if (k && k !== "confirm" && isStop(b, k, ctx)) {
    const f = b.fields[k];
    const pend = pendingOf(b, k, ctx);
    if (f.state === "missing") return { label: W.PRIMARY.type(k) };
    if (f.candidates && !f.confirmed) return { label: W.PRIMARY.take(f.candidates[0].text) };
    if (pend) return { label: W.PRIMARY.usePage(pend.text) };
    return { label: W.PRIMARY.confirmField(k, valueText(b, k) ?? "") };
  }
  const st = stops(b, ctx);
  if (st.length) return { label: W.PRIMARY.check(st[0]), hint: W.toCheck(st.length) };
  return { label: W.PRIMARY.bill(b.reopened, inr(b.fields.total.value as Money), payRel(b, ctx.bills).k === "diff") };
}

/** The same value, as the comp compares a pointed value with the one read (835). */
export const sameValue = (a: Money | string | null, b: Money | string) =>
  a !== null && (isMoney(a) || isMoney(b) ? paise(a) === paise(b) : String(a).toLowerCase() === String(b).toLowerCase());

/** A value as the screen writes it, for any field. */
export const shown = (k: FieldKey, v: Money | string) => (k === "total" ? inr(v as Money) : k === "date" ? fmtD(v as string) : (v as string));
