// Every string of the Finished page (finished spec 23 Dec, word sheet section 7, by row). Existing words are imported from
// where they live; the rest are new and pending the owner's yes. Plain words: "bill", never "invoice".
import { amountPart, type Line, NOTHING, refPart } from "../_home/words";
import type { Money } from "@/src/money/money";

export { DUES, ACCOUNT, SIGN_OUT, FINISHED, FINISHED_FINE, sentFrom } from "../_home/words";
export { BACK_HOME } from "../payments/[ref]/words";
export { more } from "../claims/[id]/words";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** A business date's parts: "9", "Dec", "9 Dec 2026", "December 2026". */
export const dateParts = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return { day: String(d), mon: MON[m - 1]!, long: `${d} ${MON[m - 1]} ${y}`, month: `${MONTH[m - 1]} ${y}`, monthName: MONTH[m - 1]!, year: String(y) };
};

// ---- Head (rows 4 to 14) ----
export const FIELD = "Search finished payments and claims";
export const PLACEHOLDER = "e.g. E-213, Solder, 4870";
export const CLEAR = "Clear search";
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const both = (claims: number, payments: number) => [claims && count(claims, "claim"), payments && count(payments, "payment")].filter(Boolean).join(" and ");
export const atRest = (claims: number, payments: number) => `${both(claims, payments)}. ${NOTHING}`;
export const found = (claims: number, payments: number) => `${both(claims, payments)} ${claims + payments === 1 ? "matches" : "match"}.`;
export const noMatch = (q: string) => `Nothing finished matches "${q}". Payments and claims still going are on Home.`;
export const NONE_YET = `Nothing is finished yet. ${NOTHING}`;
export const NONE_YET_SUB = ["A payment shows here once its money is received or you close it.", "A claim shows here once its money is received."];

// ---- Claims (rows 15 to 20) ----
export const CLAIMS = "Claims";
export const CLAIMS_SORT = "By the day the money came";
export const CLAIMS_EMPTY = "No claim's money has come yet.";
export const CLAIMS_NONE = "No claim matches.";
/** The first sentence of the claim page's short line (app/claims/[id]/words.ts short). */
export const less = (received: Money, total: Money): Line => [amountPart({ ...total, paise: total.paise - received.paise }), " less than the ", amountPart(total), " you claimed."];

// ---- Payments (rows 21 to 29) ----
export const PAYMENTS = "Payments";
export const PAYMENTS_SORT = "By the day you paid";
export const PAYMENTS_EMPTY = "No payment is finished yet.";
export const PAYMENTS_NONE = "No payment matches.";
export const NO_DATE = "No date";
export const STATE = {
  received: "Money received",
  nothingLeft: "Nothing left to claim",
  paid_back: "Closed, you were paid back",
  duplicate: "Closed, same as another payment",
  written_off: "Closed, the rest not claimed",
} as const;

// ---- Read aloud (rows 30, 31) ----
export const paidOn = (long: string) => `Paid ${long}`;
export const receivedOn = (long: string) => `Money received ${long}`;
/** "Payment E-213, " before its name; "Payment " alone when the title is the number. */
export const PAYMENT_SPOKEN = (ref: string | null) => (ref ? `Payment ${ref}, ` : "Payment ");
export const CLAIM_SPOKEN = "Claim ";

// ---- Why a row matched (row 32) ----
export const MATCHES = "Matches ";
export const AND = " and ";
export const why = {
  bill: (ref: string): Line => ["bill ", refPart(ref)],
  onClaim: (ref: string): Line => ["bill ", refPart(ref), " on this claim"],
  billNo: (ref: string, no: string): Line => ["bill ", refPart(ref), ", No. ", refPart(no)],
  /** The shop, or the bill's description (the spec's shop form, said the same way). */
  billText: (ref: string, text: string): Line => ["bill ", refPart(ref), `: ${text}`],
  billAmount: (ref: string, amount: string): Line => ["bill ", refPart(ref), ", ", { a: amount }],
  fund: (name: string): Line => [`Claim from: ${name}`],
  paidTo: (name: string): Line => [`Paid to: ${name}`],
};
