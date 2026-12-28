import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants, claims as claimsTable, documents } from "@/src/db/schema";
import type { RawExtraction } from "@/src/reading/extractor";
import type { Page, Word } from "@/src/reading/page-text";
import { createReadings } from "@/src/reading/store";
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
/** Page text by paperless id: a file the reader read, with its words where they are printed. */
const texts = new Map<number, Page[]>();
const images = {
  async pages(id: number) {
    return id === UNSHOWN ? null : { mime: "image/jpeg", pages: [{ width: 1240, height: 1754 }], text: texts.get(id) ?? null };
  },
  async page() {
    return null;
  },
} as unknown as PageImages;
const readings = createReadings(db);
const review = storeReview({ db, books, images, readings });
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
/** As the screen sends: a preview comes back first, and its fingerprint runs it. */
const send2 = async (seam: typeof review, actor: Actor, cmd: ReviewCommand) => {
  const r = await seam.act(actor, cmd);
  return r.ok && r.preview ? seam.act(actor, cmd, r.preview.fingerprint) : r;
};
const send = (actor: Actor, cmd: ReviewCommand) => send2(review, actor, cmd);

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
    const undone = okAct(await send(minnie, { type: "undo-last", visit, steps: 1 }));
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

  /** Confirms these fields one at a time, each through its preview. */
  const confirmEach = async (actor: Actor, b: ReviewBill, visit: string, fields: readonly ("total" | "date" | "billNo" | "vendor" | "gstin")[]) => {
    for (const field of fields) b = okAct(await send(actor, { type: "confirm-field", field, ...on(b, visit) })).bills[0];
    return b;
  };

  it("one step is one transaction: the undo of a total on a confirmed bill restores it confirmed, though the edit opened a gap", async () => {
    const huey = await named("Huey");
    await read(huey, 50_000);
    let { visit, bills: [b] } = await review.load(huey);
    b = await confirmEach(huey, b, visit, ["vendor", "total", "date", "billNo"]);
    b = okAct(await send(huey, { type: "confirm-bill", ...on(b, visit) })).bills[0];
    b = okAct(await send(huey, { type: "set", field: "total", value: rs(40_000), from: "typed", ...on(b, visit) })).bills[0];
    expect([b.confirmed, b.fields.total.confirmed]).toEqual([false, false]); // paid ₹100.00 more than the bill now
    const undone = okAct(await send(huey, { type: "undo-last", visit, steps: 1 }));
    expect(undone.bills[0]).toMatchObject({ confirmed: true, fields: { total: { value: rs(50_000), confirmed: true } } });
  });

  it("a step over two bills of one order words each move of the rest from where the one before left it", async () => {
    const dewey = await named("Dewey");
    const [logged, expected] = ok(await books.execute(dewey, { type: "LogExpense", kind: "online", amount: rs(300_000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
    if (logged?.type !== "ExpenseLogged" || expected?.type !== "BillAdded") throw new Error("expected an order");
    for (const [paise, no] of [[120_000, "GPB-1"], [80_000, "GPB-2"]] as const) {
      const added = ok(await books.execute(dewey, { type: "SplitExpectedBill", billId: expected.billId, amount: rs(paise), fulfilledOn: "2026-11-21" })).events.find((e) => e.type === "BillAdded");
      if (added?.type !== "BillAdded") throw new Error("expected a delivery");
      await db.update(bills).set({ kind: "invoice", billNo: no, billDate: "2026-11-21", vendor: "Gizmo Parts Bazaar", paperlessId: randomInt(10 ** 8) }).where(eq(bills.id, added.billId));
    }
    const { visit, bills: two } = await review.load(dewey);
    const bigger = two.find((x) => (x.fields.total.value as { paise: number }).paise === 120_000)!;
    const smaller = two.find((x) => (x.fields.total.value as { paise: number }).paise === 80_000)!;
    expect(two).toHaveLength(2);
    okAct(await send(dewey, { type: "set", field: "total", value: rs(150_000), from: "typed", ...on(bigger, visit) })); // the rest: ₹1,000.00 → ₹700.00
    okAct(await send(dewey, { type: "set", field: "total", value: rs(100_000), from: "typed", ...on(smaller, visit) })); // → ₹500.00
    const u = okAct(await review.act(dewey, { type: "undo-last", visit, steps: 2 }));
    const words = (ls: readonly unknown[] | undefined) => (ls ?? []).map((l) => HW.plain(l as HW.Line));
    expect(words(u.preview?.lines)).toEqual([expect.stringMatching(/ waits for ₹300\.00 more\.$/), expect.stringMatching(/ waits for ₹200\.00 more\.$/)]);
    const done = okAct(await review.act(dewey, { type: "undo-last", visit, steps: 2 }, u.preview!.fingerprint));
    expect(words(done.lines)).toEqual([expect.stringMatching(/ now waits for ₹300\.00 more\.$/), expect.stringMatching(/ now waits for ₹200\.00 more\.$/)]);
  });

  it("a total typed where none was read has no Undo: there is nothing to take it back to", async () => {
    const louie = await named("Louie");
    const { billId } = await read(louie, 30_000);
    await db.update(bills).set({ amountPaise: null }).where(eq(bills.id, billId));
    const { visit, bills: [b] } = await review.load(louie);
    const r = okAct(await send(louie, { type: "set", field: "total", value: rs(30_000), from: "typed", ...on(b, visit) }));
    expect(r.bills[0].fields.total.value).toEqual(rs(30_000));
    expect(r.step).toBeUndefined();
    expect(await review.act(louie, { type: "undo-last", visit, steps: 1 })).toMatchObject({ ok: false, refusal: { why: "nothing-to-undo" } });
  });

  it("a bill date typed where none was read has no Undo: it also set the delivery, which an undo can't take back", async () => {
    const huey = await named("Huey");
    const { billId } = await read(huey, 30_000);
    await db.update(bills).set({ billDate: null }).where(eq(bills.id, billId));
    const { visit, bills: [b] } = await review.load(huey);
    const r = okAct(await send(huey, { type: "set", field: "date", value: "2026-12-01", from: "typed", ...on(b, visit) }));
    expect(r.step).toBeUndefined();
    expect(await review.act(huey, { type: "undo-last", visit, steps: 1 })).toMatchObject({ ok: false, refusal: { why: "nothing-to-undo" } });
  });

  it("Undo confirm with no confirm from this visit is refused, and nothing reopens", async () => {
    const scrooge = await named("Scrooge");
    await read(scrooge, 25_000);
    let { visit, bills: [b] } = await review.load(scrooge);
    b = await confirmEach(scrooge, b, visit, ["vendor", "total", "date", "billNo"]);
    b = okAct(await send(scrooge, { type: "confirm-bill", ...on(b, visit) })).bills[0];
    const later = await review.load(scrooge); // another visit: the confirm is not one of its steps
    expect(await review.act(scrooge, { type: "undo-confirm", ...on(b, later.visit) })).toMatchObject({ ok: false, refusal: { why: "nothing-to-undo" } });
    expect((await review.act(scrooge, { type: "confirm-field", field: "total", ...on(b, visit) })).bills[0]?.confirmed).toBe(true);
  });

  it("Not on the bill as the last open field waits for why the bill was paid more, as Confirm bill does", async () => {
    const gyro = await named("Gyro");
    const { billId } = await read(gyro, 50_000);
    await db.update(bills).set({ amountPaise: 45_000 }).where(eq(bills.id, billId));
    let { visit, bills: [b] } = await review.load(gyro);
    b = await confirmEach(gyro, b, visit, ["vendor", "total", "date", "billNo"]);
    expect(await send(gyro, { type: "absent", field: "gstin", ...on(b, visit) })).toMatchObject({ ok: false, refusal: { why: "reason" } });
  });

  it("a command that changes nothing else still needs its preview's fingerprint, as Home's do", async () => {
    const launchpad = await named("Launchpad");
    await read(launchpad, 15_000);
    const { visit, bills: [b] } = await review.load(launchpad);
    const first = okAct(await review.act(launchpad, { type: "confirm-field", field: "total", ...on(b, visit) }));
    expect(first.preview).toEqual({ lines: [], fingerprint: expect.any(String) });
    expect((await review.load(launchpad)).bills[0].fields.total.confirmed).toBe(false);
  });

  it("after a restart an unknown visit is rebuilt from the books, never an empty list", async () => {
    const gladstone = await named("Gladstone");
    await read(gladstone, 18_000);
    await read(gladstone, 19_000);
    const { visit, bills: [b] } = await review.load(gladstone);
    const restarted = storeReview({ db, books, images, readings });
    okAct(await send2(restarted, gladstone, { type: "confirm-field", field: "total", ...on(b, visit) }));
    expect((await restarted.load(gladstone, visit)).bills).toHaveLength(2);
  });

  it("lists every own bill with a document not confirmed, held or not yet delivered too; every Ready one to check is in it", async () => {
    const magica = await named("Magica");
    await read(magica, 40_000);
    // held: a payment with no What for can't be filed yet
    const [heldLog, heldBill] = ok(await books.execute(magica, { type: "LogExpense", kind: "shop", amount: rs(22_000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar" })).events;
    if (heldLog?.type !== "ExpenseLogged" || heldBill?.type !== "BillAdded") throw new Error("expected a Bill");
    await db.update(bills).set({ kind: "invoice", billNo: "GPB-9", billDate: "2026-11-19", vendor: "Gizmo Parts Bazaar", paperlessId: randomInt(10 ** 8) }).where(eq(bills.id, heldBill.billId));
    // an order's bill whose delivery has not come
    const [, waiting] = ok(await books.execute(magica, { type: "LogExpense", kind: "online", amount: rs(9_000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Wire" })).events;
    if (waiting?.type !== "BillAdded") throw new Error("expected a Bill");
    await db.update(bills).set({ kind: "invoice", billNo: "GPB-10", billDate: "2026-11-19", vendor: "Gizmo Parts Bazaar", paperlessId: randomInt(10 ** 8) }).where(eq(bills.id, waiting.billId));
    const batch = await review.load(magica);
    const refs = new Set(batch.bills.map((x) => x.ref));
    expect(refs.size).toBe(3);
    const home = await books.home(magica, "own");
    if (!home.ok) throw new Error("expected Home");
    const ready = home.readyToFile.flatMap((f) => f.bills.filter((x) => x.toCheck));
    expect(ready.length).toBeGreaterThanOrEqual(2); // the held one is on Ready, with its block
    expect(ready.every((x) => refs.has(x.reference))).toBe(true);
    const view = await readHome(books, magica, { name: "Magica", timeZone: "Asia/Kolkata" }, NOW);
    expect(view.needs.find((r) => r.href === "/bills/review")?.title).toBe("Check 3 bills");
  });

  // ---- brief 28 Dec: real bills get what the fictional ones get ----

  const w = (text: string, x: number, y: number): Word => ({ text, quad: [[x, y], [x + text.length * 6, y], [x + text.length * 6, y + 10], [x, y + 10]] });
  /** A bill Dues read from a file: its document, the Reading kept for it, and the file's page text. */
  const readFile = async (actor: Actor, paise: number, invoice: Partial<RawExtraction["invoices"][number]> = {}) => {
    const paperlessId = randomInt(10 ** 8);
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const billNo = `GPB-${randomInt(10 ** 6)}`; // unique: the duplicate guard looks across everyone's bills, runs before included
    const bill = await read(actor, paise, paperlessId);
    await db.update(bills).set({ billNo, gstin: "29ABCDE1234F1ZX" }).where(eq(bills.id, bill.billId));
    await db.insert(documents).values({ paperlessId, claimantId: actor.claimantId, billId: bill.billId, checksum });
    const extraction: RawExtraction = { invoices: [{ kind: "tax_invoice", vendor_name: "Gizmo Parts Bazaar", vendor_gstin: "29ABCDE1234F1ZX", bill_number: billNo, bill_number_label: "Invoice No.", bill_date: "19/11/2026", bill_date_label: "Date", grand_total: "₹4,331.00", grand_total_label: "Grand Total", ...invoice }] };
    await readings.add({ paperlessId, checksum, source: { name: "canned", model: "cartoon", version: "1" }, claimantId: actor.claimantId, extraction });
    texts.set(paperlessId, [{ width: 600, height: 800, source: { name: "canned", model: "cartoon", version: "1" }, words: [
      w("Gizmo", 10, 20), w("Parts", 50, 20), w("Bazaar", 90, 20), w("GSTIN:", 10, 40), w("29ABCDE1234F1ZX", 60, 40),
      w("Invoice", 10, 60), w("No.", 60, 60), w(billNo, 90, 60), w("Date:", 10, 80), w("19/11/2026", 60, 80),
      w("Grand", 10, 100), w("Total", 50, 100), w("₹4,331.00", 86, 100),
    ] }]);
    return { ...bill, paperlessId, checksum, billNo };
  };

  it("a real bill shows where Dues read each value, what is in doubt, and the values to choose from (its Readings folded with every check)", async () => {
    const daffy = await named("Daffy");
    await readFile(daffy, 433_100);
    const [b] = (await review.load(daffy)).bills;
    expect(b.fields.total).toMatchObject({ state: "located", box: { page: 1, rect: [14.33, 12.5, 9, 1.25] } });
    expect(b.fields.billNo).toMatchObject({ state: "located", box: { page: 1 } });
    expect(b.fields.gstin).toMatchObject({ state: "check", box: { page: 1 } }); // its check digit fails
    const pluto = await named("Pluto");
    await readFile(pluto, 433_100, { bill_date: "03/04/2026" });
    texts.get([...texts.keys()].at(-1)!)![0].words[9] = w("03/04/2026", 60, 80);
    const [p] = (await review.load(pluto)).bills;
    expect(p.fields.date.state).toBe("check");
    expect(p.fields.date.candidates?.map((c) => c.value)).toEqual(["2026-04-03", "2026-03-04"]);
    const visit = (await review.load(pluto)).visit;
    const picked = okAct(await send(pluto, { type: "pick", field: "date", choice: 2, ...on(p, visit) })).bills[0];
    expect(picked.fields.date).toMatchObject({ value: "2026-03-04", confirmed: true, candidates: null, differs: false }); // a value the bill prints is no difference
  });

  it("differs from the document: the mark sits on the field edited, a value the bill prints clears it, Keep confirms the one kept, and Undo brings back the exact before", async () => {
    const donald = await named("Donald");
    const { billId, billNo } = await readFile(donald, 433_100);
    const other = `${billNo}-2`;
    let { visit, bills: [b] } = await review.load(donald);
    b = okAct(await send(donald, { type: "set", field: "billNo", value: other, from: "typed", ...on(b, visit) })).bills[0];
    expect(Object.fromEntries(Object.entries(b.fields).map(([k, f]) => [k, f.differs]))).toEqual({ total: false, date: false, billNo: true, vendor: false, gstin: false });
    expect(b.fields.billNo).toMatchObject({ box: null, printedBox: { page: 1 } });
    // the undo of that edit: the bill no longer differs, as before it
    const undone = okAct(await send(donald, { type: "undo-last", visit, steps: 1 })).bills[0];
    expect([undone.fields.billNo.value, undone.fields.billNo.differs]).toEqual([billNo, false]);
    expect((await db.select({ d: bills.differsFromDocument }).from(bills).where(eq(bills.id, billId)))[0]).toEqual({ d: false });
    b = okAct(await send(donald, { type: "set", field: "billNo", value: other, from: "typed", ...on(undone, visit) })).bills[0];
    const kept = okAct(await send(donald, { type: "keep-value", ...on(b, visit) }));
    expect(kept.bills[0].fields.billNo).toMatchObject({ value: other, differs: false });
    expect(kept.step).toBeUndefined(); // Books has no way back from it: no Undo
    expect(await review.act(donald, { type: "keep-value", ...on(kept.bills[0], visit) })).toMatchObject({ ok: false, refusal: { why: "invalid" } });
    // typed back to what the bill prints: no difference left to keep
    const back = okAct(await send(donald, { type: "set", field: "billNo", value: billNo, from: "typed", ...on(kept.bills[0], visit) })).bills[0];
    expect(back.fields.billNo.differs).toBe(false);
    expect((await db.select({ d: bills.differsFromDocument }).from(bills).where(eq(bills.id, billId)))[0]).toEqual({ d: false });
  });

  // a newer file in Paperless (split in three so each stays well inside the 5 s limit, CI 28 Dec)
  const intakeOf = (a: Actor): Actor => ({ ...a, via: "intake" });
  const newer = async (a: Actor, paperlessId: number) => ok(await books.execute(intakeOf(a), { type: "FindNewerFile", paperlessId, checksum: randomUUID().replaceAll("-", "").repeat(2), version: 2 }));
  const ALL = ["total", "date", "billNo", "vendor", "gstin"] as const;

  it("a newer file in Paperless: shown beside the first with Use and Keep, in the batch even once confirmed; Keep the first file is Books'", async () => {
    const goofy = await named("Goofy");
    const first = await readFile(goofy, 433_100);
    ok(await books.execute(goofy, { type: "ConfirmFields", billId: first.billId, fields: [...ALL] }));
    expect((await review.load(goofy)).bills).toHaveLength(0);
    await newer(goofy, first.paperlessId);
    const { visit, bills: [b] } = await review.load(goofy);
    expect(b.newer).toMatchObject({ title: expect.stringMatching(/has a newer file in Paperless$/), use: "Use the newer file", keep: "Keep the first file", pages: [expect.objectContaining({ number: 1, src: expect.stringMatching(/[?&]f=newer/) })] });
    const keptFirst = okAct(await send(goofy, { type: "keep-first", ...on(b, visit) }));
    expect([keptFirst.bills[0].newer ?? null, keptFirst.step]).toEqual([null, undefined]);
  });

  it("Use the newer file: Books takes it to read, the bill waits for that read, and a second choice says it was already chosen", async () => {
    const max = await named("Max");
    const second = await readFile(max, 50_000);
    await newer(max, second.paperlessId);
    const { visit, bills: [b] } = await review.load(max);
    const used = okAct(await send(max, { type: "use-newer", ...on(b, visit) }));
    expect([used.bills[0].reading, used.bills[0].newer ?? null, used.step]).toEqual(["reading", null, undefined]);
    // nothing left to keep while it is read: Books refuses, and the screen says the choice was made (fix round 2, item 10)
    expect(await send(max, { type: "keep-first", ...on(used.bills[0], visit) })).toMatchObject({ ok: false, refusal: { why: "newer-file", because: "chosen" } });
  });

  it("on a sent claim Books refuses Use the newer file (the claim goes back first); Keep the first file still clears it", async () => {
    const pete = await named("Pete");
    const third = await readFile(pete, 60_000);
    ok(await books.execute(pete, { type: "ConfirmFields", billId: third.billId, fields: [...ALL] }));
    const created = ok(await books.execute(pete, { type: "CreateClaim", billIds: [third.billId] })).events[0] as { claimId: string };
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
    ok(await books.execute(pete, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    await newer(pete, third.paperlessId);
    const batch = await review.load(pete);
    const sent = batch.bills.find((x) => x.newer)!;
    expect(await send(pete, { type: "use-newer", ...on(sent, batch.visit) })).toMatchObject({ ok: false, refusal: { why: "newer-file", because: "locked" } });
    expect(okAct(await send(pete, { type: "keep-first", ...on(sent, batch.visit) })).bills[0].newer ?? null).toBeNull();
  });

  // ---- fix round 2 (28 Dec) ----
  const plain = (ls: readonly unknown[] | undefined) => (ls ?? []).map((l) => HW.plain(l as HW.Line));
  const differsOf = async (billId: string) => (await db.select({ d: bills.differsFromDocument }).from(bills).where(eq(bills.id, billId)))[0]!.d;

  it("no Readings: no field is named, the bill says it once; an edit never clears it unseen, and Keep does", async () => {
    const chip = await named("Chip");
    const { billId } = await read(chip, 30_000);
    await db.update(bills).set({ differsFromDocument: true }).where(eq(bills.id, billId));
    let { visit, bills: [b] } = await review.load(chip);
    expect([b.differs, Object.values(b.fields).some((f) => f.differs)]).toEqual([true, false]);
    const r = okAct(await send(chip, { type: "set", field: "billNo", value: "GPB-1", from: "typed", ...on(b, visit) }));
    expect([r.lines ?? [], await differsOf(billId)]).toEqual([[], true]);
    b = okAct(await send(chip, { type: "keep-value", ...on(r.bills[0], visit) })).bills[0];
    expect([b.differs, await differsOf(billId)]).toEqual([false, false]);
  });

  it("differs held with every value one the bill prints: the bill says it once, and Keep clears it", async () => {
    const dale = await named("Dale");
    const { billId } = await readFile(dale, 433_100);
    await db.update(bills).set({ differsFromDocument: true }).where(eq(bills.id, billId));
    const { visit, bills: [b] } = await review.load(dale);
    expect([b.differs, Object.values(b.fields).some((f) => f.differs)]).toEqual([true, false]);
    expect(okAct(await send(dale, { type: "keep-value", ...on(b, visit) })).bills[0].differs).toBe(false);
  });

  it("an edit back to what the bill prints lists the cleared difference before and after; Keep and a file choice drop the bill's earlier steps", async () => {
    const huey = await named("Huey");
    const { billId, billNo } = await readFile(huey, 433_100);
    let { visit, bills: [b] } = await review.load(huey);
    b = okAct(await send(huey, { type: "set", field: "billNo", value: `${billNo}-2`, from: "typed", ...on(b, visit) })).bills[0];
    const back = { type: "set", field: "billNo", value: billNo, from: "typed", ...on(b, visit) } as const;
    const ask = okAct(await review.act(huey, back));
    expect(plain(ask.preview?.lines)).toEqual([`${b.ref} will no longer differ from the document.`]);
    const done = okAct(await review.act(huey, back, ask.preview!.fingerprint));
    expect([plain(done.lines), await differsOf(billId)]).toEqual([[`${b.ref} no longer differs from the document.`], false]);
    // two steps now; Keep after a new edit leaves none that Books would refuse as stale
    b = okAct(await send(huey, { type: "set", field: "billNo", value: `${billNo}-3`, from: "typed", ...on(done.bills[0], visit) })).bills[0];
    okAct(await send(huey, { type: "keep-value", ...on(b, visit) }));
    expect(await review.act(huey, { type: "undo-last", visit, steps: 1 })).toMatchObject({ ok: false, refusal: { why: "nothing-to-undo" } });
  });

  it("a file choice sent again says the choice was made, in newer-file words", async () => {
    const dewey = await named("Dewey");
    const f = await readFile(dewey, 433_100);
    ok(await books.execute({ ...dewey, via: "intake" }, { type: "FindNewerFile", paperlessId: f.paperlessId, checksum: randomUUID().replaceAll("-", "").repeat(2), version: 2 }));
    const { visit, bills: [b] } = await review.load(dewey);
    const once = okAct(await send(dewey, { type: "keep-first", ...on(b, visit) })).bills[0];
    expect(await send(dewey, { type: "keep-first", ...on(once, visit) })).toMatchObject({ ok: false, refusal: { why: "newer-file", because: "chosen" } });
  });

  it("page text past the pages shown draws no box (a value only there is not located), and the pages carry their words", async () => {
    const mickey = await named("Mickey");
    const { paperlessId } = await readFile(mickey, 433_100);
    const [p1] = texts.get(paperlessId)!;
    texts.set(paperlessId, [{ ...p1, words: p1.words.filter((x) => x.text !== "₹4,331.00") }, { ...p1, words: [w("Grand", 10, 100), w("Total", 50, 100), w("₹4,331.00", 86, 100)] }]);
    const [b] = (await review.load(mickey)).bills; // the stand-in renders one page
    expect([b.pages?.length, b.fields.total.box, b.fields.total.printedBox]).toEqual([1, null, null]);
    expect(b.pages?.[0].words?.find((x) => x.text === "Invoice")).toMatchObject({ id: expect.any(String), rect: [1.67, 7.5, 7, 1.25] });
    const goofy = await named("Goofy");
    await read(goofy, 30_000); // no page text: no words, and the screen says it can't read text here
    expect((await review.load(goofy)).bills[0].pages?.[0].words).toBeNull();
  });
});
