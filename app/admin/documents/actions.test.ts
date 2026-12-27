import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { claimants, documentProblems } from "@/src/db/schema";

// The admin's "It's a different bill: add it" (owner P5a) as the screen will call it: the sign-in, then Books. Real
// Postgres; pg-boss is a recording fake. Cartoon Network names only.
const state: { actor: Actor | "unauthenticated" | "forbidden" } = { actor: "unauthenticated" };
const sent: { name: string; data: unknown }[] = [];
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/src/claimants", () => ({ claimants: () => ({ authenticate: async () => state.actor }) }));
vi.mock("@/app/web-boss", () => ({ webBoss: async () => ({ send: async (name: string, data: unknown) => void sent.push({ name, data }) }) }));
const { sayDifferentBill } = await import("./actions");

const admin: Actor = { claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" };
const owner = randomUUID();
const paperlessId = 7_000_000 + Math.floor(Math.random() * 1_000_000);

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  await db.insert(claimants).values([
    { id: admin.claimantId, sub: `test:${randomUUID()}`, name: "Mandark", email: `mandark-${randomUUID().slice(0, 8)}@lab.example.org` },
    { id: owner, sub: `test:${randomUUID()}`, name: "Dee Dee", email: `deedee-${randomUUID().slice(0, 8)}@lab.example.org` },
  ]);
  await db.insert(documentProblems).values({ paperlessId, reason: "blocked_duplicate: ledger", updatedAt: new Date(), claimantId: owner, differentFor: { billNo: "LG-1", paise: 77000, lines: [randomUUID()] } });
});
afterAll(() => pool.end());

describe("sayDifferentBill (server action)", () => {
  it("signed out: to the login; not an admin: refused", async () => {
    state.actor = "unauthenticated";
    await expect(sayDifferentBill(paperlessId, false)).rejects.toThrow("redirect:/login");
    state.actor = { claimantId: owner, roles: ["claimant"], via: "session" };
    expect(await sayDifferentBill(paperlessId, true)).toEqual({ ok: false, reason: "forbidden" });
  });

  it("an admin: what it will do, then done and what it did; a malformed number is refused", async () => {
    state.actor = admin;
    expect(await sayDifferentBill("12" as unknown as number, false)).toMatchObject({ ok: false, reason: "validation" });
    expect(await sayDifferentBill(paperlessId, false)).toMatchObject({ ok: true, changes: [expect.stringContaining("Dues adds"), expect.any(String)] });
    expect(sent).toEqual([]);
    expect(await sayDifferentBill(paperlessId, true)).toMatchObject({ ok: true, changes: [expect.stringContaining("Dues started adding"), expect.any(String)] });
    expect(sent).toEqual([{ name: "intake", data: { paperlessId, attempt: 1 } }]);
    expect(await db.select({ by: documentProblems.differentBy }).from(documentProblems).where(eq(documentProblems.paperlessId, paperlessId))).toEqual([{ by: admin.claimantId }]);
  });
});
