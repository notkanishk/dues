import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claims, expenses } from "@/src/db/schema";
import { paperlessHttp } from "@/src/paperless/http";
import { fixture, fixtureServer, library, list, type Route, servers } from "@/test/paperless-fake";
import { enqueueTo, startWriteBack, WRITE_BACK, writeBack } from "./paperless";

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

  it("skips a document paperless no longer has and writes the others", async () => {
    const bill = await shopBill(claimant(), 101);
    await db.insert(bills).values({ expenseId: bill.expenseId, kind: "payment_proof", paperlessId: 999, amountPaise: 100 });
    const { url, seen } = fixtureServer(routes());
    await reaction(url)({ expenseId: bill.expenseId, addTags: ["reimb:ready"], removeTags: [] });
    expect(patches(seen).map((p) => p.path)).toEqual(["/api/documents/101/"]);
  });
});

describe("on the queue (pg-boss)", () => {
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL, schema: "pgboss_writeback_test" });
  beforeAll(async () => {
    await boss.start();
    await boss.deleteQueue(WRITE_BACK);
  });
  afterAll(() => boss.stop({ graceful: false }));
  const enqueue = enqueueTo(boss);
  const job = { name: "paperless.setTags" as const, data: { billId: randomUUID(), paperlessId: 101, addTags: ["reimb:ready"], removeTags: [] } };

  it("retries with backoff for about a day, in the order Books enqueued, and never runs two jobs at once", async () => {
    const { url } = fixtureServer(routes());
    await startWriteBack(boss, { db, paperless: paperlessHttp({ baseUrl: url, token: "test-token-not-real-0002", allowInsecureLocal: true }) });
    await boss.offWork(WRITE_BACK);
    expect(await boss.getQueue(WRITE_BACK)).toMatchObject({ policy: "key_strict_fifo", retryLimit: 20, retryDelay: 30, retryBackoff: true, retryDelayMax: 3600 });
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

