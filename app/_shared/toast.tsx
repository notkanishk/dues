"use client";

// The one toast (bill review's, moved here so Home uses it too): it lives 6 s, waits while hovered or focused (R3-5),
// and `place` lets a screen seat it (bill review's phone footer). Its look stays with each screen's stylesheet.
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

export function Toast(p: { t: number; hidden?: boolean; onExpire(): void; place?(el: HTMLDivElement): (() => void) | void; children: ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let tm = 0;
    const hide = () => {
      const e = el.current;
      if (e && (e.matches(":hover") || e.contains(document.activeElement))) {
        tm = window.setTimeout(hide, 2000);
        return;
      }
      p.onExpire();
    };
    tm = window.setTimeout(hide, 6000);
    return () => clearTimeout(tm);
    // the toast's own life
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.t]);
  useLayoutEffect(() => p.place?.(el.current!));
  return (
    <div id="toast" ref={el} hidden={p.hidden}>
      {p.children}
    </div>
  );
}

/** A result to say as a toast on the page a change goes to (a claim gone: Home; a claim made: its page), kept for one read. */
const HANDOFF = "dues:toast";
export const handOff = (lines: readonly unknown[]) => {
  try {
    sessionStorage.setItem(HANDOFF, JSON.stringify(lines));
  } catch {}
};
export const takeHandOff = <T,>(): T[] | null => {
  try {
    const s = sessionStorage.getItem(HANDOFF);
    sessionStorage.removeItem(HANDOFF);
    return s ? (JSON.parse(s) as T[]) : null;
  } catch {
    return null;
  }
};
