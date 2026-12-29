// The claim mail as the claim page shows it (board 5.11): To, CC, Subject rows and the body. The claim page adds Copy
// buttons, its plate and where to fix an unknown variable; the Fund sheet's preview shows it read only, bare. Both show each
// unknown variable as typed, marked where it stands and named under the mail (owner Q14).
import type { Mail } from "@/src/books/funds";
import { G } from "@/app/_home/home";
import * as W from "@/app/claims/[id]/words";

/** The text with each {name} in `unknown` dotted-underlined (shape, not colour, so it holds in forced colours). */
const marked = (text: string, unknown: readonly string[]) =>
  unknown.length
    ? text.split(/(\{[\w-]+\})/).map((part, i) => (i % 2 && unknown.includes(part.slice(1, -1)) ? <span className="unk" key={i}>{part}</span> : part))
    : text;

/** The mark under a field and under the mail: the low glyph, the names as typed, and where to fix them if given. */
export const NotVariables = ({ names, fix = "" }: { names: readonly string[]; fix?: string }) =>
  names.length > 0 && (
    <div className="mk low">
      <G n="low" />
      <span>
        {W.notVariables(names)}
        {fix && `. ${fix}`}
      </span>
    </div>
  );

/** onCopy: the claim page's Copy buttons and its "For your own mail" (none without it); plate: its border and fill. */
export function MailPlate({ mail, copied = null, onCopy, unknown = [], fix, plate = true }: { mail: Mail; copied?: string | null; onCopy?(what: string, text: string): void; unknown?: readonly string[]; fix?: string; plate?: boolean }) {
  const cp = (what: keyof typeof W.COPY_WHAT, text: string, cls = "") =>
    onCopy && (
      <button type="button" className={`tbtn cpy${cls}`} aria-label={W.copyName(W.COPY_WHAT[what])} onClick={() => onCopy(what, text)}>
        {copied === what ? W.MAIL.copied : what === "body" ? W.MAIL.body : W.MAIL.copy}
      </button>
    );
  const to = mail.to.join(", ");
  const cc = mail.cc.join(", ");
  return (
    <section className={plate ? "plate" : undefined} aria-labelledby="mail-h">
      <div className="ch">
        <h2 className="ttl" id="mail-h">
          {W.MAIL.title}
        </h2>
        {onCopy && <span className="fine">{W.MAIL.fine}</span>}
      </div>
      <dl className="mf">
        <div>
          <dt>{W.MAIL.to}</dt>
          <dd className="m">{to}</dd>
          {cp("to", to)}
        </div>
        {cc && (
          <div>
            <dt>{W.MAIL.cc}</dt>
            <dd className="m">{cc}</dd>
            {cp("cc", cc)}
          </div>
        )}
        <div>
          <dt>{W.MAIL.subject}</dt>
          <dd>{marked(mail.subject, unknown)}</dd>
          {cp("subject", mail.subject)}
        </div>
      </dl>
      <div className="mb">
        {cp("body", mail.body, " cb")}
        <p>{marked(mail.body, unknown)}</p>
      </div>
      <NotVariables names={unknown} fix={fix} />
    </section>
  );
}
