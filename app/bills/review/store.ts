// Bill review on real bills (owner 22 Dec, Q3 A; brief 23 Dec): the seam answered from Books. The batch is the person's
// own bills to check, the one list Home counts (toCheckBills); every change is a Books command run through Home's
// server path (preview, fingerprint, execute), so what else it changes is listed before it runs and in its result.
// Each Bill's file is read through Dues' own Paperless account, read only, and shown as page images (src/review/pages.ts);
// its stored Readings, folded over the file's page text, say where each value was found (src/review/reading.ts).
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { changesBeyond, previewThenExecute, type Word } from "@/app/_home/act";
import type { AnyCommand, createBooks } from "@/src/books/books";
import { type Actor, BILL_FIELDS, type BillField, DEFAULT_TIME_ZONE, FIELD_OF, mayBeAbsent, type NewerFile, todayIn } from "@/src/books/core";
import { toCheckBills } from "@/src/books/reminders";
import { validIso } from "@/src/dates/dates";
import { bills, documents, expenses } from "@/src/db/schema";
import { foldFile, type InvoiceProposal } from "@/src/reading/fold";
import type { Page } from "@/src/reading/page-text";
import type { createReadings } from "@/src/reading/store";
import { type Money, minus, sum, zero } from "@/src/money/money";
import {
  type ActResult,
  type BillReview,
  type BillSnap,
  ENDS_UNDO,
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
import type { PageImages, Rendered } from "@/src/review/pages";
import { differsAt, readFields, rectOf } from "@/src/review/reading";
import { asGstin, blockedReason, isMoney, paidMore, reasonOnly, stops } from "@/src/review/state";
import * as W from "./words";

type Books = ReturnType<typeof createBooks>;
export type StoreDeps = { readonly db: NodePgDatabase; readonly books: Books; readonly images: PageImages; readonly readings: Pick<ReturnType<typeof createReadings>, "of"> };

/** A Bill of the person's own, as the store finds it: never anyone else's. */
/** version: the paperless version of the file it holds (null: the root's); newer and reread: a newer file waiting, or being read (P13). */
type Row = { billId: string; expenseId: string; ref: string; paperlessId: number | null; checksum: string | null; version: number | null; newer: NewerFile | null; reread: boolean | null; confirmed: string[] };
type Values = Record<FieldKey, Money | string | null>;
/** What Books holds of a Bill, as the screen's undo compares it: each value, which are confirmed, the reason, "differs from the document". */
type Held = { values: Values; confirmed: FieldKey[]; reason: string | null; differs: boolean };
type NewerItem = { title: string; text: string; choices: readonly string[] };
type Step = { step: HistoryStep; billId: string; before: Held; after: Held };
/** One visit: its Bills (in order, kept as they are checked), its steps, and the spots marked on the bill. */
type Visit = { claimantId: string; refs: string[]; steps: Step[]; marks: Map<string, Map<FieldKey, Place>> };

/** Bill review's field to CorrectBill's key (core's map, turned round). */
const KEY = Object.fromEntries(FIELD_OF.map(([key, field]) => [field, key])) as Record<FieldKey, (typeof FIELD_OF)[number][0]>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** ponytail: visits live in this process, newest 200; a restart starts a fresh visit (the screen reloads). Store them if two web processes ever run. */
const MAX_VISITS = 200;
/** Bill review's own events, which its screen says itself: never "E-12 changed too" (Home's words for an event it doesn't name). */
const OWN = new Set(["DiffersConfirmed", "NewerFileUsed", "NewerFileKept"]);
/** cleared: the Bill whose "differs from the document" the step clears beside its edit, said after Home's lines (fix round 2). */
const wordOf = (cleared: string | null = null): Word => (commands, each, refs, tense, name) => {
  const amounts = new Map<string, Money | null>(); // a step's commands share one, as Home's own words do
  const lines = commands.flatMap((c, i) => changesBeyond(c, each[i]!.events.filter((e) => !OWN.has(e.type)), refs, tense, name, false, amounts));
  return cleared ? [...lines, [{ m: cleared }, W.differsCleared(tense)]] : lines;
};
/** A file's pages as the screen loads them: this route, by the Bill's reference; f=newer, its newer file's. */
/** text: the page text of the pages shown, whose words can be pointed at; a page without any has none (null). */
const pagesOf = (r: Rendered | null, ref: string, checksum: string | null, newer = false, text: readonly Page[] = []) =>
  r &&
  r.pages.map((p, i) => ({
    number: i + 1,
    src: `/bills/review/file/${encodeURIComponent(ref)}/${i + 1}?c=${(checksum ?? "").slice(0, 16)}${newer ? "&f=newer" : ""}`,
    width: p.width,
    height: p.height,
    words: text[i]?.words.length ? text[i]!.words.map((w, j) => ({ id: `${i + 1}-${j}`, text: w.text, rect: rectOf(w.quad, text[i]!) })) : null,
  }));

export function storeReview({ db, books, images, readings }: StoreDeps): BillReview & { file(actor: Actor, ref: string, page: number, newer?: boolean): Promise<{ bytes: Uint8Array; mime: string } | null> } {
  const visits = new Map<string, Visit>();

  async function rows(actor: Actor, where: { ids: string[] } | { refs: string[] }): Promise<Row[]> {
    const ids = "ids" in where ? where.ids : where.refs;
    if (!ids.length) return [];
    const found = await db
      .select({ billId: bills.id, expenseId: bills.expenseId, ref: bills.reference, paperlessId: bills.paperlessId, checksum: documents.checksum, version: documents.version, newer: documents.newer, reread: documents.reread, confirmed: bills.confirmedFields })
      .from(bills)
      .innerJoin(expenses, eq(expenses.id, bills.expenseId))
      .leftJoin(documents, and(eq(documents.paperlessId, bills.paperlessId), eq(documents.billId, bills.id)))
      .where(and(eq(expenses.claimantId, actor.claimantId), "ids" in where ? inArray(bills.id, ids) : inArray(bills.reference, ids)));
    const key = (r: Row) => ("ids" in where ? r.billId : r.ref);
    return ids.flatMap((id) => found.filter((r) => key(r) === id).slice(0, 1));
  }

  /**
   * The Bill as the screen sees it; null when Books no longer has it for this person. Its values and confirms are Books';
   * where each was found, the doubts and the choices come from the fold over its file's stored Readings (proposal).
   */
  async function view(actor: Actor, row: Row, marks: Map<FieldKey, Place> | undefined, ctx: { methods: Map<string, string>; newer: Map<string, NewerItem> }): Promise<{ bill: ReviewBill; held: Held; billId: string; proposal: InvoiceProposal | undefined; text: readonly Page[] } | null> {
    const r = await books.expense(actor, row.expenseId);
    if (!r.ok) return null;
    const e = r.expense;
    const b = e.bills.find((x) => x.id === row.billId);
    if (!b) return null;
    const values: Values = { total: b.amount, date: b.billDate, billNo: b.billNo, vendor: b.vendor, gstin: b.gstin };
    const confirmed = FIELD_KEYS.filter((k) => row.confirmed.includes(k));
    const reason = b.paidMoreReasonCounts ? b.paidMoreReason : null; // a reason for another Payment is asked again
    const held: Held = { values, confirmed, reason, differs: b.differs };
    // The part of the Payment this Bill stands for: what its other Bills (an order's still-expected rest) don't. So a
    // delivery's bill is judged against its own part, never "paid more" by the rest still to come.
    const part = minus(e.amount ?? zero, sum(e.bills.filter((x) => x.id !== b.id && !x.cancelReason).flatMap((x) => x.amount ?? [])));
    const pid = row.paperlessId;
    const rendered = pid === null ? null : await images.pages(pid, row.checksum, row.version);
    const text = (rendered?.text ?? []).slice(0, rendered?.pages.length); // only the pages shown: no box on a page not drawn
    // ponytail: the first invoice of a file only, as Intake logs it
    const proposal = pid === null ? undefined : foldFile({ readings: await readings.of(pid, actor.claimantId, row.checksum ?? undefined), pages: text, today: todayIn(DEFAULT_TIME_ZONE, new Date()), payment: e.paidOn ? { amount: part, date: e.paidOn } : null })[0];
    const read = readFields({ values, confirmed, required: (k) => !mayBeAbsent({ kind: b.kind }, k), differs: b.differs, proposal, pages: text });
    // a spot the Claimant marked on the bill this visit is where the value is, whatever was read
    const fields = Object.fromEntries(FIELD_KEYS.map((k) => [k, marks?.get(k) ? { ...read[k], box: marks.get(k)!, marked: true } : read[k]])) as Record<FieldKey, ReviewField>;
    const item = row.newer && !row.reread ? ctx.newer.get(row.billId) : undefined;
    const bill: ReviewBill = {
      ref: row.ref,
      expenseRef: e.reference,
      version: parseInt(createHash("sha256").update(JSON.stringify(held)).digest("hex").slice(0, 12), 16),
      invoiceOf: null, // ponytail: one Bill per file today; a file holding several Bills shows each whole
      payment: { amount: part, date: e.paidOn ?? "", method: (e.paymentMethodId && ctx.methods.get(e.paymentMethodId)) || "" },
      reading: row.reread ? "reading" : "ready", // the newer file chosen is being read
      pages: pagesOf(rendered, row.ref, row.checksum, false, text),
      sourceUrl: null,
      fields,
      confirmed: confirmed.length === FIELD_KEYS.length,
      reopened: false,
      reason,
      differs: b.differs,
      newer:
        item && row.newer && pid !== null
          ? { title: item.title, text: item.text, use: item.choices.length > 1 ? item.choices[0]! : null, keep: item.choices.at(-1)!, pages: pagesOf(await images.pages(pid, row.newer.checksum, row.newer.version), row.ref, row.newer.checksum, true) }
          : null,
    };
    return { bill, held, billId: row.billId, proposal, text };
  }

  const methodsOf = async (actor: Actor) => {
    const m = await books.paymentMethods(actor);
    return new Map(m.ok ? m.paymentMethods.map((x) => [x.id, x.label] as const) : []);
  };
  /** The person's own newer-file items (Books' words for each, by Bill): read only when one of these Bills has a newer file. */
  const newerOf = async (actor: Actor, any = true) => {
    const r = any ? await books.items(actor, new Date(), "own") : null;
    return new Map(r?.ok ? r.items.flatMap((i) => (i.rule === "newer_file" ? [[i.billId, i] as const] : [])) : []);
  };
  const views = async (actor: Actor, rs: Row[], v: Visit) => {
    const ctx = { methods: await methodsOf(actor), newer: await newerOf(actor, rs.some((r) => r.newer && !r.reread)) };
    return (await Promise.all(rs.map((r) => view(actor, r, v.marks.get(r.ref), ctx)))).filter((x) => x !== null);
  };

  /** The person's own Bills to check now, in Books' order (the one list Home counts); then those with a newer file to choose on (P13). */
  async function toCheckRefs(actor: Actor) {
    const home = await books.home(actor, "own");
    const ids = home.ok ? toCheckBills(home).map((b) => b.billId) : [];
    const newer = [...(await newerOf(actor)).keys()].filter((id) => !ids.includes(id));
    return (await rows(actor, { ids: [...ids, ...newer] })).map((r) => r.ref);
  }
  /** The visit by its id; one this process has not seen (a new load, or a restart since) is made under that id, its Bills rebuilt from the books. */
  async function visitOf(actor: Actor, id: string): Promise<Visit | null> {
    const v = visits.get(id);
    if (v) return v.claimantId === actor.claimantId ? v : null;
    const made: Visit = { claimantId: actor.claimantId, refs: await toCheckRefs(actor), steps: [], marks: new Map() };
    visits.set(id, made);
    while (visits.size > MAX_VISITS) visits.delete(visits.keys().next().value!);
    return made;
  }

  const snap = (b: ReviewBill): BillSnap => structuredClone({ ref: b.ref, fields: b.fields, confirmed: b.confirmed, reopened: b.reopened, reason: b.reason });

  /**
   * The Books commands that take a Bill from what it holds now back to `to` (an undo), run as one step: each changed value
   * set by one CorrectBill carrying the confirmed state it goes back to (and the reason, last, so the paid-more check sees
   * it), then the confirms of values that did not change, then "differs from the document" as it was. null: no reverse (a total typed where none was read; a bill date typed where none was read, which also set the delivery; a difference kept).
   */
  function restore(billId: string, now: Held, to: Held): AnyCommand[] | null {
    const changed = FIELD_KEYS.filter((k) => !same(now.values[k], to.values[k]));
    if (changed.some((k) => (k === "total" || k === "date") && to.values[k] === null)) return null;
    const out: AnyCommand[] = [false, true].flatMap((confirm) => {
      const keys = changed.filter((k) => to.confirmed.includes(k) === confirm);
      return keys.length ? [{ type: "CorrectBill" as const, billId, ...Object.fromEntries(keys.map((k) => [KEY[k], to.values[k]])), confirm }] : [];
    });
    if (now.reason !== to.reason) {
      const last = out.at(-1) as Extract<AnyCommand, { type: "CorrectBill" }> | undefined;
      if (last) out[out.length - 1] = { ...last, paidMoreReason: to.reason };
      else out.push({ type: "CorrectBill", billId, paidMoreReason: to.reason });
    }
    const kept = FIELD_KEYS.filter((k) => !changed.includes(k));
    const unconfirm = kept.filter((k) => now.confirmed.includes(k) && !to.confirmed.includes(k));
    const confirm = kept.filter((k) => !now.confirmed.includes(k) && to.confirmed.includes(k));
    if (unconfirm.length) out.push({ type: "UnconfirmFields", billId, fields: unconfirm as BillField[] });
    if (confirm.length) out.push({ type: "ConfirmFields", billId, fields: confirm as BillField[] });
    // "differs from the document": a value set back marks it, so it is cleared again where it was clear; nothing sets it alone
    if (!to.differs && (now.differs || changed.length)) out.push({ type: "ConfirmDiffers", billId });
    else if (to.differs && !now.differs && !changed.length) return null;
    return out;
  }

  const refusalOf = (r: { reason: string; field?: string }, field: FieldKey, newer = false): Refusal => {
    // Books' own refusals of a file choice: a sent claim, a file another of the person's bills holds, or a choice already made
    if (newer && (r.reason === "locked" || r.reason === "blocked_duplicate")) return { why: "newer-file", because: r.reason === "locked" ? "locked" : "same_file" };
    if (newer && r.reason === "invalid_transition") return { why: "newer-file", because: "chosen" };
    if (r.reason === "locked") return { why: "locked" };
    if (r.reason === "not_found") return { why: "gone" };
    if (r.field === "paidMoreReason") return { why: "reason" };
    if (r.reason === "validation" && r.field !== "fields" && r.field !== "field") return { why: "invalid", field, what: "value" };
    return { why: "invalid", field, what: "action" };
  };

  /** Home's path (previewThenExecute) for one step: its commands previewed, then run all or none with the preview's fingerprint. */
  async function run(actor: Actor, cmds: AnyCommand[], fingerprint: string | undefined, field: FieldKey, cleared: string | null = null) {
    const r = await previewThenExecute(books, actor, cmds, fingerprint, undefined, [], null, wordOf(cleared));
    if (r.state === "refused") return { kind: "refused", refused: refusalOf(r, field, cmds[0]?.type === "UseNewerFile" || cmds[0]?.type === "KeepFirstFile") } as const;
    if (r.state === "preview") return { kind: "preview", preview: { lines: r.lines as Line[], fingerprint: r.fingerprint } } as const;
    return { kind: "done", past: r.past as Line[] } as const;
  }

  return {
    /** One page of the person's own Bill's file, as rendered for review; null for anyone else's, or a page never rendered. */
    async file(actor, ref, page, newer = false) {
      const [row] = await rows(actor, { refs: [ref] });
      const checksum = newer ? row?.newer?.checksum : row?.checksum;
      return checksum ? images.page(checksum, page) : null;
    },

    async load(actor, visit) {
      const known = visit ? await visitOf(actor, visit) : null;
      if (visit && known) return { visit, bills: (await views(actor, await rows(actor, { refs: known.refs }), known)).map((x) => x.bill) };
      const id = randomUUID();
      const v = (await visitOf(actor, id))!;
      return { visit: id, bills: (await views(actor, await rows(actor, { refs: v.refs }), v)).map((x) => x.bill) };
    },

    async act(actor, input, fingerprint) {
      const cmd = parseCommand(input);
      if (!cmd) return malformed;
      const fp = typeof fingerprint === "string" ? fingerprint : undefined;
      if (cmd.type === "undo-last") return undoLast(actor, cmd.visit, cmd.steps, fp);
      const v = await visitOf(actor, cmd.visit);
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
      let undoable = true; // false: Books has no way back from it
      let cleared: string | null = null; // the Bill named when a difference it showed is cleared beside the edit
      /**
       * "differs from the document" cleared in the same step when no value is left that the document doesn't give; never
       * when nothing was read to compare with. Listed when the Bill showed it before (an edit's own mark, cleared at once, is no change).
       */
      const clears = (change: Partial<Values>): AnyCommand[] => {
        const after = { ...now.held.values, ...change };
        const moved = Object.entries(change).some(([k, x]) => !same(now.held.values[k as FieldKey], x));
        if (!(now.held.differs || moved) || differsAt(after, now.proposal, now.text)?.length !== 0) return [];
        if (now.held.differs) cleared = b.ref;
        return [{ type: "ConfirmDiffers", billId: now.billId }];
      };
      switch (cmd.type) {
        case "set": {
          const value = cmd.value;
          if (cmd.field === "total" ? !isMoney(value) || value.paise < 0 : typeof value !== "string" || !value.trim()) return bad("value");
          if (cmd.field === "date" && !validIso(value as string)) return bad("value");
          const typed = cmd.field === "gstin" ? asGstin(value as string) : typeof value === "string" ? value.trim() : value;
          if (typed === null) return bad("value");
          if (cmd.from === "page" && !b.pages?.some((p) => p.number === cmd.at.page)) return bad();
          // Round 2, item 2: on a confirmed Bill an edit is set, not confirmed: only that field waits again.
          cmds = [{ type: "CorrectBill", billId: now.billId, [KEY[cmd.field]]: typed, ...(b.confirmed ? { confirm: false } : {}) }, ...clears({ [cmd.field]: typed })];
          kind = cmd.from === "page" ? "from-page" : "edit";
          break;
        }
        case "pick": {
          // one of the values the bill prints (an ambiguous date's two readings): set and confirmed, never a difference
          const c = b.fields[cmd.field].candidates?.[cmd.choice - 1];
          if (!c) return bad();
          cmds = same(now.held.values[cmd.field], c.value) ? [{ type: "ConfirmFields", billId: now.billId, fields: [cmd.field] }] : [{ type: "CorrectBill", billId: now.billId, [KEY[cmd.field]]: c.value }, ...clears({ [cmd.field]: c.value })];
          kind = "field-confirm";
          break;
        }
        case "keep-value":
          if (!now.held.differs) return bad();
          cmds = [{ type: "ConfirmDiffers", billId: now.billId }];
          kind = "field-confirm";
          undoable = false; // the mark comes back only with a new edit
          break;
        case "use-newer":
        case "keep-first":
          cmds = [{ type: cmd.type === "use-newer" ? "UseNewerFile" : "KeepFirstFile", billId: now.billId }];
          kind = "field-confirm";
          undoable = false; // a file used is read, one kept first is set aside for good
          break;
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
          // The confirm's own step names what it confirmed; without one (another visit) there is no Undo.
          const last = v.steps.findLast((s) => s.billId === now.billId && s.step.entry.kind === "bill-confirm");
          if (!last) return refuse({ why: "nothing-to-undo" });
          cmds = restore(now.billId, now.held, { ...now.held, confirmed: last.before.confirmed })!; // values unchanged: always a reverse
          kind = "reopen";
          break;
        }
      }
      const r = await run(actor, cmds, fp, field, cleared);
      if (r.kind === "refused") return refuse(r.refused);
      if (r.kind === "preview") return { ok: true, preview: r.preview, bills: [b] };
      // Books has no way back past it: this Bill's earlier steps go, so no Undo is offered that Books would refuse as stale
      if (ENDS_UNDO.has(cmd.type)) v.steps = v.steps.filter((x) => x.billId !== now.billId);
      const after = (await views(actor, await rows(actor, { ids: [now.billId] }), v))[0]; // read again: the confirms moved
      if (!after) return { ok: false, refusal: { why: "gone" }, bills: [] };
      const lines = r.past.length ? { lines: r.past } : {};
      // Undo only where a reverse exists: a total typed where none was read has nothing to go back to.
      if (!undoable || !restore(now.billId, after.held, now.held)) return { ok: true, bills: [after.bill], ...lines };
      const step: HistoryStep = { entry: { kind, field: "field" in cmd ? cmd.field : null, ref: b.ref }, bills: [{ before: snap(b), after: snap(after.bill) }] };
      v.steps.push({ step, billId: now.billId, before: now.held, after: after.held });
      return { ok: true, bills: [after.bill], step, ...lines };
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
      const back = restore(id, cur.held, mine[0]!.before);
      if (!back) return refuse({ why: "nothing-to-undo" }); // never recorded: a step with no reverse is not a step
      cmds.push(...back);
    }
    const r = await run(actor, cmds, fingerprint, chosen[0]!.step.entry.field ?? "total");
    if (r.kind === "refused") return refuse(r.refused);
    if (r.kind === "preview") return { ok: true, preview: r.preview, bills: [] };
    stack.splice(stack.length - n, n);
    const after = await views(actor, await rows(actor, { ids }), v);
    return { ok: true, bills: after.map((x) => x.bill), undone: chosen.reverse().map((s) => s.step.entry), ...(r.past.length ? { lines: r.past } : {}) };
  }
}
