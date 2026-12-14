// Times an admin's Everyone view (home and items) on a scratch database: queries per read and wall time.
// Usage: DATABASE_URL=<scratch> bun scripts/bench-everyone.ts [--seed]  (--seed adds 30 Claimants × 200 Expenses first).
// Never against a real database: it writes fictional Claimants, Expenses, Bills, Claims and audit rows.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants, claims, documents } from "@/src/db/schema";

const NAMES = ["Mickey", "Minnie", "Donald", "Daisy", "Goofy", "Pluto", "Dexter", "Dee Dee", "Courage", "Muriel", "Johnny Bravo", "Blossom", "Bubbles", "Buttercup", "Ed", "Edd", "Eddy", "Samurai Jack", "Finn", "Jake", "Gumball", "Darwin", "Mac", "Bloo", "Grim", "Billy", "Mandy", "Cow", "Chicken", "Numbuh One"];
const PER = 200;
const NOW = new Date("2026-12-10T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const ok = (r: Result) => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.events;
};

async function seed() {
  const run = Date.now() % 1_000;
  // Five Claimants at a time: the pool holds ten connections and gives up on one after 2 s.
  for (let from = 0; from < NAMES.length; from += 5)
  await Promise.all(
    NAMES.slice(from, from + 5).map(async (name, j) => {
      const c = from + j;
      const actor: Actor = { claimantId: randomUUID(), roles: ["claimant"], via: "session" };
      await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase().replace(/ /g, ".")}@example.org`, timeZone: "Asia/Kolkata" });
      const billIds: string[] = [];
      for (let i = 0; i < PER; i++) {
        const day = String(1 + (i % 28)).padStart(2, "0");
        const [, added] = ok(await books.execute(actor, { type: "LogExpense", kind: i % 3 ? "shop" : "online", amount: { paise: 10_000 + i * 137, currency: "INR" }, paidOn: `2026-11-${day}`, payee: "Gizmo Parts Bazaar", whatFor: i % 7 ? "Solder" : undefined }));
        if (added?.type === "BillAdded") billIds.push(added.billId);
      }
      // Most Bills get a numbered invoice with a file; a few share a number and amount with another Claimant's (Possible duplicate).
      for (const [i, billId] of billIds.entries()) {
        if (i % 4 === 3) continue; // waiting for invoice
        const paperlessId = run * 10_000 + c * PER + i;
        await db.insert(documents).values({ paperlessId, claimantId: actor.claimantId, billId, checksum: `sum-${paperlessId}` });
        await db.update(bills).set({ kind: "invoice", paperlessId, billNo: i % 50 === 0 ? `INV-${i}` : `INV-${c}-${i}`, vendor: "Gizmo Parts Bazaar" }).where(eq(bills.id, billId));
      }
      // Claims: some submitted, one draft.
      const ready = billIds.filter((_, i) => i % 4 !== 3 && i % 3 !== 0 && i % 7 !== 0 && i % 50 !== 0); // described shop Bills with an invoice, none shared
      for (let k = 0; k < 4; k++) {
        const [created] = ok(await books.execute(actor, { type: "CreateClaim", billIds: ready.slice(k * 10, k * 10 + 10) }));
        if (created?.type !== "ClaimCreated" || k === 3) continue;
        await db.update(claims).set({ name: `2026/${name}-${k}-${run}`, nameMonth: "2026-11" }).where(eq(claims.id, created.claimId));
        ok(await books.execute(actor, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-30" }));
      }
    }),
  );
}

let queries = 0;
const query = pool.query.bind(pool) as (...a: unknown[]) => unknown;
(pool as unknown as { query: unknown }).query = (...a: unknown[]) => {
  queries++;
  return query(...a);
};

async function time(label: string, read: () => Promise<unknown>) {
  await read(); // warm
  const runs: number[] = [];
  let count = 0;
  for (let i = 0; i < 3; i++) {
    queries = 0;
    const t = performance.now();
    await read();
    runs.push(performance.now() - t);
    count = queries;
  }
  console.log(`${label}: ${count} queries, median ${Math.round(runs.sort((a, b) => a - b)[1]!)} ms`);
}

if (process.argv.includes("--seed")) await seed();
const counts = (await db.execute(sql`select (select count(distinct claimant_id) from expenses) as claimants, (select count(*) from expenses) as expenses, (select count(*) from bills) as bills, (select count(*) from claims) as claims, (select count(*) from audit_log) as audit`)).rows[0];
console.log(`database: ${JSON.stringify(counts)}`);
const admin: Actor = { claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" };
await time("home(admin, everyone)", () => books.home(admin, "everyone"));
await time("items(admin, everyone)", () => books.items(admin, NOW, "everyone"));
await pool.end();
