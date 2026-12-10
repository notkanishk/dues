"use client";

// The batch would not load (build spec, States): a full-screen message and a retry, in Q6's words. Never the error's
// own text: it can carry a host or a query.
import "./review.css";
import * as W from "./words";

export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <div className="review">
      <main className="fail">
        <h1>{W.STATUS.loadFailed}</h1>
        <button type="button" className="btn pri" onClick={() => retry()}>
          {W.STATUS.tryAgain}
        </button>
      </main>
    </div>
  );
}
