// The Everyone page as data (everyone spec 25 Dec): Books' everyone read in, people, rows, words and order out. Pure, so the
// order, every word and which rows link are tested without a database. Home's rows and their words, in the third person.
import { type Books, days, GROUP_ORDER, type Group, NEXT, shortDate } from "@/app/_home/view";
import * as HW from "@/app/_home/words";
import { minus, type Money } from "@/src/money/money";
import * as W from "./words";

type Read = Omit<Extract<Awaited<ReturnType<Books["everyone"]>>, { ok: true }>, "ok">;
type PersonRead = Read["people"][number];
type DocRead = Read["nobody"][number];

export type Raw = {
  /** The admin, for the bar. */
  readonly name: string;
  /** Today and the zone, the admin's. */
  readonly today: string;
  readonly zone: string;
  readonly read: Read;
};

export type Glyph = "check" | "low" | "age" | "file";
/** "Choose who claims" on a bill several people hold: each holder's copy by name, A to Z, and the copy chosen now. */
export type Choose = { readonly holders: readonly { readonly billId: string; readonly name: string }[]; readonly chosen: string | null };
/** A needs-row; href: the look page of the one payment or claim it names (the rows Home links), else plain text. */
export type NeedRow = { readonly key: string; readonly glyph: Glyph; readonly title: string; readonly text: HW.Line; readonly href: string | null; readonly choose: Choose | null };
export type WaitRow = { readonly key: string; readonly ref: string; readonly href: string; readonly days: number; readonly payee: string; readonly amount: Money | null; readonly part: HW.Line | null; readonly whatFor: string | null; readonly fund: string };
export type ReadyRow = { readonly key: string; readonly fund: string; readonly line: string; readonly amount: Money | null };
export type SentRow = { readonly key: string; readonly href: string; readonly label: string; readonly days: number; readonly line: string; readonly amount: Money | null; readonly on: string };
export type Person = {
  readonly key: string;
  readonly name: string;
  /** Shown above the count line only when two people share the name. */
  readonly email: string | null;
  readonly line: string;
  readonly needs: readonly NeedRow[];
  /** Bills an admin chose who claims (owner ES15): nothing for the person to do, so a quiet group outside the count. */
  readonly chosen: readonly NeedRow[];
  readonly waiting: readonly WaitRow[];
  readonly ready: readonly ReadyRow[];
  readonly sent: readonly SentRow[];
};
/**
 * A document that belongs to nobody yet: its title at rest, Dues' own words when opened. low: the signed-out reader.
 * different: its Paperless id when it was refused as a bill its owner already claimed (the one an admin may add anyway).
 * adding: an admin said it is a different bill, and Dues has not taken it in yet (no button then: it is said; Books' text,
 * which tells the admin to choose that button, is dropped too).
 */
export type Doc = { readonly key: string; readonly low: boolean; readonly title: string; readonly since: string | null; readonly text: string | null; readonly different: number | null; readonly adding: boolean; readonly resend: number | null };
export type EveryoneView = {
  readonly name: string;
  /** Each sentence its own piece, so a line breaks at a full stop first. */
  readonly sentence: readonly string[];
  readonly sub: readonly string[];
  /** Nobody else and no document: the head only. */
  readonly empty: boolean;
  readonly nobody: readonly Doc[];
  /** People with something open, A to Z. */
  readonly people: readonly Person[];
  /** The names of people with nothing open, A to Z. */
  readonly rest: readonly string[];
};

const byName = (a: { name: string; email: string }, b: { name: string; email: string }) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.email.localeCompare(b.email);
export const lookPayment = (ref: string) => `/everyone/payments/${encodeURIComponent(ref)}`;
export const lookClaim = (id: string) => `/everyone/claims/${encodeURIComponent(id)}`;

type ChooseRead = { readonly holders: readonly { readonly billId: string; readonly claimantId: string; readonly name: string; readonly you: boolean }[]; readonly chosen: string | null };
/** The chooser's holders A to Z as they read, the admin's own copy named You (owner E2). */
const chooseOf = (c: ChooseRead): Choose => ({
  holders: c.holders.map((h) => ({ billId: h.billId, name: h.you ? W.CHOOSE.you : h.name })).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" })),
  chosen: c.chosen,
});

/** A shared bill's title: You when the read marks the other holder as the admin looking (owner E2), else o by name. */
const heldToo = (you: boolean | undefined, o: string | null) => (you ? W.NEED.heldTooYou : W.NEED.heldToo(o));

function needsOf(p: PersonRead): NeedRow[] {
  const n = p.name;
  const waits = new Map(p.waiting.map((w) => [w.expenseId, w.waits]));
  return p.needs
    .flatMap((i): (NeedRow & { group: Group; days: number })[] => {
      const row = (key: string, group: Group, glyph: Glyph, w: { title: string; text: HW.Line }, href: string | null = null, d = 0, choose: Choose | null = null) => [{ key: `${i.rule}:${key}`, group, glyph, title: w.title, text: w.text, href, days: d, choose }];
      const pay = i.pay;
      const payHref = pay && !pay.draft ? lookPayment(pay.reference) : null; // a draft has no look (spec Q11): its rows stay plain
      const lead = (amount: Money | null) => HW.lead(pay && { amount: amount ?? pay.amount, whatFor: pay.whatFor, payee: pay.payee });
      switch (i.rule) {
        case "paid_you_back":
          return row(i.billId, "question", "check", W.NEED.paidBack(n, "you" in i && i.you ? null : i.paidBackBy, i.amount, i.vendor, "you" in i && !!i.you));
        case "same_payment": {
          const h = HW.NEED.samePayment(i.reference, i.otherReference, pay);
          return row(i.expenseId, "question", "check", { title: h.title, text: h.text });
        }
        case "check_match": {
          const h = HW.NEED.checkMatch(i.reference, pay?.reference ?? "", i.could);
          return row(i.billId, "question", "check", { title: h.title, text: h.text });
        }
        case "possible_duplicate": {
          const by = "claimedBy" in i ? { claimed: i.claimedBy } : "heldBy" in i ? { held: i.heldBy } : {};
          const w = HW.NEED.duplicate(i.reference, "otherReference" in i ? (i.otherReference ?? null) : null, by);
          return row(`${i.billId}:${i.otherId}`, "fix", "low", "you" in i && i.you ? { ...w, text: W.NEED.duplicateYou(i.reference, "claimed" in by) } : w);
        }
        case "link_as_payback": {
          const o = i.heldBy;
          const P = W.NEED.payback;
          const Y = i.you ? P.you : null; // the other holder is the admin looking, by the read's marker
          const said: Record<typeof i.next, HW.Part[]> = {
            offer: [Y ? Y.offer(n) : P.offer(n, o)],
            waiting: [Y ? Y.waiting() : P.waiting(o)],
            share_waiting: [Y ? Y.waiting() : P.waiting(o)],
            mark_payback: [P.mark()],
            share_or_pick: [P.shareOrPick(i.choose ? new Set(i.choose.holders.map((h) => h.claimantId)).size : null)],
            both_paybacks: [Y ? Y.both(n) : P.both(n, o)],
            fix_expense: [Y ? Y.fix(n) : P.fix(n, o)],
            payback_not_open: [Y ? Y.notOpen(n) : P.notOpen(n, o)],
            picked: [Y ? Y.picked(n) : P.picked(n, o)],
            say_share: P.sayShare(n, i.left ?? null),
            shares_too_much: P.tooMuch(i.billAmount ?? null),
            not_payee: [...HW.NEED.payback.notPayee(i.payee ?? null)],
          };
          const group = NEXT[i.next](null, null).group; // Home's order for the same step
          const text = [...W.NEED.billLead(i.reference, i.billAmount, pay?.payee ?? null), ...said[i.next], ...(i.takenOffDraft ? [P.offDraft(n)] : [])];
          return row(i.billId, group, group === "question" ? "check" : "low", { title: heldToo(i.you, o), text }, null, 0, i.choose ? chooseOf(i.choose) : null);
        }
        case "chosen": {
          // A bill an admin chose who claims (owner ES15): who claims it now, "Choose again" while the engine would change it.
          const now = i.choose.holders.find((h) => h.billId === i.choose.chosen);
          if (!now) return []; // nothing chosen: no row
          const others = i.choose.holders.filter((h) => h.claimantId !== i.claimantId);
          const other = others.find((h) => h.you) ?? others[0];
          const text = [...W.NEED.billLead(i.reference, i.billAmount, pay?.payee ?? null), W.CHOOSE.claims(now.you ? null : now.name || W.SOMEONE)];
          return row(i.billId, NEXT.picked(null, null).group, "file", { title: heldToo(other?.you, other?.name || null), text }, null, 0, chooseOf(i.choose));
        }
        case "mismatch":
          return row(i.expenseId, "fix", "low", W.NEED.mismatch(n, i.amount, pay?.payee ?? null), payHref);
        case "couldnt_read":
          return row(i.expenseId, "fix", "low", W.NEED.couldntRead(pay?.payee ? [`${pay.payee}${pay.paidOn ? `, paid ${shortDate(pay.paidOn)}` : ""}`] : []), payHref);
        case "needs_description":
          return row("all", "fix", "low", W.NEED.needsDescription(i.expenseIds.length));
        case "draft_waiting":
          return row(i.expenseId, "fix", "low", W.NEED.draftWaiting(i.reference));
        case "newer_file":
        case "shared_returned":
          return row(i.billId, "fix", "low", { title: i.title, text: [] }); // Dues' title alone (word sheet 44)
        case "goods_late":
          return row(`${i.expenseId}:${i.billId}`, "late", "age", W.NEED.late(W.NOT_ARRIVED, lead(i.billAmount), i.days), payHref, i.days);
        case "refund_owed":
          return row(i.refundId, "late", "age", W.NEED.refundOwed(i.days), payHref, i.days);
        case "invoice_waiting": {
          const w = waits.get(i.expenseId);
          return row(i.expenseId, "late", "age", W.NEED.late(W.BILL_MISSING, lead(w?.paise ? w : null), i.days), payHref, i.days);
        }
        case "claim_unpaid":
          return row(i.claimId, "late", "age", W.NEED.claimUnpaid(i.reference, i.days), lookClaim(i.claimId), i.days);
        default:
          return []; // the documents that belong to nobody never carry a person
      }
    })
    .concat(p.toCheck ? [{ key: "check_bills", group: "fix" as const, days: 0, glyph: "file" as const, ...W.NEED.checkBills(n, p.toCheck), href: null, choose: null }] : [])
    .map((r, k) => ({ r, k }))
    .sort((a, b) => GROUP_ORDER[a.r.group] - GROUP_ORDER[b.r.group] || (a.r.group === "late" ? b.r.days - a.r.days : 0) || a.k - b.k)
    .map(({ r: { group: _g, days: _d, ...r } }) => r);
}

export function everyoneView(raw: Raw): EveryoneView {
  const fund = new Map(raw.read.funds.map((f) => [f.id, f.name]));
  const fundOf = (id: string) => fund.get(id) ?? "";
  const twice = new Set(raw.read.people.map((p) => p.name.toLowerCase()).filter((n, i, all) => all.indexOf(n) !== i));
  const all = [...raw.read.people].sort(byName).map((p): Person => {
    const rows = needsOf(p);
    const needs = rows.filter((r) => !r.key.startsWith("chosen:"));
    const chosen = rows.filter((r) => r.key.startsWith("chosen:"));
    const waiting = p.waiting
      .map((w): WaitRow => {
        const amount = w.waits.paise ? w.waits : w.paid;
        return {
          key: w.expenseId,
          ref: w.reference,
          href: lookPayment(w.reference),
          days: w.paidOn ? days(w.paidOn, raw.today) : 0,
          payee: w.vendor ?? w.payee ?? w.reference,
          amount,
          part: w.paid && amount && amount.paise < w.paid.paise ? W.hasItsBill(minus(w.paid, amount), w.paid) : null,
          whatFor: w.whatFor,
          fund: fundOf(w.fundId),
        };
      })
      .sort((a, b) => b.days - a.days);
    const ready = p.ready
      .map((r): ReadyRow => ({ key: r.fundId, fund: fundOf(r.fundId), line: W.readyLine(r.bills, r.toCheck, r.answer, "an"), amount: r.amount }))
      .sort((a, b) => a.fund.localeCompare(b.fund, "en", { sensitivity: "base" }));
    const sent = p.sent
      .map((c): SentRow => {
        const on = c.submittedOn ?? raw.today;
        return { key: c.claimId, href: lookClaim(c.claimId), label: c.label, days: days(on, raw.today), line: W.sentFrom(fundOf(c.fundId), c.bills), amount: c.total, on: shortDate(on) };
      })
      .sort((a, b) => b.days - a.days);
    return {
      key: p.claimantId,
      name: p.name,
      email: twice.has(p.name.toLowerCase()) ? p.email : null,
      line: W.countLine(needs.length, waiting.length, ready.length, sent.length),
      needs,
      chosen,
      waiting,
      ready,
      sent,
    };
  });
  const people = all.filter((p) => p.needs.length || p.chosen.length || p.waiting.length || p.ready.length || p.sent.length);
  const rest = all.filter((p) => !people.includes(p)).map((p) => p.name);

  const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: raw.zone });
  const nobody = raw.read.nobody
    .map((d: DocRead) => {
      const since = "since" in d && d.since ? new Date(d.since) : null;
      const key = "paperlessId" in d ? `${d.rule}:${d.paperlessId}` : d.rule;
      const claimed = d.rule === "document_not_taken" && d.claimedBefore;
      const adding = claimed && d.adding;
      const different = claimed && !adding ? d.paperlessId : null;
      // Send again: on a note whose words end in sending it again (books resends), by its number
      const resend = d.rule === "document_not_taken" && d.resend && !adding ? d.paperlessId : null;
      return { doc: { key, low: d.rule === "reader_signed_out", title: d.title, since: since ? W.since(day.format(since)) : null, text: adding ? null : d.text, different, adding, resend }, at: d.rule === "reader_signed_out" ? -Infinity : since ? since.getTime() : Infinity };
    })
    .sort((a, b) => a.at - b.at)
    .map((x): Doc => x.doc);

  const anyone = all.length > 0;
  const sentence = !anyone ? W.NOBODY_ELSE : people.length ? [W.openCount(people.length), ...(rest.length ? [W.closedCount(rest.length)] : [])] : W.NOTHING_OPEN;
  return {
    name: raw.name,
    sentence,
    sub: [W.OWN_ON_HOME, ...(anyone ? [W.NOT_LISTED] : [])],
    empty: !anyone && !nobody.length,
    nobody,
    people,
    rest,
  };
}
