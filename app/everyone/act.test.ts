import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { plain } from "@/app/_shared/words";
import { createBooks, DIFFERENT_BILL_WORDS, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims as claimsTable, documents } from "@/src/db/schema";
import { changesBeyond } from "@/app/_home/act";
import * as HW from "@/app/_home/words";
import { choose } from "./act";
import { readEveryone } from "./load";
import * as W from "./words";

// "Choose who claims" (everyone spec 25 Dec, tests 16 to 21) through the Everyone page's one action, against a real
// Postgres. Mickey and Dexter each paid one ₹6,000.00 Sample Tools bill and both hold its file; Daisy is the admin.
const NOW = new Date("2026-12-25T06:30:00.000Z");
const MAKERSPACE = "00000000-0000-7000-8000-000000000001";
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const named = async (name: string, roles = ["claimant"]): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.split(" ")[0]!.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const paidTowards = async (actor: Actor, paid: number, checksum: string) => {
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paid), paidOn: "2026-12-19", payee: "Sample Tools", whatFor: "Laser tube" })).events[1];
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
  await db.update(bills).set({ kind: "invoice", amountPaise: 600000, paperlessId }).where(eq(bills.id, added.billId));
  await db.insert(documents).values({ paperlessId, claimantId: actor.claimantId, billId: added.billId, checksum });
  return added.billId;
};
const aFile = () => randomUUID().replaceAll("-", "").repeat(2);
const refOf = async (billId: string) => (await db.select({ r: bills.reference }).from(bills).where(eq(bills.id, billId)))[0]!.r;
const audits = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;
const pickedOf = async (billId: string) => (await db.select({ p: bills.pickedInstead }).from(bills).where(eq(bills.id, billId)))[0]!.p;
const twoHold = async () => {
  const [mickey, dexter, daisy] = [await named(`Mickey ${randomInt(10 ** 6)}`), await named(`Dexter ${randomInt(10 ** 6)}`), await named("Daisy Duck", ["claimant", "admin"])];
  const checksum = aFile();
  return { mickey, dexter, daisy, mine: await paidTowards(mickey, 600000, checksum), dexters: await paidTowards(dexter, 600000, checksum) };
};
const linesOf = (r: Awaited<ReturnType<typeof choose>>) => ("lines" in r ? r.lines.map(plain) : [plain(r.line)]);

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Choose who claims (everyone spec 25 Dec)", { timeout: 30_000 }, () => {
  it("each holder's row carries the holders by name, none chosen; the read writes no audit row", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    const before = await audits();
    const r = await books.everyone(daisy, NOW);
    if (!r.ok) throw new Error("expected everyone");
    expect(await audits()).toBe(before);
    const rowOf = (a: Actor) => r.people.find((p) => p.claimantId === a.claimantId)!.needs.find((n) => n.rule === "link_as_payback")!;
    for (const [who, billId] of [[mickey, mine], [dexter, dexters]] as const) {
      const row = rowOf(who) as { choose?: { holders: { billId: string; name: string }[]; chosen: string | null } };
      expect(row.choose?.chosen).toBeNull();
      expect(row.choose?.holders.map((h) => h.billId).sort()).toEqual([mine, dexters].sort());
      expect(row.choose?.holders.find((h) => h.billId === billId)?.name).toBe((await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, who.claimantId)))[0]!.n);
    }
  });

  it("not an admin, or an admin by MCP: refused, nothing previewed or written", async () => {
    const { mickey, daisy, dexters } = await twoHold();
    const before = await audits();
    for (const actor of [mickey, { ...daisy, via: "mcp" as const }]) {
      const r = await choose(books, actor, dexters);
      expect(r.ok).toBe(false);
      expect("fingerprint" in r).toBe(false);
    }
    expect(await audits()).toBe(before);
    expect(await pickedOf(dexters)).toBeNull();
  });

  it("choosing previews only; Go ahead with that fingerprint runs once, saying the same events in the past; each holder is told", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    const [m, d] = [(await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, mickey.claimantId)))[0]!.n, (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, dexter.claimantId)))[0]!.n];
    const before = await audits();
    const preview = await choose(books, daisy, dexters);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    const dref = await refOf(dexters);
    const told = `Dues tells ${[m, d].sort((a, b) => a.localeCompare(b)).join(" and ")} under Done for you.`;
    expect(preview.lines.map(plain)).toEqual([`${d} claims all of ${dref}.`, `${m} does not claim it.`, told]);
    expect(await audits()).toBe(before); // a preview writes nothing, and reads nobody's payment
    expect(await pickedOf(mine)).toBeNull();

    // a stale fingerprint is refused: it previews again and nothing runs
    const stale = await choose(books, daisy, dexters, "not-the-fingerprint");
    expect(stale).toMatchObject({ ok: true, state: "preview", fingerprint: preview.fingerprint });
    expect(await pickedOf(mine)).toBeNull();

    const done = await choose(books, daisy, dexters, preview.fingerprint);
    if (!done.ok || done.state !== "done") throw new Error(`expected done, got ${JSON.stringify(done)}`);
    expect(done.lines.map(plain)).toEqual([`You chose ${d} to claim all of ${dref}.`, `${m} does not claim it.`, told.replace("tells", "told"), "To change it, choose again."]);
    expect(await pickedOf(mine)).toBe(dexters);
    // no Read row: the words came from no audited read
    expect((await db.select({ e: auditLog.event }).from(auditLog)).slice(before).map((r) => r.e)).not.toContain("Read");

    // each holder's own Home says it under Done for you
    const [mn, dn] = [await books.notices(mickey), await books.notices(dexter)];
    expect(mn.ok && mn.notices).toEqual([expect.objectContaining({ notice: "picked_other", billId: mine, claimedBy: d })]);
    expect(dn.ok && dn.notices).toEqual([expect.objectContaining({ notice: "picked_you", billId: dexters, pickedBy: "Daisy Duck" })]);

    // a second press runs nothing again: already so
    const again = await choose(books, daisy, dexters, preview.fingerprint);
    expect(linesOf(again)).toEqual([`${d} already claims this bill. Nothing changed.`]);
    // who holds it says who is chosen now (the passed-over rows go: each holder has a notice instead)
    expect(await books.holders(daisy, mine)).toMatchObject({ ok: true, chosen: dexters });
  });

  it("lists a part cleared, a copy off a next claim and its claim gone, in order, the same before and after", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    ok(await books.execute(dexter, { type: "SetBillShare", billId: dexters, share: rupees(250000) }));
    const [draft] = await db.insert(claimsTable).values({ claimantId: mickey.claimantId, fundId: MAKERSPACE, status: "draft" }).returning();
    await db.update(bills).set({ claimId: draft!.id }).where(eq(bills.id, mine));
    const [m, d] = [(await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, mickey.claimantId)))[0]!.n, (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, dexter.claimantId)))[0]!.n];
    const ref = await refOf(mine);
    const dref = await refOf(dexters);
    const preview = await choose(books, daisy, dexters);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    const now = preview.lines.map(plain);
    expect(now[0]).toBe(`${d} claims all of ${dref}.`);
    expect(now).toContain(`${d}'s part of ₹2,500.00 no longer counts.`);
    expect(now).toContain(`${m} does not claim it.`);
    expect(now).toContain(`${ref} comes off ${m}'s next claim.`);
    expect(now).toContain(`${m}'s next claim has no bills left, so it goes.`);
    expect(now.indexOf(`${m} does not claim it.`)).toBeLessThan(now.indexOf(`${ref} comes off ${m}'s next claim.`));
    expect(now.at(-1)).toMatch(/^Dues tells .* under Done for you\.$/);
    expect(now.join(" ")).not.toContain("changes too");
    const done = await choose(books, daisy, dexters, preview.fingerprint);
    if (!done.ok || done.state !== "done") throw new Error(`expected done, got ${JSON.stringify(done)}`);
    const past = done.lines.map(plain);
    // the same events, line by line, in the past tense, then the next step
    expect(past).toEqual([
      `You chose ${d} to claim all of ${dref}.`,
      `${d}'s part of ₹2,500.00 no longer counts.`,
      `${m} does not claim it.`,
      `${ref} came off ${m}'s next claim.`,
      `${m}'s next claim had no bills left, so it is gone.`,
      now.at(-1)!.replace("Dues tells", "Dues told"),
      "To change it, choose again.",
    ]);
    expect(now).toEqual([`${d} claims all of ${dref}.`, past[1], past[2], `${ref} comes off ${m}'s next claim.`, `${m}'s next claim has no bills left, so it goes.`, now.at(-1)]);
  });

  it("the chosen copy on that person's next claim, its part cleared: the line names them, never 'your'; the audit names the admin and each owner", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    ok(await books.execute(dexter, { type: "SetBillShare", billId: dexters, share: rupees(250000) }));
    const [draft] = await db.insert(claimsTable).values({ claimantId: dexter.claimantId, fundId: MAKERSPACE, status: "draft" }).returning();
    await db.update(bills).set({ claimId: draft!.id }).where(eq(bills.id, dexters));
    const d = (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, dexter.claimantId)))[0]!.n;
    const ref = await refOf(dexters);
    const preview = await choose(books, daisy, dexters);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    expect(preview.lines.map(plain)).toContain(`${ref} on ${d}'s next claim changes from ₹2,500.00 to ₹6,000.00.`);
    expect(preview.lines.map(plain).join(" ")).not.toMatch(/\byour\b/i);
    const done = await choose(books, daisy, dexters, preview.fingerprint);
    if (!done.ok || done.state !== "done") throw new Error(`expected done, got ${JSON.stringify(done)}`);
    expect(done.lines.map(plain)).toContain(`${ref} on ${d}'s next claim changed from ₹2,500.00 to ₹6,000.00.`);
    expect(done.lines.map(plain).join(" ")).not.toMatch(/\byour\b/i);
    // every entry the pick wrote is the admin's act, in the books of the holder whose bill it changed
    const entries = await db.select({ actor: auditLog.actorId, owner: auditLog.ownerId, command: auditLog.command }).from(auditLog).where(eq(auditLog.actorId, daisy.claimantId));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((e) => e.command === "PickWhoClaims")).toBe(true);
    expect(new Set(entries.map((e) => e.owner))).toEqual(new Set([mickey.claimantId, dexter.claimantId]));
    void mine;
  });

  it("Go ahead after the books changed under the preview: refused with a fresh preview, nothing changed", async () => {
    const { dexter, daisy, mine, dexters } = await twoHold();
    const preview = await choose(books, daisy, dexters);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    ok(await books.execute(dexter, { type: "SetBillShare", billId: dexters, share: rupees(250000) })); // the other holder says a part
    const before = await audits();
    const late = await choose(books, daisy, dexters, preview.fingerprint);
    if (!late.ok || late.state !== "preview") throw new Error(`expected a fresh preview, got ${JSON.stringify(late)}`);
    expect(late.fingerprint).not.toBe(preview.fingerprint);
    expect(late.lines.map(plain)).toContain(`${(await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, dexter.claimantId)))[0]!.n}'s part of ₹2,500.00 no longer counts.`);
    expect(await audits()).toBe(before);
    expect(await pickedOf(mine)).toBeNull();
    expect(await books.holders(daisy, mine)).toMatchObject({ ok: true, chosen: null });
  });

  it("refused while the other copy is on a sent claim: its sheet line, nothing changed", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    const d = (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, dexter.claimantId)))[0]!.n;
    const [sent] = await db.insert(claimsTable).values({ claimantId: dexter.claimantId, fundId: MAKERSPACE, status: "submitted", name: `2026/December${randomInt(10 ** 6)}`, nameMonth: "2026-12", submittedOn: "2026-12-20", totalPaise: 600000 }).returning();
    await db.update(bills).set({ claimId: sent!.id }).where(eq(bills.id, dexters));
    const before = await audits();
    const r = await choose(books, daisy, mine);
    expect(r.ok).toBe(false);
    expect(linesOf(r)).toEqual([`Can't choose yet: ${d}'s copy is on a claim already sent. Nothing changed. ${d} takes that claim back first.`]);
    expect(await audits()).toBe(before);
    expect(await pickedOf(dexters)).toBeNull();
    void mickey;
  });

  it("refused once each said their part and the parts fit: its sheet line, nothing changed", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    ok(await books.execute(mickey, { type: "SetBillShare", billId: mine, share: rupees(300000) }));
    ok(await books.execute(dexter, { type: "SetBillShare", billId: dexters, share: rupees(300000) }));
    const before = await audits();
    expect(linesOf(await choose(books, daisy, dexters))).toEqual(["Nothing to choose: each of them said their part, and the parts fit the bill. Nothing changed."]);
    expect(await audits()).toBe(before);
  });

  it("ES15: a chosen bill stays listed on every other holder's row, the one who claims it marked; chosen again, the other claims", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    await choose(books, daisy, dexters, ((await choose(books, daisy, dexters)) as { fingerprint: string }).fingerprint);
    const read = async () => {
      const r = await books.everyone(daisy, NOW);
      if (!r.ok) throw new Error("expected everyone");
      return (a: Actor) => r.people.find((p) => p.claimantId === a.claimantId)?.needs.filter((n) => n.rule === "chosen") ?? [];
    };
    const rows = await read();
    for (const [who, billId] of [[mickey, mine], [dexter, dexters]] as const) {
      const [row] = rows(who) as unknown as { billId: string; choose: { chosen: string; holders: { billId: string }[] } }[];
      expect(row?.billId).toBe(billId);
      expect(row?.choose.chosen).toBe(dexters);
      expect(row?.choose.holders.map((h) => h.billId).sort()).toEqual([mine, dexters].sort());
    }
    // choose again: Mickey claims, Dexter is passed over; the rows say so
    const again = await choose(books, daisy, mine);
    if (!again.ok || again.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(again)}`);
    const done = await choose(books, daisy, mine, again.fingerprint);
    expect(done.ok && done.state === "done" && done.lines.map(plain).at(-1)).toBe("To change it, choose again.");
    expect([await pickedOf(mine), await pickedOf(dexters)]).toEqual([null, mine]);
    expect(((await read())(dexter)[0] as unknown as { choose: { chosen: string } }).choose.chosen).toBe(mine);
  });

  it("E2: an admin who holds a copy chooses, their own copy too; it is named You, and the result says how to change it", async () => {
    const [mickey, daisy] = [await named(`Mickey ${randomInt(10 ** 6)}`), await named(`Daisy ${randomInt(10 ** 6)}`, ["claimant", "admin"])];
    const checksum = aFile();
    const [mine, hers] = [await paidTowards(mickey, 600000, checksum), await paidTowards(daisy, 600000, checksum)];
    const m = (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, mickey.claimantId)))[0]!.n;
    const r = await books.everyone(daisy, NOW);
    if (!r.ok) throw new Error("expected everyone");
    const row = r.people.find((p) => p.claimantId === mickey.claimantId)!.needs.find((n) => n.rule === "link_as_payback") as unknown as { choose: { holders: { billId: string; you: boolean }[] } };
    expect(row.choose.holders.map((h) => [h.billId, h.you])).toEqual(expect.arrayContaining([[mine, false], [hers, true]]));
    expect((row as { you?: true }).you).toBe(true); // the other holder named on the row is the admin looking: the same marker
    const href = await refOf(hers);
    const preview = await choose(books, daisy, hers);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    expect(preview.lines.map(plain)).toEqual([`You claim all of ${href}.`, `${m} does not claim it.`, `Dues tells ${m} under Done for you.`]);
    const done = await choose(books, daisy, hers, preview.fingerprint);
    if (!done.ok || done.state !== "done") throw new Error(`expected done, got ${JSON.stringify(done)}`);
    expect(done.lines.map(plain)).toEqual([`You now claim all of ${href}.`, `${m} does not claim it.`, `Dues told ${m} under Done for you.`, "To change it, choose again."]);
    expect(await pickedOf(mine)).toBe(hers);
    // and back to Mickey: the admin's own copy is passed over, named You
    const back = await choose(books, daisy, mine);
    expect(linesOf(back)).toContain("You do not claim it.");
  });

  it("E2: 'Same bill twice?' with the admin's own bill says You, by the read's marker; another holder keeps their name", async () => {
    const [mickey, dexter, daisy] = [await named(`Mickey ${randomInt(10 ** 6)}`), await named(`Dexter ${randomInt(10 ** 6)}`), await named(`Daisy ${randomInt(10 ** 6)}`, ["claimant", "admin"])];
    const [mine, hers] = [await paidTowards(mickey, 600000, aFile()), await paidTowards(daisy, 600000, aFile())];
    const amountPaise = randomInt(10 ** 6, 10 ** 8); // the same amount and day, no number: alike only to each other
    for (const id of [mine, hers]) await db.update(bills).set({ amountPaise }).where(eq(bills.id, id));
    const said = async (admin: Actor) => {
      const v = await readEveryone(books, admin, { name: "", timeZone: "Asia/Kolkata" }, NOW);
      return v!.people.find((p) => p.key === mickey.claimantId)!.needs.filter((n) => n.title === HW.NEED.duplicate("", null, {}).title).map((n) => plain(n.text));
    };
    const d = (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, daisy.claimantId)))[0]!.n;
    expect(await said(daisy)).toEqual([`You have a bill like ${await refOf(mine)}.`]);
    expect(await said({ ...dexter, roles: ["claimant", "admin"] })).toEqual([`${d} has a bill like ${await refOf(mine)}.`]);
  });

  it("ES15: once the copy chosen is on a sent claim, it can't change: the result says there is nothing to do", async () => {
    const { dexter, daisy, mine, dexters } = await twoHold();
    const [sent] = await db.insert(claimsTable).values({ claimantId: dexter.claimantId, fundId: MAKERSPACE, status: "submitted", name: `2026/December${randomInt(10 ** 6)}`, nameMonth: "2026-12", submittedOn: "2026-12-20", totalPaise: 600000 }).returning();
    await db.update(bills).set({ claimId: sent!.id }).where(eq(bills.id, dexters));
    const preview = await choose(books, daisy, dexters);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    const done = await choose(books, daisy, dexters, preview.fingerprint);
    expect(done.ok && done.state === "done" && done.lines.map(plain).at(-1)).toBe("Nothing for you to do.");
    expect(await pickedOf(mine)).toBe(dexters);
  });

  it("the admin's own copy is You by the read's marker; a name not read is Someone, never You; a copy passed over again says nothing", () => {
    const refs = { bill: () => "B-447", expense: () => "E-213", purpose: () => null, whose: () => null };
    const picked = { type: "PickedToClaim", billId: "b-1", expenseId: "e-1" } as const;
    const over = { type: "BillPassedOver", billId: "b-1", expenseId: "e-1", pickedBillId: "b-2" } as const;
    expect([picked, over].map((e) => plain(HW.changeLine(e, refs, "now")!))).toEqual(["Someone claims all of B-447.", "Someone does not claim it."]);
    const mine = { ...refs, mine: () => true };
    expect([picked, over].map((e) => plain(HW.changeLine(e, mine, "now")!))).toEqual(["You claim all of B-447.", "You do not claim it."]);
    expect(HW.changeLine({ ...over, again: true }, { ...refs, whose: () => "Courage" }, "now")).toBeNull();
  });

  it("E2: the admin's own copy on a sent claim: the refusal says your copy, and You take it back", async () => {
    const [mickey, daisy] = [await named(`Mickey ${randomInt(10 ** 6)}`), await named(`Daisy ${randomInt(10 ** 6)}`, ["claimant", "admin"])];
    const checksum = aFile();
    const [mine, hers] = [await paidTowards(mickey, 600000, checksum), await paidTowards(daisy, 600000, checksum)];
    const [sent] = await db.insert(claimsTable).values({ claimantId: daisy.claimantId, fundId: MAKERSPACE, status: "submitted", name: `2026/December${randomInt(10 ** 6)}`, nameMonth: "2026-12", submittedOn: "2026-12-20", totalPaise: 600000 }).returning();
    await db.update(bills).set({ claimId: sent!.id }).where(eq(bills.id, hers));
    expect(linesOf(await choose(books, daisy, mine))).toEqual(["Can't choose yet: your copy is on a claim already sent. Nothing changed. You take that claim back first."]);
  });

  it("ES15: Dexter chosen, then Daisy, an admin, holds a copy too: Dexter's row stays and she can choose again", async () => {
    const { dexter, daisy, dexters } = await twoHold();
    await choose(books, daisy, dexters, ((await choose(books, daisy, dexters)) as { fingerprint: string }).fingerprint);
    const checksum = (await db.select({ c: documents.checksum }).from(documents).innerJoin(bills, eq(bills.paperlessId, documents.paperlessId)).where(eq(bills.id, dexters)))[0]!.c!;
    const hers = await paidTowards(daisy, 600000, checksum);
    const r = await books.everyone(daisy, NOW);
    if (!r.ok) throw new Error("expected everyone");
    const row = r.people.find((p) => p.claimantId === dexter.claimantId)!.needs.find((n) => n.rule === "chosen") as unknown as { choose: { chosen: string; holders: { billId: string }[] } } | undefined;
    expect(row?.choose.chosen).toBe(dexters);
    expect(row?.choose.holders.map((h) => h.billId)).toContain(hers);
    const again = await choose(books, daisy, hers);
    expect(again.ok && again.state).toBe("preview");
  });

  it("ES15: a pick whose chosen copy is reimbursed is not read as a choice: no row, no preview", async () => {
    const { mickey, dexter, daisy, dexters } = await twoHold();
    await choose(books, daisy, dexters, ((await choose(books, daisy, dexters)) as { fingerprint: string }).fingerprint);
    const [paid] = await db.insert(claimsTable).values({ claimantId: dexter.claimantId, fundId: MAKERSPACE, status: "reimbursed", name: `2026/December${randomInt(10 ** 6)}`, nameMonth: "2026-12", submittedOn: "2026-12-20", totalPaise: 600000, reimbursedOn: "2026-12-22", receivedPaise: 600000 }).returning();
    await db.update(bills).set({ claimId: paid!.id }).where(eq(bills.id, dexters));
    const asked: string[] = [];
    const spy = { ...books, preview: async (a: Actor, c: { type: string; billId?: string }) => (asked.push(c.billId ?? ""), books.preview(a, c as never)) };
    const v = await readEveryone(spy as typeof books, daisy, { name: "Daisy Duck", timeZone: "Asia/Kolkata" }, NOW);
    expect(asked).not.toContain(dexters);
    const theirs = v!.people.filter((p) => p.key === mickey.claimantId || p.key === dexter.claimantId);
    expect(theirs.flatMap((p) => [...p.needs, ...p.chosen]).filter((n) => n.key.startsWith("chosen:"))).toEqual([]);
  });

  it("ES15: chosen again with a third holder passed over already: Courage is neither told nor listed again", async () => {
    const { mickey, dexter, daisy, mine, dexters } = await twoHold();
    const checksum = (await db.select({ c: documents.checksum }).from(documents).innerJoin(bills, eq(bills.paperlessId, documents.paperlessId)).where(eq(bills.id, dexters)))[0]!.c!;
    const courage = await named(`Courage ${randomInt(10 ** 6)}`);
    const theirs = await paidTowards(courage, 600000, checksum);
    await choose(books, daisy, mine, ((await choose(books, daisy, mine)) as { fingerprint: string }).fingerprint);
    expect(await pickedOf(theirs)).toBe(mine);
    const [m, d, c] = await Promise.all([mickey, dexter, courage].map(async (a) => (await db.select({ n: claimants.name }).from(claimants).where(eq(claimants.id, a.claimantId)))[0]!.n));
    const preview = await choose(books, daisy, dexters);
    if (!preview.ok || preview.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(preview)}`);
    expect(preview.lines.map(plain).join(" ")).not.toContain(c!);
    expect(preview.lines.map(plain).at(-1)).toBe(`Dues tells ${[m!, d!].sort((a, b) => a.localeCompare(b)).join(" and ")} under Done for you.`);
    await choose(books, daisy, dexters, preview.fingerprint);
    expect(await pickedOf(theirs)).toBe(dexters);
  });

  it("word sheet rows 54 and 58, both tenses: what the pick moves, and what stays on a sent claim, by name", () => {
    const refs = { bill: () => "B-447", expense: () => "E-213", purpose: () => null, billAmount: () => rupees(210000), whose: () => "Dexter" };
    const pick = { type: "PickWhoClaims" as const, billId: "" };
    const moved = [{ type: "ExpectedBillReduced", billId: "b-1", expenseId: "e-1", amount: rupees(120000) }, { type: "ClaimedOnSentLine", billId: "b-1", expenseId: "e-1", amount: rupees(26000), sentLine: rupees(50000) }] as never;
    expect(changesBeyond(pick, moved, refs, "now").map(plain)).toEqual(["E-213 waits for ₹900.00 less.", "₹260.00 of it stays on a claim Dexter already sent, claimed with no bill."]);
    expect(changesBeyond(pick, moved, refs, "past").map(plain)).toEqual(["E-213 now waits for ₹900.00 less.", "₹260.00 of it stays on a claim Dexter already sent, claimed with no bill."]);
  });

  it("the different-bill button says Books' own words for its action", () => {
    expect(W.DIFFERENT).toBe(DIFFERENT_BILL_WORDS.action);
  });
});
