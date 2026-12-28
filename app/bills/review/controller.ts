// Bill review's controller: the comp's store functions (bench.html 681-845) that turn the Claimant's input into seam
// commands. Nothing changes a Bill until `act` answers. Its outside world comes in as Deps, so a test drives it whole.
import { parseDateText, validIso } from "@/src/dates/dates";
import { formatRupees, type Money, parseAmount } from "@/src/money/money";
import { type ActResult, ENDS_UNDO, FIELD_KEYS, type FieldKey, type HistoryStep, type Line, type Place, type Refusal, type ReviewBatch, type ReviewBill, type ReviewCommand } from "@/src/review/bill-review";
import { ALSO, plainAll } from "../../_shared/words";
import {
  asGstin,
  blockedReason,
  clamp,
  type Ctx,
  defaultStart,
  differsUnnamed,
  hasText,
  nothingLeft,
  type Focus,
  isStop,
  overLimit,
  paidMore,
  type Pending,
  reasonOnly,
  sameValue,
  stops,
} from "@/src/review/state";
import { arrival, BILL_LIMIT_TEXT, blockedText, shown, valueText } from "./text";
import * as W from "./words";

export type Toast = { text: string; t: number; ref: string };
/** The screen's store, shaped like the comp's S (line 681). */
export type Store = {
  bills: ReviewBill[];
  visit: string;
  idx: number;
  done: boolean;
  focus: Focus | null;
  hover: FieldKey | null;
  editing: FieldKey | null;
  locating: FieldKey | null;
  zoom: "field" | "page";
  status: string;
  /** The status, when it is the open editor's value being refused; the editor is marked invalid only for this. */
  editError: string;
  statusN: number;
  /** "Total is now/no longer over …" for the last answer that moved a Bill across the Bill limit; spoken only. */
  limitCrossed: string;
  /** Counts those answers, so each crossing is said once, and a repeat is said again. */
  limitCrossedN: number;
  arrive: string;
  steps: HistoryStep[]; // this visit's, oldest first
  pending: Pending | null;
  toast: Toast | null;
  help: boolean;
  viewOpen: boolean;
  openedByLoc: boolean;
  singleKeys: boolean;
  busy: boolean;
  undoDialog: { n: number; back: Focus | null } | null;
  /** "This also happens" (round 2, Home's block): a command whose preview listed other changes waits here for Go ahead.
   *  field: the field whose action asked (null: the bill's own, in the foot); back: where Cancel puts focus. */
  asking: Asking | null;
  reason: string;
  tick: number;
};


type Ok = Extract<ActResult, { ok: true }>;
type No = Extract<ActResult, { ok: false }>;
export type Asking = { cmd: ReviewCommand; field: FieldKey | null; lines: readonly Line[]; fingerprint: string; then(r: Ok): void; refused?(r: No): boolean };

export const SINGLE_KEYS_STORAGE = "dues.review.singleKeys"; // Q13: remembered on this device
export const NAV: FieldKey[] = ["vendor", "total", "date", "billNo", "gstin"];

/** What the controller needs from outside: the two actions, the live region, the layout, the address bar. */
export type Deps = {
  /** fingerprint: a preview's, brought back by Go ahead. */
  act(cmd: ReviewCommand, fingerprint?: string): Promise<ActResult>;
  reload(visit: string): Promise<ReviewBatch>;
  say(t: string): void;
  phone(): boolean;
  /** The bill on the bench goes into the address (?bill=), replacing the entry. */
  showBill(ref: string): void;
};

export const refusalText = (r: Refusal) => {
  switch (r.why) {
    case "stops":
      return W.toCheck(r.count);
    case "unseen":
      return W.UNSEEN;
    case "reading":
      return W.READING;
    case "reason":
      return W.PAID.first;
    case "invalid":
      return r.what === "value" ? W.NOT_VALID[r.field] : W.cantDo(r.field);
    case "malformed":
      return W.STATUS.failed;
    case "nothing-to-undo":
      return W.STATUS.nothingToUndo;
    case "stale":
      return W.STATUS.stale;
    case "locked":
    case "gone":
      return W.STATUS.locked;
    case "newer-file":
      return r.because === "locked" ? W.NEWER.locked : r.because === "chosen" ? W.NEWER.chosen : W.NEWER.sameFile;
  }
};

export function initial(batch: ReviewBatch, start: string | null): Store {
  const bills = [...batch.bills];
  const i = Math.max(0, bills.findIndex((b) => b.ref === start));
  const ctx = { bills };
  const s: Store = {
    bills, visit: batch.visit, idx: i, done: bills.every(nothingLeft), focus: null, hover: null, editing: null, locating: null, zoom: "field",
    status: "", editError: "", statusN: 0, limitCrossed: "", limitCrossedN: 0, arrive: "", steps: [], pending: null, toast: null, help: false, viewOpen: false, openedByLoc: false, singleKeys: true,
    busy: false, undoDialog: null, asking: null, reason: "bill", tick: 0,
  };
  const b = bills[i];
  s.focus = defaultStart(b, ctx);
  if (!b.fields.total.confirmed && b.reading !== "ready") {
    s.focus = "total";
    if (b.reading === "failed") s.editing = "total";
  }
  s.arrive = s.done ? "" : arrival(b, ctx);
  return s;
}

/** This visit's steps, oldest first. An open "Page and reader disagree" choice is the newest: nothing is recorded for
 *  it, so its row has its name and no change line, and undoing it sends nothing (build spec, "pending"). */
export function undoList(s: Store): HistoryStep[] {
  return s.pending ? [...s.steps, { entry: { kind: "from-page", field: s.pending.key, ref: s.pending.ref }, bills: [] }] : s.steps;
}
export const canUndo = (s: Store) => undoList(s).length > 0;

/** R3-8: what the one status line says now, and what is then heard. On the end screen only a new status is said
 *  ("Nothing to undo", a refused undo): the end says its own words on arrival, and no toast or arrival talks over them. */
export function heard(seen: W.Heard, s: Store): { text: string; seen: W.Heard } {
  const now = { s: s.statusN, t: s.toast?.t, a: s.arrive, limitCrossedN: s.limitCrossedN };
  const text = s.done ? W.spoken(seen, { s: s.statusN, t: seen.t, a: seen.a, status: s.status }) : W.spoken(seen, { ...now, status: s.status, toast: s.toast?.text, limitCrossed: s.limitCrossed });
  return { text, seen: now };
}

/** The controller: the comp's store functions (681-845), each Bill change sent through `act` and applied on its answer. */
export function controller(get: () => Store, put: (s: Store) => void, h: Deps) {
  const emit = (patch: Partial<Store>, reason = "change") => {
    const o = get();
    const n = { ...o, ...patch, reason, tick: o.tick + 1 };
    if (patch.status) n.statusN = o.statusN + 1; // R3-8: every non-empty status is counted, so a repeat is said again
    if (("status" in patch || "editing" in patch || "focus" in patch || "locating" in patch) && !("editError" in patch)) n.editError = ""; // any other status, or opening, closing or leaving a field, is not the editor's error
    put(n);
  };
  const cur = () => get().bills[get().idx];
  const ctx = (): Ctx => ({ bills: get().bills, pending: get().pending });
  const merge = (bills: readonly ReviewBill[]) => get().bills.map((b) => bills.find((x) => x.ref === b.ref) ?? b);

  /** On arrival at a Bill: its first stop, or the primary; a reading bill opens on its total (comp 759-761, 1342-1343). */
  function opened(i: number, base: Partial<Store> = {}): Partial<Store> {
    const s = { ...get(), ...base };
    const n = clamp(i, 0, s.bills.length - 1);
    const old = s.bills[s.idx];
    const pending = old?.confirmed && n !== s.idx ? null : s.pending; // R6-1: no confirmed bill keeps an open choice
    const b = s.bills[n];
    const c = { bills: s.bills, pending };
    let focus: Focus = defaultStart(b, c);
    let editing: FieldKey | null = null;
    if (!b.fields.total.confirmed && b.reading !== "ready") {
      focus = "total";
      if (b.reading === "failed") editing = "total";
    }
    h.showBill(b.ref);
    return {
      ...base, idx: n, pending, focus, editing, locating: null, zoom: "field", status: "", viewOpen: false, openedByLoc: false, asking: null,
      toast: s.toast?.ref === b.ref ? null : s.toast, // R5-5: one Undo per bill
      arrive: arrival(b, c),
    };
  }
  const openBill = (i: number, extra: Partial<Store> = {}) => emit({ ...opened(i), ...extra, done: false }, "bill");

  /** Sends one command; on `ok` the Bills are merged and `then` runs; a refusal shows what is recorded and says why. */
  async function send(cmd: ReviewCommand, then: (r: Ok) => void, refused?: (r: No) => boolean, fingerprint?: string) {
    if (get().busy || get().asking) return; // an open "This also happens" is answered first: Go ahead or Cancel
    emit({ busy: true }, "none");
    let r: ActResult;
    try {
      r = await h.act(cmd, fingerprint);
      // As Home sends (home.tsx send): a preview with nothing else in it runs at once with its fingerprint.
      if (r.ok && r.preview && !r.preview.lines.length) r = await h.act(cmd, r.preview.fingerprint);
    } catch {
      try {
        const batch = await h.reload(get().visit);
        emit({ busy: false, bills: [...batch.bills], status: W.STATUS.failed, undoDialog: null, editing: null, locating: null });
      } catch {
        emit({ busy: false, status: W.STATUS.failed, undoDialog: null });
      }
      return;
    }
    // the Bill limit is judged on the Bills the answer changed, not the one on screen now (the user may have moved on)
    const before = get().bills;
    const crossed = before.filter((was) => {
      const b = r.bills.find((x) => x.ref === was.ref);
      return b && overLimit(was) !== overLimit(b);
    }); // batch order
    const nowOver = new Set(crossed.filter((b) => !overLimit(b)).map((b) => b.ref));
    const arriveBefore = get().arrive;
    emit({ busy: false, bills: merge(r.bills) }, "none");
    if (r.ok && r.preview) {
      // round 2: it also changes other money; nothing ran. Home's block opens under the action, Go ahead focused.
      const field = "field" in cmd ? cmd.field : null;
      emit({ asking: { cmd, field, lines: r.preview.lines, fingerprint: r.preview.fingerprint, then, refused }, undoDialog: null }, "ask");
      h.say(`${ALSO}: ${plainAll(r.preview.lines)}`);
      return;
    }
    if (r.ok) {
      if (r.step) emit({ steps: [...get().steps, r.step] }, "none");
      // Books has no way back past it: that Bill's earlier steps, and its toast's Undo, go (as the store drops them)
      if (ENDS_UNDO.has(cmd.type) && "ref" in cmd) emit({ steps: get().steps.filter((x) => x.entry.ref !== cmd.ref), toast: get().toast?.ref === cmd.ref ? null : get().toast }, "none");
      then(r);
      // what else it changed, in the past tense, after what the step itself says
      if (r.lines?.length) emit({ status: [get().status.replace(/[^.]$/, "$&."), plainAll(r.lines)].filter(Boolean).join(" ") });
    } else if (!refused?.(r)) emit({ status: refusalText(r.refusal), editing: get().editing, ...(r.refusal.why === "stops" || r.refusal.why === "reason" ? { focus: stops(cur(), ctx())[0] ?? "total", zoom: "field" as const } : {}) });
    let said = "";
    if (crossed.length > 1) {
      const refs = crossed.map((b) => b.ref);
      said = W.LIMIT_WORDS.crossedN([refs.filter((x) => nowOver.has(x)), refs.filter((x) => !nowOver.has(x))], BILL_LIMIT_TEXT);
    } else if (crossed.length) {
      const ref = crossed[0].ref;
      const over = nowOver.has(ref);
      const onScreen = cur().ref === ref;
      // arriving at that Bill already ends "…, over ₹10,000.00": not said twice
      if (!(over && onScreen && get().arrive !== arriveBefore)) said = W.LIMIT_WORDS.crossed(over, BILL_LIMIT_TEXT, onScreen ? undefined : ref);
    }
    if (said) emit({ limitCrossed: said, limitCrossedN: get().limitCrossedN + 1 }, "none");
  }
  const on = (b: ReviewBill) => ({ ref: b.ref, version: b.version, visit: get().visit });
  /** After a change: the next stop, else the primary; a confirmed Bill that changed is back to review (ADR 0009 rule 1). */
  function afterChange(wasConfirmed: boolean, status = ""): Partial<Store> {
    const b = cur();
    const reopened = wasConfirmed && !b.confirmed;
    return {
      focus: stops(b, ctx())[0] ?? "confirm",
      zoom: "field",
      status: reopened && !status ? W.STATUS.reopened : status,
      toast: reopened && get().toast?.ref === b.ref ? null : get().toast,
    };
  }

  const c = {
    cur,
    ctx,
    emit,
    openBill,
    setFocus(k: Focus) {
      const s = get();
      if (s.focus === k) return;
      emit({ focus: k, locating: null, editing: s.editing && s.editing !== k ? null : s.editing, zoom: "field", status: "" }, "focus");
    },
    setHover(k: FieldKey | null) {
      if (get().hover !== k) emit({ hover: k }, "hover");
    },
    confirmField(k: FieldKey, choice: number) {
      const b = cur();
      const f = b.fields[k];
      const p = get().pending?.ref === b.ref && get().pending?.key === k ? get().pending! : null;
      const was = b.confirmed;
      if (f.candidates && !f.confirmed) return send({ type: "pick", ...on(b), field: k, choice: choice || 1 }, () => emit(afterChange(was)));
      if (p) {
        if (choice === 2) return send({ type: "confirm-field", ...on(b), field: k }, () => emit({ pending: null, ...afterChange(was) }));
        return send({ type: "set", ...on(b), field: k, value: p.value, from: "page", at: p.at }, () => emit({ pending: null, ...afterChange(was) }));
      }
      return send({ type: "confirm-field", ...on(b), field: k }, () => emit(afterChange(was)));
    },
    confirmBill() {
      const b = cur();
      const why = blockedReason(b);
      if (why) return emit({ status: blockedText(why) });
      const st = stops(b, ctx());
      if (st.length) return emit({ focus: st[0], zoom: "field", status: W.toCheck(st.length) }, "focus");
      // S4: what is claimed is not the figure on screen, so the toast names it after, as the primary did before
      const claim = paidMore(b, ctx().bills) ? formatRupees(b.payment.amount) : undefined;
      send({ type: "confirm-bill", ...on(b) }, () => {
        emit({ toast: { text: W.confirmedToast(b.ref, claim), t: Date.now(), ref: b.ref } }, "none");
        c.advance();
      });
    },
    /** D3(4): the toast's Undo names its Bill, so a later step on another Bill is never the one undone. */
    undoConfirm(ref?: string) {
      const i = ref ? get().bills.findIndex((x) => x.ref === ref) : get().idx;
      const b = get().bills[i];
      if (!b?.confirmed) return;
      send({ type: "undo-confirm", ...on(b) }, () => {
        if (ref) openBill(i, { toast: null, status: W.STATUS.confirmUndone });
        else emit({ toast: null, focus: defaultStart(cur(), ctx()), zoom: "field", status: W.STATUS.confirmUndone });
      });
    },
    advance() {
      const s = get();
      const n = s.bills.length;
      for (let j = 1; j <= n; j++) {
        const i = (s.idx + j) % n;
        if (!nothingLeft(s.bills[i])) return openBill(i, { toast: s.toast });
      }
      emit({ done: true, status: "", editing: null, locating: null }, "bill");
    },
    doPrimary() {
      const s = get();
      if (s.locating) return c.endLocate();
      if (s.done) return;
      const b = cur();
      // a newer file waits for its choice: the primary takes focus there (the shell moves it on "newer"), never on past it
      if (b.confirmed && !stops(b, ctx()).length) return b.newer ? emit({ status: "" }, "newer") : c.advance();
      const why = blockedReason(b);
      if (why) return emit({ status: blockedText(why) });
      const k = s.focus;
      // S4: where the primary says "Say why you paid more" (text.ts primaryInfo), Enter puts the caret in the reason's field
      const askFirst = reasonOnly(b, ctx());
      if (k && k !== "confirm" && isStop(b, k, ctx())) {
        if (k === "total" && askFirst) return c.askWhy();
        const f = b.fields[k];
        if (f.state === "missing") return emit({ editing: k }, "edit");
        return c.confirmField(k, f.candidates || s.pending ? 1 : 0);
      }
      if (askFirst && stops(b, ctx())[0] === "total") return c.askWhy();
      c.confirmBill();
    },
    /** S4: the caret goes into the reason's field (the shell moves it on "why"). */
    askWhy() {
      emit({ focus: "total", editing: null, zoom: "field", status: "" }, "why");
    },
    /** S4: an empty answer, or the one already saved, sends nothing, as the text fields do. */
    saveReason(raw: string) {
      const b = cur();
      const reason = raw.trim();
      if (!reason || reason === b.reason) return;
      const was = b.confirmed;
      send({ type: "reason", ...on(b), reason }, () => emit(afterChange(was)));
    },
    /** Keep: the values that differ from the document are the ones kept (Books' ConfirmDiffers); focus stays on the field. */
    keepValue() {
      const b = cur();
      const off = FIELD_KEYS.filter((k) => b.fields[k].differs);
      if (off.length) send({ type: "keep-value", ...on(b) }, () => emit({ focus: off[0], status: W.kept(off.map((k) => [valueText(b, k) ?? "", W.NAMES_LOWER[k]] as const)) }));
      else if (differsUnnamed(b)) send({ type: "keep-value", ...on(b) }, () => emit({ status: W.UNNAMED.kept(b.ref) }));
    },
    /** A newer file (P13): Use it (Dues reads it; the bill waits, so focus goes to its total), or keep the first. */
    useNewer() {
      const b = cur();
      if (!b.newer?.use) return;
      send({ type: "use-newer", ...on(b) }, () => emit({ focus: "total", zoom: "field", status: W.NEWER.used(b.ref) }));
    },
    keepFirst() {
      const b = cur();
      if (!b.newer) return;
      send({ type: "keep-first", ...on(b) }, () => emit({ focus: defaultStart(cur(), ctx()), zoom: "field", status: W.NEWER.kept(b.ref) }));
    },
    startEdit(k: FieldKey) {
      if (cur().reading === "reading" && k !== "total") return;
      emit({ editing: k, focus: k, zoom: "field", status: "" }, "edit");
    },
    cancelEdit() {
      emit({ editing: null, status: "", asking: null });
    },
    /** Every input path runs the same validators (comp 812-821). */
    commitEdit(k: FieldKey, raw: string) {
      const b = cur();
      let v: Money | string;
      if (k === "total") {
        const m = parseAmount(raw);
        if (!m) return emit({ status: W.STATUS.badAmount, editError: W.STATUS.badAmount }, "edit");
        v = m;
      } else if (k === "date") {
        if (!validIso(raw)) return emit({ status: W.STATUS.pickDate, editError: W.STATUS.pickDate }, "edit");
        v = raw;
      } else {
        v = raw.trim();
        if (!v) return c.cancelEdit();
        if (k === "gstin") {
          const g = asGstin(v);
          if (!g) return emit({ status: W.NOT_VALID.gstin, editError: W.NOT_VALID.gstin }, "edit");
          v = g;
        }
      }
      const was = b.confirmed;
      send(
        { type: "set", ...on(b), field: k, value: v, from: "typed" },
        () => emit({ editing: null, pending: get().pending?.ref === b.ref && get().pending?.key === k ? null : get().pending, ...afterChange(was) }),
        (r) => {
          const t = refusalText(r.refusal);
          emit({ status: t, editError: r.refusal.why === "invalid" && r.refusal.what === "value" ? t : "" }, "edit");
          return true;
        },
      );
    },
    notOnBill(k: FieldKey) {
      const b = cur();
      const f = b.fields[k];
      if (f.state !== "missing" || f.required) return;
      send({ type: "absent", ...on(b), field: k }, () => emit({ focus: stops(cur(), ctx())[0] ?? "confirm", status: "" }));
    },
    pick(k: FieldKey, n: number) {
      const f = cur().fields[k];
      const p = get().pending?.ref === cur().ref && get().pending?.key === k;
      if ((f.candidates && !f.confirmed && f.candidates[n - 1]) || (p && (n === 1 || n === 2))) c.confirmField(k, n);
    },
    startLocate(k: FieldKey) {
      if (!cur().pages) return;
      const phone = h.phone();
      const viewOpen = phone && hasText(cur()) ? true : get().viewOpen;
      emit({ locating: k, focus: k, editing: null, zoom: "page", viewOpen, openedByLoc: phone && !get().viewOpen && viewOpen }, "locate");
    },
    endLocate(extra: Partial<Store> = {}) {
      const s = get();
      if (!s.locating) return;
      emit({ locating: null, viewOpen: s.openedByLoc ? false : s.viewOpen, openedByLoc: false, ...extra }, "locate");
    },
    /** Pointing: text from the page's words, or only a region where there are none (comp 829-839). */
    finishLocate(k: FieldKey, text: string | null, at: Place) {
      const b = cur();
      const f = b.fields[k];
      const was = b.confirmed;
      c.endLocate({ zoom: "field" });
      if (text === null) return send({ type: "mark", ...on(b), field: k, at }, () => emit({ ...afterChange(was, ""), focus: get().focus, status: was && !cur().confirmed ? W.STATUS.reopened : W.STATUS.marked }));
      const v: Money | string | null = k === "total" ? parseAmount(text) : k === "date" ? parseDateText(text) : k === "gstin" ? asGstin(text) : text.trim() || null;
      if (v === null) return emit({ status: W.NOT_VALID[k] });
      if (f.value === null || sameValue(f.value, v))
        return send({ type: "set", ...on(b), field: k, value: v, from: "page", at }, () => {
          const s = afterChange(was);
          emit({ ...s, status: W.setFromPage(k, valueText(cur(), k) ?? "", was) }); // R6-3: say what was taken
        });
      emit({ pending: { ref: b.ref, key: k, value: v, text: shown(k, v), at, readerText: valueText(b, k) ?? "" }, focus: k, status: W.STATUS.disagree, zoom: "field" });
    },
    go(d: number) {
      const s = get();
      const i = clamp(s.idx + d, 0, s.bills.length - 1);
      if (i === s.idx && !s.done) return;
      openBill(i);
    },
    skip() {
      const s = get();
      const b = cur();
      for (let j = 1; j < s.bills.length; j++) {
        const i = (s.idx + j) % s.bills.length;
        if (!nothingLeft(s.bills[i])) return emit({ ...opened(i), status: W.skipped(b.ref), done: false }, "bill");
      }
    },

    // ---------- the undo history ----------
    historyOpen() {
      const s = get();
      if (s.undoDialog) return;
      if (!canUndo(s)) return emit({ status: W.STATUS.nothingToUndo });
      emit({ undoDialog: { n: 1, back: s.focus } }, "none");
    },
    historyChoose(n: number) {
      const s = get();
      if (s.undoDialog && n !== s.undoDialog.n) emit({ undoDialog: { ...s.undoDialog, n: clamp(n, 1, undoList(s).length) } }, "none");
    },
    historyClose() {
      emit({ undoDialog: null }, "focus-back");
    },
    historyApply() {
      const s = get();
      if (!s.undoDialog || s.busy) return;
      const list = undoList(s);
      const n = Math.min(s.undoDialog.n, list.length);
      const chosen = list.slice(-n);
      const status = n === 1 ? W.undone(W.stepName(chosen[n - 1].entry)) : W.undoneN(n);
      const recorded = s.pending ? n - 1 : n; // the open choice was never recorded
      if (!recorded) {
        // only the open choice: back to its Bill, which loses it and its toast; nothing was recorded, so nothing is sent
        // its Bill's toast goes with it (opened() drops it); another Bill's stays. A reload that lost the Bill: stay put.
        const i = s.bills.findIndex((b) => b.ref === s.pending!.ref);
        if (i === s.idx || i < 0) return emit({ pending: null, undoDialog: null, status }, "focus-back");
        return openBill(i, { pending: null, undoDialog: null, status });
      }
      send(
        { type: "undo-last", visit: s.visit, steps: recorded },
        () => {
          const oldest = chosen[0].bills[0].before.ref;
          const i = get().bills.findIndex((b) => b.ref === oldest);
          emit({ steps: get().steps.slice(0, -recorded), undoDialog: null, pending: null }, "none");
          openBill(Math.max(0, i), { toast: null, status });
        },
        (r) => {
          // nothing was undone: the screen shows what is recorded and lets its steps go
          emit({ undoDialog: null, steps: [], pending: null, status: refusalText(r.refusal) });
          return true;
        },
      );
    },
    /** Go ahead: the same command again with its preview's fingerprint; it runs only if the books still preview the same. */
    goAhead() {
      const a = get().asking;
      if (!a || get().busy) return;
      emit({ asking: null }, "none");
      send(a.cmd, a.then, a.refused, a.fingerprint);
    },
    /** Cancel or Esc: nothing runs; focus goes back to the field (or the primary) that asked. */
    cancelAsk() {
      const a = get().asking;
      if (!a) return;
      emit({ asking: null, status: "", focus: a.field ?? get().focus ?? "confirm" }, "ask-back");
    },
    say: h.say,
  };
  return c;
}
export type Controller = ReturnType<typeof controller>;
