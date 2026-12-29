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

/**
 * ask: a question in place of Go ahead (Home, a Check's answer, Q1 29 Dec): its two answers, styled alike so neither is
 * pre-chosen; each runs the command its own way. The question takes focus (data-go), so no answer is a keypress away.
 */
export function Also({ lines, busy, onGo, onCancel, ask }: { lines: readonly Line[]; busy: boolean; onGo(): void; onCancel(): void; ask?: { question: string; onAlways(): void; onOnce(): void } }) {
  const go = (f: () => void) => () => !busy && f();
  return (
    <div className="also">
      {(lines.length > 0 || !ask) && (
        <>
          <div className="lbl">{ALSO}</div>
          <ul>
            {lines.map((l, i) => (
              <li key={i}>
                <Say l={l} />
              </li>
            ))}
          </ul>
        </>
      )}
      {ask && (
        <p className="q" tabIndex={-1} data-go>
          {ask.question}
        </p>
      )}
      <div className="acts">
        {ask ? (
          <>
            <button type="button" className="btn out sm" aria-disabled={busy || undefined} onClick={go(ask.onAlways)}>
              {W.ALWAYS.always}
            </button>
            <button type="button" className="btn out sm" aria-disabled={busy || undefined} onClick={go(ask.onOnce)}>
              {W.ALWAYS.once}
            </button>
          </>
        ) : (
          <button type="button" className="btn acc sm" data-go aria-disabled={busy || undefined} onClick={go(onGo)}>
            {W.GO_AHEAD}
          </button>
        )}
        {/* the question's Cancel on its own line below 1180 px, its text on the answers' start edge (#126 fix round 1, 6) */}
        {ask && <span className="brk" aria-hidden />}
        <button type="button" className={ask ? "btn gh sm end" : "btn gh sm"} onClick={onCancel}>
          {W.CANCEL}
        </button>
      </div>
    </div>
  );
}
