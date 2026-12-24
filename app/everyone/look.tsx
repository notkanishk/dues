"use client";

// The parts the Everyone page shares with its look pages and its "Not an admin" page (everyone spec 25 Dec): the bar, the look
// plate, the refusal. Client components, as Home's parts they use are: the server pages render them as components only.
import { Defs, Foot, G, initials, Mark } from "@/app/_home/home";
import * as W from "./words";

/** The bar, as Finished's: the mark and "Dues" as one link to Home, the admin's account at the right. */
export const Bar = ({ name, children }: { name: string; children?: React.ReactNode }) => (
  <header className="bar">
    <a className="brand" href="/" aria-label={W.BACK_HOME}>
      <Mark />
      <span className="ttl18">{W.DUES}</span>
    </a>
    <span className="sp" />
    {children}
    <button type="button" className="av" aria-label={W.ACCOUNT(name)} popoverTarget="acct">
      {initials(name)}
    </button>
    <div className="acct" id="acct" popover="auto">
      <p>{name}</p>
      <form action="/auth/sign-out" method="post">
        <button type="submit" className="btn out sm">
          {W.SIGN_OUT}
        </button>
      </form>
    </div>
  </header>
);

/** A sentence per piece: a line breaks at a full stop before it breaks inside one. */
export const Sentences = ({ s }: { s: readonly string[] }) => (
  <>
    {s.map((x, i) => (
      <span key={i}>
        {i ? " " : ""}
        <span className="s">{x}</span>
      </span>
    ))}
  </>
);

/** First in a look's head: whose it is, that nothing can be changed, and that Dues recorded the look (word sheet 64, 65). */
export const LookPlate = ({ whose, name }: { whose: string; name: string }) => (
  <div className="plate lk">
    <div className="pr">
      <span className="pav" aria-hidden="true">
        {initials(name)}
      </span>
      <div>
        <p className="l1">{whose}</p>
        <p className="l2 sen2">
          <Sentences s={W.LOOK.looking} />
        </p>
        <p className="l2">{W.LOOK.recorded}</p>
      </div>
    </div>
  </div>
);

/** Not an admin (state "denied"): whose page it is and where theirs are; no list, no count, no name but their own. */
export const Denied = ({ name }: { name: string }) => (
  <div className="home evr">
    <Defs />
    <div className="page">
      <Bar name={name} />
      <section className="hero nofld" aria-labelledby="t">
        <div className="hdr s1">
          <G n="over" c="c-i2" />
          <h1 className="hd" id="t">
            {W.DENIED}
          </h1>
        </div>
        <p className="sen">{W.OWN_ON_HOME}</p>
      </section>
      <Foot home />
    </div>
  </div>
);
