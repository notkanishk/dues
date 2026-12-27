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
const doc = (paperlessId: number, more: object = {}) => ({ rule: "document_not_taken", title: `Couldn't add Paperless document #${paperlessId}`, text: "Dues didn't add it.", paperlessId, since: null, claimedBefore: true, adding: false, claimantId: null, ...more });
const booksTaking = (takes: (billId: string) => boolean | "throws", different: (id: number) => boolean | "throws" = () => true, nobody: object[] = []) => {
  const asked: string[] = [];
  const books = {
    everyone: async () => ({ ok: true as const, people: [person("c-m", "Mickey Mouse", "b-431"), person("c-d", "Dexter", "b-dex")], nobody, funds: [] }),
    preview: async (_a: Actor, c: { type: string; billId: string }) => {
      asked.push(`${c.type}:${c.billId}`);
      const t = takes(c.billId);
      if (t === "throws") throw new Error("owners moved");
      return t ? { ok: true as const, events: [], jobs: [] } : { ok: false as const, reason: "locked" };
    },
    differentBill: async (_a: Actor, id: number, o: { confirm: boolean }) => {
      asked.push(`different:${id}:${o.confirm}`);
      const t = different(id);
      if (t === "throws") throw new Error("gone");
      return t ? { ok: true as const, action: "", changes: [] } : { ok: false as const, reason: "forbidden" };
    },
  } as unknown as Pick<Books, "everyone" | "preview" | "differentBill">;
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

  it("a holder's preview that throws hides only that bill's button; the page still renders", async () => {
    const { books } = booksTaking(() => "throws");
    const v = await readEveryone(books, admin, { name: "Daisy Duck", timeZone: "Asia/Kolkata" }, new Date("2026-12-25T06:30:00Z"));
    expect(chooseOf(v)).toEqual([null, null]);
    expect(v!.people.map((p) => p.name)).toEqual(["Dexter", "Mickey Mouse"]);
  });

  it("ES15: a chosen bill's row stays, 'Choose again', while the engine takes another holder; gone when it takes none", async () => {
    const chosen = { rule: "chosen", billId: "b-431", reference: "B-431", claimantId: "c-m", pay: null, billAmount: null, could: [], choose: { holders, chosen: "b-dex" } };
    const everyone = async () => ({ ok: true as const, people: [{ ...person("c-m", "Mickey Mouse", "b-431"), needs: [chosen] }], nobody: [], funds: [] });
    for (const [takesMickey, shown] of [[true, ["Dexter claims this bill."]], [false, []]] as const) {
      const { books, asked } = booksTaking((id) => takesMickey && id === "b-431");
      const v = await readEveryone({ ...books, everyone } as unknown as typeof books, admin, { name: "Daisy Duck", timeZone: "Asia/Kolkata" }, new Date("2026-12-25T06:30:00Z"));
      expect(asked.sort()).toEqual(["PickWhoClaims:b-431", "PickWhoClaims:b-dex"]);
      const rows = v!.people.flatMap((p) => p.chosen);
      expect(rows.map((r) => r.text.at(-1))).toEqual(shown);
      expect(rows.map((r) => r.choose?.chosen)).toEqual(shown.map(() => "b-dex"));
    }
  });

  it("'It's a different bill' only where Books' dry-run takes it (never confirmed); said already: no dry-run, a line instead", async () => {
    const { books, asked } = booksTaking(() => true, (id) => (id === 41 ? true : id === 42 ? false : "throws"), [doc(41), doc(42), doc(43), doc(44, { adding: true })]);
    const v = await readEveryone(books, admin, { name: "Daisy Duck", timeZone: "Asia/Kolkata" }, new Date("2026-12-25T06:30:00Z"));
    expect(v!.nobody.map((d) => [d.different, d.adding])).toEqual([[41, false], [null, false], [null, false], [null, true]]);
    expect(asked.filter((a) => a.startsWith("different")).sort()).toEqual(["different:41:false", "different:42:false", "different:43:false"]);
  });
});
