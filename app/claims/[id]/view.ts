// One claim's page as data (claim spec 23 Dec, part 1): Books' own reads in, the rows and figures out. Pure, so which bills
// are listed, ticked and blocked, and what the total is, are tested without a database.
import type { ExpenseRead, HomeRead } from "@/app/_home/view";
import { days, shortDate } from "@/app/_home/view";
import type { Line } from "@/app/_home/words";
import { claimTotal, type Money, sum } from "@/src/money/money";
import { BILL_LIMIT } from "@/src/review/state";
import type { Names } from "./names";
import * as W from "./words";

type ReadyFile = HomeRead["readyToFile"][number];
export type BlockReason = keyof typeof W.BLOCK;
export type Block = { readonly reason: BlockReason; readonly words: string; readonly link: string; readonly href: string };
/** One bill: on this claim (ticked), or a ready bill of the fund that is not (unticked; blocked when it can't go on yet). */
export type Row = {
  readonly billId: string;
  readonly ref: string;
  /** The payment's own page. */
  readonly href: string;
  readonly date: string | null;
  readonly payee: string;
  readonly whatFor: string | null;
  readonly purpose: string | null;
  readonly noBill: boolean;
  /** The form's remark, as recorded (the university's words). */
  readonly remark: string | null;
  readonly amount: Money | null;
  readonly on: boolean;
  /** Over the single-bill limit, ticked: warn, never block. */
  readonly over: boolean;
  readonly block: Block | null;
};
export type ProfileFields = { readonly fullName: string; readonly employeeCode: string; readonly designation: string };
export type ClaimView = {
  readonly id: string;
  /** draft: being prepared; sent: waiting for money; done: money received. A sent or finished claim is a plain record. */
  readonly status: "draft" | "sent" | "done";
  /** Today in the person's zone: no date field offers a later day. */
  readonly today: string;
  /** on: "20 Dec"; day: the ISO day it was sent (Money received's earliest day). */
  readonly sent: { readonly on: string; readonly days: number; readonly day: string } | null;
  readonly received: { readonly on: string; readonly amount: Money } | null;
  /** The signed-in person, for the bar. */
  readonly name: string;
  readonly fund: string;
  /** The claim's own name once Make the files gave it one; never the name it would get. */
  readonly claimName: string | null;
  /** "This also happens" under Make the files: the name it gets, or how it changes; null when it keeps its name. */
  readonly naming: Line | null;
  readonly total: Money;
  readonly exact: Money;
  readonly rows: readonly Row[];
  readonly on: number;
  readonly off: number;
  /** The foot's amber line, or null when every listed bill is on the claim. */
  readonly notOn: string | null;
  /** The tube in exact paise: what is on the claim, of every row listed. */
  readonly tube: { readonly on: number; readonly all: number };
  /** Bill files the package will hold: a bill with no paper has none. */
  readonly billFiles: number;
  readonly profile: ProfileFields;
  /** The claim's lines now, digested as a build digests them: made files from other lines are out of date. */
  readonly linesDigest: string | null;
  /** What the File names sheet names, while the claim is being prepared; null otherwise. */
  readonly names: Names | null;
};

type ClaimLine = { readonly billId: string; readonly expenseId: string; readonly amount: Money; readonly remark: string | null; readonly kind: string | null; readonly whatFor: string | null; readonly purposeId: string | null; readonly reference: string };
export type Raw = {
  readonly name: string;
  readonly today: string;
  readonly status: "draft" | "submitted" | "reimbursed";
  readonly submittedOn: string | null;
  readonly reimbursedOn: string | null;
  readonly received: Money | null;
  readonly fund: string;
  readonly claim: { readonly id: string; readonly name: string | null; readonly total: Money | null; readonly lines: readonly ClaimLine[] };
  /** The fund's Ready file from the person's own Home lists (its draft is this claim); null once sent. */
  readonly file: ReadyFile | null;
  /** Each line's payment, as much of it as a row shows (a look builds these from the claim's own read). */
  readonly expenses: ReadonlyMap<string, LineExpense>;
  /** Where a row's payment opens: its own page, or a look's (everyone spec 25 Dec). */
  readonly paymentHref?: (ref: string) => string;
  readonly purposes: ReadonlyMap<string, string>;
  readonly naming: { readonly name: string; readonly previous: string | null } | null;
  readonly profile: ProfileFields;
  readonly linesDigest: string | null;
  readonly names?: Names | null;
};

export type LineExpense = Pick<ExpenseRead, "reference" | "paidOn" | "vendor" | "payee" | "whatFor" | "purposeId"> & { readonly bills: readonly Pick<ExpenseRead["bills"][number], "id" | "reference" | "kind">[] };
const ZERO: Money = { paise: 0, currency: "INR" };
/** Bill checking, opened on this bill. */
export const checkHref = (ref: string) => `/bills/review?bill=${encodeURIComponent(ref)}`;
const blockOf = (reason: string, paymentHref: string, ref: string): Block => {
  const r: BlockReason = reason in W.BLOCK ? (reason as BlockReason) : "check";
  const href = r === "check" || r === "newer_file" ? checkHref(ref) : r === "needs_description" ? "/" : paymentHref;
  return { reason: r, ...W.BLOCK[r], href };
};

export function claimView(raw: Raw): ClaimView {
  const draft = raw.status === "draft";
  const row = (billId: string, expenseId: string, on: boolean, amount: Money | null, line: ClaimLine | null, blockReason: string | null): (Row & { paidOn: string })[] => {
    const e = raw.expenses.get(expenseId);
    const b = e?.bills.find((x) => x.id === billId);
    if (!e || !b) return [];
    const href = raw.paymentHref ? raw.paymentHref(e.reference) : `/payments/${e.reference}`;
    const block = blockReason ? blockOf(blockReason, href, b.reference) : null;
    return [{
      paidOn: e.paidOn ?? "",
      billId,
      ref: b.reference,
      href,
      date: e.paidOn ? shortDate(e.paidOn) : null,
      payee: e.vendor ?? e.payee ?? e.reference,
      whatFor: line?.whatFor ?? e.whatFor ?? null,
      purpose: e.purposeId ? (raw.purposes.get(e.purposeId) ?? null) : null,
      noBill: b.kind === "no_bill",
      remark: line?.remark ?? null,
      amount,
      on,
      over: draft && on && !!amount && amount.paise > BILL_LIMIT.paise,
      block,
    }];
  };
  // A bill not yet checked never goes on a claim (brief r2): off, it can't be ticked; on (it became to check), it says so.
  const onToCheck = new Set(raw.file?.draft?.toCheck.map((b) => b.billId));
  const on = raw.claim.lines.flatMap((l) => row(l.billId, l.expenseId, true, l.amount, l, onToCheck.has(l.billId) ? "check" : null));
  const off = (raw.file?.bills ?? []).flatMap((b) => row(b.billId, b.expenseId, false, b.amount, null, b.toCheck ? "check" : b.block ? b.block.reason : null));
  // Every row by the day it was paid, then its number: a tick never moves a row.
  const rows = [...on, ...off].sort((a, b) => a.paidOn.localeCompare(b.paidOn) || a.ref.localeCompare(b.ref, "en", { numeric: true })).map(({ paidOn: _p, ...r }) => r);
  const exact = sum(on.flatMap((r) => r.amount ?? []));
  const blocked = off.filter((r) => r.block);
  const check = blocked.filter((r) => r.block!.reason === "check" || r.block!.reason === "newer_file").length;
  return {
    id: raw.claim.id,
    status: draft ? "draft" : raw.status === "submitted" ? "sent" : "done",
    today: raw.today,
    sent: raw.submittedOn ? { on: shortDate(raw.submittedOn), days: days(raw.submittedOn, raw.today), day: raw.submittedOn } : null,
    received: raw.reimbursedOn && raw.received ? { on: shortDate(raw.reimbursedOn), amount: raw.received } : null,
    name: raw.name,
    fund: raw.fund,
    claimName: raw.claim.name,
    naming: raw.naming ? W.naming(raw.naming.name, raw.naming.previous) : null,
    total: raw.claim.total ?? (on.length ? claimTotal(on.flatMap((r) => r.amount ?? [])) : ZERO),
    exact,
    rows,
    on: on.length,
    off: off.length,
    notOn: off.length ? W.notOn(off.length, check, blocked.length - check) : null,
    tube: { on: exact.paise, all: sum([...on, ...off].flatMap((r) => r.amount ?? [])).paise },
    billFiles: on.filter((r) => !r.noBill).length,
    profile: raw.profile,
    linesDigest: raw.linesDigest,
    names: draft ? (raw.names ?? null) : null,
  };
}
