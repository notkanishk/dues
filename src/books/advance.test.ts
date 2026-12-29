import { randomUUID } from "node:crypto";
import { and, count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, type CloseReason, type LogExpense, MAKERSPACE } from "./core";
import { named } from "@/test/people";

// The Advance through Books' Interface against a real Postgres (DATABASE_URL): identity-access "Advance is a personal
// amount on a Fund"; expense-tracking "Advance balance", "Home lists and the Advance block", "Funds and Purposes work with
// the Advance on or off", "Closing what is left of an Order". Every figure is the spec's, typed by hand. Fresh Claimants.

const NOW = new Date("2026-11-27T10:00:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });

const ok = (result: Result) => {
  if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result;
};
const fund = async (actor: Actor, name = "Travel grant") => {
  const event = ok(await books.execute(actor, { type: "CreateFund", name })).events[0];
  if (event?.type !== "FundCreated") throw new Error("expected FundCreated");
  return event.fundId;
};
/** A Payment in a Fund: a shop Expense, an online Order, or an entry without a bill. Returns the Expense and its first Bill. */
const pay = async (actor: Actor, fundId: string, paise: number, kind: LogExpense["kind"] | "entry" = "shop") => {
  const command =
    kind === "entry"
      ? ({ type: "LogNoBillEntry", kind: "service", amount: rupees(paise), paidOn: "2026-11-26", whatFor: "Auto to hardware market", fundId } as const)
      : ({ type: "LogExpense", kind, amount: rupees(paise), paidOn: "2026-11-26", payee: "Gizmo Parts Bazaar", fundId } as const);
  const events = ok(await books.execute(actor, command)).events;
  const [logged, bill] = events;
  if (logged?.type !== "ExpenseLogged" || bill?.type !== "BillAdded") throw new Error("expected ExpenseLogged and BillAdded");
  return { expenseId: logged.expenseId, billId: bill.billId };
};
const setAdvance = (actor: Actor, fundId: string, paise: number | null) =>
  books.execute(actor, { type: "SetAdvance", fundId, total: paise === null ? null : rupees(paise) });
const blocks = async (actor: Actor) => {
  const read = await books.advances(actor);
  if (!read.ok) throw new Error(`expected advances, got ${JSON.stringify(read)}`);
  return read.advances;
};
const blockOf = async (actor: Actor, fundId: string) => (await blocks(actor)).find((b) => b.fundId === fundId);
const leftOf = async (actor: Actor, fundId: string) => (await blockOf(actor, fundId))?.left?.paise;
const advanceAudit = (actor: Actor) =>
  db.select().from(auditLog).where(and(eq(auditLog.actorId, actor.claimantId), eq(auditLog.entity, "advance"))).orderBy(auditLog.id);

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Advance is a personal amount on a Fund", () => {
  it("Default off: a new Claimant's Advance is off on every Fund, and every block is hidden", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    // Other tests' team Funds are in the shared database too: every block is hidden, Makerspace and Travel grant among them.
    const all = await blocks(mickey);
    expect(all.every((b) => b.state === "hidden" && b.total === null && b.left === null)).toBe(true);
    expect(all.filter((b) => [MAKERSPACE, travel].includes(b.fundId))).toEqual([
      { fundId: MAKERSPACE, name: "Makerspace", total: null, left: null, state: "hidden" },
      { fundId: travel, name: "Travel grant", total: null, left: null, state: "hidden" },
    ]);
  });

  it("Turn on: ₹10,000.00 on Makerspace makes the total ₹10,000.00, audited as AdvanceTurnedOn off → on", async () => {
    const mickey = await named("Mickey");
    expect(ok(await setAdvance(mickey, MAKERSPACE, 1_000_000)).events).toEqual([
      { type: "AdvanceTurnedOn", fundId: MAKERSPACE, claimantId: mickey.claimantId, total: rupees(1_000_000) },
    ]);
    expect(await blockOf(mickey, MAKERSPACE)).toEqual({ fundId: MAKERSPACE, name: "Makerspace", total: rupees(1_000_000), left: rupees(1_000_000), state: "green" });
    expect(await advanceAudit(mickey)).toMatchObject([
      { command: "SetAdvance", event: "AdvanceTurnedOn", entityId: MAKERSPACE, ownerId: mickey.claimantId, fromState: "off", toState: "on" },
    ]);
  });

  it("Edit the total: ₹10,000.00 to ₹15,000.00 is the total and no top-up record; the audit log keeps the change", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000);
    expect(ok(await setAdvance(mickey, MAKERSPACE, 1_500_000)).events).toEqual([
      { type: "AdvanceTotalChanged", fundId: MAKERSPACE, claimantId: mickey.claimantId, from: rupees(1_000_000), to: rupees(1_500_000) },
    ]);
    // The total is replaced, not topped up: ₹15,000.00 − ₹2,500.00.
    expect(await blockOf(mickey, MAKERSPACE)).toMatchObject({ total: rupees(1_500_000), left: rupees(1_250_000) });
    expect((await advanceAudit(mickey)).map((r) => [r.event, r.fromState, r.toState])).toEqual([
      ["AdvanceTurnedOn", "off", "on"],
      ["AdvanceTotalChanged", "on", "on"],
    ]);
    // The same total again changes nothing and writes nothing.
    expect(ok(await setAdvance(mickey, MAKERSPACE, 1_500_000)).events).toEqual([]);
    expect(await advanceAudit(mickey)).toHaveLength(2);
  });

  it("Turn off: the block is hidden; turning it on again starts from the total entered then", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    expect(ok(await setAdvance(mickey, MAKERSPACE, null)).events).toEqual([{ type: "AdvanceTurnedOff", fundId: MAKERSPACE, claimantId: mickey.claimantId }]);
    expect(await blockOf(mickey, MAKERSPACE)).toEqual({ fundId: MAKERSPACE, name: "Makerspace", total: null, left: null, state: "hidden" });
    expect(ok(await setAdvance(mickey, MAKERSPACE, null)).events).toEqual([]); // already off: nothing changes
    ok(await setAdvance(mickey, MAKERSPACE, 500_000));
    expect(await blockOf(mickey, MAKERSPACE)).toMatchObject({ total: rupees(500_000), state: "green" });
    expect((await advanceAudit(mickey)).map((r) => [r.event, r.fromState, r.toState])).toEqual([
      ["AdvanceTurnedOn", "off", "on"],
      ["AdvanceTurnedOff", "on", "off"],
      ["AdvanceTurnedOn", "off", "on"],
    ]);
  });

  it("Never shared: on a team Fund one Claimant's Advance is not another's, and theirs is unaffected", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    ok(await setAdvance(dexter, MAKERSPACE, 300_000));
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000);
    expect(await blockOf(dexter, MAKERSPACE)).toMatchObject({ total: rupees(300_000), left: rupees(300_000) });
    expect(await blockOf(mickey, MAKERSPACE)).toMatchObject({ total: rupees(1_000_000), left: rupees(750_000) });
    ok(await setAdvance(mickey, MAKERSPACE, null));
    expect(await blockOf(dexter, MAKERSPACE)).toMatchObject({ total: rupees(300_000), state: "green" });
    // Courage has none: Makerspace is a team Fund, yet no Advance of anyone's shows on it.
    expect(await blockOf(await named(), MAKERSPACE)).toMatchObject({ total: null, state: "hidden" });
  });

  it("is never visible to an admin by session either: an admin's blocks are their own Advance over their own Expenses", async () => {
    const [dexter, minnie] = [await named("Dexter"), await named("Minnie", ["claimant", "admin"])];
    ok(await setAdvance(dexter, MAKERSPACE, 300_000));
    await pay(dexter, MAKERSPACE, 100_000);
    expect(await blockOf(minnie, MAKERSPACE)).toMatchObject({ total: null, state: "hidden" });
    ok(await setAdvance(minnie, MAKERSPACE, 1_000_000));
    expect(await blockOf(minnie, MAKERSPACE)).toMatchObject({ total: rupees(1_000_000), left: rupees(1_000_000) }); // Dexter's ₹1,000.00 not in it
    expect(await blockOf(dexter, MAKERSPACE)).toMatchObject({ total: rupees(300_000), left: rupees(200_000) }); // and Minnie's turn-on not in his
  });

  it("is set only on a Fund the Claimant has: another's private Fund or none is not_found; a bad total is validation", async () => {
    const [mickey, dexter, minnie] = [await named("Mickey"), await named("Dexter"), await named("Minnie", ["claimant", "admin"])];
    const travel = await fund(mickey);
    const audit = async () => (await db.select({ n: count() }).from(auditLog).where(eq(auditLog.entity, "advance")))[0]!.n;
    const before = await audit();
    expect(await setAdvance(dexter, travel, 1_000_000)).toEqual({ ok: false, reason: "not_found" });
    expect(await setAdvance(minnie, travel, 1_000_000)).toEqual({ ok: false, reason: "not_found" });
    expect(await setAdvance(dexter, randomUUID(), 1_000_000)).toEqual({ ok: false, reason: "not_found" });
    expect(await setAdvance(dexter, "constructor", 1_000_000)).toEqual({ ok: false, reason: "not_found" });
    for (const total of [rupees(-1), rupees(1.5), { paise: 100, currency: "USD" }, "10000", undefined])
      expect(await books.execute(mickey, { type: "SetAdvance", fundId: travel, total } as never)).toEqual({ ok: false, reason: "validation", field: "total" });
    expect(await audit()).toBe(before);
    expect(await blockOf(mickey, travel)).toMatchObject({ state: "hidden" });
  });

  it("refuses an Actor without the claimant role, for the command and the query", async () => {
    const roleless: Actor = { ...(await named()), roles: [] };
    expect(await setAdvance(roleless, MAKERSPACE, 1_000_000)).toEqual({ ok: false, reason: "forbidden" });
    expect(await books.advances(roleless)).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("The Advance's storage", () => {
  it("is one total in paise per Claimant and Fund, with no currency column of its own: Dues reads every Advance as INR", async () => {
    const { rows } = await pool.query("select column_name from information_schema.columns where table_name = 'fund_settings' and column_name like 'advance%'");
    expect(rows.map((r) => r.column_name)).toEqual(["advance_paise"]);
  });
});

describe("Advance balance", () => {
  it("Payment lowers it: ₹10,000.00 total and a ₹2,500.00 Payment in Makerspace leave ₹7,500.00", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000);
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000);
  });

  it("Refund raises it: a ₹500.00 Refund on a Makerspace Expense marked received raises it by ₹500.00, not before", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    const { billId } = await pay(mickey, MAKERSPACE, 250_000, "online");
    const refund = ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(50_000) })).events.find((e) => e.type === "RefundExpected");
    if (refund?.type !== "RefundExpected") throw new Error("expected RefundExpected");
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000); // expected is not received
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund.refundId, refundedOn: "2026-11-27" }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(800_000);
  });

  it("Refund received for less raises it by what came back: ₹500.00 expected, ₹480.00 received → ₹7,980.00 (owner decision A3)", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    const { billId } = await pay(mickey, MAKERSPACE, 250_000, "online");
    const refund = ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(50_000) })).events.find((e) => e.type === "RefundExpected");
    if (refund?.type !== "RefundExpected") throw new Error("expected RefundExpected");
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund.refundId, refundedOn: "2026-11-27", amount: rupees(48_000) }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(798_000);
  });

  it("Other Fund untouched: a ₹4,000.00 Payment in \"Travel grant\", with no Advance on, leaves Makerspace's ₹7,500.00", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000);
    await pay(mickey, travel, 400_000);
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000);
    expect(await blockOf(mickey, travel)).toMatchObject({ state: "hidden", left: null });
  });

  it("Below zero: ₹10,000.00 total and ₹10,300.00 paid leave −₹300.00, and the block is red", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 1_030_000);
    expect(await blockOf(mickey, MAKERSPACE)).toMatchObject({ total: rupees(1_000_000), left: rupees(-30_000), state: "red" });
  });

  it("Moving an Expense from \"Travel grant\" into Makerspace lowers Makerspace by its Payment; moving it back raises it again", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    ok(await setAdvance(mickey, travel, 500_000));
    const { expenseId } = await pay(mickey, travel, 400_000);
    expect([await leftOf(mickey, MAKERSPACE), await leftOf(mickey, travel)]).toEqual([1_000_000, 100_000]);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, fundId: MAKERSPACE }));
    expect([await leftOf(mickey, MAKERSPACE), await leftOf(mickey, travel)]).toEqual([600_000, 500_000]);
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId, fundId: travel }));
    expect([await leftOf(mickey, MAKERSPACE), await leftOf(mickey, travel)]).toEqual([1_000_000, 100_000]);
  });

  it("Not claiming: with the Advance on, Advance left does not rise when ₹270.00 of an Order is written off", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    const { billId } = await pay(mickey, MAKERSPACE, 27_000, "online");
    ok(await books.execute(mickey, { type: "CloseOrder", billId, choice: "not_claiming" }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(973_000);
  });

  it("a written-off Refund does not raise it either: closing the Expense as written off leaves it where the Payment put it", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    const { expenseId, billId } = await pay(mickey, MAKERSPACE, 250_000, "online");
    const refund = ok(await books.execute(mickey, { type: "ExpectRefund", billId, amount: rupees(50_000) })).events.find((e) => e.type === "RefundExpected");
    if (refund?.type !== "RefundExpected") throw new Error("expected RefundExpected");
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "written_off", refunds: { [refund.refundId]: "written_off" } }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000);
  });
});

describe("Advance left out of range", () => {
  it("is refused, not rounded: Payments summing past the safe-integer range throw instead of reading ₹1 short", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    ok(await setAdvance(mickey, travel, 1_000_000));
    // 2⁵² + (2⁵² + 1) = 2⁵³ + 1 paise: each a valid Payment, their sum past Number.MAX_SAFE_INTEGER.
    await pay(mickey, travel, 2 ** 52);
    await pay(mickey, travel, 2 ** 52 + 1);
    await expect(books.advances(mickey)).rejects.toThrow(RangeError);
  });
});

describe("Closing an Expense with the Advance on", () => {
  // FUNCTIONAL §7: a duplicate is the same payment logged twice, so only one of the two is a Payment. W2.9: "With the
  // Advance on, the amount stays spent" for what is not claimed, so written off stays counted.
  it.each([
    ["duplicate", "counts the payment once: two ₹2,500.00 Expenses, one closed as duplicate, leave ₹7,500.00", 750_000],
    ["written_off", "stays spent: two ₹2,500.00 Expenses, one closed as written off, leave ₹5,000.00", 500_000],
  ] as const)("closed as %s %s", async (reason, _, left) => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000);
    const { expenseId } = await pay(mickey, MAKERSPACE, 250_000);
    expect(await leftOf(mickey, MAKERSPACE)).toBe(500_000);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason, refunds: {} }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(left);
  });
});

// Owner decision A4 (27 Nov 2026): an Expense closed as duplicate counts for neither its Payment nor its Refunds.
describe("An Expense closed as duplicate with the Advance on", () => {
  const refundOn = async (actor: Actor, billId: string, paise: number) => {
    const made = ok(await books.execute(actor, { type: "ExpectRefund", billId, amount: rupees(paise) })).events.find((e) => e.type === "RefundExpected");
    if (made?.type !== "RefundExpected") throw new Error("expected RefundExpected");
    return made.refundId;
  };

  it("drops its received Refund too: two ₹2,500.00 Orders, ₹500.00 back on one, that one closed as duplicate → ₹7,500.00, not ₹8,000.00", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000, "online");
    const { expenseId, billId } = await pay(mickey, MAKERSPACE, 250_000, "online");
    const refundId = await refundOn(mickey, billId, 50_000);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId, refundedOn: "2026-11-27" }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(550_000);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "duplicate", refunds: {} }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000);
  });

  it("drops a Refund received after closing: ₹500.00 kept expected on the duplicate, then received, leaves ₹7,500.00", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000, "online");
    const { expenseId, billId } = await pay(mickey, MAKERSPACE, 250_000, "online");
    const refundId = await refundOn(mickey, billId, 50_000);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "duplicate", refunds: { [refundId]: "expected" } }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId, refundedOn: "2026-11-28" }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(750_000);
  });

  it("keeps a written-off one's received Refund: ₹500.00 back on an Order closed as written off still raises it: ₹5,500.00", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 250_000, "online");
    const { expenseId, billId } = await pay(mickey, MAKERSPACE, 250_000, "online");
    const refundId = await refundOn(mickey, billId, 50_000);
    ok(await books.execute(mickey, { type: "MarkRefundReceived", refundId, refundedOn: "2026-11-27" }));
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId, reason: "written_off", refunds: {} }));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(550_000);
  });
});

describe("A draft Expense with the Advance on", () => {
  // ponytail: the spec is silent on drafts; held out of Σ Payments until the owner confirms (see advancesOf).
  it("is no Payment until confirmed: a ₹2,500.00 draft in Makerspace leaves ₹10,000.00", async () => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    const { expenseId } = await pay(mickey, MAKERSPACE, 250_000);
    // No command makes a draft yet (Intake does, later): the row is set as Intake will write it.
    await db.update(expenses).set({ draft: true }).where(eq(expenses.id, expenseId));
    expect(await leftOf(mickey, MAKERSPACE)).toBe(1_000_000);
  });
});

describe("Home Advance block", () => {
  // ₹10,000.00 total; ₹15% of it is ₹1,500.00.
  const leftAt = async (left: number) => {
    const mickey = await named("Mickey");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    await pay(mickey, MAKERSPACE, 1_000_000 - left);
    return (await blockOf(mickey, MAKERSPACE))!.state;
  };

  it("Green: ₹1,600.00 or more left of ₹10,000.00, and ₹1,500.01", async () => {
    expect(await leftAt(160_000)).toBe("green");
    expect(await leftAt(150_001)).toBe("green");
  });

  it("Amber: ₹1,500.00 left, 15% of ₹10,000.00, down to ₹0.00", async () => {
    expect(await leftAt(150_000)).toBe("amber");
    expect(await leftAt(0)).toBe("amber");
  });

  it("Red: below zero, from −₹0.01", async () => {
    expect(await leftAt(-1)).toBe("red");
  });

  it("One block per Fund: the Advance on for two Funds gives a block for each, in the Claimant's order", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    ok(await books.execute(mickey, { type: "OrderFunds", fundIds: [travel, MAKERSPACE] }));
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    ok(await setAdvance(mickey, travel, 500_000));
    expect((await blocks(mickey)).filter((b) => b.state !== "hidden").map((b) => [b.name, b.state])).toEqual([
      ["Travel grant", "green"],
      ["Makerspace", "green"],
    ]);
  });
});

describe("Funds and Purposes work with the Advance on or off", () => {
  it("Advance off: a Claimant still chooses Funds, uses Purposes and logs into each; turning it on changes neither", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const trip = ok(await books.execute(mickey, { type: "CreatePurpose", name: "Robotics trip", fundId: travel })).events[0];
    if (trip?.type !== "PurposeCreated") throw new Error("expected PurposeCreated");
    const log = async () => {
      const { expenseId } = await pay(mickey, travel, 10_000);
      const read = await books.expense(mickey, expenseId);
      return read.ok && [read.expense.fundId, read.expense.purposeId];
    };
    const promptOff = await books.prompt(mickey);
    expect(await log()).toEqual([travel, trip.purposeId]);
    ok(await setAdvance(mickey, travel, 500_000));
    expect(await log()).toEqual([travel, trip.purposeId]);
    const promptOn = await books.prompt(mickey);
    if (!promptOff.ok || !promptOn.ok) throw new Error("expected prompts");
    expect(promptOn.purposes).toEqual(promptOff.purposes);
    expect(promptOn.funds.map((f) => f.id)).toEqual(promptOff.funds.map((f) => f.id));
    expect(promptOn.preselectedFundId).toBe(promptOff.preselectedFundId);
  });
});

describe("Funds on the upload prompt: the chip", () => {
  const chipOf = async (actor: Actor, fundId: string) => {
    const read = await books.prompt(actor);
    if (!read.ok) throw new Error(`expected prompt, got ${JSON.stringify(read)}`);
    return read.funds.find((f) => f.id === fundId)?.chip;
  };

  it("Chip with the Advance: \"Makerspace\" while off, \"Makerspace · Advance\" while on, and \"Makerspace\" again once off", async () => {
    const mickey = await named("Mickey");
    expect(await chipOf(mickey, MAKERSPACE)).toBe("Makerspace");
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    expect(await chipOf(mickey, MAKERSPACE)).toBe("Makerspace · Advance");
    ok(await setAdvance(mickey, MAKERSPACE, null));
    expect(await chipOf(mickey, MAKERSPACE)).toBe("Makerspace");
  });

  it("is the Claimant's own: another Claimant's Advance on Makerspace, an admin's included, leaves their chip \"Makerspace\"", async () => {
    const [mickey, dexter, minnie] = [await named("Mickey"), await named("Dexter"), await named("Minnie", ["claimant", "admin"])];
    ok(await setAdvance(mickey, MAKERSPACE, 1_000_000));
    expect(await chipOf(dexter, MAKERSPACE)).toBe("Makerspace");
    expect(await chipOf(minnie, MAKERSPACE)).toBe("Makerspace");
    ok(await setAdvance(minnie, MAKERSPACE, 1_000_000));
    expect(await chipOf(dexter, MAKERSPACE)).toBe("Makerspace");
  });

  it("names any Fund the same way: \"Travel grant · Advance\" with its Advance on", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    ok(await setAdvance(mickey, travel, 500_000));
    expect(await chipOf(mickey, travel)).toBe("Travel grant · Advance");
    expect(await chipOf(mickey, MAKERSPACE)).toBe("Makerspace");
  });
});

// Property (expense-tracking "Advance balance"): for random command sequences across two Funds, every Advance left the
// query returns equals the formula worked out here from the commands Books accepted, independently of how Books stores
// or sums them: total − Σ Payments + Σ Refunds received (+ Σ Reimbursements received, none before Claims), whether a
// partial Refund's Bill is claimed net or in full and whatever difference is claimed (O4, A3b, no money moves), where an
// Expense closed as duplicate counts for neither its Payment nor its Refunds (FUNCTIONAL §7, owner decision A4) and one
// closed as written off still counts for both (W2.9).
describe("Advance left, for any command sequence across two Funds", () => {
  // ponytail: a seeded generator instead of a property-testing dependency, as in core.test.ts; same seed, same runs.
  // Steps aim at a rare path until it is met (see aim), so any seed reaches every counter below: SEED_ADVANCE tries another.
  let seed = Number(process.env.SEED_ADVANCE ?? 0xad80);
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  const pick = <T>(xs: readonly T[]) => xs[next() % xs.length]!;
  const amount = () => 1 + (next() % 500_000); // up to ₹5,000.00

  it("equals total − Σ Payments + Σ Refunds received, per Fund, after every step of 4 runs of 30 commands", async () => {
    const kinds = new Set<string>();
    let partials = 0; // partial Refunds alternate net and in full, so every seed meets both
    // A rare path not yet met is aimed at when its step comes up, so any seed meets every counter below, not one chosen.
    const aim = (k: string) => !kinds.has(k);
    for (let run = 0; run < 4; run++) {
      const mickey = await named("Mickey");
      const travel = await fund(mickey);
      const fundIds = [MAKERSPACE, travel];
      // Both on from the start, so most steps check a live Advance; SetAdvance turns one off a quarter of the time.
      const total: Record<string, number | null> = { [MAKERSPACE]: 1_000_000, [travel]: 500_000 };
      for (const fundId of fundIds) ok(await setAdvance(mickey, fundId, total[fundId]!));
      const model: {
        expenseId: string;
        billId: string;
        fundId: string;
        paise: number;
        /** An Order whose expected Bill is still there: a Refund can come from it. */
        awaiting: boolean;
        /** An entry without a bill: its corrected Payment carries its No bill, and the Payment is what the Advance counts. */
        entry: boolean;
        closed: CloseReason | null;
        /** paise: expected; back: what actually came back, once received; full: a partial Refund claimed in full, history only. */
        refunds: { id: string; paise: number; received: boolean; back?: number; full?: boolean }[];
      }[] = [];
      for (let step = 0; step < 30; step++) {
        const expense = model.length ? pick(model) : undefined;
        // Any Refund still expected, on any Expense: picking an Expense first rarely lands on one.
        const expected = model.flatMap((e) => e.refunds.filter((r) => !r.received));
        // Claimed in full is never received (owner, 4 Dec): refused, so Advance left never rises by it. Tried now and then,
        // not picked with the rest: as they pile up they would crowd out the Refunds that can be received.
        const full = expected.filter((r) => r.full);
        // Until a difference is claimed, one on an open Expense: a closed one refuses Claim the difference.
        const onOpen = model.filter((e) => !e.closed).flatMap((e) => e.refunds.filter((r) => !r.received && !r.full));
        const receivable = aim("ClaimRefundShortfall:true") && onOpen.length ? onOpen : expected.filter((r) => !r.full);
        const refund =
          full.length && (aim("MarkRefundReceived in full:false") || !receivable.length || next() % 8 === 0) ? pick(full) : receivable.length ? pick(receivable) : undefined;
        // Refunds received short on an open Expense: a closed one refuses Claim the difference.
        const shortOnOpen = model.filter((e) => !e.closed).flatMap((e) => e.refunds.filter((r) => r.received && r.back! < r.paise));
        const roll = next() % 10;
        let result: Result;
        if (roll === 0) {
          const fundId = pick(fundIds);
          const paise = next() % 4 === 0 ? null : amount();
          result = await setAdvance(mickey, fundId, paise);
          if (result.ok) total[fundId] = paise;
          kinds.add(`SetAdvance:${result.ok}`);
        } else if (roll <= 2 || !expense) {
          const fundId = pick(fundIds);
          const kind = pick(["online", "shop", "entry"] as const);
          const paise = amount();
          const made = await pay(mickey, fundId, paise, kind);
          model.push({ ...made, fundId, paise, awaiting: kind === "online", entry: kind === "entry", closed: null, refunds: [] });
          result = { ok: true, events: [], jobs: [] };
          kinds.add(kind === "entry" ? "LogNoBillEntry:true" : "LogExpense:true");
        } else if (roll === 3) {
          const fundId = pick(fundIds);
          result = await books.execute(mickey, { type: "CorrectExpense", expenseId: expense.expenseId, fundId });
          if (result.ok) expense.fundId = fundId;
          kinds.add(`CorrectExpense fund:${result.ok}`);
        } else if (roll === 4) {
          // An open entry half the time: its corrected Payment carries its No bill, a path of its own.
          const entries = model.filter((e) => e.entry && !e.closed);
          const correcting = entries.length && next() % 2 ? pick(entries) : expense;
          const paise = amount();
          result = await books.execute(mickey, { type: "CorrectExpense", expenseId: correcting.expenseId, amount: rupees(paise) });
          if (result.ok) correcting.paise = paise;
          kinds.add(`CorrectExpense ${correcting.entry ? "entry " : ""}amount:${result.ok}`);
        } else if ((roll === 9 || (roll >= 5 && aim("ClaimRefundShortfall:true"))) && shortOnOpen.length) {
          // Claim the difference (A3b): a No bill, no money moved, so Advance left stays where it was.
          const short = pick(shortOnOpen);
          result = await books.execute(mickey, { type: "ClaimRefundShortfall", refundId: short.id });
          kinds.add(`ClaimRefundShortfall:${result.ok}`);
        } else if (roll === 8 && (aim("ExpectRefund partial net:true") || aim("ExpectRefund partial full:true") || (!aim("CloseOrder:true") && next() % 2))) {
          // A partial Refund on a Fulfilled Bill (O4), net or in full: a shop Expense's or an entry's Bill was Fulfilled when paid.
          const fulfilled = model.filter((e) => !e.awaiting && !e.closed);
          const on = fulfilled.length ? pick(fulfilled) : expense;
          const paise = 1 + (next() % Math.max(1, Math.floor(on.paise / 2)));
          const claimAs = partials++ % 2 ? ("full" as const) : ("net" as const);
          result = await books.execute(mickey, { type: "ExpectRefund", billId: on.billId, amount: rupees(paise), reason: "partial", claimAs });
          const made = result.ok ? result.events.find((e) => e.type === "RefundExpected") : undefined;
          if (made?.type === "RefundExpected") on.refunds.push({ id: made.refundId, paise, received: false, full: claimAs === "full" });
          kinds.add(`ExpectRefund partial ${claimAs}:${result.ok}`);
        } else if (roll === 5 || roll === 9) {
          // An open Order when there is one: closing would otherwise leave few Bills a Refund can come from.
          const open = model.filter((e) => e.awaiting && !e.closed);
          const order = open.length ? pick(open) : expense;
          const paise = 1 + (next() % Math.max(1, Math.floor(order.paise / 2)));
          result = await books.execute(mickey, { type: "ExpectRefund", billId: order.billId, amount: rupees(paise) });
          const made = result.ok ? result.events.find((e) => e.type === "RefundExpected") : undefined;
          if (made?.type === "RefundExpected") order.refunds.push({ id: made.refundId, paise, received: false });
          kinds.add(`ExpectRefund:${result.ok}`);
        } else if (roll === 6 && refund) {
          // What came back (A3): the expected amount, a fee taken (so a difference can be claimed), or a little extra.
          const short = Math.max(1, refund.paise - 1 - (next() % 2000));
          const back = aim("MarkRefundReceived:true") ? undefined : aim("ClaimRefundShortfall:true") ? short : pick([undefined, short, refund.paise + 1 + (next() % 2000)]);
          result = await books.execute(mickey, { type: "MarkRefundReceived", refundId: refund.id, refundedOn: "2026-11-27", ...(back && { amount: rupees(back) }) });
          if (refund.full) expect(result).toEqual({ ok: false, reason: "invalid_transition" });
          if (result.ok) Object.assign(refund, { received: true, back: back ?? refund.paise });
          kinds.add(`MarkRefundReceived${refund.full ? " in full" : back ? " differs" : ""}:${result.ok}`);
        } else if (roll === 7) {
          // Every expected Refund stays expected, so a later MarkRefundReceived may still reach it.
          // Half the time one with a Refund, so a duplicate's Refund is received before or after it closes.
          const withRefunds = model.filter((e) => e.refunds.length && !e.closed);
          const withReceived = withRefunds.filter((e) => e.refunds.some((r) => r.received));
          const closing =
            withReceived.length && aim("duplicate with a Refund received") ? pick(withReceived) : withRefunds.length && next() % 2 ? pick(withRefunds) : expense;
          // One with a Refund received closes as a duplicate half the time, so its Refund leaves Advance left (A4).
          const duplicate = closing.refunds.some((r) => r.received) && (aim("duplicate with a Refund received") || next() % 2);
          const reason = duplicate ? "duplicate" : (["duplicate", "written_off"] as const).find((r) => aim(`CloseExpense ${r}:true`)) ?? pick(["duplicate", "written_off"] as const);
          // Claimed in full is not asked about (owner, 4 Dec).
          const refunds = Object.fromEntries(closing.refunds.filter((r) => !r.received && !r.full).map((r) => [r.id, "expected" as const]));
          result = await books.execute(mickey, { type: "CloseExpense", expenseId: closing.expenseId, reason, refunds });
          if (result.ok) closing.closed = reason;
          kinds.add(`CloseExpense ${reason}:${result.ok}`);
        } else {
          // Not claiming the rest of an Order: written off, never received. An open Order when there is one.
          const open = model.filter((e) => e.awaiting && !e.closed);
          const order = open.length && (aim("CloseOrder:true") || next() % 2) ? pick(open) : expense;
          result = await books.execute(mickey, { type: "CloseOrder", billId: order.billId, choice: "not_claiming" });
          if (result.ok) order.awaiting = false;
          kinds.add(`CloseOrder:${result.ok}`);
        }
        if (!result.ok && !["invalid_transition", "validation", "not_found"].includes(result.reason)) throw new Error(JSON.stringify(result));

        const read = await blocks(mickey);
        for (const fundId of fundIds) {
          const t = total[fundId] ?? null;
          const mine = model.filter((e) => e.fundId === fundId);
          const payments = mine.reduce((s, e) => s + (e.closed === "duplicate" ? 0 : e.paise), 0);
          if (mine.some((e) => e.closed === "duplicate" && e.refunds.some((r) => r.received))) kinds.add("duplicate with a Refund received");
          const received = mine
            .filter((e) => e.closed !== "duplicate")
            .flatMap((e) => e.refunds)
            .reduce((s, r) => s + (r.received ? r.back! : 0), 0);
          const expected = t === null ? null : rupees(t - payments + received);
          expect(read.find((b) => b.fundId === fundId)?.left, `run ${run}, step ${step}`).toEqual(expected);
        }
      }
    }
    // The sequences reach every money path, accepted: a Refund received, a move, an amount corrected, Not claiming.
    for (const k of ["SetAdvance:true", "LogNoBillEntry:true", "CorrectExpense entry amount:true", "CorrectExpense fund:true", "CorrectExpense amount:true", "ExpectRefund:true", "ExpectRefund partial net:true", "ExpectRefund partial full:true", "MarkRefundReceived in full:false", "ClaimRefundShortfall:true", "MarkRefundReceived:true", "MarkRefundReceived differs:true", "CloseOrder:true", "CloseExpense duplicate:true", "CloseExpense written_off:true", "duplicate with a Refund received"])
      expect.soft([...kinds], k).toContain(k);
  }, 120_000);
});
