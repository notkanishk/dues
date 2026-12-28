import { randomInt, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims, duplicatePairs, ledgerLines } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor } from "./core";

// The duplicate guard's warnings through Books' Interface against a real Postgres (duplicate-guard "Warn rules",
// "Resolving a warning", "Cross-Claimant disclosure"; reminders "Possible duplicate"; tasks 5.3, 5.4). Fresh Claimants and
// an amount of their own in every test, as the guard reads every Claimant's Bills; invented shops and numbers.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
/** A Claimant with a profile row, so a hit on their books can say by whom. */
const named = async (name: string) => {
  const actor = claimant();
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}@example.org` });
  return actor;
};
/** An amount no other test uses: the ±7-day rule needs the same amount. */
const unique = () => randomInt(10 ** 9, 2 ** 47);
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop payment: its Bill waits for its document, with no number. Returns its Bill. */
const shop = async (actor: Actor, paise: number, paidOn: string, payee = "Gizmo Parts Bazaar") => {
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn, payee, whatFor: "Solder" })).events[1];
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  return added.billId;
};
/** A shop payment whose Bill is an Invoice with this number. No command attaches a document yet (Phase 2). */
const invoice = async (actor: Actor, paise: number, billNo: string, paidOn = "2026-11-19") => {
  const billId = await shop(actor, paise, paidOn);
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, billId));
  return billId;
};
/** This Bill made ready (an Informal bill with its document, no number) and put on a named Claim, submitted on 25 Nov. */
const submitted = async (actor: Actor, billId: string, submit = true) => {
  await db.update(bills).set({ kind: "informal", paperlessId: 7 }).where(eq(bills.id, billId));
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds: [billId] })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
  await db.update(claims).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
  if (submit) ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
  return created.claimId;
};
/** ...and reimbursed: its Claim line goes into the Ledger as reimbursement writes it (no bill date: none was read). */
const reimbursed = async (actor: Actor, billId: string) => {
  ok(await books.execute(actor, { type: "MarkReimbursed", claimId: await submitted(actor, billId), reimbursedOn: "2026-11-30" }));
  const [line] = await db.select().from(ledgerLines).where(eq(ledgerLines.billId, billId));
  return line!;
};
const expenseOf = async (billId: string) => (await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, billId)))[0]!.id;
const duplicatesOf = async (actor: Actor) => {
  const read = await books.items(actor, NOW);
  if (!read.ok) throw new Error(`expected items, got ${JSON.stringify(read)}`);
  return read.items.filter((i) => i.rule === "possible_duplicate");
};
const different = (billId: string, otherId: string) => ({ type: "ResolveDuplicate" as const, billId, otherId, as: "different" as const });

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Possible duplicate in items(actor, now)", () => {
  it("Inside the window: two payments of one amount 6 days apart from a similar vendor raise one item, on the newer Bill", async () => {
    const mickey = claimant();
    const paise = unique();
    const first = await shop(mickey, paise, "2026-11-19");
    const second = await shop(mickey, paise, "2026-11-25", "Gizmo Parts Bazaar Pvt Ltd");
    expect(await duplicatesOf(mickey)).toEqual([
      {
        rule: "possible_duplicate",
        title: "Possible duplicate",
        billId: second,
        // the bill's own payment, so Home can open its page
        expenseId: await expenseOf(second),
        otherId: first,
        otherClaimantId: mickey.claimantId,
        claimantId: mickey.claimantId,
        reference: expect.stringMatching(/^B-\d+$/),
        otherReference: expect.stringMatching(/^B-\d+$/),
      },
    ]);
  });

  it("Outside the window: 8 days apart raise nothing", async () => {
    const mickey = claimant();
    const paise = unique();
    await shop(mickey, paise, "2026-11-17");
    await shop(mickey, paise, "2026-11-25");
    expect(await duplicatesOf(mickey)).toEqual([]);
  });

  it("Leading zeros: an Invoice numbered SI-0042 meeting one numbered SI-42 raises an item", async () => {
    const mickey = claimant();
    const tail = String(randomInt(10 ** 9, 10 ** 10));
    const first = await invoice(mickey, unique(), `SI-00${tail}`);
    const second = await invoice(mickey, unique(), `SI-${tail}`, "2026-10-01");
    expect(await duplicatesOf(mickey)).toMatchObject([{ billId: second, otherId: first }]);
  });

  it("Ledger covered: a reimbursed shop payment of 1 Nov (no bill date) and the same payment logged 3 Nov with no number raise an item", async () => {
    const mickey = claimant();
    const paise = unique();
    const line = await reimbursed(mickey, await shop(mickey, paise, "2026-11-01"));
    expect(line.billDate).toBeNull(); // reimbursement stores no date it did not read
    const again = await shop(mickey, paise, "2026-11-03");
    expect(await duplicatesOf(mickey)).toMatchObject([{ billId: again, otherId: line.id, otherReference: line.claimName }]);
  });

  it("a Bill never warns against the Ledger line of another Bill of its own Expense (an Order's deliveries)", async () => {
    const mickey = claimant();
    const paise = unique();
    const logged = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(2 * paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
    if (logged[1]?.type !== "BillAdded") throw new Error("expected an Order");
    const split = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: logged[1].billId, amount: rupees(paise), fulfilledOn: "2026-11-20" })).events.find((e) => e.type === "BillAdded");
    if (split?.type !== "BillAdded") throw new Error("expected a delivery");
    await reimbursed(mickey, split.billId);
    expect(await duplicatesOf(mickey)).toEqual([]);
  });

  it("Cross-Claimant hit, Ledger covered: a payment meeting another Claimant's Ledger line says only that it is already claimed and by whom", async () => {
    const [mickey, dexter] = [claimant(), await named("Dexter")];
    const paise = unique();
    const line = await reimbursed(dexter, await shop(dexter, paise, "2026-11-22"));
    const billId = await shop(mickey, paise, "2026-11-25");
    const items = await duplicatesOf(mickey);
    expect(items).toEqual([
      { rule: "possible_duplicate", title: "Possible duplicate", billId, expenseId: await expenseOf(billId), otherId: line.id, claimantId: mickey.claimantId, reference: expect.stringMatching(/^B-\d+$/), claimedBy: "Dexter" },
    ]);
    // the person's own payment only: nothing of Dexter's
    expect(Object.keys(items[0]!).sort()).toEqual(["billId", "claimantId", "claimedBy", "expenseId", "otherId", "reference", "rule", "title"]);
    expect(JSON.stringify(items)).not.toMatch(/Solder|November|Gizmo/);
  });

  it("an imported Ledger line (no vendor) is not a similar vendor: a payment of its amount and date raises nothing", async () => {
    const [mickey, dexter] = [claimant(), await named("Dexter")];
    const paise = unique();
    await db.insert(ledgerLines).values({ claimantId: dexter.claimantId, claimName: "2026/November1", billDate: "2026-11-22", description: "Lab oscilloscope probe", amountPaise: paise, source: "import" });
    await shop(mickey, paise, "2026-11-25");
    expect(await duplicatesOf(mickey)).toEqual([]);
  });

  it("a Bill left on its submitted Claim by a close (Don't claim it) is still checked until reimbursed", async () => {
    const mickey = claimant();
    const paise = unique();
    const left = await shop(mickey, paise, "2026-11-19");
    await submitted(mickey, left);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: await expenseOf(left), reason: "written_off", refunds: {}, bills: { [left]: { choice: "leave" } } }));
    const again = await shop(mickey, paise, "2026-11-21");
    expect(await duplicatesOf(mickey)).toMatchObject([{ billId: again, otherId: left }]);
  });

  it("Cross-Claimant Bills: each Claimant is asked about their own Bill, and told only by whom the other is held, or claimed once on a submitted Claim", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = unique();
    const mine = await shop(mickey, paise, "2026-11-20");
    const theirs = await shop(dexter, paise, "2026-11-24");
    const [held] = await duplicatesOf(mickey);
    expect(held).toMatchObject({ billId: mine, otherId: theirs, heldBy: "Dexter" });
    expect(held).not.toHaveProperty("claimedBy");
    expect(await duplicatesOf(dexter)).toMatchObject([{ billId: theirs, otherId: mine, heldBy: "Mickey" }]);
    // On a Draft Claim it is still only held; once that Claim is submitted it is claimed (owner, 12 Dec 2026: W2 revised).
    const claimId = await submitted(dexter, theirs, false);
    const [draft] = await duplicatesOf(mickey);
    expect(draft).toMatchObject({ billId: mine, otherId: theirs, heldBy: "Dexter" });
    expect(draft).not.toHaveProperty("claimedBy");
    ok(await books.execute(dexter, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    const [claimed] = await duplicatesOf(mickey);
    expect(claimed).toMatchObject({ billId: mine, otherId: theirs, claimedBy: "Dexter" });
    expect(claimed).not.toHaveProperty("heldBy");
  });
});

describe("Resolving a warning", () => {
  it("Different remembered: ResolveDuplicate as different clears the item for good, stored once and audited", async () => {
    const mickey = claimant();
    const paise = unique();
    const first = await shop(mickey, paise, "2026-11-19");
    const second = await shop(mickey, paise, "2026-11-21");
    expect(ok(await books.execute(mickey, different(second, first))).events).toEqual([
      { type: "DuplicateResolved", as: "different", billId: second, otherId: first, claimantId: mickey.claimantId, by: mickey.claimantId }, // own pair: nobody else told
    ]);
    expect(await duplicatesOf(mickey)).toEqual([]);
    const [a, b] = [first, second].sort();
    expect(await db.select({ a: duplicatePairs.a, b: duplicatePairs.b }).from(duplicatePairs).where(eq(duplicatePairs.a, a!))).toEqual([{ a, b }]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.command, "ResolveDuplicate"), eq(auditLog.entityId, second)))).toMatchObject([
      { actorId: mickey.claimantId, ownerId: mickey.claimantId, event: "DuplicateResolved", entity: "bill", fromState: "possible_duplicate", toState: "different" },
    ]);
  });

  it("a pair remembered as different is locked in the database: never updated, deleted or truncated (owner, 12 Dec 2026: W4)", async () => {
    const [a, b] = [randomUUID(), randomUUID()].sort() as [string, string];
    await db.insert(duplicatePairs).values({ a, b });
    await expect(db.update(duplicatePairs).set({ createdAt: NOW }).where(eq(duplicatePairs.a, a))).rejects.toMatchObject({ cause: { code: "23001" } }); // restrict_violation
    await expect(db.delete(duplicatePairs).where(eq(duplicatePairs.a, a))).rejects.toMatchObject({ cause: { code: "23001" } });
    await expect(pool.query("truncate duplicate_pairs")).rejects.toMatchObject({ code: "23001" });
    expect(await db.select().from(duplicatePairs).where(eq(duplicatePairs.a, a))).toHaveLength(1);
  });

  it("Other pairs unaffected: a third payment matching one of the pair raises a new item for the new pair", async () => {
    const mickey = claimant();
    const paise = unique();
    const first = await shop(mickey, paise, "2026-11-19");
    const second = await shop(mickey, paise, "2026-11-21");
    ok(await books.execute(mickey, different(second, first)));
    const third = await shop(mickey, paise, "2026-11-23");
    expect(await duplicatesOf(mickey)).toMatchObject([
      { billId: third, otherId: first },
      { billId: third, otherId: second },
    ]);
  });

  it("Same thing: closing one payment as a duplicate clears the item (CloseExpense, no merge of its own)", async () => {
    const mickey = claimant();
    const paise = unique();
    await shop(mickey, paise, "2026-11-19");
    const logged = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-20", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events[0];
    if (logged?.type !== "ExpenseLogged") throw new Error("expected an Expense");
    expect(await duplicatesOf(mickey)).toHaveLength(1);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: logged.expenseId, reason: "duplicate", refunds: {} }));
    expect(await duplicatesOf(mickey)).toEqual([]);
  });

  it("Same thing on a Bill on a submitted Claim: closing its payment as a duplicate, leaving the Bill on its Claim, clears the item", async () => {
    const mickey = claimant();
    const paise = unique();
    const first = await shop(mickey, paise, "2026-11-19");
    await submitted(mickey, first);
    await shop(mickey, paise, "2026-11-20");
    expect(await duplicatesOf(mickey)).toHaveLength(1);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: await expenseOf(first), reason: "duplicate", refunds: {}, bills: { [first]: { choice: "leave" } } }));
    expect(await duplicatesOf(mickey)).toEqual([]);
  });

  it("a cross-Claimant pair resolved by one Claimant warns neither again, audited for each Claimant with the resolver as actor", async () => {
    const [mickey, dexter] = [claimant(), claimant()];
    const paise = unique();
    const mine = await shop(mickey, paise, "2026-11-20");
    const theirs = await shop(dexter, paise, "2026-11-24");
    ok(await books.execute(mickey, different(mine, theirs)));
    expect([...(await duplicatesOf(mickey)), ...(await duplicatesOf(dexter))]).toEqual([]);
    const rows = await db.select().from(auditLog).where(eq(auditLog.command, "ResolveDuplicate")).then((r) => r.filter((e) => [mine, theirs].includes(e.entityId)).sort((x, y) => Number(x.ownerId !== mickey.claimantId) - Number(y.ownerId !== mickey.claimantId)));
    expect(rows.map(({ actorId, ownerId, entity, entityId, event }) => ({ actorId, ownerId, entity, entityId, event }))).toEqual([
      { actorId: mickey.claimantId, ownerId: mickey.claimantId, entity: "bill", entityId: mine, event: "DuplicateResolved" },
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, entity: "bill", entityId: theirs, event: "DuplicateResolved" },
    ]);
    expect(rows[0]!.idempotencyKey).toBeNull();
  });

  it("a pair of a Bill and another Claimant's Ledger line: the Claimant is refused (claimed, P5a); an admin's different is audited for each, the Ledger line's under its Claimant", async () => {
    const [mickey, dexter, admin] = [claimant(), claimant(), { ...claimant(), roles: ["claimant", "admin"] } as Actor];
    const paise = unique();
    const line = await reimbursed(dexter, await shop(dexter, paise, "2026-11-01"));
    const mine = await shop(mickey, paise, "2026-11-03");
    expect(await duplicatesOf(mickey)).toMatchObject([{ billId: mine, otherId: line.id }]);
    expect(await books.execute(mickey, different(mine, line.id))).toEqual({ ok: false, reason: "invalid_transition", detail: "claimed" });
    ok(await books.execute(admin, different(mine, line.id)));
    expect(await duplicatesOf(mickey)).toEqual([]);
    const rows = await db.select().from(auditLog).where(eq(auditLog.command, "ResolveDuplicate")).then((r) => r.filter((e) => [mine, line.id].includes(e.entityId)).sort((x, y) => Number(x.ownerId !== mickey.claimantId) - Number(y.ownerId !== mickey.claimantId)));
    expect(rows.map(({ actorId, ownerId, entity, entityId }) => ({ actorId, ownerId, entity, entityId }))).toEqual([
      { actorId: admin.claimantId, ownerId: mickey.claimantId, entity: "bill", entityId: mine },
      { actorId: admin.claimantId, ownerId: dexter.claimantId, entity: "ledger_line", entityId: line.id },
    ]);
  });

  it("refuses before any write: another Claimant's Bill is not_found, a pair that does not warn (or no longer does) invalid_transition, \"same\" validation", async () => {
    const [mickey, dexter] = [claimant(), claimant()];
    const paise = unique();
    const first = await shop(mickey, paise, "2026-11-19");
    const second = await shop(mickey, paise, "2026-11-21");
    const unrelated = await shop(mickey, unique(), "2026-11-21");
    expect(await books.execute(dexter, different(second, first))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, different(unrelated, first))).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await books.execute(mickey, { ...different(second, first), as: "same" } as never)).toEqual({ ok: false, reason: "validation", field: "as" });
    expect(await books.execute(mickey, different("not-a-uuid", first))).toEqual({ ok: false, reason: "not_found" });
    expect(await db.select().from(auditLog).where(eq(auditLog.command, "ResolveDuplicate")).then((rows) => rows.filter((r) => [first, second, unrelated].includes(r.entityId)))).toEqual([]);
    ok(await books.execute(mickey, different(first, second)));
    expect(await books.execute(mickey, different(second, first))).toEqual({ ok: false, reason: "invalid_transition" });
  });
});
