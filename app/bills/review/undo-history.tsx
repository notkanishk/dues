"use client";

// The undo history (Q15 opt 1; round 3, 1778-1832, the branches for HV === 1 only): Cmd+Z or "Undo the last change" opens
// this visit's steps, newest first, with the newest chosen. Opening it changes nothing and sends nothing; Enter undoes
// the chosen run of steps, all or none.
import { useLayoutEffect, useRef } from "react";
import type { BillSnap, FieldKey, HistoryStep, ReviewBill, ReviewField } from "@/src/review/bill-review";
import { FIELD_KEYS } from "@/src/review/bill-review";
import { worst } from "@/src/review/state";
import { Arrow, Mark } from "./marks";
import { billWord, shown } from "./text";
import * as W from "./words";

/** A field as the undo history writes it: the screen's own value words (round 3, fText and fState). */
function fText(f: ReviewField, k: FieldKey) {
  if (f.candidates && !f.confirmed) return W.choose(f.candidates.length);
  if (f.value === null) return f.confirmed && f.absent ? W.NOT_ON_BILL : f.state === "missing" ? W.NOTHING_READ : W.DASH;
  return shown(k, f.value);
}
/** No position, no location words (item 8): an unmarked unlocated value's state is a dash. */
const fState = (f: ReviewField) => (f.confirmed ? W.STATE.confirmed : f.state === "unlocated" ? (f.marked ? W.MARKED : W.DASH) : W.STATE[f.state]);
type Line = { k: FieldKey; from: string; to: string; fromId?: true; toId?: true };
type BillLine = { ref: string; from: string; to: string; fk: MarkKind; tk: MarkKind };
type MarkKind = "confirmed" | "review" | "stops";
const kindOf = (b: ReviewBill, bills: readonly ReviewBill[]): MarkKind => (b.confirmed ? "confirmed" : worst(b, bills) === "located" ? "review" : "stops");

/** What undoing one step does to one Bill: from the Bill as that step left it to the Bill as it was before. */
export function diffSnap(before: BillSnap, after: BillSnap, bills: readonly ReviewBill[]): { lines: Line[]; bill: BillLine | null } {
  const base = bills.find((b) => b.ref === before.ref)!;
  const A: ReviewBill = { ...base, ...after };
  const B: ReviewBill = { ...base, ...before };
  const lines: Line[] = [];
  for (const k of FIELD_KEYS) {
    const a = A.fields[k];
    const b = B.fields[k];
    const ta = fText(a, k);
    const tb = fText(b, k);
    if (ta !== tb) lines.push({ k, from: ta, to: tb, ...(isId(a, k) && { fromId: true as const }), ...(isId(b, k) && { toId: true as const }) });
    else if ((a.confirmed !== b.confirmed && !(a.byBill || b.byBill)) || a.marked !== b.marked) lines.push({ k, from: fState(a), to: fState(b) });
  }
  const bill = A.confirmed !== B.confirmed ? { ref: A.ref, from: billWord(A, bills), to: billWord(B, bills), fk: kindOf(A, bills), tk: kindOf(B, bills) } : null;
  return { lines, bill };
}

const mac = () => typeof navigator !== "undefined" && /Mac|iP(hone|ad|od)/.test(navigator.platform);
/** The identifier font is for a value that is an identifier, never for the screen's words ("Nothing read", "Choose 1 or 2"). */
const mono = (id: boolean | undefined) => (id ? "id" : undefined);
const isId = (f: ReviewField, k: FieldKey) => (k === "billNo" || k === "gstin") && f.value !== null && !(f.candidates && !f.confirmed);
function rowName(s: HistoryStep, bills: readonly ReviewBill[]) {
  const parts = [W.stepName(s.entry)];
  for (const x of s.bills) {
    const d = diffSnap(x.before, x.after, bills);
    for (const l of d.lines) parts.push(`${W.NAMES[l.k]}${W.UNDO_HISTORY.now}${l.from}${W.UNDO_HISTORY.after}${l.to}`);
    if (d.bill) parts.push(`${d.bill.ref}${W.UNDO_HISTORY.now}${d.bill.from}${W.UNDO_HISTORY.after}${d.bill.to}`);
  }
  return parts.join(", ");
}

/** A key in the dialog: Cmd or Ctrl+Z one step further back, with Shift one nearer; Enter undoes, unless on a button. */
export type DialogKey = { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; onButton: boolean };
export function historyKey(e: DialogKey, n: number, count: number): { choose: number } | "apply" | null {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") return { choose: Math.min(Math.max(n + (e.shiftKey ? -1 : 1), 1), count) };
  if (e.key === "Enter" && !e.onButton) return "apply";
  return null;
}

export function UndoHistory(p: {
  steps: readonly HistoryStep[]; // newest first
  bills: readonly ReviewBill[];
  n: number;
  phone: boolean;
  busy: boolean;
  onChoose(n: number): void;
  onApply(): void;
  onClose(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const live = useRef<HTMLDivElement>(null);
  const said = useRef(0);
  // shown before the radio below takes focus: showModal otherwise moves focus to Close, and Enter would close
  // and closed (first, so the page is no longer inert), focus goes back to what opened it, if it is still there
  const opener = useRef(typeof document === "undefined" ? null : document.activeElement);
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => {
      if (d.open) d.close();
      const o = opener.current;
      if (o instanceof HTMLElement && o.isConnected) o.focus({ preventScroll: true });
    };
  }, []);
  // the chosen step's radio holds focus; a move is said in the dialog's own status
  useLayoutEffect(() => {
    const d = ref.current!;
    const inp = d.querySelectorAll<HTMLInputElement>(".hs input")[p.n - 1];
    inp?.focus({ preventScroll: true });
    inp?.closest(".hs")?.scrollIntoView({ block: "nearest" });
    if (said.current && live.current) {
      const t = W.UNDO_HISTORY.undoN(p.n);
      live.current.textContent = t + (live.current.textContent === t ? " " : "");
    }
    said.current++;
  }, [p.n]);
  return (
    <dialog
      id="hist"
      ref={ref}
      aria-label={W.UNDO_HISTORY.title}
      onCancel={(e) => {
        e.preventDefault();
        p.onClose();
      }}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) p.onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        const a = historyKey({ key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, onButton: !!(e.target as HTMLElement).closest("button") }, p.n, p.steps.length);
        if (!a) return;
        e.preventDefault();
        if (a === "apply") p.onApply();
        else p.onChoose(a.choose);
      }}
    >
      <div className="hh">
        <h2>{W.UNDO_HISTORY.title}</h2>
        <button type="button" className="btn sm" onClick={p.onClose}>
          {W.UNDO_HISTORY.close} <span className="kh" aria-hidden="true">{W.KEY.esc}</span>
        </button>
      </div>
      <div className="hb">
        <div className="hl" role="radiogroup" aria-label={W.UNDO_HISTORY.group}>
          {p.steps.map((s, i) => (
            <div key={i} className={i < p.n ? "hs on" : "hs"}>
              <label>
                <input type="radio" name="hn" value={i + 1} checked={i + 1 === p.n} aria-label={rowName(s, p.bills)} onChange={() => p.onChoose(i + 1)} />
                <i className="hsg" aria-hidden="true" />
                <span className="hn" aria-hidden="true">
                  {W.stepName(s.entry)}
                </span>
                {s.bills.map((x) => {
                  const d = diffSnap(x.before, x.after, p.bills);
                  return [
                    ...d.lines.map((l) => (
                      <span key={l.k} className="hd" aria-hidden="true">
                        <span className="k">{W.NAMES[l.k]}</span>
                        <span className={mono(l.fromId)}>{l.from}</span>
                        <Arrow />
                        <b className={mono(l.toId)}>{l.to}</b>
                      </span>
                    )),
                    d.bill && (
                      <span key="bill" className="hd" aria-hidden="true">
                        <span className="k id">{d.bill.ref}</span>
                        <span className="mkw">
                          <Mark kind={d.bill.fk} />
                          {d.bill.from}
                        </span>
                        <Arrow />
                        <b className="mkw">
                          <Mark kind={d.bill.tk} />
                          {d.bill.to}
                        </b>
                      </span>
                    ),
                  ];
                })}
              </label>
            </div>
          ))}
        </div>
        <div className="hend">{W.UNDO_HISTORY.opened}</div>
      </div>
      <div className="hf">
        <div className="stat">
          {p.phone ? null : (
            <span>
              <span className="kh" aria-hidden="true">
                {W.cmdZ(mac())}
              </span>
              <span className="sr">{W.cmdZSpoken(mac())}</span>
              {W.UNDO_HISTORY.again}
            </span>
          )}
        </div>
        <button type="button" className="btn pri wide hp" aria-disabled={p.busy || undefined} onClick={() => !p.busy && p.onApply()}>
          <span>{W.UNDO_HISTORY.undoN(p.n)}</span>
          <span className="kh" aria-hidden="true">
            {W.KEY.enter}
          </span>
        </button>
        <div ref={live} className="sr" role="status" aria-live="polite" />
      </div>
    </dialog>
  );
}
