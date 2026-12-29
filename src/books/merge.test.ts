import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { pool, db } from "@/src/db/index";
import { documents } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor, Command, Job } from "./core";
import { writeBack } from "@/src/reactions/paperless";
import type { Paperless } from "@/src/paperless/paperless";
import { named } from "@/test/people";

// One Payment for several invoices (bill-matching; task 9.5), through Books on Postgres: the suggestion Intake stores
// when a payment equals two or three invoice-only Expenses of one vendor, and AnswerMerge, its yes or no.

const NOW = new Date("2026-11-20T10:00:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
let nextPaperlessId = 800_000_000 + Math.floor(Math.random() * 100_000_000);

const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r;
};
const someone = async () => {
  const owner = await named();
  const intake: Actor = { ...owner, via: "intake" };
  /** An invoice that matches nothing: its own invoice-only Expense (W4). */
  const invoice = async (paise: number, billDate = "2026-11-15", vendor = "Acme Gadget Works") => {
    const r = ok(await books.execute(intake, { type: "LogDocument", paperlessId: nextPaperlessId++, read: { type: "bill", total: rupees(paise), billDate, vendor, platform: null, orderRef: null, expenseId: null }, billKind: "invoice", billNo: `AG-${nextPaperlessId}` }));
    const logged = r.events.find((e) => e.type === "ExpenseLogged");
    if (logged?.type !== "ExpenseLogged") throw new Error("expected an invoice-only Expense");
    return logged.expenseId;
  };
  /** A payment confirmation to that vendor: its own Expense (W1). */
  const pay = async (paise: number, paidOn = "2026-11-18") => {
    const r = ok(await books.execute(intake, { type: "LogDocument", paperlessId: nextPaperlessId++, read: { type: "payment", amount: rupees(paise), paidOn, payee: "Acme Gadget Works", payeeStandsFor: [], upiRef: `UPI${nextPaperlessId}`, receivedAt: NOW.toISOString() } }));
    const logged = r.events.find((e) => e.type === "ExpenseLogged");
    if (logged?.type !== "ExpenseLogged") throw new Error("expected a payment's Expense");
    return logged.expenseId;
  };
  const read = async (id: string) => {
    const r = await books.expense(owner, id);
    if (!r.ok) throw new Error(`expected ${id} readable`);
    return r.expense;
  };
  const execute = (command: Command) => books.execute(owner, command);
  return { owner, intake, invoice, pay, read, execute };
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("One Payment for several invoices: the suggestion", () => {
  it("a ₹1,500.00 payment with invoices of ₹900.00 and ₹600.00 from the same vendor: merging them is suggested, nothing merged", async () => {
    const mickey = await someone();
    const [a, b] = [await mickey.invoice(90000), await mickey.invoice(60000, "2026-11-16")];
    const paid = await mickey.pay(150000);
    const payment = await mickey.read(paid);
    expect(payment.mergeWith.map((m) => m.expenseId).sort()).toEqual([a, b].sort());
    expect(payment.mergeWith.map((m) => m.amount)).toEqual(expect.arrayContaining([rupees(90000), rupees(60000)]));
    expect((await mickey.read(a)).status).toBe("open");
    expect((await mickey.read(b)).status).toBe("open");
  });

  it("₹1,499.50 for invoices of ₹900.00 and ₹600.00: still suggested (±₹1)", async () => {
    const goofy = await someone();
    const [a, b] = [await goofy.invoice(90000), await goofy.invoice(60000)];
    expect((await goofy.read(await goofy.pay(149950))).mergeWith.map((m) => m.expenseId).sort()).toEqual([a, b].sort());
  });

  it("four invoices that sum to the payment: no merge is suggested", async () => {
    const donald = await someone();
    for (const paise of [40000, 30000, 20000, 10000]) await donald.invoice(paise);
    expect((await donald.read(await donald.pay(100000))).mergeWith).toEqual([]);
  });
});

describe("AnswerMerge", () => {
  it("merge: one Expense holds the two Bills of ₹900.00 and ₹600.00, each its own Claim line; the invoices' Expenses are gone", async () => {
    const mickey = await someone();
    const [a, b] = [await mickey.invoice(90000), await mickey.invoice(60000, "2026-11-16")];
    const paid = await mickey.pay(150000);
    ok(await mickey.execute({ type: "CorrectExpense", expenseId: paid, whatFor: "Servo motors" }));
    ok(await mickey.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    const payment = await mickey.read(paid);
    expect(payment.mergeWith).toEqual([]);
    expect(payment.openAmount).toEqual(rupees(0));
    const live = payment.bills.filter((x) => x.status !== "cancelled" && x.status !== "covered_by_another_bill");
    expect(live.map((x) => x.amount)).toEqual([rupees(90000), rupees(60000)]);
    expect(await books.expense(mickey.owner, a)).toMatchObject({ ok: false });
    expect(await books.expense(mickey.owner, b)).toMatchObject({ ok: false });
    // Claimed: one line per Bill, never one for the payment.
    const claim = ok(await mickey.execute({ type: "CreateClaim", billIds: live.map((x) => x.id) })).events[0];
    if (claim?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    const read = await books.claim(mickey.owner, claim.claimId);
    if (!read.ok) throw new Error("expected the claim");
    expect(read.claim.lines.map((l) => [l.billId, l.amount])).toEqual(live.map((x) => [x.id, x.amount]));
  });

  it("separate: the Expenses stay as they were, and the same set is never asked again", async () => {
    const minnie = await someone();
    const [a, b] = [await minnie.invoice(90000), await minnie.invoice(60000)];
    const paid = await minnie.pay(150000);
    ok(await minnie.execute({ type: "AnswerMerge", expenseId: paid, answer: "separate" }));
    expect((await minnie.read(paid)).mergeWith).toEqual([]);
    expect((await minnie.read(a)).bills.map((x) => x.amount)).toEqual([rupees(90000)]);
    expect((await minnie.read(b)).bills.map((x) => x.amount)).toEqual([rupees(60000)]);
    expect(await minnie.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" })).toMatchObject({ ok: false, reason: "invalid_transition" });
  });

  it("all or nothing: the second invoice's Expense deleted since, the first does not move either", async () => {
    const pluto = await someone();
    const [a, b] = [await pluto.invoice(90000), await pluto.invoice(60000)];
    const paid = await pluto.pay(150000);
    ok(await pluto.execute({ type: "DeleteExpense", expenseId: b }));
    const before = [await pluto.read(paid), await pluto.read(a)];
    expect(await pluto.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" })).toMatchObject({ ok: false, reason: "invalid_transition", detail: "changed" });
    expect([await pluto.read(paid), await pluto.read(a)]).toEqual(before);
  });

  it("retry-safe: the same key twice merges once and answers the same", async () => {
    const daisy = await someone();
    await daisy.invoice(90000);
    await daisy.invoice(60000);
    const paid = await daisy.pay(150000);
    const key = randomUUID();
    const first = ok(await books.execute(daisy.owner, { type: "AnswerMerge", expenseId: paid, answer: "merge" }, { idempotencyKey: key }));
    const again = ok(await books.execute(daisy.owner, { type: "AnswerMerge", expenseId: paid, answer: "merge" }, { idempotencyKey: key }));
    expect(again.events).toEqual(first.events);
    expect((await daisy.read(paid)).bills.filter((x) => x.status !== "covered_by_another_bill").length).toBe(2);
  });

  it("own only: another person's answer on the payment is not found, and changes nothing", async () => {
    const mickey = await someone();
    await mickey.invoice(90000);
    await mickey.invoice(60000);
    const paid = await mickey.pay(150000);
    const dexter = await someone();
    expect(await dexter.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" })).toMatchObject({ ok: false, reason: "not_found" });
    expect((await mickey.read(paid)).mergeWith).toHaveLength(2);
  });

  it("preview = result: what the preview lists is what runs, in order", async () => {
    const goofy = await someone();
    await goofy.invoice(90000);
    await goofy.invoice(60000);
    const paid = await goofy.pay(150000);
    const preview = ok(await books.preview(goofy.owner, { type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    const done = ok(await goofy.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    expect(done.events).toEqual(preview.events);
    expect(done.events.map((e) => e.type)).toEqual(expect.arrayContaining(["BillCancelled", "BillMoved", "ExpenseDeleted", "MergeAnswered"]));
  });
});

// Fix round 1: the offer still holds (the payment still waits for its bill; the invoices' Bills sum to it ±₹1), or nothing merges.
describe("AnswerMerge: only while the offer still holds", () => {
  const refusedChanged = { ok: false, reason: "invalid_transition", detail: "changed" };

  it("the bill added to the payment after the offer (Add the bill): merge is refused, nothing moves", async () => {
    const mickey = await someone();
    const [a] = [await mickey.invoice(90000), await mickey.invoice(60000)];
    const paid = await mickey.pay(150000);
    ok(await books.execute(mickey.intake, { type: "LogDocument", paperlessId: nextPaperlessId++, read: { type: "bill", total: rupees(150000), billDate: "2026-11-18", vendor: "Acme Gadget Works", platform: null, orderRef: null, expenseId: paid }, billKind: "invoice", billNo: `AG-${nextPaperlessId}` }));
    const before = [await mickey.read(paid), await mickey.read(a)];
    expect(await mickey.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" })).toMatchObject(refusedChanged);
    expect([await mickey.read(paid), await mickey.read(a)]).toEqual(before);
  });

  it("the payment's amount corrected after the offer: merge is refused", async () => {
    const goofy = await someone();
    await goofy.invoice(90000);
    await goofy.invoice(60000);
    const paid = await goofy.pay(150000);
    ok(await goofy.execute({ type: "CorrectExpense", expenseId: paid, amount: rupees(300000) }));
    expect(await goofy.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" })).toMatchObject(refusedChanged);
  });

  it("an invoice's amount corrected after the offer: merge is refused", async () => {
    const donald = await someone();
    const a = await donald.invoice(90000);
    await donald.invoice(60000);
    const paid = await donald.pay(150000);
    // the invoice put right, its Bill and its own payment alike
    ok(await donald.execute({ type: "CorrectBill", billId: (await donald.read(a)).bills[0]!.id, amount: rupees(240000) }));
    ok(await donald.execute({ type: "CorrectExpense", expenseId: a, amount: rupees(240000) }));
    expect(await donald.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" })).toMatchObject(refusedChanged);
  });

  it("Keep them apart still clears it, whatever changed", async () => {
    const pluto = await someone();
    await pluto.invoice(90000);
    await pluto.invoice(60000);
    const paid = await pluto.pay(150000);
    ok(await pluto.execute({ type: "CorrectExpense", expenseId: paid, amount: rupees(300000) }));
    ok(await pluto.execute({ type: "AnswerMerge", expenseId: paid, answer: "separate" }));
    expect((await pluto.read(paid)).mergeWith).toEqual([]);
  });
});

describe("AnswerMerge: Paperless write-back", () => {
  it("each moved document is queued to be written back, so its Expense ID names the receiving payment", async () => {
    const jobs: Job[] = [];
    const spying = createBooks({ db, now: () => NOW, enqueue: async (_tx, job) => void jobs.push(job) });
    const daisy = await someone();
    const [a, b] = [await daisy.invoice(90000), await daisy.invoice(60000)];
    const moved = [(await daisy.read(a)).bills[0]!.id, (await daisy.read(b)).bills[0]!.id];
    const paid = await daisy.pay(150000);
    ok(await spying.execute(daisy.owner, { type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    const targets = jobs.flatMap((j) => (j.name === "paperless.setTags" && "billId" in j.data ? [j.data.billId] : []));
    expect(targets.sort()).toEqual([...moved].sort());
    // run as the worker would: each document gets the payment's reference as its Expense ID
    const written: Record<number, unknown> = {};
    const paperless = { annotate: async (id: number, x: { fields?: Record<string, unknown> }) => ((written[id] = x.fields?.["Expense ID"]), { status: "ok" as const }) } as unknown as Paperless;
    for (const j of jobs) if (j.name === "paperless.setTags") await writeBack({ db, paperless })(j.data);
    expect(Object.values(written)).toEqual([(await daisy.read(paid)).reference, (await daisy.read(paid)).reference]);
  });
});

describe("AnswerMerge: a bill on a draft Claim", () => {
  it("an invoice's bill on a draft Claim comes off it as it moves", async () => {
    const minnie = await someone();
    const [a] = [await minnie.invoice(90000), await minnie.invoice(60000)];
    ok(await minnie.execute({ type: "CorrectExpense", expenseId: a, whatFor: "Servo motors" }));
    const bill = (await minnie.read(a)).bills[0]!.id;
    const claim = ok(await minnie.execute({ type: "CreateClaim", billIds: [bill] })).events[0];
    if (claim?.type !== "ClaimCreated") throw new Error("expected ClaimCreated");
    const paid = await minnie.pay(150000);
    const done = ok(await minnie.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    expect(done.events).toContainEqual(expect.objectContaining({ type: "BillRemovedFromClaim", billId: bill, expenseId: a }));
    expect((await minnie.read(paid)).bills.find((x) => x.id === bill)?.status).toBe("ready");
  });
});

describe("AnswerMerge: paise apart within ±₹1, as one bill that differs from its payment", () => {
  const settle = (e: Awaited<ReturnType<Awaited<ReturnType<typeof someone>>["read"]>>) => ({ status: e.status, openAmount: e.openAmount, reason: e.reason, bills: e.bills.filter((x) => x.status !== "cancelled" && x.status !== "covered_by_another_bill").every((x) => x.status === "ready") });
  for (const paise of [149950, 150050]) {
    it(`₹${paise / 100} paid for ₹900.00 and ₹600.00 behaves as ₹${paise / 100} paid for one bill of ₹1,500.00`, async () => {
      const merged = await someone();
      await merged.invoice(90000);
      await merged.invoice(60000);
      const paid = await merged.pay(paise);
      ok(await merged.execute({ type: "CorrectExpense", expenseId: paid, whatFor: "Servo motors" }));
      ok(await merged.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" }));
      const one = await someone();
      const single = await one.invoice(150000);
      ok(await one.execute({ type: "CorrectExpense", expenseId: single, amount: rupees(paise), whatFor: "Servo motors" }));
      const [m, s] = [await merged.read(paid), await one.read(single)];
      expect(settle(m)).toEqual(settle(s));
      expect(settle(m).reason).toEqual({ code: "mismatch", amount: rupees(paise - 150000) });
      // each files at its own amount, as the one bill does
      const filed = async (p: Awaited<ReturnType<typeof someone>>, e: typeof m) => (await p.execute({ type: "CreateClaim", billIds: e.bills.filter((x) => x.status === "ready").map((x) => x.id) })).ok;
      expect([await filed(merged, m), await filed(one, s)]).toEqual([true, true]);
    });
  }
});

// Fix round 1 (#126, P1): an order confirmation on an invoice-only payment is no payment proof, by the proof itself (paysFor),
// never by its reading: so the payment made from the invoice still leaves when its bill moves to the real payment, exactly as
// without the confirmation, and its money is never counted twice.
describe("An order confirmation on an invoice-only payment is no payment proof (paysFor)", () => {
  /** The order confirmation for that invoice (amount and shop; no order number), taken by Intake. */
  const confirm = async (p: Awaited<ReturnType<typeof someone>>, expenseId: string, paise: number) => {
    const paperlessId = nextPaperlessId++;
    const r = ok(await books.execute(p.intake, { type: "LogDocument", paperlessId, read: { type: "order", amount: rupees(paise), orderedOn: "2026-11-14", shop: "Acme Gadget Works", orderRef: null } }));
    expect(r.events).toContainEqual(expect.objectContaining({ type: "PaymentProofAttached", expenseId }));
    return paperlessId;
  };
  const held = async (paperlessId: number) => (await db.select().from(documents).where(eq(documents.paperlessId, paperlessId)))[0];
  /** The payment the Claimant recorded by hand, for the invoice's amount. */
  const recorded = async (p: Awaited<ReturnType<typeof someone>>, paise: number) => {
    const r = ok(await p.execute({ type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-18", payee: "Acme Gadget Works" } as Command));
    const logged = r.events.find((e) => e.type === "ExpenseLogged");
    if (logged?.type !== "ExpenseLogged") throw new Error("expected the recorded payment");
    return logged.expenseId;
  };
  /** Invoice (and, when `withConfirmation`, its order confirmation), then the bill moved to the recorded payment by `how`. */
  const chain = async (withConfirmation: boolean, how: "move" | "close") => {
    const p = await someone();
    const a = await p.invoice(90000);
    if (withConfirmation) await confirm(p, a, 90000);
    const real = await recorded(p, 90000);
    const bill = (await p.read(a)).bills[0]!.id;
    const moved =
      how === "move"
        ? await p.execute({ type: "MoveBill", billId: bill, toExpenseId: real }) // Home's Check move and the payment page's Move alike
        : await p.execute({ type: "CloseExpense", expenseId: a, reason: "duplicate", refunds: {}, bills: { [bill]: { choice: "move", toExpenseId: real } } });
    ok(moved);
    const left = await books.expense(p.owner, a);
    return { types: moved.ok ? moved.events.map((e) => e.type).sort() : [], left: left.ok ? left.expense.status : "gone", onReal: (await p.read(real)).bills.some((x) => x.id === bill) };
  };
  for (const how of ["move", "close"] as const) {
    it(`${how}: the invoice-only payment leaves as it does with no confirmation, no ghost`, async () => {
      const without = await chain(false, how);
      const withIt = await chain(true, how);
      // the same, but that a Move's removed payment gives its order confirmation to the bill's new one (owner Q1); a close keeps it
      expect({ ...withIt, types: withIt.types.filter((t) => t !== "OrderConfirmationMoved") }).toEqual(without);
      expect(withIt.types.includes("OrderConfirmationMoved")).toBe(how === "move");
      expect(withIt.types).not.toContain("PaymentLeftWithoutBill");
      expect(withIt.onReal).toBe(true);
    });
  }

  it("AnswerMerge: an invoice holding its order confirmation still merges, and its payment goes", async () => {
    const mickey = await someone();
    const [a, b] = [await mickey.invoice(90000), await mickey.invoice(60000, "2026-11-16")];
    await confirm(mickey, a, 90000);
    const paid = await mickey.pay(150000);
    expect((await mickey.read(paid)).mergeWith.map((m) => m.expenseId).sort()).toEqual([a, b].sort());
    ok(await mickey.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    expect(await books.expense(mickey.owner, a)).toMatchObject({ ok: false });
    expect(await books.expense(mickey.owner, b)).toMatchObject({ ok: false });
  });

  it("the order confirmation goes with its bill to the payment, and the delete's Undo brings both back (owner Q1)", async () => {
    const p = await someone();
    const a = await p.invoice(90000);
    const doc = await confirm(p, a, 90000);
    const real = await recorded(p, 90000);
    ok(await p.execute({ type: "MoveBill", billId: (await p.read(a)).bills[0]!.id, toExpenseId: real }));
    expect(await held(doc)).toMatchObject({ expenseId: real, movedFrom: a, orderConfirmation: true });
    const undone = ok(await p.execute({ type: "UndoDeleteExpense", expenseId: a }));
    expect(undone.events).toContainEqual({ type: "OrderConfirmationMoveUndone", paperlessId: doc, fromExpenseId: real, toExpenseId: a });
    expect(await held(doc)).toMatchObject({ expenseId: a, movedFrom: null, orderConfirmation: true });
  });

  it("AnswerMerge: the invoice's order confirmation goes with its bill to the payment (owner Q1)", async () => {
    const mickey = await someone();
    const [a] = [await mickey.invoice(90000), await mickey.invoice(60000, "2026-11-16")];
    const doc = await confirm(mickey, a, 90000);
    const paid = await mickey.pay(150000);
    ok(await mickey.execute({ type: "AnswerMerge", expenseId: paid, answer: "merge" }));
    expect(await held(doc)).toMatchObject({ expenseId: paid, movedFrom: a });
  });

  it("invoice, order confirmation, then the payment screenshot: ONE payment", async () => {
    const goofy = await someone();
    const a = await goofy.invoice(90000);
    await confirm(goofy, a, 90000);
    const r = ok(await books.execute(goofy.intake, { type: "LogDocument", paperlessId: nextPaperlessId++, read: { type: "payment", amount: rupees(90000), paidOn: "2026-11-18", payee: "Acme Gadget Works", payeeStandsFor: [], upiRef: `UPI${nextPaperlessId}`, receivedAt: NOW.toISOString() } }));
    expect(r.events).toContainEqual(expect.objectContaining({ type: "PaymentProofAttached", expenseId: a }));
    expect(r.events.some((e) => e.type === "ExpenseLogged")).toBe(false);
  });
});
