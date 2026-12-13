import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claims } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, BILL_FIELDS } from "./core";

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

  it("only Intake revises; a Bill on a submitted Claim is locked", async () => {
    const t = await billWithDocument();
    expect(await books.execute(t.mickey, { type: "ReviseExtraction", billId: t.billId, ...revised })).toEqual({ ok: false, reason: "forbidden" });
    const created = ok(await books.execute(t.mickey, { type: "CreateClaim", billIds: [t.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    await db.update(claims).set({ name: "2026/November1", nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
    ok(await books.execute(t.mickey, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-20" }));
    expect(await books.execute(t.intake, { type: "ReviseExtraction", billId: t.billId, ...revised, total: rupees(700) })).toEqual({ ok: false, reason: "locked" });
  });

  it("ConfirmFields refuses a field that is not a review field and a Bill without a document", async () => {
    const t = await billWithDocument();
    expect(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["remarks" as "total"] })).toEqual({ ok: false, reason: "validation", field: "fields" });
    await db.update(bills).set({ paperlessId: null }).where(eq(bills.id, t.billId));
    expect(await books.execute(t.mickey, { type: "ConfirmFields", billId: t.billId, fields: ["total"] })).toEqual({ ok: false, reason: "invalid_transition" });
  });
});
