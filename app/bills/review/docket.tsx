// The Docket (Q4; round 4, option 1 · Capsule, pending the owner's pick between options 1 to 3). Its look is the one
// ".review .dk" block in review.css; a pick touches only that block and this file. Slice A ships it not yet a control,
// because the Claim screen does not exist: focusable, named by its two lines, and it does nothing.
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
