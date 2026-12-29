import { randomInt, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, claims, documents, expenses, paymentMethods, paymentParts } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, type Event, MAKERSPACE } from "./core";
import { named } from "@/test/people";

// Payment parts (owner P1, 28 Dec 2026) through Books' Interface on a real Postgres: migration 0048's table, the loader,
// the writers and the audit. Mickey pays Sample Tools ₹3,000.00 on 15 Dec by UPI and ₹3,000.00 on 19 Dec by card for one
// ₹6,000.00 bill. Fresh Claimants in every test; invented shops.

const NOW = new Date("2026-12-28T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
const find = <T extends Event["type"]>(events: readonly { readonly type: string }[], type: T) => events.find((e) => e.type === type) as Extract<Event, { type: T }>;
/** E-213: ₹3,000.00 to Sample Tools on 15 Dec, its bill to come waiting for the whole Payment. */
const paid = async (actor: Actor, paidOn = "2026-12-15") =>
  find(ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(300000), paidOn, payee: "Sample Tools", whatFor: "Drill bits" })).events, "ExpenseLogged").expenseId;
const card = async (actor: Actor) => (await db.insert(paymentMethods).values({ claimantId: actor.claimantId, label: "Card" }).returning({ id: paymentMethods.id }))[0]!.id;
/** A screenshot Intake took in: as its own payment (no Expense ID), or onto the Expense its Expense ID names. */
const screenshot = async (actor: Actor, amount: number, expenseId: string | null = null) => {
  const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
  const events = ok(await books.execute({ ...actor, via: "intake" }, { type: "LogDocument", paperlessId, read: { type: "payment", amount: rupees(amount), paidOn: "2026-12-19", payee: "Sample Tools", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString(), expenseId } })).events;
  return { paperlessId, events };
};
const read = async (actor: Actor, id: string) => {
  const found = await books.expense(actor, id);
  if (!found.ok) throw new Error(`expected the Expense, got ${JSON.stringify(found)}`);
  return found.expense;
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("migration 0048 and the loader", () => {
  it("a payment of one part reads as before, with that one part: its own amount, day and method, no row in payment_parts", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const expense = await read(mickey, id);
    expect(expense).toMatchObject({ amount: rupees(300000), paidOn: "2026-12-15" });
    expect(expense.parts).toEqual([{ id: null, amount: rupees(300000), paidOn: "2026-12-15", paymentMethodId: null, fromExpenseId: null, proofs: [], screenshot: null }]);
    expect(await db.select().from(paymentParts).where(eq(paymentParts.expenseId, id))).toEqual([]);
  });

  it("the table refuses a part of nothing and another Claimant's Payment method", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const part = { expenseId: id, claimantId: mickey.claimantId, paidOn: "2026-12-19" };
    await expect(db.insert(paymentParts).values({ ...part, amountPaise: 0 })).rejects.toMatchObject({ cause: { constraint: "payment_parts_amount" } });
    await expect(db.insert(paymentParts).values({ ...part, amountPaise: 100, paymentMethodId: await card(await named()) })).rejects.toMatchObject({ cause: { constraint: "payment_parts_payment_method_fk" } });
  });
});

describe("AddPart, CorrectPart and RemovePart, typed", () => {
  it("adds ₹3,000.00 paid 19 Dec by card: preview = result, the total stored once, audited on the payment, read back in order", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const method = await card(mickey);
    const add = { type: "AddPart" as const, expenseId: id, amount: rupees(300000), paidOn: "2026-12-19", paymentMethodId: method };
    const preview = await books.preview(mickey, add);
    const result = await books.execute(mickey, add);
    const ids = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g; // the fresh part key differs between the two
    expect(JSON.stringify(result).replace(ids, "#")).toBe(JSON.stringify(preview).replace(ids, "#"));
    const { partId } = find(ok(result).events, "PartAdded");
    expect((await db.select().from(expenses).where(eq(expenses.id, id)))[0]!.amountPaise).toBe(600000);
    expect(await db.select().from(paymentParts).where(eq(paymentParts.id, partId))).toMatchObject([{ expenseId: id, claimantId: mickey.claimantId, amountPaise: 300000, paidOn: "2026-12-19", paymentMethodId: method, fromExpenseId: null }]);
    const expense = await read(mickey, id);
    expect(expense.parts.map((p) => [p.id, p.amount?.paise, p.paidOn])).toEqual([[null, 300000, "2026-12-15"], [partId, 300000, "2026-12-19"]]);
    expect(expense.openAmount).toEqual(rupees(0)); // its bill to come followed to ₹6,000.00
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.event, "PartAdded")));
    expect(audit).toMatchObject([{ command: "AddPart", entity: "expense", actorId: mickey.claimantId, ownerId: mickey.claimantId }]);
  });

  it("a retry with the same key adds the part once", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const add = { type: "AddPart" as const, expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" };
    const key = `k-${randomUUID()}`;
    const first = await books.execute(mickey, add, { idempotencyKey: key });
    expect(await books.execute(mickey, add, { idempotencyKey: key })).toEqual(first);
    expect(await db.select().from(paymentParts).where(eq(paymentParts.expenseId, id))).toHaveLength(1);
  });

  it("CorrectPart then RemovePart: the stored total follows, and the payment is back to one part of ₹3,000.00", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" })).events, "PartAdded");
    ok(await books.execute(mickey, { type: "CorrectPart", partId, amount: rupees(250000), paidOn: "2026-12-18" }));
    expect((await read(mickey, id)).parts[1]).toMatchObject({ amount: rupees(250000), paidOn: "2026-12-18" });
    expect((await db.select().from(expenses).where(eq(expenses.id, id)))[0]!.amountPaise).toBe(550000);
    ok(await books.execute(mickey, { type: "RemovePart", partId }));
    expect((await read(mickey, id)).parts).toEqual([{ id: null, amount: rupees(300000), paidOn: "2026-12-15", paymentMethodId: null, fromExpenseId: null, proofs: [], screenshot: null }]);
    expect(await db.select().from(paymentParts).where(eq(paymentParts.expenseId, id))).toEqual([]);
  });

  it("another Claimant's payment or part is not_found", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" })).events, "PartAdded");
    const dexter = await named("Dexter");
    expect(await books.execute(dexter, { type: "AddPart", expenseId: id, amount: rupees(100), paidOn: "2026-12-19" })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(dexter, { type: "CorrectPart", partId, amount: rupees(100) })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(dexter, { type: "RemovePart", partId })).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("a payment Dues already has becomes a part", () => {
  it("E-214, logged from its screenshot, joins E-213: it leaves every list and the Advance counts ₹6,000.00 once; its screenshot is the part's", async () => {
    const mickey = await named("Mickey");
    ok(await books.execute(mickey, { type: "SetAdvance", fundId: MAKERSPACE, total: rupees(10_000_000) }));
    const id = await paid(mickey);
    const shot = await screenshot(mickey, 300000);
    const other = find(shot.events, "ExpenseLogged").expenseId;
    const left = async () => {
      const advances = await books.advances(mickey);
      if (!advances.ok) throw new Error("expected advances");
      return advances.advances.find((a) => a.fundId === MAKERSPACE)?.left?.paise;
    };
    expect(await left()).toBe(9_400_000);
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: other })).events, "PartAdded");
    expect(await left()).toBe(9_400_000); // ₹6,000.00 once: E-214's ₹3,000.00 left with it
    expect(await books.expense(mickey, other)).toEqual({ ok: false, reason: "not_found" });
    expect((await db.select().from(documents).where(eq(documents.paperlessId, shot.paperlessId)))[0]).toMatchObject({ expenseId: id, partId });
    expect((await read(mickey, id)).parts[1]).toMatchObject({ id: partId, fromExpenseId: other, proofs: [shot.paperlessId] });
    // Its own Undo would count the money twice: refused, naming the payment it is part of.
    expect(await books.execute(mickey, { type: "UndoDeleteExpense", expenseId: other })).toEqual({ ok: false, reason: "invalid_transition", detail: "part", expenseId: id });
    // RemovePart gives E-214 back, same reference, with its screenshot.
    ok(await books.execute(mickey, { type: "RemovePart", partId }));
    expect(await read(mickey, other)).toMatchObject({ amount: rupees(300000), status: "open", parts: [{ id: null, proofs: [shot.paperlessId] }] });
    expect((await db.select().from(documents).where(eq(documents.paperlessId, shot.paperlessId)))[0]).toMatchObject({ expenseId: other, partId: null });
    expect(await left()).toBe(9_400_000);
  });

  it("a typed payment with a UPI ref joins as a part: a later screenshot with that ref and no Expense ID goes to that part, no new payment", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const upiRef = `4${randomInt(10 ** 10, 10 ** 11)}`;
    const other = find(ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(300000), paidOn: "2026-12-19", payee: "Sample Tools", upiRef })).events, "ExpenseLogged").expenseId;
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: other })).events, "PartAdded");
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    const read1 = { type: "payment" as const, amount: rupees(300000), paidOn: "2026-12-19", payee: "Sample Tools", payeeStandsFor: [], upiRef, receivedAt: NOW.toISOString(), expenseId: null };
    const events = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId, read: read1 })).events;
    expect(events).toMatchObject([{ type: "PaymentProofAttached", expenseId: id, partId, changes: {} }]);
    expect((await read(mickey, id)).parts[1]).toMatchObject({ id: partId, fromExpenseId: other, proofs: [paperlessId] });
    expect(await db.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.claimantId, mickey.claimantId), isNull(expenses.deletedAt)))).toEqual([{ id }]);
  });

  it("a typed part joined from a payment with no UPI ref: its unnamed screenshot attaches to the part and no new payment appears", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const other = find(ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(300000), paidOn: "2026-12-19", payee: "Sample Tools" })).events, "ExpenseLogged").expenseId;
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: other })).events, "PartAdded");
    const shot = await screenshot(mickey, 300000);
    expect(shot.events).toMatchObject([{ type: "PaymentProofAttached", expenseId: id, partId, changes: {} }]);
    expect((await read(mickey, id)).parts[1]).toMatchObject({ id: partId, proofs: [shot.paperlessId] });
    expect(await db.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.claimantId, mickey.claimantId), isNull(expenses.deletedAt)))).toEqual([{ id }]);
  });

  // Joined goes keep their order number and shop for matching (owner, 28 Dec): E-214, Amazon order 402-… paid to Sample
  // Tools, joins E-213 (paid to Fizzy Hardware). Only the Claimant's own joined go counts.
  describe("a joined go's order number and shop", () => {
    const orderRef = () => `402-${randomInt(10 ** 6, 10 ** 7)}`;
    const joined = async (actor: Actor, ref: string) => {
      const id = find(ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(300000), paidOn: "2026-12-15", payee: "Fizzy Hardware", whatFor: "Drill bits" })).events, "ExpenseLogged").expenseId;
      const other = find(ok(await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(300000), paidOn: "2026-12-19", payee: "Sample Tools", orderRef: ref })).events, "ExpenseLogged").expenseId;
      const { partId } = find(ok(await books.execute(actor, { type: "AddPart", expenseId: id, fromExpenseId: other })).events, "PartAdded");
      return { id, partId };
    };
    const invoice = (actor: Actor, ref: string) =>
      books.execute({ ...actor, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), read: { type: "bill", total: rupees(210000), billDate: "2026-12-20", vendor: "Sample Tools", platform: "Amazon", orderRef: ref, expenseId: null } });
    const liveIds = async (actor: Actor) => (await db.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.claimantId, actor.claimantId), isNull(expenses.deletedAt)))).map((r) => r.id);

    it("a bill naming E-214's order number goes on E-213, no new payment", async () => {
      const mickey = await named("Mickey");
      const ref = orderRef();
      const { id } = await joined(mickey, ref);
      const events = ok(await invoice(mickey, ref)).events;
      expect(events.map((e) => e.type)).not.toContain("ExpenseLogged");
      expect(find(events, "BillDocumentAttached")).toMatchObject({ expenseId: id });
      expect(events.map((e) => e.type)).not.toContain("OrderRefSaved"); // E-213 keeps its own order number (none)
      expect(await liveIds(mickey)).toEqual([id]);
    });

    it("a screenshot paid to Sample Tools, E-214's shop, goes to its part", async () => {
      const mickey = await named("Mickey");
      const { id, partId } = await joined(mickey, orderRef());
      const shot = await screenshot(mickey, 300000);
      expect(shot.events).toMatchObject([{ type: "PaymentProofAttached", expenseId: id, partId, changes: {} }]);
      expect(await liveIds(mickey)).toEqual([id]);
    });

    // r2 P2: E-214's shop counts only for the part it became, only while it waits, only for screenshots.
    it("a ₹1,200.00 screenshot paid to Sample Tools never goes to E-213's typed ₹1,200.00 part: a new payment", async () => {
      const mickey = await named("Mickey");
      const { id } = await joined(mickey, orderRef());
      ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(120000), paidOn: "2026-12-19" }));
      const shot = await screenshot(mickey, 120000);
      const logged = find(shot.events, "ExpenseLogged");
      expect(logged).toBeDefined();
      expect(await liveIds(mickey)).toEqual(expect.arrayContaining([id, logged.expenseId]));
    });

    it("a ₹6,000.00 Sample Tools bill fitting E-213 and another payment raises a Check, as on main", async () => {
      const mickey = await named("Mickey");
      const { id } = await joined(mickey, orderRef());
      const other = find(ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(600000), paidOn: "2026-12-15", payee: "Courage Hardware" })).events, "ExpenseLogged").expenseId;
      const events = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), read: { type: "bill", total: rupees(600000), billDate: "2026-12-20", vendor: "Sample Tools", platform: null, orderRef: null, expenseId: null } })).events;
      expect(find(events, "CheckRaised")?.couldAlsoBe).toHaveLength(1);
      expect([find(events, "CheckRaised").expenseId, ...find(events, "CheckRaised").couldAlsoBe].sort()).toEqual([id, other].sort());
      expect(events.map((e) => e.type)).not.toContain("AutoAttached");
    });

    // Kept on purpose (r2): Amazon splits one order into several invoices, so a second invoice for one order is often real.
    // A bill naming a joined go's order number whose payment is settled is a new payment, as a payment's own order number is.
    it("a bill naming E-214's order number, once E-213 is settled, is a new payment", async () => {
      const mickey = await named("Mickey");
      const ref = orderRef();
      const { id } = await joined(mickey, ref);
      const own = { type: "bill" as const, total: rupees(600000), billDate: "2026-12-20", vendor: "Fizzy Hardware", platform: null, orderRef: null, expenseId: id };
      const { billId } = find(ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), read: own })).events, "BillDocumentAttached");
      const { claimId } = find(ok(await books.execute(mickey, { type: "CreateClaim", billIds: [billId] })).events, "ClaimCreated");
      await db.update(claims).set({ name: `2026/December-${randomUUID().slice(0, 8)}`, nameMonth: "2026-12" }).where(eq(claims.id, claimId)); // no command names a draft yet
      ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-12-21" }));
      ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-24" }));
      expect(await read(mickey, id)).toMatchObject({ status: "settled" });
      const logged = find(ok(await invoice(mickey, ref)).events, "ExpenseLogged");
      expect(logged).toBeDefined();
      expect(await liveIds(mickey)).toEqual(expect.arrayContaining([id, logged.expenseId]));
    });

    it("another Claimant's joined go never counts: their order number and shop find nothing of Dexter's", async () => {
      const mickey = await named("Mickey");
      const dexter = await named("Dexter");
      const ref = orderRef();
      await joined(mickey, ref);
      const own = find(ok(await books.execute(dexter, { type: "LogExpense", kind: "shop", amount: rupees(300000), paidOn: "2026-12-15", payee: "Fizzy Hardware" })).events, "ExpenseLogged").expenseId;
      ok(await books.execute(dexter, { type: "AddPart", expenseId: own, amount: rupees(300000), paidOn: "2026-12-19" }));
      expect(find(ok(await invoice(dexter, ref)).events, "ExpenseLogged")).toBeDefined();
      expect(find((await screenshot(dexter, 300000)).events, "ExpenseLogged")).toBeDefined();
    });
  });

  it("two parts waiting with the same amount and day: an unnamed screenshot is a new payment, as today", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    for (let i = 0; i < 2; i++) ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" }));
    const shot = await screenshot(mickey, 300000);
    expect(shot.events.map((e) => e.type)).toContain("ExpenseLogged");
  });

  it("a named upload for a part still waiting goes to that part; removing it then makes a payment of its own with the screenshot", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" })).events, "PartAdded");
    const [row] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, id));
    const shot = await screenshot(mickey, 300000, row!.reference);
    expect(shot.events).toMatchObject([{ type: "PaymentProofAttached", expenseId: id, partId, changes: {} }]);
    expect((await db.select().from(documents).where(eq(documents.paperlessId, shot.paperlessId)))[0]).toMatchObject({ expenseId: id, partId });
    const removed = ok(await books.execute(mickey, { type: "RemovePart", partId })).events;
    const own = find(removed, "ExpenseLogged").expenseId;
    expect(find(removed, "PartRemoved").toExpenseId).toBe(own);
    expect(await read(mickey, own)).toMatchObject({ amount: rupees(300000), paidOn: "2026-12-19", source: "document", parts: [{ proofs: [shot.paperlessId] }] });
  });

  it("DeleteExpense of a payment with parts lists them; its Undo brings it back with them", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" })).events, "PartAdded");
    expect(find(ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: id })).events, "ExpenseDeleted")).toEqual({ type: "ExpenseDeleted", expenseId: id, parts: [partId] });
    ok(await books.execute(mickey, { type: "UndoDeleteExpense", expenseId: id }));
    expect((await read(mickey, id)).parts.map((p) => p.id)).toEqual([null, partId]);
  });
});

// Fix round 2 (28 Dec): the review's P2/P3 items and the ones it did not trace.
describe("parts, fix round 2", () => {
  const parts = async (id: string) => db.select().from(paymentParts).where(eq(paymentParts.expenseId, id));

  it("r3 2: Delete of a payment with a joined part is refused, as Close is; nothing changes", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const other = find((await screenshot(mickey, 300000)).events, "ExpenseLogged").expenseId;
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: other }));
    expect(await books.execute(mickey, { type: "DeleteExpense", expenseId: id })).toMatchObject({ ok: false, reason: "invalid_transition", detail: "parts" });
    expect(await read(mickey, id)).toMatchObject({ amount: rupees(600000), status: "open" });
    expect((await parts(id)).map((p) => p.fromExpenseId)).toEqual([other]);
  });

  it("6: a part's screenshot from before 0036 (no checksum) is no screenshot to show; one with its checksum is", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" })).events, "PartAdded");
    const old = randomInt(10 ** 6, 2 ** 31 - 1);
    await db.insert(documents).values({ paperlessId: old, claimantId: mickey.claimantId, expenseId: id, partId });
    expect((await read(mickey, id)).parts[1]).toMatchObject({ proofs: [old], screenshot: null });
    const fresh = randomInt(10 ** 6, 2 ** 31 - 1);
    await db.insert(documents).values({ paperlessId: fresh, claimantId: mickey.claimantId, expenseId: id, partId, checksum: "b".repeat(64) });
    expect((await read(mickey, id)).parts[1]!.screenshot).toBe(fresh);
  });

  it("7: a part's claimant is always its payment's, even when an admin adds it", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    ok(await books.execute(await named("Scrooge", ["claimant", "admin"]), { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" }));
    expect((await parts(id)).map((p) => p.claimantId)).toEqual([mickey.claimantId]);
  });

  it("8: Undo of a removed part that had a screenshot gives it a new id; the screenshot, the read and both keys' replays still hold", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    const addKey = `k-${randomUUID()}`;
    const { partId } = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" }, { idempotencyKey: addKey })).events, "PartAdded");
    const [row] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, id));
    const shot = await screenshot(mickey, 300000, row!.reference);
    const removeKey = `k-${randomUUID()}`;
    const removed = ok(await books.execute(mickey, { type: "RemovePart", partId }, { idempotencyKey: removeKey }));
    const own = find(removed.events, "PartRemoved").toExpenseId!;
    // the page's Undo: AddPart from the payment it became
    const again = find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: own })).events, "PartAdded").partId;
    expect(again).not.toBe(partId);
    expect((await db.select().from(documents).where(eq(documents.paperlessId, shot.paperlessId)))[0]).toMatchObject({ expenseId: id, partId: again });
    expect((await read(mickey, id)).parts.map((p) => [p.id, p.amount?.paise, p.proofs])).toEqual([[null, 300000, []], [again, 300000, [shot.paperlessId]]]);
    // replays return what ran then, and change nothing now
    expect(await books.execute(mickey, { type: "RemovePart", partId }, { idempotencyKey: removeKey })).toEqual(removed);
    expect(find(ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" }, { idempotencyKey: addKey })).events, "PartAdded").partId).toBe(partId);
    expect((await parts(id)).map((p) => p.id)).toEqual([again]);
    expect((await db.select().from(expenses).where(eq(expenses.id, id)))[0]!.amountPaise).toBe(600000);
  });

  it("9: First go is only the first part: an edit to it, sent twice, keeps the total = the sum of the parts", async () => {
    const mickey = await named("Mickey");
    const id = await paid(mickey);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rupees(300000), paidOn: "2026-12-19" }));
    const edit = { type: "CorrectExpense" as const, expenseId: id, amount: rupees(350000) };
    for (let i = 0; i < 2; i++) ok(await books.execute(mickey, edit));
    const e = await read(mickey, id);
    expect(e.amount).toEqual(rupees(650000));
    expect(e.parts.map((p) => p.amount?.paise)).toEqual([350000, 300000]);
    // the first go unchanged (what the Edit sheet shows) changes nothing
    expect(ok(await books.execute(mickey, { ...edit })).events).toEqual([]);
    expect((await read(mickey, id)).amount).toEqual(rupees(650000));
  });
});
