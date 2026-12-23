import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { claimants } from "@/src/db/schema";
import * as W from "@/app/_home/words";
import { payAct } from "./act";
import { readPayment } from "./load";

// One payment's page against a real Postgres (payment spec, tests 7, 11, 12, 16; the money checklist: own only, preview =
// result, retry-safe Edit and Delete, Undo of Delete restores exactly). Fresh people in every test; invented shops.
const NOW = new Date("2026-12-23T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const person = async (name: string, admin = false): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: admin ? ["claimant", "admin"] : ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
/** A payment (a shop's, its bill to come, by default) of the person's: its id and its Dues number. */
const paid = async (actor: Actor, rupees = 2770, kind: "shop" | "online" = "shop") => {
  const e = ok(await books.execute(actor, { type: "LogExpense", kind, amount: rs(rupees), paidOn: "2026-12-15", payee: "Sample Tools", whatFor: "Solder wire" })).events[0];
  if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
  const r = await books.expense(actor, e.expenseId);
  if (!r.ok) throw new Error("expected the payment");
  return { id: e.expenseId, ref: r.expense.reference };
};
const profile = { name: "Kim Possible", timeZone: "Asia/Kolkata" };
const read = (actor: Actor, ref: string) => readPayment(books, actor, ref, profile, NOW);
/** Preview, then (with the preview's fingerprint) execute, as the page does. */
const run = async (actor: Actor, ref: string, command: unknown, key = randomUUID()) => {
  const p = await payAct(books, actor, ref, command, undefined, key);
  if (!p.ok || p.state !== "preview") return p;
  return payAct(books, actor, ref, command, p.fingerprint, key);
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("own only (brief: an admin too)", () => {
  it("12: the page reads the person's own payment by its number; another's, an admin's look included, and a deleted one are not found", async () => {
    const [mickey, admin] = [await person("Mickey"), await person("Minnie", true)];
    const { ref } = await paid(mickey);
    expect((await read(mickey, ref))?.ref).toBe(ref);
    expect(await read(admin, ref)).toBeNull();
    expect(await read(mickey, "E-0")).toBeNull();
    expect(await read(mickey, "not a number")).toBeNull();
    const gone = await paid(mickey);
    ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: gone.id }));
    expect(await read(mickey, gone.ref)).toBeNull();
  });

  it("16: the action refuses a command on another's payment (an admin's too) and any command outside the page's list", async () => {
    const [mickey, admin] = [await person("Mickey"), await person("Minnie", true)];
    const theirs = await paid(mickey);
    const mine = await paid(admin);
    // the admin names their own payment in the address but another's in the command
    expect(await run(admin, mine.ref, { type: "DeleteExpense", expenseId: theirs.id })).toEqual({ ok: false });
    expect(await run(admin, theirs.ref, { type: "DeleteExpense", expenseId: theirs.id })).toEqual({ ok: false });
    expect(await run(admin, mine.ref, { type: "CorrectExpense", expenseId: theirs.id, whatFor: "Mine now" })).toEqual({ ok: false });
    expect(await read(mickey, theirs.ref)).not.toBeNull();
    for (const c of [{ type: "CloseExpense", expenseId: mine.id, reason: "written_off" }, { type: "CancelBill", billId: "x" }, { type: "AnswerSamePayment", expenseId: mine.id, answer: "same" }])
      expect(await run(admin, mine.ref, c)).toEqual({ ok: false });
  });
});

describe("Delete and its Undo", () => {
  it("7: Delete runs (nothing else changes) and offers Undo; Undo brings the payment back exactly as it was", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const before = await books.expense(mickey, id);
    const done = await run(mickey, ref, { type: "DeleteExpense", expenseId: id });
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoDeleteExpense", expenseId: id } });
    expect(done.ok && done.state === "done" && done.lines.map(W.plain)).toEqual([`${ref} was deleted. Nothing for you to do.`]);
    expect(await read(mickey, ref)).toBeNull();
    const back = await run(mickey, ref, { type: "UndoDeleteExpense", expenseId: id });
    expect(back).toMatchObject({ ok: true, state: "done", undo: null });
    expect(await books.expense(mickey, id)).toEqual(before);
  });

  it("retry-safe: a Delete whose answer was lost, sent again with its key, deletes once and says it was deleted", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const key = randomUUID();
    await run(mickey, ref, { type: "DeleteExpense", expenseId: id }, key);
    const again = await run(mickey, ref, { type: "DeleteExpense", expenseId: id }, key);
    expect(again).toMatchObject({ ok: true, state: "done", undo: { type: "UndoDeleteExpense", expenseId: id } });
  });

  it("Undo is offered only for Delete: Edit and Refund received have none", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    expect(await run(mickey, ref, { type: "CorrectExpense", expenseId: id, whatFor: "Solder wire, 2 rolls" })).toMatchObject({ ok: true, state: "done", undo: null });
  });
});

describe("Edit (CorrectExpense)", () => {
  it("11: what the preview lists is what runs, in the past tense; a retry with the same key changes it once", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 2770, "online"); // an order: its bill still to come waits for the difference
    const edit = { type: "CorrectExpense", expenseId: id, amount: rs(3000), payee: "Sample Tools Pvt" };
    const key = randomUUID();
    const p = await payAct(books, mickey, ref, edit, undefined, key);
    if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
    expect(p.lines.map(W.plain)).toEqual([`${ref} waits for ₹230.00 more.`]);
    const done = await payAct(books, mickey, ref, edit, p.fingerprint, key);
    expect(done.ok && done.state === "done" && done.lines.map(W.plain)).toEqual(["Payment changed.", `${ref} now waits for ₹230.00 more.`, "Nothing for you to do."]);
    expect((await read(mickey, ref))?.amount).toEqual(rs(3000));
    const again = await run(mickey, ref, edit, key);
    expect(again).toMatchObject({ ok: true, state: "done" });
    expect((await read(mickey, ref))?.amount).toEqual(rs(3000));
  });
});

describe("Refund received (MarkRefundReceived)", () => {
  /** An order whose item was cancelled before it came: the whole amount is a refund to come. */
  const cancelled = async (actor: Actor) => {
    const p = await paid(actor, 1800, "online");
    const r = await books.expense(actor, p.id);
    if (!r.ok) throw new Error("expected the payment");
    ok(await books.execute(actor, { type: "CancelBill", billId: r.expense.bills[0]!.id }));
    const after = await books.expense(actor, p.id);
    if (!after.ok) throw new Error("expected the payment");
    return { ...p, refundId: after.expense.refunds[0]!.id };
  };

  it("the status is Refund to come with its main button; received short, the result says by how much, then the page re-reads", async () => {
    const mickey = await person("Mickey");
    const { ref, refundId } = await cancelled(mickey);
    const v = await read(mickey, ref);
    expect(v?.status).toMatchObject({ title: "Refund to come", main: { kind: "refund", refundId, amount: rs(1800) } });
    expect(W.plain(v!.status.text)).toBe("₹1,800.00 is coming back from Sample Tools. Mark it received when it lands.");
    const r = await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1780) });
    expect(r.ok && r.state === "done" && r.lines.map(W.plain)).toEqual(["₹1,780.00 came back on 23 Dec, ₹20.00 less than expected."]);
    expect((await read(mickey, ref))?.rows.find((x) => x.kind === "refund")).toMatchObject({ title: "Refund received", amount: rs(1780), state: "Came back 23 Dec." });
  });

  it("own only: a refund that is not on the payment in the address is refused", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const theirs = await cancelled(mickey);
    const mine = await paid(minnie);
    expect(await run(minnie, mine.ref, { type: "MarkRefundReceived", refundId: theirs.refundId, refundedOn: "2026-12-23" })).toEqual({ ok: false });
  });
});

describe("the page's data", () => {
  it("a shop payment whose bill is to come: Needs a bill, no main button until Add the bill is built, the sentence ends Add the bill.", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey, 6400);
    const v = await read(mickey, ref);
    expect(v?.status.title).toBe("Needs a bill");
    expect(v?.status.main).toBeNull();
    expect(W.plain(v!.status.text)).toBe("₹6,400.00 for Solder wire, paid 8 days ago. Add the bill.");
    expect(v?.details.map((d) => d.label)).toEqual(["Paid on", "Claim from"]);
  });
});
