"use client";

// The bench: one tube over the document pane, a segment per Bill to scale by its total, and the room (wash, mat,
// grain) whose pool of light falls under the Bill on the bench (comp 1481-1518, variant a · Lamp only).
// Everything here is aria-hidden: the bar's marks, the rail and the live region say the same facts in words.
import { type CSSProperties, type RefObject, useLayoutEffect, useRef } from "react";
import type { Money } from "@/src/money/money";
import type { ReviewBill } from "@/src/review/bill-review";
import { formatRupees } from "@/src/money/money";
import { type Ctx, sameExpense, stops } from "@/src/review/state";
import * as W from "./words";

export type Seg = { k: string; v: number; c: "lit" | "w" | "r" | "f"; g: number; t: string };
export type Laid = Seg & { l: number; w: number };

/** lit: the Bill on the bench, or every Bill once the batch is done · w: confirmed · r: ready · f: has stops. Never red. */
export function benchModel(bills: readonly ReviewBill[], ctx: Ctx, idx: number, done: boolean): Seg[] {
  let prev: string | null = null;
  return bills.map((b, i) => {
    const v = (b.fields.total.value as Money | null)?.paise ?? null;
    const st = b.confirmed ? "done" : stops(b, ctx).length ? "stop" : "clean";
    const c = done || i === idx ? "lit" : st === "done" ? "w" : st === "clean" ? "r" : "f";
    const g = i === 0 ? 0 : prev === b.expenseRef ? 2 : 6;
    prev = b.expenseRef;
    const word = b.confirmed ? W.billWord.confirmed : st === "clean" ? W.billWord.review : W.billWord.stops;
    return { k: b.ref, v: v ?? Math.round(b.payment.amount.paise / sameExpense(b, bills).length), c, g, t: W.segTitle(b.ref, v === null ? null : formatRupees({ paise: v, currency: "INR" }), word) };
  });
}

/** Whole pixels, none under 8px; the rounding remainder goes to the widest (comp 1489-1490). */
export function layBench(ps: readonly Seg[], width: number): Laid[] {
  const av = width - ps.reduce((a, p) => a + p.g, 0);
  const tot = ps.reduce((a, p) => a + p.v, 0) || 1;
  const ws = ps.map((p) => Math.max(8, Math.round((av * p.v) / tot)));
  ws[ws.indexOf(Math.max(...ws))] += av - ws.reduce((a, x) => a + x, 0);
  let x = 0;
  return ps.map((p, i) => {
    x += p.g;
    const l = x;
    x += ws[i];
    return { ...p, l, w: ws[i] };
  });
}

/** The pool: one size that travels with the lamp, or the end's, which grows with the lit length. */
export function poolFor(laid: readonly Laid[], width: number, x0: number, cy: number, done: boolean) {
  const lit = laid.filter((p) => p.c === "lit");
  const L = lit.reduce((n, p) => n + p.w, 0);
  if (!L) return null;
  const cx = x0 + lit.reduce((n, p) => n + (p.l + p.w / 2) * p.w, 0) / L;
  const lamp = Math.min(820, width * 0.9 + 140);
  const ww = Math.round(done ? L * 1.15 + 260 : lamp);
  const wh = Math.round(done ? L * 0.3 + 340 : lamp * 0.62);
  const lift = -0.16;
  return { ww, wh, wl: Math.round(cx - ww / 2), wt: Math.round(cy - wh / 2 - wh * lift), mx: Math.round(x0), my: Math.floor(cy) };
}

/** First paint: flex items in proportion, so the tube is there before script runs; the layout effect sets whole pixels. */
export function Tube({ segs, tubeRef, end }: { segs: readonly Seg[]; tubeRef: RefObject<HTMLDivElement | null>; end?: boolean }) {
  return (
    <div className={end ? "runw end" : "runw"} aria-hidden="true">
      <div className="tube" ref={tubeRef}>
        {segs.map((s) => (
          <b key={s.k} data-k={s.k} className={`ts ${s.c}`} title={s.t} style={{ flex: `${s.v} 0 0`, "--g": `${s.g}px` } as CSSProperties} />
        ))}
      </div>
    </div>
  );
}
export function Room({ roomRef }: { roomRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div className="room live" ref={roomRef} aria-hidden="true">
      <i className="wash" />
      <i className="mat" />
      <i className="gr" />
    </div>
  );
}

/**
 * Lays the tube and lights the room under the lit segment. A level change (`key`) lets the light travel; a resize or the
 * first set never animates (the build's one difference from the comp's resize, line 1518). `strike` plays once.
 */
export function useBench(o: {
  root: RefObject<HTMLElement | null>;
  top: RefObject<HTMLElement | null> | null; // the bar: the room starts under it
  tube: RefObject<HTMLDivElement | null>;
  room: RefObject<HTMLDivElement | null>;
  segs: readonly Seg[];
  done: boolean;
  strike: boolean;
}) {
  const first = useRef(true);
  const key = JSON.stringify(o.segs.map((s) => [s.k, s.v, s.c, s.g]));
  const draw = useRef<(still: boolean) => void>(() => {});
  draw.current = (still: boolean) => {
    const root = o.root.current;
    const tube = o.tube.current;
    const room = o.room.current;
    if (!root || !tube || !room) return;
    const W = tube.clientWidth;
    if (!W) return;
    const laid = layBench(o.segs, W);
    if (still) {
      tube.classList.add("still");
      room.classList.add("still");
    }
    tube.classList.add("laid");
    for (const p of laid) {
      const e = tube.querySelector<HTMLElement>(`[data-k="${p.k}"]`);
      if (!e) continue;
      e.style.left = `${p.l}px`;
      e.style.width = `${p.w}px`;
    }
    const a = root.getBoundingClientRect();
    const t = tube.getBoundingClientRect();
    const top = o.top?.current ? o.top.current.getBoundingClientRect().bottom - a.top : 0;
    room.style.top = `${top}px`;
    room.style.height = `${a.height - top}px`;
    const pool = poolFor(laid, W, t.left - a.left, t.top - a.top - top + t.height / 2, o.done);
    if (!pool) room.classList.remove("on");
    else {
      for (const [k, v] of Object.entries(pool)) room.style.setProperty(`--${k}`, `${v}px`);
      room.classList.add("on");
    }
    if (still) {
      void tube.offsetWidth;
      requestAnimationFrame(() => {
        tube.classList.remove("still");
        room.classList.remove("still");
      });
    }
  };
  useLayoutEffect(() => {
    draw.current(first.current);
    if (first.current && o.strike) {
      o.tube.current?.classList.add("strike");
      o.room.current?.classList.add("strike");
    }
    first.current = false;
  }, [key, o.done, o.strike, o.tube, o.room]);
  useLayoutEffect(() => {
    const el = o.root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => draw.current(true));
    ro.observe(el);
    return () => ro.disconnect();
  }, [o.root]);
}
