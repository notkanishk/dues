"use client";

// Bill review's shell: the store (one reducer; its controller is controller.ts), global keys, the bar, the laptop and
// phone layouts, the end of the batch, the toast, the Keys dialog, the undo history and the one live region.
import { Fragment, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from "react";
import { formatRupees, type Money } from "@/src/money/money";
import type { FieldKey, ReviewBatch, ReviewBill } from "@/src/review/bill-review";
import { blockedReason, clamp, type Ctx, type Focus, hasText, overLimit, payRel, stops, worst } from "@/src/review/state";
import { act, reload } from "./actions";
import { Room, Tube, benchModel, useBench } from "./bench";
import { canUndo, type Controller, controller, heard, initial, NAV, SINGLE_KEYS_STORAGE, type Store, undoList } from "./controller";
import { Docket } from "./docket";
import { Brand, Glyph, LimitGlyph, Mark } from "./marks";
import { drawLeader, useLeader, useViewer } from "./page-view";
import { type ViewHooks, type Viewer, type ViewState } from "./viewer";
import { Column, type Ed, Foot, Rail, type UI } from "./rail";
import { UndoHistory } from "./undo-history";
import { Toast } from "../../_shared/toast";
import { BILL_LIMIT_TEXT, markName } from "./text";
import * as W from "./words";

const phoneQ = "(max-width: 719px)";
const subPhone = (f: () => void) => {
  const m = matchMedia(phoneQ);
  m.addEventListener("change", f);
  return () => m.removeEventListener("change", f);
};
const usePhone = () => useSyncExternalStore(subPhone, () => matchMedia(phoneQ).matches, () => false);

/** The address bar: reset=1 has been applied by the server, so it goes; the bill on the bench, if given, goes in. */
export function address(href: string, ref?: string) {
  const u = new URL(href);
  u.searchParams.delete("reset");
  if (ref) u.searchParams.set("bill", ref);
  return u.toString();
}

// ---------- the shell ----------

export function Review({ batch, start }: { batch: ReviewBatch; start: string | null }) {
  const [s, put] = useReducer((_: Store, n: Store) => n, null, () => initial(batch, start));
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
  const ctl = useRef<Controller | null>(null);
  if (!ctl.current)
    ctl.current = controller(
      () => ref.current,
      (n) => {
        ref.current = n;
        put(n);
      },
      {
        act,
        reload,
        say,
        phone: () => phoneRef.current,
        showBill(ref) {
          history.replaceState(history.state, "", address(location.href, ref));
        },
      },
    );
  const c = ctl.current;
  const viaPtr = useRef(false);

  useEffect(() => {
    if (address(location.href) !== location.href) history.replaceState(history.state, "", address(location.href));
    const v = localStorage.getItem(SINGLE_KEYS_STORAGE);
    if (v === "0") c.emit({ singleKeys: false }, "none");
  }, [c]);

  // R3-8: speak each new status (repeats too), each new toast and each arrival; never re-speak on a plain re-render
  const seen = useRef<W.Heard>({});
  useEffect(() => {
    const h = heard(seen.current, ref.current);
    seen.current = h.seen;
    if (h.text) say(h.text);
  }, [s.statusN, s.toast, s.arrive, s.status, s.done, s.limitCrossedN, say]);

  useEffect(() => {
    document.title = s.done ? W.TITLE_END : W.TITLE(s.bills[s.idx].ref);
  }, [s.done, s.idx, s.bills]);

  // the field ring follows the store, unless an editor, pointing, a dialog or the whole-bill layer holds the keys
  useLayoutEffect(() => {
    if (s.reason === "hover" || s.reason === "zoom" || s.reason === "none") return;
    // round 2: "This also happens" opened: Go ahead takes focus; Cancel gives it back to the editor or the field that asked
    if (s.reason === "ask") return root.current?.querySelector<HTMLElement>("[data-go]")?.focus({ preventScroll: true });
    if (s.reason === "ask-back" && s.editing) return root.current?.querySelector<HTMLInputElement>(`input[name="${s.editing}"]`)?.focus();
    // S4: Enter on "Say why you paid more" puts the caret in the reason's field
    if (s.reason === "why") return root.current?.querySelector<HTMLInputElement>("#why-in")?.focus();
    // a newer file waits: the primary brings focus to its first choice (fix round 2, item 1)
    if (s.reason === "newer") return root.current?.querySelector<HTMLElement>(".newer-acts .btn")?.focus();
    // a closed dialog gave focus back to what opened it (the undo history does): it stays there
    const back = document.activeElement;
    if (s.reason === "focus-back" && back && back !== document.body && root.current?.contains(back)) return;
    if (s.done) {
      const h1 = root.current?.querySelector<HTMLElement>("#end h1");
      const ae = document.activeElement;
      if (h1 && (s.reason === "bill" || s.reason === "focus-back" || !ae || ae === document.body || !root.current!.contains(ae))) h1.focus({ preventScroll: true });
      return;
    }
    if (s.editing || s.locating || s.help || s.undoDialog) return;
    const ae = document.activeElement as HTMLElement | null;
    if (ae?.closest?.("input,#help,#hist,#toast") && s.reason !== "focus-back") return;
    if (s.viewOpen) {
      const ovl = root.current?.querySelector<HTMLElement>(".B-ovl");
      if (ovl && !ovl.contains(ae)) ovl.querySelector<HTMLElement>(".B-ovl-top .btn")?.focus();
      return;
    }
    const t = root.current?.querySelector<HTMLElement>(`#vroot .ft[data-key="${s.focus}"]`);
    // focus already on a control inside the field (Shift+Tab onto a candidate) stays there
    if (t && t !== ae && !(ae && t.contains(ae))) {
      t.focus({ preventScroll: true });
      // a new bill on the phone starts at its top, so a page drawn above the fields is seen (round 3); with no page
      // drawn there, its focused field is scrolled fully above the pinned footer, as everywhere else (R3-4)
      if (!(phoneRef.current && s.reason === "bill" && root.current?.querySelector(".B-page:not([hidden])"))) t.scrollIntoView({ block: "nearest" });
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
      if (a.getAttribute("aria-disabled") === "true" && (a.dataset.act !== "confirm" || st.busy)) return;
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
        case "keepvalue":
          return c.keepValue();
        case "usenewer":
          return c.useNewer();
        case "keepfirst":
          return c.keepFirst();
        case "confirm":
          return c.doPrimary();
        case "openbill": {
          const i = st.bills.findIndex((b) => b.ref === a.dataset.ref);
          return i >= 0 && c.openBill(i);
        }
        case "help":
          return c.emit({ help: true }, "none");
        case "undo":
          return c.historyOpen();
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
  const ui: UI = { focus: s.focus, editing: s.editing, locating: s.locating, done: s.done, phone, status: s.status, editError: s.editError, cur: true, busy: s.busy, hover: s.hover, asking: s.asking };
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
  const ed = { commit: c.commitEdit, cancel: c.cancelEdit, reason: c.saveReason, go: c.goAhead, stop: c.cancelAsk };
  const segs = benchModel(s.bills, ctx, s.idx, s.done);
  const tube = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  useBench({ root, tube, room, segs, done: s.done, phone });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: delegation for the controls inside, as the comp's document listeners
    <div className="review" ref={root} onClick={onClick} onFocus={onFocusIn} onMouseOver={onOver}>
      <Room roomRef={room} />
      {s.done && !phone && (
        // the way Home from the end: the wordmark where the bench's bar had it (designer's call, round 3)
        <header className="bar endbar">
          <Brand />
        </header>
      )}
      {s.done ? (
        <End s={s} say={say} />
      ) : (
        <div id="vroot">
          {phone ? (
            <Phone s={s} b={b} ctx={ctx} ui={ui} hooks={hooks} ed={ed} vwRef={vwRef} />
          ) : (
            <Laptop s={s} b={b} ctx={ctx} ui={ui} hooks={hooks} ed={ed} vwRef={vwRef} />
          )}
        </div>
      )}
      {/* after the screen, so it paints over the strip's empty cell; under the phone's whole-bill layer it is hidden */}
      <Tube segs={segs} tubeRef={tube} end={s.done} under={phone && s.viewOpen && !s.done} />
      {s.toast && !s.done && <ToastView s={s} c={c} phone={phone} hidden={!!s.undoDialog} />}
      {s.help && <Keys s={s} c={c} />}
      {s.undoDialog && (
        <UndoHistory
          steps={[...undoList(s)].reverse()}
          bills={s.bills}
          n={s.undoDialog.n}
          phone={phone}
          busy={s.busy}
          onChoose={c.historyChoose}
          onApply={c.historyApply}
          onClose={c.historyClose}
        />
      )}
      <div id="live" ref={live} className="sr" role="status" aria-live="polite" />
    </div>
  );
}

// ---------- keys ----------

function keys(e: KeyboardEvent, c: Controller, s: Store, vw: Viewer | null, phone: boolean) {
  const t = e.target as HTMLElement;
  if (t.closest?.("input,textarea,select,[contenteditable='true']")) return;
  if (s.undoDialog) return; // the undo history is a modal dialog with its own keys
  if (s.asking) {
    // an open "This also happens" blocks every one-key step: only Go ahead, Cancel or Esc answer it
    if (e.key === "Escape") {
      e.preventDefault();
      c.cancelAsk();
    }
    return;
  }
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
      c.historyOpen();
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
    return vw.turn(k === "PageDown" ? 1 : -1);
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

function Bar({ s, phone }: { s: Store; phone: boolean }) {
  const b = s.bills[s.idx];
  const marks = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    marks.current?.querySelector(".mk.cur")?.scrollIntoView({ block: "nearest", inline: "nearest" }); // R3-17
  }, [s.idx]);
  return (
    <>
      <h1 className="sr">{W.BAR.review(b.ref)}</h1>
      <span className="who">
        {!phone && <Brand />}
        <span className="cnt">{W.BAR.count(s.idx + 1, s.bills.length)}</span>
      </span>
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
              aria-label={markName(x, s.bills)}
            >
              <Mark kind={kind} />
            </button>
          );
        })}
      </span>
      <span className="ids id">
        {b.ref}
        <span className="exp">
          {W.J}
          {b.expenseRef}
        </span>
      </span>
      <button type="button" className="q" data-act="help" aria-label={W.BAR.keys}>
        {W.KEY.help}
      </button>
    </>
  );
}

// ---------- laptop ----------

/** Undo confirm only where its reverse exists: this visit's own confirm of the bill. */
const confirmedHere = (s: Store, b: ReviewBill) => s.steps.some((x) => x.entry.kind === "bill-confirm" && x.entry.ref === b.ref);
type LayoutProps = { s: Store; b: ReviewBill; ctx: Ctx; ui: UI; hooks: ViewHooks; ed: Ed; vwRef: React.RefObject<Viewer | null> };

const viewerReason = (s: Store) => (["busy", "none", "help", "focus-back"].includes(s.reason) ? "none" : s.reason);

function Laptop({ s, b, ctx, ui, hooks, ed, vwRef }: LayoutProps) {
  const A = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const lead = useLeader();
  const leadNow = useRef<(d?: number) => void>(() => {});
  const vst: ViewState = { bill: b, ctx, focus: s.focus, hover: s.hover, locating: s.locating, zoom: s.zoom };
  const vw = useViewer(pane, { pills: true }, { ...hooks, onCamera: () => leadNow.current(0) }, vst, viewerReason(s), s.tick);
  // the viewer exists only after useViewer's layout effect: read it then, so PageDown works before any re-render
  useLayoutEffect(() => {
    vwRef.current = vw.current;
    return () => {
      vwRef.current = null;
    };
  });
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
  return (
    <div className="A" ref={A}>
      <header className="bar">
        <Bar s={s} phone={false} />
      </header>
      <main className="A-main">
        <div className="runs" />
        <div className="A-pane" ref={pane} />
        <section className="A-rail" aria-label={W.ARIA.rail}>
          <div className="A-scroll" ref={scroll} onScroll={() => leadNow.current(0)}>
            <Rail v={{ b, ctx, ui }} ed={ed} canUndo={canUndo(s)} />
          </div>
          <footer className="A-foot">
            <Foot v={{ b, ctx, ui }} undo={confirmedHere(s, b)} ed={ed} />
          </footer>
        </section>
      </main>
      <svg className="A-lead" ref={svg} aria-hidden="true" />
    </div>
  );
}

// ---------- phone ----------

function Phone({ s, b, ctx, ui, hooks, ed, vwRef }: LayoutProps) {
  const inline = useRef<HTMLDivElement>(null);
  const ovl = useRef<HTMLDivElement>(null);
  const col = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const noText = !!b.pages && !hasText(b);
  const base: ViewState = { bill: b, ctx, focus: s.focus, hover: s.hover, locating: null, zoom: s.zoom };
  const r = viewerReason(s);
  const vi = useViewer(inline, { inline: true }, hooks, { ...base, locating: noText ? s.locating : null }, r, s.tick);
  const vo = useViewer(ovl, { pad: 24 }, hooks, { ...base, locating: s.viewOpen ? s.locating : null }, s.viewOpen ? (r === "view" ? "change" : r) : r === "none" ? "none" : "hover", s.tick);
  useLayoutEffect(() => {
    vwRef.current = s.viewOpen ? vo.current : noText ? vi.current : null;
    return () => {
      vwRef.current = null;
    };
  });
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
    <div className="B">
      <header className="bar" inert={s.viewOpen}>
        <Bar s={s} phone />
      </header>
      <div className="runs" />
      <main className="B-scroll" ref={scroll} inert={s.viewOpen}>
        <div className="B-page" ref={inline} hidden={!noText} />
        <div className="B-col" ref={col}>
          <Column v={p} ed={ed} canUndo={canUndo(s)} next={next} noText={noText} />
        </div>
      </main>
      <div className="B-pin" inert={s.viewOpen}>
        <Foot v={p} undo={confirmedHere(s, b)} ed={ed} />
      </div>
      <div className="B-ovl" role="dialog" aria-modal="true" aria-label={W.PHONE.layer} hidden={!s.viewOpen}>
        <div className="B-ovl-top">
          <b>{W.PHONE.layer}</b>
          <span className="st B-ovn">{s.locating ? W.PHONE.point(s.locating) : s.focus && s.focus !== "confirm" ? W.NAMES[s.focus] : ""}</span>
          <button type="button" className="btn" data-act="view">
            {W.UNDO_HISTORY.close} <span className="kh" aria-hidden="true">{W.KEY.esc}</span>
          </button>
        </div>
        <div className="B-ovl-pane" ref={ovl} />
      </div>
    </div>
  );
}

// ---------- the end of the batch (B2; Docket) ----------

/** The end's lines, and all it says on arrival: the differs line, then the Bills over the Bill limit, batch order.
 *  Each line is its words and its items ("B-433 ₹30.00 less"), so the screen can keep every item on one line. */
export function endWords(bills: readonly ReviewBill[]) {
  const done = bills.filter((b) => b.confirmed);
  const gapOf = (b: ReviewBill) => {
    const r = payRel(b, bills);
    return r.k === "diff" ? W.gap(formatRupees(r.by), r.less) : "";
  };
  const d = done.filter((b) => payRel(b, bills).k === "diff");
  const o = done.filter(overLimit);
  const differs = { words: (list: string) => W.END.differs(d.length, list), items: d.map((b) => `${b.ref} ${gapOf(b)}`) };
  const over = { words: (list: string) => W.END.over(o.length, BILL_LIMIT_TEXT, list), items: o.map((b) => `${b.ref} ${formatRupees(b.fields.total.value as Money)}`) };
  const text = (l: EndLine) => (l.items.length ? l.words(l.items.join(", ")) : "");
  return { n: done.length, differs, over, said: [W.END.heading, text(differs), text(over), W.END.claim, W.END.ready(done.length), W.END.nothing].filter(Boolean).join(" ") };
}
type EndLine = { words: (list: string) => string; items: string[] };
/** An end line as drawn: its words, with each item unbroken at any width. */
function EndItems({ line }: { line: EndLine }) {
  const [before, after] = line.words("\0").split("\0");
  return (
    <>
      {before}
      {line.items.map((x, i) => (
        <Fragment key={x}>
          {i > 0 && ", "}
          <span className="nw">{x}</span>
        </Fragment>
      ))}
      {after}
    </>
  );
}

export function End({ s, say }: { s: Store; say(t: string): void }) {
  const end = useRef<HTMLElement>(null);
  const { n, differs, over, said } = endWords(s.bills);
  useEffect(() => {
    end.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    say(said);
    // said once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <main id="end" ref={end}>
      <h1 tabIndex={-1}>{W.END.heading}</h1>
      {differs.items.length > 0 && (
        <div className="endd">
          <Glyph ds="conflict" />
          <span className="st s-conflict">
            <EndItems line={differs} />
          </span>
        </div>
      )}
      {over.items.length > 0 && (
        <div className="endd">
          <LimitGlyph className="g s-limit" />
          <span className="st s-limit">
            <EndItems line={over} />
          </span>
        </div>
      )}
      <Docket ready={n} />
      <div className="endw">
        <button type="button" className="lnk endq endu" data-act="undo">
          {W.UNDO_LAST}
        </button>
        <p className="stat endst">{s.status}</p>
      </div>
    </main>
  );
}

// ---------- toast, keys ----------

/** `hidden` while the undo history is open: the toast keeps its life, unseen under the dialog. */
function ToastView({ s, c, phone, hidden }: { s: Store; c: Controller; phone: boolean; hidden: boolean }) {
  const t = s.toast!;
  return (
    <Toast
      t={t.t}
      hidden={hidden}
      onExpire={() => {
        if (c.emit && (s.toast?.t ?? 0) === t.t) c.emit({ toast: null }, "none");
      }}
      place={(e) => {
        // phone: the toast sits in the room the pinned footer makes for it
        const r = e.closest(".review")!;
        r.classList.add("toast-on");
        const pin = phone && r.querySelector<HTMLElement>(".B-pin");
        e.style.bottom = pin ? `${innerHeight - pin.getBoundingClientRect().top - e.offsetHeight - 5}px` : "";
        return () => r.classList.remove("toast-on");
      }}
    >
      <span>{t.text}</span>
      <button type="button" data-act="toastundo" aria-disabled={s.busy || undefined}>
        {W.UNDO}
      </button>
    </Toast>
  );
}

export function Keys({ s, c }: { s: Store; c: Controller }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  return (
    <dialog
      id="help"
      ref={ref}
      aria-labelledby="help-h"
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
        <h2 id="help-h">{W.KEYS_TITLE}</h2>
        <button type="button" className="btn sm" onClick={() => c.emit({ help: false }, "focus-back")}>
          {W.UNDO_HISTORY.close} <span className="kh" aria-hidden="true">{W.KEY.esc}</span>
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
            localStorage.setItem(SINGLE_KEYS_STORAGE, e.currentTarget.checked ? "1" : "0");
            c.emit({ singleKeys: e.currentTarget.checked }, "none");
          }}
        />{" "}
        {W.SINGLE_KEYS}
      </label>
    </dialog>
  );
}
