"use client";

// A fund's preview (SPEC fund preview 29 Dec): the mail filled from what is typed, on every keystroke with no request, and
// page 1 of the form, made by the server as "Make the files" makes it. The sample, or with the switch the person's own
// newest claim of the fund. Read only; kept nowhere: every blob address is revoked when replaced or when the sheet closes.
import { useEffect, useRef, useState } from "react";
import type { Mail } from "@/src/books/funds";
import { fillMail, type MailClaim } from "@/src/claims/claims";
import { sampleClaim } from "@/src/claims/sample";
import { claimTotal } from "@/src/money/money";
import { Say } from "../_shared/also";
import { MailPlate } from "../_shared/mail-plate";
import { Err, failWords, G } from "../_home/home";
import * as CW from "../claims/[id]/words";
import { type Previewed, preview } from "./actions";
import type { FundRow } from "./view";
import * as W from "./words";

type Source = "sample" | "last";
type Made = Extract<Previewed, { ok: true }>;
/** An answer as shown: the claim for the mail, and the form's addresses (or why there is none). */
type Shown = { readonly claim: MailClaim; readonly form: { readonly ok: true; readonly pdfUrl: string; readonly pageUrl: string | null; readonly builtIn: boolean } | { readonly ok: false; readonly said: string; readonly retry: boolean } };

/** The sample as the mail shows it before any answer: the same bills the server fills the form with. */
export const sampleMail = (pattern: string): MailClaim => {
  const { claim, profile } = sampleClaim(pattern);
  return { claimant: profile.fullName, claimName: claim.claimName, lines: claim.lines };
};
/** The unknown variables of a typed mail (they don't depend on the claim). */
export const unknownIn = (mail: Mail | null, claim: MailClaim) => {
  const r = mail && fillMail(mail, claim);
  return r && !r.ok ? r.unknown : [];
};

const formSaid = (form: Exclude<Made["form"], { ok: true }>, fund: string) =>
  form.code === "converter_unavailable"
    ? { said: W.PREVIEW.converter, retry: true }
    : form.code === "missing_profile_field"
      ? { said: W.PREVIEW.profile(form.fields), retry: false }
      : { said: CW.REFUSED.template(fund), retry: false };

/** The mark under a field and under the mail: the low glyph and the names as typed. */
export const NotVariables = ({ names }: { names: readonly string[] }) =>
  names.length > 0 && (
    <div className="mk low">
      <G n="low" />
      <span>{W.PREVIEW.notVariables(names)}</span>
    </div>
  );

/** active: the preview can be seen (a laptop, or Preview chosen): only then is the form asked for. */
export function FundPreview({ fund, mail, editor, active, hidden }: { fund: FundRow; mail: Mail | null; editor: boolean; active: boolean; hidden: boolean }) {
  const [last, setLast] = useState(false);
  const [gone, setGone] = useState(false);
  const [answers, setAnswers] = useState<Partial<Record<Source, Shown>>>({});
  const [pending, setPending] = useState<Partial<Record<Source, boolean>>>({});
  const [failed, setFailed] = useState<{ source: Source; said: string } | null>(null);
  const urls = useRef(new Set<string>());
  const asked = useRef(new Set<Source>());
  const alive = useRef(true);
  const src: Source = last ? "last" : "sample";

  const url = (blob: Blob) => {
    if (!alive.current) return ""; // an answer after the sheet closed: nothing is shown, so no address is made
    const u = URL.createObjectURL(blob);
    urls.current.add(u);
    return u;
  };
  const revoke = (shown: Shown | undefined) => {
    if (!shown?.form.ok) return;
    for (const u of [shown.form.pdfUrl, shown.form.pageUrl]) if (u) (URL.revokeObjectURL(u), urls.current.delete(u));
  };
  useEffect(() => {
    const made = urls.current;
    alive.current = true;
    return () => {
      alive.current = false;
      made.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const ask = async (source: Source) => {
    asked.current.add(source);
    setPending((p) => ({ ...p, [source]: true }));
    setFailed((f) => (f?.source === source ? null : f));
    let shown: Shown | null = null;
    let said: string | null = null;
    try {
      const r = await preview(fund.id, source === "last");
      if (r.ok) {
        const form = r.form;
        if (form.ok) {
          const pageUrl = form.page && url(new Blob([form.page as BlobPart], { type: "image/jpeg" }));
          // the page is decoded before it is shown, so its landing starts with its pixels (never on an empty frame)
          if (pageUrl) await new Promise((done) => Object.assign(new Image(), { onload: done, onerror: done, src: pageUrl }));
          shown = { claim: r.claim, form: { ok: true, pdfUrl: url(new Blob([form.pdf as BlobPart], { type: "application/pdf" })), pageUrl, builtIn: form.builtIn } };
        } else shown = { claim: r.claim, form: { ok: false, ...formSaid(form, fund.name) } };
      }
      else if (r.reason === "not_found") said = W.PREVIEW.fundGone;
      else {
        // the claim went since the sheet opened: back to the sample, said in the switch's line
        asked.current.delete("last");
        setLast(false);
        setGone(true);
      }
    } catch {
      said = failWords();
    }
    setPending((p) => ({ ...p, [source]: false }));
    if (said) {
      asked.current.delete(source); // a refusal is asked again only by Try again
      setFailed({ source, said });
    }
    if (shown) {
      const s = shown;
      setAnswers((a) => (revoke(a[source]), { ...a, [source]: s }));
    }
  };
  useEffect(() => {
    if (active && !asked.current.has(src) && failed?.source !== src) void ask(src);
  });

  const cur = answers[src];
  // the last good answer stays while another is made; the mail and the tag follow only what has landed
  const shown = cur ?? answers[last ? "sample" : "last"];
  const claim = src === "last" && cur ? cur.claim : sampleMail(fund.namePattern);
  // the claim's name as the server read it now; the load-time name only until that lands
  const known = fund.lastClaim === "unchecked" ? null : fund.lastClaim;
  const lastName = answers.last?.claim.claimName ?? known?.name ?? null;
  const tag = src === "last" && cur ? cur.claim.claimName : W.PREVIEW.sample;
  const filled = mail && fillMail(mail, claim);
  const busy = !!pending[src];
  const err = failed?.source === src ? failed : null;
  const total = claimTotal(claim.lines.map((l) => l.amount));
  const exact = claim.lines.reduce((s, l) => s + l.amount.paise, 0);
  const slot = busy ? W.PREVIEW.updating : err ? (shown ? W.PREVIEW.notUpdated : "") : shown && total.paise !== exact ? <Say l={CW.formRounded(total)} /> : "";
  const page = shown?.form.ok ? shown.form.pageUrl : null;
  const form = shown?.form;

  return (
    <section className="pv" aria-labelledby="pv-h" hidden={hidden}>
      <div className="pvh">
        <div className="pvt">
          <h2 className="ttl" id="pv-h">
            {W.PREVIEW.title}
          </h2>
          <span className="tag">{tag}</span>
        </div>
        <div className="pvs">
          <label>
            <input
              type="checkbox"
              role="switch"
              checked={last}
              disabled={!known}
              aria-describedby="pv-l"
              onChange={(e) => {
                setLast(e.currentTarget.checked);
                setGone(false);
              }}
            />
            <span>{W.PREVIEW.useLast}</span>
          </label>
          <p className="fine" id="pv-l">
            {fund.lastClaim === "unchecked" ? W.PREVIEW.unchecked : !known ? W.PREVIEW.none(fund.name) : gone ? W.PREVIEW.gone : W.PREVIEW.bills(lastName)}
          </p>
        </div>
      </div>
      <div className="pvm">
        {filled ? <MailPlate mail={filled.mail} unknown={filled.ok ? [] : filled.unknown} plate={false} /> : <p className="fine pvn">{W.PREVIEW.noMail(editor)}</p>}
        {filled && !filled.ok && <NotVariables names={filled.unknown} />}
      </div>
      <section className="pvf" aria-labelledby="pvf-h">
        <div className="ftl">
          <h2 className="ttl" id="pvf-h">
            {CW.FORM.title}
          </h2>
          <span className="fine" role="status">
            {slot}
          </span>
        </div>
        {page ? (
          <div className={`paper${busy || err ? " dim" : ""}`}>
            {/* biome-ignore lint/performance/noImgElement: a blob of this sheet's own preview, never optimised */}
            <img key={page} src={page} alt={CW.FORM.page} width={344} height={486} />
          </div>
        ) : (
          !form && (
            <div className={`paper slot${busy ? "" : " none"}`}>
              <span>{busy ? W.PREVIEW.making : ""}</span>
            </div>
          )
        )}
        {form?.ok && (
          <p className="fopen">
            <a className="tbtn" href={form.pdfUrl} target="_blank" rel="noopener">
              {CW.FORM.open}
            </a>
          </p>
        )}
        {form?.ok && form.builtIn && <p className="fine pvb">{W.PREVIEW.builtIn}</p>}
        {form && !form.ok && <Err text={form.said} />}
        {err && <Err text={err.said} />}
        {((form && !form.ok && form.retry) || err) && !busy && err?.said !== W.PREVIEW.fundGone && (
          <button type="button" className="tbtn pvr" onClick={() => void ask(src)}>
            {W.TRY_AGAIN}
          </button>
        )}
      </section>
    </section>
  );
}
