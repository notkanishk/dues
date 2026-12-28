"use client";

// The fields as the rail (laptop) and the column (phone) draw them: rows, the hero, details, editors, the foot
// (comp 992-1039, 1069-1077, 1103-1122). Pure views of the store; every action is a data-act the shell delegates.
import { useLayoutEffect, useRef } from "react";
import { type FieldKey, type Line, REASON_MAX, type ReviewBill, VALUE_MAX } from "@/src/review/bill-review";
import { Also } from "../../_shared/also";
import { formatRupees, type Money, parseAmount, stripCurrency, sum } from "@/src/money/money";
import { type Ctx, conflict, differsUnnamed, disp, type Focus, figures, isStop, paidMore, payRel, pendingOf, reasonOnly, sameExpense, totalOpen } from "@/src/review/state";
import { Glyph, LimitGlyph } from "./marks";
import { Crop, cropPlace, Slot } from "./page-view";
import { confirmedSecond, evText, fmtD, BILL_LIMIT_TEXT, gapWords, overWords, payText, primaryInfo, stateText, valueText } from "./text";
import * as W from "./words";

/** `busy`: a command is in flight; the controls that send one are aria-disabled and an open editor is read-only. */
export type UI = { focus: Focus | null; editing: FieldKey | null; locating: FieldKey | null; done: boolean; phone: boolean; status: string; editError: string; cur: boolean; busy: boolean; hover: FieldKey | null; asking?: { readonly field: FieldKey | null; readonly lines: readonly Line[] } | null };
/** What a field row draws from: the Bill, the batch around it, the screen. */
type FieldView = { b: ReviewBill; ctx: Ctx; ui: UI };

const fld = (v: FieldView, k: FieldKey) => v.b.fields[k];
const reading = (v: FieldView, k: FieldKey) => v.b.reading === "reading" && !fld(v, k).confirmed;
const pend = (v: FieldView, k: FieldKey) => pendingOf(v.b, k, v.ctx);

// ---------- money in the hero and the editor ----------

const groupIN = (s: string) => (s.length <= 3 ? s : `${s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${s.slice(-3)}`);
const moneyChars = (t: string) => stripCurrency(t).replace(/[^\d.]/g, "");
/** B1: regroup as typed, then put the caret back after the same number of digits and points. */
function liveGroup(inp: HTMLInputElement) {
  const c = inp.selectionStart ?? inp.value.length;
  const n = moneyChars(inp.value.slice(0, c)).length;
  const v = moneyChars(inp.value);
  const i = v.indexOf(".");
  let ip = i < 0 ? v : v.slice(0, i);
  const fp = i < 0 ? null : v.slice(i + 1).replace(/\./g, "").slice(0, 2);
  ip = ip.replace(/^0+(?=\d)/, "");
  const out = (ip === "" && fp === null ? "" : groupIN(ip || "0")) + (fp !== null ? `.${fp}` : "");
  if (out === inp.value) return;
  inp.value = out;
  let q = 0;
  for (let m = 0; q < out.length && m < n; q++) if (/[\d.]/.test(out[q])) m++;
  inp.setSelectionRange(q, q);
}

export function Editor({ v, k, big, commit, cancel }: { v: FieldView; k: FieldKey; big?: boolean; commit(k: FieldKey, raw: string): void; cancel(): void }) {
  const ref = useRef<HTMLInputElement>(null);
  const f = fld(v, k);
  useLayoutEffect(() => {
    const inp = ref.current!;
    requestAnimationFrame(() => {
      inp.focus();
      try {
        inp.select();
      } catch {}
    });
  }, []);
  const regroup = (inp: HTMLInputElement) => {
    liveGroup(inp);
    inp.style.setProperty("--n", String(Math.max(8, inp.value.length + 1)));
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // an IME is composing
    const inp = e.currentTarget;
    if (k === "total" && !e.metaKey && !e.ctrlKey && !e.altKey && inp.selectionStart === inp.selectionEnd) {
      // R5-6: Delete or Backspace onto a separator takes the digit beyond it
      const c = inp.selectionStart ?? 0;
      const s = inp.value;
      let hit = false;
      if (e.key === "Delete" && s[c] === "," && c + 1 < s.length) {
        inp.value = s.slice(0, c) + s.slice(c + 2);
        inp.setSelectionRange(c, c);
        hit = true;
      } else if (e.key === "Backspace" && s[c - 1] === "," && c >= 2) {
        inp.value = s.slice(0, c - 2) + s.slice(c);
        inp.setSelectionRange(c - 2, c - 2);
        hit = true;
      }
      if (hit) {
        e.preventDefault();
        regroup(inp);
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      commit(k, inp.value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  };
  const c = big ? "ed big" : "ed";
  // a refused value: the reason sits beside the editor and is its description; the status line says it too
  const err = v.ui.editing === k ? v.ui.editError : "";
  const id = `ed-err-${k}`;
  const common = { ref, readOnly: v.ui.busy || !!v.ui.asking, className: c, name: k, onKeyDown: onKey, ...(err ? { "aria-invalid": true, "aria-describedby": id } : {}) };
  const init = k === "total" && f.value !== null ? figures(f.value as Money) : "";
  const input =
    k === "total" ? (
      <input
        {...common}
        type="text"
        inputMode="decimal"
        lang="en-IN"
        maxLength={VALUE_MAX}
        aria-label={W.ARIA.totalEditor}
        autoComplete="off"
        defaultValue={init}
        placeholder={W.AMOUNT_PLACEHOLDER}
        style={{ "--n": Math.max(8, init.length + 1) } as React.CSSProperties}
        onInput={(e) => regroup(e.currentTarget)}
        onBlur={(e) => {
          const p = parseAmount(e.currentTarget.value);
          if (p) e.currentTarget.value = figures(p);
        }}
      />
    ) : k === "date" ? (
      <input {...common} type="date" aria-label={W.ARIA.dateEditor} defaultValue={(f.value as string | null) ?? ""} />
    ) : (
      <input
        {...common}
        type="text"
        maxLength={VALUE_MAX}
        spellCheck={false}
        autoCapitalize={k === "gstin" ? "characters" : undefined}
        aria-label={W.NAMES[k]}
        autoComplete="off"
        defaultValue={(f.value as string | null) ?? ""}
      />
    );
  return (
    <>
      {input}
      {err && (
        <span id={id} className="ed-err">
          {err}
        </span>
      )}
    </>
  );
}

/** The editors' three commands: a field's value, cancel, and the S4 reason. */
export type Ed = { commit(k: FieldKey, raw: string): void; cancel(): void; reason(raw: string): void; go?(): void; stop?(): void };

/** Round 2: Home's "This also happens" under the action that asked: a field's own, or (k null) the bill's, in the foot. */
function Asked({ v, k, ed }: { v: FieldView; k: FieldKey | null; ed?: Ed }) {
  const a = v.ui.asking;
  if (!a || a.field !== k || !ed?.go || !ed.stop) return null;
  return <Also lines={a.lines} busy={v.ui.busy} onGo={ed.go} onCancel={ed.stop} />;
}

function Val({ v, k, ed }: { v: FieldView; k: FieldKey; ed: Ed }) {
  const f = fld(v, k);
  if (v.ui.editing === k) return <Editor key={`${v.b.ref}:${k}`} v={v} k={k} {...ed} />;
  if (reading(v, k) && k !== "total") return <span className="skel" />;
  if (f.candidates && !f.confirmed) return <span className="none">{W.choose(f.candidates.length)}</span>;
  const t = valueText(v.b, k);
  if (t === null) return <span className="none">{f.state === "missing" ? W.NOTHING_READ : W.DASH}</span>;
  return (
    <span className={k === "billNo" || k === "gstin" ? "val id" : "val"} data-act="edit" data-key={k}>
      {t}
    </span>
  );
}

function Detail({ v, k, noState }: { v: FieldView; k: FieldKey; noState?: boolean }) {
  const f = fld(v, k);
  const b = v.b;
  const ds = disp(b, k, v.ctx.bills);
  if (reading(v, k) && k !== "total") return <span className="st">{W.READING}</span>;
  const p = pend(v, k);
  const conf = f.confirmed && conflict(b, k, v.ctx.bills);
  const st = stateText(b, k, v.ctx.bills) + (f.confirmed && k === "total" && conf ? W.J + payText(b, v.ctx.bills) : ""); // empty: no position, no line
  // S4: on a Bill paid more, "Edit total" stays until the Bill is confirmed, the total's own confirm included
  const keepEdit = k === "total" && totalOpen(b, v.ctx);
  const acts: React.ReactNode[] = [];
  if ((!f.confirmed || keepEdit) && !p) {
    if (!f.confirmed && !v.ui.locating && b.pages && (ds === "unlocated" || ds === "missing" || (ds === "conflict" && !f.box)))
      acts.push(
        <button key="l" type="button" className="lnk" data-act="locate" data-key={k}>
          {W.ACT.point} <span className="kh" aria-hidden="true">{W.KEY.point}</span>
        </button>,
      );
    if ((isStop(b, k, v.ctx) || keepEdit) && f.value !== null && !f.candidates)
      acts.push(
        <button key="e" type="button" className="lnk" data-act="edit" data-key={k}>
          {k === "total" && paidMore(b, v.ctx.bills) ? W.ACT.editTotal : W.ACT.edit} <span className="kh" aria-hidden="true">{W.KEY.edit}</span>
        </button>,
      );
    if (!f.confirmed && f.state === "missing" && !f.required)
      acts.push(
        <button key="n" type="button" className="lnk" data-act="notbill" data-key={k} aria-disabled={v.ui.busy || undefined}>
          {W.ACT.notBill} <span className="kh" aria-hidden="true">{W.KEY.notBill}</span>
        </button>,
      );
  }
  // the values kept though they differ from the document: confirmed as kept, which clears the mark (Books' ConfirmDiffers)
  if (f.differs && !p)
    acts.push(
      <button key="k" type="button" className="lnk" data-act="keepvalue" data-key={k} aria-disabled={v.ui.busy || undefined}>
        {W.ACT.keep(valueText(b, k) ?? "")}
      </button>,
    );
  return (
    <>
      {!noState && st && <span className={`st s-${conf ? "conflict" : ds}`}>{st}</span>}
      {f.candidates && !f.confirmed && (
        <>
          {f.hint && <div className="hint">{f.hint}</div>}
          <div className="cands">
            {f.candidates.map((c, i) => (
              <button key={i} type="button" className="cand" data-act="pick" data-n={i + 1} data-key={k} aria-disabled={v.ui.busy || undefined}>
                <span className="kh">{i + 1}</span>
                <span className="sr">, </span>
                <b>{c.text}</b>
                <span className="sr">, </span>
                <em>{c.sub}</em>
              </button>
            ))}
          </div>
        </>
      )}
      {p && (
        <>
          <div className="hint">
            {W.pageSays(p.text, p.readerText).a}
            <b>{p.text}</b>
            {W.pageSays(p.text, p.readerText).b}
            <b>{p.readerText}</b>
          </div>
          <div className="cands">
            <button type="button" className="cand" data-act="pick" data-n="1" data-key={k} aria-disabled={v.ui.busy || undefined}>
              <span className="kh">1</span>
              <span className="sr">, </span>
              <b>{W.USE_PAGE}</b>
              <span className="sr">, </span>
              <em>{p.text}</em>
            </button>
            <button type="button" className="cand" data-act="pick" data-n="2" data-key={k} aria-disabled={v.ui.busy || undefined}>
              <span className="kh">2</span>
              <span className="sr">, </span>
              <b>{W.KEEP_READER}</b>
              <span className="sr">, </span>
              <em>{p.readerText}</em>
            </button>
          </div>
        </>
      )}
      {acts.length > 0 && <div className="acts">{acts}</div>}
    </>
  );
}

function groupLabel(v: FieldView, k: FieldKey) {
  if (reading(v, k)) return [W.NAMES[k], W.READING_SPOKEN].join(", "); // the skeleton says nothing yet; neither does its name
  const f = fld(v, k);
  const t = f.candidates && !f.confirmed ? W.ARIA.chooseCandidates : (valueText(v.b, k) ?? W.ARIA.nothingRead);
  const r = k === "total" && conflict(v.b, k, v.ctx.bills) ? payRel(v.b, v.ctx.bills) : null;
  const pay = r?.k === "diff" ? W.ARIA.payDiff(formatRupees(v.b.payment.amount), W.gap(formatRupees(r.by), r.less)) : k === "total" ? gapWords(v.b, v.ctx.bills, "spoken") : "";
  // the gap line says "not what you paid" itself, so the state words do not say it again
  const state = pay && disp(v.b, k, v.ctx.bills) === "conflict" ? "" : stateText(v.b, k, v.ctx.bills);
  return [W.NAMES[k], t, state, pay, k === "total" && overWords(v.b)].filter(Boolean).join(", ");
}
/** D2: focus alone opens the detail line only when there is no value to click. */
const noVal = (v: FieldView, k: FieldKey) => fld(v, k).value === null && !fld(v, k).confirmed;
/** R5-2: what the Claimant did to a confirmed value is always said, at rest too, so focus moves nothing. */
const noted = (v: FieldView, k: FieldKey) => disp(v.b, k, v.ctx.bills) === "confirmed" && (fld(v, k).differs || fld(v, k).placed || fld(v, k).marked);
const r2On = (v: FieldView, k: FieldKey) => isStop(v.b, k, v.ctx) || (v.ui.focus === k && noVal(v, k)) || !!pend(v, k) || (fld(v, k).confirmed && conflict(v.b, k, v.ctx.bills)) || noted(v, k);
/** R5-14: an empty value already says "Nothing read". */
const DetailR = ({ v, k }: { v: FieldView; k: FieldKey }) => <Detail v={v} k={k} noState={valueText(v.b, k) === null} />;
/** S4: the total's band is the Payment's red while the reason is the only thing missing; its own stop draws its own. */
const band = (v: FieldView, k: FieldKey) => (k === "total" && reasonOnly(v.b, v.ctx) ? "conflict" : disp(v.b, k, v.ctx.bills));
const cls = (v: FieldView, k: FieldKey, base: string) => `${base} ft s-${band(v, k)}${isStop(v.b, k, v.ctx) ? " stop" : ""}${v.ui.focus === k ? " f" : ""}${v.ui.hover === k ? " h" : ""}`; // h: its value is pointed at on the page

export function Row({ v, k, title, ed }: { v: FieldView; k: FieldKey; title?: boolean; ed: Ed }) {
  return (
    <div className={cls(v, k, title ? "row title" : "row")} data-key={k} data-hover={k} tabIndex={0} role="group" aria-label={groupLabel(v, k)}>
      <div className="r1">
        <span className="rl">{W.NAMES[k]}</span>
        <span className="rv">
          <Val v={v} k={k} ed={ed} />
        </span>
        <Glyph ds={disp(v.b, k, v.ctx.bills)} />
      </div>
      {r2On(v, k) && (
        <div className="r2">
          <DetailR v={v} k={k} />
        </div>
      )}
      <Asked v={v} k={k} ed={ed} />
    </div>
  );
}

function HeroVal({ v, ed }: { v: FieldView; ed: Ed }) {
  const f = fld(v, "total");
  if (v.ui.editing === "total") return <Editor key={`${v.b.ref}:total`} v={v} k="total" big {...ed} />;
  if (reading(v, "total"))
    return (
      <button type="button" className="hero" data-act="edit" data-key="total" aria-label={W.ARIA.total}>
        <span className="skel hero-skel" />
      </button>
    );
  if (f.value === null)
    return (
      <button type="button" className="hero none" data-act="edit" data-key="total" aria-label={W.ARIA.totalNothing}>
        {W.DASH}
      </button>
    );
  const t = formatRupees(f.value as Money);
  const dot = t.lastIndexOf(".");
  return (
    <button type="button" className="hero" style={{ "--n": t.length } as React.CSSProperties} data-act="edit" data-key="total" aria-label={W.ARIA.editTotal(t)}>
      <span className="cur">₹</span>
      {t.slice(1, dot)}
      <span className="pa">{t.slice(dot)}</span>
    </button>
  );
}
function Ev({ v, c = "" }: { v: FieldView; c?: string }) {
  const ds = disp(v.b, "total", v.ctx.bills);
  // S4: a total that differs from its only Payment says so in the Payment's red, glyph and words together
  const gap = ds !== "confirmed" && !!gapWords(v.b, v.ctx.bills);
  const second = ds === "confirmed" ? confirmedSecond(v.b, v.ctx.bills) : "";
  return (
    <>
      <div className={`ev${c}`}>
        <span style={{ flex: "none" }}>
          <Glyph ds={gap ? "conflict" : ds} />
        </span>
        <span className={gap ? "st s-conflict" : undefined}>{evText(v.b, v.ctx.bills, v.ui.phone)}</span>
      </div>
      {second && (
        <div className={`ev${c}`}>
          <span style={{ flex: "none" }}>
            <Glyph ds="conflict" />
          </span>
          <span className="st s-conflict">{second}</span>
        </div>
      )}
    </>
  );
}

/** S4: a Bill paid more than its total asks why under it, over the editor's own pocket. Always the field, empty or
 *  saved, so nothing moves when it is answered. Leaving the field saves what was typed (owner question N21); a blank
 *  answer saves nothing and puts back what was saved. Enter leaves for the primary; Esc first puts back what was saved. */
export function Why({ v, save }: { v: FieldView; save(reason: string): void }) {
  const b = v.b;
  if (!paidMore(b, v.ctx.bills) || b.fields.total.value === null) return null;
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // an IME is composing
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    const inp = e.currentTarget;
    if (e.key === "Escape" || !inp.value.trim()) inp.value = b.reason ?? "";
    inp.ownerDocument.querySelector<HTMLElement>('[data-key="confirm"]')?.focus(); // the blur below saves
  };
  const onBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const inp = e.currentTarget;
    const reason = inp.value.trim();
    if (!reason) inp.value = b.reason ?? "";
    else if (reason !== b.reason) save(reason);
  };
  return (
    <div className="why">
      <label className="why-l" htmlFor="why-in">
        {W.PAID.question}
      </label>
      <input
        key={`${b.ref}:${b.reason ?? ""}`}
        id="why-in"
        className="ed"
        type="text"
        name="reason"
        maxLength={REASON_MAX}
        autoComplete="off"
        enterKeyHint="done"
        aria-describedby="why-h"
        readOnly={v.ui.busy}
        defaultValue={b.reason ?? ""}
        onKeyDown={onKey}
        onBlur={onBlur}
      />
      <p className="hint" id="why-h">
        {W.PAID.help(formatRupees(b.payment.amount))}
      </p>
    </div>
  );
}

/** The Bill limit's mark, under the evidence line: drawn from the Bill as recorded, so never from the keys. */
const Limit = ({ v }: { v: FieldView }) =>
  overWords(v.b) ? (
    <div className="lim">
      <span className="lim-t">
        <LimitGlyph />
        {W.LIMIT_WORDS.tag(BILL_LIMIT_TEXT)}
      </span>
      <p className="lim-x">{W.LIMIT_WORDS.why}</p>
    </div>
  ) : null;

/** The crop for a field, or the slot that stands for it (Q22). `act` opens the whole bill. */
export function CropSlot({ v, k, h, cand, act, right }: { v: FieldView; k: FieldKey; h: number; cand?: number; act?: "view"; right?: boolean }) {
  const b = v.b;
  const f = fld(v, k);
  const place = b.pages ? cropPlace(b, k, cand) : null;
  const page = place && b.pages!.find((p) => p.number === place.box.page);
  const canPoint = v.ui.cur && !v.ui.locating && !!b.pages;
  if (!b.pages || (page && !page.src)) return <Slot bill={b} k={k} h={h} words="preview" />;
  if (!place) return <Slot bill={b} k={k} h={h} words={f.state === "missing" ? "missing" : "notFound"} point={canPoint} />;
  return <Crop bill={b} bills={v.ctx.bills} k={k} o={{ h, cand }} right={right} act={act} />;
}

/** A newer file of the bill's document (owner P13): Books' words, its pages beside the first file's, and the choices. */
export function Newer({ v }: { v: FieldView }) {
  const n = v.b.newer;
  if (!n) return null;
  const busy = v.ui.busy || undefined;
  return (
    <section className="newer" aria-labelledby="newer-t">
      <h2 id="newer-t" className="newer-t">{n.title}</h2>
      <p className="newer-x">{n.text}</p>
      {n.pages && (
        <div className="newer-pp">
          {n.pages.map((p) => p.src && <img key={p.number} src={p.src} width={p.width} height={p.height} alt={W.NEWER.page(v.b.ref, p.number)} loading="lazy" />)}
        </div>
      )}
      <div className="newer-acts">
        {n.use && (
          <button type="button" className="btn" data-act="usenewer" aria-disabled={busy}>
            {n.use}
          </button>
        )}
        <button type="button" className="btn" data-act="keepfirst" aria-disabled={busy}>
          {n.keep}
        </button>
      </div>
    </section>
  );
}

/** Differs with no field to name (fix round 2): one line for the bill, at rest, and its Keep (Books' ConfirmDiffers). */
export function Unnamed({ v }: { v: FieldView }) {
  if (!differsUnnamed(v.b)) return null;
  return (
    <p className="newer bill-differs">
      {W.UNNAMED.line}{" "}
      <button type="button" className="lnk" data-act="keepvalue" aria-disabled={v.ui.busy || undefined}>
        {W.UNNAMED.keep}
      </button>
    </p>
  );
}

/** Laptop rail (comp 1069-1077): a newer file, chips, vendor, hero, tally, date, bill number, GSTIN, Payment line, undo link. */
export function Rail({ v, ed, canUndo }: { v: FieldView; ed: Ed; canUndo: boolean }) {
  const b = v.b;
  const stop = totalOpen(b, v.ctx);
  return (
    <>
      <Newer v={v} />
      <Unnamed v={v} />
      <Seg v={v} />
      <Row v={v} k="vendor" title ed={ed} />
      <section className={cls(v, "total", "A-hero")} data-key="total" data-hover="total" tabIndex={0} role="group" aria-label={groupLabel(v, "total")}>
        <div className="strip">
          <CropSlot v={v} k="total" h={72} act="view" right />
        </div>
        <div className="B-read">
          <HeroVal v={v} ed={ed} />
        </div>
        <Ev v={v} c=" B-ev" />
        <Limit v={v} />
        {(stop || (v.ui.focus === "total" && noVal(v, "total")) || pend(v, "total") || fld(v, "total").differs) && (
          <div className="detail">
            <Detail v={v} k="total" noState />
          </div>
        )}
        <Why v={v} save={ed.reason} />
        <Asked v={v} k="total" ed={ed} />
      </section>
      <Tally v={v} />
      {(["date", "billNo", "gstin"] as const).map((k) => (
        <Row key={k} v={v} k={k} ed={ed} />
      ))}
      <Pay v={v} canUndo={canUndo} />
    </>
  );
}

export function Seg({ v }: { v: FieldView }) {
  const b = v.b;
  if (!b.invoiceOf) return null;
  return (
    <div className="seg" role="group" aria-label={W.INVOICES}>
      {sameExpense(b, v.ctx.bills).map((m) => (
        <button key={m.ref} type="button" className={m.ref === b.ref ? "on" : undefined} aria-current={m.ref === b.ref || undefined} data-act="openbill" data-ref={m.ref}>
          {W.invoiceChip(m.invoiceOf!.index, m.invoiceOf!.count, W.pageRange(...m.invoiceOf!.pages))}
        </button>
      ))}
    </div>
  );
}
export function Tally({ v }: { v: FieldView }) {
  const b = v.b;
  if (!b.invoiceOf) return null;
  const vs = sameExpense(b, v.ctx.bills).map((m) => m.fields.total.value as Money | null);
  const all = vs.every((x) => x !== null);
  const total = all ? sum(vs as Money[]) : null;
  const p = b.payment.amount;
  return (
    <div className="tally">
      {vs.map((x) => (x === null ? W.DASH : formatRupees(x))).join(W.TALLY.plus)}
      {total ? (
        <>
          {W.TALLY.equals(formatRupees(total))}
          <small>{total.paise === p.paise ? W.NOTE.equals : W.notPayment(formatRupees(p))}</small>
        </>
      ) : (
        <>
          {" "}
          <small>{W.TALLY_MISSING}</small>
        </>
      )}
    </div>
  );
}
export function Pay({ v, canUndo }: { v: FieldView; canUndo: boolean }) {
  const p = v.b.payment;
  return (
    <>
      <div className="st pay">{W.payLine(formatRupees(p.amount), fmtD(p.date), p.method)}</div>
      {canUndo && (
        <div className="ulk">
          <button type="button" className="lnk" data-act="undo">
            {W.UNDO_LAST}
          </button>
        </div>
      )}
    </>
  );
}
/** The status line, "Undo confirm" at its right on a bill this visit confirmed (undo: its confirm is a step here), then the primary (comp 1038-1039). */
export function Foot({ v, undo, ed }: { v: FieldView; undo: boolean; ed?: Ed }) {
  const p = primaryInfo(v.b, v.ctx, { focus: v.ui.focus, locating: v.ui.locating, done: v.ui.done });
  return (
    <>
      <div className="stat">
        <span>{v.ui.status || p.hint || ""}</span>
        {v.b.confirmed && !v.ui.done && undo && (
          <button type="button" className="lnk" data-act="undoconfirm" aria-disabled={v.ui.busy || undefined}>
            {W.UNDO_CONFIRM}
          </button>
        )}
      </div>
      <button type="button" className="btn pri wide ft" data-key="confirm" data-act="confirm" disabled={p.disabled} aria-disabled={v.ui.busy || undefined}>
        <span>{p.label}</span>
        <span className="kh" aria-hidden="true">
          {W.KEY.enter}
        </span>
      </button>
      <Asked v={v} k={null} ed={ed} />
    </>
  );
}

// ---------- phone (comp 1103-1122) ----------

const edIn = (v: FieldView, k: FieldKey) => {
  const f = fld(v, k);
  return v.ui.focus === k && !isStop(v.b, k, v.ctx) && !f.confirmed && !pend(v, k) && !f.candidates && f.value !== null && v.ui.editing !== k ? (
    <button type="button" className="lnk ed-in" data-act="edit" data-key={k}>
      {W.ACT.edit}
    </button>
  ) : null;
};

function Cell({ v, k, ed }: { v: FieldView; k: FieldKey; ed: Ed }) {
  const f = fld(v, k);
  const cands = !!(f.candidates && !f.confirmed);
  const groups: { i: number; n: number[]; pl: string }[] = [];
  if (cands)
    f.candidates!.forEach((c, i) => {
      const g = groups.find((x) => {
        const o = f.candidates![x.i].box;
        return o.page === c.box.page && o.rect.join() === c.box.rect.join();
      });
      if (g) g.n.push(i + 1);
      else groups.push({ i, n: [i + 1], pl: c.printedLabel });
    });
  return (
    <div className={cls(v, k, "B-cell")} data-key={k} data-hover={k} tabIndex={0} role="group" aria-label={groupLabel(v, k)}>
      {cands ? (
        <div className="B-cs">
          {groups.map((g) => (
            <div key={g.i}>
              <CropSlot v={v} k={k} h={56} cand={g.i} act="view" />
              {groups.length > 1 && (
                <div className="B-cn">
                  {g.n.length > 1 ? (
                    <>
                      <span className="kh" aria-hidden="true">{g.n.join("/")}</span>
                      <span className="sr">{W.ARIA.candidates(g.n)}</span>
                    </>
                  ) : (
                    <span className="kh">{g.n[0]}</span>
                  )}{" "}
                  {g.pl}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <CropSlot v={v} k={k} h={44} act="view" />
      )}
      <div className="B-val">
        <span className="vtxt">
          <Val v={v} k={k} ed={ed} />
        </span>
        {edIn(v, k)}
        <Glyph ds={disp(v.b, k, v.ctx.bills)} />
      </div>
      {r2On(v, k) && (
        <div className="r2" style={{ padding: 0 }}>
          <DetailR v={v} k={k} />
        </div>
      )}
      <Asked v={v} k={k} ed={ed} />
    </div>
  );
}

/** The phone's column: vendor, chips, hero, tally, a crop per field, "View whole bill", Payment line, undo, the peek. */
export function Column({ v, ed, canUndo, next, noText }: { v: FieldView; ed: Ed; canUndo: boolean; next: ReviewBill | null; noText: boolean }) {
  const b = v.b;
  const stop = totalOpen(b, v.ctx);
  const vds = disp(b, "vendor", v.ctx.bills);
  const hero = (
    <section className={cls(v, "total", "B-hero")} data-key="total" data-hover="total" tabIndex={0} role="group" aria-label={groupLabel(v, "total")}>
      {!noText && <CropSlot v={v} k="total" h={96} act="view" right />}
      <div className={noText ? "B-read L" : "B-read"}>
        <HeroVal v={v} ed={ed} />
      </div>
      <Ev v={v} c=" B-ev" />
      <Limit v={v} />
      {(stop || (v.ui.focus === "total" && noVal(v, "total")) || pend(v, "total") || fld(v, "total").differs) && (
        <div className="detail" style={{ textAlign: noText ? "left" : "right" }}>
          <Detail v={v} k="total" noState />
        </div>
      )}
      <Why v={v} save={ed.reason} />
      <Asked v={v} k="total" ed={ed} />
    </section>
  );
  const view = !noText && (
    <div className="B-foot">
      <button type="button" className="btn" data-act="view">
        {W.PHONE.view} <span className="kh" aria-hidden="true">{W.KEY.space}</span>
      </button>
    </div>
  );
  return (
    <>
      <Newer v={v} />
      <Unnamed v={v} />
      <div className={cls(v, "vendor", "B-ven")} data-key="vendor" data-hover="vendor" tabIndex={0} role="group" aria-label={groupLabel(v, "vendor")}>
        <span className="vv B-val">
          <span className="B-vendor">
            <Val v={v} k="vendor" ed={ed} />
          </span>
          {edIn(v, "vendor")}
          <Glyph ds={vds} />
        </span>
        {r2On(v, "vendor") && (
          <div className="r2" style={{ padding: 0 }}>
            <DetailR v={v} k="vendor" />
          </div>
        )}
        <Asked v={v} k="vendor" ed={ed} />
      </div>
      <Seg v={v} />
      {hero}
      <Tally v={v} />
      {noText ? (
        <div className="B-rows">
          {(["date", "billNo", "gstin"] as const).map((k) => (
            <Row key={k} v={v} k={k} ed={ed} />
          ))}
        </div>
      ) : (
        <div className="B-grid">
          {(["date", "billNo", "gstin"] as const).map((k) => (
            <Cell key={k} v={v} k={k} ed={ed} />
          ))}
          {view}
        </div>
      )}
      <Pay v={v} canUndo={canUndo} />
      {next && (
        <div className="B-peek" aria-hidden="true">
          <small>{W.PHONE.next(next.ref)}</small>
          <CropSlot v={{ ...v, b: next, ui: { ...v.ui, cur: false } }} k="total" h={64} />
        </div>
      )}
    </>
  );
}
