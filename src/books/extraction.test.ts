import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claims } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { fold, type Confirmed, type Reading } from "@/src/reading/fold";
import { type Actor, BILL_FIELDS, type ReviseExtraction } from "./core";

// Readings fold into a Bill (task 3.2b; document-intake "Readings and proposals", "Late Reading never overwrites") through
// Books' Interface against a real Postgres. Fictional shops; fresh Claimants in every test.

const NOW = new Date("2026-11-20T10:00:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
let nextPaperlessId = 800_000_000 + Math.floor(Math.random() * 100_000_000);

/** A Claimant's ₹1,180.00 shop Expense whose Bill has its Invoice document, read as `intake` and as the Claimant. */
async function billWithDocument() {
  const claimantId = randomUUID();
  const mickey: Actor = { claimantId, roles: ["claimant"], via: "session" };
  const intake: Actor = { claimantId, roles: ["claimant"], via: "intake" };
  const [logged, added] = ok(
    await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(118000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Stepper drivers" }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
  // no command attaches a document to a Bill logged by hand: the link and kind go in directly
  await db.update(bills).set({ paperlessId: nextPaperlessId++, kind: "invoice" }).where(eq(bills.id, added.billId));
  const bill = async () => {
    const read = await books.expense(mickey, logged.expenseId);
    if (!read.ok) throw new Error("expected the Expense");
    return read.expense.bills[0]!;
  };
  return { mickey, intake, expenseId: logged.expenseId, billId: added.billId, bill };
}
const revised = { total: rupees(118000), date: "2026-11-18", billNo: "GPB/2611/042", vendor: "Gizmo Parts Bazaar", gstin: "00AAKCD4821M1ZR" };

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("ReviseExtraction", () => {
  it("writes the folded values into a Bill nobody confirmed, not as the Claimant's edit, and audits it", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, total: rupees(117000) }));
    expect(await t.bill()).toMatchObject({
      amount: rupees(117000), billDate: "2026-11-18", billNo: "GPB/2611/042", vendor: "Gizmo Parts Bazaar", gstin: "00AAKCD4821M1ZR",
      differs: false, confirmed: false,
    });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.entityId, t.billId), eq(auditLog.command, "ReviseExtraction")));
    expect(rows).toMatchObject([{ event: "BillCorrected", entity: "bill", actorId: t.mickey.claimantId }]);
  });

  it("Late Reading never overwrites: a confirmed total stays; the unconfirmed fields still follow the Readings", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total"] }));
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, total: rupees(700) }));
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), billNo: "GPB/2611/042", confirmed: false });
  });

  it("a null field is no value: it neither blanks an unconfirmed field nor rejects the command", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised }));
    const nulls = { total: null, date: null, billNo: null, vendor: null, gstin: null } as unknown as Partial<ReviseExtraction>;
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...nulls }));
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), billDate: "2026-11-18", billNo: "GPB/2611/042", vendor: "Gizmo Parts Bazaar", gstin: "00AAKCD4821M1ZR" });
  });

  it("a value the Claimant corrected counts as confirmed: a later Reading leaves it", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "CorrectBill", billId: t.billId, amount: rupees(110800), billNo: "GPB/2611/041" }));
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised }));
    expect(await t.bill()).toMatchObject({ amount: rupees(110800), billNo: "GPB/2611/041", billDate: "2026-11-18", differs: true });
  });

  it("Confirm bill confirms every review field; a Reading after it changes nothing", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: [...BILL_FIELDS] }));
    expect(await t.bill()).toMatchObject({ confirmed: true });
    expect(ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, total: rupees(700) })).events).toEqual([]);
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), billNo: null, vendor: null, confirmed: true });
  });

  it("Undo confirm takes back exactly the fields named; Not on the bill and the seller and GSTIN are kept", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "CorrectBill", billId: t.billId, vendor: "Duckburg Components", gstin: "00AAKCD4821M1ZR" }));
    ok(await books.execute(t.mickey, { type: "MarkNotOnBill", billId: t.billId, field: "gstin" }));
    expect(await t.bill()).toMatchObject({ vendor: "Duckburg Components", gstin: null, confirmed: false });
    ok(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total", "date", "billNo"] }));
    expect(await t.bill()).toMatchObject({ confirmed: true });
    ok(await books.execute(t.mickey, { type: "UnconfirmFields", billId: t.billId, fields: ["total", "date", "billNo"] }));
    const [row] = await db.select({ f: bills.confirmedFields }).from(bills).where(eq(bills.id, t.billId));
    expect(row?.f).toEqual(["vendor", "gstin"]);
  });

  it("only Intake revises; a Bill on a submitted Claim is locked", async () => {
    const t = await billWithDocument();
    expect(await books.execute(t.mickey, { type: "ReviseExtraction", billId: t.billId, ...revised })).toEqual({ ok: false, reason: "forbidden" });
    const created = ok(await books.execute(t.mickey, { type: "CreateClaim", billIds: [t.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    await db.update(claims).set({ name: "2026/November1", nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
    ok(await books.execute(t.mickey, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-20" }));
    expect(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, total: rupees(700) })).toEqual({ ok: false, reason: "locked" });
  });

  it("the duplicate guard asks about the values a Reading would apply: a confirmed total stays, so a new number alone is no duplicate", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total"] }));
    ok(await books.execute(t.mickey, { type: "CreateClaim", billIds: [t.billId] }));
    // Another Claimant's ₹7.00 Bill with the same number: the Reading's raw total and number together would match it.
    const billNo = `GPB/${randomUUID().slice(0, 8)}`;
    const other = await billWithDocument();
    await db.update(bills).set({ billNo, amountPaise: 700 }).where(eq(bills.id, other.billId));
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, billNo, total: rupees(700) }));
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), billNo });
  });

  it("never changes the money of a Bill on a Draft Claim: a new total is refused; the same total and other fields still go", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "CreateClaim", billIds: [t.billId] }));
    expect(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, total: rupees(117000) })).toEqual({ ok: false, reason: "locked", detail: "on_draft" });
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), vendor: null });
    ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, billNo: `GPB/${randomUUID().slice(0, 8)}` }));
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), vendor: "Gizmo Parts Bazaar" });
  });

  it("a new total on an Order's delivered Bill moves its expected remainder, an event of its own in the audit (show automatic changes)", async () => {
    const t = await billWithDocument();
    const [logged, expected] = ok(
      await books.execute(t.mickey, { type: "LogExpense", kind: "online", amount: rupees(300000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Spindle" }),
    ).events;
    if (logged?.type !== "ExpenseLogged" || expected?.type !== "BillAdded") throw new Error("expected an Order");
    const split = ok(await books.execute(t.mickey, { type: "SplitExpectedBill", billId: expected.billId, amount: rupees(120000), fulfilledOn: "2026-11-19" })).events;
    const delivered = split.find((e) => e.type === "BillAdded");
    if (delivered?.type !== "BillAdded") throw new Error("expected a delivered Bill");
    await db.update(bills).set({ paperlessId: nextPaperlessId++, kind: "invoice" }).where(eq(bills.id, delivered.billId));
    const events = ok(await books.execute(t.intake, { type: "ReviseExtraction", billId: delivered.billId, total: rupees(125000) })).events;
    expect(events).toContainEqual({ type: "ExpectedBillReduced", billId: expected.billId, expenseId: logged.expenseId, amount: rupees(175000) });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.entityId, expected.billId), eq(auditLog.command, "ReviseExtraction")));
    expect(rows).toMatchObject([{ event: "ExpectedBillReduced" }]);
  });

  it("only the Claimant in a session confirms: Intake and MCP are refused", async () => {
    const t = await billWithDocument();
    for (const via of ["intake", "mcp"] as const)
      expect(await books.execute({ ...t.mickey, via }, { type: "ConfirmFields", billId: t.billId, fields: ["total"] })).toEqual({ ok: false, reason: "forbidden" });
    ok(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total"] }));
  });

  it("ConfirmFields refuses a field that is not a review field and a Bill without a document", async () => {
    const t = await billWithDocument();
    expect(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["remarks" as "total"] })).toEqual({ ok: false, reason: "validation", field: "fields" });
    await db.update(bills).set({ paperlessId: null }).where(eq(bills.id, t.billId));
    expect(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total"] })).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// document-intake "Reading arrives while the Bill is open" (task 6.5): Readings that differ fold to no value, so nothing a
// caller sends Books from the fold changes that field; the field stops in the fold instead.
describe("a differing Reading arriving while the Bill is open", () => {
  let billNo = "";
  beforeEach(() => void (billNo = `GPB/${randomUUID().slice(0, 8)}`)); // each test its own: the duplicate guard sees every test's Bills
  const printed = (grand_total: string, bill_date: string) => ({
    kind: "tax_invoice" as const, vendor_name: "Gizmo Parts Bazaar", vendor_gstin: null, bill_number: billNo, bill_number_label: "Invoice No.",
    bill_date, bill_date_label: "Date", grand_total, grand_total_label: "Grand Total",
  });
  const readings = (): Reading[] => [
    { id: "claude-cli/opus/1", extraction: { invoices: [printed("₹1,180.00", "18 Nov 2026")] } },
    { id: "claude-cli/opus/2", extraction: { invoices: [printed("₹1,108.00", "17 Nov 2026")] } },
  ];
  const folded = (confirmed?: Confirmed) => fold({ readings: readings(), pages: [], validators: [], today: "2026-11-20", confirmed: confirmed && [confirmed] })[0]!;
  /** What a caller sends Books from the fold: each value the Readings give; a field they differ on gives none. */
  const revise = (billId: string, confirmed?: Confirmed): ReviseExtraction => {
    const { fields: f } = folded(confirmed);
    const value = <T,>(p: { value: T | null }) => p.value ?? undefined;
    return { type: "ReviseExtraction", billId, total: value(f.grand_total), date: value(f.bill_date), billNo: value(f.bill_number), vendor: value(f.vendor_name), gstin: value(f.vendor_gstin) };
  };

  it("nothing confirmed: the total and date on screen stay, they become stops, and what the Readings agree on fills in", async () => {
    const t = await billWithDocument();
    const { fields } = folded();
    for (const f of [fields.grand_total, fields.bill_date]) expect(f).toMatchObject({ status: "stop", value: null, reasons: expect.arrayContaining(["readings_differ"]) });
    const before = await t.bill();
    ok(await books.execute(t.intake, revise(t.billId)));
    expect(await t.bill()).toMatchObject({ amount: before.amount, billDate: before.billDate, billNo, vendor: "Gizmo Parts Bazaar", confirmed: false });
  });

  it("a confirmed total stays confirmed in the fold and on the Bill", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total"] }));
    expect(folded({ grand_total: rupees(118000) }).fields.grand_total).toEqual({ status: "confirmed", value: rupees(118000) });
    ok(await books.execute(t.intake, revise(t.billId, { grand_total: rupees(118000) })));
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), billNo });
  });

  it("on a Draft Claim: the Claim's money stays and the other fields still fill", async () => {
    const t = await billWithDocument();
    ok(await books.execute(t.mickey, { type: "CreateClaim", billIds: [t.billId] }));
    ok(await books.execute(t.intake, revise(t.billId)));
    expect(await t.bill()).toMatchObject({ amount: rupees(118000), billNo, vendor: "Gizmo Parts Bazaar" });
  });
});
