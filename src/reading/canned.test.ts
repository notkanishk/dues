import { describe, expect, it } from "vitest";
import { canned } from "./canned";
import { RawExtraction, type ExtractResult } from "./extractor";

// The canned Extractor: the second Adapter, for tests of whatever calls the port.
describe("canned Extractor", () => {
  const page = { images: [new TextEncoder().encode("fake jpeg")], schema: RawExtraction };

  it("answers each read with the next result it was given, then repeats the last", async () => {
    const read: ExtractResult = {
      status: "read",
      extraction: {
        invoices: [{
          kind: "receipt", vendor_name: "Dexter's Lab Supplies", vendor_gstin: null, bill_number: "DL-9",
          bill_number_label: "Receipt #", bill_date: "01/12/2026", bill_date_label: "Date", grand_total: "99.00", grand_total_label: "Total",
        }],
      },
    };
    const reader = canned({ status: "unavailable", reason: "transient" }, read);
    expect(await reader.extract(page)).toEqual({ status: "unavailable", reason: "transient" });
    expect(await reader.extract(page)).toEqual(read);
    expect(await reader.extract(page)).toEqual(read);
  });
});
