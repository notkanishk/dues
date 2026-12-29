"use client";

// Settings (settings spec 28 Dec 2026): You, Paid with, Claim from, Trips and events. Home's parts throughout: a row's
// change is previewed in place ("This also happens", Go ahead) and its result holds the row's height until the pointer
// leaves the plate (1.6 s for touch and keys); a sheet's change is previewed in its foot and lands as a toast.
import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Money, parseAmount } from "@/src/money/money";
import { Also, Say } from "../_shared/also";
import { NotVariables } from "../_shared/mail-plate";
import { same } from "../_shared/same";
import { Toast } from "../_shared/toast";
import { type Line, plainAll } from "../_shared/words";
import { Account, Chips, Defs, Err, Foot, failWords, G, hoverable, key, Mark, useSheet } from "../_home/home";
import * as HW from "../_home/words";
import { BACK_HOME } from "../payments/[ref]/words";
import { amountText } from "../payments/[ref]/view";
import type { SettingsResult } from "./act";
import { act } from "./actions";
import { FundPreview, sampleMail, unknownIn } from "./preview";
import { Reminders } from "./reminders";
import type { FundRow, SettingsView } from "./view";
import * as W from "./words";

type Command = { readonly type: string } & Record<string, unknown>;
/** A change with nothing beyond itself is followed at once with its fingerprint; one with more comes back to be shown. */
const send = async (commands: unknown, fingerprint?: string, k?: string): Promise<SettingsResult> => {
  const r = await act(commands, fingerprint, k);
  return r.ok && r.state === "preview" && !r.lines.length ? act(commands, r.fingerprint, k) : r;
};

type Asking = { readonly row: string; readonly commands: readonly Command[]; readonly lines: readonly Line[]; readonly fingerprint: string; readonly key: string };
type Held = { readonly lines: readonly Line[]; readonly height: number };
type Sheet =
  | { readonly kind: "you"; readonly opener: HTMLElement }
  | { readonly kind: "method"; readonly opener: HTMLElement; readonly id?: string; readonly label?: string }
  | { readonly kind: "fund"; readonly opener: HTMLElement; readonly fund?: FundRow }
  | { readonly kind: "trip"; readonly opener: HTMLElement };
type Opening = Sheet extends infer S ? (S extends Sheet ? Omit<S, "opener"> : never) : never;

/** pushKey: the VAPID public key; null while push is off on this server, and Reminders is not shown. */
export function Settings({ view, pushKey = null }: { view: SettingsView; pushKey?: string | null }) {
  const router = useRouter();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [held, setHeld] = useState<Record<string, Held>>({});
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [toast, setToast] = useState<{ t: number; lines: readonly Line[] } | null>(null);
  const live = useRef<HTMLDivElement>(null);

  /** The one live region: each change a sighted person sees; the same words twice are said twice. */
  const say = useCallback((text: string) => {
    const el = live.current;
    if (el) el.textContent = el.textContent === text ? `${text}\u00a0` : text;
  }, []);
  const showToast = (lines: readonly Line[]) => {
    setToast({ t: Date.now(), lines });
    say(plainAll(lines));
  };
  // a closed result's row stays out only until the page has the books' new view: then the view says what is listed (a
  // fund used again is back, under its new place)
  useEffect(() => setDismissed(new Set()), [view]);

  /** Held results close (pointer left the plate, or 1.6 s after a touch or key); focus, if it was there, goes to the section's Add. */
  const closeHeld = useCallback(() => {
    const keys = Object.keys(held);
    if (!keys.length) return;
    const ae = document.activeElement;
    const inHeld = !ae || ae === document.body || keys.some((k) => document.querySelector(`[data-row="${CSS.escape(k)}"]`)?.contains(ae));
    const section = document.querySelector(`[data-row="${CSS.escape(keys[0]!)}"]`)?.closest("section");
    setHeld({});
    setDismissed((d) => new Set([...d, ...keys]));
    if (inHeld) section?.querySelector<HTMLElement>(".hdr .tbtn")?.focus({ preventScroll: true });
    router.refresh();
  }, [held, router]);
  const leave = (e: React.PointerEvent) => e.pointerType === "mouse" && closeHeld();
  useEffect(() => {
    if (!Object.keys(held).length || hoverable()) return;
    const t = window.setTimeout(closeHeld, 1600);
    return () => clearTimeout(t);
  }, [held, closeHeld]);

  /** A row's command: previewed; Go ahead (the preview's fingerprint and key back) runs it; the result holds the row. */
  const run = async (row: string, commands: readonly Command[], go?: Asking) => {
    if (busy) return;
    setBusy(row);
    setErrors(({ [row]: _, ...rest }) => rest);
    const k = go?.key ?? key();
    let r: SettingsResult;
    try {
      r = await send(commands, go?.fingerprint, k);
    } catch {
      r = { ok: false, said: failWords() };
    }
    setBusy(null);
    if (!r.ok) {
      setErrors((e) => ({ ...e, [row]: r.said }));
      return say(r.said);
    }
    if (r.state === "preview") {
      setAsking({ row, commands, lines: r.lines, fingerprint: r.fingerprint, key: k });
      return say(`${HW.ALSO}: ${plainAll(r.lines)}`);
    }
    setAsking(null);
    const el = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`);
    // the preview's block goes as the result lands: with a pointer the result holds the row's own height without it
    const also = hoverable() ? el?.querySelector(".also") : null;
    const cut = also ? also.getBoundingClientRect().height + 12 : 0;
    setHeld((h) => ({ ...h, [row]: { lines: r.lines, height: (el?.getBoundingClientRect().height ?? 0) - cut } }));
    say(plainAll(r.lines));
  };
  useLayoutEffect(() => {
    if (asking) document.querySelector<HTMLElement>(`[data-row="${CSS.escape(asking.row)}"] [data-go]`)?.focus({ preventScroll: true });
  }, [asking]);
  const cancelAsk = () => {
    if (!asking) return;
    const { row } = asking;
    setAsking(null);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"] [data-answer]`)?.focus({ preventScroll: true }));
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

  /** A row: its result while held, else its own content with the asking block and any refusal under it. */
  const row = (k: string, content: ReactNode, answer: ReactNode) =>
    dismissed.has(k) ? null : held[k] ? (
      <Result key={k} k={k} held={held[k]} />
    ) : (
      <div className="row" data-row={k} key={k}>
        {content}
        <div className="ra">{answer}</div>
        {asking?.row === k && <Also lines={asking.lines} busy={busy === k} onGo={() => run(k, asking.commands, asking)} onCancel={cancelAsk} />}
        {errors[k] && <Err text={errors[k]} />}
      </div>
    );
  /** A row's quiet button that asks: pressed while its block is open. */
  const ask = (k: string, label: string, commands: readonly Command[], aria?: string) => (
    <button type="button" className="tbtn" data-answer aria-label={aria} aria-pressed={asking?.row === k || undefined} aria-disabled={busy === k || undefined} onClick={() => !busy && !asking && run(k, commands)}>
      {label}
    </button>
  );
  const open = (s: Opening) => (e: React.MouseEvent<HTMLElement>) => setSheet({ ...s, opener: e.currentTarget } as Sheet);
  const closed = (lines?: readonly Line[]) => {
    setSheet(null);
    if (lines) {
      showToast(lines);
      router.refresh();
    }
  };

  const you = view.you;
  const active = view.funds.filter((f) => !f.archived);
  const notInUse = view.funds.filter((f) => f.archived);
  const head = (id: string, title: string, action: ReactNode) => (
    <div className="hdr">
      <h2 className="hd" id={`${id}-h`}>
        {title}
      </h2>
      {action}
    </div>
  );
  const addButton = (s: Opening) => (
    <button type="button" className="tbtn" onClick={open(s)}>
      {W.ADD}
    </button>
  );
  const value = (v: string) =>
    v ? (
      <span className="v">{v}</span>
    ) : (
      <span className="v nv">
        <G n="low" c="c-low g14" />
        {W.NOT_ADDED}
      </span>
    );

  return (
    <div className="home set">
      <Defs />
      <div className="page">
        <header className="bar">
          <a className="brand" href="/" aria-label={BACK_HOME}>
            <Mark />
            <span className="ttl18">{HW.DUES}</span>
          </a>
          <span className="sp" />
          <Account name={view.name} />
        </header>
        <h1 className="hd ttl">{W.SETTINGS}</h1>

        <section className="region" id="you" aria-labelledby="you-h">
          {head(
            "you",
            W.YOU,
            <button type="button" className="tbtn" aria-label={W.YOU_EDIT} onClick={open({ kind: "you" })}>
              {W.EDIT}
            </button>,
          )}
          <p className="fine lede">{W.YOU_FINE}</p>
          <div className="plate dl">
            <div className="dr">
              <span>{W.PROFILE.fullName}</span>
              {value(you.fullName)}
            </div>
            <div className="dr">
              <span>{W.PROFILE.employeeCode}</span>
              {value(you.employeeCode)}
            </div>
            <div className="dr">
              <span>{W.PROFILE.designation}</span>
              {value(you.designation)}
            </div>
            <div className="dr">
              <span>{W.PROFILE.timeZone}</span>
              <span className="v">
                {you.timeZone} <span className="fine">{W.thereNow(you.time)}</span>
              </span>
            </div>
          </div>
        </section>

        <section className="region" id="paid-with" aria-labelledby="paid-with-h">
          {head("paid-with", W.PAID_WITH, addButton({ kind: "method" }))}
          {view.methods.rows.length ? (
            <div className="plate" onPointerLeave={leave}>
              {view.methods.rows.map((m) =>
                row(
                  `m|${m.id}`,
                  <h3 className="l1">{m.label}</h3>,
                  <>
                    <button type="button" className="tbtn" aria-label={W.named(W.RENAME, m.label)} onClick={open({ kind: "method", id: m.id, label: m.label })}>
                      {W.RENAME}
                    </button>
                    {ask(`m|${m.id}`, W.STOP_USING, [{ type: "ArchivePaymentMethod", paymentMethodId: m.id }], W.named(W.STOP_USING, m.label))}
                  </>,
                ),
              )}
            </div>
          ) : (
            <p className="empty">{W.METHODS_EMPTY}</p>
          )}
        </section>

        {pushKey && <Reminders pushKey={pushKey} nudgeAt={you.nudgeAt} say={say} />}

        <div className="c2">
          <section className="region" id="claim-from" aria-labelledby="claim-from-h">
            {head("claim-from", W.CLAIM_FROM, addButton({ kind: "fund" }))}
            <div className="plate" onPointerLeave={leave}>
              {active.map((f) =>
                row(
                  `f|${f.id}`,
                  <div className="nb">
                    <h3 className="l1">{f.name}</h3>
                    <p className="l2">{f.line}</p>
                  </div>,
                  <button type="button" className="tbtn" aria-label={W.editFund(f.name)} onClick={open({ kind: "fund", fund: f })}>
                    {W.EDIT}
                  </button>,
                ),
              )}
              {notInUse.length > 0 && <p className="lbl sub">{W.NOT_IN_USE}</p>}
              {notInUse.map((f) =>
                row(
                  `f|${f.id}`,
                  <div className="nb">
                    <h3 className="l1">{f.name}</h3>
                    <p className="l2">{W.PAST_KEEP_IT}</p>
                  </div>,
                  f.mayEdit && ask(`f|${f.id}`, W.USE_AGAIN, [{ type: "UnarchiveFund", fundId: f.id }], W.named(W.USE_AGAIN, f.name)),
                ),
              )}
            </div>
          </section>

          <section className="region" id="trips" aria-labelledby="trips-h">
            {head("trips", W.TRIPS, addButton({ kind: "trip" }))}
            {view.trips.rows.length ? (
              <div className="plate" onPointerLeave={leave}>
                {view.trips.rows.map((t) =>
                  row(
                    `t|${t.id}`,
                    <div className="nb">
                      <h3 className="l1">{t.name}</h3>
                      <p className="l2">{t.line}</p>
                    </div>,
                    ask(`t|${t.id}`, W.END, [{ type: "EndPurpose", purposeId: t.id }], W.named(W.END, t.name)),
                  ),
                )}
              </div>
            ) : (
              <p className="empty">{W.TRIPS_EMPTY}</p>
            )}
          </section>
        </div>

        <Foot home />
      </div>

      {sheet?.kind === "you" && <YouSheet view={view} opener={sheet.opener} onClose={closed} />}
      {sheet?.kind === "method" && <MethodSheet id={sheet.id} label={sheet.label} opener={sheet.opener} onClose={closed} />}
      {sheet?.kind === "fund" && <FundSheet fund={sheet.fund} order={view.funds.map((f) => f.id)} opener={sheet.opener} onClose={closed} />}
      {sheet?.kind === "trip" && <TripSheet funds={view.trips.funds} opener={sheet.opener} onClose={closed} />}

      {toast && (
        <Toast t={toast.t} onExpire={() => setToast((t) => (t?.t === toast.t ? null : t))}>
          {toast.lines.map((l, i) => (
            <p key={i}>{i === 0 && toast.lines.length > 1 ? <b><Say l={l} /></b> : <Say l={l} />}</p>
          ))}
        </Toast>
      )}
      <div ref={live} className="sr" role="status" aria-live="polite" />
    </div>
  );
}

/** A held result: the ok glyph and the past-tense lines, at the height of the row it replaced. */
function Result({ k, held }: { k: string; held: Held }) {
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
      </div>
    </div>
  );
}

// ---------- sheets ----------

/**
 * A sheet's save: one idempotency key for the open sheet, kept across retries; a preview with lines waits in the foot for
 * Go ahead; a refused field is said under that field.
 */
function useSave(onClose: (lines?: readonly Line[]) => void) {
  const k = useRef(key());
  const [pending, setPending] = useState<{ commands: unknown; lines: readonly Line[]; fingerprint: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [field, setField] = useState<{ name: string; said: string } | null>(null);
  const save = async (commands: unknown, fingerprint?: string) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    setField(null);
    try {
      const r = await send(commands, fingerprint, k.current);
      setBusy(false);
      if (!r.ok) return r.field ? setField({ name: r.field, said: r.said }) : setFailed(r.said);
      if (r.state === "preview") return setPending({ commands, lines: r.lines, fingerprint: r.fingerprint });
      onClose(r.lines);
    } catch {
      setBusy(false);
      setFailed(failWords());
    }
  };
  return { save, busy, failed, pending, field, clear: () => setPending(null), refuse: setFailed, err: (...names: string[]) => (field && names.includes(field.name) ? field.said : null) };
}
type Save = ReturnType<typeof useSave>;

function Shell({ title, sub, onClose, opener, s, go, onSubmit, wide, body, children }: { title: string; sub?: ReactNode; onClose(): void; opener: HTMLElement; s: Save; go: string; onSubmit(): void; wide?: boolean; body?: React.Ref<HTMLFormElement>; children: ReactNode }) {
  const sheet = useSheet(opener, onClose);
  return (
    <dialog className={`sheet${wide ? " wide" : ""}`} ref={sheet.ref} aria-labelledby="st-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        ref={body}
        className="sh-body"
        id="st-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // Save again with the preview showing is its Go ahead (Home's sheet)
          if (s.pending) s.save(s.pending.commands, s.pending.fingerprint);
          else onSubmit();
        }}
      >
        {sub}
        <h2 className="ttl18" id="st-t">
          {title}
        </h2>
        {children}
      </form>
      <div className="sh-foot">
        <div className="sh-also" aria-live="polite">
          {s.pending && s.pending.lines.length > 0 && <Also lines={s.pending.lines} busy={s.busy} onGo={() => s.save(s.pending!.commands, s.pending!.fingerprint)} onCancel={s.clear} />}
          {s.failed && <Err text={s.failed} />}
        </div>
        <div className="pin">
          <button type="button" className="btn gh" style={{ flex: 1 }} onClick={onClose}>
            {HW.CANCEL}
          </button>
          <button type="submit" form="st-form" className="btn acc" style={{ flex: 2 }} aria-disabled={s.busy || undefined}>
            {go}
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** A laptop (1180 and wider): the fund sheet's preview sits beside its fields. */
function useWide() {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const mq = matchMedia("(min-width: 1180px)");
    const read = () => setWide(mq.matches);
    read();
    mq.addEventListener("change", read);
    return () => mq.removeEventListener("change", read);
  }, []);
  return wide;
}

/** A text field with its label and its own error line under it. */
function Field(p: { id: string; label: string; value: string; onChange(v: string): void; err?: string | null; placeholder?: string; list?: string; first?: boolean; area?: boolean; fine?: string; note?: ReactNode }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (p.first) ref.current?.focus({ preventScroll: true });
  }, [p.first]);
  const props = { ref, id: p.id, autoComplete: "off", value: p.value, placeholder: p.placeholder, "aria-invalid": !!p.err || undefined, "aria-describedby": `${p.id}-m`, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => p.onChange(e.target.value) };
  return (
    <>
      <label className="lbl" htmlFor={p.id}>
        {p.label}
      </label>
      <div className={`fld${p.area ? " ta" : ""}${p.err ? " bad" : ""}`}>{p.area ? <textarea rows={4} {...props} /> : <input list={p.list} {...props} />}</div>
      <div id={`${p.id}-m`}>
        {p.err && <Err text={p.err} />}
        {p.note}
        {p.fine && <p className="fine fl">{p.fine}</p>}
      </div>
    </>
  );
}

function YouSheet({ view, opener, onClose }: { view: SettingsView; opener: HTMLElement; onClose(lines?: readonly Line[]): void }) {
  const was = view.you;
  const [f, setF] = useState({ fullName: was.fullName, employeeCode: was.employeeCode, designation: was.designation, timeZone: was.timeZone });
  const [zones, setZones] = useState<readonly string[]>([]);
  const [device, setDevice] = useState<string | null>(null);
  useEffect(() => {
    setZones(Intl.supportedValuesOf?.("timeZone") ?? []);
    // one zone under two names (Asia/Calcutta, Asia/Kolkata) is the same zone: offered only when it truly differs
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const saved = (() => {
      try {
        return new Intl.DateTimeFormat("en", { timeZone: was.timeZone }).resolvedOptions().timeZone;
      } catch {
        return was.timeZone;
      }
    })();
    setDevice(here === saved ? null : here);
  }, [was.timeZone]);
  const s = useSave(onClose);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const submit = () => {
    const changed = Object.fromEntries(Object.entries(f).filter(([k, v]) => v.trim() !== was[k as keyof typeof f]));
    if (!Object.keys(changed).length) return onClose();
    s.save({ type: "UpdateProfile", ...changed });
  };
  return (
    <Shell title={W.YOUR_DETAILS} opener={opener} onClose={() => onClose()} s={s} go={W.SAVE} onSubmit={submit}>
      <Field id="fn" label={W.PROFILE.fullName} value={f.fullName} onChange={set("fullName")} err={s.err("fullName")} first />
      <Field id="ec" label={W.PROFILE.employeeCode} value={f.employeeCode} onChange={set("employeeCode")} err={s.err("employeeCode")} />
      <Field id="dg" label={W.PROFILE.designation} value={f.designation} onChange={set("designation")} err={s.err("designation")} />
      <Field id="tz" label={W.PROFILE.timeZone} value={f.timeZone} onChange={set("timeZone")} err={s.err("timeZone")} list="tz-l" fine={W.ZONE_FINE} />
      <datalist id="tz-l">
        {zones.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      {device && (
        <button type="button" className="tbtn dev" onClick={() => setF({ ...f, timeZone: device })}>
          {W.useDevice(device)}
        </button>
      )}
    </Shell>
  );
}

function MethodSheet({ id, label, opener, onClose }: { id?: string; label?: string; opener: HTMLElement; onClose(lines?: readonly Line[]): void }) {
  const [name, setName] = useState(label ?? "");
  const s = useSave(onClose);
  const submit = () => {
    if (id && name.trim() === label) return onClose();
    s.save([id ? { type: "EditPaymentMethod", paymentMethodId: id, label: name } : { type: "CreatePaymentMethod", label: name }]);
  };
  return (
    <Shell title={id ? W.RENAME : W.ADD_METHOD} opener={opener} onClose={() => onClose()} s={s} go={id ? W.SAVE : W.ADD} onSubmit={submit}>
      <Field id="mn" label={W.NAME} value={name} onChange={setName} err={s.err("label")} placeholder={W.METHOD_PLACEHOLDER} first />
    </Shell>
  );
}

function TripSheet({ funds, opener, onClose }: { funds: SettingsView["trips"]["funds"]; opener: HTMLElement; onClose(lines?: readonly Line[]): void }) {
  const [name, setName] = useState("");
  const [fundId, setFundId] = useState(funds[0]?.id);
  const s = useSave(onClose);
  return (
    <Shell title={W.ADD_TRIP} opener={opener} onClose={() => onClose()} s={s} go={W.ADD} onSubmit={() => s.save([{ type: "CreatePurpose", name, fundId }])}>
      <Field id="tn" label={W.NAME} value={name} onChange={setName} err={s.err("name")} placeholder={W.TRIP_PLACEHOLDER} first />
      <Chips id="tf" name="fund" label={W.CLAIM_FROM} options={funds} value={fundId} onPick={setFundId} />
    </Shell>
  );
}

const list = (t: string) =>
  t
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
/** The mail as typed: none when every part is blank. */
const mailOf = (m: { to: string; cc: string; subject: string; body: string }) => (m.to.trim() || m.cc.trim() || m.subject.trim() || m.body.trim() ? { to: list(m.to), cc: list(m.cc), subject: m.subject.trim(), body: m.body } : null);

/**
 * A fund's sheet: an editor's name, notes and claim mail; anyone else's own copy of a team fund's mail; everyone's own
 * advance; then More, each its own previewed change. Adding one takes its name and notes only.
 */
function FundSheet({ fund, order, opener, onClose }: { fund?: FundRow; order: readonly string[]; opener: HTMLElement; onClose(lines?: readonly Line[]): void }) {
  const m = fund?.mail;
  const start = { name: fund?.name ?? "", notes: fund?.notes ?? "", to: m?.to.join(", ") ?? "", cc: m?.cc.join(", ") ?? "", subject: m?.subject ?? "", body: m?.body ?? "", hint: fund?.hint ?? "", advance: amountText(fund?.advance ?? null) };
  const [f, setF] = useState(start);
  const [badAdvance, setBadAdvance] = useState(false);
  const s = useSave(onClose);
  const set = (k: keyof typeof f) => (v: string) => {
    setF({ ...f, [k]: v });
    s.clear(); // a changed step is previewed again
    s.refuse(null);
    if (k === "advance") setBadAdvance(false);
  };
  const editor = !fund || fund.mayEdit;
  const steps = (): Command[] | null => {
    if (!fund) return [{ type: "CreateFund", name: f.name, notes: f.notes.trim() || null }];
    const out: Command[] = [];
    const mail = mailOf(f);
    const hint = f.hint.trim() || null;
    const mailChanged = !same(mail, fund.mail);
    const hintChanged = hint !== (fund.hint || null);
    if (editor) {
      const c = {
        ...(f.name.trim() !== fund.name && { name: f.name }),
        ...(f.notes.trim() !== fund.notes && { notes: f.notes.trim() || null }),
        ...(mailChanged && { mail }),
        ...(hintChanged && { whatForHint: hint }),
      };
      if (Object.keys(c).length) out.push({ type: "EditFund", fundId: fund.id, ...c });
    } else if (mailChanged || hintChanged) out.push({ type: "SetPersonalVersion", fundId: fund.id, ...(mailChanged && { mail }), ...(hintChanged && { whatForHint: hint }) });
    const typed = f.advance.trim() ? parseAmount(f.advance) : null;
    if (f.advance.trim() && (!typed || typed.paise < 0)) {
      setBadAdvance(true);
      return null;
    }
    const total: Money | null = typed;
    if ((total?.paise ?? null) !== (fund.advance?.paise ?? null)) out.push({ type: "SetAdvance", fundId: fund.id, total });
    return out;
  };
  const submit = () => {
    const c = steps();
    if (!c) return;
    if (!c.length) return onClose();
    s.save(c);
  };
  // More saves on its own: while typed changes are unsaved it waits and says so, so neither is lost (brief r2 item 3)
  const dirty = (Object.keys(start) as (keyof typeof start)[]).some((k) => f[k] !== start[k]);
  const more = (commands: Command[], children: ReactNode, className = "tbtn") => (
    <button type="button" className={className} aria-disabled={dirty || undefined} onClick={() => (dirty ? s.refuse(W.SAVE_FIRST) : !s.busy && s.save(commands))}>
      {children}
    </button>
  );
  const fid = fund?.id ?? "";
  // the preview (SPEC fund preview): only where the sheet shows its mail; beside the fields on a laptop, a pane on a phone
  const previewed = !!fund && (editor || fund.team);
  const wide = useWide();
  const [pane, setPane] = useState("edit");
  const body = useRef<HTMLFormElement>(null);
  const anchor = useRef<HTMLElement>(null);
  const restore = useRef<number | null>(null);
  // steady: switching panes never moves the chips; stuck at the top, the new pane starts right under them
  const choose = (next: string) => {
    const b = body.current!;
    const at = anchor.current!.getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop;
    if (b.scrollTop > at) restore.current = at;
    setPane(next);
  };
  // a refused field is said under it, so a phone's Preview goes back to Edit to show it (the chips stay put),
  // and a closed Claim mail opens when the refusal is one of its fields
  const mailBox = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!s.field) return;
    setPane("edit");
    if (mailBox.current && ["mail", "whatForHint"].includes(s.field.name)) mailBox.current.open = true;
  }, [s.field]);
  useLayoutEffect(() => {
    if (restore.current !== null && body.current) body.current.scrollTop = restore.current;
    restore.current = null;
  }, [pane]);
  const typed = mailOf(f);
  const unknown = previewed ? unknownIn(typed, sampleMail(fund.namePattern)) : [];
  const marks = (text: string) => <NotVariables names={unknown.filter((u) => text.includes(`{${u}}`))} />;
  const mail = (
    <>
      <Field id="mt" label={W.MAIL.to} value={f.to} onChange={set("to")} err={s.err("mail")} fine={W.MAIL_FINE} />
      <Field id="mc" label={W.MAIL.cc} value={f.cc} onChange={set("cc")} />
      <Field id="ms" label={W.MAIL.subject} value={f.subject} onChange={set("subject")} note={marks(f.subject)} />
      <Field id="mb" label={W.MAIL.body} value={f.body} onChange={set("body")} area note={marks(f.body)} />
      <Field id="mh" label={W.MAIL.hint} value={f.hint} onChange={set("hint")} err={s.err("whatForHint")} />
    </>
  );
  return (
    <Shell
      title={fund?.name ?? W.ADD_FUND}
      opener={opener}
      onClose={() => onClose()}
      s={s}
      go={fund ? W.SAVE : W.ADD}
      onSubmit={submit}
      wide={previewed}
      body={body}
      sub={
        fund?.teamUpdated && (
          <div className="tu">
            <div className="mk low">
              <G n="low" />
              <span>{W.TEAM_CHANGED}</span>
            </div>
            <div className="more">
              {more([{ type: "ResetToTeamVersion", fundId: fid }], W.USE_TEAMS)}
              {more([{ type: "SetPersonalVersion", fundId: fid }], W.KEEP_MINE)}
            </div>
          </div>
        )
      }
    >
      <i ref={anchor} className="pva" />
      {previewed && !wide && (
        <div className="pvc">
          <Chips id="pvc-l" name="pane" label={W.PREVIEW.show} options={[{ id: "edit", chip: W.PREVIEW.edit }, { id: "preview", chip: W.PREVIEW.title }]} value={pane} onPick={choose} />
        </div>
      )}
      <div className="pe" hidden={previewed && !wide && pane !== "edit"}>
      {editor && (
        <>
          <Field id="fn" label={W.NAME} value={f.name} onChange={set("name")} err={s.err("name")} first={!fund} />
          <Field id="fo" label={W.NOTES} value={f.notes} onChange={set("notes")} err={s.err("notes")} fine={W.NOTES_FINE} />
        </>
      )}
      {fund && (editor || fund.team) && (
        <details className="mail" ref={mailBox}>
          <summary>{editor ? W.CLAIM_MAIL : W.MY_MAIL}</summary>
          {!editor && <p className="fine">{W.MY_MAIL_FINE}</p>}
          {mail}
          {editor && fund.ownMail && <p className="fine">{W.OWN_COPY_USED}</p>}
          {fund.mine && more([{ type: "ResetToTeamVersion", fundId: fid }], W.USE_TEAMS_AGAIN)}
        </details>
      )}
      {fund && (
        <>
          <label className="lbl" htmlFor="adv">
            {W.YOUR_ADVANCE}
          </label>
          <div className={`fld amt${badAdvance || s.err("total") ? " bad" : ""}`}>
            <span className="r" aria-hidden="true">
              ₹
            </span>
            <input id="adv" inputMode="decimal" autoComplete="off" spellCheck={false} placeholder={HW.AMOUNT_PLACEHOLDER} aria-describedby="adv-m" aria-invalid={badAdvance || undefined} value={f.advance} onChange={(e) => set("advance")(e.target.value)} />
          </div>
          <div id="adv-m">
            {(badAdvance || s.err("total")) && <Err text={W.BAD_ADVANCE} />}
            <p className="fine fl">{W.ADVANCE_FINE}</p>
          </div>
          <p className="lbl">{W.MORE}</p>
          <div className="more">
            {!fund.first && more([{ type: "OrderFunds", fundIds: [fid, ...order.filter((x) => x !== fid)] }], W.MAKE_FIRST)}
            {more(
              [{ type: "HideFund", fundId: fid, hidden: !fund.hidden }],
              <>
                <span>{fund.hidden ? W.SHOW : W.HIDE}</span>
                <span aria-hidden="true">{fund.hidden ? W.HIDE : W.SHOW}</span>
              </>,
              "tbtn swap",
            )}
            {fund.mayEdit && !fund.team && more([{ type: "ShareFund", fundId: fid }], W.SHARE)}
            {fund.mayEdit && more([{ type: "ArchiveFund", fundId: fid }], W.STOP_USING)}
          </div>
        </>
      )}
      </div>
      {previewed && <FundPreview fund={fund} mail={typed} editor={editor} active={wide || pane === "preview"} hidden={!wide && pane !== "preview"} />}
    </Shell>
  );
}
