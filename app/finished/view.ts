// The Finished page as data (finished spec 23 Dec): Books' finished read in, rows, groups, words and the search out. Pure,
// so order, every word and the matching are tested without a database. The client filters in render with shown(), and
// the server renders the same component with ?q=, so a shared link arrives filtered with no second code path.
import type { Books } from "@/app/_home/view";
import { type Line, plain } from "@/app/_home/words";
import { universityPaid } from "@/app/payments/[ref]/view";
import { formatRupees } from "@/src/money/money";
import * as W from "./words";

type Ok<T> = Extract<Awaited<T>, { ok: true }>;
export type Raw = {
  readonly name: string;
  readonly read: Omit<Ok<ReturnType<Books["finished"]>>, "ok">;
  readonly funds: readonly { readonly id: string; readonly name: string }[];
};

type Seat = { readonly day: string; readonly mon: string; readonly monthName: string; readonly spoken: string } | null;
type SearchBill = { readonly ref: string; readonly no: string | null; readonly texts: readonly string[]; readonly amount: string | null };
export type PayItem = {
  readonly kind: "payment";
  readonly key: string;
  readonly ref: string;
  readonly href: string;
  readonly title: string;
  /** Who you paid, when the title is the shop and they differ: searched, named in a match line. */
  readonly paidTo: string | null;
  readonly whatFor: string | null;
  readonly amount: string | null;
  readonly state: string;
  readonly seat: Seat;
  readonly group: string;
  readonly date: string | null;
  /** What the row and its month heading show: searched, never named in a match line. */
  readonly seen: readonly string[];
  /** Every amount the row shows, matched by its digits. */
  readonly amounts: readonly string[];
  readonly fund: string;
  readonly bills: readonly SearchBill[];
};
export type ClaimItem = {
  readonly kind: "claim";
  readonly key: string;
  readonly href: string;
  readonly name: string;
  readonly line: string;
  readonly received: string;
  readonly total: string;
  readonly mark: { readonly glyph: "low" | null; readonly line: Line } | null;
  readonly seat: Seat;
  readonly year: string;
  readonly date: string;
  readonly seen: readonly string[];
  readonly amounts: readonly string[];
  readonly bills: readonly string[];
};
export type FinishedView = { readonly name: string; readonly claims: readonly ClaimItem[]; readonly payments: readonly PayItem[]; readonly years: boolean };

const seat = (iso: string, say: (long: string) => string) => {
  const d = W.dateParts(iso);
  return { day: d.day, mon: d.mon, monthName: d.monthName, spoken: say(d.long) };
};
/** A date as the seat shows it (day, month), searched as such; a year only where a heading shows it. */
const seatSeen = (s: Seat) => (s ? [s.day, s.mon, s.monthName] : []);
const num = (ref: string) => Number(ref.replace(/\D/g, "")) || 0;

export function finishedView(raw: Raw): FinishedView {
  const fund = (id: string) => raw.funds.find((f) => f.id === id)?.name ?? "";
  const payments = raw.read.payments
    .map((p): PayItem => {
      const state = p.status === "closed" ? W.STATE[p.closedReason] : universityPaid(p.bills) ? W.STATE.received : W.STATE.nothingLeft;
      const title = p.vendor ?? p.payee ?? p.reference;
      const amount = p.amount ? formatRupees(p.amount) : null;
      const at = p.paidOn ? seat(p.paidOn, W.paidOn) : null;
      const group = p.paidOn ? W.dateParts(p.paidOn).month : W.NO_DATE;
      return {
        kind: "payment",
        key: p.id,
        ref: p.reference,
        href: `/payments/${p.reference}`,
        title,
        paidTo: p.payee && p.payee !== title ? p.payee : null,
        whatFor: p.whatFor,
        amount,
        state,
        seat: at,
        group,
        date: p.paidOn,
        seen: [title, p.whatFor ?? "", p.reference, state, ...seatSeen(at), group],
        amounts: amount ? [amount] : [],
        fund: fund(p.fundId),
        bills: p.bills.map((b) => ({ ref: b.reference, no: b.billNo, texts: [b.vendor, b.description].filter((t): t is string => !!t), amount: b.amount ? formatRupees(b.amount) : null })),
      };
    })
    .sort((a, b) => (a.date === b.date ? num(b.ref) - num(a.ref) : !a.date ? 1 : !b.date ? -1 : b.date.localeCompare(a.date)));
  const years = new Set(raw.read.claims.map((c) => W.dateParts(c.reimbursedOn).year)).size > 1;
  const claims = raw.read.claims
    .map((c): ClaimItem => {
      const f = fund(c.fundId);
      const line = W.sentFrom(f, c.bills.length);
      const d = c.received.paise - c.total.paise;
      const mark = d < 0 ? { glyph: "low" as const, line: W.less(c.received, c.total) } : d > 0 ? { glyph: null, line: W.more(c.received, c.total) } : null;
      const at = seat(c.reimbursedOn, W.receivedOn);
      const year = W.dateParts(c.reimbursedOn).year;
      return {
        kind: "claim",
        key: c.id,
        href: `/claims/${c.id}`,
        name: c.name,
        line,
        received: formatRupees(c.received),
        total: formatRupees(c.total),
        mark,
        seat: at,
        year,
        date: c.reimbursedOn,
        seen: [c.name, line, ...seatSeen(at), ...(years ? [year] : [])],
        amounts: [formatRupees(c.received), ...(mark?.line ?? []).flatMap((s) => (typeof s === "object" && "a" in s ? [s.a] : []))],
        bills: c.bills,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
  return { name: raw.name, payments, claims, years };
}

// ---------- search ----------

/** The typed text as words: trimmed, lower-cased, split on spaces. */
export const wordsOf = (q: string) => q.trim().toLowerCase().split(/\s+/).filter(Boolean);
/** A word that is a number ("4870", "4,870", "₹4,870.00") as its plain digits; null otherwise. */
const asNumber = (w: string) => {
  const x = w.replace(/[₹,]/g, "");
  return /^\d+(\.\d{0,2})?$/.test(x) ? x : null;
};
/** Does a typed word match this amount ("₹4,870.00") by its plain digits? */
export const amountHit = (amount: string, w: string) => {
  const x = asNumber(w);
  return !!x && amount.replace(/[₹,]/g, "").includes(x);
};
const has = (s: string | null, w: string) => !!s && s.toLowerCase().includes(w);

/** Why one word matched a bill the row does not show; null: it did not. */
const billWhy = (b: SearchBill, w: string): Line | null =>
  has(b.ref, w) ? W.why.bill(b.ref) : has(b.no, w) ? W.why.billNo(b.ref, b.no!) : ((t) => (t ? W.why.billText(b.ref, t) : null))(b.texts.find((t) => has(t, w))) ?? (b.amount && amountHit(b.amount, w) ? W.why.billAmount(b.ref, b.amount) : null);

/**
 * Whether a row matches every typed word: null when one is found nowhere; otherwise why, for each word found only in
 * something the row does not show (empty when the row shows every one). No row is ever listed for a reason it hides.
 */
export function matchOf(item: PayItem | ClaimItem, words: readonly string[]): Line[] | null {
  const reasons: Line[] = [];
  for (const w of words) {
    if (item.seen.some((s) => has(s, w)) || item.amounts.some((a) => amountHit(a, w))) continue;
    const r =
      item.kind === "payment"
        ? item.paidTo && has(item.paidTo, w)
          ? W.why.paidTo(item.paidTo)
          : has(item.fund, w)
          ? W.why.fund(item.fund)
          : item.bills.reduce<Line | null>((found, b) => found ?? billWhy(b, w), null)
        : ((ref) => (ref ? W.why.onClaim(ref) : null))(item.bills.find((b) => has(b, w)));
    if (!r) return null;
    if (!reasons.some((x) => plain(x) === plain(r))) reasons.push(r);
  }
  return reasons;
}

/** A text with each typed word wrapped where it was found (overlaps joined): the lit letters. */
export function lit(text: string, words: readonly string[]): (string | { mark: string })[] {
  const low = text.toLowerCase();
  if (low.length !== text.length) return [text]; // a letter whose lower case is longer ("İ") would shift every range
  const spans: [number, number][] = [];
  for (const w of words) for (let i = low.indexOf(w); i > -1; i = low.indexOf(w, i + w.length)) spans.push([i, i + w.length]);
  if (!spans.length) return [text];
  spans.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const s of spans) {
    const last = merged.at(-1);
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else merged.push([...s]);
  }
  const out: (string | { mark: string })[] = [];
  let at = 0;
  for (const [a, b] of merged) {
    if (a > at) out.push(text.slice(at, a));
    out.push({ mark: text.slice(a, b) });
    at = b;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The seat's month: lit where typed, or whole when the typed word is in its full name ("december" lights "Dec"). */
export const litMonth = (mon: string, name: string, words: readonly string[]) => {
  const l = lit(mon, words);
  return l.every((x) => typeof x === "string") && words.some((w) => has(name, w)) ? [{ mark: mon }] : l;
};

export type Row<T> = { readonly item: T; readonly why: readonly Line[] };
export type Group<T> = { readonly key: string; readonly label: string | null; readonly rows: readonly Row<T>[] };
export type Shown = {
  readonly words: readonly string[];
  /** The search field: only when anything is finished. */
  readonly field: boolean;
  readonly sentence: string;
  readonly sub: readonly string[];
  /** "Clear search": only when nothing matches. */
  readonly clear: boolean;
  /** null: the section is not rendered; empty: its heading and one line. */
  readonly claims: readonly Group<ClaimItem>[] | null;
  readonly payments: readonly Group<PayItem>[] | null;
  readonly counts: { readonly claims: number; readonly payments: number };
};

const grouped = <T>(rows: readonly Row<T>[], key: (t: T) => string, label: (t: T) => string | null): Group<T>[] => {
  const out: { key: string; label: string | null; rows: Row<T>[] }[] = [];
  for (const r of rows) {
    const k = key(r.item);
    const g = out.find((x) => x.key === k) ?? out[out.push({ key: k, label: label(r.item), rows: [] }) - 1]!;
    g.rows.push(r);
  }
  return out;
};

/** What the page shows for this search: the sentence, and each list's groups of matching rows. */
export function shown(view: FinishedView, q: string): Shown {
  const words = wordsOf(q);
  const pick = <T extends PayItem | ClaimItem>(items: readonly T[]) => items.flatMap((item) => ((why) => (why ? [{ item, why }] : []))(matchOf(item, words)));
  const claims = pick(view.claims);
  const payments = pick(view.payments);
  const counts = { claims: claims.length, payments: payments.length };
  const base = { words, counts, sub: [] as string[], clear: false };
  if (!view.claims.length && !view.payments.length) return { ...base, field: false, sentence: W.NONE_YET, sub: W.NONE_YET_SUB, claims: null, payments: null };
  if (words.length && !claims.length && !payments.length) return { ...base, field: true, sentence: W.noMatch(q.trim()), clear: true, claims: null, payments: null };
  return {
    ...base,
    field: true,
    sentence: words.length ? W.found(claims.length, payments.length) : W.atRest(claims.length, payments.length),
    claims: grouped(claims, (c) => c.year, (c) => (view.years ? c.year : null)),
    payments: grouped(payments, (p) => p.group, (p) => p.group),
  };
}
