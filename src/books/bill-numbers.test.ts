import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BILL_NO_IGNORED, type BillSeen, billSeller, compareBills, maySameSeller, normaliseBillNo, SUFFIXES, sameShipment, type Seller } from "./bill-numbers";

// duplicate-guard "Block rules", "Warn rules", "No match": every example in the spec, invented shops and numbers.
// A seller given as a string is its name only.
const bill = (billNo: string | null, paise: number, seller: string | Seller | null = null): BillSeen => ({ billNo, paise, seller: typeof seller === "string" ? { vendor: seller } : seller });
const DUCKBURG = "Duckburg Components";
const GIZMO = "Gizmo Parts Bazaar";

describe("normaliseBillNo", () => {
  it.each([
    ["INV/24-25/0173", "inv24250173"],
    ["inv 24-25-0173", "inv24250173"],
    ["SI_0042", "si0042"],
    ["#A.17", "a17"],
    ["INV\u201024\u201125\u20130173", "inv24250173"], // hyphen, non-breaking hyphen, en dash
    ["SI\u20120042\u20140\u2015", "si00420"], // figure dash, em dash, horizontal bar
    ["SI\u00a00042\u202f\ufeff\t", "si0042"], // no-break space, narrow no-break space, BOM, tab
  ])("%s → %s: case, spaces, - / . _ # and the dashes U+2010 to U+2015 are ignored", (raw, normal) => expect(normaliseBillNo(raw)).toBe(normal));

  // The bills_on_claim_number constraint must ignore exactly what normaliseBillNo does, in the number and the seller.
  it("the bills_on_claim_number constraint as migration 0045 last made it ignores the same characters as normaliseBillNo, and every space \\s matches", () => {
    const sql = readFileSync(new URL("../../drizzle/0045_bill_shares.sql", import.meta.url), "utf8");
    const create = sql.slice(sql.indexOf(`ADD CONSTRAINT "bills_on_claim_number"`));
    const classes = [...create.matchAll(/regexp_replace\("(?:bills"\.")?(\w+)", '\[(.*?)\]'/g)].map((m) => [m[1], m[2]]);
    expect(classes).toEqual(["bill_no", "gstin", "vendor", "gstin", "vendor", "bill_no"].map((column) => [column, BILL_NO_IGNORED]));
    // A vendor of company-form words only is unknown there too: the same SUFFIXES, and spaces among the separators left.
    const words = [...create.matchAll(/'\\m\((.*?)\)\\M'/g)].map((m) => m[1]);
    expect(words).toEqual([[...SUFFIXES].join("|"), [...SUFFIXES].join("|")]);
    const rest = [...create.matchAll(/~ '\[\^(.*?)\]'/g)].map((m) => m[1]);
    expect(rest).toEqual([`\\x20-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e${BILL_NO_IGNORED}`, `\\x20-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e${BILL_NO_IGNORED}`]);
    const spaces = Array.from({ length: 0x10000 }, (_, c) => String.fromCharCode(c)).filter((c) => /\s/.test(c));
    expect(spaces.filter((c) => normaliseBillNo(`A${c}B`) !== "ab")).toEqual([]);
  });
});

describe("compareBills", () => {
  it.each<[string, BillSeen, BillSeen, "block" | "warn" | "none"]>([
    // Block rules
    ["Same number and amount, against a Ledger line (seller unknown)", bill("SI-0042", 118000), bill("SI-0042", 118000), "block"],
    ["Separators and case ignored, same seller", bill("INV/24-25/0173", 118000, DUCKBURG), bill("inv 24-25-0173", 118000, DUCKBURG), "block"],
    ["Same seller written in another case", bill("SI-0042", 118000, DUCKBURG), bill("SI-0042", 118000, " duckburg components"), "block"],
    // "The seller is the same (by GSTIN or name)": either matching is the same seller; a fact unknown on one side proves nothing.
    ["Same GSTIN, two names", bill("SI-0042", 118000, { gstin: "29AAACD1234F1Z5", vendor: DUCKBURG }), bill("SI-0042", 118000, { gstin: "29aaacd1234f1z5", vendor: "Duckburg Traders" }), "block"],
    ["GSTIN on one, same name on both", bill("SI-0042", 118000, { gstin: "29AAACD1234F1Z5", vendor: DUCKBURG }), bill("SI-0042", 118000, DUCKBURG), "block"],
    ["Two GSTINs, same name", bill("SI-0042", 118000, { gstin: "29AAACD1234F1Z5", vendor: DUCKBURG }), bill("SI-0042", 118000, { gstin: "27AAACG5678K1Z2", vendor: DUCKBURG }), "block"],
    ["GSTIN only on one, name only on the other: unknown, may be one", bill("SI-0042", 118000, { gstin: "29AAACD1234F1Z5" }), bill("SI-0042", 118000, GIZMO), "block"],
    ["Same number, same seller, different amount: warned instead", bill("SI-0042", 118000, DUCKBURG), bill("SI-0042", 120000, DUCKBURG), "warn"],
    // Warn rules
    ["Leading zeros", bill("SI-0042", 118000), bill("SI-42", 118000), "warn"],
    ["OCR look-alikes", bill("B0O8", 50000), bill("B008", 50000), "warn"],
    ["Leading zeros after a look-alike letter (INV)", bill("INV0042", 118000), bill("INV42", 118000), "warn"],
    ["Leading zeros after a look-alike letter (SI)", bill("SI0042", 118000), bill("SI42", 118000), "warn"],
    // A look-alike letter in front of the zeros it reads as (owner, 10 Dec 2026: every pair that warned at 7472ea8 still does).
    ["I read as 1 before zeros", bill("I0042", 118000), bill("10042", 118000), "warn"],
    ["S read as 5 before zeros", bill("S005", 118000), bill("5005", 118000), "warn"],
    ["B read as 8 before zeros", bill("B008", 118000), bill("8008", 118000), "warn"],
    ["Z read as 2 before zeros", bill("Z0010", 118000), bill("20010", 118000), "warn"],
    ["Short number from two shops, same amount", bill("12", 10000, DUCKBURG), bill("12", 10000, GIZMO), "warn"],
    ["Short number, 3 characters, sellers unknown: never a block", bill("A-12", 10000), bill("a12", 10000), "warn"],
    ["Revised invoice: same seller and number, amounts differ", bill("INV-2201", 45000, DUCKBURG), bill("INV-2201", 40000, DUCKBURG), "warn"],
    // Owner (10 Dec 2026): two known sellers, same number and amount, 4+ characters.
    ["Same number and amount from two known sellers", bill("SI-0042", 118000, DUCKBURG), bill("SI-0042", 118000, GIZMO), "warn"],
    ["Two GSTINs and two names, all known and different", bill("SI-0042", 118000, { gstin: "29AAACD1234F1Z5", vendor: DUCKBURG }), bill("SI-0042", 118000, { gstin: "27AAACG5678K1Z2", vendor: GIZMO }), "warn"],
    ["Two GSTINs known and different, names unknown", bill("SI-0042", 118000, { gstin: "29AAACD1234F1Z5" }), bill("SI-0042", 118000, { gstin: "27AAACG5678K1Z2" }), "warn"],
    // No match
    ["Another financial year", bill("17/24-25", 118000), bill("17/25-26", 118000), "none"],
    ["Different known sellers, numbers differing by leading zeros", bill("SI-0042", 118000, DUCKBURG), bill("SI-42", 118000, GIZMO), "none"],
    ["The same pair from one seller is warned about", bill("SI-0042", 118000, DUCKBURG), bill("SI-42", 118000, DUCKBURG), "warn"],
    ["Different numbers", bill("SI-0042", 118000), bill("SI-0043", 118000), "none"],
    // O is read as 0 only where it touches a digit and no letter (owner, 10 Dec 2026): a real O beside a letter stays one.
    ["A real O after P", bill("PO-1", 118000), bill("P-1", 118000), "none"],
    ["A real O after S", bill("SO42", 118000), bill("S42", 118000), "none"],
    ["A real O after INV", bill("INVO5", 118000), bill("INV5", 118000), "none"],
    ["No number on either side: no number rule applies", bill(null, 118000), bill("SI-0042", 118000), "none"],
    ["An empty number is no number", bill("", 118000), bill("", 118000), "none"],
    ["A number of separators only is no number", bill(" - / ", 118000), bill("#", 118000), "none"],
  ])("%s → %s", (_, a, b, expected) => {
    expect(compareBills(a, b)).toBe(expected);
    expect(compareBills(b, a)).toBe(expected); // symmetric
  });
  // A "warn" becomes a Possible duplicate item, and the ±7-day rule covers Bills with no number: duplicates.test.ts.
});

// duplicate-guard "Same Amazon shipment": the rule alone. No Amazon pick stores an order or shipment yet, so nothing calls it.
describe("sameShipment: an Amazon order and shipment already tracked", () => {
  const ORDER = "402-1234567-7654321";
  it.each([
    ["the same order and shipment", { order: ORDER, shipment: "1" }, { order: ORDER, shipment: "1" }, true],
    ["case, spaces and separators aside", { order: ORDER, shipment: "SHP-1" }, { order: " 402 1234567 7654321 ", shipment: "shp1" }, true],
    ["another shipment of the order", { order: ORDER, shipment: "1" }, { order: ORDER, shipment: "2" }, false],
    ["another order", { order: ORDER, shipment: "1" }, { order: "402-1234567-7654322", shipment: "1" }, false],
    ["a shipment unknown on one side", { order: ORDER, shipment: null }, { order: ORDER, shipment: "1" }, false],
    ["shipments unknown on both sides", { order: ORDER, shipment: null }, { order: ORDER, shipment: null }, false],
    ["an order unknown on either side", { order: null, shipment: "1" }, { order: null, shipment: "1" }, false],
    ["an order of separators only", { order: "-", shipment: "1" }, { order: "/", shipment: "1" }, false],
  ])("%s → block %s", (_, a, b, block) => {
    expect(sameShipment(a, b)).toBe(block);
    expect(sameShipment(b, a)).toBe(block);
  });
});

// task 2.13b-seller: the seller the bills_on_claim_number constraint reads (migration 0038), a looser backstop than the guard.
describe("billSeller", () => {
  it.each([
    [{ gstin: "29AAACD1234F1Z5", vendor: "Duckburg Components" }, "29aaacd1234f1z5"], // the GSTIN first
    [{ gstin: " - ", vendor: "Duckburg Components" }, "duckburgcomponents"], // a GSTIN of separators only is none
    [{ gstin: null, vendor: " Duckburg  COMPONENTS\u00a0" }, "duckburgcomponents"], // read as a Bill number is
    [{ vendor: "  " }, null], // unknown
    [{}, null],
    [{ vendor: "Pvt Ltd" }, null], // company-form words only: unknown (owner A2, 14 Dec 2026)
    [{ vendor: "The Company" }, null],
    [{ vendor: "& Co." }, null],
    [{ gstin: "29AAACD1234F1Z5", vendor: "LLP" }, "29aaacd1234f1z5"],
    [{ vendor: "Agrabah Pvt Ltd" }, "agrabahpvtltd"], // a real name keeps its company-form words
  ])("%o → %s", (bill, seller) => expect(billSeller(bill)).toBe(seller));
});

// owner A2, 14 Dec 2026: a name of company-form words only (SUFFIXES) is no name; a real name is compared as before.
describe("maySameSeller", () => {
  it.each<[string, Seller, Seller, boolean]>([
    ["a company-form-only name beside a real one", { vendor: "Private Limited" }, { vendor: "Agrabah Pvt Ltd" }, true],
    ["two company-form-only names", { vendor: "Pvt Ltd" }, { vendor: "LLP" }, true],
    ["a company-form-only name beside a different GSTIN", { gstin: "29AAACD1234F1Z5", vendor: "Pvt Ltd" }, { gstin: "27AAACG5678K1Z2", vendor: "Agrabah Pvt Ltd" }, false],
    ["one real name, case and spacing aside", { vendor: "Agrabah Pvt Ltd" }, { vendor: "agrabah pvt. ltd" }, true],
    ["a real name with and without its company-form words", { vendor: "Agrabah Pvt Ltd" }, { vendor: "Agrabah" }, false],
    ["two real names", { vendor: "Agrabah Pvt Ltd" }, { vendor: "Agrabah Traders Pvt Ltd" }, false],
  ])("%s", (_, a, b, same) => {
    expect(maySameSeller(a, b)).toBe(same);
    expect(maySameSeller(b, a)).toBe(same);
  });
});

// design D5: the guard may be stricter than the backstop, never looser. Whatever the constraint refuses (sellers whose
// billSeller is the same, or unknown on either side), compareBills blocks too.
it("compareBills blocks every pair of sellers the bills_on_claim_number constraint would refuse", () => {
  const facts = [null, "29AAACD1234F1Z5", "27AAACG5678K1Z2", " "];
  const names = [null, DUCKBURG, GIZMO, " duckburg COMPONENTS", "Pvt Ltd", "Agrabah Pvt Ltd"];
  const sellers = facts.flatMap((gstin) => names.map((vendor): Seller => ({ gstin, vendor })));
  for (const a of sellers)
    for (const b of sellers) {
      const [sa, sb] = [billSeller(a), billSeller(b)];
      if (!sa || !sb || sa === sb) expect(compareBills(bill("SI-0042", 118000, a), bill("SI-0042", 118000, b)), JSON.stringify([a, b])).toBe("block");
    }
});
