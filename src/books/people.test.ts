import { randomInt, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { bills, claimants, expenses, nameKey, persons } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, payeeKey } from "./core";

// People, payee kind and the Orderer through Books on Postgres (SPEC-people-28dec §1, §2, §6; tasks 3.8a, 5.5).
// Persons are one team list with names unique in any case, so every name here carries a number of its own.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const tag = () => randomInt(10 ** 8);
/** A Claimant, with the linked Person their first sign-in gives them (claimants.openSession). */
const named = async (name: string): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${randomUUID()}@example.org` });
  await db.insert(persons).values({ name, claimantId: actor.claimantId });
  return actor;
};
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
let paperless = 7_000_000 + randomInt(10 ** 6);
/** Intake logs a payment screenshot to payee; person: what the reader said of the payee. */
const screenshot = async (actor: Actor, payee: string, paise: number, person?: boolean) => {
  const r = ok(
    await books.execute(
      { ...actor, via: "intake" },
      {
        type: "LogDocument",
        paperlessId: paperless++,
        read: { type: "payment", amount: rupees(paise), paidOn: "2026-11-20", payee, payeeStandsFor: [], upiRef: null, receivedAt: NOW.toISOString() },
        ...(person !== undefined && { payeeIsPerson: person }),
      },
    ),
  );
  const logged = r.events.find((e) => e.type === "ExpenseLogged");
  if (logged?.type !== "ExpenseLogged") throw new Error("expected a new payment");
  return logged.expenseId;
};
const read = async (actor: Actor, id: string) => {
  const r = await books.expense(actor, id);
  if (!r.ok) throw new Error(`expected the Expense, got ${JSON.stringify(r)}`);
  return r.expense;
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Payee kind, asked once (3.8a)", () => {
  it("a person payee is asked once; the answer is remembered, the other payments to them take it, and the next is not asked", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const daisy = `Daisy ${tag()}`;
    const first = await screenshot(mickey, daisy, 90_000, true);
    const second = await screenshot(mickey, daisy.toUpperCase(), 40_000, true);
    expect((await read(mickey, first)).askKind).toBe(true);
    expect((await read(mickey, second)).askKind).toBe(true);

    const preview = await books.preview(mickey, { type: "CorrectExpense", expenseId: first, kind: "service", whatFor: "Laser cutting" });
    const done = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: first, kind: "service", whatFor: "Laser cutting" }));
    expect(preview).toEqual(done); // preview = result
    expect(done.events).toContainEqual(expect.objectContaining({ type: "PayeeKindSet", payee: daisy, kind: "service" }));
    expect(done.events).toContainEqual({ type: "ExpenseCorrected", expenseId: second, changes: { kind: { from: "shop", to: "service" } } });
    expect(await read(mickey, first)).toMatchObject({ askKind: false, kind: "service", whatFor: "Laser cutting" });
    expect(await read(mickey, second)).toMatchObject({ askKind: false, kind: "service" });

    const third = await screenshot(mickey, ` ${daisy.toLowerCase()} `, 10_000, true);
    expect(await read(mickey, third)).toMatchObject({ askKind: false, kind: "service" });
  });

  it("each person's answer is their own (owner Q3)", async () => {
    const [mickey, minnie] = [await named(`Mickey ${tag()}`), await named(`Minnie ${tag()}`)];
    const daisy = `Daisy ${tag()}`;
    const mine = await screenshot(mickey, daisy, 5_000, true);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: mine, kind: "online" }));
    expect((await read(minnie, await screenshot(minnie, daisy, 5_000, true))).askKind).toBe(true);
  });

  it("shops are never asked: the reader said no, or nothing", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    expect((await read(mickey, await screenshot(mickey, "Sample Tools", 2_600, false))).askKind).toBe(false);
    expect((await read(mickey, await screenshot(mickey, "Sample Tools", 2_700))).askKind).toBe(false);
  });

  it("Paying someone back makes a Payback: the payee joins the names and is its Orderer, and it waits for a bill from any shop", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const daisy = `Daisy ${tag()}`;
    const id = await screenshot(mickey, daisy, 90_000, true);
    const done = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "payback" }));
    expect(done.events).toContainEqual(expect.objectContaining({ type: "PersonAdded", name: daisy }));
    expect(done.events).toContainEqual(expect.objectContaining({ type: "ExpenseCorrected", expenseId: id, changes: expect.objectContaining({ payback: { from: false, to: true } }) }));
    const e = await read(mickey, id);
    expect(e).toMatchObject({ payback: true, orderer: daisy, vendor: null, askKind: false });
    expect(e.bills).toMatchObject([{ fulfilledOn: "2026-11-20", amount: rupees(90_000), kind: null }]); // the bill still to come, from any shop
    // The next payment to her is a Payback at once.
    expect(await read(mickey, await screenshot(mickey, daisy, 1_000, true))).toMatchObject({ payback: true, orderer: daisy, askKind: false });
  });

  it("Online order: an Order waits for its goods; back to Shop, the bill is there at payment again", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const id = await screenshot(mickey, `Donald ${tag()}`, 3_000, true);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "online" }));
    expect((await read(mickey, id)).bills[0]).toMatchObject({ fulfilledOn: null });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "shop" }));
    expect((await read(mickey, id)).bills[0]).toMatchObject({ fulfilledOn: "2026-11-20" });
  });

  it("refuses a kind it does not know", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const id = await screenshot(mickey, "Sample Tools", 100);
    expect(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "gift" as "shop" })).toEqual({ ok: false, reason: "validation", field: "kind" });
  });
});

describe("Ordered by (3.8a)", () => {
  it("is stored on the payment and shown; a new name joins the list once, in any case; Me is none", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const courage = `Courage ${tag()}`;
    const [a, b] = [await screenshot(mickey, "Sample Tools", 500), await screenshot(mickey, "Sample Tools", 600)];
    const first = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a, orderedBy: courage }));
    expect(first.events.filter((e) => e.type === "PersonAdded")).toHaveLength(1);
    expect((await read(mickey, a)).orderer).toBe(courage);
    const again = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: b, orderedBy: ` ${courage.toLowerCase()}` }));
    expect(again.events.some((e) => e.type === "PersonAdded")).toBe(false);
    expect((await read(mickey, b)).orderer).toBe(courage);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a, orderedBy: null }));
    expect((await read(mickey, a)).orderer).toBeNull();
  });

  it("their own name is Me", async () => {
    const name = `Mickey ${tag()}`;
    const mickey = await named(name);
    const a = await screenshot(mickey, "Sample Tools", 700);
    expect(ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a, orderedBy: name })).events).toEqual([]);
  });

  it("the list: every name A to Z, and the three this person picked last", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const names = [`Dexter ${tag()}`, `Blossom ${tag()}`, `Bubbles ${tag()}`, `Johnny ${tag()}`];
    for (const n of names) ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: await screenshot(mickey, "Sample Tools", 800), orderedBy: n }));
    const r = await books.people(mickey);
    if (!r.ok) throw new Error("expected people");
    expect(r.picked).toEqual([names[3], names[2], names[1]]);
    const all = r.persons.map((p) => p.name);
    expect(all).toEqual([...all].sort((x, y) => x.localeCompare(y)));
    expect(all).toEqual(expect.arrayContaining(names));
  });

  it("a Payback's Orderer is its payee: Ordered by is refused on one", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const id = await screenshot(mickey, `Daisy ${tag()}`, 900, true);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "payback" }));
    expect(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, orderedBy: `Goofy ${tag()}` })).toEqual({ ok: false, reason: "validation", field: "orderedBy" });
  });

  it("Retry-safe: a lost answer then the same key adds the Person once", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const goofy = `Goofy ${tag()}`;
    const id = await screenshot(mickey, "Sample Tools", 1_100);
    const key = randomUUID();
    const once = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, orderedBy: goofy }, { idempotencyKey: key }));
    expect(ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, orderedBy: goofy }, { idempotencyKey: key }))).toEqual(once);
    expect(await db.select().from(persons).where(eq(persons.name, goofy))).toHaveLength(1);
  });
});

describe("Payback offer by payee (5.5)", () => {
  /** Mickey paid payee back; Dexter paid the shop; both hold the same invoice. */
  const shared = async (payee: (dexter: string) => string) => {
    const dexterName = `Dexter ${tag()}`;
    const [mickey, dexter] = [await named(`Mickey ${tag()}`), await named(dexterName)];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const billNo = `ST-${randomInt(10 ** 9)}`;
    const hold = async (actor: Actor, p: string, payback: boolean) => {
      const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee: p, payback, whatFor: "Stepper motors" })).events.find((e) => e.type === "BillAdded");
      if (added?.type !== "BillAdded") throw new Error("expected a Bill");
      await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, added.billId));
      return added.billId;
    };
    const payee_ = payee(dexterName);
    return { mickey, dexter, payee: payee_, mine: await hold(mickey, payee_, true), theirs: await hold(dexter, "Sample Tools", false) };
  };
  const next = async (actor: Actor, billId: string) => {
    const r = await books.items(actor, NOW);
    if (!r.ok) throw new Error("expected items");
    return r.items.find((i) => i.rule === "link_as_payback" && i.billId === billId);
  };

  it("linked: the payee is the Claimant who holds the bill, so the link is offered", async () => {
    const w = await shared((dexter) => dexter);
    expect(await next(w.mickey, w.mine)).toMatchObject({ next: "offer" });
    ok(await books.execute(w.mickey, { type: "OfferPaybackLink", billId: w.mine }));
  });

  it("unlinked: offered; the colleague's yes links the payee to them", async () => {
    const w = await shared(() => `Dex ${tag()}`);
    expect(await next(w.mickey, w.mine)).toMatchObject({ next: "offer" });
    ok(await books.execute(w.mickey, { type: "OfferPaybackLink", billId: w.mine }));
    const yes = ok(await books.execute(w.dexter, { type: "AnswerPaybackLink", billId: w.theirs, answer: "yes" }));
    expect(yes.events).toContainEqual(expect.objectContaining({ type: "PersonLinked", name: w.payee, claimantId: w.dexter.claimantId }));
    const [p] = await db.select().from(persons).where(eq(persons.name, w.payee));
    expect(p?.claimantId).toBe(w.dexter.claimantId);
  });

  it("a payee's name is not who someone is: a payee linked to another Claimant is still offered, and the yes never re-links them", async () => {
    const courageName = `Courage ${tag()}`;
    const courage = await named(courageName);
    const w = await shared(() => courageName);
    expect(await next(w.mickey, w.mine)).toMatchObject({ next: "offer" });
    ok(await books.execute(w.mickey, { type: "OfferPaybackLink", billId: w.mine }));
    const yes = ok(await books.execute(w.dexter, { type: "AnswerPaybackLink", billId: w.theirs, answer: "yes" }));
    expect(yes.events.some((e) => e.type === "PersonLinked")).toBe(false);
    const linked = await db.select().from(persons).where(eq(persons.claimantId, courage.claimantId));
    expect(linked.map((p) => p.name)).toEqual([courageName]);
  });
});

describe("One way to become a Payback (paybacks spec: Orderer the colleague)", () => {
  /** A bill of its own: each Claimant who holds it logs the same amount and number. */
  const bill = () => ({ paise: randomInt(10 ** 9, 2 ** 47), billNo: `ST-${randomInt(10 ** 9)}` });
  const hold = async (actor: Actor, payee: string, { paise, billNo }: ReturnType<typeof bill>) => {
    const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee, whatFor: "Stepper motors" })).events.find((e) => e.type === "BillAdded");
    if (added?.type !== "BillAdded") throw new Error("expected a Bill");
    await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, added.billId));
    return added.expenseId;
  };
  it("This was a Payback sets its Orderer, the payee's Person, as the Kind chip does; its Undo makes it Me again", async () => {
    const [mickey, dexter] = [await named(`Mickey ${tag()}`), await named(`Dexter ${tag()}`)];
    const dex = `Dex ${tag()}`;
    const b = bill();
    const mine = await hold(mickey, dex, b);
    await hold(dexter, "Sample Tools", b);
    const marked = ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: mine }));
    expect(marked.events).toContainEqual(expect.objectContaining({ type: "PersonAdded", name: dex }));
    expect(await read(mickey, mine)).toMatchObject({ payback: true, orderer: dex });
    ok(await books.execute(mickey, { type: "UndoMarkAsPayback", expenseId: mine }));
    expect(await read(mickey, mine)).toMatchObject({ payback: false, orderer: null });
  });

  it("r3 1: its Undo gives back the exact Orderer it had (Goofy), and with no payee the mark clears the Orderer", async () => {
    const [mickey, dexter] = [await named(`Mickey ${tag()}`), await named(`Dexter ${tag()}`)];
    const goofy = `Goofy ${tag()}`;
    for (const payee of [`Dex ${tag()}`, null]) {
      const b = bill();
      const mine = await hold(mickey, payee ?? "Sample Tools", b);
      await hold(dexter, "Sample Tools", b);
      if (!payee) await db.update(expenses).set({ payee: null }).where(eq(expenses.id, mine));
      ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: mine, orderedBy: goofy }));
      ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: mine }));
      expect(await read(mickey, mine)).toMatchObject({ payback: true, orderer: payee });
      ok(await books.execute(mickey, { type: "UndoMarkAsPayback", expenseId: mine }));
      expect(await read(mickey, mine)).toMatchObject({ payback: false, orderer: goofy });
    }
  });

  it("r4: its Undo takes the Orderer from the mark's own was, never from the request (another Claimant's Person is ignored)", async () => {
    const [mickey, dexter] = [await named(`Mickey ${tag()}`), await named(`Dexter ${tag()}`)];
    const [dexPerson] = await db.select({ id: persons.id }).from(persons).where(eq(persons.claimantId, dexter.claimantId));
    const goofy = `Goofy ${tag()}`;
    for (const before of [goofy, null]) {
      const b = bill();
      const mine = await hold(mickey, `Dex ${tag()}`, b);
      await hold(dexter, "Sample Tools", b);
      if (before) ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: mine, orderedBy: before }));
      ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: mine }));
      ok(await books.execute(mickey, { type: "UndoMarkAsPayback", expenseId: mine, ordererId: dexPerson!.id } as never));
      expect(await read(mickey, mine)).toMatchObject({ payback: false, orderer: before });
    }
  });

  it("r3 3: a Payback to Daisy made a Shop payment ordered by Daisy in one save stores Daisy", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const daisy = `Daisy ${tag()}`;
    const id = await screenshot(mickey, daisy, 4_200, true);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "payback" }));
    expect(await read(mickey, id)).toMatchObject({ payback: true, orderer: daisy });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: id, kind: "shop", orderedBy: daisy }));
    expect(await read(mickey, id)).toMatchObject({ payback: false, kind: "shop", orderer: daisy });
  });
});

describe("Same name, two Claimants (fix round 1, 3)", () => {
  it("two Mickeys each have their own Person; a typed Mickey never fails: a new unlinked one, then that one", async () => {
    const name = `Mickey ${tag()}`;
    const [a, b, goofy] = [await named(name), await named(name), await named(`Goofy ${tag()}`)];
    expect(await db.select().from(persons).where(eq(persons.name, name))).toHaveLength(2);
    const first = ok(await books.execute(goofy, { type: "CorrectExpense", expenseId: await screenshot(goofy, "Sample Tools", 300), orderedBy: name }));
    expect(first.events.filter((e) => e.type === "PersonAdded")).toHaveLength(1);
    const again = ok(await books.execute(goofy, { type: "CorrectExpense", expenseId: await screenshot(goofy, "Sample Tools", 310), orderedBy: name }));
    expect(again.events.some((e) => e.type === "PersonAdded")).toBe(false);
    // each Mickey typing the name is Me
    for (const m of [a, b]) expect(ok(await books.execute(m, { type: "CorrectExpense", expenseId: await screenshot(m, "Sample Tools", 320), orderedBy: name })).events).toEqual([]);
  });

  it('"Daisy  Duck" is "Daisy Duck": one Person, one remembered kind, in JS and in SQL alike', async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const n = tag();
    const [spaced, plain] = [` Daisy \t Duck ${n} `, `daisy duck ${n}`];
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: await screenshot(mickey, "Sample Tools", 330), orderedBy: spaced }));
    const again = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: await screenshot(mickey, "Sample Tools", 340), orderedBy: plain }));
    expect(again.events.some((e) => e.type === "PersonAdded")).toBe(false);
    // the other payment to her takes the first answer (SQL finds it), and the next is not asked (JS remembers it)
    const [x, y] = [await screenshot(mickey, spaced, 350, true), await screenshot(mickey, plain, 360, true)];
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: x, kind: "service" }));
    expect(await read(mickey, y)).toMatchObject({ askKind: false, kind: "service" });
    for (const name of [spaced, "Daisy\n", "Daisy\tDuck", "\tDaisy \n Duck\r\n"]) {
      const [{ key }] = (await db.execute<{ key: string }>(sql`select ${nameKey(sql`${name}::text`)} as key`)).rows as [{ key: string }];
      expect(key).toBe(payeeKey(name));
    }
  });

  it("two people adding one new name at once both succeed, with one Person", async () => {
    const [mickey, minnie] = [await named(`Mickey ${tag()}`), await named(`Minnie ${tag()}`)];
    const daisy = `Daisy ${tag()}`;
    const [a, b] = [await screenshot(mickey, "Sample Tools", 370), await screenshot(minnie, "Sample Tools", 380)];
    const both = await Promise.all([books.execute(mickey, { type: "CorrectExpense", expenseId: a, orderedBy: daisy }), books.execute(minnie, { type: "CorrectExpense", expenseId: b, orderedBy: daisy })]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(await db.select().from(persons).where(eq(persons.name, daisy))).toHaveLength(1);
    expect([(await read(mickey, a)).orderer, (await read(minnie, b)).orderer]).toEqual([daisy, daisy]);
  });
});

describe("The kind answer on other payments (fix round 1, 4)", () => {
  it("a payment already a Payback is never turned back by an answer", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const daisy = `Daisy ${tag()}`;
    const [first, paidBack] = [await screenshot(mickey, daisy, 4_000, true), await screenshot(mickey, daisy, 4_100, true)];
    await db.update(expenses).set({ payback: true }).where(eq(expenses.id, paidBack)); // marked before the answer
    const done = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: first, kind: "shop" }));
    expect(done.events.some((e) => e.type === "ExpenseCorrected" && e.expenseId === paidBack)).toBe(false);
    expect(await read(mickey, paidBack)).toMatchObject({ payback: true });
  });
});

// Aliases (SPEC-people §3; bill-matching "Confirmed matches teach payee aliases"): per Claimant, payee → one shop, learned
// only from an answer to a Check the owner said always holds (Always, Q1 29 Dec), and only when the payee is not the shop;
// a second shop in any answer makes it none, never again, and says so.
// Matching reads it as the shop's name, never as a tie-break.
describe("Aliases (3.8b)", () => {
  const gateway = () => `GatewayPay Merchant ${tag()}`;
  /** A shop payment Mickey typed, paid to payee on paidOn. */
  const paid = async (actor: Actor, payee: string, paise: number, paidOn = "2026-11-19") => {
    const e = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn, payee, whatFor: "Solder" })).events.find((x) => x.type === "ExpenseLogged");
    if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
    return e.expenseId;
  };
  /** Intake logs a Sample Tools invoice; the events. */
  const invoice = async (actor: Actor, paise: number, vendor = "Sample Tools") =>
    ok(
      await books.execute(
        { ...actor, via: "intake" },
        { type: "LogDocument", paperlessId: paperless++, read: { type: "bill", total: rupees(paise), billDate: "2026-11-20", vendor, platform: null, orderRef: null, expenseId: null }, billKind: "invoice", billNo: `SI-${tag()}` },
      ),
    ).events;
  /** Two payments of one amount, the nearer one to payee: the invoice lands there with a Check naming the other. */
  const checked = async (actor: Actor, payee: string, paise: number, other = `Duckburg Components ${tag()}`) => {
    const near = await paid(actor, payee, paise, "2026-11-20");
    const far = await paid(actor, other, paise, "2026-11-15");
    const raised = (await invoice(actor, paise)).find((e) => e.type === "CheckRaised");
    if (raised?.type !== "CheckRaised") throw new Error("expected a Check");
    expect(raised.expenseId).toBe(near);
    return { near, far, billId: raised.billId };
  };
  const learned = (events: readonly { type: string }[]) => events.filter((e) => e.type === "PayeeAliasLearned");

  it("Confirm with Always learns it, the preview the same as the result", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const payee = gateway();
    const { near, billId } = await checked(mickey, payee, 41_000 + randomInt(1000));
    const preview = await books.preview(mickey, { type: "ConfirmMatch", billId, always: true });
    const done = ok(await books.execute(mickey, { type: "ConfirmMatch", billId, always: true }));
    expect(preview).toEqual(done);
    expect(learned(done.events)).toEqual([{ type: "PayeeAliasLearned", expenseId: near, payee, shop: "Sample Tools" }]);
  });

  it("Only this time, or no answer to the question, learns nothing (Q1, Q3, 29 Dec)", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const payee = gateway();
    expect(learned(ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await checked(mickey, payee, 40_000 + randomInt(1000))).billId, always: false })).events)).toEqual([]);
    expect(learned(ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await checked(mickey, payee, 39_000 + randomInt(1000))).billId })).events)).toEqual([]);
  });

  it("Move on a Check with Always learns it for the payment it moves to", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const payee = gateway();
    const paise = 42_000 + randomInt(1000);
    const near = await paid(mickey, `Duckburg Components ${tag()}`, paise, "2026-11-20");
    const far = await paid(mickey, payee, paise, "2026-11-15");
    const raised = (await invoice(mickey, paise)).find((e) => e.type === "CheckRaised");
    if (raised?.type !== "CheckRaised") throw new Error("expected a Check");
    expect(raised.expenseId).toBe(near);
    const done = ok(await books.execute(mickey, { type: "MoveBill", billId: raised.billId, toExpenseId: far, always: true }));
    expect(learned(done.events)).toEqual([{ type: "PayeeAliasLearned", expenseId: far, payee, shop: "Sample Tools" }]);
  });

  // Home's "Done for you" Move asks too (owner, 29 Dec evening): the payment it moves to learns as a Check's Move does.
  const homeMove = async (paise: number) => {
    const mickey = await named(`Mickey ${tag()}`);
    const payee = gateway();
    await paid(mickey, "Sample Tools", paise);
    const other = await paid(mickey, payee, paise + 500);
    const attached = (await invoice(mickey, paise)).find((e) => e.type === "AutoAttached");
    if (attached?.type !== "AutoAttached") throw new Error("expected an auto-attach");
    return { mickey, payee, other, move: { type: "MoveAttach" as const, billId: attached.billId, toExpenseId: other } };
  };

  it("Home's Move with no answer, or Only this time, learns nothing", async () => {
    const a = await homeMove(43_000 + randomInt(1000));
    expect(learned(ok(await books.execute(a.mickey, a.move)).events)).toEqual([]);
    const b = await homeMove(41_000 + randomInt(1000));
    expect(learned(ok(await books.execute(b.mickey, { ...b.move, always: false })).events)).toEqual([]);
  });

  it("Home's Move with Always learns it for the payment it moves to", async () => {
    const { mickey, payee, other, move } = await homeMove(48_000 + randomInt(1000));
    expect(learned(ok(await books.execute(mickey, { ...move, always: true })).events)).toEqual([{ type: "PayeeAliasLearned", expenseId: other, payee, shop: "Sample Tools" }]);
  });

  it("is not learned when the payee is the shop, nor again once known", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const same = await checked(mickey, "SAMPLE TOOLS", 44_000 + randomInt(1000), "Sample Tools");
    expect(learned(ok(await books.execute(mickey, { type: "ConfirmMatch", billId: same.billId, always: true })).events)).toEqual([]);
    const payee = gateway();
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await checked(mickey, payee, 45_000 + randomInt(1000))).billId, always: true }));
    const again = await checked(mickey, payee.toLowerCase(), 46_000 + randomInt(1000));
    expect(learned(ok(await books.execute(mickey, { type: "ConfirmMatch", billId: again.billId, always: true })).events)).toEqual([]);
  });

  it("Close's move answers a Check with the aliases loaded: another shop for a known payee makes it none, not a new one", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const payee = gateway();
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await checked(mickey, payee, 52_000 + randomInt(1000))).billId, always: true }));
    const paise = 53_000 + randomInt(1000);
    const far = await paid(mickey, payee, paise, "2026-11-15");
    const near = await paid(mickey, `Duckburg Components ${tag()}`, paise, "2026-11-20");
    const raised = (await invoice(mickey, paise, "Courage Hardware")).find((e) => e.type === "CheckRaised");
    if (raised?.type !== "CheckRaised") throw new Error("expected a Check");
    expect(raised.expenseId).toBe(near);
    const done = ok(await books.execute(mickey, { type: "CloseExpense", expenseId: near, reason: "duplicate", refunds: {}, bills: { [raised.billId]: { choice: "move", toExpenseId: far } } }));
    expect(learned(done.events)).toEqual([{ type: "PayeeAliasLearned", expenseId: far, payee, shop: "", was: "Sample Tools", instead: "Courage Hardware" }]);
  });

  it("a later answer naming another shop for the payee makes it none, never again", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const payee = gateway();
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await checked(mickey, payee, 49_000 + randomInt(1000))).billId, always: true }));
    const other = async (paise: number, shop: string) => {
      const near = await paid(mickey, payee, paise, "2026-11-20");
      await paid(mickey, `Duckburg Components ${tag()}`, paise, "2026-11-15");
      const raised = (await invoice(mickey, paise, shop)).find((e) => e.type === "CheckRaised");
      if (raised?.type !== "CheckRaised") throw new Error("expected a Check");
      return { near, billId: raised.billId };
    };
    const second = await other(50_000 + randomInt(1000), "Courage Hardware");
    const done = ok(await books.execute(mickey, { type: "ConfirmMatch", billId: second.billId }));
    expect(learned(done.events)).toEqual([{ type: "PayeeAliasLearned", expenseId: second.near, payee, shop: "", was: "Sample Tools", instead: "Courage Hardware" }]);
    // Neither shop again: a third answer learns nothing, and matching no longer ranks the payee as Sample Tools.
    expect(learned(ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await other(51_000 + randomInt(1000), "Sample Tools")).billId, always: true })).events)).toEqual([]);
  });

  it("matching reads it as the shop: the gateway's payment comes first, yet two fitting payments still raise a Check; each Claimant's own", async () => {
    const [mickey, minnie] = [await named(`Mickey ${tag()}`), await named(`Minnie ${tag()}`)];
    const payee = gateway();
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId: (await checked(mickey, payee, 47_000 + randomInt(1000))).billId, always: true }));
    const paise = 48_000 + randomInt(1000);
    const mine = await paid(mickey, payee, paise, "2026-11-15");
    await paid(mickey, `Duckburg Components ${tag()}`, paise, "2026-11-20");
    expect(await invoice(mickey, paise)).toContainEqual(expect.objectContaining({ type: "CheckRaised", expenseId: mine }));
    // Minnie never confirmed it: the nearer payment comes first.
    await paid(minnie, payee, paise, "2026-11-15");
    const nearer = await paid(minnie, `Duckburg Components ${tag()}`, paise, "2026-11-20");
    expect(await invoice(minnie, paise)).toContainEqual(expect.objectContaining({ type: "CheckRaised", expenseId: nearer }));
  });
});

// 2.8a's Orderer: "+ Payment with no bill" takes Ordered by as the What for? step does (SPEC-people §2), one way for both.
describe("Ordered by on a payment with no bill (2.8a)", () => {
  const entry = (actor: Actor, orderedBy: string | null, extra: { payback?: true; payee?: string } = {}) =>
    books.execute(actor, { type: "LogNoBillEntry", kind: "shop", amount: rupees(12_000), paidOn: "2026-11-20", whatFor: "Glue", payee: "Gizmo Parts Bazaar", orderedBy, ...extra });
  const loggedId = (r: Result) => (ok(r).events.find((e) => e.type === "ExpenseLogged") as { expenseId: string }).expenseId;

  it("stores the Person picked; a new name joins the list; the preview is the result", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const courage = `Courage ${tag()}`;
    const preview = await books.preview(mickey, { type: "LogNoBillEntry", kind: "shop", amount: rupees(12_000), paidOn: "2026-11-20", whatFor: "Glue", orderedBy: courage });
    expect(ok(preview).events).toContainEqual(expect.objectContaining({ type: "PersonAdded", name: courage }));
    const id = loggedId(await entry(mickey, courage));
    expect(await read(mickey, id)).toMatchObject({ orderer: courage, bills: [{ kind: "no_bill" }] });
  });

  it("their own name and null are Me; refused on a Payback, whose Orderer is its payee", async () => {
    const mickey = await named(`Mickey ${tag()}`);
    const me = (await db.select({ name: claimants.name }).from(claimants).where(eq(claimants.id, mickey.claimantId)))[0]!.name;
    expect((await read(mickey, loggedId(await entry(mickey, me)))).orderer).toBeNull();
    expect((await read(mickey, loggedId(await entry(mickey, null)))).orderer).toBeNull();
    expect(await entry(mickey, `Daisy ${tag()}`, { payback: true, payee: `Daisy ${tag()}` })).toEqual({ ok: false, reason: "validation", field: "orderedBy" });
  });
});
