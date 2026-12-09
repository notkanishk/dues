import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claims, idempotencyKeys, ledgerLines, writeOffs } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor, Command, Job } from "./core";

// Claim drafts through Books' Interface against a real Postgres (claims "Claim eligibility of Bills", "Building a draft
// Claim", "Draft edits only"; tasks 4.1, 4.2). Fresh Claimants in every test; invented shops, numbers and amounts.

const NOW = new Date("2026-11-20T10:00:00.000Z");
const enqueued: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_, job) => void enqueued.push(job) });
const fund = async (actor: Actor, name = "Travel grant") => {
  const event = ok(await books.execute(actor, { type: "CreateFund", name })).events[0];
  if (event?.type !== "FundCreated") throw new Error("expected FundCreated");
  return event.fundId;
};
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
const admin = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });

const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** An entry without a bill (W1): an open Expense and its No bill, ready at once. Returns the Expense and Bill ids. */
const entry = async (actor: Actor, paise: number, whatFor: string | null = "Auto to hardware market") => {
  const [logged, added] = ok(
    await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(paise), paidOn: "2026-11-19", ...(whatFor && { whatFor }) }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an entry");
  return { expenseId: logged.expenseId, billId: added.billId };
};
/** A shop Expense whose Bill is an Invoice with its document and number: ready. No command attaches a document yet (Phase 2). */
const invoice = async (actor: Actor, paise: number, billNo: string) => {
  const [logged, added] = ok(
    await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, added.billId));
  return { expenseId: logged.expenseId, billId: added.billId };
};
const claimIdOf = (result: Result) => {
  const created = ok(result).events[0];
  if (created?.type !== "ClaimCreated") throw new Error(`expected ClaimCreated, got ${JSON.stringify(created)}`);
  return created.claimId;
};
const create = (...billIds: string[]): Command => ({ type: "CreateClaim", billIds });
const reasonOf = async (actor: Actor, expenseId: string) => {
  const read = await books.expense(actor, expenseId);
  if (!read.ok) throw new Error("expected the Expense");
  return read.expense.reason;
};
const statusOf = async (actor: Actor, expenseId: string) => {
  const read = await books.expense(actor, expenseId);
  if (!read.ok) throw new Error("expected the Expense");
  return read.expense.bills.map((b) => b.status);
};
const commandRows = (actor: Actor, command: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.actorId, actor.claimantId), eq(auditLog.command, command))).orderBy(auditLog.id);
/** A refused command writes nothing: no audit row, no idempotency row, no job. */
const refusedLeavesNoTrace = async (actor: Actor, command: Command, refusal: Result) => {
  const [key, jobs] = [randomUUID(), enqueued.length];
  expect(await books.execute(actor, command, { idempotencyKey: key })).toEqual(refusal);
  expect(await commandRows(actor, command.type)).toEqual([]);
  expect(await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key))).toEqual([]);
  expect(enqueued).toHaveLength(jobs);
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Building a draft Claim", () => {
  it("Default selection: three ready Bills make one draft Claim, shown as Draft, lines at exact paise, total rounded up", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 25000);
    const c = await entry(mickey, 118025);
    expect(await reasonOf(mickey, a.expenseId)).toEqual({ code: "ready_to_file" });

    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId, c.billId)));
    const read = await books.claim(mickey, claimId);
    expect(read).toMatchObject({
      ok: true,
      claim: {
        id: claimId,
        fundId: expect.any(String),
        status: "draft",
        name: null,
        label: "Draft", // a Claim without a built package shows only "Draft" (Claim naming)
        lines: [
          { billId: a.billId, expenseId: a.expenseId, whatFor: "Auto to hardware market", amount: rupees(6000), remark: null },
          { billId: b.billId, amount: rupees(25000) },
          { billId: c.billId, amount: rupees(118025) },
        ],
        sum: rupees(149025),
        total: rupees(149100),
      },
    });
    if (read.ok) for (const line of read.claim.lines) expect(line.reference).toMatch(/^B-[1-9]\d*$/);
    // In claim from the moment a Bill is added to a draft (S1); the Bill is claimed.
    expect(await reasonOf(mickey, a.expenseId)).toEqual({ code: "in_claim" });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["claimed"]);
  });

  it("writes one audit entry per event: the Claim created, each Bill from ready to claimed", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    expect(await commandRows(mickey, "CreateClaim")).toMatchObject([
      { event: "ClaimCreated", entity: "claim", entityId: claimId, ownerId: mickey.claimantId, fromState: null, toState: "draft" },
      { event: "BillAddedToClaim", entity: "bill", entityId: a.billId, ownerId: mickey.claimantId, fromState: "ready", toState: "claimed" },
    ]);
  });

  it("One draft per Fund (C3): a second Makerspace Claim puts its Bill on the existing draft; a Travel grant one is made; a Claimant lists only their own", async () => {
    const mickey = claimant();
    const dexter = claimant();
    const travel = await fund(mickey);
    const first = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    const more = await entry(mickey, 4000);
    expect(await books.execute(mickey, create(more.billId))).toEqual({
      ok: true,
      events: [{ type: "BillAddedToClaim", billId: more.billId, expenseId: more.expenseId, claimId: first }],
    });
    expect(await commandRows(mickey, "CreateClaim")).toHaveLength(3); // the first Claim, its Bill, and the second Bill on it
    const [logged, added] = ok(
      await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus to the robotics meet", fundId: travel }),
    ).events;
    if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an entry");
    const second = claimIdOf(await books.execute(mickey, create(added.billId)));
    await books.execute(dexter, create((await entry(dexter, 5000)).billId));
    expect(await books.claims(mickey)).toMatchObject({
      ok: true,
      claims: [
        { id: first, status: "draft", label: "Draft" },
        { id: second, fundId: travel, status: "draft", label: "Draft" },
      ],
    });
  });

  it("One draft per Fund holds in the database too: a second draft row for the same Claimant and Fund is refused", async () => {
    const mickey = claimant();
    const claimId = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    const [row] = await db.select().from(claims).where(eq(claims.id, claimId));
    await expect(db.insert(claims).values({ claimantId: row!.claimantId, fundId: row!.fundId })).rejects.toThrow();
    // A submitted Claim of that Fund is no draft: one may stand beside the draft.
    await db.insert(claims).values({ claimantId: row!.claimantId, fundId: row!.fundId, status: "submitted" });
  });

  it("Owner only: another Claimant's Claim is not_found, to read and to add to", async () => {
    const mickey = claimant();
    const dexter = claimant();
    const claimId = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    expect(await books.claim(dexter, claimId)).toEqual({ ok: false, reason: "not_found" });
    const theirs = await entry(dexter, 4000);
    expect(await books.execute(dexter, { type: "AddBill", claimId, billId: theirs.billId })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(dexter, { type: "DiscardClaim", claimId })).toEqual({ ok: false, reason: "not_found" });
  });

  it("an admin builds a Claim from a Claimant's Bills: it is that Claimant's, audited with the admin as actor; the admin's read is audited", async () => {
    const mickey = claimant();
    const minnie = admin();
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(minnie, create(a.billId)));
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ id: claimId }] });
    expect(await commandRows(minnie, "CreateClaim")).toMatchObject([{ ownerId: mickey.claimantId }, { ownerId: mickey.claimantId }]);
    expect(await books.claim(minnie, claimId)).toMatchObject({ ok: true, claim: { id: claimId } });
    expect(await commandRows(minnie, "claim")).toMatchObject([{ event: "Read", entity: "claim", entityId: claimId, ownerId: mickey.claimantId }]);
  });

  it("replays a keyed CreateClaim with the original result and makes one Claim", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const key = `claim-${randomUUID()}`;
    const first = await books.execute(mickey, create(a.billId), { idempotencyKey: key });
    expect(await books.execute(mickey, create(a.billId), { idempotencyKey: key })).toEqual(first);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ id: claimIdOf(first) }] });
  });
});

describe("Claim eligibility", () => {
  it("Not ready: an expected Bill is refused and nothing is written", async () => {
    const mickey = claimant();
    const [, added] = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(80000), paidOn: "2026-11-19", whatFor: "Servo" })).events;
    if (added?.type !== "BillAdded") throw new Error("expected a Bill");
    expect(await books.execute(mickey, create(added.billId))).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await commandRows(mickey, "CreateClaim")).toEqual([]);
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
  });

  it("Missing what for: needs_description on whatFor; filled in, the Bill is added", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000, null);
    expect(await books.execute(mickey, create(a.billId))).toEqual({ ok: false, reason: "needs_description", field: "whatFor" });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, whatFor: "Auto to hardware market" }));
    expect(ok(await books.execute(mickey, create(a.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Ledger match: a Bill with the number and amount of a Ledger line is refused, naming the Ledger", async () => {
    const mickey = claimant();
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 118000, billNo);
    // Same number, different amount: the block rule does not fire.
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 118001, source: "import" });
    expect(ok(await books.execute(mickey, create(a.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
    ok(await books.execute(mickey, { type: "RemoveBill", billId: a.billId }));
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 118000, source: "import" });
    expect(await books.execute(mickey, create(a.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
  });

  it("Block rules (D4): separators and case are ignored; a number of 3 characters or fewer never blocks, it is only warned about", async () => {
    const mickey = claimant();
    const tail = randomUUID().slice(0, 6);
    const a = await invoice(mickey, 118000, `INV/24-25/${tail}`);
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: `inv 24-25-${tail.toUpperCase()}`, amountPaise: 118000, source: "import" });
    expect(await books.execute(mickey, create(a.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    const paise = 123400; // a short number never blocks, whatever else holds it
    const b = await invoice(mickey, paise, "12");
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: "12", amountPaise: paise, source: "import" });
    expect(ok(await books.execute(mickey, create(b.billId))).events.at(-1)).toMatchObject({ type: "BillAddedToClaim", billId: b.billId });
  });

  it("Unlinked shared Bill: when two Claimants hold the same ₹900.00 Bill, neither can add it to a Claim", async () => {
    const mickey = claimant();
    const dexter = claimant();
    const billNo = `INV-${randomUUID().slice(0, 8)}`;
    const theirs = await invoice(dexter, 90000, billNo);
    const mine = await invoice(mickey, 90000, billNo);
    expect(await books.execute(mickey, create(mine.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    expect(await books.execute(dexter, create(theirs.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    // A returned (cancelled) Bill no longer holds it.
    ok(await books.execute(dexter, { type: "ReturnBill", billId: theirs.billId }));
    expect(ok(await books.execute(mickey, create(mine.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Same Bill twice for one Claimant: the copy is refused while the other is on a Claim, or going on with it", async () => {
    const mickey = claimant();
    const billNo = `INV-${randomUUID().slice(0, 8)}`;
    const first = await invoice(mickey, 90000, billNo);
    const second = await invoice(mickey, 90000, billNo);
    expect(await books.execute(mickey, create(first.billId, second.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    claimIdOf(await books.execute(mickey, create(first.billId)));
    expect(await books.execute(mickey, create(second.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    // Off the Claim, it no longer holds the copy back.
    ok(await books.execute(mickey, { type: "RemoveBill", billId: first.billId }));
    expect(ok(await books.execute(mickey, create(second.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("CorrectBill to the number of another Bill on a Claim is refused, naming it; both stay as they were", async () => {
    const mickey = claimant();
    const one = `INV-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 90000, one);
    const b = await invoice(mickey, 90000, `INV-${randomUUID().slice(0, 8)}`);
    ok(await books.execute(mickey, create(a.billId, b.billId)));
    expect(await books.execute(mickey, { type: "CorrectBill", billId: b.billId, billNo: one })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    const [row] = await db.select({ billNo: bills.billNo }).from(bills).where(eq(bills.id, b.billId));
    expect(row?.billNo).not.toBe(one);
  });

  it("CorrectBill to an amount that matches a Ledger line is refused for a Bill on a Draft Claim, naming the Ledger", async () => {
    const mickey = claimant();
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 90000, billNo);
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 85000, source: "import" });
    claimIdOf(await books.execute(mickey, create(a.billId)));
    expect(await books.execute(mickey, { type: "CorrectBill", billId: a.billId, amount: rupees(85000) })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    // An amount that matches nothing is taken.
    expect(ok(await books.execute(mickey, { type: "CorrectBill", billId: a.billId, amount: rupees(86000) })).events[0]).toMatchObject({ type: "BillCorrected" });
  });

  it("a Claim's Bills are found through an index on bills.claim_id (claim, DiscardClaim)", async () => {
    const { rows } = await pool.query("select 1 from pg_indexes where tablename = 'bills' and indexname = 'bills_claim_id_idx'");
    expect(rows).toHaveLength(1);
  });

  it("the Ledger is read-only history: a line is never edited or deleted", async () => {
    const [line] = await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: "SI-0042", amountPaise: 118000, source: "import" }).returning();
    await expect(db.update(ledgerLines).set({ amountPaise: 1 }).where(eq(ledgerLines.id, line!.id))).rejects.toThrow();
    await expect(db.delete(ledgerLines).where(eq(ledgerLines.id, line!.id))).rejects.toThrow();
  });

  it("the Ledger refuses TRUNCATE, so it can't be emptied wholesale either", async () => {
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: "SI-0043", amountPaise: 6000, source: "import" });
    await expect(pool.query("truncate ledger_lines")).rejects.toMatchObject({ code: "23001" }); // restrict_violation
    expect((await pool.query("select count(*)::int as n from ledger_lines")).rows[0].n).toBeGreaterThan(0);
  });
});

describe("Draft edits", () => {
  it("AddBill puts a ready Bill on a draft; RemoveBill takes it off, ready again and recording no Claim", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4050);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: b.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }, { billId: b.billId }], sum: rupees(10050), total: rupees(10100) } });

    ok(await books.execute(mickey, { type: "RemoveBill", billId: a.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }], total: rupees(4100) } });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready"]);
    expect(await reasonOf(mickey, a.expenseId)).toEqual({ code: "ready_to_file" });
    expect((await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, a.billId)))[0]).toEqual({ claimId: null });
  });

  it("A Bill sits on one live Claim: adding it again is refused", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    expect(await books.execute(mickey, { type: "AddBill", claimId, billId: a.billId })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("Last Bill out (D3): the draft is removed in the same command, the result names it, and the audit log keeps it", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    const removed = ok(await books.execute(mickey, { type: "RemoveBill", billId: a.billId }));
    expect(removed.events).toEqual([
      { type: "BillRemovedFromClaim", billId: a.billId, expenseId: a.expenseId },
      { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) },
    ]);
    expect(await books.claim(mickey, claimId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready"]);
    expect((await commandRows(mickey, "RemoveBill")).at(-1)).toMatchObject({ event: "DraftClaimRemoved", entity: "claim", entityId: claimId, fromState: "draft", toState: null });
    // The Fund has no draft now: the next Bill added starts one.
    expect(ok(await books.execute(mickey, create(a.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Listed before confirming (D1): preview names the draft's removal for its last Bill, and changes and audits nothing", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    const audited = (await db.select().from(auditLog).where(eq(auditLog.actorId, mickey.claimantId))).length;
    expect(await books.preview(mickey, { type: "RemoveBill", billId: a.billId })).toEqual({
      ok: true,
      events: [
        { type: "BillRemovedFromClaim", billId: a.billId, expenseId: a.expenseId },
        { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) },
      ],
      jobs: [],
    });
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "draft", lines: [{ billId: a.billId }] } });
    expect(await db.select().from(auditLog).where(eq(auditLog.actorId, mickey.claimantId))).toHaveLength(audited);
    // The same gates as execute: a refusal is the refusal execute would give, and no role, no entry.
    expect(await books.preview(mickey, { type: "RemoveBill", billId: randomUUID() })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.preview({ ...mickey, roles: [] }, { type: "RemoveBill", billId: a.billId })).toEqual({ ok: false, reason: "forbidden" });
  });

  it("Listed before confirming a close (D1): preview names the follow-up jobs too, as the close's retag in paperless-ngx", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 25000);
    claimIdOf(await books.execute(mickey, create(a.billId))); // its No bill on the draft: no choice to make (D2)
    const close: Command = { type: "CloseExpense", expenseId: a.expenseId, reason: "personal", refunds: {} };
    expect(ok(await books.preview(mickey, close)).events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillCancelled", "ExpenseClosed", "DraftClaimRemoved"]);
    expect(await books.preview(mickey, close)).toMatchObject({
      ok: true,
      jobs: [{ name: "paperless.setTags", data: { expenseId: a.expenseId, removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags: ["personal"] } }],
    });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["claimed"]); // previewed, not closed
  });

  it("a draft with a Bill of another Expense left keeps going: Books loads every Bill on the draft before it decides", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 25000);
    const b = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    // Closing e-a loads only e-a's Bills from the command; e-b's must still count, or the draft would go with b on it.
    const closed = ok(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "personal", refunds: {} }));
    expect(closed.events.map((e) => e.type)).not.toContain("DraftClaimRemoved");
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }] } });
    const returned = ok(await books.execute(mickey, { type: "CloseExpense", expenseId: b.expenseId, reason: "duplicate", refunds: {} }));
    expect(returned.events.at(-1)).toMatchObject({ type: "DraftClaimRemoved", claimId });
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
  });

  it("two Claims started at once from one Bill: exactly one holds it (design D5)", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const results = await Promise.all([books.execute(mickey, create(a.billId)), books.execute(mickey, create(a.billId))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "invalid_transition" }]);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ status: "draft" }] });
  });

  it("discarding a draft returns its Bills to ready and the Claim is gone", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    expect(ok(await books.execute(mickey, { type: "DiscardClaim", claimId })).events.map((e) => e.type)).toEqual([
      "BillRemovedFromClaim",
      "BillRemovedFromClaim",
      "ClaimDiscarded",
    ]);
    expect(await books.claim(mickey, claimId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
    expect([...(await statusOf(mickey, a.expenseId)), ...(await statusOf(mickey, b.expenseId))]).toEqual(["ready", "ready"]);
    expect((await commandRows(mickey, "DiscardClaim")).at(-1)).toMatchObject({ entity: "claim", entityId: claimId, fromState: "draft", toState: null });
  });
});

// Decision O3 (tasks 4.2a, 4.2b): closing an Expense takes its Bills off a draft Claim and cancels them, as a return does.
describe("Expense moved while its Bill is on a draft", () => {
  it("to a Purpose in another Fund: the Bill comes off the first Fund's draft, which goes, onto a new draft of the new Fund", async () => {
    const mickey = claimant();
    const travel = await fund(mickey);
    const a = await entry(mickey, 6000);
    const first = claimIdOf(await books.execute(mickey, create(a.billId)));
    // Made after the entry, which the prompt would otherwise put under it.
    const purpose = ok(await books.execute(mickey, { type: "CreatePurpose", name: "Robotics trip", fundId: travel })).events[0];
    if (purpose?.type !== "PurposeCreated") throw new Error("expected PurposeCreated");
    const events = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, purposeId: purpose.purposeId })).events;
    expect(events.map((e) => e.type)).toEqual(["ExpenseCorrected", "BillRemovedFromClaim", "ClaimCreated", "BillAddedToClaim", "DraftClaimRemoved"]);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ fundId: travel, status: "draft" }] });
    const [moved] = (await books.claims(mickey) as { claims: { id: string }[] }).claims;
    expect(moved!.id).not.toBe(first);
    expect(await books.claim(mickey, moved!.id)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }] } });
  });

  it("to another Fund that has a draft: the Bill goes on that draft; the first keeps its other Bill", async () => {
    const mickey = claimant();
    const travel = await fund(mickey);
    const t = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus", fundId: travel })).events[1];
    if (t?.type !== "BillAdded") throw new Error("expected BillAdded");
    const travelDraft = claimIdOf(await books.execute(mickey, create(t.billId)));
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4000);
    const first = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, fundId: travel }));
    expect(await books.claim(mickey, travelDraft)).toMatchObject({ ok: true, claim: { lines: expect.arrayContaining([expect.objectContaining({ billId: a.billId })]) } });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }] } });
  });
  it("MoveBill into another Fund that has a draft: the Bill goes on that draft beside another Expense's; the first keeps its other Bill", async () => {
    const mickey = claimant();
    const travel = await fund(mickey);
    const [logged, t] = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus", fundId: travel })).events;
    if (logged?.type !== "ExpenseLogged" || t?.type !== "BillAdded") throw new Error("expected an entry");
    const travelDraft = claimIdOf(await books.execute(mickey, create(t.billId)));
    const target = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(9000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Train", fundId: travel })).events[0];
    if (target?.type !== "ExpenseLogged") throw new Error("expected ExpenseLogged");
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4000);
    const first = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    const events = ok(await books.execute(mickey, { type: "MoveBill", billId: a.billId, toExpenseId: target.expenseId })).events;
    expect(events.map((e) => e.type)).not.toContain("ClaimCreated");
    expect(await books.claim(mickey, travelDraft)).toMatchObject({
      ok: true,
      claim: { lines: expect.arrayContaining([expect.objectContaining({ billId: t.billId, expenseId: logged.expenseId }), expect.objectContaining({ billId: a.billId, expenseId: target.expenseId })]) },
    });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }] } });
  });

  it("MoveBill into an Expense of another Fund: the Bill goes on that Fund's draft; a duplicate block refuses the move", async () => {
    const mickey = claimant();
    const travel = await fund(mickey);
    const t = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus", fundId: travel })).events[0];
    if (t?.type !== "ExpenseLogged") throw new Error("expected ExpenseLogged");
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 3000, billNo);
    const b = await invoice(mickey, 2000, `SI-${randomUUID().slice(0, 8)}`);
    const first = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    // A Ledger line imported since: a's move is refused, and a stays where it was.
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 3000, source: "import" });
    await refusedLeavesNoTrace(mickey, { type: "MoveBill", billId: a.billId, toExpenseId: t.expenseId }, { ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }, { billId: b.billId }] } });
    const events = ok(await books.execute(mickey, { type: "MoveBill", billId: b.billId, toExpenseId: t.expenseId })).events;
    expect(events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillMoved", "ClaimCreated", "BillAddedToClaim"]);
    const travelDraft = events[2]?.type === "ClaimCreated" ? events[2].claimId : "";
    expect(await books.claim(mickey, travelDraft)).toMatchObject({ ok: true, claim: { fundId: travel, lines: [{ billId: b.billId, expenseId: t.expenseId }] } });
  });

  it("to another Fund, the duplicate guard runs as the Bill goes on that Fund's draft: a block refuses the correction", async () => {
    const mickey = claimant();
    const travel = await fund(mickey);
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 118000, billNo);
    const first = claimIdOf(await books.execute(mickey, create(a.billId)));
    // A Ledger line imported since it went on the first draft.
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 118000, source: "import" });
    await refusedLeavesNoTrace(mickey, { type: "CorrectExpense", expenseId: a.expenseId, fundId: travel }, { ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }] } });
  });
});

describe("Closing and returning while on a draft", () => {
  it("Closing takes Bills off a draft Claim: the ₹250.00 Bill leaves the draft and is cancelled; the draft's total falls", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 25000);
    const b = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "personal", refunds: {} }));
    expect(await statusOf(mickey, a.expenseId)).toEqual(["cancelled"]);
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "draft", lines: [{ billId: b.billId }], total: rupees(6000) } });
    expect((await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, a.billId)))[0]).toEqual({ claimId: null });
    expect(await commandRows(mickey, "CloseExpense")).toMatchObject([
      { event: "BillRemovedFromClaim", entityId: a.billId, fromState: "claimed", toState: "ready" },
      { event: "BillCancelled", entityId: a.billId, fromState: "ready", toState: "cancelled" },
      { event: "ExpenseClosed", entityId: a.expenseId, toState: "closed" },
    ]);
  });

  it("Closing blocked by a submitted Claim: refused as locked", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 25000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    // No command submits yet (task 4.10): the status goes in directly.
    await db.update(claims).set({ status: "submitted" }).where(eq(claims.id, claimId));
    expect(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "personal", refunds: {} })).toEqual({ ok: false, reason: "locked" });
  });

  it("returning a Bill on a draft Claim drops it from that Claim's lines and total", async () => {
    const mickey = claimant();
    const a = await entry(mickey, 25000);
    const b = await invoice(mickey, 60000, `SI-${randomUUID().slice(0, 8)}`);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: b.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { total: rupees(85000) } });
    ok(await books.execute(mickey, { type: "ReturnBill", billId: b.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }], total: rupees(25000) } });
    // Cancelled for good: it cannot go back on the Claim.
    expect(await books.execute(mickey, { type: "AddBill", claimId, billId: b.billId })).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// Closing per Bill with a document (D2; expense-tracking "Closing an Expense"; platform-foundations "Automatic changes are
// shown"; tasks 4.2e, 4.2f). E-213: a ₹2,770.00 shop payment whose B-431 of ₹730.00 is an Invoice with its document.
describe("Closing per Bill with a document", () => {
  const e213 = async (actor: Actor) => {
    const found = await invoice(actor, 277000, `GPB-${randomUUID().slice(0, 8)}`);
    await db.update(bills).set({ amountPaise: 73000 }).where(eq(bills.id, found.billId));
    return found;
  };
  const retag = (expenseId: string, addTags: string[]) => ({ name: "paperless.setTags", data: { expenseId, removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags } });
  type Close = Extract<Command, { type: "CloseExpense" }>;
  const closeOf = (expenseId: string, bills?: Close["bills"], reason: Close["reason"] = "personal"): Close => ({ type: "CloseExpense", expenseId, reason, refunds: {}, ...(bills && { bills }) });
  const writeOffsOf = (expenseId: string) =>
    db.select({ refundId: writeOffs.refundId, billId: writeOffs.billId, closeReason: writeOffs.closeReason, amountPaise: writeOffs.amountPaise }).from(writeOffs).where(eq(writeOffs.expenseId, expenseId));

  it("Nothing preselected: the choices read lists B-431 with all three, and a close without a choice is refused naming it, leaving no trace", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    const read = await books.closeChoices(mickey, a.expenseId, "personal");
    expect(read).toEqual({ ok: true, bills: [{ billId: a.billId, reference: expect.stringMatching(/^B-[1-9]\d*$/), amount: rupees(73000), status: "ready", choices: ["keep", "move", "drop"] }], keepAtMost: rupees(277000), refunds: [] });
    await refusedLeavesNoTrace(mickey, closeOf(a.expenseId), { ok: false, reason: "needs_choice", billIds: [a.billId] });
    expect(await books.closeChoices(claimant(), a.expenseId, "personal")).toEqual({ ok: false, reason: "not_found" });
  });

  it("Keep it: the ₹2,040.00 without a document is written off as personal in one write_offs row, B-431 stays ready, E-213 stays open", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    const jobs = enqueued.length;
    // Listed before confirming (D1): the write-off, and no retag, before anything changes.
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "keep" } });
    const listed = { ok: true, events: [{ type: "ExpenseRemainderWrittenOff", expenseId: a.expenseId, reason: "personal", amount: rupees(204000) }] };
    expect(await books.preview(mickey, close)).toEqual({ ...listed, jobs: [] });
    expect(await writeOffsOf(a.expenseId)).toEqual([]);
    expect(await books.execute(mickey, close)).toEqual(listed);
    expect(await writeOffsOf(a.expenseId)).toEqual([{ refundId: null, billId: null, closeReason: "personal", amountPaise: 204000 }]);
    expect(enqueued).toHaveLength(jobs); // not closed: its documents keep their tags
    expect(await books.expense(mickey, a.expenseId)).toMatchObject({ ok: true, expense: { status: "open", closedReason: null, openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: [{ status: "ready" }] } });
    expect(await commandRows(mickey, "CloseExpense")).toMatchObject([{ event: "ExpenseRemainderWrittenOff", entity: "expense", entityId: a.expenseId, fromState: "open", toState: "open" }]);
  });

  it("Keep one, Don't claim another: the dropped Bill's document is retagged on its own, listed by preview and enqueued by execute", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    const b = await invoice(mickey, 50000, `GPB-${randomUUID().slice(0, 8)}`);
    ok(await books.execute(mickey, { type: "MoveBill", billId: b.billId, toExpenseId: a.expenseId }));
    await db.update(bills).set({ paperlessId: 8 }).where(eq(bills.id, b.billId));
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "keep" }, [b.billId]: { choice: "drop" } });
    const job = { name: "paperless.setTags", data: { billId: b.billId, paperlessId: 8, removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags: ["personal"] } };
    expect(await books.preview(mickey, close)).toMatchObject({ ok: true, jobs: [job] });
    const jobs = enqueued.length;
    ok(await books.execute(mickey, close));
    expect(enqueued.slice(jobs)).toEqual([job]);
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready", "cancelled"]);
  });

  it("Move it to another payment: B-431 moves to E-209 under both locks and E-213 is closed; preview lists it first and moves nothing", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    const e209 = (await entry(mickey, 6000)).expenseId;
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "move", toExpenseId: e209 } }, "duplicate");
    const listed = {
      ok: true,
      events: [
        { type: "BillMoved", billId: a.billId, fromExpenseId: a.expenseId, toExpenseId: e209 },
        { type: "ExpenseClosed", expenseId: a.expenseId, reason: "duplicate" },
      ],
    };
    expect(await books.preview(mickey, close)).toEqual({ ...listed, jobs: [retag(a.expenseId, [])] });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready"]); // previewed, not moved
    expect(await books.execute(mickey, close)).toEqual(listed);
    expect(await books.expense(mickey, e209)).toMatchObject({ ok: true, expense: { bills: [{ id: a.billId, status: "ready" }, { status: "ready" }] } }); // in the order made
    expect(await books.expense(mickey, a.expenseId)).toMatchObject({ ok: true, expense: { status: "closed", bills: [] } });
    // Another Claimant's Expense is not a target: not_found, as MoveBill.
    const other = (await entry(claimant(), 6000)).expenseId;
    const b = await e213(mickey);
    expect(await books.execute(mickey, closeOf(b.expenseId, { [b.billId]: { choice: "move", toExpenseId: other } }))).toEqual({ ok: false, reason: "not_found" });
  });

  it("Don't claim it, on a draft Claim: preview lists leaving the draft, cancelling, closing, the draft's removal and the retag; execute does exactly that", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "drop" } });
    const listed = {
      ok: true,
      events: [
        { type: "BillRemovedFromClaim", billId: a.billId, expenseId: a.expenseId },
        { type: "BillCancelled", billId: a.billId, expenseId: a.expenseId, reason: "cancelled" },
        { type: "ExpenseClosed", expenseId: a.expenseId, reason: "personal" },
        { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) },
      ],
    };
    expect(await books.preview(mickey, close)).toEqual({ ...listed, jobs: [retag(a.expenseId, ["personal"])] });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["claimed"]);
    expect(await books.execute(mickey, close)).toEqual(listed);
    expect(await statusOf(mickey, a.expenseId)).toEqual(["cancelled"]);
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
  });

  it("On a submitted Claim: the choices read and the close are both refused as locked until recall and Owed to university (task 4.2f)", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    await db.update(claims).set({ status: "submitted" }).where(eq(claims.id, claimId)); // no command submits yet (task 4.10)
    expect(await books.closeChoices(mickey, a.expenseId, "personal")).toEqual({ ok: false, reason: "locked" });
    expect(await books.execute(mickey, closeOf(a.expenseId, { [a.billId]: { choice: "keep" } }))).toEqual({ ok: false, reason: "locked" });
  });

  it("the database holds a write-off to one thing: a close reason alone, or with a Refund, is refused", async () => {
    const mickey = claimant();
    const a = await e213(mickey);
    await expect(db.insert(writeOffs).values({ expenseId: a.expenseId, closeReason: "lost", amountPaise: 100 })).rejects.toThrow();
    await expect(db.insert(writeOffs).values({ expenseId: a.expenseId, closeReason: "personal", billId: a.billId, amountPaise: 100 })).rejects.toThrow();
  });
});
