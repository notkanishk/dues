import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor } from "./core";
import { named } from "@/test/people";

// Payment methods through Books' Interface against a real Postgres (DATABASE_URL): identity-access "Claimant-defined
// Payment methods" (data and commands only; matching a confirmation by its hints is Intake's, Phase 2), and
// expense-tracking "Expense corrections and their lock" for the Payment method. Fresh Claimants in every test.

const NOW = new Date("2026-11-27T10:00:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const NO_HINTS = { bank: null, cardLast4: null, upiHandle: null };

const ok = (result: Result) => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result;
};
const method = async (actor: Actor, label = "Travel card", hints: { bank?: string; cardLast4?: string; upiHandle?: string } = {}) => {
  const event = ok(await books.execute(actor, { type: "CreatePaymentMethod", label, hints })).events[0];
  if (event?.type !== "PaymentMethodCreated") throw new Error("expected PaymentMethodCreated");
  return event.paymentMethodId;
};
const methodsOf = async (actor: Actor) => {
  const read = await books.paymentMethods(actor);
  if (!read.ok) throw new Error(`expected paymentMethods, got ${JSON.stringify(read)}`);
  return read.paymentMethods;
};
const auditOf = (id: string) => db.select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(auditLog.id);

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Claimant-defined Payment methods", () => {
  it("none is hard-coded: a new Claimant has no Payment method", async () => {
    expect(await methodsOf(await named())).toEqual([]);
  });

  it("Method with hints: \"Travel card\" with the hint card ending 1234 is the Claimant's, active, audited", async () => {
    const mickey = await named("Mickey");
    const result = ok(await books.execute(mickey, { type: "CreatePaymentMethod", label: "Travel card", hints: { cardLast4: "1234" } }));
    expect(result.events).toEqual([
      {
        type: "PaymentMethodCreated",
        paymentMethodId: expect.any(String),
        claimantId: mickey.claimantId,
        label: "Travel card",
        hints: { bank: null, cardLast4: "1234", upiHandle: null },
      },
    ]);
    const id = (result.events[0] as { paymentMethodId: string }).paymentMethodId;
    expect(await methodsOf(mickey)).toEqual([{ id, claimantId: mickey.claimantId, label: "Travel card", hints: { bank: null, cardLast4: "1234", upiHandle: null }, archived: false }]);
    expect(await auditOf(id)).toMatchObject([
      { command: "CreatePaymentMethod", event: "PaymentMethodCreated", entity: "payment_method", actorId: mickey.claimantId, ownerId: mickey.claimantId, fromState: null, toState: "active" },
    ]);
  });

  it("carries every hint: bank name, card last four digits and UPI handle, each optional; listed oldest first", async () => {
    const mickey = await named("Mickey");
    const cash = await method(mickey, "Cash");
    const savings = await method(mickey, "Savings account", { bank: "Acme Bank", upiHandle: "mickey@acme" });
    expect(await methodsOf(mickey)).toEqual([
      { id: cash, claimantId: mickey.claimantId, label: "Cash", hints: NO_HINTS, archived: false },
      { id: savings, claimantId: mickey.claimantId, label: "Savings account", hints: { bank: "Acme Bank", cardLast4: null, upiHandle: "mickey@acme" }, archived: false },
    ]);
  });

  it("rename and hints: \"Travel card\" becomes \"Travel credit card\" ending 5678, from and to audited; keeping every value writes nothing", async () => {
    const mickey = await named("Mickey");
    const id = await method(mickey, "Travel card", { cardLast4: "1234" });
    const edited = ok(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: id, label: "Travel credit card", hints: { cardLast4: "5678" } }));
    expect(edited.events).toEqual([
      {
        type: "PaymentMethodEdited",
        paymentMethodId: id,
        changes: {
          label: { from: "Travel card", to: "Travel credit card" },
          hints: { from: { bank: null, cardLast4: "1234", upiHandle: null }, to: { bank: null, cardLast4: "5678", upiHandle: null } },
        },
      },
    ]);
    expect(await methodsOf(mickey)).toEqual([{ id, claimantId: mickey.claimantId, label: "Travel credit card", hints: { bank: null, cardLast4: "5678", upiHandle: null }, archived: false }]);
    expect((await auditOf(id)).at(-1)).toMatchObject({ command: "EditPaymentMethod", event: "PaymentMethodEdited", fromState: "active", toState: "active" });
    expect(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: id, label: "Travel credit card" })).toEqual({ ok: true, events: [], jobs: [] });
    expect(await auditOf(id)).toHaveLength(2);
  });

  it("Archived method: archiving it marks it archived, audited active → archived; archiving it again is invalid_transition", async () => {
    const mickey = await named("Mickey");
    const id = await method(mickey);
    expect(ok(await books.execute(mickey, { type: "ArchivePaymentMethod", paymentMethodId: id })).events).toEqual([{ type: "PaymentMethodArchived", paymentMethodId: id }]);
    expect(await methodsOf(mickey)).toMatchObject([{ id, archived: true }]);
    expect((await auditOf(id)).at(-1)).toMatchObject({ command: "ArchivePaymentMethod", fromState: "active", toState: "archived" });
    expect(await books.execute(mickey, { type: "ArchivePaymentMethod", paymentMethodId: id })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("refuses a blank label and a card hint that is not four digits as validation, and writes nothing", async () => {
    const mickey = await named("Mickey");
    expect(await books.execute(mickey, { type: "CreatePaymentMethod", label: "  ", hints: {} })).toEqual({ ok: false, reason: "validation", field: "label" });
    for (const cardLast4 of ["123", "12345", "12a4"])
      expect(await books.execute(mickey, { type: "CreatePaymentMethod", label: "Travel card", hints: { cardLast4 } }), cardLast4).toEqual({ ok: false, reason: "validation", field: "hints" });
    expect(await books.execute(mickey, { type: "CreatePaymentMethod", label: "Travel card", hints: { bank: 7 } } as never)).toEqual({ ok: false, reason: "validation", field: "hints" });
    expect(await methodsOf(mickey)).toEqual([]);
    const id = await method(mickey);
    expect(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: id, label: "" })).toEqual({ ok: false, reason: "validation", field: "label" });
    expect(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: id, hints: { cardLast4: "99" } })).toEqual({ ok: false, reason: "validation", field: "hints" });
    expect(await auditOf(id)).toHaveLength(1);
  });

  it("takes blank or whitespace-only hints as none, on create and on edit", async () => {
    const mickey = await named("Mickey");
    const blank = { bank: "", cardLast4: "  ", upiHandle: " " };
    const created = ok(await books.execute(mickey, { type: "CreatePaymentMethod", label: "Cash", hints: blank })).events[0];
    expect(created).toMatchObject({ type: "PaymentMethodCreated", hints: NO_HINTS });
    const id = await method(mickey, "Travel card", { cardLast4: "1234" });
    ok(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: id, hints: blank }));
    expect((await methodsOf(mickey)).map((m) => m.hints)).toEqual([NO_HINTS, NO_HINTS]);
  });
});

describe("Payment method access", () => {
  it("Methods are private: another Claimant does not see it, and editing or archiving it is not_found, the same as one that does not exist", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const id = await method(mickey);
    expect(await methodsOf(dexter)).toEqual([]);
    for (const paymentMethodId of [id, randomUUID(), "not-a-uuid", "constructor", "__proto__", "toString"]) {
      expect(await books.execute(dexter, { type: "EditPaymentMethod", paymentMethodId, label: "Mine now" }), paymentMethodId).toEqual({ ok: false, reason: "not_found" });
      expect(await books.execute(dexter, { type: "ArchivePaymentMethod", paymentMethodId }), paymentMethodId).toEqual({ ok: false, reason: "not_found" });
    }
    expect(await methodsOf(mickey)).toEqual([{ id, claimantId: mickey.claimantId, label: "Travel card", hints: NO_HINTS, archived: false }]);
    expect(await auditOf(id)).toHaveLength(1);
  });

  it("an admin by session sees and archives another Claimant's method, audited with the admin as actor and the Claimant as owner; over MCP or Intake it is not_found", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const id = await method(mickey);
    for (const via of ["mcp", "intake"] as const) {
      const remote = { ...minnie, via };
      expect((await methodsOf(remote)).some((m) => m.id === id)).toBe(false);
      expect(await books.execute(remote, { type: "ArchivePaymentMethod", paymentMethodId: id })).toEqual({ ok: false, reason: "not_found" });
    }
    expect((await methodsOf(minnie)).find((m) => m.id === id)).toEqual({ id, claimantId: mickey.claimantId, label: "Travel card", hints: NO_HINTS, archived: false });
    ok(await books.execute(minnie, { type: "ArchivePaymentMethod", paymentMethodId: id }));
    expect(await methodsOf(mickey)).toMatchObject([{ id, archived: true }]);
    expect((await auditOf(id)).at(-1)).toMatchObject({ command: "ArchivePaymentMethod", actorId: minnie.claimantId, ownerId: mickey.claimantId });
  });

  it("a role-less Actor is forbidden from every Payment method command and query", async () => {
    const roleless: Actor = { claimantId: randomUUID(), roles: ["admin"], via: "session" };
    const forbidden = { ok: false, reason: "forbidden" };
    expect(await books.execute(roleless, { type: "CreatePaymentMethod", label: "Cash", hints: {} })).toEqual(forbidden);
    expect(await books.execute(roleless, { type: "EditPaymentMethod", paymentMethodId: randomUUID(), label: "Cash" })).toEqual(forbidden);
    expect(await books.execute(roleless, { type: "ArchivePaymentMethod", paymentMethodId: randomUUID() })).toEqual(forbidden);
    expect(await books.paymentMethods(roleless)).toEqual(forbidden);
  });
});

const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const pay = async (actor: Actor, extra: { paymentMethodId?: string } = {}) => {
  const event = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(25000), paidOn: "2026-11-26", payee: "Gizmo Parts Bazaar", ...extra })).events[0];
  if (event?.type !== "ExpenseLogged") throw new Error("expected ExpenseLogged");
  return event.expenseId;
};
const methodOfExpense = async (actor: Actor, expenseId: string) => {
  const read = await books.expense(actor, expenseId);
  if (!read.ok) throw new Error(`expected the Expense, got ${JSON.stringify(read)}`);
  return read.expense.paymentMethodId;
};

describe("The Expense's Payment method", () => {
  it("a Payment records the Claimant's method named; one naming none has none (\"not recorded\")", async () => {
    const mickey = await named("Mickey");
    const card = await method(mickey);
    expect(await methodOfExpense(mickey, await pay(mickey, { paymentMethodId: card }))).toBe(card);
    expect(await methodOfExpense(mickey, await pay(mickey))).toBeNull();
  });

  it("Payment method correction: CorrectExpense changes it under the same lock, audited from and to", async () => {
    const mickey = await named("Mickey");
    const [cash, card] = [await method(mickey, "Cash"), await method(mickey)];
    const expenseId = await pay(mickey, { paymentMethodId: cash });
    expect(ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, paymentMethodId: card })).events).toEqual([
      { type: "ExpenseCorrected", expenseId, changes: { paymentMethodId: { from: cash, to: card } } },
    ]);
    expect(await methodOfExpense(mickey, expenseId)).toBe(card);
    expect((await auditOf(expenseId)).at(-1)).toMatchObject({ command: "CorrectExpense", event: "ExpenseCorrected", payload: { changes: { paymentMethodId: { from: cash, to: card } } } });
  });

  it("Archived method: no longer taken by a new Payment or a correction; an Expense that used it keeps it", async () => {
    const mickey = await named("Mickey");
    const card = await method(mickey);
    const expenseId = await pay(mickey, { paymentMethodId: card });
    ok(await books.execute(mickey, { type: "ArchivePaymentMethod", paymentMethodId: card }));
    expect(await methodOfExpense(mickey, expenseId)).toBe(card);
    const refused = { ok: false, reason: "validation", field: "paymentMethodId" };
    expect(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(100), paidOn: "2026-11-26", paymentMethodId: card })).toEqual(refused);
    const other = await pay(mickey);
    expect(await books.execute(mickey, { type: "CorrectExpense", expenseId: other, paymentMethodId: card })).toEqual(refused);
    // Correcting something else keeps the archived method on the Expense.
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, payee: "Courage Hardware" }));
    expect(await methodOfExpense(mickey, expenseId)).toBe(card);
  });

  it("another Claimant's method cannot be linked and does not leak: not_found, the same as one that does not exist", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const theirs = await method(dexter);
    const expenseId = await pay(mickey);
    const audit = (await auditOf(expenseId)).length;
    for (const paymentMethodId of [theirs, randomUUID(), "not-a-uuid", "constructor", "__proto__", "toString"]) {
      expect(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(100), paidOn: "2026-11-26", paymentMethodId }), paymentMethodId).toEqual({ ok: false, reason: "not_found" });
      expect(await books.execute(mickey, { type: "CorrectExpense", expenseId, paymentMethodId }), paymentMethodId).toEqual({ ok: false, reason: "not_found" });
    }
    expect(await methodOfExpense(mickey, expenseId)).toBeNull();
    expect(await auditOf(expenseId)).toHaveLength(audit);
  });

  it("an admin by session correcting another Claimant's Expense links only that Claimant's own method, never the admin's", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const [card, adminsOwn] = [await method(mickey), await method(minnie, "Admin card")];
    const expenseId = await pay(mickey);
    expect(await books.execute(minnie, { type: "CorrectExpense", expenseId, paymentMethodId: adminsOwn })).toEqual({ ok: false, reason: "not_found" });
    ok(await books.execute(minnie, { type: "CorrectExpense", expenseId, paymentMethodId: card }));
    expect(await methodOfExpense(mickey, expenseId)).toBe(card);
  });
});

describe("Default Cash (decision P1): the payment prompt and the entry-without-a-bill sheet (both read the prompt query)", () => {
  const preselected = async (actor: Actor) => {
    const read = await books.prompt(actor);
    if (!read.ok) throw new Error(`expected the prompt, got ${JSON.stringify(read)}`);
    return read.preselectedPaymentMethodId;
  };

  it("Default Cash: an active method labelled \" cash \" is preselected, not the Claimant's other methods", async () => {
    const mickey = await named("Mickey");
    await method(mickey, "Travel card");
    const paidCash = await method(mickey, " cash ");
    await method(mickey, "Cashback card");
    expect(await preselected(mickey)).toBe(paidCash);
  });

  it("matches \"Cash\" in any case, and follows a rename into or out of it", async () => {
    const mickey = await named("Mickey");
    const wallet = await method(mickey, "Wallet");
    expect(await preselected(mickey)).toBeNull();
    ok(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: wallet, label: "CASH" }));
    expect(await preselected(mickey)).toBe(wallet);
    ok(await books.execute(mickey, { type: "EditPaymentMethod", paymentMethodId: wallet, label: "Petty cash" }));
    expect(await preselected(mickey)).toBeNull();
  });

  it("No Cash method: none is preselected and none is created for them", async () => {
    const mickey = await named("Mickey");
    expect(await preselected(mickey)).toBeNull();
    await method(mickey, "Travel card");
    expect(await preselected(mickey)).toBeNull();
    expect((await methodsOf(mickey)).map((m) => m.label)).toEqual(["Travel card"]);
  });

  it("Archived Cash: a Claimant whose only method labelled Cash is archived has none preselected", async () => {
    const mickey = await named("Mickey");
    const paidCash = await method(mickey, "Cash");
    ok(await books.execute(mickey, { type: "ArchivePaymentMethod", paymentMethodId: paidCash }));
    expect(await preselected(mickey)).toBeNull();
  });

  it("only the Claimant's own: another Claimant's Cash is never preselected, an admin's prompt included", async () => {
    const [mickey, minnie, dexter] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"]), await named("Dexter")];
    await method(mickey, "Cash");
    expect(await preselected(dexter)).toBeNull();
    expect(await preselected(minnie)).toBeNull();
    const hers = await method(minnie, "Cash");
    expect(await preselected(minnie)).toBe(hers);
  });

  it("Cash ride: the entry made with the preselected method records Cash", async () => {
    const mickey = await named("Mickey");
    const paidCash = await method(mickey, "Cash");
    const entry = ok(
      await books.execute(mickey, {
        type: "LogNoBillEntry",
        kind: "service",
        amount: { paise: 6000, currency: "INR" },
        paidOn: "2026-11-27",
        whatFor: "Auto to hardware market",
        paymentMethodId: (await preselected(mickey)) ?? undefined,
      }),
    ).events[0];
    if (entry?.type !== "ExpenseLogged") throw new Error("expected ExpenseLogged");
    const read = await books.expense(mickey, entry.expenseId);
    expect(read.ok && read.expense.paymentMethodId).toBe(paidCash);
  });

  // The preselection is the prompt's (read outside any lock); a command takes only the method it names, checked under the lock.
  it("a payment or entry naming no method records none (\"not recorded\"), even with an active Cash", async () => {
    const mickey = await named("Mickey");
    await method(mickey, "Cash");
    for (const type of ["LogExpense", "LogNoBillEntry"] as const) {
      const logged = ok(await books.execute(mickey, { type, kind: "service", amount: { paise: 6000, currency: "INR" }, paidOn: "2026-11-27", whatFor: "Auto to hardware market" })).events[0];
      if (logged?.type !== "ExpenseLogged") throw new Error("expected ExpenseLogged");
      const read = await books.expense(mickey, logged.expenseId);
      expect(read.ok && read.expense.paymentMethodId, type).toBeNull();
    }
  });

  it("Cash archived after the prompt preselected it: the entry sent with it is refused and nothing is written", async () => {
    const mickey = await named("Mickey");
    const paidCash = await method(mickey, "Cash");
    const chosen = await preselected(mickey);
    expect(chosen).toBe(paidCash);
    ok(await books.execute(mickey, { type: "ArchivePaymentMethod", paymentMethodId: paidCash }));
    const entry = { type: "LogNoBillEntry" as const, kind: "service" as const, amount: { paise: 6000, currency: "INR" as const }, paidOn: "2026-11-27", whatFor: "Auto to hardware market", paymentMethodId: chosen! };
    expect(await books.execute(mickey, entry)).toEqual({ ok: false, reason: "validation", field: "paymentMethodId" });
    expect(await db.select().from(auditLog).where(eq(auditLog.actorId, mickey.claimantId))).toHaveLength(2); // the method's create and archive only
  });
});

describe("The Payment method link's storage", () => {
  it("is refused by the database itself for another Claimant's method", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const theirs = await method(dexter);
    const expenseId = await pay(mickey);
    await expect(pool.query("update expenses set payment_method_id = $1 where id = $2", [theirs, expenseId])).rejects.toThrow(/expenses_payment_method_fk/);
  });
});
