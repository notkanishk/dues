// The duplicate guard's number rules (duplicate-guard "Block rules", "Warn rules", "No match"): pure, one pair at a time.

/** A Bill's seller as written: its GSTIN and its name, either unknown (null or absent). */
export type Seller = { readonly gstin?: string | null; readonly vendor?: string | null };
/** A Bill or Ledger line as the number rules see it. seller: null when unknown (as on old Ledger lines). */
export type BillSeen = { readonly billNo: string | null; readonly paise: number; readonly seller: Seller | null };
export type BillNoMatch = "block" | "warn" | "none";

/**
 * The characters a Bill number ignores, as the inside of a regex bracket expression that JavaScript and Postgres read
 * alike: every space JavaScript's \s matches (NBSP, U+202F and U+FEFF among them), the separators / . _ # and -, and the
 * dashes U+2010 to U+2015. One list for normaliseBillNo, billSeller and the bills_on_claim_number constraint (as migration 0045 last defined it).
 */
export const BILL_NO_IGNORED = String.raw`\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff/._#\u2010-\u2015-`;
const IGNORED = new RegExp(`[${BILL_NO_IGNORED}]`, "g");
/**
 * A Bill number with case and the ignored characters dropped. ponytail: case is folded by toLowerCase here and lower() in
 * the index, which agree on ASCII letters only; Bill numbers are ASCII in practice.
 */
export const normaliseBillNo = (billNo: string) => billNo.toLowerCase().replace(IGNORED, "");

// OCR look-alikes read as one: O and 0; I, l and 1; S and 5; B and 8; Z and 2.
const LOOK_ALIKE: Record<string, string> = { i: "1", l: "1", s: "5", b: "8", z: "2" };
/** Each run of digits without its leading zeros. */
const dropZeros = (s: string) => s.replace(/(^|\D)0+(?=\d)/g, "$1");
/**
 * Look-alikes read as digits. O reads as 0 only where it touches a digit and no letter (B0O8, 10O): a real O beside a
 * letter, as in PO-1, SO42 or INVO5, stays a letter.
 */
const asDigits = (s: string) =>
  s
    .replace(/o+/g, (os, at: number) => {
      const [before, after] = [s[at - 1] ?? "", s[at + os.length] ?? ""];
      const touches = /\d/.test(before + after) && !/[a-z]/.test(before + after);
      return touches ? "0".repeat(os.length) : os;
    })
    .replace(/[ilsbz]/g, (c) => LOOK_ALIKE[c]!);
/**
 * The forms a normalised number may stand for: as is, zeros dropped, look-alikes read as digits, and both, in either
 * order, since each order finds pairs the other misses (I0042 and 10042 meet only reading first, SI0042 and SI42 only
 * dropping first).
 */
const forms = (normal: string) => {
  const [zeros, digits] = [dropZeros(normal), asDigits(normal)];
  return new Set([normal, zeros, digits, dropZeros(digits), asDigits(zeros)]);
};
/** Every form a Bill number may stand for (none for no number): two numbers meet only if they share one. */
export const billNoForms = (billNo: string | null): ReadonlySet<string> => {
  const normal = normaliseBillNo(billNo ?? "");
  return normal ? forms(normal) : new Set();
};
const meet = (na: string, nb: string) => {
  const fb = forms(nb);
  return [...forms(na)].some((f) => fb.has(f));
};

// Words a vendor's name may carry or drop without naming another vendor. A name of these words only is no name (owner
// A2, 14 Dec 2026). Migration 0045, which last defined bills_on_claim_number, holds a copy, which bill-numbers.test.ts checks.
export const SUFFIXES = new Set(["pvt", "private", "ltd", "limited", "llp", "inc", "co", "company", "and", "the"]);
/** A vendor's name as compared: lower case, letters and digits only, the SUFFIXES words dropped, no spaces. */
export const vendorKey = (vendor: string) =>
  vendor
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !SUFFIXES.has(w))
    .join("");
/** A seller's fact read as a Bill number is; "" when unknown, as is a vendor of SUFFIXES words only. */
const fact = (seller: Seller | null, f: "gstin" | "vendor") => {
  const value = seller?.[f] ?? "";
  return f === "vendor" && !vendorKey(value) ? "" : normaliseBillNo(value);
};

/**
 * Who sold a Bill as the bills_on_claim_number constraint (as migration 0045 last defined it) reads it: its GSTIN, else its vendor, each read
 * as a Bill number is; null when neither is known (a vendor of SUFFIXES words only is not known). The constraint is a
 * looser backstop than the guard (design D5): a GSTIN on one side and only a name on the other are two sellers to it,
 * though maySameSeller may find them one. Its test checks the guard blocks whatever the constraint refuses.
 */
export const billSeller = (seller: Seller) => fact(seller, "gstin") || fact(seller, "vendor") || null;

/**
 * duplicate-guard "Block rules": "the seller is the same (by GSTIN or name), or unknown on either side". Two sellers are
 * known different only when a fact known on both sides differs (two GSTINs, or two names, each read as a Bill number is)
 * and no fact known on both sides is the same; anything else may be one seller. A name of SUFFIXES words only is unknown.
 */
export function maySameSeller(a: Seller | null, b: Seller | null) {
  const known = (["gstin", "vendor"] as const)
    .map((f) => [fact(a, f), fact(b, f)])
    .filter(([x, y]) => x && y);
  return !known.length || known.some(([x, y]) => x === y);
}

/**
 * Whether two Bills are the same Bill by number: "block" only when near certain, "warn" when it may be, else "none".
 * ponytail: the financial year needs no rule of its own: it is read from the number only, and two numbers whose years
 * differ never match, strictly or loosely. The ±7-day rule for Bills with no number is not here (no number to compare).
 */
export function compareBills(a: BillSeen, b: BillSeen): BillNoMatch {
  const [na, nb] = [normaliseBillNo(a.billNo ?? ""), normaliseBillNo(b.billNo ?? "")];
  if (!na || !nb) return "none"; // an empty number, or one of separators only, is no number
  const sameSeller = maySameSeller(a.seller, b.seller);
  if (na === nb) {
    if (a.paise === b.paise) return na.length < 4 ? "warn" : sameSeller ? "block" : "warn"; // two known sellers: owner, 10 Dec 2026
    return sameSeller ? "warn" : "none"; // a revised invoice or credit note
  }
  if (meet(na, nb)) return sameSeller ? "warn" : "none";
  return "none";
}

/** An Amazon pick's order and shipment, as picked; null when unknown. */
export type ShipmentSeen = { readonly order: string | null; readonly shipment: string | null };

/**
 * duplicate-guard "Block rules": the same Amazon order and shipment already tracked blocks. Both are compared as Bill
 * numbers are (case, spaces and separators ignored); an order or shipment unknown on either side never blocks, as
 * blocking wrongly is worse than warning.
 */
// ponytail: the rule alone. No Amazon pick (W5) stores an order or shipment yet; the pick's command calls this when it does.
export function sameShipment(a: ShipmentSeen, b: ShipmentSeen): boolean {
  const key = ({ order, shipment }: ShipmentSeen) => {
    const [o, s] = [normaliseBillNo(order ?? ""), normaliseBillNo(shipment ?? "")];
    return o && s ? `${o} ${s}` : null;
  };
  const ka = key(a);
  return ka !== null && ka === key(b);
}
