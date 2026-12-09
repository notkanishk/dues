"use client";

import { useEffect, useState } from "react";
import type { LoginState } from "@/src/claimants/claimants";
import { LapArt, Mark, PhoneArt, Wordmark } from "./art";
import { LEAVING, wordsFor } from "./words";
import "./login.css";

/** The live region fills just after first paint, so a page that loads into a state still announces it. */
const SAY_AFTER_MS = 120;
/** Phase 2 at 0.5x: the loop closes (800), then the page folds to Home (400). */
const LOOP_MS = 800;
const FOLD_MS = 400;
/** Reduced motion: the loop strikes in place (480). */
const STRIKE_MS = 480;

/** An address breaks only before its @. */
function Address({ text }: { text: string }) {
  const at = text.lastIndexOf("@");
  return at > 0 ? (
    <>
      {text.slice(0, at)}
      <wbr />
      {text.slice(at)}
    </>
  ) : (
    text
  );
}

/** When phase 2 folds to Home: after the loop closes, or under reduced motion as soon as the strike ends. */
export const foldAfter = (still: boolean) => (still ? STRIKE_MS : LOOP_MS) + FOLD_MS;

/** Defence in depth, as the server's guard: one leading "/", then no backslash or control character; else Home. */
export const landingFor = (next: string) => (/^\/(?![\/\\])[^\\\u0000-\u001f\u007f]*$/.test(next) ? next : "/");

export function Login({ state, email = "", people, next }: LoginState) {
  const words = wordsFor(state, email);
  const [phase, setPhase] = useState<"rest" | "leave">("rest");
  const [said, setSaid] = useState("");
  // The demo picker stands in the pill's seat, except while signing in finishes (the pill says "Signing in…").
  const demo = people.length > 0 && state !== "signed-in";
  const busy = phase === "leave" || state === "signed-in";

  // Announce the state once, just after the first paint.
  useEffect(() => {
    if (!words.live || state === "signed-in") return;
    const timer = setTimeout(() => setSaid(words.live), SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [state, words.live]);

  // Phase 2: the loop closes, then the page folds to Home. Any key or press goes there at once.
  useEffect(() => {
    if (state !== "signed-in") return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const home = () => location.replace(landingFor(next));
    const say = setTimeout(() => setSaid(words.live), still ? STRIKE_MS : LOOP_MS);
    const fold = setTimeout(home, foldAfter(still));
    addEventListener("keydown", home);
    addEventListener("pointerdown", home);
    return () => {
      clearTimeout(say);
      clearTimeout(fold);
      removeEventListener("keydown", home);
      removeEventListener("pointerdown", home);
    };
  }, [state, next, words.live]);

  // Back from Zitadel through the browser's back button: the page returns at rest, not mid-run.
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setPhase("rest");
      setSaid("");
    };
    addEventListener("pageshow", shown);
    return () => removeEventListener("pageshow", shown);
  }, []);

  // Phase 1: the browser leaves for /auth/sign-in at once; the light runs out while it goes.
  const leave = (event: React.FormEvent) => {
    if (busy) return event.preventDefault();
    if (state === "refused") return;
    setPhase("leave");
    setTimeout(() => setSaid(LEAVING), 60);
  };
  // A pointer press dips the pill; a key press never scales it. Set on the element, so nothing re-renders mid-click.
  const press = {
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      event.currentTarget.dataset.press = "";
    },
    onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => delete event.currentTarget.dataset.press,
    onPointerLeave: (event: React.PointerEvent<HTMLButtonElement>) => delete event.currentTarget.dataset.press,
    onPointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => delete event.currentTarget.dataset.press,
  };

  const { seat } = words;
  const failure = words.ember;
  return (
    <main
      className="login"
      data-state={state}
      data-phase={phase === "leave" ? "leave" : undefined}
      data-ember={failure ? "" : undefined}
      data-arrive={failure || state === "refused" ? "" : undefined}
    >
      <div className="frame">
        <LapArt />
        <PhoneArt />
        <h1 className="lgo">
          <Wordmark />
        </h1>
        <p className="sub">
          <span className={seat.mark ? "ln lowt" : "ln"}>
            {seat.mark && <Mark kind={seat.mark} />}
            {state === "refused" ? <Address text={seat.l1} /> : seat.l1}
          </span>
          {seat.l2 && (
            <span className="ln p2">
              {failure
                ? seat.l2.split(/(?<=\.) /).map((part, i) => (
                    <span key={part}>
                      {i > 0 && " "}
                      <span className="nowrap">{part}</span>
                    </span>
                  ))
                : seat.l2}
            </span>
          )}
        </p>
        {demo ? (
          <form className="demo" action="/auth/demo" method="post" aria-labelledby="demo-tag">
            <input type="hidden" name="next" value={next} />
            {people.map((person) => (
              <button key={person.id} className="pill acc" type="submit" name="who" value={person.id} {...press}>
                {person.name}
              </button>
            ))}
            <span className="tag" id="demo-tag">
              Dev demo
            </span>
          </form>
        ) : (
          <form action="/auth/sign-in" method="get" onSubmit={leave}>
            {next !== "/" && <input type="hidden" name="next" value={next} />}
            {state === "refused" && <input type="hidden" name="prompt" value="select_account" />}
            <button className={state === "refused" ? "pill dim" : "pill acc"} type="submit" aria-disabled={busy || undefined} {...press}>
              <span className="lb">
                <span className="l1" aria-hidden={phase === "leave" || undefined}>
                  {words.pill}
                </span>
                {state !== "signed-in" && (
                  <span className="l2" aria-hidden={phase !== "leave"}>
                    {wordsFor("signed-in").pill}
                  </span>
                )}
              </span>
            </button>
          </form>
        )}
        <p className="note">
          Divine intervention, locally fabricated.
          <span className="sep" aria-hidden="true">
            ·
          </span>
          <span className="sr"> · </span>
          Powered by Paperless
        </p>
        <p className="sr" role="status" aria-live="polite">
          {said}
        </p>
      </div>
    </main>
  );
}
