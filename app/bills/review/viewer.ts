// The document pane's camera and pointing: the pages of a Bill in one column (Run), boxes, pointing, captions and page
// pills. The comp's Viewer (bench.html 860-971; round 3's Run, r3:1059-1130) stays an imperative class driven from an
// effect, so a pointer press never rebuilds what is under it and the camera never re-renders React. Its arithmetic is
// pure and exported (runLayout, fitCam, focusCam, clampCam, wheelCam, pageInView, pageTurn, pillsHtml), so a test
// checks the camera without a browser.
import type { FieldKey, Place, Rect, ReviewBill, Word } from "@/src/review/bill-review";
import { FIELD_KEYS } from "@/src/review/bill-review";
import { clamp, type Ctx, disp, type Focus, hasText, sameExpense, shownConf } from "@/src/review/state";
import { stateText, valueText } from "./text";
import * as W from "./words";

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
export function syncBoxes(ovFor: (page: number) => HTMLElement | null, map: Map<string, HTMLElement>, list: BoxSpec[], o: { focus?: Focus | null; hover?: FieldKey | null } & BoxHooks) {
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
export const findWord = (b: ReviewBill, id: string | null) => (id ? (wordsOf(b).find((w) => w.id === id) ?? null) : null);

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
export type ViewerOpts = { pad?: number; pills?: boolean; inline?: boolean };
export type Cam = { s: number; tx: number; ty: number };

// ---------- the camera's arithmetic ----------

/** The pages laid out down one column: page width, each page's top and height, the column's height, and the pane. */
export type Run = { pw: number; tops: number[]; hs: number[]; H: number; hw: number; hh: number };
/** Run: a page as wide as lets one page and a sliver of the next fit; one page fits the pane as before. */
export function runLayout(hw: number, hh: number, pages: readonly { width: number; height: number }[], pad: number): Run | null {
  if (!hw || hh <= 0 || !pages.length) return null;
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
  return { pw, tops, hs, H: y, hw, hh };
}
/** A quarter of the pane always shows some of the document (inventory row 13). */
export const clampCam = (L: Run, c: Cam): Cam => ({ s: c.s, tx: clamp(c.tx, L.hw * 0.25 - L.pw * c.s, L.hw * 0.75), ty: clamp(c.ty, L.hh * 0.25 - L.H * c.s, L.hh * 0.75) });
/** The page in view is the one under the pane's middle line. */
export function pageInView(L: Run, c: Cam): number {
  const y = (L.hh / 2 - c.ty) / c.s;
  const i = L.tops.findIndex((t, j) => y < t + L.hs[j] + GAP * L.pw);
  return i < 0 ? L.tops.length - 1 : i;
}
/** One page: centred. Several: page `pg` at the top, the last one at the foot. */
export function fitCam(L: Run, pg: number, pad: number): Cam {
  const n = L.tops.length;
  if (n === 1) return { s: 1, tx: (L.hw - L.pw) / 2, ty: (L.hh - L.hs[0]) / 2 };
  const i = clamp(pg, 0, n - 1);
  return { s: 1, tx: (L.hw - L.pw) / 2, ty: i < n - 1 ? pad - L.tops[i] : L.hh - pad - L.tops[i] - L.hs[i] };
}
/** PageDown or PageUp from page `from` (from 0): the page to fit, or null past either end. */
export const pageTurn = (from: number, d: number, n: number): number | null => (n < 2 || from + d < 0 || from + d >= n ? null : from + d);
/** Canvas pixels of a rectangle on a page. */
function px(L: Run, b: ReviewBill, at: Place): [number, number, number, number] {
  const i = Math.max(0, b.pages?.findIndex((p) => p.number === at.page) ?? 0);
  const r = at.rect;
  return [(r[0] / 100) * L.pw, L.tops[i] + (r[1] / 100) * L.hs[i], (r[2] / 100) * L.pw, (r[3] / 100) * L.hs[i]];
}
/** Focus goes to the value and its label, on whatever page it is; null when it has no box (then: fit, row 12). */
export function focusCam(L: Run, b: ReviewBill, key: FieldKey): { cam: Cam; pg: number } | null {
  const f = b.fields[key];
  const lab = (id: string | null) => {
    const w = findWord(b, id);
    return w ? { page: w.page, rect: w.rect } : null;
  };
  const rs: { r: Place; l: Place | null }[] = [];
  if (f.candidates && !f.confirmed) f.candidates.forEach((c) => rs.push({ r: c.box, l: lab(c.labelWord) }));
  else if (f.box) rs.push({ r: f.box, l: lab(f.labelWord) });
  if (!rs.length) return null;
  let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;
  for (const { r } of rs) {
    const a = px(L, b, r);
    bx0 = Math.min(bx0, a[0]); by0 = Math.min(by0, a[1]); bx1 = Math.max(bx1, a[0] + a[2]); by1 = Math.max(by1, a[1] + a[3]);
  }
  let ux0 = bx0, uy0 = by0, ux1 = bx1, uy1 = by1;
  for (const { l } of rs)
    if (l && l.page === rs[0].r.page) {
      const a = px(L, b, l);
      ux0 = Math.min(ux0, a[0]); uy0 = Math.min(uy0, a[1]); ux1 = Math.max(ux1, a[0] + a[2]); uy1 = Math.max(uy1, a[1] + a[3]);
    }
  const cx = (ux0 + ux1) / 2;
  const cy = (uy0 + uy1) / 2;
  const s = clamp(Math.min((0.35 * L.hw) / (bx1 - bx0), (0.85 * L.hw) / (ux1 - ux0), (0.8 * L.hh) / Math.max(uy1 - uy0, 1)), 1, 3);
  return { cam: { s, tx: L.hw / 2 - s * cx, ty: L.hh / 2 - s * cy }, pg: Math.max(0, b.pages?.findIndex((p) => p.number === rs[0].r.page) ?? 0) };
}
/** Zoom by `f` about a point of the pane, between 1 and 6. */
export function zoomCam(c: Cam, x: number, y: number, f: number): Cam {
  const s2 = clamp(c.s * f, 1, 6);
  const k = s2 / c.s;
  return { s: s2, tx: x - (x - c.tx) * k, ty: y - (y - c.ty) * k };
}
/** Question D: the wheel moves the page; Ctrl or Cmd with the wheel (and a trackpad pinch, which arrives so) zooms. */
export const wheelCam = (c: Cam, e: { deltaX: number; deltaY: number; ctrlKey: boolean; metaKey: boolean }, at: [number, number]): Cam =>
  e.ctrlKey || e.metaKey ? zoomCam(c, at[0], at[1], Math.exp(-e.deltaY * 0.0015)) : { s: c.s, tx: c.tx - e.deltaX, ty: c.ty - e.deltaY };
/** Page pills: one per page of this Bill, the page in view lit and the one holding `key`'s value tinted; or, for an
 *  invoice that shares its file, one per invoice (`invoices`), which open that Bill. Never a Tab stop. */
export function pillsHtml(b: ReviewBill, bills: readonly ReviewBill[], pg: number, key: FieldKey, invoices: boolean): string {
  if (b.pages && b.pages.length > 1) {
    const f = b.fields[key];
    const r = f.box ?? (f.candidates && !f.confirmed ? f.candidates[0].box : null);
    const hp = r ? b.pages.findIndex((p) => p.number === r.page) : -1;
    return b.pages
      .map((p, i) => `<button type="button" tabindex="-1" class="${i === pg ? "" : "dim"}${i === hp ? " has" : ""}" data-pg="${i}"${i === pg ? ' aria-current="true"' : ""}>${W.pageWord(p.number)}</button>`)
      .join("");
  }
  if (invoices && b.invoiceOf)
    return sameExpense(b, bills)
      .map((m) => `<button type="button" tabindex="-1" class="${m.ref === b.ref ? "" : "dim"}" data-ref="${m.ref}"${m.ref === b.ref ? ' aria-current="true"' : ""}>${W.pageRange(...m.invoiceOf!.pages)}</button>`)
      .join("");
  return "";
}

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
  private L: Run = { pw: 0, tops: [], hs: [], H: 0, hw: 0, hh: 0 };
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
  private pillsNow = "";

  constructor(host: HTMLElement, private o: ViewerOpts, private h: ViewHooks) {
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
        s.style.setProperty("--page", `url(${JSON.stringify(p.src)})`); // forced colours draw the page's ink from it (review.css)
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


  /** Lays the pages down one column at the pane's measured size (runLayout), then puts the camera back. */
  layout() {
    const ch = this.chip.hidden ? 0 : this.chip.offsetHeight;
    const pages = this.st?.bill.pages;
    const L = pages && this.doc ? runLayout(this.host.clientWidth, this.host.clientHeight - ch, pages, this.o.pad ?? 16) : null;
    if (!L || !this.doc) return;
    this.L = L;
    this.doc.style.width = `${L.pw}px`;
    this.doc.style.height = `${L.H}px`;
    this.sheets.forEach((s, i) => Object.assign(s.style, { top: `${L.tops[i]}px`, height: `${L.hs[i]}px` }));
    this.placePills();
    this.go(false);
  }
  private placePills() {
    const loc = !!this.st?.locating;
    this.pgEl.style.bottom = `${(this.chip.hidden ? 0 : this.chip.offsetHeight) + (loc ? this.cap.offsetHeight : 0) + 12}px`;
  }
  apply(anim: boolean) {
    if (this.L.pw) this.c = clampCam(this.L, this.c);
    const s = this.c.s;
    const moving = anim && !reduced();
    this.cam.style.transition = moving ? "transform var(--t-settle) var(--e-settle)" : "none";
    this.cam.style.transform = `translate(${this.c.tx}px,${this.c.ty}px) scale(${s})`;
    this.cam.style.setProperty("--zi", String(1 / s));
    if (this.L.pw) {
      this.pg = pageInView(this.L, this.c);
      this.pills();
    }
    if (!moving && this.h.onCamera) {
      clearTimeout(this.t);
      this.t = window.setTimeout(() => this.h.onCamera?.(), 30);
    }
  }
  fit(anim = true) {
    if (!this.L.pw) return;
    this.c = fitCam(this.L, this.pg, this.o.pad ?? 16);
    this.apply(anim);
  }
  go(anim = true) {
    if (!this.st) return;
    if (this.st.locating && this.c.s > 1) return; // R3-12: pointing keeps a zoomed-in page
    const f = this.st.focus;
    if (this.st.zoom === "field" && f && f !== "confirm" && !this.st.locating) this.focusKey(f, anim);
    else this.fit(anim);
  }
  /** A pill: travel to that page and fit it. */
  turnTo(i: number) {
    if (this.pageCount < 2 || !this.L.pw) return;
    this.pg = clamp(i, 0, this.pageCount - 1);
    this.st = { ...this.st, zoom: "page" };
    this.fit(true);
  }
  /** PageDown or PageUp: the next or previous page, and nothing past either end. */
  turn(d: number) {
    const to = pageTurn(this.pg, d, this.pageCount);
    if (to !== null) this.turnTo(to);
  }
  /** Focus goes to the value, on whatever page it is; no box: fit (row 12). */
  focusKey(key: FieldKey, anim = true) {
    if (!this.L.pw) return;
    const f = focusCam(this.L, this.bill, key);
    if (!f) return this.fit(anim);
    this.pg = f.pg;
    this.c = f.cam;
    this.apply(anim);
  }
  zoomAt(x: number, y: number, f: number) {
    const r = this.host.getBoundingClientRect();
    this.c = zoomCam(this.c, x - r.left, y - r.top, f);
    this.apply(false);
  }
  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    if (!this.L.pw) return;
    const r = this.host.getBoundingClientRect();
    this.c = wheelCam(this.c, e, [e.clientX - r.left, e.clientY - r.top]);
    this.apply(false);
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

  private pills() {
    const st = this.st;
    const html = pillsHtml(st.bill, st.ctx.bills, this.pg, st.hover ?? (st.focus && st.focus !== "confirm" ? st.focus : "total"), !!this.o.pills);
    if (this.pillsNow !== html) {
      this.pillsNow = html;
      this.pgEl.innerHTML = html;
    }
    this.pgEl.hidden = !html;
  }
  private pill = (e: MouseEvent) => {
    const t = (e.target as HTMLElement).closest("button");
    if (!t) return;
    if (t.dataset.ref) this.h.onOpenBill(t.dataset.ref);
    else if (t.dataset.pg) this.turnTo(Number(t.dataset.pg));
  };
}

