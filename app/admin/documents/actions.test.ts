import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createBooks } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { claimants, documentProblems, documents } from "@/src/db/schema";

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
const { sayDifferentBill, sendAgain } = await import("./actions");

const admin: Actor = { claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" };
const owner = randomUUID();
const paperlessId = 7_000_000 + Math.floor(Math.random() * 1_000_000);
const stuck = paperlessId + 1_000_000; // a document Dues couldn't reach Paperless for

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  await db.insert(claimants).values([
    { id: admin.claimantId, sub: `test:${randomUUID()}`, name: "Mandark", email: `mandark-${randomUUID().slice(0, 8)}@lab.example.org` },
    { id: owner, sub: `test:${randomUUID()}`, name: "Dee Dee", email: `deedee-${randomUUID().slice(0, 8)}@lab.example.org` },
  ]);
  await db.insert(documentProblems).values({ paperlessId, reason: "blocked_duplicate: ledger", updatedAt: new Date(), claimantId: owner, differentFor: { billNo: "LG-1", paise: 77000, lines: [randomUUID()] } });
  await db.insert(documentProblems).values({ paperlessId: stuck, reason: "paperless_unavailable", updatedAt: new Date() });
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

// Send again (brief 28 Dec): the admin's button on a document Dues could not take does what intake-resend does, through
// the one function both call (resendIntake).
describe("sendAgain (server action)", () => {
  it("not an admin: refused, nothing sent", async () => {
    sent.length = 0;
    state.actor = { claimantId: owner, roles: ["claimant"], via: "session" };
    expect(await sendAgain(stuck, true)).toEqual({ ok: false, reason: "forbidden" });
    state.actor = { ...admin, via: "intake" }; // an admin's role counts only by session
    expect(await sendAgain(stuck, true)).toEqual({ ok: false, reason: "forbidden" });
    expect(sent).toEqual([]);
  });

  it("an admin: what it will do, nothing sent; then sent, as the script sends it, with the next step", async () => {
    sent.length = 0;
    state.actor = admin;
    expect(await sendAgain("12" as unknown as number, false)).toEqual({ ok: false, reason: "validation" });
    expect(await sendAgain(stuck, false)).toEqual({ ok: true, changes: [`Dues reads Paperless document #${stuck} again and tries to add it. If what its note says isn't fixed yet, it stops the same way.`] });
    expect(sent).toEqual([]);
    expect(await sendAgain(stuck, true)).toEqual({ ok: true, changes: [`Paperless document #${stuck} is sent to Dues again; the worker adds it shortly.`, "This note goes once Dues adds it; if Dues still can't, it says why here."] });
    expect(sent).toEqual([{ name: "intake", data: { paperlessId: stuck, attempt: 1, priority: 1 } }]);
  });

  it("a document Dues has no note on: refused in the script's own words, nothing sent", async () => {
    sent.length = 0;
    state.actor = admin;
    expect(await sendAgain(stuck + 7, false)).toEqual({ ok: false, reason: "refused", said: `Dues has no note on Paperless document #${stuck + 7}, so nothing was sent. Check the number: it is the one in the admin's item.` });
    expect(sent).toEqual([]);
  });

  it("taken in since it was asked: already in Dues, nothing sent, and nothing for the admin to do", async () => {
    sent.length = 0;
    state.actor = admin;
    const taken = stuck + 11;
    await db.insert(documentProblems).values({ paperlessId: taken, reason: "paperless_unavailable", updatedAt: new Date() });
    const paid = await createBooks({ db, now: () => new Date(), enqueue: async () => {} }).execute({ claimantId: owner, roles: ["claimant"], via: "session" }, { type: "LogExpense", kind: "shop", amount: { paise: 64_000, currency: "INR" }, paidOn: "2026-12-20", payee: "Dexter's Lab Supplies", whatFor: "Beakers" });
    if (!paid.ok || paid.events[0]?.type !== "ExpenseLogged") throw new Error("expected a payment");
    await db.insert(documents).values({ paperlessId: taken, claimantId: owner, expenseId: paid.events[0].expenseId });
    expect(await sendAgain(taken, false)).toEqual({ ok: false, reason: "refused", said: `Paperless document #${taken} is already in Dues, so nothing was sent. Nothing for you to do.` }); // the first click, too (verify 28 Dec)
    expect(await sendAgain(taken, true)).toEqual({ ok: true, changes: [`Paperless document #${taken} is already in Dues, so nothing was sent.`, "Nothing for you to do."] });
    expect(sent).toEqual([]);
  });

  it("one path: the script sends through resendIntake, the function the button calls", () => {
    const script = readFileSync(new URL("../../../scripts/intake-resend.ts", import.meta.url), "utf8");
    const action = readFileSync(new URL("./actions.ts", import.meta.url), "utf8");
    for (const source of [script, action]) expect(source).toMatch(/\bresendIntake\(books, /);
    expect(script).not.toMatch(/\bsendIntake\(/);
  });
});
