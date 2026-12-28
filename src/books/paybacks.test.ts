import { randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims as claimsTable, documents, expenses } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, MAKERSPACE } from "./core";

// Payback linking through Books' Interface against a real Postgres (paybacks "Offer to link the colleague's Expense",
// "Undo of the link", "Unlinked shared Bill blocks both Claimants", "Payback is not a duplicate"; reminders "Link as
// payback"; tasks 5.5, 5.6; owner decisions PB1–PB6, 12 Dec 2026). Mickey paid Dexter back for a Sample Tools order Dexter
// paid for; both hold its invoice. Mickey offers the link, Dexter confirms it (PB1).
// Fresh Claimants, an amount and a Bill number of their own in every test, as the guard reads every Claimant's Bills.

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
/** A shop payment whose one Bill is the invoice numbered billNo, with its document unless none. Returns the Bill. */
const holding = async (actor: Actor, paise: number, billNo: string | null, payback: boolean, paperlessId: number | null = 7) => {
  // A name of its own: who a Payback paid is a Person, and the colleague's yes links an unlinked one to them (owner Q5).
  const payee = payback ? `Dexter ${randomInt(10 ** 9)}` : "Sample Tools";
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee, payback, whatFor: "Stepper motors" })).events.find((e) => e.type === "BillAdded");
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId }).where(eq(bills.id, added.billId));
  return { billId: added.billId, expenseId: added.expenseId };
};
/**
 * Mickey's payment and Dexter's own payment to Sample Tools, each holding the same invoice (a block match): an unlinked
 * shared Bill. Mickey's is a Payback unless neither logged one (PB6).
 */
const sharedBill = async ({ payback = true, mickeyDocument = 8 as number | null } = {}) => {
  const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
  const paise = randomInt(10 ** 9, 2 ** 47);
  const billNo = `ST-${randomInt(10 ** 9)}`;
  const mine = await holding(mickey, paise, billNo, payback, mickeyDocument);
  const theirs = await holding(dexter, paise, billNo, false);
  return { mickey, dexter, paise, billNo, payback: mine, theirs };
};
/** Intake logs a bill from paperless document `paperlessId`, with this file checksum. */
const fileArrives = (actor: Actor, paise: number, paperlessId: number, checksum: string) =>
  books.execute({ ...actor, via: "intake" }, { type: "LogDocument", paperlessId, checksum, read: { type: "bill", total: rupees(paise), billDate: "2026-11-21", vendor: "Sample Tools", platform: null, orderRef: null, expenseId: null }, billKind: "invoice", billNo: `ST-${randomInt(10 ** 9)}` });
const itemsOf = async (actor: Actor, rule: string) => {
  const read = await books.items(actor, NOW);
  if (!read.ok) throw new Error(`expected items, got ${JSON.stringify(read)}`);
  return read.items.filter((i) => i.rule === rule);
};
const offer = (billId: string) => ({ type: "OfferPaybackLink" as const, billId });
const answer = (billId: string, yes: boolean) => ({ type: "AnswerPaybackLink" as const, billId, answer: yes ? ("yes" as const) : ("no" as const) });
const undo = (billId: string) => ({ type: "UndoPaybackLink" as const, billId });
const withdraw = (billId: string) => ({ type: "WithdrawPaybackOffer" as const, billId });
/** Mickey offers, Dexter says yes. */
const linked = async (world: Awaited<ReturnType<typeof sharedBill>>) => {
  ok(await books.execute(world.mickey, offer(world.payback.billId)));
  return ok(await books.execute(world.dexter, answer(world.theirs.billId, true)));
};
const expenseRead = async (actor: Actor, id: string) => {
  const read = await books.expense(actor, id);
  if (!read.ok) throw new Error(`expected the Expense, got ${JSON.stringify(read)}`);
  return read.expense;
};
const auditCount = async () => (await db.select({ id: auditLog.id }).from(auditLog)).length;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Unlinked shared Bill blocks both Claimants", () => {
  it("Both blocked: neither can add it to a Claim; the Payback's Claimant is asked to offer the link, the colleague waits", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    expect(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: payback.billId, heldBy: "Dexter", next: "offer" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, heldBy: "Mickey", next: "waiting" })]);
  });

  it("Other Claimant's details hidden: the item says only that another Claimant holds the Bill, and who (PB4)", async () => {
    const { mickey, payback } = await sharedBill();
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([
      { rule: "link_as_payback", title: "Link as payback?", billId: payback.billId, expenseId: payback.expenseId, claimantId: mickey.claimantId, reference: expect.stringMatching(/^B-\d+$/), heldBy: "Dexter", next: "offer" },
    ]);
  });

  it("Link not offered: a Payback whose Bill no other Claimant holds raises no item, and offering it is not_found", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const payback = await holding(mickey, paise, `ST-${randomInt(10 ** 9)}`, true);
    await holding(dexter, paise, `ST-${randomInt(10 ** 9)}`, false); // same amount, another number: no match
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([]);
    const before = await auditCount();
    expect(await books.execute(mickey, offer(payback.billId))).toEqual({ ok: false, reason: "not_found" });
    expect(await auditCount()).toBe(before);
  });
});

describe("Same file from two Claimants (owner Q10, 13 Dec 2026)", () => {
  /** Mickey's and Dexter's Bills hold one file (one checksum) whose numbers no rule matches: Dexter's was not read. */
  const sameFile = async ({ payback = true } = {}) => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const file = async (actor: Actor, billNo: string | null, isPayback: boolean) => {
      const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
      const held = await holding(actor, paise, billNo, isPayback, paperlessId);
      await db.insert(documents).values({ paperlessId, claimantId: actor.claimantId, billId: held.billId, checksum });
      return held;
    };
    const mine = await file(mickey, `ST-${randomInt(10 ** 9)}`, payback);
    const theirs = await file(dexter, null, false);
    return { mickey, dexter, paise, checksum, payback: mine, theirs };
  };

  it("held by two people: neither can claim it, and both are asked \"Link as payback?\"", async () => {
    const { mickey, dexter, payback, theirs } = await sameFile();
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    expect(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: payback.billId, heldBy: "Dexter", next: "offer" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, heldBy: "Mickey", next: "waiting" })]);
  });

  it("the second person's upload is taken in, never refused, and the two copies are held by two", async () => {
    const [dexter, minnie] = [await named("Dexter"), await named("Minnie")];
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    const theirs = await holding(dexter, randomInt(10 ** 9, 2 ** 47), null, false, paperlessId);
    await db.insert(documents).values({ paperlessId, claimantId: dexter.claimantId, billId: theirs.billId, checksum });
    const taken = ok(await fileArrives(minnie, 45000, randomInt(10 ** 6, 2 ** 31 - 1), checksum));
    const added = taken.events.find((e) => e.type === "BillAdded") as { billId: string } | undefined;
    expect(added).toBeDefined();
    expect(await itemsOf(minnie, "link_as_payback")).toEqual([expect.objectContaining({ billId: added!.billId, heldBy: "Dexter", next: "mark_payback" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, heldBy: "Minnie", next: "mark_payback" })]);
    expect(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Minnie" });
  });

  it("Linking releases the Bill: once Dexter says yes, only Mickey's Payback holds it and Mickey can claim it", async () => {
    const world = await sameFile();
    ok(await books.execute(world.mickey, offer(world.payback.billId)));
    ok(await books.execute(world.dexter, answer(world.theirs.billId, true)));
    expect(await itemsOf(world.mickey, "link_as_payback")).toEqual([]);
    expect(await itemsOf(world.dexter, "link_as_payback")).toEqual([]);
    expect((await books.execute(world.mickey, { type: "CreateClaim", billIds: [world.payback.billId] })).ok).toBe(true);
  });

  it("once linked, the payer's second upload of the file is his own same file: refused, and Mickey's Payback line stays on his draft", async () => {
    const world = await sameFile();
    ok(await books.execute(world.mickey, offer(world.payback.billId)));
    ok(await books.execute(world.dexter, answer(world.theirs.billId, true)));
    const draft = ok(await books.execute(world.mickey, { type: "CreateClaim", billIds: [world.payback.billId] })).events[0] as { claimId: string };
    expect(await fileArrives(world.dexter, world.paise, randomInt(10 ** 6, 2 ** 31 - 1), world.checksum)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [world.theirs.billId] });
    expect((await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, world.payback.billId)))[0]?.claimId).toBe(draft.claimId);
  });

  /** These Bills on a Claim of the Claimant's: a draft, or named and submitted ("Sent it?" yes). Returns the Claim. */
  const onClaim = async (actor: Actor, billIds: string[], submit = false) => {
    const created = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    if (submit) {
      await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
      ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    }
    return created.claimId;
  };
  const claimOf = async (billId: string) => (await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, billId)))[0]?.claimId ?? null;
  /** The Claimant's Draft Claims still standing: one left with no line is removed in the same command (D3). */
  const draftsOf = async (actor: Actor) => (await db.select({ id: claimsTable.id }).from(claimsTable).where(and(eq(claimsTable.claimantId, actor.claimantId), eq(claimsTable.status, "draft")))).map((c) => c.id);

  /**
   * Mickey's ₹4,700 Bill holding a file (on a draft, or reimbursed), and Dexter's ₹4,700 No bill line on his Draft Claim;
   * then the same file arrives for Dexter's entry ("Add a bill"), its number not read. Returns the upload's result.
   */
  const entryGetsMickeysFile = async (mickeys: "draft" | "reimbursed", by: "file" | "number" = "file") => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    const billNo = `ST-${randomInt(10 ** 9)}`;
    const mine = await holding(mickey, 470000, billNo, false, paperlessId);
    await db.insert(documents).values({ paperlessId, claimantId: mickey.claimantId, billId: mine.billId, checksum });
    const claimId = await onClaim(mickey, [mine.billId], mickeys === "reimbursed");
    if (mickeys === "reimbursed") ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-11-28" }));
    const [e, b] = ok(await books.execute(dexter, { type: "LogNoBillEntry", kind: "shop", amount: rupees(470000), paidOn: "2026-11-19", whatFor: "Stepper motors", payee: "Sample Tools" })).events;
    if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an entry");
    await onClaim(dexter, [b.billId]);
    const upload = await books.execute(
      { ...dexter, via: "intake" },
      {
        type: "LogDocument",
        paperlessId: randomInt(10 ** 6, 2 ** 31 - 1),
        // By number: another scan of the bill (another file), its number read.
        ...(by === "file" ? { checksum } : { checksum: randomUUID().replaceAll("-", "").repeat(2), billNo }),
        read: { type: "bill", total: rupees(470000), billDate: "2026-11-21", vendor: "Sample Tools", platform: null, orderRef: null, expenseId: e.expenseId },
        billKind: "invoice",
      },
    );
    return { mickey, dexter, mine, entry: b.billId, upload };
  };

  it("\"Add a bill\" onto a Draft Claim's entry with a file Mickey holds is taken in (owner Q10): Dexter's line comes off his draft, said in his result, and both are asked \"Link as payback?\"", async () => {
    const { mickey, dexter, mine, entry, upload } = await entryGetsMickeysFile("draft");
    const taken = ok(upload);
    expect(taken.events).toContainEqual(expect.objectContaining({ type: "BillRemovedFromClaim", billId: entry, sameFile: true }));
    // Mickey's first copy comes off his draft too, never shown in Dexter's result (PB4).
    expect(taken.events.some((e) => "billId" in e && e.billId === mine.billId)).toBe(false);
    expect([await claimOf(entry), await claimOf(mine.billId)]).toEqual([null, null]);
    // Each draft held only that line: both are removed in the same command, never left empty (D3).
    expect([await draftsOf(dexter), await draftsOf(mickey)]).toEqual([[], []]);
    expect((await db.select().from(bills).where(eq(bills.id, entry)))[0]).toMatchObject({ kind: "invoice", paperlessId: expect.any(Number) });
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: entry, heldBy: "Mickey", next: "mark_payback", takenOffDraft: true })]);
    // The note is read from the audit log (D2), never stored: each removal is an audited event of its owner's, under their lock.
    const removed = await db.select({ ownerId: auditLog.ownerId, payload: auditLog.payload }).from(auditLog).where(and(eq(auditLog.event, "BillRemovedFromClaim"), inArray(auditLog.entityId, [entry, mine.billId])));
    expect(removed).toEqual(expect.arrayContaining([{ ownerId: dexter.claimantId, payload: expect.objectContaining({ billId: entry, sameFile: true }) }, { ownerId: mickey.claimantId, payload: expect.objectContaining({ billId: mine.billId, sameFile: true }) }]));
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: mine.billId, heldBy: "Dexter", next: "mark_payback", takenOffDraft: true })]);
  });

  it("\"taken off your draft\" is news once: a no clears it on both sides, and a link then its Undo never brings it back", async () => {
    const { mickey, dexter, mine, entry } = await entryGetsMickeysFile("draft");
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: mine.expenseId }));
    ok(await books.execute(mickey, offer(mine.billId)));
    ok(await books.execute(dexter, answer(entry, false)));
    const said = async () => [...(await itemsOf(mickey, "link_as_payback")), ...(await itemsOf(dexter, "link_as_payback"))];
    expect(await said()).toEqual([expect.not.objectContaining({ takenOffDraft: true }), expect.not.objectContaining({ takenOffDraft: true })]);

    const again = await entryGetsMickeysFile("draft");
    ok(await books.execute(again.mickey, { type: "MarkAsPayback", expenseId: again.mine.expenseId }));
    ok(await books.execute(again.mickey, offer(again.mine.billId)));
    ok(await books.execute(again.dexter, answer(again.entry, true)));
    ok(await books.execute(again.dexter, undo(again.entry)));
    const back = [...(await itemsOf(again.mickey, "link_as_payback")), ...(await itemsOf(again.dexter, "link_as_payback"))];
    expect(back).toHaveLength(2);
    for (const item of back) expect(item).not.toHaveProperty("takenOffDraft");
   }, 20_000);

  /** The block Home's Ready to file shows on this Bill of the Claimant's. */
  const blockOnHome = async (actor: Actor, billId: string) => {
    const home = await books.home(actor);
    if (!home.ok) throw new Error("expected Home");
    return home.readyToFile.flatMap((f) => f.bills).find((b) => b.billId === billId)?.block;
  };

  it("\"Add a bill\" matched by its number alone behaves as a file match: both lines come off their drafts, and both drafts left empty go", async () => {
    const { mickey, dexter, mine, entry, upload } = await entryGetsMickeysFile("draft", "number");
    const taken = ok(upload);
    expect(taken.events).toContainEqual(expect.objectContaining({ type: "BillRemovedFromClaim", billId: entry, sameFile: true }));
    expect(taken.events.some((e) => "billId" in e && e.billId === mine.billId)).toBe(false); // Mickey's, not Dexter's to see (PB4)
    expect([await claimOf(entry), await claimOf(mine.billId)]).toEqual([null, null]);
    expect([await draftsOf(dexter), await draftsOf(mickey)]).toEqual([[], []]);
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: mine.billId, heldBy: "Dexter", takenOffDraft: true })]);
  });

  it("\"Add a bill\" onto a Draft Claim's entry with a file Mickey was reimbursed for is taken in, but off any draft and never claimable", async () => {
    const { mickey, dexter, mine, entry, upload } = await entryGetsMickeysFile("reimbursed");
    // No link can settle a copy already claimed: neither is asked "Link as payback?"; Dexter's is blocked as claimed by Mickey,
    // in the same words on Ready to file as the refusal.
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([]);
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([]);
    expect(await blockOnHome(dexter, entry)).toEqual({ reason: "blocked_duplicate", blocker: "shared", claimedBy: "Mickey" });
    expect(ok(upload).events).toContainEqual(expect.objectContaining({ type: "BillRemovedFromClaim", billId: entry, sameFile: true }));
    expect(await claimOf(entry)).toBeNull();
    expect(await draftsOf(dexter)).toEqual([]);
    expect(await claimOf(mine.billId)).not.toBeNull();
    expect((await db.select().from(bills).where(eq(bills.id, entry)))[0]).toMatchObject({ kind: "invoice", paperlessId: expect.any(Number) });
    expect(await books.execute(dexter, { type: "CreateClaim", billIds: [entry] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", claimedBy: "Mickey" });
  });

  it("an offer still stands once Mickey's Payback copy is claimed: Dexter's yes links it, Mickey's line stays, and Mickey is shown nothing to act on", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    const mine = await holding(mickey, paise, `ST-${randomInt(10 ** 9)}`, true, paperlessId);
    await db.insert(documents).values({ paperlessId, claimantId: mickey.claimantId, billId: mine.billId, checksum });
    const sent = await onClaim(mickey, [mine.billId], true);
    const copy = ok(await fileArrives(dexter, paise, randomInt(10 ** 6, 2 ** 31 - 1), checksum)).events.find((e) => e.type === "BillAdded") as { billId: string };
    ok(await books.execute(mickey, offer(mine.billId)));
    expect(await itemsOf(dexter, "paid_you_back")).toEqual([expect.objectContaining({ billId: copy.billId })]);
    expect([await itemsOf(mickey, "link_as_payback"), await itemsOf(mickey, "paid_you_back")]).toEqual([[], []]);
    ok(await books.execute(dexter, answer(copy.billId, true)));
    expect(await claimOf(mine.billId)).toBe(sent);
    expect([await itemsOf(dexter, "paid_you_back"), await itemsOf(dexter, "link_as_payback"), await itemsOf(mickey, "link_as_payback")]).toEqual([[], [], []]);
  });

  it("SubmitClaim is the last safety net: a Draft Claim holding a copy another Claimant holds by file is refused, naming the Bill", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const [mineId, theirsId] = [randomInt(10 ** 6, 2 ** 31 - 1), randomInt(10 ** 6, 2 ** 31 - 1)];
    const theirs = await holding(dexter, paise, null, false, theirsId);
    const claimId = await onClaim(dexter, [theirs.billId]);
    // The pair forms behind the guard's back (a file taken before this rule, a backfilled checksum): only the submit sees it.
    const mine = await holding(mickey, paise, `ST-${randomInt(10 ** 9)}`, false, mineId);
    await db.insert(documents).values([
      { paperlessId: theirsId, claimantId: dexter.claimantId, billId: theirs.billId, checksum },
      { paperlessId: mineId, claimantId: mickey.claimantId, billId: mine.billId, checksum },
    ]);
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, claimId));
    expect(await books.execute(dexter, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" })).toEqual({
      ok: false,
      reason: "blocked_duplicate",
      blocker: "shared",
      heldBy: "Mickey",
      billIds: [theirs.billId],
    });
    expect((await db.select({ status: claimsTable.status }).from(claimsTable).where(eq(claimsTable.id, claimId)))[0]?.status).toBe("draft");
  });

  it("SubmitClaim refuses a Draft Claim with no lines, however it was left empty", async () => {
    const dexter = await named("Dexter");
    const claimId = randomUUID();
    await db.insert(claimsTable).values({ id: claimId, claimantId: dexter.claimantId, fundId: MAKERSPACE, createdAt: NOW, name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" });
    expect(await books.execute(dexter, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" })).toMatchObject({ ok: false, reason: "invalid_transition" });
    expect((await db.select({ status: claimsTable.status }).from(claimsTable).where(eq(claimsTable.id, claimId)))[0]?.status).toBe("draft");
  });

  it("the first copy on a Draft Claim never wins: the second person's upload takes it off that draft, never off a submitted Claim, and its item says so", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    const mine = await holding(mickey, paise, `ST-${randomInt(10 ** 9)}`, false, paperlessId);
    await db.insert(documents).values({ paperlessId, claimantId: mickey.claimantId, billId: mine.billId, checksum });
    const other = await holding(mickey, randomInt(10 ** 9, 2 ** 47), `ST-${randomInt(10 ** 9)}`, false, randomInt(10 ** 6, 2 ** 31 - 1));
    const draftId = await onClaim(mickey, [mine.billId, other.billId]);

    const taken = ok(await fileArrives(dexter, paise, randomInt(10 ** 6, 2 ** 31 - 1), checksum));
    expect(JSON.stringify(taken)).not.toMatch(new RegExp(`${mine.billId}|${mine.expenseId}|${draftId}`)); // Mickey's, not Dexter's to see (PB4)
    expect(await claimOf(mine.billId)).toBeNull();
    expect(await claimOf(other.billId)).toBe(draftId); // the rest of Mickey's draft stays
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: mine.billId, heldBy: "Dexter", takenOffDraft: true })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.not.objectContaining({ takenOffDraft: true })]);

    // On a submitted Claim the first copy stays: it is claimed already, and the second is blocked as claimed.
    const [minnie, courage] = [await named("Minnie"), await named("Courage")];
    const sum = randomUUID().replaceAll("-", "").repeat(2);
    const sentId = randomInt(10 ** 6, 2 ** 31 - 1);
    const sent = await holding(minnie, paise, `ST-${randomInt(10 ** 9)}`, false, sentId);
    await db.insert(documents).values({ paperlessId: sentId, claimantId: minnie.claimantId, billId: sent.billId, checksum: sum });
    const sentClaim = await onClaim(minnie, [sent.billId], true);
    const copy = ok(await fileArrives(courage, paise, randomInt(10 ** 6, 2 ** 31 - 1), sum)).events.find((e) => e.type === "BillAdded") as { billId: string };
    expect(await claimOf(sent.billId)).toBe(sentClaim);
    expect([await itemsOf(minnie, "link_as_payback"), await itemsOf(courage, "link_as_payback")]).toEqual([[], []]);
    expect(await books.execute(courage, { type: "CreateClaim", billIds: [copy.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", claimedBy: "Minnie" });
  });

  it("three people with one file: all are blocked, never two claimable, and each is told it is held by 3", async () => {
    const world = await sameFile();
    const courage = await named("Courage");
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    const third = await holding(courage, world.paise, null, false, paperlessId);
    await db.insert(documents).values({ paperlessId, claimantId: courage.claimantId, billId: third.billId, checksum: world.checksum });
    for (const [actor, billId] of [[world.mickey, world.payback.billId], [world.dexter, world.theirs.billId], [courage, third.billId]] as const) {
      expect(await books.execute(actor, { type: "CreateClaim", billIds: [billId] })).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
      expect(await itemsOf(actor, "link_as_payback")).toEqual(expect.arrayContaining([expect.objectContaining({ billId, next: "share_or_pick" })]));
    }
    expect(await books.execute(world.mickey, offer(world.payback.billId))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("a pair matched only by file: Dexter's no clears the offer and both stay blocked; a yes, then its Undo, holds both again", async () => {
    const world = await sameFile();
    ok(await books.execute(world.mickey, offer(world.payback.billId)));
    ok(await books.execute(world.dexter, answer(world.theirs.billId, false)));
    expect(await itemsOf(world.mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: world.payback.billId, next: "offer" })]);
    expect(await itemsOf(world.dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: world.theirs.billId, next: "waiting" })]);
    expect(await books.execute(world.dexter, { type: "CreateClaim", billIds: [world.theirs.billId] })).toMatchObject({ ok: false, blocker: "shared", heldBy: "Mickey" });

    ok(await books.execute(world.mickey, offer(world.payback.billId)));
    ok(await books.execute(world.dexter, answer(world.theirs.billId, true)));
    ok(await books.execute(world.dexter, undo(world.theirs.billId)));
    expect(await expenseRead(world.dexter, world.theirs.expenseId)).toMatchObject({ status: "open", paidBackBy: null });
    expect(await itemsOf(world.mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: world.payback.billId, next: "offer" })]);
    expect(await books.execute(world.mickey, { type: "CreateClaim", billIds: [world.payback.billId] })).toMatchObject({ ok: false, blocker: "shared", heldBy: "Dexter" });
    expect(await books.execute(world.dexter, { type: "CreateClaim", billIds: [world.theirs.billId] })).toMatchObject({ ok: false, blocker: "shared", heldBy: "Mickey" });
  });
});

describe("This was a Payback (PB6)", () => {
  it("neither logged a Payback: both are offered \"this was a Payback\"; marking one side makes it the Payback, which may offer", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill({ payback: false });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: payback.billId, next: "mark_payback" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, next: "mark_payback" })]);
    const marked = ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: payback.expenseId }));
    // its Orderer is its payee's Person, joining the names the first time (asPayback)
    expect(marked.events.filter((e) => e.type !== "PersonAdded")).toEqual([{ type: "MarkedAsPayback", expenseId: payback.expenseId, ordererId: expect.any(String), was: null }]);
    expect(await expenseRead(mickey, payback.expenseId)).toMatchObject({ payback: true });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ next: "offer" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ next: "waiting" })]);
  });

  it("UndoMarkAsPayback is the one way back: audited, refused while offered or linked, and only on a marked Payback", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill({ payback: false });
    const undoMark = { type: "UndoMarkAsPayback" as const, expenseId: payback.expenseId, ordererId: null };
    expect(await books.execute(mickey, undoMark)).toEqual({ ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: payback.expenseId }));
    ok(await books.execute(mickey, offer(payback.billId)));
    expect(await books.execute(mickey, undoMark)).toEqual({ ok: false, reason: "invalid_transition", detail: "offered" });
    ok(await books.execute(dexter, answer(theirs.billId, true)));
    expect(await books.execute(mickey, undoMark)).toEqual({ ok: false, reason: "invalid_transition", detail: "linked" });
    ok(await books.execute(dexter, undo(theirs.billId)));
    expect(await books.execute(dexter, { ...undoMark })).toEqual({ ok: false, reason: "not_found" });
    const before = await auditCount();
    expect(ok(await books.execute(mickey, undoMark)).events).toEqual([{ type: "PaybackMarkUndone", expenseId: payback.expenseId, ordererId: null }]);
    expect(await auditCount()).toBe(before + 1);
    expect(await expenseRead(mickey, payback.expenseId)).toMatchObject({ payback: false });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ next: "mark_payback" })]);
  });

  it("r3 5: UndoMarkAsPayback is refused while a bill on the payment is on a sent claim (the claim pack names the person paid back)", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const [paise, billNo] = [randomInt(10 ** 9, 2 ** 46), `ST-${randomInt(10 ** 9)}`];
    // Mickey's order: one bill Dexter holds too, and one only Mickey's, sent on a claim
    const logged = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(paise * 2), paidOn: "2026-11-19", payee: "Sample Tools", whatFor: "Stepper motors" })).events;
    const toCome = logged.find((e) => e.type === "BillAdded") as { billId: string; expenseId: string };
    const split = ok(await books.execute(mickey, { type: "SplitExpectedBill", billId: toCome.billId, amount: rupees(paise), fulfilledOn: "2026-11-19" })).events;
    const shared = (split.find((e) => e.type === "BillAdded") as { billId: string }).billId;
    await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, shared));
    await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomInt(10 ** 9)}`, paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), fulfilledOn: "2026-11-19" }).where(eq(bills.id, toCome.billId));
    await holding(dexter, paise, billNo, false);
    const created = ok(await books.execute(mickey, { type: "CreateClaim", billIds: [toCome.billId] })).events[0] as { claimId: string };
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    ok(await books.execute(mickey, { type: "MarkAsPayback", expenseId: toCome.expenseId }));
    expect(await books.execute(mickey, { type: "UndoMarkAsPayback", expenseId: toCome.expenseId, ordererId: null })).toEqual({ ok: false, reason: "locked", detail: "claimed", billIds: [toCome.billId] });
    expect(await expenseRead(mickey, toCome.expenseId)).toMatchObject({ payback: true });
  });

  it("both mark at once: the two locks serialise them, so only one side becomes the Payback", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill({ payback: false });
    const results = await Promise.all([books.execute(mickey, { type: "MarkAsPayback", expenseId: payback.expenseId }), books.execute(dexter, { type: "MarkAsPayback", expenseId: theirs.expenseId })]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "invalid_transition" }]);
  });

  it("refused once the other side is a Payback, for a Bill no one else holds, and for another Claimant's Expense", async () => {
    const { dexter, mickey, payback, theirs } = await sharedBill();
    const alone = await holding(mickey, randomInt(10 ** 9, 2 ** 47), `ST-${randomInt(10 ** 9)}`, false);
    const before = await auditCount();
    expect(await books.execute(dexter, { type: "MarkAsPayback", expenseId: theirs.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await books.execute(dexter, { type: "MarkAsPayback", expenseId: payback.expenseId })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(mickey, { type: "MarkAsPayback", expenseId: alone.expenseId })).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await auditCount()).toBe(before);
  });
});

describe("Offer to link the colleague's Expense (PB1, PB4)", () => {
  it("the offer changes only Mickey's books; Mickey still sees only \"held by Dexter\"; Dexter is asked yes or no", async () => {
    const { mickey, dexter, paise, payback, theirs } = await sharedBill();
    const offered = ok(await books.execute(mickey, offer(payback.billId)));
    expect(offered.events).toEqual([{ type: "PaybackOffered", billId: payback.billId, expenseId: payback.expenseId }]);
    expect(JSON.stringify(offered)).not.toMatch(new RegExp(`${theirs.billId}|${theirs.expenseId}`));
    // Nowhere in Mickey's items, a Possible duplicate's otherId included (a block is no warning): only "held by" (PB4).
    expect(JSON.stringify(await books.items(mickey, NOW))).not.toMatch(new RegExp(`${theirs.billId}|${theirs.expenseId}`));
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", paidBackBy: null, bills: [expect.objectContaining({ id: theirs.billId })] });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([
      { rule: "link_as_payback", title: "Link as payback?", billId: payback.billId, expenseId: payback.expenseId, claimantId: mickey.claimantId, reference: expect.stringMatching(/^B-\d+$/), heldBy: "Dexter", next: "waiting", offered: true },
    ]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([]);
    expect(await itemsOf(dexter, "paid_you_back")).toEqual([
      { rule: "paid_you_back", title: "Paid you back?", billId: theirs.billId, claimantId: dexter.claimantId, reference: expect.stringMatching(/^B-\d+$/), paidBackBy: "Mickey", amount: rupees(paise), vendor: "Sample Tools" },
    ]);
    expect(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId] })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
  });

  it("Never silent: the preview lists the offer and writes nothing", async () => {
    const { mickey, payback } = await sharedBill();
    const before = await auditCount();
    const preview = await books.preview(mickey, offer(payback.billId));
    expect(preview.ok && preview.events).toEqual([{ type: "PaybackOffered", billId: payback.billId, expenseId: payback.expenseId }]);
    expect(await auditCount()).toBe(before);
  });

  it("Link confirmed: Dexter's yes closes his Expense as \"paid back by\" Mickey and merges his copy into Mickey's one Bill (PB2)", async () => {
    const world = await sharedBill();
    const { mickey, dexter, payback, theirs } = world;
    const confirmed = await linked(world);
    expect(confirmed.events).toEqual([
      { type: "PaybackOfferCleared", billId: payback.billId, expenseId: payback.expenseId, reason: "linked" },
      { type: "BillMerged", billId: theirs.billId, expenseId: theirs.expenseId, intoBillId: payback.billId },
      { type: "PaybackLinked", expenseId: theirs.expenseId, paybackExpenseId: payback.expenseId, claimantId: dexter.claimantId },
      expect.objectContaining({ type: "PersonLinked", claimantId: dexter.claimantId }), // the payee, unlinked till now, is Dexter
    ]);
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "closed", closedReason: "paid_back", paidBackBy: "Mickey" });
    const mine = await expenseRead(mickey, payback.expenseId);
    expect(mine.bills.map((b) => b.id)).toEqual([payback.billId]); // one Bill, so no Mismatch
    expect(mine.reason).not.toBe("mismatch");
    expect(await itemsOf(dexter, "paid_you_back")).toEqual([]);
  });

  it("document kept: Mickey's own amount and number count as confirmed, so a later Reading of the document leaves them", async () => {
    const world = await sharedBill({ mickeyDocument: null });
    const { mickey, dexter, paise, billNo, payback, theirs } = world;
    ok(await books.execute(dexter, { type: "ConfirmFields", billId: theirs.billId, fields: ["total", "billNo"] }));
    await linked(world);
    const intake: Actor = { ...mickey, via: "intake" };
    ok(await books.execute(intake, { type: "ReviseExtraction", billId: payback.billId, total: rupees(700), billNo: "ST-misread", vendor: "Sample Tools" }));
    expect((await expenseRead(mickey, payback.expenseId)).bills).toEqual([expect.objectContaining({ id: payback.billId, amount: rupees(paise), billNo, vendor: "Sample Tools" })]);
  });

  it("document kept: Mickey's copy without a document takes Dexter's, and gives it back on undo", async () => {
    const world = await sharedBill({ mickeyDocument: null });
    const { mickey, dexter, payback, theirs } = world;
    const confirmed = await linked(world);
    expect(confirmed.events).toContainEqual({ type: "DocumentKept", billId: payback.billId, expenseId: payback.expenseId, fromBillId: theirs.billId, paperlessId: 7 });
    expect((await expenseRead(mickey, payback.expenseId)).bills).toEqual([expect.objectContaining({ id: payback.billId, status: "ready" })]);
    const preview = await books.preview(mickey, undo(payback.billId)); // Mickey's to see, not Dexter's (PB4)
    expect(preview.ok && preview.events).toContainEqual({ type: "DocumentReturned", billId: payback.billId, expenseId: payback.expenseId, fromBillId: theirs.billId, paperlessId: 7 });
    ok(await books.execute(dexter, undo(theirs.billId)));
    expect((await expenseRead(mickey, payback.expenseId)).bills).toEqual([expect.objectContaining({ id: payback.billId, status: "expected" })]);
  });

  it("Linking releases the Bill: Mickey can claim it, and neither is asked again", async () => {
    const world = await sharedBill();
    await linked(world);
    ok(await books.execute(world.mickey, { type: "CreateClaim", billIds: [world.payback.billId] }));
    expect((await books.execute(world.dexter, { type: "CreateClaim", billIds: [world.theirs.billId] })).ok).toBe(false); // merged: Mickey's now
    expect(await itemsOf(world.mickey, "link_as_payback")).toEqual([]);
    expect(await itemsOf(world.dexter, "link_as_payback")).toEqual([]);
  });

  it("Linked pair: no duplicate block or warning is raised between the Payback and the colleague's linked Expense", async () => {
    const world = await sharedBill();
    await linked(world);
    expect(await itemsOf(world.mickey, "possible_duplicate")).toEqual([]);
    expect(await itemsOf(world.dexter, "possible_duplicate")).toEqual([]);
  });

  it("a paid-back copy's file is still Dexter's own: his same file is refused before and after it is paid back", async () => {
    const world = await sharedBill();
    const checksum = randomUUID().replaceAll("-", "").repeat(2);
    const paperlessId = randomInt(10 ** 6, 2 ** 31 - 1);
    await db.update(bills).set({ paperlessId }).where(eq(bills.id, world.theirs.billId));
    await db.insert(documents).values({ paperlessId, claimantId: world.dexter.claimantId, billId: world.theirs.billId, checksum });
    expect(await fileArrives(world.dexter, 45000, randomInt(10 ** 6, 2 ** 31 - 1), checksum)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [world.theirs.billId] });
    await linked(world);
    expect(await fileArrives(world.dexter, 45000, randomInt(10 ** 6, 2 ** 31 - 1), checksum)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [world.theirs.billId] });
  });

  it("the paid-back Expense leaves Dexter's Advance once linked (PB5)", async () => {
    const world = await sharedBill();
    const { dexter, paise } = world;
    ok(await books.execute(dexter, { type: "SetAdvance", fundId: MAKERSPACE, total: rupees(2 ** 48) }));
    const left = async () => {
      const read = await books.advances(dexter);
      if (!read.ok) throw new Error("expected advances");
      return read.advances.find((a) => a.fundId === MAKERSPACE)!.left!.paise;
    };
    expect(await left()).toBe(2 ** 48 - paise);
    await linked(world);
    expect(await left()).toBe(2 ** 48);
  });

  it("\"no\" clears the offer: nothing of Dexter's changes and Mickey may offer again", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, offer(payback.billId)));
    const declined = ok(await books.execute(dexter, answer(theirs.billId, false)));
    expect(JSON.stringify(declined)).not.toMatch(new RegExp(`${payback.billId}|${payback.expenseId}`)); // Mickey's, not Dexter's to see
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", paidBackBy: null });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ next: "offer" })]);
    expect(await itemsOf(dexter, "paid_you_back")).toEqual([]);
    ok(await books.execute(mickey, offer(payback.billId))); // a repeat offer after a "no" is allowed
    expect(await itemsOf(dexter, "paid_you_back")).toEqual([expect.objectContaining({ billId: theirs.billId })]);
  });

  it("Mickey may withdraw an unanswered offer: Dexter is no longer asked and his answer finds nothing", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    expect(await books.execute(mickey, withdraw(payback.billId))).toEqual({ ok: false, reason: "invalid_transition" }); // nothing offered
    ok(await books.execute(mickey, offer(payback.billId)));
    expect(ok(await books.execute(mickey, withdraw(payback.billId))).events).toEqual([{ type: "PaybackOfferCleared", billId: payback.billId, expenseId: payback.expenseId, reason: "withdrawn" }]);
    expect(await itemsOf(dexter, "paid_you_back")).toEqual([]);
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ next: "offer" })]);
    expect(await books.execute(dexter, answer(theirs.billId, true))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(dexter, withdraw(theirs.billId))).toEqual({ ok: false, reason: "invalid_transition" }); // only the payer's
  });

  it("only Mickey withdraws: an admin, who reaches his books, is refused", async () => {
    const { mickey, payback } = await sharedBill();
    ok(await books.execute(mickey, offer(payback.billId)));
    const before = await auditCount();
    expect(await books.execute(await named("Minnie", ["claimant", "admin"]), withdraw(payback.billId))).toEqual({ ok: false, reason: "forbidden" });
    expect(await auditCount()).toBe(before);
  });

  it("the yes preview lists the offer cleared and the retag of Dexter's documents, and writes nothing", async () => {
    const { mickey, dexter, payback, theirs } = await sharedBill();
    ok(await books.execute(mickey, offer(payback.billId)));
    const before = await auditCount();
    expect(await books.preview(dexter, answer(theirs.billId, true))).toMatchObject({
      ok: true,
      events: expect.arrayContaining([{ type: "PaybackOfferCleared", billId: payback.billId, expenseId: payback.expenseId, reason: "linked" }]),
      jobs: [{ name: "paperless.setTags", data: { expenseId: theirs.expenseId, removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags: [] } }],
    });
    expect(await auditCount()).toBe(before);
  });

  it("a stale offer on Dexter's own copy is cleared by the yes, so an undo cannot bring it back", async () => {
    const world = await sharedBill();
    await db.update(bills).set({ paybackOffered: true }).where(eq(bills.id, world.theirs.billId));
    const confirmed = await linked(world);
    expect(confirmed.events).toContainEqual({ type: "PaybackOfferCleared", billId: world.theirs.billId, expenseId: world.theirs.expenseId, reason: "linked" });
  });

  it("every change to each Claimant's books is audited as theirs, with Dexter as actor, in one transaction", async () => {
    const world = await sharedBill({ mickeyDocument: null });
    const { mickey, dexter, payback, theirs } = world;
    await linked(world);
    const rows = await db.select().from(auditLog).where(inArray(auditLog.entityId, [theirs.billId, theirs.expenseId, payback.billId])).orderBy(auditLog.id);
    const entries = rows.filter((r) => r.command === "AnswerPaybackLink").map(({ actorId, ownerId, event, entity, entityId, fromState, toState }) => ({ actorId, ownerId, event, entity, entityId, fromState, toState }));
    expect(entries).toEqual([
      { actorId: dexter.claimantId, ownerId: mickey.claimantId, event: "PaybackOfferCleared", entity: "bill", entityId: payback.billId, fromState: "expected", toState: "expected" },
      { actorId: dexter.claimantId, ownerId: dexter.claimantId, event: "BillMerged", entity: "bill", entityId: theirs.billId, fromState: "ready", toState: "ready" },
      { actorId: dexter.claimantId, ownerId: mickey.claimantId, event: "DocumentKept", entity: "bill", entityId: payback.billId, fromState: "expected", toState: "ready" },
      { actorId: dexter.claimantId, ownerId: mickey.claimantId, event: "FieldsConfirmed", entity: "bill", entityId: payback.billId, fromState: "ready", toState: "ready" },
      { actorId: dexter.claimantId, ownerId: dexter.claimantId, event: "PaybackLinked", entity: "expense", entityId: theirs.expenseId, fromState: "open", toState: "closed" },
      { actorId: dexter.claimantId, ownerId: dexter.claimantId, event: "PersonLinked", entity: "expense", entityId: theirs.expenseId, fromState: "closed", toState: "closed" },
    ]);
    expect(new Set(rows.filter((r) => r.command === "AnswerPaybackLink").map((r) => r.at.getTime())).size).toBe(1);
  });

  describe("Refused before any write", () => {
    it("an offer by the colleague, whose Expense is no Payback, or by a third Claimant", async () => {
      const { dexter, payback, theirs } = await sharedBill();
      const before = await auditCount();
      expect(await books.execute(dexter, offer(theirs.billId))).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await books.execute(await named("Courage"), offer(payback.billId))).toEqual({ ok: false, reason: "not_found" });
      expect(await auditCount()).toBe(before);
    });

    it("an answer with no offer, or by anyone but the colleague", async () => {
      const { mickey, payback, theirs, dexter } = await sharedBill();
      expect(await books.execute(dexter, answer(theirs.billId, true))).toEqual({ ok: false, reason: "not_found" });
      ok(await books.execute(mickey, offer(payback.billId)));
      const before = await auditCount();
      expect(await books.execute(mickey, answer(payback.billId, true))).toEqual({ ok: false, reason: "not_found" });
      expect(await books.execute(await named("Courage"), answer(theirs.billId, true))).toEqual({ ok: false, reason: "not_found" });
      // Only the colleague answers for their own books: an admin, who reaches every Claimant's, is refused (PB1).
      const admin = await named("Minnie", ["claimant", "admin"]);
      expect(await books.execute(admin, answer(theirs.billId, true))).toEqual({ ok: false, reason: "forbidden" });
      expect(await books.execute(admin, answer(theirs.billId, false))).toEqual({ ok: false, reason: "forbidden" });
      expect(await auditCount()).toBe(before);
    });

    it("an offer when Dexter's side is a Payback too", async () => {
      const { mickey, payback, theirs } = await sharedBill();
      await db.update(expenses).set({ payback: true }).where(eq(expenses.id, theirs.expenseId));
      expect(await books.execute(mickey, offer(payback.billId))).toEqual({ ok: false, reason: "invalid_transition" });
      // Not "offer" when it would be refused: both are told why (other side already a Payback).
      expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ next: "both_paybacks" })]);
    });

    it("an offer while Mickey's Payback is a draft or closed: his item says why instead of offering", async () => {
      for (const own of [{ draft: true }, { closedReason: "written_off" }]) {
        const { mickey, payback } = await sharedBill();
        await db.update(expenses).set(own).where(eq(expenses.id, payback.expenseId));
        expect(await books.execute(mickey, offer(payback.billId))).toEqual({ ok: false, reason: "invalid_transition" });
        expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ next: "payback_not_open" })]);
      }
    });

    it("a yes once Mickey's Payback became a draft or closed after his offer: Dexter is not asked, he waits", async () => {
      for (const own of [{ draft: true }, { closedReason: "written_off" }]) {
        const { mickey, dexter, payback, theirs } = await sharedBill();
        ok(await books.execute(mickey, offer(payback.billId)));
        await db.update(expenses).set(own).where(eq(expenses.id, payback.expenseId));
        expect(await itemsOf(dexter, "paid_you_back")).toEqual([]);
        expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, next: "waiting" })]);
      }
    });

    it("three Claimants: an offer once Courage holds a copy too, even after Dexter's copy was merged", async () => {
      const world = await sharedBill();
      await linked(world);
      const courage = await named("Courage");
      await holding(courage, world.paise, world.billNo, false);
      expect(await books.execute(world.mickey, offer(world.payback.billId))).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("three Claimants: a yes once a third copy arrived after the offer", async () => {
      const { mickey, dexter, payback, paise, billNo } = await sharedBill();
      ok(await books.execute(mickey, offer(payback.billId)));
      const courage = await named("Courage");
      const third = await holding(courage, paise, billNo, false);
      expect(await itemsOf(courage, "paid_you_back")).toEqual([]);
      // "Can't link: held by 3", for every holder, the payer's offer standing or not.
      for (const holder of [mickey, dexter, courage]) for (const item of await itemsOf(holder, "link_as_payback")) expect(item).toMatchObject({ next: "share_or_pick" });
      expect(await itemsOf(dexter, "paid_you_back")).toEqual([]);
      expect(await books.execute(courage, answer(third.billId, true))).toEqual({ ok: false, reason: "invalid_transition" });
    });

    it("a yes while the colleague's Expense has other Bills (PB3)", async () => {
      const { mickey, dexter, payback, theirs } = await sharedBill();
      // A second purchase on the same payment (the shared Bill's amount is the Payment's, so this one makes a Mismatch).
      await db.insert(bills).values({ expenseId: theirs.expenseId, kind: "invoice", amountPaise: 100, billNo: `ST-${randomInt(10 ** 9)}`, fulfilledOn: "2026-11-19", paperlessId: 9 });
      expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ next: "fix_expense" })]); // not "waiting"
      ok(await books.execute(mickey, offer(payback.billId)));
      const before = await auditCount();
      expect(await books.execute(dexter, answer(theirs.billId, true))).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await auditCount()).toBe(before);
      expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", paidBackBy: null });
      expect(await itemsOf(dexter, "paid_you_back")).toEqual([]); // not asked a yes that would be refused
      expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ next: "fix_expense" })]);
    });

    it("a yes while the colleague's Bill is on one of their Claims", async () => {
      const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
      const paise = randomInt(10 ** 9, 2 ** 47);
      const billNo = `ST-${randomInt(10 ** 9)}`;
      // Dexter put it on his draft before Mickey's copy arrived, as the guard allows then.
      const theirs = await holding(dexter, paise, billNo, false);
      ok(await books.execute(dexter, { type: "CreateClaim", billIds: [theirs.billId] }));
      const payback = await holding(mickey, paise, billNo, true);
      ok(await books.execute(mickey, offer(payback.billId)));
      const before = await auditCount();
      expect(await books.execute(dexter, answer(theirs.billId, true))).toEqual({ ok: false, reason: "invalid_transition" });
      expect(await auditCount()).toBe(before);
    });
  });
});

describe("Undo of the link", () => {
  /** Linked, then Mickey's Bill put on his Claim and that Claim submitted. */
  const submittedAfterLink = async () => {
    const world = await sharedBill();
    await linked(world);
    const created = ok(await books.execute(world.mickey, { type: "CreateClaim", billIds: [world.payback.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    await db.update(claimsTable).set({ name: `2026/November-${randomInt(10 ** 6)}`, nameMonth: "2026-11" }).where(eq(claimsTable.id, created.claimId));
    ok(await books.execute(world.mickey, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-25" }));
    return { ...world, claimId: created.claimId };
  };

  it("Undo before submission, by the colleague: his Expense reopens with his copy, and both are asked again", async () => {
    const world = await sharedBill();
    const { mickey, dexter, payback, theirs } = world;
    await linked(world);
    const undone = ok(await books.execute(dexter, undo(theirs.billId)));
    expect(undone.events).toEqual([
      { type: "BillMergeUndone", billId: theirs.billId, expenseId: theirs.expenseId, intoBillId: payback.billId },
      { type: "PaybackLinkUndone", expenseId: theirs.expenseId, paybackExpenseId: payback.expenseId, claimantId: dexter.claimantId },
    ]);
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", closedReason: null, paidBackBy: null, bills: [expect.objectContaining({ id: theirs.billId })] });
    expect(await itemsOf(mickey, "link_as_payback")).toEqual([expect.objectContaining({ billId: payback.billId, next: "offer" })]);
    expect(await itemsOf(dexter, "link_as_payback")).toEqual([expect.objectContaining({ billId: theirs.billId, next: "waiting" })]);
  });

  it("the colleague can always undo: Mickey returning his Bill afterwards (cancelled, a Refund expected) does not trap Dexter's Expense", async () => {
    const world = await sharedBill();
    await linked(world);
    ok(await books.execute(world.mickey, { type: "ReturnBill", billId: world.payback.billId }));
    // Mickey's copy is cancelled, so Dexter's shares it with no one: his to claim again, said before and after (no Check).
    const back = { type: "BillMergeUndone", billId: world.theirs.billId, expenseId: world.theirs.expenseId, intoBillId: world.payback.billId, claimable: true };
    for (const [actor, billId] of [[world.dexter, world.theirs.billId], [world.mickey, world.payback.billId]] as const) {
      const preview = await books.preview(actor, undo(billId));
      expect(preview.ok && preview.events).toContainEqual(back);
    }
    expect(ok(await books.execute(world.dexter, undo(world.theirs.billId))).events).toContainEqual(back);
    expect(await expenseRead(world.dexter, world.theirs.expenseId)).toMatchObject({ status: "open", paidBackBy: null });
    ok(await books.execute(world.dexter, { type: "CreateClaim", billIds: [world.theirs.billId] }));
  });

  it("the colleague can always undo: Mickey closing his Payback afterwards does not trap Dexter's Expense", async () => {
    const world = await sharedBill();
    await linked(world);
    ok(await books.execute(world.mickey, { type: "CloseExpense", expenseId: world.payback.expenseId, reason: "written_off", refunds: {}, bills: { [world.payback.billId]: { choice: "drop" } } }));
    // "drop" cancels Mickey's copy, so Dexter's shares it with no one: claimable, as after a return.
    expect(ok(await books.execute(world.dexter, undo(world.theirs.billId))).events).toContainEqual(expect.objectContaining({ type: "BillMergeUndone", claimable: true }));
    expect(await expenseRead(world.dexter, world.theirs.expenseId)).toMatchObject({ status: "open", paidBackBy: null });
    ok(await books.execute(world.dexter, { type: "CreateClaim", billIds: [world.theirs.billId] }));
  });

  it("the undo preview lists that Dexter's Expense counts in his Advance again", async () => {
    const world = await sharedBill();
    await linked(world);
    const preview = await books.preview(world.mickey, undo(world.payback.billId));
    expect(preview.ok && preview.events).toContainEqual({ type: "PaybackLinkUndone", expenseId: world.theirs.expenseId, paybackExpenseId: world.payback.expenseId, claimantId: world.dexter.claimantId });
  });

  it("the undo puts reimb:ready back on Dexter's documents, as the yes took the reimb:* tags off them", async () => {
    const world = await sharedBill();
    await linked(world);
    const retag = [{ name: "paperless.setTags", data: { expenseId: world.theirs.expenseId, addTags: ["reimb:ready"], removeTags: ["reimb:claimed", "reimb:reimbursed"] } }];
    expect(await books.preview(world.dexter, undo(world.theirs.billId))).toMatchObject({ ok: true, jobs: retag });
    expect(await books.preview(world.mickey, undo(world.payback.billId))).toMatchObject({ ok: true, jobs: retag });
  });

  it("the paying Claimant may undo too, naming his own Bill", async () => {
    const world = await sharedBill();
    await linked(world);
    ok(await books.execute(world.mickey, undo(world.payback.billId)));
    expect(await expenseRead(world.dexter, world.theirs.expenseId)).toMatchObject({ status: "open" });
  });

  it("Undo blocked: Mickey's Bill is on a submitted Claim, so the undo is refused", async () => {
    const { dexter, theirs } = await submittedAfterLink();
    const before = await auditCount();
    expect(await books.execute(dexter, undo(theirs.billId))).toEqual({ ok: false, reason: "locked" });
    expect(await auditCount()).toBe(before);
  });

  it("Unlocked by recall: once that Claim is recalled to draft, the undo is allowed again and the Bill comes off the draft", async () => {
    const world = await submittedAfterLink();
    const { mickey, dexter, theirs, claimId } = world;
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    const preview = await books.preview(mickey, undo(world.payback.billId));
    expect(preview.ok && preview.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillMergeUndone", "PaybackLinkUndone", "DraftClaimRemoved"]);
    ok(await books.execute(dexter, undo(theirs.billId)));
    expect(await expenseRead(dexter, theirs.expenseId)).toMatchObject({ status: "open", bills: [expect.objectContaining({ id: theirs.billId, status: "ready" })] });
  });

  it("the colleague's undo takes Mickey's Bill off his draft and leaves the draft with his other Bills", async () => {
    const world = await sharedBill();
    const { mickey, dexter, payback, theirs } = world;
    await linked(world);
    const other = await holding(mickey, randomInt(10 ** 9, 2 ** 47), `ST-${randomInt(10 ** 9)}`, false);
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId, other.billId] }));
    const preview = await books.preview(mickey, undo(payback.billId));
    expect(preview.ok && preview.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillMergeUndone", "PaybackLinkUndone"]);
    ok(await books.execute(dexter, undo(theirs.billId)));
    expect((await expenseRead(mickey, other.expenseId)).bills).toEqual([expect.objectContaining({ id: other.billId, status: "claimed" })]);
  });

  it("only the two Claimants undo: an admin, who reaches both, is refused", async () => {
    const world = await sharedBill();
    await linked(world);
    const admin = await named("Minnie", ["claimant", "admin"]);
    const before = await auditCount();
    expect(await books.execute(admin, undo(world.theirs.billId))).toEqual({ ok: false, reason: "forbidden" });
    expect(await books.execute(admin, undo(world.payback.billId))).toEqual({ ok: false, reason: "forbidden" });
    expect(await auditCount()).toBe(before);
  });

  it("PB4: the colleague's undo result carries nothing of Mickey's books now; Mickey's audit still records each change", async () => {
    const world = await sharedBill({ mickeyDocument: null });
    const { mickey, dexter, payback, theirs } = world;
    await linked(world);
    const other = await holding(mickey, randomInt(10 ** 9, 2 ** 47), `ST-${randomInt(10 ** 9)}`, false);
    const moved = ok(await books.execute(mickey, { type: "MoveBill", billId: payback.billId, toExpenseId: other.expenseId }));
    expect(moved.events.length).toBeGreaterThan(0);
    const created = ok(await books.execute(mickey, { type: "CreateClaim", billIds: [payback.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    const preview = await books.preview(dexter, undo(theirs.billId));
    const undone = ok(await books.execute(dexter, undo(theirs.billId)));
    for (const shown of [preview, undone]) {
      expect(shown.ok && shown.events.map((e) => e.type)).toEqual(["BillMergeUndone", "PaybackLinkUndone"]);
      expect(JSON.stringify(shown)).not.toMatch(new RegExp(`${other.expenseId}|${created.claimId}`));
    }
    const rows = await db.select().from(auditLog).where(inArray(auditLog.entityId, [payback.billId, created.claimId])).orderBy(auditLog.id);
    expect(rows.filter((r) => r.command === "UndoPaybackLink").map(({ actorId, ownerId, event }) => ({ actorId, ownerId, event }))).toEqual([
      { actorId: dexter.claimantId, ownerId: mickey.claimantId, event: "BillRemovedFromClaim" },
      { actorId: dexter.claimantId, ownerId: mickey.claimantId, event: "DocumentReturned" },
      { actorId: dexter.claimantId, ownerId: mickey.claimantId, event: "DraftClaimRemoved" },
    ]);
  });

  it("a third Claimant is not_found, and a Bill no link joined is invalid_transition", async () => {
    const world = await sharedBill();
    await linked(world);
    expect(await books.execute(await named("Courage"), undo(world.theirs.billId))).toEqual({ ok: false, reason: "not_found" });
    const alone = await holding(world.mickey, randomInt(10 ** 9, 2 ** 47), `ST-${randomInt(10 ** 9)}`, true);
    expect(await books.execute(world.mickey, undo(alone.billId))).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("the undo is audited for each Claimant whose books it changes", async () => {
    const world = await sharedBill();
    const { mickey, dexter, theirs } = world;
    await linked(world);
    ok(await books.execute(mickey, undo(world.payback.billId)));
    const rows = await db.select().from(auditLog).where(inArray(auditLog.entityId, [theirs.billId, theirs.expenseId])).orderBy(auditLog.id);
    const entries = rows.filter((r) => r.command === "UndoPaybackLink").map(({ actorId, ownerId, event, fromState, toState }) => ({ actorId, ownerId, event, fromState, toState }));
    expect(entries).toEqual([
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, event: "BillMergeUndone", fromState: "ready", toState: "ready" },
      { actorId: mickey.claimantId, ownerId: dexter.claimantId, event: "PaybackLinkUndone", fromState: "closed", toState: "open" },
    ]);
  });
});
