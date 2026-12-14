import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims, expenses, ledgerLines } from "@/src/db/schema";
import { createBooks, type Result } from "./books";
import type { Actor } from "./core";
import { importKeys, type LedgerRow, parseLedgerCsv } from "./ledger-import";

// Ledger import (duplicate-guard "Ledger import", "Block rules", "Cross-Claimant disclosure"; design "Import of existing
// claim history into the Ledger"; tasks 5.1, 5.2). The history file is test/fixtures/ledger.csv: invented shops,
// numbers and amounts only.

const FIXTURE = readFileSync("test/fixtures/ledger.csv", "utf8");
const rupees = (paise: number) => ({ paise, currency: "INR" as const });

describe("parseLedgerCsv: the history file's rows", () => {
  it("reads date, bill_no, description, amount and claim as exact paise and ISO dates, and names every row it cannot read", () => {
    const { rows, unparseable } = parseLedgerCsv(FIXTURE);
    expect(rows).toEqual([
      { line: 2, date: "2025-04-03", billNo: "DC/24-25/0173", description: "Servo motors, 4 pcs", amountPaise: 118000, claimName: "2025/April1" },
      { line: 3, date: "2025-04-05", billNo: null, description: "Auto to hardware market", amountPaise: 25000, claimName: "2025/April1" },
      { line: 4, date: "2025-04-09", billNo: "SI-0042", description: "Soldering wire", amountPaise: 118050, claimName: "2025/April1" },
      { line: 5, date: "2025-04-09", billNo: "SI-0042", description: "Soldering wire", amountPaise: 118050, claimName: "2025/April1" },
      { line: 6, date: "2025-05-14", billNo: "ACME-7781", description: 'Acrylic sheet 3mm, "clear"', amountPaise: 236100, claimName: "2025/May1" },
    ]);
    expect(unparseable).toEqual([
      { line: 7, reason: "amount" },
      { line: 8, reason: "claim" },
      { line: 9, reason: "date" },
      { line: 10, reason: "columns" },
    ]);
  });

  it("finds the columns by the header in any order, with a byte-order mark and CRLF line ends; a blank date is none", () => {
    const text = "﻿claim,amount,bill_no,date,description\r\n2025/June1,99.5,GPB-1, ,Hex keys\r\n\r\n";
    expect(parseLedgerCsv(text)).toEqual({ rows: [{ line: 2, date: null, billNo: "GPB-1", description: "Hex keys", amountPaise: 9950, claimName: "2025/June1" }], unparseable: [] });
  });

  it("reads a slash date day first; a file with a slash date that reads only month first has every slash date refused as ambiguous-locale", () => {
    const head = "date,bill_no,description,amount,claim\n";
    expect(parseLedgerCsv(`${head}05/04/2025,X-1,,10,2025/April1\n`).rows[0]?.date).toBe("2025-04-05");
    const text = `${head}05/04/2025,X-1,,10,2025/April1\n04/13/2025,X-2,,10,2025/April1\n2025-04-20,X-3,,10,2025/April1\n31/02/2025,X-4,,10,2025/April1\n`;
    expect(parseLedgerCsv(text)).toEqual({
      rows: [{ line: 4, date: "2025-04-20", billNo: "X-3", description: null, amountPaise: 1000, claimName: "2025/April1" }],
      unparseable: [
        { line: 2, reason: "ambiguous_locale" },
        { line: 3, reason: "ambiguous_locale" },
        { line: 5, reason: "ambiguous_locale" },
      ],
    });
  });

  it("refuses every numeric date (slash, dash or dot) in a file where a dash or dot date reads only month first; ISO and month-name dates stay", () => {
    const head = "date,bill_no,description,amount,claim\n";
    expect(parseLedgerCsv(`${head}05-04-2025,X-1,,10,2025/April1\n05.04.2025,X-2,,10,2025/April1\n`).rows.map((r) => r.date)).toEqual(["2025-04-05", "2025-04-05"]);
    for (const monthFirst of ["04-13-2025", "04.13.2025"]) {
      const text = `${head}05/04/2025,X-1,,10,2025/April1\n${monthFirst},X-2,,10,2025/April1\n05-04-2025,X-3,,10,2025/April1\n05.04.25,X-4,,10,2025/April1\n2025-04-20,X-5,,10,2025/April1\n5-Apr-2025,X-6,,10,2025/April1\n`;
      const { rows, unparseable } = parseLedgerCsv(text);
      expect(rows.map((r) => [r.line, r.date])).toEqual([
        [6, "2025-04-20"],
        [7, "2025-04-05"],
      ]);
      expect(unparseable).toEqual([2, 3, 4, 5].map((line) => ({ line, reason: "ambiguous_locale" })));
    }
  });

  it("takes `batch` as the claim column, as the owner's history file names it; extra columns are ignored", () => {
    const text = "id,status,date,bill_no,description,amount,batch,submitted_on,source,order_ref,payment,remarks\n7,filed,2025-04-03,X-1,Hex keys,10,2025/April1,2025-04-30,shop,,upi,\n";
    expect(parseLedgerCsv(text)).toEqual({ rows: [{ line: 2, date: "2025-04-03", billNo: "X-1", description: "Hex keys", amountPaise: 1000, claimName: "2025/April1" }], unparseable: [] });
  });

  it("refuses a file whose header lacks a column, reading no row", () => {
    expect(parseLedgerCsv("date,bill_no,amount,claim\n2025-04-03,X-1,10,2025/April1\n")).toEqual({ rows: [], unparseable: [{ line: 1, reason: "header" }] });
  });
});

describe("importKeys: a deterministic key per row", () => {
  const { rows } = parseLedgerCsv(FIXTURE);
  it("is the same for the same rows, and differs for two identical rows of one Claim (their position in it)", () => {
    const keys = importKeys(rows);
    expect(importKeys(rows)).toEqual(keys);
    expect(new Set(keys).size).toBe(rows.length);
  });
  it("counts the position within its Claim, not the file: another Claim's rows moved around change no key", () => {
    const [may] = rows.filter((r) => r.claimName === "2025/May1");
    const april = rows.filter((r) => r.claimName === "2025/April1");
    const keyOf = (all: LedgerRow[], row: LedgerRow) => importKeys(all)[all.indexOf(row)];
    expect(keyOf([may!, ...april], may!)).toBe(keyOf(rows, may!));
    expect(keyOf([may!, ...april], april[2]!)).toBe(keyOf(rows, april[2]!));
  });
  it("ignores surrounding and repeated spaces, so a re-read with tidier spacing imports nothing twice", () => {
    const row = rows[0]!;
    expect(importKeys([{ ...row, description: `  ${row.description!.replace(" ", "   ")} `, claimName: ` ${row.claimName}` }])).toEqual(importKeys([row]));
  });
});

describe("ImportLedgerLines through Books", () => {
  const NOW = new Date("2026-12-13T06:30:00.000Z");
  const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
  const ok = (result: Result): Extract<Result, { ok: true }> => {
    if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
    return result;
  };
  /** A Claimant with a profile row, so a hit on their history can say by whom. */
  const named = async (name: string, roles = ["claimant"]): Promise<Actor> => {
    const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
    await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}@example.org` });
    return actor;
  };
  const { rows } = parseLedgerCsv(FIXTURE);
  const importing = (claimantId: string, these: readonly LedgerRow[] = rows, dryRun = false) => ({ type: "ImportLedgerLines" as const, claimantId, rows: these, dryRun });
  const linesOf = (claimantId: string) => db.select().from(ledgerLines).where(eq(ledgerLines.claimantId, claimantId)).orderBy(ledgerLines.createdAt, ledgerLines.id);
  const auditOf = (claimantId: string) => db.select().from(auditLog).where(and(eq(auditLog.ownerId, claimantId), eq(auditLog.command, "ImportLedgerLines")));

  beforeAll(() => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  });
  afterAll(() => pool.end());

  it("Imported rows: each row becomes one Ledger line owned by the Claimant whose history it is, source import, exact paise; one audit entry; no Expense, Bill or Claim", async () => {
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const dexter = await named("Dexter");
    const [event] = ok(await books.execute(admin, importing(dexter.claimantId))).events;
    expect(event).toEqual({
      type: "LedgerImported",
      claimantId: dexter.claimantId,
      dryRun: false,
      rows: 5,
      imported: 5,
      perClaim: [
        { claimName: "2025/April1", rows: 4, total: rupees(118000 + 25000 + 2 * 118050) },
        { claimName: "2025/May1", rows: 1, total: rupees(236100) },
      ],
      collisions: [[4, 5]],
      unparseable: [],
      undated: 0,
      overlap: "first",
    });
    const lines = await linesOf(dexter.claimantId);
    expect(lines.map(({ claimName, billNo, billDate, description, amountPaise, source, billId }) => ({ claimName, billNo, billDate, description, amountPaise, source, billId }))).toEqual(
      rows.map((r) => ({ claimName: r.claimName, billNo: r.billNo, billDate: r.date, description: r.description, amountPaise: r.amountPaise, source: "import", billId: null })),
    );
    expect(await auditOf(dexter.claimantId)).toEqual([
      expect.objectContaining({ actorId: admin.claimantId, ownerId: dexter.claimantId, event: "LedgerImported", entity: "claimant", entityId: dexter.claimantId, payload: event }),
    ]);
    expect(await db.select().from(expenses).where(eq(expenses.claimantId, dexter.claimantId))).toEqual([]);
    expect(await db.select().from(claims).where(eq(claims.claimantId, dexter.claimantId))).toEqual([]);
  });

  it("Re-run: the same rows again import nothing and audit nothing; a row added later is the only one imported", async () => {
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const dexter = await named("Dexter");
    ok(await books.execute(admin, importing(dexter.claimantId)));
    expect(ok(await books.execute(admin, importing(dexter.claimantId))).events[0]).toMatchObject({ rows: 5, imported: 0, overlap: "rerun" });
    expect(await linesOf(dexter.claimantId)).toHaveLength(5);
    expect(await auditOf(dexter.claimantId)).toHaveLength(1);
    const later = { line: 7, date: "2025-05-20", billNo: "ACME-7790", description: "Laser lens", amountPaise: 120000, claimName: "2025/May1" };
    expect(ok(await books.execute(admin, { ...importing(dexter.claimantId, [...rows, later]), allowPartial: true })).events[0]).toMatchObject({ rows: 6, imported: 1, overlap: "partial" });
    expect(await linesOf(dexter.claimantId)).toHaveLength(6);
  });

  it("Dry run: reports the count, the total per Claim, colliding rows and rows it cannot take, and writes nothing", async () => {
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const dexter = await named("Dexter");
    const bad = [
      { line: 20, date: "2025-02-30", billNo: "X-1", description: null, amountPaise: 100, claimName: "2025/May1" },
      { line: 21, date: null, billNo: null, description: null, amountPaise: 0, claimName: "2025/May1" },
      { line: 22, date: null, billNo: "  ", description: null, amountPaise: 100, claimName: "2025/May1" },
      { line: 23, date: null, billNo: null, description: null, amountPaise: 100, claimName: "  " },
    ];
    expect(ok(await books.execute(admin, importing(dexter.claimantId, [...rows, ...bad], true))).events).toEqual([
      {
        type: "LedgerImported",
        claimantId: dexter.claimantId,
        dryRun: true,
        rows: 5,
        imported: 5,
        perClaim: [
          { claimName: "2025/April1", rows: 4, total: rupees(379100) },
          { claimName: "2025/May1", rows: 1, total: rupees(236100) },
        ],
        collisions: [[4, 5]],
        unparseable: [
          { line: 20, reason: "date" },
          { line: 21, reason: "amount" },
          { line: 22, reason: "bill_no" },
          { line: 23, reason: "claim" },
        ],
        undated: 0,
        overlap: "first",
      },
    ]);
    expect(await linesOf(dexter.claimantId)).toEqual([]);
    expect(await auditOf(dexter.claimantId)).toEqual([]);
  });

  it("Partial overlap: once the Claimant has imported lines, a run that would add some or all of its rows is refused unless allowPartial; a dry run names the case", async () => {
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const dexter = await named("Dexter");
    expect(ok(await books.execute(admin, importing(dexter.claimantId, rows, true))).events[0]).toMatchObject({ imported: 5, overlap: "first" });
    ok(await books.execute(admin, importing(dexter.claimantId)));
    const edited = rows.map((r, i) => (i === 1 ? { ...r, amountPaise: r.amountPaise + 100 } : r));
    expect(ok(await books.execute(admin, importing(dexter.claimantId, edited, true))).events[0]).toMatchObject({ rows: 5, imported: 1, overlap: "partial" });
    expect(await books.execute(admin, importing(dexter.claimantId, edited))).toEqual({ ok: false, reason: "invalid_transition", detail: "partial_import" });
    expect(await linesOf(dexter.claimantId)).toHaveLength(5);
    expect(await auditOf(dexter.claimantId)).toHaveLength(1);
    // A file none of whose rows is stored yet, for a Claimant with imported lines, is refused the same way: an edit that
    // changed every key would otherwise import the whole history twice. The dry run names it.
    const other = [{ line: 2, date: "2024-03-01", billNo: "GPB-2001", description: "Gears", amountPaise: 5000, claimName: "2024/March1" }];
    expect(ok(await books.execute(admin, importing(dexter.claimantId, other, true))).events[0]).toMatchObject({ imported: 1, overlap: "none_stored" });
    expect(await books.execute(admin, importing(dexter.claimantId, other))).toEqual({ ok: false, reason: "invalid_transition", detail: "partial_import" });
    expect(await linesOf(dexter.claimantId)).toHaveLength(5);
    expect(ok(await books.execute(admin, { ...importing(dexter.claimantId, edited), allowPartial: true })).events[0]).toMatchObject({ imported: 1, overlap: "partial" });
    expect(ok(await books.execute(admin, { ...importing(dexter.claimantId, other), allowPartial: true })).events[0]).toMatchObject({ imported: 1, overlap: "none_stored" });
    expect(await linesOf(dexter.claimantId)).toHaveLength(7);
  });

  it("Dry run: counts the rows with no date, which are still imported", async () => {
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const dexter = await named("Dexter");
    const undated = { ...rows[1]!, date: null };
    expect(ok(await books.execute(admin, importing(dexter.claimantId, [rows[0]!, undated], true))).events[0]).toMatchObject({ rows: 2, imported: 2, undated: 1 });
  });

  it("a real run with a row it cannot take is refused and writes nothing", async () => {
    const admin = await named("Scrooge", ["claimant", "admin"]);
    const dexter = await named("Dexter");
    const bad = { line: 9, date: "2025-05-32", billNo: null, description: null, amountPaise: 9900, claimName: "2025/May1" };
    expect(await books.execute(admin, importing(dexter.claimantId, [...rows, bad]))).toEqual({ ok: false, reason: "validation", field: "rows" });
    expect(await linesOf(dexter.claimantId)).toEqual([]);
  });

  it("only an admin by session imports; a Claimant who does not exist is not_found", async () => {
    const dexter = await named("Dexter");
    const mickey = await named("Mickey");
    expect(await books.execute(mickey, importing(dexter.claimantId))).toEqual({ ok: false, reason: "forbidden" });
    expect(await books.execute(dexter, importing(dexter.claimantId))).toEqual({ ok: false, reason: "forbidden" });
    const overMcp: Actor = { ...(await named("Scrooge", ["claimant", "admin"])), via: "mcp" };
    expect(await books.execute(overMcp, importing(overMcp.claimantId))).toEqual({ ok: false, reason: "forbidden" });
    const admin = await named("Scrooge", ["claimant", "admin"]);
    expect(await books.execute(admin, importing(randomUUID()))).toEqual({ ok: false, reason: "not_found" });
    expect(await books.execute(admin, importing("dexter"))).toEqual({ ok: false, reason: "not_found" });
    expect(await linesOf(dexter.claimantId)).toEqual([]);
  });

  describe("Block rules on imported lines (D4), across Claimants", () => {
    /** A shop payment whose Bill is a ready Invoice with this number and its document. */
    const invoice = async (actor: Actor, paise: number, billNo: string) => {
      const events = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(paise), paidOn: "2026-12-01", payee: "Duckburg Components", whatFor: "Servos" })).events;
      const added = events[1];
      if (added?.type !== "BillAdded") throw new Error("expected a Bill");
      await db.update(bills).set({ kind: "invoice", billNo, paperlessId: randomInt(10 ** 6, 10 ** 9) }).where(eq(bills.id, added.billId));
      return added.billId;
    };
    /** Dexter's history with one row of this number and amount, imported by an admin. */
    const history = async (owner: Actor, billNo: string, amountPaise: number) => {
      const admin = await named("Scrooge", ["claimant", "admin"]);
      const row = { line: 2, date: "2025-04-03", billNo, description: "Servo motors", amountPaise, claimName: "2025/April1" };
      ok(await books.execute(admin, { ...importing(owner.claimantId, [row]), allowPartial: true })); // a second history row for one Claimant adds all-new rows
    };
    const create = (billId: string) => ({ type: "CreateClaim" as const, billIds: [billId] });

    it("Cross-Claimant hit: a Bill matching another Claimant's imported line, separators and case aside, is blocked, saying only that it is already claimed and by whom", async () => {
      const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
      const tail = randomUUID().slice(0, 6);
      await history(dexter, `inv 24-25-${tail.toUpperCase()}`, 118000);
      const billId = await invoice(mickey, 118000, `INV/24-25/${tail}`);
      expect(await books.execute(mickey, create(billId))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger", claimedBy: "Dexter" });
      // Home's Ready to file names the block the same way, and nothing else of Dexter's.
      const home = await books.home(mickey);
      if (!home.ok) throw new Error("expected Home");
      const line = home.readyToFile.flatMap((f) => f.bills).find((b) => b.billId === billId);
      expect(line?.block).toEqual({ reason: "blocked_duplicate", blocker: "ledger", claimedBy: "Dexter" });
    });

    it("a Bill matching the Claimant's own imported line is blocked on the Ledger, naming no one", async () => {
      const mickey = await named("Mickey");
      const billNo = `SI-${randomUUID().slice(0, 8)}`;
      await history(mickey, billNo, 118000);
      expect(await books.execute(mickey, create(await invoice(mickey, 118000, billNo)))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    });

    it("another amount, or a number of 3 characters or fewer, does not block on an imported line", async () => {
      const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
      const billNo = `SI-${randomUUID().slice(0, 8)}`;
      await history(dexter, billNo, 118001);
      expect(ok(await books.execute(mickey, create(await invoice(mickey, 118000, billNo)))).events[0]).toMatchObject({ type: "ClaimCreated" });
      const paise = randomInt(10 ** 9, 2 ** 40);
      await history(dexter, "17", paise);
      const short = await invoice(mickey, paise, "17");
      expect(ok(await books.execute(mickey, { type: "AddBill", claimId: (await db.select().from(claims).where(eq(claims.claimantId, mickey.claimantId)))[0]!.id, billId: short })).events.at(-1)).toMatchObject({ type: "BillAddedToClaim" });
    });

    it("Cross-Claimant Bill: blocked as held by its holder while on no Claim or a Draft Claim, as already claimed by them once submitted; their name only", async () => {
      const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
      const blockOnHome = async (billId: string) => {
        const home = await books.home(mickey);
        if (!home.ok) throw new Error("expected Home");
        return home.readyToFile.flatMap((f) => f.bills).find((b) => b.billId === billId)?.block;
      };
      // On no Claim yet.
      const billNo = `SI-${randomUUID().slice(0, 8)}`;
      await invoice(dexter, 118000, billNo);
      const loose = await invoice(mickey, 118000, billNo);
      const held = { reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" };
      expect(await books.execute(mickey, create(loose))).toEqual({ ok: false, ...held });
      expect(await blockOnHome(loose)).toEqual(held);
      // On Dexter's Draft Claim (his copy went on before Mickey's existed); submitted, it is claimed. A Draft holding a copy
      // another Claimant holds is never submitted (SubmitClaim asks the guard again), so Mickey's copy arrives after.
      const other = `SI-${randomUUID().slice(0, 8)}`;
      const claimId = (ok(await books.execute(dexter, create(await invoice(dexter, 118000, other)))).events[0] as { claimId: string }).claimId;
      const early = await invoice(mickey, 118000, other);
      expect(await books.execute(mickey, create(early))).toEqual({ ok: false, ...held });
      await db.update(claims).set({ name: "2026/December1", nameMonth: "2026-12" }).where(eq(claims.id, claimId));
      expect(await books.execute(dexter, { type: "SubmitClaim", claimId, submittedOn: "2026-12-05" })).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Mickey" });
      ok(await books.execute(mickey, { type: "ReturnBill", billId: early }));
      ok(await books.execute(dexter, { type: "SubmitClaim", claimId, submittedOn: "2026-12-05" }));
      const mine = await invoice(mickey, 118000, other);
      const claimed = { reason: "blocked_duplicate", blocker: "shared", claimedBy: "Dexter" };
      expect(await books.execute(mickey, create(mine))).toEqual({ ok: false, ...claimed });
      expect(await blockOnHome(mine)).toEqual(claimed);
    });

    it("Cross-Claimant Bill: a recalled Claim is a Draft again, so its Bill is held by its holder, no longer claimed", async () => {
      const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
      const billNo = `SI-${randomUUID().slice(0, 8)}`;
      const claimId = (ok(await books.execute(dexter, create(await invoice(dexter, 118000, billNo)))).events[0] as { claimId: string }).claimId;
      await db.update(claims).set({ name: "2026/December2", nameMonth: "2026-12" }).where(eq(claims.id, claimId));
      ok(await books.execute(dexter, { type: "SubmitClaim", claimId, submittedOn: "2026-12-05" }));
      const mine = await invoice(mickey, 118000, billNo);
      expect(await books.execute(mickey, create(mine))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", claimedBy: "Dexter" });
      ok(await books.execute(dexter, { type: "RecallClaim", claimId }));
      expect(await books.execute(mickey, create(mine))).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "shared", heldBy: "Dexter" });
    });

  });
});
