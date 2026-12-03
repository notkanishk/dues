import { describe, expect, it } from "vitest";
import { claimTotal, formatRupees, parseRupees } from "@/src/money/money";
import type { Mail } from "@/src/books/funds";
import { amountInWords, fillMail, fillTemplate } from "./claims";

// claims spec. Figures are hand-typed fictional amounts; people are cartoon characters.
const rs = (text: string) => parseRupees(text)!;

// claims "Total rounded up" (rounding itself: money.test.ts) and "Form and PDF generation": the amount in words.
describe("Claim totals", () => {
  it("Every Fund: lines summing to ₹410.40 total ₹411.00, in words without paise", () => {
    const total = claimTotal([rs("200.20"), rs("210.20")]);
    expect(formatRupees(total)).toBe("₹411.00");
    expect(amountInWords(total)).toBe("Rupees Four Hundred Eleven Only");
  });

  // Indian system (design §6 "amount in words (lakh / crore)"); hyphenated tens as in the fictional invoice fixture.
  it.each([
    ["0", "Rupees Zero Only"],
    ["1", "Rupees One Only"],
    ["19", "Rupees Nineteen Only"],
    ["20", "Rupees Twenty Only"],
    ["61", "Rupees Sixty-One Only"],
    ["100", "Rupees One Hundred Only"],
    ["105", "Rupees One Hundred Five Only"],
    ["2,361", "Rupees Two Thousand Three Hundred Sixty-One Only"],
    ["18,643", "Rupees Eighteen Thousand Six Hundred Forty-Three Only"],
    ["1,00,000", "Rupees One Lakh Only"],
    ["1,00,001", "Rupees One Lakh One Only"],
    ["12,34,567", "Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven Only"],
    ["99,99,999", "Rupees Ninety-Nine Lakh Ninety-Nine Thousand Nine Hundred Ninety-Nine Only"],
    ["1,00,00,000", "Rupees One Crore Only"],
    ["2,05,00,010", "Rupees Two Crore Five Lakh Ten Only"],
    ["1,23,45,67,890", "Rupees One Hundred Twenty-Three Crore Forty-Five Lakh Sixty-Seven Thousand Eight Hundred Ninety Only"],
  ])("₹%s reads %s", (rupees, words) => {
    expect(amountInWords(rs(rupees))).toBe(words);
  });

  it("refuses an amount with paise: only a rounded Claim total is put in words", () => {
    expect(() => amountInWords(rs("2,360.25"))).toThrow(RangeError);
  });

  it("refuses an amount below zero", () => {
    expect(() => amountInWords({ paise: -100, currency: "INR" })).toThrow(RangeError);
  });
});

// claims "The mail holds only what the Fund's template puts there"; FUNCTIONAL §2 Fund "mail".
describe("Fund templates", () => {
  const mail = (subject: string, body: string): Mail => ({ to: ["accounts@example.test"], cc: ["mickey@example.test"], subject, body });
  const claim = { claimant: "Dexter", claimName: "2026/November1", lines: [rs("1,180.25"), rs("1,000.00"), rs("180.00")] };

  it("Variables filled: name, bill count, total and the total in words", () => {
    const filled = fillMail(mail("Claim {claim_name}", "Claim {claim_name}: {bill_count} bills, {total} ({total_in_words})"), claim);
    expect(filled).toEqual({
      ok: true,
      mail: {
        to: ["accounts@example.test"],
        cc: ["mickey@example.test"],
        subject: "Claim 2026/November1",
        body: "Claim 2026/November1: 3 bills, ₹2,361.00 (Rupees Two Thousand Three Hundred Sixty-One Only)",
      },
    });
  });

  it("{claimant} is the Claimant", () => {
    expect(fillMail(mail("From {claimant}", "{claimant}, {claimant}"), claim)).toMatchObject({ ok: true, mail: { subject: "From Dexter", body: "Dexter, Dexter" } });
  });

  it("Nothing extra: a subject without variables comes out exactly as written, To and CC as the Fund has them", () => {
    expect(fillMail(mail("Contingency reimbursement", "Please find attached."), claim)).toEqual({ ok: true, mail: mail("Contingency reimbursement", "Please find attached.") });
  });

  it("An unknown variable refuses the fill and names it", () => {
    expect(fillMail(mail("Claim {claim_name} for {approver}", "{total} {Total} {approver}"), claim)).toEqual({ ok: false, unknown: ["approver", "Total"] });
  });

  it("Text in braces that is not a variable name is left alone", () => {
    expect(fillTemplate("{ } {} {a b}", {})).toEqual({ ok: true, text: "{ } {} {a b}" });
  });

  it.todo("{date_range}: format not decided (owner question)");
  it.todo("{purpose}: format not decided (owner question)");
  it.todo("Breakdown: when the body contains {breakdown}, it lists the Claim's lines grouped by Purpose (format not decided)");
  it.todo("No-bill line in the breakdown: a line from a no-bill Bill is marked \"no bill\"");
  it.todo("Edit before it is made: the Claimant changes a word in the draft body; the draft that is made carries the change and the Fund's template is unchanged");
  it.todo("Sample claim: a Fund's preview shows the form and the mail side by side, filled from a sample claim");
  it.todo("Use my last claim: the preview is filled from the Claimant's last Claim of that Fund");
  it.todo("Snapshot keeps past Claims: a Fund's mail template edited after a Claim was filed; the filed Claim still shows the version it used");
  it.todo("My version: a Claimant's personal version of the mail is used for their Claims only; other Claimants use the team version");
});
