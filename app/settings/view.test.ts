import { describe, expect, it } from "vitest";
import { plain as said } from "@/app/_home/words";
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
