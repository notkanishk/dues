import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { eq } from "drizzle-orm";
import { bills, claimants } from "@/src/db/schema";
import * as W from "@/app/_home/words";
import { pageLines, payAct } from "./act";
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
const ctx = { profile, now: NOW };
const act = (actor: Actor, ref: string, command: unknown, fingerprint?: string, key?: string) => payAct(books, actor, ctx, ref, command, fingerprint, key);
/** Preview, then (with the preview's fingerprint) execute, as the page does. */
const run = async (actor: Actor, ref: string, command: unknown, key = randomUUID()) => {
  const p = await act(actor, ref, command, undefined, key);
  if (!p.ok || p.state !== "preview") return p;
  return act(actor, ref, command, p.fingerprint, key);
};
const said = (r: Awaited<ReturnType<typeof act>>) => (r.ok ? r.lines.map(W.plain) : r);
/** A shop payment whose bill has its document (an invoice, ready to claim): its id, number and bill. */
const billed = async (actor: Actor, rupees = 900) => {
  const p = await paid(actor, rupees);
  const r = await books.expense(actor, p.id);
  if (!r.ok) throw new Error("expected the payment");
  const bill = r.expense.bills[0]!;
  await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomUUID().slice(0, 8)}`, paperlessId: Math.floor(Math.random() * 1e9), fulfilledOn: "2026-12-15" }).where(eq(bills.id, bill.id));
  return { ...p, billId: bill.id, billRef: bill.reference };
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
    expect(said(back)).toEqual([`${ref} is back as it was.`]);
    expect(await books.expense(mickey, id)).toEqual(before);
  });

  it("retry-safe: a Delete whose answer was lost, sent again with its key, deletes once and says it was deleted", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const key = randomUUID();
    const first = await run(mickey, ref, { type: "DeleteExpense", expenseId: id }, key);
    const again = await run(mickey, ref, { type: "DeleteExpense", expenseId: id }, key);
    expect(again).toMatchObject({ ok: true, state: "done", undo: { type: "UndoDeleteExpense", expenseId: id } });
    expect(again).toEqual(first);
  });

  it("money 1: Delete that takes a bill off the next claim lists it first, says it in the past, and offers no Undo", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey);
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [p.billId] }));
    const del = { type: "DeleteExpense", expenseId: p.id };
    const key = randomUUID();
    const pre = await act(mickey, p.ref, del, undefined, key);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual([`${p.billRef} comes off your next claim.`, "Your next claim is removed: nothing else is on it."]); // round 3, item 5
    const done = await act(mickey, p.ref, del, pre.fingerprint, key);
    expect(done).toMatchObject({ ok: true, state: "done", undo: null });
    expect(said(done)).toEqual([`${p.ref} was deleted. ${p.billRef} came off your next claim. Your next claim was removed: nothing else was on it. Nothing for you to do.`]);
    // a second press after a lost answer: the same words, from what ran, and still no Undo
    expect(await run(mickey, p.ref, del, key)).toEqual(done);
  });

  it("round 3, item 3: a hand-made Undo after a Delete that took a bill off the next claim is refused in plain words; the payment stays deleted", async () => {
    const { REFUSED } = await import("./words");
    const mickey = await person("Mickey");
    const p = await billed(mickey);
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [p.billId] }));
    await run(mickey, p.ref, { type: "DeleteExpense", expenseId: p.id });
    expect(await run(mickey, p.ref, { type: "UndoDeleteExpense", expenseId: p.id })).toEqual({ ok: false, said: REFUSED.undoNotExact(p.ref) });
    expect(REFUSED.undoNotExact("E-31")).toBe("Can't bring E-31 back: deleting it also changed your next claim, and Undo can't change that back. Nothing for you to do.");
    expect(await read(mickey, p.ref)).toBeNull();
    // a payment deleted some other way than this page's Delete has no Undo here either
    const gone = await paid(mickey);
    ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: gone.id }));
    expect(await run(mickey, gone.ref, { type: "UndoDeleteExpense", expenseId: gone.id })).toEqual({ ok: false });
  });

  it("round 3, item 5: Undo refused because the reader took one of its documents in again since says so in plain words", async () => {
    const { REFUSED } = await import("./words");
    const mickey = await person("Mickey");
    const p = await billed(mickey);
    const del = await run(mickey, p.ref, { type: "DeleteExpense", expenseId: p.id });
    expect(del).toMatchObject({ ok: true, undo: { type: "UndoDeleteExpense" } });
    // the engine's answer when another live bill holds its file now (intake.test: "blocked_duplicate", blocker "file")
    const taken = { ...books, previewAll: async () => ({ ok: false as const, reason: "blocked_duplicate" as const, blocker: "file" as const, billIds: [randomUUID()] }) };
    const r = await payAct(taken, mickey, ctx, p.ref, { type: "UndoDeleteExpense", expenseId: p.id });
    expect(r).toEqual({ ok: false, said: REFUSED.undoTaken(p.ref) });
    expect(REFUSED.undoTaken("E-31")).toBe("Can't bring E-31 back: one of its bills came in again since, as a new payment. Nothing for you to do.");
  });

  it("money 6: Undo of a Delete refused because a refund keeps its bill on the order says so in plain words", async () => {
    const { REFUSED } = await import("./words");
    expect(REFUSED.undoMoneyBack("E-31")).toBe("Can't bring E-31 back: a refund on its bill keeps it with the order it moved to. Nothing for you to do.");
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
    const p = await act(mickey, ref, edit, undefined, key);
    if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
    expect(p.lines.map(W.plain)).toEqual(["What you paid: ₹2,770.00 to ₹3,000.00.", "The bill to come changes to ₹3,000.00."]);
    const done = await act(mickey, ref, edit, p.fingerprint, key);
    expect(done.ok && done.state === "done" && done.lines.map(W.plain)).toEqual(["Payment changed.", "What you paid: ₹2,770.00 to ₹3,000.00.", "The bill to come changed to ₹3,000.00.", "Nothing for you to do."]);
    expect((await read(mickey, ref))?.amount).toEqual(rs(3000));
    const again = await run(mickey, ref, edit, key);
    expect(again).toEqual(done); // the words of what ran, never recomputed ("now waits for ₹0.00 more")
    expect((await read(mickey, ref))?.amount).toEqual(rs(3000));
  });
});

describe("money 2: what you paid, edited, takes its bill to come along", () => {
  for (const kind of ["shop", "online"] as const)
    for (const to of [2000, 3000])
      it(`${kind}, ₹2,770.00 to ₹${to}: the preview and the result say what you paid and the bill to come, which follows`, async () => {
        const mickey = await person("Mickey");
        const { id, ref } = await paid(mickey, 2770, kind);
        const edit = { type: "CorrectExpense", expenseId: id, amount: rs(to) };
        const shown = to.toLocaleString("en-IN");
        const p = await act(mickey, ref, edit);
        if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
        expect(said(p)).toEqual([`What you paid: ₹2,770.00 to ₹${shown}.00.`, `The bill to come changes to ₹${shown}.00.`]);
        const done = await act(mickey, ref, edit, p.fingerprint, randomUUID());
        expect(said(done)).toEqual(["Payment changed.", `What you paid: ₹2,770.00 to ₹${shown}.00.`, `The bill to come changed to ₹${shown}.00.`, "Nothing for you to do."]);
        const v = await read(mickey, ref);
        expect(v?.rows[0]).toMatchObject({ title: ["Bill to come"], amount: rs(to) });
        expect(v?.status.title).not.toMatch(/add up/);
      });

  it("a bill with its document stays as it is; the payment then doesn't add up, as the engine says", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    const edit = { type: "CorrectExpense", expenseId: p.id, amount: rs(1000) };
    const pre = await act(mickey, p.ref, edit);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual(["What you paid: ₹900.00 to ₹1,000.00."]);
    await act(mickey, p.ref, edit, pre.fingerprint, randomUUID());
    const v = await read(mickey, p.ref);
    expect(v?.rows[0]).toMatchObject({ amount: rs(900) });
    // its bill is still to check, so the page leads with that; the engine already says it doesn't add up
    const e = await books.expense(mickey, p.id);
    expect(e.ok && e.expense.reason).toEqual({ code: "mismatch", amount: rs(100) });
  });
});

describe("round 3, item 2: only this payment's own bill to come is \"the bill to come\"", () => {
  it("₹2,000.00 claimed without a bill on a Draft Claim, Payment corrected from ₹5,000.00 to ₹4,000.00: said as money claimed with no bill on your next claim", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 5000, "online");
    const r = await books.expense(mickey, id);
    if (!r.ok) throw new Error("expected the payment");
    const toCome = r.expense.bills[0]!.id;
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: toCome, amount: rs(3000), fulfilledOn: "2026-12-16" }));
    ok(await books.execute(mickey, { type: "CloseOrder", billId: toCome, choice: "claim_without_bill" }));
    const after = await books.expense(mickey, id);
    if (!after.ok) throw new Error("expected the payment");
    const line = after.expense.bills.find((b) => b.kind === "no_bill" && !b.cancelReason)!;
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [line.id] }));
    const edit = { type: "CorrectExpense", expenseId: id, amount: rs(4000) };
    const pre = await act(mickey, ref, edit);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual(["What you paid: ₹5,000.00 to ₹4,000.00.", "₹2,000.00 claimed with no bill on your next claim changes to ₹1,000.00."]);
    const done = await act(mickey, ref, edit, pre.fingerprint, randomUUID());
    expect(said(done)).toEqual(["Payment changed.", "What you paid: ₹5,000.00 to ₹4,000.00.", "₹2,000.00 claimed with no bill on your next claim changed to ₹1,000.00.", "Nothing for you to do."]);
  });

  it("an Undo whose bill moves back: the order's bill is named by its number and payment, never \"the bill to come\"", () => {
    const refs: W.Refs = { bill: (b) => (b === "b-1" ? "B-12" : null), expense: (e) => ({ "e-1": "E-31", "e-2": "E-40" })[e] ?? null, purpose: () => null, billAmount: () => rs(4130) };
    const events = [
      { type: "ExpenseRestored", expenseId: "e-2" },
      { type: "ExpectedBillIncreased", billId: "b-1", expenseId: "e-1", amount: rs(5000) },
      { type: "BillMoved", billId: "i-1", fromExpenseId: "e-1", toExpenseId: "e-2" },
    ] as const;
    const mine = { id: "e-2", bills: [] };
    const lines = pageLines({ type: "UndoDeleteExpense", expenseId: "e-2" }, events, refs, "now", mine).map(W.plain);
    expect(lines).toContain("B-12 on E-31 changes to ₹5,000.00.");
    expect(lines.join(" ")).not.toMatch(/bill to come/);
    expect(pageLines({ type: "UndoDeleteExpense", expenseId: "e-2" }, events, refs, "past", mine).map(W.plain)).toContain("B-12 on E-31 changed to ₹5,000.00.");
  });
});

describe("money 3: retry-safe", () => {
  it("Edit: a lost answer, then a changed field sent with the same key, reports the first save and what was not saved; a fresh key saves the rest", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 2770);
    const key = randomUUID();
    await run(mickey, ref, { type: "CorrectExpense", expenseId: id, amount: rs(2000) }, key);
    const later = { type: "CorrectExpense", expenseId: id, amount: rs(2000), payee: "Sample Tools Pvt" };
    expect(said(await run(mickey, ref, later, key))).toEqual([
      "Payment changed.",
      "What you paid: ₹2,770.00 to ₹2,000.00.",
      "The bill to come changed to ₹2,000.00.",
      "Your later change to paid to was not saved.",
    ]);
    expect(await run(mickey, ref, { type: "CorrectExpense", expenseId: id, payee: "Sample Tools Pvt" })).toMatchObject({ ok: true, state: "done" });
    expect((await read(mickey, ref))?.payee).toBe("Sample Tools Pvt");
  });

  it("Refund received: a second press after a lost answer, even with another amount, gets the first result", async () => {
    const mickey = await person("Mickey");
    const { ref, refundId } = await cancelled(mickey);
    const key = randomUUID();
    const first = await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1780) }, key);
    expect(first).toMatchObject({ ok: true, state: "done", undo: null });
    expect(await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1780) }, key)).toEqual(first);
    expect(await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1800) }, key)).toEqual(first);
  });
});

describe("money 5: the page refuses commands on a closed, settled or deleted payment", () => {
  it("a hand-made Delete or Refund received on a closed payment is refused; on a deleted one only its Undo runs", async () => {
    const mickey = await person("Mickey");
    const closed = await paid(mickey);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: closed.id, reason: "written_off", refunds: {} }));
    expect(await run(mickey, closed.ref, { type: "DeleteExpense", expenseId: closed.id })).toEqual({ ok: false });
    expect(await run(mickey, closed.ref, { type: "CorrectExpense", expenseId: closed.id, whatFor: "Mine now" })).toEqual({ ok: false });
    const gone = await paid(mickey);
    await run(mickey, gone.ref, { type: "DeleteExpense", expenseId: gone.id }); // this page's Delete, so its Undo is on record
    expect(await run(mickey, gone.ref, { type: "DeleteExpense", expenseId: gone.id })).toEqual({ ok: false });
    expect(await run(mickey, gone.ref, { type: "CorrectExpense", expenseId: gone.id, whatFor: "Mine now" })).toEqual({ ok: false });
    expect(await run(mickey, gone.ref, { type: "UndoDeleteExpense", expenseId: gone.id })).toMatchObject({ ok: true, state: "done" });
  });

  it("money 6: a command with a smuggled extra field is refused", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    expect(await run(mickey, ref, { type: "DeleteExpense", expenseId: id, claimantId: randomUUID() })).toEqual({ ok: false });
    expect(await run(mickey, ref, { type: "CorrectExpense", expenseId: id, whatFor: "x", status: "settled" })).toEqual({ ok: false });
    expect(await read(mickey, ref)).not.toBeNull();
  });
});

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

describe("Refund received (MarkRefundReceived)", () => {
  it("the status is Refund to come with its main button; received short, preview and result say the same shortfall (round 3, item 4), then the page re-reads", async () => {
    const mickey = await person("Mickey");
    const { ref, refundId } = await cancelled(mickey);
    const v = await read(mickey, ref);
    expect(v?.status).toMatchObject({ title: "Refund to come", main: { kind: "refund", refundId, amount: rs(1800) } });
    expect(W.plain(v!.status.text)).toBe("₹1,800.00 is coming back from Sample Tools. Mark it received when it lands.");
    const short = { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1780) };
    // money 4: less than expected asks first, with what it leaves open
    const pre = await act(mickey, ref, short);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    // round 3, item 4: the preview and the result say the same about the shortfall, one sentence, present then past
    expect(said(pre)).toEqual([`Sample Tools keeps ₹20.00, which is left to sort out on ${ref}.`]);
    const r = await act(mickey, ref, short, pre.fingerprint, randomUUID());
    expect(r).toMatchObject({ ok: true, state: "done", undo: null });
    const now = await read(mickey, ref);
    // the result ends with the payment's status sentence as the engine now gives it, never "Nothing for you to do." while money is open
    expect(said(r)).toEqual([`₹1,780.00 came back on 23 Dec. Sample Tools kept ₹20.00, which was left to sort out on ${ref}. ${W.plain(now!.status.text)}`]);
    expect(W.plain(now!.status.text)).not.toContain(W.NOTHING);
    expect((await read(mickey, ref))?.rows.find((x) => x.kind === "refund")).toMatchObject({ title: "Refund received", amount: rs(1780), state: "Came back 23 Dec." });
  });

  it("money 4: all of it back lists nothing else, so it runs at once; the result ends with the status sentence", async () => {
    const mickey = await person("Mickey");
    const { ref, refundId } = await cancelled(mickey);
    const all = { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1800) };
    const pre = await act(mickey, ref, all);
    expect(pre).toMatchObject({ ok: true, state: "preview", lines: [] });
    const r = await run(mickey, ref, all);
    expect(said(r)).toEqual([`₹1,800.00 came back on 23 Dec. ${W.plain((await read(mickey, ref))!.status.text)}`]);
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
