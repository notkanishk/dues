import { describe, expect, it } from "vitest";
import type { Money } from "../money/money";
import type { RawExtraction } from "./extractor";
import type { Field, Located } from "./locator";
import {
  defaultValidatorConfig, validate, ValidatorConfig, validatorsFrom, validators,
  type Proposal, type ReadingView, type Signal,
} from "./validators";

// Validators (design §3a, task 3.2i): named pure functions (proposal, readings, located) → Signal, one table each.

type Invoice = RawExtraction["invoices"][number];
const rupees = (paise: number): Money => ({ paise, currency: "INR" });
const proposal = (fields: Partial<Invoice> = {}, total: Money | null = rupees(433100), date: string | null = "2026-11-12"): Proposal => ({
  invoice: {
    kind: "tax_invoice", vendor_name: "Courage Hardware", vendor_gstin: null, bill_number: null, bill_number_label: null,
    bill_date: null, bill_date_label: null, grand_total: null, grand_total_label: null, ...fields,
  },
  total, date,
});
const boxed = (exact: boolean): Located =>
  ({ status: "located", exact, labelled: true, boxes: [{ page: 0, quad: [[0, 0], [1, 0], [1, 1], [0, 1]] }], source: { name: "canned", model: "cartoon", version: "1" } });
const box = boxed(true), fuzzy = boxed(false);
const no: Located = { status: "not_located" };
const located = (found: Partial<Record<Field, Located>> = {}): Record<Field, Located> =>
  ({ grand_total: no, bill_date: no, bill_number: no, vendor_gstin: no, ...found });
const reading = (family: string, paise: number | null): ReadingView => ({ family, proposal: proposal({}, paise === null ? null : rupees(paise)) });

describe("grounded-in-text", () => {
  const grounded = validators["grounded-in-text"];
  it.each<[string, Proposal, Record<Field, Located>, Signal]>([
    ["each printed value found on the page passes; one not found fails",
      proposal({ grand_total: "4,331.00", bill_number: "CRG-42", bill_date: "12 Nov 2026" }),
      located({ grand_total: box, bill_number: box }), { grand_total: "pass", bill_number: "pass", bill_date: "fail" }],
    ["a field with no value says nothing", proposal(), located(), {}],
    ["a total of zero is plausibility's to judge, not grounding's", proposal({ grand_total: "0.00" }, rupees(0)), located({ grand_total: box }), { grand_total: "pass" }],
    ["a value located only fuzzily is not grounded: DL-123457 read, DL-123456 printed",
      proposal({ bill_number: "DL-123457", vendor_gstin: "29ABCDE1234F1ZW" }), located({ bill_number: fuzzy, vendor_gstin: fuzzy }),
      { bill_number: "fail", vendor_gstin: "fail" }],
    ["an ambiguous numeric date does not count as grounded", proposal({ bill_date: "03/04/2026" }), located({ bill_date: box }), { bill_date: "fail" }],
    ["a numeric date with a day over 12 is not ambiguous", proposal({ bill_date: "13/04/2026" }), located({ bill_date: box }), { bill_date: "pass" }],
    ["a date with the same day and month is not ambiguous", proposal({ bill_date: "04.04.2026" }), located({ bill_date: box }), { bill_date: "pass" }],
    ["GSTIN", proposal({ vendor_gstin: "29ABCDE1234F1ZW" }), located(), { vendor_gstin: "fail" }],
    ["a printed total with no converted total is not grounded, even when located",
      proposal({ grand_total: "4,331.00" }, null), located({ grand_total: box }), { grand_total: "fail" }],
  ])("%s", (_, p, l, expected) => {
    expect(grounded(p, [], l)).toEqual(expected);
  });
  it.todo('label risk: "a bill number carries label risk (a \'Reference Number\' read as the bill number)" (design §3, grounding rules); how it is judged is not in the design; owner to decide');
});

describe("gstin-check-digit", () => {
  // Worked by hand: 29ABCDE1234F1Z with characters 0-9 then A=10 … Z=35, weights 1, 2, 1, 2 … from the left;
  // each product adds its base-36 digits: 2, 18, 10, 22, 12, 26, 14, 2, 2, 6, 4, 30, 1, and Z: 35 x 2 = 70 = 1·36 + 34
  // adds 35. Sum 184; 184 mod 36 = 4; check (36 − 4) mod 36 = 32 = W.
  const gstin = validators["gstin-check-digit"];
  it.each<[string, string | null, Signal]>([
    ["a right check character passes", "29ABCDE1234F1ZW", { vendor_gstin: "pass" }],
    ["printed with spaces and in lower case", "29 abcde 1234 f1zw", { vendor_gstin: "pass" }],
    ["a wrong check character fails", "29ABCDE1234F1ZV", { vendor_gstin: "fail" }],
    ["one character misread fails", "29ABCDE1284F1ZW", { vendor_gstin: "fail" }],
    ["not 15 characters fails", "29ABCDE1234F1Z", { vendor_gstin: "fail" }],
    ["no GSTIN says nothing", null, {}],
  ])("%s", (_, value, expected) => {
    expect(gstin(proposal({ vendor_gstin: value }), [], located())).toEqual(expected);
  });
});

describe("upi-reference", () => {
  // On a Payment proof the bill number is the UPI reference (Bill review UX design, Payment proof).
  const upi = validators["upi-reference"];
  it.each<[string, Partial<Invoice>, Signal]>([
    ["12 digits pass", { kind: "payment_confirmation", bill_number: "634512789012" }, { bill_number: "pass" }],
    ["printed in groups", { kind: "payment_confirmation", bill_number: "6345 1278 9012" }, { bill_number: "pass" }],
    ["11 digits fail", { kind: "payment_confirmation", bill_number: "63451278901" }, { bill_number: "fail" }],
    ["a letter fails", { kind: "payment_confirmation", bill_number: "63451278901O" }, { bill_number: "fail" }],
    ["not a payment confirmation says nothing", { kind: "tax_invoice", bill_number: "CRG-42" }, {}],
    ["no number says nothing", { kind: "payment_confirmation", bill_number: null }, {}],
  ])("%s", (_, fields, expected) => {
    expect(upi(proposal(fields), [], located())).toEqual(expected);
  });
});

describe("cross-family-agreement", () => {
  // Raises confidence on a printed bill's total when readers of different model families read the same total.
  const agree = validators["cross-family-agreement"];
  it.each<[string, Proposal, ReadingView[], Signal]>([
    ["two families, same total", proposal(), [reading("claude", 433100), reading("glm", 433100)], { grand_total: "pass" }],
    ["one family twice is one vote", proposal(), [reading("claude", 433100), reading("claude", 433100)], {}],
    ["two families, different totals", proposal(), [reading("claude", 433100), reading("glm", 433000)], {}],
    ["they agree on a total other than the proposal's", proposal(), [reading("claude", 99), reading("glm", 99)], {}],
    ["never on a handwritten bill", proposal({ kind: "handwritten_bill" }), [reading("claude", 433100), reading("glm", 433100)], {}],
    ["one reading", proposal(), [reading("claude", 433100)], {}],
    ["no total", proposal({}, null), [reading("claude", null), reading("glm", null)], {}],
  ])("%s", (_, p, readings, expected) => {
    expect(agree(p, readings, located())).toEqual(expected);
  });
});

describe("plausibility", () => {
  const plausible = validators.plausibility;
  it.each<[string, Proposal, Signal]>([
    ["a total above zero and a real date", proposal(), { grand_total: "pass", bill_date: "pass" }],
    ["a total of zero", proposal({}, rupees(0)), { grand_total: "fail", bill_date: "pass" }],
    ["a negative total", proposal({}, rupees(-100)), { grand_total: "fail", bill_date: "pass" }],
    ["a day that does not exist", proposal({}, rupees(100), "2026-02-30"), { grand_total: "pass", bill_date: "fail" }],
    ["nothing to judge", proposal({}, null, null), {}],
  ])("%s", (_, p, expected) => {
    expect(plausible(p, [], located())).toEqual(expected);
  });
  it.todo("date bounds (how far in the future or past is implausible): not in the design; owner to decide");
});

describe("arithmetic", () => {
  it.todo("subtotal + tax = total: RawExtraction (contract 2, frozen) has no subtotal or tax field to check; owner to decide");
});

describe("the configured list", () => {
  const p = proposal({ vendor_gstin: "29ABCDE1234F1ZV", grand_total: "4,331.00" });
  const readings = [reading("claude", 433100), reading("glm", 433100)];
  const l = located({ grand_total: box, vendor_gstin: box });

  it("runs every validator by default, each signal under its name", () => {
    expect(validate(validatorsFrom(defaultValidatorConfig), p, readings, l)).toEqual({
      "grounded-in-text": { grand_total: "pass", vendor_gstin: "pass" },
      "gstin-check-digit": { vendor_gstin: "fail" },
      "upi-reference": {},
      "cross-family-agreement": { grand_total: "pass" },
      plausibility: { grand_total: "pass", bill_date: "pass" },
    });
  });

  it("config removes one, and adds it back", () => {
    const without = ValidatorConfig.parse(["grounded-in-text", "plausibility"]);
    expect(Object.keys(validate(validatorsFrom(without), p, readings, l))).toEqual(["grounded-in-text", "plausibility"]);
    const withGstin = ValidatorConfig.parse([...without, "gstin-check-digit"]);
    expect(validate(validatorsFrom(withGstin), p, readings, l)["gstin-check-digit"]).toEqual({ vendor_gstin: "fail" });
  });

  it("rejects a validator that does not exist", () => {
    expect(ValidatorConfig.safeParse(["grounded-in-text", "astrology"]).success).toBe(false);
  });

  it("rejects a validator named twice", () => {
    expect(ValidatorConfig.safeParse(["plausibility", "grounded-in-text", "plausibility"]).success).toBe(false);
  });
});
