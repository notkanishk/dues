import { describe, expect, it } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ActResult, BillReview, FieldKey, ReviewBill, ReviewCommand } from "./bill-review";
import { FIELD_KEYS, parseCommand } from "./bill-review";
import { emWidth, fixtureAddress, fixtureLock, fixtureReview } from "./fixture";
import { primaryInfo } from "@/app/bills/review/text";
import { stops } from "./state";

// Spec test 3: the contract suite. Written over a BillReview and a way to start fresh and to lock a Bill, so slice B
// runs this file against the store adapter.
type Subject = { review: BillReview; fresh(actor: Actor, batch?: "pages", sim?: string, bill?: string): void; lock(actor: Actor, ref: string): void };
const fixture: Subject = {
  review: fixtureReview,
  fresh: (actor, batch, sim, bill) => fixtureAddress(actor, { reset: true, batch, sim, bill }),
  lock: (actor, ref) => fixtureLock(actor, ref),
};

let n = 0;
contract("fixture", fixture);

function contract(name: string, s: Subject) {
  async function start(batch?: "pages", sim?: string, onBench?: string) {
    const actor: Actor = { claimantId: `contract-${n++}`, roles: ["claimant"], via: "session" };
    s.fresh(actor, batch, sim, onBench);
    const { visit, bills } = await s.review.load(actor);
    const state = new Map(bills.map((b) => [b.ref, b]));
    const bill = (ref: string) => state.get(ref)!;
    async function act(cmd: Record<string, unknown> & { type: string; ref?: string }): Promise<ActResult> {
      const full = (cmd.type === "undo-last" ? { visit, ...cmd } : { visit, version: bill(cmd.ref!)?.version ?? 1, ...cmd }) as ReviewCommand;
      const r = await s.review.act(actor, full);
      for (const b of r.bills) state.set(b.ref, b);
      return r;
    }
    const ok = async (cmd: Parameters<typeof act>[0]) => {
      const r = await act(cmd);
      if (!r.ok) throw new Error(`${cmd.type} refused: ${JSON.stringify(r.refusal)}`);
      return r;
    };
    return { actor, visit, bill, act, ok, all: () => [...state.values()] };
  }
  const fields = (b: ReviewBill) => JSON.stringify(b.fields);

  describe(`BillReview contract: ${name}`, () => {
    it("rule 1: set and mark on a confirmed Bill reopen it; the primary reads Confirm again", async () => {
      for (const cmd of [
        { type: "set", ref: "B-431", field: "date", value: "2026-11-15", from: "typed" },
        { type: "set", ref: "B-431", field: "billNo", value: "DC/26-27/01847", from: "page", at: { page: 1, rect: [76, 10.9, 12, 1.6] } },
        { type: "mark", ref: "B-431", field: "total", at: { page: 1, rect: [70, 50, 20, 8] } },
      ]) {
        const t = await start();
        await t.ok({ type: "confirm-bill", ref: "B-431" });
        expect(t.bill("B-431").confirmed).toBe(true);
        await t.ok(cmd);
        const b = t.bill("B-431");
        expect([b.confirmed, b.reopened]).toEqual([false, true]);
        expect(primaryInfo(b, { bills: t.all() }, { focus: "confirm", locating: null, done: false }).label).toBe("Confirm again · ₹18,643.42");
      }
    });
    it("rule 1: keeping the reader's value (confirm-field) does not reopen", async () => {
      const t = await start();
      await t.ok({ type: "confirm-bill", ref: "B-431" });
      await t.ok({ type: "confirm-field", ref: "B-431", field: "total" });
      expect(t.bill("B-431").confirmed).toBe(true);
    });
    it("pick takes a candidate and confirms the field", async () => {
      const t = await start();
      const r = await t.ok({ type: "pick", ref: "B-432", field: "date", choice: 2 });
      expect(t.bill("B-432").fields.date).toMatchObject({ value: "2026-06-11", confirmed: true, candidates: null, state: "located" });
      expect(r.step?.entry).toEqual({ kind: "field-confirm", field: "date", ref: "B-432" });
      expect((await t.act({ type: "pick", ref: "B-432", field: "date", choice: 1 })).ok).toBe(false); // no candidates left
    });
    it("rule 2: undo-confirm restores the values as before the confirm; refused on a locked Bill", async () => {
      const t = await start();
      const before = fields(t.bill("B-431"));
      await t.ok({ type: "confirm-bill", ref: "B-431" });
      expect(fields(t.bill("B-431"))).not.toBe(before);
      const r = await t.ok({ type: "undo-confirm", ref: "B-431" });
      expect(fields(t.bill("B-431"))).toBe(before);
      expect(t.bill("B-431").confirmed).toBe(false);
      expect(r.step?.entry.kind).toBe("reopen");
      await t.ok({ type: "confirm-bill", ref: "B-431" });
      s.lock(t.actor, "B-431");
      const refused = await t.act({ type: "undo-confirm", ref: "B-431" });
      expect(refused).toMatchObject({ ok: false, refusal: { why: "locked" } });
      expect(refused.bills[0].confirmed).toBe(true);
    });
    it("rule 3: every command kind answers with its step; before equals the Bill as it was", async () => {
      const t = await start();
      const cmds = [
        { type: "pick", ref: "B-432", field: "date", choice: 1 },
        { type: "absent", ref: "B-432", field: "gstin" },
        { type: "confirm-field", ref: "B-432", field: "total" },
        { type: "set", ref: "B-432", field: "billNo", value: "1483", from: "typed" },
        { type: "mark", ref: "B-432", field: "total", at: { page: 1, rect: [60, 60, 20, 5] } },
        { type: "set", ref: "B-432", field: "vendor", value: "Townsville Hardware & Tools", from: "page", at: { page: 1, rect: [18, 9.8, 54, 3.8] } },
        { type: "confirm-bill", ref: "B-432" },
        { type: "undo-confirm", ref: "B-432" },
      ];
      const kinds = [];
      for (const cmd of cmds) {
        const was = t.bill("B-432");
        const r = await t.ok(cmd);
        expect(r.step!.bills[0].before).toEqual({ ref: was.ref, fields: was.fields, confirmed: was.confirmed, reopened: was.reopened, reason: was.reason });
        const now = t.bill("B-432");
        expect(r.step!.bills[0].after).toEqual({ ref: now.ref, fields: now.fields, confirmed: now.confirmed, reopened: now.reopened, reason: now.reason });
        kinds.push(r.step!.entry.kind);
      }
      expect(kinds).toEqual(["field-confirm", "absent", "field-confirm", "edit", "mark", "from-page", "bill-confirm", "reopen"]);
    });
    it("rule 3: undo-last restores one step, then three newest first, all or none", async () => {
      const t = await start();
      const s0 = fields(t.bill("B-432"));
      await t.ok({ type: "pick", ref: "B-432", field: "date", choice: 1 });
      const s1 = fields(t.bill("B-432"));
      await t.ok({ type: "set", ref: "B-432", field: "billNo", value: "1483", from: "typed" });
      const s2 = t.bill("B-432");
      await t.ok({ type: "confirm-bill", ref: "B-432" });
      await t.ok({ type: "confirm-bill", ref: "B-431" });
      const one = await t.ok({ type: "undo-last", steps: 1 });
      expect(one.undone).toEqual([{ kind: "bill-confirm", field: null, ref: "B-431" }]);
      expect(t.bill("B-431").confirmed).toBe(false);
      expect(t.bill("B-432")).toMatchObject({ confirmed: true });
      const tooMany = await t.act({ type: "undo-last", steps: 4 });
      expect(tooMany).toMatchObject({ ok: false, refusal: { why: "nothing-to-undo" } });
      expect(t.bill("B-432").confirmed).toBe(true); // changed nothing
      const three = await t.ok({ type: "undo-last", steps: 3 });
      expect(three.undone!.map((e) => e.kind)).toEqual(["bill-confirm", "edit", "field-confirm"]);
      expect(fields(t.bill("B-432"))).toBe(s0);
      expect(s1).not.toBe(s0);
      expect(s2.fields.billNo.value).toBe("1483");
      expect(three.step).toBeUndefined();
    });
    it("undo-last is refused stale when a Bill changed since its step, and locked on a locked Bill", async () => {
      const t = await start();
      await t.ok({ type: "confirm-bill", ref: "B-431" });
      // the same Claimant, another visit, changes the Bill
      const other = await s.review.load(t.actor);
      await s.review.act(t.actor, { type: "undo-confirm", ref: "B-431", version: t.bill("B-431").version, visit: other.visit });
      expect(await t.act({ type: "undo-last", steps: 1 })).toMatchObject({ ok: false, refusal: { why: "stale" } });
      const u = await start();
      await u.ok({ type: "confirm-bill", ref: "B-431" });
      s.lock(u.actor, "B-431");
      expect(await u.act({ type: "undo-last", steps: 1 })).toMatchObject({ ok: false, refusal: { why: "locked" } });
    });
    it("a visit's steps are its own; a re-load with the visit keeps them", async () => {
      const t = await start();
      await t.ok({ type: "confirm-bill", ref: "B-431" });
      const other = await s.review.load(t.actor);
      expect(await s.review.act(t.actor, { type: "undo-last", visit: other.visit, steps: 1 })).toMatchObject({ ok: false, refusal: { why: "nothing-to-undo" } });
      const again = await s.review.load(t.actor, t.visit);
      expect(again.visit).toBe(t.visit);
      expect((await t.act({ type: "undo-last", steps: 1 })).ok).toBe(true);
    });
    it("Run: a set from the page and a mark on page 3 of B-437 keep page 3; a page the Bill does not have is invalid", async () => {
      const t = await start("pages");
      const v = t.bill("B-437").fields.total.value!;
      await t.ok({ type: "set", ref: "B-437", field: "total", value: v, from: "page", at: { page: 3, rect: [77, 38.2, 15, 2.2] } });
      expect(t.bill("B-437").fields.total.box?.page).toBe(3);
      await t.ok({ type: "mark", ref: "B-437", field: "date", at: { page: 3, rect: [10, 10, 10, 3] } });
      expect(t.bill("B-437").fields.date.box?.page).toBe(3);
      expect(await t.act({ type: "mark", ref: "B-437", field: "date", at: { page: 4, rect: [10, 10, 10, 3] } })).toMatchObject({ ok: false, refusal: { why: "invalid", field: "date" } });
    });
    it("confirm-bill is refused unseen when a page's preview failed, or there is none", async () => {
      const t = await start("pages", "noPage2", "B-436");
      expect(await t.act({ type: "confirm-bill", ref: "B-436" })).toMatchObject({ ok: false, refusal: { why: "unseen" } });
      const u = await start(undefined, "noPreview", "B-431");
      expect(await u.act({ type: "confirm-bill", ref: "B-431" })).toMatchObject({ ok: false, refusal: { why: "unseen" } });
    });
    it("confirm-bill is refused with stops, while reading, and stale with the recorded Bill", async () => {
      const t = await start();
      expect(await t.act({ type: "confirm-bill", ref: "B-433" })).toMatchObject({ ok: false, refusal: { why: "stops", count: 2 } });
      const u = await start(undefined, "reading", "B-431");
      expect(await u.act({ type: "confirm-bill", ref: "B-431" })).toMatchObject({ ok: false, refusal: { why: "reading" } });
      const w = await start();
      const stale = await s.review.act(w.actor, { type: "confirm-bill", ref: "B-431", version: 0, visit: w.visit });
      expect(stale).toMatchObject({ ok: false, refusal: { why: "stale" } });
      expect(stale.bills[0].ref).toBe("B-431");
      expect(await w.act({ type: "confirm-bill", ref: "B-999" })).toMatchObject({ ok: false, refusal: { why: "gone" } });
    });
    it("S4: a confirm with no reason is refused by the seam; the reason clears it, trimmed", async () => {
      const t = await start(); // B-433: ₹1,150.00 not found on the page, paid ₹1,180.00
      await t.ok({ type: "confirm-field", ref: "B-433", field: "total" });
      await t.ok({ type: "confirm-field", ref: "B-433", field: "date" });
      expect(await t.act({ type: "confirm-bill", ref: "B-433" })).toMatchObject({ ok: false, refusal: { why: "reason" } });
      const r = await t.ok({ type: "reason", ref: "B-433", reason: "  Photocopies added at the counter " });
      expect(r.step?.entry).toEqual({ kind: "reason", field: null, ref: "B-433" });
      expect(t.bill("B-433").reason).toBe("Photocopies added at the counter");
      expect(t.bill("B-433").fields.total.confirmed).toBe(true); // a reason never confirms a total, and never unconfirms one
      await t.ok({ type: "confirm-bill", ref: "B-433" });
      expect(t.bill("B-433").confirmed).toBe(true);
    });
    it("S4: a reason never confirms a total: the not-found stop stands after it", async () => {
      const t = await start();
      await t.ok({ type: "reason", ref: "B-433", reason: "Photocopies" });
      expect(await t.act({ type: "confirm-bill", ref: "B-433" })).toMatchObject({ ok: false, refusal: { why: "stops", count: 2 } });
    });
    it("S4: a blank or over-long reason does not parse; a Bill not paid more takes none", async () => {
      const t = await start();
      for (const reason of ["", "   ", "x".repeat(81), 7]) expect(await t.act({ type: "reason", ref: "B-433", reason })).toMatchObject({ ok: false, refusal: { why: "malformed" } });
      expect(await t.act({ type: "reason", ref: "B-431", reason: "Night fare" })).toMatchObject({ ok: false, refusal: { why: "invalid", field: "total" } });
      expect(t.bill("B-433").reason).toBeNull();
    });
    it("S4: editing the reason of a confirmed Bill reopens it; undo brings the old reason and the confirm back", async () => {
      const t = await start();
      await t.ok({ type: "confirm-field", ref: "B-433", field: "total" });
      await t.ok({ type: "confirm-field", ref: "B-433", field: "date" });
      await t.ok({ type: "reason", ref: "B-433", reason: "Photocopies" });
      await t.ok({ type: "confirm-bill", ref: "B-433" });
      await t.ok({ type: "reason", ref: "B-433", reason: "Photocopies and binding" });
      expect([t.bill("B-433").confirmed, t.bill("B-433").reopened]).toEqual([false, true]);
      await t.ok({ type: "undo-last", steps: 1 });
      expect([t.bill("B-433").reason, t.bill("B-433").confirmed]).toEqual(["Photocopies", true]);
    });
    it("absent on a required field is invalid; a bad value is invalid and changes nothing", async () => {
      const t = await start();
      expect(await t.act({ type: "absent", ref: "B-432", field: "total" })).toMatchObject({ ok: false, refusal: { why: "invalid", field: "total" } });
      const was = fields(t.bill("B-431"));
      expect(await t.act({ type: "set", ref: "B-431", field: "date", value: "2026-02-31", from: "typed" })).toMatchObject({ ok: false, refusal: { why: "invalid" } });
      expect(await t.act({ type: "set", ref: "B-431", field: "gstin", value: "GSTIN:", from: "page", at: { page: 1, rect: [8, 11.4, 4, 2] } })).toMatchObject({ ok: false, refusal: { why: "invalid" } });
      expect(fields(t.bill("B-431"))).toBe(was);
    });
    it("an invalid refusal says whether a value or an action was refused", async () => {
      const t = await start();
      expect(await t.act({ type: "set", ref: "B-431", field: "date", value: "2026-02-31", from: "typed" })).toMatchObject({ refusal: { why: "invalid", field: "date", what: "value" } });
      expect(await t.act({ type: "absent", ref: "B-432", field: "total" })).toMatchObject({ refusal: { why: "invalid", field: "total", what: "action" } });
      expect(await t.act({ type: "mark", ref: "B-431", field: "total", at: { page: 9, rect: [10, 10, 10, 3] } })).toMatchObject({ refusal: { why: "invalid", what: "action" } });
      expect(await t.act({ type: "confirm-field", ref: "B-432", field: "date" })).toMatchObject({ refusal: { why: "invalid", what: "action" } });
      expect(await t.act({ type: "pick", ref: "B-432", field: "date", choice: 9 })).toMatchObject({ refusal: { why: "invalid", what: "action" } });
    });
    it("a malformed command is refused as malformed and touches no prototype", async () => {
      const t = await start();
      const was = fields(t.bill("B-431"));
      const bad: Record<string, unknown>[] = [
        { type: "set", ref: "B-431", field: "__proto__", value: "x", from: "typed" },
        { type: "set", ref: "B-431", field: "constructor", value: "x", from: "typed" },
        { type: "mark", ref: "B-431", field: "__proto__", at: { page: 1, rect: [1, 1, 1, 1] } },
        { type: "confirm-field", ref: "B-431", field: "toString" },
        { type: "drop-table", ref: "B-431" },
        { type: "set", ref: "B-431", field: "total", value: "12.00", from: "typed" }, // a total is Money, not text
        { type: "set", ref: "B-431", field: "date", value: { paise: 1, currency: "INR" }, from: "typed" },
        { type: "set", ref: "B-431", field: "vendor", value: "x", from: "page", at: { page: "1", rect: [1, 1, 1, 1] } },
        { type: "pick", ref: "B-432", field: "date", choice: "1" },
        { type: "confirm-bill", ref: 431 },
        { type: "undo-last", steps: 1.5 },
      ];
      for (const cmd of bad) {
        const r = await t.act(cmd as Parameters<typeof t.act>[0]);
        expect(r, JSON.stringify(cmd)).toEqual({ ok: false, refusal: { why: "malformed" }, bills: [] });
      }
      const probe = {} as Record<string, unknown>;
      expect([probe.value, probe.confirmed, probe.box, probe.marked]).toEqual([undefined, undefined, undefined, undefined]);
      expect(fields(t.bill("B-431"))).toBe(was);
    });
    it("a typed total found on the page is boxed there; one that is not keeps the printed box and differs", async () => {
      const t = await start();
      await t.ok({ type: "set", ref: "B-431", field: "total", value: { paise: 499800, currency: "INR" }, from: "typed" });
      expect(t.bill("B-431").fields.total).toMatchObject({ state: "located", differs: false });
      const u = await start();
      await u.ok({ type: "set", ref: "B-431", field: "total", value: { paise: 100, currency: "INR" }, from: "typed" });
      expect(u.bill("B-431").fields.total).toMatchObject({ state: "unlocated", differs: true, box: null, printedBox: { page: 1 } });
    });
    it("couldn't read: unconfirmed fields read as missing until typed", async () => {
      const t = await start(undefined, "failed", "B-431");
      const b = t.bill("B-431");
      expect(b.reading).toBe("failed");
      expect(FIELD_KEYS.every((k: FieldKey) => b.fields[k].state === "missing" && b.fields[k].value === null)).toBe(true);
      expect(stops(b, { bills: t.all() })).toEqual(["total", "date", "billNo", "vendor"]);
    });
  });
}

describe("parseCommand", () => {
  it("rebuilds a good command from its own keys and drops the rest", () => {
    const sent = JSON.parse('{"type":"confirm-field","ref":"B-431","version":2,"visit":"v","field":"date","extra":1,"__proto__":{"polluted":true}}');
    const cmd = parseCommand(sent);
    expect(cmd).toEqual({ type: "confirm-field", ref: "B-431", version: 2, visit: "v", field: "date" });
    expect(Object.getPrototypeOf(cmd)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it.each([
    ["an own __proto__ field", JSON.parse('{"type":"absent","ref":"B","version":1,"visit":"v","field":"__proto__"}')],
    ["an inherited kind", { __proto__: { type: "confirm-bill" }, ref: "B", version: 1, visit: "v" }],
    ["a version that is not a whole number", { type: "confirm-bill", ref: "B", version: "1", visit: "v" }],
    ["no visit", { type: "undo-last", steps: 1 }],
    ["a rect of three", { type: "mark", ref: "B", version: 1, visit: "v", field: "total", at: { page: 1, rect: [1, 1, 1] } }],
    ["a rect with NaN", { type: "mark", ref: "B", version: 1, visit: "v", field: "total", at: { page: 1, rect: [1, 1, 1, Number.NaN] } }],
    ["a total in dollars", { type: "set", ref: "B", version: 1, visit: "v", field: "total", value: { paise: 1, currency: "USD" }, from: "typed" }],
    ["a page set with no place", { type: "set", ref: "B", version: 1, visit: "v", field: "vendor", value: "x", from: "page" }],
    ["not an object", "confirm-bill"],
    ["a rect with a hole", { type: "mark", ref: "B", version: 1, visit: "v", field: "total", at: { page: 1, rect: (() => { const r = [1, 1, 1, 1]; delete r[1]; return r; })() } }],
    ["an overlong ref", { type: "confirm-bill", ref: "B".repeat(65), version: 1, visit: "v" }],
    ["an overlong visit", { type: "undo-last", visit: "v".repeat(65), steps: 1 }],
    ["an overlong value", { type: "set", ref: "B", version: 1, visit: "v", field: "vendor", value: "x".repeat(201), from: "typed" }],
  ])("refuses %s", (_, x) => expect(parseCommand(x)).toBeNull());
});

describe("the fixture's data", () => {
  it("names no real tax registration and no host other than example.edu", async () => {
    const actor: Actor = { claimantId: "data", roles: [], via: "session" };
    const all: ReviewBill[] = [];
    for (const batch of [undefined, "pages"] as const) {
      fixtureAddress(actor, { reset: true, batch });
      all.push(...(await fixtureReview.load(actor)).bills);
    }
    const text = JSON.stringify(all.map((b) => ({ ...b, pages: b.pages?.map((p) => ({ ...p, src: decodeURIComponent(p.src ?? "") })) })));
    const gstins = text.match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]\b/g) ?? [];
    expect(gstins.length).toBeGreaterThan(0);
    expect(gstins.every((g) => g.startsWith("00"))).toBe(true);
    const hosts = [...text.matchAll(/https?:\/\/([^/"\s]+)/g)].map((m) => m[1]).filter((h) => h !== "www.w3.org");
    expect(hosts.every((h) => h.endsWith("example.edu"))).toBe(true);
  });
});

describe("the fixture's long batch", () => {
  it("?batch=many has twelve Bills, each its own ref and Expense, so the phone's marks row has to scroll", async () => {
    const actor: Actor = { claimantId: "many", roles: [], via: "session" };
    fixtureAddress(actor, { reset: true, batch: "many" });
    const bills = (await fixtureReview.load(actor)).bills;
    expect(bills).toHaveLength(12);
    expect(new Set(bills.map((b) => b.ref)).size).toBe(12);
    expect(bills.slice(7).map((b) => `${b.ref} ${b.expenseRef}`)).toEqual(["B-438 E-219", "B-439 E-220", "B-440 E-221", "B-441 E-222", "B-442 E-223"]);
  });
});

describe("the fixture's printed pages", () => {
  async function pages(batch?: "pages") {
    const actor: Actor = { claimantId: `pages-lettering-${batch ?? "five"}`, roles: ["claimant"], via: "session" };
    fixtureAddress(actor, { reset: true, batch });
    return (await fixtureReview.load(actor)).bills.flatMap((b) => (b.pages ?? []).filter((p) => p.src).map((p) => ({ b, p, svg: decodeURIComponent(p.src!.replace("data:image/svg+xml,", "")) })));
  }
  it("letter in the comp's page face at its own size, never stretched or squeezed to a set width; the amount in words is upright", async () => {
    const [{ svg }] = await pages();
    expect(svg).not.toMatch(/textLength|lengthAdjust/);
    expect(svg).toMatch(/font-family="Inter, ui-sans-serif, system-ui, sans-serif"/);
    expect(/<text [^>]*>Rupees Eighteen[^<]*<\/text>/.exec(svg)![0]).not.toContain("italic");
  });
  it("every word's text fits its rectangle, and every field's box is a word's rectangle, so a box holds its value", async () => {
    for (const { b, p, svg } of [...(await pages()), ...(await pages("pages"))]) {
      if (!p.words) continue;
      const texts = [...svg.matchAll(/<text ([^>]*)>/g)].map((m) => m[1]).filter((a) => a.includes('font-family="Inter'));
      expect(texts.length).toBe(p.words.length);
      p.words.forEach((w, i) => {
        const attr = (k: string) => Number(new RegExp(`${k}="([\\d.]+)"`).exec(texts[i])![1]);
        expect(attr("x")).toBeCloseTo((w.rect[0] / 100) * p.width, 1);
        expect(emWidth(w.text, texts[i].includes('font-weight="700"')) * attr("font-size")).toBeLessThanOrEqual((w.rect[2] / 100) * p.width + 0.5);
      });
      for (const f of Object.values(b.fields))
        for (const place of [f.box, ...(f.candidates ?? []).map((c) => c.box)])
          if (place?.page === p.number) expect(p.words.some((w) => w.rect.join() === place.rect.join()), `${b.ref} ${place.rect}`).toBe(true);
    }
  });
});
