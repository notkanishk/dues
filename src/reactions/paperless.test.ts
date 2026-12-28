import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor, Job, SetTags } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants, claims, documents, expenses } from "@/src/db/schema";
import { paperlessHttp } from "@/src/paperless/http";
import { fixture, fixtureServer, library, list, type Route, servers } from "@/test/paperless-fake";
import { createIntakeQueues, INTAKE_QUEUE } from "@/src/intake/jobs";
import { createWriteBackQueue, enqueueTo, startWriteBack, WRITE_BACK, writeBack, writeBackHealth } from "./paperless";

// Paperless write-back (tasks 3.11, 3.12; document-intake "Write-back to paperless-ngx"): after Books commits, the
// Reaction writes each document's tags, document type, correspondent and custom fields from Postgres, through the HTTP
// Adapter against the recorded-response fake. Fresh Claimants in every test; invented shops, numbers and amounts.

const NOW = new Date("2026-11-20T10:00:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const claimant = (): Actor => ({ claimantId: randomUUID(), roles: ["claimant"], via: "session" });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** A shop Expense from Sample Electronics whose one Bill is a Payment proof in paperless as `paperlessId`. */
const shopBill = async (actor: Actor, paperlessId: number, billNo: string | null = `SE/${randomUUID().slice(0, 8)}`) => {
  const [logged, added] = ok(
    await books.execute(actor, { type: "LogExpense", kind: "shop", amount: { paise: 250_000, currency: "INR" }, paidOn: "2026-11-19", payee: "Sample Electronics", whatFor: "Solder" }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
  await db.update(expenses).set({ vendor: "Sample Electronics" }).where(eq(expenses.id, logged.expenseId));
  await db.update(bills).set({ kind: "payment_proof", billNo, paperlessId }).where(eq(bills.id, added.billId));
  const [e] = await db.select({ ref: expenses.reference }).from(expenses).where(eq(expenses.id, logged.expenseId));
  const [b] = await db.select({ ref: bills.reference }).from(bills).where(eq(bills.id, added.billId));
  return { expenseId: logged.expenseId, billId: added.billId, expenseRef: e!.ref, billRef: b!.ref };
};

/** paperless with documents 101–103 (each as the fixture, under its own id) and every Dues custom field. */
const routes = (more: Record<string, Route> = {}) => {
  const docs: Record<string, Route> = {};
  for (const id of [101, 102, 103]) {
    docs[`GET /api/documents/${id}/`] = { json: { ...fixture("document-101"), id } };
    docs[`PATCH /api/documents/${id}/`] = { json: { ...fixture("document-101"), id } };
  }
  return { ...library, ...docs, "GET /api/custom_fields/": list("custom-fields-2", "custom-fields-amount", "custom-fields-dues"), ...more };
};
const reaction = (url: string) => writeBack({ db, paperless: paperlessHttp({ baseUrl: url, token: "test-token-not-real-0002", allowInsecureLocal: true, timeoutMs: 1_000 }) });
const patches = (seen: ReturnType<typeof fixtureServer>["seen"]) => seen.filter((s) => s.method === "PATCH").map((s) => ({ path: s.path, json: s.json }));

afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});
afterAll(() => pool.end());

describe("a Bill's document", () => {
  it("gets the job's tags and, from Postgres, its type, correspondent, Expense ID, Bill ID, Amount and Bill no in one write", async () => {
    const bill = await shopBill(claimant(), 101, "SE/2611/0042");
    const { url, seen } = fixtureServer(routes());
    await reaction(url)({ billId: bill.billId, paperlessId: 101, addTags: ["reimb:ready"], removeTags: ["inbox"] });
    expect(patches(seen)).toEqual([
      {
        path: "/api/documents/101/",
        json: {
          tags: [9, 12],
          document_type: 3,
          correspondent: 5,
          custom_fields: [
            { field: 2, value: bill.expenseRef },
            { field: 5, value: bill.billRef },
            { field: 4, value: "INR2500.00" },
            { field: 6, value: "SE/2611/0042" },
          ],
        },
      },
    ]);
  });
});

describe("an Expense's documents", () => {
  it("every Bill of it with a document, but those of exceptBillIds; a Bill with no document is skipped", async () => {
    const bill = await shopBill(claimant(), 101);
    const [left] = await db.insert(bills).values({ expenseId: bill.expenseId, kind: "invoice", paperlessId: 102, amountPaise: 1_000 }).returning();
    const [kept] = await db.insert(bills).values({ expenseId: bill.expenseId, kind: "informal", paperlessId: 103, amountPaise: 99, billNo: null }).returning();
    await db.insert(bills).values({ expenseId: bill.expenseId, kind: "no_bill", amountPaise: 500 });
    const { url, seen } = fixtureServer(routes({ "POST /api/document_types/": { status: 201, json: { id: 8, name: "Informal bill" } } }));
    await reaction(url)({ expenseId: bill.expenseId, exceptBillIds: [left!.id], addTags: [], removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"] });
    expect(patches(seen).map((p) => p.path).sort()).toEqual(["/api/documents/101/", "/api/documents/103/"]);
    expect(patches(seen).find((p) => p.path === "/api/documents/103/")?.json).toMatchObject({
      tags: [1, 9],
      document_type: 8,
      custom_fields: [
        { field: 2, value: bill.expenseRef },
        { field: 5, value: kept!.reference },
        { field: 4, value: "INR0.99" },
        { field: 6, value: null },
      ],
    });
  });
});

describe("a deleted Expense's documents (expense-tracking \"Deleting an Expense\")", () => {
  it("go back to the inbox and lose Dues' fields: clearFields writes each of them empty", async () => {
    const bill = await shopBill(claimant(), 101);
    const { url, seen } = fixtureServer(routes());
    await reaction(url)({ expenseId: bill.expenseId, addTags: ["inbox"], removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], clearFields: true });
    expect(patches(seen)).toEqual([
      {
        path: "/api/documents/101/",
        json: expect.objectContaining({
          custom_fields: [
            { field: 2, value: null },
            { field: 5, value: null },
            { field: 4, value: null },
            { field: 6, value: null },
          ],
        }),
      },
    ]);
  });
});

describe("a Payment proof that is not the Bill (W3 step 3, task 3.12.3)", () => {
  const intake = (actor: Actor): Actor => ({ ...actor, via: "intake" });
  const docId = () => randomInt(10 ** 6, 2 ** 31 - 1);
  /** Books that keep the jobs each command queues; paperless with the given documents as the fixture's. */
  const setup = (...ids: number[]) => {
    const jobs: Job[] = [];
    const queued = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
    const more: Record<string, Route> = {};
    for (const id of ids) {
      more[`GET /api/documents/${id}/`] = { json: { ...fixture("document-101"), id } };
      more[`PATCH /api/documents/${id}/`] = { json: { ...fixture("document-101"), id } };
    }
    const server = fixtureServer(routes({ ...more, "POST /api/document_types/": { status: 201, json: { id: 8, name: "Invoice" } } }));
    /** Runs every write-back job queued since the last call, as the worker would. */
    const run = async () => {
      for (const job of jobs.splice(0)) if (job.name === WRITE_BACK) await reaction(server.url)(job.data);
    };
    return { queued, run, seen: server.seen };
  };
  /** Intake logs a payment screenshot: a new Expense whose Payment proof is the document. */
  const screenshot = async (books: ReturnType<typeof createBooks>, actor: Actor, paperlessId: number, paise: number | null = 300_000) => {
    const logged = ok(
      await books.execute(intake(actor), {
        type: "LogDocument",
        paperlessId,
        read: { type: "payment", amount: paise === null ? null : { paise, currency: "INR" }, paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() },
      }),
    ).events[0];
    if (logged?.type !== "ExpenseLogged") throw new Error("expected a new Expense");
    return logged.expenseId;
  };
  const refOf = async (expenseId: string) => (await db.select({ ref: expenses.reference }).from(expenses).where(eq(expenses.id, expenseId)))[0]!.ref;
  /** The last write to a document: its tags, type and Expense ID. */
  const lastWrite = (seen: ReturnType<typeof fixtureServer>["seen"], id: number) => patches(seen).filter((p) => p.path === `/api/documents/${id}/`).at(-1)?.json;

  it("loses inbox and gets its Expense ID and type, with no reimb:* tag and no correspondent (a hand edit stays)", async () => {
    const id = docId();
    const { queued, run, seen } = setup(id);
    const expenseId = await screenshot(queued, claimant(), id);
    await db.update(expenses).set({ vendor: "Sample Electronics" }).where(eq(expenses.id, expenseId));
    await run();
    expect(lastWrite(seen, id)).toEqual({ tags: [9], document_type: 3, custom_fields: [{ field: 2, value: await refOf(expenseId) }] });
  });

  it("moved by Same payment, it gets the kept Expense's ID; Undo gives it its own back", async () => {
    const [first, second] = [docId(), docId()];
    const { queued, run, seen } = setup(first, second);
    const mickey = claimant();
    const unread = await screenshot(queued, mickey, first, null);
    const read = await screenshot(queued, mickey, second);
    ok(await queued.execute(mickey, { type: "AnswerSamePayment", expenseId: read, answer: "same" }));
    await run();
    expect(lastWrite(seen, first)).toMatchObject({ custom_fields: [{ field: 2, value: await refOf(read) }] });
    ok(await queued.execute(mickey, { type: "UndoKeepWhich", expenseId: unread }));
    await run();
    expect(lastWrite(seen, first)).toMatchObject({ custom_fields: [{ field: 2, value: await refOf(unread) }] });
  });

  it("same with an invoice and a screenshot: both get the kept Expense's ID; Undo gives both back", async () => {
    const [bill, shot, kept] = [docId(), docId(), docId()];
    const { queued, run, seen } = setup(bill, shot, kept);
    const mickey = claimant();
    // An invoice attached to an Order, then moved onto the screenshot's Expense that asks "Same payment as …?"
    ok(await queued.execute(mickey, { type: "LogExpense", kind: "online", amount: { paise: 487_000, currency: "INR" }, paidOn: "2026-11-19", payee: "Sample Electronics", whatFor: "Solder" }));
    const read = { type: "bill" as const, total: { paise: 210_000, currency: "INR" as const }, billDate: "2026-11-18", vendor: "Sample Electronics", platform: null, orderRef: null, expenseId: null };
    const attached = ok(await queued.execute(intake(mickey), { type: "LogDocument", paperlessId: bill, read, billKind: "invoice", billNo: `SI-${randomInt(10 ** 6)}` })).events.findLast((e) => e.type === "BillDocumentAttached" || e.type === "BillAdded");
    if (!attached || !("billId" in attached)) throw new Error("expected an attached Bill");
    const other = await screenshot(queued, mickey, kept, 50_000);
    const asker = await screenshot(queued, mickey, shot, 50_000);
    ok(await queued.execute(mickey, { type: "MoveAttach", billId: attached.billId, toExpenseId: asker }));
    await run();
    ok(await queued.execute(mickey, { type: "AnswerSamePayment", expenseId: asker, answer: "same" }));
    await run();
    for (const id of [bill, shot]) expect(lastWrite(seen, id)).toMatchObject({ custom_fields: expect.arrayContaining([{ field: 2, value: await refOf(other) }]) });
    ok(await queued.execute(mickey, { type: "UndoKeepWhich", expenseId: asker }));
    await run();
    for (const id of [bill, shot]) expect(lastWrite(seen, id)).toMatchObject({ custom_fields: expect.arrayContaining([{ field: 2, value: await refOf(asker) }]) });
  });

  it("merged as a Payment part, it gets the payment's ID; RemovePart gives it its own back", async () => {
    const [mine, shot] = [docId(), docId()];
    const { queued, run, seen } = setup(mine, shot);
    const mickey = claimant();
    const payment = await screenshot(queued, mickey, mine, 600_000);
    const other = await screenshot(queued, mickey, shot);
    const added = ok(await queued.execute(mickey, { type: "AddPart", expenseId: payment, fromExpenseId: other })).events.find((e) => e.type === "PartAdded");
    await run();
    expect(lastWrite(seen, shot)).toMatchObject({ custom_fields: [{ field: 2, value: await refOf(payment) }] });
    if (added?.type !== "PartAdded") throw new Error("expected a part");
    ok(await queued.execute(mickey, { type: "RemovePart", partId: added.partId }));
    await run();
    expect(lastWrite(seen, shot)).toMatchObject({ custom_fields: [{ field: 2, value: await refOf(other) }] });
  });

  it("deleted with its Expense, it goes back to the inbox with its Expense ID cleared", async () => {
    const id = docId();
    const { queued, run, seen } = setup(id);
    const mickey = claimant();
    const expenseId = await screenshot(queued, mickey, id);
    ok(await queued.execute(mickey, { type: "DeleteExpense", expenseId }));
    await run();
    expect(lastWrite(seen, id)).toEqual({ tags: [1, 9], document_type: 3, custom_fields: [{ field: 2, value: null }] });
  });

  it("brought back by UndoDeleteExpense, it loses inbox and gets its Expense ID again", async () => {
    const id = docId();
    const { queued, run, seen } = setup(id);
    const mickey = claimant();
    const expenseId = await screenshot(queued, mickey, id);
    ok(await queued.execute(mickey, { type: "DeleteExpense", expenseId }));
    ok(await queued.execute(mickey, { type: "UndoDeleteExpense", expenseId }));
    await run();
    expect(lastWrite(seen, id)).toEqual({ tags: [9], document_type: 3, custom_fields: [{ field: 2, value: await refOf(expenseId) }] });
  });

  it("an Expense's ready or close job (with reimb:*) writes its proof with no reimb:* tag", async () => {
    const actor = claimant();
    const bill = await shopBill(actor, 101);
    const proof = docId();
    await db.insert(documents).values({ paperlessId: proof, claimantId: actor.claimantId, expenseId: bill.expenseId });
    const { url, seen } = fixtureServer(routes({ [`GET /api/documents/${proof}/`]: { json: { ...fixture("document-101"), id: proof } }, [`PATCH /api/documents/${proof}/`]: { json: { ...fixture("document-101"), id: proof } } }));
    await reaction(url)({ expenseId: bill.expenseId, addTags: ["reimb:ready"], removeTags: ["inbox", "reimb:claimed", "reimb:reimbursed"] });
    expect(lastWrite(seen, 101)).toMatchObject({ tags: [9, 12] });
    expect(lastWrite(seen, proof)).toEqual({ tags: [9], document_type: 3, custom_fields: [{ field: 2, value: bill.expenseRef }] });
  });

  it("a Claim's job leaves its Expenses' proofs alone", async () => {
    const actor = claimant();
    const bill = await shopBill(actor, 101);
    const proof = docId();
    await db.insert(documents).values({ paperlessId: proof, claimantId: actor.claimantId, expenseId: bill.expenseId });
    const created = ok(await books.execute(actor, { type: "CreateClaim", billIds: [bill.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    const { url, seen } = fixtureServer(routes({ [`GET /api/documents/${proof}/`]: { json: { ...fixture("document-101"), id: proof } }, [`PATCH /api/documents/${proof}/`]: { json: { ...fixture("document-101"), id: proof } } }));
    await reaction(url)({ claimId: created.claimId, addTags: ["reimb:claimed"], removeTags: ["reimb:ready", "reimb:reimbursed"] });
    expect(patches(seen).map((p) => p.path)).toEqual(["/api/documents/101/"]);
  });
});

describe("a Claim's documents", () => {
  it("every Bill on it, with the Claim field the job sets", async () => {
    const actor = claimant();
    const one = await shopBill(actor, 101);
    const two = await shopBill(actor, 102);
    const created = ok(await books.execute(actor, { type: "CreateClaim", billIds: [one.billId, two.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    const { url, seen } = fixtureServer(routes());
    await reaction(url)({ claimId: created.claimId, fields: { Claim: "mickey/2026/November1" }, addTags: ["reimb:claimed"], removeTags: ["reimb:ready", "reimb:reimbursed"] });
    expect(patches(seen).map((p) => p.path).sort()).toEqual(["/api/documents/101/", "/api/documents/102/"]);
    for (const p of patches(seen)) expect(p.json).toMatchObject({ custom_fields: expect.arrayContaining([{ field: 7, value: "mickey/2026/November1" }]) });
  });
});

describe("a Payback's merged copy (paybacks, PB3)", () => {
  it("never writes the colleague's Expense onto the document their merged copy shares with the payer's Bill", async () => {
    // Dexter paid Sample Tools and holds the invoice (document 101); Mickey paid Dexter back, with no document of his own.
    const named = async (name: string): Promise<Actor> => {
      const actor = claimant();
      await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
      return actor;
    };
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const jobs: Job[] = [];
    const queued = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
    const paise = randomInt(10 ** 9, 2 ** 47);
    const billNo = `ST-${randomInt(10 ** 9)}`;
    const holding = async (actor: Actor, payback: boolean, paperlessId: number | null) => {
      const added = ok(await queued.execute(actor, { type: "LogExpense", kind: "shop", amount: { paise, currency: "INR" }, paidOn: "2026-11-19", payee: payback ? "Dexter" : "Sample Tools", payback, whatFor: "Stepper motors" })).events[1];
      if (added?.type !== "BillAdded") throw new Error("expected a Bill");
      await db.update(bills).set({ kind: "payment_proof", billNo, paperlessId }).where(eq(bills.id, added.billId));
      await db.update(expenses).set({ vendor: "Sample Electronics" }).where(eq(expenses.id, added.expenseId));
      return added;
    };
    const payback = await holding(mickey, true, null);
    const theirs = await holding(dexter, false, 101);
    ok(await queued.execute(mickey, { type: "OfferPaybackLink", billId: payback.billId }));
    jobs.length = 0;
    ok(await queued.execute(dexter, { type: "AnswerPaybackLink", billId: theirs.billId, answer: "yes" }));
    expect(jobs.map((j) => "expenseId" in j.data && j.data.expenseId)).toEqual([theirs.expenseId]);
    const { url, seen } = fixtureServer(routes());
    await reaction(url)(jobs[0]!.data as SetTags);
    expect(patches(seen)).toEqual([]);
    // The document is the Payback's Bill's now (DocumentKept): its own job writes Mickey's References.
    await reaction(url)({ expenseId: payback.expenseId, addTags: ["reimb:ready"], removeTags: [] });
    const [mine] = await db.select({ ref: expenses.reference }).from(expenses).where(eq(expenses.id, payback.expenseId));
    expect(patches(seen)).toHaveLength(1);
    expect(patches(seen)[0]?.json).toMatchObject({ custom_fields: expect.arrayContaining([{ field: 2, value: mine!.ref }]) });
  });
});

describe("when paperless fails", () => {
  const job = (billId: string) => ({ billId, paperlessId: 101, addTags: ["reimb:ready"], removeTags: ["inbox"] });

  it("throws while paperless is down, so the queue retries; the retry writes what one run would, however often it runs", async () => {
    const bill = await shopBill(claimant(), 101);
    const down = fixtureServer(routes({ "GET /api/custom_fields/": { status: 503, json: { detail: "down" } } }));
    await expect(reaction(down.url)(job(bill.billId))).rejects.toThrow(/unavailable/);
    expect(patches(down.seen)).toEqual([]);
    const once = fixtureServer(routes());
    await reaction(once.url)(job(bill.billId));
    const twice = fixtureServer(routes());
    await reaction(twice.url)(job(bill.billId));
    await reaction(twice.url)(job(bill.billId));
    expect(patches(twice.seen)).toEqual([...patches(once.seen), ...patches(once.seen)]);
  });

  it("throws naming a custom field paperless lacks, and writes nothing: Dues never creates one (task 3.13)", async () => {
    const bill = await shopBill(claimant(), 101);
    const { url, seen } = fixtureServer(routes({ "GET /api/custom_fields/": list("custom-fields-2", "custom-fields-amount") }));
    await expect(reaction(url)(job(bill.billId))).rejects.toThrow('paperless has no custom field \\"Bill ID\\"');
    expect(seen.filter((s) => s.method !== "GET")).toEqual([]);
  });

  it("skips a document paperless no longer has, or hides from Dues (task 3.13), writes the others, and counts it for the heartbeat", async () => {
    const health = () => writeBackHealth({ getQueue: async () => null, getBlockedKeys: async () => [] });
    const before = (await health()).writeBack.notFound;
    const bill = await shopBill(claimant(), 101);
    await db.insert(bills).values({ expenseId: bill.expenseId, kind: "payment_proof", paperlessId: 999, amountPaise: 100 });
    const { url, seen } = fixtureServer(routes());
    await reaction(url)({ expenseId: bill.expenseId, addTags: ["reimb:ready"], removeTags: [] });
    expect(patches(seen).map((p) => p.path)).toEqual(["/api/documents/101/"]);
    expect((await health()).writeBack.notFound).toBe(before + 1);
  });
});

describe("on the queue (pg-boss)", () => {
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schema: "pgboss_writeback_test" });
  beforeAll(async () => {
    await boss.start();
    await boss.deleteQueue(WRITE_BACK);
    // As an earlier release made it: starting the worker brings its settings up to date.
    await boss.createQueue(WRITE_BACK, { policy: "key_strict_fifo" });
  });
  afterAll(() => boss.stop({ graceful: false }));
  const enqueue = enqueueTo(boss);
  const job = { name: "paperless.setTags" as const, data: { billId: randomUUID(), paperlessId: 101, addTags: ["reimb:ready"], removeTags: [] } };

  it("keeps each Claimant's jobs in Books' order, and a job paperless keeps failing holds back only its own Claimant's", async () => {
    const [mickey, dexter] = [claimant(), claimant()];
    const [stuck, after, theirs] = [await shopBill(mickey, 102), await shopBill(mickey, 103), await shopBill(dexter, 101)];
    await createWriteBackQueue(boss); // as web does at start, before it enqueues
    const tag = (bill: { billId: string }, paperlessId: number) => ({ name: WRITE_BACK, data: { billId: bill.billId, paperlessId, addTags: ["reimb:ready"], removeTags: [] } });
    for (const [bill, id] of [[stuck, 102], [after, 103], [theirs, 101]] as const) await db.transaction((tx) => enqueue(tx, tag(bill, id)));
    const { url, seen } = fixtureServer(routes({ "PATCH /api/documents/102/": { status: 503, json: { detail: "down" } } }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await startWriteBack(boss, { db, paperless: paperlessHttp({ baseUrl: url, token: "test-token-not-real-0002", allowInsecureLocal: true }) }, { pollingIntervalSeconds: 0.5 });
    await expect.poll(() => patches(seen).map((p) => p.path), { timeout: 10_000 }).toContain("/api/documents/101/");
    await new Promise((r) => setTimeout(r, 1_500)); // a few more polls: Mickey's later job must still wait
    await boss.offWork(WRITE_BACK);
    expect(patches(seen).map((p) => p.path)).not.toContain("/api/documents/103/");
    const [first] = await boss.findJobs(WRITE_BACK, { key: mickey.claimantId });
    expect(first).toMatchObject({ state: "retry", data: { billId: stuck.billId } });
    // Said once, with the job and its Claimant, never the token.
    const lines = logged.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("paperless write-back"));
    logged.mockRestore();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(first!.id);
    expect(lines[0]).toContain(mickey.claimantId);
    expect(lines[0]).not.toContain("test-token-not-real-0002");
    expect(await boss.getQueue(WRITE_BACK)).toMatchObject({ policy: "key_strict_fifo", retryLimit: 20, retentionSeconds: 60 * 24 * 3600 });
    await boss.deleteAllJobs(WRITE_BACK);
  }, 20_000);

  it("a document's intake job goes to the intake queue, keyed by the document as paperless's webhook keys it", async () => {
    await createIntakeQueues(boss);
    const paperlessId = 4242;
    await db.transaction((tx) => enqueue(tx, { name: "intake", data: { paperlessId, attempt: 1 } }));
    const [queued] = await boss.findJobs(INTAKE_QUEUE, { key: `document:${paperlessId}` });
    expect(queued).toMatchObject({ data: { paperlessId, attempt: 1 }, state: "created" });
    await boss.deleteAllJobs(INTAKE_QUEUE);
  });

  it("is enqueued in the command's transaction: a rolled-back one leaves no job, a committed one does", async () => {
    await expect(db.transaction(async (tx) => {
      await enqueue(tx, job);
      throw new Error("rolled back");
    })).rejects.toThrow("rolled back");
    expect(await boss.fetch(WRITE_BACK)).toEqual([]);
    await db.transaction((tx) => enqueue(tx, job));
    const [fetched] = await boss.fetch(WRITE_BACK);
    expect(fetched?.data).toEqual(job.data);
    await boss.complete(WRITE_BACK, fetched!.id);
  });

  it("the worker writes back once Books commits: SubmitClaim tags its documents reimb:claimed with the Claim field", async () => {
    const actor = claimant();
    const one = await shopBill(actor, 101);
    const queued = createBooks({ db, now: () => NOW, enqueue });
    const created = ok(await queued.execute(actor, { type: "CreateClaim", billIds: [one.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    await db.update(claims).set({ name: "mickey/2026/November7", nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
    ok(await queued.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    const { url, seen } = fixtureServer(routes());
    await startWriteBack(boss, { db, paperless: paperlessHttp({ baseUrl: url, token: "test-token-not-real-0002", allowInsecureLocal: true }) }, { pollingIntervalSeconds: 0.5 });
    await expect.poll(() => patches(seen), { timeout: 10_000 }).toHaveLength(1);
    await boss.offWork(WRITE_BACK);
    expect(patches(seen)[0]?.json).toMatchObject({ tags: [1, 9, 12], custom_fields: expect.arrayContaining([{ field: 7, value: "mickey/2026/November7" }]) });
  });
});

