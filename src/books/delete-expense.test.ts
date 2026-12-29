import { randomInt, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claims, expenses, idempotencyKeys } from "@/src/db/schema";
import { createBooks, ownJobs, type Result } from "./books";
import { type Actor, type Job, MAKERSPACE, type Slice } from "./core";
import { named } from "@/test/people";

// Delete (owner, 14 Dec 2026: H6) through Books' Interface on a real Postgres: DeleteExpense and UndoDeleteExpense
// (expense-tracking "Deleting an Expense"). Fresh Claimants and amounts in every test; invented shops.

const NOW = new Date("2026-12-14T06:30:00.000Z");
const jobs: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
const unique = () => randomInt(10 ** 9, 2 ** 40);
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop Expense of one Bill, given a document as an Invoice with this number: ready to file. */
const shop = async (actor: Actor, paise = unique(), billNo = `GP-${randomInt(10 ** 9)}`) => {
  const [logged, added] = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-12-10", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
  const paperlessId = randomInt(10 ** 6, 10 ** 9);
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId, fulfilledOn: "2026-12-10" }).where(eq(bills.id, added.billId));
  return { expenseId: logged.expenseId, billId: added.billId, paperlessId, paise };
};
const draftOf = async (actor: Actor, billIds: string[]) => {
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
  return created.claimId;
};
const submitted = async (actor: Actor, billIds: string[]) => {
  const claimId = await draftOf(actor, billIds);
  await db.update(claims).set({ name: `2026/December-${randomInt(10 ** 6)}`, nameMonth: "2026-12" }).where(eq(claims.id, claimId));
  ok(await books.execute(actor, { type: "SubmitClaim", claimId, submittedOn: "2026-12-12" }));
  return claimId;
};
const del = (expenseId: string) => ({ type: "DeleteExpense" as const, expenseId });
const undo = (expenseId: string) => ({ type: "UndoDeleteExpense" as const, expenseId });
const DELETE_TAGS = { addTags: ["inbox"], removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], clearFields: true as const };

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("DeleteExpense", () => {
  it("deletes a mistaken Expense: preview lists what execute does, its documents go back to the inbox, and it is audited, never erased", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    const preview = await books.preview(mickey, del(e.expenseId));
    const job: Job = { name: "paperless.setTags", data: { expenseId: e.expenseId, ...DELETE_TAGS } };
    const deleted = { type: "ExpenseDeleted", expenseId: e.expenseId, fromDocument: [{ paperlessId: e.paperlessId, billId: e.billId, ways: ["move"] }] };
    expect(preview).toEqual({ ok: true, events: [deleted], jobs: [job] });
    jobs.length = 0;
    // The result names every change, its paperless ones too (platform-foundations "Automatic changes are shown").
    expect(await books.execute(mickey, del(e.expenseId))).toEqual(preview);
    expect(jobs).toEqual([job]);
    // Soft: the rows stay, the Bill untouched; the audit log says who deleted it and from what state.
    const [row] = await db.select().from(expenses).where(eq(expenses.id, e.expenseId));
    expect(row!.deletedAt).toEqual(NOW);
    expect((await db.select().from(bills).where(eq(bills.id, e.billId)))[0]).toMatchObject({ cancelledAt: null, paperlessId: e.paperlessId });
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, e.expenseId), eq(auditLog.event, "ExpenseDeleted")));
    expect(audit).toMatchObject([{ actorId: mickey.claimantId, ownerId: mickey.claimantId, command: "DeleteExpense", entity: "expense", fromState: "open", toState: "deleted" }]);
  });

  it("is gone from the Expense read, Home's Ready to file, attention items and the Advance, and nothing else reaches it", async () => {
    const mickey = await named("Mickey");
    ok(await books.execute(mickey, { type: "SetAdvance", fundId: MAKERSPACE, total: rupees(10_000_000) }));
    const e = await shop(mickey, 300_000);
    await db.update(expenses).set({ whatFor: null }).where(eq(expenses.id, e.expenseId)); // a Needs description item
    const left = async () => {
      const read = await books.advances(mickey);
      if (!read.ok) throw new Error("expected advances");
      return read.advances.find((a) => a.fundId === MAKERSPACE)?.left?.paise;
    };
    expect(await left()).toBe(9_700_000);
    const items = async () => {
      const read = await books.items(mickey, NOW);
      if (!read.ok) throw new Error("expected items");
      return read.items;
    };
    expect((await items()).length).toBeGreaterThan(0);
    ok(await books.execute(mickey, del(e.expenseId)));
    expect(await books.expense(mickey, e.expenseId)).toEqual({ ok: false, reason: "not_found" });
    const home = await books.home(mickey);
    if (!home.ok) throw new Error("expected Home");
    expect([...home.readyToFile, ...home.waitingForInvoice]).toEqual([]);
    expect(await items()).toEqual([]);
    expect(await left()).toBe(10_000_000);
    expect(await books.execute(mickey, { type: "CorrectExpense", expenseId: e.expenseId, payee: "Mystery Machine Motors" })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [e.billId] })).toMatchObject({ ok: false });
    expect(await books.execute(mickey, del(e.expenseId))).toEqual({ ok: false, reason: "not_found" });
  });

  it("takes its Bills off a Draft Claim, and the draft goes when it empties", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    const claimId = await draftOf(mickey, [e.billId]);
    expect(ok(await books.execute(mickey, del(e.expenseId))).events).toEqual([
      { type: "BillRemovedFromClaim", billId: e.billId, expenseId: e.expenseId },
      { type: "ExpenseDeleted", expenseId: e.expenseId, fromDocument: [{ paperlessId: e.paperlessId, billId: e.billId, ways: ["move"] }] },
      { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: MAKERSPACE },
    ]);
    expect(await db.select().from(claims).where(eq(claims.id, claimId))).toEqual([]);
  });

  it("an admin by session deletes for the Claimant; another Claimant reaches nothing", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    expect(await books.execute(await named(), del(e.expenseId))).toEqual({ ok: false, reason: "not_found" });
    const admin = await named("Scrooge", ["claimant", "admin"]);
    ok(await books.execute(admin, del(e.expenseId)));
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, e.expenseId), eq(auditLog.event, "ExpenseDeleted")));
    expect(audit).toMatchObject({ actorId: admin.claimantId, ownerId: mickey.claimantId });
  });

  it("no longer holds its Bill against another Claimant's, nor warns of it as a Possible duplicate", async () => {
    const minnie = await named("Minnie");
    const mickey = await named("Mickey");
    const paise = unique();
    const billNo = `GP-${randomInt(10 ** 9)}`;
    const hers = await shop(minnie, paise, billNo);
    const his = await shop(mickey, paise, billNo);
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [his.billId] })).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    ok(await books.execute(minnie, del(hers.expenseId)));
    const read = await books.items(mickey, NOW);
    if (!read.ok) throw new Error("expected items");
    expect(read.items.filter((i) => i.rule === "possible_duplicate" || i.rule === "link_as_payback")).toEqual([]);
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [his.billId] }));
  });

  // Each document it holds stays taken after the delete, so the preview names it with what moves it elsewhere first, and
  // only what works: Move for a Bill's document, Undo attach for an auto-attach; else it stays until the delete is undone.
  describe("names each document it holds, and what moves it elsewhere first", () => {
    const deleted = async (actor: Actor, expenseId: string) => ok(await books.preview(actor, del(expenseId))).events.find((e) => e.type === "ExpenseDeleted");

    it("an Expense Intake logged from a bill: Move to another payment", async () => {
      const mickey = await named("Mickey");
      const paperlessId = randomInt(10 ** 6, 10 ** 9);
      const read = { type: "bill" as const, total: rupees(unique()), billDate: "2026-12-10", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: null, expenseId: null };
      const [logged, added] = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId, read, billKind: "invoice", billNo: `GP-${randomInt(10 ** 9)}` })).events;
      if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an invoice-only Expense");
      expect(await deleted(mickey, logged.expenseId)).toEqual({ type: "ExpenseDeleted", expenseId: logged.expenseId, fromDocument: [{ paperlessId, billId: added.billId, ways: ["move"] }] });
    });

    it("an Expense Intake logged from a payment confirmation: its proof stays with Dues until the delete is undone", async () => {
      const mickey = await named("Mickey");
      const paperlessId = randomInt(10 ** 6, 10 ** 9);
      const read = { type: "payment" as const, amount: rupees(unique()), paidOn: "2026-12-10", payee: "Gizmo Parts Bazaar", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() };
      const [logged] = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId, read })).events;
      if (logged?.type !== "ExpenseLogged") throw new Error("expected an Expense");
      expect(await deleted(mickey, logged.expenseId)).toEqual({ type: "ExpenseDeleted", expenseId: logged.expenseId, fromDocument: [{ paperlessId, ways: [] }] });
    });

    it("a hand-logged Expense whose document Intake auto-attached: Move, or Undo attach; one with no document names none", async () => {
      const mickey = await named("Mickey");
      const paise = unique();
      const [logged] = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-12-10", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
      if (logged?.type !== "ExpenseLogged") throw new Error("expected an Expense");
      expect(await deleted(mickey, logged.expenseId)).toEqual({ type: "ExpenseDeleted", expenseId: logged.expenseId });
      const paperlessId = randomInt(10 ** 6, 10 ** 9);
      const read = { type: "bill" as const, total: rupees(paise), billDate: "2026-12-11", vendor: "Gizmo Parts Bazaar", platform: null, orderRef: null, expenseId: null };
      const attach = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId, read, billKind: "invoice", billNo: `GP-${randomInt(10 ** 9)}` })).events.find((e) => e.type === "AutoAttached");
      if (attach?.type !== "AutoAttached" || attach.expenseId !== logged.expenseId) throw new Error("expected an auto-attach");
      expect(await deleted(mickey, logged.expenseId)).toEqual({ type: "ExpenseDeleted", expenseId: logged.expenseId, fromDocument: [{ paperlessId, billId: attach.billId, ways: ["move", "undo_attach"] }] });
    });
  });

  it("a Same payment? question naming it is no longer asked", async () => {
    const mickey = await named("Mickey");
    const gone = await shop(mickey);
    const asking = await shop(mickey);
    await db.update(expenses).set({ samePaymentAs: gone.expenseId }).where(eq(expenses.id, asking.expenseId));
    ok(await books.execute(mickey, del(gone.expenseId)));
    const read = await books.items(mickey, NOW);
    if (!read.ok) throw new Error("expected items");
    expect(read.items.filter((i) => i.rule === "same_payment")).toEqual([]);
  });
});

describe("DeleteExpense refused", () => {
  it("while any Bill is on a submitted or reimbursed Claim, naming those Bills; nothing changes and the Ledger is never touched", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    const claimId = await submitted(mickey, [e.billId]);
    const refused = { ok: false, reason: "locked", detail: "claimed", billIds: [e.billId] };
    expect(await books.preview(mickey, del(e.expenseId))).toEqual(refused);
    expect(await books.execute(mickey, del(e.expenseId))).toEqual(refused);
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-13" }));
    expect(await books.execute(mickey, del(e.expenseId))).toEqual(refused);
    expect((await db.select().from(expenses).where(eq(expenses.id, e.expenseId)))[0]!.deletedAt).toBeNull();
  });

  it("while it is in a Payback link (offered, or a copy merged), which has its own undo", async () => {
    const mickey = await named("Mickey");
    const offered = await shop(mickey);
    await db.update(bills).set({ paybackOffered: true }).where(eq(bills.id, offered.billId));
    expect(await books.execute(mickey, del(offered.expenseId))).toEqual({ ok: false, reason: "invalid_transition", detail: "payback" });
    const payer = await shop(mickey);
    const copy = await shop(await named());
    await db.update(expenses).set({ paidBackBy: payer.expenseId }).where(eq(expenses.id, copy.expenseId));
    await db.update(bills).set({ paidBackInto: payer.billId }).where(eq(bills.id, copy.billId));
    expect(await books.execute(mickey, del(payer.expenseId))).toEqual({ ok: false, reason: "invalid_transition", detail: "payback" });
  });

  it("while a colleague has offered a Payback link to one of its Bills, which they withdraw or the Claimant answers first", async () => {
    const minnie = await named("Minnie");
    const mickey = await named("Mickey");
    const paise = unique();
    const billNo = `GP-${randomInt(10 ** 9)}`;
    const hers = await shop(minnie, paise, billNo);
    const his = await shop(mickey, paise, billNo);
    await db.update(expenses).set({ payback: true }).where(eq(expenses.id, hers.expenseId));
    await db.update(bills).set({ paybackOffered: true }).where(eq(bills.id, hers.billId));
    const refused = { ok: false, reason: "invalid_transition", detail: "payback" };
    expect(await books.preview(mickey, del(his.expenseId))).toEqual(refused);
    expect(await books.execute(mickey, del(his.expenseId))).toEqual(refused);
    await db.update(bills).set({ paybackOffered: false }).where(eq(bills.id, hers.billId));
    ok(await books.execute(mickey, del(his.expenseId)));
  });

  it("while it is either side of a Same thing, which has its own undo", async () => {
    const mickey = await named("Mickey");
    const paise = unique();
    // A Possible duplicate: the kept one still waits for its document, the other has one (it moves to the kept one).
    const kept = await shop(mickey, paise);
    await db.update(bills).set({ kind: null, billNo: null, paperlessId: null, fulfilledOn: null }).where(eq(bills.id, kept.billId));
    const other = await shop(mickey, paise);
    ok(await books.execute(mickey, { type: "KeepWhich", billId: other.billId, otherId: kept.billId, keep: kept.billId }));
    expect(await books.execute(mickey, del(kept.expenseId))).toEqual({ ok: false, reason: "invalid_transition", detail: "kept" });
    expect(await books.execute(mickey, del(other.expenseId))).toEqual({ ok: false, reason: "invalid_transition", detail: "same_thing" });
  });
});

describe("UndoDeleteExpense", () => {
  it("brings it back as it was, off any Claim, its documents out of the inbox; audited", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    await draftOf(mickey, [e.billId]);
    ok(await books.execute(mickey, del(e.expenseId)));
    jobs.length = 0;
    expect(ok(await books.execute(mickey, undo(e.expenseId))).events).toEqual([{ type: "ExpenseRestored", expenseId: e.expenseId }]);
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { expenseId: e.expenseId, addTags: ["reimb:ready"], removeTags: ["inbox"] } }]);
    const read = await books.expense(mickey, e.expenseId);
    expect(read).toMatchObject({ ok: true, expense: { status: "open", bills: [{ id: e.billId, status: "ready" }] } });
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, e.expenseId), eq(auditLog.event, "ExpenseRestored")));
    expect(audit).toMatchObject([{ fromState: "deleted", toState: "open" }]);
  });

  it("a closed Expense comes back closed, its documents out of the inbox with no reimb tag", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: e.expenseId, reason: "written_off", refunds: {}, bills: { [e.billId]: { choice: "drop" } } }));
    ok(await books.execute(mickey, del(e.expenseId)));
    jobs.length = 0;
    ok(await books.execute(mickey, undo(e.expenseId)));
    expect(jobs).toEqual([{ name: "paperless.setTags", data: { expenseId: e.expenseId, addTags: [], removeTags: ["inbox"] } }]);
    expect(await books.expense(mickey, e.expenseId)).toMatchObject({ ok: true, expense: { status: "closed" } });
  });

  it("is refused on an Expense that is not deleted, and reaches no other Claimant's", async () => {
    const mickey = await named("Mickey");
    const e = await shop(mickey);
    expect(await books.execute(mickey, undo(e.expenseId))).toEqual({ ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, del(e.expenseId)));
    expect(await books.execute(await named(), undo(e.expenseId))).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("Books' shell", () => {
  it("replays a result stored before results named their jobs as naming none", async () => {
    const mickey = await named("Mickey");
    const command = { type: "LogExpense" as const, kind: "shop" as const, amount: rupees(unique()), paidOn: "2026-12-10", payee: "Gizmo Parts Bazaar", whatFor: "Solder" };
    const key = randomUUID();
    await db.insert(idempotencyKeys).values({ key, claimantId: mickey.claimantId, command, result: { ok: true, events: [] }, at: NOW });
    expect(await books.execute(mickey, command, { idempotencyKey: key })).toEqual({ ok: true, events: [], jobs: [] });
  });

  it("shows a colleague only the jobs on their own documents, as it shows them only their own events", () => {
    const [mickey, minnie] = [randomUUID(), randomUUID()];
    const expense = (id: string, claimantId: string, billIds: string[]) => ({ id, claimantId, bills: billIds.map((b) => ({ id: b })) });
    const state = {
      newIds: [],
      expenses: { e1: expense("e1", mickey, ["b1"]), e2: expense("e2", minnie, ["b2"]) },
      claims: { c1: { claimantId: mickey }, c2: { claimantId: minnie } },
    } as unknown as Slice;
    const job = (data: { expenseId: string } | { billId: string; paperlessId: number } | { claimId: string }): Job => ({ name: "paperless.setTags", data: { addTags: [], removeTags: [], ...data } });
    const theirs = [job({ expenseId: "e1" }), job({ billId: "b1", paperlessId: 1 }), job({ claimId: "c1" })];
    const mine = [job({ expenseId: "e2" }), job({ billId: "b2", paperlessId: 2 }), job({ claimId: "c2" })];
    expect(ownJobs(state, [...theirs, ...mine], minnie)).toEqual(mine);
  });
});
