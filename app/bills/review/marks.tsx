// State glyphs, the bar's marks and the wordmark (comp 975-988). State is a glyph and its words: violet never marks a
// state, and there is no green. All are decorative; the words beside them carry the meaning.
import Link from "next/link";
import type { Disp } from "@/src/review/state";
import * as W from "./words";

const GL: Record<Disp, React.ReactNode> = {
  located: <rect x="2" y="4" width="12" height="8" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  check: (
    <>
      <path d="M8 1.5 14.5 8 8 14.5 1.5 8Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <text x="8" y="11.2" textAnchor="middle" fontSize="9" fontWeight="700" fill="currentColor">
        ?
      </text>
    </>
  ),
  unlocated: <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="1.4 2.6" strokeLinecap="round" />,
  missing: (
    <>
      <rect x="1.5" y="4.5" width="13" height="7" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="1.4 2.4" strokeLinecap="round" />
      <path d="M5.5 8h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  conflict: (
    <>
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5 6.6h6M5 9.4h6M9.6 4.6l-3.2 6.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" fill="none" />
    </>
  ),
  confirmed: <path d="M3 8.6 6.6 12 13 4.6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />,
};
export const Glyph = ({ ds }: { ds: Disp }) => (
  <svg className={`g s-${ds}`} viewBox="0 0 16 16" aria-hidden="true">
    {GL[ds]}
  </svg>
);

/** The Bill limit's warning triangle. Not a `Disp`: the limit is not a field state. */
export const LimitGlyph = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 2.4 14.4 13.4H1.6Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8 6.8v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="8" cy="11.7" r=".9" fill="currentColor" />
  </svg>
);

/** The bar's mark for a Bill: a disc confirmed, a ring ready, a diamond with things to check. */
export function Mark({ kind }: { kind: "confirmed" | "review" | "stops" }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      {kind === "confirmed" ? (
        <circle cx="6" cy="6" r="4.5" fill="currentColor" />
      ) : kind === "review" ? (
        <circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      ) : (
        <path d="M6 1 11 6 6 11 1 6Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      )}
    </svg>
  );
}

/** "Dues" as the app bar sets it (Q21), and the way Home. The bar's name is still the hidden h1. */
export const Brand = () => (
  <Link href="/" className="brand" aria-label={W.BAR.home}>
    <svg viewBox="7 5 19 22" width="13" height="15" aria-hidden="true">
      <defs>
        <linearGradient id="dfade" gradientUnits="userSpaceOnUse" x1="21.9" y1="7.4" x2="25.9" y2="14.6">
          <stop offset="0" style={{ stopColor: "var(--ink)" }} />
          <stop offset="1" style={{ stopColor: "var(--lit)" }} />
        </linearGradient>
      </defs>
      <path style={{ fill: "var(--ink)" }} d="M7 5H15.5V9H11V25H7Z" />
      <path style={{ fill: "var(--lit)" }} d="M12 23H15.5V27H12Z" />
      <path fill="url(#dfade)" d="M15 5A11 11 0 0 1 15 27V23A7 7 0 0 0 15 9Z" />
    </svg>
    ues
  </Link>
);

export const Arrow = () => (
  <svg className="ar" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 8h9.5M9 4.5 12.5 8 9 11.5" />
  </svg>
);
