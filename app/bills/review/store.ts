// Bill review on real bills (owner 22 Dec, Q3 A; brief 23 Dec): the seam answered from Books. The batch is the person's
// own bills to check, the one list Home counts (toCheckBills); every change is a Books command run through Home's
// server path (preview, fingerprint, execute), so what else it changes is listed before it runs and in its result.
// Each Bill's file is read through Dues' own Paperless account, read only, and shown as page images (src/review/pages.ts).
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { executeLines, fingerprintOf, previewLines } from "@/app/_home/act";
import type { AnyCommand, createBooks } from "@/src/books/books";
import { type Actor, BILL_FIELDS, type BillField, mayBeAbsent } from "@/src/books/core";
import { toCheckBills } from "@/src/books/reminders";
import { validIso } from "@/src/dates/dates";
import { bills, documents, expenses } from "@/src/db/schema";
import { type Money, sum } from "@/src/money/money";
import {
  type ActResult,
  type BillReview,
  type BillSnap,
  FIELD_KEYS,
  type FieldKey,
  type HistoryStep,
  type Line,
  malformed,
  type Place,
  parseCommand,
  type Refusal,
  type ReviewBill,
  type ReviewCommand,
  type ReviewField,
  type UndoEntry,
} from "@/src/review/bill-review";
import type { PageImages } from "@/src/review/pages";
import { asGstin, blockedReason, isMoney, paidMore, reasonOnly, stops } from "@/src/review/state";

type Books = ReturnType<typeof createBooks>;
export type StoreDeps = { readonly db: NodePgDatabase; readonly books: Books; readonly images: PageImages };

/** A Bill of the person's own, as the store finds it: never anyone else's. */
type Row = { billId: string; expenseId: string; ref: string; paperlessId: number | null; checksum: string | null; confirmed: string[] };
type Values = Record<FieldKey, Money | string | null>;
/** What Books holds of a Bill, as the screen's undo compares it: each value, which are confirmed, the reason. */
type Held = { values: Values; confirmed: FieldKey[]; reason: string | null };
type Step = { step: HistoryStep; billId: string; before: Held; after: Held };
/** One visit: its Bills (in order, kept as they are checked), its steps, and the spots marked on the bill. */
type Visit = { claimantId: string; refs: string[]; steps: Step[]; marks: Map<string, Map<FieldKey, Place>> };

/** Bill review's field to CorrectBill's key. */
const KEY: Record<FieldKey, "amount" | "billDate" | "billNo" | "vendor" | "gstin"> = { total: "amount", date: "billDate", billNo: "billNo", vendor: "vendor", gstin: "gstin" };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** ponytail: visits live in this process, newest 200; a restart starts a fresh visit (the screen reloads). Store them if two web processes ever run. */
const MAX_VISITS = 200;

export function storeReview({ db, books, images }: StoreDeps): BillReview & { file(actor: Actor, ref: string, page: number): Promise<{ bytes: Uint8Array; mime: string } | null> } {
  const visits = new Map<string, Visit>();

  async function rows(actor: Actor, where: { ids: string[] } | { refs: string[] }): Promise<Row[]> {
    const ids = "ids" in where ? where.ids : where.refs;
    if (!ids.length) return [];
    const found = await db
      .select({ billId: bills.id, expenseId: bills.expenseId, ref: bills.reference, paperlessId: bills.paperlessId, checksum: documents.checksum, confirmed: bills.confirmedFields })
      .from(bills)
      .innerJoin(expenses, eq(expenses.id, bills.expenseId))
      .leftJoin(documents, and(eq(documents.paperlessId, bills.paperlessId), eq(documents.billId, bills.id)))
      .where(and(eq(expenses.claimantId, actor.claimantId), "ids" in where ? inArray(bills.id, ids) : inArray(bills.reference, ids)));
    const key = (r: Row) => ("ids" in where ? r.billId : r.ref);
    return ids.flatMap((id) => found.filter((r) => key(r) === id).slice(0, 1));
  }

  /** The Bill as the screen sees it; null when Books no longer has it for this person. */
  async function view(actor: Actor, row: Row, marks: Map<FieldKey, Place> | undefined, methods: Map<string, string>): Promise<{ bill: ReviewBill; held: Held; billId: string } | null> {
    const r = await books.expense(actor, row.expenseId);
    if (!r.ok) return null;
    const e = r.expense;
    const b = e.bills.find((x) => x.id === row.billId);
    if (!b) return null;
    const values: Values = { total: b.amount, date: b.billDate, billNo: b.billNo, vendor: b.vendor, gstin: b.gstin };
    const confirmed = FIELD_KEYS.filter((k) => row.confirmed.includes(k));
    const reason = b.paidMoreReasonCounts ? b.paidMoreReason : null; // a reason for another Payment is asked again
    const held: Held = { values, confirmed, reason };
    const rendered = row.paperlessId === null ? null : await images.pages(row.paperlessId, row.checksum);
    const fields = Object.fromEntries(
      FIELD_KEYS.map((k): [FieldKey, ReviewField] => {
        const value = values[k];
        const mark = marks?.get(k) ?? null;
        const ok = confirmed.includes(k);
        // No reader box is kept: a value read is "unlocated" (it waits to be checked against the page), never drawn as found.
        return [
          k,
          {
            required: !mayBeAbsent({ kind: b.kind }, k),
            state: value === null ? "missing" : "unlocated",
            value,
            box: mark,
            labelWord: null,
            printedBox: null,
            hint: null,
            candidates: null,
            confirmed: ok,
            byBill: false,
            marked: mark !== null,
            placed: false,
            differs: false,
            absent: ok && value === null,
          },
        ];
      }),
    ) as Record<FieldKey, ReviewField>;
    const bill: ReviewBill = {
      ref: row.ref,
      expenseRef: e.reference,
      version: parseInt(createHash("sha256").update(JSON.stringify(held)).digest("hex").slice(0, 12), 16),
      invoiceOf: null, // ponytail: one Bill per file today; a file holding several Bills shows each whole
      // The part of the Payment this Bill stands for: what its other Bills (an order's still-expected rest) don't. So a
      // delivery's bill is judged against its own part, never "paid more" by the rest still to come.
      payment: { amount: { paise: (e.amount?.paise ?? 0) - sum(e.bills.filter((x) => x.id !== b.id && !x.cancelReason).flatMap((x) => x.amount ?? [])).paise, currency: "INR" }, date: e.paidOn ?? "", method: (e.paymentMethodId && methods.get(e.paymentMethodId)) || "" },
      reading: "ready",
      pages: rendered && rendered.pages.map((p, i) => ({ number: i + 1, src: `/bills/review/file/${encodeURIComponent(row.ref)}/${i + 1}?c=${(row.checksum ?? "").slice(0, 16)}`, width: p.width, height: p.height, words: null })),
      sourceUrl: null,
      fields,
      confirmed: confirmed.length === FIELD_KEYS.length,
      reopened: false,
      reason,
    };
    return { bill, held, billId: row.billId };
  }

  const methodsOf = async (actor: Actor) => {
    const m = await books.paymentMethods(actor);
    return new Map(m.ok ? m.paymentMethods.map((x) => [x.id, x.label] as const) : []);
  };
  const views = async (actor: Actor, rs: Row[], v: Visit) => {
    const methods = await methodsOf(actor);
    return (await Promise.all(rs.map((r) => view(actor, r, v.marks.get(r.ref), methods)))).filter((x) => x !== null);
  };

  /** The visit by its id, made under that id when this process has not seen it (a new load, or a restart since). */
  function visitOf(actor: Actor, id: string, refs: string[] = []): Visit | null {
    const v = visits.get(id);
    if (v) return v.claimantId === actor.claimantId ? v : null;
    const made: Visit = { claimantId: actor.claimantId, refs, steps: [], marks: new Map() };
    visits.set(id, made);
    while (visits.size > MAX_VISITS) visits.delete(visits.keys().next().value!);
    return made;
  }

  const snap = (b: ReviewBill): BillSnap => structuredClone({ ref: b.ref, fields: b.fields, confirmed: b.confirmed, reopened: b.reopened, reason: b.reason });

  /** The Books commands that take a Bill from what it holds now back to `to` (an undo): values first, set without confirming, then the confirms. */
  function restore(billId: string, now: Held, to: Held): AnyCommand[] {
    const changed = FIELD_KEYS.filter((k) => !same(now.values[k], to.values[k]));
    const out: AnyCommand[] = [];
    if (changed.length || now.reason !== to.reason)
      out.push({ type: "CorrectBill", billId, ...Object.fromEntries(changed.map((k) => [KEY[k], to.values[k]])), ...(now.reason !== to.reason ? { paidMoreReason: to.reason } : {}), confirm: false });
    const left = now.confirmed.filter((k) => !changed.includes(k)); // set without confirming reopens what it changed
    const confirm = to.confirmed.filter((k) => !left.includes(k));
    const unconfirm = left.filter((k) => !to.confirmed.includes(k));
    if (unconfirm.length) out.push({ type: "UnconfirmFields", billId, fields: unconfirm as BillField[] });
    if (confirm.length) out.push({ type: "ConfirmFields", billId, fields: confirm as BillField[] });
    return out;
  }

  const refusalOf = (r: { reason: string; field?: string }, field: FieldKey): Refusal => {
    if (r.reason === "locked") return { why: "locked" };
    if (r.reason === "not_found") return { why: "gone" };
    if (r.field === "paidMoreReason") return { why: "reason" };
    if (r.reason === "validation" && r.field !== "fields" && r.field !== "field") return { why: "invalid", field, what: "value" };
    return { why: "invalid", field, what: "action" };
  };

  /**
   * Home's path for one or more commands: each is previewed (the first of a Bill's is the only one that moves money: the
   * confirms that follow change nothing else); with other changes and no matching fingerprint, the preview comes back
   * and nothing runs. ponytail: the commands run one by one, not in one transaction; Books has no batch.
   */
  async function run(actor: Actor, cmds: AnyCommand[], fingerprint: string | undefined, field: FieldKey) {
    const previews = [];
    for (const c of cmds) {
      const p = await previewLines(books, actor, c);
      if (!p.ok) return { kind: "refused", refused: refusalOf(p.refused, field) } as const;
      previews.push(p);
    }
    const lines = previews.flatMap((p) => p.lines);
    const fp = fingerprintOf(lines);
    if (lines.length && fingerprint !== fp) return { kind: "preview", preview: { lines: lines as Line[], fingerprint: fp } } as const;
    const past: Line[] = [];
    for (const [i, c] of cmds.entries()) {
      const r = await executeLines(books, actor, c, previews[i]!.before);
      if (!r.ok) return { kind: "refused", refused: refusalOf(r.refused, field) } as const;
      past.push(...(r.done.past as Line[]));
    }
    return { kind: "done", past } as const;
  }

  return {
    /** One page of the person's own Bill's file, as rendered for review; null for anyone else's, or a page never rendered. */
    async file(actor, ref, page) {
      const [row] = await rows(actor, { refs: [ref] });
      return row?.checksum ? images.page(row.checksum, page) : null;
    },

    async load(actor, visit) {
      const known = visit ? visits.get(visit) : undefined;
      if (visit && known && known.claimantId === actor.claimantId) return { visit, bills: (await views(actor, await rows(actor, { refs: known.refs }), known)).map((x) => x.bill) };
      const home = await books.home(actor, "own");
      const list = home.ok ? toCheckBills(home) : [];
      const rs = await rows(actor, { ids: list.map((b) => b.billId) });
      const id = randomUUID();
      const v = visitOf(actor, id, rs.map((r) => r.ref))!;
      return { visit: id, bills: (await views(actor, rs, v)).map((x) => x.bill) };
    },

    async act(actor, input, fingerprint) {
      const cmd = parseCommand(input);
      if (!cmd) return malformed;
      const fp = typeof fingerprint === "string" ? fingerprint : undefined;
      if (cmd.type === "undo-last") return undoLast(actor, cmd.visit, cmd.steps, fp);
      const v = visitOf(actor, cmd.visit);
      if (!v) return { ok: false, refusal: { why: "gone" }, bills: [] };
      const [row] = await rows(actor, { refs: [cmd.ref] });
      if (!row) return { ok: false, refusal: { why: "gone" }, bills: [] };
      const now = (await views(actor, [row], v))[0];
      if (!now) return { ok: false, refusal: { why: "gone" }, bills: [] };
      const b = now.bill;
      const refuse = (refusal: Refusal): ActResult => ({ ok: false, refusal, bills: [b] });
      if (cmd.version !== b.version) return refuse({ why: "stale" });
      const field: FieldKey = "field" in cmd ? cmd.field : "total";
      const bad = (what: "value" | "action" = "action") => refuse({ why: "invalid", field, what });
      let cmds: AnyCommand[];
      let kind: UndoEntry["kind"];
      switch (cmd.type) {
        case "set": {
          const value = cmd.value;
          if (cmd.field === "total" ? !isMoney(value) || value.paise < 0 : typeof value !== "string" || !value.trim()) return bad("value");
          if (cmd.field === "date" && !validIso(value as string)) return bad("value");
          const typed = cmd.field === "gstin" ? asGstin(value as string) : typeof value === "string" ? value.trim() : value;
          if (typed === null) return bad("value");
          if (cmd.from === "page" && !b.pages?.some((p) => p.number === cmd.at.page)) return bad();
          // Round 2, item 2: on a confirmed Bill an edit is set, not confirmed: only that field waits again.
          cmds = [{ type: "CorrectBill", billId: now.billId, [KEY[cmd.field]]: typed, ...(b.confirmed ? { confirm: false } : {}) }];
          kind = cmd.from === "page" ? "from-page" : "edit";
          break;
        }
        case "pick":
          return bad(); // no reader choices are kept for real bills
        case "mark": {
          // Spots marked on the bill are not stored (decided 23 Dec): kept for this visit only, and no undo step.
          if (!b.pages?.some((p) => p.number === cmd.at.page)) return bad();
          const m = v.marks.get(b.ref) ?? v.marks.set(b.ref, new Map()).get(b.ref)!;
          m.set(cmd.field, cmd.at);
          const after = (await views(actor, [row], v))[0]!;
          return { ok: true, bills: [after.bill] };
        }
        case "absent":
          if (b.fields[cmd.field].state !== "missing" || b.fields[cmd.field].required) return bad();
          cmds = [{ type: "MarkNotOnBill", billId: now.billId, field: cmd.field }];
          kind = "absent";
          break;
        case "confirm-field":
          if (b.fields[cmd.field].value === null && !b.fields[cmd.field].absent) return bad();
          cmds = [{ type: "ConfirmFields", billId: now.billId, fields: [cmd.field] }];
          kind = "field-confirm";
          break;
        case "confirm-bill": {
          const why = blockedReason(b);
          if (why) return refuse({ why });
          const ctx = { bills: [b] };
          const st = stops(b, ctx);
          if (st.length) return refuse(st.length === 1 && reasonOnly(b, ctx) ? { why: "reason" } : { why: "stops", count: st.length });
          const open = BILL_FIELDS.filter((k) => !now.held.confirmed.includes(k));
          if (!open.length) return { ok: true, bills: [b] };
          cmds = [{ type: "ConfirmFields", billId: now.billId, fields: open }];
          kind = "bill-confirm";
          break;
        }
        case "reason":
          if (!paidMore(b, [b])) return bad();
          cmds = [{ type: "CorrectBill", billId: now.billId, paidMoreReason: cmd.reason }];
          kind = "reason";
          break;
        case "undo-confirm": {
          if (!b.confirmed) return refuse({ why: "nothing-to-undo" });
          // The confirm's own step names what it confirmed; without one (another visit) every field waits again.
          const last = v.steps.findLast((s) => s.billId === now.billId && s.step.entry.kind === "bill-confirm");
          cmds = restore(now.billId, now.held, { ...now.held, confirmed: last ? last.before.confirmed : [] });
          kind = "reopen";
          break;
        }
      }
      const r = await run(actor, cmds, fp, field);
      if (r.kind === "refused") return refuse(r.refused);
      if (r.kind === "preview") return { ok: true, preview: r.preview, bills: [b] };
      const after = (await views(actor, await rows(actor, { ids: [now.billId] }), v))[0]; // read again: the confirms moved
      if (!after) return { ok: false, refusal: { why: "gone" }, bills: [] };
      const step: HistoryStep = { entry: { kind, field: "field" in cmd ? cmd.field : null, ref: b.ref }, bills: [{ before: snap(b), after: snap(after.bill) }] };
      v.steps.push({ step, billId: now.billId, before: now.held, after: after.held });
      return { ok: true, bills: [after.bill], step, ...(r.past.length ? { lines: r.past } : {}) };
    },
  };

  /** The newest `n` steps of this visit, all or none: each Bill goes back to what it held before the oldest of them. */
  async function undoLast(actor: Actor, visit: string, n: number, fingerprint: string | undefined): Promise<ActResult> {
    const v = visits.get(visit);
    const stack = v && v.claimantId === actor.claimantId ? v.steps : [];
    if (!v || n < 1 || n > stack.length) return { ok: false, refusal: { why: "nothing-to-undo" }, bills: [] };
    const chosen = stack.slice(-n);
    const ids = [...new Set(chosen.map((s) => s.billId))];
    const rs = await rows(actor, { ids });
    const now = await views(actor, rs, v);
    const refuse = (refusal: Refusal): ActResult => ({ ok: false, refusal, bills: now.map((x) => x.bill) });
    if (now.length !== ids.length) return refuse({ why: "gone" });
    const cmds: AnyCommand[] = [];
    for (const id of ids) {
      const mine = chosen.filter((s) => s.billId === id);
      const cur = now.find((x) => x.billId === id)!;
      if (!same(cur.held, mine.at(-1)!.after)) return refuse({ why: "stale" }); // changed since, elsewhere
      cmds.push(...restore(id, cur.held, mine[0]!.before));
    }
    const r = await run(actor, cmds, fingerprint, chosen[0]!.step.entry.field ?? "total");
    if (r.kind === "refused") return refuse(r.refused);
    if (r.kind === "preview") return { ok: true, preview: r.preview, bills: [] };
    stack.splice(stack.length - n, n);
    const after = await views(actor, await rows(actor, { ids }), v);
    return { ok: true, bills: after.map((x) => x.bill), undone: chosen.reverse().map((s) => s.step.entry), ...(r.past.length ? { lines: r.past } : {}) };
  }
}
