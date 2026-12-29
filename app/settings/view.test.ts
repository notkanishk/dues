import { describe, expect, it } from "vitest";
import { plain as said } from "@/app/_home/words";
import { readSettings } from "./load";
import { alsoLines, type SettingsView, settingsView } from "./view";

// The starting-method line, by the engine's rule before and after (verify 28 Dec: adding the first Cash said nothing).
describe("adding the first Cash says new payments now start with it", () => {
  const v = { funds: [], trips: { rows: [] }, methods: { rows: [{ id: "m-1", label: "HDFC card" }] } } as unknown as SettingsView;
  const plain = (lines: ReturnType<typeof alsoLines>) => lines.map(said);
  it("says it once the method exists", () => {
    const events = [{ type: "PaymentMethodCreated", paymentMethodId: "m-2", label: "Cash" }] as never;
    expect(plain(alsoLines(v, events, "past"))).toContain("New payments now start with Cash.");
  });
  it("says nothing for another method", () => {
    const events = [{ type: "PaymentMethodCreated", paymentMethodId: "m-2", label: "SBI card" }] as never;
    expect(plain(alsoLines(v, events, "past"))).not.toContain("New payments now start with SBI card.");
  });
});

// SPEC fund preview §2: what the sheet needs at load, the person's own newest claim of each fund and its name pattern.
describe("a fund row's last claim and name pattern", () => {
  const fund = (id: string, claimNamePattern: string | null) =>
    ({ id, name: id, notes: null, sharing: "team", archived: false, hidden: false, advance: null, mayEditTeam: true, teamVersion: { mail: null, whatForHint: null }, effective: { mail: null, claimNamePattern }, teamUpdated: false }) as never;
  const claim = (id: string, fundId: string, claimantId: string, name: string | null) => ({ id, fundId, claimantId, name }) as never;
  const rows = settingsView({
    profile: { name: "Dexter", fullName: "Dexter Lab", employeeCode: "", designation: "", timeZone: "Asia/Kolkata", nudgeAt: "09:00" },
    claimantId: "me",
    funds: [fund("f-1", null), fund("f-2", "{Month} trip"), fund("f-3", null)],
    purposes: [],
    prompt: { funds: [], paymentMethods: [], preselectedFundId: null } as never,
    claims: [claim("c-1", "f-1", "me", "2026/November1"), claim("c-2", "f-1", "me", null), claim("c-3", "f-2", "someone-else", "2026/November1"), claim("c-4", "f-1", "someone-else", "2026/December1")],
    now: new Date("2026-11-20T10:00:00Z"),
  }).funds;
  it("the newest own claim (ids oldest first), unnamed as null; none of another person's; the default pattern when the fund has none", () => {
    expect(rows.map((f) => [f.lastClaim, f.namePattern])).toEqual([
      [{ name: null }, "{Month}{n}"],
      [null, "{Month} trip"],
      [null, "{Month}{n}"],
    ]);
  });
});

// r2 fix 5: a refused claims read leaves Settings loading; each fund's switch says its claims went unchecked.
describe("Settings when the claims can't be read", () => {
  it("loads the rest, and every fund's last claim is unchecked", async () => {
    const fund = { id: "f-1", name: "Makerspace", notes: null, sharing: "team", archived: false, hidden: false, advance: null, mayEditTeam: true, teamVersion: { mail: null, whatForHint: null }, effective: { mail: null, claimNamePattern: null }, teamUpdated: false };
    const books = {
      funds: async () => ({ ok: true, funds: [fund] }),
      purposes: async () => ({ ok: true, purposes: [] }),
      prompt: async () => ({ ok: true, funds: [], paymentMethods: [], preselectedFundId: null }),
      claims: async () => ({ ok: false, reason: "not_found" }),
    } as never;
    const profile = async () => ({ name: "Dexter", fullName: "Dexter Lab", employeeCode: "", designation: "", timeZone: "Asia/Kolkata", nudgeAt: "09:00" });
    const v = await readSettings({ books, profiles: { profile } as never }, { claimantId: "me", roles: ["claimant"], via: "session" });
    expect(v.funds.map((f) => [f.name, f.lastClaim])).toEqual([["Makerspace", "unchecked"]]);
  });
});

// #131 review: an editor who also holds an own copy is offered the team's again (it is what their claims use).
describe("an own copy of the mail", () => {
  const fund = (mayEditTeam: boolean, myVersion: object | null) => ({ id: "f-1", name: "Makerspace", notes: null, sharing: "team", archived: false, hidden: false, advance: null, mayEditTeam, myVersion, teamVersion: { mail: null, whatForHint: null }, effective: { mail: null, claimNamePattern: null }, teamUpdated: false });
  const mineOf = async (f: object) => {
    const books = {
      funds: async () => ({ ok: true, funds: [f] }),
      purposes: async () => ({ ok: true, purposes: [] }),
      prompt: async () => ({ ok: true, funds: [], paymentMethods: [], preselectedFundId: null }),
      claims: async () => ({ ok: true, claims: [] }),
    } as never;
    const profile = async () => ({ name: "Dexter", fullName: "Dexter Lab", employeeCode: "", designation: "", timeZone: "Asia/Kolkata", nudgeAt: "09:00" });
    const row = (await readSettings({ books, profiles: { profile } as never }, { claimantId: "me", roles: ["claimant"], via: "session" })).funds[0]!;
    return [row.mine, row.ownMail];
  };
  it("is said for an editor and for anyone else who holds one, never without one", async () => {
    const mail = { to: ["accounts@example.test"], cc: [], subject: "Claim {claim_name}", body: "Hi" };
    expect(await mineOf(fund(true, { mail }))).toEqual([true, true]);
    expect(await mineOf(fund(false, { mail }))).toEqual([true, true]);
    // a copy holding only a hint: offered the team's again, but its claims still use the team's mail
    expect(await mineOf(fund(true, { whatForHint: "Which club?" }))).toEqual([true, false]);
    expect(await mineOf(fund(true, null))).toEqual([false, false]);
  });
});
