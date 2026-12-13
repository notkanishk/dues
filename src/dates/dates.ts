// Dates as printed or typed, read to ISO "YYYY-MM-DD": shared by the review screen and the Ledger import (Books).
// A numeric date is always day first (Indian bills); the import refuses a file that writes month first (ledger-import.ts).

export const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const p2 = (n: number | string) => String(n).padStart(2, "0");

/** A printed date ("14-Nov-2026", "06/11/2026", "21.11.2026") as ISO; null if it is not a date (comp 479-482). */
export function parseDateText(raw: string): string | null {
  const t = raw.trim();
  let m = /^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ,]*(\d{4})$/.exec(t);
  if (m) {
    const i = MONTHS_LONG.findIndex((x) => x.toLowerCase().startsWith(m![2].slice(0, 3).toLowerCase()));
    if (i >= 0) return validIso(`${m[3]}-${p2(i + 1)}-${p2(m[1])}`);
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t);
  if (m) return validIso(`${m[3].length === 2 ? `20${m[3]}` : m[3]}-${p2(m[2])}-${p2(m[1])}`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return validIso(t);
  return null;
}
export const validIso = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
};
