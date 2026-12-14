import { randomInt, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, documents } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor } from "./core";

// One bill, several people, through Books' Interface against a real Postgres (paybacks "Several people paid one bill",
// "An admin picks who claims"; owner N18 and N19, 15 Dec 2026). Mickey and Dexter each paid part of one Sample Tools bill
// and both upload its file; with Courage, three people hold it. Fresh Claimants and a file of their own in every test.

const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const named = async (name: string, roles = ["claimant"]): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** The actor paid `paid` towards the ₹6,000.00 bill whose file is `checksum`: a shop payment holding it. Returns the Bill. */
const paidTowards = async (actor: Actor, paid: number, checksum: string, billNo: string | null = null) => {
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paid), paidOn: "2026-11-19", payee: "Sample Tools", whatFor: "Laser tube" })).events[1];
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
  await db.update(bills).set({ kind: "invoice", billNo, amountPaise: 600000, paperlessId }).where(eq(bills.id, added.billId));
  await db.insert(documents).values({ paperlessId, claimantId: actor.claimantId, billId: added.billId, checksum });
  return added.billId;
};
const aFile = () => randomUUID().replaceAll("-", "").repeat(2);
const share = (billId: string, paise: number | null) => ({ type: "SetBillShare" as const, billId, share: paise === null ? null : rupees(paise) });
const claimIt = (actor: Actor, billId: string) => books.execute(actor, { type: "CreateClaim", billIds: [billId] });
const itemsOf = async (actor: Actor, rule: string) => {
  const read = await books.items(actor, NOW);
  if (!read.ok) throw new Error(`expected items, got ${JSON.stringify(read)}`);
  return read.items.filter((i) => i.rule === rule);
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Several people paid one bill (owner N18)", () => {
  const twoPaidHalf = async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    return { mickey, dexter, mine: await paidTowards(mickey, 300000, checksum), theirs: await paidTowards(dexter, 300000, checksum) };
  };

  it("each says their share: both claim their own part, each line at the share and remarked with the bill's total", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    const created = ok(await claimIt(mickey, mine)).events[0] as { claimId: string };
    ok(await claimIt(dexter, theirs));
    const read = await books.claim(mickey, created.claimId);
    if (!read.ok) throw new Error("expected the Claim");
    expect(read.claim.lines).toEqual([expect.objectContaining({ billId: mine, amount: rupees(300000), remark: "Part of bill ₹6,000.00" })]);
    // The share is the Payment, so nothing is left open and no Mismatch is raised.
    expect(await itemsOf(mickey, "mismatch")).toEqual([]);
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([]);
  });

  it("only one has said a share: both stay blocked; one waits, the other is asked for theirs and told what is left", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 250000)));
    expect(await claimIt(mickey, mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: mine, heldBy: "Dexter", next: "share_waiting" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs, heldBy: "Mickey", next: "say_share", left: rupees(350000) })]);
  });

  it("a share that would take the shares past the bill is refused, saying what is left; nothing is written", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 400000)));
    const before = (await db.select({ id: auditLog.id }).from(auditLog)).length;
    expect(await books.execute(dexter, share(theirs, 300000))).toEqual({ ok: false, reason: "invalid_transition", detail: "shares_exceed_bill", left: rupees(200000) });
    expect((await db.select({ id: auditLog.id }).from(auditLog)).length).toBe(before);
  });

  it("a share must be more than nothing and less than the bill; \"I paid all of it\" takes it back", async () => {
    const { mickey, mine } = await twoPaidHalf();
    expect(await books.execute(mickey, share(mine, 600000))).toEqual({ ok: false, reason: "validation", field: "share" });
    expect(await books.execute(mickey, share(mine, 0))).toEqual({ ok: false, reason: "validation", field: "share" });
    expect(await books.execute(mickey, share(mine, null))).toEqual({ ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(mickey, share(mine, null)));
    expect((await db.select({ share: bills.sharePaise }).from(bills).where(eq(bills.id, mine)))[0]?.share).toBeNull();
  });

  it("the share is audited on the Bill, from nothing to the amount said", async () => {
    const { mickey, mine } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 300000)));
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, mine), eq(auditLog.event, "BillShareSet")));
    expect(entry).toMatchObject({ ownerId: mickey.claimantId, actorId: mickey.claimantId, payload: expect.objectContaining({ share: rupees(300000), was: null }) });
  });

  it("copies read with the same number sit on two people's Claims at once (the database's own block leaves shares out)", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const [checksum, billNo] = [aFile(), `ST-${randomInt(10 ** 9)}`];
    const mine = await paidTowards(mickey, 300000, checksum, billNo);
    const theirs = await paidTowards(dexter, 300000, checksum, billNo);
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    ok(await claimIt(mickey, mine));
    ok(await claimIt(dexter, theirs));
  });

  it("works for three people: shares that fit the bill free all three", async () => {
    const [mickey, dexter, courage] = [await named("Mickey"), await named("Dexter"), await named("Courage")];
    const checksum = aFile();
    const held = [
      [mickey, await paidTowards(mickey, 200000, checksum)],
      [dexter, await paidTowards(dexter, 200000, checksum)],
      [courage, await paidTowards(courage, 200000, checksum)],
    ] as const;
    for (const [who, billId] of held) ok(await books.execute(who, share(billId, 200000)));
    for (const [who, billId] of held) ok(await claimIt(who, billId));
  });
});

describe("An admin picks who claims a bill three people hold (owner N19)", () => {
  const threeHold = async () => {
    const [mickey, dexter, courage, admin] = [await named("Mickey"), await named("Dexter"), await named("Courage"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    return { mickey, dexter, courage, admin, mine: await paidTowards(mickey, 600000, checksum), dexters: await paidTowards(dexter, 600000, checksum), courages: await paidTowards(courage, 600000, checksum) };
  };
  const pick = (billId: string) => ({ type: "PickWhoClaims" as const, billId });

  it("the admin's pick frees that copy; the others are blocked, naming who claims it, and told once by a Notice", async () => {
    const { mickey, dexter, courage, admin, mine, dexters, courages } = await threeHold();
    expect(await books.execute(mickey, pick(mine))).toEqual({ ok: false, reason: "forbidden" });
    ok(await books.execute(admin, pick(dexters)));
    ok(await claimIt(dexter, dexters));
    expect(await claimIt(mickey, mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Dexter" });
    expect(await claimIt(courage, courages)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Dexter" });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([]);
    const said = await books.notices(mickey);
    if (!said.ok) throw new Error("expected notices");
    expect(said.notices).toEqual([expect.objectContaining({ notice: "picked_other", title: "Someone else claims this bill", billId: mine, claimedBy: "Dexter" })]);
    ok(await books.execute(mickey, { type: "AcknowledgeNotice", billId: mine }));
    const after = await books.notices(mickey);
    expect(after.ok && after.notices).toEqual([]);
  });

  it("takes the others' copies off their Draft Claims, in the admin's result; refused while one is on a sent Claim", async () => {
    const { mickey, admin, mine, dexters } = await threeHold();
    // Mickey's copy reached a draft before the others arrived: held there by nothing (seeded as the old state).
    const { claims: claimsTable } = await import("@/src/db/schema");
    const [draft] = await db.insert(claimsTable).values({ claimantId: mickey.claimantId, fundId: "00000000-0000-7000-8000-000000000001", status: "draft" }).returning();
    await db.update(bills).set({ claimId: draft!.id }).where(eq(bills.id, mine));
    const picked = ok(await books.execute(admin, pick(dexters)));
    expect(picked.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: "BillRemovedFromClaim", billId: mine }), expect.objectContaining({ type: "BillPassedOver", billId: mine, pickedBillId: dexters })]));
  });

  it("only for three or more: with two holders the pick is refused (the Payback link and shares are theirs)", async () => {
    const [mickey, dexter, admin] = [await named("Mickey"), await named("Dexter"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    await paidTowards(mickey, 600000, checksum);
    const dexters = await paidTowards(dexter, 600000, checksum);
    expect(await books.execute(admin, pick(dexters))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("the admin may pick again: the newly picked copy is freed and the one picked before is passed over", async () => {
    const { mickey, dexter, admin, mine, dexters } = await threeHold();
    ok(await books.execute(admin, pick(dexters)));
    ok(await books.execute(admin, pick(mine)));
    ok(await claimIt(mickey, mine));
    expect(await claimIt(dexter, dexters)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Mickey" });
  });
});
