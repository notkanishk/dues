import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { db, pool } from "../src/db/index";
import { claimants, ledgerLines, sessions } from "../src/db/schema";
import { importLedger } from "./import-ledger";

// scripts/import-ledger.ts: a dry run unless --commit, as a signed-in admin only; the fixture's history is invented.

afterAll(() => pool.end());

const HOUR = 60 * 60 * 1000;
const FIXTURE = readFileSync("test/fixtures/ledger.csv", "utf8");
const READABLE = FIXTURE.split("\n").slice(0, 6).join("\n"); // the header and the five rows it reads

/** A fictional Claimant and, when roles are given, one live Zitadel session with them. */
async function person(name: string, roles: string[] | null) {
  const [row] = await db.insert(claimants).values({ sub: `test:${randomUUID()}`, name, email: `${name.toLowerCase()}@example.org` }).returning({ id: claimants.id });
  const at = new Date(Date.now() - HOUR);
  if (roles) await db.insert(sessions).values({ tokenHash: randomUUID(), claimantId: row!.id, roles, source: "zitadel", zitadelExpiresAt: new Date(Date.now() + HOUR), createdAt: at, lastSeenAt: at });
  return row!.id;
}
/** The report's first line: whose Ledger, and which database (host, port and name; never its user or password). */
const target = (name: string) => {
  const url = new URL(process.env.DATABASE_URL!);
  return `For ${name} <${name.toLowerCase()}@example.org>, database ${url.host}${url.pathname}`;
};
const linesOf = (claimantId: string) => db.select().from(ledgerLines).where(eq(ledgerLines.claimantId, claimantId));

describe("import-ledger", () => {
  it("refuses, and writes nothing, unless the admin is signed in with the admin role", async () => {
    const dexter = await person("Dexter", ["claimant"]);
    await expect(importLedger(READABLE, dexter, dexter, true)).rejects.toThrow(/is not an admin/);
    expect(await linesOf(dexter)).toEqual([]);
  });

  it("by default only reports, naming every row it cannot read, and writes nothing", async () => {
    const [admin, dexter] = [await person("Scrooge", ["claimant", "admin"]), await person("Dexter", null)];
    expect(await importLedger(FIXTURE, dexter, admin, false)).toEqual([
      target("Dexter"),
      "Dry run, nothing written: 5 rows read, 5 would be new",
      "First import for this Claimant",
      "2025/April1: 4 rows, ₹3,791.00",
      "2025/May1: 1 row, ₹2,361.00",
      "Same bill number and amount on lines 4, 5 (flagged, still imported)",
      "Cannot read line 7: amount",
      "Cannot read line 8: claim",
      "Cannot read line 9: date",
      "Cannot read line 10: columns",
    ]);
    expect(await linesOf(dexter)).toEqual([]);
  });

  it("--commit refuses a file with a row it cannot read, and imports a readable one once", async () => {
    const [admin, dexter] = [await person("Scrooge", ["claimant", "admin"]), await person("Dexter", null)];
    await expect(importLedger(FIXTURE, dexter, admin, true)).rejects.toThrow(/4 rows cannot be read/);
    expect(await linesOf(dexter)).toEqual([]);
    expect((await importLedger(READABLE, dexter, admin, true)).slice(0, 2)).toEqual([target("Dexter"), "Imported: 5 rows read, 5 new"]);
    expect((await importLedger(READABLE, dexter, admin, true)).slice(1, 3)).toEqual(["Imported: 5 rows read, 0 new", "Re-run: every row is imported already"]);
    expect(await linesOf(dexter)).toHaveLength(5);
  });

  it("names the target and the database without its user or password", async () => {
    const [admin, dexter] = [await person("Scrooge", ["claimant", "admin"]), await person("Dexter", null)];
    const [first] = await importLedger(READABLE, dexter, admin, false);
    const url = new URL(process.env.DATABASE_URL!);
    expect(first).toBe(target("Dexter"));
    for (const secret of [url.username, url.password].filter(Boolean)) expect(first).not.toContain(secret);
  });

  it("refuses to run when DATABASE_URL is unset, with no fallback to a local database", async () => {
    const [admin, dexter] = [await person("Scrooge", ["claimant", "admin"]), await person("Dexter", null)];
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      await expect(importLedger(READABLE, dexter, admin, true)).rejects.toThrow(/DATABASE_URL is not set/);
    } finally {
      process.env.DATABASE_URL = saved;
    }
    expect(await linesOf(dexter)).toEqual([]);
  });

  it("counts rows with no date, explains a month-first file, and refuses a partial or all-new re-run unless --allow-partial", async () => {
    const [admin, dexter] = [await person("Scrooge", ["claimant", "admin"]), await person("Dexter", null)];
    const head = "date,bill_no,description,amount,claim\n";
    const undated = `${head}2025-04-03,X-1,,10,2025/April1\n,X-2,,20,2025/April1\n`;
    expect(await importLedger(undated, dexter, admin, false)).toContain("1 row has no date (still imported)");
    expect(await importLedger(`${head}04/13/2025,X-1,,10,2025/April1\n`, dexter, admin, false)).toContain(
      "Cannot read line 2: date (a numeric date in this file reads only month first, so no slash, dash or dot date in it is taken; write dates as YYYY-MM-DD)",
    );
    await importLedger(undated, dexter, admin, true);
    const edited = undated.replace(",20,", ",25,");
    expect(await importLedger(edited, dexter, admin, false)).toContain("Partial: 1 of 2 rows is imported already; --commit refuses this without --allow-partial");
    await expect(importLedger(edited, dexter, admin, true)).rejects.toThrow(/imported lines already.*--allow-partial/);
    expect(await linesOf(dexter)).toHaveLength(2);
    expect((await importLedger(edited, dexter, admin, true, true))[1]).toBe("Imported: 2 rows read, 1 new");
    expect(await linesOf(dexter)).toHaveLength(3);
    const allNew = `${head}2024-03-01,Y-1,,30,2024/March1\n`;
    expect(await importLedger(allNew, dexter, admin, false)).toContain("This Claimant has imported lines already, none of them these rows; --commit refuses this without --allow-partial");
    await expect(importLedger(allNew, dexter, admin, true)).rejects.toThrow(/imported lines already.*--allow-partial/);
    expect(await linesOf(dexter)).toHaveLength(3);
  });
});
