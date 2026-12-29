"use client";

// Home (build spec 22 Dec 2026): Needs you, Done for you, the advance, the three lists and the two add sheets. Rows hold
// their place: an answered row keeps its height until the pointer leaves its plate (1.6 s for touch and keys), and only
// then is Home read again, so nothing moves under the hand.
import { useRouter } from "next/navigation";
import { Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatRupees, type Money, parseAmount } from "@/src/money/money";
import { BILL_LIMIT } from "@/src/review/state";
import { Also, Say } from "../_shared/also";
import { handOff, takeHandOff, Toast } from "../_shared/toast";
import { prepare } from "../claims/[id]/actions";
import { moveTargets } from "../payments/[ref]/actions";
import type { MovePick } from "../payments/[ref]/load";
import { MOVE } from "../payments/[ref]/words";
import { PREPARE } from "../claims/[id]/words";
import { act, whatForPay } from "./actions";
import type { ActResult, Ask } from "./act";
import { bounds, segments, ticks } from "./tube";
import type { AdvanceView, DoneRow, HomeCommand, HomeView, NeedRow, SheetFund, WhatForPay } from "./view";
import { needsCount, shortDate } from "./view";
import * as W from "./words";

// ---------- small parts ----------

export type GlyphName = "ok" | "low" | "over" | "check" | "age" | "tick" | "chev" | "plus" | "file" | "x" | "search" | "people";
export const Defs = () => (
  <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
    <defs>
      <symbol id="g-ok" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25" /><path d="M5.3 8.3l1.9 1.9 3.6-4.1" /></symbol>
      <symbol id="g-low" viewBox="0 0 16 16"><path d="M8 2.3l6.1 10.9H1.9z" /><path d="M8 6.7v3.4" /></symbol>
      <symbol id="g-over" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25" /><path d="M5.2 8h5.6" /></symbol>
      <symbol id="g-check" viewBox="0 0 16 16"><path d="M8 1.6l6.4 6.4L8 14.4 1.6 8z" /><path d="M6.7 6.6a1.4 1.4 0 1 1 2.1 1.2c-.5.3-.8.6-.8 1.1" /><path d="M8 11v.1" /></symbol>
      <symbol id="g-age" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.6V8l2.2 1.5" /></symbol>
      <symbol id="g-tick" viewBox="0 0 16 16"><path d="M3.4 8.5l3 3 6.2-6.8" strokeWidth="2.2" /></symbol>
      <symbol id="g-chev" viewBox="0 0 16 16"><path d="M6 3.5L10.5 8 6 12.5" /></symbol>
      <symbol id="g-file" viewBox="0 0 16 16"><path d="M4 1.9h5.2L12.4 5v9.1H4z" /><path d="M9 1.9v3.3h3.4M6.2 8.4h4M6.2 11h4" /></symbol>
      <symbol id="g-plus" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" strokeWidth="1.8" /></symbol>
      <symbol id="g-x" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" strokeWidth="1.8" /></symbol>
      <symbol id="g-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.75" /><path d="M10.5 10.5l3.6 3.6" /></symbol>
      <symbol id="g-people" viewBox="0 0 16 16"><circle cx="6" cy="5.4" r="2.4" /><path d="M1.7 13.3c.3-2.6 2-4.1 4.3-4.1s4 1.5 4.3 4.1" /><path d="M10.6 3.3a2.1 2.1 0 0 1 0 4.1M12.2 9.7c1.2.6 1.9 1.8 2.1 3.6" /></symbol>
    </defs>
  </svg>
);
export const G = ({ n, c = "" }: { n: GlyphName; c?: string }) => (
  <svg className={`g ${c}`} aria-hidden="true">
    <use href={`#g-${n}`} />
  </svg>
);
export const Mark = () => (
  <svg className="mark-l" viewBox="0 0 22 22" aria-hidden="true">
    <path className="s" d="M6.6 16.4v-5a4.4 4.4 0 0 1 8.8 0v5" />
    <path className="l" d="M6.6 16.4v-5a4.4 4.4 0 0 1 8.8 0v5" />
  </svg>
);
export const Fig = ({ m }: { m: Money }) => {
  const [r, p] = formatRupees(m).split(".");
  const neg = r.startsWith("-");
  return (
    <span className="fig">
      {neg ? "−" : ""}
      <span className="r">₹</span>
      {r.replace(/^-?₹/, "")}
      <span className="p">.{p}</span>
    </span>
  );
};
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export const hoverable = () => typeof matchMedia !== "undefined" && matchMedia("(hover: hover)").matches;
export const key = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
export const failWords = () => (typeof navigator !== "undefined" && navigator.onLine === false ? W.OFFLINE : W.FAILED);
/**
 * Every command is previewed on the server first. A preview that changes nothing beyond the command, and asks nothing, is
 * followed at once with its fingerprint; one that does comes back for "This also happens" (or its question, Q1 29 Dec).
 */
const send = async (command: HomeCommand, fingerprint?: string, k?: string): Promise<ActResult> => {
  const r = await act(command, fingerprint, k);
  return r.ok && r.state === "preview" && !r.lines.length && !r.ask ? act(command, r.fingerprint, k) : r;
};

// ---------- the page ----------

type Held = { readonly lines: readonly W.Line[]; readonly undo: HomeCommand | null; readonly height: number; readonly gone?: boolean };
type Asking = { readonly row: string; readonly answer: number; readonly command: HomeCommand; readonly lines: readonly W.Line[]; readonly fingerprint: string; readonly key: string; readonly ask?: Ask };
type SheetState = { readonly mode: "pay" | "nobill"; readonly opener: HTMLElement | null } | { readonly mode: "whatfor"; readonly list: readonly WhatForPay[]; readonly opener: HTMLElement | null };
type ToastState = { readonly t: number; readonly lines: readonly W.Line[] };

/** everyone: the signed-in person is an admin by session, so the foot links to the Everyone page (everyone spec, section 1). */
export function Home({ view, everyone = false }: { view: HomeView; everyone?: boolean }) {
  const router = useRouter();
  const [held, setHeld] = useState<Record<string, Held>>({});
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<ToastState | null>(null);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const live = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLHeadingElement>(null);

  /** The one live region: each change a sighted person sees; the same words twice are said twice. */
  const say = useCallback((text: string) => {
    const el = live.current;
    if (!el) return;
    el.textContent = el.textContent === text ? `${text}\u00a0` : text;
  }, []);

  // Rows the server no longer lists stop being dismissed; a held row stays until its plate closes it.
  useEffect(() => {
    const keys = new Set([...view.needs.map((r) => r.key), ...view.done.map((r) => r.key)]);
    setDismissed((d) => new Set([...d].filter((k) => keys.has(k))));
  }, [view]);

  // Read Home again when the window regains focus, unless something is held or a sheet is open.
  useEffect(() => {
    const f = () => {
      if (!Object.keys(held).length && !sheet && !asking) router.refresh();
    };
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [held, sheet, asking, router]);

  // what is open now, read when a tap's close lands (after that tap has done its own work)
  const open = useRef({ sheet, asking });
  open.current = { sheet, asking };

  /**
   * A plate's held rows close (pointer left it, a timer, or the next tap elsewhere); then Home is read again. tap: the
   * tap does its own work, so focus stays where it put it, and Home is read again only if it opened nothing.
   */
  const closeHeld = useCallback(
    (keys: readonly string[], tap = false) => {
      if (!keys.length) return;
      const ae = document.activeElement;
      const inHeld = !ae || ae === document.body || keys.some((k) => document.querySelector(`[data-row="${CSS.escape(k)}"]`)?.contains(ae));
      const nextFocus = () => {
        if (!inHeld) return;
        const last = document.querySelector(`[data-row="${CSS.escape(keys[keys.length - 1])}"]`);
        let n = last?.nextElementSibling;
        while (n && keys.includes((n as HTMLElement).dataset.row ?? "")) n = n.nextElementSibling;
        const target = n?.querySelector<HTMLElement>("button, a[href]") ?? status.current;
        target?.focus({ preventScroll: true });
      };
      const finish = () => {
        setHeld((h) => Object.fromEntries(Object.entries(h).filter(([k]) => !keys.includes(k))));
        setDismissed((d) => new Set([...d, ...keys]));
        if (tap && (open.current.sheet || open.current.asking)) return;
        if (!tap) nextFocus();
        router.refresh();
      };
      if (reduced() && !tap) return finish();
      for (const k of keys) document.querySelector(`[data-row="${CSS.escape(k)}"]`)?.classList.add("closing");
      window.setTimeout(finish, 200);
    },
    [router],
  );
  const heldIn = (prefix: "need" | "done") => Object.keys(held).filter((k) => k.startsWith(`${prefix}|`));
  const leavePlate = (prefix: "need" | "done") => closeHeld(heldIn(prefix));
  const touchClose = (k: string, ms: number) => {
    if (!hoverable()) window.setTimeout(() => closeHeld([k]), ms);
  };
  // With no hover (touch), a result with an Undo stays until the next tap outside it, after that tap has done its own
  // work, so the Undo never folds away unread (as Everyone, polish Q3, 25 Dec); one without closes on its timer.
  useEffect(() => {
    const keys = Object.keys(held);
    if (!keys.length || hoverable()) return;
    const f = (e: MouseEvent) => {
      const row = e.target instanceof Element ? e.target.closest<HTMLElement>("[data-row]")?.dataset.row : undefined;
      if (!row || !keys.includes(row)) closeHeld(keys, true);
    };
    document.addEventListener("click", f);
    return () => document.removeEventListener("click", f);
  }, [held, closeHeld]);

  /** said: the engine's refusal in words, where there are any; else the failure words. */
  const fail = (row: string, said?: string) => {
    const words = said ?? failWords();
    setErrors((e) => ({ ...e, [row]: words }));
    say(words);
  };
  const holdRow = (row: string, lines: readonly W.Line[], undo: HomeCommand | null, gone = false) => {
    const el = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`);
    // The preview's block goes as the result lands: with a pointer the result holds the row's own height without it; on
    // touch the whole height, since the result closes itself (a timer, or the next tap elsewhere) and nothing should jump before.
    const also = hoverable() ? el?.querySelector(".also") : null;
    const cut = also ? also.getBoundingClientRect().bottom - also.previousElementSibling!.getBoundingClientRect().bottom : 0;
    setHeld((h) => ({ ...h, [row]: { lines, undo, height: (el?.getBoundingClientRect().height ?? 0) - cut, gone } }));
  };

  /**
   * Run a command for a row: previewed first, it waits for Go ahead if it changes anything else (Go ahead sends the
   * preview's fingerprint and key back). onDone: an Undo's own landing; by default the row holds its result.
   */
  const run = async (row: string, command: HomeCommand, answer = 0, go?: Asking, onDone?: (r: Extract<ActResult, { state: "done" }>) => void) => {
    if (busy) return;
    setBusy(row);
    setErrors(({ [row]: _, ...rest }) => rest);
    const k = go?.key ?? key();
    let r: ActResult;
    try {
      r = await send(command, go?.fingerprint, k);
    } catch {
      setBusy(null);
      return fail(row);
    }
    setBusy(null);
    if (!r.ok) return fail(row, r.said);
    if (r.state === "preview") {
      setAsking({ row, answer, command, lines: r.lines, fingerprint: r.fingerprint, key: k, ...(r.ask && { ask: r.ask }) });
      say([...(r.lines.length || !r.ask ? [`${W.ALSO}: ${W.plainAll(r.lines)}`] : []), ...(r.ask ? [r.ask.question] : [])].join(" "));
      return;
    }
    setAsking(null);
    if (onDone) return onDone(r);
    holdRow(row, r.lines, r.undo);
    say(W.plainAll(r.lines));
    if (!r.undo) touchClose(row, 1600);
  };

  // focus follows: Go ahead when the block opens; the result row when it lands
  useLayoutEffect(() => {
    if (asking) document.querySelector<HTMLElement>(`[data-row="${CSS.escape(asking.row)}"] [data-go]`)?.focus({ preventScroll: true });
  }, [asking]);
  const cancelAsk = () => {
    if (!asking) return;
    const { row, answer } = asking;
    setAsking(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"] [data-answer="${answer}"]`)?.focus({ preventScroll: true }));
  };

  /** Undo on a held result: the same preview path; it lands as a toast, and the row comes back. */
  const undoDone = (row: string) => (r: Extract<ActResult, { state: "done" }>) => {
    setHeld(({ [row]: _, ...rest }) => rest);
    setDismissed((d) => new Set([...d].filter((k) => k !== row)));
    showToast(r.lines);
    router.refresh();
  };
  const undoHeld = (row: string, undo: HomeCommand) => run(row, undo, 0, undefined, undoDone(row));

  const showToast = (lines: readonly W.Line[]) => {
    setToast({ t: Date.now(), lines });
    say(W.plainAll(lines));
  };
  // a result handed over by the page before (a claim that went: its last bill, or every bill, taken off)
  useEffect(() => {
    const lines = takeHandOff<W.Line>();
    if (lines?.length) {
      setToast({ t: Date.now(), lines });
      say(W.plainAll(lines));
    }
  }, [say]);

  /** Prepare claim (claim spec): one key per fund, kept until it succeeds, so a double press or a retry makes one claim. */
  const prepareKeys = useRef<Record<string, string>>({});
  const prepareFund = async (fundId: string) => {
    const k = `ready:${fundId}`;
    if (busy) return;
    setBusy(k);
    setErrors(({ [k]: _, ...rest }) => rest);
    try {
      const r = await prepare(fundId, (prepareKeys.current[fundId] ??= key()));
      if (!r.ok) {
        setBusy(null);
        return fail(k);
      }
      delete prepareKeys.current[fundId];
      if (r.said) handOff([[r.said]]);
      router.push(`/claims/${r.claimId}`);
    } catch {
      setBusy(null);
      fail(k);
    }
  };

  // Done for you: OK holds the message's space until the pointer leaves the plate
  const okOne = async (row: DoneRow, k: string) => {
    if (busy) return;
    setBusy(k);
    try {
      const r = await send(row.ok, undefined, key());
      setBusy(null);
      if (!r.ok || r.state !== "done") return fail(k);
      const next = document.querySelector(`[data-row="${CSS.escape(k)}"]`)?.nextElementSibling?.querySelector<HTMLElement>("[data-ok]");
      holdRow(k, [], null, true);
      say(W.MESSAGE_CLEARED);
      (next ?? status.current)?.focus({ preventScroll: true });
      touchClose(k, 900);
    } catch {
      setBusy(null);
      fail(k);
    }
  };
  const okAll = async (rows: readonly DoneRow[]) => {
    if (busy) return;
    setBusy("okall");
    try {
      for (const r of rows) {
        const x = await send(r.ok, undefined, key());
        if (!x.ok || x.state !== "done") throw new Error("refused");
      }
      setBusy(null);
      setDismissed((d) => new Set([...d, ...rows.map((r) => `done|${r.key}`)]));
      showToast([W.cleared(rows.length)]);
      status.current?.focus({ preventScroll: true });
      router.refresh();
    } catch {
      setBusy(null);
      fail("okall");
      router.refresh();
    }
  };

  // Esc closes "This also happens" (the sheets close themselves)
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape" && asking && !sheet) {
        e.preventDefault();
        cancelAsk();
      }
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  });

  const needs = view.needs.map((r) => ({ r, k: `need|${r.key}` })).filter(({ k }) => held[k] || !dismissed.has(k));
  const counted = needsCount(needs.filter(({ k }) => !held[k]).map(({ r }) => r));
  const done = view.done.map((r) => ({ r, k: `done|${r.key}` })).filter(({ k }) => held[k] || !dismissed.has(k));
  const doneLeft = done.filter(({ k }) => !held[k]);

  const addButtons = (grow: boolean) => (
    <>
      <button type="button" className="btn out" onClick={(e) => setSheet({ mode: "pay", opener: e.currentTarget })}>
        <G n="plus" c="g14" />
        {W.PAYMENT}
      </button>
      <button type="button" className={`btn out${grow ? " grow" : ""}`} onClick={(e) => setSheet({ mode: "nobill", opener: e.currentTarget })}>
        <G n="plus" c="g14" />
        {W.PAYMENT_NO_BILL}
      </button>
    </>
  );

  return (
    <div className="home">
      <Defs />
      <div className="page">
        <header className="bar">
          <Mark />
          <span className="ttl18">{W.DUES}</span>
          <span className="sp" />
          <div className="adds">{addButtons(false)}</div>
          <Account name={view.name} settings />
        </header>

        <div className="railw">
          <section className="region" id="needs" aria-label={W.NEEDS_YOU}>
            <div className="hdr s1">
              {counted ? <G n="low" c="c-low" /> : <G n="ok" c="c-ok" />}
              <h1 className="hd" ref={status} tabIndex={-1}>
                {W.status(counted)}
              </h1>
            </div>
            {needs.length > 0 && (
              <div className="plate" onPointerLeave={(e) => e.pointerType === "mouse" && leavePlate("need")}>
                {needs.map(({ r, k }) => (
                  <NeedItem
                    key={k}
                    k={k}
                    row={r}
                    held={held[k]}
                    asking={asking?.row === k ? asking : null}
                    busy={busy === k}
                    error={errors[k]}
                    onAnswer={(cmd, i) => run(k, cmd, i)}
                    onGo={() => asking && run(k, asking.command, asking.answer, asking, held[k] ? undoDone(k) : undefined)}
                    onChoose={(always) => asking?.ask && run(k, { ...asking.command, always } as HomeCommand, asking.answer, { ...asking, fingerprint: always ? asking.ask.always : asking.ask.once })}
                    onCancel={cancelAsk}
                    onUndo={(u) => undoHeld(k, u)}
                    onWhatFor={(e) => r.whatFor && setSheet({ mode: "whatfor", list: r.whatFor, opener: e })}
                  />
                ))}
              </div>
            )}
          </section>

          {done.length > 0 && (
            <section className="region" id="done" aria-labelledby="done-h">
              <div className="hdr">
                <h2 className="hd" id="done-h">
                  {W.DONE_FOR_YOU}
                </h2>
                <span className="cnt">{doneLeft.length}</span>
              </div>
              <div className="plate" onPointerLeave={(e) => e.pointerType === "mouse" && leavePlate("done")}>
                {done.map(({ r, k }) => (
                  <DoneItem
                    key={k}
                    k={k}
                    row={r}
                    held={held[k]}
                    asking={asking?.row === k ? asking : null}
                    busy={busy === k}
                    error={errors[k]}
                    onOk={() => okOne(r, k)}
                    onUndo={() => r.undo && run(k, r.undo)}
                    onMove={(toExpenseId) => r.move && run(k, { type: "MoveAttach", billId: r.move.billId, toExpenseId }, 1)}
                    onUndoHeld={(u) => undoHeld(k, u)}
                    onGo={() => asking && run(k, asking.command, asking.answer, asking, held[k] ? undoDone(k) : undefined)}
                    onChoose={(always) => asking?.ask && run(k, { ...asking.command, always } as HomeCommand, asking.answer, { ...asking, fingerprint: always ? asking.ask.always : asking.ask.once })}
                    onCancel={cancelAsk}
                  />
                ))}
                {doneLeft.length > 3 && (
                  <div className="nr all" data-row="okall">
                    <span className="fine">{W.messages(doneLeft.length)}</span>
                    <div className="acts" style={{ margin: 0 }}>
                      <button type="button" className="btn out sm" aria-disabled={busy === "okall" || undefined} onClick={() => okAll(doneLeft.map(({ r }) => r))}>
                        {W.OK_ALL}
                      </button>
                    </div>
                    {errors.okall && <Err text={errors.okall} />}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>

        {view.advances.length > 0 && (
          <div className="advs">
            {view.advances.map((a) => (
              <Advance key={a.fundId} a={a} />
            ))}
          </div>
        )}

        <div className="lists">
          <List id="l-w" title={W.WAITING} n={view.waiting.length} empty={W.EMPTY.waiting}>
            {view.waiting.map((r) => (
              <div className="wr" key={r.key}>
                <div className="seatd">
                  <span className={`num${r.days > 14 ? " o" : ""}`}>{r.days}</span>
                  <span className="dy">{r.days === 1 ? W.DAY : W.DAYS}</span>
                </div>
                <h3 className="l1">{r.href ? <a href={r.href}>{r.payee}</a> : r.payee}</h3>
                <div className="am">{r.amount && <span className="a">{formatRupees(r.amount)}</span>}</div>
                <div className="w2">
                  <span>{r.whatFor}</span>
                </div>
                <div className="w3">
                  <span>{r.fund}</span>
                  {r.with && <span>{W.billWith(r.with)}</span>}
                </div>
                {r.part && (
                  <p className="w4">
                    <Say l={r.part} />
                  </p>
                )}
                {r.days > 14 && (
                  <div className="mline">
                    <G n="age" />
                    <span>{W.BILL_MISSING}</span>
                  </div>
                )}
              </div>
            ))}
          </List>
          <List id="l-r" title={W.READY} n={view.ready.length} empty={W.EMPTY.ready}>
            {view.ready.map((r) => (
              <div className="rr" key={r.key}>
                <div>
                  <h3 className="l1">{r.fund}</h3>
                  <p className="l2">{r.line}</p>
                  {errors[`ready:${r.key}`] && <Err text={errors[`ready:${r.key}`]} />}
                </div>
                <div className="rt-r">
                  {r.amount && <span className="a">{formatRupees(r.amount)}</span>}
                  {r.claimId ? (
                    <a className="btn acc" href={`/claims/${r.claimId}`}>
                      {PREPARE}
                    </a>
                  ) : (
                    r.prepare && (
                      <button type="button" className="btn acc" aria-disabled={busy === `ready:${r.key}` || undefined} onClick={() => prepareFund(r.key)}>
                        {PREPARE}
                      </button>
                    )
                  )}
                </div>
              </div>
            ))}
          </List>
          <List id="l-s" title={W.SENT} n={view.sent.length} empty={W.EMPTY.sent}>
            {view.sent.map((r) => (
              <div className="fr2" key={r.key}>
                <div className="seatd">
                  <span className="num">{r.days}</span>
                  <span className="dy">{r.days === 1 ? W.DAY : W.DAYS}</span>
                </div>
                <div>
                  <h3 className="l1">
                    <a href={r.href}>{r.label}</a>
                  </h3>
                  <p className="l2">{r.line}</p>
                </div>
                <div className="rt-r">
                  {r.amount && <span className="a">{formatRupees(r.amount)}</span>}
                  <span className="fine">{W.sentOn(r.on)}</span>
                </div>
              </div>
            ))}
          </List>
        </div>

        <div className="padds">{addButtons(true)}</div>

        <Foot finished everyone={everyone} />
      </div>

      {sheet && (sheet.mode === "whatfor" ? (
        <WhatForSheet list={sheet.list} s={view.sheet} opener={sheet.opener} onClose={(saved, notes) => { setSheet(null); if (saved) { showToast([[W.whatForSaved(saved)], ...notes]); router.refresh(); } }} />
      ) : (
        <PaymentSheet
          mode={sheet.mode}
          s={view.sheet}
          opener={sheet.opener}
          onClose={(lines) => {
            setSheet(null);
            if (lines) {
              showToast(lines);
              router.refresh();
            }
          }}
        />
      ))}

      {toast && (
        <Toast t={toast.t} onExpire={() => setToast((t) => (t?.t === toast.t ? null : t))}>
          {toast.lines.map((l, i) => (
            <p key={i}>
              {i === 0 && toast.lines.length > 1 ? (
                <b>
                  <Say l={l} />
                </b>
              ) : (
                <Say l={l} />
              )}
            </p>
          ))}
        </Toast>
      )}
      <div ref={live} className="sr" role="status" aria-live="polite" />
    </div>
  );
}

/** The avatar and its popover: the person's name, Settings (its one entry point, settings spec 28 Dec), Sign out. */
export const Account = ({ name, settings = false }: { name: string; settings?: boolean }) => (
  <>
    <button type="button" className="av" aria-label={W.ACCOUNT(name)} popoverTarget="acct">
      {initials(name)}
    </button>
    <div className="acct" id="acct" popover="auto">
      <p>{name}</p>
      {settings && (
        <p>
          <a className="btn out sm" href="/settings">
            {W.SETTINGS}
          </a>
        </p>
      )}
      <form action="/auth/sign-out" method="post">
        <button type="submit" className="btn out sm">
          {W.SIGN_OUT}
        </button>
      </form>
    </div>
  </>
);

export const Err = ({ text }: { text: string }) => (
  <div className="mk over err">
    <G n="over" />
    <span>{text}</span>
  </div>
);

function List({ id, title, n, empty, children }: { id: string; title: string; n: number; empty: string; children: ReactNode }) {
  return (
    <section className="region" id={id} aria-labelledby={`${id}-h`}>
      <div className="hdr">
        <h2 className="hd" id={`${id}-h`}>
          {title}
        </h2>
        {n > 0 && <span className="cnt">{n}</span>}
      </div>
      {n > 0 ? <div className="plate">{children}</div> : <p className="empty">{empty}</p>}
    </section>
  );
}

/** A held result: ok glyph, the past-tense lines, Undo only where an exact reverse exists. */
function Result({ k, held, busy, onUndo, asking, onGo, onCancel, error }: { k: string; held: Held; busy: boolean; onUndo(u: HomeCommand): void; asking?: Asking | null; onGo?(): void; onCancel?(): void; error?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => ref.current?.focus({ preventScroll: true }), []); // once, as it lands
  return (
    <div className="nr res" data-row={k} tabIndex={-1} style={{ minHeight: held.height }} ref={ref}>
      <G n="ok" c="c-ok" />
      <div className="nb">
        {held.lines.map((l, i) => (
          <p className="l2" key={i}>
            <Say l={l} />
          </p>
        ))}
        {held.undo && (
          <div className="acts">
            <button type="button" className="tbtn" data-answer={0} aria-pressed={asking ? true : undefined} aria-disabled={busy || undefined} onClick={() => !busy && !asking && onUndo(held.undo!)}>
              {W.UNDO}
            </button>
          </div>
        )}
        {asking && onGo && onCancel && <Also lines={asking.lines} busy={busy} onGo={onGo} onCancel={onCancel} />}
        {error && <Err text={error} />}
      </div>
    </div>
  );
}

function NeedItem(p: {
  k: string;
  row: NeedRow;
  held: Held | undefined;
  asking: Asking | null;
  busy: boolean;
  error: string | undefined;
  onAnswer(c: HomeCommand, i: number): void;
  onGo(): void;
  /** Always (true) or Only this time (false), where the preview asks (a Check's answer, Q1 29 Dec; Home's Move, 29 Dec evening). */
  onChoose(always: boolean): void;
  onCancel(): void;
  onUndo(u: HomeCommand): void;
  onWhatFor(opener: HTMLElement): void;
}) {
  const { row } = p;
  if (p.held) return <Result k={p.k} held={p.held} busy={p.busy} onUndo={p.onUndo} asking={p.asking} onGo={p.onGo} onCancel={p.onCancel} error={p.error} />;
  const glyph = row.glyph;
  return (
    <div className={row.href ? "nr go" : "nr"} data-row={p.k}>
      <G n={glyph} c="c-low" />
      <div className="nb">
        {/* a row that opens a page: the title is the link, stretched over the row (spec, row grammar) */}
        <h3 className="l1">{row.href ? <a href={row.href}>{row.title}</a> : row.title}</h3>
        <p className="l2">
          <Say l={row.text} />
        </p>
        {(row.answers.length > 0 || row.whatFor) && (
          <div className="acts">
            {row.answers.map((a, i) => (
              <button
                key={i}
                type="button"
                className={a.quiet ? "tbtn" : `btn out sm${row.answers.length > 1 ? " two" : ""}`}
                data-answer={i}
                aria-pressed={row.answers.length > 1 ? p.asking?.answer === i : undefined}
                aria-disabled={p.busy || undefined}
                onClick={() => !p.busy && !p.asking && p.onAnswer(a.command, i)}
              >
                {a.label}
              </button>
            ))}
            {row.whatFor && (
              <button type="button" className="btn out sm" onClick={(e) => p.onWhatFor(e.currentTarget)}>
                {row.whatForLabel}
              </button>
            )}
          </div>
        )}
        {p.asking && <Also lines={p.asking.lines} busy={p.busy} onGo={p.onGo} onCancel={p.onCancel} ask={p.asking.ask && { question: p.asking.ask.question, onAlways: () => p.onChoose(true), onOnce: () => p.onChoose(false) }} />}
        {p.error && <Err text={p.error} />}
      </div>
      {row.href && <G n="chev" />}
    </div>
  );
}

function DoneItem(p: { k: string; row: DoneRow; held: Held | undefined; asking: Asking | null; busy: boolean; error: string | undefined; onOk(): void; onUndo(): void; onMove(toExpenseId: string): void; onUndoHeld(u: HomeCommand): void; onGo(): void; onChoose(always: boolean): void; onCancel(): void }) {
  const { row } = p;
  // Move's picker: open until the engine's preview (This also happens) takes its place; a refusal keeps it open to pick again
  const [picking, setPicking] = useState(false);
  const moveRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (p.asking) setPicking(false);
  }, [p.asking]);
  const closePicker = () => {
    setPicking(false);
    moveRef.current?.focus({ preventScroll: true });
  };
  if (p.held && !p.held.gone) return <Result k={p.k} held={p.held} busy={p.busy} onUndo={p.onUndoHeld} asking={p.asking} onGo={p.onGo} onCancel={p.onCancel} error={p.error} />;
  return (
    <div className={`nr dn${p.held?.gone ? " gone" : ""}`} data-row={p.k} style={p.held?.gone ? { height: p.held.height } : undefined}>
      <G n="ok" c="c-ok" />
      <div className="nb">
        {row.title && <h3 className="l1">{row.title}</h3>}
        {row.text.map((l, i) => (
          <p key={i} className={`l2${!row.title && i === 0 ? " lead" : ""}`}>
            <Say l={l} />
          </p>
        ))}
        <div className="acts">
          <button type="button" className="btn out sm" data-ok aria-disabled={p.busy || undefined} onClick={() => !p.busy && p.onOk()}>
            {W.OK}
          </button>
          {row.undo && (
            <button type="button" className="tbtn" data-answer={0} aria-pressed={p.asking?.answer === 0 || undefined} aria-disabled={p.busy || undefined} onClick={() => !p.busy && !p.asking && !picking && p.onUndo()}>
              {W.UNDO}
            </button>
          )}
          {row.move && (
            <button type="button" className="tbtn" data-answer={1} ref={moveRef} aria-expanded={picking || p.asking?.answer === 1} aria-disabled={p.busy || undefined} onClick={() => !p.busy && !p.asking && (picking ? closePicker() : setPicking(true))}>
              {W.DONE.MOVE}
            </button>
          )}
        </div>
        {picking && !p.asking && row.move && (
          <div onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), closePicker())}>
            <MoveTo payRef={row.move.ref} busy={p.busy} onPick={(m) => p.onMove(m.id)} onCancel={closePicker} />
          </div>
        )}
        {p.asking && <Also lines={p.asking.lines} busy={p.busy} onGo={p.onGo} onCancel={p.onCancel} ask={p.asking.ask && { question: p.asking.ask.question, onAlways: () => p.onChoose(true), onOnce: () => p.onChoose(false) }} />}
        {p.error && <Err text={p.error} />}
      </div>
    </div>
  );
}

/**
 * Move to another payment (owner H2, 28 Dec): the person's other open payments, read once on open; those waiting for a
 * bill first, every other open one after "Show all open payments". A pick is previewed by the engine, never here. The payment
 * page's Move bill and Home's Move on an added bill: one picker.
 */
export function MoveTo({ payRef, busy, onPick, onCancel }: { payRef: string; busy: boolean; onPick(p: MovePick): void; onCancel(): void }) {
  const [t, setT] = useState<Awaited<ReturnType<typeof moveTargets>> | undefined>(undefined);
  const [all, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  /** Focus to the first row of a list just shown (on open, or after the extra click), never left on a control that went. */
  const first = useRef<"waiting" | "open" | null>("waiting");
  useLayoutEffect(() => box.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    let on = true;
    moveTargets(payRef).then(
      (r) => on && setT(r),
      () => on && setT(null),
    );
    return () => {
      on = false;
    };
  }, [payRef]);
  useLayoutEffect(() => {
    // focus still in the picker, or on nothing (the extra click's button just went): never taken from elsewhere
    const [at, el] = [document.activeElement, box.current];
    if (!t || !el || !first.current || !(el.contains(at) || !at || at === document.body)) return;
    const b = el.querySelector<HTMLButtonElement>(`[data-list="${first.current}"] button`) ?? el.querySelector<HTMLButtonElement>("button");
    first.current = null;
    b?.focus({ preventScroll: true });
  }, [t, all]);
  const list = (of: "waiting" | "open", picks: readonly MovePick[]) => (
    <ul className="mvl" data-list={of}>
      {picks.map((p) => (
        <li key={p.id}>
          <button type="button" aria-disabled={busy || undefined} onClick={() => !busy && onPick(p)}>
            <span className="l1">{[p.ref, p.payee].filter(Boolean).join(" · ")}</span>
            <span className="a">{p.amount ? formatRupees(p.amount) : ""}</span>
            <span className="fine">{[p.whatFor, p.paidOn && MOVE.paid(p.paidOn)].filter(Boolean).join(" · ")}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="also mv" ref={box} tabIndex={-1}>
      <p className="q">{MOVE.pick}</p>
      {t === undefined ? (
        <p className="fine">{MOVE.loading}</p>
      ) : t === null ? (
        <Err text={failWords()} />
      ) : !t.waiting.length && !t.open.length ? (
        <p className="fine">{MOVE.noneOpen}</p>
      ) : (
        <>
          <p className="lbl">{MOVE.waiting}</p>
          {t.waiting.length ? list("waiting", t.waiting) : <p className="fine">{MOVE.none}</p>}
          {all ? (
            <>
              <p className="lbl">{MOVE.others}</p>
              {list("open", t.open)}
            </>
          ) : (
            t.open.length > 0 && (
              <button type="button" className="tbtn" onClick={() => ((first.current = "open"), setAll(true))}>
                {MOVE.all}
              </button>
            )
          )}
        </>
      )}
      <div className="acts">
        <button type="button" className="btn gh sm" onClick={onCancel}>
          {W.CANCEL}
        </button>
      </div>
    </div>
  );
}

// ---------- the advance ----------

function Advance({ a }: { a: AdvanceView }) {
  const tz = useRef<HTMLDivElement>(null);
  const cos = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [lap, setLap] = useState(false);
  const [crowded, setCrowded] = useState(false);
  useLayoutEffect(() => {
    const el = tz.current!;
    const mq = matchMedia("(min-width: 1180px)");
    const read = () => {
      setW(Math.round(el.clientWidth));
      setLap(mq.matches);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    mq.addEventListener("change", read);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", read);
    };
  }, []);
  // two callouts that would touch: the phone's part rows instead (spec)
  useLayoutEffect(() => {
    setCrowded(false);
  }, [w, lap]);
  useLayoutEffect(() => {
    if (!lap || crowded || !cos.current) return;
    const r = [...cos.current.querySelectorAll(".co")].map((e) => e.getBoundingClientRect()).sort((x, y) => x.left - y.left);
    if (r.some((x, i) => i > 0 && x.left < r[i - 1].right + 8)) setCrowded(true);
  });
  const red = a.state === "red";
  const b = w ? bounds(w, a.parts) : null;
  const th = lap ? 10 : 8;
  const segs = b ? segments(b, lap ? 12 : 8, red) : [];
  const rule = b ? ticks(w, red ? 0 : b[1], lap) : null;
  const full = b ? b[1] >= w - 1 : false;
  const parts = [
    { cls: "w", name: W.WAITING, href: "#l-w", m: a.amounts.waiting },
    { cls: "r", name: W.READY, href: "#l-r", m: a.amounts.ready },
    { cls: "f", name: W.SENT_SHORT, href: "#l-s", m: a.amounts.sent },
  ];
  // a long figure (lakhs) steps down so it never leaves the left column
  const digits = formatRupees(a.left).length;
  const figs = digits > 13 ? "72px" : digits > 11 ? "96px" : undefined;
  const cls = red ? "s-over" : a.state === "amber" ? "s-low" : "s-ok";
  return (
    <section className={`adv ${cls}${w ? " struck" : ""}`} aria-label={W.advanceName(a.fund)}>
      <div className="hero" style={figs ? ({ "--figs": figs } as React.CSSProperties) : undefined}>
        <div className="advl">
          <b>{a.fund}</b> · {W.ADVANCE}
        </div>
        <Fig m={a.left} />
        <div className="st">
          <G n={red ? "over" : a.state === "amber" ? "low" : "ok"} c="g18" />
          <span>
            <Say l={a.line} />
          </span>
        </div>
      </div>
      <div className={`tzw${crowded ? " crowded" : ""}`}>
        <div className="tz" ref={tz}>
          {b && rule && (
            <>
              <div className="chain" style={{ width: w }} aria-hidden="true">
                <svg width={w} height="22">
                  <path d={`M0 19.5H${w}`} />
                  {(full || red ? [0, w] : [0, b[1], w]).map((x) => {
                    const xx = x === 0 ? 0.5 : x >= w ? w - 0.5 : x + 0.5;
                    return (
                      <Fragment key={x}>
                        <path d={`M${xx} 13V${lap ? 26 : 27}`} />
                        <path className="ob" d={`M${xx - 4} 23.5L${xx + 4} 15.5`} />
                      </Fragment>
                    );
                  })}
                </svg>
                {!red && (
                  <span className="ct" style={{ left: 0, width: full ? w : b[1] }}>
                    {W.LEFT}
                  </span>
                )}
                {!full && (
                  <span className="ct" style={{ left: red ? 0 : b[1], width: red ? w : w - b[1] }}>
                    {W.OUT}
                    {lap && <span className="a">{formatRupees(a.amounts.out)}</span>}
                  </span>
                )}
              </div>
              <div className="tube" style={{ "--th": `${th}px`, "--lw": `${b[1]}px` } as React.CSSProperties}>
                {segs.map((s) => (
                  <b key={s.cls} className={`tseg ${s.cls}`} style={{ left: s.x0, width: s.x1 - s.x0 }}>
                    {s.cls === "lit" && (
                      <>
                        <i className="wash" />
                        <i className="mat" />
                        <i className="wash gr" />
                      </>
                    )}
                  </b>
                ))}
              </div>
              <svg className="rule" width={w} height={rule.H} viewBox={`0 0 ${w} ${rule.H}`} aria-hidden="true">
                {rule.ticks.map((t, i) => (
                  <rect key={i} className={t.cls} x={t.x} y="0" width="1" height={t.h} />
                ))}
                <rect className="rl" x="0" y={rule.H - 1} width={rule.reserveX + 1} height="1" />
              </svg>
            </>
          )}
        </div>
        <div className="cos" ref={cos}>
          {b &&
            lap &&
            parts.map((p) => {
              // one callout for each drawn segment, at its centre (polish 11); two that touch fall back to the part rows
              const seg = segs.find((s) => s.cls === p.cls);
              return !seg ? null : (
                <a key={p.cls} className="co" href={p.href} style={{ left: Math.round((seg.x0 + seg.x1) / 2) }}>
                  <i className="ld" />
                  <span className="cn">{p.name}</span>
                  <span className="a">{formatRupees(p.m)}</span>
                </a>
              );
            })}
          {b && lap && (
            <>
              <span className="rs" style={{ left: rule!.reserveX }}>
                {W.RESERVE}
              </span>
              <span className="co r">
                <i className="ld" />
                <span className="cn">{W.ADVANCE}</span>
                <span className="a">{formatRupees(a.total)}</span>
              </span>
            </>
          )}
        </div>
        <div className="pts">
          {parts.map((p) => (
            <a key={p.cls} className="pt" href={p.href}>
              <i className={`tseg ${p.cls} sw`} />
              <span>{p.name}</span>
              <span className="a">{formatRupees(p.m)}</span>
              <G n="chev" />
            </a>
          ))}
          <div className="pt tot">
            <i />
            <span>{W.OUT}</span>
            <span className="a">{formatRupees(a.amounts.out)}</span>
            <i />
          </div>
        </div>
      </div>
      {a.gap && (
        <p className="fine gap">
          <Say l={a.gap} />
        </p>
      )}
    </section>
  );
}

// ---------- sheets ----------

/** A modal sheet: the system's dialog (focus kept inside, Esc closes), focus back to what opened it. */
export function useSheet(opener: HTMLElement | null, onCancel: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => {
      if (d.open) d.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);
  return {
    ref,
    onCancel: (e: React.SyntheticEvent) => {
      e.preventDefault();
      onCancel();
    },
    // a tap on the scrim closes it, and never reaches what lies beneath
    onClick: (e: React.MouseEvent<HTMLDialogElement>) => {
      if (e.target !== e.currentTarget) return;
      const r = e.currentTarget.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onCancel();
    },
  };
}

/** One choice as a row of chips: a labelled radiogroup, each chip with its tick seat. */
export function Chips({ id, name, label, options, value, onPick }: { id: string; name: string; label: string; options: readonly { id: string; chip: string }[]; value: string | undefined; onPick(id: string): void }) {
  return (
    <>
      <div className="lbl" id={id}>
        {label}
      </div>
      <div className="chips" role="radiogroup" aria-labelledby={id}>
        {options.map((x) => (
          <label className="chip" key={x.id}>
            <input type="radio" name={name} value={x.id} checked={value === x.id} onChange={() => onPick(x.id)} />
            <span className="seat">
              <G n="tick" c="g10" />
            </span>
            {x.chip}
          </label>
        ))}
      </div>
    </>
  );
}

/**
 * What was typed, kept for this page visit so reopening restores it (spec), with the draft's one idempotency key: every
 * retry of this draft sends it, so a save that went through but whose answer was lost is never saved twice. A new key
 * comes only with a new draft, after a save succeeds.
 */
type Draft = { amount: string; to: string; on: string; whatFor: string; fundId: string; methodId: string | null; kind: keyof typeof W.KIND; key: string } & Ordered;
const drafts: Record<string, Draft> = {};

export function PaymentSheet({ mode, s, opener, onClose }: { mode: "pay" | "nobill"; s: HomeView["sheet"]; opener: HTMLElement | null; onClose(lines?: readonly W.Line[]): void }) {
  const words = W.SHEET[mode];
  const [f, setF] = useState<Draft>(() => {
    const kept = drafts[mode];
    if (!kept) return { amount: "", to: "", on: s.today, whatFor: "", fundId: s.fundId, methodId: s.paymentMethodId, kind: "shop", key: key(), ...orderedFrom(null, s.people.picked) };
    // a method stopped since the draft was kept is no choice any more: the one new payments start with instead
    return kept.methodId && !s.methods.some((m) => m.id === kept.methodId) ? { ...kept, methodId: s.paymentMethodId } : kept;
  });
  const [err, setErr] = useState<{ amount?: boolean; on?: boolean; failed?: string }>({});
  /** The engine's preview of this exact command, shown under This also happens until anything is changed. */
  const [pending, setPending] = useState<{ lines: readonly W.Line[]; fingerprint: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  const onRef = useRef<HTMLInputElement>(null);
  const sheet = useSheet(opener, () => onClose());
  useEffect(() => {
    drafts[mode] = f;
  }, [f, mode]);
  useLayoutEffect(() => amountRef.current?.focus({ preventScroll: true }), []);
  const amount = parseAmount(f.amount);
  const valid = amount && amount.paise > 0 ? amount : null;
  const fund: SheetFund | undefined = s.funds.find((x) => x.id === f.fundId) ?? s.funds[0];
  const pick = (x: Partial<Draft>) => {
    setF({ ...f, ...x });
    setPending(null); // a changed command is previewed again
  };
  const set = (k: "amount" | "to" | "on" | "whatFor") => (e: React.ChangeEvent<HTMLInputElement>) => {
    pick({ [k]: e.target.value });
    if (k === "amount" || k === "on") setErr((x) => ({ ...x, [k]: false })); // a changed field is judged again on save
  };

  const save = async () => {
    if (busy) return;
    if (!valid) {
      setErr({ amount: true });
      amountRef.current?.focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.on) || f.on > s.today) {
      setErr({ on: true });
      onRef.current?.focus();
      return;
    }
    setErr({});
    setBusy(true);
    const command: HomeCommand = {
      type: mode === "nobill" ? "LogNoBillEntry" : "LogExpense",
      // Paying someone back is a Payback, bought at a shop (SPEC-people §1)
      ...(f.kind === "payback" ? { kind: "shop" as const, payback: true as const } : { kind: f.kind }),
      amount: valid,
      paidOn: f.on,
      ...(f.to.trim() && { payee: f.to.trim() }),
      ...(f.whatFor.trim() && { whatFor: f.whatFor.trim() }),
      ...(fund && { fundId: fund.id, purposeId: s.purpose?.fundId === fund.id ? s.purpose.id : null }),
      ...(f.methodId && { paymentMethodId: f.methodId }),
      // 2.8a: a payment with no bill says who ordered it here, as the What for? step does (null: Me, sent as nothing)
      ...(mode === "nobill" && f.kind !== "payback" && orderedName(f) && { orderedBy: orderedName(f) }),
    };
    try {
      const r = await send(command, pending?.fingerprint, f.key);
      setBusy(false);
      if (!r.ok) return setErr({ failed: W.FAILED });
      if (r.state === "preview") return setPending({ lines: r.lines, fingerprint: r.fingerprint });
      delete drafts[mode];
      const next: W.Line = [mode === "nobill" ? W.NOTHING : W.ADD_ITS_BILL];
      // A replay: the first save went through, so say what it saved, and a change typed since that was not (A4).
      onClose(r.replay ? [r.replay.saved, r.replay.notSaved ?? next] : [[W.PAYMENT_ADDED], ...r.lines, next]);
    } catch {
      setBusy(false);
      setErr({ failed: failWords() });
    }
  };

  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="sh-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        className="sh-body"
        id="sh-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <h2 className="ttl18" id="sh-t">
          {words.title}
        </h2>
        <p className="sub">{words.sub}</p>
        <label className="lbl" htmlFor="amt">
          {W.FIELD.amount}
        </label>
        <div className={`fld amt${err.amount ? " bad" : ""}`}>
          <span className="r" aria-hidden="true">
            ₹
          </span>
          <input ref={amountRef} id="amt" name="amount" inputMode="decimal" autoComplete="off" spellCheck={false} placeholder={W.AMOUNT_PLACEHOLDER} aria-describedby="amt-m" aria-invalid={err.amount || undefined} value={f.amount} onChange={set("amount")} />
        </div>
        <div id="amt-m">
          {err.amount ? (
            <Err text={W.AMOUNT_ERROR} />
          ) : valid && valid.paise > BILL_LIMIT.paise ? (
            <>
              <div className="mk low">
                <G n="low" />
                <span>{W.LIMIT.tag}</span>
              </div>
              <p className="mkw">{W.LIMIT.why}</p>
            </>
          ) : null}
        </div>
        <div className="duo">
          <div>
            <label className="lbl" htmlFor="to">
              {W.FIELD.to}
            </label>
            <div className="fld">
              <input id="to" name="paid-to" autoComplete="off" placeholder={words.to} value={f.to} onChange={set("to")} />
            </div>
          </div>
          <div>
            <label className="lbl" htmlFor="on">
              {W.FIELD.on}
            </label>
            <div className={`fld${err.on ? " bad" : ""}`}>
              <input ref={onRef} id="on" name="paid-on" type="date" max={s.today} value={f.on} aria-invalid={err.on || undefined} aria-describedby="on-m" onChange={set("on")} />
            </div>
            <div id="on-m">{err.on && <Err text={W.DATE_ERROR} />}</div>
          </div>
        </div>
        <label className="lbl" htmlFor="wf">
          {W.FIELD.whatFor}
        </label>
        <div className="fld">
          <input id="wf" name="what-for" autoComplete="off" placeholder={words.whatFor} value={f.whatFor} onChange={set("whatFor")} />
        </div>
        <Chips id="ck" name="kind" label={W.FIELD.kind} options={KIND_CHIPS} value={f.kind} onPick={(kind) => pick({ kind: kind as Draft["kind"] })} />
        {mode === "nobill" && f.kind !== "payback" && <OrderedBy id="nb" people={s.people} value={f} onPick={pick} />}
        {s.funds.length > 0 && <Chips id="cf" name="fund" label={W.FIELD.fund} options={s.funds} value={fund?.id} onPick={(fundId) => pick({ fundId })} />}
        {s.methods.length > 0 && <Chips id="cm" name="method" label={W.FIELD.paidWith} options={s.methods} value={f.methodId ?? undefined} onPick={(methodId) => pick({ methodId })} />}
      </form>
      <div className="sh-foot">
        <div className="sh-also" aria-live="polite">
          {pending && pending.lines.length > 0 && (
            <>
              <div className="lbl">{W.ALSO}</div>
              <ul>
                {pending.lines.map((l, i) => (
                  <li key={i}>
                    <Say l={l} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        {err.failed && <Err text={err.failed} />}
        <div className="pin">
          <button type="button" className="btn gh" style={{ flex: 1 }} onClick={() => onClose()}>
            {W.CANCEL}
          </button>
          <button type="submit" form="sh-form" className="btn acc" style={{ flex: 2 }} aria-disabled={busy || undefined}>
            {W.ADD_PAYMENT}
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** "Say what 3 payments were for": the board's What for? sheet, one payment after another (owner question 3), with Kind
 * (only when asked), Ordered by, Claim from and Trip or event (SPEC-people §2). */
function WhatForSheet({ list, s, opener, onClose }: { list: readonly WhatForPay[]; s: HomeView["sheet"]; opener: HTMLElement | null; onClose(saved: number, notes: readonly W.Line[]): void }) {
  const [i, setI] = useState(0);
  /** The payment shown: the list's first, then each next one read fresh (fix round 1, 5). */
  const [p, setP] = useState(list[0]!);
  const start = (x: WhatForPay) => ({ text: "", kind: undefined as PayeeKindChip | undefined, ...orderedFrom(x.orderer, s.people.picked), fundId: x.fundId, purposeId: x.purposeId });
  const [f, setF] = useState(() => start(p));
  const [saved, setSaved] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** One idempotency key per payment, kept across retries until its save succeeds. */
  const keys = useRef<Record<string, string>>({});
  const [pending, setPending] = useState<{ lines: readonly W.Line[]; fingerprint: string } | null>(null);
  /** A replayed save whose text was changed since (round 4): what was saved, and that the change was not. */
  const notes = useRef<W.Line[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const sheet = useSheet(opener, () => onClose(saved, notes.current));
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), [i]);
  const pick = (x: Partial<typeof f>) => {
    setF({ ...f, ...x });
    setPending(null); // a changed command is previewed again
  };
  const fund = s.funds.find((x) => x.id === f.fundId);
  const payback = p.payback || f.kind === "payback";
  const next = async (n: number) => {
    setErr(null);
    setPending(null);
    if (i + 1 >= list.length) return onClose(n, notes.current);
    // An answer may have answered the next one too (its Kind, a Payback and its Orderer): never ask it twice.
    const q = (await whatForPay(list[i + 1]!.expenseId).catch(() => null)) ?? list[i + 1]!;
    setF(start(q));
    setP(q);
    setI(i + 1);
  };
  const orderedBy = orderedName(f);
  const save = async () => {
    if (busy) return;
    if (!f.text.trim()) {
      setErr(W.WHAT_FOR_EMPTY);
      input.current?.focus();
      return;
    }
    setBusy(true);
    try {
      keys.current[p.expenseId] ??= key();
      const command: HomeCommand = {
        type: "CorrectExpense",
        expenseId: p.expenseId,
        whatFor: f.text.trim(),
        ...(f.kind && { kind: f.kind }),
        ...(!payback && orderedBy !== p.orderer && { orderedBy }),
        ...(f.fundId !== p.fundId && { fundId: f.fundId }),
        ...(f.purposeId !== p.purposeId && { purposeId: f.purposeId }),
      };
      const r = await send(command, pending?.fingerprint, keys.current[p.expenseId]);
      if (!r.ok || r.state === "preview") setBusy(false);
      if (!r.ok) return setErr(W.FAILED);
      if (r.state === "preview") return setPending({ lines: r.lines, fingerprint: r.fingerprint });
      if (r.replay?.notSaved) notes.current.push(r.replay.saved, r.replay.notSaved);
      notes.current.push(...r.lines); // what else it changed, said again in the toast (fix round 1, 4)
      setSaved(saved + 1);
      await next(saved + 1); // busy until the next payment is read: a second press never saves this one again
      setBusy(false);
    } catch {
      setBusy(false);
      setErr(failWords());
    }
  };
  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="wf-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        className="sh-body"
        id="wf-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <p className="fine">{W.WHAT_FOR.of(i + 1, list.length)}</p>
        <div className="wf-fig">{p.amount && <Fig m={p.amount} />}</div>
        {p.payee && <h2 className="ttl18" id="wf-t">{W.WHAT_FOR.to(p.payee)}</h2>}
        {!p.payee && (
          <h2 className="ttl18" id="wf-t">
            <span className="m">{p.reference}</span>
          </h2>
        )}
        {p.payee ? (
          <p className="fine">
            <span className="m">{p.reference}</span>
            {p.paidOn ? `, ${shortDate(p.paidOn)}` : ""}
          </p>
        ) : (
          p.paidOn && <p className="fine">{shortDate(p.paidOn)}</p>
        )}
        {p.askKind && <Chips id="wf-k" name="wf-kind" label={W.FIELD.kind} options={KIND_CHIPS} value={f.kind} onPick={(kind) => pick({ kind: kind as PayeeKindChip })} />}
        <label className="lbl" htmlFor="wf-in">
          {W.WHAT_FOR.title}
        </label>
        <div className={`fld${err ? " bad" : ""}`}>
          <input ref={input} id="wf-in" autoComplete="off" placeholder={fund?.hint || W.WHAT_FOR.placeholder} value={f.text} aria-invalid={!!err || undefined} aria-describedby="wf-m" onChange={(e) => pick({ text: e.target.value })} />
        </div>
        <div id="wf-m">{err && <Err text={err} />}</div>
        {!payback && <OrderedBy id="wf" people={s.people} value={f} onPick={pick} />}
        {s.funds.length > 0 && <Chips id="wf-f" name="wf-fund" label={W.FIELD.fund} options={s.funds} value={f.fundId} onPick={(fundId) => pick({ fundId, purposeId: fundId === p.fundId ? p.purposeId : null })} />}
        {fund && fund.purposes.length > 0 && (
          <Chips id="wf-t2" name="wf-trip" label={W.ORDERED.trip} options={[...fund.purposes, { id: NONE, chip: W.ORDERED.none }]} value={f.purposeId ?? NONE} onPick={(id) => pick({ purposeId: id === NONE ? null : id })} />
        )}
      </form>
      <div className="sh-foot">
        <div className="sh-also" aria-live="polite">
          {pending && pending.lines.length > 0 && (
            <>
              <div className="lbl">{W.ALSO}</div>
              <ul>
                {pending.lines.map((l, i) => (
                  <li key={i}>
                    <Say l={l} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <div className="pin">
          <button type="button" className="btn gh" style={{ flex: 1 }} onClick={() => next(saved)}>
            {W.WHAT_FOR.later}
          </button>
          <button type="submit" form="wf-form" className="btn acc" style={{ flex: 2 }} aria-disabled={busy || undefined}>
            {W.WHAT_FOR.save}
          </button>
        </div>
      </div>
    </dialog>
  );
}
/**
 * Ordered by (SPEC-people §2): Chips Me · the three Persons picked last · Someone else, which opens on its own line a Name
 * field listing every Person A to Z. One for the What for? step and the payment's Edit sheet.
 */
export function OrderedBy({ id, people, value, onPick }: { id: string; people: Ordering; value: Ordered; onPick(x: Partial<Ordered>): void }) {
  const options = [{ id: ME, chip: W.ORDERED.me }, ...people.picked.slice(0, 3).map((n) => ({ id: n, chip: n })), { id: SOMEONE, chip: W.ORDERED.someone }];
  return (
    <>
      <Chips id={`${id}-o`} name={`${id}-by`} label={W.ORDERED.label} options={options} value={value.by} onPick={(by) => onPick({ by })} />
      {value.by === SOMEONE && (
        <>
          <label className="lbl" htmlFor={`${id}-name`}>
            {W.ORDERED.name}
          </label>
          <div className="fld">
            <input id={`${id}-name`} autoComplete="off" list={`${id}-names`} value={value.other} onChange={(e) => onPick({ other: e.target.value })} />
            <datalist id={`${id}-names`}>
              {people.names.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          </div>
        </>
      )}
    </>
  );
}
export type Ordering = { readonly names: readonly string[]; readonly picked: readonly string[] };
export type Ordered = { readonly by: string; readonly other: string };
/** Where Ordered by starts: Me, the Orderer among the three picked last, else Someone else with their name. */
export const orderedFrom = (orderer: string | null, picked: readonly string[]): Ordered => {
  const by = !orderer ? ME : picked.slice(0, 3).includes(orderer) ? orderer : SOMEONE;
  return { by, other: by === SOMEONE ? orderer! : "" };
};
/** The name Ordered by sends: null for Me, and for Someone else with no name typed. */
export const orderedName = (o: Ordered) => (o.by === ME ? null : o.by === SOMEONE ? o.other.trim() || null : o.by);
export type PayeeKindChip = keyof typeof W.KIND;
/** The Kind chips, Shop · Online order · Service · Paying someone back, everywhere they show. */
export const KIND_CHIPS = Object.entries(W.KIND).map(([id, chip]) => ({ id, chip }));
// Chip ids no Person's name can be: a name is never blank-led.
const [ME, SOMEONE, NONE] = [" me", " someone", " none"];

/** A page's foot (Home, Finished, the payment and claim pages): each link with its Fine line in one item, so a phone
 * never tears a link from its words (POLISH-finished-23dec item 2). */
/** everyone: an admin's link to the Everyone page, after the others (Home), or "first" (a look's foot: Everyone, then Home). */
export const Foot = ({ home = false, finished = false, everyone = false }: { home?: boolean; finished?: boolean; everyone?: boolean | "first" }) => {
  const toEveryone = (
    <p>
      <a className="tbtn" href="/everyone">
        {W.EVERYONE}
      </a>
      <span className="fine">{W.EVERYONE_FINE}</span>
    </p>
  );
  return (
    <footer className="foot">
      {everyone === "first" && toEveryone}
      {home && (
        <p>
          <a className="tbtn" href="/">
            {W.HOME}
          </a>
          <span className="fine">{W.HOME_FINE}</span>
        </p>
      )}
      {finished && (
        <p>
          <a className="tbtn" href="/finished">
            {W.FINISHED}
          </a>
          <span className="fine">{W.FINISHED_FINE}</span>
        </p>
      )}
      {everyone === true && toEveryone}
    </footer>
  );
};
