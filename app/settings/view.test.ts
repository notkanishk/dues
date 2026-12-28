import { describe, expect, it } from "vitest";
import { plain as said } from "@/app/_home/words";
import { alsoLines, type SettingsView } from "./view";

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
