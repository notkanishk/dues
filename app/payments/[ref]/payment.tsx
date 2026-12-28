"use client";

// One payment's page (payment spec 23 Dec, parts 1 and 2): the head (who, what for, what you paid, a status and one main
// button), the bills with their refunds, and the details. Home's parts, sheet and blocks; every change is previewed first
// ("This also happens") and its result stays where it was pressed. Nothing moves under the hand: a pressed control keeps
// its box, new choices open on their own line under it (the head's slot, or the bill row's own).
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as HW from "@/app/_home/words";
import { Also, Say } from "@/app/_shared/also";
import { Toast } from "@/app/_shared/toast";
import { Defs, Err, Fig, failWords, Foot, G, hoverable, initials, key, Mark, useSheet } from "@/app/_home/home";
import type { CloseChoice } from "@/src/books/core";
import { formatRupees, type Money, minus, parseAmount } from "@/src/money/money";
import { act, addBill, moveTargets, partSources } from "./actions";
import { checkBillFile } from "./bill-file";
import type { MovePick, PartPick } from "./load";
import type { AddResult, PayCommand, PayResult } from "./act";
import { amountText, type BillAsk, type BillRow, type CloseAsk, type More, type PartRow, type PaymentView, type RefundRow } from "./view";
import { LookPlate } from "@/app/everyone/look";
import * as EW from "@/app/everyone/words";
import * as W from "./words";

/** A preview that changes nothing beyond the command is followed at once with its fingerprint (Home's send). */
const send = async (ref: string, command: PayCommand, fingerprint?: string, k?: string): Promise<PayResult> => {
  const r = await act(ref, command, fingerprint, k);
  return r.ok && r.state === "preview" && !r.lines.length ? act(ref, command, r.fingerprint, k) : r;
};

/** Where a step sits: the head, or a bill's row (its id). */
const HEAD = "head";
/** A title said before more words: its own stop when it has none ("Same bill twice?" stays as it is). */
const sentence = (t: string) => (/[.?!]$/.test(t) ? t : `${t}.`);
type Done = (r: Extract<PayResult, { state: "done" }>) => void;
type Ask = { readonly at: string; readonly command: PayCommand; readonly title: string; readonly lines: readonly HW.Line[]; readonly fingerprint: string; readonly onDone: Done };
/** partial: done, but not all of it (Add the bill sent but not made theirs): the warning look. */
type Held = { readonly title: string; readonly partial?: boolean; readonly lines: readonly HW.Line[]; readonly undo: PayCommand | null; readonly deleted: boolean; readonly short?: { readonly refundId: string; readonly amount: Money } | null };
type Open = "more" | "refund" | null;
/** A bill row's open block: its More list, or one of its steps that asks something first. */
type Step = { readonly at: string; readonly step: "more" | "refund" | "noMore" | "move" };
/** A bill row's result, held at the height of the block it replaces. */
type RowHeld = { readonly at: string; readonly lines: readonly HW.Line[]; readonly undo: PayCommand | null; readonly height: number };

/** look: another person's payment, seen by an admin (everyone spec 25 Dec): a record with the look plate, never re-read by itself. */
/** A look's status, a sentence per piece (POLISH S1): a line breaks at a full stop before it breaks inside one. */
const sentences = (l: HW.Line): HW.Line[] => {
  const out: HW.Part[][] = [[]];
  for (const p of l) {
    if (typeof p !== "string") out.at(-1)!.push(p);
    else p.split(/(?<=\.) +/).forEach((b, i) => (i && out.push([]), b && out.at(-1)!.push(b)));
  }
  return out.filter((x) => x.length);
};

export function Payment({ view, look }: { view: PaymentView; look?: { readonly name: string } }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [rowHeld, setRowHeld] = useState<RowHeld | null>(null);
  // Bills whose question was just answered (Keep, Different bills): off the page at once, until the next view (r3 6)
  const [answered, setAnswered] = useState<{ readonly of: PaymentView; readonly at: readonly string[] }>({ of: view, at: [] });
  const gone = (at: string) => answered.of === view && answered.at.includes(at);
  const answer = (at: string) => setAnswered((a) => ({ of: view, at: a.of === view ? [...a.at, at] : [at] }));
  const [busy, setBusy] = useState(false);
  /** Add the bill: a picked file on its way to Paperless. */
  const [sending, setSending] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<{ at: string; text: string } | null>(null);
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  const [closing, setClosing] = useState<HTMLElement | null>(null);
  /** Add a part's sheet, and a part's own sheet, each with what opened it. */
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const [editing, setEditing] = useState<{ part: PartRow; opener: HTMLElement } | null>(null);
  const [toast, setToast] = useState<{ t: number; lines: readonly HW.Line[] } | null>(null);
  const live = useRef<HTMLDivElement>(null);
  const stat = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** One idempotency key per action on this payment (Delete, its Undo, a refund's or a bill's step), kept until it succeeds. */
  const keys = useRef<Record<string, string>>({});
  const deleted = !!held?.deleted;
  const controls = view.open && !deleted;

  /** The one live region; the same words twice are said twice. */
  const say = useCallback((text: string) => {
    const el = live.current;
    if (el) el.textContent = el.textContent === text ? `${text}\u00a0` : text;
  }, []);

  // Read the page again when the window regains focus, unless something is open or held (a deleted payment never: it is gone).
  useEffect(() => {
    if (look) return; // a look records each read: it never reads again by itself
    const f = () => {
      if (!open && !step && !ask && !held && !rowHeld && !sheet && !closing && !adding && !editing) router.refresh();
    };
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [open, step, ask, held, rowHeld, sheet, closing, adding, editing, router, look]);

  const close = useCallback(() => {
    // a question's answer is drawn again when its preview closes: focus goes to the slot's first control, never the page
    const at = document.activeElement?.closest("[data-at]")?.getAttribute("data-at");
    setOpen(null);
    setStep(null);
    setAsk(null);
    setError(null);
    requestAnimationFrame(() => {
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      else if (at) document.querySelector<HTMLElement>(`[data-at="${at}"] :is(button, input)`)?.focus({ preventScroll: true });
    });
  }, []);
  // Esc closes the open block and gives focus back to what opened it (the sheets close themselves).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || sheet || closing || adding || editing || (!open && !step && !ask)) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [open, step, ask, sheet, closing, adding, editing, close]);
  // focus follows: Go ahead when "This also happens" opens; the result when it lands
  useLayoutEffect(() => {
    if (ask) document.querySelector<HTMLElement>(`[data-at="${ask.at}"] [data-go]`)?.focus({ preventScroll: true });
  }, [ask]);

  /** A result without Undo gives the status back once the pointer leaves the head, or after 1.6 s for touch and keys. */
  const settle = useCallback(() => setHeld((h) => (h && !h.undo && !h.deleted && !h.short ? null : h)), []);
  const land = (h: Held) => {
    setOpen(null);
    setStep(null);
    setAsk(null);
    setRowHeld(null);
    setHeld(h);
    say(`${sentence(h.title)} ${HW.plainAll(h.lines)}`);
    requestAnimationFrame(() => stat.current?.focus({ preventScroll: true }));
    if (!h.undo && !h.deleted && !h.short && !hoverable()) window.setTimeout(settle, 1600);
  };

  /**
   * A bill row's result closes when the pointer leaves the plate (mouse), or after 1.6 s (touch and keys), unless it holds an
   * Undo; then the page shows what Books now returns, and focus that was in it goes to the row's first control.
   */
  const rowNow = useRef(rowHeld);
  rowNow.current = rowHeld;
  const settleRow = useCallback(() => {
    // read from a ref, not inside a state updater: refreshing the router there is a setState during render
    const h = rowNow.current;
    if (!h || h.undo) return;
    const had = !!document.querySelector(`[data-at="${h.at}"]`)?.contains(document.activeElement);
    setRowHeld(null);
    router.refresh();
    if (had)
      requestAnimationFrame(() => {
        const row = document.querySelector(`[data-bill="${h.at}"]`) ?? null;
        (row?.querySelector<HTMLElement>("a, button") ?? document.querySelector<HTMLElement>("#bills a, #bills button"))?.focus({ preventScroll: true });
      });
  }, [router]);
  const landRow = (at: string, lines: readonly HW.Line[], undo: PayCommand | null) => {
    const height = document.querySelector<HTMLElement>(`[data-at="${at}"]`)?.offsetHeight ?? 0;
    setOpen(null);
    setStep(null);
    setAsk(null);
    setHeld((h) => (h?.deleted ? h : null));
    setRowHeld({ at, lines, undo, height });
    say(HW.plainAll(lines));
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-at="${at}"] [data-res]`)?.focus({ preventScroll: true }));
    // Undo stays in its place; the rows behind it re-read at once
    if (undo) router.refresh();
    else if (!hoverable()) window.setTimeout(settleRow, 1600);
  };

  /** Run a command: previewed first; it waits for Go ahead if it changes anything else. at: the head, or the bill's row. */
  const run = async (command: PayCommand, title: string, onDone: Done, go?: Ask, at: string = HEAD) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const action = `${command.type}:${"billId" in command ? command.billId : "refundId" in command ? command.refundId : "partId" in command ? command.partId : ""}`;
    const k = (keys.current[action] ??= key());
    let r: PayResult;
    try {
      r = await send(view.ref, command, go?.fingerprint, k);
    } catch {
      r = { ok: false, said: failWords() };
    }
    setBusy(false);
    if (!r.ok) {
      const words = r.said ?? failWords();
      setError({ at, text: words });
      say(words);
      return;
    }
    if (r.state === "preview") {
      setAsk({ at, command, title, lines: r.lines, fingerprint: r.fingerprint, onDone });
      say(`${sentence(title)} ${HW.ALSO}: ${HW.plainAll(r.lines)}`);
      return;
    }
    delete keys.current[action];
    onDone(r);
  };

  /** Add a part and Remove this part: from their sheet into the head, previewed there, the result held with its Undo. */
  const runPart = (command: PayCommand, title: string, done: string) =>
    run(command, title, (r) => {
      land({ title: done, lines: r.lines, undo: r.undo, deleted: false });
      router.refresh();
    });

  /** Add the bill (owner P2 = A): the picked file checked here as the action checks it, then sent; the result in the head. */
  const addFile = async (file: File) => {
    if (busy) return;
    reset();
    const kind = await checkBillFile(file);
    if (kind === "too_big" || kind === "wrong_type") {
      const words = kind === "too_big" ? W.ADD_BILL.tooBig : W.ADD_BILL.wrongType;
      setError({ at: HEAD, text: words });
      say(words);
      return;
    }
    setBusy(true);
    setSending(true);
    say(W.ADD_BILL.sending);
    const form = new FormData();
    form.append("file", file);
    let r: AddResult;
    try {
      r = await addBill(view.ref, form);
    } catch {
      r = { ok: false, said: failWords() };
    }
    setBusy(false);
    setSending(false);
    if (!r.ok) {
      const words = r.said ?? failWords();
      setError({ at: HEAD, text: words });
      say(words);
      return;
    }
    land({ title: r.yours ? W.ADD_BILL.action : W.ADD_BILL.notYoursTitle, partial: !r.yours, lines: r.lines, undo: null, deleted: false });
    router.refresh();
  };

  const doDelete = () =>
    run({ type: "DeleteExpense", expenseId: view.id }, W.DELETE.title, (r) => land({ title: W.DELETED, lines: r.lines, undo: r.undo, deleted: true }));
  const undo = (u: PayCommand, at: string = HEAD) =>
    run(
      u,
      HW.UNDO,
      (r) => {
        // a bill's Undo answers in the row's own block, as its step did; the rows behind it re-read at once
        if (at !== HEAD) {
          landRow(at, r.lines, null);
          router.refresh();
          return;
        }
        setHeld(null);
        setRowHeld(null);
        setToast({ t: Date.now(), lines: r.lines });
        say(HW.plainAll(r.lines));
        router.refresh();
        requestAnimationFrame(() => stat.current?.focus({ preventScroll: true }));
      },
      undefined,
      at,
    );
  const received = (refundId: string, on: string, amount: Money) =>
    run({ type: "MarkRefundReceived", refundId, refundedOn: on, amount }, W.REFUND_BLOCK.title, (r) => {
      land({ title: W.REFUND_BLOCK.title, lines: r.lines, undo: null, deleted: false, short: r.short ?? null });
      router.refresh();
    });
  /** "Claim the ₹20.00": runs at once (nothing else changes), with Undo in its place. */
  const claimShort = (refundId: string, amount: Money, el: HTMLElement) => {
    opener.current = el;
    run({ type: "ClaimRefundShortfall", refundId }, W.claimShort(amount), (r) => {
      land({ title: W.SHORT_CLAIMED.title, lines: r.lines, undo: r.undo, deleted: false });
      router.refresh();
    });
  };
  /** A bill's step: its result in the row's own block, Undo where the engine has one that restores everything. */
  const runRow = (at: string, command: PayCommand, title: string) => run(command, title, (r) => landRow(at, r.lines, r.undo), undefined, at);
  const go = () => ask && run(ask.command, ask.title, ask.onDone, ask, ask.at);
  const reset = () => {
    setAsk(null);
    setError(null);
    setHeld((h) => (h?.deleted ? h : null));
    setRowHeld(null);
  };
  const toggle = (what: Exclude<Open, null>, el: HTMLElement) => {
    if (busy) return;
    opener.current = el;
    reset();
    setStep(null);
    setOpen((o) => (o === what ? null : what));
  };
  /** A bill's More, or one of its steps replacing the list in the same block. */
  const toggleRow = (at: string, next: Step["step"], el?: HTMLElement) => {
    if (busy) return;
    if (el) opener.current = el;
    reset();
    setOpen(null);
    setStep((s) => (next === "more" && s?.at === at ? null : { at, step: next }));
  };

  const s = view.status;
  const main = s.main;

  /** The block under a bill row: its result, its "This also happens", a step, or its More list. */
  const rowBlock = (r: BillRow): ReactNode => {
    const at = r.key;
    const err = error?.at === at ? <Err text={error.text} /> : null;
    // an Undo Books previews asks over its own result; Cancel gives the result back
    if (ask?.at === at)
      return (
        <div className="ask">
          <p className="l1 at">{ask.title}</p>
          <Also lines={ask.lines} busy={busy} onGo={go} onCancel={close} />
          {err}
        </div>
      );
    if (rowHeld?.at === at)
      return (
        <div className="also res" data-res tabIndex={-1} style={{ minHeight: rowHeld.height || undefined }}>
          <div className="done-l">
            <G n="ok" c="c-ok" />
            <div>
              {rowHeld.lines.map((l, i) => (
                <p key={i}>
                  <Say l={l} />
                </p>
              ))}
            </div>
          </div>
          {rowHeld.undo && (
            <div className="acts">
              <button type="button" className="tbtn" data-undo aria-disabled={busy || undefined} onClick={() => !busy && undo(rowHeld.undo!, at)}>
                {HW.UNDO}
              </button>
            </div>
          )}
          {err}
        </div>
      );
    if (step?.at !== at)
      return r.ask && !gone(at) ? (
        <>
          <Question
            a={r.ask}
            at={at}
            busy={busy}
            onAnswer={(c, el) => {
              opener.current = el;
              // Same bill twice may close this payment itself: its result and Undo stay in the head, which outlives the row
              if (c.type === "KeepWhich") run(c, W.ASK.duplicate.done, (x) => { answer(at); land({ title: W.ASK.duplicate.done, lines: x.lines, undo: x.undo, deleted: false }); router.refresh(); }, undefined, at);
              else if (c.type === "ResolveDuplicate") run(c, r.ask!.title, (x) => { answer(at); landRow(at, x.lines, x.undo); }, undefined, at);
              else runRow(at, c, r.ask!.title);
            }}
            onShare={(share) => runRow(at, { type: "SetBillShare", billId: at, share }, r.ask!.title)}
          />
          {err}
        </>
      ) : (
        err
      );
    const refund = r.more.find((m) => m.kind === "refund");
    const noMore = r.more.find((m) => m.kind === "noMore");
    if (step.step === "refund" && refund?.kind === "refund")
      return (
        <>
          <RefundComing m={refund} busy={busy} onCancel={close} onGo={(amount, claimAs) => run({ type: "ExpectRefund", billId: at, amount, reason: refund.reason, ...(claimAs && { claimAs }) }, W.BILL_MORE.refund.name, (x) => landRow(at, x.lines, x.undo), undefined, at)} />
          {err}
        </>
      );
    if (step.step === "move")
      return (
        <>
          <MoveTo
            payRef={view.ref}
            busy={busy}
            onCancel={close}
            onPick={(p) =>
              // the bill leaves this payment's rows: its result and Undo stay in the head, which outlives the row (as Same bill twice's)
              run({ type: "MoveBill", billId: at, toExpenseId: p.id }, W.BILL_MORE.move.name, (x) => { land({ title: W.MOVE.done, lines: x.lines, undo: x.undo, deleted: false }); router.refresh(); }, undefined, at)
            }
          />
          {err}
        </>
      );
    if (step.step === "noMore" && noMore?.kind === "noMore")
      return (
        <>
          <NoMore m={noMore} busy={busy} onCancel={close} onChoose={(choice) => runRow(at, { type: "CloseOrder", billId: at, choice }, W.BILL_MORE.noMore.name)} />
          {err}
        </>
      );
    return (
      <div className="also">
        <ul className="ml">
          {r.more.map((m) => (
            <li key={m.kind}>
              <button
                type="button"
                className="tbtn"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (m.kind === "refund" || m.kind === "noMore" || m.kind === "move") return toggleRow(at, m.kind);
                  const c: PayCommand = m.kind === "cancel" ? { type: "CancelBill", billId: at } : m.kind === "return" ? { type: "ReturnBill", billId: at } : { type: "DetachBill", billId: at };
                  runRow(at, c, W.BILL_MORE[m.kind].name);
                }}
              >
                {W.BILL_MORE[m.kind].name}
              </button>
              <span className="fine">{W.BILL_MORE[m.kind].line}</span>
            </li>
          ))}
        </ul>
        {err}
      </div>
    );
  };

  return (
    <div className="home pay">
      <Defs />
      <div className="page">
        <header className="bar">
          <a className="brand" href="/" aria-label={W.BACK_HOME}>
            <Mark />
            <span className="ttl18">{HW.DUES}</span>
          </a>
          <span className="sp" />
          <span className="ref">{view.ref}</span>
          <button type="button" className="av" aria-label={HW.ACCOUNT(view.name)} popoverTarget="acct">
            {initials(view.name)}
          </button>
          <div className="acct" id="acct" popover="auto">
            <p>{view.name}</p>
            <form action="/auth/sign-out" method="post">
              <button type="submit" className="btn out sm">
                {HW.SIGN_OUT}
              </button>
            </form>
          </div>
        </header>

        <section className="hero" aria-labelledby="pt" onPointerLeave={(e) => e.pointerType === "mouse" && settle()}>
          {look && <LookPlate whose={EW.LOOK.payment(look.name)} name={look.name} />}
          <h1 className="ptl" id="pt">
            <span className="sr">{W.spoken(view.online, view.ref)}</span>
            {view.payee ? <b>{view.payee}</b> : null}
            {view.payee && view.whatFor ? ", " : null}
            {view.payee ? view.whatFor : <b>{view.whatFor ?? view.ref}</b>}
          </h1>
          {view.amount && <Fig m={view.amount} />}
          {view.goes && <p className="goes">{view.goes}</p>}
          <div className="stat" id="stat" ref={stat} tabIndex={-1}>
            {held ? (
              <>
                <div className="hdr s1">
                  {held.partial ? <G n="low" c="c-low" /> : <G n="ok" c="c-ok" />}
                  <h2 className="hd">{held.title}</h2>
                </div>
                {held.lines.map((l, i) => (
                  <p className="sen" key={i}>
                    <Say l={l} />
                  </p>
                ))}
                {(held.undo || held.deleted || held.short) && (
                  <div className="pacts">
                    {held.short && (
                      <button type="button" className="btn acc" aria-disabled={busy || undefined} onClick={(e) => !busy && claimShort(held.short!.refundId, held.short!.amount, e.currentTarget)}>
                        {W.claimShort(held.short.amount)}
                      </button>
                    )}
                    {held.undo && (
                      <button type="button" className="tbtn" data-undo aria-pressed={ask ? true : undefined} aria-disabled={busy || undefined} onClick={(e) => { opener.current = e.currentTarget; if (!busy && !ask) undo(held.undo!); }}>
                        {HW.UNDO}
                      </button>
                    )}
                    {held.deleted && (
                      <a className="btn out" href="/">
                        {W.HOME}
                      </a>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="hdr s1">
                  <G n={s.glyph} c={s.tone} />
                  <h2 className="hd">{s.title}</h2>
                </div>
                <p className="sen">
                  {look ? (
                    sentences(s.text).map((x, i) => (
                      <span key={i}>
                        {i ? " " : ""}
                        <span className="s">
                          <Say l={x} />
                        </span>
                      </span>
                    ))
                  ) : (
                    <Say l={s.text} />
                  )}
                </p>
                {main?.kind === "partOf" && (
                  <div className="pacts">
                    <a className="btn out" href={main.href}>
                      {main.ref}
                    </a>
                  </div>
                )}
                {controls && (
                  <div className="pacts">
                    {main?.kind === "check" && (
                      <a className="btn acc" href={main.href}>
                        {W.MAIN.check}
                      </a>
                    )}
                    {main?.kind === "add" && (
                      <>
                        <button
                          type="button"
                          className="btn acc"
                          aria-disabled={busy || undefined}
                          onClick={(e) => {
                            if (busy) return;
                            opener.current = e.currentTarget;
                            picker.current?.click();
                          }}
                        >
                          {W.ADD_BILL.action}
                        </button>
                        {/* the system picker: files, and the camera on a phone */}
                        <input
                          ref={picker}
                          type="file"
                          accept="application/pdf,image/*"
                          hidden
                          onChange={(e) => {
                            const file = e.currentTarget.files?.[0];
                            e.currentTarget.value = "";
                            if (file) void addFile(file);
                          }}
                        />
                      </>
                    )}
                    {main?.kind === "correct" && (
                      <button type="button" className="btn acc" onClick={(e) => setSheet(e.currentTarget)}>
                        {W.MAIN.correct}
                      </button>
                    )}
                    {main?.kind === "refund" && (
                      <button type="button" className="btn acc" aria-pressed={open === "refund"} onClick={(e) => toggle("refund", e.currentTarget)}>
                        {W.MAIN.refund}
                      </button>
                    )}
                    {main?.kind === "short" && (
                      <button type="button" className="btn acc" aria-disabled={busy || undefined} onClick={(e) => !busy && claimShort(main.refundId, main.amount, e.currentTarget)}>
                        {W.claimShort(main.amount)}
                      </button>
                    )}
                    <button type="button" className="btn out" aria-expanded={open === "more"} aria-controls="slot" onClick={(e) => toggle("more", e.currentTarget)}>
                      {W.MORE}
                    </button>
                  </div>
                )}
              </>
            )}
            <div className="slot" id="slot" data-at={HEAD}>
              {ask?.at === HEAD ? (
                <div className="ask">
                  <p className="l1 at">{ask.title}</p>
                  <Also lines={ask.lines} busy={busy} onGo={go} onCancel={close} />
                </div>
              ) : open === "more" ? (
                <div className="also">
                  <ul className="ml">
                    {view.addPart && (
                      <li>
                        <button type="button" className="tbtn" aria-disabled={busy || undefined} onClick={(e) => !busy && setAdding(e.currentTarget)}>
                          {W.PARTS.more.name}
                        </button>
                        <span className="fine">{W.PARTS.more.line}</span>
                      </li>
                    )}
                    {view.close && (
                      <li>
                        <button
                          type="button"
                          className="tbtn"
                          aria-disabled={busy || undefined}
                          onClick={(e) => {
                            if (busy) return;
                            setClosing(e.currentTarget);
                          }}
                        >
                          {W.CLOSE.name}
                        </button>
                        <span className="fine">{W.CLOSE.line}</span>
                      </li>
                    )}
                    <li>
                      <button type="button" className="tbtn" aria-disabled={busy || undefined} onClick={doDelete}>
                        {W.DELETE.name}
                      </button>
                      <span className="fine">{W.DELETE.line}</span>
                    </li>
                  </ul>
                </div>
              ) : open === "refund" && main?.kind === "refund" ? (
                <RefundBlock expected={main.amount} today={view.edit.today} busy={busy} onGo={(on, amount) => received(main.refundId, on, amount)} onCancel={close} />
              ) : null}
              {sending && <p className="sen">{W.ADD_BILL.sending}</p>}
              {error?.at === HEAD && <Err text={error.text} />}
            </div>
          </div>
        </section>

        <section className="region" id="bills" aria-labelledby="bills-h" onPointerLeave={(e) => e.pointerType === "mouse" && settleRow()}>
          <div className="hdr">
            <h2 className="hd" id="bills-h">
              {view.billsTitle}
            </h2>
            {view.billCount !== null && <span className="cnt">{view.billCount}</span>}
          </div>
          {view.billsOn ? (
            <p className="empty">
              {W.PARTS.billOn}
              <a href={view.billsOn.href}>{view.billsOn.ref}</a>.
            </p>
          ) : view.rows.length ? (
            <div className="plate">
              {view.rows.map((r) =>
                r.kind === "bill" ? (
                  <BillItem
                    key={r.key}
                    r={r}
                    link={controls}
                    limitWhy={look ? W.LOOK_LIMIT_WHY(look.name) : HW.LIMIT.why}
                    more={controls && r.more.length ? { open: step?.at === r.key || ask?.at === r.key, onClick: (el) => toggleRow(r.key, "more", el) } : null}
                    block={controls ? rowBlock(r) : null}
                  />
                ) : (
                  <RefundItem key={r.key} r={r} />
                ),
              )}
            </div>
          ) : (
            <p className="empty">{W.NO_BILLS}</p>
          )}
        </section>

        <section className="region" id="details" aria-labelledby="det-h">
          <div className="hdr">
            <h2 className="hd" id="det-h">
              {W.DETAILS}
            </h2>
            {controls && (
              <button type="button" className="tbtn" aria-label={W.EDIT_LABEL} onClick={(e) => setSheet(e.currentTarget)}>
                {W.EDIT}
              </button>
            )}
          </div>
          <div className="plate">
            {view.parts.length > 0 && <PartsList parts={view.parts} onEdit={controls ? (part, opener) => setEditing({ part, opener }) : null} />}
            {view.details.map((d) => (
              <div className={`dr${d.wrap ? " wrap" : ""}`} key={d.label}>
                <span>{d.label}</span>
                <span className={`v${d.mono ? " m" : ""}`}>{d.value}</span>
              </div>
            ))}
          </div>
        </section>

        {look ? <Foot everyone="first" home /> : <Foot home finished={!view.open} />}
      </div>

      {sheet && (
        <EditSheet
          view={view}
          opener={sheet}
          onClose={(lines) => {
            setSheet(null);
            if (lines) {
              setToast({ t: Date.now(), lines });
              say(HW.plainAll(lines));
              router.refresh();
            }
          }}
        />
      )}
      {closing && view.close && (
        <CloseSheet
          view={view}
          asks={view.close}
          opener={closing}
          onClose={(lines) => {
            setClosing(null);
            if (lines) {
              setOpen(null);
              setToast({ t: Date.now(), lines });
              say(HW.plainAll(lines));
              router.refresh();
            }
          }}
        />
      )}
      {adding && (
        <AddPartSheet
          view={view}
          opener={adding}
          onClose={(c) => {
            setAdding(null);
            if (c) runPart(c, W.PARTS.title, W.PARTS.added);
          }}
        />
      )}
      {editing && (
        <PartSheet
          view={view}
          part={editing.part}
          opener={editing.opener}
          onClose={(lines) => {
            setEditing(null);
            if (lines) {
              setToast({ t: Date.now(), lines });
              say(HW.plainAll(lines));
              router.refresh();
            }
          }}
          onRemove={(partId) => {
            setEditing(null);
            runPart({ type: "RemovePart", partId }, W.PARTS.remove, W.PARTS.removed);
          }}
        />
      )}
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

function BillItem({ r, link, limitWhy, more, block }: { r: BillRow; link: boolean; limitWhy: string; more: { open: boolean; onClick(el: HTMLElement): void } | null; block: ReactNode }) {
  return (
    <div className={`br${more ? " hm" : ""}`} data-bill={r.key}>
      <G n={r.glyph} c={r.tone} />
      <h3 className="l1">
        {r.href && link ? (
          <a className="rl" href={r.href}>
            <Say l={r.title} />
          </a>
        ) : (
          <Say l={r.title} />
        )}
      </h3>
      <div className="am">{r.amount && <span className="a">{formatRupees(r.amount)}</span>}</div>
      <p className="l2 b2">{r.state}</p>
      {more && (
        <button type="button" className="tbtn bm" aria-label={W.moreFor(r.ref)} aria-expanded={more.open} aria-controls={`bs-${r.key}`} onClick={(e) => more.onClick(e.currentTarget)}>
          {W.MORE}
        </button>
      )}
      {r.fine && (
        <p className="bx f">
          <Say l={r.fine} />
        </p>
      )}
      {r.claim && (
        <p className="bx">
          <Say l={r.claim} />
        </p>
      )}
      {r.limit && (
        <p className="bx low">
          {HW.LIMIT.tag}. {limitWhy}
        </p>
      )}
      <div className="bslot" id={`bs-${r.key}`} data-at={r.key}>
        {block}
      </div>
    </div>
  );
}

function RefundItem({ r }: { r: RefundRow }) {
  return (
    <div className="br rf">
      <G n={r.glyph} c={r.tone} />
      <h3 className="l1">{r.title}</h3>
      <div className="am">{r.amount && <span className="a">{formatRupees(r.amount)}</span>}</div>
      <p className="l2 b2">{r.state}</p>
    </div>
  );
}

/**
 * Refund coming: how much is coming back and, on an arrived bill, how it is claimed (#83, #84: the engine's default, net,
 * chosen first; only the ways it takes are offered). Then Go ahead asks "This also happens" before anything runs.
 */
function RefundComing({ m, busy, onGo, onCancel }: { m: Extract<More, { kind: "refund" }>; busy: boolean; onGo(amount: Money, claimAs: "net" | "full" | null): void; onCancel(): void }) {
  const [amount, setAmount] = useState("");
  const [claimAs, setClaimAs] = useState<"net" | "full" | null>(m.claimAs[0] ?? null);
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  const parsed = parseAmount(amount);
  const back = parsed && parsed.paise > 0 ? parsed : null;
  const net = back && m.claimable && back.paise < m.claimable.paise ? minus(m.claimable, back) : null;
  return (
    <form
      className="also"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        if (!back) {
          setBad(true);
          input.current?.focus();
          return;
        }
        onGo(back, claimAs);
      }}
    >
      <label className="lbl" htmlFor={`rc-${m.kind}`}>
        {W.REFUND_COMING.amount}
      </label>
      <div className={`fld${bad ? " bad" : ""}`}>
        <span className="r" aria-hidden="true">
          ₹
        </span>
        <input ref={input} id={`rc-${m.kind}`} name="coming-back" inputMode="decimal" autoComplete="off" spellCheck={false} aria-invalid={bad || undefined} aria-describedby="rc-m" value={amount} onChange={(e) => { setAmount(e.target.value); setBad(false); }} />
      </div>
      <div id="rc-m">{bad && <Err text={W.REFUND_COMING.error} />}</div>
      {m.claimAs.length > 0 && (
        <>
          <div className="lbl" id="rc-as">
            {W.REFUND_COMING.claimAs}
          </div>
          <div className="chips" role="radiogroup" aria-labelledby="rc-as">
            {m.claimAs.map((c) => (
              <label className="chip" key={c}>
                <input type="radio" name="claim-as" value={c} checked={claimAs === c} onChange={() => setClaimAs(c)} />
                <span className="seat">
                  <G n="tick" c="g10" />
                </span>
                <span>
                  <Say l={c === "net" ? W.REFUND_COMING.net(net, net && back) : W.REFUND_COMING.full(m.bill ?? { paise: 0, currency: "INR" })} />
                </span>
              </label>
            ))}
          </div>
        </>
      )}
      <div className="acts">
        <button type="submit" className="btn acc sm" aria-disabled={busy || undefined}>
          {HW.GO_AHEAD}
        </button>
        <button type="button" className="btn gh sm" onClick={onCancel}>
          {HW.CANCEL}
        </button>
      </div>
    </form>
  );
}

/**
 * A Home question under its bill (owner H3/H4/PS10): at rest, never taking focus. Each answer the engine takes, NoMore's
 * markup; How much of it did you pay? as Refund coming's field. Nothing to press: its sentence ends "Nothing for you to do.".
 */
function Question({ a, at, busy, onAnswer, onShare }: { a: BillAsk; at: string; busy: boolean; onAnswer(c: BillAsk["answers"][number]["command"], el: HTMLElement): void; onShare(share: Money): void }) {
  const [amount, setAmount] = useState("");
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const parsed = parseAmount(amount);
  const part = parsed && parsed.paise > 0 ? parsed : null;
  // the preview's own frame (title over its block), so "This also happens" takes its place without a jump
  return (
    <div className="ask">
      <p className="l1 at">{a.title}</p>
      <form
        className="also"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          if (!part) {
            setBad(true);
            input.current?.focus();
            return;
          }
          onShare(part);
        }}
      >
        <p className="q">
          <Say l={a.text} />
        </p>
        {a.answers.length > 0 && (
          <ul className="ml">
            {a.answers.map((x) => (
              <li key={x.label}>
                <button type="button" className="tbtn" aria-disabled={busy || undefined} onClick={(e) => !busy && onAnswer(x.command, e.currentTarget)}>
                  {x.label}
                </button>
                <span className="fine">
                  <Say l={x.line} />
                </span>
              </li>
            ))}
          </ul>
        )}
        {a.share && (
          <>
            <label className="lbl" htmlFor={`sh-${at}`}>
              {W.ASK.share.label}
            </label>
            <div className={`fld${bad ? " bad" : ""}`}>
              <span className="r" aria-hidden="true">
                ₹
              </span>
              <input ref={input} id={`sh-${at}`} name="part" inputMode="decimal" autoComplete="off" spellCheck={false} aria-invalid={bad || undefined} aria-describedby={`sh-${at}-m`} value={amount} onChange={(e) => { setAmount(e.target.value); setBad(false); }} />
            </div>
            <div id={`sh-${at}-m`}>{bad && <Err text={W.ASK.share.error} />}</div>
            <div className="acts">
              <button type="submit" className="btn acc sm" aria-disabled={busy || undefined}>
                {HW.GO_AHEAD}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

/** No more bills coming: what happened to the money with no bill (#72–#77), each choice the engine takes, with its line. */
/**
 * Move to another payment (owner H2, 28 Dec): the person's other open payments, read once on open; those waiting for a
 * bill first, every other open one after "Show all open payments". A pick is previewed by the engine, never here.
 */
function MoveTo({ payRef, busy, onPick, onCancel }: { payRef: string; busy: boolean; onPick(p: MovePick): void; onCancel(): void }) {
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
            <span className="fine">{[p.whatFor, p.paidOn && W.MOVE.paid(p.paidOn)].filter(Boolean).join(" · ")}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="also mv" ref={box} tabIndex={-1}>
      <p className="q">{W.MOVE.pick}</p>
      {t === undefined ? (
        <p className="fine">{W.MOVE.loading}</p>
      ) : t === null ? (
        <Err text={failWords()} />
      ) : !t.waiting.length && !t.open.length ? (
        <p className="fine">{W.MOVE.noneOpen}</p>
      ) : (
        <>
          <p className="lbl">{W.MOVE.waiting}</p>
          {t.waiting.length ? list("waiting", t.waiting) : <p className="fine">{W.MOVE.none}</p>}
          {all ? (
            <>
              <p className="lbl">{W.MOVE.others}</p>
              {list("open", t.open)}
            </>
          ) : (
            t.open.length > 0 && (
              <button type="button" className="tbtn" onClick={() => ((first.current = "open"), setAll(true))}>
                {W.MOVE.all}
              </button>
            )
          )}
        </>
      )}
      <div className="acts">
        <button type="button" className="btn gh sm" onClick={onCancel}>
          {HW.CANCEL}
        </button>
      </div>
    </div>
  );
}

function NoMore({ m, busy, onChoose, onCancel }: { m: Extract<More, { kind: "noMore" }>; busy: boolean; onChoose(c: CloseChoice): void; onCancel(): void }) {
  const first = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => first.current?.focus({ preventScroll: true }), []);
  const small = m.choices.length === 1 && m.choices[0] === "not_claiming";
  const item = { refund_coming: W.NO_MORE.refund, claim_without_bill: W.NO_MORE.claim, not_claiming: W.NO_MORE.drop } as const;
  return (
    <div className="also">
      <p className="q">
        <Say l={small ? W.NO_MORE.askSmall(m.left) : W.NO_MORE.ask(m.left)} />
      </p>
      <ul className="ml">
        {m.choices.map((c, i) => (
          <li key={c}>
            <button type="button" className="tbtn" ref={i ? undefined : first} aria-disabled={busy || undefined} onClick={() => !busy && onChoose(c)}>
              {item[c].name}
            </button>
            <span className="fine">
              <Say l={item[c].line(c === "claim_without_bill" && m.noBill ? m.noBill : m.left)} />
            </span>
          </li>
        ))}
      </ul>
      <div className="acts">
        <button type="button" className="btn gh sm" onClick={onCancel}>
          {HW.CANCEL}
        </button>
      </div>
    </div>
  );
}

/** Each bill's choice and each refund's answer, by id: nothing is chosen for the person (D2). */
type CloseDraft = { reason: "written_off" | "duplicate" | null; bills: Record<string, "keep" | "drop" | "leave">; refunds: Record<string, "expected" | "written_off"> };

/**
 * Close this payment (CloseExpense): Why, then each bill and each refund still to come, asking only what the engine needs
 * (closeChoices, never "Move to another payment" here). "This also happens" lists the preview for the choices as they
 * stand before "Close payment". No Undo: none exists.
 */
function CloseSheet({ view, asks, opener, onClose }: { view: PaymentView; asks: NonNullable<PaymentView["close"]>; opener: HTMLElement; onClose(lines?: readonly HW.Line[]): void }) {
  const [d, setD] = useState<CloseDraft>({ reason: null, bills: {}, refunds: {} });
  const [pending, setPending] = useState<{ sig: string; lines: readonly HW.Line[]; fingerprint: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draftKey = useRef(key());
  const sheet = useSheet(opener, () => onClose());
  const firstRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => firstRef.current?.focus({ preventScroll: true }), []);
  // the bills and refunds are the same for either reason; only what each bill may take differs
  const shown: CloseAsk = (d.reason && asks[d.reason]) || asks.written_off || asks.duplicate!;
  const answered = !!d.reason && shown.bills.every((b) => b.choices.includes(d.bills[b.billId]!)) && shown.refunds.every((r) => !!d.refunds[r.refundId]);
  const command: PayCommand | null = answered
    ? { type: "CloseExpense", expenseId: view.id, reason: d.reason!, refunds: d.refunds, ...(shown.bills.length && { bills: Object.fromEntries(shown.bills.map((b) => [b.billId, { choice: d.bills[b.billId]! }])) }) }
    : null;
  const sig = JSON.stringify(command);

  useEffect(() => {
    if (!command) return;
    let stale = false;
    (async () => {
      try {
        const r = await act(view.ref, command);
        if (stale) return;
        if (r.ok && r.state === "preview") setPending({ sig, lines: r.lines, fingerprint: r.fingerprint });
        else if (!r.ok) setErr(r.said ?? HW.FAILED);
      } catch {
        /* said on Close payment */
      }
    })();
    return () => {
      stale = true;
    };
    // sig is the command
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, view.ref]);

  const choose = (next: CloseDraft) => {
    setErr(null);
    setD(next);
  };
  const setReason = (reason: "written_off" | "duplicate") => {
    const ask = asks[reason];
    // a choice this reason doesn't take ("Still claim it" for the same payment) is no longer chosen
    const bills = Object.fromEntries(Object.entries(d.bills).filter(([id, c]) => ask?.bills.find((b) => b.billId === id)?.choices.includes(c)));
    choose({ ...d, reason, bills });
  };
  const p = pending?.sig === sig ? pending : null;
  // bills kept and nothing else changes: nothing is sent (r2, item 4)
  const nothing = !!p && !p.lines.length && Object.values(d.bills).includes("keep");
  const save = async () => {
    if (busy || nothing) return;
    if (!command) {
      setErr(W.CLOSE.answerFirst);
      const first = document.querySelector<HTMLInputElement>(".sheet [role=radiogroup]:not(:has(input:checked)) input");
      first?.focus();
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      const r = await send(view.ref, command, p?.fingerprint, draftKey.current);
      setBusy(false);
      if (!r.ok) return setErr(r.said ?? HW.FAILED);
      if (r.state === "preview") return setPending({ sig, lines: r.lines, fingerprint: r.fingerprint });
      onClose(r.lines);
    } catch {
      setBusy(false);
      setErr(failWords());
    }
  };
  const also: readonly HW.Line[] | null = !command ? [[W.CLOSE.answerFirst]] : nothing ? [[W.CLOSE.nothing]] : p ? (p.lines.length ? p.lines : [[W.SHEET.nothingElse]]) : null;

  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="cl-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        className="sh-body"
        id="cl-form"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          save();
        }}
      >
        <h2 className="ttl18" id="cl-t">
          {W.CLOSE.title}
        </h2>
        <div className="lbl" id="cl-why">
          {W.CLOSE.why}
        </div>
        <div className="chips" role="radiogroup" aria-labelledby="cl-why">
          {(["written_off", "duplicate"] as const).map((x, i) =>
            asks[x] ? (
              <label className="chip" key={x}>
                <input ref={i ? undefined : firstRef} type="radio" name="why" value={x} checked={d.reason === x} onChange={() => setReason(x)} />
                <span className="seat">
                  <G n="tick" c="g10" />
                </span>
                {W.CLOSE.reasons[x]}
              </label>
            ) : null,
          )}
        </div>
        {shown.bills.map((b) => (
          <div key={b.billId}>
            <div className="lbl" id={`cl-${b.billId}`}>
              <Say l={W.CLOSE.bill(b.ref, b.amount)} />
            </div>
            <div className="chips" role="radiogroup" aria-labelledby={`cl-${b.billId}`}>
              {b.choices.map((c) => (
                <label className="chip" key={c}>
                  <input type="radio" name={`b-${b.billId}`} value={c} checked={d.bills[b.billId] === c} onChange={() => choose({ ...d, bills: { ...d.bills, [b.billId]: c } })} />
                  <span className="seat">
                    <G n="tick" c="g10" />
                  </span>
                  {W.CLOSE.choices[c]}
                </label>
              ))}
            </div>
          </div>
        ))}
        {shown.refunds.map((r) => (
          <div key={r.refundId}>
            <div className="lbl" id={`cl-${r.refundId}`}>
              <Say l={W.CLOSE.refund(r.amount)} />
            </div>
            <div className="chips" role="radiogroup" aria-labelledby={`cl-${r.refundId}`}>
              {(["expected", "written_off"] as const).map((c) => (
                <label className="chip" key={c}>
                  <input type="radio" name={`r-${r.refundId}`} value={c} checked={d.refunds[r.refundId] === c} onChange={() => choose({ ...d, refunds: { ...d.refunds, [r.refundId]: c } })} />
                  <span className="seat">
                    <G n="tick" c="g10" />
                  </span>
                  {W.CLOSE.refundChoices[c]}
                </label>
              ))}
            </div>
          </div>
        ))}
      </form>
      <div className="sh-foot">
        <div className="sh-also" aria-live="polite">
          {also && (
            <>
              <div className="lbl">{HW.ALSO}</div>
              <ul>
                {also.map((l, i) => (
                  <li key={i}>
                    <Say l={l} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        {err && <Err text={err} />}
        <div className="pin">
          <button type="button" className="btn gh" style={{ flex: 1 }} onClick={() => onClose()}>
            {HW.CANCEL}
          </button>
          <button type="submit" form="cl-form" className="btn acc" style={{ flex: 2 }} aria-disabled={busy || nothing || undefined} data-nothing={nothing || undefined}>
            {W.CLOSE.go}
          </button>
        </div>
      </div>
    </dialog>
  );
}

function RefundBlock({ expected, today, busy, onGo, onCancel }: { expected: Money; today: string; busy: boolean; onGo(on: string, amount: Money): void; onCancel(): void }) {
  const [on, setOn] = useState(today);
  const [amount, setAmount] = useState(amountText(expected));
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  const go = () => {
    const m = parseAmount(amount);
    if (!m || m.paise <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(on) || on > today) {
      setBad(true);
      input.current?.focus();
      return;
    }
    onGo(on, m);
  };
  return (
    <form
      className="also"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) go();
      }}
    >
      <div className="duo2">
        <div>
          <label className="lbl" htmlFor="rf-on">
            {W.REFUND_BLOCK.on}
          </label>
          <div className="fld">
            <input id="rf-on" name="came-back-on" type="date" max={today} value={on} onChange={(e) => setOn(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="lbl" htmlFor="rf-amt">
            {W.REFUND_BLOCK.amount}
          </label>
          <div className={`fld${bad ? " bad" : ""}`}>
            <span className="r" aria-hidden="true">
              ₹
            </span>
            <input ref={input} id="rf-amt" name="came-back" inputMode="decimal" autoComplete="off" spellCheck={false} aria-invalid={bad || undefined} aria-describedby="rf-m" value={amount} onChange={(e) => { setAmount(e.target.value); setBad(false); }} />
          </div>
        </div>
      </div>
      <div id="rf-m">{bad && <Err text={W.REFUND_BLOCK.error} />}</div>
      <div className="acts">
        <button type="submit" className="btn acc sm" aria-disabled={busy || undefined}>
          {HW.GO_AHEAD}
        </button>
        <button type="button" className="btn gh sm" onClick={onCancel}>
          {HW.CANCEL}
        </button>
      </div>
    </form>
  );
}


// ---------- the Edit sheet (CorrectExpense): Home's sheet, a third mode ----------

type Draft = { amount: string; to: string; on: string; whatFor: string; methodId: string | null; fundId: string; purposeOff: boolean };

/** The command for what was changed, only the fields that differ from what is recorded; null when nothing differs. */
export function editCommand(view: PaymentView, f: Draft, amount: Money | null): PayCommand | null {
  const e = view.edit;
  const c = {
    ...(amount && amount.paise !== e.amount?.paise && { amount }),
    ...(f.to.trim() !== e.payee && { payee: f.to.trim() || null }),
    ...(f.on !== e.paidOn && { paidOn: f.on }),
    ...(f.whatFor.trim() !== e.whatFor && { whatFor: f.whatFor.trim() || null }),
    ...(f.methodId !== e.methodId && { paymentMethodId: f.methodId }),
    ...(f.fundId !== e.fundId && { fundId: f.fundId }),
    ...(f.purposeOff && f.fundId === e.fundId && { purposeId: null }),
  };
  return Object.keys(c).length ? { type: "CorrectExpense", expenseId: view.id, ...c } : null;
}

/**
 * A sheet's change (Edit, a part's sheet): what is typed now, previewed once typing pauses ("This also happens" before
 * Save changes), then saved with one idempotency key for the draft, kept across retries until a save goes through.
 */
function useSaved(ref: string, command: PayCommand | null, valid: boolean, onClose: (lines?: readonly HW.Line[]) => void) {
  /** The engine's preview of exactly what is typed now (sig), and its fingerprint. */
  const [pending, setPending] = useState<{ sig: string; lines: readonly HW.Line[]; fingerprint: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const draftKey = useRef(key());
  const sig = JSON.stringify(command);
  useEffect(() => {
    if (!valid || !command) return;
    let stale = false;
    const t = window.setTimeout(async () => {
      try {
        const r = await act(ref, command);
        if (!stale && r.ok && r.state === "preview") setPending({ sig, lines: r.lines, fingerprint: r.fingerprint });
      } catch {
        /* said on save */
      }
    }, 400);
    return () => {
      stale = true;
      clearTimeout(t);
    };
    // sig is the command
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, ref]);
  const shown = pending?.sig === sig ? pending : null;
  const save = async () => {
    if (busy || !command) return;
    setFailed(null);
    setBusy(true);
    try {
      const r = await send(ref, command, shown?.fingerprint, draftKey.current);
      setBusy(false);
      if (!r.ok) return setFailed(r.said ?? HW.FAILED);
      // the books moved since the preview shown: show the new one; Save changes runs it
      if (r.state === "preview") return setPending({ sig, lines: r.lines, fingerprint: r.fingerprint });
      onClose(r.lines);
    } catch {
      setBusy(false);
      setFailed(failWords());
    }
  };
  /** "This also happens": the preview, or why there is none yet. */
  const also: readonly HW.Line[] | null = !valid ? null : !command ? [[W.SHEET.changeFirst]] : shown ? (shown.lines.length ? shown.lines : [[W.SHEET.nothingElse]]) : null;
  return { busy, failed, save, also };
}

/** The sheet's foot: "This also happens", a refusal, and Cancel beside the main button (Edit, a part's sheet, Add a part). */
function SheetFoot({ also, failed, busy, form, go, onCancel, children }: { also: readonly HW.Line[] | null; failed: string | null; busy: boolean; form: string; go: string; onCancel(): void; children?: ReactNode }) {
  return (
    <div className="sh-foot">
      <div className="sh-also" aria-live="polite">
        {also && (
          <>
            <div className="lbl">{HW.ALSO}</div>
            <ul>
              {also.map((l, i) => (
                <li key={i}>
                  <Say l={l} />
                </li>
              ))}
            </ul>
          </>
        )}
        {children}
      </div>
      {failed && <Err text={failed} />}
      <div className="pin">
        <button type="button" className="btn gh" style={{ flex: 1 }} onClick={onCancel}>
          {HW.CANCEL}
        </button>
        <button type="submit" form={form} className="btn acc" style={{ flex: 2 }} aria-disabled={busy || undefined}>
          {go}
        </button>
      </div>
    </div>
  );
}

function EditSheet({ view, opener, onClose }: { view: PaymentView; opener: HTMLElement; onClose(lines?: readonly HW.Line[]): void }) {
  const e = view.edit;
  const [f, setF] = useState<Draft>({ amount: amountText(e.amount), to: e.payee, on: e.paidOn, whatFor: e.whatFor, methodId: e.methodId, fundId: e.fundId, purposeOff: false });
  const [err, setErr] = useState<{ amount?: boolean; on?: boolean }>({});
  const amountRef = useRef<HTMLInputElement>(null);
  const onRef = useRef<HTMLInputElement>(null);
  const sheet = useSheet(opener, () => onClose());
  useLayoutEffect(() => amountRef.current?.focus({ preventScroll: true }), []);
  const parsed = parseAmount(f.amount);
  const valid = parsed && parsed.paise > 0 ? parsed : null;
  const command = editCommand(view, f, valid);
  const saved = useSaved(view.ref, command, !!valid, onClose);

  const set = (k: "amount" | "to" | "on" | "whatFor") => (ev: React.ChangeEvent<HTMLInputElement>) => {
    setF({ ...f, [k]: ev.target.value });
    if (k === "amount" || k === "on") setErr((x) => ({ ...x, [k]: false }));
  };
  const save = () => {
    if (saved.busy) return;
    if (!valid) {
      setErr({ amount: true });
      amountRef.current?.focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.on) || f.on > e.today) {
      setErr({ on: true });
      onRef.current?.focus();
      return;
    }
    if (!command) return onClose(); // nothing changed: nothing is sent
    setErr({});
    saved.save();
  };
  const also: readonly HW.Line[] | null = !valid ? [[W.SHEET.amountFirst]] : saved.also;
  const purposeShown = e.purpose && !f.purposeOff && f.fundId === e.fundId;

  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="sh-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        className="sh-body"
        id="ed-form"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          save();
        }}
      >
        <h2 className="ttl18" id="sh-t">
          {W.SHEET.title}
        </h2>
        <label className="lbl" htmlFor="amt">
          {e.amountLabel}
        </label>
        <div className={`fld amt${err.amount ? " bad" : ""}`}>
          <span className="r" aria-hidden="true">
            ₹
          </span>
          <input ref={amountRef} id="amt" name="amount" inputMode="decimal" autoComplete="off" spellCheck={false} placeholder={HW.AMOUNT_PLACEHOLDER} aria-describedby="amt-m" aria-invalid={err.amount || undefined} value={f.amount} onChange={set("amount")} />
        </div>
        <div id="amt-m">{err.amount && <Err text={HW.AMOUNT_ERROR} />}</div>
        <div className="duo">
          <div>
            <label className="lbl" htmlFor="to">
              {HW.FIELD.to}
            </label>
            <div className="fld">
              <input id="to" name="paid-to" autoComplete="off" value={f.to} onChange={set("to")} />
            </div>
          </div>
          <div>
            <label className="lbl" htmlFor="on">
              {HW.FIELD.on}
            </label>
            <div className={`fld${err.on ? " bad" : ""}`}>
              <input ref={onRef} id="on" name="paid-on" type="date" max={e.today} value={f.on} aria-invalid={err.on || undefined} aria-describedby="on-m" onChange={set("on")} />
            </div>
            <div id="on-m">{err.on && <Err text={HW.DATE_ERROR} />}</div>
          </div>
        </div>
        <label className="lbl" htmlFor="wf">
          {HW.FIELD.whatFor}
        </label>
        <div className="fld">
          <input id="wf" name="what-for" autoComplete="off" value={f.whatFor} onChange={set("whatFor")} />
        </div>
        {e.methods.length > 0 && (
          <>
            <div className="lbl" id="pw">
              {W.DETAIL.paidWith}
            </div>
            <div className="chips" role="radiogroup" aria-labelledby="pw">
              {e.methods.map((m) => (
                <label className="chip" key={m.id}>
                  <input type="radio" name="method" value={m.id} checked={f.methodId === m.id} onChange={() => setF({ ...f, methodId: m.id })} />
                  <span className="seat">
                    <G n="tick" c="g10" />
                  </span>
                  {m.name}
                </label>
              ))}
            </div>
          </>
        )}
        {e.funds.length > 0 && (
          <>
            <div className="lbl" id="cf">
              {HW.FIELD.fund}
            </div>
            <div className="chips" role="radiogroup" aria-labelledby="cf">
              {e.funds.map((x) => (
                <label className="chip" key={x.id}>
                  <input type="radio" name="fund" value={x.id} checked={f.fundId === x.id} onChange={() => setF({ ...f, fundId: x.id })} />
                  <span className="seat">
                    <G n="tick" c="g10" />
                  </span>
                  {x.name}
                </label>
              ))}
            </div>
          </>
        )}
        {purposeShown && (
          <>
            <div className="lbl" id="te">
              {W.DETAIL.purpose}
            </div>
            <div className="chips" aria-labelledby="te">
              <span className="chip on clr">
                {e.purpose!.name}
                <button type="button" className="x" aria-label={W.SHEET.takeOff(e.purpose!.name)} onClick={() => { setF({ ...f, purposeOff: true }); requestAnimationFrame(() => document.getElementById("wf")?.focus()); }}>
                  <G n="x" c="g12" />
                </button>
              </span>
            </div>
          </>
        )}
      </form>
      <SheetFoot also={also} failed={saved.failed} busy={saved.busy} form="ed-form" go={W.SHEET.save} onCancel={() => onClose()} />
    </dialog>
  );
}

// ---------- payment parts (owner P1, 28 Dec; design D2, D3): the parts in Details, Add a part, and a part's own sheet ----------

/**
 * The parts in Details: amount, day and method as columns, the Screenshot link on the value edge; each part a row to tap
 * (its sheet). A method too long for its column moves whole to its own line under the amount and day (r3 3): the row
 * wraps, never the words, and the columns stay aligned. Measured from the laid-out column, on resize, never guessed.
 */
function PartsList({ parts, onEdit }: { parts: readonly PartRow[]; onEdit: ((part: PartRow, opener: HTMLElement) => void) | null }) {
  const ul = useRef<HTMLUListElement>(null);
  const [own, setOwn] = useState<readonly boolean[]>([]);
  useLayoutEffect(() => {
    const el = ul.current!;
    const read = () => {
      const room = Number.parseFloat(getComputedStyle(el).gridTemplateColumns.split(" ")[2] ?? "");
      const text = document.createRange();
      const next = [...el.querySelectorAll(".pm")].map((m) => (text.selectNodeContents(m), text.getBoundingClientRect().width > room));
      setOwn((was) => (was.join() === next.join() ? was : next));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    document.fonts?.ready.then(read);
    return () => ro.disconnect();
  }, [parts]);
  return (
    <div className="dr pgo">
      <ul ref={ul} aria-label={W.PARTS.list}>
        {parts.map((p, i) => {
          const cells = (
            <>
              <span className="pa">{p.amount ? formatRupees(p.amount) : ""}</span>
              <span>{p.day}</span>
              <span className="pm">{p.method}</span>
            </>
          );
          return (
            <li key={p.id ?? "first"} data-own={own[i] || undefined}>
              {onEdit ? (
                <button type="button" className="pgr" aria-haspopup="dialog" onClick={(e) => onEdit(p, e.currentTarget)}>
                  {cells}
                </button>
              ) : (
                <span className="pgr">{cells}</span>
              )}
              {p.screenshot ? (
                <a className="ss" href={p.screenshot}>
                  {W.PARTS.screenshot}
                </a>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type PartDraft = { amount: string; on: string; methodId: string | null };
const dayOk = (on: string, today: string) => /^\d{4}-\d{2}-\d{2}$/.test(on) && on <= today;
const amountOf = (text: string) => {
  const m = parseAmount(text);
  return m && m.paise > 0 ? m : null;
};

/** A part's own facts as the sheets type them: what you paid, the day, and Paid with (the Edit sheet's labels). */
function PartFields({ view, f, setF, bad, amountRef, amountLabel }: { view: PaymentView; f: PartDraft; setF(f: PartDraft): void; bad: { amount?: boolean; on?: boolean }; amountRef: React.RefObject<HTMLInputElement | null>; amountLabel: string }) {
  const e = view.edit;
  return (
    <>
      <label className="lbl" htmlFor="pt-amt">
        {amountLabel}
      </label>
      <div className={`fld amt${bad.amount ? " bad" : ""}`}>
        <span className="r" aria-hidden="true">
          ₹
        </span>
        <input ref={amountRef} id="pt-amt" name="amount" inputMode="decimal" autoComplete="off" spellCheck={false} placeholder={HW.AMOUNT_PLACEHOLDER} aria-describedby="pt-amt-m" aria-invalid={bad.amount || undefined} value={f.amount} onChange={(x) => setF({ ...f, amount: x.target.value })} />
      </div>
      <div id="pt-amt-m">{bad.amount && <Err text={HW.AMOUNT_ERROR} />}</div>
      <label className="lbl" htmlFor="pt-on">
        {HW.FIELD.on}
      </label>
      <div className={`fld${bad.on ? " bad" : ""}`}>
        <input id="pt-on" name="paid-on" type="date" max={e.today} value={f.on} aria-invalid={bad.on || undefined} aria-describedby="pt-on-m" onChange={(x) => setF({ ...f, on: x.target.value })} />
      </div>
      <div id="pt-on-m">{bad.on && <Err text={HW.DATE_ERROR} />}</div>
      {e.methods.length > 0 && (
        <>
          <div className="lbl" id="pt-pw">
            {W.DETAIL.paidWith}
          </div>
          <div className="chips" role="radiogroup" aria-labelledby="pt-pw">
            {e.methods.map((m) => (
              <label className="chip" key={m.id}>
                <input type="radio" name="part-method" value={m.id} checked={f.methodId === m.id} onChange={() => setF({ ...f, methodId: m.id })} />
                <span className="seat">
                  <G n="tick" c="g10" />
                </span>
                {m.name}
              </label>
            ))}
          </div>
        </>
      )}
    </>
  );
}

/**
 * Tap a part: its sheet. The first part's facts are CorrectExpense's, an added part's CorrectPart's (one setter each); no
 * Undo, as for every correction here. An added part can be removed: its preview and result, with Undo, land in the head.
 */
// ponytail: the first part can't be removed (owner Q2): to drop the whole payment, Delete it.
function PartSheet({ view, part, opener, onClose, onRemove }: { view: PaymentView; part: PartRow; opener: HTMLElement; onClose(lines?: readonly HW.Line[]): void; onRemove(partId: string): void }) {
  const [f, setF] = useState<PartDraft>({ amount: amountText(part.amount), on: part.paidOn ?? view.edit.today, methodId: part.methodId });
  const [bad, setBad] = useState<{ amount?: boolean; on?: boolean }>({});
  const amountRef = useRef<HTMLInputElement>(null);
  const sheet = useSheet(opener, () => onClose());
  useLayoutEffect(() => amountRef.current?.focus({ preventScroll: true }), []);
  const valid = amountOf(f.amount);
  const changes = { ...(valid && valid.paise !== part.amount?.paise && { amount: valid }), ...(f.on !== part.paidOn && { paidOn: f.on }), ...(f.methodId !== part.methodId && { paymentMethodId: f.methodId }) };
  const command: PayCommand | null = !Object.keys(changes).length ? null : part.id ? { type: "CorrectPart", partId: part.id, ...changes } : { type: "CorrectExpense", expenseId: view.id, ...changes };
  const saved = useSaved(view.ref, command, !!valid, onClose);
  const save = () => {
    if (saved.busy) return;
    if (!valid || !dayOk(f.on, view.edit.today)) {
      setBad({ amount: !valid, on: !!valid });
      if (!valid) amountRef.current?.focus();
      else document.getElementById("pt-on")?.focus();
      return;
    }
    if (!command) return onClose();
    setBad({});
    saved.save();
  };
  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="pt-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form className="sh-body" id="pt-form" noValidate onSubmit={(x) => (x.preventDefault(), save())}>
        <h2 className="ttl18" id="pt-t">
          {part.paidOn ? W.PARTS.sheet(part.paidOn) : W.SHEET.title}
        </h2>
        <PartFields view={view} f={f} setF={(x) => (setF(x), setBad({}))} bad={bad} amountRef={amountRef} amountLabel={HW.FIELD.amount} />
        {part.id && (
          <button type="button" className="tbtn rm" onClick={() => onRemove(part.id!)}>
            {W.PARTS.remove}
          </button>
        )}
      </form>
      <SheetFoot also={!valid ? [[W.SHEET.amountFirst]] : saved.also} failed={saved.failed} busy={saved.busy} form="pt-form" go={W.SHEET.save} onCancel={() => onClose()} />
    </dialog>
  );
}

/**
 * More → Add a part: first the person's payments Dues already has that could be this part ("Already in Dues?", read once
 * on open), then the typed fields. A typed part like one of those is warned about, never blocked. Either way the command
 * goes back to the head, where it is previewed and its result held with Undo.
 */
function AddPartSheet({ view, opener, onClose }: { view: PaymentView; opener: HTMLElement; onClose(c?: PayCommand): void }) {
  const [picks, setPicks] = useState<PartPick[] | null | undefined>(undefined);
  const [f, setF] = useState<PartDraft>({ amount: "", on: view.edit.today, methodId: null });
  /** A payment Dues has, picked (r2 14): Add part joins it; picking it again clears the pick. */
  const [from, setFrom] = useState<string | null>(null);
  const [bad, setBad] = useState<{ amount?: boolean; on?: boolean }>({});
  const amountRef = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLFormElement>(null);
  const sheet = useSheet(opener, () => onClose());
  useLayoutEffect(() => body.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    let on = true;
    partSources(view.ref).then(
      (r) => on && setPicks(r),
      () => on && setPicks(null),
    );
    return () => {
      on = false;
    };
  }, [view.ref]);
  // once the list is read: focus to its first row, else the amount; never taken from a field the person is in
  useLayoutEffect(() => {
    if (picks === undefined || document.activeElement !== body.current) return;
    (body.current?.querySelector<HTMLElement>('input[name="part-from"]') ?? amountRef.current)?.focus({ preventScroll: true });
  }, [picks]);
  const valid = amountOf(f.amount);
  const like = valid && !from ? picks?.find((p) => p.amount.paise === valid.paise && p.paidOn === f.on) : undefined;
  const add = () => {
    if (from) return onClose({ type: "AddPart", expenseId: view.id, fromExpenseId: from });
    if (!valid || !dayOk(f.on, view.edit.today)) {
      setBad({ amount: !valid, on: !!valid });
      if (!valid) amountRef.current?.focus();
      else document.getElementById("pt-on")?.focus();
      return;
    }
    onClose({ type: "AddPart", expenseId: view.id, amount: valid, paidOn: f.on, paymentMethodId: f.methodId });
  };
  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="ap-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form className="sh-body ap" id="ap-form" ref={body} tabIndex={-1} noValidate onSubmit={(x) => (x.preventDefault(), add())}>
        <h2 className="ttl18" id="ap-t">
          {W.PARTS.title}
        </h2>
        {picks === undefined ? (
          <p className="fine">{W.PARTS.loading}</p>
        ) : picks === null ? (
          <Err text={failWords()} />
        ) : (
          picks.length > 0 && (
            <>
              <p className="lbl" id="ap-already">
                {W.PARTS.already}
              </p>
              <div className="chips" role="radiogroup" aria-labelledby="ap-already">
                {picks.map((p) => (
                  <label className="chip" key={p.id}>
                    {/* the picked one again unpicks it (r3 4): a click or tap, or Space (a checked radio takes no click from it) */}
                    <input
                      type="radio"
                      name="part-from"
                      value={p.id}
                      checked={from === p.id}
                      onChange={() => setFrom(p.id)}
                      onClick={() => from === p.id && setFrom(null)}
                      onKeyDown={(x) => x.key === " " && from === p.id && (x.preventDefault(), setFrom(null))}
                    />
                    <span className="seat">
                      <G n="tick" c="g10" />
                    </span>
                    {W.PARTS.pick(p.ref, p.amount, p.paidOn)}
                  </label>
                ))}
              </div>
            </>
          )
        )}
        {/* picked, the part is that payment: the typed fields don't apply (r3 4), and come back as typed once unpicked */}
        {!from && <PartFields view={view} f={f} setF={(x) => (setF(x), setBad({}))} bad={bad} amountRef={amountRef} amountLabel={HW.FIELD.amount} />}
        <div className="warn" aria-live="polite">
          {like && (
            <p>
              <Say l={W.PARTS.alsoIs(like.ref, like.amount, like.paidOn)} />
            </p>
          )}
        </div>
      </form>
      <SheetFoot also={null} failed={null} busy={false} form="ap-form" go={W.PARTS.add} onCancel={() => onClose()} />
    </dialog>
  );
}
