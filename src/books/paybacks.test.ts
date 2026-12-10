import { randomInt, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims as claimsTable } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor } from "./core";

// Payback linking through Books' Interface against a real Postgres (paybacks "Offer to link the colleague's Expense",
// "Undo of the link", "Unlinked shared Bill blocks both Claimants", "Payback is not a duplicate"; reminders "Link as
// payback"; tasks 5.5, 5.6). Mickey paid Dexter back for a Sample Tools order Dexter paid for; both hold its invoice.
// Fresh Claimants, an amount and a Bill number of their own in every test, as the guard reads every Claimant's Bills.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const named = async (name: string, roles = ["claimant"]): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop payment whose one Bill is the invoice numbered billNo, with its document. Returns the Bill. */
const holding = async (actor: Actor, paise: number, billNo: string, payback: boolean) => {
  const payee = payback ? "Dexter" : "Sample Tools";
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee, payback, whatFor: "Stepper motors" })).events[1];
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, added.billId));
  return { billId: added.billId, expenseId: added.expenseId };
};
/**
 * Mickey's Payback to Dexter and Dexter's own payment to Sample Tools, each holding the same invoice (a block match):
 * an unlinked shared Bill.
 */
const sharedBill = async () => {
  const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
  const paise = randomInt(10 ** 9, 2 ** 47);
  const billNo = `ST-${randomInt(10 ** 9)}`;
  const payback = await holding(mickey, paise, billNo, true);
  const theirs = await holding(dexter, paise, billNo, false);
  return { mickey, dexter, paise, payback, theirs };
};
const itemsOf = async (actor: Actor, rule: string) => {
  const read = await books.items(actor, NOW);
  if (!read.ok) throw new Error(`expected items, got ${JSON.stringify(read)}`);
  return read.items.filter((i) => i.rule === rule);
};
const link = (billId: string, otherId: string) => ({ type: "LinkPayback" as const, billId, otherId });
const expenseRead = async (actor: Actor, id: string) => {
  const read = await books.expense(actor, id);
  if (!read.ok) throw new Error(`expected the Expense, got ${JSON.stringify(read)}`);
  return read.expense;
};
const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Unlinked shared Bill blocks both Claimants", () => {
  it("Both blocked: neither can add it to a Claim, and both see \"Link as payback?\"", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    expect(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: payback.billId, otherId: theirs.billId, heldBy: "Dexter" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, otherId: payback.billId, heldBy: "Mickey" })]);
  });

  it("Other Claimant's details hidden: the item says only that another Claimant holds the Bill, and who", async () => {
    const { mickey, payback, theirs } = await sharedBill();
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([
      { rule: "link_as_payback", title: "Link as payback?", billId: payback.billId, otherId: theirs.billId, claimantId: mickey.claimantId, reference: expect.stringMatching(/^B-\d+$/), heldBy: "Dexter" },
    ]);
  });

  it("Link not offered: a Payback whose Bill no other Claimant holds raises no item, and naming another Claimant's Bill it does not share is not_found", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const payback = await holding(mickey, paise, `ST-${randomInt(10 ** 9)}`, true);
    const unrelated = await holding(dexter, paise, `ST-${randomInt(10 ** 9)}`, false); // same amount, another number: no match
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([]);
    const before = await auditCount();
    expect(await books.execute(mickey, link(payback.billId, unrelated.billId))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, link(payback.billId, randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(await auditCount()).toBe(before);
  });
});

describe("Offer to link the colleague's Expense", () => {
  it("Link confirmed: the colleague's Expense is closed as \"paid back by\" Mickey and its Bills belong to the Payback Expense", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    const closed = await expenseRead(dexter, theirs.expenseId);
    expect(closed).toMatchObject({ status: "closed", closedReason: "paid_back", paidBackBy: "Mickey", bills: [] });
    expect((await expenseRead(mickey, payback.expenseId)).bills.map((b) => b.id)).toEqual([payback.billId, theirs.billId]);
  });

  it("Linking releases the Bill: only the Payback Expense holds it, its Claimant can claim it, and neither is asked again", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId] }));
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([]);
  });

  it("Linked pair: no duplicate block or warning is raised between the Payback and the colleague's linked Expense", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    expect(await itemsOf(mickey, "possible_duplicate")).toEqual([]);
    expect(await itemsOf(dexter, "possible_duplicate")).toEqual([]);
    expect((await books.execute(mickey, { type: "CreateClaim", billIds: [theirs.billId] })).ok).toBe(true);
  });

  it("Never silent: nothing moves until the paying Claimant confirms; the preview lists the change and writes nothing", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    const before = await auditCount();
    const preview = await books.preview(mickey, link(payback.billId, theirs.billId));
    expect(preview.ok && preview.events.map((e) => e.type)).toEqual(["BillMoved", "PaybackLinked"]);
    expect(await auditCount()).toBe(before);
    expect((await expenseRead(dexter, theirs.expenseId)).bills.map((b) => b.id)).toEqual([theirs.billId]);
  });

  it("Every change to the colleague's books is audited as theirs, with the paying Claimant as actor, in the link's transaction", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    const rows = await db.select().from(auditLog).where(inArray(auditLog.entityId, [theirs.billId, theirs.expenseId])).orderBy(auditLog.id);
    const entries = rows.filter((r) => r.command === "LinkPayback").map(({ actorId, ownerId, event, entity, entityId, fromState, toState }) => ({ actorId, ownerId, event, entity, entityId, fromState, toState }));
    expect(entries).toEqual([
      { actorId: mickey.claimantId, ownerId: mickey.claimantId, event: "BillMoved", entity: "bill", entityId: theirs.billId, fromState: "ready", toState: "ready" },
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, event: "BillMoved", entity: "bill", entityId: theirs.billId, fromState: "ready", toState: "ready" },
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, event: "PaybackLinked", entity: "expense", entityId: theirs.expenseId, fromState: "open", toState: "closed" },
    ]);
    expect(new Set(rows.filter((r) => r.command === "LinkPayback").map((r) => r.at.getTime())).size).toBe(1);
  });

  describe("Refused before any write", () => {
    it("by the colleague: only the paying Claimant, whose Expense is the Payback, links", async () => {
      const { dexter, payback, theirs } = await sharedBill();
      const before = await auditCount();
      expect(await books.execute(dexter, link(theirs.billId, payback.billId))).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await auditCount()).toBe(before);
    });

    it("by a third Claimant, who reaches neither Bill", async () => {
      const { payback, theirs } = await sharedBill();
      const courage = await named("Courage");
      expect(await books.execute(courage, link(payback.billId, theirs.billId))).toEqual({ ok: false, reason: "not_found" });
    });

    it("while the colleague's Bill is on one of their Claims", async () => {
      const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
      const paise = randomInt(10 ** 9, 2 ** 47);
      const billNo = `ST-${randomInt(10 ** 9)}`;
      // Dexter put it on his draft before Mickey's copy arrived, as the guard allows then.
      const theirs = await holding(dexter, paise, billNo, false);
      ok(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] }));
      const payback = await holding(mickey, paise, billNo, true);
      const before = await auditCount();
      expect(await books.execute(mickey, link(payback.billId, theirs.billId))).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await auditCount()).toBe(before);
    });
  });
});

describe("Undo of the link", () => {
  const undo = (billId: string) => ({ type: "UndoPaybackLink" as const, billId });
  /** The shared Bill linked, then the colleague's copy put on Mickey's Claim and that Claim submitted. */
  const submittedAfterLink = async () => {
    const world = await sharedBill();
    ok(await books.execute(world.mickey, link(world.payback.billId, world.theirs.billId)));
    const created = ok(await books.execute(world.mickey, { type: "CreateClaim", billIds: [world.theirs.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
    ok(await books.execute(world.mickey, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    return { ...world, claimId: created.claimId };
  };

  it("Undo before submission: the colleague's Expense reopens and its Bills move back; both are asked again", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    ok(await books.execute(mickey, undo(theirs.billId)));
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", closedReason: null, paidBackBy: null, bills: [expect.objectContaining({ id: theirs.billId })] });
    expect((await expenseRead(mickey, payback.expenseId)).bills.map((b) => b.id)).toEqual([payback.billId]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, otherId: payback.billId })]);
  });

  it("Undo blocked: one of the moved Bills is on a submitted Claim, so the undo is refused", async () => {
    const { mickey, theirs } = await submittedAfterLink();
    const before = await auditCount();
    expect(await books.execute(mickey, undo(theirs.billId))).toEqual({ ok: false, reason: "locked" });
    expect(await auditCount()).toBe(before);
  });

  it("Unlocked by recall: once that Claim is recalled to draft, the undo is allowed again and the Bill comes off the draft", async () => {
    const { mickey, dexter, theirs, claimId } = await submittedAfterLink();
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    const undone = ok(await books.execute(mickey, undo(theirs.billId)));
    expect(undone.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillMoved", "PaybackLinkUndone", "DraftClaimRemoved"]);
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", bills: [expect.objectContaining({ id: theirs.billId, status: "ready" })] });
  });

  it("only the paying Claimant undoes: the colleague and a third Claimant are not_found, and a Bill no link moved is invalid_transition", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    expect(await books.execute(dexter, undo(theirs.billId))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(await named("Courage"), undo(theirs.billId))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, undo(payback.billId))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("the undo is audited for both Claimants, the colleague's reopened Expense as theirs", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, link(payback.billId, theirs.billId)));
    ok(await books.execute(mickey, undo(theirs.billId)));
    const rows = await db.select().from(auditLog).where(inArray(auditLog.entityId, [theirs.billId, theirs.expenseId])).orderBy(auditLog.id);
    const entries = rows.filter((r) => r.command === "UndoPaybackLink").map(({ actorId, ownerId, event, fromState, toState }) => ({ actorId, ownerId, event, fromState, toState }));
    expect(entries).toEqual([
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, event: "BillMoved", fromState: "ready", toState: "ready" },
      { actorId: mickey.claimantId, ownerId: mickey.claimantId, event: "BillMoved", fromState: "ready", toState: "ready" },
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, event: "PaybackLinkUndone", fromState: "closed", toState: "open" },
    ]);
  });
});
