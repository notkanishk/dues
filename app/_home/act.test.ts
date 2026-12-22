import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants } from "@/src/db/schema";
import { act } from "./act";
import { UNDO_COMMANDS } from "./view";
import * as W from "./words";

// Home spec tests 3, 6, 7, 10 and 11 through Home's one action, against a real Postgres. Mickey paid Dexter back for a
// Sample Tools order; both hold its bill. Fresh people and amounts in every test; invented shops.
const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const named = async (name: string): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const holding = async (actor: Actor, paise: number, billNo: string, payback: boolean) => {
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: { paise, currency: "INR" }, paidOn: "2026-11-19", payee: payback ? "Dexter" : "Sample Tools", payback, whatFor: "Stepper motors" })).events[1];
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId: randomInt(10 ** 6) }).where(eq(bills.id, added.billId));
  return { billId: added.billId, expenseId: added.expenseId };
};
/** Mickey offered the link: Dexter is asked "Did Mickey pay you back?". */
const offered = async () => {
  const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
  const paise = randomInt(10 ** 9, 2 ** 47);
  const billNo = `ST-${randomInt(10 ** 9)}`;
  const mine = await holding(mickey, paise, billNo, true);
  const theirs = await holding(dexter, paise, billNo, false);
  ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine.billId }));
  return { dexter, theirs };
};
const asked = async (actor: Actor) => {
  const r = await books.items(actor, NOW);
  if (!r.ok) throw new Error("expected items");
  return r.items.filter((i) => i.rule === "paid_you_back");
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("an answer on Home", () => {
  it("3: Yes, which also closes a payment, lists This also happens and changes nothing until Go ahead", async () => {
    const { dexter, theirs } = await offered();
    const yes = { type: "AnswerPaybackLink", billId: theirs.billId, answer: "yes" };
    const first = await act(books, dexter, yes, false);
    expect(first.ok && first.state).toBe("confirm");
    expect(first.ok && first.lines.map(W.plain)).toEqual(expect.arrayContaining([expect.stringMatching(/ is closed: Mickey paid you back\.$/)]));
    expect(await asked(dexter)).toHaveLength(1); // nothing executed
    const done = await act(books, dexter, yes, true);
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoPaybackLink", billId: theirs.billId } });
    expect(done.ok && done.lines.map(W.plain).join(" ")).toMatch(/ was closed: Mickey paid you back\..* Nothing for you to do\.$/);
    expect(await asked(dexter)).toHaveLength(0);
  });

  it("No changes nothing else, so it counts at once, with no Undo", async () => {
    const { dexter, theirs } = await offered();
    const r = await act(books, dexter, { type: "AnswerPaybackLink", billId: theirs.billId, answer: "no" }, false);
    expect(r).toEqual({ ok: true, state: "done", lines: [["You said Mickey has not paid you back. Nothing changed. Nothing for you to do."]], undo: null });
  });

  it("6: the Undo it offers is one of the six, and undoes it", async () => {
    const { dexter, theirs } = await offered();
    const r = await act(books, dexter, { type: "AnswerPaybackLink", billId: theirs.billId, answer: "yes" }, true);
    if (!r.ok || r.state !== "done" || !r.undo) throw new Error("expected an Undo");
    expect(UNDO_COMMANDS).toContain(r.undo.type);
    expect(await act(books, dexter, r.undo, true)).toEqual({ ok: true, state: "done", lines: [W.UNDONE], undo: null });
  });

  it("refuses a command Home does not send, and a malformed one, before Books sees it", async () => {
    const dexter = await named("Dexter");
    expect(await act(books, dexter, { type: "DeleteExpense", expenseId: randomUUID() }, true)).toEqual({ ok: false });
    expect(await act(books, dexter, { type: "AnswerPaybackLink", billId: 7, answer: "maybe" }, true)).toEqual({ ok: false });
  });
});

describe("the two sheets", () => {
  it("10: + Payment and + Payment with no bill log what was typed; over ₹10,000.00 still saves", async () => {
    const courage = await named("Courage");
    const pay = { type: "LogExpense", kind: "shop", amount: { paise: 1_250_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Sample Tools", whatFor: "Solder wire, 2 rolls" };
    expect(await act(books, courage, pay, true)).toEqual({ ok: true, state: "done", lines: [], undo: null });
    const nb = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 26_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto", whatFor: "Auto to Sample Tools" };
    expect(await act(books, courage, nb, true)).toMatchObject({ ok: true, state: "done" });
    const home = await books.home(courage);
    if (!home.ok) throw new Error("expected Home");
    const [waiting] = home.waitingForInvoice;
    const e = await books.expense(courage, waiting.expenseId);
    expect(e.ok && [e.expense.amount, e.expense.payee, e.expense.whatFor, e.expense.paidOn]).toEqual([{ paise: 1_250_000, currency: "INR" }, "Sample Tools", "Solder wire, 2 rolls", "2026-11-20"]);
    expect(home.readyToFile.flatMap((f) => f.billIds)).toHaveLength(1); // the no-bill payment is ready to claim
  });

  it("11: the sheet's lines, present before and past after", () => {
    const p = { noBill: true, amount: { paise: 26_000, currency: "INR" as const }, fund: "Makerspace", advanceLeft: { paise: 680_000, currency: "INR" as const }, purpose: null };
    expect(W.sheetLines(p, false).map(W.plain)).toEqual(["₹260.00 goes on your next claim from Makerspace, with no bill.", "₹6,540.00 left of your advance."]);
    expect(W.sheetLines(p, true).map(W.plain)).toEqual(["₹260.00 went on your next claim from Makerspace, with no bill.", "₹6,540.00 left of your advance."]);
  });
});
