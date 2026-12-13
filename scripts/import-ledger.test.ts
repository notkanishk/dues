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
      "Dry run, nothing written: 5 rows read, 5 would be new",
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
    expect((await importLedger(READABLE, dexter, admin, true))[0]).toBe("Imported: 5 rows read, 5 new");
    expect((await importLedger(READABLE, dexter, admin, true))[0]).toBe("Imported: 5 rows read, 0 new");
    expect(await linesOf(dexter)).toHaveLength(5);
  });
});
