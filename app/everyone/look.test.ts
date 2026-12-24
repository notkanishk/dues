import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Claim } from "@/app/claims/[id]/claim";
import { Payment } from "@/app/payments/[ref]/payment";
import { createBooks, type Result } from "@/src/books/books";
import { type Actor, BILL_FIELDS } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, expenses } from "@/src/db/schema";
import { readClaimLook } from "./claims/[id]/load";
import { readEveryone } from "./load";
import { readPaymentLook } from "./payments/[ref]/load";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

// The look pages against a real Postgres (everyone spec 25 Dec, tests 13 and 14): found without recording, then exactly one
// "Read" row; refused, missing, a claim not sent and the admin's own record write none; the page has nothing to press.
const NOW = new Date("2026-12-25T06:30:00.000Z");
const TODAY = "2026-12-25";
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const names = new Map<string, string>();
const person = async (name: string, admin = false): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: admin ? ["claimant", "admin"] : ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase().replace(/\W/g, "")}-${randomUUID()}@example.org` });
  names.set(actor.claimantId, name);
  return actor;
};
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const ps = (paise: number) => ({ paise, currency: "INR" as const });
/** A shop payment; billed: its one bill has its document, checked (ready to claim). */
const paid = async (actor: Actor, billed = false, paise = 90_000) => {
  const e = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: ps(paise), paidOn: "2026-12-15", payee: "Sample Tools", whatFor: "Solder wire" })).events[0];
  if (e?.type !== "ExpenseLogged") throw new Error("expected a payment");
  const r = await books.expense(actor, e.expenseId);
  if (!r.ok) throw new Error("expected the payment");
  const bill = r.expense.bills[0]!;
  if (billed) await db.update(bills).set({ kind: "invoice", billNo: `ST-${randomUUID().slice(0, 8)}`, paperlessId: Math.floor(Math.random() * 1e9), fulfilledOn: "2026-12-15", confirmedFields: [...BILL_FIELDS] }).where(eq(bills.id, bill.id));
  return { id: e.expenseId, ref: r.expense.reference, billId: bill.id };
};
/** A claim of the bills: draft, sent, or paid in full. */
const claimOf = async (actor: Actor, state: "draft" | "sent" | "paid", ...billIds: string[]) => {
  const c = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events.find((x) => x.type === "ClaimCreated");
  if (c?.type !== "ClaimCreated") throw new Error("expected a claim");
  if (state === "draft") return c.claimId;
  ok(await books.execute(actor, { type: "NameClaim", claimId: c.claimId }));
  ok(await books.execute(actor, { type: "SubmitClaim", claimId: c.claimId, submittedOn: "2026-12-20" }));
  if (state === "paid") ok(await books.execute(actor, { type: "MarkReimbursed", claimId: c.claimId, reimbursedOn: TODAY, amount: ps(90_000 * billIds.length) }));
  return c.claimId;
};
const profile = { name: "Daisy Duck", timeZone: "Asia/Kolkata" };
const nameOf = async (id: string) => names.get(id) ?? "";
const lookPay = (actor: Actor, ref: string) => readPaymentLook(books, actor, ref, profile, nameOf, NOW);
const lookClaim = (actor: Actor, id: string) => readClaimLook(books, actor, id, profile, nameOf, NOW);
const looks = async (admin: Actor) => db.select({ ownerId: auditLog.ownerId }).from(auditLog).where(and(eq(auditLog.actorId, admin.claimantId), eq(auditLog.event, "Read")));
/** Everything under the bar: the account's popover is the only button, field or form a look may have. */
const belowBar = (html: string) => html.slice(html.indexOf("</header>"));
const acting = (html: string) => belowBar(html).match(/<(button|input|select|textarea|form|dialog)\b/g) ?? [];

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("a look at a payment", () => {
  it("13: one opening writes exactly one Read row, the admin as actor and the person as owner", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    const p = await paid(mickey);
    const look = await lookPay(daisy, p.ref);
    expect(look.state).toBe("shown");
    expect(await looks(daisy)).toEqual([{ ownerId: mickey.claimantId }]);
  });

  it("13: a non-admin, a missing or deleted payment and the admin's own write none", async () => {
    const [mickey, goofy, daisy] = [await person("Mickey Mouse"), await person("Goofy"), await person("Daisy Duck", true)];
    const p = await paid(mickey);
    const gone = await paid(mickey);
    ok(await books.execute(mickey, { type: "DeleteExpense", expenseId: gone.id }));
    const mine = await paid(daisy);
    expect((await lookPay(goofy, p.ref)).state).toBe("denied");
    expect((await lookPay(daisy, "E-0")).state).toBe("missing");
    expect((await lookPay(daisy, gone.ref)).state).toBe("missing");
    expect((await lookPay(daisy, mine.ref)).state).toBe("own");
    expect(await looks(goofy)).toEqual([]);
    expect(await looks(daisy)).toEqual([]);
  });

  it("r2 item 4: a payment not confirmed yet (a draft) is not found by its guessed number, and writes no Read row", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    const p = await paid(mickey);
    await db.update(expenses).set({ draft: true }).where(eq(expenses.id, p.id));
    expect((await lookPay(daisy, p.ref)).state).toBe("missing");
    expect(await looks(daisy)).toEqual([]);
  });

  it("r2 item 2: a read after the audited one that throws leaves no Read row (the audited read is the last)", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    const p = await paid(mickey);
    for (const broken of ["home", "funds", "prompt", "purposes", "paymentMethods"] as const) {
      const failing = { ...books, [broken]: async () => { throw new Error(`${broken} failed`); } };
      await expect(readPaymentLook(failing, daisy, p.ref, profile, nameOf, NOW)).rejects.toThrow(`${broken} failed`);
    }
    await expect(readPaymentLook(books, daisy, p.ref, profile, async () => { throw new Error("name failed"); }, NOW)).rejects.toThrow("name failed");
    expect(await looks(daisy)).toEqual([]);
  });

  it("14: waiting, ready and paid: the plate with the person's name, nothing to press, nothing said to 'you' but the closing line", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    const waiting = await paid(mickey);
    const ready = await paid(mickey, true);
    const settled = await paid(mickey, true);
    await claimOf(mickey, "paid", settled.billId);
    for (const p of [waiting, ready, settled]) {
      const look = await lookPay(daisy, p.ref);
      if (look.state !== "shown") throw new Error("expected a look");
      const html = renderToString(createElement(Payment, { view: look.view, look: { name: look.name } }));
      expect(html).toContain("Mickey Mouse&#x27;s payment");
      expect(html).toContain("Dues recorded that you looked.");
      expect(acting(html)).toEqual([]);
      expect(belowBar(html)).toContain('href="/everyone"');
      const status = look.view.status.text.map((s) => (typeof s === "string" ? s : "a" in s ? s.a : s.m)).join("");
      expect(status).toMatch(/Nothing for you to do\.$/);
      expect(status.replace("Nothing for you to do.", "")).not.toMatch(/\byou(r)?\b/i);
      expect(html).toContain('<span class="s">Nothing for you to do.</span>'); // POLISH S1: a sentence per span
    }
  });
});

describe("a look at a claim", () => {
  it("13: one opening writes exactly one Read row; its payments link to their looks and record nothing more", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    const [a, b] = [await paid(mickey, true), await paid(mickey, true)];
    const id = await claimOf(mickey, "sent", a.billId, b.billId);
    const look = await lookClaim(daisy, id);
    if (look.state !== "shown") throw new Error("expected a look");
    expect(look.view.rows.map((r) => r.href).sort()).toEqual([`/everyone/payments/${a.ref}`, `/everyone/payments/${b.ref}`].sort());
    expect(await looks(daisy)).toEqual([{ ownerId: mickey.claimantId }]);
  });

  it("13: a non-admin, a missing claim, a claim not sent yet and the admin's own write none", async () => {
    const [mickey, goofy, daisy] = [await person("Mickey Mouse"), await person("Goofy"), await person("Daisy Duck", true)];
    const sent = await claimOf(mickey, "sent", (await paid(mickey, true)).billId);
    const draft = await claimOf(mickey, "draft", (await paid(mickey, true)).billId);
    const mine = await claimOf(daisy, "sent", (await paid(daisy, true)).billId);
    expect((await lookClaim(goofy, sent)).state).toBe("denied");
    expect((await lookClaim(daisy, randomUUID())).state).toBe("missing");
    expect((await lookClaim(daisy, "2026/December1")).state).toBe("missing");
    expect((await lookClaim(daisy, draft)).state).toBe("missing");
    expect((await lookClaim(daisy, mine)).state).toBe("own");
    expect(await looks(goofy)).toEqual([]);
    expect(await looks(daisy)).toEqual([]);
  });

  it("14: sent and paid: the plate with the person's name and nothing to press (no Take back, no Money received)", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    for (const state of ["sent", "paid"] as const) {
      const id = await claimOf(mickey, state, (await paid(mickey, true)).billId);
      const look = await lookClaim(daisy, id);
      if (look.state !== "shown") throw new Error("expected a look");
      const html = renderToString(createElement(Claim, { view: look.view, look: { name: look.name } }));
      expect(html).toContain("Mickey Mouse&#x27;s claim");
      expect(html).toContain("Dues recorded that you looked.");
      expect(acting(html)).toEqual([]);
      expect(belowBar(html)).not.toContain('href="/payments/');
      // r2 item 1 (POLISH M3): never the person's step as an order; a sent claim's last step says nothing is asked
      expect(html).not.toContain("Mark the money received");
      if (state === "sent") {
        expect(html).toContain("No money yet");
        expect(html).toContain("Nothing for you to do.");
      }
    }
  });

  it("r2 item 2: a read after the audited one that throws leaves no Read row", async () => {
    const [mickey, daisy] = [await person("Mickey Mouse"), await person("Daisy Duck", true)];
    const id = await claimOf(mickey, "sent", (await paid(mickey, true)).billId);
    for (const broken of ["funds", "purposes"] as const) {
      const failing = { ...books, [broken]: async () => { throw new Error(`${broken} failed`); } };
      await expect(readClaimLook(failing, daisy, id, profile, nameOf, NOW)).rejects.toThrow(`${broken} failed`);
    }
    await expect(readClaimLook(books, daisy, id, profile, async () => { throw new Error("name failed"); }, NOW)).rejects.toThrow("name failed");
    expect(await looks(daisy)).toEqual([]);
  });
});

describe("the list", () => {
  it("records nothing, and refuses anyone but an admin", async () => {
    const [mickey, goofy, daisy] = [await person("Mickey Mouse"), await person("Goofy"), await person("Daisy Duck", true)];
    await paid(mickey);
    expect(await readEveryone(books, goofy, profile, NOW)).toBeNull();
    const v = await readEveryone(books, daisy, profile, NOW);
    expect(v?.people.some((p) => p.name === "Mickey Mouse")).toBe(true);
    expect(v?.people.some((p) => p.key === daisy.claimantId)).toBe(false);
    expect(await looks(daisy)).toEqual([]);
  }, 30_000); // reads every person in the shared test DB, which holds the whole suite's rows on CI
});

// r2 item 3: one "Read" row per visit. A look page's title is static (no generateMetadata reading the record), and the page
// reaches its audited loader once, inside React's per-request cache(); nothing else in app/ calls the loader or the audited read.
describe("one Read row per visit", () => {
  const pages = [
    { file: "app/everyone/payments/[ref]/page.tsx", loader: "readPaymentLook" },
    { file: "app/everyone/claims/[id]/page.tsx", loader: "readClaimLook" },
  ];
  it.each(pages)("$file: static metadata, and its loader called once, inside cache()", ({ file, loader }) => {
    const src = readFileSync(file, "utf8");
    expect(src).toMatch(/export const metadata\b/);
    expect(src).not.toMatch(/export[^\n]*generateMetadata/);
    expect(src.match(new RegExp(`\\b${loader}\\(`, "g"))).toHaveLength(1);
    expect(src).toMatch(new RegExp(`const load = cache\\(async [^]*?\\b${loader}\\([^]*?\\n\\}\\);`));
    expect(src.match(/\bload\(/g)).toHaveLength(1); // the page calls the cached loader once
  });
  it("no other source in app/ calls a look loader (its definition and its page only)", () => {
    const files = (readdirSync("app", { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const callers = files.filter((f) => /\b(readPaymentLook|readClaimLook)\(/.test(readFileSync(`app/${f}`, "utf8")));
    expect(callers.sort()).toEqual(["everyone/claims/[id]/load.ts", "everyone/claims/[id]/page.tsx", "everyone/payments/[ref]/load.ts", "everyone/payments/[ref]/page.tsx"]);
  });
});
