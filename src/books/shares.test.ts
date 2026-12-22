import { randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims as claimsTable, documentProblems, documents, ledgerLines } from "@/src/db/schema";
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

  it("a share must be more than nothing and less than the bill; \"I paid all of it\" takes it back; the same again changes nothing", async () => {
    const { mickey, mine } = await twoPaidHalf();
    expect(await books.execute(mickey, share(mine, 600000))).toEqual({ ok: false, reason: "validation", field: "share" });
    expect(await books.execute(mickey, share(mine, 0))).toEqual({ ok: false, reason: "validation", field: "share" });
    expect(ok(await books.execute(mickey, share(mine, null))).events).toEqual([]);
    ok(await books.execute(mickey, share(mine, 300000)));
    expect(ok(await books.execute(mickey, share(mine, 300000))).events).toEqual([]);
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

describe("Shares, round 2 (owner decisions on PR #84, 15 Dec 2026)", () => {
  const twoPaidHalf = async (billNo: string | null = null) => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    return { mickey, dexter, mine: await paidTowards(mickey, 300000, checksum, billNo), theirs: await paidTowards(dexter, 300000, checksum, billNo) };
  };
  const lineOf = async (actor: Actor, claimId: string) => {
    const read = await books.claim(actor, claimId);
    if (!read.ok) throw new Error("expected the Claim");
    return read.claim.lines;
  };

  it("1. shares that fit still bound a raise: Mickey ₹3,000 + Dexter ₹3,000, Mickey raises to ₹5,999: refused, ₹3,000 left", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    expect(await books.execute(mickey, share(mine, 599900))).toEqual({ ok: false, reason: "invalid_transition", detail: "shares_exceed_bill", left: rupees(300000) });
    ok(await books.execute(mickey, share(mine, 250000))); // lowering is always within the bill
  });

  it("Mickey returns his copy of the bill Dexter holds too: his ₹3,000 share is expected back, and the result names Dexter, whose copy never changes", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    const { events } = ok(await books.execute(mickey, { type: "ReturnBill", billId: mine }));
    expect(events).toContainEqual(expect.objectContaining({ type: "RefundExpected", billId: mine, amount: rupees(300000), reason: "returned" }));
    expect(events).toContainEqual(expect.objectContaining({ type: "SharedBillReturned", billId: mine, claimantIds: [dexter.claimantId] }));
    const [copy] = await db.select({ cancelledAt: bills.cancelledAt, share: bills.sharePaise, amount: bills.amountPaise, reference: bills.reference }).from(bills).where(eq(bills.id, theirs));
    expect(copy).toMatchObject({ cancelledAt: null, share: 300000, amount: 600000 });
    // Dexter is asked, on his own copy, by name and his bill's reference: an Attention item, never a Notice; Mickey, who
    // returned it, is not. It goes once Dexter records his part.
    const returned = expect.objectContaining({
      rule: "shared_returned",
      billId: theirs,
      reference: copy!.reference,
      returnedBy: "Mickey",
      text: `Mickey recorded bill ${copy!.reference} as returned. If your part came back too, record it on your payment.`,
    });
    expect(await itemsOf(dexter, "shared_returned")).toEqual([returned]);
    const told = await books.notices(dexter);
    expect(told.ok && told.notices).toEqual([]);
    expect(await itemsOf(mickey, "shared_returned")).toEqual([]);
    ok(await books.execute(dexter, { type: "ReturnBill", billId: theirs }));
    expect(await itemsOf(dexter, "shared_returned")).toEqual([]);
  });

  it("Dexter returns the copy an admin picked: Mickey, passed over, sees both that the pick ended and that Dexter returned the bill", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    const admin = await named("Bubbles", ["claimant", "admin"]);
    ok(await books.execute(admin, { type: "PickWhoClaims", billId: theirs }));
    ok(await books.execute(dexter, { type: "ReturnBill", billId: theirs }));
    const said = await books.notices(mickey);
    expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "pick_ended", billId: mine })]);
    expect(await itemsOf(mickey, "shared_returned")).toEqual([expect.objectContaining({ billId: mine, returnedBy: "Dexter" })]);
  });

  it("a share needs another holder of the bill: alone it is refused", async () => {
    const mickey = await named("Mickey");
    const mine = await paidTowards(mickey, 300000, aFile());
    expect(await books.execute(mickey, share(mine, 300000))).toEqual({ ok: false, reason: "invalid_transition", detail: "not_shared" });
  });

  it("2. paid more with a share: share ₹3,000, paid ₹3,500 with a reason: the line is ₹3,000, never ₹3,500", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    const mine = await paidTowards(mickey, 350000, checksum);
    const theirs = await paidTowards(dexter, 300000, checksum);
    await db.update(bills).set({ paidMoreReason: "Courier fee", paidMoreForPaise: 350000 }).where(eq(bills.id, mine));
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    const created = ok(await claimIt(mickey, mine)).events[0] as { claimId: string };
    expect(await lineOf(mickey, created.claimId)).toEqual([expect.objectContaining({ billId: mine, amount: rupees(300000), remark: "Part of bill ₹6,000.00" })]);
  });

  it("3. an admin's pick is refused once the shares fit (three of ₹2,000 on ₹6,000): nobody is blocked; nothing written", async () => {
    const [mickey, dexter, courage, admin] = [await named("Mickey"), await named("Dexter"), await named("Courage"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const held = [[mickey, await paidTowards(mickey, 200000, checksum)], [dexter, await paidTowards(dexter, 200000, checksum)], [courage, await paidTowards(courage, 200000, checksum)]] as const;
    for (const [who, billId] of held) ok(await books.execute(who, share(billId, 200000)));
    const before = (await db.select({ id: auditLog.id }).from(auditLog)).length;
    expect(await books.execute(admin, { type: "PickWhoClaims", billId: held[1][1] })).toEqual({ ok: false, reason: "invalid_transition", detail: "shares_fit" });
    expect((await db.select({ id: auditLog.id }).from(auditLog)).length).toBe(before);
  });

  it("4. a Payback link clears every share on the bill, listed: the payer claims the whole ₹6,000; offering is not refused for a share", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    const mine = await paidTowards(mickey, 600000, checksum);
    const theirs = await paidTowards(dexter, 600000, checksum);
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000))); // they fit: still, Mickey may say it was a Payback
    const [expense] = await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, mine));
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: expense!.id }));
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine }));
    const said = { type: "AnswerPaybackLink" as const, billId: theirs, answer: "yes" as const };
    const cleared = [
      expect.objectContaining({ type: "BillShareSet", billId: mine, share: null, was: rupees(300000) }),
      expect.objectContaining({ type: "BillShareSet", billId: theirs, share: null, was: rupees(300000) }),
    ];
    expect(ok(await books.preview(dexter, said)).events).toEqual(expect.arrayContaining(cleared));
    expect(ok(await books.execute(dexter, said)).events).toEqual(expect.arrayContaining(cleared));
    const created = ok(await claimIt(mickey, mine)).events[0] as { claimId: string };
    expect(await lineOf(mickey, created.claimId)).toEqual([expect.objectContaining({ billId: mine, amount: rupees(600000), remark: null })]);
  });

  it("6. taking a share back on a Draft while another copy is on a Claim is refused, typed, never a database error", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf(`ST-${randomInt(10 ** 9)}`);
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    ok(await claimIt(mickey, mine));
    ok(await claimIt(dexter, theirs));
    expect(await books.execute(mickey, share(mine, null))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
  });

  it("6. the database's claim-number block still holds a share no longer below the bill (as much as the bill or more)", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf(`ST-${randomInt(10 ** 9)}`);
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    ok(await claimIt(mickey, mine));
    ok(await claimIt(dexter, theirs));
    await expect(db.update(bills).set({ sharePaise: 600000 }).where(inArray(bills.id, [mine, theirs]))).rejects.toMatchObject({ cause: expect.objectContaining({ constraint: "bills_on_claim_number" }) });
  });

  it("changing a share moves its Draft Claim line, listed before confirm and in the result", async () => {
    const { mickey, dexter, mine, theirs } = await twoPaidHalf();
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    const created = ok(await claimIt(mickey, mine)).events[0] as { claimId: string };
    const moved = expect.objectContaining({ type: "DraftLineChanged", billId: mine, claimId: created.claimId, from: rupees(300000), to: rupees(250000) });
    expect(ok(await books.preview(mickey, share(mine, 250000))).events).toContainEqual(moved);
    expect(ok(await books.execute(mickey, share(mine, 250000))).events).toContainEqual(moved);
  });

  it("the attention item names everyone who still has to say a share; three holders and none said: one item, say your share or ask an admin", async () => {
    const [mickey, dexter, courage] = [await named("Mickey"), await named("Dexter"), await named("Courage")];
    const checksum = aFile();
    const mine = await paidTowards(mickey, 200000, checksum);
    await paidTowards(dexter, 200000, checksum);
    await paidTowards(courage, 200000, checksum);
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: mine, next: "share_or_pick", yetToSay: ["Courage", "Dexter"] })]);
    ok(await books.execute(mickey, share(mine, 200000)));
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: mine, next: "share_waiting", yetToSay: ["Courage", "Dexter"] })]);
  });
});

describe("An admin picks who claims a shared bill (owner N19; two holders too, P9)", () => {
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
    expect(said.notices[0]).not.toHaveProperty("takenOffDraft");
    // The picked holder is told too, and by whom.
    const theirs = await books.notices(dexter);
    expect(theirs.ok && theirs.notices).toEqual([expect.objectContaining({ notice: "picked_you", title: "You claim this bill", billId: dexters, pickedBy: "Bubbles" })]);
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
    // Mickey's Notice says his copy was taken off his draft claim.
    const said = await books.notices(mickey);
    expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "picked_other", billId: mine, claimedBy: "Dexter", takenOffDraft: true })]);
  });

  it("5. a pick holds only while the picked copy is live: Dexter deletes his Expense, the pick ends, listed, and the others are told", async () => {
    const { mickey, dexter, courage, admin, mine, dexters, courages } = await threeHold();
    ok(await books.execute(admin, pick(dexters)));
    const [expense] = await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, dexters));
    const del = { type: "DeleteExpense" as const, expenseId: expense!.id };
    const ended = [expect.objectContaining({ type: "PickEnded", billId: mine, pickedBillId: dexters }), expect.objectContaining({ type: "PickEnded", billId: courages, pickedBillId: dexters })];
    expect(ok(await books.preview(dexter, del)).events).toEqual(expect.arrayContaining(ended));
    expect(ok(await books.execute(dexter, del)).events).toEqual(expect.arrayContaining(ended));
    for (const [who, billId] of [[mickey, mine], [courage, courages]] as const) {
      const said = await books.notices(who);
      expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "pick_ended", title: "The pick for this bill ended", billId })]);
      // Usual rules again: two holders left, both blocked until a share or a Payback link settles it.
      expect(await claimIt(who, billId)).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    }
  });

  it("P9. two holders too (owner, 22 Dec 2026): Mickey said ₹2,500, Dexter never answers; the admin picks either, as with three", async () => {
    const twoHold = async () => {
      const [mickey, dexter, admin] = [await named("Mickey"), await named("Dexter"), await named("Bubbles", ["claimant", "admin"])];
      const checksum = aFile();
      const held = { mine: await paidTowards(mickey, 600000, checksum), dexters: await paidTowards(dexter, 600000, checksum) };
      ok(await books.execute(mickey, share(held.mine, 250000)));
      expect(await claimIt(mickey, held.mine)).toMatchObject({ ok: false, blocker: "shared" }); // both blocked until now
      return { mickey, dexter, admin, ...held };
    };
    // Dexter picked: Mickey's copy is passed over (his share stays his, untouched), blocked naming Dexter, and told.
    const a = await twoHold();
    expect(await books.execute(a.mickey, pick(a.mine))).toEqual({ ok: false, reason: "forbidden" }); // never a holder
    expect(ok(await books.execute(a.admin, pick(a.dexters))).events).toEqual([
      expect.objectContaining({ type: "PickedToClaim", billId: a.dexters }),
      expect.objectContaining({ type: "BillPassedOver", billId: a.mine, pickedBillId: a.dexters }),
    ]);
    const claimId = (ok(await claimIt(a.dexter, a.dexters)).events[0] as { claimId: string }).claimId;
    const read = await books.claim(a.dexter, claimId);
    expect(read.ok && read.claim.lines).toEqual([expect.objectContaining({ billId: a.dexters, amount: rupees(600000), remark: null })]);
    expect(await claimIt(a.mickey, a.mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Dexter" });
    expect(await itemsOf(a.mickey, "link_as_payback")).toEqual([]);
    expect(await itemsOf(a.dexter, "link_as_payback")).toEqual([]);
    const told = await books.notices(a.mickey);
    expect(told.ok && told.notices).toEqual([expect.objectContaining({ notice: "picked_other", billId: a.mine, claimedBy: "Dexter" })]);
    // Mickey picked instead: his ₹2,500 share is cleared, listed, and he claims the whole ₹6,000 once.
    const b = await twoHold();
    const cleared = expect.objectContaining({ type: "BillShareSet", billId: b.mine, share: null, was: rupees(250000) });
    expect(ok(await books.preview(b.admin, pick(b.mine))).events).toContainEqual(cleared);
    expect(ok(await books.execute(b.admin, pick(b.mine))).events).toContainEqual(cleared);
    ok(await claimIt(b.mickey, b.mine));
    expect(await claimIt(b.dexter, b.dexters)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Mickey" });
    const own = await books.notices(b.mickey);
    expect(own.ok && own.notices).toEqual([expect.objectContaining({ notice: "picked_you", billId: b.mine, pickedBy: "Bubbles", shareCleared: rupees(250000) })]);
  });

  it("P9. still refused for one holder, once the two shares fit, and once a Payback link settled the pair", async () => {
    const [mickey, dexter, admin] = [await named("Mickey"), await named("Dexter"), await named("Bubbles", ["claimant", "admin"])];
    expect(await books.execute(admin, pick(await paidTowards(mickey, 600000, aFile())))).toEqual({ ok: false, reason: "invalid_transition" });
    const checksum = aFile();
    const mine = await paidTowards(mickey, 600000, checksum);
    const theirs = await paidTowards(dexter, 600000, checksum);
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    expect(await books.execute(admin, pick(theirs))).toEqual({ ok: false, reason: "invalid_transition", detail: "shares_fit" });
    const [expense] = await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, mine));
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: expense!.id }));
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine }));
    ok(await books.execute(dexter, { type: "AnswerPaybackLink", billId: theirs, answer: "yes" }));
    expect(await books.execute(admin, pick(theirs))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("the admin may pick again: the newly picked copy is freed and the one picked before is passed over", async () => {
    const { mickey, dexter, admin, mine, dexters } = await threeHold();
    ok(await books.execute(admin, pick(dexters)));
    ok(await books.execute(admin, pick(mine)));
    ok(await claimIt(mickey, mine));
    expect(await claimIt(dexter, dexters)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Mickey" });
  });
});

describe("Shares and picks, round 3 (owner decisions on PR #84, 15 Dec 2026)", () => {
  const threeHold = async (mickeyShare: number | null = null) => {
    const [mickey, dexter, courage, admin] = [await named("Mickey"), await named("Dexter"), await named("Courage"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const held = { mine: await paidTowards(mickey, 600000, checksum), dexters: await paidTowards(dexter, 600000, checksum), courages: await paidTowards(courage, 600000, checksum) };
    if (mickeyShare !== null) ok(await books.execute(mickey, share(held.mine, mickeyShare)));
    return { mickey, dexter, courage, admin, ...held };
  };
  const pick = (billId: string) => ({ type: "PickWhoClaims" as const, billId });
  /** The Bills on a Claim of the actor's, named and submitted ("Sent it?" yes). Returns the Claim. */
  const sent = async (actor: Actor, billId: string) => {
    const created = ok(await claimIt(actor, billId)).events[0] as { claimId: string };
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
    ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    return created.claimId;
  };
  const linesOf = async (actor: Actor, claimId: string) => {
    const read = await books.claim(actor, claimId);
    if (!read.ok) throw new Error("expected the Claim");
    return read.claim.lines;
  };

  it("A. a pick clears the picked copy's share, listed: Mickey said ₹2,000 of ₹6,000, picked, claims the whole ₹6,000 and is told", async () => {
    const { mickey, admin, mine } = await threeHold(200000);
    const cleared = expect.objectContaining({ type: "BillShareSet", billId: mine, share: null, was: rupees(200000) });
    expect(ok(await books.preview(admin, pick(mine))).events).toContainEqual(cleared);
    expect(ok(await books.execute(admin, pick(mine))).events).toContainEqual(cleared);
    const claimId = (ok(await claimIt(mickey, mine)).events[0] as { claimId: string }).claimId;
    expect(await linesOf(mickey, claimId)).toEqual([expect.objectContaining({ billId: mine, amount: rupees(600000), remark: null })]);
    const said = await books.notices(mickey);
    expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "picked_you", billId: mine, pickedBy: "Bubbles", shareCleared: rupees(200000) })]);
  });

  it("A. a picked copy with a share on a sent Claim is refused: its ₹2,000 line never changes", async () => {
    const [mickey, dexter, courage, admin] = [await named("Mickey"), await named("Dexter"), await named("Courage"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const mine = await paidTowards(mickey, 200000, checksum);
    const others = [await paidTowards(dexter, 200000, checksum), await paidTowards(courage, 600000, checksum)];
    ok(await books.execute(mickey, share(mine, 200000)));
    ok(await books.execute(dexter, share(others[0]!, 200000)));
    ok(await books.execute(courage, share(others[1]!, 200000)));
    const claimId = await sent(mickey, mine);
    ok(await books.execute(courage, share(others[1]!, null))); // Courage says he paid it all: the shares no longer fit
    expect(await books.execute(admin, pick(mine))).toEqual({ ok: false, reason: "locked", detail: "claimed", billIds: [mine] });
    expect(await linesOf(mickey, claimId)).toEqual([expect.objectContaining({ billId: mine, amount: rupees(200000) })]);
  });

  it("B. a Payback link is refused while the payer's copy is on a sent Claim: the ₹2,500 sent line stays ₹2,500", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    const mine = await paidTowards(mickey, 600000, checksum);
    const theirs = await paidTowards(dexter, 350000, checksum);
    ok(await books.execute(mickey, share(mine, 250000)));
    ok(await books.execute(dexter, share(theirs, 350000)));
    const [expense] = await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, mine));
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: expense!.id }));
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine })); // offered before it was sent
    const claimId = await sent(mickey, mine);
    expect(await books.execute(dexter, { type: "AnswerPaybackLink", billId: theirs, answer: "yes" })).toEqual({ ok: false, reason: "locked" });
    ok(await books.execute(mickey, { type: "WithdrawPaybackOffer", billId: mine }));
    expect(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine })).toEqual({ ok: false, reason: "locked" });
    expect(await linesOf(mickey, claimId)).toEqual([expect.objectContaining({ billId: mine, amount: rupees(250000) })]);
  });

  it("C. correcting the picked copy's total ends the pick, listed, and the others are told; on a sent Claim it is refused", async () => {
    const { mickey, dexter, courage, admin, mine, dexters, courages } = await threeHold();
    ok(await books.execute(admin, pick(dexters)));
    const fix = { type: "CorrectBill" as const, billId: dexters, amount: rupees(60000) };
    const ended = [expect.objectContaining({ type: "PickEnded", billId: mine, pickedBillId: dexters }), expect.objectContaining({ type: "PickEnded", billId: courages, pickedBillId: dexters })];
    expect(ok(await books.preview(dexter, fix)).events).toEqual(expect.arrayContaining(ended));
    expect(ok(await books.execute(dexter, fix)).events).toEqual(expect.arrayContaining(ended));
    for (const [who, billId] of [[mickey, mine], [courage, courages]] as const) {
      const said = await books.notices(who);
      expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "pick_ended", billId })]);
    }
    // Picked again and sent: the ₹6,000 line never changes, so the correction is refused.
    const again = await threeHold();
    ok(await books.execute(again.admin, pick(again.dexters)));
    await sent(again.dexter, again.dexters);
    expect(await books.execute(again.dexter, { type: "CorrectBill", billId: again.dexters, amount: rupees(60000) })).toMatchObject({ ok: false, reason: "locked" });
  });

  it("D. paid more with a share: of a ₹3,500 Payment with a ₹3,000 share, the ₹500 is the Expense's Open amount, a Mismatch", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    const mine = await paidTowards(mickey, 350000, checksum);
    const theirs = await paidTowards(dexter, 300000, checksum);
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    const [expense] = await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, mine));
    expect(await itemsOf(mickey, "mismatch")).toEqual([expect.objectContaining({ expenseId: expense!.id, amount: rupees(50000) })]);
  });
});

describe("Shares and picks, round 4 (owner decisions on PR #84, 15 Dec 2026)", () => {
  const pick = (billId: string) => ({ type: "PickWhoClaims" as const, billId });
  /** Mickey, Dexter and Courage hold one ₹6,000 bill and an admin picked Dexter; Johnny paid ₹1,000 and logs the same file later. */
  const pickedThenJohnny = async () => {
    const [mickey, dexter, courage, johnny, admin] = [await named("Mickey"), await named("Dexter"), await named("Courage"), await named("Johnny"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const held = { mine: await paidTowards(mickey, 600000, checksum), dexters: await paidTowards(dexter, 600000, checksum), courages: await paidTowards(courage, 600000, checksum) };
    ok(await books.execute(admin, pick(held.dexters)));
    return { mickey, dexter, courage, johnny, admin, checksum, ...held };
  };

  it("1. a late fourth holder after a pick: Dexter's ₹1,000 share is refused, Johnny cannot claim and is told an admin picked, Dexter claims ₹6,000 once", async () => {
    const { mickey, dexter, johnny, checksum, mine, dexters } = await pickedThenJohnny();
    const johnnys = await paidTowards(johnny, 100000, checksum);
    // The picked copy claims the whole bill: a share on it is refused, saying why.
    expect(await books.execute(dexter, share(dexters, 100000))).toEqual({ ok: false, reason: "invalid_transition", detail: "picked_to_claim" });
    // Johnny's ₹1,000 share never frees his copy: it is blocked as shared, and he is told an admin picked who claims it.
    ok(await books.execute(johnny, share(johnnys, 100000)));
    expect(await claimIt(johnny, johnnys)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    expect(await itemsOf(johnny, "link_as_payback")).toEqual([expect.objectContaining({ billId: johnnys, next: "picked" })]);
    // Dexter is not asked anything, and claims the whole ₹6,000 once; Mickey stays passed over.
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([]);
    const claimId = (ok(await claimIt(dexter, dexters)).events[0] as { claimId: string }).claimId;
    const read = await books.claim(dexter, claimId);
    expect(read.ok && read.claim.lines).toEqual([expect.objectContaining({ billId: dexters, amount: rupees(600000), remark: null })]);
    expect(await claimIt(mickey, mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Dexter" });
  });

  it("2. a pick ending ends the picked holder's own \"You claim this bill\" Notice too, listed like the others'", async () => {
    const { dexter, dexters } = await pickedThenJohnny();
    const fix = { type: "CorrectBill" as const, billId: dexters, amount: rupees(60000) };
    const own = expect.objectContaining({ type: "PickEnded", billId: dexters, pickedBillId: dexters });
    expect(ok(await books.preview(dexter, fix)).events).toContainEqual(own);
    expect(ok(await books.execute(dexter, fix)).events).toContainEqual(own);
    const said = await books.notices(dexter);
    expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "pick_ended", title: "The pick for this bill ended", billId: dexters })]);
  });

  it("3. Dexter deletes his picked Expense and undoes it: his Notice never says \"You claim this bill\" again (the pick ended)", async () => {
    const { dexter, dexters } = await pickedThenJohnny();
    const [expense] = await db.select({ id: bills.expenseId }).from(bills).where(eq(bills.id, dexters));
    ok(await books.execute(dexter, { type: "DeleteExpense", expenseId: expense!.id }));
    ok(await books.execute(dexter, { type: "UndoDeleteExpense", expenseId: expense!.id }));
    const said = await books.notices(dexter);
    expect(said.ok && said.notices).toEqual([expect.objectContaining({ notice: "pick_ended", title: "The pick for this bill ended", billId: dexters })]);
  });
});

describe("Shares and picks meet a newer file and an admin's say-so (#85 on #84, 22 Dec 2026)", () => {
  const intake = (actor: Actor): Actor => ({ ...actor, via: "intake" });
  const pick = (billId: string) => ({ type: "PickWhoClaims" as const, billId });
  const paperlessOf = async (billId: string) => (await db.select({ id: bills.paperlessId }).from(bills).where(eq(bills.id, billId)))[0]!.id!;
  /** Intake finds a newer file of the bill's document (owner P13); its checksum. */
  const newer = async (actor: Actor, billId: string) => {
    const checksum = aFile();
    ok(await books.execute(intake(actor), { type: "FindNewerFile", paperlessId: await paperlessOf(billId), checksum, version: 2 }));
    return checksum;
  };
  const readAs = (billId: string, billNo: string) => ({ type: "ReadNewerFile" as const, billId, total: rupees(600000), billNo, vendor: "Sample Tools", date: "2026-11-19" });
  const newerItems = (actor: Actor) => itemsOf(actor, "newer_file");

  it("a newer file for a bill whose share is said: listed to its owner only, and the swap keeps the share", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = aFile();
    const billNo = `SI-${randomUUID().slice(0, 6)}`;
    const [mine, theirs] = [await paidTowards(mickey, 300000, checksum, billNo), await paidTowards(dexter, 300000, checksum, billNo)];
    ok(await books.execute(mickey, share(mine, 300000)));
    ok(await books.execute(dexter, share(theirs, 300000)));
    const swapped = await newer(mickey, mine);
    expect(await newerItems(mickey)).toEqual([expect.objectContaining({ billId: mine })]);
    expect(await newerItems(dexter)).toEqual([]);
    ok(await books.execute(mickey, { type: "UseNewerFile", billId: mine }));
    ok(await books.execute(intake(mickey), readAs(mine, billNo)));
    expect((await db.select({ share: bills.sharePaise }).from(bills).where(eq(bills.id, mine)))[0]).toEqual({ share: 300000 });
    expect((await db.select({ checksum: documents.checksum }).from(documents).where(eq(documents.billId, mine)))[0]).toEqual({ checksum: swapped });
    ok(await books.execute(mickey, { type: "ConfirmFields", billId: mine, fields: ["total", "date", "billNo", "vendor", "gstin"] }));
    const created = ok(await claimIt(mickey, mine)).events[0] as { claimId: string };
    const read = await books.claim(mickey, created.claimId);
    expect(read.ok && read.claim.lines).toEqual([expect.objectContaining({ billId: mine, amount: rupees(300000) })]);
  });

  it("a newer file for the copy an admin picked: on a sent Claim the first file stays, as for any claimed bill; the pick holds", async () => {
    const [mickey, dexter, admin] = [await named("Mickey"), await named("Dexter"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const [mine, theirs] = [await paidTowards(mickey, 600000, checksum), await paidTowards(dexter, 600000, checksum)];
    ok(await books.execute(admin, pick(theirs)));
    const created = ok(await claimIt(dexter, theirs)).events[0] as { claimId: string };
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
    ok(await books.execute(dexter, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    await newer(dexter, theirs);
    expect(await newerItems(dexter)).toEqual([expect.objectContaining({ billId: theirs, claim: "submitted" })]);
    expect(await books.execute(dexter, { type: "UseNewerFile", billId: theirs })).toEqual({ ok: false, reason: "locked" });
    ok(await books.execute(dexter, { type: "KeepFirstFile", billId: theirs }));
    expect(await claimIt(mickey, mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Dexter" });
  });

  it("a newer file for the copy an admin picked, off a draft: the swap is held for its choice, and once taken the pick ends (the admin chose on the first file)", async () => {
    const [mickey, dexter, admin] = [await named("Mickey"), await named("Dexter"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const billNo = `SI-${randomUUID().slice(0, 6)}`;
    const [mine, theirs] = [await paidTowards(mickey, 600000, checksum, billNo), await paidTowards(dexter, 600000, checksum, billNo)];
    ok(await books.execute(admin, pick(theirs)));
    ok(await claimIt(dexter, theirs));
    await newer(dexter, theirs);
    expect((await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, theirs)))[0]).toEqual({ claimId: null });
    expect(await claimIt(dexter, theirs)).toMatchObject({ ok: false, detail: "newer_file" });
    ok(await books.execute(dexter, { type: "UseNewerFile", billId: theirs }));
    ok(await books.execute(intake(dexter), readAs(theirs, billNo)));
    // paybacks spec: a pick ends when the picked copy's total, number or file changes. Both are back to an unsaid share.
    expect((await db.select({ pickedInstead: bills.pickedInstead }).from(bills).where(eq(bills.id, mine)))[0]).toEqual({ pickedInstead: null });
    expect(await claimIt(mickey, mine)).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    expect(await newerItems(mickey)).toEqual([]);
  });

  it("an admin's say-so lifts only its owner's claimed line: a shared or picked block stands, and a say-so on one is refused", async () => {
    const [mickey, dexter, admin] = [await named("Mickey"), await named("Dexter"), await named("Bubbles", ["claimant", "admin"])];
    const checksum = aFile();
    const billNo = `SI-${randomUUID().slice(0, 6)}`;
    const [mine, theirs] = [await paidTowards(mickey, 600000, checksum, billNo), await paidTowards(dexter, 600000, checksum, billNo)];
    const [line] = await db.insert(ledgerLines).values({ claimantId: mickey.claimantId, claimName: "2026/October", billNo, amountPaise: 600000, source: "import", importKey: randomUUID() }).returning({ id: ledgerLines.id });
    await db.update(bills).set({ differentBy: admin.claimantId, differentFor: { billNo, paise: 600000, lines: [line!.id] } }).where(eq(bills.id, mine));
    // The claimed line is lifted; Dexter's copy, with no shares said, still blocks.
    expect(await claimIt(mickey, mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    ok(await books.execute(admin, pick(theirs)));
    expect(await claimIt(mickey, mine)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "picked", claimedBy: "Dexter" });
    for (const reason of ["blocked_duplicate: picked", "blocked_duplicate: shared"]) {
      const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
      await db.insert(documentProblems).values({ paperlessId, reason, updatedAt: NOW, claimantId: mickey.claimantId, differentFor: { billNo, paise: 600000, lines: [line!.id] } });
      expect(await books.differentBill(admin, paperlessId, { confirm: false })).toEqual({ ok: false, reason: "invalid_transition" });
    }
  });
});
