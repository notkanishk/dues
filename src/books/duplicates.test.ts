import { describe, expect, it } from "vitest";
import { type Held, heldTwice, heldTwiceAmong, type Incoming, pairKey, possibleDuplicates, type Seen, similarVendor } from "./duplicates";

// The duplicate guard's warn rules, pure (duplicate-guard "Warn rules", "Resolving a warning"): Bills and Ledger lines in,
// one warning per Bill it concerns out. One spec scenario per test; invented shops, ids in time order (UUIDv7-like).
const MICKEY = "00000000-0000-7000-8000-00000000000a";
const DONALD = "00000000-0000-7000-8000-00000000000b";
const bill = (id: string, s: Partial<Seen> = {}): Seen => ({
  id,
  kind: "bill",
  claimantId: MICKEY,
  expenseId: `e-${id}`,
  of: id,
  billNo: null,
  paise: 45000,
  date: "2026-12-01",
  vendor: "Gizmo Parts Bazaar",
  ...s,
});
const ledger = (id: string, s: Partial<Seen> = {}): Seen => ({ ...bill(id), kind: "ledger", expenseId: null, of: null, vendor: null, ...s });
const none = new Set<string>();

describe("Warn rules: the ±7-day rule", () => {
  it("Inside the window: an Informal bill of ₹450.00 and an open Bill of ₹450.00 from a similar vendor 6 days apart warn", () => {
    const informal = bill("b-2", { date: "2026-12-07", vendor: "Gizmo Parts Bazaar Pvt Ltd" });
    expect(possibleDuplicates([bill("b-1"), informal], none)).toEqual([{ billId: "b-2", claimantId: MICKEY, otherId: "b-1", otherClaimantId: MICKEY }]);
  });

  it("Separator-only number: a Bill numbered \"-\" of ₹450.00 and an open Bill with no number of ₹450.00, 6 days apart, warn by the ±7-day rule", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2", { billNo: "-", date: "2026-12-07" })], none)).toHaveLength(1);
  });

  it("Outside the window: the two 8 days apart raise nothing", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2", { date: "2026-12-09" })], none)).toEqual([]);
  });

  it("7 days apart is still inside the window", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2", { date: "2026-11-24" })], none)).toHaveLength(1);
  });

  it("another amount raises nothing", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2", { paise: 45001 })], none)).toEqual([]);
  });

  it("two vendors that are not similar raise nothing", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2", { vendor: "Duckburg Components" })], none)).toEqual([]);
  });

  it("Ledger covered: a Payment proof meeting a Ledger line by amount, date and vendor (its Bill's) warns, on the Bill", () => {
    const proof = bill("b-2", { date: "2026-12-04" });
    expect(possibleDuplicates([ledger("l-1", { billNo: "SI-0042", claimantId: DONALD, vendor: "Gizmo Parts Bazaar" }), proof], none)).toEqual([
      { billId: "b-2", claimantId: MICKEY, otherId: "l-1", otherClaimantId: DONALD },
    ]);
  });

  it("an unknown vendor is not similar: a Ledger line with no vendor, or a Bill with none, raises nothing", () => {
    expect(possibleDuplicates([ledger("l-1", { claimantId: DONALD }), bill("b-2")], none)).toEqual([]);
    expect(possibleDuplicates([bill("b-1", { claimantId: DONALD }), bill("b-2", { vendor: null })], none)).toEqual([]);
  });

  it("a Bill never warns against the Ledger line of another Bill of its own Expense", () => {
    expect(possibleDuplicates([ledger("l-1", { expenseId: "e-1", of: "b-0", vendor: "Gizmo Parts Bazaar" }), bill("b-2", { expenseId: "e-1" })], none)).toEqual([]);
  });

  it("a Bill numbered on both sides is left to the number rules, never the window", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-0042" }), bill("b-2", { billNo: "SI-0077" })], none)).toEqual([]);
  });
});

describe("Warn rules: the number rules", () => {
  it("Leading zeros: SI-0042 meeting SI-42 raises Possible duplicate", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-0042" }), bill("b-2", { billNo: "SI-42", date: "2026-03-01" })], none)).toHaveLength(1);
  });

  it("Revised invoice: the same number with another amount raises Possible duplicate", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "INV/24-25/0173" }), bill("b-2", { billNo: "INV/24-25/0173", paise: 118000 })], none)).toHaveLength(1);
  });

  it("Revised invoice needs the same seller: the same number from two known, not-similar vendors raises nothing", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "INV/24-25/0173" }), bill("b-2", { billNo: "INV/24-25/0173", paise: 118000, vendor: "Duckburg Components" })], none)).toEqual([]);
  });

  // task 2.13b-seller: a Bill's stored seller (GSTIN and name) speaks before its Expense's vendor.
  it("Same number and amount from two known sellers on the Bills, under one payee: Possible duplicate, as the guard no longer blocks", () => {
    const [a, b] = [bill("b-1", { billNo: "SI-0042", seller: { vendor: "Duckburg Components" } }), bill("b-2", { billNo: "SI-0042", seller: { vendor: "Gizmo Parts Bazaar" } })];
    expect(possibleDuplicates([a, b], none)).toHaveLength(1);
    expect(possibleDuplicates([a, { ...b, seller: { vendor: "duckburg components" } }], none)).toEqual([]); // one seller: the guard blocks it
  });

  it("Leading zeros from stored sellers of similar names (Pvt Ltd dropped) still raise Possible duplicate", () => {
    const a = bill("b-1", { billNo: "SI-0042", seller: { vendor: "Duckburg Components" } });
    expect(possibleDuplicates([a, bill("b-2", { billNo: "SI-42", seller: { vendor: "Duckburg Components Pvt Ltd" } })], none)).toHaveLength(1);
  });

  it("A seller known by GSTIN only and one known by name only may be one: leading zeros still raise Possible duplicate", () => {
    const a = bill("b-1", { billNo: "SI-0042", seller: { gstin: "29AAACD1234F1Z5" }, vendor: "Duckburg Components" });
    expect(possibleDuplicates([a, bill("b-2", { billNo: "SI-42", seller: { vendor: "Gizmo Parts Bazaar" } })], none)).toHaveLength(1);
  });

  it("An unknown seller may be the same seller: number warns still fire when a vendor is unknown", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "INV/24-25/0173", vendor: null }), bill("b-2", { billNo: "INV/24-25/0173", paise: 118000 })], none)).toHaveLength(1);
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-0042", vendor: null }), bill("b-2", { billNo: "SI-42", vendor: null })], none)).toHaveLength(1);
  });

  it("number warns reach imported history (Ledger lines with no vendor): leading zeros and a revised invoice", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-42", paise: 118000, vendor: "Duckburg Components" }), ledger("l-1", { billNo: "SI-0042", paise: 118000 })], none)).toHaveLength(1);
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-0042", paise: 120000, vendor: "Duckburg Components" }), ledger("l-1", { billNo: "SI-0042", paise: 118000 })], none)).toHaveLength(1);
  });

  it("Same number and amount from two known sellers (not similar) raises Possible duplicate", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-0042", paise: 118000, vendor: "Duckburg Components" }), bill("b-2", { billNo: "SI-0042", paise: 118000 })], none)).toHaveLength(1);
  });

  it("Short number: two bills numbered 12, both ₹100.00, raise Possible duplicate", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "12", paise: 10000 }), bill("b-2", { billNo: "12", paise: 10000, vendor: "Duckburg Components" })], none)).toHaveLength(1);
  });

  it("A real O stays a letter: PO-1 meeting P-1 raises nothing", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "PO-1" }), bill("b-2", { billNo: "P-1" })], none)).toEqual([]);
  });

  it("Another financial year: 17/24-25 meeting 17/25-26 raises nothing", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "17/24-25" }), bill("b-2", { billNo: "17/25-26" })], none)).toEqual([]);
  });

  it("a block (same number and amount, 4+ characters) is no warning: it refuses where the check runs", () => {
    expect(possibleDuplicates([bill("b-1", { billNo: "SI-0042" }), ledger("l-1", { billNo: "si 0042" })], none)).toEqual([]);
  });
});

describe("Who a warning is about", () => {
  it("the warnings come out in one order (by Bill, then what it meets), whatever order the rows were read in", () => {
    const rows = [bill("b-3"), bill("b-1"), bill("b-2")];
    const want = [
      { billId: "b-2", claimantId: MICKEY, otherId: "b-1", otherClaimantId: MICKEY },
      { billId: "b-3", claimantId: MICKEY, otherId: "b-1", otherClaimantId: MICKEY },
      { billId: "b-3", claimantId: MICKEY, otherId: "b-2", otherClaimantId: MICKEY },
    ];
    expect(possibleDuplicates(rows, none)).toEqual(want);
    expect(possibleDuplicates([...rows].reverse(), none)).toEqual(want);
  });

  it("two Bills of one Claimant warn once, on the newer", () => {
    expect(possibleDuplicates([bill("b-2"), bill("b-1")], none)).toEqual([{ billId: "b-2", claimantId: MICKEY, otherId: "b-1", otherClaimantId: MICKEY }]);
  });

  it("two Claimants' Bills warn each Claimant on their own Bill", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2", { claimantId: DONALD })], none)).toEqual([
      { billId: "b-1", claimantId: MICKEY, otherId: "b-2", otherClaimantId: DONALD },
      { billId: "b-2", claimantId: DONALD, otherId: "b-1", otherClaimantId: MICKEY },
    ]);
  });

  it("two Ledger lines never warn: history is nobody's to resolve", () => {
    expect(possibleDuplicates([ledger("l-1"), ledger("l-2")], none)).toEqual([]);
  });

  it("two Bills of one Expense never warn (an Order's deliveries)", () => {
    expect(possibleDuplicates([bill("b-1", { expenseId: "e-1" }), bill("b-2", { expenseId: "e-1" })], none)).toEqual([]);
  });

  it("a Bill and its own Ledger line never warn", () => {
    expect(possibleDuplicates([bill("b-1"), ledger("l-1", { of: "b-1" })], none)).toEqual([]);
  });
});

describe("Resolving a warning", () => {
  it("Different remembered: a pair resolved as different never warns again, whichever way round it was named", () => {
    expect(possibleDuplicates([bill("b-1"), bill("b-2")], new Set([pairKey("b-2", "b-1")]))).toEqual([]);
  });

  it("Other pairs unaffected: a third item matching one of the pair raises a new warning for the new pair", () => {
    const warnings = possibleDuplicates([bill("b-1"), bill("b-2"), bill("b-3", { date: "2026-12-02" })], new Set([pairKey("b-1", "b-2")]));
    expect(warnings).toEqual([
      { billId: "b-3", claimantId: MICKEY, otherId: "b-1", otherClaimantId: MICKEY },
      { billId: "b-3", claimantId: MICKEY, otherId: "b-2", otherClaimantId: MICKEY },
    ]);
  });
});

describe("similarVendor (proposed rule, for the owner to confirm)", () => {
  it("the same name once case, punctuation and Pvt Ltd or & Co are dropped", () => {
    expect(similarVendor("Duckburg Components Pvt. Ltd.", "duckburg components")).toBe(true);
    expect(similarVendor("Gizmo & Co", "GIZMO")).toBe(true);
  });

  it("one name containing the other, 4 or more characters", () => {
    expect(similarVendor("Gizmo Parts Bazaar", "Gizmo Parts")).toBe(true);
    expect(similarVendor("Gizmo Parts Bazaar", "Giz")).toBe(false);
  });

  it("unknown on either side is not similar (needs two known vendors)", () => {
    expect(similarVendor(null, "Gizmo Parts Bazaar")).toBe(false);
    expect(similarVendor("Pvt Ltd", "Gizmo Parts Bazaar")).toBe(false);
  });

  it("two different names are not similar", () => {
    expect(similarVendor("Duckburg Components", "Gizmo Parts Bazaar")).toBe(false);
  });
});

// heldTwiceAmong finds by index what heldTwice finds by scanning every row: the same Bills, in the rows' order.
describe("heldTwiceAmong holds twice exactly the rows heldTwice does", () => {
  const held = (id: string, s: Partial<Held> = {}): Held => ({ id, claimantId: DONALD, billNo: null, paise: 45000, seller: null, checksum: null, ...s });
  const rows: Held[] = [
    held("h-file-other-amount", { paise: 99000, checksum: "sum-a" }),
    held("h-mickey-own-file", { claimantId: MICKEY, checksum: "sum-a" }),
    held("h-unnumbered"),
    held("h-empty-sum", { checksum: "" }),
    held("h-gizmo", { billNo: "GPB-1042", seller: { vendor: "Gizmo Parts Bazaar" } }),
    held("h-duckburg", { billNo: "GPB-1042", seller: { vendor: "Duckburg Components" } }),
    held("h-file-gizmo", { billNo: "GPB-1042", seller: { vendor: "Gizmo Parts Bazaar" }, checksum: "sum-a" }),
  ];
  const mickey = (s: Partial<Incoming>): Incoming => ({ claimantId: MICKEY, billNo: null, paise: 45000, seller: null, checksum: null, ...s });
  it.each<[string, Incoming, string[]]>([
    ["same file, another amount: held twice", mickey({ paise: 12000, checksum: "sum-a" }), ["h-file-other-amount", "h-file-gizmo"]],
    ["same amount, no number: nothing", mickey({}), []],
    ["the same Claimant's own file is not held twice, only another Claimant's", { ...mickey({ checksum: "sum-a" }), claimantId: DONALD }, ["h-mickey-own-file"]],
    ["an empty checksum matches no file", mickey({ checksum: "" }), []],
    ["the same id is never held twice with itself", { ...rows[0]!, claimantId: MICKEY }, ["h-file-gizmo"]],
    ["numbered, same amount, same seller: block", mickey({ billNo: "GPB-1042", seller: { vendor: "Gizmo Parts Bazaar" } }), ["h-gizmo", "h-file-gizmo"]],
    ["numbered, same amount, another known seller: no block", mickey({ billNo: "GPB-1042", seller: { vendor: "Sprocket Supply" } }), []],
  ])("%s", (_, bill, ids) => {
    const found = heldTwiceAmong(rows)(bill);
    expect(found.map((r) => r.id)).toEqual(ids);
    expect(found).toEqual(rows.filter((b) => heldTwice(bill, b)));
  });
});
