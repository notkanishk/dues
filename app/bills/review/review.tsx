"use client";

// Bill review's shell: the store (one reducer shaped like the comp's S, line 681), the controller that turns the
// Claimant's input into seam commands, global keys, the bar, the laptop and phone layouts, the end of the batch, the
// toast, the Keys dialog, the Ledger and the one live region. Nothing changes a Bill until `act` answers.
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from "react";
import type { Money } from "@/src/money/money";
import type { ActResult, FieldKey, HistoryStep, Place, Refusal, ReviewBatch, ReviewBill, ReviewCommand } from "@/src/review/bill-review";
import {
  arrival,
  asGstin,
  blockedReason,
  blockedText,
  type Ctx,
  defaultStart,
  type Focus,
  isStop,
  parseAmount,
  parseDateText,
  type Pending,
  payRel,
  sameValue,
  shown,
  stops,
  validIso,
  valueText,
  worst,
} from "@/src/review/state";
import { act, reload } from "./actions";
import { Room, Tube, benchModel, useBench } from "./bench";
import { Docket } from "./docket";
import { Ledger } from "./ledger";
import { Brand, Chevron, Glyph, Mark } from "./marks";
import { clamp, drawLeader, hasText, useLeader, useViewer, type ViewHooks, type Viewer, type ViewState } from "./page-view";
import { Column, Foot, Rail, type UI } from "./rail";
import * as W from "./words";

type Toast = { text: string; t: number; ref: string };
type S = {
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
  statusN: number;
  arrive: string;
  steps: HistoryStep[]; // this visit's, oldest first
  pending: Pending | null;
  toast: Toast | null;
  help: boolean;
  viewOpen: boolean;
  openedByLoc: boolean;
  singleKeys: boolean;
  busy: boolean;
  ledger: { n: number; back: Focus | null } | null;
  reason: string;
  tick: number;
};

const SK = "dues.review.singleKeys"; // Q13: remembered on this device
const NAV: FieldKey[] = ["vendor", "total", "date", "billNo", "gstin"];
const phoneQ = "(max-width: 719px)";
const subPhone = (f: () => void) => {
  const m = matchMedia(phoneQ);
  m.addEventListener("change", f);
  return () => m.removeEventListener("change", f);
};
const usePhone = () => useSyncExternalStore(subPhone, () => matchMedia(phoneQ).matches, () => false);

const refusalText = (r: Refusal) => {
  switch (r.why) {
    case "stops":
      return W.toCheck(r.count);
    case "unseen":
      return W.UNSEEN;
    case "reading":
      return W.READING;
    case "invalid":
      return r.field === "total" ? W.STATUS.notAmount : r.field === "date" ? W.STATUS.notDate : r.field === "gstin" ? W.STATUS.notGstin : W.STATUS.nothing;
    case "nothing-to-undo":
      return W.STATUS.nothingToUndo;
    case "stale":
      return W.STATUS.stale;
    case "locked":
    case "gone":
      return W.STATUS.locked;
  }
};

function initial(batch: ReviewBatch, start: string | null): S {
  const bills = [...batch.bills];
  const i = Math.max(0, bills.findIndex((b) => b.ref === start));
  const ctx = { bills };
  const s: S = {
    bills, visit: batch.visit, idx: i, done: bills.every((b) => b.confirmed), focus: null, hover: null, editing: null, locating: null, zoom: "field",
    status: "", statusN: 0, arrive: "", steps: [], pending: null, toast: null, help: false, viewOpen: false, openedByLoc: false, singleKeys: true,
    busy: false, ledger: null, reason: "bill", tick: 0,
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

/** The controller: the comp's store functions (681-845), each Bill change sent through `act` and applied on its answer. */
function controller(get: () => S, put: (s: S) => void, h: { say(t: string): void; vw(): Viewer | null; phone(): boolean }) {
  const emit = (patch: Partial<S>, reason = "change") => {
    const o = get();
    const n = { ...o, ...patch, reason, tick: o.tick + 1 };
    if (patch.status) n.statusN = o.statusN + 1; // R3-8: every non-empty status is counted, so a repeat is said again
    put(n);
  };
  const cur = () => get().bills[get().idx];
  const ctx = (): Ctx => ({ bills: get().bills, pending: get().pending });
  const merge = (bills: readonly ReviewBill[]) => get().bills.map((b) => bills.find((x) => x.ref === b.ref) ?? b);

  /** On arrival at a Bill: its first stop, or the primary; a reading bill opens on its total (comp 759-761, 1342-1343). */
  function opened(i: number, base: Partial<S> = {}): Partial<S> {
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
    const u = new URL(location.href);
    u.searchParams.set("bill", b.ref);
    history.replaceState(history.state, "", u);
    return {
      ...base, idx: n, pending, focus, editing, locating: null, zoom: "field", status: "", viewOpen: false, openedByLoc: false,
      toast: s.toast?.ref === b.ref ? null : s.toast, // R5-5: one Undo per bill
      arrive: arrival(b, c),
    };
  }
  const openBill = (i: number, extra: Partial<S> = {}) => emit({ ...opened(i), ...extra, done: false }, "bill");

  /** Sends one command; on `ok` the Bills are merged and `then` runs; a refusal shows what is recorded and says why. */
  async function send(cmd: ReviewCommand, then: (r: Extract<ActResult, { ok: true }>) => void, refused?: (r: Extract<ActResult, { ok: false }>) => boolean) {
    if (get().busy) return;
    emit({ busy: true }, "none");
    let r: ActResult;
    try {
      r = await act(cmd);
    } catch {
      try {
        const batch = await reload(get().visit);
        emit({ busy: false, bills: [...batch.bills], status: W.STATUS.failed, ledger: null, editing: null, locating: null });
      } catch {
        emit({ busy: false, status: W.STATUS.failed, ledger: null });
      }
      return;
    }
    emit({ busy: false, bills: merge(r.bills) }, "none");
    if (r.ok) {
      if (r.step) emit({ steps: [...get().steps, r.step] }, "none");
      then(r);
    } else if (!refused?.(r)) emit({ status: refusalText(r.refusal), editing: get().editing, ...(r.refusal.why === "stops" ? { focus: stops(cur(), ctx())[0], zoom: "field" as const } : {}) });
  }
  const on = (b: ReviewBill) => ({ ref: b.ref, version: b.version, visit: get().visit });
  /** After a change: the next stop, else the primary; a confirmed Bill that changed is back to review (ADR 0009 rule 1). */
  function settled(wasConfirmed: boolean, status = ""): Partial<S> {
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
      if (f.candidates && !f.confirmed) return send({ type: "pick", ...on(b), field: k, choice: choice || 1 }, () => emit(settled(was)));
      if (p) {
        if (choice === 2) return send({ type: "confirm-field", ...on(b), field: k }, () => emit({ pending: null, ...settled(was) }));
        return send({ type: "set", ...on(b), field: k, value: p.value, from: "page", at: p.at }, () => emit({ pending: null, ...settled(was) }));
      }
      return send({ type: "confirm-field", ...on(b), field: k }, () => emit(settled(was)));
    },
    confirmBill() {
      const b = cur();
      const why = blockedReason(b);
      if (why) return emit({ status: blockedText(why) });
      const st = stops(b, ctx());
      if (st.length) return emit({ focus: st[0], zoom: "field", status: W.toCheck(st.length) }, "focus");
      send({ type: "confirm-bill", ...on(b) }, () => {
        emit({ toast: { text: W.confirmedToast(b.ref), t: Date.now(), ref: b.ref } }, "none");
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
        if (!s.bills[i].confirmed) return openBill(i, { toast: s.toast });
      }
      emit({ done: true, status: "", editing: null, locating: null }, "bill");
    },
    doPrimary() {
      const s = get();
      if (s.locating) return c.endLocate();
      if (s.done) return;
      const b = cur();
      if (b.confirmed && !stops(b, ctx()).length) return c.advance();
      const why = blockedReason(b);
      if (why) return emit({ status: blockedText(why) });
      const k = s.focus;
      if (k && k !== "confirm" && isStop(b, k, ctx())) {
        const f = b.fields[k];
        if (f.state === "missing") return emit({ editing: k }, "edit");
        return c.confirmField(k, f.candidates || s.pending ? 1 : 0);
      }
      c.confirmBill();
    },
    startEdit(k: FieldKey) {
      if (cur().reading === "reading" && k !== "total") return;
      emit({ editing: k, focus: k, zoom: "field" }, "edit");
    },
    cancelEdit() {
      emit({ editing: null, status: "" });
    },
    /** Every input path runs the same validators (comp 812-821). */
    commitEdit(k: FieldKey, raw: string) {
      const b = cur();
      let v: Money | string;
      if (k === "total") {
        const m = parseAmount(raw);
        if (!m) return emit({ status: W.STATUS.badAmount }, "edit");
        v = m;
      } else if (k === "date") {
        if (!validIso(raw)) return emit({ status: W.STATUS.pickDate }, "edit");
        v = raw;
      } else {
        v = raw.trim();
        if (!v) return c.cancelEdit();
      }
      const was = b.confirmed;
      send(
        { type: "set", ...on(b), field: k, value: v, from: "typed" },
        () => emit({ editing: null, pending: get().pending?.ref === b.ref && get().pending?.key === k ? null : get().pending, ...settled(was) }),
        (r) => {
          emit({ status: refusalText(r.refusal) }, "edit");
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
    endLocate(extra: Partial<S> = {}) {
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
      if (text === null) return send({ type: "mark", ...on(b), field: k, at }, () => emit({ ...settled(was, ""), focus: get().focus, status: was && !cur().confirmed ? W.STATUS.reopened : W.STATUS.marked }));
      const v: Money | string | null = k === "total" ? parseAmount(text) : k === "date" ? parseDateText(text) : k === "gstin" ? asGstin(text) : text.trim() || null;
      if (v === null) return emit({ status: k === "total" ? W.STATUS.notAmount : k === "date" ? W.STATUS.notDate : k === "gstin" ? W.STATUS.notGstin : W.STATUS.nothing });
      if (f.value === null || sameValue(f.value, v))
        return send({ type: "set", ...on(b), field: k, value: v, from: "page", at }, () => {
          const s = settled(was);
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
        if (!s.bills[i].confirmed) return emit({ ...opened(i), status: W.skipped(b.ref), done: false }, "bill");
      }
    },

    // ---------- the Ledger ----------
    ledgerOpen() {
      const s = get();
      if (s.ledger) return;
      if (!s.steps.length) return emit({ status: W.STATUS.nothingToUndo });
      emit({ ledger: { n: 1, back: s.focus } }, "none");
    },
    ledgerChoose(n: number) {
      const s = get();
      if (s.ledger && n !== s.ledger.n) emit({ ledger: { ...s.ledger, n: clamp(n, 1, s.steps.length) } }, "none");
    },
    ledgerClose() {
      emit({ ledger: null }, "focus-back");
    },
    ledgerApply() {
      const s = get();
      if (!s.ledger || s.busy) return;
      const n = Math.min(s.ledger.n, s.steps.length);
      const chosen = s.steps.slice(-n);
      const name = W.stepName(chosen[n - 1].entry);
      send(
        { type: "undo-last", visit: s.visit, steps: n },
        () => {
          const oldest = chosen[0].bills[0].before.ref;
          const i = get().bills.findIndex((b) => b.ref === oldest);
          emit({ steps: get().steps.slice(0, -n), ledger: null }, "none");
          openBill(Math.max(0, i), { toast: null, status: n === 1 ? W.undone(name) : W.undoneN(n) });
        },
        (r) => {
          // nothing was undone: the screen shows what is recorded and lets its steps go
          emit({ ledger: null, steps: [], status: refusalText(r.refusal) });
          return true;
        },
      );
    },
    say: h.say,
  };
  return c;
}
type C = ReturnType<typeof controller>;

// ---------- the shell ----------

export function Review({ batch, start }: { batch: ReviewBatch; start: string | null }) {
  const [s, put] = useReducer((_: S, n: S) => n, null, () => initial(batch, start));
  const ref = useRef(s);
  const root = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLDivElement>(null);
  const vwRef = useRef<Viewer | null>(null);
  const phone = usePhone();
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const say = useCallback((m: string) => {
    const el = live.current;
    if (!el || !m) return;
    el.textContent = m + (el.textContent === m ? " " : "");
    clearTimeout((say as unknown as { t?: number }).t);
    (say as unknown as { t?: number }).t = window.setTimeout(() => (el.textContent = ""), 4000); // cleared once said
  }, []);
  const ctl = useRef<C | null>(null);
  if (!ctl.current)
    ctl.current = controller(
      () => ref.current,
      (n) => {
        ref.current = n;
        put(n);
      },
      { say, vw: () => vwRef.current, phone: () => phoneRef.current },
    );
  const c = ctl.current;
  const viaPtr = useRef(false);

  useEffect(() => {
    const v = localStorage.getItem(SK);
    if (v === "0") c.emit({ singleKeys: false }, "none");
  }, [c]);

  // dev only: the store, read-only but for the single-key switch, for the comp's behaviour walks
  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;
    const S = new Proxy({} as Record<string, unknown>, {
      get: (_, p) => (p === "zoomMode" ? ref.current.zoom : (ref.current as unknown as Record<string | symbol, unknown>)[p]),
      set: (_, p, v) => {
        if (p === "singleKeys") c.emit({ singleKeys: !!v }, "none");
        return true;
      },
    });
    (window as unknown as { __dues?: unknown }).__dues = { S };
  }, [c]);

  // R3-8: speak each new status (repeats too), each new toast and each arrival; never re-speak on a plain re-render
  const seen = useRef<W.Heard>({});
  useEffect(() => {
    if (s.done) return;
    const n = { s: s.statusN, t: s.toast?.t, a: s.arrive };
    const text = W.spoken(seen.current, { ...n, status: s.status, toast: s.toast?.text });
    seen.current = n;
    if (text) say(text);
  }, [s.statusN, s.toast, s.arrive, s.status, s.done, say]);

  useEffect(() => {
    document.title = s.done ? W.TITLE_END : W.TITLE(s.bills[s.idx].ref);
  }, [s.done, s.idx, s.bills]);

  // the field ring follows the store, unless an editor, pointing, a dialog or the whole-bill layer holds the keys
  useLayoutEffect(() => {
    if (s.reason === "hover" || s.reason === "zoom" || s.reason === "none") return;
    if (s.done) {
      const h1 = root.current?.querySelector<HTMLElement>("#end h1");
      const ae = document.activeElement;
      if (h1 && (s.reason === "bill" || s.reason === "focus-back" || !ae || ae === document.body || !root.current!.contains(ae))) h1.focus({ preventScroll: true });
      return;
    }
    if (s.editing || s.locating || s.help || s.ledger) return;
    const ae = document.activeElement as HTMLElement | null;
    if (ae?.closest?.("input,#help,#hist,#toast") && s.reason !== "focus-back") return;
    if (s.viewOpen) {
      const ovl = root.current?.querySelector<HTMLElement>(".B-ovl");
      if (ovl && !ovl.contains(ae)) ovl.querySelector<HTMLElement>(".B-ovl-top .btn")?.focus();
      return;
    }
    const t = root.current?.querySelector<HTMLElement>(`#vroot .ft[data-key="${s.focus}"]`);
    if (t && t !== ae) {
      t.focus({ preventScroll: true });
      t.scrollIntoView({ block: "nearest" });
    }
  });

  // global input: html.kbd from the first real key to the next pointer press (D5); keys (comp 1380-1403)
  useEffect(() => {
    const el = root.current!;
    const capSync = () => (vwRef.current?.st?.locating ? vwRef.current.caption(false) : undefined);
    const down = () => {
      viaPtr.current = true;
      if (el.classList.contains("kbd")) {
        el.classList.remove("kbd");
        capSync();
      }
    };
    const key = (e: KeyboardEvent) => {
      viaPtr.current = false;
      if (!["Shift", "Control", "Alt", "Meta"].includes(e.key) && !el.classList.contains("kbd")) {
        el.classList.add("kbd");
        capSync();
      }
    };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key, true);
    const onKey = (e: KeyboardEvent) => keys(e, c, ref.current, vwRef.current, phoneRef.current);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key, true);
      removeEventListener("keydown", onKey);
    };
  }, [c]);

  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const a = t.closest<HTMLElement>("[data-act]");
    const st = ref.current;
    if (a) {
      if (a.getAttribute("aria-disabled") === "true" && a.dataset.act !== "confirm") return;
      const k = (a.dataset.key || a.closest<HTMLElement>("[data-key]")?.dataset.key || st.focus) as FieldKey;
      switch (a.dataset.act) {
        case "edit":
          return c.startEdit(k);
        case "locate":
          return c.startLocate(k);
        case "notbill":
          c.emit({ focus: k }, "none");
          return c.notOnBill(k);
        case "pick":
          return c.pick(k, Number(a.dataset.n));
        case "confirm":
          return c.doPrimary();
        case "openbill": {
          const i = st.bills.findIndex((b) => b.ref === a.dataset.ref);
          return i >= 0 && c.openBill(i);
        }
        case "help":
          return c.emit({ help: true }, "none");
        case "undo":
          return c.ledgerOpen();
        case "undoconfirm":
          return c.undoConfirm();
        case "toastundo":
          return c.undoConfirm(st.toast?.ref);
        case "view":
          if (phoneRef.current) {
            if (!hasText(c.cur())) return;
            return c.emit({ viewOpen: !st.viewOpen, openedByLoc: false }, "view");
          }
          return c.emit({ zoom: "page" }, "zoom");
      }
      return;
    }
    const ft = t.closest<HTMLElement>(".ft[data-key]");
    if (ft && ft.dataset.key !== st.focus) c.setFocus(ft.dataset.key as Focus);
  };
  const onFocusIn = (e: React.FocusEvent) => {
    if (viaPtr.current) return;
    const st = ref.current;
    const ft = (e.target as HTMLElement).closest?.<HTMLElement>(".ft[data-key]");
    if (!ft || st.done) return;
    // B7: on a clean bill the primary acts on the whole bill
    if (ft.dataset.key === "confirm") {
      if (st.focus !== "confirm" && !stops(c.cur(), c.ctx()).length) c.setFocus("confirm");
      return;
    }
    if (ft.dataset.key !== st.focus) c.setFocus(ft.dataset.key as Focus);
  };
  const onOver = (e: React.MouseEvent) => {
    const h = (e.target as HTMLElement).closest?.<HTMLElement>("[data-hover]");
    c.setHover((h?.dataset.hover as FieldKey) ?? null);
  };

  const b = s.bills[s.idx];
  const ctx = { bills: s.bills, pending: s.pending };
  const ui: UI = { focus: s.focus, editing: s.editing, locating: s.locating, done: s.done, phone, status: s.status, cur: true };
  const hooks: ViewHooks = {
    onBox: (k) => c.setFocus(k),
    onHover: (k) => c.setHover(k),
    onPoint: (k, text, at) => c.finishLocate(k, text, at),
    onLeave: () => {
      c.endLocate();
      say(W.POINTING_ENDED);
    },
    onOpenBill: (r) => {
      const i = ref.current.bills.findIndex((x) => x.ref === r);
      if (i >= 0) c.openBill(i);
    },
    say,
    viaPointer: () => viaPtr.current,
  };
  const ed = { commit: c.commitEdit, cancel: c.cancelEdit };
  const segs = benchModel(s.bills, ctx, s.idx, s.done);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: delegation for the controls inside, as the comp's document listeners
    <div className="review" ref={root} onClick={onClick} onFocus={onFocusIn} onMouseOver={onOver}>
      {s.done ? (
        <End s={s} c={c} segs={segs} say={say} />
      ) : (
        <div id="vroot">
          {phone ? (
            <Phone s={s} b={b} ctx={ctx} ui={ui} hooks={hooks} ed={ed} segs={segs} vwRef={vwRef} />
          ) : (
            <Laptop s={s} b={b} ctx={ctx} ui={ui} hooks={hooks} ed={ed} segs={segs} vwRef={vwRef} />
          )}
        </div>
      )}
      {s.toast && !s.done && <ToastView s={s} c={c} phone={phone} />}
      {s.help && <Keys s={s} c={c} />}
      {s.ledger && (
        <Ledger
          steps={[...s.steps].reverse()}
          bills={s.bills}
          n={s.ledger.n}
          phone={phone}
          busy={s.busy}
          onChoose={c.ledgerChoose}
          onApply={c.ledgerApply}
          onClose={c.ledgerClose}
        />
      )}
      <div id="live" ref={live} className="sr" role="status" aria-live="polite" />
    </div>
  );
}

// ---------- keys ----------

function keys(e: KeyboardEvent, c: C, s: S, vw: Viewer | null, phone: boolean) {
  const t = e.target as HTMLElement;
  if (t.closest?.("input,textarea,select,[contenteditable='true']")) return;
  if (s.ledger) return; // the Ledger is a modal dialog with its own keys
  if (s.help) {
    if (e.key === "?") c.emit({ help: false }, "focus-back");
    return;
  }
  const k = e.key;
  // phone: Space opens or closes the whole bill; Esc closes it
  if (phone) {
    if (k === " " && !t.closest("button,input") && hasText(c.cur())) {
      e.preventDefault();
      return c.emit({ viewOpen: !s.viewOpen, openedByLoc: false }, "view");
    }
    if (k === "Escape" && s.viewOpen && !s.locating) {
      e.preventDefault();
      return c.emit({ viewOpen: false }, "view");
    }
  }
  if (s.locating && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(k)) {
    e.preventDefault();
    return vw?.walk(k);
  }
  if (e.metaKey || e.ctrlKey) {
    if (k === "Enter") {
      e.preventDefault();
      if (!s.done) c.confirmBill();
    } else if (k.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      c.ledgerOpen();
    }
    return;
  }
  if (e.altKey) return;
  if (k === "Enter") {
    if (t.closest?.("button,a,[role='button']")) return; // a button, the primary included, clicks itself
    e.preventDefault();
    return c.doPrimary();
  }
  if (s.done) return;
  if (k === "PageDown" || k === "PageUp") {
    if (!vw) return;
    e.preventDefault();
    return vw.turnTo(vw.pg + (k === "PageDown" ? 1 : -1));
  }
  const field = s.focus && s.focus !== "confirm" ? s.focus : null;
  if (k === "ArrowDown" || k === "ArrowUp") {
    e.preventDefault();
    const o: Focus[] = [...NAV, "confirm"];
    let i = o.indexOf(s.focus ?? "confirm");
    if (i < 0) i = k === "ArrowDown" ? -1 : o.length;
    return c.setFocus(o[clamp(i + (k === "ArrowDown" ? 1 : -1), 0, o.length - 1)]);
  }
  if (k === "Escape") {
    if (s.locating) return c.endLocate();
    return c.emit({ zoom: "page" }, "zoom");
  }
  if (!s.singleKeys && k.length === 1) return; // R3-16
  if (k === "1" || k === "2" || k === "3") return field && c.pick(field, Number(k));
  if (k === "e" || k === "E" || k === "F2") {
    e.preventDefault();
    return c.startEdit(field ?? "total");
  }
  if (k === "l" || k === "L") return c.startLocate(field ?? "total");
  if (k === "n" || k === "N") return field && c.notOnBill(field);
  if (k === "z" || k === "Z") return c.emit({ zoom: s.zoom === "field" ? "page" : "field" }, "zoom");
  if (k === "j" || k === "J") return c.go(1);
  if (k === "k" || k === "K") return c.go(-1);
  if (k === "s" || k === "S") return c.skip();
  if (k === "?") c.emit({ help: true }, "none");
}

// ---------- the bar ----------

function Bar({ s, phone }: { s: S; phone: boolean }) {
  const b = s.bills[s.idx];
  const marks = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    marks.current?.querySelector(".mk.cur")?.scrollIntoView({ block: "nearest", inline: "nearest" }); // R3-17
  }, [s.idx]);
  return (
    <>
      <h1 className="sr">{W.BAR.review(b.ref)}</h1>
      {!phone && <Brand />}
      {!phone && (
        <a className="lnk bk" href="/">
          <Chevron back />
          {W.BAR.home}
        </a>
      )}
      <span className="cnt">{W.BAR.count(s.idx + 1, s.bills.length)}</span>
      <span className="marks" role="group" aria-label={W.BAR.marks} ref={marks}>
        {s.bills.map((x) => {
          // the Bill's worst state (comp 983-986): a ring only when everything unconfirmed is on the page
          const kind = x.confirmed ? "confirmed" : worst(x, s.bills) === "located" ? "review" : "stops";
          return (
            <button
              key={x.ref}
              type="button"
              className={x.ref === b.ref ? "mk cur" : "mk"}
              aria-current={x.ref === b.ref || undefined}
              data-act="openbill"
              data-ref={x.ref}
              aria-label={W.markLabel(x.ref, kind === "confirmed" ? W.billWord.confirmed : kind === "review" ? W.billWord.review : W.billWord.stops)}
            >
              <Mark kind={kind} />
            </button>
          );
        })}
      </span>
      <span className="ids id">{W.BAR.refs(b.ref, b.expenseRef)}</span>
      <button type="button" className="q" data-act="help" aria-label={W.BAR.keys}>
        ?
      </button>
    </>
  );
}

// ---------- laptop ----------

type LP = { s: S; b: ReviewBill; ctx: Ctx; ui: UI; hooks: ViewHooks; ed: { commit(k: FieldKey, raw: string): void; cancel(): void }; segs: ReturnType<typeof benchModel>; vwRef: React.RefObject<Viewer | null> };

const vreason = (s: S) => (["busy", "none", "help", "focus-back"].includes(s.reason) ? "none" : s.reason);

function Laptop({ s, b, ctx, ui, hooks, ed, segs, vwRef }: LP) {
  const A = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const tube = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const lead = useLeader();
  const leadNow = useRef<(d?: number) => void>(() => {});
  const vst: ViewState = { bill: b, ctx, focus: s.focus, hover: s.hover, locating: s.locating, zoom: s.zoom };
  const vw = useViewer(pane, { pills: true }, { ...hooks, onCamera: () => leadNow.current(0) }, vst, vreason(s), s.tick);
  vwRef.current = vw.current;
  leadNow.current = (d = 280) => {
    if (!vw.current || blockedReason(b) === "unseen") return lead(svg.current, () => svg.current && (svg.current.innerHTML = ""), 0);
    lead(svg.current, () => drawLeader(svg.current!, A.current!, pane.current!, scroll.current!, vw.current!, b, ref.current.hover ?? (ref.current.focus === "confirm" ? null : ref.current.focus)), d);
  };
  const ref = useRef(s);
  ref.current = s;
  useLayoutEffect(() => {
    if (s.reason === "none" || s.reason === "busy") return;
    leadNow.current(s.reason === "hover" ? 0 : 280);
  }, [s.tick, s.reason]);
  useBench({ root: A, top: bar, tube, room, segs, done: false, strike: false });
  return (
    <div className="A" ref={A}>
      <Room roomRef={room} />
      <header className="bar" ref={bar}>
        <Bar s={s} phone={false} />
      </header>
      <main className="A-main">
        <Tube segs={segs} tubeRef={tube} />
        <div className="A-pane" ref={pane} />
        <section className="A-rail" aria-label={W.ARIA.rail}>
          <div className="A-scroll" ref={scroll} onScroll={() => leadNow.current(0)}>
            <Rail v={{ b, ctx, ui }} ed={ed} canUndo={s.steps.length > 0} />
          </div>
          <footer className="A-foot">
            <Foot v={{ b, ctx, ui }} locked={false} />
          </footer>
        </section>
      </main>
      <svg className="A-lead" ref={svg} aria-hidden="true" />
    </div>
  );
}

// ---------- phone ----------

function Phone({ s, b, ctx, ui, hooks, ed, segs, vwRef }: LP) {
  const B = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLElement>(null);
  const tube = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const inline = useRef<HTMLDivElement>(null);
  const ovl = useRef<HTMLDivElement>(null);
  const col = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const noText = !!b.pages && !hasText(b);
  const base: ViewState = { bill: b, ctx, focus: s.focus, hover: s.hover, locating: null, zoom: s.zoom };
  const r = vreason(s);
  const vi = useViewer(inline, { inline: true }, hooks, { ...base, locating: noText ? s.locating : null }, r, s.tick);
  const vo = useViewer(ovl, { pad: 24 }, hooks, { ...base, locating: s.viewOpen ? s.locating : null }, s.viewOpen ? (r === "view" ? "change" : r) : r === "none" ? "none" : "hover", s.tick);
  vwRef.current = s.viewOpen ? vo.current : noText ? vi.current : null;
  useBench({ root: B, top: bar, tube, room, segs, done: false, strike: false });
  // a new bill's column rises (8px, --t-arrive) and starts at its top
  useLayoutEffect(() => {
    if (s.reason !== "bill") return;
    const e = col.current;
    if (!e) return;
    e.classList.remove("enter");
    void e.offsetWidth;
    e.classList.add("enter");
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [s.tick, s.reason]);
  const next = s.bills[s.idx + 1] ?? null;
  const p = { b, ctx, ui };
  return (
    <div className="B" ref={B}>
      <Room roomRef={room} />
      <header className="bar" ref={bar} inert={s.viewOpen}>
        <Bar s={s} phone />
      </header>
      <Tube segs={segs} tubeRef={tube} />
      <main className="B-scroll" ref={scroll} inert={s.viewOpen}>
        <div className="B-page" ref={inline} hidden={!noText} />
        <div className="B-col" ref={col}>
          <Column v={p} ed={ed} canUndo={s.steps.length > 0} next={next} noText={noText} />
        </div>
      </main>
      <div className="B-pin" inert={s.viewOpen}>
        <Foot v={p} locked={false} />
      </div>
      <div className="B-ovl" role="dialog" aria-modal="true" aria-label={W.PHONE.layer} hidden={!s.viewOpen}>
        <div className="B-ovl-top">
          <b>{W.PHONE.layer}</b>
          <span className="st B-ovn">{s.locating ? W.PHONE.point(s.locating) : s.focus && s.focus !== "confirm" ? W.NAMES[s.focus] : ""}</span>
          <button type="button" className="btn" data-act="view">
            {W.LEDGER.close} <span className="kh" aria-hidden="true">Esc</span>
          </button>
        </div>
        <div className="B-ovl-pane" ref={ovl} />
      </div>
    </div>
  );
}

// ---------- the end of the batch (B2; Docket) ----------

function End({ s, c, segs, say }: { s: S; c: C; segs: ReturnType<typeof benchModel>; say(t: string): void }) {
  const end = useRef<HTMLElement>(null);
  const tube = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  useBench({ root: end, top: null, tube, room, segs, done: true, strike: true });
  const ctx = { bills: s.bills };
  const d = s.bills.filter((b) => b.confirmed && payRel(b, ctx.bills).k === "diff");
  const n = s.bills.filter((b) => b.confirmed).length;
  const differs = d.length ? W.END.differs(d.length, d.map((b) => `${b.ref} ${payRel(b, ctx.bills).t.split(W.J)[1]}`).join(", ")) : "";
  useEffect(() => {
    end.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    say([W.END.heading, differs, W.END.claim, W.END.ready(n), W.END.nothing].filter(Boolean).join(" "));
    // said once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <main id="end" ref={end}>
      <Room roomRef={room} />
      <Tube segs={segs} tubeRef={tube} end />
      <h1 tabIndex={-1}>{W.END.heading}</h1>
      {differs && (
        <div className="endd">
          <Glyph ds="conflict" />
          <span className="st s-conflict">{differs}</span>
        </div>
      )}
      <Docket ready={n} />
      <button type="button" className="lnk endq endu" data-act="undo">
        {W.UNDO_LAST}
      </button>
    </main>
  );
}

// ---------- toast, keys ----------

function ToastView({ s, c, phone }: { s: S; c: C; phone: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const t = s.toast!;
  useEffect(() => {
    let tm = 0;
    // R3-5: waits while hovered or focused
    const hide = () => {
      const e = el.current;
      if (e && (e.matches(":hover") || e.contains(document.activeElement))) {
        tm = window.setTimeout(hide, 2000);
        return;
      }
      if (c.emit && (s.toast?.t ?? 0) === t.t) c.emit({ toast: null }, "none");
    };
    tm = window.setTimeout(hide, 6000);
    return () => clearTimeout(tm);
    // the toast's own life
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t.t]);
  // phone: the toast sits in the room the pinned footer makes for it
  useLayoutEffect(() => {
    const e = el.current!;
    const r = e.closest(".review")!;
    r.classList.add("toast-on");
    const pin = phone && r.querySelector<HTMLElement>(".B-pin");
    e.style.bottom = pin ? `${innerHeight - pin.getBoundingClientRect().top - e.offsetHeight - 5}px` : "";
    return () => r.classList.remove("toast-on");
  });
  return (
    <div id="toast" ref={el}>
      <span>{t.text}</span>
      <button type="button" data-act="toastundo">
        {W.UNDO}
      </button>
    </div>
  );
}

function Keys({ s, c }: { s: S; c: C }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  return (
    <dialog
      id="help"
      ref={ref}
      aria-label={W.BAR.keys}
      onCancel={(e) => {
        e.preventDefault();
        c.emit({ help: false }, "focus-back");
      }}
      onKeyDown={(e) => {
        if (e.key === "?") c.emit({ help: false }, "focus-back");
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        const d = e.currentTarget;
        if (e.target === d) {
          const r = d.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) c.emit({ help: false }, "focus-back");
        }
      }}
    >
      <div className="hh">
        <h2>{W.KEYS_TITLE}</h2>
        <button type="button" className="btn sm" onClick={() => c.emit({ help: false }, "focus-back")}>
          {W.LEDGER.close} <span className="kh" aria-hidden="true">Esc</span>
        </button>
      </div>
      <dl>
        {W.KEY_ROWS.map(([k, d]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt>
              <span className="kh">{k}</span>
            </dt>
            <dd>{d}</dd>
          </div>
        ))}
      </dl>
      <label className="sk">
        <input
          type="checkbox"
          checked={s.singleKeys}
          onChange={(e) => {
            localStorage.setItem(SK, e.currentTarget.checked ? "1" : "0");
            c.emit({ singleKeys: e.currentTarget.checked }, "none");
          }}
        />{" "}
        {W.SINGLE_KEYS}
      </label>
    </dialog>
  );
}
