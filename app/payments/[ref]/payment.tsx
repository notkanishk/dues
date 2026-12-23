"use client";

// One payment's page (payment spec 23 Dec, part 1): the head (who, what for, what you paid, a status and one main button),
// the bills with their refunds, and the details. Home's parts, sheet and blocks; every change is previewed first ("This
// also happens") and its result stays where it was pressed. Nothing moves under the hand: a pressed control keeps its box,
// new choices open on their own line under it.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as HW from "@/app/_home/words";
import { Also, Say } from "@/app/_shared/also";
import { Toast } from "@/app/_shared/toast";
import { Defs, Err, Fig, failWords, G, hoverable, initials, key, Mark, useSheet } from "@/app/_home/home";
import { formatRupees, type Money, parseAmount } from "@/src/money/money";
import { act } from "./actions";
import type { PayCommand, PayResult } from "./act";
import { amountText, type BillRow, type PaymentView, type RefundRow } from "./view";
import * as W from "./words";

/** A preview that changes nothing beyond the command is followed at once with its fingerprint (Home's send). */
const send = async (ref: string, command: PayCommand, fingerprint?: string, k?: string): Promise<PayResult> => {
  const r = await act(ref, command, fingerprint, k);
  return r.ok && r.state === "preview" && !r.lines.length ? act(ref, command, r.fingerprint, k) : r;
};

type Done = (r: Extract<PayResult, { state: "done" }>) => void;
type Ask = { readonly command: PayCommand; readonly title: string; readonly lines: readonly HW.Line[]; readonly fingerprint: string; readonly onDone: Done };
type Held = { readonly title: string; readonly lines: readonly HW.Line[]; readonly undo: PayCommand | null; readonly deleted: boolean };
type Open = "more" | "refund" | null;

export function Payment({ view }: { view: PaymentView }) {
  const router = useRouter();
  const [open, setOpen] = useState<Open>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<HTMLElement | null>(null);
  const [toast, setToast] = useState<{ t: number; lines: readonly HW.Line[] } | null>(null);
  const live = useRef<HTMLDivElement>(null);
  const stat = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  /** One idempotency key per action on this payment (Delete, its Undo, a refund's Refund received), kept until it succeeds. */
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
    const f = () => {
      if (!open && !ask && !held && !sheet) router.refresh();
    };
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [open, ask, held, sheet, router]);

  const close = useCallback(() => {
    setOpen(null);
    setAsk(null);
    setError(null);
    requestAnimationFrame(() => opener.current?.isConnected && opener.current.focus({ preventScroll: true }));
  }, []);
  // Esc closes the open block and gives focus back to what opened it (the sheet closes itself).
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || sheet || (!open && !ask)) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [open, ask, sheet, close]);
  // focus follows: Go ahead when "This also happens" opens; the result when it lands
  useLayoutEffect(() => {
    if (ask) document.querySelector<HTMLElement>("#slot [data-go]")?.focus({ preventScroll: true });
  }, [ask]);

  /** A result without Undo gives the status back once the pointer leaves the head, or after 1.6 s for touch and keys. */
  const settle = useCallback(() => setHeld((h) => (h && !h.undo && !h.deleted ? null : h)), []);
  const land = (h: Held) => {
    setOpen(null);
    setAsk(null);
    setHeld(h);
    say(`${h.title}. ${HW.plainAll(h.lines)}`);
    requestAnimationFrame(() => stat.current?.focus({ preventScroll: true }));
    if (!h.undo && !h.deleted && !hoverable()) window.setTimeout(settle, 1600);
  };

  /** Run a command from the head: previewed first; it waits for Go ahead if it changes anything else. */
  const run = async (command: PayCommand, title: string, onDone: Done, go?: Ask) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const action = "refundId" in command ? `${command.type}:${command.refundId}` : command.type;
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
      setError(words);
      say(words);
      return;
    }
    if (r.state === "preview") {
      setAsk({ command, title, lines: r.lines, fingerprint: r.fingerprint, onDone });
      say(`${title}. ${HW.ALSO}: ${HW.plainAll(r.lines)}`);
      return;
    }
    delete keys.current[action];
    onDone(r);
  };

  const doDelete = () =>
    run({ type: "DeleteExpense", expenseId: view.id }, W.DELETE.title, (r) => land({ title: W.DELETED, lines: r.lines, undo: r.undo, deleted: true }));
  const undo = (u: PayCommand) =>
    run(u, HW.UNDO, (r) => {
      setHeld(null);
      setToast({ t: Date.now(), lines: r.lines });
      say(HW.plainAll(r.lines));
      router.refresh();
      requestAnimationFrame(() => stat.current?.focus({ preventScroll: true }));
    });
  const received = (refundId: string, on: string, amount: Money) =>
    run({ type: "MarkRefundReceived", refundId, refundedOn: on, amount }, W.REFUND_BLOCK.title, (r) => {
      land({ title: W.REFUND_BLOCK.title, lines: r.lines, undo: null, deleted: false });
      router.refresh();
    });
  const go = () => ask && run(ask.command, ask.title, ask.onDone, ask);
  const toggle = (what: Exclude<Open, null>, el: HTMLElement) => {
    if (busy) return;
    opener.current = el;
    setAsk(null);
    setError(null);
    setHeld((h) => (h?.deleted ? h : null));
    setOpen((o) => (o === what ? null : what));
  };

  const s = view.status;
  const main = s.main;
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
          <h1 className="ptl" id="pt">
            <span className="sr">{W.spoken(view.online, view.ref)}</span>
            {view.payee ? <b>{view.payee}</b> : null}
            {view.payee && view.whatFor ? ", " : null}
            {view.payee ? view.whatFor : <b>{view.whatFor ?? view.ref}</b>}
          </h1>
          {view.amount && <Fig m={view.amount} />}
          <div className="stat" id="stat" ref={stat} tabIndex={-1}>
            {held ? (
              <>
                <div className="hdr s1">
                  <G n="ok" c="c-ok" />
                  <h2 className="hd">{held.title}</h2>
                </div>
                {held.lines.map((l, i) => (
                  <p className="sen" key={i}>
                    <Say l={l} />
                  </p>
                ))}
                {(held.undo || held.deleted) && (
                  <div className="pacts">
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
                  <Say l={s.text} />
                </p>
                {controls && (
                  <div className="pacts">
                    {main?.kind === "check" && (
                      <a className="btn acc" href={main.href}>
                        {W.MAIN.check}
                      </a>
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
                    <button type="button" className="btn out" aria-expanded={open === "more"} aria-controls="slot" onClick={(e) => toggle("more", e.currentTarget)}>
                      {W.MORE}
                    </button>
                  </div>
                )}
              </>
            )}
            <div className="slot" id="slot">
              {ask ? (
                <div className="ask">
                  <p className="l1 at">{ask.title}</p>
                  <Also lines={ask.lines} busy={busy} onGo={go} onCancel={close} />
                </div>
              ) : open === "more" ? (
                <div className="also">
                  <ul className="ml">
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
              {error && <Err text={error} />}
            </div>
          </div>
        </section>

        <section className="region" id="bills" aria-labelledby="bills-h">
          <div className="hdr">
            <h2 className="hd" id="bills-h">
              {view.billsTitle}
            </h2>
            {view.billCount !== null && <span className="cnt">{view.billCount}</span>}
          </div>
          {view.rows.length ? (
            <div className="plate">
              {view.rows.map((r) => (r.kind === "bill" ? <BillItem key={r.key} r={r} link={controls} /> : <RefundItem key={r.key} r={r} />))}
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
            {view.details.map((d) => (
              <div className={`dr${d.wrap ? " wrap" : ""}`} key={d.label}>
                <span>{d.label}</span>
                <span className={`v${d.mono ? " m" : ""}`}>{d.value}</span>
              </div>
            ))}
          </div>
        </section>

        <footer className="foot">
          <a className="tbtn" href="/">
            {W.HOME}
          </a>
          <span className="fine">{W.HOME_FINE}</span>
        </footer>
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

function BillItem({ r, link }: { r: BillRow; link: boolean }) {
  return (
    <div className="br">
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
          {HW.LIMIT.tag}. {HW.LIMIT.why}
        </p>
      )}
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

/** Refund received: when it came back and how much (the expected amount by default), on its own line under the button. */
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

function EditSheet({ view, opener, onClose }: { view: PaymentView; opener: HTMLElement; onClose(lines?: readonly HW.Line[]): void }) {
  const e = view.edit;
  const [f, setF] = useState<Draft>({ amount: amountText(e.amount), to: e.payee, on: e.paidOn, whatFor: e.whatFor, methodId: e.methodId, fundId: e.fundId, purposeOff: false });
  const [err, setErr] = useState<{ amount?: boolean; on?: boolean; failed?: string }>({});
  /** The engine's preview of exactly what is typed now (sig), and its fingerprint. */
  const [pending, setPending] = useState<{ sig: string; lines: readonly HW.Line[]; fingerprint: string } | null>(null);
  const [busy, setBusy] = useState(false);
  /** One idempotency key for this draft, kept across retries until a save goes through. */
  const draftKey = useRef(key());
  const amountRef = useRef<HTMLInputElement>(null);
  const onRef = useRef<HTMLInputElement>(null);
  const sheet = useSheet(opener, () => onClose());
  useLayoutEffect(() => amountRef.current?.focus({ preventScroll: true }), []);
  const parsed = parseAmount(f.amount);
  const valid = parsed && parsed.paise > 0 ? parsed : null;
  const command = editCommand(view, f, valid);
  const sig = JSON.stringify(command);

  // What is typed now, previewed once typing pauses: "This also happens" is listed before Save changes.
  useEffect(() => {
    if (!valid || !command) return;
    let stale = false;
    const t = window.setTimeout(async () => {
      try {
        const r = await act(view.ref, command);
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
  }, [sig, view.ref]);

  const set = (k: "amount" | "to" | "on" | "whatFor") => (ev: React.ChangeEvent<HTMLInputElement>) => {
    setF({ ...f, [k]: ev.target.value });
    if (k === "amount" || k === "on") setErr((x) => ({ ...x, [k]: false }));
  };
  const save = async () => {
    if (busy) return;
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
    setBusy(true);
    try {
      const shown = pending?.sig === sig ? pending : null;
      const r = await send(view.ref, command, shown?.fingerprint, draftKey.current);
      setBusy(false);
      if (!r.ok) return setErr({ failed: r.said ?? HW.FAILED });
      // the books moved since the preview shown: show the new one; Save changes runs it
      if (r.state === "preview") return setPending({ sig, lines: r.lines, fingerprint: r.fingerprint });
      onClose(r.lines);
    } catch {
      setBusy(false);
      setErr({ failed: failWords() });
    }
  };
  const shown = pending?.sig === sig ? pending : null;
  const also: readonly HW.Line[] | null = !valid ? [[W.SHEET.amountFirst]] : !command ? [[W.SHEET.changeFirst]] : shown ? (shown.lines.length ? shown.lines : [[W.SHEET.nothingElse]]) : null;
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
          {HW.FIELD.amount}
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
        {err.failed && <Err text={err.failed} />}
        <div className="pin">
          <button type="button" className="btn gh" style={{ flex: 1 }} onClick={() => onClose()}>
            {HW.CANCEL}
          </button>
          <button type="submit" form="ed-form" className="btn acc" style={{ flex: 2 }} aria-disabled={busy || undefined}>
            {W.SHEET.save}
          </button>
        </div>
      </div>
    </dialog>
  );
}
