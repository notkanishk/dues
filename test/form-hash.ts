// Prints the SHA-256 of a filled Claim form .docx; src/claims/form.test.ts runs it under several TZ values.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { build } from "@/src/claims/claims";
import { fillForm } from "@/src/claims/form";
import { parseRupees } from "@/src/money/money";

const amount = parseRupees("180.00")!;
const pkg = build(
  { claimName: "2026/November1", lines: [{ billId: "b1", kind: "invoice", what: "Solder", amount, remark: null, billNo: "GPB-1042", billDate: "2026-11-12", paidOn: null, purpose: null, vendor: null, person: null, fileName: null }] },
  { mail: null, fileNamePattern: null },
  { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" },
);
if (!pkg.ok) throw new Error(JSON.stringify(pkg));
const filled = fillForm(pkg, new Uint8Array(readFileSync(new URL("../src/claims/claim-form.docx", import.meta.url))));
if (!filled.ok) throw new Error(JSON.stringify(filled));
console.log(createHash("sha256").update(filled.docx).digest("hex"));
