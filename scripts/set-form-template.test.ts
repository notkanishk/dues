import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createBooks } from "../src/books/books";
import { db, pool } from "../src/db/index";
import { auditLog, claimants, sessions } from "../src/db/schema";
import { setFormTemplate } from "./set-form-template";

// scripts/set-form-template.ts (owner F1): only a Claimant whose live Dues session holds the admin role sets a Fund's form
// template, and the audit log names that admin. Roles come from the sessions table, as the app's own sign-in writes them.

afterAll(() => pool.end());

const HOUR = 60 * 60 * 1000;
const FORM = new Uint8Array(readFileSync("src/claims/claim-form.docx"));

/** A fictional Claimant and, unless none is asked for, one Zitadel session with these roles, ending at `ends`. */
async function person(roles: string[] | null, ends = new Date(Date.now() + HOUR)) {
  const [row] = await db.insert(claimants).values({ sub: `test:${randomUUID()}`, name: "Stan Pines", email: "stan@example.org" }).returning({ id: claimants.id });
  const at = new Date(Date.now() - HOUR);
  if (roles) await db.insert(sessions).values({ tokenHash: randomUUID(), claimantId: row!.id, roles, source: "zitadel", zitadelExpiresAt: ends, createdAt: at, lastSeenAt: at });
  return row!.id;
}

async function aFund() {
  const books = createBooks({ db, now: () => new Date(), enqueue: async () => {} });
  const made = await books.execute({ claimantId: randomUUID(), roles: ["claimant"], via: "session" }, { type: "CreateFund", name: "Mystery Shack fund" });
  if (!made.ok || made.events[0]?.type !== "FundCreated") throw new Error("expected a Fund");
  return made.events[0].fundId;
}

describe("set-form-template", () => {
  it.each([
    ["no Claimant has the id", async () => randomUUID()],
    ["the id is not a key", async () => "stan"],
    ["the Claimant has no session", () => person(null)],
    ["the Claimant's session has no admin role", () => person(["claimant"])],
    ["the admin's session has ended", () => person(["claimant", "admin"], new Date(Date.now() - 1000))],
  ])("refuses, and stores nothing, when %s", async (_, who) => {
    const adminId = await who();
    await expect(setFormTemplate(await aFund(), FORM, adminId)).rejects.toThrow(/is not an admin/);
    if (adminId !== "stan") expect(await db.select().from(auditLog).where(eq(auditLog.actorId, adminId))).toEqual([]);
  });

  it("sets the Fund's form template as a signed-in admin, and the audit log names that admin", async () => {
    const [adminId, fundId] = [await person(["claimant", "admin"]), await aFund()];
    expect(await setFormTemplate(fundId, FORM, adminId)).toMatch(/now uses form template/);
    const edit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, fundId), eq(auditLog.event, "FundEdited")));
    expect(edit).toEqual([expect.objectContaining({ actorId: adminId, command: "EditFund" })]);
  });
});
