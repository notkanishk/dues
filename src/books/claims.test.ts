import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { retagJob } from "@/test/retag";
import { auditLog, bills, claims, expenses, idempotencyKeys, ledgerLines, writeOffs } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import { type Actor, type Command, type Job, MAKERSPACE as MAKERSPACE_ID } from "./core";
import { named } from "@/test/people";

// Claim drafts through Books' Interface against a real Postgres (claims "Claim eligibility of Bills", "Building a draft
// Claim", "Draft edits only"; tasks 4.1, 4.2). Fresh Claimants in every test; invented shops, numbers and amounts.

const NOW = new Date("2026-11-20T10:00:00.000Z");
const enqueued: Job[] = [];
const books = createBooks({ db, now: () => NOW, enqueue: async (_, job) => void enqueued.push(job) });
const fund = async (actor: Actor, name = "Travel grant") => {
  const event = ok(await books.execute(actor, { type: "CreateFund", name })).events[0];
  if (event?.type !== "FundCreated") throw new Error("expected FundCreated");
  return event.fundId;
};
/** Intake acting as the document owner's Claimant: the only Actor that raises a Check (owner C2). */
const intake = (actor: Actor): Actor => ({ ...actor, via: "intake" });
const rupees = (paise: number) => ({ paise, currency: "INR" as const });

/** A form made with no Fund templates (the built-in form, no mail): the copy AttachClaimForm keeps when nothing else is under test. */
const noTemplates = { mail: null, fileNamePattern: null, claimNamePattern: null, form: { key: "built-in", sha256: "0".repeat(64) } };
const ok = (result: Result): Extract<Result, { ok: true }> => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};
/** An entry without a bill (W1): an open Expense and its No bill, ready at once. Returns the Expense and Bill ids. */
const entry = async (actor: Actor, paise: number, whatFor: string | null = "Auto to hardware market") => {
  const [logged, added] = ok(
    await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(paise), paidOn: "2026-11-19", ...(whatFor && { whatFor }) }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an entry");
  return { expenseId: logged.expenseId, billId: added.billId };
};
/** A shop Expense whose Bill is an Invoice with its document and number: ready. No command attaches a document yet (Phase 2). */
const invoice = async (actor: Actor, paise: number, billNo: string) => {
  const [logged, added] = ok(
    await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder" }),
  ).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an Expense");
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId: 7 }).where(eq(bills.id, added.billId));
  return { expenseId: logged.expenseId, billId: added.billId };
};
const claimIdOf = (result: Result) => {
  const created = ok(result).events[0];
  if (created?.type !== "ClaimCreated") throw new Error(`expected ClaimCreated, got ${JSON.stringify(created)}`);
  return created.claimId;
};
const create = (...billIds: string[]): Command => ({ type: "CreateClaim", billIds });
let packages = 0;
/** Names a draft as its package build will (task 4.8; claims "Claim naming"): no command builds one yet. */
const nameDraft = async (claimId: string, name = `2026/November${++packages}`) => {
  await db.update(claims).set({ name, nameMonth: "2026-11" }).where(eq(claims.id, claimId));
  return name;
};
/** These Bills on a Claim, named and submitted ("Sent it?" yes) on 25 Nov. */
const sentClaim = async (actor: Actor, ...billIds: string[]) => {
  const claimId = claimIdOf(await books.execute(actor, create(...billIds)));
  await nameDraft(claimId);
  ok(await books.execute(actor, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
  return claimId;
};
const reasonOf = async (actor: Actor, expenseId: string) => {
  const read = await books.expense(actor, expenseId);
  if (!read.ok) throw new Error("expected the Expense");
  return read.expense.reason;
};
const statusOf = async (actor: Actor, expenseId: string) => {
  const read = await books.expense(actor, expenseId);
  if (!read.ok) throw new Error("expected the Expense");
  return read.expense.bills.map((b) => b.status);
};
const expenseOf = async (actor: Actor, expenseId: string) => {
  const read = await books.expense(actor, expenseId);
  if (!read.ok) throw new Error("expected the Expense");
  return read.expense;
};
const commandRows = (actor: Actor, command: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.actorId, actor.claimantId), eq(auditLog.command, command))).orderBy(auditLog.id);
/** A refused command writes nothing: no audit row, no idempotency row, no job. */
const refusedLeavesNoTrace = async (actor: Actor, command: Command, refusal: Result) => {
  const [key, jobs, rows] = [randomUUID(), enqueued.length, await commandRows(actor, command.type)];
  expect(await books.execute(actor, command, { idempotencyKey: key })).toEqual(refusal);
  expect(await commandRows(actor, command.type)).toEqual(rows);
  expect(await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key))).toEqual([]);
  expect(enqueued).toHaveLength(jobs);
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Building a draft Claim", () => {
  it("Default selection: three ready Bills make one draft Claim, shown as Draft, lines at exact paise, total rounded up", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 25000);
    const c = await entry(mickey, 118025);
    expect(await reasonOf(mickey, a.expenseId)).toEqual({ code: "ready_to_file" });

    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId, c.billId)));
    const read = await books.claim(mickey, claimId);
    expect(read).toMatchObject({
      ok: true,
      claim: {
        id: claimId,
        fundId: expect.any(String),
        status: "draft",
        name: null,
        label: "Draft", // a Claim without a built package shows only "Draft" (Claim naming)
        lines: [
          { billId: a.billId, expenseId: a.expenseId, whatFor: "Auto to hardware market", amount: rupees(6000), remark: "No bill (cash)" },
          { billId: b.billId, amount: rupees(25000) },
          { billId: c.billId, amount: rupees(118025) },
        ],
        sum: rupees(149025),
        total: rupees(149100),
      },
    });
    if (read.ok) for (const line of read.claim.lines) expect(line.reference).toMatch(/^B-[1-9]\d*$/);
    // In claim from the moment a Bill is added to a draft (S1); the Bill is claimed.
    expect(await reasonOf(mickey, a.expenseId)).toEqual({ code: "in_claim" });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["claimed"]);
  });

  it("writes one audit entry per event: the Claim created, each Bill from ready to claimed", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    expect(await commandRows(mickey, "CreateClaim")).toMatchObject([
      { event: "ClaimCreated", entity: "claim", entityId: claimId, ownerId: mickey.claimantId, fromState: null, toState: "draft" },
      { event: "BillAddedToClaim", entity: "bill", entityId: a.billId, ownerId: mickey.claimantId, fromState: "ready", toState: "claimed" },
    ]);
  });

  it("One draft per Fund (C3): a second Makerspace Claim puts its Bill on the existing draft; a Travel grant one is made; a Claimant lists only their own", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    const travel = await fund(mickey);
    const first = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    const more = await entry(mickey, 4000);
    expect(await books.execute(mickey, create(more.billId))).toEqual({
      ok: true,
      events: [{ type: "BillAddedToClaim", billId: more.billId, expenseId: more.expenseId, claimId: first }],
      jobs: [],
    });
    expect(await commandRows(mickey, "CreateClaim")).toHaveLength(3); // the first Claim, its Bill, and the second Bill on it
    const [logged, added] = ok(
      await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus to the robotics meet", fundId: travel }),
    ).events;
    if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an entry");
    const second = claimIdOf(await books.execute(mickey, create(added.billId)));
    await books.execute(dexter, create((await entry(dexter, 5000)).billId));
    expect(await books.claims(mickey)).toMatchObject({
      ok: true,
      claims: [
        { id: first, status: "draft", label: "Draft" },
        { id: second, fundId: travel, status: "draft", label: "Draft" },
      ],
    });
  });

  it("One draft per Fund holds in the database too: a second draft row for the same Claimant and Fund is refused", async () => {
    const mickey = await named("Mickey");
    const claimId = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    const [row] = await db.select().from(claims).where(eq(claims.id, claimId));
    await expect(db.insert(claims).values({ claimantId: row!.claimantId, fundId: row!.fundId })).rejects.toThrow();
    // A submitted Claim of that Fund is no draft: one may stand beside the draft.
    await db.insert(claims).values({ claimantId: row!.claimantId, fundId: row!.fundId, status: "submitted", name: "2026/November9", nameMonth: "2026-11", submittedOn: "2026-11-25", totalPaise: 100 });
  });

  it("Owner only: another Claimant's Claim is not_found, to read and to add to", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    const claimId = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    expect(await books.claim(dexter, claimId)).toEqual({ ok: false, reason: "not_found" });
    const theirs = await entry(dexter, 4000);
    expect(await books.execute(dexter, { type: "AddBill", claimId, billId: theirs.billId })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(dexter, { type: "DiscardClaim", claimId })).toEqual({ ok: false, reason: "not_found" });
  });

  it("an admin builds a Claim from a Claimant's Bills: it is that Claimant's, audited with the admin as actor; the admin's read is audited", async () => {
    const mickey = await named("Mickey");
    const minnie = await named("Minnie", ["claimant", "admin"]);
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(minnie, create(a.billId)));
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ id: claimId }] });
    expect(await commandRows(minnie, "CreateClaim")).toMatchObject([{ ownerId: mickey.claimantId }, { ownerId: mickey.claimantId }]);
    expect(await books.claim(minnie, claimId)).toMatchObject({ ok: true, claim: { id: claimId } });
    expect(await commandRows(minnie, "claim")).toMatchObject([{ event: "Read", entity: "claim", entityId: claimId, ownerId: mickey.claimantId }]);
  });

  it("Own reads not logged (X2): a Claimant opening their own Claim, an admin opening their own, and a read that finds nothing write no read entry", async () => {
    const [mickey, minnie, dexter] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"]), await named("Dexter")];
    const his = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    const hers = claimIdOf(await books.execute(minnie, create((await entry(minnie, 4000)).billId)));
    expect((await books.claim(mickey, his)).ok).toBe(true);
    expect((await books.claim(minnie, hers)).ok).toBe(true);
    expect(await books.claim(dexter, his)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.claim(minnie, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    for (const who of [mickey, minnie, dexter]) expect(await commandRows(who, "claim")).toEqual([]);
  });

  it("replays a keyed CreateClaim with the original result and makes one Claim", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const key = `claim-${randomUUID()}`;
    const first = await books.execute(mickey, create(a.billId), { idempotencyKey: key });
    expect(await books.execute(mickey, create(a.billId), { idempotencyKey: key })).toEqual(first);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ id: claimIdOf(first) }] });
  });
});

// Task 4.8a through Books on Postgres (claims "Building a draft Claim", "Total rounded up", "Reimbursement completes a
// Claim"): each Fund files as its own Claim from its own File in Ready to file. The form and breakdown grouped by Purpose
// are the pure build's (src/claims/claims.test.ts "Form and breakdown"); the review screen is UI.
describe("Filing by Fund", () => {
  const filed = async (actor: Actor, paise: number, extra: { fundId?: string; purposeId?: string } = {}) => {
    const [logged, added] = ok(
      await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(paise), paidOn: "2026-11-19", whatFor: "Bus to the robotics meet", ...extra }),
    ).events;
    if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected an entry");
    return added.billId;
  };
  const filesOf = async (actor: Actor) => {
    const home = await books.home(actor);
    if (!home.ok) throw new Error("expected Home");
    return home.readyToFile;
  };

  it("One Claim per Fund: Ready to file has one File per Fund with its own total, rounded up; each File makes its own Claim of that Fund at that total; the two never share one", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const a = await filed(mickey, 236000);
    const b = await filed(mickey, 25);
    const c = await filed(mickey, 41040, { fundId: travel });
    const files = await filesOf(mickey);
    expect(files).toMatchObject([
      { fundId: MAKERSPACE_ID, billIds: [a, b], total: rupees(236100) }, // ₹2,360.25 → ₹2,361.00
      { fundId: travel, billIds: [c], total: rupees(41100) }, // ₹410.40 → ₹411.00, every Fund
    ]);
    await refusedLeavesNoTrace(mickey, create(a, c), { ok: false, reason: "invalid_transition" });
    const claimIds = [];
    for (const file of files) {
      const claimId = claimIdOf(await books.execute(mickey, create(...file.billIds)));
      expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { fundId: file.fundId, status: "draft", total: file.total, lines: file.billIds.map((billId) => ({ billId })) } });
      claimIds.push(claimId);
    }
    // Each draft Claim stays on Home, in its Fund's File, with its own total (owner FL4).
    expect(await filesOf(mickey)).toMatchObject([
      { fundId: MAKERSPACE_ID, billIds: [], total: rupees(0), draft: { claimId: claimIds[0], billIds: [a, b], total: rupees(236100) } },
      { fundId: travel, billIds: [], total: rupees(0), draft: { claimId: claimIds[1], billIds: [c], total: rupees(41100) } },
    ]);
  });

  it("Ready to file keeps a Bill whose number and amount are on the Ledger, with its block, out of the File's Bills and total, so the File files", async () => {
    const mickey = await named("Mickey");
    const clean = await filed(mickey, 25000);
    const tail = randomUUID().slice(0, 8);
    const blocked = await invoice(mickey, 61000, `SI-${tail}`);
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: `SI-${tail}`, amountPaise: 61000, source: "import" });
    const [file, ...others] = await filesOf(mickey);
    expect(others).toEqual([]);
    expect(file).toEqual({
      fundId: MAKERSPACE_ID,
      claimantId: mickey.claimantId,
      bills: [
        { billId: clean, block: null, amount: rupees(25000), estimated: false, toCheck: false, expenseId: expect.any(String), reference: expect.stringMatching(/^B-\d+$/) },
        { billId: blocked.billId, block: { reason: "blocked_duplicate", blocker: "ledger" }, amount: rupees(61000), estimated: true, toCheck: true, expenseId: expect.any(String), reference: expect.stringMatching(/^B-\d+$/) },
      ],
      billIds: [clean],
      total: rupees(25000),
      notEstimated: rupees(25000), // the blocked Bill, estimated, is out of the File and its parts too (owner FL3)
      estimated: rupees(0),
      canFile: true,
      draft: null,
    });
    expect(ok(await books.execute(mickey, create(...file!.billIds))).events[0]).toMatchObject({ type: "ClaimCreated" });
    expect(await books.execute(mickey, create(blocked.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
  });

  it("Home asks the duplicate guard what filing asks: X and Y share a number and amount and X has an open Check, so Y's File files Y alone and Home does not block it (X shows held by its Check, Home round 4)", async () => {
    const mickey = await named("Mickey");
    const no = `GPB-${randomUUID().slice(0, 8)}`;
    const [x, y, other] = [await invoice(mickey, 118000, no), await invoice(mickey, 118000, no), await invoice(mickey, 118000, `GPB-${randomUUID().slice(0, 8)}`)];
    ok(await books.execute(intake(mickey), { type: "RaiseCheck", billId: x.billId, couldAlsoBe: [other.expenseId] }));
    const [file] = await filesOf(mickey);
    expect(file).toMatchObject({ bills: [{ billId: x.billId, block: { reason: "check" } }, { billId: y.billId, block: null }, { billId: other.billId, block: null }], billIds: [y.billId, other.billId] });
    expect(ok(await books.execute(mickey, create(y.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Pending owner question FL3: a File's total leaves out its Fund's existing draft, and filing it adds onto that draft (₹100.40 draft + ₹411.00 File → a ₹511.00 Claim)", async () => {
    const mickey = await named("Mickey");
    const draftId = claimIdOf(await books.execute(mickey, create(await filed(mickey, 10040))));
    const later = await filed(mickey, 41060);
    const [file] = await filesOf(mickey);
    expect(file).toMatchObject({ billIds: [later], total: rupees(41100) });
    expect(ok(await books.execute(mickey, create(...file!.billIds))).events).toMatchObject([{ type: "BillAddedToClaim", billId: later, claimId: draftId }]);
    expect(await books.claim(mickey, draftId)).toMatchObject({ ok: true, claim: { total: rupees(51100) } });
  });

  it("Purposes group inside a Fund's Claim: Bills under two Purposes and under none file as one Claim, each line keeping its Purpose", async () => {
    const mickey = await named("Mickey");
    const purposeOf = async (name: string) => {
      const event = ok(await books.execute(mickey, { type: "CreatePurpose", name, fundId: MAKERSPACE_ID })).events[0];
      if (event?.type !== "PurposeCreated") throw new Error("expected PurposeCreated");
      return event.purposeId;
    };
    const robotics = await purposeOf("Robotics club");
    const oweek = await purposeOf("O-week");
    const billIds = [await filed(mickey, 10000, { purposeId: robotics }), await filed(mickey, 20000), await filed(mickey, 30000, { purposeId: oweek })];
    const [file, ...others] = await filesOf(mickey);
    expect(others).toEqual([]);
    expect(file).toMatchObject({ fundId: MAKERSPACE_ID, billIds, total: rupees(60000) });
    const claimId = claimIdOf(await books.execute(mickey, create(...file!.billIds)));
    expect(await books.claim(mickey, claimId)).toMatchObject({
      ok: true,
      claim: { lines: [{ billId: billIds[0], purposeId: robotics }, { billId: billIds[1], purposeId: null }, { billId: billIds[2], purposeId: oweek }] },
    });
  });

  it("A Claim records the amount actually received: ₹2,300.00 received on a ₹2,361.00 Claim is stored as received, the total stays ₹2,361.00 and each Ledger line its exact paise", async () => {
    const mickey = await named("Mickey");
    const billId = await filed(mickey, 236025);
    const claimId = await sentClaim(mickey, billId);
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20", amount: rupees(230000) }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "reimbursed", total: rupees(236100), received: rupees(230000) } });
    expect(await db.select({ amountPaise: ledgerLines.amountPaise }).from(ledgerLines).where(eq(ledgerLines.billId, billId))).toEqual([{ amountPaise: 236025 }]);
  });
});

describe("Claim eligibility", () => {
  it("Not ready: an expected Bill is refused and nothing is written", async () => {
    const mickey = await named("Mickey");
    const [, added] = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(80000), paidOn: "2026-11-19", whatFor: "Servo" })).events;
    if (added?.type !== "BillAdded") throw new Error("expected a Bill");
    expect(await books.execute(mickey, create(added.billId))).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await commandRows(mickey, "CreateClaim")).toEqual([]);
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
  });

  it("Missing what for: needs_description on whatFor; filled in, the Bill is added", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000, null);
    expect(await books.execute(mickey, create(a.billId))).toEqual({ ok: false, reason: "needs_description", field: "whatFor" });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, whatFor: "Auto to hardware market" }));
    expect(ok(await books.execute(mickey, create(a.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Ledger match: a Bill with the number and amount of a Ledger line is refused, naming the Ledger", async () => {
    const mickey = await named("Mickey");
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 118000, billNo);
    // Same number, different amount: the block rule does not fire.
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 118001, source: "import" });
    expect(ok(await books.execute(mickey, create(a.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
    ok(await books.execute(mickey, { type: "RemoveBill", billId: a.billId }));
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 118000, source: "import" });
    expect(await books.execute(mickey, create(a.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
  });

  it("Block rules (D4): separators and case are ignored; a number of 3 characters or fewer never blocks, it is only warned about", async () => {
    const mickey = await named("Mickey");
    const tail = randomUUID().slice(0, 6);
    const a = await invoice(mickey, 118000, `INV/24-25/${tail}`);
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: `inv 24-25-${tail.toUpperCase()}`, amountPaise: 118000, source: "import" });
    expect(await books.execute(mickey, create(a.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    const paise = 123400; // a short number never blocks, whatever else holds it
    const b = await invoice(mickey, paise, "12");
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: "12", amountPaise: paise, source: "import" });
    expect(ok(await books.execute(mickey, create(b.billId))).events.at(-1)).toMatchObject({ type: "BillAddedToClaim", billId: b.billId });
  });

  it("Unlinked shared Bill: when two Claimants hold the same ₹900.00 Bill, neither can add it to a Claim", async () => {
    const mickey = await named("Mickey");
    const dexter = await named("Dexter");
    const billNo = `INV-${randomUUID().slice(0, 8)}`;
    const theirs = await invoice(dexter, 90000, billNo);
    const mine = await invoice(mickey, 90000, billNo);
    expect(await books.execute(mickey, create(mine.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    expect(await books.execute(dexter, create(theirs.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
    // A returned (cancelled) Bill no longer holds it.
    ok(await books.execute(dexter, { type: "ReturnBill", billId: theirs.billId }));
    expect(ok(await books.execute(mickey, create(mine.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Same Bill twice for one Claimant: the copy is refused while the other is on a Claim, or going on with it", async () => {
    const mickey = await named("Mickey");
    const billNo = `INV-${randomUUID().slice(0, 8)}`;
    const first = await invoice(mickey, 90000, billNo);
    const second = await invoice(mickey, 90000, billNo);
    expect(await books.execute(mickey, create(first.billId, second.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    claimIdOf(await books.execute(mickey, create(first.billId)));
    expect(await books.execute(mickey, create(second.billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    // Off the Claim, it no longer holds the copy back.
    ok(await books.execute(mickey, { type: "RemoveBill", billId: first.billId }));
    expect(ok(await books.execute(mickey, create(second.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("CorrectBill to the number of another Bill on a Claim is refused, naming it; both stay as they were", async () => {
    const mickey = await named("Mickey");
    const one = `INV-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 90000, one);
    const b = await invoice(mickey, 90000, `INV-${randomUUID().slice(0, 8)}`);
    ok(await books.execute(mickey, create(a.billId, b.billId)));
    expect(await books.execute(mickey, { type: "CorrectBill", billId: b.billId, billNo: one })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "on_claim" });
    const [row] = await db.select({ billNo: bills.billNo }).from(bills).where(eq(bills.id, b.billId));
    expect(row?.billNo).not.toBe(one);
  });

  it("CorrectBill to an amount that matches a Ledger line is refused for a Bill on a Draft Claim, naming the Ledger", async () => {
    const mickey = await named("Mickey");
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 90000, billNo);
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 85000, source: "import" });
    claimIdOf(await books.execute(mickey, create(a.billId)));
    expect(await books.execute(mickey, { type: "CorrectBill", billId: a.billId, amount: rupees(85000) })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    // An amount that matches nothing is taken.
    expect(ok(await books.execute(mickey, { type: "CorrectBill", billId: a.billId, amount: rupees(86000) })).events[0]).toMatchObject({ type: "BillCorrected" });
  });

  it("a Claim's Bills are found through an index on bills.claim_id (claim, DiscardClaim)", async () => {
    const { rows } = await pool.query("select 1 from pg_indexes where tablename = 'bills' and indexname = 'bills_claim_id_idx'");
    expect(rows).toHaveLength(1);
  });

  it("the Ledger is read-only history: a line is never edited or deleted", async () => {
    const [line] = await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: "SI-0042", amountPaise: 118000, source: "import" }).returning();
    await expect(db.update(ledgerLines).set({ amountPaise: 1 }).where(eq(ledgerLines.id, line!.id))).rejects.toThrow();
    await expect(db.delete(ledgerLines).where(eq(ledgerLines.id, line!.id))).rejects.toThrow();
  });

  it("the Ledger refuses TRUNCATE, so it can't be emptied wholesale either", async () => {
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo: "SI-0043", amountPaise: 6000, source: "import" });
    await expect(pool.query("truncate ledger_lines")).rejects.toMatchObject({ code: "23001" }); // restrict_violation
    expect((await pool.query("select count(*)::int as n from ledger_lines")).rows[0].n).toBeGreaterThan(0);
  });
});

describe("Draft edits", () => {
  it("AddBill puts a ready Bill on a draft; RemoveBill takes it off, ready again and recording no Claim", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4050);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: b.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }, { billId: b.billId }], sum: rupees(10050), total: rupees(10100) } });

    ok(await books.execute(mickey, { type: "RemoveBill", billId: a.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }], total: rupees(4100) } });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready"]);
    expect(await reasonOf(mickey, a.expenseId)).toEqual({ code: "ready_to_file" });
    expect((await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, a.billId)))[0]).toEqual({ claimId: null });
  });

  it("A Bill sits on one live Claim: adding it again is refused", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    expect(await books.execute(mickey, { type: "AddBill", claimId, billId: a.billId })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("Last Bill out (D3): the draft is removed in the same command, the result names it, and the audit log keeps it", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    const removed = ok(await books.execute(mickey, { type: "RemoveBill", billId: a.billId }));
    expect(removed.events).toEqual([
      { type: "BillRemovedFromClaim", billId: a.billId, expenseId: a.expenseId },
      { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) },
    ]);
    expect(await books.claim(mickey, claimId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready"]);
    expect((await commandRows(mickey, "RemoveBill")).at(-1)).toMatchObject({ event: "DraftClaimRemoved", entity: "claim", entityId: claimId, fromState: "draft", toState: null });
    // The Fund has no draft now: the next Bill added starts one.
    expect(ok(await books.execute(mickey, create(a.billId))).events[0]).toMatchObject({ type: "ClaimCreated" });
  });

  it("Listed before confirming (D1): preview names the draft's removal for its last Bill, and changes and audits nothing", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    const audited = (await db.select().from(auditLog).where(eq(auditLog.actorId, mickey.claimantId))).length;
    expect(await books.preview(mickey, { type: "RemoveBill", billId: a.billId })).toEqual({
      ok: true,
      events: [
        { type: "BillRemovedFromClaim", billId: a.billId, expenseId: a.expenseId },
        { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) },
      ],
      jobs: [],
    });
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "draft", lines: [{ billId: a.billId }] } });
    expect(await db.select().from(auditLog).where(eq(auditLog.actorId, mickey.claimantId))).toHaveLength(audited);
    // The same gates as execute: a refusal is the refusal execute would give, and no role, no entry.
    expect(await books.preview(mickey, { type: "RemoveBill", billId: randomUUID() })).toEqual({ ok: false, reason: "not_found" });
    expect(await books.preview({ ...mickey, roles: [] }, { type: "RemoveBill", billId: a.billId })).toEqual({ ok: false, reason: "forbidden" });
  });

  it("Listed before confirming a close (D1): preview names the follow-up jobs too, as the close's retag in paperless-ngx", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 25000);
    claimIdOf(await books.execute(mickey, create(a.billId))); // its No bill on the draft: no choice to make (D2)
    const close: Command = { type: "CloseExpense", expenseId: a.expenseId, reason: "written_off", refunds: {} };
    expect(ok(await books.preview(mickey, close)).events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "BillCancelled", "ExpenseClosed", "DraftClaimRemoved"]);
    expect(await books.preview(mickey, close)).toMatchObject({
      ok: true,
      jobs: [retagJob({ expenseId: a.expenseId }, [])],
    });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["claimed"]); // previewed, not closed
  });

  it("a draft with a Bill of another Expense left keeps going: Books loads every Bill on the draft before it decides", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 25000);
    const b = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    // Closing e-a loads only e-a's Bills from the command; e-b's must still count, or the draft would go with b on it.
    const closed = ok(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "written_off", refunds: {} }));
    expect(closed.events.map((e) => e.type)).not.toContain("DraftClaimRemoved");
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }] } });
    const returned = ok(await books.execute(mickey, { type: "CloseExpense", expenseId: b.expenseId, reason: "duplicate", refunds: {} }));
    expect(returned.events.at(-1)).toMatchObject({ type: "DraftClaimRemoved", claimId });
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
  });

  it("two Claims started at once from one Bill: exactly one holds it (design D5)", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const results = await Promise.all([books.execute(mickey, create(a.billId)), books.execute(mickey, create(a.billId))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "invalid_transition" }]);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ status: "draft" }] });
  });

  it("discarding a draft returns its Bills to ready and the Claim is gone", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    expect(ok(await books.execute(mickey, { type: "DiscardClaim", claimId })).events.map((e) => e.type)).toEqual([
      "BillRemovedFromClaim",
      "BillRemovedFromClaim",
      "ClaimDiscarded",
    ]);
    expect(await books.claim(mickey, claimId)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
    expect([...(await statusOf(mickey, a.expenseId)), ...(await statusOf(mickey, b.expenseId))]).toEqual(["ready", "ready"]);
    expect((await commandRows(mickey, "DiscardClaim")).at(-1)).toMatchObject({ entity: "claim", entityId: claimId, fromState: "draft", toState: null });
  });
});

// Decision O3 (tasks 4.2a, 4.2b): closing an Expense takes its Bills off a draft Claim and cancels them, as a return does.
describe("Expense moved while its Bill is on a draft", () => {
  it("to a Purpose in another Fund: the Bill comes off the first Fund's draft, which goes, onto a new draft of the new Fund", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const a = await entry(mickey, 6000);
    const first = claimIdOf(await books.execute(mickey, create(a.billId)));
    // Made after the entry, which the prompt would otherwise put under it.
    const purpose = ok(await books.execute(mickey, { type: "CreatePurpose", name: "Robotics trip", fundId: travel })).events[0];
    if (purpose?.type !== "PurposeCreated") throw new Error("expected PurposeCreated");
    const events = ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, purposeId: purpose.purposeId })).events;
    expect(events.map((e) => e.type)).toEqual(["ExpenseCorrected", "BillRemovedFromClaim", "ClaimCreated", "BillAddedToClaim", "DraftClaimRemoved"]);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ fundId: travel, status: "draft" }] });
    const [moved] = (await books.claims(mickey) as { claims: { id: string }[] }).claims;
    expect(moved!.id).not.toBe(first);
    expect(await books.claim(mickey, moved!.id)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }] } });
  });

  it("to another Fund that has a draft: the Bill goes on that draft; the first keeps its other Bill", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const t = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus", fundId: travel })).events[1];
    if (t?.type !== "BillAdded") throw new Error("expected BillAdded");
    const travelDraft = claimIdOf(await books.execute(mickey, create(t.billId)));
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4000);
    const first = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, fundId: travel }));
    expect(await books.claim(mickey, travelDraft)).toMatchObject({ ok: true, claim: { lines: expect.arrayContaining([expect.objectContaining({ billId: a.billId })]) } });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }] } });
  });
  it("MoveBill into another Fund that has a draft: the Bill goes on that draft beside another Expense's; the first keeps its other Bill", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const [logged, t] = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus", fundId: travel })).events;
    if (logged?.type !== "ExpenseLogged" || t?.type !== "BillAdded") throw new Error("expected an entry");
    const travelDraft = claimIdOf(await books.execute(mickey, create(t.billId)));
    const target = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rupees(9000), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Train", fundId: travel })).events[0];
    if (target?.type !== "ExpenseLogged") throw new Error("expected ExpenseLogged");
    const a = await entry(mickey, 6000);
    const b = await entry(mickey, 4000);
    const first = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    const events = ok(await books.execute(mickey, { type: "MoveBill", billId: a.billId, toExpenseId: target.expenseId })).events;
    expect(events.map((e) => e.type)).not.toContain("ClaimCreated");
    expect(await books.claim(mickey, travelDraft)).toMatchObject({
      ok: true,
      claim: { lines: expect.arrayContaining([expect.objectContaining({ billId: t.billId, expenseId: logged.expenseId }), expect.objectContaining({ billId: a.billId, expenseId: target.expenseId })]) },
    });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId }] } });
  });

  // Into an entry without a bill, the moved Bill's document goes onto the entry's No bill (owner money rule: never claimed
  // beside it), and the draft follows on that Bill.
  it("MoveBill into an entry of another Fund: the entry's Bill takes the document and goes on that Fund's draft; a duplicate block refuses the move", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const [t, tBill] = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "service", amount: rupees(5000), paidOn: "2026-11-19", whatFor: "Bus", fundId: travel })).events;
    if (t?.type !== "ExpenseLogged" || tBill?.type !== "BillAdded") throw new Error("expected an entry");
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 3000, billNo);
    const b = await invoice(mickey, 2000, `SI-${randomUUID().slice(0, 8)}`);
    const first = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    // A Ledger line imported since: a's move is refused, and a stays where it was.
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 3000, source: "import" });
    await refusedLeavesNoTrace(mickey, { type: "MoveBill", billId: a.billId, toExpenseId: t.expenseId }, { ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }, { billId: b.billId }] } });
    const events = ok(await books.execute(mickey, { type: "MoveBill", billId: b.billId, toExpenseId: t.expenseId })).events;
    // The Payment its Claimant recorded stays, listed with no bill left (owner N8).
    expect(events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", "DocumentUnlinked", "BillWithdrawn", "BillDocumentAttached", "ClaimCreated", "BillAddedToClaim", "PaymentLeftWithoutBill"]);
    const created = events.find((e) => e.type === "ClaimCreated");
    const travelDraft = created?.type === "ClaimCreated" ? created.claimId : "";
    expect(await books.claim(mickey, travelDraft)).toMatchObject({ ok: true, claim: { fundId: travel, lines: [{ billId: tBill.billId, expenseId: t.expenseId }] } });
  });

  it("to another Fund, the duplicate guard runs as the Bill goes on that Fund's draft: a block refuses the correction", async () => {
    const mickey = await named("Mickey");
    const travel = await fund(mickey);
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const a = await invoice(mickey, 118000, billNo);
    const first = claimIdOf(await books.execute(mickey, create(a.billId)));
    // A Ledger line imported since it went on the first draft.
    await db.insert(ledgerLines).values({ claimantId: randomUUID(), claimName: "2026/October1", billNo, amountPaise: 118000, source: "import" });
    await refusedLeavesNoTrace(mickey, { type: "CorrectExpense", expenseId: a.expenseId, fundId: travel }, { ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    expect(await books.claim(mickey, first)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }] } });
  });
});

describe("Closing and returning while on a draft", () => {
  it("Closing takes Bills off a draft Claim: the ₹250.00 Bill leaves the draft and is cancelled; the draft's total falls", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 25000);
    const b = await entry(mickey, 6000);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "written_off", refunds: {} }));
    expect(await statusOf(mickey, a.expenseId)).toEqual(["cancelled"]);
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "draft", lines: [{ billId: b.billId }], total: rupees(6000) } });
    expect((await db.select({ claimId: bills.claimId }).from(bills).where(eq(bills.id, a.billId)))[0]).toEqual({ claimId: null });
    expect(await commandRows(mickey, "CloseExpense")).toMatchObject([
      { event: "BillRemovedFromClaim", entityId: a.billId, fromState: "claimed", toState: "ready" },
      { event: "BillCancelled", entityId: a.billId, fromState: "ready", toState: "cancelled" },
      { event: "ExpenseClosed", entityId: a.expenseId, toState: "closed" },
    ]);
  });

  it("A Bill on a submitted Claim no longer blocks closing: the No bill is asked about, so a close without its choice names it (D2)", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 25000);
    const claimId = await sentClaim(mickey, a.billId);
    expect(await books.execute(mickey, { type: "CloseExpense", expenseId: a.expenseId, reason: "written_off", refunds: {} })).toEqual({ ok: false, reason: "needs_choice", billIds: [a.billId] });
    expect(await books.closeChoices(mickey, a.expenseId, "written_off")).toMatchObject({ ok: true, bills: [{ billId: a.billId, choices: ["keep", "leave"], recallFirst: claimId }] });
  });

  it("returning a Bill on a draft Claim drops it from that Claim's lines and total", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 25000);
    const b = await invoice(mickey, 60000, `SI-${randomUUID().slice(0, 8)}`);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: b.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { total: rupees(85000) } });
    ok(await books.execute(mickey, { type: "ReturnBill", billId: b.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }], total: rupees(25000) } });
    // Cancelled for good: it cannot go back on the Claim.
    expect(await books.execute(mickey, { type: "AddBill", claimId, billId: b.billId })).toEqual({ ok: false, reason: "invalid_transition" });
  });
});

// Closing per Bill with a document (D2; expense-tracking "Closing an Expense"; platform-foundations "Automatic changes are
// shown"; tasks 4.2e, 4.2f). E-213: a ₹2,770.00 shop payment whose B-431 of ₹730.00 is an Invoice with its document.
describe("Closing per Bill with a document", () => {
  const e213 = async (actor: Actor) => {
    const found = await invoice(actor, 277000, `GPB-${randomUUID().slice(0, 8)}`);
    await db.update(bills).set({ amountPaise: 73000 }).where(eq(bills.id, found.billId));
    return found;
  };
  const retag = (expenseId: string, addTags: string[]) => retagJob({ expenseId }, addTags);
  type Close = Extract<Command, { type: "CloseExpense" }>;
  const closeOf = (expenseId: string, bills?: Close["bills"], reason: Close["reason"] = "written_off"): Close => ({ type: "CloseExpense", expenseId, reason, refunds: {}, ...(bills && { bills }) });
  const writeOffsOf = (expenseId: string) =>
    db.select({ refundId: writeOffs.refundId, billId: writeOffs.billId, closeReason: writeOffs.closeReason, amountPaise: writeOffs.amountPaise }).from(writeOffs).where(eq(writeOffs.expenseId, expenseId));

  it("Nothing preselected: the choices read lists B-431 with all three, and a close without a choice is refused naming it, leaving no trace", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    const read = await books.closeChoices(mickey, a.expenseId, "written_off");
    expect(read).toEqual({ ok: true, bills: [{ billId: a.billId, reference: expect.stringMatching(/^B-[1-9]\d*$/), amount: rupees(73000), status: "ready", choices: ["keep", "move", "drop"] }], keepAtMost: rupees(277000), refunds: [] });
    await refusedLeavesNoTrace(mickey, closeOf(a.expenseId), { ok: false, reason: "needs_choice", billIds: [a.billId] });
    expect(await books.closeChoices(await named(), a.expenseId, "written_off")).toEqual({ ok: false, reason: "not_found" });
  });

  it("Keep it: the ₹2,040.00 without a document is written off with that reason in one write_offs row, B-431 stays ready, E-213 stays open", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    const jobs = enqueued.length;
    // Listed before confirming (D1): the write-off, and no retag, before anything changes.
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "keep" } });
    const listed = { ok: true, events: [{ type: "ExpenseRemainderWrittenOff", expenseId: a.expenseId, reason: "written_off", amount: rupees(204000) }] };
    expect(await books.preview(mickey, close)).toEqual({ ...listed, jobs: [] });
    expect(await writeOffsOf(a.expenseId)).toEqual([]);
    expect(await books.execute(mickey, close)).toEqual({ ...listed, jobs: [] });
    expect(await writeOffsOf(a.expenseId)).toEqual([{ refundId: null, billId: null, closeReason: "written_off", amountPaise: 204000 }]);
    expect(enqueued).toHaveLength(jobs); // not closed: its documents keep their tags
    expect(await books.expense(mickey, a.expenseId)).toMatchObject({ ok: true, expense: { status: "open", closedReason: null, openAmount: rupees(0), reason: { code: "ready_to_file" }, bills: [{ status: "ready" }] } });
    expect(await commandRows(mickey, "CloseExpense")).toMatchObject([{ event: "ExpenseRemainderWrittenOff", entity: "expense", entityId: a.expenseId, fromState: "open", toState: "open" }]);
  });

  it("Keep one, Don't claim another: the dropped Bill's document is retagged on its own, listed by preview and enqueued by execute", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    const b = await invoice(mickey, 50000, `GPB-${randomUUID().slice(0, 8)}`);
    ok(await books.execute(mickey, { type: "MoveBill", billId: b.billId, toExpenseId: a.expenseId }));
    await db.update(bills).set({ paperlessId: 8 }).where(eq(bills.id, b.billId));
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "keep" }, [b.billId]: { choice: "drop" } });
    const job = retagJob({ billId: b.billId, paperlessId: 8 }, []);
    expect(await books.preview(mickey, close)).toMatchObject({ ok: true, jobs: [job] });
    const jobs = enqueued.length;
    ok(await books.execute(mickey, close));
    expect(enqueued.slice(jobs)).toEqual([job]);
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready", "cancelled"]);
  });

  it("Move it to another payment: B-431 moves to E-209 under both locks and E-213 is closed; preview lists it first and moves nothing", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    // E-209 is an entry without a bill: the Move puts B-431's document onto its No bill (owner money rule: never claimed
    // beside it), and the document's write-back follows it there.
    const { expenseId: e209, billId: e209Bill } = await entry(mickey, 6000);
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "move", toExpenseId: e209 } }, "duplicate");
    const listed = {
      ok: true,
      events: [
        // ₹730.00 onto a ₹60.00 entry: said ₹670.00 over, and marked as moved off E-213 (money gaps item 5).
        { type: "DocumentUnlinked", billId: a.billId, expenseId: a.expenseId, paperlessId: 7, toExpenseId: e209, over: rupees(67000) },
        { type: "BillWithdrawn", billId: a.billId, expenseId: a.expenseId, amount: rupees(73000) },
        expect.objectContaining({ type: "BillDocumentAttached", billId: e209Bill, expenseId: e209, amount: rupees(73000), paperlessId: 7, movedOff: a.expenseId }),
        { type: "ExpenseClosed", expenseId: a.expenseId, reason: "duplicate" },
      ],
      jobs: [{ name: "paperless.setTags", data: { billId: e209Bill, paperlessId: 7, addTags: ["reimb:ready"], removeTags: ["inbox"] } }, retag(a.expenseId, [])],
    };
    expect(await books.preview(mickey, close)).toEqual(listed);
    expect(await statusOf(mickey, a.expenseId)).toEqual(["ready"]); // previewed, not moved
    expect(await books.expense(mickey, e209)).toMatchObject({ ok: true, expense: { bills: [{ id: e209Bill, amount: rupees(6000) }] } }); // previewed, not moved
    expect(await books.execute(mickey, close)).toEqual(listed);
    expect(await books.expense(mickey, e209)).toMatchObject({ ok: true, expense: { bills: [{ id: e209Bill, status: "ready", amount: rupees(73000) }] } });
    expect(await books.expense(mickey, a.expenseId)).toMatchObject({ ok: true, expense: { status: "closed", bills: [] } });
    // Another Claimant's Expense is not a target: not_found, as MoveBill.
    const other = (await entry(await named(), 6000)).expenseId;
    const b = await e213(mickey);
    expect(await books.execute(mickey, closeOf(b.expenseId, { [b.billId]: { choice: "move", toExpenseId: other } }))).toEqual({ ok: false, reason: "not_found" });
  });

  it("Don't claim it, on a draft Claim: preview lists leaving the draft, cancelling, closing, the draft's removal and the retag; execute does exactly that", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    const close = closeOf(a.expenseId, { [a.billId]: { choice: "drop" } });
    const listed = {
      ok: true,
      events: [
        { type: "BillRemovedFromClaim", billId: a.billId, expenseId: a.expenseId },
        { type: "BillCancelled", billId: a.billId, expenseId: a.expenseId, reason: "cancelled" },
        { type: "ExpenseClosed", expenseId: a.expenseId, reason: "written_off" },
        { type: "DraftClaimRemoved", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) },
      ],
    };
    expect(await books.preview(mickey, close)).toEqual({ ...listed, jobs: [retag(a.expenseId, [])] });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["claimed"]);
    expect(await books.execute(mickey, close)).toEqual({ ...listed, jobs: [retag(a.expenseId, [])] });
    expect(await statusOf(mickey, a.expenseId)).toEqual(["cancelled"]);
    expect(await books.claims(mickey)).toEqual({ ok: true, claims: [] });
  });

  it("On a submitted Claim (task 4.2f): the choices read names the Claim to recall first; Don't claim it is refused until then, leaving no trace; Keep it is taken", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    const claimId = await sentClaim(mickey, a.billId);
    expect(await books.closeChoices(mickey, a.expenseId, "written_off")).toMatchObject({ ok: true, bills: [{ billId: a.billId, choices: ["keep", "leave"], recallFirst: claimId }] });
    await refusedLeavesNoTrace(mickey, closeOf(a.expenseId, { [a.billId]: { choice: "drop" } }), { ok: false, reason: "locked" });
    expect(ok(await books.execute(mickey, closeOf(a.expenseId, { [a.billId]: { choice: "keep" } }))).events.map((e) => e.type)).toContain("ExpenseRemainderWrittenOff");
    expect(await statusOf(mickey, a.expenseId)).toContain("claimed");
  });

  it("the database holds a write-off to one thing: a close reason alone, or with a Refund, is refused", async () => {
    const mickey = await named("Mickey");
    const a = await e213(mickey);
    await expect(db.insert(writeOffs).values({ expenseId: a.expenseId, closeReason: "lost", amountPaise: 100 })).rejects.toThrow();
    await expect(db.insert(writeOffs).values({ expenseId: a.expenseId, closeReason: "written_off", billId: a.billId, amountPaise: 100 })).rejects.toThrow();
  });
});

// Tasks 4.9-4.10 through execute on Postgres: "Sent it?" yes, recall, Reimbursement into the Ledger (claims "Submitting
// a Claim", "Recall", "Reimbursement completes a Claim"; duplicate-guard "Ledger of submitted Claim lines"). Money a
// Claimant may owe back is sorted outside Dues (owner S1, 12 Dec 2026).
describe("Submitting, recall and Reimbursement", () => {
  const claimTags = (claimId: string, add: string, rest: object = {}) => ({
    name: "paperless.setTags",
    data: { claimId, addTags: [add], removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"].filter((t) => t !== add), ...rest },
  });
  const ledgerOf = (claimId: string) =>
    db.select().from(ledgerLines).innerJoin(bills, eq(bills.id, ledgerLines.billId)).where(eq(bills.claimId, claimId)).orderBy(ledgerLines.billId);

  it("Marking submitted, then reimbursed: dates, the total and the amount received stored; Bills reimbursed; each Claim line in the Ledger; audited per event; one retag each", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const billNo = `SI-${randomUUID().slice(0, 8)}`;
    const b = await invoice(mickey, 118025, billNo);
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    const name = await nameDraft(claimId);
    const jobs = enqueued.length;
    expect(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" })).toEqual({
      ok: true,
      events: [{ type: "ClaimSubmitted", claimId, claimantId: mickey.claimantId, fundId: expect.any(String), name, submittedOn: "2026-11-25", total: rupees(124100) }],
      jobs: [claimTags(claimId, "reimb:claimed", { fields: { Claim: name } })],
    });
    expect(enqueued.slice(jobs)).toEqual([claimTags(claimId, "reimb:claimed", { fields: { Claim: name } })]);
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "submitted", name, label: name, submittedOn: "2026-11-25", total: rupees(124100), reimbursedOn: null, received: null } });
    expect(await statusOf(mickey, b.expenseId)).toEqual(["claimed"]);
    // Edit blocked after submission: the Expense is locked.
    expect(await books.execute(mickey, { type: "CorrectExpense", expenseId: b.expenseId, payee: "Courage Hardware" })).toEqual({ ok: false, reason: "locked" });

    expect(ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" })).events.map((e) => e.type)).toEqual([
      "BillReimbursed",
      "BillReimbursed",
      "ClaimReimbursed",
    ]);
    expect(enqueued.at(-1)).toEqual(claimTags(claimId, "reimb:reimbursed"));
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ id: claimId, status: "reimbursed", submittedOn: "2026-11-25", reimbursedOn: "2026-12-20", received: rupees(124100) }] });
    expect([...(await statusOf(mickey, a.expenseId)), ...(await statusOf(mickey, b.expenseId))]).toEqual(["reimbursed", "reimbursed"]);
    expect(await expenseOf(mickey, b.expenseId)).toMatchObject({ status: "settled" });
    expect((await ledgerOf(claimId)).map(({ ledger_lines: l }) => l)).toMatchObject([
      { claimantId: mickey.claimantId, claimName: name, billNo: null, description: "Auto to hardware market", amountPaise: 6000, billId: a.billId, source: "claim" },
      { claimantId: mickey.claimantId, claimName: name, billNo, description: "Solder", amountPaise: 118025, billId: b.billId, source: "claim" },
    ]);
    expect(await commandRows(mickey, "MarkReimbursed")).toMatchObject([
      { event: "BillReimbursed", entity: "bill", entityId: a.billId, fromState: "claimed", toState: "reimbursed" },
      { event: "BillReimbursed", entity: "bill", entityId: b.billId, fromState: "claimed", toState: "reimbursed" },
      { event: "ClaimReimbursed", entity: "claim", entityId: claimId, fromState: "submitted", toState: "reimbursed" },
    ]);
    expect(await commandRows(mickey, "SubmitClaim")).toMatchObject([{ event: "ClaimSubmitted", entity: "claim", entityId: claimId, fromState: "draft", toState: "submitted" }]);
    // A Bill is in the Ledger once (ledger_lines_bill_id_unique), and the Ledger is append-only.
    await expect(db.insert(ledgerLines).values({ claimantId: mickey.claimantId, claimName: name, amountPaise: 6000, billId: a.billId, source: "claim" })).rejects.toThrow();
    await expect(db.update(ledgerLines).set({ amountPaise: 1 }).where(eq(ledgerLines.billId, a.billId))).rejects.toThrow();
  });

  it("Refusals write nothing: an unnamed draft is not submitted, a draft is not reimbursed, a reimbursed Claim is not recalled", async () => {
    const mickey = await named("Mickey");
    const claimId = claimIdOf(await books.execute(mickey, create((await entry(mickey, 6000)).billId)));
    await refusedLeavesNoTrace(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }, { ok: false, reason: "invalid_transition" });
    await nameDraft(claimId);
    // Another Claimant's named draft is not_found, never submitted.
    await refusedLeavesNoTrace(await named(), { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }, { ok: false, reason: "not_found" });
    await refusedLeavesNoTrace(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" }, { ok: false, reason: "invalid_transition" });
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    // Another Claimant's submitted Claim is not_found, never reimbursed.
    await refusedLeavesNoTrace(await named(), { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" }, { ok: false, reason: "not_found" });
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" }));
    await refusedLeavesNoTrace(mickey, { type: "RecallClaim", claimId }, { ok: false, reason: "invalid_transition" });
    await refusedLeavesNoTrace(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-21" }, { ok: false, reason: "invalid_transition" });
    // Another Claimant's Claim is not_found.
    expect(await books.execute(await named(), { type: "RecallClaim", claimId })).toEqual({ ok: false, reason: "not_found" });
  });

  it("stale_form (4.8m): the form attached is kept with the Claim; a line changed since refuses SubmitClaim and writes nothing; a new form sends it", async () => {
    const mickey = await named("Mickey");
    const [a, b] = [await entry(mickey, 50000), await entry(mickey, 30000)];
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    await nameDraft(claimId);
    const digest = async () => {
      const read = await books.claimForPackage(mickey, claimId);
      if (!read.ok) throw new Error("expected the Claim");
      return read.claim.linesDigest;
    };
    const send = { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" } as const;
    ok(await books.execute(mickey, { type: "AttachClaimForm", claimId, linesDigest: await digest(), templates: noTemplates }));
    // Another Claimant never attaches a form to it.
    await refusedLeavesNoTrace(await named(), { type: "AttachClaimForm", claimId, linesDigest: await digest(), templates: noTemplates }, { ok: false, reason: "not_found" });
    ok(await books.execute(mickey, { type: "RemoveBill", billId: b.billId }));
    await refusedLeavesNoTrace(mickey, send, { ok: false, reason: "stale_form" });
    ok(await books.execute(mickey, { type: "AttachClaimForm", claimId, linesDigest: await digest(), templates: noTemplates }));
    expect(ok(await books.execute(mickey, send)).events.map((e) => e.type)).toContain("ClaimSubmitted");
  });

  it("template copy (4.8f, owner Q9): the form attached keeps the templates it was made with; a later edit changes no copy; a draft's new form replaces it; a sent Claim's never changes", async () => {
    const mickey = await named("Mickey");
    const claimId = claimIdOf(await books.execute(mickey, create((await entry(mickey, 42000)).billId)));
    await nameDraft(claimId);
    const mail = (subject: string) => ({ to: ["grants@toontown.example.org"], cc: [], subject, body: "Please find {claim_name}." });
    const myMail = async (subject: string) => ok(await books.execute(mickey, { type: "SetPersonalVersion", fundId: MAKERSPACE_ID, mail: mail(subject) }));
    const attach = async () => {
      const read = await books.claimForPackage(mickey, claimId);
      const used = await books.fundTemplates(mickey, MAKERSPACE_ID);
      if (!read.ok || !used.ok) throw new Error("expected the Claim and its templates");
      const { formTemplate: _, ...rest } = used.templates;
      return books.execute(mickey, { type: "AttachClaimForm", claimId, linesDigest: read.claim.linesDigest, templates: { ...noTemplates, ...rest } });
    };
    const copy = async () => (await db.select({ copy: claims.templateCopy }).from(claims).where(eq(claims.id, claimId)))[0]!.copy;

    await myMail("First {claim_name}");
    ok(await attach());
    expect(await copy()).toMatchObject({ mail: mail("First {claim_name}") });
    await myMail("Second {claim_name}"); // the template edited after the form was made
    expect(await copy()).toMatchObject({ mail: mail("First {claim_name}") });
    ok(await attach()); // still a draft: the new form's templates replace the copy
    expect(await copy()).toMatchObject({ mail: mail("Second {claim_name}") });
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    await myMail("Third {claim_name}");
    expect(await attach()).toEqual({ ok: false, reason: "invalid_transition" });
    expect(await copy()).toMatchObject({ mail: mail("Second {claim_name}") });
  });

  it("stale_form, fix round 1: two tabs' files, and a line moved to another Purpose, refuse the files mailed; the files of the lines now send", async () => {
    const mickey = await named("Mickey");
    const purposeOf = async (name: string) => {
      const event = ok(await books.execute(mickey, { type: "CreatePurpose", name, fundId: MAKERSPACE_ID })).events[0];
      if (event?.type !== "PurposeCreated") throw new Error("expected PurposeCreated");
      return event.purposeId;
    };
    const [robotics, oweek] = [await purposeOf("Robotics club"), await purposeOf("O-week")];
    const [a, b] = [await entry(mickey, 50000), await entry(mickey, 30000)];
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, purposeId: robotics }));
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    await nameDraft(claimId);
    const make = async () => {
      const read = await books.claimForPackage(mickey, claimId);
      if (!read.ok) throw new Error("expected the Claim");
      ok(await books.execute(mickey, { type: "AttachClaimForm", claimId, linesDigest: read.claim.linesDigest, templates: noTemplates }));
      return read.claim.linesDigest;
    };
    const send = (formDigest: string) => ({ type: "SubmitClaim", claimId, submittedOn: "2026-11-25", formDigest }) as const;
    const d1 = await make(); // tab A mails these
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, purposeId: oweek })); // the form's heading changes
    await refusedLeavesNoTrace(mickey, send(d1), { ok: false, reason: "stale_form" });
    const d2 = await make(); // tab B
    await refusedLeavesNoTrace(mickey, send(d1), { ok: false, reason: "stale_form" });
    expect(ok(await books.execute(mickey, send(d2))).events.map((e) => e.type)).toContain("ClaimSubmitted");
  });

  it("Recall: name kept, documents back to reimb:ready, Bills can be added; resubmitted, submitted-on is the latest; listed before confirming (D1)", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const claimId = await sentClaim(mickey, a.billId);
    const { name } = (await db.select().from(claims).where(eq(claims.id, claimId)))[0]!;
    expect(await books.preview(mickey, { type: "RecallClaim", claimId })).toEqual({
      ok: true,
      events: [{ type: "ClaimRecalled", claimId, claimantId: mickey.claimantId, fundId: expect.any(String) }],
      jobs: [claimTags(claimId, "reimb:ready")],
    });
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(enqueued.at(-1)).toEqual(claimTags(claimId, "reimb:ready"));
    ok(await books.execute(mickey, { type: "AddBill", claimId, billId: (await entry(mickey, 4000)).billId }));
    // A draft again, its total is what its lines add up to now, not the one it was sent with.
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "draft", total: rupees(10000) } });
    ok(await books.execute(mickey, { type: "CorrectExpense", expenseId: a.expenseId, amount: rupees(7000) })); // Unlocked by recall
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-12-02" }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { name, submittedOn: "2026-12-02", total: rupees(11000) } });
  });

  it("Amount received recorded: ₹2,361.00 received raises the Makerspace Advance left by it", async () => {
    const mickey = await named("Mickey");
    ok(await books.execute(mickey, { type: "SetAdvance", fundId: MAKERSPACE_ID, total: rupees(1000000) }));
    const a = await entry(mickey, 236025);
    const left = async () => ((await books.advances(mickey)) as { advances: { fundId: string; left: unknown }[] }).advances.find((x) => x.fundId === MAKERSPACE_ID)!.left;
    expect(await left()).toEqual(rupees(1000000 - 236025));
    const claimId = await sentClaim(mickey, a.billId);
    expect(await books.preview(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" })).toMatchObject({
      ok: true,
      events: [{ type: "BillReimbursed" }, { type: "ClaimReimbursed", received: rupees(236100) }],
      jobs: [claimTags(claimId, "reimb:reimbursed")],
    });
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" }));
    expect(await left()).toEqual(rupees(1000000 - 236025 + 236100));
  });

  it("Return after submission: the Bill is cancelled and its Refund expected, nothing more is recorded, and the Claim keeps its ₹600.00 line; recall is never refused for it (owner S1/S2)", async () => {
    const mickey = await named("Mickey");
    const b = await invoice(mickey, 60000, `SI-${randomUUID().slice(0, 8)}`);
    const claimId = await sentClaim(mickey, b.billId);
    const events = ok(await books.execute(mickey, { type: "ReturnBill", billId: b.billId })).events;
    expect(events.map((e) => e.type)).toEqual(["BillCancelled", "RefundExpected"]);
    // Never on a form: the Claim keeps its ₹600.00 line, never a negative one.
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: b.billId, amount: rupees(60000) }], total: rupees(60000) } });
    expect((await books.preview(mickey, { type: "RecallClaim", claimId })).ok).toBe(true);
    // Reimbursed, the returned line is in the Ledger too: it was sent and paid.
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" }));
    expect(await ledgerOf(claimId)).toHaveLength(1);
    // Its document is not retagged reimbursed: the Bill was returned.
    expect(enqueued.at(-1)).toEqual(claimTags(claimId, "reimb:reimbursed", { exceptBillIds: [b.billId] }));
  });

  it("A partial Refund of ₹200.00 on a submitted ₹1,000.00 Bill: the Bill stays claimed at ₹1,000.00, the Refund is claimed in full, and nothing more is recorded", async () => {
    const mickey = await named("Mickey");
    const b = await invoice(mickey, 100000, `SI-${randomUUID().slice(0, 8)}`);
    const claimId = await sentClaim(mickey, b.billId);
    expect(ok(await books.execute(mickey, { type: "ExpectRefund", billId: b.billId, amount: rupees(20000), reason: "partial" })).events.map((e) => e.type)).toEqual(["RefundExpected"]);
    expect(await expenseOf(mickey, b.expenseId)).toMatchObject({ openAmount: rupees(0), bills: [{ status: "claimed", claimable: rupees(100000), claimRemark: null }], refunds: [{ claimAs: "full" }] });
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { total: rupees(100000) } });
  });

  it("Recall after a return: the returned Bill leaves the Claim, so the resubmitted total is only what is still claimed, counted once", async () => {
    const mickey = await named("Mickey");
    const kept = await invoice(mickey, 40000, `SI-${randomUUID().slice(0, 8)}`);
    const back = await invoice(mickey, 60000, `SI-${randomUUID().slice(0, 8)}`);
    const claimId = await sentClaim(mickey, kept.billId, back.billId);
    ok(await books.execute(mickey, { type: "ReturnBill", billId: back.billId }));
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: kept.billId, amount: rupees(40000) }], total: rupees(40000) } });
    expect(await expenseOf(mickey, back.expenseId)).toMatchObject({ bills: [{ status: "cancelled" }], refunds: [{ status: "expected" }] });
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-12-02" }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "submitted", total: rupees(40000) } });
  });

  it("Recall after a partial Refund recorded while sent: the Bill refiles net, ₹800.00 with its remarks joined by \"; \" (K5), and the Refund is awaited", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 100000);
    const claimId = await sentClaim(mickey, a.billId);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: a.billId, amount: rupees(20000), reason: "partial" }));
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({
      ok: true,
      claim: { lines: [{ billId: a.billId, amount: rupees(80000), remark: "No bill (cash); ₹200.00 refunded" }], total: rupees(80000) },
    });
    expect(await expenseOf(mickey, a.expenseId)).toMatchObject({ openAmount: rupees(0), refunds: [{ claimAs: "net", status: "expected" }] });
    ok(await books.execute(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-12-02" }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { status: "submitted", total: rupees(80000) } });
  });

  it("Recall keeps a partial Refund the Claimant chose to claim in full on the draft: the Bill refiles at ₹1,000.00", async () => {
    const mickey = await named("Mickey");
    const b = await invoice(mickey, 100000, `SI-${randomUUID().slice(0, 8)}`);
    ok(await books.execute(mickey, { type: "ExpectRefund", billId: b.billId, amount: rupees(20000), reason: "partial", claimAs: "full" }));
    const claimId = await sentClaim(mickey, b.billId);
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ amount: rupees(100000), remark: null }], total: rupees(100000) } });
  });

  it("Closing: Don't claim it on a reimbursed Claim records only that decision for the Bill; left on a submitted one, its reimbursement records nothing more (owner S1)", async () => {
    const mickey = await named("Mickey");
    const paid = await invoice(mickey, 73000, `SI-${randomUUID().slice(0, 8)}`);
    const left = await invoice(mickey, 73000, `SI-${randomUUID().slice(0, 8)}`);
    const first = await sentClaim(mickey, paid.billId);
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId: first, reimbursedOn: "2026-12-20" }));
    // Settled once reimbursed, so not closable; corrected up, it is open again (a mismatch) and the close asks about it.
    await db.update(expenses).set({ amountPaise: 80000 }).where(eq(expenses.id, paid.expenseId));
    const drop = { type: "CloseExpense", expenseId: paid.expenseId, reason: "written_off", refunds: {}, bills: { [paid.billId]: { choice: "drop" } } } as const;
    expect((await books.preview(mickey, drop)).ok).toBe(true);
    expect(ok(await books.execute(mickey, drop)).events.map((e) => e.type)).toEqual(["BillLeftOnClaim", "ExpenseClosed"]); // only the decision, so no later close asks again
    expect(await expenseOf(mickey, paid.expenseId)).toMatchObject({ status: "closed", bills: [{ status: "reimbursed" }] });

    const second = await sentClaim(mickey, left.billId);
    ok(await books.execute(mickey, { type: "CloseExpense", expenseId: left.expenseId, reason: "written_off", refunds: {}, bills: { [left.billId]: { choice: "leave" } } }));
    expect(ok(await books.execute(mickey, { type: "MarkReimbursed", claimId: second, reimbursedOn: "2026-12-22" })).events.map((e) => e.type)).toEqual(["BillReimbursed", "ClaimReimbursed"]);
  });

  // Fix round 1 of PR #77: a name once given is never given again, whatever deletes its Claim (claim_names).
  /** A Claim built (NameClaim) and submitted ("Sent it?" yes) on 25 Nov, through the commands. */
  const builtAndSent = async (actor: Actor, billId: string) => {
    const claimId = claimIdOf(await books.execute(actor, create(billId)));
    ok(await books.execute(actor, { type: "NameClaim", claimId }));
    ok(await books.execute(actor, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25" }));
    return claimId;
  };
  /** The name the Claimant's next build gives: a new draft in another Fund, built. */
  const nextName = async (actor: Actor) => {
    const travel = await fund(actor);
    const b = await entry(actor, 4000);
    ok(await books.execute(actor, { type: "CorrectExpense", expenseId: b.expenseId, fundId: travel }));
    const next = claimIdOf(await books.execute(actor, create(b.billId)));
    const [named] = ok(await books.execute(actor, { type: "NameClaim", claimId: next })).events;
    return named?.type === "ClaimNamed" ? named.name : null;
  };
  it("November1 sent; a draft built as November2; recalling November1 takes in that draft's Bills and removes it: the next build is November3, never November2 again", async () => {
    const mickey = await named("Mickey");
    const sent = await builtAndSent(mickey, (await entry(mickey, 6000)).billId);
    const b = await entry(mickey, 5000);
    const later = claimIdOf(await books.execute(mickey, create(b.billId)));
    expect(ok(await books.execute(mickey, { type: "NameClaim", claimId: later })).events).toMatchObject([{ type: "ClaimNamed", name: "2026/November2" }]);
    expect(ok(await books.execute(mickey, { type: "RecallClaim", claimId: sent })).events.map((e) => e.type)).toEqual(["BillAddedToClaim", "DraftClaimRemoved", "ClaimRecalled"]);
    expect(await nextName(mickey)).toBe("2026/November3");
  });
  it.each(["discarded", "emptied of its last Bill"] as const)("November1 sent, recalled, then %s: the draft goes (D3) and the next build is November2, never November1 again", async (how) => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const sent = await builtAndSent(mickey, a.billId);
    ok(await books.execute(mickey, { type: "RecallClaim", claimId: sent }));
    const gone = ok(await books.execute(mickey, how === "discarded" ? { type: "DiscardClaim", claimId: sent } : { type: "RemoveBill", billId: a.billId }));
    expect(gone.events.map((e) => e.type)).toEqual(["BillRemovedFromClaim", how === "discarded" ? "ClaimDiscarded" : "DraftClaimRemoved"]);
    expect(await books.claim(mickey, sent)).toEqual({ ok: false, reason: "not_found" });
    expect(await nextName(mickey)).toBe("2026/November2");
  });
  it.todo("N15: tell the Claimant about a Draft Claim line an invoice lowered after the fact (owner question pending)");
  it.todo("N17: the ready-to-file block on a later bill bigger than a sent Claimed-without-a-bill line (owner question pending)");

  it("Recall while a draft of its Fund was made since: that draft's Bills join the recalled Claim and the draft goes, one draft per Fund (claims_one_draft_per_fund)", async () => {
    const mickey = await named("Mickey");
    const a = await entry(mickey, 6000);
    const claimId = await sentClaim(mickey, a.billId);
    const b = await entry(mickey, 4000);
    const later = claimIdOf(await books.execute(mickey, create(b.billId)));
    expect(ok(await books.execute(mickey, { type: "RecallClaim", claimId })).events.map((e) => e.type)).toEqual(["BillAddedToClaim", "DraftClaimRemoved", "ClaimRecalled"]);
    expect(await books.claims(mickey)).toMatchObject({ ok: true, claims: [{ id: claimId, status: "draft" }] });
    expect(await books.claim(mickey, later)).toEqual({ ok: false, reason: "not_found" });
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: a.billId }, { billId: b.billId }], total: rupees(10000) } });
  });

  /** One ₹1,000.00 shop Expense with two Invoices of ₹500.00 each (B-431, B-432), both sent. */
  const twoSent = async (mickey: Actor) => {
    const a = await invoice(mickey, 50000, `SI-${randomUUID().slice(0, 8)}`);
    await db.update(expenses).set({ amountPaise: 100000 }).where(eq(expenses.id, a.expenseId));
    const [second] = await db
      .insert(bills)
      .values({ expenseId: a.expenseId, kind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}`, amountPaise: 50000, fulfilledOn: "2026-11-19", paperlessId: 8 })
      .returning();
    return { expenseId: a.expenseId, kept: a.billId, left: second!.id, claimId: await sentClaim(mickey, a.billId, second!.id) };
  };
  const leaving = (expenseId: string, kept: string, left: string) =>
    ({ type: "CloseExpense", expenseId, reason: "written_off", refunds: {}, bills: { [kept]: { choice: "keep" }, [left]: { choice: "leave" } } }) as const;
  /** twoSent, closed as written off keeping B-431 and leaving B-432 on the Claim. */
  const keptAndLeft = async (mickey: Actor) => {
    const { expenseId, kept, left, claimId } = await twoSent(mickey);
    expect(ok(await books.execute(mickey, leaving(expenseId, kept, left))).events.map((e) => e.type)).toEqual(["BillLeftOnClaim"]);
    return { expenseId, left, claimId };
  };
  const leftRetag = (billId: string) => ({ name: "paperless.setTags", data: { billId, paperlessId: 8, removeTags: ["reimb:ready", "reimb:claimed", "reimb:reimbursed"], addTags: [] } });

  it("Close keeping B-431 and leaving B-432 on the submitted Claim: a recall's confirm lists taking B-432 off, cancelling it, writing off its ₹500.00 and retagging its document; reimbursed instead, B-432's document is not retagged reimb:reimbursed", async () => {
    const mickey = await named("Mickey");
    const { left, claimId } = await keptAndLeft(mickey);
    // Recalling would take B-432 off, cancel it and write off its ₹500.00 with the close reason: listed before confirming
    // (platform-foundations "Automatic changes are shown").
    expect(await books.preview(mickey, { type: "RecallClaim", claimId })).toMatchObject({
      ok: true,
      events: [
        { type: "ClaimRecalled" },
        { type: "BillRemovedFromClaim", billId: left },
        { type: "BillCancelled", billId: left, reason: "cancelled" },
        { type: "ExpenseRemainderWrittenOff", reason: "written_off", amount: rupees(50000) },
      ],
      jobs: [claimTags(claimId, "reimb:ready", { exceptBillIds: [left] }), leftRetag(left)],
    });
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-20" }));
    expect(enqueued.at(-1)).toEqual(claimTags(claimId, "reimb:reimbursed", { exceptBillIds: [left] }));
  });

  it("Recall after a close kept B-431 and left B-432: B-432 is cancelled, its ₹500.00 written off with the close reason, the Expense stays open at ₹0.00, and B-432's document loses reimb:claimed", async () => {
    const mickey = await named("Mickey");
    const { expenseId, left, claimId } = await keptAndLeft(mickey);
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(enqueued.slice(-2)).toEqual([claimTags(claimId, "reimb:ready", { exceptBillIds: [left] }), leftRetag(left)]);
    expect(await expenseOf(mickey, expenseId)).toMatchObject({ status: "open", openAmount: rupees(0) });
    expect((await db.select().from(writeOffs).where(eq(writeOffs.expenseId, expenseId))).map((w) => [w.closeReason, w.amountPaise])).toEqual([["written_off", 50000]]);
  });

  // duplicate-guard "Block rules": the seller is the same by GSTIN or name; one unknown on either side may be anyone.
  type Sellers = [string | null, string | null];
  /** Mickey's and Dexter's Bills of one amount, each on its own draft under its own number, with these sellers. */
  const twoDrafts = async ([sa, sb]: Sellers) => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const tail = randomUUID().slice(0, 8);
    const [a, b] = [await invoice(mickey, 118000, `SI-A${tail}`), await invoice(dexter, 118000, `SI-B${tail}`)];
    await db.update(bills).set({ vendor: sa }).where(eq(bills.id, a.billId));
    await db.update(bills).set({ vendor: sb }).where(eq(bills.id, b.billId));
    ok(await books.execute(mickey, create(a.billId)));
    ok(await books.execute(dexter, create(b.billId)));
    return { mickey, dexter, tail, a, b };
  };

  it.each<[string, Sellers]>([
    ["sellers unknown", [null, null]],
    ["one seller unknown", ["Duckburg Components", null]],
    ["the same seller", ["Duckburg Components", "DUCKBURG COMPONENTS"]],
  ])("One Bill on two Claimants' Claims at once fails closed (design D5, bills_on_claim_number), %s: exactly one holds it, the other is blocked", async (_, sellers) => {
    // Both corrected to one number at once: each guard reads the other's old number and passes, so the constraint decides.
    const { mickey, dexter, tail, a, b } = await twoDrafts(sellers);
    const results = await Promise.all([
      books.execute(mickey, { type: "CorrectBill", billId: a.billId, billNo: `SI-${tail}` }),
      books.execute(dexter, { type: "CorrectBill", billId: b.billId, billNo: `si ${tail}` }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: results[0]!.ok ? "Mickey" : "Dexter" }]);
    // The constraint alone refuses the same number and amount on two live Claims, whatever the reads saw.
    const loser = results[0]!.ok ? b.billId : a.billId;
    await expect(db.update(bills).set({ billNo: `SI-${tail}` }).where(eq(bills.id, loser))).rejects.toMatchObject({ cause: { constraint: "bills_on_claim_number" } });
  });

  it("A command whose transaction deadlocks (40P01) is rerun whole: the loser of one Bill on two Claims is still blocked, never an error", async () => {
    // Postgres may pick either racer as the deadlock victim; here the second one's first try is that victim, every time.
    const { mickey, dexter, tail, a, b } = await twoDrafts([null, null]);
    ok(await books.execute(mickey, { type: "CorrectBill", billId: a.billId, billNo: `SI-${tail}` }));
    let victim = true;
    const deadlocking = Object.create(db, {
      transaction: {
        value: (run: Parameters<typeof db.transaction>[0]) => {
          if (!victim) return db.transaction(run);
          victim = false;
          return db.transaction((tx) => tx.execute(sql`do $$ begin raise exception 'deadlock detected' using errcode = '40P01'; end $$`));
        },
      },
    }) as typeof db;
    const flaky = createBooks({ db: deadlocking, now: () => NOW, enqueue: async (_, job) => void enqueued.push(job) });
    expect(await flaky.execute(dexter, { type: "CorrectBill", billId: b.billId, billNo: `si ${tail}` })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
    expect(victim).toBe(false);
  });

  it("Two known different sellers' Bills of one number and amount go on two Claimants' Claims at once: both hold (warned, not blocked)", async () => {
    const { mickey, dexter, tail, a, b } = await twoDrafts(["Duckburg Components", "Gizmo Parts Bazaar"]);
    const results = await Promise.all([
      books.execute(mickey, { type: "CorrectBill", billId: a.billId, billNo: `SI-${tail}` }),
      books.execute(dexter, { type: "CorrectBill", billId: b.billId, billNo: `si ${tail}` }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    // The guard agrees: a third Claimant's Bill of that number and amount, from a third seller known by name, goes on too.
    const goofy = await named("Goofy");
    const c = await invoice(goofy, 118000, `SI-${tail}`);
    await db.update(bills).set({ vendor: "Scrooge Supplies", gstin: "29AAACG0001Q1Z9" }).where(eq(bills.id, c.billId));
    ok(await books.execute(goofy, create(c.billId)));
  });

  it("OCR reads the GSTIN on only one of two Claimants' copies of one invoice (same number, amount, name): the second is blocked", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const no = `SI-${randomUUID().slice(0, 8)}`;
    const [a, b] = [await invoice(mickey, 118000, no), await invoice(dexter, 118000, no)];
    await db.update(bills).set({ vendor: "Duckburg Components", gstin: "29AAACD1234F1Z5" }).where(eq(bills.id, a.billId));
    await db.update(bills).set({ vendor: "Duckburg Components" }).where(eq(bills.id, b.billId));
    // One seller by name, though the GSTIN is known on one side only: the guard blocks (the constraint would not).
    expect(await books.execute(mickey, create(a.billId))).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
    expect(await books.execute(dexter, create(b.billId))).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared" });
  });

  it("A Reading that makes two Claim lines' known sellers one is refused by the guard, as the constraint would refuse it", async () => {
    const { dexter, tail, a, b } = await twoDrafts(["Duckburg Components", "Gizmo Parts Bazaar"]);
    await db.update(bills).set({ billNo: `SI-${tail}` }).where(inArray(bills.id, [a.billId, b.billId]));
    const revise = { type: "ReviseExtraction", billId: b.billId, vendor: "Duckburg Components" } as const;
    expect(await books.execute(intake(dexter), revise)).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
  });
});

// Checks through Books' Interface, with the Check stored (bill-matching "Anything else raises a Check", claims "Open Check",
// reminders "Check match"; tasks 3.9, 3.10). Only Intake raises them (owner C2; 3.7, 3.8): here its Actor issues RaiseCheck.
describe("Checks (tasks 3.9, 3.10)", () => {
  const no = () => `GPB-${randomUUID().slice(0, 8)}`;
  /** Mickey's Invoice attached to the better fit, with a Check that it could also be a second ₹1,180.00 Expense. */
  const checked = async (actor: Actor) => {
    const [fit, other] = [await invoice(actor, 118000, no()), await invoice(actor, 118000, no())];
    ok(await books.execute(intake(actor), { type: "RaiseCheck", billId: fit.billId, couldAlsoBe: [other.expenseId] }));
    return { ...fit, other };
  };
  const checkItems = async (actor: Actor) => {
    const read = await books.items(actor, NOW);
    if (!read.ok) throw new Error("expected items");
    return read.items.filter((i) => i.rule === "check_match");
  };

  it("Open Check (3.9): a Bill with a stored Check cannot go on a Claim, by CreateClaim or AddBill, until it is confirmed", async () => {
    const mickey = await named("Mickey");
    const { billId, other } = await checked(mickey);
    await refusedLeavesNoTrace(mickey, create(billId), { ok: false, reason: "blocked_check" });
    const claimId = claimIdOf(await books.execute(mickey, create(other.billId)));
    await refusedLeavesNoTrace(mickey, { type: "AddBill", claimId, billId }, { ok: false, reason: "blocked_check" });
    expect(ok(await books.execute(mickey, { type: "ConfirmMatch", billId })).events).toEqual([{ type: "CheckCleared", billId, expenseId: expect.any(String), by: "confirmed" }]);
    expect(ok(await books.execute(mickey, { type: "AddBill", claimId, billId })).events).toMatchObject([{ type: "BillAddedToClaim", billId, claimId }]);
  });

  it("Move: moved to the Expense the Check names, the Bill belongs to it, the Check is cleared and the Bill can be claimed", async () => {
    const mickey = await named("Mickey");
    const { billId, other } = await checked(mickey);
    ok(await books.execute(mickey, { type: "MoveBill", billId, toExpenseId: other.expenseId }));
    expect((await expenseOf(mickey, other.expenseId)).bills.map((b) => b.id)).toContain(billId);
    expect(await db.select({ couldAlsoBe: bills.couldAlsoBe }).from(bills).where(eq(bills.id, billId))).toEqual([{ couldAlsoBe: null }]);
    expect(ok(await books.execute(mickey, create(billId))).events).toMatchObject([{ type: "ClaimCreated" }, { type: "BillAddedToClaim", billId }]);
  });

  it("Check match: raised from the stored Check, naming the Bill, and gone once the Check is confirmed", async () => {
    const mickey = await named("Mickey");
    const { billId, expenseId, other } = await checked(mickey);
    expect(await checkItems(mickey)).toEqual([
      { rule: "check_match", title: "Check match", expenseId, billId, claimantId: mickey.claimantId, reference: expect.stringMatching(/^B-\d+$/), couldAlsoBe: [other.expenseId] },
    ]);
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId }));
    expect(await checkItems(mickey)).toEqual([]);
  });

  it("raising and confirming are audited on the Bill in the command's transaction; the Check stores the Expenses in Matching's order", async () => {
    const mickey = await named("Mickey");
    const [fit, second, third] = [await invoice(mickey, 118000, no()), await invoice(mickey, 118000, no()), await invoice(mickey, 118000, no())];
    ok(await books.execute(intake(mickey), { type: "RaiseCheck", billId: fit.billId, couldAlsoBe: [third.expenseId, second.expenseId] }));
    expect(await db.select({ couldAlsoBe: bills.couldAlsoBe }).from(bills).where(eq(bills.id, fit.billId))).toEqual([{ couldAlsoBe: [third.expenseId, second.expenseId] }]);
    ok(await books.execute(mickey, { type: "ConfirmMatch", billId: fit.billId }));
    const rows = [...(await commandRows(mickey, "RaiseCheck")), ...(await commandRows(mickey, "ConfirmMatch"))];
    expect(rows.map((r) => [r.event, r.entity, r.entityId, r.ownerId])).toEqual([
      ["CheckRaised", "bill", fit.billId, mickey.claimantId],
      ["CheckCleared", "bill", fit.billId, mickey.claimantId],
    ]);
  });

  it("another Claimant's Bill, or a Check naming their Expense, is not_found and writes nothing; an admin by session confirms it", async () => {
    const [mickey, dexter, minnie] = [await named("Mickey"), await named("Dexter"), await named("Minnie", ["claimant", "admin"])];
    const { billId } = await checked(mickey);
    const theirs = await invoice(dexter, 118000, no());
    await refusedLeavesNoTrace(dexter, { type: "ConfirmMatch", billId }, { ok: false, reason: "not_found" });
    await refusedLeavesNoTrace(intake(dexter), { type: "RaiseCheck", billId, couldAlsoBe: [theirs.expenseId] }, { ok: false, reason: "not_found" });
    const mine = await invoice(mickey, 118000, no());
    await refusedLeavesNoTrace(intake(mickey), { type: "RaiseCheck", billId: mine.billId, couldAlsoBe: [theirs.expenseId] }, { ok: false, reason: "not_found" });
    ok(await books.execute(minnie, { type: "ConfirmMatch", billId }));
    expect(await checkItems(mickey)).toEqual([]);
  });

  it("Only Intake raises a Check (owner C2): the Claimant, an admin by session and a Claude Code token are forbidden and write nothing", async () => {
    const [mickey, minnie] = [await named("Mickey"), await named("Minnie", ["claimant", "admin"])];
    const [fit, other] = [await invoice(mickey, 118000, no()), await invoice(mickey, 118000, no())];
    const raise = { type: "RaiseCheck", billId: fit.billId, couldAlsoBe: [other.expenseId] } as const;
    for (const actor of [mickey, minnie, { ...mickey, via: "mcp" } as Actor]) await refusedLeavesNoTrace(actor, raise, { ok: false, reason: "forbidden" });
    ok(await books.execute(intake(mickey), raise));
  });

  it("A Bill on a submitted Claim never moves, and takes no Check", async () => {
    const mickey = await named("Mickey");
    const [sent, other] = [await invoice(mickey, 118000, no()), await invoice(mickey, 118000, no())];
    await sentClaim(mickey, sent.billId);
    await refusedLeavesNoTrace(intake(mickey), { type: "RaiseCheck", billId: sent.billId, couldAlsoBe: [other.expenseId] }, { ok: false, reason: "locked" });
    await refusedLeavesNoTrace(mickey, { type: "MoveBill", billId: sent.billId, toExpenseId: other.expenseId }, { ok: false, reason: "locked" });
  });
});

// Paid more than the bill (owner S4), through Books and the database: the reason is stored and audited, what a sent Bill was
// sent for is stored until a recall, and a Draft line's change is listed before confirming. The rules: paid-more.test.ts.
describe("Paid more than the bill (S4)", () => {
  const REASON = "Driver charged a night fare";
  /** ₹350.00 paid for a ₹300.00 bill, its reason saved. */
  const paidMore = async (actor: Actor) => {
    const b = await invoice(actor, 35000, `PM-${randomUUID().slice(0, 8)}`);
    await db.update(bills).set({ amountPaise: 30000 }).where(eq(bills.id, b.billId));
    ok(await books.execute(actor, { type: "CorrectBill", billId: b.billId, paidMoreReason: ` ${REASON} ` }));
    return b;
  };
  const rowOf = async (billId: string) => (await db.select().from(bills).where(eq(bills.id, billId)))[0]!;

  it("stores the reason, audited as a Bill correction; the Bill reads claimable at ₹350.00 with its remark; the database refuses a blank one", async () => {
    const mickey = await named("Mickey");
    const { expenseId, billId } = await paidMore(mickey);
    expect((await rowOf(billId)).paidMoreReason).toBe(REASON);
    const audited = await commandRows(mickey, "CorrectBill");
    expect(audited.map((r) => r.event)).toEqual(["BillCorrected"]);
    expect((await expenseOf(mickey, expenseId)).bills[0]).toMatchObject({ paidMoreReason: REASON, paidMoreReasonCounts: true, claimable: rupees(35000), claimRemark: `Bill ₹300.00; paid ₹350.00: ${REASON}` });
    await expect(db.update(bills).set({ paidMoreReason: "" }).where(eq(bills.id, billId))).rejects.toThrow();
  });

  it("sent at ₹350.00, it stays so through a return and is reimbursed at ₹350.00; a recall clears what it was sent for", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const { billId } = await paidMore(mickey);
    const claimId = await sentClaim(mickey, billId);
    expect((await rowOf(billId)).sentPaidMorePaise).toBe(5000);
    ok(await books.execute(mickey, { type: "ReturnBill", billId }));
    ok(await books.execute(mickey, { type: "MarkReimbursed", claimId, reimbursedOn: "2026-12-05" }));
    expect(await db.select({ amountPaise: ledgerLines.amountPaise }).from(ledgerLines).where(eq(ledgerLines.billId, billId))).toEqual([{ amountPaise: 35000 }]);
    const other = await paidMore(dexter);
    const recalled = await sentClaim(dexter, other.billId);
    ok(await books.execute(dexter, { type: "RecallClaim", claimId: recalled }));
    expect((await rowOf(other.billId)).sentPaidMorePaise).toBeNull();
  });

  it("Listed before confirming (D1): a corrected Payment under a Bill on a draft names its line's change, and writes nothing", async () => {
    const mickey = await named("Mickey");
    const { expenseId, billId } = await paidMore(mickey);
    const claimId = claimIdOf(await books.execute(mickey, create(billId)));
    const correct = { type: "CorrectExpense", expenseId, amount: rupees(350000) } as const;
    expect(await books.preview(mickey, correct)).toMatchObject({ ok: true, events: expect.arrayContaining([{ type: "DraftLineChanged", billId, expenseId, claimId, from: rupees(35000), to: rupees(30000) }]) });
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId, amount: rupees(35000) }] } });
    expect(ok(await books.execute(mickey, correct)).events).toContainEqual({ type: "DraftLineChanged", billId, expenseId, claimId, from: rupees(35000), to: rupees(30000) });
    // The saved reason no longer counts for the corrected Payment: the read model says so, so the screen asks again.
    expect((await expenseOf(mickey, expenseId)).bills[0]).toMatchObject({ paidMoreReason: REASON, paidMoreReasonCounts: false });
    // The reason is stored with the Payment it was given for; said again, it covers the corrected one.
    expect((await rowOf(billId)).paidMoreForPaise).toBe(35000);
    ok(await books.execute(mickey, { type: "CorrectBill", billId, paidMoreReason: REASON }));
    expect((await rowOf(billId)).paidMoreForPaise).toBe(350000);
    ok(await books.execute(mickey, { type: "CorrectBill", billId, paidMoreReason: null }));
    expect(await rowOf(billId)).toMatchObject({ paidMoreReason: null, paidMoreForPaise: null });
  });
});

// Owner answers, 15 Dec 2026, end to end through Books: the ₹ figures as the Claimant reads them.
describe("Money answers, 15 Dec 2026", () => {
  /** An Order of `paise` (with an order number): an invoice of `billed` split off, the rest claimed without a bill. */
  const leftoverOrder = async (actor: Actor, paise: number, billed: number, orderRef: string) => {
    const [logged, expected] = ok(await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(paise), paidOn: "2026-11-19", payee: "Gizmo Parts Bazaar", whatFor: "Solder", orderRef })).events;
    if (logged?.type !== "ExpenseLogged" || expected?.type !== "BillAdded") throw new Error("expected an Order");
    const split = ok(await books.execute(actor, { type: "SplitExpectedBill", billId: expected.billId, amount: rupees(billed), fulfilledOn: "2026-11-19" })).events[1];
    if (split?.type !== "BillAdded") throw new Error("expected the split");
    await db.update(bills).set({ kind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}`, billDate: "2026-11-19", paperlessId: Math.floor(Math.random() * 1e9) }).where(eq(bills.id, split.billId));
    const leftover = ok(await books.execute(actor, { type: "CloseOrder", billId: expected.billId, choice: "claim_without_bill" })).events.find((e) => e.type === "BillAdded");
    if (leftover?.type !== "BillAdded") throw new Error("expected the leftover");
    return { expenseId: logged.expenseId, billId: split.billId, leftoverId: leftover.billId };
  };

  it("N13 (b): ₹2,000.00 claimed without a bill moved onto a ₹2,500.00 cash entry on a draft: listed before and after, the entry claims ₹2,500.00, the Order shows ₹2,000.00 open", async () => {
    const mickey = await named("Mickey");
    const order = await leftoverOrder(mickey, 500000, 300000, `OD-${randomUUID()}`);
    const cash = await entry(mickey, 250000);
    const draft = claimIdOf(await books.execute(mickey, create(cash.billId)));
    const move = { type: "MoveBill", billId: order.leftoverId, toExpenseId: cash.expenseId } as const;
    const lowered = { type: "ExpectedBillReduced", billId: cash.billId, expenseId: cash.expenseId, amount: rupees(50000) };
    expect(await books.preview(mickey, move)).toMatchObject({ ok: true, events: expect.arrayContaining([lowered]) });
    expect(ok(await books.execute(mickey, move)).events).toContainEqual(lowered);
    expect(await expenseOf(mickey, cash.expenseId)).toMatchObject({ openAmount: rupees(0), bills: expect.arrayContaining([expect.objectContaining({ id: cash.billId, claimable: rupees(50000) }), expect.objectContaining({ id: order.leftoverId, claimable: rupees(200000) })]) });
    expect(await books.claim(mickey, draft)).toMatchObject({ ok: true, claim: { lines: [{ billId: cash.billId, amount: rupees(50000) }] } });
    expect(await expenseOf(mickey, order.expenseId)).toMatchObject({ openAmount: rupees(200000) });
    // Moved back (round 3): the entry gets back exactly the ₹2,000.00 the Move took, read from the database.
    ok(await books.execute(mickey, { type: "MoveBill", billId: order.leftoverId, toExpenseId: order.expenseId }));
    expect(await expenseOf(mickey, cash.expenseId)).toMatchObject({ openAmount: rupees(0), bills: [expect.objectContaining({ id: cash.billId, claimable: rupees(250000) })] });
    expect(await expenseOf(mickey, order.expenseId)).toMatchObject({ openAmount: rupees(0) });
  });

  it("N17: ₹700.00 and ₹300.00 without a bill sent, then the ₹400.00 invoice: the Order shows it claiming ₹100.00, which files on a new Claim; the ₹300.00 stays as sent", async () => {
    const mickey = await named("Mickey");
    const orderRef = `OD-${randomUUID()}`;
    const order = await leftoverOrder(mickey, 100000, 70000, orderRef);
    await sentClaim(mickey, order.billId, order.leftoverId);
    const read = { type: "bill", total: rupees(40000), billDate: "2026-11-20", vendor: "Gizmo Parts Bazaar", platform: null, orderRef, expenseId: null } as const;
    const added = ok(await books.execute(intake(mickey), { type: "LogDocument", paperlessId: Math.floor(Math.random() * 1e9), read, billKind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}` })).events[0];
    if (added?.type !== "BillAdded" || added.expenseId !== order.expenseId) throw new Error(`expected the invoice on the Order, got ${JSON.stringify(added)}`);
    const page = await books.order(mickey, order.expenseId);
    expect(page).toMatchObject({ ok: true, order: { openAmount: rupees(-10000), bills: expect.arrayContaining([expect.objectContaining({ id: added.billId, amount: rupees(40000), claimable: rupees(10000), claimRemark: "Bill ₹400.00; ₹300.00 claimed earlier without a bill" })]) } });
    const claimId = await sentClaim(mickey, added.billId);
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: added.billId, amount: rupees(10000) }] } });
    expect((await expenseOf(mickey, order.expenseId)).bills.find((b) => b.id === order.leftoverId)).toMatchObject({ claimable: rupees(30000), status: "claimed" });
  });

  // Round 2: what SubmitClaim fixed for the ₹400.00 invoice is stored, so later changes never reach the sent line.
  it("N17: the ₹700.00 invoice returned after both Claims are sent: the ₹400.00 invoice's sent line still reads ₹100.00, from the database", async () => {
    const mickey = await named("Mickey");
    const orderRef = `OD-${randomUUID()}`;
    const order = await leftoverOrder(mickey, 100000, 70000, orderRef);
    await sentClaim(mickey, order.billId, order.leftoverId);
    const read = { type: "bill", total: rupees(40000), billDate: "2026-11-20", vendor: "Gizmo Parts Bazaar", platform: null, orderRef, expenseId: null } as const;
    const added = ok(await books.execute(intake(mickey), { type: "LogDocument", paperlessId: Math.floor(Math.random() * 1e9), read, billKind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}` })).events[0];
    if (added?.type !== "BillAdded") throw new Error("expected the invoice");
    const claimId = await sentClaim(mickey, added.billId);
    expect(await db.select({ sentCoverPaise: bills.sentCoverPaise }).from(bills).where(eq(bills.id, added.billId))).toEqual([{ sentCoverPaise: 30000 }]);
    ok(await books.execute(mickey, { type: "ReturnBill", billId: order.billId }));
    expect(await books.claim(mickey, claimId)).toMatchObject({ ok: true, claim: { lines: [{ billId: added.billId, amount: rupees(10000) }] } });
    ok(await books.execute(mickey, { type: "RecallClaim", claimId }));
    expect(await db.select({ sentCoverPaise: bills.sentCoverPaise }).from(bills).where(eq(bills.id, added.billId))).toEqual([{ sentCoverPaise: null }]);
  });

  it("N8: a ₹870.00 invoice Intake logged as its own Expense, moved onto its Order: that Expense is removed in the same Move, listed", async () => {
    const mickey = await named("Mickey");
    const [logged] = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rupees(487000), paidOn: "2026-10-01", payee: "Gizmo Parts Bazaar", whatFor: "Solder" })).events;
    if (logged?.type !== "ExpenseLogged") throw new Error("expected an Order");
    // Paid weeks before the bill's date: Matching offers the Order nothing, so Intake logs the bill as its own Expense.
    const read = { type: "bill", total: rupees(87000), billDate: "2026-11-19", vendor: "Courage Wires", platform: null, orderRef: null, expenseId: null } as const;
    const [own, added] = ok(await books.execute(intake(mickey), { type: "LogDocument", paperlessId: Math.floor(Math.random() * 1e9), read, billKind: "invoice", billNo: `SI-${randomUUID().slice(0, 8)}` })).events;
    if (own?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error(`expected its own Expense, got ${JSON.stringify(own)}`);
    const move = { type: "MoveBill", billId: added.billId, toExpenseId: logged.expenseId } as const;
    const removed = { type: "ExpenseDeleted", expenseId: own.expenseId, billMovedTo: logged.expenseId, byMoveOf: added.billId };
    expect(await books.preview(mickey, move)).toMatchObject({ ok: true, events: expect.arrayContaining([removed]) });
    expect(ok(await books.execute(mickey, move)).events).toContainEqual(removed);
    expect(await books.expense(mickey, own.expenseId)).toMatchObject({ ok: false });
    // Its delete undone (round 3): the ₹870.00 invoice comes back onto it, listed, so ₹870.00 is never open to claim twice.
    const undo = { type: "UndoDeleteExpense", expenseId: own.expenseId } as const;
    const back = { type: "BillMoved", billId: added.billId, fromExpenseId: logged.expenseId, toExpenseId: own.expenseId };
    expect(await books.preview(mickey, undo)).toMatchObject({ ok: true, events: expect.arrayContaining([back]) });
    expect(ok(await books.execute(mickey, undo)).events).toContainEqual(back);
    expect(await expenseOf(mickey, own.expenseId)).toMatchObject({ openAmount: rupees(0), bills: [expect.objectContaining({ id: added.billId, claimable: rupees(87000) })] });
  });

  it("P6 (22 Dec): a cash line moved onto a cash entry whose own line another line used up keeps its home, stored; moved back it changes nothing there and each entry claims its own", async () => {
    const mickey = await named("Mickey");
    const [a, b, c] = [await entry(mickey, 250000), await entry(mickey, 250000), await entry(mickey, 30000)];
    expect(ok(await books.execute(mickey, { type: "MoveBill", billId: b.billId, toExpenseId: a.expenseId })).events).toContainEqual({ type: "BillCancelled", billId: a.billId, expenseId: a.expenseId, reason: "used_up" });
    expect(ok(await books.execute(mickey, { type: "MoveBill", billId: c.billId, toExpenseId: a.expenseId })).events).toContainEqual({ type: "BillMoved", billId: c.billId, fromExpenseId: c.expenseId, toExpenseId: a.expenseId, home: c.expenseId });
    expect(await db.select({ home: bills.homeExpenseId }).from(bills).where(eq(bills.id, c.billId))).toEqual([{ home: c.expenseId }]);
    expect(await expenseOf(mickey, a.expenseId)).toMatchObject({ openAmount: rupees(-30000) });
    const back = ok(await books.execute(mickey, { type: "MoveBill", billId: c.billId, toExpenseId: c.expenseId })).events;
    expect(back.filter((e) => "billId" in e && e.billId === a.billId)).toEqual([]);
    expect([await expenseOf(mickey, a.expenseId), await expenseOf(mickey, c.expenseId)]).toMatchObject([{ openAmount: rupees(0) }, { openAmount: rupees(0) }]);
  });
});

// Tasks 4.8i/4.8j (SPEC file names 29 Dec §7; fix round 1): NameBillFiles keeps the names a Claimant gives a Claim's Bill
// files, as typed: one sheet's save, one command, checked for a clash against the Claim's names after it.
describe("NameBillFiles", () => {
  const read = async (actor: Actor, claimId: string) => {
    const r = await books.claimForPackage(actor, claimId);
    if (!r.ok) throw new Error("expected the Claim");
    return r.claim;
  };
  const name = async (actor: Actor, claimId: string, names: readonly { billId: string; name: string | null }[], linesDigest?: string): Promise<Command> => ({
    type: "NameBillFiles",
    claimId,
    linesDigest: linesDigest ?? (await read(actor, claimId)).linesDigest,
    names,
  });
  const stored = async (billId: string) => (await db.select({ fileName: bills.fileName }).from(bills).where(eq(bills.id, billId)))[0]!.fileName;
  /** A bill number of its own: one used before, by an earlier run's Claimant, would make it a duplicate. */
  const no = () => `GPB-${randomUUID().slice(0, 8)}`;

  it("on a draft: stores each name as typed in one step, BillFileNamed audited on each bill; a retry with its key answers the same; the same names again change nothing; null is the usual name again", async () => {
    const mickey = await named("Mickey");
    const [a, b] = [await invoice(mickey, 18000, no()), await invoice(mickey, 9000, no())];
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId)));
    const key = randomUUID();
    const command = await name(mickey, claimId, [{ billId: a.billId, name: "Solder: flux" }, { billId: b.billId, name: "Club Kit" }]);
    const first = ok(await books.execute(mickey, command, { idempotencyKey: key })).events;
    expect(first).toEqual([
      { type: "BillFileNamed", billId: a.billId, expenseId: a.expenseId, claimId, from: null, to: "Solder: flux" },
      { type: "BillFileNamed", billId: b.billId, expenseId: b.expenseId, claimId, from: null, to: "Club Kit" },
    ]);
    expect([await stored(a.billId), await stored(b.billId)]).toEqual(["Solder: flux", "Club Kit"]);
    expect(await commandRows(mickey, "NameBillFiles")).toMatchObject([{ event: "BillFileNamed", entityId: a.billId }, { event: "BillFileNamed", entityId: b.billId }]);
    // A lost answer retried with its key saves once and answers as the first time, the digest it was sent with included.
    expect(ok(await books.execute(mickey, command, { idempotencyKey: key })).events).toEqual(first);
    expect(await commandRows(mickey, "NameBillFiles")).toHaveLength(2);
    expect(ok(await books.execute(mickey, await name(mickey, claimId, [{ billId: a.billId, name: "Solder: flux" }]))).events).toEqual([]);
    expect(ok(await books.execute(mickey, await name(mickey, claimId, [{ billId: a.billId, name: null }]))).events).toMatchObject([{ type: "BillFileNamed", from: "Solder: flux", to: null }]);
    expect(await stored(a.billId)).toBeNull();
  });

  it("is refused, writing nothing: a sent Claim, a bill not on this Claim and a No bill (invalid_transition)", async () => {
    const mickey = await named("Mickey");
    const sent = await invoice(mickey, 18000, no());
    const sentId = await sentClaim(mickey, sent.billId);
    await refusedLeavesNoTrace(mickey, await name(mickey, sentId, [{ billId: sent.billId, name: "Club Kit" }]), { ok: false, reason: "invalid_transition" });
    const loose = await invoice(mickey, 9000, no());
    const cash = await entry(mickey, 4000);
    const claimId = claimIdOf(await books.execute(mickey, create(cash.billId)));
    const digest = (await read(mickey, claimId)).linesDigest;
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: loose.billId, name: "Club Kit" }], digest), { ok: false, reason: "invalid_transition" });
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: cash.billId, name: "Auto" }], digest), { ok: false, reason: "invalid_transition" });
  });

  it("is refused, writing nothing: a blank or over-500 name (validation fileName), another person's Claim (not_found), lines changed since read (stale_form); an admin may name", async () => {
    const mickey = await named("Mickey");
    const draft = await invoice(mickey, 7000, no());
    const claimId = claimIdOf(await books.execute(mickey, create(draft.billId)));
    const digest = (await read(mickey, claimId)).linesDigest;
    for (const bad of ["   ", "a".repeat(501)]) await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: draft.billId, name: bad }], digest), { ok: false, reason: "validation", field: "fileName" });
    await refusedLeavesNoTrace(await named(), await name(mickey, claimId, [{ billId: draft.billId, name: "Club Kit" }], digest), { ok: false, reason: "not_found" });
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: draft.billId, name: "Club Kit" }], "an older read"), { ok: false, reason: "stale_form" });
    expect(await stored(draft.billId)).toBeNull();
    expect(ok(await books.execute(await named("Scrooge", ["claimant", "admin"]), await name(mickey, claimId, [{ billId: draft.billId, name: "Club Kit" }], digest))).events).toHaveLength(1);
  });

  it("a clash is never stored: names that clash among themselves, with a name stored before (another tab), or with the form or mail.txt", async () => {
    const mickey = await named("Mickey");
    const [a, b, c] = [await invoice(mickey, 18000, no()), await invoice(mickey, 9000, no()), await invoice(mickey, 7000, no())];
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId, b.billId, c.billId)));
    const form = (await nameDraft(claimId)).replace(/^2026\/November(\d+)$/, "November_Reimbursement_Form-$1");
    const clash = (billIds: string[]) => ({ ok: false, reason: "validation", field: "fileName", detail: "file_name_clash", billIds });
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: a.billId, name: "Club Kit" }, { billId: b.billId, name: "club kit" }]), clash([a.billId, b.billId]) as Result);
    ok(await books.execute(mickey, await name(mickey, claimId, [{ billId: a.billId, name: "Club Kit" }])));
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: c.billId, name: "CLUB KIT" }]), clash([a.billId, c.billId]) as Result);
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: b.billId, name: "mail" }]), clash([b.billId]) as Result);
    await refusedLeavesNoTrace(mickey, await name(mickey, claimId, [{ billId: b.billId, name: form }]), clash([b.billId]) as Result);
    expect([await stored(b.billId), await stored(c.billId)]).toEqual([null, null]);
  });

  it("the read carries each line's name, and a rename makes the lines' digest new: files made before are refused stale_form", async () => {
    const mickey = await named("Mickey");
    const a = await invoice(mickey, 18000, no());
    const claimId = claimIdOf(await books.execute(mickey, create(a.billId)));
    await nameDraft(claimId);
    const before = await read(mickey, claimId);
    expect(before.lines.map((l) => l.fileName)).toEqual([null]);
    ok(await books.execute(mickey, { type: "AttachClaimForm", claimId, linesDigest: before.linesDigest, templates: noTemplates }));
    ok(await books.execute(mickey, await name(mickey, claimId, [{ billId: a.billId, name: "Club Kit" }])));
    const after = await read(mickey, claimId);
    expect(after.lines.map((l) => l.fileName)).toEqual(["Club Kit"]);
    expect(after.linesDigest).not.toBe(before.linesDigest);
    await refusedLeavesNoTrace(mickey, { type: "SubmitClaim", claimId, submittedOn: "2026-11-25", formDigest: before.linesDigest }, { ok: false, reason: "stale_form" });
  });
});
