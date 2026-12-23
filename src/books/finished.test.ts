import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claims, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor, Job } from "./core";

// The Finished page's read (finished spec 23 Dec, tests 1): the Actor's OWN closed and settled payments and reimbursed
// claims, an admin's too; never a deleted, unconfirmed or open payment, nor a claim being prepared or sent and waiting.
// Fictional people, shops and money.

const NOW = new Date("2026-12-23T10:00:00.000Z");
const enqueued: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_, job) => void enqueued.push(job) });
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
const admin = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" });
const rs = (rupees: number) => ({ paise: Math.round(rupees * 100), currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
let names = 0;

/** An entry with no bill (ready at once), on a claim that is named, sent and, unless told otherwise, paid. */
const claimed = async (actor: Actor, rupees: number, how: "reimbursed" | "submitted" | "draft" = "reimbursed") => {
  const [logged, added] = ok(await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rs(rupees), paidOn: "2026-12-02", whatFor: "Auto to hardware market" })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an entry");
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds: [added.billId] })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected a claim");
  const name = `2026/December${++names}`;
  if (how !== "draft") {
    await db.update(claims).set({ name, nameMonth: "2026-12" }).where(eq(claims.id, created.claimId));
    ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-12-05" }));
  }
  if (how === "reimbursed") ok(await books.execute(actor, { type: "MarkReimbursed", claimId: created.claimId, reimbursedOn: "2026-12-21", amount: rs(rupees - 3) }));
  return { expenseId: logged.expenseId, billId: added.billId, claimId: created.claimId, name };
};
/** An online order whose one bill is still to come, cancelled: a refund of it all is expected. */
const cancelledOrder = async (actor: Actor, rupees = 1800) => {
  const e = ok(await books.execute(actor, { type: "LogExpense", kind: "online", amount: rs(rupees), paidOn: "2026-12-09", payee: "Acme Online", whatFor: "Stepper drivers" })).events[0];
  if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
  const r = await books.expense(actor, e.expenseId);
  if (!r.ok) throw new Error("expected the payment");
  ok(await books.execute(actor, { type: "CancelBill", billId: r.expense.bills[0]!.id }));
  const after = await books.expense(actor, e.expenseId);
  if (!after.ok) throw new Error("expected the payment");
  return { id: e.expenseId, ref: r.expense.reference, refundId: after.expense.refunds[0]!.id };
};
const read = async (actor: Actor) => {
  const r = await books.finished(actor);
  if (!r.ok) throw new Error(`expected the read, got ${JSON.stringify(r)}`);
  return r;
};

afterAll(() => pool.end());

describe("finished(actor)", () => {
  it("lists only the person's own closed and settled payments and reimbursed claims; nothing open, deleted, unconfirmed, prepared or sent", async () => {
    const mickey = claimant();
    const paidClaim = await claimed(mickey, 2100);
    const sent = await claimed(mickey, 900, "submitted");
    const preparing = await claimed(mickey, 500, "draft");
    const refunded = await cancelledOrder(mickey);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refunded.refundId, refundedOn: "2026-12-12" }));
    const shut = await cancelledOrder(mickey, 700);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: shut.id, reason: "written_off", refunds: { [shut.refundId]: "written_off" } }));
    const open = await cancelledOrder(mickey, 300); // a refund still to come: open
    const gone = await cancelledOrder(mickey, 400);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: gone.refundId, refundedOn: "2026-12-12" }));
    ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: gone.id }));
    const unconfirmed = await cancelledOrder(mickey, 600);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: unconfirmed.refundId, refundedOn: "2026-12-12" }));
    await db.update(expenses).set({ draft: true }).where(eq(expenses.id, unconfirmed.id));

    const r = await read(mickey);
    const byId = new Map(r.payments.map((p) => [p.id, p]));
    expect([...byId.keys()].sort()).toEqual([paidClaim.expenseId, refunded.id, shut.id].sort());
    expect(byId.get(paidClaim.expenseId)).toMatchObject({ status: "settled", closedReason: null, amount: rs(2100), paidOn: "2026-12-02", whatFor: "Auto to hardware market" });
    expect(byId.get(paidClaim.expenseId)!.bills.map((b) => b.status)).toEqual(["reimbursed"]);
    expect(byId.get(refunded.id)).toMatchObject({ reference: refunded.ref, status: "settled", payee: "Acme Online", kind: "online" });
    expect(byId.get(refunded.id)!.bills.map((b) => b.status)).toEqual(["cancelled"]);
    expect(byId.get(shut.id)).toMatchObject({ status: "closed", closedReason: "written_off" });
    for (const id of [open.id, gone.id, unconfirmed.id, sent.expenseId, preparing.expenseId]) expect(byId.has(id)).toBe(false);

    expect(r.claims).toHaveLength(1);
    const bill = await db.select({ reference: bills.reference }).from(bills).where(eq(bills.id, paidClaim.billId));
    expect(r.claims[0]).toMatchObject({ id: paidClaim.claimId, name: paidClaim.name, total: rs(2100), received: rs(2097), reimbursedOn: "2026-12-21", bills: [bill[0]!.reference] });
  });

  it("a payment still to be confirmed is never listed, even one already closed", async () => {
    const pluto = claimant();
    const shut = await cancelledOrder(pluto, 650);
    ok(await books.execute(pluto, { type: "CloseExpense", expenseId: shut.id, reason: "written_off", refunds: { [shut.refundId]: "written_off" } }));
    expect((await read(pluto)).payments.map((p) => p.id)).toEqual([shut.id]);
    await db.update(expenses).set({ draft: true }).where(eq(expenses.id, shut.id));
    expect((await read(pluto)).payments).toEqual([]);
  });

  it("an admin gets only their own, never another person's; another person gets none of the admin's", async () => {
    const boss = admin();
    const minnie = claimant();
    const mine = await claimed(boss, 1200);
    const theirs = await claimed(minnie, 3400);
    const a = await read(boss);
    expect(a.claims.map((c) => c.id)).toEqual([mine.claimId]);
    expect(a.payments.map((p) => p.id)).toEqual([mine.expenseId]);
    const m = await read(minnie);
    expect(m.claims.map((c) => c.id)).toEqual([theirs.claimId]);
    expect(m.payments.map((p) => p.id)).toEqual([theirs.expenseId]);
  });

  it("reads only the person's own, so no audit row (auditRead logs only another's); a person without the claimant role is refused", async () => {
    const goofy = claimant();
    await claimed(goofy, 800);
    const before = (await db.select().from(auditLog).where(eq(auditLog.actorId, goofy.claimantId))).length;
    await read(goofy);
    expect((await db.select().from(auditLog).where(eq(auditLog.actorId, goofy.claimantId))).length).toBe(before);
    expect(await books.finished({ ...goofy, roles: [] })).toEqual({ ok: false, reason: "forbidden" });
  });
});
