// The Docket (Q4; round 4, 2 · Milled). Its look is the one ".review .dk" block in review.css. Slice A ships it not yet
// a control (S4), because the Claim screen does not exist: Milled's outline, focusable, named by its two lines, and it
// does nothing. Never an empty pocket in its place: the pocket and its key come with the live plate.
import * as W from "./words";

export function Docket({ ready }: { ready: number }) {
  return (
    <>
      <button type="button" className="dk" aria-disabled="true">
        <span className="dk-x">
          <span className="dk-t">{W.END.claim}</span>
          <span className="dk-c">{W.END.ready(ready)}</span>
        </span>
      </button>
      <p className="dk-n">{W.END.nothing}</p>
    </>
  );
}
