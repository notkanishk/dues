// The Fund sheet's sample claim (SPEC fund preview 29 Dec §3, §8.1): fixed, fictional, every mail variable doing something.
import { describe, expect, it } from "vitest";
import { formatRupees } from "@/src/money/money";
import { build, fillMail } from "./claims";
import { sampleClaim } from "./sample";

const every = "{claimant} {claim_name} {total} | {total_in_words} | {bill_count} | {date_range} | {purpose}\n{breakdown}";

describe("sampleClaim", () => {
  it("{Month}{n} names it 2026/November1; the mail fills every variable from the §3 bills; total ₹3,811.00", () => {
    const { claim, profile } = sampleClaim("{Month}{n}");
    expect(claim.claimName).toBe("2026/November1");
    expect(profile).toEqual({ fullName: "Goofy Goof", employeeCode: "MS-1932", designation: "Research Scholar" });
    const filled = fillMail({ to: [], cc: [], subject: "", body: every }, { claimant: profile.fullName, claimName: claim.claimName, lines: claim.lines });
    expect(filled).toMatchObject({
      ok: true,
      mail: {
        body:
          "Goofy Goof 2026/November1 ₹3,811.00 | Three Thousand Eight Hundred Eleven Rupees Only | 3 | 3–12 Nov 2026 | Robotics club\n" +
          "Bill 1 – Solder wire and flux.\n\nBills 2–3 – Servo motors, Auto to hardware market (no bill) – for Robotics club.",
      },
    });
    const pkg = build(claim, { mail: null, fileNamePattern: null }, profile);
    expect(pkg.ok && formatRupees(pkg.total)).toBe("₹3,811.00");
  });

  it("a pattern Dues can't fill still names it 2026/November1; an event's pattern is used as it is", () => {
    expect(sampleClaim("{Day}").claim.claimName).toBe("2026/November1");
    expect(sampleClaim("Duckburg trip").claim.claimName).toBe("2026/Duckburg trip");
  });
});
