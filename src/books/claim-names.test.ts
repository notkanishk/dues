// decideClaimName's `expected` (NameClaim{name}): the name the package was built under, checked against the name the rule
// gives now. Pure: no database.
import { describe, expect, it } from "vitest";
import { decideClaimName, type NameSlice } from "./claim-names";

const at = new Date("2026-11-20T10:00:00.000Z");
const slice = (over: Partial<NameSlice> = {}): NameSlice => ({
  claim: { id: "c1", claimantId: "mickey", status: "draft", name: null, nameMonth: null, submittedOn: null },
  pattern: "{Month}{n}",
  zone: "Asia/Kolkata",
  others: [],
  ...over,
});

describe("decideClaimName's expected name", () => {
  it("stores the name when it is the one built under; refuses name_moved when the rule now gives another", () => {
    expect(decideClaimName(slice({ expected: "2026/November1" }), at)).toMatchObject({ ok: true, events: [{ type: "ClaimNamed", name: "2026/November1" }] });
    expect(decideClaimName(slice({ expected: "2026/November1", others: [{ name: "2026/November1", month: "2026-11" }] }), at)).toEqual({ ok: false, reason: "name_moved" });
  });
  it("with none expected, names as the rule says", () => {
    expect(decideClaimName(slice({ others: [{ name: "2026/November1", month: "2026-11" }] }), at)).toMatchObject({ ok: true, events: [{ name: "2026/November2" }] });
  });
});
