"use client";

// The Everyone page (everyone spec 25 Dec): the head, the documents that belong to nobody yet, and People, A to Z, each
// opening in place to Home's rows for them, with none of their buttons. Which people are open stays in the address
// (?open=), replaced, never pushed. No motion, no totals: a calm record. The admin's two jobs (slice 3): "Choose who claims"
// on a bill several people hold, and "It's a different bill: add it" on the one document whose words ask for it.
import { useRouter } from "next/navigation";
import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState } from "react";
import { sayDifferentBill, sendAgain } from "@/app/admin/documents/actions";
import { Also, Say } from "@/app/_shared/also";
import { plainAll, type Line } from "@/app/_shared/words";
import { Defs, Err, Foot, G, failWords, hoverable, initials } from "@/app/_home/home";
import { formatRupees } from "@/src/money/money";
import { chooseWhoClaims } from "./actions";
import { Bar, Sentences } from "./look";
import type { Doc, EveryoneView, NeedRow, Person } from "./view";
import * as W from "./words";

/**
 * What a row's job tells the page: say (the one live region; the same words twice are said twice), asking (a chooser or a
 * "This also happens" is open), held (a result shows; the page is read again once it is let go).
 */
type Page = { say(text: string): void; asking(key: string, on: boolean): void; held(key: string): void };
const PageCtx = createContext<Page>({ say: () => {}, asking: () => {}, held: () => {} });

export function Everyone({ view, open }: { view: EveryoneView; open: readonly string[] }) {
  const router = useRouter();
  const [shown, setShown] = useState(() => new Set(open));
  const live = useRef<HTMLSpanElement>(null);
  const asking = useRef(new Set<string>());
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  /** Results let go: each row's job starts again (gen), and the page is read again. */
  const [gen, setGen] = useState(0);
  // never inside a state updater: React runs those while rendering, and the refresh updates the Router then
  const release = useCallback(() => {
    if (!held.size) return;
    setHeld(new Set());
    setGen((g) => g + 1);
    router.refresh();
  }, [held, router]);
  const page: Page = {
    say: (text) => {
      const el = live.current;
      if (el) el.textContent = el.textContent === text ? `${text}\u00a0` : text;
    },
    asking: (key, on) => void (on ? asking.current.add(key) : asking.current.delete(key)),
    // a result stays until the pointer leaves its plate; with no hover (touch), until the next tap elsewhere (polish Q3)
    held: (key) => setHeld((h) => new Set([...h, key])),
  };

  // With no hover, a tap anywhere but a result lets results go, after that tap has done its own work (click, not pointerdown).
  useEffect(() => {
    if (!held.size || hoverable()) return;
    const f = (e: MouseEvent) => {
      if (!(e.target instanceof Element && e.target.closest(".nr.res"))) release();
    };
    document.addEventListener("click", f);
    return () => document.removeEventListener("click", f);
  }, [held, release]);

  // Read the page again when the window regains focus, unless a chooser is open or a result is held.
  useEffect(() => {
    const f = () => {
      if (!asking.current.size && !held.size) router.refresh();
    };
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [router, held]);

  /** A person opened or closed: the address says who is open, replaced, so Back and a reload return to the same view. */
  const toggle = (key: string, isOpen: boolean) => {
    if (shown.has(key) === isOpen) return;
    const next = new Set(shown);
    if (isOpen) next.add(key);
    else next.delete(key);
    setShown(next);
    const u = new URL(window.location.href);
    if (next.size) u.searchParams.set("open", [...next].join(","));
    else u.searchParams.delete("open");
    window.history.replaceState(null, "", u);
  };

  return (
    <PageCtx.Provider value={page}>
    <div className="home evr">
      <Defs />
      <div className="page">
        <Bar name={view.name} />

        <section className="hero nofld" aria-labelledby="t">
          <div className="hdr s1">
            <G n="people" c="c-i2" />
            <h1 className="hd" id="t">
              {W.EVERYONE}
            </h1>
          </div>
          <p className="sen" role="status">
            <Sentences s={view.sentence} />
            <span className="sr" ref={live} />
          </p>
          {view.sub.map((t) => (
            <p className="sub" key={t}>
              {t}
            </p>
          ))}
        </section>

        {!view.empty && (
          <>
            <div className="c1">
              <section className="region" id="nobody" aria-labelledby="nobody-h">
                <div className="hdr">
                  <h2 className="hd" id="nobody-h">
                    {W.NOBODY}
                  </h2>
                  {view.nobody.length > 0 && <span className="cnt">{view.nobody.length}</span>}
                </div>
                {view.nobody.length ? (
                  <div className="plate" onPointerLeave={release}>
                    {view.nobody.map((d) => (
                      <details className="nd" key={d.key}>
                        <summary className="nr go">
                          <G n={d.low ? "low" : "file"} c={d.low ? "c-low" : "c-i3"} />
                          <div className="nb">
                            <h3 className="l1">{d.title}</h3>
                            {d.since && <p className="fine">{d.since}</p>}
                          </div>
                          <G n="chev" c="chev" />
                        </summary>
                        {d.text && <p className="full">{d.text}</p>}
                        {d.adding ? (
                          <p className="dif add">{W.ADDING}</p>
                        ) : d.different !== null ? (
                          <AskFirst gen={gen} d={d} label={W.DIFFERENT} go={(c) => sayDifferentBill(d.different!, c)} end={[[W.NOTHING]]} />
                        ) : (
                          d.resend !== null && <AskFirst gen={gen} d={d} label={W.SEND_AGAIN} quiet go={(c) => sendAgain(d.resend!, c)} end={[]} />
                        )}
                      </details>
                    ))}
                  </div>
                ) : (
                  <p className="empty">{W.NO_DOCUMENT}</p>
                )}
              </section>
            </div>

            <div className="c2">
              <section className="region" id="people" aria-labelledby="people-h">
                <div className="hdr">
                  <h2 className="hd" id="people-h">
                    {W.PEOPLE}
                  </h2>
                  {view.people.length > 0 && <span className="cnt">{view.people.length}</span>}
                  <span className="fine srt">{W.A_TO_Z}</span>
                </div>
                {view.people.length > 0 && (
                  <div className="plate" onPointerLeave={release}>
                    {view.people.map((p) => (
                      <details className="pg" key={p.key} data-p={p.key} open={shown.has(p.key)} onToggle={(e) => toggle(p.key, e.currentTarget.open)}>
                        <summary className="pr">
                          <span className="pav" aria-hidden="true">
                            {initials(p.name)}
                          </span>
                          <div>
                            <h3 className="l1">{p.name}</h3>
                            {p.email && <p className="fine">{p.email}</p>}
                            <p className="l2">
                              {p.line.split(", ").map((c, i, a) => (
                                <Fragment key={i}>
                                  <span className="c">{c}{i < a.length - 1 ? "," : ""}</span>
                                  {i < a.length - 1 ? " " : ""}
                                </Fragment>
                              ))}
                            </p>
                          </div>
                          <G n="chev" c="chev" />
                        </summary>
                        <Rows p={p} gen={gen} />
                      </details>
                    ))}
                  </div>
                )}
                {view.rest.length > 0 && <p className="rest">{W.nothingOpen(view.rest)}</p>}
              </section>
            </div>
          </>
        )}

        <Foot home />
      </div>
    </div>
    </PageCtx.Provider>
  );
}

/** A group's heading; n: its count, none on a quiet group. */
const Label = ({ text, n }: { text: string; n?: number }) => (
  <h4 className="gl2">
    <span>{text}</span>
    {n !== undefined && <span className="cnt">{n}</span>}
  </h4>
);

/** An open person: Home's sections for them, each only when it has rows, on one seat axis and one text edge. */
function Rows({ p, gen }: { p: Person; gen: number }) {
  return (
    <div className="gb">
      {p.needs.length > 0 && (
        <>
          <Label text={W.needsName(p.name)} n={p.needs.length} />
          <p className="fine gnote">{W.answersOwn(p.name)}</p>
          {p.needs.map((n) => (
            <Need n={n} key={n.key} gen={gen} rowKey={`${p.key}|${n.key}`} />
          ))}
        </>
      )}
      {p.chosen.length > 0 && (
        <>
          <Label text={W.CHOSEN} />
          {p.chosen.map((n) => (
            <Need n={n} key={n.key} gen={gen} rowKey={`${p.key}|${n.key}`} tone="c-i2" />
          ))}
        </>
      )}
      {p.waiting.length > 0 && (
        <>
          <Label text={W.WAITING} n={p.waiting.length} />
          {p.waiting.map((r) => (
            <div className="wr" key={r.key}>
              <div className="seatd">
                <span className={`num${r.days > 14 ? " o" : ""}`}>{r.days}</span>
                <span className="dy">{r.days === 1 ? W.DAY : W.DAYS}</span>
              </div>
              <p className="l1">
                <a href={r.href}>
                  <span className="sr">{W.PAYMENT_SPOKEN(r.ref)}</span>
                  {r.payee}
                </a>
              </p>
              <div className="am">{r.amount && <span className="a">{formatRupees(r.amount)}</span>}</div>
              <div className="w2">
                <span>{r.whatFor}</span>
              </div>
              <div className="w3">
                <span>{r.fund}</span>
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
        </>
      )}
      {p.ready.length > 0 && (
        <>
          <Label text={W.READY} n={p.ready.length} />
          {p.ready.map((r) => (
            <div className="rr" key={r.key}>
              <div>
                <p className="l1">{r.fund}</p>
                <p className="l2">{r.line}</p>
              </div>
              <div className="rt-r">{r.amount && <span className="a">{formatRupees(r.amount)}</span>}</div>
            </div>
          ))}
        </>
      )}
      {p.sent.length > 0 && (
        <>
          <Label text={W.SENT} n={p.sent.length} />
          {p.sent.map((r) => (
            <div className="fr2" key={r.key}>
              <div className="seatd">
                <span className="num">{r.days}</span>
                <span className="dy">{r.days === 1 ? W.DAY : W.DAYS}</span>
              </div>
              <div>
                <p className="l1">
                  <a href={r.href}>
                    <span className="sr">{W.CLAIM_SPOKEN}</span>
                    {r.label}
                  </a>
                </p>
                <p className="l2">{r.line}</p>
              </div>
              <div className="rt-r">
                {r.amount && <span className="a">{formatRupees(r.amount)}</span>}
                <span className="fine">{W.sentOn(r.on)}</span>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** A held result goes when the page lets results go (gen moves); a chooser open elsewhere stays as it is. */
function useLetGo(gen: number, setDone: (d: null) => void) {
  const first = useRef(gen);
  useEffect(() => {
    if (gen !== first.current) setDone(null);
  }, [gen, setDone]);
}

/** Focus lands on a result once, when it appears (a stable ref callback, so a re-render never pulls focus back). */
const focusOnce = (el: HTMLElement | null) => el?.focus({ preventScroll: true });
/** A result in its row's place: the ok glyph and the lines, past tense, focusable so focus lands on what happened. */
const Result = ({ lines, rowKey }: { lines: readonly Line[]; rowKey: string }) => (
  <div className="nr res" data-row={rowKey} tabIndex={-1} ref={focusOnce}>
    <G n="ok" c="c-ok" />
    <div className="nb">
      {lines.map((l, i) => (
        <p className="l2" key={i}>
          <Say l={l} />
        </p>
      ))}
    </div>
  </div>
);

/** A needs-row; on a bill several people hold, "Choose who claims" ("Choose again" once chosen) on its action line and the
 * chooser under it. */
function Need({ n, rowKey, gen, tone = "c-low" }: { n: NeedRow; rowKey: string; gen: number; tone?: string }) {
  const page = useContext(PageCtx);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ lines: readonly Line[]; fingerprint: string } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<readonly Line[] | null>(null);
  useLetGo(gen, setDone);
  const c = n.choose;
  /** The latest ask: an answer to an earlier one (a name chosen before the one checked now) is dropped. */
  const latest = useRef(0);
  const box = useRef<HTMLDivElement>(null);

  const close = () => {
    setOpen(false);
    setPick(null);
    setPreview(null);
    setRefused(null);
    page.asking(rowKey, false);
    button.current?.focus();
  };
  const toggle = () => {
    if (open) return close();
    setOpen(true);
    page.asking(rowKey, true);
  };
  // the first chip that can be chosen takes focus when the chooser opens (spec Keyboard)
  const first = useCallback((el: HTMLInputElement | null) => el?.focus(), []);
  /** A refusal: nothing stands, so no name stays ticked and the same one can be tried again; focus stays on that name. */
  const refuse = (billId: string, t: string) => {
    setPick(null);
    setPreview(null);
    setRefused(t);
    page.say(t);
    if (!box.current?.contains(document.activeElement) || document.activeElement?.closest(".also:not(.ch)"))
      box.current?.querySelector<HTMLInputElement>(`input[value="${CSS.escape(billId)}"]`)?.focus();
  };
  const ask = async (billId: string, fingerprint?: string) => {
    if (busy) return;
    const me = ++latest.current;
    if (fingerprint) setBusy(true);
    try {
      const r = await chooseWhoClaims(billId, fingerprint);
      if (me !== latest.current) return;
      if (!r.ok) refuse(billId, plainAll([r.line]));
      else if (r.state === "preview") {
        setRefused(null);
        setPreview({ lines: r.lines, fingerprint: r.fingerprint });
      } else {
        page.asking(rowKey, false);
        setDone(r.lines);
        page.say(plainAll(r.lines));
        page.held(rowKey);
      }
    } catch {
      if (me === latest.current) refuse(billId, failWords());
    } finally {
      if (fingerprint) setBusy(false);
    }
  };

  if (done) return <Result lines={done} rowKey={rowKey} />;
  return (
    <div className={n.href ? "nr go" : "nr"} data-row={rowKey}>
      <G n={n.glyph} c={tone} />
      <div className="nb">
        <p className="l1">{n.href ? <a href={n.href}>{n.title}</a> : n.title}</p>
        {n.text.length > 0 && (
          <p className="l2">
            <Say l={n.text} />
          </p>
        )}
        {c && (
          <>
            <div className="acts">
              <button type="button" className="btn out" data-choose ref={button} aria-expanded={open} aria-controls={`ch-${rowKey}`} onClick={toggle}>
                {c.chosen ? W.CHOOSE.again : W.CHOOSE.button}
              </button>
            </div>
            {open && (
              <div className="also ch" id={`ch-${rowKey}`} ref={box} onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), close())}>
                <fieldset>
                  <legend className="lbl">{W.CHOOSE.question}</legend>
                  <div className="chips">
                    {c.holders.map((h) => (
                      <label className="chip" key={h.billId}>
                        <input
                          type="radio"
                          name={`ch-${rowKey}`}
                          value={h.billId}
                          ref={h.billId === c.holders.find((x) => x.billId !== c.chosen)?.billId ? first : undefined}
                          // who claims now is marked, never the change (owner ES15)
                          disabled={c.chosen === h.billId}
                          checked={pick ? pick === h.billId : c.chosen === h.billId}
                          onChange={() => {
                            if (busy) return;
                            setPick(h.billId);
                            setPreview(null);
                            setRefused(null);
                            void ask(h.billId);
                          }}
                        />
                        <span className="seat" aria-hidden="true">
                          <G n="tick" />
                        </span>
                        {c.chosen === h.billId ? W.CHOOSE.claimsNow(h.name) : h.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {refused && (
                  <>
                    <Err text={refused} />
                    <div className="acts">
                      <button type="button" className="btn gh sm" onClick={close}>
                        {W.CANCEL}
                      </button>
                    </div>
                  </>
                )}
                {preview && pick && !refused && <Also lines={preview.lines} busy={busy} onGo={() => void ask(pick, preview.fingerprint)} onCancel={close} />}
              </div>
            )}
          </>
        )}
      </div>
      {n.href && <G n="chev" />}
    </div>
  );
}

/**
 * An admin's step on a document, asked first: Books' own words, then Go ahead, then what it did. "It's a different bill:
 * add it" on a document refused as a bill its owner already claimed; "Send again" (28 Dec) where its note ends in sending
 * it again (intake-resend's one path). A refusal says why where there are words for it.
 */
function AskFirst({ d, gen, label, quiet, go, end }: { d: Doc; gen: number; label: string; quiet?: true; go(confirm: boolean): Promise<{ ok: true; changes: readonly string[] } | { ok: false; said?: string }>; end: readonly Line[] }) {
  const page = useContext(PageCtx);
  const button = useRef<HTMLButtonElement>(null);
  const [changes, setChanges] = useState<readonly string[] | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<readonly Line[] | null>(null);
  useLetGo(gen, setDone);
  const key = `nobody|${d.key}`;
  const close = () => {
    setChanges(null);
    setRefused(null);
    page.asking(key, false);
    button.current?.focus();
  };
  const ask = async (confirm: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await go(confirm);
      if (!r.ok) {
        const why = r.said ?? failWords();
        setChanges(null);
        setRefused(why);
        page.say(why);
      } else if (!confirm) {
        setRefused(null);
        setChanges(r.changes);
        page.asking(key, true);
      } else {
        const lines: Line[] = [...r.changes.map((t) => [t]), ...end];
        page.asking(key, false);
        setDone(lines);
        page.say(plainAll(lines));
        page.held(key);
      }
    } catch {
      setRefused(failWords());
      page.say(failWords());
    } finally {
      setBusy(false);
    }
  };
  if (done) return <Result lines={done} rowKey={key} />;
  return (
    <div className="dif" onKeyDown={(e) => e.key === "Escape" && changes && (e.preventDefault(), close())}>
      <div className="acts">
        <button type="button" className={quiet ? "tbtn" : "btn out"} data-different={quiet ? undefined : true} ref={button} aria-expanded={changes !== null} onClick={() => (changes ? close() : void ask(false))}>
          {label}
        </button>
      </div>
      {refused && <Err text={refused} />}
      {changes && <Also lines={changes.map((t) => [t])} busy={busy} onGo={() => void ask(true)} onCancel={close} />}
    </div>
  );
}
