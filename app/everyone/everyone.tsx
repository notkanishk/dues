"use client";

// The Everyone page (everyone spec 25 Dec, slices 1 and 2): the head, the documents that belong to nobody yet, and People, A to
// Z, each opening in place to Home's rows for them, with none of their buttons. Which people are open stays in the address
// (?open=), replaced, never pushed. No motion, no totals: a calm record.
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState } from "react";
import { Say } from "@/app/_shared/also";
import { Defs, Foot, G, initials } from "@/app/_home/home";
import { formatRupees } from "@/src/money/money";
import { Bar, Sentences } from "./look";
import type { EveryoneView, Person } from "./view";
import * as W from "./words";

export function Everyone({ view, open }: { view: EveryoneView; open: readonly string[] }) {
  const router = useRouter();
  const [shown, setShown] = useState(() => new Set(open));

  // Read the page again when the window regains focus (nothing here is ever held: no chooser in this slice).
  useEffect(() => {
    const f = () => router.refresh();
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [router]);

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
                  <div className="plate">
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
                        <p className="full">{d.text}</p>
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
                  <div className="plate">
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
                        <Rows p={p} />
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
  );
}

const Label = ({ text, n }: { text: string; n: number }) => (
  <h4 className="gl2">
    <span>{text}</span>
    <span className="cnt">{n}</span>
  </h4>
);

/** An open person: Home's sections for them, each only when it has rows, on one seat axis and one text edge. */
function Rows({ p }: { p: Person }) {
  return (
    <div className="gb">
      {p.needs.length > 0 && (
        <>
          <Label text={W.needsName(p.name)} n={p.needs.length} />
          <p className="fine gnote">{W.answersOwn(p.name)}</p>
          {p.needs.map((n) => (
            <div className={n.href ? "nr go" : "nr"} key={n.key}>
              <G n={n.glyph} c="c-low" />
              <div className="nb">
                <p className="l1">{n.href ? <a href={n.href}>{n.title}</a> : n.title}</p>
                {n.text.length > 0 && (
                  <p className="l2">
                    <Say l={n.text} />
                  </p>
                )}
              </div>
              {n.href && <G n="chev" />}
            </div>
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
