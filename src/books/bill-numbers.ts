// The duplicate guard's number rules (duplicate-guard "Block rules", "Warn rules", "No match"): pure, one pair at a time.

/** A Bill or Ledger line as the number rules see it. seller: GSTIN or name; null when unknown (as on old Ledger lines). */
export type BillSeen = { readonly billNo: string | null; readonly paise: number; readonly seller: string | null };
export type BillNoMatch = "block" | "warn" | "none";

/** A Bill number with case, spaces and the separators - / . _ # ignored. */
export const normaliseBillNo = (billNo: string) => billNo.toLowerCase().replace(/[\s\-/._#]/g, "");

// OCR look-alikes read as one: O and 0 (in loose); I, l and 1; S and 5; B and 8; Z and 2.
const LOOK_ALIKE: Record<string, string> = { i: "1", l: "1", s: "5", b: "8", z: "2" };
/**
 * The number once each run of digits loses its leading zeros and look-alikes read as one, in that order, so a
 * letter read as a digit (SI0042 → 510042) never shields the zeros after it. O is read as 0 before the zeros go,
 * since it stands for a zero: B0O8 and B008 still meet.
 */
const loose = (billNo: string) =>
  normaliseBillNo(billNo)
    .replace(/o/g, "0")
    .replace(/(^|\D)0+(?=\d)/g, "$1")
    .replace(/[ilsbz]/g, (c) => LOOK_ALIKE[c]!);

const sellerOf = (s: string | null) => s?.trim().toLowerCase() || null;

/**
 * Whether two Bills are the same Bill by number: "block" only when near certain, "warn" when it may be, else "none".
 * ponytail: the financial year needs no rule of its own: it is read from the number only, and two numbers whose years
 * differ never match, strictly or loosely. The ±7-day rule for Bills with no number is not here (no number to compare).
 */
export function compareBills(a: BillSeen, b: BillSeen): BillNoMatch {
  if (a.billNo === null || b.billNo === null) return "none";
  const [sa, sb] = [sellerOf(a.seller), sellerOf(b.seller)];
  const sameSeller = !sa || !sb || sa === sb; // unknown on either side counts as the same
  const number = normaliseBillNo(a.billNo);
  if (number === normaliseBillNo(b.billNo)) {
    if (a.paise === b.paise) return number.length < 4 ? "warn" : sameSeller ? "block" : "warn"; // two known sellers: owner, 10 Dec 2026
    return sameSeller ? "warn" : "none"; // a revised invoice or credit note
  }
  if (loose(a.billNo) === loose(b.billNo)) return sameSeller ? "warn" : "none";
  return "none";
}
