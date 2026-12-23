"use client";

// Finished (finished spec 23 Dec; comp private/ops/proto-finished-23dec, way=two, field=glyph): the person's payments and
// claims that are done, with a search that filters the rows already here as you type. Nothing on it changes anything: no
// button on a row, no form that posts, no motion. The field sits above the sentence, so typing never moves it.
import { useRouter } from "next/navigation";
import { type FormEvent, Fragment, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Defs, Foot, G, initials, Mark } from "../_home/home";
import type { Line } from "../_home/words";
import { amountHit, type ClaimItem, type FinishedView, type Group, lit, litMonth, type PayItem, type Row, shown } from "./view";
import * as W from "./words";

/** A text with the typed words lit where they were found. */
const Hl = ({ t, w }: { t: string; w: readonly string[] }) => <Lit parts={lit(t, w)} />;
const Lit = ({ parts }: { parts: ReturnType<typeof lit> }) => (
  <>
    {parts.map((s, i) => (typeof s === "string" ? <Fragment key={i}>{s}</Fragment> : <mark key={i}>{s.mark}</mark>))}
  </>
);
/** An amount; lit whole when a typed number matched it. */
const Amt = ({ a, w }: { a: string; w: readonly string[] }) => <span className="a">{w.some((x) => amountHit(a, x)) ? <mark>{a}</mark> : a}</span>;
const Say = ({ l, w }: { l: Line; w: readonly string[] }) => (
  <>
    {l.map((s, i) =>
      typeof s === "string" ? (
        <Hl key={i} t={s} w={w} />
      ) : "a" in s ? (
        <Amt key={i} a={s.a} w={w} />
      ) : (
        <span key={i} className="m">
          <Hl t={s.m} w={w} />
        </span>
      ),
    )}
  </>
);
/** Why the row matched, when it was on something the row does not show: "Matches bill B-431." */
const Why = ({ why, w }: { why: readonly Line[]; w: readonly string[] }) =>
  why.length ? (
    <p className="w4">
      {W.MATCHES}
      {why.map((l, i) => (
        <Fragment key={i}>
          {i ? W.AND : null}
          <Say l={l} w={w} />
        </Fragment>
      ))}
      .
    </p>
  ) : null;
/** The day, lit where a typed word hit it ("december" lights "Dec"), so no row is listed for a date it hides. */
const Seat = ({ s, w }: { s: PayItem["seat"]; w: readonly string[] }) => (
  <div className="seatd">
    {s && (
      <>
        <span className="num" aria-hidden="true">
          <Hl t={s.day} w={w} />
        </span>
        <span className="dy" aria-hidden="true">
          <Lit parts={litMonth(s.mon, s.monthName, w)} />
        </span>
        <span className="sr">{s.spoken}</span>
      </>
    )}
  </div>
);

const PayRow = ({ r: { item: p, why }, w }: { r: Row<PayItem>; w: readonly string[] }) => {
  const named = p.title !== p.ref; // no payee: the title is the number, shown once
  return (
  <li className="wr">
    <Seat s={p.seat} w={w} />
    <p className="l1">
      <a href={p.href}>
        <span className="sr">{W.PAYMENT_SPOKEN(named ? p.ref : null)}</span>
        <Hl t={p.title} w={w} />
      </a>
    </p>
    <div className="am">{p.amount && <Amt a={p.amount} w={w} />}</div>
    {(p.whatFor || named) && (
      <div className="w2">
        <span>{p.whatFor && <Hl t={p.whatFor} w={w} />}</span>
        {named && (
          <span className="m">
            <Hl t={p.ref} w={w} />
          </span>
        )}
      </div>
    )}
    <div className="w3">
      <span>
        <Hl t={p.state} w={w} />
      </span>
    </div>
    <Why why={why} w={w} />
  </li>
  );
};
const ClaimRow = ({ r: { item: c, why }, w }: { r: Row<ClaimItem>; w: readonly string[] }) => (
  <li className="fr2">
    <Seat s={c.seat} w={w} />
    <div>
      <p className="l1">
        <a href={c.href}>
          <span className="sr">{W.CLAIM_SPOKEN}</span>
          <Hl t={c.name} w={w} />
        </a>
      </p>
      <p className="l2">
        <Hl t={c.line} w={w} />
      </p>
      <Why why={why} w={w} />
    </div>
    <div className="rt-r">
      <Amt a={c.received} w={w} />
    </div>
    {c.mark && (
      <p className={`mline${c.mark.glyph ? "" : " more"}`}>
        {c.mark.glyph ? <G n={c.mark.glyph} /> : <span />}
        <span>
          <Say l={c.mark.line} w={w} />
        </span>
      </p>
    )}
  </li>
);

function List<T>({ id, title, sort, groups, empty, w, row }: { id: string; title: string; sort: string; groups: readonly Group<T>[]; empty: string; w: readonly string[]; row: (r: Row<T>) => React.ReactNode }) {
  const n = groups.reduce((s, g) => s + g.rows.length, 0);
  return (
    <section className="region" id={id} aria-labelledby={`${id}-h`}>
      <div className="hdr">
        <h2 className="hd" id={`${id}-h`}>
          {title}
        </h2>
        {n > 0 && (
          <>
            <span className="cnt">{n}</span>
            <span className="fine srt">{sort}</span>
          </>
        )}
      </div>
      {n ? (
        groups.map((g) => (
          <div className="grp" key={g.key}>
            {g.label && (
              <h3 className="gl">
                <Hl t={g.label} w={w} />
              </h3>
            )}
            <ul className="plate">{g.rows.map(row)}</ul>
          </div>
        ))
      ) : (
        <p className="empty">{empty}</p>
      )}
    </section>
  );
}

export function Finished({ view, q: initial }: { view: FinishedView; q: string }) {
  const router = useRouter();
  const [q, setQ] = useState(initial);
  const field = useRef<HTMLInputElement>(null);
  const s = useMemo(() => shown(view, q), [view, q]);
  const w = s.words;

  // Read again when the window regains focus (a payment opened again elsewhere simply leaves); the search stays.
  useEffect(() => {
    const f = () => router.refresh();
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [router]);

  /** The search in the address, replaced (never a history entry per letter), so Back and reload keep it. */
  const change = (v: string, focus = false) => {
    setQ(v);
    window.history.replaceState(null, "", v ? `/finished?q=${encodeURIComponent(v)}` : "/finished");
    if (focus) field.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && q && !e.nativeEvent.isComposing) {
      e.preventDefault();
      change("");
    }
  };
  /** Enter does nothing on a laptop; a phone's Search key puts the keyboard away and keeps the results. */
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (matchMedia("(pointer: coarse)").matches) field.current?.blur();
  };

  return (
    <div className="home fin">
      <Defs />
      <div className="page">
        <header className="bar">
          <a className="brand" href="/" aria-label={W.BACK_HOME}>
            <Mark />
            <span className="ttl18">{W.DUES}</span>
          </a>
          <span className="sp" />
          <button type="button" className="av" aria-label={W.ACCOUNT(view.name)} popoverTarget="acct">
            {initials(view.name)}
          </button>
          <div className="acct" id="acct" popover="auto">
            <p>{view.name}</p>
            <form action="/auth/sign-out" method="post">
              <button type="submit" className="btn out sm">
                {W.SIGN_OUT}
              </button>
            </form>
          </div>
        </header>

        <section className={`hero${s.field ? "" : " nofld"}`} aria-labelledby="ft">
          <div className="hdr s1">
            <G n="ok" c="c-ok" />
            <h1 className="hd" id="ft">
              {W.FINISHED}
            </h1>
          </div>
          {s.field && (
            <form className="srch" role="search" action="/finished" method="get" onSubmit={onSubmit}>
              <label className="sr" htmlFor="q">
                {W.FIELD}
              </label>
              <div className="fld">
                <G n="search" />
                <input
                  ref={field}
                  id="q"
                  name="q"
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={W.PLACEHOLDER}
                  value={q}
                  onChange={(e) => change(e.target.value)}
                  onKeyDown={onKey}
                />
                <button type="button" className={`x${q ? "" : " off"}`} aria-label={W.CLEAR} tabIndex={q ? 0 : -1} onClick={() => change("", true)}>
                  <G n="x" />
                </button>
              </div>
            </form>
          )}
          <p className="sen" role="status" aria-live="polite">
            {s.sentence}
          </p>
          {s.sub.map((t) => (
            <p className="sub" key={t}>
              {t}
            </p>
          ))}
          {s.clear && (
            <div className="pacts">
              <button type="button" className="tbtn" onClick={() => change("", true)}>
                {W.CLEAR}
              </button>
            </div>
          )}
        </section>

        {s.claims && (
          <List id="claims" title={W.CLAIMS} sort={W.CLAIMS_SORT} groups={s.claims} empty={w.length ? W.CLAIMS_NONE : W.CLAIMS_EMPTY} w={w} row={(r) => <ClaimRow key={r.item.key} r={r} w={w} />} />
        )}
        {s.payments && (
          <List id="pays" title={W.PAYMENTS} sort={W.PAYMENTS_SORT} groups={s.payments} empty={w.length ? W.PAYMENTS_NONE : W.PAYMENTS_EMPTY} w={w} row={(r) => <PayRow key={r.item.key} r={r} w={w} />} />
        )}

        <Foot home />
      </div>
    </div>
  );
}
