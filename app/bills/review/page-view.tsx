"use client";

// The document pane: the camera, the pages of a Bill in one column (Run), boxes, pointing, captions and page pills;
// the crops; the leader. The comp's Viewer (bench.html 860-971; round 3's Run, r3:1059-1130) stays an imperative
// class driven from an effect, so a pointer press never rebuilds what is under it and the camera never re-renders React.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { FieldKey, Place, Rect, ReviewBill, Word } from "@/src/review/bill-review";
import { FIELD_KEYS } from "@/src/review/bill-review";
import { type Ctx, disp, type Focus, mates, type Pending, shownConf, stateText, valueText } from "@/src/review/state";
import * as W from "./words";

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const coarse = () => matchMedia("(pointer:coarse)").matches;
const GAP = 0.03; // pages run 3% of a page's width apart
const RUN_SLIVER = 28; // a bill of several pages leaves this much of the next page in sight

// ---------- boxes (comp 726-749): only where a value was located ----------

export type BoxSpec = { id: string; key: FieldKey; kind: "total" | "other" | "cd" | "conf" | "you"; bad?: boolean; at: Place; tag: string; aria: string };
export function boxesFor(b: ReviewBill, bills: readonly ReviewBill[]): BoxSpec[] {
  const out: BoxSpec[] = [];
  for (const k of FIELD_KEYS) {
    const f = b.fields[k];
    const ds = disp(b, k, bills);
    if (shownConf(b, f)) {
      if (f.box) {
        const you = f.placed || f.marked;
        out.push({ id: k, key: k, kind: you ? "you" : "conf", at: f.box, tag: you ? "you" : "tick", aria: `${W.NAMES[k]}, ${valueText(b, k)}, ${W.STATE.confirmed.toLowerCase()}` });
      } else if (f.printedBox) out.push({ id: k, key: k, kind: "conf", at: f.printedBox, tag: "", aria: W.ARIA.asPrinted(k) });
      continue;
    }
    if (f.state === "check" && f.candidates) {
      const g = new Map<string, { at: Place; n: number[] }>();
      f.candidates.forEach((c, i) => {
        const rk = `${c.box.page}:${c.box.rect.join()}`;
        if (!g.has(rk)) g.set(rk, { at: c.box, n: [] });
        g.get(rk)!.n.push(i + 1);
      });
      [...g.values()].forEach((x, i) => out.push({ id: `${k}:c${i}`, key: k, kind: "cd", at: x.at, tag: x.n.join("/"), aria: `${W.NAMES[k]}, candidate ${x.n.join(" or ")}, ${W.STATE.check.toLowerCase()}` }));
      continue;
    }
    if (f.state === "located" && f.box)
      out.push({ id: k, key: k, kind: k === "total" ? "total" : "other", bad: ds === "conflict", at: f.box, tag: k === "total" ? W.ARIA.tag.total : W.NAMES[k], aria: `${W.NAMES[k]}, ${valueText(b, k)}, ${stateText(b, k, bills).toLowerCase()}` });
    else if (f.marked && f.box) out.push({ id: k, key: k, kind: "you", at: f.box, tag: "you", aria: `${W.NAMES[k]}, ${W.NOTE.marked}` });
  }
  return out;
}
const PIN = '<svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true"><path d="M5 .5a3 3 0 0 1 3 3c0 2-3 6-3 6s-3-4-3-6a3 3 0 0 1 3-3z" fill="currentColor"/></svg>';
const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
type BoxHooks = { onBox?: (k: FieldKey) => void; onHover?: (k: FieldKey | null) => void };
/** Keyed by id, so a box keeps its element (and its transitions) as the state around it changes (R3-1). */
function syncBoxes(ovFor: (page: number) => HTMLElement | null, map: Map<string, HTMLElement>, list: BoxSpec[], o: { focus?: Focus | null; hover?: FieldKey | null } & BoxHooks) {
  const seen = new Set<string>();
  const hasF = list.some((x) => x.key === o.focus);
  for (const x of list) {
    const ov = ovFor(x.at.page);
    if (!ov) continue;
    seen.add(x.id);
    let e = map.get(x.id);
    if (!e || e.parentElement !== ov) {
      e?.remove();
      e = document.createElement("div");
      e.tabIndex = -1;
      if (o.onBox) {
        const el = e;
        e.setAttribute("role", "button");
        e.addEventListener("click", (ev) => {
          ev.stopPropagation();
          o.onBox!(el.dataset.k as FieldKey);
        });
        e.addEventListener("mouseenter", () => o.onHover?.(el.dataset.k as FieldKey));
        e.addEventListener("mouseleave", () => o.onHover?.(null));
        e.addEventListener("focus", () => o.onBox!(el.dataset.k as FieldKey));
      }
      e.innerHTML = '<span class="tag"></span>';
      ov.append(e);
      map.set(x.id, e);
    }
    e.dataset.k = x.key;
    e.className = `bx ${x.kind}${x.bad ? " bad" : ""}`;
    const [a, b, w, h] = x.at.rect;
    e.style.cssText = `left:calc(${a}% - 3px*var(--zi,1));top:calc(${b}% - 3px*var(--zi,1));width:calc(${w}% + 6px*var(--zi,1));height:calc(${h}% + 6px*var(--zi,1))`;
    e.setAttribute("aria-label", x.aria);
    const t = e.firstChild as HTMLElement;
    const th = x.tag === "tick" ? W.ARIA.tag.tick : x.tag === "you" ? `${PIN} ${W.ARIA.tag.you}` : escHtml(x.tag);
    if (t.dataset.t !== th) {
      t.dataset.t = th;
      t.innerHTML = th;
    }
    const foc = o.focus === x.key || o.hover === x.key;
    e.classList.toggle("f", foc);
    e.classList.toggle("dim", hasF && !foc);
  }
  for (const [id, e] of map)
    if (!seen.has(id)) {
      e.remove();
      map.delete(id);
    }
}

// ---------- reading order (R5-10): lines top to bottom, words left to right, page after page ----------

type Wd = Word & { page: number };
export function readingLines(words: readonly Wd[]): Wd[][] {
  const lines: Wd[][] = [];
  const cy = (w: Wd) => w.rect[1] + w.rect[3] / 2;
  for (const page of [...new Set(words.map((w) => w.page))].sort((a, b) => a - b)) {
    const pl: Wd[][] = [];
    for (const w of words.filter((x) => x.page === page).sort((a, c) => cy(a) - cy(c))) {
      const l = pl.at(-1);
      if (l && cy(w) - cy(l[0]) < l[0].rect[3] / 2) l.push(w);
      else pl.push([w]);
    }
    pl.forEach((l) => l.sort((a, c) => a.rect[0] - c.rect[0]));
    lines.push(...pl);
  }
  return lines;
}
const wordsOf = (b: ReviewBill): Wd[] => (b.pages ?? []).flatMap((p) => (p.words ?? []).map((w) => ({ ...w, page: p.number })));
export const hasText = (b: ReviewBill) => !!b.pages?.some((p) => p.words !== null);
const findWord = (b: ReviewBill, id: string | null) => (id ? (wordsOf(b).find((w) => w.id === id) ?? null) : null);

// ---------- the viewer ----------

export type ViewState = {
  bill: ReviewBill;
  ctx: Ctx;
  focus: Focus | null;
  hover: FieldKey | null;
  locating: FieldKey | null;
  zoom: "field" | "page";
};
export type ViewHooks = {
  onBox(k: FieldKey): void;
  onHover(k: FieldKey | null): void;
  onPoint(k: FieldKey, text: string | null, at: Place): void;
  /** Focus left the pane by key while pointing: pointing ends, said aloud (R5-11). */
  onLeave(): void;
  onOpenBill(ref: string): void;
  onCamera?(): void;
  say(text: string): void;
  viaPointer(): boolean;
};
type Opts = { pad?: number; pills?: boolean; inline?: boolean };
type Cam = { s: number; tx: number; ty: number };

export class Viewer {
  host: HTMLElement;
  cam: HTMLElement;
  doc: HTMLElement | null = null;
  chip: HTMLElement;
  cap: HTMLElement;
  ph: HTMLElement;
  pgEl: HTMLElement;
  c: Cam = { s: 1, tx: 0, ty: 0 };
  pg = 0; // the page in view, from 0
  st!: ViewState;
  private key = "";
  private boxes = new Map<string, HTMLElement>();
  private sheets: HTMLElement[] = [];
  private L = { pw: 0, tops: [] as number[], hs: [] as number[], H: 0, hw: 0, hh: 0 };
  private ptrs = new Map<number, { x: number; y: number }>();
  private drag: { x: number; y: number; moved: boolean; word: HTMLElement | null; p0: { page: number; pt: [number, number] } | null; pinch?: boolean } | null = null;
  private draft: HTMLElement | null = null;
  private corner: { page: number; pt: [number, number] } | null = null;
  private cornerEl: HTMLElement | null = null;
  private said: string | null = null;
  private kw: boolean | undefined;
  private locF = false;
  private ro: ResizeObserver;
  private t = 0;
  private pillsHtml = "";

  constructor(host: HTMLElement, private o: Opts, private h: ViewHooks) {
    this.host = host;
    host.classList.add("vw");
    host.innerHTML = '<div class="cam"></div><div class="vw-chip" hidden></div><div class="vw-cap" hidden></div><div class="vw-ph" hidden></div><div class="pages" hidden></div>';
    [this.cam, this.chip, this.cap, this.ph, this.pgEl] = [...host.children] as HTMLElement[];
    this.cam.addEventListener("transitionend", (e) => {
      if (e.propertyName === "transform") this.h.onCamera?.();
    });
    host.addEventListener("wheel", this.wheel, { passive: false });
    host.addEventListener("pointerdown", this.down);
    host.addEventListener("keydown", this.wordKey);
    host.addEventListener("focusin", this.wordIn);
    host.addEventListener("focusout", this.leave);
    this.pgEl.addEventListener("click", this.pill);
    (host as HTMLElement & { _v?: Viewer })._v = this;
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(host);
    this.ro.observe(this.chip);
  }
  destroy() {
    this.ro.disconnect();
    clearTimeout(this.t);
    this.unbind();
    this.host.removeEventListener("wheel", this.wheel);
    this.host.removeEventListener("pointerdown", this.down);
    this.host.removeEventListener("keydown", this.wordKey);
    this.host.removeEventListener("focusin", this.wordIn);
    this.host.removeEventListener("focusout", this.leave);
  }
  get bill() {
    return this.st.bill;
  }
  get pageCount() {
    return this.bill.pages?.length ?? 0;
  }

  /** The comp's update for a reason: hover refreshes; zoom moves the camera; anything else refreshes and moves it. */
  update(st: ViewState, reason: string) {
    this.st = st;
    if (reason === "hover") return this.refresh();
    if (reason === "zoom") return this.go(true);
    this.refresh();
    if (reason === "bill") this.enter();
    this.go(reason !== "bill" && reason !== "sim");
  }

  private build() {
    const b = this.bill;
    this.key = `${b.ref}|${(b.pages ?? []).map((p) => `${p.number}:${p.src ? p.src.length : "x"}`).join()}`;
    this.cam.innerHTML = "";
    this.boxes.clear();
    this.sheets = [];
    this.corner = null;
    this.cornerEl = null;
    this.kw = undefined;
    this.pg = 0;
    this.doc = null;
    if (!b.pages) return;
    const doc = document.createElement("div");
    doc.className = "page doc";
    for (const [i, p] of b.pages.entries()) {
      const s = document.createElement("div");
      s.className = p.src ? "sheet" : "sheet miss";
      s.dataset.p = String(p.number);
      if (p.src) {
        const img = document.createElement("img");
        img.src = p.src;
        img.width = p.width;
        img.height = p.height;
        img.alt = W.ARIA.pageAlt(b.ref, p.number);
        img.draggable = false;
        img.decoding = "async";
        if (i >= 2) img.loading = "lazy";
        s.append(img);
        const wl = document.createElement("div");
        wl.className = "wl";
        for (const w of readingLines((p.words ?? []).map((x) => ({ ...x, page: p.number }))).flat()) {
          const e = document.createElement("div");
          e.className = "it";
          e.dataset.ocr = "1";
          e.dataset.id = w.id;
          e.textContent = w.text;
          const [x, y, ww, hh] = w.rect;
          e.style.cssText = `left:${x}%;top:${y}%;width:${ww}%;height:${hh}%`;
          wl.append(e);
        }
        s.append(wl);
      } else s.insertAdjacentHTML("beforeend", `<span>${escHtml(W.PREVIEW_UNAVAILABLE)}</span>`);
      const ov = document.createElement("div");
      ov.className = "ov";
      s.append(ov);
      doc.append(s);
      this.sheets.push(s);
    }
    this.doc = doc;
    this.cam.append(doc);
  }
  enter() {
    this.cam.classList.remove("enter");
    void this.cam.offsetWidth;
    this.cam.classList.add("enter");
  }
  private sheetOf(page: number) {
    return this.sheets.find((s) => s.dataset.p === String(page)) ?? null;
  }
  private idx(page: number) {
    return Math.max(0, this.bill.pages?.findIndex((p) => p.number === page) ?? 0);
  }

  /** Run: a page as wide as lets one page and a sliver of the next fit; one page fits the pane as before. */
  layout() {
    const ch = this.chip.hidden ? 0 : this.chip.offsetHeight;
    const hw = this.host.clientWidth;
    const hh = this.host.clientHeight - ch;
    const pages = this.st?.bill.pages;
    if (!hw || hh <= 0 || !pages || !this.doc) return;
    const pad = this.o.pad ?? 16;
    const multi = pages.length > 1;
    const asp = pages[0].width / pages[0].height;
    const pw = Math.max(50, Math.min(hw - 2 * pad, (hh - 2 * pad - (multi ? RUN_SLIVER : 0)) * asp));
    let y = 0;
    const tops: number[] = [];
    const hs: number[] = [];
    pages.forEach((p, i) => {
      if (i) y += GAP * pw;
      tops.push(y);
      hs.push((pw * p.height) / p.width);
      y += hs[i];
    });
    this.L = { pw, tops, hs, H: y, hw, hh };
    this.doc.style.width = `${pw}px`;
    this.doc.style.height = `${y}px`;
    this.sheets.forEach((s, i) => (s.style.cssText = `top:${tops[i]}px;height:${hs[i]}px`));
    this.placePills();
    this.go(false);
  }
  private placePills() {
    const loc = !!this.st?.locating;
    this.pgEl.style.bottom = `${(this.chip.hidden ? 0 : this.chip.offsetHeight) + (loc ? this.cap.offsetHeight : 0) + 12}px`;
  }
  /** Canvas pixels of a rectangle on a page. */
  private px(at: Place): [number, number, number, number] {
    const i = this.idx(at.page);
    const { pw, tops, hs } = this.L;
    const r = at.rect;
    return [(r[0] / 100) * pw, tops[i] + (r[1] / 100) * hs[i], (r[2] / 100) * pw, (r[3] / 100) * hs[i]];
  }
  apply(anim: boolean) {
    const { pw, H, hw, hh } = this.L;
    const s = this.c.s;
    if (pw) {
      // a quarter of the pane always shows some of the document (inventory row 13)
      this.c.tx = clamp(this.c.tx, hw * 0.25 - pw * s, hw * 0.75);
      this.c.ty = clamp(this.c.ty, hh * 0.25 - H * s, hh * 0.75);
    }
    const moving = anim && !reduced();
    this.cam.style.transition = moving ? "transform var(--t-settle) var(--e-settle)" : "none";
    this.cam.style.transform = `translate(${this.c.tx}px,${this.c.ty}px) scale(${s})`;
    this.cam.style.setProperty("--zi", String(1 / s));
    if (pw) this.track();
    if (!moving && this.h.onCamera) {
      clearTimeout(this.t);
      this.t = window.setTimeout(() => this.h.onCamera?.(), 30);
    }
  }
  /** The page in view is the one under the pane's middle line. */
  private track() {
    const { tops, hs, hh } = this.L;
    const y = (hh / 2 - this.c.ty) / this.c.s;
    const i = tops.findIndex((t, j) => y < t + hs[j] + GAP * this.L.pw);
    this.pg = i < 0 ? tops.length - 1 : i;
    this.pills();
  }
  fit(anim = true) {
    const { pw, tops, hs, hw, hh } = this.L;
    if (!pw) return;
    const pad = this.o.pad ?? 16;
    const n = tops.length;
    if (n === 1) this.c = { s: 1, tx: (hw - pw) / 2, ty: (hh - hs[0]) / 2 };
    else {
      const i = clamp(this.pg, 0, n - 1);
      this.c = { s: 1, tx: (hw - pw) / 2, ty: i < n - 1 ? pad - tops[i] : hh - pad - tops[i] - hs[i] };
    }
    this.apply(anim);
  }
  go(anim = true) {
    if (!this.st) return;
    if (this.st.locating && this.c.s > 1) return; // R3-12: pointing keeps a zoomed-in page
    const f = this.st.focus;
    if (this.st.zoom === "field" && f && f !== "confirm" && !this.st.locating) this.focusKey(f, anim);
    else this.fit(anim);
  }
  /** A pill, PageDown or PageUp: travel to that page and fit it. */
  turnTo(i: number) {
    const n = this.pageCount;
    if (n < 2 || !this.L.pw) return;
    this.pg = clamp(i, 0, n - 1);
    this.st = { ...this.st, zoom: "page" };
    this.fit(true);
  }
  private rectsFor(key: FieldKey): { r: Place; l: Place | null }[] | null {
    const b = this.bill;
    const f = b.fields[key];
    const lab = (id: string | null) => {
      const w = findWord(b, id);
      return w ? { page: w.page, rect: w.rect } : null;
    };
    const out: { r: Place; l: Place | null }[] = [];
    if (f.candidates && !f.confirmed) f.candidates.forEach((c) => out.push({ r: c.box, l: lab(c.labelWord) }));
    else if (f.box) out.push({ r: f.box, l: lab(f.labelWord) });
    return out.length ? out : null;
  }
  /** Focus goes to the value, on whatever page it is; no box: fit (row 12). */
  focusKey(key: FieldKey, anim = true) {
    if (!this.L.pw) return;
    const rs = this.rectsFor(key);
    if (!rs) return this.fit(anim);
    this.pg = this.idx(rs[0].r.page);
    let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;
    for (const { r } of rs) {
      const a = this.px(r);
      bx0 = Math.min(bx0, a[0]); by0 = Math.min(by0, a[1]); bx1 = Math.max(bx1, a[0] + a[2]); by1 = Math.max(by1, a[1] + a[3]);
    }
    let ux0 = bx0, uy0 = by0, ux1 = bx1, uy1 = by1;
    for (const { l } of rs)
      if (l && l.page === rs[0].r.page) {
        const a = this.px(l);
        ux0 = Math.min(ux0, a[0]); uy0 = Math.min(uy0, a[1]); ux1 = Math.max(ux1, a[0] + a[2]); uy1 = Math.max(uy1, a[1] + a[3]);
      }
    const { hw, hh } = this.L;
    const cx = (ux0 + ux1) / 2;
    const cy = (uy0 + uy1) / 2;
    const s = clamp(Math.min((0.35 * hw) / (bx1 - bx0), (0.85 * hw) / (ux1 - ux0), (0.8 * hh) / Math.max(uy1 - uy0, 1)), 1, 3);
    this.c = { s, tx: hw / 2 - s * cx, ty: hh / 2 - s * cy };
    this.apply(anim);
  }
  zoomAt(x: number, y: number, f: number) {
    const r = this.host.getBoundingClientRect();
    const px = x - r.left;
    const py = y - r.top;
    const s2 = clamp(this.c.s * f, 1, 6);
    const k = s2 / this.c.s;
    this.c = { s: s2, tx: px - (px - this.c.tx) * k, ty: py - (py - this.c.ty) * k };
    this.apply(false);
  }
  /** Question D: the wheel moves the page; a pinch, or Ctrl or Cmd with the wheel, zooms. */
  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    if (!this.L.pw) return;
    if (e.ctrlKey || e.metaKey) this.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
    else {
      this.c.tx -= e.deltaX;
      this.c.ty -= e.deltaY;
      this.apply(false);
    }
  };

  // ---------- pointing ----------
  /** Where a pointer is: the page under it (or `page`, held), and the point in percent of that page. */
  private at(e: { clientX: number; clientY: number }, page?: number): { page: number; pt: [number, number] } | null {
    const sheets = page === undefined ? this.sheets : this.sheets.filter((s) => s.dataset.p === String(page));
    let best: { page: number; pt: [number, number]; d: number } | null = null;
    for (const s of sheets) {
      const r = s.getBoundingClientRect();
      const d = e.clientY < r.top ? r.top - e.clientY : e.clientY > r.bottom ? e.clientY - r.bottom : 0;
      if (!best || d < best.d) best = { page: Number(s.dataset.p), pt: [clamp(((e.clientX - r.left) / r.width) * 100, 0, 100), clamp(((e.clientY - r.top) / r.height) * 100, 0, 100)], d };
    }
    return best && { page: best.page, pt: best.pt };
  }
  private down = (e: PointerEvent) => {
    const t = e.target as HTMLElement;
    if (!this.doc || t.closest(".bx") || t.closest(".pages,.vw-chip,.vw-ph")) return;
    if (e.button !== 0) return;
    if (e.pointerType === "touch" && this.c.s === 1 && !this.st.locating && this.o.inline) return; // R3-13: let the column scroll
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.drag) {
      this.drag.pinch = true; // R3-12: a second finger is a pinch
      this.draft?.remove();
      this.draft = null;
      return;
    }
    this.drag = { x: e.clientX, y: e.clientY, moved: false, word: t.closest(".it[data-ocr]"), p0: this.st.locating ? this.at(e) : null };
    addEventListener("pointermove", this.move);
    addEventListener("pointerup", this.release);
    addEventListener("pointercancel", this.release);
  };
  private unbind() {
    removeEventListener("pointermove", this.move);
    removeEventListener("pointerup", this.release);
    removeEventListener("pointercancel", this.release);
  }
  private move = (e: PointerEvent) => {
    const d = this.drag;
    const p = this.ptrs.get(e.pointerId);
    if (!d || !p) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = true;
    if (this.ptrs.size !== 2 && this.st.locating && !d.pinch && d.p0) {
      if (d.moved) {
        const q = this.at(e, d.p0.page)!; // a region is held to the page it began on
        const [a, b] = d.p0.pt;
        const [x, y] = q.pt;
        if (!this.draft) {
          this.draft = document.createElement("div");
          this.draft.className = "bx you vw-draft";
          this.sheetOf(d.p0.page)?.querySelector(".ov")?.append(this.draft);
        }
        this.draft.style.cssText = `left:${Math.min(a, x)}%;top:${Math.min(b, y)}%;width:${Math.abs(x - a)}%;height:${Math.abs(y - b)}%`;
      }
      return;
    }
    if (this.ptrs.size === 2) {
      this.draft?.remove();
      this.draft = null;
      const o = [...this.ptrs.values()];
      const other = this.ptrs.get([...this.ptrs.keys()].find((i) => i !== e.pointerId)!)!;
      const d0 = Math.hypot(o[0].x - o[1].x, o[0].y - o[1].y);
      this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const d1 = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (d0 > 0) this.zoomAt((e.clientX + other.x) / 2, (e.clientY + other.y) / 2, d1 / d0);
      return;
    }
    this.c.tx += e.clientX - p.x;
    this.c.ty += e.clientY - p.y;
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (d.moved) this.apply(false);
  };
  private release = (e: PointerEvent) => {
    const d = this.drag;
    this.ptrs.delete(e.pointerId);
    if (this.ptrs.size) return;
    this.unbind();
    this.drag = null;
    if (!d) return;
    this.draft?.remove();
    this.draft = null;
    const k = this.st.locating;
    if (!k || d.pinch || e.type === "pointercancel") return;
    // R3-Q2b: two clicks or taps mark a region, first corner then the opposite one
    if (!d.moved && this.corner) {
      const q = this.at(e, this.corner.page)!;
      const [a, b] = this.corner.pt;
      const [x, y] = q.pt;
      if (Math.abs(x - a) < 0.5 || Math.abs(y - b) < 0.3) return this.setCorner(q);
      const page = this.corner.page;
      this.clearCorner();
      return this.region(k, { page, rect: [Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)] });
    }
    if (!d.moved && d.word) {
      const w = findWord(this.bill, d.word.dataset.id!);
      if (w) return this.fin(k, w.text, { page: w.page, rect: w.rect });
    }
    if (!d.moved && d.p0) return this.setCorner(d.p0);
    if (d.p0) {
      const q = this.at(e, d.p0.page)!;
      const [a, b] = d.p0.pt;
      const [x, y] = q.pt;
      this.clearCorner();
      this.region(k, { page: d.p0.page, rect: [Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)] });
    }
  };
  private setCorner(p: { page: number; pt: [number, number] }) {
    this.corner = p;
    if (!this.cornerEl || this.cornerEl.parentElement !== this.sheetOf(p.page)?.querySelector(".ov")) {
      this.cornerEl?.remove();
      this.cornerEl = document.createElement("div");
      this.cornerEl.className = "vw-corner";
      this.sheetOf(p.page)?.querySelector(".ov")?.append(this.cornerEl);
    }
    this.cornerEl.style.left = `${p.pt[0]}%`;
    this.cornerEl.style.top = `${p.pt[1]}%`;
    this.caption();
  }
  private clearCorner() {
    this.corner = null;
    this.cornerEl?.remove();
    this.cornerEl = null;
    if (this.st?.locating) this.caption(false);
  }
  /** A region takes the printed words inside it when there is a text layer, else it marks only. */
  private region(k: FieldKey, at: Place) {
    const p = this.bill.pages?.find((x) => x.number === at.page);
    const r = at.rect;
    const ws = (p?.words ?? []).filter((w) => w.rect[0] < r[0] + r[2] && w.rect[0] + w.rect[2] > r[0] && w.rect[1] < r[1] + r[3] && w.rect[1] + w.rect[3] > r[1]);
    if (ws.length) {
      const x0 = Math.min(...ws.map((w) => w.rect[0]));
      const y0 = Math.min(...ws.map((w) => w.rect[1]));
      const x1 = Math.max(...ws.map((w) => w.rect[0] + w.rect[2]));
      const y1 = Math.max(...ws.map((w) => w.rect[1] + w.rect[3]));
      this.fin(k, readingLines(ws.map((w) => ({ ...w, page: at.page }))).flat().map((w) => w.text).join(" "), { page: at.page, rect: [x0, y0, x1 - x0, y1 - y0] as Rect });
    } else this.fin(k, null, at);
  }
  /** Finish after the tap's own click has landed, so it cannot hit what the closing layer uncovers. */
  private fin(k: FieldKey, text: string | null, at: Place) {
    setTimeout(() => {
      if (this.st.locating === k) this.h.onPoint(k, text, at);
    }, 0);
  }
  private wordKey = (e: KeyboardEvent) => {
    const w = (e.target as HTMLElement).closest?.(".it[data-ocr]") as HTMLElement | null;
    const k = this.st.locating;
    if (!w || !k || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    e.stopPropagation();
    const word = findWord(this.bill, w.dataset.id!);
    if (word) this.h.onPoint(k, word.text, { page: word.page, rect: word.rect });
  };
  /** The camera follows the word in focus (r3:1070-1071). */
  private wordIn = (e: FocusEvent) => {
    const w = (e.target as HTMLElement).closest?.(".it[data-ocr]");
    if (!w) return;
    this.host.scrollTop = this.host.scrollLeft = 0;
    const hr = this.host.getBoundingClientRect();
    const wr = w.getBoundingClientRect();
    if (wr.left < hr.left || wr.right > hr.right || wr.top < hr.top || wr.bottom > hr.bottom) {
      this.c.tx += hr.left + hr.width / 2 - (wr.left + wr.width / 2);
      this.c.ty += hr.top + hr.height / 2 - (wr.top + wr.height / 2);
      this.apply(false);
    }
  };
  private leave = (e: FocusEvent) => {
    if (!this.st?.locating || this.h.viaPointer() || this.host.contains(e.relatedTarget as Node)) return;
    setTimeout(() => {
      if (this.host.contains(document.activeElement)) return;
      this.h.onLeave();
    }, 0);
  };
  /** While pointing: ← → walk words, ↑ ↓ lines, Home End the ends, over the whole document (D4). */
  walk(key: string) {
    const lines = readingLines(wordsOf(this.bill));
    const flat = lines.flat();
    if (!flat.length) return;
    const cur = (document.activeElement as HTMLElement | null)?.closest?.(".it[data-ocr]") as HTMLElement | null;
    const i = cur ? flat.findIndex((w) => w.id === cur.dataset.id) : -1;
    const cx = (w: Wd) => w.rect[0] + w.rect[2] / 2;
    let t: Wd;
    if (key === "Home") t = flat[0];
    else if (key === "End") t = flat.at(-1)!;
    else if (i < 0) t = flat[0];
    else if (key === "ArrowLeft" || key === "ArrowRight") t = flat[clamp(i + (key === "ArrowRight" ? 1 : -1), 0, flat.length - 1)];
    else {
      const w0 = flat[i];
      const li = lines.findIndex((l) => l.includes(w0));
      t = lines[clamp(li + (key === "ArrowDown" ? 1 : -1), 0, lines.length - 1)].reduce((a, c) => (Math.abs(cx(c) - cx(w0)) < Math.abs(cx(a) - cx(w0)) ? c : a));
    }
    (this.host.querySelector(`.it[data-ocr][data-id="${CSS.escape(t.id)}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  }
  /** The caption is the pane's name and is spoken when it changes (B3). */
  caption(speak = true) {
    const t = this.capText();
    this.cap.textContent = t;
    this.host.setAttribute("aria-label", t);
    if (speak && this.said !== t) {
      this.said = t;
      this.h.say(t);
    }
  }
  /** Keyboard users get the word keys; touch has no Esc (R5-7). */
  private capText() {
    const k = this.st.locating!;
    const c = coarse();
    const esc = c ? "" : W.caption.esc;
    if (this.corner) return W.caption.opposite(k, c) + esc;
    if (!hasText(this.bill)) return W.caption.noText(k, c) + esc;
    return W.caption.text(k, c) + (this.host.closest(".kbd") ? W.caption.keys : "") + esc;
  }
  boxEl(key: FieldKey) {
    for (const e of this.boxes.values()) if (e.dataset.k === key) return e;
    return null;
  }

  refresh() {
    const st = this.st;
    const b = st.bill;
    const key = `${b.ref}|${(b.pages ?? []).map((p) => `${p.number}:${p.src ? p.src.length : "x"}`).join()}`;
    if (key !== this.key) {
      this.build();
      this.layout();
    }
    const loc = !!st.locating;
    this.host.classList.toggle("locating", loc);
    if (!loc) this.clearCorner();
    const kw = loc && hasText(b);
    if (this.kw !== kw) {
      this.kw = kw;
      for (const w of this.host.querySelectorAll<HTMLElement>(".it[data-ocr]")) {
        if (kw) {
          w.tabIndex = 0;
          w.setAttribute("role", "button");
        } else {
          w.removeAttribute("tabindex");
          w.removeAttribute("role");
        }
      }
    }
    // D4: pointing starts on the field's printed label word, else the first word of the page in view, else the pane
    if (loc && !this.locF && this.host.offsetParent) {
      this.locF = true;
      this.host.tabIndex = -1;
      const f = b.fields[st.locating!];
      const lab = f.labelWord ?? f.candidates?.[0]?.labelWord ?? null;
      const inView = this.sheets[this.pg];
      const sel = (id: string) => this.host.querySelector<HTMLElement>(`.it[data-ocr][data-id="${CSS.escape(id)}"]`);
      ((kw && ((lab && sel(lab)) || inView?.querySelector<HTMLElement>(".it[data-ocr]") || this.host.querySelector<HTMLElement>(".it[data-ocr]"))) || this.host).focus({ preventScroll: true });
    } else if (!loc && this.locF) {
      this.locF = false;
      this.host.removeAttribute("tabindex");
    }
    syncBoxes((page) => this.sheetOf(page)?.querySelector<HTMLElement>(".ov") ?? null, this.boxes, boxesFor(b, st.ctx.bills), {
      focus: st.focus,
      hover: st.hover,
      onBox: (k) => {
        if (!this.st.locating) this.h.onBox(k);
      },
      onHover: (k) => this.h.onHover(k),
    });
    const noP = b.pages === null;
    this.ph.hidden = !noP;
    this.cam.style.visibility = noP ? "hidden" : "";
    if (noP) {
      const html = `<b>${escHtml(W.PREVIEW_UNAVAILABLE)}</b>${b.sourceUrl ? `<a href="${escHtml(b.sourceUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(W.OPEN_PAPERLESS)}</a>` : ""}`;
      if (this.ph.innerHTML !== html) this.ph.innerHTML = html;
    }
    const chipOn = !noP && !hasText(b);
    if (this.chip.hidden === chipOn) {
      this.chip.hidden = !chipOn;
      this.chip.textContent = W.NO_TEXT_CHIP;
    }
    this.cap.hidden = !loc;
    if (loc) {
      this.host.setAttribute("role", "group");
      this.caption();
    } else {
      this.said = null;
      this.host.removeAttribute("aria-label");
      this.host.removeAttribute("role");
    }
    this.placePills();
    this.pills();
  }

  /** Page pills: one per page of this Bill; or, for an invoice that shares its file, one per invoice, which open that Bill. */
  private pills() {
    const el = this.pgEl;
    const b = this.st.bill;
    let html = "";
    if (b.pages && b.pages.length > 1) {
      const key = this.st.hover ?? (this.st.focus && this.st.focus !== "confirm" ? this.st.focus : "total");
      const f = b.fields[key];
      const r = f.box ?? (f.candidates && !f.confirmed ? f.candidates[0].box : null);
      const hp = r ? this.idx(r.page) : -1;
      html = b.pages
        .map((p, i) => `<button type="button" tabindex="-1" class="${i === this.pg ? "" : "dim"}${i === hp ? " has" : ""}" data-pg="${i}"${i === this.pg ? ' aria-current="true"' : ""}>${W.pageWord(p.number)}</button>`)
        .join("");
    } else if (this.o.pills && b.invoiceOf) {
      html = mates(b, this.st.ctx.bills)
        .map((m) => `<button type="button" tabindex="-1" class="${m.ref === b.ref ? "" : "dim"}" data-ref="${m.ref}">${W.pageRange(...m.invoiceOf!.pages)}</button>`)
        .join("");
    } else if (this.o.pills && b.pages) html = `<span class="pg1">${W.pageWord(b.pages[0].number)}</span>`;
    if (this.pillsHtml !== html) {
      this.pillsHtml = html;
      el.innerHTML = html;
    }
    el.hidden = !html;
  }
  private pill = (e: MouseEvent) => {
    const t = (e.target as HTMLElement).closest("button");
    if (!t) return;
    if (t.dataset.ref) this.h.onOpenBill(t.dataset.ref);
    else if (t.dataset.pg) this.turnTo(Number(t.dataset.pg));
  };
}

/** One viewer on a host element, kept for the element's life and fed each render. */
export function useViewer(host: React.RefObject<HTMLDivElement | null>, opts: Opts, hooks: ViewHooks, st: ViewState | null, reason: string, tick: number) {
  const vw = useRef<Viewer | null>(null);
  const hk = useRef(hooks);
  hk.current = hooks;
  useLayoutEffect(() => {
    if (!host.current) return;
    const proxy: ViewHooks = new Proxy({} as ViewHooks, { get: (_, p) => (hk.current as unknown as Record<string | symbol, unknown>)[p] });
    vw.current = new Viewer(host.current, opts, proxy);
    return () => {
      vw.current?.destroy();
      vw.current = null;
    };
    // the viewer lives as long as its host
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);
  useLayoutEffect(() => {
    if (st && vw.current && reason !== "none") vw.current.update(st, reason);
    // tick says something changed; st is rebuilt every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, st?.bill]);
  return vw;
}

// ---------- crops ----------

export type CropOpts = { h: number; cand?: number; label?: boolean; tag?: boolean };
/** The crop's frame: the value's own page around its box and label, its box whole (comp 622-657; D1 in the hero). */
function layoutCrop(fr: HTMLElement, c: { page: { width: number; height: number }; box: Rect; lab: Rect | null; right: boolean }) {
  const fw = fr.clientWidth;
  const fh = fr.clientHeight;
  if (!fw) return;
  const PWc = 1000;
  const PH = (PWc * c.page.height) / c.page.width;
  let [x0, y0, x1, y1] = [c.box[0], c.box[1], c.box[0] + c.box[2], c.box[1] + c.box[3]];
  const bh = (c.box[3] * PH) / 100;
  const pad = 1.5 * bh;
  if (c.lab) {
    x0 = Math.min(x0, c.lab[0]); y0 = Math.min(y0, c.lab[1]); x1 = Math.max(x1, c.lab[0] + c.lab[2]); y1 = Math.max(y1, c.lab[1] + c.lab[3]);
  }
  const L = x0 * 10 - pad;
  const R = x1 * 10 + pad;
  const cx = ((x0 + x1) / 2) * 10;
  const cy = (((y0 + y1) / 2) * PH) / 100;
  const T = (y0 * PH) / 100 - pad * 0.6;
  const B = (y1 * PH) / 100 + pad * 0.6;
  const k0 = Math.min(fw / (R - L), fh / (B - T));
  const k = Math.max(k0, Math.min(fw / PWc, (fh * 0.9) / bh));
  let tx = fw / 2 - cx * k;
  let ty = fh / 2 - cy * k;
  if (c.right) tx = fw - 12 - (c.box[0] + c.box[2]) * 10 * k; // D1: the printed box ends 12px inside the right edge
  if (PWc * k >= fw) tx = clamp(tx, fw - PWc * k, 0);
  if (PH * k >= fh) ty = clamp(ty, fh - PH * k, 0);
  const cin = fr.firstElementChild as HTMLElement;
  cin.style.transform = `translate(${tx}px,${ty}px) scale(${k})`;
  cin.style.setProperty("--zi", String(1 / k));
}

/** The box a crop shows for a field: a candidate's, the value's, or the printed one kept for a typed value (comp 625-627). */
export function cropPlace(b: ReviewBill, k: FieldKey, cand?: number): { box: Place; label: string | null } | null {
  const f = b.fields[k];
  if (f.candidates && !f.confirmed) {
    const c = f.candidates[cand ?? 0];
    return { box: c.box, label: c.labelWord };
  }
  if (f.box) return { box: f.box, label: f.labelWord };
  if (f.printedBox) return { box: f.printedBox, label: f.labelWord };
  return null;
}

export function Crop({ bill, bills, k, o, right, act }: { bill: ReviewBill; bills: readonly ReviewBill[]; k: FieldKey; o: CropOpts; right?: boolean; act?: "view" }) {
  const ref = useRef<HTMLDivElement>(null);
  const place = cropPlace(bill, k, o.cand)!;
  const page = bill.pages!.find((p) => p.number === place.box.page)!;
  const lab = o.label === false ? null : findWord(bill, place.label);
  const multi = (bill.pages?.length ?? 0) > 1;
  const f = bill.fields[k];
  const name =
    (o.cand !== undefined && f.candidates
      ? W.ARIA.candidateCrop(k, f.candidates.map((c, i) => (c.box.page === place.box.page && c.box.rect.join() === place.box.rect.join() ? i + 1 : 0)).filter(Boolean).join(" or "))
      : W.ARIA.asPrinted(k)) + (multi ? W.ARIA.onPage(page.number) : "");
  const spec = JSON.stringify([place, lab?.rect ?? null, boxesFor(bill, bills).filter((x) => x.key === k)]);
  useLayoutEffect(() => {
    const fr = ref.current;
    if (!fr) return;
    const cin = fr.firstElementChild as HTMLElement;
    cin.innerHTML = "";
    const pg = document.createElement("div");
    pg.className = "sheet";
    pg.style.cssText = `width:1000px;height:${(1000 * page.height) / page.width}px`;
    const img = document.createElement("img");
    img.src = page.src!;
    img.alt = "";
    img.width = page.width;
    img.height = page.height;
    const ov = document.createElement("div");
    ov.className = "ov";
    pg.append(img, ov);
    cin.append(pg);
    let bl = boxesFor(bill, bills).filter((x) => x.key === k);
    if (o.cand !== undefined) bl = bl.filter((x) => x.at.page === place.box.page && x.at.rect.join() === place.box.rect.join());
    syncBoxes(() => ov, new Map(), bl, {});
    const c = { page, box: place.box.rect, lab: lab && lab.page === place.box.page ? lab.rect : null, right: !!right };
    layoutCrop(fr, c);
    const ro = new ResizeObserver(() => layoutCrop(fr, c));
    ro.observe(fr);
    return () => ro.disconnect();
    // spec holds every input the drawing reads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, page.src, right]);
  return (
    <div ref={ref} className="crop" style={{ height: o.h, cursor: act ? "zoom-in" : undefined }} role="img" aria-label={name} data-act={act}>
      <div className="cin" aria-hidden="true" />
      {multi && (
        <span className="cpg" aria-hidden="true">
          {W.pageWord(page.number)}
        </span>
      )}
    </div>
  );
}

/** A slot for a value with no place: "Not found on the page · Point to it", "Nothing read", "Preview unavailable" (Q22). */
export function Slot({ bill, k, h, words, point }: { bill: ReviewBill; k: FieldKey; h: number; words: "missing" | "notFound" | "preview"; point?: boolean }) {
  const first = bill.pages?.find((p) => p.src);
  const thumb = first && (
    <div className="thumb" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={first.src!} alt="" style={{ height: Math.min(44, h - 8), width: (Math.min(44, h - 8) * first.width) / first.height }} />
    </div>
  );
  const head = words === "missing" ? W.NOTHING_READ : words === "preview" ? W.PREVIEW_UNAVAILABLE : W.NOT_FOUND_SLOT;
  if (!point)
    return (
      <div className="crop slot" style={{ height: h }}>
        {thumb}
        <span>
          <b>{head}</b>
        </span>
      </div>
    );
  return (
    <button type="button" className="crop slot" style={{ height: h }} data-act="locate" data-key={k}>
      {thumb}
      {h >= 60 ? (
        <span>
          <b>{head}</b>
          {W.J}
          <u>{W.ACT.point}</u>
          <span className="sr"> ({W.NAMEL[k]})</span>
        </span>
      ) : (
        <span>
          <b>{W.NAMES[k]}</b>
          {W.J}
          <u>{W.ACT.point}</u>
        </span>
      )}
    </button>
  );
}

// ---------- the leader: a lit wire from the focused row to its box (laptop only) ----------

export function useLeader() {
  const t = useRef(0);
  useEffect(() => () => clearTimeout(t.current), []);
  /** Appears 280ms after the page and camera are still; leaves at once (R3-6). */
  return function lead(svg: SVGSVGElement | null, draw: () => void, delay = 280) {
    clearTimeout(t.current);
    if (!svg) return;
    svg.classList.remove("on");
    t.current = window.setTimeout(function tick() {
      const busy = svg.ownerDocument.querySelector(".A-pane .cam")?.getAnimations({ subtree: true }).some((a) => a.playState === "running");
      if (busy) {
        t.current = window.setTimeout(tick, 50);
        return;
      }
      draw();
    }, reduced() ? 0 : delay);
  };
}
/** Draws the leader to the hovered or focused value's box, or at 40% to the total's; none for a value not on the page. */
export function drawLeader(svg: SVGSVGElement, main: HTMLElement, pane: HTMLElement, scroll: HTMLElement, vw: Viewer, bill: ReviewBill, key: FieldKey | null) {
  svg.innerHTML = "";
  const has = !!key && !!vw.boxEl(key);
  const k: FieldKey = has ? key! : "total";
  const be = vw.boxEl(k);
  const row = scroll.querySelector<HTMLElement>(`.ft[data-key="${k}"]`);
  if (!be || !row) return;
  const f = bill.fields[k];
  if (!f.box && f.printedBox) return; // B6: no leader for a value that is not on the page
  const A = main.getBoundingClientRect();
  const br = be.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  const pr = pane.getBoundingClientRect();
  const tg = be.matches(".cd,.conf,.you") ? be.querySelector(".tag") : null;
  const tr = tg?.getBoundingClientRect();
  const bx = tr ? tr.right : br.right;
  const by = br.top + br.height / 2;
  if (bx < pr.left || bx > pr.right || by < pr.top || by > pr.bottom || rr.bottom < 0) return; // only while its box is in the pane
  const x0 = rr.left - A.left;
  const y0 = clamp(rr.top + Math.min(rr.height / 2, 28), rr.top, rr.bottom) - A.top;
  const x1 = bx - A.left + 2;
  const y1 = by - A.top;
  svg.setAttribute("viewBox", `0 0 ${A.width} ${A.height}`);
  const d = `M${x0} ${y0}C${x0 - 70} ${y0} ${x1 + 70} ${y1} ${x1} ${y1}`;
  svg.innerHTML = `<path class="case" d="${d}"/><path d="${d}"/><circle cx="${x1}" cy="${y1}" r="2.5"/>`;
  svg.classList.toggle("dot", !has);
  svg.getBoundingClientRect();
  svg.classList.add("on");
}
