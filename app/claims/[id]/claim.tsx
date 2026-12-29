"use client";

// One claim's page (claim spec 23 Dec, parts 1 and 2; comp private/ops/proto-claim-23dec, way=steps): the claim with its
// total, tube and bills (tick to put a bill on, untick to take it off), then three steps: make the files, send them
// yourself ("Yes, I sent it"), mark the money received. A sent or finished claim is a calm record: no tube, seats or rail.
// The form, the mail and the files show only once made on this visit; Dues keeps none of them. Home's parts; nothing
// moves under the hand.
import { useRouter } from "next/navigation";
import PizZip from "pizzip";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Defs, Err, failWords, Fig, Foot, G, initials, key, Mark, useSheet } from "@/app/_home/home";
import * as HW from "@/app/_home/words";
import { Also, Say } from "@/app/_shared/also";
import { MailPlate } from "@/app/_shared/mail-plate";
import { handOff, takeHandOff, Toast } from "@/app/_shared/toast";
import { amountText } from "@/app/payments/[ref]/view";
import { claimTotal, formatRupees, type Money, parseAmount } from "@/src/money/money";
import { act, details, make, rename } from "./actions";
import type { ClaimCommand, ClaimResult } from "./act";
import type { Made } from "./files";
import { alsoLines, changesOf, clashWords, filesOf, type Names, outcomeOf, usualName, valuesOf } from "./names";
import type { ClaimView, Row } from "./view";
import { LookPlate } from "@/app/everyone/look";
import * as EW from "@/app/everyone/words";
import * as W from "./words";

/**
 * A tick whose preview changes nothing beyond it is followed at once with its fingerprint (Home's send). Sending, taking
 * back and the money always ask first. made: the digest of this visit's files ("Yes, I sent it" is refused without them).
 */
const send = async (id: string, command: ClaimCommand, fingerprint?: string, k?: string, made?: string | null): Promise<ClaimResult> => {
  const r = await act(id, command, fingerprint, k, made);
  const tick = command.type === "AddBill" || command.type === "RemoveBill";
  return tick && r.ok && r.state === "preview" && !r.lines.length ? act(id, command, r.fingerprint, k, made) : r;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** at: "off" (Take all bills off), `row:<billId>` (the row whose seat opened it), or a step's: "send", "back", "money". */
type Ask = { readonly at: string; readonly opener: HTMLElement; readonly command: ClaimCommand; readonly title: string; readonly lines: readonly HW.Line[]; readonly fingerprint: string; readonly k: string };
/** The files of this visit's build, opened from its zip once, with the form and its first page as addresses for the page. */
type InHand = Extract<Made, { ok: true }> & { readonly list: readonly File[]; readonly formUrl: string | null; readonly pageUrl: string | null };

const TYPES: Readonly<Record<string, string>> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", gif: "image/gif", txt: "text/plain" };
const asFiles = (m: Extract<Made, { ok: true }>) => {
  const zip = new PizZip(m.zip);
  return m.files.map((f) => new File([zip.file(f.name)!.asUint8Array() as BlobPart], f.name, { type: TYPES[f.name.split(".").pop()!.toLowerCase()] ?? "application/octet-stream" }));
};
/** What this device can do with several files (owner Q10), by feature, never by browser name. */
const wayFor = (files: readonly File[]): W.Way => {
  if (typeof window !== "undefined" && "showDirectoryPicker" in window) return "folder";
  try {
    if (typeof navigator !== "undefined" && navigator.canShare?.({ files: [...files] })) return "share";
  } catch {}
  return "zip";
};
type DirHandle = { getDirectoryHandle(name: string, o: { create: boolean }): Promise<DirHandle>; getFileHandle(name: string, o: { create: boolean }): Promise<{ createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> }> };

/** look: another person's sent claim, seen by an admin (everyone spec 25 Dec): a record with the look plate, never re-read by itself. */
export function Claim({ view, look }: { view: ClaimView; look?: { readonly name: string } }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [error, setError] = useState<{ at: string; text: string; href?: string; link?: string } | null>(null);
  const [made, setMade] = useState<InHand | null>(null);
  /** Why the files made before are out of date: the bills changed, or a file name did. */
  const [stale, setStale] = useState<false | "bills" | "names">(false);
  const [making, setMaking] = useState(false);
  const [makeErr, setMakeErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<HW.Line | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  /** The one sheet open, and the control that opened it (focus goes back to it). */
  const [sheet, setSheet] = useState<{ readonly kind: "details" | "names"; readonly opener: HTMLElement | null } | null>(null);
  const [toast, setToast] = useState<{ t: number; lines: readonly HW.Line[] } | null>(null);
  /** The fields of the open block: the day ("Sent on", "Received on") and how much came. */
  const [day, setDay] = useState(view.today);
  const [amount, setAmount] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const live = useRef<HTMLDivElement>(null);
  /** The one key in hand: tied to that exact command, reused only to retry it; any other action starts a fresh one (brief r2). */
  const pending = useRef<{ action: string; k: string } | null>(null);
  const madeRef = useRef<InHand | null>(null);
  madeRef.current = made;

  /** The one live region; the same words twice are said twice. */
  const say = useCallback((text: string) => {
    const el = live.current;
    if (el) el.textContent = el.textContent === text ? `${text}\u00a0` : text;
  }, []);
  // a result handed over by the page before (Prepare claim on Home)
  useEffect(() => {
    const lines = takeHandOff<HW.Line>();
    if (lines?.length) {
      setToast({ t: Date.now(), lines });
      say(HW.plainAll(lines));
    }
  }, [say]);
  // Read the page again when the window regains focus, unless something is open, being made, or a sheet is up. Rows change
  // only while the pointer is outside the table (spec, Stale): a read due while it is inside waits until it leaves.
  const inTable = useRef(false);
  const owed = useRef(false);
  const table = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (look) return; // a look records each read: it never reads again by itself
    const f = () => {
      if (ask || making || sheet || busy) return;
      if (inTable.current) owed.current = true;
      else router.refresh();
    };
    window.addEventListener("focus", f);
    return () => window.removeEventListener("focus", f);
  }, [ask, making, sheet, busy, router, look]);
  useEffect(() => {
    const t = table.current;
    if (!t) return;
    const enter = () => {
      inTable.current = true;
    };
    const leave = () => {
      inTable.current = false;
      if (owed.current) {
        owed.current = false;
        router.refresh();
      }
    };
    t.addEventListener("pointerenter", enter);
    t.addEventListener("pointerleave", leave);
    return () => {
      t.removeEventListener("pointerenter", enter);
      t.removeEventListener("pointerleave", leave);
    };
  }, [router]);
  // the made files' addresses go with them
  useEffect(
    () => () => {
      for (const u of [made?.formUrl, made?.pageUrl]) if (u) URL.revokeObjectURL(u);
    },
    [made],
  );

  const close = useCallback(() => {
    setAsk((a) => {
      if (a?.opener.isConnected) requestAnimationFrame(() => a.opener.focus({ preventScroll: true }));
      return null;
    });
    setError(null);
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !ask || sheet) return;
      e.preventDefault();
      close();
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [ask, sheet, close]);
  useLayoutEffect(() => {
    if (ask) document.querySelector<HTMLElement>(`[data-at="${ask.at}"] :is(input, [data-go])`)?.focus({ preventScroll: true });
    // only when a block opens, never as its lines change
    // biome-ignore lint/correctness/useExhaustiveDependencies: on opening only
  }, [ask?.at]);

  /** The files made before no longer match the bills: cleared, and step 1 asks to make them again. */
  const outOfDate = (why: "bills" | "names" = "bills") => {
    if (!madeRef.current) return false;
    setMade(null);
    setSaved(null);
    setSaveErr(null);
    setStale(why);
    return true;
  };
  // Read again (a focus, a refresh) with other lines than the made files came from: they are out of date. Only on a new read,
  // never on a new build (a build reads the lines fresh, so it may be newer than the page's read).
  // A bill on the claim that became to check also makes them out of date: the digest holds neither (money re-verify r2).
  const checkOn = view.rows.some((r) => r.on && r.block?.reason === "check");
  useEffect(() => {
    const m = madeRef.current;
    if (m && (m.linesDigest !== view.linesDigest || checkOn) && outOfDate()) say(W.OUT_OF_DATE);
    // biome-ignore lint/correctness/useExhaustiveDependencies: on a new read only
  }, [view.linesDigest, checkOn]);
  /** The claim went (its last bill, or every bill): Home says what happened. */
  const gone = (lines: readonly HW.Line[]) => {
    handOff(lines);
    router.push("/");
  };

  /** Run a command: previewed first; it waits for Go ahead if it changes anything else. */
  const run = async (command: ClaimCommand, title: string, at: Ask["at"] | string, opener: HTMLElement, onDone: (lines: readonly HW.Line[], isGone: boolean) => void, go?: Ask) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const action = JSON.stringify(command);
    if (pending.current?.action !== action) pending.current = { action, k: key() };
    const k = pending.current.k;
    const made = madeRef.current?.linesDigest ?? null;
    let r: ClaimResult;
    try {
      r = await send(view.id, command, go?.fingerprint, k, made);
      // Go ahead after a field changed (another day, another amount): the books preview it again; when they list exactly
      // what the person was shown, it runs; else the block shows the new lines and waits.
      if (go && r.ok && r.state === "preview" && HW.plainAll(r.lines) === HW.plainAll(go.lines)) r = await send(view.id, command, r.fingerprint, k, made);
    } catch {
      // No answer: the books may have changed all the same, so the made files go and the page reads again (money re-verify r2).
      r = { ok: false };
      outOfDate();
      router.refresh();
    }
    setBusy(false);
    if (!r.ok) {
      const words = r.said ?? failWords();
      setError({ at, text: words, href: r.href, link: r.link });
      say(words);
      return;
    }
    if (r.state === "preview") {
      setAsk({ at, opener, command, title, lines: r.lines, fingerprint: r.fingerprint, k });
      say(`${title}${/[.?!]$/.test(title) ? "" : "."} ${HW.ALSO}: ${HW.plainAll(r.lines)}`);
      return;
    }
    pending.current = null;
    setAsk(null);
    onDone(r.lines, r.gone);
  };

  const toggle = (row: Row, el: HTMLElement) => {
    const command: ClaimCommand = row.on ? { type: "RemoveBill", billId: row.billId } : { type: "AddBill", claimId: view.id, billId: row.billId };
    run(command, row.on ? W.TAKE_OFF(row.ref) : W.PUT_ON(row.ref), `row:${row.billId}`, el, (lines, isGone) => {
      if (isGone) return gone(lines);
      const now = view.rows.filter((r) => (r.billId === row.billId ? !row.on : r.on)).flatMap((r) => r.amount ?? []);
      const total = now.length ? claimTotal(now) : { paise: 0, currency: "INR" as const };
      say([W.went(row.ref, !row.on, total), ...(outOfDate() ? [W.OUT_OF_DATE] : [])].join(" "));
      router.refresh();
    });
  };
  const takeAllOff = (el: HTMLElement) => {
    if (ask?.at === "off") return close();
    run({ type: "DiscardClaim", claimId: view.id }, W.TAKE_ALL_OFF, "off", el, (lines) => gone(lines));
  };
  /** A step's block: Yes, I sent it, Take back, Money received. Each asks first, always. */
  const step = (at: "send" | "back" | "money", command: ClaimCommand, title: string, el: HTMLElement) => {
    if (ask?.at === at) return close();
    setDay(view.today);
    setAmount(amountText(view.total));
    setBad(null);
    run(command, title, at, el, () => {});
  };
  const sendIt = (el: HTMLElement) => step("send", { type: "SubmitClaim", claimId: view.id, submittedOn: view.today }, W.SENT.title, el);
  /** Not yet: the question closes, nothing changes; focus stays on the button pressed. */
  const notYet = (el: HTMLElement) => {
    el.focus({ preventScroll: true }); // the block it closes may hold focus (Safari never focuses a pressed button)
    if (ask?.at === "send") setAsk(null);
    if (error?.at === "send") setError(null);
  };
  const takeBack = (el: HTMLElement) => step("back", { type: "RecallClaim", claimId: view.id }, W.takeBackTitle(view.claimName ?? ""), el);
  const moneyIn = (el: HTMLElement) => step("money", { type: "MarkReimbursed", claimId: view.id, reimbursedOn: view.today, amount: view.total }, W.MONEY_BLOCK.button, el);
  /** What came, as typed, or null when it isn't an amount above nothing. */
  const came = parseAmount(amount);
  const typed = came && came.paise > 0 ? came : null;
  /** The block's lines as shown: for the money, the difference for what is typed, then the books' own lines. */
  const shown = (a: Ask): readonly HW.Line[] => {
    if (a.command.type !== "MarkReimbursed") return a.lines;
    const was = a.command.amount && W.moneyDiff(a.command.amount, view.total);
    const own = was ? a.lines.slice(1) : a.lines;
    const now = typed && W.moneyDiff(typed, view.total);
    return now ? [now, ...own] : own;
  };
  const go = () => {
    if (!ask) return;
    const field = (id: string, words: string) => {
      setBad(words);
      say(words);
      document.getElementById(id)?.focus();
    };
    let command = ask.command;
    if (command.type === "SubmitClaim" || command.type === "MarkReimbursed") {
      if (!DATE.test(day) || day > view.today) return field(`${ask.at}-on`, W.LATER_DAY);
      if (command.type === "MarkReimbursed" && view.sent && day < view.sent.day) return field("money-on", W.beforeSent(view.sent.on));
      if (command.type === "SubmitClaim") command = { ...command, submittedOn: day };
      else {
        if (!typed) return field("money-amt", W.MONEY_BLOCK.first);
        command = { ...command, reimbursedOn: day, amount: typed };
      }
    }
    const at = ask.at;
    run(
      command,
      ask.title,
      at,
      ask.opener,
      (lines, isGone) => {
        if (isGone) return gone(lines);
        const sent = at === "send" || at === "back" || at === "money";
        // a sent claim's files are no longer this visit's to send
        if (at === "send") setMade(null);
        say([HW.plainAll(lines), ...(!sent && outOfDate() ? [W.OUT_OF_DATE] : [])].join(" "));
        router.refresh();
        if (sent) requestAnimationFrame(() => document.getElementById(at === "money" ? "s3" : "s2")?.focus({ preventScroll: true }));
      },
      { ...ask, lines: shown(ask) },
    );
  };

  const makeFiles = async () => {
    if (making) return; // a second press while making does nothing
    setMaking(true);
    setMakeErr(null);
    say(W.MAKING);
    let r: Made;
    try {
      r = await make(view.id);
    } catch {
      r = { ok: false, said: failWords() };
    }
    setMaking(false);
    if (!r.ok) {
      setMakeErr(r.said);
      say(r.said);
      if (r.profile) setSheet({ kind: "details", opener: document.querySelector<HTMLElement>("[data-make]") });
      return;
    }
    const list = asFiles(r);
    const form = list.find((f) => f.name === r.form);
    setMade({ ...r, list, formUrl: form ? URL.createObjectURL(form) : null, pageUrl: r.page ? URL.createObjectURL(new Blob([r.page as BlobPart], { type: "image/jpeg" })) : null });
    setStale(false);
    setSaved(null);
    setSaveErr(null);
    say(r.unknownInMail.length ? `${W.madeSaid(view.billFiles, r.name)} ${W.notVariables(r.unknownInMail)}.` : W.madeSaid(view.billFiles, r.name));
    requestAnimationFrame(() => document.getElementById("s1")?.focus({ preventScroll: true }));
    router.refresh(); // the claim now has its name
  };

  const saveFiles = async () => {
    if (!made) return;
    const way = wayFor(made.list);
    setSaveErr(null);
    try {
      if (way === "folder") {
        const root = await (window as unknown as { showDirectoryPicker(o: { mode: string }): Promise<DirHandle> }).showDirectoryPicker({ mode: "readwrite" });
        const dir = await root.getDirectoryHandle(made.folder, { create: true });
        for (const f of made.list) {
          const w = await (await dir.getFileHandle(f.name, { create: true })).createWritable();
          await w.write(f);
          await w.close();
        }
      } else if (way === "share") {
        await navigator.share({ files: [...made.list] });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([made.zip as BlobPart], { type: "application/zip" }));
        a.download = `${made.folder}.zip`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    } catch {
      setSaved(null);
      setSaveErr(W.NOT_SAVED);
      say(W.NOT_SAVED);
      return;
    }
    const l = W.saved(way, made.list.length, made.folder);
    setSaved(l);
    say(HW.plain(l));
    requestAnimationFrame(() => document.getElementById("saved")?.focus({ preventScroll: true }));
  };

  const copy = (what: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(what);
    say(W.COPIED);
    setTimeout(() => setCopied((c) => (c === what ? null : c)), 1600);
  };

  const draft = view.status === "draft";
  const named = view.claimName !== null;
  /** Named on an earlier visit (or just taken back), its files not in hand: step 1 is next; "Yes, I sent it" waits for files. */
  const later = draft && named && !made && !stale;
  const next = look ? null : !draft ? (view.status === "sent" ? W.NEXT.money : null) : made ? (saved ? W.NEXT.send : W.NEXT.save) : W.NEXT.make;
  const short = view.received && view.received.amount.paise < view.total.paise ? { ...view.total, paise: view.total.paise - view.received.amount.paise } : null;

  /** A step's block, on its own line under the control that opened it: the fields, what also happens, Go ahead. */
  const slot = (at: "send" | "back" | "money") =>
    (ask?.at === at || error?.at === at) && (
      <div className="sslot" data-at={at}>
        {ask?.at === at && (
          <>
            <p className="l1 at">{ask.title}</p>
            {at !== "back" && (
              <DayField
                id={`${at}-on`}
                label={at === "send" ? W.SENT.on : W.MONEY_BLOCK.on}
                value={day}
                min={at === "money" ? view.sent?.day : undefined}
                max={view.today}
                bad={!!bad && bad !== W.MONEY_BLOCK.first}
                onChange={(v) => (setDay(v), setBad(null))}
              />
            )}
            {at === "money" && (
              <>
                <label className="lbl" htmlFor="money-amt">
                  {W.MONEY_BLOCK.amount}
                </label>
                <div className={`fld${bad === W.MONEY_BLOCK.first ? " bad" : ""}`}>
                  <span className="r" aria-hidden="true">
                    ₹
                  </span>
                  <input id="money-amt" name="came" inputMode="decimal" autoComplete="off" spellCheck={false} aria-invalid={bad === W.MONEY_BLOCK.first || undefined} aria-describedby="step-err" value={amount} onChange={(e) => (setAmount(e.target.value), setBad(null))} />
                </div>
              </>
            )}
            <Also lines={shown(ask)} busy={busy} onGo={go} onCancel={close} />
            {/* a field's error: under Go ahead, after the press, so the pressed button never moves (polish 5) */}
            <div id="step-err">{bad && <Err text={bad} />}</div>
          </>
        )}
        {error?.at === at && <Refused e={error} />}
      </div>
    );
  /** "Did you send it?" and its button, which turns accent once the files are saved (or on a later visit). */
  const question = (accent: boolean) => (
    <>
      <div className="sent" role="group" aria-labelledby="sent-q">
        <div className="lbl" id="sent-q">
          {W.SENT.label}
        </div>
        <div className="yn">
          <button type="button" className={`btn ${accent ? "acc" : "out"}`} aria-expanded={ask?.at === "send"} onClick={(e) => sendIt(e.currentTarget)}>
            {W.SENT.yes}
          </button>
          <button type="button" className="btn out" onClick={(e) => notYet(e.currentTarget)}>
            {W.SENT.notYet}
          </button>
        </div>
      </div>
      {slot("send")}
    </>
  );
  const size = made ? W.size(made.files.reduce((s, f) => s + f.size, 0)) : "";

  // ---------- step 1 ----------
  /** File names (SPEC file names §1): in every state of a claim being prepared, before Your details where both show. */
  const namesButton = view.names && (
    <button type="button" className="tbtn dt" data-names onClick={(e) => setSheet({ kind: "names", opener: e.currentTarget })}>
      {W.NAMES.open}
    </button>
  );
  const makeButton = (cls: string) => (
    <div className="acts">
      <button type="button" className={`btn ${cls}`} data-make aria-disabled={making || undefined} aria-describedby={makeErr ? "mk-err" : undefined} onClick={makeFiles}>
        {W.MAKE.button}
      </button>
      <Spin on={making} />
      <span className="dts two">
        {namesButton}
        <button type="button" className="tbtn dt" onClick={(e) => setSheet({ kind: "details", opener: e.currentTarget })}>
          {W.YOUR_DETAILS}
        </button>
      </span>
    </div>
  );
  const fail = makeErr && (
    <div id="mk-err" className="mkf">
      <Err text={makeErr} />
    </div>
  );
  const step1 = made ? (
    <Step id="s1" lead="done" title={W.MAKE.made} text={W.MAKE.madeText(view.billFiles, size)}>
      {made.note && <p className="l2">{made.note}.</p>}
      <div className="acts">
        <button type="button" className="tbtn" data-make aria-disabled={making || undefined} onClick={makeFiles}>
          {W.MAKE.remake}
        </button>
        <Spin on={making} />
        {namesButton && <span className="dts">{namesButton}</span>}
      </div>
      {fail}
    </Step>
  ) : !draft ? (
    <Step id="s1" lead="done" title={W.MAKE.made} />
  ) : (
    <Step id="s1" lead="next" title={stale ? W.MAKE.again : named ? W.MAKE.earlier : W.MAKE.title} text={making ? W.MAKE.making : stale === "names" ? W.MAKE.staleNames : stale ? W.MAKE.stale : named ? W.MAKE.earlierText : W.MAKE.text(view.billFiles)}>
      {view.naming && (
        <div className="pre">
          <div className="lbl">{HW.ALSO}</div>
          <ul>
            <li>
              <Say l={view.naming} />
            </li>
          </ul>
        </div>
      )}
      {makeButton("acc")}
      {fail /* under the button, so the button never moves when it appears */}
    </Step>
  );

  // ---------- step 2 ----------
  const way = made ? wayFor(made.list) : "zip";
  const step2 = !draft ? (
    <Step id="s2" lead="done" title={W.sentOn(view.sent?.on ?? "")} text={view.status === "sent" ? W.daysAgo(view.sent?.days ?? 0) : undefined}>
      {view.status === "sent" && !look && (
        <>
          <div className="acts">
            <button type="button" className="tbtn" aria-expanded={ask?.at === "back"} onClick={(e) => takeBack(e.currentTarget)}>
              {W.TAKE_BACK}
            </button>
          </div>
          {slot("back")}
        </>
      )}
    </Step>
  ) : later ? (
    <Step id="s2" lead="later" title={W.SEND.title} text={W.SENT.already} />
  ) : made ? (
    <Step id="s2" lead="next" title={W.SEND.title} text={<Say l={W.how(way, made.list.length, made.folder)} />}>
      <div className="acts">
        <button type="button" className={`btn ${saved ? "out" : "acc"}`} onClick={saveFiles}>
          {W.SEND.save}
        </button>
      </div>
      <div className="resv" id="saved" tabIndex={-1}>
        {saveErr ? (
          <Err text={saveErr} />
        ) : saved ? (
          <div className="mk ok">
            <G n="ok" />
            <span>
              <Say l={saved} />
            </span>
          </div>
        ) : (
          <p className="fine">{W.holds(made.list.length - 1 - (made.mail ? 1 : 0), !!made.mail)}</p>
        )}
      </div>
      {question(!!saved)}
    </Step>
  ) : (
    <Step id="s2" lead="later" title={W.SEND.title} />
  );

  // ---------- step 3 ----------
  const lateDays = view.sent && view.sent.days > 45 ? view.sent.days : 0;
  const step3 =
    look && view.status === "sent" ? (
      <Step id="s3" lead="later" title={EW.LOOK.noMoney} text={EW.NOTHING} />
    ) : view.status === "sent" ? (
      <Step id="s3" lead={lateDays ? "age" : "next"} title={W.MONEY} text={lateDays ? W.late(lateDays) : W.MONEY_TEXT}>
        <div className="acts">
          <button type="button" className="btn acc" aria-expanded={ask?.at === "money"} onClick={(e) => moneyIn(e.currentTarget)}>
            {W.MONEY_BLOCK.button}
          </button>
        </div>
        {slot("money")}
      </Step>
    ) : view.status === "done" && view.received ? (
      short ? (
        <Step id="s3" lead="low" title={<Say l={W.receivedOn(view.received.amount, view.received.on)} />} text={<Say l={look ? W.shortFor(look.name, view.received.amount, view.total) : W.short(view.received.amount, view.total)} />} />
      ) : view.received.amount.paise > view.total.paise ? (
        <Step id="s3" lead="done" title={<Say l={W.receivedOn(view.received.amount, view.received.on)} />} text={<Say l={look ? W.moreFor(look.name, view.received.amount, view.total) : W.more(view.received.amount, view.total)} />} />
      ) : (
        <Step id="s3" lead="done" title={W.MONEY_DONE(view.received.on)} text={<Say l={W.whole(view.received.amount)} />} />
      )
    ) : (
      <Step id="s3" lead="later" title={W.MONEY} />
    );

  return (
    <div className="home clm">
      <Defs />
      <div className="page">
        <header className="bar">
          <a className="brand" href="/" aria-label={W.BACK_HOME}>
            <Mark />
            <span className="ttl18">{HW.DUES}</span>
          </a>
          <span className="sp" />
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

        {look && <LookPlate whose={EW.LOOK.claim(look.name)} name={look.name} />}
        <div className="phd">
          <h1 className="pg-t">
            <span className="sr">{W.SPOKEN}</span>
            {view.fund}
          </h1>
          {view.claimName && <span className="nm m">{view.claimName}</span>}
          {draft ? (
            <span className="tag hol">{W.NOT_SENT}</span>
          ) : (
            <span className="tag">{view.status === "sent" ? W.SENT_TAG : short ? <Say l={W.shortTag(short)} /> : W.RECEIVED_TAG}</span>
          )}
        </div>

        <section className="c1" aria-label={W.TABLE.caption}>
          <div className="clh adv">
            <div className="advl">{W.CLAIM_TOTAL}</div>
            <Fig m={view.total} />
            <p className="fine rup">{view.exact.paise !== view.total.paise && <Say l={W.roundedUp(view.exact)} />}</p>
            {next && (
              <a className="jump tbtn" href="#steps">
                <i className="pilot" />
                {next}
              </a>
            )}
            {draft && <Tube on={view.tube.on} all={view.tube.all} />}
          </div>
          <Bills
            view={view}
            busy={busy}
            onSeat={toggle}
            box={table}
            under={(billId) => {
              const at = `row:${billId}`;
              if (ask?.at !== at && error?.at !== at) return null;
              return (
                <tr className="ask" data-at={at}>
                  <td className="cs" />
                  <td className="cd" />
                  <td colSpan={2}>
                    {ask?.at === at && (
                      <>
                        <p className="l1 at">{ask.title}</p>
                        <Also lines={ask.lines} busy={busy} onGo={go} onCancel={close} />
                      </>
                    )}
                    {error?.at === at && <Refused e={error} />}
                  </td>
                </tr>
              );
            }}
          />
          {draft && (
            <>
              <p className="toff">
                <button type="button" className="tbtn" aria-expanded={ask?.at === "off"} aria-controls="dslot" onClick={(e) => takeAllOff(e.currentTarget)}>
                  {W.TAKE_ALL_OFF}
                </button>
              </p>
              <div className="fslot" id="dslot" data-at="off">
                {ask?.at === "off" && <Also lines={ask.lines} busy={busy} onGo={go} onCancel={close} />}
                {error?.at === "off" && <Refused e={error} />}
              </div>
            </>
          )}
        </section>

        <div className={`c2${made ? " land" : ""}`}>
          <ol className="plate" id="steps" aria-label={W.STEPS}>
            {step1}
            {step2}
            {step3}
          </ol>
          {made?.mail && <MailPlate mail={made.mail} copied={copied} onCopy={copy} unknown={made.unknownInMail} fix={W.fixMailIn(view.fund, made.unknownInMail.length, made.mailFrom)} />}
        </div>
        <div className={`c3${made ? " land" : ""}`}>{made && <Made made={made} total={view.total} view={view} />}</div>

        {look ? <Foot everyone="first" home /> : <Foot home finished={view.status === "done"} />}
      </div>

      {sheet?.kind === "names" && view.names && (
        <NamesSheet
          names={view.names}
          rows={view.rows}
          claimId={view.id}
          digest={view.linesDigest ?? ""}
          inHand={!!made}
          opener={sheet.opener}
          onClose={(lines, clash) => {
            setSheet(null);
            if (!lines) return;
            if (!lines.length) {
              // the names sent are the names stored: nothing changed, so the files in hand stay
              setToast({ t: Date.now(), lines: [[W.NAMES.already]] });
              return say(W.NAMES.already);
            }
            // the files in hand no longer carry these names; said here, once (the read that follows finds none in hand)
            // the names clash now (a retry found a kept name came on): the lines end with the clash words, the true next step
            const stale = outOfDate("names");
            const all = clash ? lines : [...lines, [stale ? W.NAMES.outOfDate : `${W.NEXT.make}.`]];
            setToast({ t: Date.now(), lines: all });
            say(HW.plainAll(all));
            router.refresh();
            // made files gone, step 1 drew its File names again: focus goes to the one now shown
            requestAnimationFrame(() => {
              if (!sheet.opener?.isConnected) document.querySelector<HTMLElement>("[data-names]")?.focus({ preventScroll: true });
            });
          }}
        />
      )}
      {sheet?.kind === "details" && (
        <DetailsSheet
          profile={view.profile}
          opener={sheet.opener}
          onClose={(ok) => {
            setSheet(null);
            if (ok) {
              setMakeErr(null);
              setToast({ t: Date.now(), lines: [[W.DETAILS.saved]] });
              say(W.DETAILS.saved);
              router.refresh();
            }
          }}
        />
      )}
      {toast && (
        <Toast t={toast.t} onExpire={() => setToast((t) => (t?.t === toast.t ? null : t))}>
          {toast.lines.map((l, i) => (
            <p key={i}>
              <Say l={l} />
            </p>
          ))}
        </Toast>
      )}
      <div ref={live} className="sr" role="status" aria-live="polite" />
    </div>
  );
}

/** A day, today filled in, never a later one (the picker offers none; Go ahead checks it too). */
const DayField = ({ id, label, value, min, max, bad, onChange }: { id: string; label: string; value: string; min?: string; max: string; bad: boolean; onChange(v: string): void }) => (
  <>
    <label className="lbl" htmlFor={id}>
      {label}
    </label>
    <div className={`fld${bad ? " bad" : ""}`}>
      <input id={id} name="on" type="date" min={min} max={max} value={value} aria-invalid={bad || undefined} aria-describedby="step-err" onChange={(e) => onChange(e.target.value)} />
    </div>
  </>
);

/** The spinner's place is kept while nothing is being made, so nothing beside it moves. */
const Spin = ({ on }: { on: boolean }) => (on ? <i className="spin" role="img" aria-label={W.MAKE.working} /> : <i className="spin off" aria-hidden="true" />);

/** A step's lead: done (ok), next (the lit dot), later (a small dot), age (the money is late), low (it came short). */
function Step({ id, lead, title, text, children }: { id: string; lead: "done" | "next" | "later" | "age" | "low"; title: ReactNode; text?: ReactNode; children?: ReactNode }) {
  return (
    <li className={`stp ${lead}`} id={id} tabIndex={-1}>
      {lead === "done" ? <G n="ok" c="c-ok" /> : lead === "next" ? <i className="pilot" /> : lead === "later" ? <i className="dot" /> : <G n={lead} c="c-low" />}
      <div>
        <h3 className="l1">{title}</h3>
        {text && <p className="l2">{text}</p>}
        {children}
      </div>
    </li>
  );
}

/** The claim tube (board 6.1): lit for what is on the claim, hollow for the ready bills that are not. Drawn from its width. */
function Tube({ on, all }: { on: number; all: number }) {
  const el = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [struck, setStruck] = useState(false);
  useLayoutEffect(() => {
    const t = el.current!;
    const read = () => setW(Math.round(t.clientWidth));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(t);
    return () => ro.disconnect();
  }, []);
  // the strike once, on arrival, when the figures are known; never again on this visit
  useEffect(() => {
    if (w && !struck) setStruck(true);
  }, [w, struck]);
  const full = on >= all;
  const b1 = all > 0 ? (full ? w : Math.round((w * on) / all)) : 0;
  return (
    <div className={`tz${struck ? " struck" : ""}`}>
      <div className="tube" ref={el} style={{ "--th": "8px", "--lw": `${b1}px` } as React.CSSProperties} aria-hidden="true">
        {w > 0 && b1 >= 2 && (
          <b className="tseg lit" style={{ left: 0, width: full ? w : b1 - 1 }}>
            <i className="wash" />
            <i className="mat" />
            <i className="wash gr" />
          </b>
        )}
        {w > 0 && !full && w - b1 - 1 >= 2 && <b className="tseg f" style={{ left: b1 + 1, width: w - b1 - 1 }} />}
      </div>
    </div>
  );
}

/** The bills (board 5.9): a real table with round seats, the foot row, and the violet rail measured from the rows. */
function Bills({ view, busy, onSeat, box, under }: { view: ClaimView; busy: boolean; onSeat(r: Row, el: HTMLElement): void; box: React.Ref<HTMLDivElement>; under(billId: string): ReactNode }) {
  const table = useRef<HTMLTableElement>(null);
  const [rail, setRail] = useState<{ x: number; runs: { y0: number; y1: number; dash: boolean }[]; dot: number; h: number } | null>(null);
  /** The amber bands of bills that can't go on yet: one shape per bill over its two rows, never a tint per cell (no seams). */
  const [bands, setBands] = useState<{ x: number; y: number; w: number; h: number }[]>([]);
  const measure = useCallback(() => {
    const t = table.current;
    if (!t) return;
    // measured from the rail's own box (the table sits inset in it on a phone)
    const box = t.parentElement!.getBoundingClientRect();
    const tr = t.getBoundingClientRect();
    setBands(
      [...t.querySelectorAll<HTMLElement>("tbody tr.b1")].flatMap((b1) => {
        const b2 = b1.nextElementSibling;
        if (!b2?.classList.contains("b2")) return [];
        const top = b1.getBoundingClientRect().top + 8 - box.top;
        return [{ x: tr.left - box.left, y: top, w: tr.width, h: b2.getBoundingClientRect().bottom - 8 - box.top - top }];
      }),
    );
    const seats = [...t.querySelectorAll<HTMLElement>("tbody .seat")];
    const sum = t.querySelector<HTMLElement>("#sumline");
    if (!seats.length || !sum) return setRail(null);
    const c = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2 - box.left, y: r.top + r.height / 2 - box.top };
    };
    const x = Math.round(c(seats[0]).x) + 0.5;
    // laptop: the rail leaves the tube, 4 under its slot (board 5.9); phone: under the head row
    const tube = window.matchMedia("(min-width: 1180px)").matches ? document.querySelector(".clm .tube") : null;
    let prev = tube ? tube.getBoundingClientRect().bottom - box.top + 4 : t.tHead!.getBoundingClientRect().bottom - box.top + 3;
    const runs: { y0: number; y1: number; dash: boolean }[] = [];
    seats.forEach((s, i) => {
      const { y } = c(s);
      const on = s.getAttribute("aria-checked") === "true";
      const before = i > 0 && seats[i - 1].getAttribute("aria-checked") !== "true";
      if (y - 11 > prev) runs.push({ y0: prev, y1: y - 11, dash: !on || before });
      prev = y + 11;
    });
    const dot = c(sum).y;
    if (dot - 6 > prev) runs.push({ y0: prev, y1: dot - 6, dash: seats.at(-1)!.getAttribute("aria-checked") !== "true" });
    setRail({ x, runs, dot, h: box.height });
  }, []);
  useLayoutEffect(() => {
    measure();
  }, [measure, view]);
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (table.current) ro.observe(table.current);
    document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [measure]);

  const record = view.status !== "draft"; // a sent or finished claim: its bills only, no seats, no rail, no band
  return (
    <div className="tw" ref={box}>
      {bands.length > 0 && (
        <svg className="bands" width="100%" height="100%" aria-hidden="true">
          {bands.map((b, i) => (
            <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx="10" />
          ))}
        </svg>
      )}
      <table className={`ctab${record ? " rec" : ""}`} ref={table}>
        <caption className="sr">{W.TABLE.caption}</caption>
        <thead>
          <tr>
            {!record && (
              <th className="cs" scope="col">
                <span className="sr">{W.TABLE.seat}</span>
              </th>
            )}
            <th className="cd" scope="col">
              {W.TABLE.date}
            </th>
            <th className="cp" scope="col">
              {W.TABLE.paidTo}
            </th>
            <th className="ca" scope="col">
              {W.TABLE.amount}
            </th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <BillRow key={r.billId} r={r} busy={busy} onSeat={onSeat} under={under(r.billId)} record={record} />
          ))}
        </tbody>
        <tfoot>
          <tr>
            {!record && <td className="cs" />}
            <td className="cd" />
            <td className="cp">
              <div className="p1" id="sumline">
                {W.onClaim(view.on)}
              </div>
              {view.notOn && (
                <div className="mk low">
                  <G n="low" />
                  <span>{view.notOn}</span>
                </div>
              )}
            </td>
            <td className="ca">
              <span className="a">{formatRupees(view.exact)}</span>
            </td>
          </tr>
        </tfoot>
      </table>
      {rail && (
        <svg className="rail" width="100%" height={rail.h} aria-hidden="true">
          {rail.runs.map((r, i) => (
            <line key={i} className={r.dash ? "a2" : "a1"} x1={rail.x} x2={rail.x} y1={r.y0} y2={r.y1} />
          ))}
          <circle className="a1d" cx={rail.x} cy={rail.dot} r="2.5" />
        </svg>
      )}
    </div>
  );
}

function BillRow({ r, busy, onSeat, under, record }: { r: Row; busy: boolean; onSeat(r: Row, el: HTMLElement): void; under: ReactNode; record: boolean }) {
  return (
    <>
      <tr className={`lr${r.on ? "" : " off"}${r.block ? " b1" : ""}`} data-bill={r.billId}>
        {!record && (
          <td className="cs">
            {r.block && !r.on ? (
              <span className="seat na" role="img" aria-label={W.cantYet(r.ref)} />
            ) : (
              <button type="button" className={`seat${r.on ? " on" : ""}`} role="checkbox" aria-checked={r.on} aria-label={W.seatName(r.ref, r.whatFor)} aria-disabled={busy || undefined} onClick={(e) => !busy && onSeat(r, e.currentTarget)}>
                <G n="tick" c="g10" />
              </button>
            )}
          </td>
        )}
        <td className="cd">{r.date}</td>
        <td className="cp">
          <div className="p1">
            <a href={r.href}>{r.payee}</a>
          </div>
          <div className="p2">
            {r.date && (
              <span className="pd">
                {r.date}
                {r.whatFor ? ", " : ""}
              </span>
            )}
            {r.whatFor && <span className="wf">{r.whatFor}</span>}
            <span className="m">{r.ref}</span>
            {r.purpose && <span className="tag">{r.purpose}</span>}
            {r.noBill && <span className="tag hol">{W.NO_BILL}</span>}
          </div>
          {r.remark && <p className="fine p3">{W.onForm(r.remark)}</p>}
          {r.over && (
            <p className="lim">
              <G n="low" />
              <span>
                {HW.LIMIT.tag}. {HW.LIMIT.why}
              </span>
            </p>
          )}
        </td>
        <td className="ca">{r.amount && <span className="a">{formatRupees(r.amount)}</span>}</td>
      </tr>
      {r.block && (
        <tr className="b2">
          <td className="cs" />
          <td className="cd" />
          <td colSpan={2}>
            <div className="act">
              <span className="mk low">
                <G n="low" />
                {r.block.words}
              </span>
              <a className="btn out" href={r.block.href}>
                {r.block.link}
              </a>
            </div>
          </td>
        </tr>
      )}
      {under}
    </>
  );
}

/** A refusal in plain words, with the link to where it is put right when it has one. */
const Refused = ({ e }: { e: { text: string; href?: string; link?: string } }) => (
  <>
    <Err text={e.text} />
    {e.href && e.link && (
      <a className="tbtn fix" href={e.href}>
        {e.link}
      </a>
    )}
  </>
);

function Made({ made, total, view }: { made: InHand; total: Money; view: ClaimView }) {
  const noBill = view.rows.filter((r) => r.on && r.noBill).map((r) => r.whatFor ?? r.ref);
  return (
    <>
      <section aria-labelledby="form-h">
        <div className="ftl">
          <h2 className="ttl" id="form-h">
            {W.FORM.title}
          </h2>
          <span className="fine">
            {/* only when something was rounded (spec test 1's rule for the figure) */}
            {view.exact.paise !== total.paise && <Say l={W.formRounded(total)} />}
          </span>
        </div>
        {made.pageUrl && (
          <div className="paper">
            {/* biome-ignore lint/performance/noImgElement: a blob of this visit's own build, never optimised */}
            <img src={made.pageUrl} alt={W.FORM.page} width={344} height={486} />
          </div>
        )}
        <p className="fopen">
          {made.formUrl && (
            <a className="tbtn" href={made.formUrl} target="_blank" rel="noopener">
              {W.FORM.open}
            </a>
          )}
        </p>
      </section>
      <section className="plate" aria-labelledby="files-h">
        <div className="ch">
          <h2 className="ttl" id="files-h">
            {W.FILES.title}
          </h2>
          <span className="fine">{W.filesFine(made.files.length, W.size(made.files.reduce((s, f) => s + f.size, 0)))}</span>
        </div>
        {made.files.map((f) => (
          <div className="fl" key={f.name}>
            <G n="file" />
            <div className="nmf">
              {f.name}
              {(f.typed || f.was !== null) && (
                <div className="tg">
                  {f.typed && <span className="tag">{W.NAMES.renamed}</span>}
                  {f.typed?.changed && (
                    <span className="fine">
                      {W.NAMES.typedAs} <span className="m">{f.typed.text}</span>
                    </span>
                  )}
                  {f.was !== null && (
                    <>
                      <span className="tag">{W.FILES.smaller}</span>
                      <span className="fine">{W.was(W.size(f.was))}</span>
                    </>
                  )}
                </div>
              )}
            </div>
            <span className="sz">{W.size(f.size)}</span>
          </div>
        ))}
        {(noBill.length > 0 || !made.mail) && <p className="fine fnote">{[...(noBill.length ? [W.noFile(noBill)] : []), ...(made.mail ? [] : [W.NO_MAIL])].join(" ")}</p>}
      </section>
    </>
  );
}

/** Your details for the form (brief): the three profile fields the form prints, on the person's own profile. */
function DetailsSheet({ profile, opener, onClose }: { profile: ClaimView["profile"]; opener: HTMLElement | null; onClose(ok: boolean): void }) {
  const [f, setF] = useState({ ...profile });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  const sheet = useSheet(opener, () => onClose(false));
  useLayoutEffect(() => first.current?.focus({ preventScroll: true }), []);
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await details(f);
      setBusy(false);
      if (r.ok) return onClose(true);
      setErr(r.tooLong ? W.DETAILS.tooLong : failWords());
    } catch {
      setBusy(false);
      setErr(failWords());
    }
  };
  const field = (k: keyof typeof f, ref?: React.Ref<HTMLInputElement>) => (
    <>
      <label className="lbl" htmlFor={`pd-${k}`}>
        {W.DETAILS[k]}
      </label>
      <div className="fld">
        <input ref={ref} id={`pd-${k}`} autoComplete={k === "fullName" ? "name" : "off"} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
      </div>
    </>
  );
  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="pd-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        className="sh-body"
        id="pd-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <h2 className="ttl18" id="pd-t">
          {W.DETAILS.title}
        </h2>
        <p className="sub">{W.DETAILS.sub}</p>
        {field("fullName", first)}
        {field("employeeCode")}
        {field("designation")}
        <div aria-live="polite">{err && <Err text={err} />}</div>
      </form>
      <div className="sh-foot">
        <div className="pin">
          <button type="button" className="btn gh" style={{ flex: 1 }} onClick={() => onClose(false)}>
            {HW.CANCEL}
          </button>
          <button type="submit" form="pd-form" className="btn acc" style={{ flex: 2 }} aria-disabled={busy || undefined}>
            {W.DETAILS.save}
          </button>
        </div>
      </div>
    </dialog>
  );
}

/**
 * File names (SPEC file names 29 Dec): each bill file's name in a field, in the bills table's order. The build's one rule
 * runs as you type: the line under a field says the name the file really gets, and This also happens, in the foot beside
 * Save, lists any other file numbered because of it and the files in hand going out of date. Save names stores them all or
 * none; a clash is caught here first, by the same rule, and sends nothing.
 */
function NamesSheet({ names, rows, claimId, digest, inHand, opener, onClose }: { names: Names; rows: readonly Row[]; claimId: string; digest: string; inHand: boolean; opener: HTMLElement | null; onClose(lines: readonly HW.Line[] | null, clash?: true): void }) {
  const [texts, setTexts] = useState<ReadonlyMap<string, string>>(new Map());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<{ text: string; bad: readonly string[] } | null>(null);
  // one key per save of these names on these lines (digest), reused until it succeeds: a lost answer retried saves once,
  // and a retry after the page read again goes under a fresh key
  const pending = useRef<{ action: string; k: string } | null>(null);
  const sheet = useSheet(opener, () => onClose(null));
  const lineOf = new Map(names.lines.map((l) => [l.billId, l]));
  // the table's order, files only: a no-bill row has no file and no field
  const fields = rows.filter((r) => r.on && lineOf.has(r.billId) && lineOf.get(r.billId)!.kind !== "no_bill");
  const ref = (billId: string) => rows.find((r) => r.billId === billId)?.ref ?? "";
  // as typed, else as stored, else its usual name (names stored that clash leave the others theirs)
  const shown = (billId: string) => texts.get(billId) ?? lineOf.get(billId)!.fileName ?? usualName(names, new Map(), billId);
  const values = valuesOf(names, texts);
  const changes = changesOf(names, values);
  const outcome = outcomeOf(names, changes);
  const also = alsoLines(outcome, ref, inHand && changes.length > 0);
  useLayoutEffect(() => document.getElementById(fields[0] ? `fn-${fields[0].billId}` : "fn-cancel")?.focus({ preventScroll: true }), []);
  const usual = (billId: string) => {
    setTexts(new Map([...texts, [billId, usualName(names, values, billId)]]));
    setErr(null);
    document.getElementById(`fn-${billId}`)?.focus({ preventScroll: true });
  };
  const save = async () => {
    if (busy) return;
    if (!changes.length) return onClose([]); // the names stored: said as Books' no-change answer is
    if (!outcome.ok) {
      setErr({ text: clashWords(outcome, ref), bad: outcome.lines });
      document.getElementById(`fn-${fields.find((f) => outcome.lines.includes(f.billId))?.billId}`)?.focus({ preventScroll: true });
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const action = JSON.stringify([changes, digest]);
      if (pending.current?.action !== action) pending.current = { action, k: key() };
      const r = await rename(claimId, changes, digest, pending.current.k);
      setBusy(false);
      if (r.ok) return onClose(r.lines, r.clash);
      setErr({ text: r.said ?? failWords(), bad: r.billIds ?? [] });
    } catch {
      setBusy(false);
      setErr({ text: failWords(), bad: [] });
    }
  };
  /** The fine line under a field: only when it has something to say (SPEC §2). */
  const says = (billId: string) => {
    const text = texts.get(billId);
    if (text !== undefined && !text.trim()) return <Say l={W.NAMES.empty(usualName(names, values, billId))} />;
    const value = values.get(billId);
    if (value == null) return null;
    // an edited name is never numbered, so the name it gets is its own alone, whatever clashes elsewhere
    const used = filesOf(names, new Map([[billId, value]]));
    const safe = used.ok ? used.renamed.find((r) => r.billId === billId)?.used : undefined;
    return (
      <>
        {safe !== undefined ? <Say l={W.NAMES.willBe(safe)} /> : W.NAMES.yours}{" "}
        <button type="button" className="tbtn" onClick={() => usual(billId)}>
          {W.NAMES.usual}
        </button>
      </>
    );
  };
  return (
    <dialog className="sheet" ref={sheet.ref} aria-labelledby="fn-t" onCancel={sheet.onCancel} onClick={sheet.onClick}>
      <i className="pool" />
      <div className="grab" aria-hidden="true" />
      <form
        className="sh-body"
        id="fn-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <h2 className="ttl18" id="fn-t">
          {W.NAMES.title}
        </h2>
        <p className="sub">{fields.length ? W.NAMES.sub : W.NAMES.none}</p>
        {fields.map((r) => {
          const bad = err?.bad.includes(r.billId) ?? false;
          return (
            <div className="fnf" key={r.billId}>
              <label className="lbl" htmlFor={`fn-${r.billId}`}>
                <Say l={W.NAMES.label(r.ref, r.whatFor)} />
              </label>
              <div className={`fld${bad ? " bad" : ""}`}>
                <input
                  id={`fn-${r.billId}`}
                  autoComplete="off"
                  spellCheck={false}
                  value={shown(r.billId)}
                  aria-invalid={bad || undefined}
                  aria-describedby={`fn-${r.billId}-say${bad ? " fn-err" : ""}`}
                  onChange={(e) => {
                    setTexts(new Map([...texts, [r.billId, e.target.value]]));
                    if (err) setErr(null);
                  }}
                />
              </div>
              <p className="fine fns" id={`fn-${r.billId}-say`}>
                {says(r.billId)}
              </p>
            </div>
          );
        })}
        <div id="fn-err" aria-live="polite">
          {err && <Err text={err.text} />}
        </div>
      </form>
      <div className="sh-foot">
        {also.length > 0 && (
          <div className="pre">
            <div className="lbl">{HW.ALSO}</div>
            <ul>
              {also.map((l, i) => (
                <li key={i}>
                  <Say l={l} />
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="pin">
          <button type="button" className="btn gh" id="fn-cancel" style={{ flex: 1 }} onClick={() => onClose(null)}>
            {HW.CANCEL}
          </button>
          {fields.length > 0 && (
            <button type="submit" form="fn-form" className="btn acc" style={{ flex: 2 }} aria-disabled={busy || undefined}>
              {W.NAMES.save}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}
