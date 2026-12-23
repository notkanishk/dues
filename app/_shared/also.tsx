"use client";

// "This also happens" (Home spec Q2), moved here so bill review shows the same block (round 2, 23 Dec): what a command
// changes beyond itself, before it runs, with Go ahead and Cancel. Its look stays with each screen's stylesheet, as the toast's.
import { Fragment } from "react";
import * as W from "../_home/words";
import { ALSO, type Line } from "./words";

/** A sentence: amounts in the Amount style, Dues numbers in Mono. */
export const Say = ({ l }: { l: Line }) => (
  <>
    {l.map((s, i) => (typeof s === "string" ? <Fragment key={i}>{s}</Fragment> : "a" in s ? <span key={i} className="a">{s.a}</span> : <span key={i} className="m">{s.m}</span>))}
  </>
);

export function Also({ lines, busy, onGo, onCancel }: { lines: readonly Line[]; busy: boolean; onGo(): void; onCancel(): void }) {
  return (
    <div className="also">
      <div className="lbl">{ALSO}</div>
      <ul>
        {lines.map((l, i) => (
          <li key={i}>
            <Say l={l} />
          </li>
        ))}
      </ul>
      <div className="acts">
        <button type="button" className="btn acc sm" data-go aria-disabled={busy || undefined} onClick={() => !busy && onGo()}>
          {W.GO_AHEAD}
        </button>
        <button type="button" className="btn gh sm" onClick={onCancel}>
          {W.CANCEL}
        </button>
      </div>
    </div>
  );
}
