// "Choose who claims" shows only where the engine's preview takes it for at least one holder (everyone spec Need 3, test 16):
// asked of the engine, never judged by the row's look.
import { describe, expect, it } from "vitest";
import type { Books } from "@/app/_home/view";
import type { Actor } from "@/src/books/core";
import { readEveryone } from "./load";

const admin: Actor = { claimantId: "c-daisy", roles: ["claimant", "admin"], via: "session" };
const holders = [
  { claimantId: "c-d", name: "Dexter", billId: "b-dex", reference: "B-430", expenseId: "e-d", payment: "E-90", bills: [] },
  { claimantId: "c-m", name: "Mickey Mouse", billId: "b-431", reference: "B-431", expenseId: "e-207", payment: "E-207", bills: [] },
];
const row = (billId: string, claimantId: string) => ({ rule: "link_as_payback", title: "Link as payback?", billId, reference: "B-431", heldBy: "Dexter", next: "mark_payback", claimantId, pay: null, billAmount: null, could: [], choose: { holders, chosen: null } });
const person = (claimantId: string, name: string, billId: string) => ({ claimantId, name, email: `${claimantId}@example.org`, needs: [row(billId, claimantId)], toCheck: 0, waiting: [], ready: [], sent: [] });
const booksTaking = (takes: (billId: string) => boolean) => {
  const asked: string[] = [];
  const books = {
    everyone: async () => ({ ok: true as const, people: [person("c-m", "Mickey Mouse", "b-431"), person("c-d", "Dexter", "b-dex")], nobody: [], funds: [] }),
    preview: async (_a: Actor, c: { type: string; billId: string }) => {
      asked.push(`${c.type}:${c.billId}`);
      return takes(c.billId) ? { ok: true as const, events: [], jobs: [] } : { ok: false as const, reason: "locked" };
    },
  } as unknown as Pick<Books, "everyone" | "preview">;
  return { books, asked };
};
const chooseOf = (v: Awaited<ReturnType<typeof readEveryone>>) => v!.people.map((p) => p.needs[0]!.choose);

describe("readEveryone: the chooser, asked of the engine", () => {
  it("shown on every holder's row when the preview takes one holder; each holder asked once", async () => {
    const { books, asked } = booksTaking((id) => id === "b-dex");
    const v = await readEveryone(books, admin, { name: "Daisy Duck", timeZone: "Asia/Kolkata" }, new Date("2026-12-25T06:30:00Z"));
    expect(chooseOf(v).every((c) => c !== null)).toBe(true);
    expect(asked.sort()).toEqual(["PickWhoClaims:b-431", "PickWhoClaims:b-dex"]);
  });

  it("hidden on every row when the engine takes no holder", async () => {
    const { books } = booksTaking(() => false);
    const v = await readEveryone(books, admin, { name: "Daisy Duck", timeZone: "Asia/Kolkata" }, new Date("2026-12-25T06:30:00Z"));
    expect(chooseOf(v)).toEqual([null, null]);
  });
});
