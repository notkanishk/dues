import { z } from "zod";
import type { Money } from "../money/money";
import type { RawExtraction } from "./extractor";
import type { Field, Located } from "./locator";

// Validators (design §3a): named pure functions (proposal, readings, located) → Signal, run as a configured list.
// A Signal says pass or fail per field it has a view on and is silent on the rest; confidence is the fold's (3.2b).

/** The fold's proposal for one invoice: the invoice as printed, and the values Intake converted from it. */
export type Proposal = { invoice: RawExtraction["invoices"][number]; total: Money | null; date: string | null /* ISO yyyy-mm-dd */ };
/** One Reading of the same invoice, converted, with its reader's model family (as the fold counts votes). */
export type ReadingView = { family: string; proposal: Proposal };
export type Signal = Partial<Record<Field, "pass" | "fail">>;
export type Validator = (proposal: Proposal, readings: readonly ReadingView[], located: Record<Field, Located>) => Signal;

const verdict = (ok: boolean): "pass" | "fail" => (ok ? "pass" : "fail");

/** dd/mm or mm/dd with both parts 12 or under and different: it could be either date. */
const ambiguousDate = (printed: string) => {
  const m = /^\s*(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*\d{2,4}\s*$/.exec(printed);
  return !!m && Number(m[1]) <= 12 && Number(m[2]) <= 12 && Number(m[1]) !== Number(m[2]);
};

const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** GSTIN check character: base-36 values weighted 1, 2, 1, 2 … from the left, each product's base-36 digits summed. */
function gstinValid(gstin: string) {
  if (!/^\d{2}[0-9A-Z]{13}$/.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(gstin[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

/** A yyyy-mm-dd that is a real day. */
export const validDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

const all = {
  /**
   * Each printed value is found on the page exactly as read (the Locator; a fuzzy match is not grounded); an ambiguous
   * numeric date never counts, nor a printed total with no converted total. A total above zero is plausibility's.
   */
  "grounded-in-text": ({ invoice, total }, _, located) => {
    const signal: Signal = {};
    for (const field of ["grand_total", "bill_date", "bill_number", "vendor_gstin"] as const) {
      if (invoice[field] === null) continue;
      const found = located[field];
      signal[field] = verdict(found.status === "located" && found.exact);
    }
    if (signal.grand_total && total === null) signal.grand_total = "fail"; // a total that did not convert is not grounded
    if (signal.bill_date && ambiguousDate(invoice.bill_date!)) signal.bill_date = "fail";
    return signal;
  },

  "gstin-check-digit": ({ invoice }) =>
    invoice.vendor_gstin === null ? {} : { vendor_gstin: verdict(gstinValid(invoice.vendor_gstin.replace(/\s/g, "").toUpperCase())) },

  /** On a Payment proof the bill number is the UPI reference: 12 digits. */
  "upi-reference": ({ invoice }) =>
    invoice.kind !== "payment_confirmation" || invoice.bill_number === null ? {} : { bill_number: verdict(/^\d{12}$/.test(invoice.bill_number.replace(/\s/g, ""))) },

  /** Readers of two model families read the proposal's total, on a printed bill. Agreement only adds; it never fails. */
  "cross-family-agreement": ({ invoice, total }, readings) => {
    if (invoice.kind === "handwritten_bill" || total === null) return {};
    const families = new Set(readings.filter((r) => r.proposal.total?.paise === total.paise).map((r) => r.family));
    return families.size >= 2 ? { grand_total: "pass" } : {};
  },

  /** A total above zero; a date that exists. */
  plausibility: ({ total, date }) => ({
    ...(total && { grand_total: verdict(total.paise > 0) }),
    ...(date && { bill_date: verdict(validDate(date)) }),
  }),
} satisfies Record<string, Validator>;

export type ValidatorName = keyof typeof all;
export const validators: Record<ValidatorName, Validator> = all;
const names = Object.keys(validators) as [ValidatorName, ...ValidatorName[]];

/** `validators`: which to run, by name, in order, each once. */
export const ValidatorConfig = z.array(z.enum(names)).refine((list) => new Set(list).size === list.length, "a validator is named twice");
export type ValidatorConfig = z.infer<typeof ValidatorConfig>;
export const defaultValidatorConfig: ValidatorConfig = names;

export const validatorsFrom = (config: ValidatorConfig): [ValidatorName, Validator][] => config.map((name) => [name, validators[name]]);

/** Runs the list; each Signal under its validator's name. */
export const validate = (list: readonly [ValidatorName, Validator][], proposal: Proposal, readings: readonly ReadingView[], located: Record<Field, Located>) =>
  Object.fromEntries(list.map(([name, run]) => [name, run(proposal, readings, located)])) as Partial<Record<ValidatorName, Signal>>;
