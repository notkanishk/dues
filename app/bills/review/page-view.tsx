"use client";

// The document pane in React: one Viewer (viewer.ts) per host element, the crops and the slots, and the leader.
import { useEffect, useLayoutEffect, useRef } from "react";
import type { FieldKey, Place, Rect, ReviewBill } from "@/src/review/bill-review";
import { clamp } from "@/src/review/state";
import { boxesFor, findWord, reduced, syncBoxes, type ViewerOpts, Viewer, type ViewHooks, type ViewState } from "./viewer";
import * as W from "./words";

/** One viewer on a host element, kept for the element's life and fed each render. */
export function useViewer(host: React.RefObject<HTMLDivElement | null>, opts: ViewerOpts, hooks: ViewHooks, st: ViewState | null, reason: string, tick: number) {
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
    pg.style.cssText = `width:1000px;height:${(1000 * page.height) / page.width}px;--page:url(${JSON.stringify(page.src)})`;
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
          <span className="sr"> ({W.NAMES_LOWER[k]})</span>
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
