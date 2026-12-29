// The Fund sheet's sample claim (SPEC fund preview 29 Dec §3): fixed, fictional, never stored; every mail variable does
// something. Pure, so the sheet fills its mail on the client and the server fills its form from the same bills.
import { parseRupees } from "@/src/money/money";
import { type ClaimantProfile, type ClaimLine, claimName, type PackageClaim } from "./claims";

const PROFILE: ClaimantProfile = { fullName: "Goofy Goof", employeeCode: "MS-1932", designation: "Research Scholar" };
const line = (n: number, over: Partial<ClaimLine>): ClaimLine => ({
  billId: `sample-${n}`,
  kind: "invoice",
  what: "",
  amount: parseRupees("0")!,
  remark: null,
  billNo: null,
  billDate: null,
  paidOn: null,
  purpose: null,
  vendor: "Duckburg Components",
  person: null,
  fileName: null,
  ...over,
});
const LINES: readonly ClaimLine[] = [
  line(1, { what: "Solder wire and flux", amount: parseRupees("1180")!, billNo: "DC-0457", billDate: "2026-11-03", paidOn: "2026-11-03" }),
  line(2, { what: "Servo motors", amount: parseRupees("2450.50")!, billNo: "DC-0471", billDate: "2026-11-12", paidOn: "2026-11-12", purpose: "Robotics club" }),
  line(3, { kind: "no_bill", what: "Auto to hardware market", amount: parseRupees("180")!, remark: "No bill (cash)", paidOn: "2026-11-14", purpose: "Robotics club", vendor: null }),
];

/** The sample, named by the fund's claim-name pattern on 20 Nov 2026 with no other names; 2026/November1 if the pattern is refused. */
export function sampleClaim(pattern: string): { readonly claim: PackageClaim; readonly profile: ClaimantProfile } {
  const named = claimName({ pattern, zone: "Asia/Kolkata", builtAt: new Date("2026-11-20T06:30:00Z"), submittedOnce: false, previous: null, others: [] });
  return { claim: { claimName: named.ok ? named.name : "2026/November1", lines: LINES }, profile: PROFILE };
}
