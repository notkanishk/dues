import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants } from "@/src/db/schema";
import type { ActResult, ReviewBill, ReviewCommand } from "@/src/review/bill-review";
import type { PageImages } from "@/src/review/pages";
import { readHome } from "../../_home/load";
import * as HW from "../../_home/words";
import { storeReview } from "./store";

// Bill review on real bills (brief 23 Dec), against a real Postgres: the batch is Home's "to check", each change a
// Books command through Home's preview path. Invented shops; cartoon people. Files: a stand-in that renders nothing
// for one paperless id (the screen then says it can't show the file) and one page for the rest.
const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const UNSHOWN = 999_999_999;
const images = {
  async pages(id: number) {
    return id === UNSHOWN ? null : { mime: "image/jpeg", pages: [{ width: 1240, height: 1754 }] };
  },
  async page() {
    return null;
  },
} as unknown as PageImages;
const review = storeReview({ db, books, images });
const rs = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const named = async (name: string): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
/** A paid shop bill Dues read: an Invoice with its document, values read, nothing confirmed. */
const read = async (actor: Actor, paise: number, paperlessId = randomInt(10 ** 8)) => {
  const [logged, added] = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rs(paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected a Bill");
  await db.update(bills).set({ kind: "invoice", billNo: `GPB-${randomInt(10 ** 6)}`, billDate: "2026-11-19", vendor: "Gizmo Parts Bazaar", paperlessId }).where(eq(bills.id, added.billId));
  return { expenseId: logged.expenseId, billId: added.billId };
};
const okAct = (r: ActResult) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const on = (b: ReviewBill, visit: string) => ({ ref: b.ref, version: b.version, visit });
const send = async (actor: Actor, cmd: ReviewCommand) => {
  const r = await review.act(actor, cmd);
  return r.ok && r.preview ? review.act(actor, cmd, r.preview.fingerprint) : r;
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("bill review on real bills", () => {
  it("lists exactly Home's bills to check, a draft claim's and a held one's too; never anyone else's; Home's N agrees", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const a = await read(mickey, 50_000);
    const b = await read(mickey, 61_000);
    const c = await read(mickey, 12_000);
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [b.billId] })); // b on a draft claim
    ok(await books.execute(mickey, { type: "ConfirmFields", billId: c.billId, fields: ["total", "date", "billNo", "vendor", "gstin"] })); // c confirmed: not to check
    await read(dexter, 70_000);
    const batch = await review.load(mickey);
    const refs = batch.bills.map((x) => x.ref);
    expect(refs).toHaveLength(2);
    const home = await readHome(books, mickey, { name: "Mickey", timeZone: "Asia/Kolkata" }, NOW);
    const row = home.needs.find((r) => r.href === "/bills/review");
    expect(row?.title).toBe("Check 2 bills");
    expect(home.ready.map((r) => r.line).join(" ")).toMatch(/2\u00a0to check/);
    const [shown] = batch.bills;
    expect(shown).toMatchObject({ reading: "ready", confirmed: false, payment: { amount: rs(50_000), date: "2026-11-19" }, fields: { total: { value: rs(50_000), state: "unlocated", confirmed: false }, gstin: { value: null, state: "missing", required: false } } });
    expect(shown.pages?.[0]).toMatchObject({ number: 1, width: 1240, height: 1754, words: null, src: expect.stringMatching(new RegExp(`^/bills/review/file/${shown.ref}/1`)) });
    // another person's bill is gone to Mickey, whatever its reference
    const theirs = (await review.load(dexter)).bills[0];
    expect(await review.act(mickey, { type: "confirm-field", field: "total", ...on(theirs, batch.visit) })).toEqual({ ok: false, refusal: { why: "gone" }, bills: [] });
    expect(a).toBeTruthy();
  });

  it("a file Dues couldn't fetch: the read values still show, and it can't be confirmed unseen", async () => {
    const goofy = await named("Goofy");
    await read(goofy, 30_000, UNSHOWN);
    const { visit, bills: [b] } = await review.load(goofy);
    expect(b.pages).toBeNull();
    expect(b.fields.total.value).toEqual(rs(30_000));
    expect(await review.act(goofy, { type: "confirm-bill", ...on(b, visit) })).toMatchObject({ ok: false, refusal: { why: "unseen" } });
  });

  it("confirms field by field, then the bill; editing a confirmed bill reopens only that field; undo takes a step back", async () => {
    const minnie = await named("Minnie");
    await read(minnie, 45_000);
    let { visit, bills: [b] } = await review.load(minnie);
    for (const field of ["vendor", "total", "date", "billNo"] as const) b = okAct(await send(minnie, { type: "confirm-field", field, ...on(b, visit) })).bills[0];
    b = okAct(await send(minnie, { type: "confirm-bill", ...on(b, visit) })).bills[0];
    expect(b.confirmed).toBe(true); // the GSTIN, not printed, confirmed as absent with the rest
    expect(b.fields.gstin).toMatchObject({ confirmed: true, absent: true });
    b = okAct(await send(minnie, { type: "set", field: "date", value: "2026-11-18", from: "typed", ...on(b, visit) })).bills[0];
    expect([b.confirmed, b.fields.date.confirmed, b.fields.date.value, b.fields.total.confirmed]).toEqual([false, false, "2026-11-18", true]);
    const undone = okAct(await review.act(minnie, { type: "undo-last", visit, steps: 1 }));
    expect(undone.bills[0]).toMatchObject({ confirmed: true, fields: { date: { value: "2026-11-19", confirmed: true } } });
    // the toast's Undo confirm: the fields the confirm ticked wait again, those confirmed one by one stay
    const back = okAct(await send(minnie, { type: "undo-confirm", ...on(undone.bills[0], visit) })).bills[0];
    expect(Object.fromEntries(Object.entries(back.fields).map(([k, f]) => [k, f.confirmed]))).toEqual({ total: true, date: true, billNo: true, vendor: true, gstin: false });
  });

  it("a change that moves other money is previewed first (This also happens) and runs only with its fingerprint; the result says it in the past", async () => {
    const pluto = await named("Pluto");
    // an order of ₹3,000.00 whose first delivery's bill (₹1,200.00) Dues read; the rest still waits for its bill
    const [logged, expected] = ok(await books.execute(pluto, { type: "LogExpense", kind: "online", amount: rs(300_000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
    if (logged?.type !== "ExpenseLogged" || expected?.type !== "BillAdded") throw new Error("expected an order");
    const added = ok(await books.execute(pluto, { type: "SplitExpectedBill", billId: expected.billId, amount: rs(120_000), fulfilledOn: "2026-11-21" })).events[1];
    if (added?.type !== "BillAdded") throw new Error("expected a delivery");
    await db.update(bills).set({ kind: "invoice", billNo: "GPB-1", billDate: "2026-11-21", vendor: "Gizmo Parts Bazaar", paperlessId: randomInt(10 ** 8) }).where(eq(bills.id, added.billId));
    const { visit, bills: [b] } = await review.load(pluto);
    // judged against its own part of the payment, not "paid ₹1,800.00 more" for the rest still to come
    expect(b.payment.amount).toEqual(rs(120_000));
    const cmd = { type: "set", field: "total", value: rs(150_000), from: "typed", ...on(b, visit) } as const;
    const first = okAct(await review.act(pluto, cmd));
    expect(first.preview?.lines.map((l) => HW.plain(l as HW.Line))).toEqual([expect.stringMatching(/ waits for ₹300\.00 less\.$/)]);
    expect((await review.load(pluto)).bills[0].fields.total.value).toEqual(rs(120_000)); // nothing ran
    expect(okAct(await review.act(pluto, cmd, "made-up")).preview).toEqual(first.preview);
    const done = okAct(await review.act(pluto, cmd, first.preview!.fingerprint));
    expect(done.bills[0].fields.total.value).toEqual(rs(150_000));
    expect(done.lines?.map((l) => HW.plain(l as HW.Line))).toEqual([expect.stringMatching(/ now waits for ₹300\.00 less\.$/)]);
    // its undo goes through the same preview, and asks first
    const u = okAct(await review.act(pluto, { type: "undo-last", visit, steps: 1 }));
    expect(u.preview?.lines.map((l) => HW.plain(l as HW.Line))).toEqual([expect.stringMatching(/ waits for ₹300\.00 more\.$/)]);
    expect(okAct(await review.act(pluto, { type: "undo-last", visit, steps: 1 }, u.preview!.fingerprint)).bills[0].fields.total.value).toEqual(rs(120_000));
  });

  it("Not on the bill is Books' MarkNotOnBill; a reader value that never was is refused; a stale version is refused", async () => {
    const daisy = await named("Daisy");
    await read(daisy, 20_000);
    const { visit, bills: [b] } = await review.load(daisy);
    const r = okAct(await send(daisy, { type: "absent", field: "gstin", ...on(b, visit) }));
    expect(r.bills[0].fields.gstin).toMatchObject({ confirmed: true, absent: true });
    expect(await review.act(daisy, { type: "absent", field: "total", ...on(r.bills[0], visit) })).toMatchObject({ ok: false, refusal: { why: "invalid", field: "total", what: "action" } });
    expect(await review.act(daisy, { type: "confirm-field", field: "total", ...on(b, visit) })).toMatchObject({ ok: false, refusal: { why: "stale" } });
  });
});
