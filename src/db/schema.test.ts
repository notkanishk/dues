import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { eq, TransactionRollbackError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normaliseBillNo } from "@/src/books/bill-numbers";
import { MAKERSPACE } from "@/src/books/core";
import { named } from "@/test/people";
import { db, pool } from "./index";
import { auditLog, bills, claimants, claims, EXCLUSION_VIOLATION, expenseReferenceSeq, expenses, refunds, writeOffs } from "./schema";

// Needs a real Postgres: DATABASE_URL (CI service container, or a scratch postgres:19.0).
// Keys and References, platform-foundations spec and ADR 0005.

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Payments need their person's row (task 2.7): made once, before any test.
let mickey: string;
let dexter: string;

const logExpense = async (claimantId: string) =>
  (await db.insert(expenses).values({ claimantId, amountPaise: 25050 , fundId: MAKERSPACE }).returning())[0]!;

/** A draft Claim to hang a Bill on (its claim_id); a fresh owner each, as one draft per Fund holds. */
const claimOf = async (_claimantId: string) => (await db.insert(claims).values({ claimantId: randomUUID(), fundId: MAKERSPACE }).returning())[0]!.id;

const auditEntry = (entityId: string, idempotencyKey?: string) => ({
  actorId: mickey,
  ownerId: mickey,
  command: "LogExpense",
  event: "ExpenseLogged",
  entity: "expense",
  entityId,
  toState: "open",
  idempotencyKey,
});

// Drizzle wraps the Postgres error; its SQLSTATE is on the cause.
const refusedWith = (code: string, query: Promise<unknown>) => expect(query).rejects.toMatchObject({ cause: { code } });
const CHECK_VIOLATION = "23514";
const GENERATED_ALWAYS = "428C9";
const RESTRICT_VIOLATION = "23001"; // ON DELETE RESTRICT
const refusedAsImmutable = (query: Promise<unknown>) => refusedWith(CHECK_VIOLATION, query);

beforeAll(async () => {
  // Migrated once by test/migrate-once.ts (vitest globalSetup).
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  mickey = (await named("Mickey")).claimantId;
  dexter = (await named("Dexter")).claimantId;
});

afterAll(() => pool.end());

describe("Keys and References", () => {
  // One global sequence: different and increasing. Not necessarily consecutive, since other test files
  // (and, in production, other Claimants) take numbers from the same sequence at the same time.
  it("gives two Claimants' Expenses different References from one global sequence", async () => {
    const first = await logExpense(mickey);
    const second = await logExpense(dexter);
    expect(first.reference).toMatch(/^E-[1-9]\d*$/);
    expect(second.reference).toMatch(/^E-[1-9]\d*$/);
    expect(Number(second.reference.slice(2))).toBeGreaterThan(Number(first.reference.slice(2)));
  });

  it("keys every record with a UUIDv7", async () => {
    const expense = await logExpense(mickey);
    const [bill] = await db.insert(bills).values({ expenseId: expense.id, kind: "invoice", amountPaise: 600 }).returning();
    const [refund] = await db.insert(refunds).values({ expenseId: expense.id, amountPaise: 600, reason: "returned" }).returning();
    const [entry] = await db.insert(auditLog).values(auditEntry(expense.id)).returning();
    for (const record of [expense, bill!, refund!, entry!]) expect(record.id).toMatch(UUID_V7);
    const [found] = await db.select().from(expenses).where(eq(expenses.id, expense.id));
    expect(found?.reference).toBe(expense.reference);
  });

  it("orders UUIDv7 keys by creation", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await logExpense(mickey)).id);
    expect([...ids].sort()).toEqual(ids);
  });

  it("issues E-10000 with no padding", async () => {
    // Jump the sequence, insert inside a rolled-back transaction, then put the sequence back
    // exactly (is_called too), so reruns on the same database neither collide nor skip.
    const seq = expenseReferenceSeq.seqName!;
    const { rows } = await pool.query(`select last_value, is_called from ${seq}`);
    let reference = "";
    try {
      await pool.query("select setval($1, 9999)", [seq]);
      await db
        .transaction(async (tx) => {
          reference = (await tx.insert(expenses).values({ claimantId: mickey, amountPaise: 100 , fundId: MAKERSPACE }).returning())[0]!.reference;
          tx.rollback();
        })
        .catch((e) => {
          if (!(e instanceof TransactionRollbackError)) throw e;
        });
    } finally {
      await pool.query("select setval($1, $2, $3)", [seq, rows[0].last_value, rows[0].is_called]);
    }
    expect(reference).toBe("E-10000");
  });

  it("refuses to change a Reference once issued", async () => {
    const expense = await logExpense(mickey);
    await refusedAsImmutable(db.update(expenses).set({ reference: "E-999999999" }).where(eq(expenses.id, expense.id)));
    const [found] = await db.select().from(expenses).where(eq(expenses.id, expense.id));
    expect(found?.reference).toBe(expense.reference);
  });

  it("refuses a Reference supplied on insert; only the database issues them", async () => {
    // A supplied E-500 would collide later with the one the sequence issues.
    await refusedWith(GENERATED_ALWAYS, db.insert(expenses).values({ claimantId: mickey, amountPaise: 100, reference: "E-500" , fundId: MAKERSPACE }));
    const expense = await logExpense(mickey);
    await refusedWith(
      GENERATED_ALWAYS,
      db.insert(bills).values({ expenseId: expense.id, kind: "invoice", reference: "B-500" }),
    );
  });

  it("accepts an update that sets a Reference to its own value", async () => {
    const expense = await logExpense(mickey);
    const [found] = await db
      .update(expenses)
      .set({ reference: expense.reference, notes: "same Reference" })
      .where(eq(expenses.id, expense.id))
      .returning();
    expect(found).toMatchObject({ reference: expense.reference, notes: "same Reference" });
  });

  it("never stores a padded Reference like E-0042", async () => {
    await refusedWith(GENERATED_ALWAYS, db.insert(expenses).values({ claimantId: mickey, reference: "E-0042" , fundId: MAKERSPACE }));
    const expense = await logExpense(mickey);
    await refusedAsImmutable(db.update(expenses).set({ reference: "E-0042" }).where(eq(expenses.id, expense.id)));
    expect(await db.select().from(expenses).where(eq(expenses.reference, "E-0042"))).toEqual([]);
  });

  it("keeps the vendor's Bill number apart from the Reference through a correction", async () => {
    const expense = await logExpense(mickey);
    const [bill] = await db
      .insert(bills)
      .values({ expenseId: expense.id, kind: "invoice", billNo: "128", amountPaise: 25050 })
      .returning();
    expect(bill!.reference).toMatch(/^B-[1-9]\d*$/);

    await db.update(bills).set({ billNo: "1280" }).where(eq(bills.id, bill!.id));
    const [found] = await db.select().from(bills).where(eq(bills.id, bill!.id));
    expect(found).toMatchObject({ reference: bill!.reference, billNo: "1280" });
  });

  it("gives Refunds their own letter, unchangeable too", async () => {
    const expense = await logExpense(dexter);
    const [bill] = await db.insert(bills).values({ expenseId: expense.id, kind: "invoice", amountPaise: 600 }).returning();
    const [refund] = await db
      .insert(refunds)
      .values({ expenseId: expense.id, amountPaise: 600, reason: "returned" })
      .returning();
    expect(refund!.reference).toMatch(/^R-[1-9]\d*$/);

    await refusedAsImmutable(db.update(bills).set({ reference: "B-999999999" }).where(eq(bills.id, bill!.id)));
    await refusedAsImmutable(db.update(refunds).set({ reference: "R-999999999" }).where(eq(refunds.id, refund!.id)));
  });
});

describe("Amounts", () => {
  const NOT_NULL_VIOLATION = "23502";

  it("lets an Expense and its Payment proof Bill wait with the amount blank", async () => {
    // document-intake: a payment confirmation whose amount can't be read still makes the Expense.
    const [expense] = await db.insert(expenses).values({ claimantId: mickey , fundId: MAKERSPACE }).returning();
    const [bill] = await db.insert(bills).values({ expenseId: expense!.id, kind: "payment_proof" }).returning();
    expect(expense!.amountPaise).toBeNull();
    expect(bill!.amountPaise).toBeNull();
  });

  it("refuses a Refund without an amount", async () => {
    const expense = await logExpense(dexter);
    // @ts-expect-error amountPaise is required here
    await refusedWith(NOT_NULL_VIOLATION, db.insert(refunds).values({ expenseId: expense.id, reason: "returned" }));
  });

  it("keeps a received Refund's amount received beside its expected amount: both or neither with the date, never ₹0.00", async () => {
    const expense = await logExpense(dexter);
    const [refund] = await db.insert(refunds).values({ expenseId: expense.id, amountPaise: 50000, reason: "cancelled" }).returning();
    expect(refund!.receivedPaise).toBeNull();
    const at = eq(refunds.id, refund!.id);
    await refusedWith(CHECK_VIOLATION, db.update(refunds).set({ refundedOn: "2026-11-24" }).where(at));
    await refusedWith(CHECK_VIOLATION, db.update(refunds).set({ receivedPaise: 48000 }).where(at));
    await refusedWith(CHECK_VIOLATION, db.update(refunds).set({ refundedOn: "2026-11-24", receivedPaise: 0 }).where(at));
    const [received] = await db.update(refunds).set({ refundedOn: "2026-11-24", receivedPaise: 48000 }).where(at).returning();
    expect([received!.amountPaise, received!.receivedPaise]).toEqual([50000, 48000]);
  });

  it("keeps how a partial Refund's Bill is claimed (O4): net or full on a partial Refund, and on no other", async () => {
    const expense = await logExpense(dexter);
    const insert = (reason: string, claimAs: string | null) => db.insert(refunds).values({ expenseId: expense.id, amountPaise: 20000, reason, claimAs }).returning();
    await refusedWith(CHECK_VIOLATION, insert("partial", null));
    await refusedWith(CHECK_VIOLATION, insert("partial", "half"));
    await refusedWith(CHECK_VIOLATION, insert("cancelled", "net"));
    expect((await insert("partial", "full"))[0]!.claimAs).toBe("full");
    expect((await insert("returned", null))[0]!.claimAs).toBeNull();
  });

  it("names the Refund a shortfall's No bill came from (A3b), once: a second Bill for the same Refund is refused", async () => {
    const expense = await logExpense(dexter);
    const [refund] = await db.insert(refunds).values({ expenseId: expense.id, amountPaise: 80000, reason: "cancelled", refundedOn: "2026-11-24", receivedPaise: 78000 }).returning();
    const noBill = () => db.insert(bills).values({ expenseId: expense.id, kind: "no_bill", amountPaise: 2000, fulfilledOn: "2026-11-19", fromRefundId: refund!.id }).returning();
    expect((await noBill())[0]!.fromRefundId).toBe(refund!.id);
    await refusedWith("23505", noBill()); // unique_violation
  });
});

// duplicate-guard D5: bills_on_claim_number ignores what normaliseBillNo ignores, every space included.
describe("One Bill number on live Claims", () => {
  it("refuses a second live Claim line whose number differs only by a no-break space, U+202F or U+FEFF, as normaliseBillNo reads them alike", async () => {
    const expense = await logExpense(mickey);
    const tail = randomUUID().slice(0, 8);
    const [first, second] = [`SI\u00a0${tail}`, `si-${tail}\u202f\ufeff`];
    expect(normaliseBillNo(first)).toBe(normaliseBillNo(second));
    const line = async (billNo: string) => db.insert(bills).values({ expenseId: expense.id, kind: "invoice", billNo, amountPaise: 118000, claimId: await claimOf(mickey) });
    await line(first);
    await expect(line(second)).rejects.toMatchObject({ cause: { code: EXCLUSION_VIOLATION, constraint: "bills_on_claim_number" } });
  });

  // duplicate-guard D4 tiers, task 2.13b-seller: the seller is the GSTIN, else the vendor, read as billSeller reads it.
  type Seller = { vendor?: string | null; gstin?: string | null };
  const both = async (a: Seller, b: Seller) => {
    const expense = await logExpense(mickey);
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const line = async (seller: Seller) => db.insert(bills).values({ expenseId: expense.id, kind: "invoice", billNo, amountPaise: 118000, claimId: await claimOf(mickey), ...seller });
    await line(a);
    return line(b);
  };
  const refused = (query: Promise<unknown>) => expect(query).rejects.toMatchObject({ cause: { code: EXCLUSION_VIOLATION, constraint: "bills_on_claim_number" } });

  it("lets two known different sellers' Bills of one number and amount both be on Claims (warned, not blocked)", async () => {
    await both({ vendor: "Duckburg Components" }, { vendor: "Gizmo Parts Bazaar" });
    await both({ gstin: "29AAACD1234F1Z5", vendor: "Duckburg Components" }, { gstin: "27AAACG5678K1Z2", vendor: "Duckburg Components" });
    await both({ vendor: "Agrabah Pvt Ltd" }, { vendor: "Agrabah Traders Pvt Ltd" }); // real names keep their company-form words
  });

  it.each<[string, Seller, Seller]>([
    ["the same vendor in another case and spacing", { vendor: "Duckburg Components" }, { vendor: " duckburg  COMPONENTS " }],
    ["the same GSTIN under two names", { gstin: "29AAACD1234F1Z5", vendor: "Duckburg Components" }, { gstin: "29aaacd1234f1z5", vendor: "Duckburg Traders" }],
    ["an unknown seller after a known one", { vendor: "Duckburg Components" }, {}],
    ["a known seller after an unknown one", {}, { gstin: "29AAACD1234F1Z5" }],
    ["two unknown sellers", { vendor: "  " }, {}],
    ["a name of company-form words only (owner A2), after a known one", { vendor: "Agrabah Pvt Ltd" }, { vendor: "Pvt Ltd" }],
    ["a name of company-form words only, before a known one", { vendor: "The Company & Co." }, { vendor: "Duckburg Components" }],
    ["two names of company-form words only", { vendor: "Private Limited" }, { vendor: "LLP" }],
  ])("still refuses one number and amount on two live Claims for %s", async (_, a, b) => refused(both(a, b)));
});

describe("Write-offs", () => {
  const FOREIGN_KEY_VIOLATION = "23503";

  it("refuses writing off another Expense's Refund; its own Refund is written off", async () => {
    const own = await logExpense(mickey);
    const other = await logExpense(mickey);
    const [refund] = await db.insert(refunds).values({ expenseId: other.id, amountPaise: 50000, reason: "cancelled" }).returning();
    await refusedWith(FOREIGN_KEY_VIOLATION, db.insert(writeOffs).values({ expenseId: own.id, refundId: refund!.id, amountPaise: 50000 }));
    const [written] = await db.insert(writeOffs).values({ expenseId: other.id, refundId: refund!.id, amountPaise: 50000 }).returning();
    expect(written!.refundId).toBe(refund!.id);
  });

  // W2.9 "Not claiming": the remainder of an Order's expected Bill, tied to that Bill so undo finds it.
  it("ties a written-off remainder to an expected Bill of its own Expense, once; never another Expense's Bill", async () => {
    const own = await logExpense(mickey);
    const other = await logExpense(mickey);
    const [bill] = await db.insert(bills).values({ expenseId: other.id, amountPaise: 27000 }).returning();
    await refusedWith(FOREIGN_KEY_VIOLATION, db.insert(writeOffs).values({ expenseId: own.id, billId: bill!.id, amountPaise: 27000 }));
    const [written] = await db.insert(writeOffs).values({ expenseId: other.id, billId: bill!.id, amountPaise: 27000 }).returning();
    expect(written!.billId).toBe(bill!.id);
    await refusedWith("23505", db.insert(writeOffs).values({ expenseId: other.id, billId: bill!.id, amountPaise: 27000 }));
  });

  it("names exactly one of a Refund or a Bill", async () => {
    const expense = await logExpense(mickey);
    const [bill] = await db.insert(bills).values({ expenseId: expense.id, amountPaise: 100 }).returning();
    const [refund] = await db.insert(refunds).values({ expenseId: expense.id, amountPaise: 100, reason: "cancelled" }).returning();
    await refusedWith(CHECK_VIOLATION, db.insert(writeOffs).values({ expenseId: expense.id, amountPaise: 100 }));
    await refusedWith(
      CHECK_VIOLATION,
      db.insert(writeOffs).values({ expenseId: expense.id, refundId: refund!.id, billId: bill!.id, amountPaise: 100 }),
    );
  });
});

describe("Closing what is left of an Order (W2.9)", () => {
  it("records on the expected Bill how it was closed out, one of three choices", async () => {
    const expense = await logExpense(mickey);
    const [bill] = await db.insert(bills).values({ expenseId: expense.id, amountPaise: 27000, closedAs: "not_claiming" }).returning();
    expect(bill!.closedAs).toBe("not_claiming");
    await refusedWith(CHECK_VIOLATION, db.insert(bills).values({ expenseId: expense.id, amountPaise: 1, closedAs: "shrugged" }));
  });

  it("records on a Bill left on its submitted Claim the reason of the close that left it, one of the three close reasons", async () => {
    const expense = await logExpense(mickey);
    const [bill] = await db.insert(bills).values({ expenseId: expense.id, amountPaise: 27000, leftOnClaim: "written_off" }).returning();
    expect(bill!.leftOnClaim).toBe("written_off");
    await refusedWith(CHECK_VIOLATION, db.insert(bills).values({ expenseId: expense.id, amountPaise: 1, leftOnClaim: "shrugged" }));
  });

  it("links a leftover's No bill to the expected Bill it came from", async () => {
    const expense = await logExpense(mickey);
    const [expected] = await db.insert(bills).values({ expenseId: expense.id, amountPaise: 27000 }).returning();
    const [noBill] = await db
      .insert(bills)
      .values({ expenseId: expense.id, kind: "no_bill", amountPaise: 27000, remarks: "No invoice from seller", fromBillId: expected!.id })
      .returning();
    expect(noBill!.fromBillId).toBe(expected!.id);
    await refusedWith("23503", db.insert(bills).values({ expenseId: expense.id, amountPaise: 1, fromBillId: randomUUID() }));
  });
});

describe("Audit log", () => {
  const UNIQUE_VIOLATION = "23505";
  const APPEND_ONLY = "23001"; // restrict_violation

  it("records who, what, when and the states", async () => {
    const expense = await logExpense(mickey);
    const before = Date.now();
    const [entry] = await db
      .insert(auditLog)
      .values({ ...auditEntry(expense.id), payload: { amountPaise: 25050 } })
      .returning();
    expect(entry).toMatchObject({
      actorId: mickey,
      command: "LogExpense",
      event: "ExpenseLogged",
      entity: "expense",
      entityId: expense.id,
      fromState: null,
      toState: "open",
      payload: { amountPaise: 25050 },
      idempotencyKey: null,
    });
    expect(entry!.at.getTime()).toBeGreaterThanOrEqual(before - 5000);
  });

  it("refuses a repeated idempotency key, but any number of entries without one", async () => {
    const expense = await logExpense(mickey);
    const key = randomUUID();
    await db.insert(auditLog).values([auditEntry(expense.id), auditEntry(expense.id), auditEntry(expense.id, key)]);
    await refusedWith(UNIQUE_VIOLATION, db.insert(auditLog).values(auditEntry(expense.id, key)));
  });

  it("is never edited or deleted", async () => {
    const expense = await logExpense(mickey);
    const [entry] = await db.insert(auditLog).values(auditEntry(expense.id)).returning();
    await refusedWith(APPEND_ONLY, db.update(auditLog).set({ toState: "closed" }).where(eq(auditLog.id, entry!.id)));
    await refusedWith(APPEND_ONLY, db.delete(auditLog).where(eq(auditLog.id, entry!.id)));
    const [found] = await db.select().from(auditLog).where(eq(auditLog.id, entry!.id));
    expect(found?.toState).toBe("open");
  });

  it("refuses TRUNCATE, so the log can't be emptied wholesale either", async () => {
    // pg raises directly here (no Drizzle wrapper), so the SQLSTATE is on the error itself.
    await expect(pool.query("truncate audit_log")).rejects.toMatchObject({ code: APPEND_ONLY });
  });

  // "MUST NOT be edited", with no migration exception: no migration lifts the trigger or edits an entry.
  it("is never edited or deleted by a migration either", () => {
    const dir = new URL("../../drizzle/", import.meta.url);
    const AUDIT = String.raw`(?:"?public"?\.)?"?audit_log"?`;
    const forbidden = new RegExp(
      String.raw`DISABLE\s+TRIGGER|DROP\s+TRIGGER\b[^;]*audit_log|session_replication_role|` +
        String.raw`(?:UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+` + AUDIT,
      "i",
    );
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
      const statements = readFileSync(new URL(file, dir), "utf8").replace(/--.*$/gm, "");
      expect(statements, file).not.toMatch(forbidden);
    }
  });
});

// No deploy moves a line by itself (22 Dec 2026). Migration 0046 keeps each live line Claimed without a bill at today's
// amount, as the person's: one typed down is never raised, one typed above its expected Bill never capped back.
describe("Migration 0046: lines Claimed without a bill kept at today's amount", () => {
  const backfill = () =>
    readFileSync(new URL("../../drizzle/0046_bill_shares.sql", import.meta.url), "utf8")
      .split("--> statement-breakpoint")
      .find((statement) => statement.includes('SET "person_amount_paise"'));

  it("keeps every live line Claimed without a bill (typed down, at or above its expected Bill, or an Order's own) at today's amount; any other row is left as it is", async () => {
    expect(backfill()).toBeDefined();
    const client = await pool.connect();
    try {
      await client.query("begin"); // rolled back after: the statement runs on these rows only, never another test's
      const tx = drizzle(client);
      const [expense] = await tx.insert(expenses).values({ claimantId: mickey, kind: "online", amountPaise: 500000, fundId: MAKERSPACE }).returning();
      const [expected] = await tx.insert(bills).values({ expenseId: expense!.id, amountPaise: 400000 }).returning();
      const line = (amountPaise: number, more: Partial<typeof bills.$inferInsert> = {}) => ({ expenseId: expense!.id, kind: "no_bill" as const, amountPaise, remarks: "No invoice from seller", fromBillId: expected!.id, ...more });
      const self = randomUUID();
      const rows = await tx
        .insert(bills)
        .values([
          line(200000), // typed down before this deploy: kept at ₹2,000.00
          line(400000), // at its expected Bill: kept at ₹4,000.00
          line(500000), // typed above its expected Bill before this deploy: kept at ₹5,000.00, never capped back to ₹4,000.00
          line(100000, { personAmountPaise: 300000 }), // a person's amount already: theirs
          line(100000, { cancelledAt: new Date() }), // cancelled: not live
          line(300000, { id: self, fromBillId: self }), // the Order's own line: kept at ₹3,000.00
          { expenseId: expense!.id, kind: "no_bill" as const, amountPaise: 100000, remarks: "No bill (cash)" }, // an entry's own No bill: 0045's
        ])
        .returning();
      await client.query(backfill()!);
      const after = await tx.select({ id: bills.id, person: bills.personAmountPaise }).from(bills).where(eq(bills.expenseId, expense!.id));
      const personOf = new Map(after.map((r) => [r.id, r.person]));
      expect(rows.map((r) => personOf.get(r.id))).toEqual([200000, 400000, 500000, 300000, null, 300000, null]);
      expect(personOf.get(expected!.id)).toBeNull();
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// Owner S1, 12 Dec 2026: Owed to university left Dues. Contract step of expand/contract (migration 0028): its table and
// sequence go, but only once the table is empty; while any record exists the migration raises and drops nothing.
describe("Migration 0028: drop Owed to university", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0028_drop_owed_to_university.sql", import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");
  const gone = "select to_regclass('owed_to_university') is null as t, to_regclass('owed_to_university_reference_seq') is null as s";

  it("has dropped its table and sequence", async () => {
    const { rows } = await pool.query(gone);
    expect(rows[0]).toEqual({ t: true, s: true });
  });

  // Temporary objects of those names stand in for an old database's, for this session only, rolled back after.
  const onOldDatabase = async (run: (client: import("pg").PoolClient) => Promise<void>) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("create temp sequence owed_to_university_reference_seq");
      await client.query("create temp table owed_to_university (id uuid)");
      await run(client);
    } finally {
      await client.query("rollback");
      client.release();
    }
  };

  it("raises, and drops nothing, while the table holds a record", () =>
    onOldDatabase(async (client) => {
      await client.query("insert into owed_to_university values (gen_random_uuid())");
      await expect(client.query(migration())).rejects.toMatchObject({ message: expect.stringMatching(/owed_to_university holds 1 record/) });
    }));

  it("drops an empty table and its sequence", () =>
    onOldDatabase(async (client) => {
      await client.query(migration());
      const { rows } = await client.query(gone);
      expect(rows[0]).toEqual({ t: true, s: true });
    }));

  it("runs again on a database that has neither", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(migration());
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// Owner S5, 12 Dec 2026: personal purchases are never logged, so "personal" is no close reason. Its migration stops rather
// than guess what a closed-as-personal row should become.
describe("Migration 0026: no personal close reason", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0026_no_personal_close_reason.sql", import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");

  it("refuses personal on an Expense, a write-off and a Bill left on its Claim", async () => {
    const expense = await logExpense(mickey);
    await refusedWith(CHECK_VIOLATION, db.update(expenses).set({ closedReason: "personal" }).where(eq(expenses.id, expense.id)));
    await refusedWith(CHECK_VIOLATION, db.insert(writeOffs).values({ expenseId: expense.id, closeReason: "personal", amountPaise: 100 }));
    await refusedWith(CHECK_VIOLATION, db.insert(bills).values({ expenseId: expense.id, kind: "invoice", amountPaise: 600, leftOnClaim: "personal" }));
  });

  it.each(["expenses", "write_offs", "bills"])("raises, and changes nothing, while %s holds a personal row", async (table) => {
    // Temporary tables of those names shadow the public ones for this session only, as an old database would hold them.
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("create temp table expenses (closed_reason text)");
      await client.query("create temp table write_offs (close_reason text)");
      await client.query("create temp table bills (left_on_claim text)");
      const column = { expenses: "closed_reason", write_offs: "close_reason", bills: "left_on_claim" }[table];
      await client.query(`insert into ${table} (${column}) values ('personal')`);
      await expect(client.query(migration())).rejects.toMatchObject({ message: expect.stringMatching(/personal/) });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// Owner F1, 12 Dec 2026: form_template becomes the key of a stored Word file. Text that names no file stops the migration.
describe("Migration 0029: form template files", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0029_form_template_files.sql", import.meta.url), "utf8").replaceAll("--> statement-breakpoint", "");

  it.each(["funds", "fund_versions"])("raises, and changes nothing, while %s holds a form_template", async (table) => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("create temp table funds (form_template text)");
      await client.query("create temp table fund_versions (form_template text)");
      await client.query(`insert into ${table} values ('travel-form.docx')`);
      await expect(client.query(migration())).rejects.toMatchObject({ message: expect.stringMatching(/form_template is now a stored file/) });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("runs on an old database whose form_template is text and NULL throughout", async () => {
    // The public tables put back as before 0029, inside a transaction that is rolled back after.
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("alter table funds drop constraint funds_form_template_form_templates_id_fk");
      await client.query("alter table fund_versions drop constraint fund_versions_form_template_form_templates_id_fk");
      await client.query("drop table form_templates");
      await client.query("update funds set form_template = null");
      await client.query("update fund_versions set form_template = null");
      await client.query("alter table funds alter column form_template type text");
      await client.query("alter table fund_versions alter column form_template type text");
      await client.query(migration());
      const { rows } = await client.query("select table_name, data_type from information_schema.columns where column_name = 'form_template' and table_schema = 'public' order by table_name");
      expect(rows).toEqual([
        { table_name: "fund_versions", data_type: "uuid" },
        { table_name: "funds", data_type: "uuid" },
      ]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("keeps one row per file: the same bytes twice are refused, the checksum is Postgres's own", async () => {
    const bytes = Buffer.from(`PK fictional form ${randomUUID()}`);
    const { rows } = await pool.query("insert into form_templates (content) values ($1) returning sha256", [bytes]);
    expect(rows[0].sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    await expect(pool.query("insert into form_templates (content) values ($1)", [bytes])).rejects.toMatchObject({ code: "23505" });
  });

  it("refuses any content type but a Word .docx, and a file over 5 MiB", async () => {
    await expect(pool.query("insert into form_templates (content, content_type) values ($1, 'application/pdf')", [Buffer.from(randomUUID())])).rejects.toMatchObject({ code: CHECK_VIOLATION });
    await expect(pool.query("insert into form_templates (content) values ($1)", [Buffer.alloc(5 * 1024 * 1024 + 1, 1)])).rejects.toMatchObject({ code: CHECK_VIOLATION });
  });
});

describe("Migration 0030: Same thing (KeepWhich)", () => {
  it("names a kept Expense only on one closed as a duplicate (expenses_duplicate_of)", async () => {
    const kept = await logExpense(mickey);
    const closed = await logExpense(mickey);
    await refusedWith(CHECK_VIOLATION, db.update(expenses).set({ duplicateOf: kept.id }).where(eq(expenses.id, closed.id)));
    await refusedWith(CHECK_VIOLATION, db.update(expenses).set({ duplicateOf: kept.id, closedReason: "returned" }).where(eq(expenses.id, closed.id)));
    await db.update(expenses).set({ duplicateOf: kept.id, closedReason: "duplicate" }).where(eq(expenses.id, closed.id));
    await refusedWith(CHECK_VIOLATION, db.update(expenses).set({ closedReason: null }).where(eq(expenses.id, closed.id)));
  });
});

// Task 8.7: contract step for bills.landed_by_move (unused since owner Q6, 14 Dec 2026; gone from the schema in #121).
describe("Migration 0055: drop landed_by_move", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0055_drop_landed_by_move.sql", import.meta.url), "utf8");
  const present = "select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = 'bills' and column_name = 'landed_by_move'";

  it("drops the column on a database at main's schema, and runs again harmlessly", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(`alter table bills add column if not exists landed_by_move boolean default false not null`);
      await client.query(migration());
      expect((await client.query(present)).rows[0]).toEqual({ n: 0 });
      await client.query(migration());
      expect((await client.query(present)).rows[0]).toEqual({ n: 0 });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// Task 4.8f (owner Q9): each Claim keeps a copy of the templates its form was made with.
describe("Migration 0056: template_copy", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0056_template_copy.sql", import.meta.url), "utf8");
  const column = "select data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'claims' and column_name = 'template_copy'";

  it("adds a nullable jsonb column on a database at main's schema, keeps existing Claims, and runs again harmlessly", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      // main's schema
      await client.query("alter table claims drop column if exists template_copy");
      await client.query("drop trigger if exists form_templates_never_change on form_templates");
      await client.query("drop function if exists form_templates_never_change()");
      const before = (await client.query("select count(*)::int as n from claims")).rows[0];
      await client.query(migration());
      await client.query(migration());
      expect((await client.query(column)).rows).toEqual([{ data_type: "jsonb", is_nullable: "YES" }]);
      expect((await client.query("select count(*)::int as n from claims")).rows[0]).toEqual(before);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("refuses to change or delete a stored form file, so a copy's key always names the bytes it was made with", async () => {
    const { rows } = await pool.query("insert into form_templates (content) values ($1) returning id", [Buffer.from(`PK fictional form ${randomUUID()}`)]);
    const id = rows[0].id;
    await expect(pool.query("update form_templates set content = $2 where id = $1", [id, Buffer.from(`PK another form ${randomUUID()}`)])).rejects.toMatchObject({ message: expect.stringMatching(/form files never change/) });
    await expect(pool.query("delete from form_templates where id = $1", [id])).rejects.toMatchObject({ message: expect.stringMatching(/form files never change/) });
    expect((await pool.query("select count(*)::int as n from form_templates where id = $1", [id])).rows[0]).toEqual({ n: 1 });
  });
});

// Task 4.8f (owner, 29 Dec 2026): each Claim also keeps the template copy it was first sent with.
describe("Migration 0058: first_sent_copy", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0058_first_sent_copy.sql", import.meta.url), "utf8");
  const column = "select data_type, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'claims' and column_name = 'first_sent_copy'";

  it("adds a nullable jsonb column on a database at main's schema, keeps existing Claims, and runs again harmlessly", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("alter table claims drop column if exists first_sent_copy"); // main's schema
      const before = (await client.query("select count(*)::int as n from claims")).rows[0];
      await client.query(migration());
      await client.query(migration());
      expect((await client.query(column)).rows).toEqual([{ data_type: "jsonb", is_nullable: "YES" }]);
      expect((await client.query("select count(*)::int as n from claims")).rows[0]).toEqual(before);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// Tasks 4.8i/4.8j (SPEC file names 29 Dec §7): a Bill keeps the file name its Claimant typed.
describe("Migration 0059: bills.file_name", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0059_bill_file_name.sql", import.meta.url), "utf8");
  const column = "select data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = 'bills' and column_name = 'file_name'";

  it("adds a nullable text column on a database at main's schema, old rows read null, and runs again harmlessly", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("alter table bills drop column if exists file_name"); // main's schema
      const expense = (await client.query("insert into expenses (claimant_id, amount_paise, fund_id) values ($1, 25050, $2) returning id", [mickey, MAKERSPACE])).rows[0].id;
      const bill = (await client.query("insert into bills (expense_id) values ($1) returning id", [expense])).rows[0].id;
      await client.query(migration());
      await client.query(migration());
      expect((await client.query(column)).rows).toEqual([{ data_type: "text", is_nullable: "YES", column_default: null }]);
      expect((await client.query("select file_name from bills where id = $1", [bill])).rows).toEqual([{ file_name: null }]);
      await client.query("update bills set file_name = $2 where id = $1", [bill, "Solder: flux"]);
      for (const bad of ["", "   ", "a".repeat(501)]) {
        await client.query("savepoint s");
        await expect(client.query("update bills set file_name = $2 where id = $1", [bill, bad])).rejects.toMatchObject({ code: CHECK_VIOLATION });
        await client.query("rollback to savepoint s");
      }
      await client.query("update bills set file_name = $2 where id = $1", [bill, "a".repeat(500)]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});

// Task 2.7 (owner, 29 Dec 2026): every Payment names a real person, and a person with Payments is never deleted.
describe("Migration 0060: expenses.claimant_id references claimants", () => {
  const migration = () => readFileSync(new URL("../../drizzle/0060_expenses_claimant_fk.sql", import.meta.url), "utf8");
  const constraint = "select confdeltype from pg_constraint where conname = 'expenses_claimant_id_claimants_id_fk'";

  it("refuses a Payment for no one, and refuses deleting a person who has Payments", async () => {
    await refusedWith("23503", logExpense(randomUUID()));
    const expense = await logExpense(mickey);
    await refusedWith(RESTRICT_VIOLATION, db.delete(claimants).where(eq(claimants.id, mickey)));
    expect((await db.select().from(expenses).where(eq(expenses.id, expense.id))).length).toBe(1);
  });

  it("adds the restricting key on a database at main's schema, keeps existing Payments, and runs again harmlessly", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("alter table expenses drop constraint if exists expenses_claimant_id_claimants_id_fk"); // main's schema
      const before = (await client.query("select count(*)::int as n from expenses")).rows[0];
      await client.query(migration());
      await client.query(migration());
      expect((await client.query(constraint)).rows).toEqual([{ confdeltype: "r" }]);
      expect((await client.query("select count(*)::int as n from expenses")).rows[0]).toEqual(before);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});
