import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { createClaimants } from "@/src/claimants/claimants";
import { db, pool } from "@/src/db/index";
import { claimants as claimantRows } from "@/src/db/schema";
import { plain } from "../_shared/words";
import { act } from "./act";
import { readSettings } from "./load";

// Settings spec (28 Dec) through Settings' one action, against a real Postgres: one act test per section, and own only.
// Fresh cartoon people in every test.
const NOW = new Date("2026-12-28T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const profiles = createClaimants({
  db,
  config: { appOrigin: "http://127.0.0.1:3000", secure: false, oidc: null, sessionKey: "0123456789abcdef".repeat(4) },
  now: () => NOW,
  fetch: async () => {
    throw new Error("never called");
  },
});
const deps = { books, profiles };
const named = async (name: string, roles: Actor["roles"] = ["claimant"]): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles, via: "session" };
  await db.insert(claimantRows).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const said = (r: Awaited<ReturnType<typeof act>>) => (r.ok ? r.lines.map(plain) : [`refused: ${r.said}`]);
/** Preview, then Go ahead with the preview's fingerprint and one key: what a person's two presses send. */
const goAhead = async (actor: Actor, commands: unknown[]) => {
  const key = randomUUID();
  const first = await act(deps, actor, commands, undefined, key);
  if (!first.ok || first.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(first)}`);
  const done = await act(deps, actor, commands, first.fingerprint, key);
  return { preview: first.lines.map(plain), done };
};
const view = (actor: Actor) => readSettings(deps, actor, NOW);

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("Paid with", () => {
  it("adds, renames and stops using a method; stopping the one Cash preselects says so before Go ahead", async () => {
    const mickey = await named("Mickey");
    const added = await goAhead(mickey, [{ type: "CreatePaymentMethod", label: "Cash" }]);
    expect(added.preview).toEqual(["New payments start with Cash."]); // the first Cash starts new payments (verify 28 Dec)
    expect(said(added.done)).toEqual(["Added Cash.", "New payments now start with Cash.", "Nothing for you to do."]);
    const card = await goAhead(mickey, [{ type: "CreatePaymentMethod", label: "HDFC card" }]);
    expect(card.done.ok).toBe(true);
    const [cash] = (await view(mickey)).methods.rows;
    expect((await view(mickey)).methods.rows.map((m) => m.label)).toEqual(["Cash", "HDFC card"]);

    const renamed = await goAhead(mickey, [{ type: "EditPaymentMethod", paymentMethodId: cash!.id, label: "cash" }]);
    expect(said(renamed.done)).toEqual(["Renamed Cash to cash.", "Nothing for you to do."]);

    const stop = await goAhead(mickey, [{ type: "ArchivePaymentMethod", paymentMethodId: cash!.id }]);
    expect(stop.preview).toEqual(["Past payments keep cash.", "New payments can't choose it. To use it again, add it again.", "New payments stop starting with cash."]);
    expect(said(stop.done)).toEqual(["Stopped using cash.", "New payments no longer start with cash.", "Past payments keep it. Nothing for you to do."]);
    expect((await view(mickey)).methods.rows.map((m) => m.label)).toEqual(["HDFC card"]);
  });

  it("refuses a blank name with true words under the field, and another person's method as not found; nothing changes", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter", ["claimant", "admin"])];
    expect(await act(deps, mickey, [{ type: "CreatePaymentMethod", label: "  " }])).toEqual({ ok: false, said: "Give it a name.", field: "label" });
    await goAhead(mickey, [{ type: "CreatePaymentMethod", label: "Cash" }]);
    const [cash] = (await view(mickey)).methods.rows;
    // own only: even an admin's Settings never reaches another person's method (owner question 3)
    const theirs = await act(deps, dexter, [{ type: "ArchivePaymentMethod", paymentMethodId: cash!.id }]);
    expect(theirs).toEqual({ ok: false, said: "Dues can't find that any more. Nothing changed." });
    expect((await view(dexter)).methods.rows).toEqual([]);
    expect((await view(mickey)).methods.rows.map((m) => m.label)).toEqual(["Cash"]);
  });
});

describe("Paid with: a retry, and the method new payments start with (brief r2)", () => {
  /** Go ahead whose answer was lost, then the same press again: the same command, fingerprint and key. */
  const retried = async (actor: Actor, commands: unknown[]) => {
    const key = randomUUID();
    const first = await act(deps, actor, commands, undefined, key);
    if (!first.ok || first.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(first)}`);
    const done = await act(deps, actor, commands, first.fingerprint, key);
    const again = await act(deps, actor, commands, first.fingerprint, key);
    return { preview: first.lines.map(plain), done: said(done), again: said(again) };
  };
  const method = async (actor: Actor, label: string) => {
    await goAhead(actor, [{ type: "CreatePaymentMethod", label }]);
    return (await view(actor)).methods.rows.findLast((m) => m.label === label)!.id;
  };

  it("item 2: a retried Stop using says what it did, not \"can't find that\"", async () => {
    const mickey = await named("Mickey");
    const card = await method(mickey, "HDFC card");
    const r = await retried(mickey, [{ type: "ArchivePaymentMethod", paymentMethodId: card }]);
    expect(r.again).toEqual(r.done);
    expect(r.again[0]).toBe("Stopped using HDFC card.");
  });

  it("item 1: a retry replays, whatever order the stored command's keys come back in", async () => {
    const mickey = await named("Mickey");
    const card = await method(mickey, "HDFC card");
    const renamed = await retried(mickey, [{ type: "EditPaymentMethod", paymentMethodId: card, label: "Petty" }]);
    expect(renamed.done[0]).toBe("Renamed HDFC card to Petty.");
    expect(renamed.again).toEqual(renamed.done);
    // the database gives {type, total, fundId} back for {type, fundId, total}
    const fundId = (await view(mickey)).funds[0]!.id;
    const advance = await retried(mickey, [{ type: "SetAdvance", fundId, total: { paise: 5_000_000, currency: "INR" } }]);
    expect(advance.done[0]).toMatch(/^Turned on your .+ advance: ₹50,000\.00\.$/);
    expect(advance.again).toEqual(advance.done);
  });

  it("item 4: renaming a method to Cash makes it the one new payments start with, and says so first", async () => {
    const mickey = await named("Mickey");
    const petty = await method(mickey, "Petty");
    const r = await goAhead(mickey, [{ type: "EditPaymentMethod", paymentMethodId: petty, label: "Cash" }]);
    expect(r.preview).toEqual(["New payments start with Cash."]);
    expect(said(r.done)).toEqual(["Renamed Petty to Cash.", "New payments now start with Cash.", "Nothing for you to do."]);
  });

  it("item 4: renaming or stopping the oldest Cash while another Cash is left says nothing about starting", async () => {
    const mickey = await named("Mickey");
    const oldest = await method(mickey, "Cash");
    await method(mickey, "Cash");
    const renamed = await goAhead(mickey, [{ type: "EditPaymentMethod", paymentMethodId: oldest, label: "Petty" }]);
    expect(renamed.preview).toEqual([]);
    const other = (await view(mickey)).methods.rows.find((m) => m.label === "Cash")!.id;
    await goAhead(mickey, [{ type: "EditPaymentMethod", paymentMethodId: oldest, label: "Cash" }]);
    const stop = await goAhead(mickey, [{ type: "ArchivePaymentMethod", paymentMethodId: other }]);
    expect(stop.preview).toEqual(["Past payments keep Cash.", "New payments can't choose it. To use it again, add it again."]);
  });
});

describe("Claim from", () => {
  const MAKERSPACE = "00000000-0000-7000-8000-000000000001";
  it("adds a fund, turns its advance on, makes it first and hides it, each change beyond it said before Go ahead", async () => {
    const mickey = await named("Mickey");
    const added = await goAhead(mickey, [{ type: "CreateFund", name: "Robotics club", notes: null }]);
    expect(said(added.done)).toEqual(["Added Robotics club. Only you can claim from it.", "Choose it under Claim from on your next payment."]);
    const club = (await view(mickey)).funds.find((f) => f.name === "Robotics club")!;
    expect(club).toMatchObject({ team: false, mayEdit: true, line: "Only you" });

    const on = await goAhead(mickey, [{ type: "SetAdvance", fundId: club.id, total: { paise: 5_000_000, currency: "INR" } }]);
    expect(on.preview).toEqual(["Home shows your Robotics club advance and what is left."]);
    expect(said(on.done)).toEqual(["Turned on your Robotics club advance: ₹50,000.00.", "See it on Home."]);

    const first = await goAhead(mickey, [{ type: "OrderFunds", fundIds: [club.id, ...(await view(mickey)).funds.filter((f) => f.id !== club.id).map((f) => f.id)] }]);
    expect(first.preview).toEqual(["New payments go to Robotics club unless you choose another."]);
    expect(said(first.done)).toEqual(["Robotics club is now first.", "New payments now go to Robotics club unless you choose another.", "Nothing for you to do."]);
    expect((await view(mickey)).funds[0]).toMatchObject({ name: "Robotics club", line: "Only you, first on new payments, advance ₹50,000.00" });

    const hide = await goAhead(mickey, [{ type: "HideFund", fundId: club.id, hidden: true }]);
    expect(hide.preview).toEqual(["Robotics club leaves your Claim from choices.", expect.stringMatching(/^New payments go to .+ unless you choose another\.$/)]);
    expect(said(hide.done)[0]).toBe("Hid Robotics club from your payments.");
  });

  it("refuses Stop using to someone who may not edit a team fund, and another person's private fund even to an admin", async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter", ["claimant", "admin"])];
    expect(await act(deps, mickey, [{ type: "ArchiveFund", fundId: MAKERSPACE }])).toEqual({ ok: false, said: "Only the person who added it, or an admin, can change that. Nothing changed." });
    await goAhead(mickey, [{ type: "CreateFund", name: "Robotics club", notes: null }]);
    const club = (await view(mickey)).funds.find((f) => f.name === "Robotics club")!;
    expect(await act(deps, dexter, [{ type: "EditFund", fundId: club.id, name: "Dexter's lab" }])).toEqual({ ok: false, said: "Dues can't find that any more. Nothing changed." });
    expect((await view(dexter)).funds.some((f) => f.id === club.id)).toBe(false);
    expect((await view(mickey)).funds.find((f) => f.id === club.id)?.name).toBe("Robotics club");
  });
});

describe("Trips and events", () => {
  it("adds a trip on the first fund, which new payments then go to, and ends it with what that changes said first", async () => {
    const mickey = await named("Mickey");
    const { trips } = await view(mickey);
    const fundId = trips.funds[0]!.id;
    const added = await goAhead(mickey, [{ type: "CreatePurpose", name: "Goa trip", fundId }]);
    expect(said(added.done)).toEqual(["Added Goa trip.", "New payments go to it until you end it."]);
    const second = await goAhead(mickey, [{ type: "CreatePurpose", name: "Beach day", fundId }]);
    expect(said(second.done)).toEqual(["Added Beach day.", "Choose it on your next payment."]);
    const rows = (await view(mickey)).trips.rows;
    expect(rows.map((t) => t.name)).toEqual(["Beach day", "Goa trip"]); // alphabetical
    const goa = rows.find((t) => t.name === "Goa trip")!;
    const end = await goAhead(mickey, [{ type: "EndPurpose", purposeId: goa.id }]);
    expect(end.preview).toEqual(["New payments stop going to Goa trip.", "Its payments keep it.", "New payments go to Beach day unless you choose another."]);
    expect(said(end.done)).toEqual(["Ended Goa trip.", "New payments now go to Beach day unless you choose another.", "Its payments keep it. Nothing for you to do."]);
    expect((await view(mickey)).trips.rows.map((t) => t.name)).toEqual(["Beach day"]);
  });
});

describe("You", () => {
  it("saves only what changed, says what the claim form still needs, and refuses a long name or an unknown zone under the field", async () => {
    const mickey = await named("Mickey");
    const saved = await act(deps, mickey, { type: "UpdateProfile", fullName: "Mickey Mouse", timeZone: "europe/london" });
    expect(said(saved)).toEqual(["Saved your details.", "Add your employee code and designation when you have it."]);
    expect((await view(mickey)).you).toMatchObject({ fullName: "Mickey Mouse", employeeCode: "", timeZone: "Europe/London", time: "6:30\u00a0am" });
    expect(await act(deps, mickey, { type: "UpdateProfile", designation: "x".repeat(121) })).toEqual({ ok: false, said: "Keep it under 120 characters.", field: "designation" });
    expect(await act(deps, mickey, { type: "UpdateProfile", timeZone: "Mars/Olympus" })).toEqual({ ok: false, said: "Choose a time zone from the list, like Asia/Kolkata.", field: "timeZone" });
    const done = await act(deps, mickey, { type: "UpdateProfile", employeeCode: "MM-1928", designation: "Mouse" });
    expect(said(done)).toEqual(["Saved your details.", "Your claim form has everything it needs. Nothing for you to do."]);
  });
});
