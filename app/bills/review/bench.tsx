"use client";

// The bench (b · Settle): one tube, a segment per Bill to scale by its total, a tick under the Bill on the bench, and
// the room (wash, mat, grain) sized from the lit length, so it fills as Bills are confirmed (comp 1481-1518, variant b).
// Everything here is aria-hidden: the bar's marks, the rail and the live region say the same facts in words.
import { type CSSProperties, type RefObject, useLayoutEffect, useRef } from "react";
import type { Money } from "@/src/money/money";
import type { ReviewBill } from "@/src/review/bill-review";
import { formatRupees } from "@/src/money/money";
import { type Ctx, sameExpense, stops } from "@/src/review/state";
import { reduced } from "./viewer";
import * as W from "./words";

/** confirmed: lit and still · current: the Bill on the bench, unconfirmed, the one glow · ready: half tone · stops: empty. */
export type SegState = "confirmed" | "current" | "ready" | "stops";
const SEG_STATE_CLASS: Record<SegState, string> = { confirmed: "lit confirmed", current: "lit", ready: "ready", stops: "stops" };
export type Seg = { k: string; v: number; c: SegState; g: number; t: string; cur: boolean };
export type Laid = Seg & { l: number; w: number };

/** Each Bill's segment state (SegState). `cur` is the Bill on the bench, for the tick; none once the batch is done. Never red. */
export function benchModel(bills: readonly ReviewBill[], ctx: Ctx, idx: number, done: boolean): Seg[] {
  let prev: string | null = null;
  return bills.map((b, i) => {
    const v = (b.fields.total.value as Money | null)?.paise ?? null;
    const cur = !done && i === idx;
    const st = b.confirmed ? "done" : stops(b, ctx).length ? "stop" : "clean";
    const c: SegState = st === "done" ? "confirmed" : cur ? "current" : st === "clean" ? "ready" : "stops";
    const g = i === 0 ? 0 : prev === b.expenseRef ? 2 : 6;
    prev = b.expenseRef;
    const word = b.confirmed ? W.billWord.confirmed : st === "clean" ? W.billWord.review : W.billWord.stops;
    return { k: b.ref, v: v ?? Math.round(b.payment.amount.paise / sameExpense(b, bills).length), c, g, cur, t: W.segTitle(b.ref, v === null ? null : formatRupees({ paise: v, currency: "INR" }), word) };
  });
}

/** The wash's drawn size before its scale; any size works, since the gradient is smooth. */
const WASH = 1000;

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

/** The tick: the whole pixel nearest the middle of the Bill on the bench (comp 1497); null once the batch is done. */
export function tickAt(laid: readonly Laid[]) {
  const p = laid.find((x) => x.cur);
  return p ? Math.round(p.l + p.w / 2) : null;
}

/**
 * The wash, from the lit length L (every lit segment, confirmed or glowing; comp 1502). At the end it takes the wider of
 * the working form and the end's own, so the last confirm never draws the room in. Centred on the lit run, weighted by
 * width; its centre 16% of its height below the tube's centre line. x0, cy: the tube's left and centre line in the room.
 */
export function poolFor(laid: readonly Laid[], x0: number, cy: number, done: boolean) {
  const lit = laid.filter((p) => p.c === "confirmed" || p.c === "current");
  const L = lit.reduce((n, p) => n + p.w, 0);
  if (!L) return null;
  const cx = x0 + lit.reduce((n, p) => n + (p.l + p.w / 2) * p.w, 0) / L;
  const working = 380 + 1.05 * L;
  const ww = Math.round(done ? Math.max(working, 1.15 * L + 260) : working);
  const wh = Math.round(done ? 0.3 * L + 340 : 300 + 0.3 * L);
  const lift = -0.16;
  return { ww, wh, wl: Math.round(cx - ww / 2), wt: Math.round(cy - wh / 2 - wh * lift), mx: Math.round(x0), my: Math.floor(cy) };
}

/**
 * One tube for the whole visit: the bench's and the end's are the same elements (S1), so nothing that was lit goes dark
 * at the end. First paint: flex items in proportion, so the tube is there before script runs; the layout effect sets
 * whole pixels and places the tick.
 */
export function Tube({ segs, tubeRef, end, under }: { segs: readonly Seg[]; tubeRef: RefObject<HTMLDivElement | null>; end: boolean; under?: boolean }) {
  return (
    <div className={`runw${end ? " end" : ""}${under ? " under" : ""}`} aria-hidden="true">
      <div className="tube" ref={tubeRef}>
        {segs.map((s) => (
          <b key={s.k} data-k={s.k} className={`ts ${SEG_STATE_CLASS[s.c]}`} title={s.t} style={{ flex: `${s.v} 0 0`, "--g": `${s.g}px` } as CSSProperties} />
        ))}
        {segs.some((s) => s.cur) && <i className="ct" />}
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
 * Where a segment plays from: its old place, and its old width as a scale while that stays near 1. A corrected total
 * can change a width fiftyfold, and a scale that large bends the pill's rounded ends and its 1px inset outline.
 */
// ponytail: past 0.67 to 1.5 the width snaps and only the place moves; a clip-path inset would carry the growth too
export function flipFrom(x: number, was: number, w: number) {
  const s = was / w;
  return s >= 2 / 3 && s <= 1.5 ? `translateX(${x}px) scaleX(${s})` : `translateX(${x}px)`;
}

/**
 * Lays the tube, places the tick and lights the room from the lit length. A level change (`key`) lets the light move;
 * a resize or the first set never animates (the build's one difference from the comp's resize, line 1518). The tube's
 * width is read from where it is going, not where it is: the strip's `.runs` cell in the layout, or the whole screen at
 * the end, so the segments land where the strip's edge runs to.
 */
export function useBench(o: { root: RefObject<HTMLElement | null>; tube: RefObject<HTMLDivElement | null>; room: RefObject<HTMLDivElement | null>; segs: readonly Seg[]; done: boolean; phone: boolean }) {
  const first = useRef(true);
  const key = JSON.stringify([o.done, o.phone, o.segs.map((s) => [s.k, s.v, s.c, s.g, s.cur])]);
  const draw = useRef<(still: boolean, onResize?: boolean) => void>(() => {});
  const laidW = useRef(0);
  const slotW = useRef(0);
  const slotRun = useRef<Animation | null>(null);
  draw.current = (still: boolean, onResize = false) => {
    const root = o.root.current;
    const tube = o.tube.current;
    const room = o.room.current;
    const runw = tube?.parentElement;
    if (!root || !tube || !room || !runw) return;
    const pad = Number.parseFloat(getComputedStyle(runw).paddingLeft) || 0;
    const slot = o.done ? null : root.querySelector<HTMLElement>(".runs");
    const W = (slot ? slot.clientWidth : root.clientWidth) - 2 * pad;
    if (W <= 0) return;
    // an observer's first call, or a removed slot, is no resize: redrawing still then would cut a level change's motion
    if (onResize && W === laidW.current) return;
    laidW.current = W;
    const laid = layBench(o.segs, W);
    if (still) {
      runw.classList.add("still");
      room.classList.add("still");
    }
    // FLIP: each segment and the slot jump to where they are going, then play from where they were by transform alone,
    // so nothing is laid out per frame. Under reduced motion they are simply there.
    const css = getComputedStyle(runw);
    const dur = css.getPropertyValue("--t-settle").trim(); // "260ms" as written; the built CSS may say ".26s"
    const motion = !still && !reduced() && { duration: (Number.parseFloat(dur) || 0) * (dur.endsWith("ms") ? 1 : 1000), easing: css.getPropertyValue("--e-settle").trim() || "ease" };
    const t0 = tube.getBoundingClientRect();
    const tw = t0.width + 6; // the slot (.tube::before) runs 3px past the tube on either side
    const els = laid.map((p) => tube.querySelector<HTMLElement>(`[data-k="${p.k}"]`));
    const was = els.map((e) => (e?.style.width ? e.getBoundingClientRect() : null)); // all reads before any write, mid-flight included
    slotRun.current?.cancel();
    slotRun.current = motion && slotW.current && slotW.current !== tw ? tube.animate([{ transform: `scaleX(${slotW.current / tw})` }, { transform: "none" }], { ...motion, pseudoElement: "::before" }) : null;
    slotW.current = tw;
    tube.classList.add("laid");
    laid.forEach((p, i) => {
      const e = els[i], r = was[i];
      if (!e) return;
      for (const a of e.getAnimations()) if (a.constructor === Animation) a.cancel(); // ours only: its tone keeps its CSS transition
      e.style.transform = `translateX(${p.l}px)`;
      e.style.width = `${p.w}px`;
      if (!motion || !r || r.width <= 0) return;
      const x = r.left - t0.left;
      if (Math.abs(x - p.l) > 0.5 || Math.abs(r.width - p.w) > 0.5) e.animate([{ transform: flipFrom(x, r.width, p.w) }, { transform: `translateX(${p.l}px)` }], motion);
    });
    const tick = tickAt(laid);
    const ct = tube.querySelector<HTMLElement>(".ct");
    if (ct && tick !== null) ct.style.transform = `translateX(${tick}px)`;
    const a = root.getBoundingClientRect();
    const r = runw.getBoundingClientRect();
    const t = tube.getBoundingClientRect();
    const pool = poolFor(laid, r.left - a.left + pad, t.top - a.top + tube.offsetHeight / 2, o.done);
    if (!pool) room.classList.remove("on");
    else {
      for (const [k, v] of Object.entries(pool)) room.style.setProperty(`--${k}`, `${v}px`);
      // the wash moves by transform: a WASH-px square, placed and scaled (a radial gradient scales without a visible change)
      room.style.setProperty("--wsx", String(pool.ww / WASH));
      room.style.setProperty("--wsy", String(pool.wh / WASH));
      room.classList.add("on");
    }
    if (still) {
      void runw.offsetWidth;
      requestAnimationFrame(() => {
        runw.classList.remove("still");
        room.classList.remove("still");
      });
    }
  };
  const lastPhone = useRef(o.phone);
  useLayoutEffect(() => {
    // a switch of layout (the phone's after hydration) is a resize: it never animates
    draw.current(first.current || lastPhone.current !== o.phone);
    first.current = false;
    lastPhone.current = o.phone;
  }, [key]);
  // the root, and the strip's slot in the layout on screen: the phone's and the laptop's are different cells (round 3)
  useLayoutEffect(() => {
    const el = o.root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => draw.current(true, true));
    ro.observe(el);
    const slot = el.querySelector(".runs");
    if (slot) ro.observe(slot);
    return () => ro.disconnect();
  }, [o.root, o.phone, o.done]);
}
