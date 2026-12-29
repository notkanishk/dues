import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { eq } from "drizzle-orm";
import { bills, claimants, claims, documents } from "@/src/db/schema";
import * as W from "@/app/_home/words";
import * as W2 from "./words";
import type { ExpenseRead } from "@/app/_home/view";
import { addBill, pageLines, payAct } from "./act";
import { PgBoss } from "pg-boss";
import { createIntakeQueues, INTAKE_QUEUE, sendIntake } from "@/src/intake/jobs";
import { paperlessHttp } from "@/src/paperless/http";
import { fixture, fixtureServer, library, type Route, servers } from "@/test/paperless-fake";
import { documentProblems } from "@/src/db/schema";
import { MAX_BILL_BYTES } from "./bill-file";
import { nameFor, undoKeepWhich } from "@/app/_home/act";
import { moveTargets, partSources, readPayment, screenshotOf } from "./load";
import { editCommand } from "./payment";
import { parseAmount } from "@/src/money/money";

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
const said = (r: Awaited<ReturnType<typeof act>>): string[] => (r.ok ? r.lines.map(W.plain) : [JSON.stringify(r)]);
/** The page's next step for a Solder wire payment whose bill is to come: how results end while it is still needed. */
const billStep = (rupees: number) => `₹${rupees.toLocaleString("en-IN")}.00 for Solder wire, paid 8 days ago. Add the bill.`;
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
afterAll(async () => {
  await boss?.stop({ graceful: false });
  await pool.end();
});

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
    expect(said(back)).toEqual([`${ref} is back as it was. ₹2,770.00 for Solder wire, paid 8 days ago. Add the bill.`]);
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
    expect(done.ok && done.state === "done" && done.lines.map(W.plain)).toEqual(["Payment changed.", "What you paid: ₹2,770.00 to ₹3,000.00.", "The bill to come changed to ₹3,000.00.", billStep(3000)]);
    expect((await read(mickey, ref))?.amount).toEqual(rs(3000));
    const again = await run(mickey, ref, edit, key);
    expect(again).toEqual(done); // the words of what ran, never recomputed ("now waits for ₹0.00 more")
    expect((await read(mickey, ref))?.amount).toEqual(rs(3000));
  });
});

describe("Edit on a payment with parts (parts fix round 1, P1)", () => {
  it("the sheet holds the first part: a typo there fixed changes only it, the added part stays, the total counts each once", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 2770);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(1000), paidOn: "2026-12-19", paymentMethodId: null }));
    const v = await read(mickey, ref);
    expect(v?.amount).toEqual(rs(3770));
    expect(v?.edit.amount).toEqual(rs(2770)); // the first part, never the whole total
    const e = v!.edit;
    const draft = { amount: "2,700.00", to: e.payee, on: e.paidOn, whatFor: e.whatFor, methodId: e.methodId, fundId: e.fundId, purposeOff: false, kind: e.kind, by: " me", other: "" };
    const command = editCommand(v!, draft, parseAmount(draft.amount));
    expect(command).toEqual({ type: "CorrectExpense", expenseId: id, amount: rs(2700) });
    expect(await run(mickey, ref, command)).toMatchObject({ ok: true, state: "done" });
    const after = await books.expense(mickey, id);
    expect(after.ok && after.expense.amount).toEqual(rs(3700));
    expect(after.ok && after.expense.parts.map((p) => p.amount)).toEqual([rs(2700), rs(1000)]);
  });
});

describe("Edit: Kind and Ordered by (SPEC-people §1, §2)", () => {
  const draftOf = (v: NonNullable<Awaited<ReturnType<typeof read>>>) => {
    const e = v.edit;
    return { amount: amountOf(e.amount), to: e.payee, on: e.paidOn, whatFor: e.whatFor, methodId: e.methodId, fundId: e.fundId, purposeOff: false, kind: e.kind, by: " me", other: "" };
  };
  const amountOf = (m: { paise: number } | null) => (m ? (m.paise / 100).toFixed(2) : "");

  it("Someone else ordered it: the preview says a new name joins, and Details shows Ordered by them", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const courage = `Courage ${randomUUID().slice(0, 8)}`;
    const v = (await read(mickey, ref))!;
    expect(v.details.some((d) => d.label === W2.DETAIL.orderedBy)).toBe(false); // Me: not shown
    const draft = { ...draftOf(v), by: " someone", other: courage };
    const command = editCommand(v, draft, parseAmount(draft.amount));
    expect(command).toEqual({ type: "CorrectExpense", expenseId: id, orderedBy: courage });
    const p = await act(mickey, ref, command, undefined, randomUUID());
    expect(said(p)).toEqual([`${courage} joins the names everyone can pick.`]);
    expect(await run(mickey, ref, command)).toMatchObject({ ok: true, state: "done" });
    expect((await read(mickey, ref))!.details).toContainEqual({ label: "Ordered by", value: courage });
  }, 30_000);

  it("the Edit sheet corrects a wrong answer: Paying someone back makes it a Payback, and Ordered by is not sent", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const v = (await read(mickey, ref))!;
    expect(v.edit.kind).toBe("shop");
    const draft = { ...draftOf(v), kind: "payback" as const, by: " someone", other: "Ignored" };
    expect(editCommand(v, draft, parseAmount(draft.amount))).toEqual({ type: "CorrectExpense", expenseId: id, kind: "payback" });
  });
});

describe("Edit: a Kind answer on the other payments to that person (fix round 1, 4)", () => {
  it("the preview lists each other payment by its number with what changes and says there is no Undo; the result says how one goes back", async () => {
    const mickey = await person("Mickey");
    const daisy = `Daisy ${randomUUID().slice(0, 8)}`;
    const shot = async (rupees: number) => {
      const r = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: Math.floor(Math.random() * 1e9), read: { type: "payment", amount: rs(rupees), paidOn: "2026-12-15", payee: daisy, payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() }, payeeIsPerson: true }));
      const e = r.events.find((x) => x.type === "ExpenseLogged");
      if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
      const x = await books.expense(mickey, e.expenseId);
      if (!x.ok) throw new Error("expected the payment");
      return { id: e.expenseId, ref: x.expense.reference };
    };
    const [first, other] = [await shot(300), await shot(400)];
    const command = { type: "CorrectExpense", expenseId: first.id, kind: "service" };
    const p = await act(mickey, first.ref, command, undefined, randomUUID());
    expect(said(p)).toEqual([`From now on, Dues treats payments to ${daisy} as a service.`, `${other.ref} to ${daisy} changes from Shop to Service.`, W.NO_UNDO]);
    const done = await run(mickey, first.ref, command);
    expect(said(done)).toContain(W.CHANGE_BACK);
    expect(said(done)).toContain(`${other.ref} to ${daisy} changed from Shop to Service.`);
  }, 30_000);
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
        expect(said(done)).toEqual(["Payment changed.", `What you paid: ₹2,770.00 to ₹${shown}.00.`, `The bill to come changed to ₹${shown}.00.`, billStep(to)]);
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
    expect(said(done)).toEqual(["Payment changed.", "What you paid: ₹5,000.00 to ₹4,000.00.", "₹2,000.00 claimed with no bill on your next claim changed to ₹1,000.00.", billStep(3000)]);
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

describe("r2 item 3: a bill reopened and raised in one step waits for its new amount, never its old one again", () => {
  it("the payment's page sees the whole step", () => {
    const refs: W.Refs = { bill: (b) => (b === "n-9" ? "B-77" : null), expense: (e) => ({ "e-1": "E-31", "e-2": "E-40" })[e] ?? null, purpose: () => null, billAmount: () => rs(400) };
    const events = [
      { type: "ExpectedBillReopened", billId: "n-9", expenseId: "e-2" },
      { type: "ExpectedBillIncreased", billId: "n-9", expenseId: "e-2", amount: rs(600) },
    ] as const;
    const lines = pageLines({ type: "UndoDeleteExpense", expenseId: "e-1" }, events, refs, "now", { id: "e-1", bills: [] }).map(W.plain);
    expect(lines.join(" ")).not.toContain("₹400.00 again");
    expect(lines).toContain("E-40 waits for its bill again.");
    expect(lines.join(" ")).toContain("₹600.00");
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

  it("money 4: all of it back lists nothing else, so it runs at once; the result ends with the next step", async () => {
    const mickey = await person("Mickey");
    const { ref, refundId } = await cancelled(mickey);
    const all = { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1800) };
    const pre = await act(mickey, ref, all);
    expect(pre).toMatchObject({ ok: true, state: "preview", lines: [] });
    const r = await run(mickey, ref, all);
    // r2, item 10: settled, the status adds no next step
    expect(said(r)).toEqual(["₹1,800.00 came back on 23 Dec. Nothing for you to do."]);
  });

  it("own only: a refund that is not on the payment in the address is refused", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const theirs = await cancelled(mickey);
    const mine = await paid(minnie);
    expect(await run(minnie, mine.ref, { type: "MarkRefundReceived", refundId: theirs.refundId, refundedOn: "2026-12-23" })).toEqual({ ok: false });
  });
});

describe("the page's data", () => {
  it("a shop payment whose bill is to come: Needs a bill, Add the bill its main button, the sentence ends Add the bill.", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey, 6400);
    const v = await read(mickey, ref);
    expect(v?.status.title).toBe("Needs a bill");
    expect(v?.status.main).toEqual({ kind: "add" });
    expect(W.plain(v!.status.text)).toBe("₹6,400.00 for Solder wire, paid 8 days ago. Add the bill.");
    expect(v?.details.map((d) => d.label)).toEqual(["Paid on", "Claim from"]);
  });
});

// ---------- Part 2 (brief 23 Dec, payment 2): a bill's More, Claim the shortfall, Close this payment ----------

/** The payment as Books reads it, to compare before and after (Undo restores exactly). */
const state = async (actor: Actor, id: string) => {
  const r = await books.expense(actor, id);
  if (!r.ok) throw new Error("expected the payment");
  return r.expense;
};
const moreOf = async (actor: Actor, ref: string, billId: string) => {
  const row = (await read(actor, ref))?.rows.find((r) => r.kind === "bill" && r.key === billId);
  return row?.kind === "bill" ? row.more.map((m) => m.kind) : null;
};

describe("a bill's More: only what the engine takes for that bill", () => {
  it("a bill to come offers Item cancelled, Refund coming (cancelled) and No more bills coming with its three choices; an arrived bill offers Item returned, Refund coming with both ways to claim, and Move to another payment", async () => {
    const mickey = await person("Mickey");
    const order = await paid(mickey, 2770, "online");
    const toCome = (await state(mickey, order.id)).bills[0]!;
    const v = await read(mickey, order.ref);
    const row = v?.rows.find((r) => r.kind === "bill" && r.key === toCome.id);
    expect(row?.kind === "bill" && row.more).toEqual([
      { kind: "cancel" },
      { kind: "refund", reason: "cancelled", claimAs: [], bill: rs(2770), claimable: toCome.claimable },
      { kind: "noMore", choices: ["refund_coming", "claim_without_bill", "not_claiming"], left: rs(2770), noBill: rs(2770) },
    ]);
    const shop = await billed(mickey, 900);
    expect(await moreOf(mickey, shop.ref, shop.billId)).toEqual(["return", "refund", "move"]); // a shop's bill never becomes its own payment (W4.3); it may move (owner H2)
    const arrived = (await read(mickey, shop.ref))?.rows[0];
    expect(arrived?.kind === "bill" && arrived.more[1]).toMatchObject({ kind: "refund", reason: "partial", claimAs: ["net", "full"] });
  });

  it("no More on a cancelled bill, nor anywhere on a closed payment", async () => {
    const mickey = await person("Mickey");
    const { ref, id } = await cancelled(mickey);
    const gone = (await state(mickey, id)).bills[0]!;
    expect(await moreOf(mickey, ref, gone.id)).toEqual([]);
    const shut = await billed(mickey);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: shut.id, reason: "written_off", refunds: {}, bills: { [shut.billId]: { choice: "drop" } } }));
    expect(await moreOf(mickey, shut.ref, shut.billId)).toEqual([]);
    expect((await read(mickey, shut.ref))?.close).toBeNull();
  });

  it("under ₹10.00 left, No more bills coming offers only Don't claim it", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 1005, "online");
    const toCome = (await state(mickey, id)).bills[0]!;
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: toCome.id, amount: rs(1000), fulfilledOn: "2026-12-16" }));
    const row = (await read(mickey, ref))?.rows.find((r) => r.kind === "bill" && r.key === toCome.id);
    expect(row?.kind === "bill" && row.more.find((m) => m.kind === "noMore")).toEqual({ kind: "noMore", choices: ["not_claiming"], left: rs(5), noBill: null });
  });
});

describe("a bill's More: each step asks first, runs once, and says what ran", () => {
  it("Item cancelled on a bill to come: lists the refund it makes, runs only with Go ahead, says it in the past, no Undo; a retry with its key changes it once", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 1800, "online");
    const billId = (await state(mickey, id)).bills[0]!.id;
    const c = { type: "CancelBill", billId };
    const key = randomUUID();
    const pre = await act(mickey, ref, c, undefined, key);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(said(pre)).toEqual(["The bill to come is cancelled.", "Dues waits for a ₹1,800.00 refund."]);
    expect((await state(mickey, id)).refunds).toEqual([]); // nothing ran before Go ahead
    const done = await act(mickey, ref, c, pre.fingerprint, key);
    expect(done).toMatchObject({ ok: true, state: "done", undo: null });
    // what happened, then the next step on its own line (r2: polish item 1, item 10)
    expect(said(done)).toEqual(["The bill to come was cancelled. Dues now waits for a ₹1,800.00 refund.", "₹1,800.00 is coming back from Sample Tools. Mark it received when it lands."]);
    expect(await run(mickey, ref, c, key)).toEqual(done);
    expect((await state(mickey, id)).refunds).toHaveLength(1);
  });

  it("Item returned on an arrived bill: it is cancelled and its money expected back", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    const pre = await act(mickey, p.ref, { type: "ReturnBill", billId: p.billId });
    expect(said(pre)).toEqual([`${p.billRef} is cancelled.`, "Dues waits for a ₹900.00 refund."]);
    const done = await run(mickey, p.ref, { type: "ReturnBill", billId: p.billId });
    expect(said(done)).toEqual([`${p.billRef} was cancelled. Dues now waits for a ₹900.00 refund.`, expect.any(String)]);
  });

  it("Refund coming on an arrived bill, claimed less the refund: the refund is expected and the bill claims what is left", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 1000);
    const c = { type: "ExpectRefund", billId: p.billId, amount: rs(200), reason: "partial", claimAs: "net" };
    expect(said(await act(mickey, p.ref, c))).toEqual(["Dues waits for a ₹200.00 refund."]);
    await run(mickey, p.ref, c);
    const e = await state(mickey, p.id);
    expect(e.bills[0]).toMatchObject({ amount: rs(1000), claimable: rs(800) });
    expect(e.refunds[0]).toMatchObject({ amount: rs(200), reason: "partial", claimAs: "net", status: "expected" });
    // more than is left of the bill: refused in plain words
    expect(await run(mickey, p.ref, { ...c, amount: rs(5000) })).toEqual({ ok: false, said: "That's more than is left of this bill." });
  });

  it("Refund coming on a bill to come: part of it cancelled, the bill to come waits for the rest", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 1800, "online");
    const billId = (await state(mickey, id)).bills[0]!.id;
    const c = { type: "ExpectRefund", billId, amount: rs(300), reason: "cancelled" };
    const pre = await act(mickey, ref, c);
    // r2, item 7: word sheet #111, never "The bill to come changes to"
    expect(said(pre)).toEqual([`${ref} waits for ₹300.00 less.`, "Dues waits for a ₹300.00 refund."]);
    const done = await run(mickey, ref, c);
    expect((said(done) as string[])[0]).toBe(`${ref} now waits for ₹300.00 less. Dues now waits for a ₹300.00 refund.`);
    const e = await state(mickey, id);
    expect(e.bills[0]).toMatchObject({ amount: rs(1500), status: "expected" });
  });

  it("Make it its own payment: an order's arrived bill becomes a payment of its own, named in the result", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 3000, "online");
    const toCome = (await state(mickey, id)).bills[0]!.id;
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: toCome, amount: rs(1000), fulfilledOn: "2026-12-16" }));
    const arrived = (await state(mickey, id)).bills.find((b) => b.id !== toCome)!;
    expect(await moreOf(mickey, ref, arrived.id)).toContain("detach");
    const pre = await act(mickey, ref, { type: "DetachBill", billId: arrived.id });
    expect(said(pre)).toEqual(["The bill to come changes to ₹3,000.00.", `${arrived.reference} becomes a payment of its own.`]);
    const done = await run(mickey, ref, { type: "DetachBill", billId: arrived.id });
    expect(said(done)).toEqual([expect.stringMatching(new RegExp(`${arrived.reference} became a payment of its own, E-\\d+\\.$`)), expect.any(String)]);
  });
});

describe("No more bills coming (CloseOrder): the leftover goes exactly one place, and Undo restores exactly", () => {
  const cases = [
    ["refund_coming", "Dues waits for a ₹770.00 refund.", (e: ExpenseRead) => [e.refunds.length, e.bills.filter((b) => b.kind === "no_bill").length]],
    ["claim_without_bill", "₹770.00 goes on your next claim with no bill.", (e: ExpenseRead) => [e.refunds.length, e.bills.filter((b) => b.kind === "no_bill").length]],
    ["not_claiming", "₹770.00 of E-", (e: ExpenseRead) => [e.refunds.length, e.bills.filter((b) => b.kind === "no_bill").length]],
  ] as const;
  for (const [choice, line, where] of cases)
    it(`${choice}: one place for the ₹770.00 left, with Undo back to exactly before`, async () => {
      const mickey = await person("Mickey");
      const { id, ref } = await paid(mickey, 2770, "online");
      const toCome = (await state(mickey, id)).bills[0]!.id;
      ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: toCome, amount: rs(2000), fulfilledOn: "2026-12-16" }));
      const before = await state(mickey, id);
      const c = { type: "CloseOrder", billId: toCome, choice };
      const pre = await act(mickey, ref, c);
      if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
      expect(said(pre)).toHaveLength(1);
      expect((said(pre) as string[])[0]).toContain(line);
      const done = await run(mickey, ref, c);
      expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoCloseOrder", billId: toCome } });
      const after = await state(mickey, id);
      // exactly one place: a refund, a no-bill part, or written off, never two
      expect(where(after)).toEqual(choice === "refund_coming" ? [1, 0] : choice === "claim_without_bill" ? [0, 1] : [0, 0]);
      expect(after.openAmount).toEqual(rs(0)); // and nothing left open: the ₹770.00 is counted once
      expect(await act(mickey, ref, { type: "UndoCloseOrder", billId: toCome })).toMatchObject({ ok: true, state: "preview", lines: [] }); // runs at once
      const undone = await run(mickey, ref, { type: "UndoCloseOrder", billId: toCome });
      expect(undone).toMatchObject({ ok: true, state: "done", undo: null });
      expect((said(undone) as string[])[0]).toMatch(/^Undone\./);
      const back = await state(mickey, id);
      expect({ ...back, bills: back.bills.map(({ id: _i, reference: _r, ...b }) => b) }).toEqual({ ...before, bills: before.bills.map(({ id: _i, reference: _r, ...b }) => b) });
    });
});

describe("Claim the shortfall (ClaimRefundShortfall): offered while the engine takes it, once", () => {
  it("a refund back short: the result offers Claim the ₹20.00, the status's main button too; claimed once, with Undo back to before", async () => {
    const mickey = await person("Mickey");
    const { id, ref, refundId } = await cancelled(mickey);
    const got = await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1780) });
    expect(got).toMatchObject({ ok: true, state: "done", short: { refundId, amount: rs(20) } });
    expect((await read(mickey, ref))?.status.main).toEqual({ kind: "short", refundId, amount: rs(20) });
    const before = await state(mickey, id);
    const claim = await run(mickey, ref, { type: "ClaimRefundShortfall", refundId });
    expect(claim).toMatchObject({ ok: true, state: "done", undo: { type: "UndoClaimRefundShortfall", refundId } });
    expect((said(claim) as string[])[0]).toMatch(/^You claim the ₹20\.00 the shop kept, with no bill\./);
    // never twice: not offered now, and a second one is refused
    expect((await read(mickey, ref))?.status.main).toBeNull();
    expect(await run(mickey, ref, { type: "ClaimRefundShortfall", refundId })).toEqual({ ok: false });
    expect((await state(mickey, id)).bills.filter((b) => b.kind === "no_bill" && b.status !== "cancelled")).toHaveLength(1);
    expect(await act(mickey, ref, { type: "UndoClaimRefundShortfall", refundId })).toMatchObject({ ok: true, state: "preview", lines: [] });
    const undone = await run(mickey, ref, { type: "UndoClaimRefundShortfall", refundId });
    expect((said(undone) as string[])[0]).toMatch(/^Undone\. /);
    expect(said(undone)).not.toContain("no longer goes"); // the Undo itself, run at once
    const back = await state(mickey, id);
    expect(back.openAmount).toEqual(before.openAmount);
    expect(back.bills.filter((b) => b.status !== "cancelled" && b.kind === "no_bill")).toEqual([]);
    expect((await read(mickey, ref))?.status.main).toEqual({ kind: "short", refundId, amount: rs(20) });
  });

  it("a refund back in full offers no claim", async () => {
    const mickey = await person("Mickey");
    const { ref, refundId } = await cancelled(mickey);
    const got = await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23" });
    expect(got.ok && got.state === "done" && got.short).toBeUndefined();
  });
});

describe("Close this payment (CloseExpense): every refund and bill answered, the same money once", () => {
  it("the sheet asks what the engine needs: Still claim it only when not the same as another payment; never Move", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    const v = await read(mickey, p.ref);
    expect(v?.close?.written_off?.bills).toEqual([{ billId: p.billId, ref: p.billRef, amount: rs(900), choices: ["keep", "drop"] }]);
    expect(v?.close?.duplicate?.bills[0]?.choices).toEqual(["drop"]);
    expect(await run(mickey, p.ref, { type: "CloseExpense", expenseId: p.id, reason: "duplicate", refunds: {}, bills: { [p.billId]: { choice: "move", toExpenseId: randomUUID() } } })).toEqual({ ok: false });
  });

  it("a refund and a bill left unanswered are refused in plain words; answered, the preview lists what runs and the result says it, closed", async () => {
    const mickey = await person("Mickey");
    const { id, ref, refundId } = await cancelled(mickey);
    const v = await read(mickey, ref);
    expect(v?.close?.written_off?.refunds).toEqual([{ refundId, amount: rs(1800) }]);
    expect(await run(mickey, ref, { type: "CloseExpense", expenseId: id, reason: "written_off", refunds: {} })).toEqual({ ok: false });
    const c = { type: "CloseExpense", expenseId: id, reason: "written_off", refunds: { [refundId]: "written_off" } };
    const pre = await act(mickey, ref, c);
    expect(said(pre)).toEqual(["Dues stops waiting for the ₹1,800.00 refund."]);
    const done = await run(mickey, ref, c);
    expect(said(done)).toEqual([`${ref} was closed.`, "Dues stopped waiting for the ₹1,800.00 refund.", "Nothing for you to do."]);
    expect((await state(mickey, id)).status).toBe("closed");
    expect(done).toMatchObject({ undo: null });
  });

  it("own only: a close naming a refund of another payment is refused", async () => {
    const mickey = await person("Mickey");
    const a = await cancelled(mickey);
    const b = await paid(mickey);
    expect(await run(mickey, b.ref, { type: "CloseExpense", expenseId: b.id, reason: "written_off", refunds: { [a.refundId]: "written_off" } })).toEqual({ ok: false });
  });
});

describe("own only, part 2: a bill or refund command must name this payment's own", () => {
  it("a bill of another payment (another person's, or the person's own other one) is refused", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const theirs = await billed(mickey);
    const other = await billed(minnie);
    const mine = await paid(minnie);
    for (const billId of [theirs.billId, other.billId]) {
      expect(await run(minnie, mine.ref, { type: "ReturnBill", billId })).toEqual({ ok: false });
      expect(await run(minnie, mine.ref, { type: "CloseOrder", billId, choice: "not_claiming" })).toEqual({ ok: false });
    }
    expect((await state(mickey, theirs.id)).bills[0]!.status).not.toBe("cancelled");
  });
});

// ---------- Part 2, fix round 2 (brief 23 Dec, payment 2 r2) ----------

/** The bill on a claim sent to the university (named as the package would, then sent); reimbursed when paid. */
const sent = async (actor: Actor, billId: string, paid = false) => {
  const created = ok(await books.execute(actor, { type: "CreateClaim", billIds: [billId] })).events[0];
  if (created?.type !== "ClaimCreated") throw new Error("expected a claim");
  await db.update(claims).set({ name: `2026/December-${randomUUID().slice(0, 8)}`, nameMonth: "2026-12" }).where(eq(claims.id, created.claimId));
  ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-12-20" }));
  if (paid) ok(await books.execute(actor, { type: "MarkReimbursed", claimId: created.claimId, reimbursedOn: "2026-12-22" }));
  return created.claimId;
};
/** An order: its arrived bill (with its document) and its bill to come for the rest. */
const split = async (actor: Actor, paidRs: number, arrivedRs: number) => {
  const p = await paid(actor, paidRs, "online");
  const toCome = (await state(actor, p.id)).bills[0]!.id;
  ok(await books.execute(actor, { type: "SplitExpectedBill", billId: toCome, amount: rs(arrivedRs), fulfilledOn: "2026-12-16" }));
  const arrived = (await state(actor, p.id)).bills.find((b) => b.id !== toCome)!;
  await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomUUID().slice(0, 8)}`, paperlessId: Math.floor(Math.random() * 1e9) }).where(eq(bills.id, arrived.id));
  return { ...p, toCome, arrived: arrived.id, arrivedRef: arrived.reference };
};

describe("r2 money 1: Undo after No more bills coming only when the server would run it", () => {
  it("the order whose arrived ₹1,000.00 bill is paid back, ₹500.00 to come, Don't claim it: the payment is settled, so no Undo", async () => {
    const mickey = await person("Mickey");
    const o = await split(mickey, 1500, 1000);
    await sent(mickey, o.arrived, true);
    const done = await run(mickey, o.ref, { type: "CloseOrder", billId: o.toCome, choice: "not_claiming" });
    expect(done).toMatchObject({ ok: true, state: "done", undo: null });
    expect((await state(mickey, o.id)).status).toBe("settled");
    // r2, item 10: the settled status adds no next step, so the result ends with the next step only
    expect(said(done)).toEqual([`₹500.00 of ${o.ref} won't be claimed.`, "Nothing for you to do."]);
  });

  it("still open after it: Undo offered, as before", async () => {
    const mickey = await person("Mickey");
    const o = await split(mickey, 1500, 1000);
    expect(await run(mickey, o.ref, { type: "CloseOrder", billId: o.toCome, choice: "not_claiming" })).toMatchObject({ ok: true, undo: { type: "UndoCloseOrder", billId: o.toCome } });
  });
});

describe("r2 money 2: Claim the full bill says what the engine does", () => {
  it("the two chips preview differently: less the refund waits for it; the full bill does not track it", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 1000);
    const net = { type: "ExpectRefund", billId: p.billId, amount: rs(200), reason: "partial", claimAs: "net" };
    const full = { ...net, claimAs: "full" };
    expect(said(await act(mickey, p.ref, net))).toEqual(["Dues waits for a ₹200.00 refund."]);
    expect(said(await act(mickey, p.ref, full))).toEqual(["You claim the whole ₹1,000.00. The ₹200.00 coming back is not tracked by Dues."]);
  });

  it("one chip's fingerprint never runs the other: Claim the full bill under the less-the-refund preview asks again", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 1000);
    const net = { type: "ExpectRefund", billId: p.billId, amount: rs(200), reason: "partial", claimAs: "net" };
    const pre = await act(mickey, p.ref, net);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    expect(await act(mickey, p.ref, { ...net, claimAs: "full" }, pre.fingerprint, randomUUID())).toMatchObject({ ok: true, state: "preview" });
    expect((await state(mickey, p.id)).refunds).toEqual([]);
  });

  it("the fingerprint covers the command: answers whose lines match still never run under another's preview", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    const close = (reason: string) => ({ type: "CloseExpense", expenseId: p.id, reason, refunds: {}, bills: { [p.billId]: { choice: "drop" } } });
    const pre = await act(mickey, p.ref, close("written_off"));
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    const other = await act(mickey, p.ref, close("duplicate"));
    expect(other.ok && other.state === "preview" && other.lines).toEqual(pre.lines);
    expect(await act(mickey, p.ref, close("duplicate"), pre.fingerprint, randomUUID())).toMatchObject({ ok: true, state: "preview" });
    expect((await state(mickey, p.id)).status).toBe("open");
  });

  it("Claim the full bill runs: the result says the same, and the bill still claims all of it", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 1000);
    const done = await run(mickey, p.ref, { type: "ExpectRefund", billId: p.billId, amount: rs(200), reason: "partial", claimAs: "full" });
    expect((said(done) as string[])[0]).toBe("You claim the whole ₹1,000.00. The ₹200.00 coming back is not tracked by Dues.");
    expect((await state(mickey, p.id)).bills[0]).toMatchObject({ claimable: rs(1000) });
  });

  it("a bill on a sent claim offers only the full bill, and says the sent claim already asks for it", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 1000);
    await sent(mickey, p.billId);
    const row = (await read(mickey, p.ref))?.rows[0];
    expect(row?.kind === "bill" && row.more.find((m) => m.kind === "refund")).toMatchObject({ claimAs: ["full"] });
    const full = { type: "ExpectRefund", billId: p.billId, amount: rs(200), reason: "partial", claimAs: "full" };
    expect(said(await act(mickey, p.ref, full))).toEqual(["₹200.00 comes back from the shop. Your sent claim already asks the university for it, so settle it with them outside Dues."]);
  });
});

describe("r2 money 3: No more bills coming says where the money goes", () => {
  it("Refund coming is the whole rest; Claim it with no bill shows what the engine adds, not the rest, where the two differ", async () => {
    const mickey = await person("Mickey");
    const o = await split(mickey, 2770, 2000);
    // its document read ₹200.00 more than the part that arrived: only ₹570.00 of the ₹770.00 is left uncovered
    await db.update(bills).set({ amountPaise: 220000 }).where(eq(bills.id, o.arrived));
    const row = (await read(mickey, o.ref))?.rows.find((r) => r.kind === "bill" && r.key === o.toCome);
    const m = row?.kind === "bill" ? row.more.find((x) => x.kind === "noMore") : undefined;
    expect(m).toMatchObject({ kind: "noMore", left: rs(770), noBill: rs(570) });
    const { NO_MORE } = await import("./words");
    expect(W.plain(NO_MORE.refund.line(rs(770)))).toBe("The rest, ₹770.00, is coming back.");
    expect(W.plain(NO_MORE.claim.line(rs(570)))).toBe("You still paid it. ₹570.00 goes on your next claim with no bill.");
    const pre = await act(mickey, o.ref, { type: "CloseOrder", billId: o.toCome, choice: "claim_without_bill" });
    expect(said(pre)).toEqual(["₹570.00 goes on your next claim with no bill."]);
  });
});

describe("r2 money 4: Close with Still claim it says the payment stays open, and what it writes off", () => {
  it("₹1,000.00 paid, its bill ₹900.00 kept: listed before Close payment and said in the past after, never Payment changed.", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 1000);
    await db.update(bills).set({ amountPaise: 90000 }).where(eq(bills.id, p.billId));
    const c = { type: "CloseExpense", expenseId: p.id, reason: "written_off", refunds: {}, bills: { [p.billId]: { choice: "keep" } } };
    expect(said(await act(mickey, p.ref, c))).toEqual([`${p.ref} stays open for ${p.billRef}.`, `₹100.00 of ${p.ref} won't be claimed.`]);
    const done = await run(mickey, p.ref, c);
    const lines = said(done) as string[];
    expect(lines.slice(0, 2)).toEqual([`${p.ref} stayed open for ${p.billRef}.`, `₹100.00 of ${p.ref} won't be claimed.`]);
    expect(lines).toHaveLength(3);
    expect(lines.join(" ")).not.toContain("Payment changed.");
    expect((await state(mickey, p.id)).status).toBe("open");
  });

  it("answers that change nothing preview nothing (the sheet sends nothing and says Nothing changes.)", async () => {
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    const c = { type: "CloseExpense", expenseId: p.id, reason: "written_off", refunds: {}, bills: { [p.billId]: { choice: "keep" } } };
    expect(await act(mickey, p.ref, c)).toMatchObject({ ok: true, state: "preview", lines: [] });
  });
});

describe("r2 spec 8: each Close refusal in its own sentence", () => {
  const close = (p: { id: string; billId: string }, reason: string, choice: string) => ({ type: "CloseExpense", expenseId: p.id, reason, refunds: {}, bills: { [p.billId]: { choice } } });
  it("a bill that can't be kept (the same as another payment)", async () => {
    const { CLOSE } = await import("./words");
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    expect(await run(mickey, p.ref, close(p, "duplicate", "keep"))).toEqual({ ok: false, said: CLOSE.cantKeep(p.billRef) });
  });
  it("a bill that can't be left on a claim (it is on none sent)", async () => {
    const { CLOSE } = await import("./words");
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    expect(await run(mickey, p.ref, close(p, "written_off", "leave"))).toEqual({ ok: false, said: CLOSE.cantLeave(p.billRef) });
  });
  it("too much kept: the bill comes to more than what you paid", async () => {
    const { CLOSE } = await import("./words");
    const mickey = await person("Mickey");
    const p = await billed(mickey, 900);
    await db.update(bills).set({ amountPaise: 100000 }).where(eq(bills.id, p.billId));
    expect(await run(mickey, p.ref, close(p, "written_off", "keep"))).toEqual({ ok: false, said: CLOSE.tooMuch });
  });
  it("the three sentences differ", async () => {
    const { CLOSE } = await import("./words");
    expect(new Set([CLOSE.cantKeep("B-1"), CLOSE.cantLeave("B-1"), CLOSE.tooMuch]).size).toBe(3);
  });
});

describe("r2 money 5: the page's guard refuses every part-2 command on a closed, settled or deleted payment before the engine is asked", () => {
  /** Books that fail the test if the engine is asked anything after the payment is read. */
  const sealed = { ...books, preview: async () => { throw new Error("asked the engine"); }, previewAll: async () => { throw new Error("asked the engine"); }, executeAll: async () => { throw new Error("ran"); } };
  const commands = (p: { id: string; billId: string; refundId: string }) => [
    { type: "CancelBill", billId: p.billId },
    { type: "ReturnBill", billId: p.billId },
    { type: "ExpectRefund", billId: p.billId, amount: rs(1) },
    { type: "DetachBill", billId: p.billId },
    { type: "CloseOrder", billId: p.billId, choice: "not_claiming" },
    { type: "UndoCloseOrder", billId: p.billId },
    { type: "ClaimRefundShortfall", refundId: p.refundId },
    { type: "UndoClaimRefundShortfall", refundId: p.refundId },
    { type: "CloseExpense", expenseId: p.id, reason: "written_off", refunds: {} },
  ];
  for (const how of ["closed", "settled", "deleted"] as const)
    it(`${how}: every part-2 command refused`, async () => {
      const mickey = await person("Mickey");
      const c = await cancelled(mickey);
      const p = { ...c, billId: (await state(mickey, c.id)).bills[0]!.id };
      if (how === "closed") ok(await books.execute(mickey, { type: "CloseExpense", expenseId: p.id, reason: "written_off", refunds: { [p.refundId]: "written_off" } }));
      if (how === "settled") ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: p.refundId, refundedOn: "2026-12-23" }));
      if (how === "deleted") ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: p.id }));
      if (how !== "deleted") expect((await state(mickey, p.id)).status).toBe(how);
      for (const command of commands(p)) expect(await payAct(sealed, mickey, ctx, p.ref, command)).toEqual({ ok: false });
    });
});

describe("r2 money 5: Claim the shortfall is retry-safe", () => {
  it("a second press after a lost answer, with the same key, claims once and says the same", async () => {
    const mickey = await person("Mickey");
    const { id, ref, refundId } = await cancelled(mickey);
    await run(mickey, ref, { type: "MarkRefundReceived", refundId, refundedOn: "2026-12-23", amount: rs(1780) });
    const key = randomUUID();
    const first = await run(mickey, ref, { type: "ClaimRefundShortfall", refundId }, key);
    expect(first).toMatchObject({ ok: true, state: "done" });
    expect(await run(mickey, ref, { type: "ClaimRefundShortfall", refundId }, key)).toEqual(first);
    expect((await state(mickey, id)).bills.filter((b) => b.kind === "no_bill" && b.status !== "cancelled")).toHaveLength(1);
  });
});

// ---------- Pay buttons (owner H3/H4/PS10, 28 Dec): three Home questions answered on the payment's page ----------

/** Two shop payments of the person's, one amount on one day to one shop: a Possible duplicate on the newer one's bill. */
const twice = async (actor: Actor) => {
  const rupees = 100_000 + Math.floor(Math.random() * 1e6);
  const [first, second] = [await paid(actor, rupees), await paid(actor, rupees)];
  const [a, b] = [(await state(actor, first.id)).bills[0]!, (await state(actor, second.id)).bills[0]!];
  const items = await books.items(actor, NOW);
  const dup = items.ok ? items.items.find((i) => i.rule === "possible_duplicate") : undefined;
  if (dup?.rule !== "possible_duplicate") throw new Error("expected a possible duplicate");
  const [mine, other] = dup.billId === a.id ? [{ ...first, billId: a.id }, { ...second, billId: b.id }] : [{ ...second, billId: b.id }, { ...first, billId: a.id }];
  return { mine, other, rupees };
};
/** One invoice two people each hold on a payment of their own, neither said to be a payback: each one's payment and bill. */
const sharedInvoice = async (one: Actor, two: Actor, rupees = 6000) => {
  const billNo = `ST-${randomUUID().slice(0, 8)}`;
  const hold = async (actor: Actor) => {
    const p = await paid(actor, rupees);
    const bill = (await state(actor, p.id)).bills[0]!;
    await db.update(bills).set({ kind: "invoice", billNo, amountPaise: rupees * 100, paperlessId: 7, fulfilledOn: "2026-12-15" }).where(eq(bills.id, bill.id));
    return { ...p, billId: bill.id, billRef: bill.reference };
  };
  return [await hold(one), await hold(two)] as const;
};

describe("Same bill twice? (KeepWhich): kept on this page, Undo from here", () => {
  it("keeping this payment lists what moves and closes first, runs on Go ahead, says it in the past, and Undo restores both exactly", async () => {
    const mickey = await person("Mickey");
    const { mine, other } = await twice(mickey);
    const [before, otherBefore] = [await state(mickey, mine.id), await state(mickey, other.id)];
    const keep = { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: mine.billId };
    const pre = await act(mickey, mine.ref, keep);
    expect(pre.ok && pre.state === "preview" && pre.lines.map(W.plain)).toEqual([`${other.ref} is closed as the same payment as ${mine.ref}.`]);
    const done = await run(mickey, mine.ref, keep);
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoKeepWhich", expenseId: other.id } });
    expect(said(done)[0]).toBe(`${other.ref} was closed as the same payment as ${mine.ref}.`);
    expect((await state(mickey, other.id)).status).toBe("closed");
    const back = await run(mickey, mine.ref, { type: "UndoKeepWhich", expenseId: other.id });
    expect(back).toMatchObject({ ok: true, state: "done", undo: null });
    expect(said(back)[0]).toMatch(/^Undone\./);
    expect([await state(mickey, mine.id), await state(mickey, other.id)]).toEqual([before, otherBefore]);
  });

  it("keeping the other one closes this payment; its Undo still runs from this (closed) page", async () => {
    const mickey = await person("Mickey");
    const { mine, other } = await twice(mickey);
    const done = await run(mickey, mine.ref, { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: other.billId });
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoKeepWhich", expenseId: mine.id } });
    expect((await state(mickey, mine.id)).status).toBe("closed");
    expect(await run(mickey, mine.ref, { type: "UndoKeepWhich", expenseId: mine.id })).toMatchObject({ ok: true, state: "done" });
    expect((await state(mickey, mine.id)).status).not.toBe("closed");
  });

  it("refused where the engine refuses it: no warning between them, another person's bill, or an Undo of a pair this payment is not in", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [a, b] = [await billed(mickey, 910), await billed(mickey, 3333)];
    expect(await run(mickey, a.ref, { type: "KeepWhich", billId: a.billId, otherId: b.billId, keep: a.billId })).toEqual({ ok: false });
    const theirs = await billed(dexter, 910);
    expect(await run(mickey, a.ref, { type: "KeepWhich", billId: a.billId, otherId: theirs.billId, keep: theirs.billId })).toEqual({ ok: false });
    const { mine, other } = await twice(mickey);
    ok(await books.execute(mickey, { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: mine.billId }));
    // the Undo is this pair's, named from a payment outside it
    expect(await run(mickey, a.ref, { type: "UndoKeepWhich", expenseId: other.id })).toEqual({ ok: false });
    expect((await state(mickey, other.id)).status).toBe("closed");
  });
});

describe("I paid them back (MarkAsPayback)", () => {
  it("says first that this payment becomes paying them back, runs on Go ahead, says what to do next, with its Undo", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine] = await sharedInvoice(mickey, dexter);
    const mark = { type: "MarkAsPayback", expenseId: mine.id };
    const pre = await act(mickey, mine.ref, mark);
    expect(pre.ok && pre.state === "preview" && pre.lines.map(W.plain).filter((l) => !l.endsWith("joins the names everyone can pick."))).toEqual([`${mine.ref} is marked as you paying them back.`]); // the team list is shared: "joins" only the first time
    const done = await run(mickey, mine.ref, mark);
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoMarkAsPayback", expenseId: mine.id } });
    expect(said(done).map((l) => l.replace("Sample Tools joined the names everyone can pick. ", ""))).toEqual([`${mine.ref} was marked as you paying them back.`, "Next, on Home, ask Dexter to confirm it."]); // shared team list: joined only the first time
    expect((await state(mickey, mine.id)).payback).toBe(true);
  });

  it("refused where the engine refuses it: a bill nobody else has", async () => {
    const mickey = await person("Mickey");
    const alone = await billed(mickey);
    expect(await run(mickey, alone.ref, { type: "MarkAsPayback", expenseId: alone.id })).toEqual({ ok: false });
    expect((await state(mickey, alone.id)).payback).toBe(false);
  });
});

describe("How much of it did you pay? (SetBillShare)", () => {
  it("your part is listed first, runs on Go ahead, and Undo puts it back to none", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine] = await sharedInvoice(mickey, dexter);
    const before = await state(mickey, mine.id);
    const part = { type: "SetBillShare", billId: mine.billId, share: rs(2500) };
    const pre = await act(mickey, mine.ref, part);
    expect(pre.ok && pre.state === "preview" && pre.lines.map(W.plain)).toEqual([`Your part of ${mine.billRef} is ₹2,500.00.`]);
    const done = await run(mickey, mine.ref, part);
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "SetBillShare", billId: mine.billId, share: null } });
    expect(said(done)[0]).toBe(`Your part of ${mine.billRef} is now ₹2,500.00.`);
    expect(await run(mickey, mine.ref, { type: "SetBillShare", billId: mine.billId, share: null })).toMatchObject({ ok: true, state: "done" });
    expect(await state(mickey, mine.id)).toEqual(before);
  });

  it("refused where the engine refuses it, in words: more than is left, the whole bill or more, a bill nobody else has", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine, theirs] = await sharedInvoice(mickey, dexter);
    ok(await books.execute(dexter, { type: "SetBillShare", billId: theirs.billId, share: rs(4000) }));
    expect(await run(mickey, mine.ref, { type: "SetBillShare", billId: mine.billId, share: rs(2500) })).toEqual({ ok: false, said: "That's more than is left of the bill." });
    expect(await run(mickey, mine.ref, { type: "SetBillShare", billId: mine.billId, share: rs(6000) })).toEqual({ ok: false, said: "Your part must be less than the bill, and more than any refund on it." });
    const alone = await billed(mickey);
    expect(await run(mickey, alone.ref, { type: "SetBillShare", billId: alone.billId, share: rs(100) })).toEqual({ ok: false });
  });
});

describe("the page's data: each Home question under its bill, a button only where the engine takes it", () => {
  const askOf = async (actor: Actor, ref: string, billId: string) => {
    const row = (await read(actor, ref))?.rows.find((r) => r.kind === "bill" && r.key === billId);
    return row?.kind === "bill" ? row.ask : undefined;
  };
  const plainAsk = (a: Awaited<ReturnType<typeof askOf>>) => a && { title: a.title, text: W.plain(a.text), answers: a.answers.map((x) => [x.label, W.plain(x.line), x.command]), share: a.share };

  it("Same bill twice?: keep this payment or the other, each as the engine takes it", async () => {
    const mickey = await person("Mickey");
    const { mine, other } = await twice(mickey);
    expect(plainAsk(await askOf(mickey, mine.ref, mine.billId))).toEqual({
      title: "Same bill twice?",
      text: `${(await state(mickey, mine.id)).bills[0]!.reference} looks like ${(await state(mickey, other.id)).bills[0]!.reference}. If they are one bill, keep one payment and the other closes.`,
      answers: [
        ["Keep this payment", `${other.ref} closes as the same payment.`, { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: mine.billId }],
        [`Keep ${other.ref}`, "This payment closes as the same payment.", { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: other.billId }],
        ["Different bills", "Dues won't ask about these two again. There's no Undo for this.", { type: "ResolveDuplicate", billId: mine.billId, otherId: other.billId, as: "different" }],
      ],
      share: false,
    });
    expect(await askOf(mickey, other.ref, other.billId)).toBeNull(); // asked once, where Home opens it
  });

  it("You both have it: I paid Dexter back for it; then, once Dexter says his part, How much of it did you pay? with what is left", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine, theirs] = await sharedInvoice(mickey, dexter);
    expect(plainAsk(await askOf(mickey, mine.ref, mine.billId))).toEqual({
      title: "Dexter has this bill too",
      text: "You both have it, and neither of you has said who paid the other back.",
      answers: [["I paid Dexter back for it", "This payment becomes you paying Dexter back. Then Dexter confirms it.", { type: "MarkAsPayback", expenseId: mine.id }]],
      share: false,
    });
    ok(await books.execute(dexter, { type: "SetBillShare", billId: theirs.billId, share: rs(3500) }));
    expect(plainAsk(await askOf(mickey, mine.ref, mine.billId))).toEqual({ title: "Dexter has this bill too", text: "How much of it did you pay? ₹2,500.00 of the bill is left.", answers: [], share: true });
  });

  it("a bill like both another of yours and someone else's: one question, the one with the most to press (Keep)", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const rupees = 100_000 + Math.floor(Math.random() * 1e6);
    await paid(dexter, rupees);
    const [first, second] = [await paid(mickey, rupees), await paid(mickey, rupees)];
    const asks = await Promise.all([first, second].map(async (p) => askOf(mickey, p.ref, (await state(mickey, p.id)).bills[0]!.id)));
    const kept = asks.filter((a) => a?.answers.some((x) => x.label.startsWith("Keep")));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.answers.map((x) => x.label)).toContain("Keep this payment");
  });

  it("a bill with no question has none", async () => {
    const mickey = await person("Mickey");
    const alone = await billed(mickey, 100_000 + Math.floor(Math.random() * 1e6)); // an amount nobody else has
    expect(await askOf(mickey, alone.ref, alone.billId)).toBeNull();
  });
});

// ---------- Fix round 1 (28 Dec r2) ----------

describe("r2 1, 28 Dec: Different bills, on your own pair or one with another person's bill, never asked again, no Undo", () => {
  const askOf = async (actor: Actor, ref: string, billId: string) => {
    const row = (await read(actor, ref))?.rows.find((r) => r.kind === "bill" && r.key === billId);
    return row?.kind === "bill" ? row.ask : undefined;
  };
  const DIFFERENT = ["Different bills", "Dues won't ask about these two again. There's no Undo for this."];

  it("your own pair: offered beside Keep, said first, runs on Go ahead, said in the past, and the question goes", async () => {
    const mickey = await person("Mickey");
    const { mine, other, rupees } = await twice(mickey);
    const c = { type: "ResolveDuplicate", billId: mine.billId, otherId: other.billId, as: "different" };
    const ask = await askOf(mickey, mine.ref, mine.billId);
    expect(ask?.answers.map((x) => [x.label, W.plain(x.line)])).toContainEqual(DIFFERENT);
    expect(ask?.answers.find((x) => x.label === DIFFERENT[0])?.command).toEqual(c);
    const pre = await act(mickey, mine.ref, c);
    expect(pre.ok && pre.state === "preview" && pre.lines.map(W.plain)).toEqual([DIFFERENT[1]]);
    const done = await run(mickey, mine.ref, c);
    expect(done).toMatchObject({ ok: true, state: "done", undo: null });
    expect(said(done)).toEqual(["You said these are different bills. Dues won't ask about them again.", billStep(rupees)]);
    expect(await askOf(mickey, mine.ref, mine.billId)).toBeNull();
  }, 15_000); // two page reads and a run: past CI's 5 s default on a loaded runner

  /** A bill of Minnie's and one of Mickey's, one amount on one day to one shop: Mickey's payment, bill and Minnie's bill. */
  const across = async (mickey: Actor, minnie: Actor) => {
    const rupees = 100_000 + Math.floor(Math.random() * 1e6);
    const theirs = await billOf(minnie, rupees);
    return { mine: await billOf(mickey, rupees), theirs, rupees };
  };
  /** A payment of the person's and its bill (a shop's, to come). */
  const billOf = async (actor: Actor, rupees: number) => {
    const p = await paid(actor, rupees);
    return { ...p, billId: (await state(actor, p.id)).bills[0]!.id };
  };
  /** The bill on a claim its owner sent: already claimed. */
  const claimed = async (actor: Actor, billId: string) => {
    await db.update(bills).set({ kind: "informal", paperlessId: Math.floor(Math.random() * 1e9) }).where(eq(bills.id, billId));
    await sent(actor, billId);
  };
  const differentOf = (billId: string, otherId: string) => ({ type: "ResolveDuplicate", billId, otherId, as: "different" }) as const;
  const CLAIMED_NOW = "The other bill was claimed just now, so Dues can't take Different bills here. Ask an admin if these are different bills.";

  it("28 Dec: a pair with another person's bill offers Different bills; the preview says she is told, the result the same in the past", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { mine, theirs, rupees } = await across(mickey, minnie);
    const c = { type: "ResolveDuplicate", billId: mine.billId, otherId: theirs.billId, as: "different" };
    const ask = await askOf(mickey, mine.ref, mine.billId);
    expect(W.plain(ask!.text)).toMatch(/^Minnie has a bill like B-\d+\.$/);
    expect(ask?.answers.map((x) => [x.label, W.plain(x.line), x.command])).toEqual([[...DIFFERENT, c]]);
    const pre = await act(mickey, mine.ref, c);
    expect(pre.ok && pre.state === "preview" && pre.lines.map(W.plain)).toEqual(["Minnie's warning about this pair goes away too, and Minnie is told.", DIFFERENT[1]]);
    const done = await run(mickey, mine.ref, c);
    expect(done).toMatchObject({ ok: true, state: "done", undo: null });
    expect(said(done)).toEqual(["You said these are different bills. Dues won't ask about them again.", "Minnie's warning about this pair went away too, and Minnie was told.", billStep(rupees)]);
    expect(await askOf(mickey, mine.ref, mine.billId)).toBeNull();
    expect(await askOf(minnie, theirs.ref, theirs.billId)).toBeNull(); // her warning went too
  }, 30_000);

  it("28 Dec: Minnie is told, on Home under Done for you, until she says OK; Mickey is not", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { mine, theirs } = await across(mickey, minnie);
    ok(await books.execute(mickey, differentOf(mine.billId, theirs.billId)));
    const ref = (await state(minnie, theirs.id)).bills[0]!.reference;
    const told = await books.notices(minnie);
    expect(told.ok && told.notices).toEqual([
      { notice: "said_different", title: "Different bills", text: `Mickey said your bill ${ref} and a bill of theirs are different bills. Dues stopped asking about them. If they are the same, tell an admin.`, billId: theirs.billId, expenseId: theirs.id, reference: ref, pair: expect.any(String) },
    ]);
    expect(JSON.stringify(told)).not.toContain(mine.billId); // Mickey by name only (PB4)
    const mickeys = await books.notices(mickey);
    expect(mickeys.ok && mickeys.notices).toEqual([]);
    const pair = told.ok && told.notices[0]?.notice === "said_different" ? told.notices[0].pair : "";
    ok(await books.execute(minnie, { type: "AcknowledgeNotice", billId: theirs.billId, pair }));
    const after = await books.notices(minnie);
    expect(after.ok && after.notices).toEqual([]);
    expect(await books.execute(minnie, { type: "AcknowledgeNotice", billId: theirs.billId, pair })).toMatchObject({ ok: false }); // said once
  }, 30_000);

  it("r2 1: two people say Different on one bill of Minnie's: one Notice each, naming its own sayer; OK clears that one only", async () => {
    const [mickey, minnie, donald] = [await person("Mickey"), await person("Minnie"), await person("Donald")];
    const rupees = 100_000 + Math.floor(Math.random() * 1e6);
    const b1 = await billOf(minnie, rupees);
    const [m1, d1] = [await billOf(mickey, rupees), await billOf(donald, rupees)];
    ok(await books.execute(mickey, differentOf(m1.billId, b1.billId)));
    ok(await books.execute(donald, differentOf(d1.billId, b1.billId)));
    const read = async () => {
      const r = await books.notices(minnie);
      return r.ok ? r.notices.flatMap((n) => (n.notice === "said_different" ? [n] : [])) : [];
    };
    const told = await read();
    expect(told.map((n) => n.text.split(" ")[0]).sort()).toEqual(["Donald", "Mickey"]);
    const mickeys = told.find((n) => n.text.startsWith("Mickey"))!;
    ok(await books.execute(minnie, { type: "AcknowledgeNotice", billId: b1.billId, pair: mickeys.pair }));
    expect((await read()).map((n) => n.text.split(" ")[0])).toEqual(["Donald"]); // Donald's still stands
    expect(await books.execute(minnie, { type: "AcknowledgeNotice", billId: b1.billId, pair: mickeys.pair })).toMatchObject({ ok: false });
  }, 30_000);

  it("r2 2: Minnie sends her bill on a claim, and her OK still clears the Notice", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { mine, theirs } = await across(mickey, minnie);
    ok(await books.execute(mickey, differentOf(mine.billId, theirs.billId)));
    await claimed(minnie, theirs.billId);
    const told = await books.notices(minnie);
    const n = told.ok ? told.notices.find((x) => x.notice === "said_different") : undefined;
    expect(n?.notice).toBe("said_different");
    ok(await books.execute(minnie, { type: "AcknowledgeNotice", billId: theirs.billId, pair: n?.notice === "said_different" ? n.pair : "" }));
    const after = await books.notices(minnie);
    expect(after.ok && after.notices).toEqual([]);
  }, 30_000);

  it("r2 3, 6: a retried Different (its answer lost) says what it did, Minnie told included, from what ran", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { mine, theirs, rupees } = await across(mickey, minnie);
    const key = randomUUID();
    const first = await run(mickey, mine.ref, differentOf(mine.billId, theirs.billId), key);
    const again = await run(mickey, mine.ref, differentOf(mine.billId, theirs.billId), key);
    expect(said(again)).toEqual(["You said these are different bills. Dues won't ask about them again.", "Minnie's warning about this pair went away too, and Minnie was told.", billStep(rupees)]);
    expect(again).toEqual(first);
  }, 30_000);

  it("28 Dec: a pair with a bill someone already claimed offers nothing, says to ask an admin (P5a), and the engine refuses Different", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { mine, theirs } = await across(mickey, minnie);
    await claimed(minnie, theirs.billId);
    const ask = await askOf(mickey, mine.ref, mine.billId);
    expect(W.plain(ask!.text)).toMatch(/^Minnie already claimed a bill like B-\d+\. Ask an admin if these are different bills\.$/);
    expect(ask?.answers).toEqual([]);
    expect(await run(mickey, mine.ref, differentOf(mine.billId, theirs.billId))).toEqual({ ok: false, said: CLAIMED_NOW });
    expect(await books.execute(mickey, differentOf(mine.billId, theirs.billId))).toMatchObject({ ok: false, reason: "invalid_transition", detail: "claimed" });
    expect(await askOf(mickey, mine.ref, mine.billId)).toEqual(ask);
  }, 30_000);

  it("r2 4: Minnie sends her bill on a claim between Mickey's preview and his Go ahead: refused, in true words with a next step", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { mine, theirs } = await across(mickey, minnie);
    const c = differentOf(mine.billId, theirs.billId);
    const pre = await act(mickey, mine.ref, c);
    if (!pre.ok || pre.state !== "preview") throw new Error("expected a preview");
    await claimed(minnie, theirs.billId);
    expect(await act(mickey, mine.ref, c, pre.fingerprint, randomUUID())).toEqual({ ok: false, said: CLAIMED_NOW });
    const told = await books.notices(minnie);
    expect(told.ok && told.notices).toEqual([]); // nothing said, nobody told
  }, 30_000);

  it("r2 5: a bill like both a claimed bill and another person's live one: the page asks the one it can answer, as Home says", async () => {
    const [mickey, minnie, donald] = [await person("Mickey"), await person("Minnie"), await person("Donald")];
    const rupees = 100_000 + Math.floor(Math.random() * 1e6);
    const [b1, d1] = [await billOf(minnie, rupees), await billOf(donald, rupees)];
    await claimed(minnie, b1.billId);
    const m1 = await billOf(mickey, rupees);
    const ask = await askOf(mickey, m1.ref, m1.billId);
    expect(W.plain(ask!.text)).toMatch(/^Donald has a bill like B-\d+\.$/);
    expect(ask?.answers.map((x) => x.command)).toEqual([differentOf(m1.billId, d1.billId)]);
  }, 30_000);

  it("own rows only: a pair holding none of your bills is refused, by the page and by the engine", async () => {
    const [mickey, minnie, donald] = [await person("Mickey"), await person("Minnie"), await person("Donald")];
    const { mine } = await across(mickey, minnie);
    const pair = await across(donald, minnie);
    const c = { type: "ResolveDuplicate", billId: pair.mine.billId, otherId: pair.theirs.billId, as: "different" } as const;
    expect(await run(mickey, mine.ref, c)).toEqual({ ok: false });
    expect(await books.execute(mickey, c)).toMatchObject({ ok: false, reason: "not_found" });
    expect(await askOf(donald, pair.mine.ref, pair.mine.billId)).toMatchObject({ answers: [{ label: "Different bills" }] }); // still asked
  }, 30_000);
});

describe("r2 2: I paid them back has its Undo; the next step names them", () => {
  it("Undo after the result clears the mark exactly; refused with its reason while offered", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine] = await sharedInvoice(mickey, dexter);
    const before = await state(mickey, mine.id);
    const done = await run(mickey, mine.ref, { type: "MarkAsPayback", expenseId: mine.id });
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoMarkAsPayback", expenseId: mine.id } });
    expect(said(done).map((l) => l.replace("Sample Tools joined the names everyone can pick. ", ""))).toEqual([`${mine.ref} was marked as you paying them back.`, "Next, on Home, ask Dexter to confirm it."]); // shared team list: joined only the first time
    const back = await run(mickey, mine.ref, { type: "UndoMarkAsPayback", expenseId: mine.id });
    expect(back).toMatchObject({ ok: true, state: "done", undo: null });
    expect(said(back)[0]).toMatch(/^Undone\./);
    expect(await state(mickey, mine.id)).toEqual(before);
    // r4: the Undo names no Orderer; one in the request is refused as invalid, never stored
    expect(await run(mickey, mine.ref, { type: "UndoMarkAsPayback", expenseId: mine.id, ordererId: mine.id })).toEqual({ ok: false });
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: mine.id }));
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine.billId }));
    expect(await run(mickey, mine.ref, { type: "UndoMarkAsPayback", expenseId: mine.id })).toEqual({ ok: false, said: "You asked Dexter to confirm it. Wait for Dexter's answer first." });
  });
});

describe("r3 2: the name in I paid them back's next step and its Undo refusal is the payback bill's, never another bill's on the payment", () => {
  it("never a duplicate warning's holder (nameFor reads payback items only)", async () => {
    const items = [
      { rule: "possible_duplicate", billId: "b-1", expenseId: "e-1", heldBy: "Courage" },
      { rule: "link_as_payback", billId: "b-1", expenseId: "e-1", heldBy: "Dexter", next: "offer" },
    ];
    expect(await nameFor({ items: async () => ({ ok: true, items }) } as never, {} as Actor, "b-1")).toBe("Dexter");
  });

  it("a payment holding B-1 shared with Courage and B-2 shared with Dexter: the Undo refusal names the one asked, Dexter", async () => {
    const [mickey, dexter, courage] = [await person("Mickey"), await person("Dexter"), await person("Courage")];
    const invoice = async (billId: string, billNo: string, rupees: number) => db.update(bills).set({ kind: "invoice", billNo, amountPaise: rupees * 100, paperlessId: 7, fulfilledOn: "2026-12-15" }).where(eq(bills.id, billId));
    const [x, y] = [`ST-${randomUUID().slice(0, 8)}`, `ST-${randomUUID().slice(0, 8)}`];
    // Mickey's order, split in two bills: B-1 (₹4,000, Courage holds it too) and B-2 (₹2,000, Dexter holds it too), asked
    const mine = await paid(mickey, 6000, "online");
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: (await state(mickey, mine.id)).bills[0]!.id, amount: rs(2000), fulfilledOn: "2026-12-15" }));
    const [b2, b1] = [...(await state(mickey, mine.id)).bills].sort((a, b) => a.amount!.paise - b.amount!.paise);
    await invoice(b1!.id, x, 4000);
    await invoice(b2!.id, y, 2000);
    await invoice((await state(courage, (await paid(courage, 4000)).id)).bills[0]!.id, x, 4000);
    await invoice((await state(dexter, (await paid(dexter, 2000)).id)).bills[0]!.id, y, 2000);
    ok(await run(mickey, mine.ref, { type: "MarkAsPayback", expenseId: mine.id }) as never);
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: b2!.id }));
    expect(await run(mickey, mine.ref, { type: "UndoMarkAsPayback", expenseId: mine.id })).toEqual({ ok: false, said: "You asked Dexter to confirm it. Wait for Dexter's answer first." });
  }, 30_000);
});

describe("r3 4: Undo of I paid them back, refused on a payment not marked or closed, says which", () => {
  it("not marked as a payback; then closed", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine] = await sharedInvoice(mickey, dexter);
    const undo = { type: "UndoMarkAsPayback", expenseId: mine.id };
    expect(await run(mickey, mine.ref, undo)).toEqual({ ok: false, said: "This payment isn't marked as you paying them back. Nothing for you to do." });
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: mine.id }));
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: mine.id, reason: "written_off", refunds: {}, bills: { [mine.billId]: { choice: "drop" } } }));
    expect(await run(mickey, mine.ref, undo)).toEqual({ ok: false, said: "This payment is closed, so it stays as you paying them back. Nothing for you to do." });
  }, 30_000);
});

describe("r2 3: a way out is always said", () => {
  const askOf = async (actor: Actor, ref: string, billId: string) => {
    const row = (await read(actor, ref))?.rows.find((r) => r.kind === "bill" && r.key === billId);
    return row?.kind === "bill" ? row.ask : undefined;
  };
  it("(a) the part field shows on a bill with a refund on it", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine, theirs] = await sharedInvoice(mickey, dexter);
    ok(await books.execute(dexter, { type: "SetBillShare", billId: theirs.billId, share: rs(3500) }));
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: mine.billId, amount: rs(100), reason: "partial", claimAs: "net" }));
    expect((await askOf(mickey, mine.ref, mine.billId))?.share).toBe(true);
  });

  it("(b) parts over the bill: the words say to lower yours or ask them, the field stays, no minus amount", async () => {
    const [mickey, dexter] = [await person("Mickey"), await person("Dexter")];
    const [mine, theirs] = await sharedInvoice(mickey, dexter);
    await db.update(bills).set({ sharePaise: 400_000 }).where(eq(bills.id, mine.billId));
    await db.update(bills).set({ sharePaise: 400_000 }).where(eq(bills.id, theirs.billId));
    const ask = await askOf(mickey, mine.ref, mine.billId);
    expect(ask?.share).toBe(true);
    expect(W.plain(ask!.text)).toMatch(/^Your parts add up to more than the bill\. Lower yours, or ask Dexter to lower theirs\./);
    expect(W.plain(ask!.text)).not.toMatch(/-₹|Nothing for you to do/);
  });

  it("(d) Keep refused: the plain reason, and whether keeping the other one works; the question says it too", async () => {
    const mickey = await person("Mickey");
    const { mine, other } = await twice(mickey);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: other.billId, amount: rs(100), reason: "partial", claimAs: "net" }));
    expect(await run(mickey, mine.ref, { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: mine.billId })).toEqual({
      ok: false,
      said: "The other payment can't close as the same payment: it has money back or an amount not claimed on it. Keep the other payment instead.",
    });
    const ask = await askOf(mickey, mine.ref, mine.billId);
    expect(W.plain(ask!.text)).toContain("The other payment can't close as the same payment: it has money back or an amount not claimed on it.");
    expect(ask?.answers.map((x) => x.label)).toEqual([`Keep ${other.ref}`, "Different bills"]);
  });
});

describe("r2 4: a repeated Undo of Same bill twice whose answer was lost says its first result", () => {
  it("same key, same answer, run once", async () => {
    const mickey = await person("Mickey");
    const { mine, other } = await twice(mickey);
    ok(await books.execute(mickey, { type: "KeepWhich", billId: mine.billId, otherId: other.billId, keep: mine.billId }));
    const key = randomUUID();
    const first = await run(mickey, mine.ref, { type: "UndoKeepWhich", expenseId: other.id }, key);
    expect(first).toMatchObject({ ok: true, state: "done" });
    expect(await run(mickey, mine.ref, { type: "UndoKeepWhich", expenseId: other.id }, key)).toEqual(first);
  });
});

describe("r2 5: one may-I rule for the Undo of Same bill twice, Home's and the page's", () => {
  it("offered only when the engine's preview takes it", async () => {
    const closed = [{ type: "ExpenseClosedAsDuplicate", expenseId: "e-9", keptExpenseId: "e-1" }] as never;
    const says = (ok: boolean) => ({ preview: async () => (ok ? { ok: true, events: [] } : { ok: false, reason: "invalid_transition" }) }) as never;
    expect(await undoKeepWhich(says(true), {} as Actor, closed)).toEqual({ type: "UndoKeepWhich", expenseId: "e-9" });
    expect(await undoKeepWhich(says(false), {} as Actor, closed)).toBeNull();
    expect(await undoKeepWhich(says(true), {} as Actor, [])).toBeNull();
  });
});

describe("Move to another payment (owner H2, 28 Dec): MoveBill from a bill's More", () => {
  /** A shop payment of the person's on a given day, its bill still to come (waiting for a bill). */
  const on = async (actor: Actor, paidOn: string, rupees = 500) => {
    const e = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rs(rupees), paidOn, payee: "Duckburg Hardware", whatFor: "Hinges" })).events[0];
    if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
    return { id: e.expenseId, ref: (await state(actor, e.expenseId)).reference };
  };

  it("load: the payments waiting for a bill first, newest first; every other open one apart; never its own, a closed, a deleted or another person's", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const here = await billed(mickey);
    const older = await on(mickey, "2026-12-10");
    const newer = await on(mickey, "2026-12-20", 750);
    const ready = await billed(mickey); // open, its bill has come: not waiting
    const shut = await on(mickey, "2026-12-21");
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: shut.id, reason: "written_off", refunds: {} }));
    const gone = await on(mickey, "2026-12-22");
    ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: gone.id }));
    await on(minnie, "2026-12-22");
    const t = await moveTargets(books, mickey, here.ref);
    expect(t?.waiting.map((x) => x.ref)).toEqual([newer.ref, older.ref]);
    expect(t?.waiting[0]).toEqual({ id: newer.id, ref: newer.ref, amount: rs(750), payee: "Duckburg Hardware", whatFor: "Hinges", paidOn: "2026-12-20" });
    expect(t?.open.map((x) => x.ref)).toEqual([ready.ref]);
    // another person's payment in the address: nothing
    expect(await moveTargets(books, minnie, here.ref)).toBeNull();
  });

  it("act: a bill's More offers it; the move is previewed with what else changes, runs as previewed and offers Undo, which puts back exactly what was", async () => {
    const mickey = await person("Mickey");
    const here = await billed(mickey, 900);
    const there = await on(mickey, "2026-12-20", 900);
    expect(await moreOf(mickey, here.ref, here.billId)).toContain("move");
    const [was, wasThere] = [await state(mickey, here.id), await state(mickey, there.id)];
    const move = { type: "MoveBill", billId: here.billId, toExpenseId: there.id };
    const pre = await act(mickey, here.ref, move);
    expect(pre).toMatchObject({ ok: true, state: "preview" });
    const done = await run(mickey, here.ref, move);
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "MoveBill", billId: here.billId, toExpenseId: here.id } });
    // what it did, in the past and in the preview's order, then the next step
    const kept = "kept the ₹900.00 you paid, now with no bill. Add a bill, or claim it with no bill.";
    expect(said(pre)).toEqual([`${here.billRef} moves to ${there.ref}.`, `${here.ref} ${kept.replace("kept", "keeps")}`]);
    // the kept line already gives the next step: the page's status sentence would only say it again
    expect(said(done)).toEqual([`${here.billRef} moved to ${there.ref}.`, `${here.ref} ${kept}`]);
    expect((await state(mickey, there.id)).bills.some((b) => b.id === here.billId)).toBe(true);
    // Undo from this page, where the bill is no longer: back exactly
    if (!done.ok || done.state !== "done" || !done.undo) throw new Error("expected Undo");
    // the move back is the Undo itself: nothing else to list, so it runs at once
    expect(await act(mickey, here.ref, done.undo)).toMatchObject({ ok: true, state: "preview", lines: [] });
    const back = await run(mickey, here.ref, done.undo);
    expect(back).toMatchObject({ ok: true, state: "done", undo: null });
    // ends with the page's next step, as every result does
    expect(said(back)).toEqual([`Undone. ${here.billRef} is back on ${here.ref}. ${W.plain((await read(mickey, here.ref))!.status.text)}`]);
    expect(await state(mickey, here.id)).toEqual(was);
    expect(await state(mickey, there.id)).toEqual(wasThere);
  });

  // A moved bill is checked again (owner Q6, 29 Dec): said before Go ahead and after, and Undo confirms it again exactly.
  const recheck = (ref: string, past: boolean) => `${ref} ${past ? "went" : "goes"} back to To check: confirm it again before it can be claimed.`;
  const fieldsOf = async (billId: string) => (await db.select({ f: bills.confirmedFields }).from(bills).where(eq(bills.id, billId)))[0]!.f;
  it("a confirmed bill: the move says it goes back to To check, the result the same in the past; Undo puts the confirmations back", async () => {
    const mickey = await person("Mickey");
    const here = await billed(mickey, 900);
    await db.update(bills).set({ confirmedFields: ["total", "date", "billNo", "vendor", "gstin"] }).where(eq(bills.id, here.billId));
    const there = await on(mickey, "2026-12-20", 900);
    const was = await state(mickey, here.id);
    const move = { type: "MoveBill", billId: here.billId, toExpenseId: there.id };
    expect(said(await act(mickey, here.ref, move))).toContain(recheck(here.billRef, false));
    const done = await run(mickey, here.ref, move);
    expect(said(done)).toContain(recheck(here.billRef, true));
    expect(await fieldsOf(here.billId)).toEqual([]);
    if (!done.ok || done.state !== "done" || !done.undo) throw new Error("expected Undo");
    // fix round 1, item 1: the Undo carries the values and file as seen, so it never confirms one unseen
    expect(done.undo).toEqual({ type: "MoveBill", billId: here.billId, toExpenseId: here.id, confirm: ["total", "date", "billNo", "vendor", "gstin"], was: { checksum: null, values: expect.objectContaining({ total: 90000 }) } });
    expect(said(await run(mickey, here.ref, done.undo))).toEqual([`Undone. ${here.billRef} is back on ${here.ref}. Nothing is missing on this payment. Prepare the claim from Home.`]);
    expect(await state(mickey, here.id)).toEqual(was);
    expect(await fieldsOf(here.billId)).toEqual(["total", "date", "billNo", "vendor", "gstin"]);
  });

  it("a confirmed bill on the next claim: it comes off it, said, and there is no Undo (moving back can't put it on that claim again)", async () => {
    const mickey = await person("Mickey");
    const here = await billed(mickey, 900);
    await db.update(bills).set({ confirmedFields: ["total", "date", "billNo", "vendor", "gstin"] }).where(eq(bills.id, here.billId));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [here.billId] }));
    const there = await on(mickey, "2026-12-20", 900);
    const done = await run(mickey, here.ref, { type: "MoveBill", billId: here.billId, toExpenseId: there.id });
    expect(done).toMatchObject({ ok: true, state: "done", undo: null });
    expect(said(done)).toEqual(expect.arrayContaining([`${here.billRef} came off your next claim.`, recheck(here.billRef, true)]));
  });

  // fix round 1, items 1, 3 and 7
  const ALL5 = ["total", "date", "billNo", "vendor", "gstin"];
  const movedAway = async () => {
    const mickey = await person("Mickey");
    const here = await billed(mickey, 900);
    await db.update(bills).set({ confirmedFields: ALL5 }).where(eq(bills.id, here.billId));
    const there = await on(mickey, "2026-12-20", 900);
    const done = await run(mickey, here.ref, { type: "MoveBill", billId: here.billId, toExpenseId: there.id });
    if (!done.ok || done.state !== "done" || !done.undo) throw new Error("expected Undo");
    return { mickey, here, there, undo: done.undo };
  };
  it("Undo refused once the bill changed since the move: said, with the next step, and nothing changes", async () => {
    const { mickey, here, there, undo } = await movedAway();
    await db.update(bills).set({ billNo: "DH-CHANGED" }).where(eq(bills.id, here.billId));
    const wasThere = await state(mickey, there.id);
    expect(await run(mickey, here.ref, undo)).toEqual({ ok: false, said: "This bill changed, or was checked again, after it moved, so Undo can't put it back exactly. Open it on the payment it is on now." });
    expect(await state(mickey, there.id)).toEqual(wasThere);
  });
  it("Undo refused when this payment is now more than the bill: said, with the next step", async () => {
    const { mickey, here, undo } = await movedAway();
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: here.id, amount: rs(1000) }));
    expect(await run(mickey, here.ref, undo)).toEqual({ ok: false, said: "You paid more than this bill, so Undo can't confirm it again by itself. Move it here again from the payment it is on now, then say why you paid more when you check it." });
  });
  it("confirm is taken only as an Undo (a move back here), and never empty", async () => {
    const mickey = await person("Mickey");
    const here = await billed(mickey, 900);
    const there = await on(mickey, "2026-12-20", 900);
    const was = { values: { total: 90000 }, checksum: null };
    expect(await act(mickey, here.ref, { type: "MoveBill", billId: here.billId, toExpenseId: there.id, confirm: ALL5, was })).toEqual({ ok: false });
    expect(await act(mickey, there.ref, { type: "MoveBill", billId: here.billId, toExpenseId: there.id, confirm: [], was })).toEqual({ ok: false });
    expect(await act(mickey, there.ref, { type: "MoveBill", billId: here.billId, toExpenseId: there.id, confirm: ["total"] })).toEqual({ ok: false });
  });
  // fix round 1, item 2: the entry's own bill, on the next claim, comes off it too; both said before and after
  it("onto an entry whose no-bill line is on the next claim: both come off it, said before Go ahead and after", async () => {
    const mickey = await person("Mickey");
    const here = await billed(mickey, 900);
    await db.update(bills).set({ confirmedFields: ALL5 }).where(eq(bills.id, here.billId));
    const there = await on(mickey, "2026-12-20", 900);
    const line = (await state(mickey, there.id)).bills[0]!;
    await db.update(bills).set({ kind: "no_bill", remarks: "No bill (cash)", fulfilledOn: "2026-12-20" }).where(eq(bills.id, line.id));
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [here.billId, line.id] }));
    const move = { type: "MoveBill", billId: here.billId, toExpenseId: there.id };
    const off = (ref: string, past: boolean) => `${ref} ${past ? "came" : "comes"} off your next claim.`;
    expect(said(await act(mickey, here.ref, move))).toEqual(expect.arrayContaining([off(here.billRef, false), off(line.reference, false)]));
    const done = await run(mickey, here.ref, move);
    expect(said(done)).toEqual(expect.arrayContaining([off(here.billRef, true), off(line.reference, true)]));
    expect((await state(mickey, there.id)).bills.find((b) => b.id === line.id)?.status).not.toBe("claimed");
  });
  // fix round 1, item 5: Detach is a move onto a new payment, so it is checked again too, listed
  it("Make it its own payment: a confirmed bill goes back to To check, said before Go ahead", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey, 3000, "online");
    const toCome = (await state(mickey, id)).bills[0]!.id;
    ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: toCome, amount: rs(1000), fulfilledOn: "2026-12-16" }));
    const arrived = (await state(mickey, id)).bills.find((b) => b.id !== toCome)!;
    await db.update(bills).set({ kind: "invoice", billNo: "DH-77", paperlessId: Math.floor(Math.random() * 1e9), confirmedFields: ALL5 }).where(eq(bills.id, arrived.id));
    expect(said(await act(mickey, ref, { type: "DetachBill", billId: arrived.id }))).toContain(recheck(arrived.reference, false));
  });

  it("refusal: a bill with money back on it stays, said plainly with the next step; another's payment, or a move into this one of a bill not its own, changes nothing", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const here = await billed(mickey, 900);
    const there = await on(mickey, "2026-12-20");
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: here.billId, amount: rs(100), reason: "partial" }));
    expect(await run(mickey, here.ref, { type: "MoveBill", billId: here.billId, toExpenseId: there.id })).toEqual({ ok: false, said: W2.MOVE.refundStays });
    const fresh = await billed(mickey, 400);
    const theirs = await on(minnie, "2026-12-20");
    expect(await run(mickey, fresh.ref, { type: "MoveBill", billId: fresh.billId, toExpenseId: theirs.id })).toEqual({ ok: false, said: W2.MOVE.cant });
    // Minnie names her own payment as the target of Mickey's bill: not hers to move
    const hers = await billed(minnie, 400);
    expect(await run(minnie, hers.ref, { type: "MoveBill", billId: fresh.billId, toExpenseId: hers.id })).toEqual({ ok: false });
    expect((await state(mickey, fresh.id)).bills.some((b) => b.id === fresh.billId)).toBe(true);
  });
});

// Payment parts through the page (owner P1, 28 Dec; design D2, D3, section 4 and test 14): preview equals result, the
// refusal words, and Undo exactly. Mickey paid Sample Tools ₹2,770.00 on 15 Dec, and the rest in another go.
describe("payment parts on the page", () => {
  const amounts = async (actor: Actor, id: string) => {
    const r = await books.expense(actor, id);
    if (!r.ok) throw new Error("expected the payment");
    return { amount: r.expense.amount, parts: r.expense.parts.map((p) => [p.amount, p.paidOn, p.paymentMethodId, p.fromExpenseId]), bills: r.expense.bills.map((b) => [b.status, b.amount]) };
  };
  const done = (r: Awaited<ReturnType<typeof act>>) => {
    if (!r.ok || r.state !== "done") throw new Error(`expected done, got ${JSON.stringify(r)}`);
    return r;
  };

  it("Add a part, typed: the preview is what runs, in the past; Undo (RemovePart) puts it back exactly", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const before = await amounts(mickey, id);
    const add = { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" };
    const p = await act(mickey, ref, add);
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual(["This payment is paid in 2 goes.", "What you paid: ₹2,770.00 to ₹5,770.00.", "The bill to come changes to ₹5,770.00."]);
    const r = done(await run(mickey, ref, add));
    expect(r.lines.map(W.plain).slice(0, 3)).toEqual(["₹5,770.00 paid in 2 goes.", "What you paid: ₹2,770.00 to ₹5,770.00.", "The bill to come changed to ₹5,770.00."]);
    expect(r.undo).toEqual({ type: "RemovePart", partId: (await read(mickey, ref))!.parts[1]!.id });
    done(await run(mickey, ref, r.undo));
    expect(await amounts(mickey, id)).toEqual(before);
  });

  it("Add a part from a payment Dues has: it leaves the lists with its bill to come; Undo gives it back, same number", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const other = await paid(mickey, 3000);
    const add = { type: "AddPart", expenseId: id, fromExpenseId: other.id };
    const p = await act(mickey, ref, add);
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual([
      `${other.ref} becomes part of this payment and leaves your lists.`,
      "This payment is paid in 2 goes.",
      "What you paid: ₹2,770.00 to ₹5,770.00.",
      "The bill to come changes to ₹5,770.00.",
      `${other.ref}'s bill to come goes with it.`,
    ]);
    const r = done(await run(mickey, ref, add));
    expect(r.lines.map(W.plain).slice(0, 2)).toEqual(["₹5,770.00 paid in 2 goes.", `${other.ref} became part of this payment and left your lists.`]);
    expect(r.lines.map(W.plain)).toContain(`${other.ref}'s bill to come went with it.`);
    // the joined payment's page says what it is now; its Undo of a Delete is refused in words
    const joined = await readPayment(books, mickey, other.ref, profile, NOW);
    expect(joined?.status.title).toBe(`Part of ${ref}`);
    expect(await run(mickey, other.ref, { type: "UndoDeleteExpense", expenseId: other.id })).toEqual({ ok: false, said: `Can't bring ${other.ref} back here: it is part of ${ref}. Remove that part on ${ref} instead.` });
    done(await run(mickey, ref, r.undo));
    expect((await read(mickey, other.ref))?.amount).toEqual(rs(3000));
    expect((await read(mickey, ref))?.amount).toEqual(rs(2770));
  });

  it("r2 2, 3: a lost-answer Add a part replays its own result (2 goes, not 3); a different Add a part with that key runs", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const key = randomUUID();
    const first = { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" };
    const r = done(await run(mickey, ref, first, key));
    expect(W.plain(r.lines[0]!)).toBe("₹5,770.00 paid in 2 goes.");
    const again = done(await run(mickey, ref, first, key));
    expect(again.lines.map(W.plain)).toEqual(r.lines.map(W.plain));
    expect((await read(mickey, ref))?.amount).toEqual(rs(5770));
    const second = { ...first, amount: rs(1000), paidOn: "2026-12-20" };
    expect(W.plain(done(await run(mickey, ref, second, key)).lines[0]!)).toBe("₹6,770.00 paid in 3 goes.");
    expect((await read(mickey, ref))?.amount).toEqual(rs(6770));
    // one joined from another payment is another ask again
    const other = await paid(mickey, 500);
    expect(W.plain(done(await run(mickey, ref, { type: "AddPart", expenseId: id, fromExpenseId: other.id }, key)).lines[0]!)).toBe("₹7,270.00 paid in 4 goes.");
  });

  it("r2 2: a lost-answer CorrectPart, then another field with that key, says the first save and what was not saved", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" }));
    const partId = (await read(mickey, ref))!.parts[1]!.id!;
    const key = randomUUID();
    done(await run(mickey, ref, { type: "CorrectPart", partId, amount: rs(3200) }, key));
    expect(said(await run(mickey, ref, { type: "CorrectPart", partId, amount: rs(3200), paidOn: "2026-12-20" }, key)).at(-1)).toBe("Your later change to paid on was not saved.");
    expect((await read(mickey, ref))?.parts[1]?.paidOn).toBe("2026-12-19");
  });

  it("a part's sheet: CorrectPart says what you paid, with no Undo; a part of another payment is refused", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" }));
    const partId = (await read(mickey, ref))!.parts[1]!.id!;
    const fix = { type: "CorrectPart", partId, amount: rs(3200) };
    const p = await act(mickey, ref, fix);
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual(["What you paid: ₹5,770.00 to ₹5,970.00.", "The bill to come changes to ₹5,970.00."]);
    const r = done(await run(mickey, ref, fix));
    expect(r.lines.map(W.plain)).toEqual(["Payment changed.", "What you paid: ₹5,770.00 to ₹5,970.00.", "The bill to come changed to ₹5,970.00.", billStep(5970)]);
    expect(r.undo).toBeNull();
    const elsewhere = await paid(mickey);
    expect(await act(mickey, elsewhere.ref, fix)).toEqual({ ok: false });
  });

  it("Remove this part: the preview is what runs; Undo (AddPart with the same facts) puts the money back", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" }));
    const before = await amounts(mickey, id);
    const partId = (await read(mickey, ref))!.parts[1]!.id!;
    const p = await act(mickey, ref, { type: "RemovePart", partId });
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual(["₹3,000.00 paid 19 Dec comes off this payment.", "What you paid: ₹5,770.00 to ₹2,770.00.", "The bill to come changes to ₹2,770.00."]);
    const r = done(await run(mickey, ref, { type: "RemovePart", partId }));
    expect(r.lines.map(W.plain).slice(0, 3)).toEqual(["₹3,000.00 paid 19 Dec came off this payment.", "What you paid: ₹5,770.00 to ₹2,770.00.", "The bill to come changed to ₹2,770.00."]);
    expect(r.undo).toEqual({ type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19", paymentMethodId: null });
    done(await run(mickey, ref, r.undo));
    expect(await amounts(mickey, id)).toEqual(before);
  });

  it("r2 13: Remove a part under a bill that has come: the preview and the result say it will no longer add up", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" }));
    const bill = (await read(mickey, ref))!;
    await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomUUID().slice(0, 8)}`, paperlessId: Math.floor(Math.random() * 1e9), fulfilledOn: "2026-12-19" }).where(eq(bills.expenseId, id));
    expect(bill.amount).toEqual(rs(5770));
    const partId = (await read(mickey, ref))!.parts[1]!.id!;
    const p = await act(mickey, ref, { type: "RemovePart", partId });
    const said = ["₹3,000.00 paid 19 Dec comes off this payment.", "What you paid: ₹5,770.00 to ₹2,770.00.", "It will no longer add up: the bill is ₹3,000.00 more than you paid."];
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual(said);
    const r = done(await run(mickey, ref, { type: "RemovePart", partId }));
    expect(r.lines.map(W.plain).slice(0, 3)).toEqual(["₹3,000.00 paid 19 Dec came off this payment.", "What you paid: ₹5,770.00 to ₹2,770.00.", "It no longer adds up: the bill is ₹3,000.00 more than you paid."]);
  });

  it("Remove a part that was a payment: it is a payment of its own again; Undo joins it again", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const other = await paid(mickey, 3000);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: other.id }));
    const partId = (await read(mickey, ref))!.parts[1]!.id!;
    const p = await act(mickey, ref, { type: "RemovePart", partId });
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toContain(`${other.ref} is a payment of its own again.`);
    const r = done(await run(mickey, ref, { type: "RemovePart", partId }));
    expect(r.undo).toEqual({ type: "AddPart", expenseId: id, fromExpenseId: other.id });
    done(await run(mickey, ref, r.undo));
    expect((await read(mickey, ref))?.amount).toEqual(rs(5770));
  });

  it("Already in Dues?: the person's bare payments within 30 days either side, nearest day first; never another's, nor one holding a bill", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const here = await paid(mickey); // 15 Dec
    const log = async (actor: Actor, paidOn: string) => {
      const e = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rs(500), paidOn, payee: "Sample Tools" })).events[0];
      if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
      return (await books.expense(actor, e.expenseId)).ok ? ((await books.expense(actor, e.expenseId)) as { expense: ExpenseRead }).expense.reference : "";
    };
    const near = await log(mickey, "2026-12-17");
    const nearer = await log(mickey, "2026-12-14");
    await log(mickey, "2026-11-10"); // 35 days before
    await log(minnie, "2026-12-15");
    const held = await billed(mickey); // its bill has its document: not bare
    expect(held.ref).toBeTruthy();
    expect((await partSources(books, mickey, here.ref))?.map((p) => p.ref)).toEqual([nearer, near]);
    expect(await partSources(books, minnie, here.ref)).toBeNull();
  });

  it("a part's Screenshot link: only the person's own payment's own screenshot is served", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie")];
    const { id, ref } = await paid(mickey);
    const { partId } = (ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" })).events.find((x) => x.type === "PartAdded") as { partId: string });
    const paperlessId = Math.floor(Math.random() * 1e9);
    const checksum = "a".repeat(64);
    await db.insert(documents).values({ paperlessId, claimantId: mickey.claimantId, expenseId: id, partId, checksum });
    const images = { pages: async () => ({ mime: "image/png", pages: [{ width: 1, height: 1 }] }), page: async () => ({ bytes: new Uint8Array([1]), mime: "image/png" }) };
    const deps = { books, db, images };
    expect(await screenshotOf(deps, mickey, ref, paperlessId)).toEqual({ bytes: new Uint8Array([1]), mime: "image/png" });
    expect(await screenshotOf(deps, minnie, ref, paperlessId)).toBeNull();
    expect(await screenshotOf(deps, mickey, ref, paperlessId + 1)).toBeNull();
    expect(await screenshotOf(deps, mickey, (await paid(mickey)).ref, paperlessId)).toBeNull();
  });

  it("r3 2: Close and Delete of a payment with a joined part are refused: remove its joined parts first", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    const other = await paid(mickey, 3000);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, fromExpenseId: other.id }));
    expect(await run(mickey, ref, { type: "CloseExpense", expenseId: id, reason: "written_off", refunds: {} })).toEqual({ ok: false, said: `${ref} was paid in 2 goes. Remove its parts first.` });
    // r3 2: Delete is refused the same way, with its own next step; nothing changes
    const del = { type: "DeleteExpense", expenseId: id };
    const no = { ok: false, said: `${ref} was paid in 2 goes. Remove its joined parts first, then delete it.` };
    expect(await act(mickey, ref, del)).toEqual(no);
    expect(await run(mickey, ref, del)).toEqual(no);
    expect((await read(mickey, other.ref))?.status.title).toBe(`Part of ${ref}`);
    expect((await read(mickey, ref))?.amount).toEqual(rs(5770));
  });

  it("r2 10: Delete of a payment with typed parts: they go with it, said before and after; Undo brings them back", async () => {
    const mickey = await person("Mickey");
    const { id, ref } = await paid(mickey);
    ok(await books.execute(mickey, { type: "AddPart", expenseId: id, amount: rs(3000), paidOn: "2026-12-19" }));
    const before = await amounts(mickey, id);
    const p = await act(mickey, ref, { type: "DeleteExpense", expenseId: id });
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual(["Its 2 parts go with it."]);
    const r = done(await run(mickey, ref, { type: "DeleteExpense", expenseId: id }));
    expect(r.lines.map(W.plain)).toEqual([`${ref} was deleted. Its 2 parts went with it. Nothing for you to do.`]);
    done(await run(mickey, ref, r.undo));
    expect(await amounts(mickey, id)).toEqual(before);
  });
});

// ---- Add the bill (owner P2 = A, P3, 28 Dec 2026): the person's file to Paperless, theirs there, then to Intake ----
let boss: PgBoss | undefined;
const queue = async () => {
  if (!boss) {
    boss = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
    await boss.start();
    await createIntakeQueues(boss);
  }
  return boss;
};
const waitingJobs = async (paperlessId: number) => (await (await queue()).findJobs(INTAKE_QUEUE, { data: { paperlessId } })).filter((j) => j.state === "created");
const pdf = (text = randomUUID()) => new File([`%PDF-1.7 made-up bill from Acme Hardware ${text}`], "acme.pdf", { type: "application/pdf" });
const MICKEY_PAPERLESS = "mickey@lab.example.org"; // users.json: user 7, "Mickey@Lab.example.org"
/** A fake Paperless that consumes the upload as document `doc` (or answers the task as given) and serves the handover. */
const paperlessAt = (doc: number, more: Record<string, Route> = {}) => {
  const done = fixture("task-success");
  done.results[0].related_document_ids = [doc];
  const server = fixtureServer({
    ...library,
    "GET /api/users/": { fixture: "users" },
    "GET /api/documents/": { fixture: "empty-list" }, // no document holds this file yet (findByChecksum)
    "POST /api/documents/post_document/": { fixture: "post-document" },
    "GET /api/tasks/": { json: done },
    [`GET /api/documents/${doc}/`]: { json: { ...fixture("document-101"), id: doc, custom_fields: [] } }, // Mickey's (user 7), no Expense ID
    [`PATCH /api/documents/${doc}/`]: { fixture: "document-101" },
    ...more,
  });
  return { ...server, paperless: paperlessHttp({ baseUrl: server.url, token: "test-token-not-real", allowInsecureLocal: true, timeoutMs: 1_000, pollMs: 5, consumeTimeoutMs: 200 }) };
};
const docId = () => 500_000_000 + Math.floor(Math.random() * 1e8);
const add = async (actor: Actor, ref: string, file: File | null, paperless: ReturnType<typeof paperlessAt>["paperless"] | null, email = MICKEY_PAPERLESS) =>
  addBill(books, actor, { profile: { ...profile, email }, now: NOW }, ref, file, { paperless, send: async (id) => sendIntake(await queue(), id) });
/** Paperless's document `doc`, carrying this Expense ID (an upload of this payment's). */
const carrying = (doc: number, ref: string): Route => ({ json: { ...fixture("document-101"), id: doc, custom_fields: [{ field: 2, value: ref }] } });
/** Paperless finds this file (by its checksum) as document `doc`. */
const holding = (doc: number): Route => ({ json: { count: 1, next: null, previous: null, results: [{ id: doc }] } });
const sentWords = (r: Awaited<ReturnType<typeof add>>) => (r.ok ? r.lines.map(W.plain) : [r.said ?? JSON.stringify(r)]);
const noteOf = async (id: number) => (await db.select({ reason: documentProblems.reason, claimantId: documentProblems.claimantId }).from(documentProblems).where(eq(documentProblems.paperlessId, id)))[0];

describe("Add the bill", () => {
  afterAll(() => {
    for (const s of servers.splice(0)) s.stop(true);
  });

  it("sends the file with this payment's Expense ID, makes it the person's in Paperless, and queues its intake once", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const doc = docId();
    const { paperless, seen } = paperlessAt(doc);
    const r = await add(mickey, ref, pdf(), paperless);
    expect(r).toMatchObject({ ok: true, yours: true });
    expect(sentWords(r)).toEqual([W2.ADD_BILL.sent]);
    const post = seen.find((x) => x.path === "/api/documents/post_document/");
    expect(JSON.parse(String(post?.form?.get("custom_fields")))).toEqual({ "2": ref });
    expect((post?.form?.get("document") as File).name).toBe("acme.pdf");
    expect(seen.filter((x) => x.method === "PATCH").map((x) => x.json)).toEqual([{ owner: 7 }]);
    // Paperless's own webhook for the same document adds no second job
    expect(await sendIntake(await queue(), doc)).toBeNull();
    expect(await waitingJobs(doc)).toHaveLength(1);
  });

  it("own only: another's payment, or one not found, sends nothing", async () => {
    const [mickey, minnie] = [await person("Mickey"), await person("Minnie", true)];
    const { ref } = await paid(mickey);
    const { paperless, seen } = paperlessAt(docId());
    expect(await add(minnie, ref, pdf(), paperless)).toEqual({ ok: false });
    expect(await add(mickey, "E-0", pdf(), paperless)).toEqual({ ok: false });
    expect(seen).toEqual([]);
  });

  it("a file too big or of a kind Dues can't read is refused in plain words before anything is sent", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const { paperless, seen } = paperlessAt(docId());
    const big = new File([new Uint8Array(MAX_BILL_BYTES + 1).fill(0x25)], "scan.pdf", { type: "application/pdf" });
    expect(await add(mickey, ref, big, paperless)).toEqual({ ok: false, said: W2.ADD_BILL.tooBig });
    expect(await add(mickey, ref, new File(["MZ not a bill"], "bill.pdf", { type: "application/pdf" }), paperless)).toEqual({ ok: false, said: W2.ADD_BILL.wrongType });
    expect(await add(mickey, ref, null, paperless)).toEqual({ ok: false, said: W2.ADD_BILL.wrongType });
    expect(seen).toEqual([]);
  });

  it("Paperless down or timed out: couldn't send it, nothing kept", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const doc = docId();
    const down = paperlessAt(doc, { "POST /api/documents/post_document/": { status: 503, json: { detail: "down" } } });
    expect(await add(mickey, ref, pdf(), down.paperless)).toEqual({ ok: false, said: W2.ADD_BILL.down });
    const slow = paperlessAt(doc, { "GET /api/tasks/": { fixture: "task-started" } });
    expect(await add(mickey, ref, pdf(), slow.paperless)).toEqual({ ok: false, said: W2.ADD_BILL.down });
    expect(await add(mickey, ref, pdf(), null)).toEqual({ ok: false, said: W2.ADD_BILL.down });
    expect(await waitingJobs(doc)).toEqual([]);
    expect(await noteOf(doc)).toBeUndefined();
  });

  it("a duplicate is never sent twice: Paperless's document number, and the bill and payment when it is the person's own in Dues", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const held = await billed(mickey);
    const [{ paperlessId }] = await db.select({ paperlessId: bills.paperlessId }).from(bills).where(eq(bills.id, held.billId));
    await db.insert(documents).values({ paperlessId: paperlessId!, claimantId: mickey.claimantId, billId: held.billId, createdAt: NOW });
    const dup = (n: number) => {
      const t = fixture("task-duplicate");
      t.results[0].result_data.duplicate_of = n;
      t.results[0].related_document_ids = [n];
      return paperlessAt(n, { "GET /api/tasks/": { json: t } });
    };
    const own = dup(paperlessId!);
    expect(sentWords(await add(mickey, ref, pdf(), own.paperless))).toEqual([W2.ADD_BILL.duplicate(paperlessId!, { bill: held.billRef, payment: held.ref })]);
    // Mickey's in Paperless (its owner), not yet in Dues: its number, his
    const other = docId();
    const elsewhere = dup(other);
    expect(sentWords(await add(mickey, ref, pdf(), elsewhere.paperless))).toEqual([W2.ADD_BILL.duplicate(other, null)]);
    // a colleague's: never its number
    const minnie = await person("Minnie");
    const hers = await paid(minnie);
    const colleagues = dup(other);
    expect(sentWords(await add(minnie, hers.ref, pdf(), colleagues.paperless, "minnie@lab.example.org"))).toEqual([W2.ADD_BILL.notThisPayment]);
    expect(W2.ADD_BILL.notThisPayment).not.toContain(String(other));
    expect([...own.seen, ...elsewhere.seen, ...colleagues.seen].filter((x) => x.method === "PATCH" || x.path === "/api/users/")).toEqual([]);
    expect(await waitingJobs(other)).toEqual([]);
  });

  it("a file Paperless already holds is never uploaded again, also where Paperless keeps duplicates: found by its checksum", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const other = docId();
    const file = pdf();
    const sum = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex");
    const held = paperlessAt(other, { "GET /api/documents/": ({ query }) => ({ json: { count: 1, next: null, previous: null, results: query.get("checksum__iexact") === sum ? [{ id: other }] : [] } }) });
    expect(sentWords(await add(mickey, ref, file, held.paperless, "minnie@lab.example.org"))).toEqual([W2.ADD_BILL.notThisPayment]);
    expect(held.seen.filter((x) => x.method !== "GET")).toEqual([]);
  });

  it("handover refused (403): sent, the person told an admin sorts it, the admin's note names the fix; sending the same file again hands it over", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const doc = docId();
    const refused = paperlessAt(doc, { [`PATCH /api/documents/${doc}/`]: { status: 403, json: { detail: "Insufficient permissions." } } });
    const r = await add(mickey, ref, pdf(), refused.paperless);
    expect(r).toMatchObject({ ok: true, yours: false });
    expect(sentWords(r)).toEqual([W2.ADD_BILL.notYours]);
    expect(await noteOf(doc)).toEqual({ reason: "handover_refused", claimantId: mickey.claimantId });
    expect(await waitingJobs(doc)).toEqual([]);
    // the permission given, the same file again: Paperless says duplicate of that document, and Dues hands it over now
    const t = fixture("task-duplicate");
    t.results[0].result_data.duplicate_of = doc;
    t.results[0].related_document_ids = [doc];
    const again = paperlessAt(doc, { "GET /api/tasks/": { json: t }, [`GET /api/documents/${doc}/`]: carrying(doc, ref) });
    expect(sentWords(await add(mickey, ref, pdf(), again.paperless))).toEqual([W2.ADD_BILL.sent]);
    expect(again.seen.filter((x) => x.method === "PATCH").map((x) => x.json)).toEqual([{ owner: 7 }]);
    expect(await waitingJobs(doc)).toHaveLength(1);
    // someone else sending that file is not handed it: its Expense ID is another payment's
    const minnie = await person("Minnie");
    const hers = await paid(minnie);
    const t2 = fixture("task-duplicate");
    const third = docId();
    t2.results[0].result_data.duplicate_of = third;
    await db.insert(documentProblems).values({ paperlessId: third, reason: "handover_refused", updatedAt: NOW, claimantId: mickey.claimantId });
    const theirs = paperlessAt(third, { "GET /api/tasks/": { json: t2 }, [`GET /api/documents/${third}/`]: carrying(third, ref) });
    expect(sentWords(await add(minnie, hers.ref, pdf(), theirs.paperless, "minnie@lab.example.org"))).toEqual([W2.ADD_BILL.notThisPayment]);
    expect(theirs.seen.filter((x) => x.method === "PATCH")).toEqual([]);
  });

  it("no Paperless user has the person's email, or two do: not handed over, told the same, noted for an admin with that reason", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const doc = docId();
    const none = paperlessAt(doc, { "GET /api/users/": { json: { count: 0, next: null, previous: null, results: [] } } });
    expect(sentWords(await add(mickey, ref, pdf(), none.paperless))).toEqual([W2.ADD_BILL.notYours]);
    expect(await noteOf(doc)).toEqual({ reason: "handover_no_user", claimantId: mickey.claimantId });
    const users = fixture("users");
    users.results.push({ ...users.results[1], id: 8, email: "MICKEY@lab.example.org" });
    const two = docId();
    const both = paperlessAt(two, { "GET /api/users/": { json: users } });
    expect(sentWords(await add(mickey, ref, pdf(), both.paperless))).toEqual([W2.ADD_BILL.notYours]);
    expect(await noteOf(two)).toEqual({ reason: "handover_email_shared", claimantId: mickey.claimantId });
    expect([...none.seen, ...both.seen].filter((x) => x.method === "PATCH")).toEqual([]);
  });

  it("an upload that timed out but reached Paperless: the retry finds it by its checksum with this payment's Expense ID, hands it over and queues it", async () => {
    const mickey = await person("Mickey");
    const { ref } = await paid(mickey);
    const doc = docId();
    const SAME = randomUUID();
    const lost = paperlessAt(doc, { "GET /api/tasks/": { fixture: "task-started" } });
    expect(await add(mickey, ref, pdf(SAME), lost.paperless)).toEqual({ ok: false, said: W2.ADD_BILL.down });
    const retry = paperlessAt(doc, { "GET /api/documents/": holding(doc), [`GET /api/documents/${doc}/`]: carrying(doc, ref) });
    expect(sentWords(await add(mickey, ref, pdf(SAME), retry.paperless))).toEqual([W2.ADD_BILL.sent]);
    expect(retry.seen.some((x) => x.path === "/api/documents/post_document/")).toBe(false);
    expect(retry.seen.filter((x) => x.method === "PATCH").map((x) => x.json)).toEqual([{ owner: 7 }]);
    expect(await waitingJobs(doc)).toHaveLength(1);
  });

  it("a colleague's document carrying this payment's Expense ID is never handed over or queued: someone else's", async () => {
    const minnie = await person("Minnie");
    const { ref } = await paid(minnie);
    const doc = docId();
    // Mickey (user 7) owns it in Paperless; it carries Minnie's payment as its Expense ID
    const his = paperlessAt(doc, { "GET /api/documents/": holding(doc), [`GET /api/documents/${doc}/`]: carrying(doc, ref) });
    expect(sentWords(await add(minnie, ref, pdf(), his.paperless, "minnie@lab.example.org"))).toEqual([W2.ADD_BILL.notThisPayment]);
    expect(his.seen.filter((x) => x.method !== "GET")).toEqual([]);
    expect(await waitingJobs(doc)).toEqual([]);
  });

  it("a payment no longer waiting for a bill (a stale page) is refused, by the read that shows the button, and nothing is sent", async () => {
    const mickey = await person("Mickey");
    const { ref } = await billed(mickey);
    expect((await read(mickey, ref))?.status.main?.kind).not.toBe("add");
    const { paperless, seen } = paperlessAt(docId());
    expect(await add(mickey, ref, pdf(), paperless)).toEqual({ ok: false, said: W2.ADD_BILL.notWaiting });
    expect(seen).toEqual([]);
  });
});

// One payment for several bills on the page (bill-matching; task 9.5): asked under the status, the preview is what runs
// (in the past), each bill its own row, no Undo; Keep them apart is remembered. Courage paid Acme Gadget Works once for two bills.
describe("one payment for several bills on the page", () => {
  let paperlessId = 900_000_000 + Math.floor(Math.random() * 90_000_000);
  const together = async (actor: Actor, paidRs = 1500) => {
    const intake: Actor = { ...actor, via: "intake" };
    const bill = async (rupees: number) => {
      const e = ok(await books.execute(intake, { type: "LogDocument", paperlessId: paperlessId++, read: { type: "bill", total: rs(rupees), billDate: "2026-12-15", vendor: "Acme Gadget Works", platform: null, orderRef: null, expenseId: null }, billKind: "invoice", billNo: `AG-${paperlessId}` })).events.find((x) => x.type === "ExpenseLogged");
      if (e?.type !== "ExpenseLogged") throw new Error("expected a bill's own payment");
      return e.expenseId;
    };
    const ids = [await bill(900), await bill(600)];
    const reads = await Promise.all(ids.map(async (x) => ((await books.expense(actor, x)) as { expense: ExpenseRead }).expense));
    const refs = reads.map((x) => x.reference);
    const e = ok(await books.execute(intake, { type: "LogDocument", paperlessId: paperlessId++, read: { type: "payment", amount: rs(paidRs), paidOn: "2026-12-16", payee: "Acme Gadget Works", payeeStandsFor: [], upiRef: `UPI${paperlessId}`, receivedAt: NOW.toISOString() } })).events.find((x) => x.type === "ExpenseLogged");
    if (e?.type !== "ExpenseLogged") throw new Error("expected the payment");
    const r = await books.expense(actor, e.expenseId);
    if (!r.ok) throw new Error("expected the payment");
    return { id: e.expenseId, ref: r.expense.reference, refs, others: reads };
  };

  it("Put their bills here: asked with both, the preview is what runs, then two bill rows and no question", async () => {
    const courage = await person("Courage");
    const { id, ref, refs } = await together(courage);
    const view = await read(courage, ref);
    expect(view?.merge?.title).toBe("Paid for these together?");
    expect(W.plain(view!.merge!.text)).toBe(`This payment of ₹1,500.00 matches ${refs[0]} (₹900.00) and ${refs[1]} (₹600.00) from the same shop.`);
    expect(view!.merge!.answers.map((a) => a.label)).toEqual(["Put their bills here", "Keep them apart"]);
    const merge = { type: "AnswerMerge", expenseId: id, answer: "merge" };
    const p = await act(courage, ref, merge);
    if (!p.ok || p.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(p)}`);
    const r = await run(courage, ref, merge);
    if (!r.ok || r.state !== "done") throw new Error(`expected done, got ${JSON.stringify(r)}`);
    // preview = result: the same lines, in order, now in the past
    // the preview ends "There's no Undo for this." (said before, not after)
    expect(W.plain(p.lines.at(-1)!)).toBe(W.NO_UNDO);
    const past = p.lines.slice(0, -1).map(W.plain).map((l) => l.replace(" stops waiting", " no longer waits").replace(" leaves your lists", " left your lists").replace(" goes on this payment.", " is on this payment now."));
    expect(r.lines.map(W.plain).slice(0, past.length)).toEqual(past);
    const lines = p.lines.slice(0, -1).map(W.plain);
    expect(lines[0]).toBe("This payment stops waiting for a bill: these are its bills.");
    // one line per payment it takes, in the order the moves run
    expect(lines.slice(1).map((l) => l.replace(/B-\d+/, "B-x")).sort()).toEqual(refs.map((r) => `${r} leaves your lists: its bill B-x goes on this payment.`).sort());
    expect(r.undo).toBeNull();
    const after = await read(courage, ref);
    expect(after?.merge).toBeNull();
    expect(after?.rows.filter((x) => x.kind === "bill" && x.amount).map((x) => x.amount)).toEqual(expect.arrayContaining([rs(900), rs(600)]));
  }, 30_000); // page reads and a run over three payments

  it("Keep them apart: said once, never asked again; a merge after it is refused", async () => {
    const courage = await person("Courage");
    const { id, ref } = await together(courage);
    const p = await act(courage, ref, { type: "AnswerMerge", expenseId: id, answer: "separate" });
    expect(p.ok && p.state === "preview" && p.lines.map(W.plain)).toEqual(["Dues won't ask about these again.", W.NO_UNDO]);
    const r = await run(courage, ref, { type: "AnswerMerge", expenseId: id, answer: "separate" });
    expect(r.ok && r.state === "done" && r.lines.map(W.plain)).toEqual(["Dues won't ask about these again.", "₹1,500.00 to Acme Gadget Works, paid 7 days ago. Add the bill."]);
    expect((await read(courage, ref))?.merge).toBeNull();
    expect(await run(courage, ref, { type: "AnswerMerge", expenseId: id, answer: "merge" })).toEqual({ ok: false });
  }, 30_000);

  // fix round 1: asked only while the offer holds; the engine's refusals in plain words; a draft's bill comes off, listed
  // (whether it is asked at all follows the same engine answer, offers.merge: view.test.ts "asked only while the offer holds")
  it("the payment's amount corrected since: a merge sent anyway is refused in plain words", async () => {
    const courage = await person("Courage");
    const { id, ref } = await together(courage);
    ok(await books.execute(courage, { type: "CorrectExpense", expenseId: id, amount: rs(3000) }));
    expect(await run(courage, ref, { type: "AnswerMerge", expenseId: id, answer: "merge" })).toEqual({ ok: false, said: W2.MERGE.changed });
  });
  it("one of their bills on a claim sent since: a merge says to take that claim back", async () => {
    const courage = await person("Courage");
    const { id, ref, others: [other] } = await together(courage);
    ok(await books.execute(courage, { type: "CorrectExpense", expenseId: other!.id, whatFor: "Servo motors" }));
    await sent(courage, other!.bills[0]!.id);
    expect(await run(courage, ref, { type: "AnswerMerge", expenseId: id, answer: "merge" })).toEqual({ ok: false, said: W2.MERGE.locked });
  });

  it("one of their bills on a draft claim: the preview and the result say it comes off", async () => {
    const courage = await person("Courage");
    const { id, ref, others: [other] } = await together(courage);
    ok(await books.execute(courage, { type: "CorrectExpense", expenseId: other!.id, whatFor: "Servo motors" }));
    ok(await books.execute(courage, { type: "CreateClaim", billIds: [other!.bills[0]!.id] }));
    const merge = { type: "AnswerMerge", expenseId: id, answer: "merge" };
    const p = await act(courage, ref, merge);
    const r = p.ok && p.state === "preview" ? await act(courage, ref, merge, p.fingerprint) : p;
    if (!p.ok || p.state !== "preview" || !r.ok || r.state !== "done") throw new Error(`expected a preview and done, got ${JSON.stringify([p, r])}`);
    const off = (lines: readonly W.Line[]) => lines.map(W.plain).filter((l) => / off your next claim\.$/.test(l));
    expect(off(p.lines)).toEqual([expect.stringMatching(/^B-\d+ comes off your next claim\.$/)]);
    expect(off(r.lines)).toEqual([off(p.lines)[0]!.replace("comes off", "came off")]);
  });

  it("own only: another person's answer on it is refused and changes nothing", async () => {
    const [courage, dexter] = [await person("Courage"), await person("Dexter")];
    const { id, ref } = await together(courage);
    expect(await run(dexter, ref, { type: "AnswerMerge", expenseId: id, answer: "merge" })).toEqual({ ok: false });
    expect((await read(courage, ref))?.merge?.answers).toHaveLength(2);
  }, 30_000);
});

// Fix round 1 (#126, P2 4 and 5): a learned shop name cleared on this page is said in its preview and its result, in Home's
// words (changeLine, the one helper), and the result ends with a next step.
describe("A learned shop name cleared from the payment page is never silent", () => {
  const cleared = (payee: string, tense: "is" | "was") => `Dues no longer takes ${payee} as Sample Tools: this one ${tense} Courage Hardware.`;

  it("Move: a Check's bill moved to the payment whose payee stood for another shop", async () => {
    const mickey = await person("Mickey");
    const payee = `GatewayPay Merchant ${randomUUID().slice(0, 6)}`;
    const amount = { paise: 61_000 + Math.floor(Math.random() * 1000), currency: "INR" as const };
    const pay = async (to: string, paidOn: string) => {
      const e = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount, paidOn, payee: to, whatFor: "Solder" })).events[0];
      if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
      return e.expenseId;
    };
    const bill = async (shop: string) => {
      const read = { type: "bill" as const, total: amount, billDate: "2026-12-15", vendor: shop, platform: null, orderRef: null, expenseId: null };
      const r = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: 700_000_000 + Math.floor(Math.random() * 10 ** 8), read, billKind: "invoice", billNo: `SI-${randomUUID().slice(0, 6)}` }));
      const raised = r.events.find((e) => e.type === "CheckRaised");
      if (raised?.type !== "CheckRaised") throw new Error("expected a Check");
      return raised.billId;
    };
    // learned with Always: the payee is Sample Tools
    await pay(payee, "2026-12-15");
    await pay("Duckburg Components", "2026-12-10");
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId: await bill("Sample Tools"), always: true }));
    // a Courage Hardware bill lands with a Check on the Duckburg payment; the payee's is the other that fits
    const to = await pay(payee, "2026-12-10");
    await pay("Duckburg Components", "2026-12-15");
    const billId = await bill("Courage Hardware");
    const [{ from }] = (await db.select({ from: bills.expenseId }).from(bills).where(eq(bills.id, billId))) as [{ from: string }];
    const held = await books.expense(mickey, from);
    const fromRef = held.ok ? held.expense.reference : "";
    const command = { type: "MoveBill", billId, toExpenseId: to };
    const p = await act(mickey, fromRef, command, undefined, randomUUID());
    if (!p.ok || p.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(p)}`);
    expect(p.lines.map(W.plain)).toContain(cleared(payee, "is"));
    const done = await act(mickey, fromRef, command, p.fingerprint, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error(`expected done, got ${JSON.stringify(done)}`);
    expect(done.lines.map(W.plain)).toContain(cleared(payee, "was"));
    expect(done.lines.map(W.plain).at(-1), JSON.stringify(done.lines.map(W.plain))).not.toBe(cleared(payee, "was")); // a next step after it
  });

  // Close, Undo of Delete and a merge reach a clear only through a move the engine makes (core MoveBill): each says it.
  const refs: W.Refs = { bill: () => "B-12", expense: () => "E-31", purpose: () => null };
  const clear = { type: "PayeeAliasLearned", expenseId: "e-2", payee: "GatewayPay Merchant 80", shop: "", was: "Sample Tools", instead: "Courage Hardware" } as const;
  for (const command of [
    { type: "CloseExpense", expenseId: "e-1", reason: "duplicate", refunds: {} },
    { type: "UndoDeleteExpense", expenseId: "e-1" },
    { type: "AnswerMerge", expenseId: "e-1", answer: "merge" },
  ] as const)
    it(`${command.type}: the clear is said before and after`, () => {
      const mine = { id: "e-1", bills: [] };
      expect(pageLines(command, [clear], refs, "now", mine).map(W.plain)).toEqual([cleared("GatewayPay Merchant 80", "is")]);
      expect(pageLines(command, [clear], refs, "past", mine).map(W.plain)).toEqual([cleared("GatewayPay Merchant 80", "was")]);
    });
});
