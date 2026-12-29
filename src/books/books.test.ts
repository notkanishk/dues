import { randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { atATime } from "@/test/at-a-time";
import { retagJob } from "@/test/retag";
import { auditLog, bills, claims, expenses, refunds, writeOffs } from "@/src/db/schema";
import { createBooks, lockClaimant, type Result } from "./books";
import { type Actor, type Command, type LogExpense, MAKERSPACE } from "./core";
import { named } from "@/test/people";

// Scenario tests through Books' Interface against a real Postgres (DATABASE_URL), design §1.
// Every test uses fresh Claimants, so counts are exact while other test files share the database.

const NOW = new Date("2026-11-20T10:00:00.000Z");
const jobs: unknown[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });

const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const logExpense = (kind: LogExpense["kind"], paise: number, extra: Partial<LogExpense> = {}): LogExpense => ({
  type: "LogExpense",
  kind,
  amount: rupees(paise),
  paidOn: "2026-11-19",
  payee: "Gizmo Parts Bazaar",
  ...extra,
});

const expenseIdOf = (result: Awaited<ReturnType<typeof books.execute>>) => {
  if (!result.ok || result.events[0]?.type !== "ExpenseLogged") throw new Error(`expected ExpenseLogged, got ${JSON.stringify(result)}`);
  return result.events[0].expenseId;
};
const expensesOf = async (actor: Actor) =>
  (await db.select({ n: count() }).from(expenses).where(eq(expenses.claimantId, actor.claimantId)))[0]!.n;
type AuditRow = typeof auditLog.$inferSelect;
const auditRowsOf = (actor: Actor) => db.select().from(auditLog).where(eq(auditLog.actorId, actor.claimantId)).orderBy(auditLog.id);
/** Read entries (decision X2) the Actor wrote: an admin opening another Claimant's Expense or Order. */
const readsBy = async (actor: Actor) =>
  (await db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.actorId, actor.claimantId), eq(auditLog.event, "Read"))))[0]!.n;
const settle = <T>(p: Promise<T>, ms = 300) => Promise.race([p.then(() => "done"), new Promise((r) => setTimeout(() => r("waiting"), ms))]);

beforeAll(() => {
  // Migrated once by test/migrate-once.ts (vitest globalSetup).
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});

afterAll(() => pool.end());

describe("LogExpense", () => {
  it("opens an online Expense of ₹1,299.00 with one expected Bill of ₹1,299.00", async () => {
    const mickey = await named("Mickey");
    jobs.length = 0;
    const result = await books.execute(mickey, logExpense("online", 129900, { orderRef: "402-0000000-0000001" }));
    expect(result).toMatchObject({ ok: true, events: [{ type: "ExpenseLogged" }, { type: "BillAdded", fulfilledOn: null }] });
    expect(jobs).toEqual([]);

    const read = await books.expense(mickey, expenseIdOf(result));
    expect(read).toMatchObject({
      ok: true,
      expense: {
        status: "open",
        kind: "online",
        amount: rupees(129900),
        openAmount: rupees(0),
        paidOn: "2026-11-19",
        payee: "Gizmo Parts Bazaar",
        orderRef: "402-0000000-0000001",
        source: "manual",
        bills: [{ kind: null, amount: rupees(129900), fulfilledOn: null, status: "expected" }],
      },
    });
    if (!read.ok) return;
    expect(read.expense.reference).toMatch(/^E-[1-9]\d*$/);
    expect(read.expense.bills[0]!.reference).toMatch(/^B-[1-9]\d*$/);
  });

  it("Shop Expense: ₹250.00 logged → one Fulfilled Bill of ₹250.00", async () => {
    const mickey = await named("Mickey");
    const read = await books.expense(mickey, expenseIdOf(await books.execute(mickey, logExpense("shop", 25000))));
    expect(read).toMatchObject({
      ok: true,
      expense: { status: "open", bills: [{ amount: rupees(25000), fulfilledOn: "2026-11-19", status: "expected" }] },
    });
    if (read.ok) expect(read.expense.bills).toHaveLength(1);
  });

  it("writes one audit entry per event, in the same transaction, with who, when and the states", async () => {
    const mickey = await named("Mickey");
    const result = await books.execute(mickey, logExpense("online", 50000), { idempotencyKey: `k-${randomUUID()}` });
    const expenseId = expenseIdOf(result);
    const rows = await auditRowsOf(mickey);
    expect(rows).toMatchObject([
      { command: "LogExpense", event: "ExpenseLogged", entity: "expense", entityId: expenseId, fromState: null, toState: "open", at: NOW },
      { command: "LogExpense", event: "BillAdded", entity: "bill", fromState: null, toState: "expected", at: NOW },
    ]);
    if (!result.ok) return;
    expect(rows.map((r) => r.payload)).toEqual(result.events);
    // The audit log keys an idempotency key once (schema), so the first entry carries it.
    expect(rows[0]!.idempotencyKey).toMatch(/^k-/);
    expect(rows[1]!.idempotencyKey).toBeNull();
  });

  it("refuses an invalid command as validation and changes nothing", async () => {
    const mickey = await named("Mickey");
    expect(await books.execute(mickey, logExpense("shop", 0))).toEqual({ ok: false, reason: "validation", field: "amount" });
    expect(await expensesOf(mickey)).toBe(0);
    expect(await auditRowsOf(mickey)).toEqual([]);
  });
});

describe("Transactions", () => {
  it("Failed audit write blocks the change: no audit row, no state row", async () => {
    const mickey = await named("Mickey");
    const key = `taken-${randomUUID()}`;
    // Another entry already holds this key, so the audit insert fails.
    await db.insert(auditLog).values({ actorId: randomUUID(), ownerId: randomUUID(), command: "x", event: "x", entity: "x", entityId: randomUUID(), idempotencyKey: key });
    await expect(books.execute(mickey, logExpense("online", 100), { idempotencyKey: key })).rejects.toThrow();
    expect(await expensesOf(mickey)).toBe(0);
    expect(await auditRowsOf(mickey)).toEqual([]);
  });

  it("writes the audit row before the state row it describes (design D2)", async () => {
    const mickey = await named("Mickey");
    // Scoped to this Claimant, so other test files sharing the database are untouched.
    await pool.query(`create or replace function test_audit_first() returns trigger language plpgsql as $$
      begin
        if new.claimant_id = '${mickey.claimantId}' and not exists (
          select 1 from audit_log where entity = 'expense' and entity_id = new.id
        ) then raise exception 'state row before its audit row'; end if;
        return new;
      end $$`);
    await pool.query("create or replace trigger test_audit_first before insert on expenses for each row execute function test_audit_first()");
    try {
      expect(await books.execute(mickey, logExpense("online", 100))).toMatchObject({ ok: true });
    } finally {
      await pool.query("drop trigger test_audit_first on expenses; drop function test_audit_first()");
    }
    expect(await expensesOf(mickey)).toBe(1);
  });

  it("a failure after the writes rolls back every audit and state row", async () => {
    const mickey = await named("Mickey");
    // The idempotency record is the last write; make it fail once the audit and state rows are in.
    await pool.query(`create or replace function test_refuse_boom() returns trigger language plpgsql as $$
      begin if new.key = 'boom' then raise exception 'boom'; end if; return new; end $$`);
    await pool.query("create or replace trigger test_refuse_boom before insert on idempotency_keys for each row execute function test_refuse_boom()");
    try {
      await expect(books.execute(mickey, logExpense("online", 100), { idempotencyKey: "boom" })).rejects.toThrow();
    } finally {
      await pool.query("drop trigger test_refuse_boom on idempotency_keys; drop function test_refuse_boom()");
    }
    expect(await expensesOf(mickey)).toBe(0);
    expect(await auditRowsOf(mickey)).toEqual([]);
  });
});

describe("A list of commands: one step, one transaction", () => {
  const whatFor = async (actor: Actor, id: string) => {
    const r = await books.expense(actor, id);
    return r.ok ? r.expense.whatFor : null;
  };
  it("previews them in order, each seeing the ones before it, and writes nothing", async () => {
    const mickey = await named("Mickey");
    const id = expenseIdOf(await books.execute(mickey, logExpense("shop", 100, { whatFor: "Solder" })));
    const say = { type: "CorrectExpense", expenseId: id, whatFor: "Flux" } as const;
    const p = await books.previewAll(mickey, [say, say]);
    // the second sees the first: it changes nothing more
    expect(p).toMatchObject({ ok: true, each: [{ events: [{ type: "ExpenseCorrected" }] }, { events: [] }] });
    expect(await whatFor(mickey, id)).toBe("Solder");
  });

  it("executes all or none: a refused command anywhere leaves nothing changed and no audit row", async () => {
    const mickey = await named("Mickey");
    const id = expenseIdOf(await books.execute(mickey, logExpense("shop", 100, { whatFor: "Solder" })));
    const audits = (await auditRowsOf(mickey)).length;
    const r = await books.executeAll(mickey, [{ type: "CorrectExpense", expenseId: id, whatFor: "Flux" }, { type: "CorrectBill", billId: randomUUID(), amount: rupees(50) }]);
    expect(r).toMatchObject({ ok: false, reason: "not_found" });
    expect(await whatFor(mickey, id)).toBe("Solder");
    expect(await auditRowsOf(mickey)).toHaveLength(audits);
    const done = await books.executeAll(mickey, [{ type: "CorrectExpense", expenseId: id, whatFor: "Flux" }, { type: "CorrectExpense", expenseId: id, whatFor: "Wire" }]);
    expect(done).toMatchObject({ ok: true, each: [{ events: [{ type: "ExpenseCorrected" }] }, { events: [{ type: "ExpenseCorrected" }] }] });
    expect(await whatFor(mickey, id)).toBe("Wire");
  });
});

describe("Idempotency", () => {
  it("returns the original result when a key is replayed, and writes nothing more", async () => {
    const mickey = await named("Mickey");
    const key = `k-${randomUUID()}`;
    const first = await books.execute(mickey, logExpense("shop", 25000), { idempotencyKey: key });
    const again = await books.execute(mickey, logExpense("shop", 25000), { idempotencyKey: key });
    expect(again).toEqual(first);
    expect(await expensesOf(mickey)).toBe(1);
    expect(await auditRowsOf(mickey)).toHaveLength(2);
  });

  it("refuses the same key with a different command as idempotency_conflict", async () => {
    const mickey = await named("Mickey");
    const key = `k-${randomUUID()}`;
    await books.execute(mickey, logExpense("shop", 25000), { idempotencyKey: key });
    expect(await books.execute(mickey, logExpense("shop", 26000), { idempotencyKey: key })).toEqual({
      ok: false,
      reason: "idempotency_conflict",
    });
    expect(await books.execute(await named(), logExpense("shop", 25000), { idempotencyKey: key })).toEqual({
      ok: false,
      reason: "idempotency_conflict",
    });
    expect(await expensesOf(mickey)).toBe(1);
  });
});

describe("Idempotency races", () => {
  it("one Claimant sending one key twice at once gets one Expense and the same result twice", async () => {
    const mickey = await named("Mickey");
    const key = `k-${randomUUID()}`;
    const [a, b] = await Promise.all([0, 1].map(() => books.execute(mickey, logExpense("shop", 25000), { idempotencyKey: key })));
    expect(a).toEqual(b);
    expect(a).toMatchObject({ ok: true });
    expect(await expensesOf(mickey)).toBe(1);
  });

  it("two Claimants sending one new key at once: one is served, the other is refused as idempotency_conflict", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    const key = `k-${randomUUID()}`;
    // Hold the winner's transaction open after its writes, so the loser has read no key and its insert must wait, then fail.
    await pool.query(`create or replace function test_hold_key() returns trigger language plpgsql as $$
      begin if new.key = '${key}' then perform pg_sleep(0.3); end if; return new; end $$`);
    await pool.query("create or replace trigger test_hold_key after insert on idempotency_keys for each row execute function test_hold_key()");
    try {
      const results = await Promise.all([
        books.execute(mickey, logExpense("shop", 25000), { idempotencyKey: key }),
        books.execute(dexter, logExpense("shop", 25000), { idempotencyKey: key }),
      ]);
      const reasons = results.map((r) => (r.ok ? "ok" : r.reason)).sort();
      expect(reasons).toEqual(["idempotency_conflict", "ok"]);
    } finally {
      await pool.query("drop trigger test_hold_key on idempotency_keys; drop function test_hold_key()");
    }
    expect((await expensesOf(mickey)) + (await expensesOf(dexter))).toBe(1);
  });
});

describe("Authorization", () => {
  it("reads another Claimant's Expense as not_found, the same as one that does not exist", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    const id = expenseIdOf(await books.execute(mickey, logExpense("online", 100)));
    expect(await books.expense(dexter, id)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.expense(dexter, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    expect(await books.expense(mickey, "not-a-uuid")).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("Concurrency (design D5)", () => {
  it("serialises a Claimant's writes and never blocks another Claimant", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    // Another writer holds Mickey's lock mid-command.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const writer = db.transaction(async (tx) => {
      await lockClaimant(tx, mickey.claimantId);
      locked();
      await held;
    });
    await isLocked;

    const mickeys = books.execute(mickey, logExpense("online", 100));
    expect(await settle(books.execute(dexter, logExpense("online", 100)))).toBe("done");
    expect(await settle(mickeys)).toBe("waiting");

    release();
    await writer;
    expect(await settle(mickeys, 5000)).toBe("done");
    expect(await expensesOf(mickey)).toBe(1);
  });

  it("loses no write when one Claimant logs ten Expenses at once", async () => {
    const mickey = await named("Mickey");
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => books.execute(mickey, logExpense("shop", 100 + i))));
    expect(results.every((r) => r.ok)).toBe(true);
    const reads = await Promise.all(results.map((r) => books.expense(mickey, expenseIdOf(r))));
    const amounts = reads.map((r) => (r.ok ? r.expense.amount?.paise : null)).sort();
    expect(amounts).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
    expect(new Set(reads.map((r) => r.ok && r.expense.reference)).size).toBe(10);
    expect(await auditRowsOf(mickey)).toHaveLength(20);
    expect(
      (await db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.actorId, mickey.claimantId), eq(auditLog.entity, "expense"))))[0]!.n,
    ).toBe(10);
  });
});

describe("Derivation on read", () => {
  it("feeds Refunds from the refunds table: expected, then received", async () => {
    const mickey = await named("Mickey");
    const id = expenseIdOf(await books.execute(mickey, logExpense("shop", 100000)));
    // A Refund beside a live Bill, which no command makes: the row goes in directly, to test the read alone.
    const [refund] = await db.insert(refunds).values({ expenseId: id, amountPaise: 30000, reason: "cancelled" }).returning();

    expect(await books.expense(mickey, id)).toMatchObject({
      ok: true,
      expense: { status: "open", openAmount: rupees(-30000), reason: { code: "refund_owed" }, bills: [{ status: "expected" }] },
    });

    await db.update(refunds).set({ refundedOn: "2026-11-21", receivedPaise: 30000 }).where(eq(refunds.id, refund!.id));
    expect(await books.expense(mickey, id)).toMatchObject({ ok: true, expense: { reason: { code: "bill_missing" } } });
  });

  it("Ready to file: a ₹1,000.00 shop Expense whose one Bill has its document, Open amount ₹0.00, on no Claim", async () => {
    const mickey = await named("Mickey");
    const id = expenseIdOf(await books.execute(mickey, logExpense("shop", 100000)));
    expect(await books.expense(mickey, id)).toMatchObject({ ok: true, expense: { reason: { code: "bill_missing" } } });
    // No command attaches a document yet (LogDocument, Phase 2): the link goes in directly.
    await db.update(bills).set({ paperlessId: 7 }).where(eq(bills.expenseId, id));
    expect(await books.expense(mickey, id)).toMatchObject({
      ok: true,
      expense: { status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: [{ status: "ready" }] },
    });
  });
});

/** A form made with no Fund templates (the generic form, no mail): the copy AttachClaimForm keeps when nothing else is under test. */
const noTemplates = { mail: null, fileNamePattern: null, claimNamePattern: null, form: { key: "built-in", sha256: "0".repeat(64) } };
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
// An online Order of the given Payment: its Expense id and expected Bill id.
const order = async (actor: Actor, paise: number) => {
  const result = ok(await books.execute(actor, logExpense("online", paise)));
  const [logged, added] = result.events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Order");
  return { expenseId: logged.expenseId, expectedBillId: added.billId };
};
const read = async (actor: Actor, id: string) => {
  const result = await books.expense(actor, id);
  if (!result.ok) throw new Error("expected the Expense");
  return result.expense;
};

// Order flow through execute (expense-tracking: Order splitting, cancellation and Refunds, Return before submission).
describe("Order flow", () => {
  const billsOf = async (actor: Actor, id: string) => (await read(actor, id)).bills.map((b) => [b.amount?.paise, b.status]);

  it("First delivery: an Invoice of ₹1,200.00 on a ₹3,000.00 Order → a Fulfilled Bill of ₹1,200.00, expected Bill ₹1,800.00", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 300000);
    expect(await billsOf(mickey, expenseId)).toEqual([[300000, "expected"]]);

    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(120000), fulfilledOn: "2026-11-21" }));

    const expense = await read(mickey, expenseId);
    expect(expense.bills).toMatchObject([
      { id: expectedBillId, amount: rupees(180000), fulfilledOn: null, status: "expected" },
      { amount: rupees(120000), fulfilledOn: "2026-11-21", status: "expected", kind: null },
    ]);
    expect(expense).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "awaiting_goods" } });
    expect((await auditRowsOf(mickey)).slice(2)).toMatchObject([
      { command: "SplitExpectedBill", event: "ExpectedBillReduced", entity: "bill", entityId: expectedBillId, fromState: "expected", toState: "expected" },
      { command: "SplitExpectedBill", event: "BillAdded", entity: "bill", fromState: null, toState: "expected" },
    ]);
  });

  it("another Claimant's Bill is not_found and nothing changes", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 300000);
    const split = { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(100), fulfilledOn: "2026-11-21" } as const;
    expect(await books.execute(await named(), split)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, { ...split, billId: randomUUID() })).toEqual({ ok: false, reason: "not_found" });
    expect(await billsOf(mickey, expenseId)).toEqual([[300000, "expected"]]);
    expect(await auditRowsOf(mickey)).toHaveLength(2);
  });

  // ₹3,000.00 Order after the first delivery: expected remainder ₹1,800.00, Fulfilled ₹1,200.00.
  const fulfilled = async (actor: Actor) => {
    const placed = await order(actor, 300000);
    const split = ok(
      await books.execute(actor, { type: "SplitExpectedBill", billId: placed.expectedBillId, amount: rupees(120000), fulfilledOn: "2026-11-21" }),
    );
    const added = split.events[1];
    if (added?.type !== "BillAdded") throw new Error("expected BillAdded");
    return { ...placed, fulfilledBillId: added.billId };
  };
  const refundsOf = async (actor: Actor, id: string) => (await read(actor, id)).refunds.map((r) => [r.amount.paise, r.reason, r.status]);

  it("Partial cancellation, then Cancel everything left: ₹500.00 of ₹1,800.00, then the ₹1,300.00 remainder", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await fulfilled(mickey);

    ok(await books.execute(mickey, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(50000) }));
    expect(await billsOf(mickey, expenseId)).toEqual([
      [130000, "expected"],
      [120000, "expected"],
    ]);
    expect(await refundsOf(mickey, expenseId)).toEqual([[50000, "cancelled", "expected"]]);

    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    expect(await billsOf(mickey, expenseId)).toEqual([
      [130000, "cancelled"],
      [120000, "expected"],
    ]);
    expect(await refundsOf(mickey, expenseId)).toEqual([
      [50000, "cancelled", "expected"],
      [130000, "cancelled", "expected"],
    ]);
    const expense = await read(mickey, expenseId);
    expect(expense).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" } });
    expect(expense.refunds[0]!.reference).toMatch(/^R-[1-9]\d*$/);

    expect((await auditRowsOf(mickey)).slice(4).map((r) => [r.command, r.event, r.entity, r.fromState, r.toState])).toEqual([
      ["ExpectRefund", "ExpectedBillReduced", "bill", "expected", "expected"],
      ["ExpectRefund", "RefundExpected", "refund", null, "expected"],
      ["CancelBill", "BillCancelled", "bill", "expected", "cancelled"],
      ["CancelBill", "RefundExpected", "refund", null, "expected"],
    ]);
  });

  it("Cancelled before fulfilment: an expected Bill of ₹800.00 → cancelled, and an expected Refund of ₹800.00", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    expect(await billsOf(mickey, expenseId)).toEqual([[80000, "cancelled"]]);
    expect(await refundsOf(mickey, expenseId)).toEqual([[80000, "cancelled", "expected"]]);
  });

  it("refuses cancelling more than the remainder, or a cancelled Bill, and changes nothing", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await fulfilled(mickey);
    expect(await books.execute(mickey, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(180001) })).toEqual({
      ok: false,
      reason: "validation",
      field: "amount",
    });
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const before = await auditRowsOf(mickey);
    expect(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await refundsOf(mickey, expenseId)).toEqual([[180000, "cancelled", "expected"]]);
    expect(await auditRowsOf(mickey)).toEqual(before);
  });

  it("Return of a ready Bill: ₹600.00 → cancelled for good, and an expected Refund of ₹600.00", async () => {
    const mickey = await named("Mickey");
    const expenseId = expenseIdOf(await books.execute(mickey, logExpense("shop", 60000)));
    // No command attaches a document yet (LogDocument, Phase 2): the link goes in directly.
    await db.update(bills).set({ paperlessId: 7 }).where(eq(bills.expenseId, expenseId));
    const [billId] = (await read(mickey, expenseId)).bills.map((b) => b.id);
    expect(await billsOf(mickey, expenseId)).toEqual([[60000, "ready"]]);

    ok(await books.execute(mickey, { type: "ReturnBill", billId: billId! }));
    expect(await billsOf(mickey, expenseId)).toEqual([[60000, "cancelled"]]);
    expect(await refundsOf(mickey, expenseId)).toEqual([[60000, "returned", "expected"]]);
    expect(await read(mickey, expenseId)).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" } });

    // Cancelled Bill stays cancelled: it can be neither returned nor cancelled again.
    expect(await books.execute(mickey, { type: "ReturnBill", billId: billId! })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await books.execute(mickey, { type: "CancelBill", billId: billId! })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await billsOf(mickey, expenseId)).toEqual([[60000, "cancelled"]]);
    expect(await refundsOf(mickey, expenseId)).toHaveLength(1);
  });

  it("Refund received, then settling: a ₹3,000.00 Order with ₹1,200.00 returned and ₹1,800.00 cancelled settles once both Refunds are in", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId, fulfilledBillId } = await fulfilled(mickey);
    ok(await books.execute(mickey, { type: "ReturnBill", billId: fulfilledBillId }));
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [returned, cancelled] = (await read(mickey, expenseId)).refunds;

    // Expected Refund blocks settled.
    expect(await read(mickey, expenseId)).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "refund_owed" } });

    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: returned!.id, refundedOn: "2026-11-24" }));
    expect((await read(mickey, expenseId)).refunds).toMatchObject([
      { amount: rupees(120000), reason: "returned", status: "received", refundedOn: "2026-11-24" },
      { amount: rupees(180000), reason: "cancelled", status: "expected", refundedOn: null },
    ]);
    expect(await read(mickey, expenseId)).toMatchObject({ status: "open", reason: { code: "refund_owed" } });

    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: cancelled!.id, refundedOn: "2026-11-26" }));
    expect(await read(mickey, expenseId)).toMatchObject({ status: "settled", openAmount: rupees(0), reason: null });

    const last = (await auditRowsOf(mickey)).at(-1)!;
    expect([last.command, last.event, last.entity, last.entityId, last.fromState, last.toState]).toEqual([
      "MarkRefundReceived",
      "RefundReceived",
      "refund",
      cancelled!.id,
      "expected",
      "received",
    ]);
  });

  it("stores why each Bill was cancelled and which Bill each Refund came from: a return is told apart from a cancel", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId, fulfilledBillId } = await fulfilled(mickey);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(50000) }));
    ok(await books.execute(mickey, { type: "ReturnBill", billId: fulfilledBillId }));
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));

    const expense = await read(mickey, expenseId);
    expect(expense.bills.map((b) => [b.id, b.cancelReason])).toEqual([
      [expectedBillId, "cancelled"],
      [fulfilledBillId, "returned"],
    ]);
    expect(expense.refunds.map((r) => [r.amount.paise, r.reason, r.billId])).toEqual([
      [50000, "cancelled", expectedBillId],
      [120000, "returned", fulfilledBillId],
      [130000, "cancelled", expectedBillId],
    ]);
  });

  it("refuses receiving a Refund twice, or another Claimant's, and keeps the first date", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [refund] = (await read(mickey, expenseId)).refunds;
    const mark = { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24" } as const;
    expect(await books.execute(await named(), mark)).toEqual({ ok: false, reason: "not_found" });
    ok(await books.execute(mickey, mark));
    expect(await books.execute(mickey, { ...mark, refundedOn: "2026-11-25" })).toEqual({ ok: false, reason: "invalid_transition" });
    expect((await read(mickey, expenseId)).refunds).toMatchObject([{ refundedOn: "2026-11-24", status: "received" }]);
  });

  // Owner decision O4 (3 Dec 2026): money back on a Fulfilled Bill, claimed net by default or in full.
  describe("Partial Refund on a Fulfilled Bill (O4)", () => {
    // A ₹1,000.00 shop Expense whose Invoice is attached: one ready Bill.
    const invoiced = async (actor: Actor) => {
      const expenseId = expenseIdOf(await books.execute(actor, logExpense("shop", 100000)));
      // No command attaches a document yet (LogDocument, Phase 2): the link goes in directly.
      await db.update(bills).set({ paperlessId: 7, kind: "invoice" }).where(eq(bills.expenseId, expenseId));
      const [billId] = (await read(actor, expenseId)).bills.map((b) => b.id);
      return { expenseId, billId: billId! };
    };

    it("claimed net: ₹1,000.00 with ₹200.00 back → the Bill stays ₹1,000.00, ₹800.00 claimable \"₹200.00 refunded\", ready to file once the money is in", async () => {
      const mickey = await named("Mickey");
      const { expenseId, billId } = await invoiced(mickey);
      const made = ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(20000), reason: "partial" }));
      expect(made.events).toMatchObject([{ type: "RefundExpected", expenseId, billId, amount: rupees(20000), reason: "partial", claimAs: "net" }]);
      expect(await read(mickey, expenseId)).toMatchObject({
        status: "open",
        openAmount: rupees(0),
        reason: { code: "refund_owed" },
        bills: [{ id: billId, amount: rupees(100000), claimable: rupees(80000), claimRemark: "₹200.00 refunded", status: "ready" }],
        refunds: [{ amount: rupees(20000), reason: "partial", claimAs: "net", billId, status: "expected" }],
      });
      const [refund] = (await read(mickey, expenseId)).refunds;
      ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24" }));
      // Settled once the ₹800.00 is reimbursed: pinned on the pure core until Claims.
      expect(await read(mickey, expenseId)).toMatchObject({ status: "open", openAmount: rupees(0), reason: { code: "ready_to_file" } });
      expect((await auditRowsOf(mickey)).slice(2).map((r) => [r.command, r.event, r.entity, r.fromState, r.toState])).toEqual([
        ["ExpectRefund", "RefundExpected", "refund", null, "expected"],
        ["MarkRefundReceived", "RefundReceived", "refund", "expected", "received"],
      ]);
    });

    // Owner, 4 Dec 2026: "will manage the difference outside of Dues". Claimed in full, the Refund is history only.
    it("filed in full: the ₹1,000.00 is claimable with no remark, the ₹200.00 recorded for history only, ready to file at once; never marked received", async () => {
      const mickey = await named("Mickey");
      const { expenseId, billId } = await invoiced(mickey);
      ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(20000), reason: "partial", claimAs: "full" }));
      const [refund] = (await read(mickey, expenseId)).refunds;
      expect(refund).toMatchObject({ reason: "partial", claimAs: "full" });
      const before = await auditRowsOf(mickey);
      expect(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24" })).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await auditRowsOf(mickey)).toEqual(before);
      expect(await read(mickey, expenseId)).toMatchObject({
        openAmount: rupees(0),
        reason: { code: "ready_to_file" },
        bills: [{ amount: rupees(100000), claimable: rupees(100000), claimRemark: null, status: "ready" }],
      });
    });

    it("the Order page carries each Refund's claimAs, and shows one claimed in full as handled outside Dues", async () => {
      const mickey = await named("Mickey");
      const { expenseId, expectedBillId } = await order(mickey, 80000);
      const split = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(50000), fulfilledOn: "2026-11-21" }));
      const billId = split.events.flatMap((e) => (e.type === "BillAdded" ? [e.billId] : []))[0]!;
      ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(10000), reason: "partial", claimAs: "full" }));
      ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(5000), reason: "partial" }));
      expect(await books.order(mickey, expenseId)).toMatchObject({
        ok: true,
        order: {
          refunds: [
            { amount: rupees(10000), reason: "partial", claimAs: "full", status: "handled_outside", commands: [] },
            { amount: rupees(5000), reason: "partial", claimAs: "net", status: "expected", commands: ["MarkRefundReceived"] },
          ],
        },
      });
    });

    it("a Bill with nothing back is claimable at its amount; Item cancelled has no choice", async () => {
      const mickey = await named("Mickey");
      const { expenseId } = await invoiced(mickey);
      expect(await read(mickey, expenseId)).toMatchObject({ bills: [{ claimable: rupees(100000), claimRemark: null }] });
      const placed = await order(mickey, 80000);
      ok(await books.execute(mickey, { type: "CancelBill", billId: placed.expectedBillId }));
      expect((await read(mickey, placed.expenseId)).refunds).toMatchObject([{ reason: "cancelled", claimAs: null }]);
    });

    it("refuses more than is left of the Bill, the expected Bill, and an unknown choice, and changes nothing", async () => {
      const mickey = await named("Mickey");
      const { expenseId, billId } = await invoiced(mickey);
      ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(20000), reason: "partial" }));
      const before = await auditRowsOf(mickey);
      // More than is left (₹800.00) is refused; all of it is the Return of the rest (owner P8, below).
      expect(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(80001), reason: "partial", claimAs: "full" })).toEqual({ ok: false, reason: "validation", field: "amount" });
      expect(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(100), reason: "partial", claimAs: "half" as never })).toEqual({ ok: false, reason: "validation", field: "claimAs" });
      const placed = await order(mickey, 80000);
      const afterOrder = await auditRowsOf(mickey);
      expect(await books.execute(mickey, { type: "ExpectRefund", billId: placed.expectedBillId, amount: rupees(100), reason: "partial" })).toEqual({ ok: false, reason: "invalid_transition" });
      expect((await read(mickey, expenseId)).refunds).toHaveLength(1);
      expect(await auditRowsOf(mickey)).toEqual(afterOrder);
      expect(afterOrder.slice(0, before.length)).toEqual(before);
    });

    // Owner P8, 22 Dec 2026: a person can always return the rest.
    it("all that is left after ₹200.00 back is the Return of the rest: ₹800.00 expected back, the Bill cancelled, nothing left open", async () => {
      const mickey = await named("Mickey");
      const { expenseId, billId } = await invoiced(mickey);
      ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(20000), reason: "partial" }));
      ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(80000), reason: "partial" }));
      const after = await read(mickey, expenseId);
      expect(after.refunds.map((r) => [r.reason, r.amount.paise])).toEqual([["partial", 20000], ["returned", 80000]]);
      expect(after.openAmount).toEqual(rupees(0));
    });
  });

  // Owner decision A3: Refund received records the amount actually received; the expected amount unless given.
  it("Refund received with no amount: the ₹800.00 expected is what came back, and the cancelled Order settles", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [refund] = (await read(mickey, expenseId)).refunds;
    expect(ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24" })).events).toEqual([
      { type: "RefundReceived", refundId: refund!.id, expenseId, refundedOn: "2026-11-24", amount: rupees(80000) },
    ]);
    expect(await read(mickey, expenseId)).toMatchObject({
      status: "settled",
      openAmount: rupees(0),
      refunds: [{ amount: rupees(80000), receivedAmount: rupees(80000), status: "received" }],
    });
  });

  it("Refund received for less: ₹800.00 expected, ₹780.00 back after a bank fee → Open amount ₹20.00, \"mismatch ₹20.00\", on both pages", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [refund] = (await read(mickey, expenseId)).refunds;
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24", amount: rupees(78000) }));
    expect(await read(mickey, expenseId)).toMatchObject({
      status: "open",
      openAmount: rupees(2000),
      reason: { code: "mismatch", amount: rupees(2000) },
      refunds: [{ amount: rupees(80000), receivedAmount: rupees(78000), status: "received", refundedOn: "2026-11-24" }],
    });
    const page = await books.order(mickey, expenseId);
    expect(page).toMatchObject({ ok: true, order: { openAmount: rupees(2000), refunds: [{ amount: rupees(80000), receivedAmount: rupees(78000), status: "received" }] } });
    const last = (await auditRowsOf(mickey)).at(-1)!;
    expect([last.command, last.event, last.fromState, last.toState]).toEqual(["MarkRefundReceived", "RefundReceived", "expected", "received"]);
  });

  it("Refund received for more: ₹800.00 expected, ₹820.00 back → Open amount −₹20.00, \"mismatch −₹20.00\"", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [refund] = (await read(mickey, expenseId)).refunds;
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24", amount: rupees(82000) }));
    expect(await read(mickey, expenseId)).toMatchObject({ openAmount: rupees(-2000), reason: { code: "mismatch", amount: rupees(-2000) } });
  });

  // Owner decision A3b: the shortfall is reimbursed.
  it("Claim the difference: ₹800.00 expected, ₹780.00 received → a ₹20.00 No bill \"Refund short by ₹20.00\", ready to file; twice is refused; undo takes it back", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [refund] = (await read(mickey, expenseId)).refunds;
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24", amount: rupees(78000) }));

    const made = ok(await books.execute(mickey, { type: "ClaimRefundShortfall", refundId: refund!.id }));
    expect(made.events).toMatchObject([{ type: "BillAdded", expenseId, kind: "no_bill", amount: rupees(2000), remarks: "Refund short by ₹20.00", fromRefundId: refund!.id }]);
    // Settled once the ₹20.00 is reimbursed: pinned on the pure core until Claims.
    expect(await read(mickey, expenseId)).toMatchObject({
      status: "open",
      openAmount: rupees(0),
      reason: { code: "ready_to_file" },
      bills: [{ status: "cancelled" }, { kind: "no_bill", amount: rupees(2000), claimable: rupees(2000), remarks: "Refund short by ₹20.00", fulfilledOn: "2026-11-19", status: "ready" }],
    });
    expect((await auditRowsOf(mickey)).at(-1)).toMatchObject({ command: "ClaimRefundShortfall", event: "BillAdded", entity: "bill", fromState: null, toState: "ready" });
    const page = await books.order(mickey, expenseId);
    expect(page).toMatchObject({ ok: true, order: { refunds: [{ id: refund!.id, commands: ["UndoClaimRefundShortfall"] }] } });

    const before = await auditRowsOf(mickey);
    expect(await books.execute(mickey, { type: "ClaimRefundShortfall", refundId: refund!.id })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await books.execute(await named(), { type: "ClaimRefundShortfall", refundId: refund!.id })).toEqual({ ok: false, reason: "not_found" });
    expect(await auditRowsOf(mickey)).toEqual(before);

    ok(await books.execute(mickey, { type: "UndoClaimRefundShortfall", refundId: refund!.id }));
    expect(await read(mickey, expenseId)).toMatchObject({ openAmount: rupees(2000), reason: { code: "mismatch", amount: rupees(2000) }, bills: [{ status: "cancelled" }] });
    expect((await auditRowsOf(mickey)).at(-1)).toMatchObject({ command: "UndoClaimRefundShortfall", event: "BillWithdrawn", fromState: "ready", toState: null });
    ok(await books.execute(mickey, { type: "ClaimRefundShortfall", refundId: refund!.id }));
    expect((await read(mickey, expenseId)).bills).toHaveLength(2);
  });

  // Reviewer P1-1: moved or detached, the No bill left the Refund's Expense, Claim the difference was offered again, and
  // the second claim hit bills_from_refund_id_unique (a 500). The shortfall's No bill stays with its Refund.
  describe("a shortfall's No bill stays with its Refund", () => {
    const shortfallBill = async (actor: Actor) => {
      const { expenseId, expectedBillId } = await order(actor, 80000);
      ok(await books.execute(actor, { type: "CancelBill", billId: expectedBillId }));
      const [refund] = (await read(actor, expenseId)).refunds;
      ok(await books.execute(actor, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24", amount: rupees(78000) }));
      const made = ok(await books.execute(actor, { type: "ClaimRefundShortfall", refundId: refund!.id }));
      if (made.events[0]?.type !== "BillAdded") throw new Error("expected BillAdded");
      return { expenseId, refundId: refund!.id, billId: made.events[0].billId };
    };
    const refusedAndUnchanged = async (actor: Actor, command: Command, at: Awaited<ReturnType<typeof shortfallBill>>) => {
      const before = await auditRowsOf(actor);
      expect(await books.execute(actor, command)).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await auditRowsOf(actor)).toEqual(before);
      expect((await read(actor, at.expenseId)).bills.at(-1)).toMatchObject({ id: at.billId, status: "ready" });
      expect(await books.execute(actor, { type: "ClaimRefundShortfall", refundId: at.refundId })).toEqual({ ok: false, reason: "invalid_transition" });
    };

    it("is not moved to another Order", async () => {
      const mickey = await named("Mickey");
      const at = await shortfallBill(mickey);
      const other = await order(mickey, 50000);
      await refusedAndUnchanged(mickey, { type: "MoveBill", billId: at.billId, toExpenseId: other.expenseId }, at);
    });

    it("is not detached", async () => {
      const mickey = await named("Mickey");
      const at = await shortfallBill(mickey);
      await refusedAndUnchanged(mickey, { type: "DetachBill", billId: at.billId }, at);
    });

    it("is not returned", async () => {
      const mickey = await named("Mickey");
      const at = await shortfallBill(mickey);
      await refusedAndUnchanged(mickey, { type: "ReturnBill", billId: at.billId }, at);
    });
  });

  it("refuses a received amount of ₹0.00 or below, and changes nothing", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 80000);
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const [refund] = (await read(mickey, expenseId)).refunds;
    const before = await auditRowsOf(mickey);
    for (const paise of [0, -100])
      expect(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund!.id, refundedOn: "2026-11-24", amount: rupees(paise) })).toEqual({
        ok: false,
        reason: "validation",
        field: "amount",
      });
    expect((await read(mickey, expenseId)).refunds).toMatchObject([{ status: "expected", refundedOn: null, receivedAmount: null }]);
    expect(await auditRowsOf(mickey)).toEqual(before);
  });
});

// Expense corrections and their lock (expense-tracking), through execute. A submitted Claim is pinned on the pure core
// until Claims exist: no command puts a Bill on one yet.
describe("Expense corrections", () => {
  it("Edit before submission: ₹1,000.00 corrected to ₹1,100.00 → the amount changes and an audit entry holds from and to", async () => {
    const mickey = await named("Mickey");
    const expenseId = expenseIdOf(await books.execute(mickey, logExpense("shop", 100000)));

    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, amount: rupees(110000), payee: "Courage Hardware", paidOn: "2026-11-18" }));

    expect(await read(mickey, expenseId)).toMatchObject({
      amount: rupees(110000),
      payee: "Courage Hardware",
      paidOn: "2026-11-18",
      // its bill to come (no document yet) waited for the whole Payment, so it follows it (owner, 23 Dec 2026)
      openAmount: rupees(0),
      bills: [{ amount: rupees(110000) }],
    });
    const last = (await auditRowsOf(mickey)).filter((r) => r.event === "ExpenseCorrected").at(-1)!;
    expect(last).toMatchObject({ command: "CorrectExpense", event: "ExpenseCorrected", entity: "expense", entityId: expenseId, fromState: "open", toState: "open" });
    expect(last.payload).toEqual({
      type: "ExpenseCorrected",
      expenseId,
      changes: {
        amount: { from: rupees(100000), to: rupees(110000) },
        payee: { from: "Gizmo Parts Bazaar", to: "Courage Hardware" },
        paidOn: { from: "2026-11-19", to: "2026-11-18" },
      },
    });
  });

  it("keeping every value writes no audit entry; another Claimant's Expense is not_found", async () => {
    const mickey = await named("Mickey");
    const expenseId = expenseIdOf(await books.execute(mickey, logExpense("shop", 100000)));
    expect(await books.execute(mickey, { type: "CorrectExpense", expenseId, amount: rupees(100000) })).toEqual({ ok: true, events: [], jobs: [] });
    expect(await books.execute(await named(), { type: "CorrectExpense", expenseId, amount: rupees(1) })).toEqual({ ok: false, reason: "not_found" });
    expect(await auditRowsOf(mickey)).toHaveLength(2);
    expect(await read(mickey, expenseId)).toMatchObject({ amount: rupees(100000) });
  });

  // An Order expects one Bill for the full Payment (W2.1); mismatch exists only once nothing is expected (FUNCTIONAL §3.1).
  it("Order Payment corrected: ₹1,000.00 → ₹900.00 moves the expected Bill to ₹900.00, Open amount ₹0.00 to the end", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 100000);

    const corrected = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, amount: rupees(90000) }));
    expect(corrected.events).toEqual([
      { type: "ExpenseCorrected", expenseId, changes: { amount: { from: rupees(100000), to: rupees(90000) } } },
      { type: "ExpectedBillReduced", billId: expectedBillId, expenseId, amount: rupees(90000) },
    ]);
    expect(await read(mickey, expenseId)).toMatchObject({
      amount: rupees(90000),
      openAmount: rupees(0),
      reason: { code: "awaiting_goods" },
      bills: [{ amount: rupees(90000), status: "expected" }],
    });
    expect((await auditRowsOf(mickey)).slice(-2).map((r) => [r.event, r.entity])).toEqual([
      ["ExpenseCorrected", "expense"],
      ["ExpectedBillReduced", "bill"],
    ]);

    // A ₹600.00 Invoice leaves ₹300.00 expected; cancelling it makes a ₹300.00 Refund. Nothing goes negative.
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(60000), fulfilledOn: "2026-11-21" }));
    ok(await books.execute(mickey, { type: "CancelBill", billId: expectedBillId }));
    const expense = await read(mickey, expenseId);
    expect(expense.openAmount).toEqual(rupees(0));
    expect(expense.bills.map((b) => [b.amount?.paise, b.status])).toEqual([
      [30000, "cancelled"],
      [60000, "expected"],
    ]);
    expect(expense.refunds.map((r) => r.amount.paise)).toEqual([30000]);
  });

  it("Order Payment corrected up: ₹1,000.00 → ₹1,250.00 grows the expected Bill to ₹1,250.00", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 100000);
    const corrected = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, amount: rupees(125000) }));
    expect(corrected.events[1]).toEqual({ type: "ExpectedBillIncreased", billId: expectedBillId, expenseId, amount: rupees(125000) });
    expect(await read(mickey, expenseId)).toMatchObject({ openAmount: rupees(0), bills: [{ amount: rupees(125000), status: "expected" }] });
  });

  // Owner money rule (never block): to exactly what is Fulfilled, nothing is expected any more, so the expected Bill is used
  // up; below that the rest is a Mismatch, never refused (money gaps item 4). The arrived bill doesn't follow: the used-up
  // one can still come back (payment round 3).
  it("a Payment correction of ₹3,000.00 with ₹1,200.00 Fulfilled: to ₹1,200.00 uses the expected Bill up; to ₹1,000.00 leaves a ₹200.00 Mismatch", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 300000);
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(120000), fulfilledOn: "2026-11-21" }));
    const events = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, amount: rupees(120000) })).events;
    expect(events).toContainEqual({ type: "BillCancelled", billId: expectedBillId, expenseId, reason: "used_up" });
    expect(await read(mickey, expenseId)).toMatchObject({ amount: rupees(120000), openAmount: rupees(0) });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, amount: rupees(100000) }));
    expect(await read(mickey, expenseId)).toMatchObject({ amount: rupees(100000), openAmount: rupees(-20000) });
  });
});

// Bill corrections after a document is attached (expense-tracking), through execute.
describe("Bill corrections", () => {
  it("Reader got the amount wrong: ₹1,180.00 → ₹1,108.00 shows differs from the document until confirmed, each step audited", async () => {
    const mickey = await named("Mickey");
    const expenseId = expenseIdOf(await books.execute(mickey, logExpense("shop", 118000)));
    // No command attaches a document yet (LogDocument, Phase 2): the link and kind go in directly.
    await db.update(bills).set({ paperlessId: 7, kind: "invoice" }).where(eq(bills.expenseId, expenseId));
    const billId = (await read(mickey, expenseId)).bills[0]!.id;

    ok(await books.execute(mickey, { type: "CorrectBill", billId, amount: rupees(110800), billNo: "GPB/2611/042", billDate: "2026-11-18" }));
    expect((await read(mickey, expenseId)).bills).toMatchObject([
      { amount: rupees(110800), billNo: "GPB/2611/042", billDate: "2026-11-18", differs: true, status: "ready" },
    ]);
    const [corrected, confirmed] = (await auditRowsOf(mickey)).slice(-2) as [AuditRow, AuditRow];
    // what the Claimant typed counts as confirmed (task 3.2b): a later Reading never overwrites it
    expect(confirmed).toMatchObject({ command: "CorrectBill", event: "FieldsConfirmed", entityId: billId, payload: { fields: ["total", "billNo", "date"] } });
    expect(corrected).toMatchObject({ command: "CorrectBill", event: "BillCorrected", entity: "bill", entityId: billId, fromState: "ready", toState: "ready" });
    expect(corrected.payload).toMatchObject({ changes: { amount: { from: rupees(118000), to: rupees(110800) } }, differs: true });

    ok(await books.execute(mickey, { type: "ConfirmDiffers", billId }));
    expect((await read(mickey, expenseId)).bills).toMatchObject([{ amount: rupees(110800), differs: false }]);
    expect((await auditRowsOf(mickey)).at(-1)).toMatchObject({ command: "ConfirmDiffers", event: "DiffersConfirmed", entityId: billId });
  });

  it("refuses a Bill without its document and changes nothing", async () => {
    const mickey = await named("Mickey");
    const expenseId = expenseIdOf(await books.execute(mickey, logExpense("shop", 118000)));
    const billId = (await read(mickey, expenseId)).bills[0]!.id;
    expect(await books.execute(mickey, { type: "CorrectBill", billId, amount: rupees(110800) })).toEqual({ ok: false, reason: "invalid_transition" });
    expect((await read(mickey, expenseId)).bills).toMatchObject([{ amount: rupees(118000), differs: false }]);
    expect(await auditRowsOf(mickey)).toHaveLength(2);
  });

  it("a Fulfilled Bill corrected on an Order still expecting goods moves the difference to the expected Bill", async () => {
    const mickey = await named("Mickey");
    // ₹3,000.00 Order, ₹1,200.00 Fulfilled with its Invoice document: ₹1,800.00 still expected.
    const { expenseId, expectedBillId } = await order(mickey, 300000);
    const split = ok(
      await books.execute(mickey, { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(120000), fulfilledOn: "2026-11-21" }),
    );
    const billId = (split.events[1] as { billId: string }).billId;
    await db.update(bills).set({ paperlessId: 7, kind: "invoice" }).where(eq(bills.id, billId));

    const corrected = ok(await books.execute(mickey, { type: "CorrectBill", billId, amount: rupees(100000) }));
    expect(corrected.events[1]).toEqual({ type: "ExpectedBillIncreased", billId: expectedBillId, expenseId, amount: rupees(200000) });
    expect(await read(mickey, expenseId)).toMatchObject({
      openAmount: rupees(0),
      bills: [{ amount: rupees(200000), status: "expected" }, { amount: rupees(100000), differs: true }],
    });

    ok(await books.execute(mickey, { type: "CorrectBill", billId, amount: rupees(150000) }));
    expect((await read(mickey, expenseId)).bills.map((b) => b.amount?.paise)).toEqual([150000, 150000]);
    // ₹3,000.00 covers what was still expected: the expected Bill is used up (cancelled, no Refund), never refused.
    const whole = ok(await books.execute(mickey, { type: "CorrectBill", billId, amount: rupees(300000) }));
    expect(whole.events[1]).toEqual({ type: "BillCancelled", billId: expectedBillId, expenseId, reason: "used_up" });
    expect(await read(mickey, expenseId)).toMatchObject({ openAmount: rupees(0), bills: [{ status: "covered_by_another_bill" }, { amount: rupees(300000) }] });
  });
});

// Closing an Expense (expense-tracking; FUNCTIONAL §3.1), through execute. A submitted Claim is pinned on the pure core.
describe("Closing an Expense", () => {
  // ₹3,000.00 Order: ₹1,200.00 Fulfilled, then ₹500.00 of the ₹1,800.00 remainder cancelled (an expected Refund).
  const withRefund = async (actor: Actor) => {
    const { expenseId, expectedBillId } = await order(actor, 300000);
    ok(await books.execute(actor, { type: "SplitExpectedBill", billId: expectedBillId, amount: rupees(120000), fulfilledOn: "2026-11-21" }));
    ok(await books.execute(actor, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(50000) }));
    const expense = await read(actor, expenseId);
    return { expenseId, refundId: expense.refunds[0]!.id };
  };
  const retag = (expenseId: string, addTags: string[]) => retagJob({ expenseId }, addTags);

  it("Close as written off: unclaimed Bills cancelled, the ₹500.00 Refund written off, closed, and the retag job enqueued", async () => {
    const mickey = await named("Mickey");
    const { expenseId, refundId } = await withRefund(mickey);
    jobs.length = 0;

    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "written_off", refunds: { [refundId]: "written_off" } }));

    const expense = await read(mickey, expenseId);
    expect(expense).toMatchObject({ status: "closed", closedReason: "written_off", reason: null });
    expect(expense.bills.map((b) => [b.amount?.paise, b.status, b.cancelReason])).toEqual([
      [130000, "cancelled", "cancelled"],
      [120000, "cancelled", "cancelled"],
    ]);
    expect(expense.refunds).toMatchObject([{ amount: rupees(50000), status: "written_off", refundedOn: null }]);
    // ₹3,000.00 − no live Bills − no Refunds left in Σ Refunds − ₹500.00 written off.
    expect(expense.openAmount).toEqual(rupees(250000));
    expect(jobs).toEqual([retag(expenseId, [])]);
    expect((await auditRowsOf(mickey)).slice(-4).map((r) => [r.event, r.entity, r.fromState, r.toState])).toEqual([
      ["BillCancelled", "bill", "expected", "cancelled"],
      ["BillCancelled", "bill", "expected", "cancelled"],
      ["RefundWrittenOff", "refund", "expected", "written_off"],
      ["ExpenseClosed", "expense", "open", "closed"],
    ]);
  });

  it("sums every written-off amount: ₹500.00 and ₹300.00 written off on closing count ₹800.00", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await order(mickey, 300000);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(50000) }));
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(30000) }));
    const [first, second] = (await read(mickey, expenseId)).refunds;

    const refunds = { [first!.id]: "written_off", [second!.id]: "written_off" } as const;
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "written_off", refunds }));

    // ₹3,000.00 − ₹800.00 written off; the ₹2,200.00 remainder Bill is cancelled.
    expect(await read(mickey, expenseId)).toMatchObject({ status: "closed", closedReason: "written_off", openAmount: rupees(220000) });
  });

  it("Duplicate keeps the Refund expected, adds no tag, and the Refund is still received later", async () => {
    const mickey = await named("Mickey");
    const { expenseId, refundId } = await withRefund(mickey);
    jobs.length = 0;
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "duplicate", refunds: { [refundId]: "expected" } }));
    expect(jobs).toEqual([retag(expenseId, [])]);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId, refundedOn: "2026-11-26" }));
    expect(await read(mickey, expenseId)).toMatchObject({ status: "closed", openAmount: rupees(250000), refunds: [{ status: "received" }] });
  });

  it("refuses closing without an answer for each expected Refund: nothing changes and no job is enqueued", async () => {
    const mickey = await named("Mickey");
    const { expenseId } = await withRefund(mickey);
    const before = await auditRowsOf(mickey);
    jobs.length = 0;
    expect(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "written_off", refunds: {} })).toEqual({
      ok: false,
      reason: "validation",
      field: "refunds",
    });
    expect(jobs).toEqual([]);
    expect(await auditRowsOf(mickey)).toEqual(before);
    expect(await read(mickey, expenseId)).toMatchObject({ status: "open", closedReason: null });
  });
});

// The Order page and closing what is left of an Order (W2.9), through execute and the order() query. Spec figures.
describe("The Order page", () => {
  // A ₹4,870.00 Order for "PLA filament and nozzles" with Invoices of the given amounts Fulfilled.
  const orderWith = async (actor: Actor, ...fulfilled: number[]) => {
    const logged = ok(await books.execute(actor, logExpense("online", 487000, { whatFor: "PLA filament and nozzles", orderRef: "402-0000000-0000042" })));
    const [e, b] = logged.events;
    if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an Order");
    const billIds: string[] = [];
    for (const paise of fulfilled) {
      const split = ok(await books.execute(actor, { type: "SplitExpectedBill", billId: b.billId, amount: rupees(paise), fulfilledOn: "2026-11-21" }));
      billIds.push((split.events[1] as { billId: string }).billId);
    }
    return { expenseId: e.expenseId, expectedBillId: b.billId, billIds };
  };
  const page = async (actor: Actor, id: string) => {
    const result = await books.order(actor, id);
    if (!result.ok) throw new Error("expected the Order");
    return result.order;
  };

  it("Page contents: ₹4,870.00 paid, a ₹2,100.00 Bill → the Payment first, the Bill with seller and status, \"Still expected ₹2,770\"", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId, billIds } = await orderWith(mickey, 210000);
    const shown = await page(mickey, expenseId);
    expect(Object.keys(shown)[0]).toBe("payment");
    expect(shown).toMatchObject({
      payment: { amount: rupees(487000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", orderRef: "402-0000000-0000042", whatFor: "PLA filament and nozzles" },
      status: "open",
      openAmount: rupees(0),
      bills: [{ id: billIds[0], amount: rupees(210000), seller: null, status: "expected", commands: ["MoveBill", "DetachBill"] }],
      refunds: [],
      stillExpected: { billId: expectedBillId, amount: rupees(277000), ask: "three_way", commands: ["ExpectRefund", "CloseOrder"] },
      closedOut: null,
    });
    expect(shown.payment.reference).toMatch(/^E-[1-9]\d*$/);
    expect(shown.bills[0]!.reference).toMatch(/^B-[1-9]\d*$/);
    // Every id goes with its Reference (ADR 0005).
    expect(shown.payment.id).toBe(expenseId);
    const expectedRef = (await read(mickey, expenseId)).bills.find((b) => b.id === expectedBillId)!.reference;
    expect(shown.stillExpected).toMatchObject({ billId: expectedBillId, reference: expectedRef });
  });

  it("Item cancelled: ₹500.00 of the expected ₹2,770.00 → an expected Refund of ₹500.00, ₹2,270.00 expected, Refund received offered", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await orderWith(mickey, 210000);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: expectedBillId, amount: rupees(50000) }));
    expect(await page(mickey, expenseId)).toMatchObject({
      refunds: [{ amount: rupees(50000), status: "expected", commands: ["MarkRefundReceived"] }],
      stillExpected: { amount: rupees(227000) },
    });
  });

  it("is not_found for an Expense that is not an online Order", async () => {
    const mickey = await named("Mickey");
    const shop = expenseIdOf(await books.execute(mickey, logExpense("shop", 25000)));
    expect(await books.order(mickey, shop)).toEqual({ ok: false, reason: "not_found" });
  });

  it("is not_found for another Claimant's Order", async () => {
    const { expenseId } = await orderWith(await named());
    expect(await books.order(await named(), expenseId)).toEqual({ ok: false, reason: "not_found" });
  });

  it("Leftover of ₹10.00 or more asks the three-way question; ₹1.00 asks \"Close the order?\"", async () => {
    const mickey = await named("Mickey");
    const ten = await orderWith(mickey, 486000);
    expect((await page(mickey, ten.expenseId)).stillExpected).toMatchObject({ amount: rupees(1000), ask: "three_way" });
    const one = await orderWith(mickey, 486900);
    expect((await page(mickey, one.expenseId)).stillExpected).toMatchObject({ amount: rupees(100), ask: "close_order", choices: ["not_claiming"] });
  });

  it("Leftover under ₹10: never silent until answered; yes writes the ₹1.00 off like Not claiming", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await orderWith(mickey, 486900);
    expect(await page(mickey, expenseId)).toMatchObject({ status: "open", reason: { code: "awaiting_goods" }, stillExpected: { ask: "close_order" } });
    ok(await books.execute(mickey, { type: "CloseOrder", billId: expectedBillId, choice: "not_claiming" }));
    expect(await page(mickey, expenseId)).toMatchObject({
      openAmount: rupees(0),
      stillExpected: null,
      closedOut: { choice: "not_claiming", amount: rupees(100), commands: ["UndoCloseOrder"] },
    });
    expect(await writtenOff(expenseId)).toEqual([{ billId: expectedBillId, amountPaise: 100 }]);
  });

  const writtenOff = (expenseId: string) =>
    db.select({ billId: writeOffs.billId, amountPaise: writeOffs.amountPaise }).from(writeOffs).where(eq(writeOffs.expenseId, expenseId));

  // ₹4,870.00 − ₹2,100.00 − ₹2,500.00: ₹270.00 has no invoice.
  it("Refund coming: an expected Refund of ₹270.00, Refund received offered; undo → ₹270.00 expected again", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await orderWith(mickey, 210000, 250000);
    ok(await books.execute(mickey, { type: "CloseOrder", billId: expectedBillId, choice: "refund_coming" }));
    expect(await page(mickey, expenseId)).toMatchObject({
      openAmount: rupees(0),
      reason: { code: "refund_owed" },
      refunds: [{ amount: rupees(27000), reason: "cancelled", status: "expected", commands: ["MarkRefundReceived"] }],
      stillExpected: null,
      closedOut: { choice: "refund_coming", amount: rupees(27000), commands: ["UndoCloseOrder"] },
    });

    ok(await books.execute(mickey, { type: "UndoCloseOrder", billId: expectedBillId }));
    expect(await page(mickey, expenseId)).toMatchObject({ refunds: [], stillExpected: { amount: rupees(27000), ask: "three_way" }, closedOut: null });
    expect((await auditRowsOf(mickey)).slice(-4)).toMatchObject([
      { command: "CloseOrder", event: "ExpectedBillClosedOut", entityId: expectedBillId, fromState: "expected", toState: "cancelled" },
      { command: "CloseOrder", event: "RefundExpected", fromState: null, toState: "expected" },
      { command: "UndoCloseOrder", event: "RefundWithdrawn", fromState: "expected", toState: null },
      { command: "UndoCloseOrder", event: "ExpectedBillReopened", entityId: expectedBillId, fromState: "cancelled", toState: "expected" },
    ]);
  });

  it("Claim without a bill: a ready No bill of ₹270.00 with the Order's What for and remark \"No invoice from seller\", editable; undo removes it", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await orderWith(mickey, 210000, 250000);
    ok(await books.execute(mickey, { type: "CloseOrder", billId: expectedBillId, choice: "claim_without_bill" }));
    const shown = await page(mickey, expenseId);
    const noBill = shown.bills[2]!;
    expect(noBill).toMatchObject({
      kind: "no_bill",
      amount: rupees(27000),
      description: "PLA filament and nozzles",
      remarks: "No invoice from seller",
      status: "ready",
    });
    expect(shown).toMatchObject({ openAmount: rupees(0), closedOut: { choice: "claim_without_bill" } });

    ok(await books.execute(mickey, { type: "CorrectBill", billId: noBill.id, remarks: "No invoice from seller; asked twice" }));
    expect((await page(mickey, expenseId)).bills[2]).toMatchObject({ remarks: "No invoice from seller; asked twice", differs: false });

    ok(await books.execute(mickey, { type: "UndoCloseOrder", billId: expectedBillId }));
    expect(await page(mickey, expenseId)).toMatchObject({ stillExpected: { amount: rupees(27000) }, closedOut: null });
    expect((await page(mickey, expenseId)).bills).toHaveLength(2);
    expect(await db.select().from(bills).where(eq(bills.id, noBill.id))).toEqual([]);
  });

  it("Not claiming: ₹270.00 written off, counted in the Open amount, nothing filed; undo → ₹270.00 expected again", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await orderWith(mickey, 210000, 250000);
    ok(await books.execute(mickey, { type: "CloseOrder", billId: expectedBillId, choice: "not_claiming" }));
    expect(await page(mickey, expenseId)).toMatchObject({ openAmount: rupees(0), refunds: [], stillExpected: null, closedOut: { choice: "not_claiming" } });
    expect((await page(mickey, expenseId)).bills.map((b) => b.status)).toEqual(["expected", "expected"]);
    expect(await writtenOff(expenseId)).toEqual([{ billId: expectedBillId, amountPaise: 27000 }]);
    // A closed-out remainder reads as closed out, not as Item cancelled, with its Reference beside its id.
    const closedBill = (await read(mickey, expenseId)).bills.find((b) => b.id === expectedBillId)!;
    expect(closedBill).toMatchObject({ status: "cancelled", cancelReason: "cancelled", closedAs: "not_claiming" });
    expect((await page(mickey, expenseId)).closedOut).toMatchObject({ billId: expectedBillId, reference: closedBill.reference });

    ok(await books.execute(mickey, { type: "UndoCloseOrder", billId: expectedBillId }));
    expect(await writtenOff(expenseId)).toEqual([]);
    expect(await page(mickey, expenseId)).toMatchObject({ openAmount: rupees(0), stillExpected: { amount: rupees(27000) } });
  });

  it("Undo after lock is refused: the ₹270.00 Refund received, undo is locked and nothing changes", async () => {
    const mickey = await named("Mickey");
    const { expenseId, expectedBillId } = await orderWith(mickey, 210000, 250000);
    ok(await books.execute(mickey, { type: "CloseOrder", billId: expectedBillId, choice: "refund_coming" }));
    const refundId = (await page(mickey, expenseId)).refunds[0]!.id;
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId, refundedOn: "2026-11-28" }));
    const rows = (await auditRowsOf(mickey)).length;
    expect(await books.execute(mickey, { type: "UndoCloseOrder", billId: expectedBillId })).toEqual({ ok: false, reason: "locked" });
    expect(await page(mickey, expenseId)).toMatchObject({ refunds: [{ status: "received" }], closedOut: { commands: [] } });
    expect(await auditRowsOf(mickey)).toHaveLength(rows);
  });

  it("Move: the ₹2,100.00 Bill belongs to the Claimant's other Order, whose expected Bill shrinks; both Open amounts stay ₹0.00", async () => {
    const mickey = await named("Mickey");
    const from = await orderWith(mickey, 210000);
    const to = await order(mickey, 300000);
    ok(await books.execute(mickey, { type: "MoveBill", billId: from.billIds[0]!, toExpenseId: to.expenseId }));
    expect(await page(mickey, from.expenseId)).toMatchObject({ bills: [], openAmount: rupees(0), stillExpected: { amount: rupees(487000) } });
    expect(await page(mickey, to.expenseId)).toMatchObject({
      bills: [{ id: from.billIds[0], amount: rupees(210000) }],
      openAmount: rupees(0),
      stillExpected: { amount: rupees(90000) },
    });
    expect((await auditRowsOf(mickey)).slice(-3)).toMatchObject([
      { command: "MoveBill", event: "ExpectedBillIncreased", entityId: from.expectedBillId },
      { command: "MoveBill", event: "BillMoved", entityId: from.billIds[0], fromState: "expected", toState: "expected" },
      { command: "MoveBill", event: "ExpectedBillReduced", entityId: to.expectedBillId },
    ]);
  });

  it("Move a ₹500.00 Bill into an Order expecting ₹500.00: its expected Bill is cancelled with no Refund; Open amount ₹0.00", async () => {
    const mickey = await named("Mickey");
    const from = await orderWith(mickey, 50000);
    const to = await order(mickey, 50000);
    ok(await books.execute(mickey, { type: "MoveBill", billId: from.billIds[0]!, toExpenseId: to.expenseId }));
    expect(await page(mickey, to.expenseId)).toMatchObject({ openAmount: rupees(0), refunds: [], stillExpected: null, bills: [{ id: from.billIds[0] }] });
    expect((await read(mickey, to.expenseId)).bills.find((b) => b.id === to.expectedBillId)).toMatchObject({ status: "covered_by_another_bill", cancelReason: "used_up" });
    expect(await page(mickey, from.expenseId)).toMatchObject({ openAmount: rupees(0), stillExpected: { amount: rupees(487000) } });
  });

  it("Move to another Claimant's Expense is not_found and nothing changes", async () => {
    const mickey = await named("Mickey");
    const from = await orderWith(mickey, 210000);
    const foreign = await order(await named(), 300000);
    const rows = (await auditRowsOf(mickey)).length;
    expect(await books.execute(mickey, { type: "MoveBill", billId: from.billIds[0]!, toExpenseId: foreign.expenseId })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, { type: "MoveBill", billId: from.billIds[0]!, toExpenseId: "not-a-uuid" })).toEqual({ ok: false, reason: "not_found" });
    expect((await page(mickey, from.expenseId)).bills).toHaveLength(1);
    expect(await auditRowsOf(mickey)).toHaveLength(rows);
  });

  it("Detach: the ₹2,100.00 Bill becomes its own invoice-only Expense with a Reference from the database; the audit records both", async () => {
    const mickey = await named("Mickey");
    const { expenseId, billIds } = await orderWith(mickey, 210000);
    const detached = ok(await books.execute(mickey, { type: "DetachBill", billId: billIds[0]! }));
    const logged = detached.events.find((e) => e.type === "ExpenseLogged");
    if (logged?.type !== "ExpenseLogged") throw new Error("expected a new Expense");
    expect(await read(mickey, logged.expenseId)).toMatchObject({
      status: "open",
      amount: rupees(210000),
      openAmount: rupees(0),
      bills: [{ id: billIds[0], amount: rupees(210000) }],
    });
    expect((await read(mickey, logged.expenseId)).reference).toMatch(/^E-[1-9]\d*$/);
    expect(await page(mickey, expenseId)).toMatchObject({ bills: [], openAmount: rupees(0), stillExpected: { amount: rupees(487000) } });
    expect((await auditRowsOf(mickey)).slice(-2)).toMatchObject([
      { command: "DetachBill", event: "ExpenseLogged", entity: "expense", entityId: logged.expenseId, fromState: null, toState: "open" },
      { command: "DetachBill", event: "BillMoved", entity: "bill", entityId: billIds[0] },
    ]);
  });
});

// identity-access "Role gate" and "Admin sees everything", design D5 and D6: the Actor is the only input that decides
// identity, and every command and query goes through the one Seam.
describe("Authorization at the Actor Seam", () => {

  // One Claimant's Order with a Fulfilled Bill, its expected remainder and an expected Refund, so every command has a target.
  const books3000 = async (actor: Actor) => {
    const placed = await order(actor, 300000);
    const split = ok(
      await books.execute(actor, { type: "SplitExpectedBill", billId: placed.expectedBillId, amount: rupees(120000), fulfilledOn: "2026-11-21" }),
    );
    const added = split.events[1];
    if (added?.type !== "BillAdded") throw new Error("expected BillAdded");
    const expected = ok(await books.execute(actor, { type: "ExpectRefund", billId: placed.expectedBillId, amount: rupees(50000) }));
    const refund = expected.events.find((e) => e.type === "RefundExpected");
    if (refund?.type !== "RefundExpected") throw new Error("expected RefundExpected");
    // The owner's own Purpose in Makerspace, made after the Order so the Order is in none: CorrectExpense links to it.
    const made = ok(await books.execute(actor, { type: "CreatePurpose", name: "Robotics trip", fundId: MAKERSPACE })).events[0];
    if (made?.type !== "PurposeCreated") throw new Error("expected PurposeCreated");
    // Two entries without a bill, ready at once: one on a draft Claim, one ready for it (tasks 4.1, 4.2).
    const entry = async () => {
      const logged = ok(await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(6000), paidOn: "2026-11-19", whatFor: "Auto to hardware market" }));
      const bill = logged.events[1];
      if (bill?.type !== "BillAdded") throw new Error("expected BillAdded");
      return bill.billId;
    };
    // A draft of these Bills, named as its package build will name it (task 4.8): no command names one yet.
    const draft = async (billIds: string[], name: string) => {
      const created = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events[0];
      if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
      await db.update(claims).set({ name, nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
      return created.claimId;
    };
    const sent = async (name: string) => {
      const billId = await entry();
      const claimId = await draft([billId], name);
      ok(await books.execute(actor, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
      return { billId, claimId };
    };
    // A submitted Claim to recall or reimburse.
    const sentClaimId = (await sent("2026/November1")).claimId;
    const [claimedBillId, readyBillId] = [await entry(), await entry()];
    const claimId = await draft([claimedBillId], "2026/November3");
    return { ...placed, fulfilledBillId: added.billId, refundId: refund.refundId, purposeId: made.purposeId, claimId, claimedBillId, readyBillId, sentClaimId };
  };
  type Target = Awaited<ReturnType<typeof books3000>>;
  /** Beside books3000: an invoice Intake auto-attaches to a shop's waiting Bill, and two unreadable-reference confirmations, the second asking "Same payment as E-x?". */
  const attached = async (owner: Actor) => {
    const intake: Actor = { ...owner, via: "intake" };
    ok(await books.execute(owner, { type: "LogExpense", kind: "shop", amount: rupees(234500), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" }));
    const read = { type: "bill" as const, total: rupees(234500), billDate: "2026-11-20", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: null, expenseId: null };
    const attach = ok(await books.execute(intake, { type: "LogDocument", paperlessId: nextPaperlessId++, read, billKind: "invoice", billNo: "GP-7" })).events.find((e) => e.type === "AutoAttached");
    const confirmation = async () =>
      ok(
        await books.execute(intake, {
          type: "LogDocument",
          paperlessId: nextPaperlessId++,
          read: { type: "payment", amount: rupees(7700), paidOn: "2026-11-20", payee: "Gizmo Parts Bazaar", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() },
        }),
      ).events[0];
    await confirmation();
    const asker = await confirmation();
    if (attach?.type !== "AutoAttached" || asker?.type !== "ExpenseLogged" || !asker.samePaymentAs) throw new Error("expected an auto-attach and a Same payment question");
    return { attachedBillId: attach.billId, askerId: asker.expenseId };
  };

  // Every command, one each: a Command type missing here fails the typecheck, so a new operation cannot skip these tests.
  let nextPaperlessId = 700_000_000 + Math.floor(Math.random() * 100_000_000);
  // attachedBillId: a Bill an automatic attach gave its document; askerId: an Expense asking "Same payment as E-x?" (attached()).
  const everyCommand = (t: Target & { attachedBillId?: string; askerId?: string }, otherExpenseId = t.expenseId): { [T in Command["type"]]: Extract<Command, { type: T }> } => ({
    LogExpense: logExpense("shop", 100),
    LogNoBillEntry: { type: "LogNoBillEntry", kind: "service", amount: rupees(6000), paidOn: "2026-11-20", whatFor: "Auto to hardware market" },
    SplitExpectedBill: { type: "SplitExpectedBill", billId: t.expectedBillId, amount: rupees(100), fulfilledOn: "2026-11-22" },
    ExpectRefund: { type: "ExpectRefund", billId: t.expectedBillId, amount: rupees(100) },
    CancelBill: { type: "CancelBill", billId: t.expectedBillId },
    ReturnBill: { type: "ReturnBill", billId: t.fulfilledBillId },
    // ₹490.00 of the ₹500.00 expected, so Claim the difference has a shortfall to claim (A3b).
    MarkRefundReceived: { type: "MarkRefundReceived", refundId: t.refundId, refundedOn: "2026-11-25", amount: rupees(49000) },
    ClaimRefundShortfall: { type: "ClaimRefundShortfall", refundId: t.refundId },
    UndoClaimRefundShortfall: { type: "UndoClaimRefundShortfall", refundId: t.refundId },
    CorrectExpense: { type: "CorrectExpense", expenseId: t.expenseId, amount: rupees(310000), purposeId: t.purposeId, whatFor: "PLA filament" },
    AddPart: { type: "AddPart", expenseId: t.expenseId, amount: rupees(100), paidOn: "2026-11-20" },
    // No part has this key: a part's is fresh from AddPart (payment-parts.test.ts reaches both).
    CorrectPart: { type: "CorrectPart", partId: t.expenseId, amount: rupees(200) },
    RemovePart: { type: "RemovePart", partId: t.expenseId },
    CorrectBill: { type: "CorrectBill", billId: t.fulfilledBillId, remarks: "Edited" },
    ConfirmDiffers: { type: "ConfirmDiffers", billId: t.fulfilledBillId },
    ConfirmFields: { type: "ConfirmFields", billId: t.fulfilledBillId, fields: ["total"] },
    UnconfirmFields: { type: "UnconfirmFields", billId: t.fulfilledBillId, fields: ["total"] },
    MarkNotOnBill: { type: "MarkNotOnBill", billId: t.fulfilledBillId, field: "gstin" },
    ReviseExtraction: { type: "ReviseExtraction", billId: t.fulfilledBillId, total: rupees(110000) },
    CloseExpense: { type: "CloseExpense", expenseId: t.expenseId, reason: "written_off", refunds: { [t.refundId]: "expected" } },
    CloseOrder: { type: "CloseOrder", billId: t.expectedBillId, choice: "not_claiming" },
    UndoCloseOrder: { type: "UndoCloseOrder", billId: t.expectedBillId },
    MoveBill: { type: "MoveBill", billId: t.fulfilledBillId, toExpenseId: otherExpenseId },
    DetachBill: { type: "DetachBill", billId: t.fulfilledBillId },
    RaiseCheck: { type: "RaiseCheck", billId: t.fulfilledBillId, couldAlsoBe: [otherExpenseId] },
    ConfirmMatch: { type: "ConfirmMatch", billId: t.fulfilledBillId },
    CreateClaim: { type: "CreateClaim", billIds: [t.readyBillId] },
    AddBill: { type: "AddBill", claimId: t.claimId, billId: t.readyBillId },
    RemoveBill: { type: "RemoveBill", billId: t.claimedBillId },
    DiscardClaim: { type: "DiscardClaim", claimId: t.claimId },
    AttachClaimForm: { type: "AttachClaimForm", claimId: t.claimId, linesDigest: "0".repeat(64), templates: noTemplates },
    SubmitClaim: { type: "SubmitClaim", claimId: t.claimId, submittedOn: "2026-11-25" },
    RecallClaim: { type: "RecallClaim", claimId: t.sentClaimId }, // with the named draft beside it, which joins it (C3)
    MarkReimbursed: { type: "MarkReimbursed", claimId: t.sentClaimId, reimbursedOn: "2026-11-30" },
    MarkAsPayback: { type: "MarkAsPayback", expenseId: t.expenseId },
    UndoMarkAsPayback: { type: "UndoMarkAsPayback", expenseId: t.expenseId },
    OfferPaybackLink: { type: "OfferPaybackLink", billId: t.fulfilledBillId },
    WithdrawPaybackOffer: { type: "WithdrawPaybackOffer", billId: t.fulfilledBillId },
    AnswerPaybackLink: { type: "AnswerPaybackLink", billId: t.fulfilledBillId, answer: "yes" },
    UndoPaybackLink: { type: "UndoPaybackLink", billId: t.fulfilledBillId },
    KeepWhich: { type: "KeepWhich", billId: t.readyBillId, otherId: t.fulfilledBillId, keep: t.fulfilledBillId },
    UndoKeepWhich: { type: "UndoKeepWhich", expenseId: t.expenseId },
    AnswerSamePayment: { type: "AnswerSamePayment", expenseId: t.askerId ?? t.expenseId, answer: "different" },
    // No merge is offered on these Expenses: refused as invalid_transition, after its owner's checks.
    AnswerMerge: { type: "AnswerMerge", expenseId: t.expenseId, answer: "separate" },
    // The other Order, which no Claim holds: Delete is accepted there, and its Undo right after.
    DeleteExpense: { type: "DeleteExpense", expenseId: otherExpenseId },
    UndoDeleteExpense: { type: "UndoDeleteExpense", expenseId: otherExpenseId },
    UndoAttach: { type: "UndoAttach", billId: t.attachedBillId ?? t.fulfilledBillId },
    MoveAttach: { type: "MoveAttach", billId: t.attachedBillId ?? t.fulfilledBillId, toExpenseId: otherExpenseId },
    AcknowledgeNotice: { type: "AcknowledgeNotice", billId: t.attachedBillId ?? t.fulfilledBillId },
    // A newer file (owner P13) needs a Bill's document, which no command here attaches: found nowhere, refused as not_found.
    FindNewerFile: { type: "FindNewerFile", paperlessId: nextPaperlessId++, checksum: "a".repeat(64), version: 2 },
    UseNewerFile: { type: "UseNewerFile", billId: t.fulfilledBillId },
    KeepFirstFile: { type: "KeepFirstFile", billId: t.fulfilledBillId },
    ReadNewerFile: { type: "ReadNewerFile", billId: t.fulfilledBillId },
    SetBillShare: { type: "SetBillShare", billId: t.fulfilledBillId, share: rupees(100) },
    PickWhoClaims: { type: "PickWhoClaims", billId: t.fulfilledBillId },
    // Its digest is the package read's (claimForPackage), as AttachClaimForm's: refused stale_form here (claims.test.ts "NameBillFiles").
    NameBillFiles: { type: "NameBillFiles", claimId: t.claimId, linesDigest: "x", names: [{ billId: t.claimedBillId, name: "Club Kit" }] },
    // A fresh document each time it is built, so two worlds never share one (a repeat is a no-op).
    LogDocument: { type: "LogDocument", paperlessId: nextPaperlessId++, read: { type: "payment", amount: rupees(100), paidOn: "2026-11-20", payee: "Gizmo Parts Bazaar", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() } },
  });
  // A snapshot of a Claimant's books, read as that Claimant, to prove a refusal changed nothing.
  const snapshot = async (owner: Actor, t: Target) => ({
    expense: await books.expense(owner, t.expenseId),
    audit: (await db.select({ n: count() }).from(auditLog).where(eq(auditLog.entityId, t.expenseId)))[0]!.n,
    expenses: await expensesOf(owner),
  });

  it("Missing role and Role removed: an Actor without claimant, an admin-only one included, is forbidden from every command and query, its own data included", async () => {
    const mickey = await named("Mickey");
    const t = await books3000(mickey);
    const before = await snapshot(mickey, t);
    for (const roles of [[], ["approver"], ["admin"]]) {
      const removed: Actor = { ...mickey, roles };
      for (const command of Object.values(everyCommand(t))) {
        expect(await books.execute(removed, command), command.type).toEqual({ ok: false, reason: "forbidden" });
        expect(await books.execute(removed, command, { idempotencyKey: `k-${randomUUID()}` })).toEqual({ ok: false, reason: "forbidden" });
      }
      expect(await books.expense(removed, t.expenseId)).toEqual({ ok: false, reason: "forbidden" });
      expect(await books.order(removed, t.expenseId)).toEqual({ ok: false, reason: "forbidden" });
      // No partial access: not even whether an id exists.
      expect(await books.expense(removed, randomUUID())).toEqual({ ok: false, reason: "forbidden" });
    }
    expect(await snapshot(mickey, t)).toEqual(before);
  });

  it("another Claimant's entity is not_found from every command and query, the same as one that does not exist", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    const t = await books3000(mickey);
    const own = await books3000(dexter);
    const before = await snapshot(mickey, t);
    const { LogExpense: _ownOnly, LogNoBillEntry: _alsoOwn, LogDocument: _intakeOwn, ...touching } = everyCommand(t);
    for (const command of Object.values(touching)) {
      // Only Intake raises a Check (owner C2), checked first: as Intake, Dexter still finds nothing of Mickey's.
      expect(await books.execute((command.type === "RaiseCheck" || command.type === "ReviseExtraction" || command.type === "FindNewerFile" || command.type === "ReadNewerFile") ? { ...dexter, via: "intake" } : dexter, command), command.type).toEqual({ ok: false, reason: "not_found" });
    }
    // Dexter's own Bill into Mickey's Expense, and Mickey's Order read as Dexter.
    expect(await books.execute(dexter, everyCommand(own, t.expenseId).MoveBill)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.expense(dexter, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.order(dexter, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    expect(await snapshot(mickey, t)).toEqual(before);
  }, 15_000); // one round trip per command: 23 commands outrun the 5s default on a remote test database

  it("an admin over MCP or Intake carries only their own Claimant's scope: another Claimant's data is not_found", async () => {
    const mickey = await named("Mickey");
    const t = await books3000(mickey);
    const before = await snapshot(mickey, t);
    for (const via of ["mcp", "intake"] as const) {
      const minnie: Actor = { ...(await named("Scrooge", ["claimant", "admin"])), via };
      const { LogExpense: _ownOnly, LogNoBillEntry: _alsoOwn, LogDocument: _intakeOwn, ...touching } = everyCommand(t);
      for (const command of Object.values(touching)) {
        // RaiseCheck over MCP is forbidden before any lookup (owner C2); as Intake it finds nothing of Mickey's. ConfirmFields
        // is a session's only, refused before any lookup either way.
        const refused = ((command.type === "RaiseCheck" || command.type === "ReviseExtraction" || command.type === "FindNewerFile" || command.type === "ReadNewerFile") && via === "mcp") || command.type === "ConfirmFields" || command.type === "UnconfirmFields" || command.type === "MarkNotOnBill" ? "forbidden" : "not_found";
        expect(await books.execute(minnie, command), `${command.type} via ${via}`).toEqual({ ok: false, reason: refused });
      }
      expect(await books.expense(minnie, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
      expect(await books.order(minnie, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    }
    expect(await snapshot(mickey, t)).toEqual(before);
  }, 30_000);

  it("Admin change audited: an admin reads another Claimant's Expense in full and corrects ₹3,000.00 to ₹3,100.00; actor is the admin, owner the Claimant", async () => {
    const mickey = await named("Mickey");
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const t = await books3000(mickey);
    expect(await books.expense(minnie, t.expenseId)).toEqual(await books.expense(mickey, t.expenseId));
    expect(await books.order(minnie, t.expenseId)).toEqual(await books.order(mickey, t.expenseId));

    ok(await books.execute(minnie, { type: "CorrectExpense", expenseId: t.expenseId, amount: rupees(310000) }));
    expect(await read(mickey, t.expenseId)).toMatchObject({ amount: rupees(310000) });
    expect(await auditRowsOf(minnie)).toMatchObject([
      // Her two reads first (decision X2), then her change.
      { command: "expense", event: "Read", entityId: t.expenseId, actorId: minnie.claimantId, ownerId: mickey.claimantId },
      { command: "order", event: "Read", entityId: t.expenseId, actorId: minnie.claimantId, ownerId: mickey.claimantId },
      { command: "CorrectExpense", event: "ExpenseCorrected", entityId: t.expenseId, actorId: minnie.claimantId, ownerId: mickey.claimantId },
      { command: "CorrectExpense", event: "ExpectedBillIncreased", entityId: t.expectedBillId, actorId: minnie.claimantId, ownerId: mickey.claimantId },
    ]);
    // The Claimant's own changes name the Claimant as both.
    expect((await auditRowsOf(mickey)).every((r) => r.ownerId === mickey.claimantId)).toBe(true);
  });

  it("Admin read audited (X2): an admin opening another Claimant's Expense or Order writes one read entry each, actor the admin and owner the Claimant, listed among that Expense's change entries", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const t = await books3000(mickey);
    const before = await db.select().from(auditLog).where(eq(auditLog.entityId, t.expenseId)).orderBy(auditLog.id);
    expect(before.length).toBeGreaterThan(0);
    expect((await books.expense(minnie, t.expenseId)).ok).toBe(true);
    expect((await books.order(minnie, t.expenseId)).ok).toBe(true);
    const after = await db.select().from(auditLog).where(eq(auditLog.entityId, t.expenseId)).orderBy(auditLog.id);
    expect(after.slice(0, before.length)).toEqual(before); // nothing earlier is touched
    expect(after.slice(before.length)).toEqual([
      { id: expect.any(String), at: NOW, actorId: minnie.claimantId, ownerId: mickey.claimantId, command: "expense", event: "Read", entity: "expense", entityId: t.expenseId, fromState: null, toState: null, payload: null, idempotencyKey: null },
      { id: expect.any(String), at: NOW, actorId: minnie.claimantId, ownerId: mickey.claimantId, command: "order", event: "Read", entity: "expense", entityId: t.expenseId, fromState: null, toState: null, payload: null, idempotencyKey: null },
    ]);
    // Each opening is its own entry.
    await books.expense(minnie, t.expenseId);
    expect(await readsBy(minnie)).toBe(3);
  });

  it("no unaudited admin read (X2): when the read entry cannot be written, an admin's Expense or Order read fails and returns nothing; own reads still work", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const t = await books3000(mickey);
    // The same database, except that writing an audit row fails.
    const failing = new Proxy(db, {
      get: (target, p, receiver) =>
        p === "insert"
          ? (table: unknown) => {
              if (table === auditLog) throw new Error("audit log unavailable");
              return target.insert(table as never);
            }
          : Reflect.get(target, p, receiver),
    });
    const unaudited = createBooks({ db: failing, now: () => NOW, enqueue: async () => {} });
    await expect(unaudited.expense(minnie, t.expenseId)).rejects.toThrow("audit log unavailable");
    await expect(unaudited.order(minnie, t.expenseId)).rejects.toThrow("audit log unavailable");
    expect(await readsBy(minnie)).toBe(0);
    expect((await unaudited.expense(mickey, t.expenseId)).ok).toBe(true);
    expect((await unaudited.order(mickey, t.expenseId)).ok).toBe(true);
  });

  it("Own reads not logged (X2): a Claimant opening their own Expense or Order, and an admin opening their own, write nothing", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const [his, hers] = [await order(mickey, 300000), await order(minnie, 300000)];
    const rows = [(await auditRowsOf(mickey)).length, (await auditRowsOf(minnie)).length];
    for (const [who, id] of [[mickey, his.expenseId], [minnie, hers.expenseId]] as const) {
      expect((await books.expense(who, id)).ok).toBe(true);
      expect((await books.order(who, id)).ok).toBe(true);
    }
    expect([(await auditRowsOf(mickey)).length, (await auditRowsOf(minnie)).length]).toEqual(rows);
  });

  it("a read that finds nothing writes nothing (X2): another Claimant, an admin over MCP, an id that does not exist, and an admin's Order page of an Expense that is not an Order", async () => {
    const [mickey, dexter, minnie] = [await named("Mickey"), await named("Dexter"), await named("Minnie", ["claimant", "admin"])];
    const t = await books3000(mickey);
    const shop = expenseIdOf(await books.execute(mickey, logExpense("shop", 45000)));
    const mcp: Actor = { ...(await named("Scrooge", ["claimant", "admin"])), via: "mcp" };
    expect(await books.expense(dexter, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.order(dexter, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.expense(mcp, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.order(mcp, t.expenseId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.expense(minnie, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    expect(await books.order(minnie, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    expect(await books.order(minnie, shop)).toEqual({ ok: false, reason: "not_found" });
    expect([await readsBy(dexter), await readsBy(mcp), await readsBy(minnie)]).toEqual([0, 0, 0]);
  });

  it("an admin's list reads write nothing (X2 covers opening an Expense, Order or Claim only): Funds, Purposes, Payment methods, the prompt, the Advance, templates", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    await books3000(mickey);
    ok(await books.execute(mickey, { type: "CreatePaymentMethod", label: "Cash" }));
    for (const r of [
      await books.funds(minnie),
      await books.purposes(minnie),
      await books.paymentMethods(minnie),
      await books.prompt(minnie),
      await books.advances(minnie),
      await books.fundTemplates(minnie, MAKERSPACE),
    ])
      expect(r.ok).toBe(true);
    expect(await auditRowsOf(minnie)).toEqual([]);
  });

  // Another writer holds these Claimants' locks mid-command until release() (design D5).
  const holdLocks = async (...claimantIds: string[]) => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const writer = db.transaction(async (tx) => {
      for (const id of claimantIds) await lockClaimant(tx, id);
      locked();
      await held;
    });
    await isLocked;
    return async () => {
      release();
      await writer;
    };
  };

  it("an admin's command on another Claimant's Expense takes that Claimant's lock, not the admin's own", async () => {
    const mickey = await named("Mickey");
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const t = await books3000(mickey);
    const release = await holdLocks(mickey.claimantId);
    const correcting = books.execute(minnie, { type: "CorrectExpense", expenseId: t.expenseId, amount: rupees(310000) });
    expect(await settle(correcting)).toBe("waiting");
    // The admin's own lock is free: an admin acting on their own books is not held up.
    expect(await settle(books.execute(minnie, logExpense("shop", 100)))).toBe("done");
    await release();
    expect(await settle(correcting, 5000)).toBe("done");
    expect(await read(mickey, t.expenseId)).toMatchObject({ amount: rupees(310000) });
  });

  // No spec moves a Bill between two Claimants (D5 names only Payback and duplicate resolution): refused until the owner decides.
  it("an admin moving a Bill from one Claimant's Expense to another's is refused as invalid_transition and nothing changes", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const [from, to] = await Promise.all([books3000(mickey), books3000(dexter)]);
    const before = [await snapshot(mickey, from), await snapshot(dexter, to)];
    expect(await books.execute(minnie, { type: "MoveBill", billId: from.fulfilledBillId, toExpenseId: to.expenseId })).toEqual({
      ok: false,
      reason: "invalid_transition",
    });
    expect([await snapshot(mickey, from), await snapshot(dexter, to)]).toEqual(before);
    expect(await auditRowsOf(minnie)).toEqual([]);
  });

  // A writer holds Mickey's lock and, once released by move(), puts Mickey's Fulfilled Bill into another Expense.
  const holdAndMove = async (owner: Actor, billId: string, toExpenseId: string) => {
    let go!: () => void;
    const went = new Promise<void>((r) => (go = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const writer = db.transaction(async (tx) => {
      await lockClaimant(tx, owner.claimantId);
      locked();
      await went;
      // ponytail: no Books command moves a Bill between Claimants any more, so the owner change is written directly.
      await tx.update(bills).set({ expenseId: toExpenseId }).where(eq(bills.id, billId));
    });
    await isLocked;
    return async () => {
      go();
      await writer;
    };
  };

  it("a move whose Bill changes owner while it waits is decided only under the new owner's lock", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const from = await books3000(mickey);
    const to = await order(mickey, 500000);
    const elsewhere = await order(dexter, 500000);
    const move = await holdAndMove(mickey, from.fulfilledBillId, elsewhere.expenseId);
    const moving = books.execute(minnie, { type: "MoveBill", billId: from.fulfilledBillId, toExpenseId: to.expenseId });
    expect(await settle(moving)).toBe("waiting");
    const releaseDexter = await holdLocks(dexter.claimantId);
    await move();
    // The Bill is now in Dexter's books, whose lock the command never took: it reruns and waits for it.
    expect(await settle(moving)).toBe("waiting");
    await releaseDexter();
    expect(await moving).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await auditRowsOf(minnie)).toEqual([]);
  });

  it("an admin's command waiting while the Bill changes owner underneath reruns under the new owner's lock and lands there", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const from = await books3000(mickey);
    const elsewhere = await order(dexter, 500000);
    const move = await holdAndMove(mickey, from.fulfilledBillId, elsewhere.expenseId);
    const returning = books.execute(minnie, { type: "ReturnBill", billId: from.fulfilledBillId });
    expect(await settle(returning)).toBe("waiting");
    await move();
    const returned = ok(await returning);
    expect(returned.events.map((e) => ("expenseId" in e ? e.expenseId : null))).toEqual(returned.events.map(() => elsewhere.expenseId));
    expect(await auditRowsOf(minnie)).toMatchObject(returned.events.map((e) => ({ event: e.type, ownerId: dexter.claimantId })));
  });

  // Two Claimants' locks are always taken in ID order (D5), so two commands taking both, in opposite directions, never deadlock.
  it("two admins moving Bills between the same two Claimants in opposite directions at once never deadlock", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const [minnie, goofy] = [await named("Minnie", ["claimant", "admin"]), await named("Goofy", ["claimant", "admin"])];
    const [m, d] = await Promise.all([books3000(mickey), books3000(dexter)]);
    // Both commands read their owners, then queue behind a writer holding both locks, so they meet at the locks.
    const release = await holdLocks(mickey.claimantId, dexter.claimantId);
    const moves = [
      books.execute(minnie, { type: "MoveBill", billId: m.fulfilledBillId, toExpenseId: d.expenseId }),
      books.execute(goofy, { type: "MoveBill", billId: d.fulfilledBillId, toExpenseId: m.expenseId }),
    ];
    expect(await settle(Promise.all(moves))).toBe("waiting");
    await release();
    expect(await Promise.all(moves)).toEqual([
      { ok: false, reason: "invalid_transition" },
      { ok: false, reason: "invalid_transition" },
    ]);
  });

  it("what an admin's command creates belongs to the Claimant it acts for; what an admin logs is the admin's own", async () => {
    const mickey = await named("Mickey");
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const t = await books3000(mickey);
    const detached = ok(await books.execute(minnie, { type: "DetachBill", billId: t.fulfilledBillId }));
    const logged = detached.events.find((e) => e.type === "ExpenseLogged");
    if (logged?.type !== "ExpenseLogged") throw new Error("expected a new Expense");
    expect(logged.claimantId).toBe(mickey.claimantId);
    expect(await read(mickey, logged.expenseId)).toMatchObject({ amount: rupees(120000) });
    expect((await auditRowsOf(minnie)).every((r) => r.ownerId === mickey.claimantId)).toBe(true);

    // LogExpense takes no Claimant from its input (D6), so an admin can only log into the Actor's own books.
    const own = expenseIdOf(await books.execute(minnie, logExpense("shop", 25000)));
    expect(await books.expense(mickey, own)).toEqual({ ok: false, reason: "not_found" });
    expect(await expensesOf(minnie)).toBe(1);
  });

  it("an idempotency key is its sender's: an admin's replay returns the first result; the owner sending it is refused, and the other way round", async () => {
    const mickey = await named("Mickey");
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const t = await books3000(mickey);
    const correct = { type: "CorrectExpense", expenseId: t.expenseId, amount: rupees(310000) } as const;
    const key = `k-${randomUUID()}`;
    const first = ok(await books.execute(minnie, correct, { idempotencyKey: key }));
    expect(await books.execute(minnie, correct, { idempotencyKey: key })).toEqual(first);
    expect(await books.execute(mickey, correct, { idempotencyKey: key })).toEqual({ ok: false, reason: "idempotency_conflict" });
    expect(await auditRowsOf(minnie)).toHaveLength(first.events.length);

    const owners = `k-${randomUUID()}`;
    const undo = { type: "CorrectExpense", expenseId: t.expenseId, amount: rupees(300000) } as const;
    const mine = ok(await books.execute(mickey, undo, { idempotencyKey: owners }));
    expect(await books.execute(minnie, undo, { idempotencyKey: owners })).toEqual({ ok: false, reason: "idempotency_conflict" });
    expect(await books.execute(mickey, undo, { idempotencyKey: owners })).toEqual(mine);
    expect(await read(mickey, t.expenseId)).toMatchObject({ amount: rupees(300000) });
  });

  it("an admin and the owner sending one new key at once: one is served, the other refused as idempotency_conflict, one change made", async () => {
    const mickey = await named("Mickey");
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const t = await books3000(mickey);
    const key = `k-${randomUUID()}`;
    const correct = { type: "CorrectExpense", expenseId: t.expenseId, amount: rupees(310000) } as const;
    const results = await Promise.all([minnie, mickey].map((actor) => books.execute(actor, correct, { idempotencyKey: key })));
    expect(results.map((r) => (r.ok ? "ok" : r.reason)).sort()).toEqual(["idempotency_conflict", "ok"]);
    expect(
      (await db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.entityId, t.expenseId), eq(auditLog.command, "CorrectExpense"))))[0]!.n,
    ).toBe(1);
  });

  // Property (D6), through the Interface against Postgres: for every order of every command, an admin acting on
  // Dexter's books gets exactly what Mickey gets on his own (same results, same reads, ids aside), while another Claimant
  // and a role-less Actor, trying the same command and reads on Mickey's books before each step, get not_found or
  // forbidden and change nothing: no entry is written with Mickey as owner, and the two worlds never drift apart.
  it("property: an admin acts as the owner would; another Claimant and a role-less Actor never see or change the owner's data", async () => {
    const names = Object.keys(everyCommand({ expenseId: "x", expectedBillId: "x", fulfilledBillId: "x", refundId: "x", purposeId: "x", claimId: "x", claimedBillId: "x", readyBillId: "x", sentClaimId: "x" })) as Command["type"][];
    const ids = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[EBRO]-\d+\b/gi;
    const same = (x: unknown) => JSON.stringify(x).replace(ids, "#").replace(/"paperlessId":\d+/g, '"paperlessId":#').replace(/"proofs":\[[\d,]+\]/g, (m) => m.replace(/\d+/g, "#")).replace(/"screenshot":\d+/g, '"screenshot":#'); // each LogDocument names a fresh document, and may land on a waiting part
    const ownerRows = async (owner: Actor) => (await db.select({ n: count() }).from(auditLog).where(eq(auditLog.ownerId, owner.claimantId)))[0]!.n;
    const outcomes = new Set<string>();
    const setUp = async () => {
      const [mickey, dexter, minnie, courage] = [await named("Mickey"), await named("Dexter"), await named("Minnie", ["claimant", "admin"]), await named("Courage")];
      const world = async (actor: Actor, owner: Actor) => {
        // An admin's LogExpense is the admin's own, so it goes into the admin's own one active Purpose, as the owner's goes into theirs.
        if (actor !== owner) ok(await books.execute(actor, { type: "CreatePurpose", name: "Robotics trip", fundId: MAKERSPACE }));
        return { actor, owner, t: { ...(await books3000(owner)), ...(await attached(owner)) }, other: (await order(owner, 500000)).expenseId };
      };
      return { mickey, dexter, minnie, courage, worlds: await Promise.all([world(mickey, mickey), world(minnie, dexter)]) };
    };
    // A few starts at a time, set up and run: all at once queue past the pool's connect timeout (a flake on main's CI).
    const starts = await atATime(8, names, setUp);
    await atATime(8, starts, async ({ mickey, dexter, minnie, courage, worlds }, start) => {
      const roleless: Actor = { ...mickey, roles: [] };
      const [own, admins] = worlds as [(typeof worlds)[number], (typeof worlds)[number]];
      const view = (reader: Actor, w: typeof own) =>
        Promise.all([books.expense(reader, w.t.expenseId), books.order(reader, w.t.expenseId), books.expense(reader, w.other)]);
      for (let k = 0; k < names.length; k++) {
        const name = names[(start + k) % names.length]!;
        // Only Intake raises a Check (owner C2), acting as the document owner's Claimant: in both worlds, and for the strangers.
        // LogDocument likewise: Intake logs a document as its owner's Claimant.
        const as = (actor: Actor, owner = actor): Actor => (name === "RaiseCheck" || name === "ReviseExtraction" || name === "LogDocument" || name === "FindNewerFile" || name === "ReadNewerFile" ? { ...owner, via: "intake" } : actor);
        // Courage, another Claimant, or a role-less Actor first: the same command and reads on Mickey's books.
        const [who, refused] = (start + k) % 2 ? [courage, "not_found"] : [roleless, "forbidden"];
        const rows = await ownerRows(mickey);
        const [tried, read, page] = await Promise.all([
          books.execute(as(who), everyCommand(own.t, own.other)[name]),
          books.expense(who, own.t.expenseId),
          books.order(who, own.other),
        ]);
        if ((name !== "LogExpense" && name !== "LogNoBillEntry" && name !== "LogDocument") || who === roleless) expect(tried, `${name} by ${refused === "forbidden" ? "a role-less Actor" : "another Claimant"}`).toEqual({ ok: false, reason: refused });
        expect([read, page]).toEqual([{ ok: false, reason: refused }, { ok: false, reason: refused }]);
        expect(await ownerRows(mickey)).toBe(rows);
        expect(await readsBy(who)).toBe(0);

        const [byOwner, byAdmin] = await Promise.all(worlds.map((w) => books.execute(as(w.actor, w.owner), everyCommand(w.t, w.other)[name])));
        expect(same(byAdmin), `${name}, step ${k} from ${names[start]}`).toBe(same(byOwner));
        outcomes.add(`${name}:${byOwner!.ok ? "ok" : byOwner!.reason}`);
        const [ownReads, adminReads] = [await readsBy(mickey), await readsBy(minnie)];
        const [mine, theirs] = await Promise.all([view(mickey, own), view(minnie, admins)]);
        expect(same(theirs)).toBe(same(mine));
        // X2: the owner's own reads write none; the admin's reads of Dexter's write exactly one each that found it.
        expect(await readsBy(mickey)).toBe(ownReads);
        expect(await readsBy(minnie)).toBe(adminReads + theirs.filter((r) => r.ok).length);
      }
      expect(await view(dexter, admins)).toEqual(await view(minnie, admins));
      // Every entry the admin wrote names the admin as actor and Dexter as owner, but the admin's own LogExpense and Purpose.
      for (const row of await auditRowsOf(minnie)) expect(row.ownerId).toBe(["LogExpense", "LogNoBillEntry", "CreatePurpose"].includes(row.command) ? minnie.claimantId : dexter.claimantId);
    });
    // Every command is accepted somewhere, so the comparison is never only of refusals; but CorrectBill and
    // ConfirmDiffers, ConfirmFields and ReviseExtraction, which need a Bill's document, and no command attaches one yet (Phase 2); and the Payback link
    // commands, which need two Claimants holding one Bill (paybacks.test.ts); and KeepWhich, which needs an open Possible
    // duplicate, and UndoKeepWhich, which needs a KeepWhich first (keep-which.test.ts); and SetBillShare and PickWhoClaims,
    // which need two and three Claimants holding one Bill (shares.test.ts). The auto-attach's Undo, Move and
    // Notice, and AnswerSamePayment, are reached from attached()'s setup. A newer file's commands need a Bill's document too (intake.test.ts). AnswerMerge needs a merge offer, which only Intake makes (merge.test.ts). AttachClaimForm needs the package build's lines digest (claims.test.ts "stale_form"). NameBillFile needs a Bill with a file on a draft, and the drafts here hold only no-bill entries (claims.test.ts "NameBillFile").
    const unreachable = ["NameBillFiles", "CorrectBill", "ConfirmDiffers", "ConfirmFields", "UnconfirmFields", "MarkNotOnBill", "ReviseExtraction", "MarkAsPayback", "UndoMarkAsPayback", "OfferPaybackLink", "WithdrawPaybackOffer", "AnswerPaybackLink", "UndoPaybackLink", "KeepWhich", "UndoKeepWhich", "SetBillShare", "PickWhoClaims", "FindNewerFile", "UseNewerFile", "KeepFirstFile", "ReadNewerFile", "CorrectPart", "RemovePart", "AnswerMerge", "AttachClaimForm", "NameBillFile"];
    const accepted = names.filter((n) => outcomes.has(`${n}:ok`));
    expect(accepted).toEqual(names.filter((n) => !unreachable.includes(n)));
  }, 500_000); // every command from every start (quadratic in commands), four Actors each, against a remote test database: ~162 s at main's 35 commands (as main), ~215 s at 39, ~240 s at 41; three more with payment parts

  it("an id that names a built-in property (constructor, __proto__, toString) is refused as not_found or validation, never thrown", async () => {
    const mickey = await named("Mickey");
    const t = await books3000(mickey);
    const before = await snapshot(mickey, t);
    for (const id of ["constructor", "__proto__", "toString"]) {
      const all = everyCommand(t, id);
      const commands = [
        ...Object.values(everyCommand({ expenseId: id, expectedBillId: id, fulfilledBillId: id, refundId: id, purposeId: id, claimId: id, claimedBillId: id, readyBillId: id, sentClaimId: id })),
        all.MoveBill,
        { ...all.CloseExpense, refunds: { [id]: "expected" as const } },
        logExpense("shop", 100, { fundId: id }),
        logExpense("shop", 100, { purposeId: id }),
        logExpense("shop", 100, { paymentMethodId: id }),
        { ...all.LogNoBillEntry, fundId: id },
        { ...all.LogNoBillEntry, purposeId: id },
        { ...all.LogNoBillEntry, paymentMethodId: id },
        { type: "CorrectExpense" as const, expenseId: t.expenseId, paymentMethodId: id },
        { type: "EditPaymentMethod" as const, paymentMethodId: id, label: "Cash" },
        { type: "ArchivePaymentMethod" as const, paymentMethodId: id },
        { type: "CorrectExpense" as const, expenseId: t.expenseId, fundId: id },
        { type: "CorrectExpense" as const, expenseId: t.expenseId, purposeId: id },
        { type: "EditFund" as const, fundId: id, name: "Travel grant" },
        { type: "ShareFund" as const, fundId: id },
        { type: "ArchiveFund" as const, fundId: id },
        { type: "UnarchiveFund" as const, fundId: id },
        { type: "HideFund" as const, fundId: id, hidden: true },
        { type: "OrderFunds" as const, fundIds: [id] },
        { type: "CreatePurpose" as const, name: "Robotics trip", fundId: id },
        { type: "EndPurpose" as const, purposeId: id },
      ];
      for (const command of commands) {
        // LogExpense and LogNoBillEntry with every id real are the commands here that may go through.
        if (command.type === "LogDocument" || command.type === "FindNewerFile") continue; // name no id; Intake's alone (intake.test.ts)
        if ((command.type === "LogExpense" || command.type === "LogNoBillEntry") && !("fundId" in command) && !("purposeId" in command) && !("paymentMethodId" in command)) continue;
        const result = await books.execute((command.type === "RaiseCheck" || command.type === "ReviseExtraction" || command.type === "ReadNewerFile") ? { ...mickey, via: "intake" } : mickey, command); // only Intake raises a Check (C2)
        expect(result.ok ? "ok" : result.reason, `${command.type} ${JSON.stringify(command)}`).toMatch(/^(not_found|validation)$/);
      }
    }
    expect(await snapshot(mickey, t)).toEqual(before);
  }, 30_000);
});
