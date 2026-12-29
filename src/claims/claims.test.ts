import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { amountInWords, claimTotal, formatRupees, parseRupees } from "@/src/money/money";
import type { Mail } from "@/src/books/funds";
import * as claims from "./claims";
import { build, claimLabel, claimName, fillMail, fillTemplate, type ClaimantProfile, type ClaimLine, type NameInput } from "./claims";

// claims spec. Figures are hand-typed fictional amounts; people are cartoon characters.
const rs = (text: string) => parseRupees(text)!;

// claims "Total rounded up" (rounding and words themselves: money.test.ts) and "Form and PDF generation": the amount in words.
describe("Claim totals", () => {
  it("Every Fund: lines summing to ₹410.40 total ₹411.00, in words without paise", () => {
    const total = claimTotal([rs("200.20"), rs("210.20")]);
    expect(formatRupees(total)).toBe("₹411.00");
    expect(amountInWords(total)).toBe("Four Hundred Eleven Rupees Only");
  });
});

// claims "The mail holds only what the Fund's template puts there"; FUNCTIONAL §2 Fund "mail".
describe("Fund templates", () => {
  const mail = (subject: string, body: string): Mail => ({ to: ["accounts@example.test"], cc: ["mickey@example.test"], subject, body });
  type MailLine = Parameters<typeof fillMail>[1]["lines"][number];
  const ml = (amount: string, over: Partial<MailLine> = {}): MailLine => ({ amount: rs(amount), what: "Solder", kind: "invoice", purpose: null, billDate: "2026-11-12", paidOn: "2026-11-10", ...over });
  const claim = { claimant: "Dexter", claimName: "2026/November1", lines: [ml("1,180.25"), ml("1,000.00"), ml("180.00")] };
  const body = (template: string, lines: MailLine[]) => {
    const filled = fillMail(mail("", template), { ...claim, lines });
    if (!filled.ok) throw new Error(`expected a mail, got ${JSON.stringify(filled)}`);
    return filled.mail.body;
  };

  it("Variables filled: name, bill count, total and the total in words", () => {
    const filled = fillMail(mail("Claim {claim_name}", "Claim {claim_name}: {bill_count} bills, {total} ({total_in_words})"), claim);
    expect(filled).toEqual({
      ok: true,
      mail: {
        to: ["accounts@example.test"],
        cc: ["mickey@example.test"],
        subject: "Claim 2026/November1",
        body: "Claim 2026/November1: 3 bills, ₹2,361.00 (Two Thousand Three Hundred Sixty-One Rupees Only)",
      },
    });
  });

  it("{claimant} is the Claimant", () => {
    expect(fillMail(mail("From {claimant}", "{claimant}, {claimant}"), claim)).toMatchObject({ ok: true, mail: { subject: "From Dexter", body: "Dexter, Dexter" } });
  });

  it("Nothing extra: a subject without variables comes out exactly as written, To and CC as the Fund has them", () => {
    expect(fillMail(mail("Contingency reimbursement", "Please find attached."), claim)).toEqual({ ok: true, mail: mail("Contingency reimbursement", "Please find attached.") });
  });

  it("An unknown variable refuses the fill and names it, with the mail filled around it and each unknown left as typed", () => {
    expect(fillMail(mail("Claim {claim_name} for {approver}", "{total} {Total} {approver}"), claim)).toEqual({
      ok: false,
      unknown: ["approver", "Total"],
      mail: mail("Claim 2026/November1 for {approver}", "₹2,361.00 {Total} {approver}"),
    });
  });

  it("A hyphenated name in braces is an unknown variable, refused rather than left in the mail", () => {
    expect(fillMail(mail("Claim {claim-name}", "Total {total}"), claim)).toEqual({ ok: false, unknown: ["claim-name"], mail: mail("Claim {claim-name}", "Total ₹2,361.00") });
  });

  // SPEC fund preview §8.2: the Fund sheet shows the mail as typed with the unknown marked; filing still refuses it.
  it("\"Dear {claimnt}\": refused naming it, the body kept as typed; build refuses it as before", () => {
    expect(fillMail(mail("Claim", "Dear {claimnt}"), claim)).toEqual({ ok: false, unknown: ["claimnt"], mail: mail("Claim", "Dear {claimnt}") });
    expect(fillTemplate("Dear {claimnt}", {})).toEqual({ ok: false, unknown: ["claimnt"], text: "Dear {claimnt}" });
  });

  it("Text in braces that is not a variable name is left alone", () => {
    expect(fillTemplate("{ } {} {a b}", {})).toEqual({ ok: true, text: "{ } {} {a b}" });
  });

  // Owner K2, 12 Dec 2026 ("as recommended"): {date_range} from the Bill dates.
  describe("{date_range}: the Claim's Bill dates, earliest to latest", () => {
    const range = (...dates: (string | null)[]) => body("{date_range}", dates.map((billDate) => ml("10.00", { billDate, paidOn: null })));
    it.each([
      [["2026-11-28", "2026-11-03", "2026-11-12"], "3–28 Nov 2026"],
      [["2026-10-28", "2026-11-03"], "28 Oct – 3 Nov 2026"],
      [["2027-01-03", "2026-12-28"], "28 Dec 2026 – 3 Jan 2027"],
      [["2026-11-03", "2026-11-03"], "3 Nov 2026"],
      [["2026-11-03"], "3 Nov 2026"],
      [["2026-09-01", null, "2026-09-30"], "1–30 Sep 2026"], // a line with no date is left out
      [[null], ""],
    ])("%j reads %j", (dates, expected) => expect(range(...dates)).toBe(expected));

    it("every line a No bill: the range of their Payment dates", () => {
      const noBill = (paidOn: string | null) => ml("60.00", { kind: "no_bill", billDate: null, paidOn });
      expect(body("{date_range}", [noBill("2026-11-20"), noBill("2026-11-04"), noBill(null)])).toBe("4–20 Nov 2026");
      // A Bill date on any line: only Bill dates count, as before.
      expect(body("{date_range}", [noBill("2026-11-20"), ml("10.00", { billDate: "2026-11-12" })])).toBe("12 Nov 2026");
    });

    it("no date at all: the empty variable takes one space with it, so no double space is left", () => {
      const undated = [ml("60.00", { kind: "no_bill", billDate: null, paidOn: null })];
      expect(body("Claim {date_range} for {claimant}", undated)).toBe("Claim for Dexter");
      expect(body("{date_range} claim", undated)).toBe("claim");
      expect(body("Claim {date_range}", undated)).toBe("Claim");
    });
  });

  it("{purpose}: the Claim's Purposes in the order first met, joined with \", \"; lines of no Purpose add nothing", () => {
    const lines = [ml("1.00"), ml("1.00", { purpose: "Robotics club" }), ml("1.00", { purpose: "O-week" }), ml("1.00", { purpose: "Robotics club" })];
    expect(body("For {purpose}", lines)).toBe("For Robotics club, O-week");
    expect(body("For {purpose}", [ml("1.00")])).toBe("For");
  });

  it("Breakdown (owner H9, as the filed mails): one line per run of form rows of one Purpose, numbered by the form's S.No, descriptions joined, \" – for <Purpose>\"; no amounts", () => {
    const lines = [
      ml("1,180.25", { what: "Servo", purpose: "Robotics club" }),
      ml("180.00", { what: "Solder" }),
      ml("1,000.00", { what: "Banner", purpose: "O-week" }),
      ml("40.00", { what: "Wheels", purpose: "Robotics club" }),
      ml("380.00", { what: "Hex keys for the lab." }),
    ];
    // Form order: no Purpose first (each its own line), then each Purpose in the order first met.
    expect(body("{breakdown}", lines)).toBe(
      ["Bill 1 – Solder.", "Bill 2 – Hex keys for the lab.", "Bills 3–4 – Servo, Wheels – for Robotics club.", "Bill 5 – Banner – for O-week."].join("\n\n"),
    );
  });

  it("No-bill line in the breakdown: keeps its \"(no bill)\" mark, inside a Purpose's run too", () => {
    expect(body("{breakdown}", [ml("60.00", { what: "Auto to hardware market", kind: "no_bill", billDate: null })])).toBe("Bill 1 – Auto to hardware market (no bill).");
    expect(body("{breakdown}", [ml("60.00", { what: "Auto", kind: "no_bill", purpose: "O-week" }), ml("9.00", { what: "Tape", purpose: "O-week" })])).toBe("Bills 1–2 – Auto (no bill), Tape – for O-week.");
  });

  it.todo("Edit before it is made: the Claimant changes a word in the draft body; the draft that is made carries the change and the Fund's template is unchanged");
  it.todo("Sample claim: a Fund's preview shows the form and the mail side by side, filled from a sample claim");
  it.todo("Use my last claim: the preview is filled from the Claimant's last Claim of that Fund");
  it.todo("Snapshot keeps past Claims: a Fund's mail template edited after a Claim was filed; the filed Claim still shows the version it used (needs the command that records a build)");
  // My version: a Claimant's personal version is the one fundTemplates gives only them: funds.test.ts (Personal versions).
});

// claims "Claim naming"; identity-access: the month is taken in the Claimant's time zone.
describe("Claim naming", () => {
  const build = (over: Partial<NameInput> = {}): NameInput => ({
    pattern: "{Month}{n}",
    zone: "Asia/Kolkata",
    builtAt: new Date("2026-11-20T06:00:00Z"),
    submittedOnce: false,
    previous: null,
    others: [],
    ...over,
  });
  const named = (name: string, month: string) => ({ name, month });

  it("First of the month: 2026/November1", () => {
    expect(claimName(build())).toEqual({ ok: true, name: "2026/November1", month: "2026-11" });
  });

  it("Second of the month: 2026/November2", () => {
    expect(claimName(build({ others: [named("2026/November1", "2026-11")] }))).toMatchObject({ name: "2026/November2" });
  });

  it("Sequence per Claimant: another Claimant's Claims are not passed in, so theirs starts at 1", () => {
    expect(claimName(build({ others: [] }))).toMatchObject({ name: "2026/November1" });
  });

  it("Earlier months do not count", () => {
    expect(claimName(build({ others: [named("2026/October1", "2026-10"), named("2026/October2", "2026-10")] }))).toMatchObject({ name: "2026/November1" });
  });

  it("Named Claims of other Funds count: the sequence is among the Claimant's named Claims", () => {
    expect(claimName(build({ pattern: "Travel {Month}{n}", others: [named("2026/November1", "2026-11")] }))).toMatchObject({ name: "2026/Travel November2" });
  });

  it("The next number is the month's count plus one, stepping past a standing name: a freed number may be reused, a standing one never", () => {
    // November1 was renamed into December; November2 still stands. Count 1 + 1 = 2 is taken, so November3.
    expect(claimName(build({ others: [named("2026/November2", "2026-11")] }))).toMatchObject({ name: "2026/November3" });
  });

  it("Rebuilt in the same month: the name is kept", () => {
    const previous = named("2026/November2", "2026-11");
    expect(claimName(build({ previous, others: [named("2026/November1", "2026-11"), named("2026/November3", "2026-11")] }))).toMatchObject({ name: "2026/November2" });
  });

  it("Rebuilt in a later month: built 30 November as 2026/November2, rebuilt 2 December before submission → 2026/December1", () => {
    const rebuilt = build({ builtAt: new Date("2026-12-02T06:00:00Z"), previous: named("2026/November2", "2026-11"), others: [named("2026/November1", "2026-11")] });
    expect(claimName(rebuilt)).toEqual({ ok: true, name: "2026/December1", month: "2026-12" });
  });

  it("Renamed only in a later month: a time-zone change that puts the rebuild in an earlier month keeps the name", () => {
    // Named 2026/December1 in Kolkata (30 November 20:00 UTC); the Claimant moves to Los Angeles, where the rebuild falls in November.
    const moved = build({ builtAt: new Date("2026-12-01T02:00:00Z"), zone: "America/Los_Angeles", previous: named("2026/December1", "2026-12") });
    expect(claimName(moved)).toEqual({ ok: true, name: "2026/December1", month: "2026-12" });
  });

  it("Name fixed at submission: a Claim named 2026/November2 marked submitted in December keeps its name", () => {
    const submitted = build({ builtAt: new Date("2026-12-02T06:00:00Z"), submittedOnce: true, previous: named("2026/November2", "2026-11") });
    expect(claimName(submitted)).toEqual({ ok: true, name: "2026/November2", month: "2026-11" });
  });

  it("Recalled and rebuilt in a later month: the name stays", () => {
    const recalled = build({ builtAt: new Date("2027-01-05T06:00:00Z"), submittedOnce: true, previous: named("2026/November1", "2026-11") });
    expect(claimName(recalled)).toMatchObject({ name: "2026/November1" });
  });

  it("The month is the Claimant's: 30 November 20:00 UTC is 1 December in Kolkata, still November in Los Angeles", () => {
    const at = new Date("2026-11-30T20:00:00Z");
    expect(claimName(build({ builtAt: at }))).toMatchObject({ name: "2026/December1", month: "2026-12" });
    expect(claimName(build({ builtAt: at, zone: "America/Los_Angeles" }))).toMatchObject({ name: "2026/November1", month: "2026-11" });
  });

  it("The year is the build year in the Claimant's zone: 31 December 20:00 UTC in Kolkata is 2027/January1", () => {
    expect(claimName(build({ builtAt: new Date("2026-12-31T20:00:00Z") }))).toMatchObject({ name: "2027/January1" });
  });

  it("A pattern naming a variable Dues does not fill is refused and the variable named", () => {
    expect(claimName(build({ pattern: "{Month}-{Day}{n}" }))).toEqual({ ok: false, unknown: ["Day"] });
  });

  it("A pattern without {n} whose name is already taken is refused, not looped on or doubled", () => {
    expect(claimName(build({ pattern: "{Month}", others: [named("2026/November", "2026-11")] }))).toEqual({ ok: false, clash: "2026/November" });
  });

  it("A pattern without {n} names the month's first Claim", () => {
    expect(claimName(build({ pattern: "{Month}" }))).toMatchObject({ name: "2026/November" });
  });

  it("Draft unnamed: a Claim whose package was never built shows only \"Draft\"", () => {
    expect(claimLabel(null)).toBe("Draft");
    expect(claimLabel("2026/November1")).toBe("2026/November1");
  });
});

// claims "File names from the Fund's pattern", "Form and PDF generation", "Submission package"; FUNCTIONAL W7.3.
// The pure Claim package `build` (design §6) without the PDF: form lines by Purpose, file names, the mail.
describe("Claim package build", () => {
  const MAKERSPACE_FILES = "{purpose} - {what} {kind}";
  let made = 0;
  const PROFILE: ClaimantProfile = { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" };
  const line = (over: Partial<ClaimLine> = {}): ClaimLine => ({
    billId: `b${++made}`,
    kind: "invoice",
    what: "Solder",
    amount: rs("180.00"),
    remark: null,
    billNo: "GPB-1042",
    billDate: "2026-11-12",
    paidOn: "2026-11-10",
    purpose: null,
    vendor: "Gizmo Parts Bazaar",
    person: "Dexter",
    fileName: null,
    ...over,
  });
  const files = (lines: ClaimLine[], fileNamePattern: string | null = MAKERSPACE_FILES) => {
    const built = build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern }, PROFILE);
    if (!built.ok) throw new Error(`expected a package, got ${JSON.stringify(built)}`);
    return built.groups.flatMap((g) => g.lines.map((l) => l.file));
  };

  describe("File names", () => {
    it("Makerspace default with no Purpose: \"Solder Invoice\"", () => {
      expect(files([line()])).toEqual(["Solder Invoice"]);
    });

    it("Makerspace default with a Purpose: \"Club - Acrylic Beads Invoice\"", () => {
      expect(files([line({ what: "Acrylic Beads", purpose: "Club" })])).toEqual(["Club - Acrylic Beads Invoice"]);
    });

    it("{kind}: an Informal bill is \"Bill\", a Payment proof used as the Bill is \"Payment\"", () => {
      expect(files([line({ kind: "informal" }), line({ kind: "payment_proof", what: "Tea" })])).toEqual(["Solder Bill", "Tea Payment"]);
    });

    it("{vendor} and {person}; an empty part in the middle is dropped with its separator", () => {
      const pattern = "{person} - {vendor} - {what}";
      expect(files([line(), line({ vendor: null, what: "Rivets" })], pattern)).toEqual(["Dexter - Gizmo Parts Bazaar - Solder", "Dexter - Rivets"]);
    });

    it("Clash: two Bills both named \"Solder Invoice\" each get a number, in one style; a name that does not clash gets none", () => {
      expect(files([line(), line({ what: "Rivets" }), line()])).toEqual(["Solder Invoice 1", "Rivets Invoice", "Solder Invoice 2"]);
    });

    it("Clash with {n} in the pattern: the number goes where {n} is; without a clash {n} is dropped with its separator", () => {
      expect(files([line(), line(), line({ what: "Rivets" })], "{what} {n} {kind}")).toEqual(["Solder 1 Invoice", "Solder 2 Invoice", "Rivets Invoice"]);
    });

    it("A clash is a clash whatever the case: \"Solder Invoice\" and \"solder Invoice\" are numbered", () => {
      expect(files([line(), line({ what: "solder" })])).toEqual(["Solder Invoice 1", "solder Invoice 2"]);
    });

    it("No-bill line has no name: no file and no name, and it takes no number in a clash", () => {
      expect(files([line({ kind: "no_bill", billNo: null }), line()])).toEqual([null, "Solder Invoice"]);
    });

    it("A Bill turned normal by \"Add a bill\" is named like any Bill", () => {
      expect(files([line({ kind: "invoice", remark: null })])).toEqual(["Solder Invoice"]);
    });

    it("Edited name kept: a name edited at the filing review is used as typed, and a generated name that meets it is numbered", () => {
      expect(files([line({ fileName: "Solder Invoice" }), line(), line({ fileName: "Soldering wire, Nov" })])).toEqual([
        "Solder Invoice",
        "Solder Invoice 1",
        "Soldering wire, Nov",
      ]);
    });

    it("A file-name pattern naming a variable Dues does not fill refuses the build as the file names' fault, and names it", () => {
      expect(build({ claimName: "2026/November1", lines: [line()] }, { mail: null, fileNamePattern: "{what} {shop}" }, PROFILE)).toEqual({
        ok: false,
        code: "file_name_pattern_invalid",
        unknown: ["shop"],
      });
    });

    it("A hyphenated variable such as {shop-name} is refused as unknown, never left in a name", () => {
      expect(build({ claimName: "2026/November1", lines: [line()] }, { mail: null, fileNamePattern: "{what} {shop-name}" }, PROFILE)).toEqual({
        ok: false,
        code: "file_name_pattern_invalid",
        unknown: ["shop-name"],
      });
    });

    it("Unique always: an edited \"Solder Invoice 1\" is reserved first, so two generated \"Solder Invoice\" take the next free numbers", () => {
      expect(files([line({ fileName: "Solder Invoice 1" }), line(), line()])).toEqual(["Solder Invoice 1", "Solder Invoice 2", "Solder Invoice 3"]);
    });

    it("Unique always: with {what}, a Bill described \"Solder 1\" keeps its name and two \"Solder\" step past it", () => {
      expect(files([line({ what: "Solder 1" }), line(), line()], "{what}")).toEqual(["Solder 1", "Solder 2", "Solder 3"]);
    });

    it("Two edited names that clash, whatever the case, refuse the build naming both lines", () => {
      const lines = [line({ billId: "b-kit-1", fileName: "Club Kit" }), line({ billId: "b-other" }), line({ billId: "b-kit-2", fileName: "club kit" })];
      expect(build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern: MAKERSPACE_FILES }, PROFILE)).toMatchObject({
        ok: false,
        code: "file_name_clash",
        lines: ["b-kit-1", "b-kit-2"],
      });
    });

    it("Safe names: path separators, characters illegal on Windows or macOS and control characters become spaces; leading dots, trailing dots and spaces go; runs of spaces collapse", () => {
      expect(files([line({ what: '..a/b\\c:d*e?f"g<h>i|j\u0007k  l. ' })], "{what}")).toEqual(["a b c d e f g h i j k l"]);
    });

    it("Safe names apply to edited names too", () => {
      expect(files([line({ fileName: "..Solder: flux / Nov.  " })])).toEqual(["Solder flux Nov"]);
    });

    it("A name left empty becomes the Bill kind word, numbered like any other", () => {
      expect(files([line({ what: "???" })], "{what}")).toEqual(["Invoice"]);
      expect(files([line({ what: "///" }), line({ what: "..." }), line({ kind: "informal", fileName: ". ." })], "{what}")).toEqual(["Invoice 1", "Invoice 2", "Bill"]);
    });

    it("An empty part in brackets goes with its brackets: \"({vendor}) {what}\" with no vendor is the description alone", () => {
      expect(files([line({ vendor: null }), line({ what: "Rivets" })], "({vendor}) {what}")).toEqual(["Solder", "(Gizmo Parts Bazaar) Rivets"]);
    });

    it("Clash with {n} in the pattern: a generated name meeting an edited one takes the number where {n} is", () => {
      expect(files([line({ fileName: "Solder Invoice" }), line()], "{what} {n} {kind}")).toEqual(["Solder Invoice", "Solder 1 Invoice"]);
    });

    it("Unicode form ignored: generated \"Café\" composed and decomposed are one name, numbered, both written composed", () => {
      expect(files([line({ what: "Café" }), line({ what: "Café" })], "{what}")).toEqual(["Café 1", "Café 2"]);
    });

    it("Unicode form ignored: two edited \"Café\", composed and decomposed, refuse the build naming both lines", () => {
      const lines = [line({ billId: "b-cafe-1", fileName: "Café" }), line({ billId: "b-cafe-2", fileName: "CAFÉ" })];
      expect(build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern: MAKERSPACE_FILES }, PROFILE)).toMatchObject({
        ok: false,
        code: "file_name_clash",
        lines: ["b-cafe-1", "b-cafe-2"],
      });
    });

    it("Safe names: an illegal character becomes a space, so \"a/b\" is \"a b\"", () => {
      expect(files([line({ what: "a/b" }), line({ what: "Solder:flux" })], "{what}")).toEqual(["a b", "Solder flux"]);
    });

    it("Safe names: C1 and bidi control characters go", () => {
      expect(files([line({ what: "Sol\u0085der‮ Inv⁦oice\u0080" })], "{what}")).toEqual(["Solder Invoice"]);
    });

    it("Safe names: a Windows reserved name, whatever the case, gets \" file\"", () => {
      expect(files([line({ what: "CON" }), line({ what: "nul" }), line({ what: "Com7" }), line({ what: "lpt1." }), line({ what: "CONSOLE" })], "{what}")).toEqual([
        "CON file",
        "nul file",
        "Com7 file",
        "lpt1 file",
        "CONSOLE",
      ]);
      expect(files([line({ fileName: "aux" })])).toEqual(["aux file"]);
    });

    it("Safe names: a name is cut to 120 characters, re-trimmed, before it is numbered", () => {
      const long = `${"a".repeat(119)} bcd`;
      expect(files([line({ what: long }), line({ what: long })], "{what}")).toEqual([`${"a".repeat(119)} 1`, `${"a".repeat(119)} 2`]);
      // With {n} in the pattern, a number that would land past 120 characters goes after the cut name instead.
      const longer = "a".repeat(200);
      expect(files([line({ what: longer }), line({ what: longer })], "{what} {n} {kind}")).toEqual([`${"a".repeat(120)} 1`, `${"a".repeat(120)} 2`]);
      // Cut at a character boundary: an emoji is never split into half a surrogate pair.
      expect(files([line({ what: `${"a".repeat(119)}\u{1F600}x` })], "{what}")).toEqual([`${"a".repeat(119)}\u{1F600}`]);
    });

    it("Safe names: a name is also cut to 200 UTF-8 bytes, so non-Latin names fit a 255-byte file system", () => {
      const hindi = "क".repeat(120); // 3 bytes each: 360 bytes in 120 characters
      const [name] = files([line({ what: hindi })], "{what}");
      expect(name).toBe("क".repeat(66));
      expect(Buffer.byteLength(name!)).toBeLessThanOrEqual(200);
      // Numbered with {n} in the pattern: the number goes after the cut name rather than past the byte cap.
      const both = files([line({ what: hindi }), line({ what: hindi })], "{what} {n}");
      expect(both).toEqual([`${"क".repeat(66)} 1`, `${"क".repeat(66)} 2`]);
    });

    it("Edited names changed by making them safe are listed with what was typed and what is used; others are not", () => {
      const lines = [
        line({ billId: "b-flux", fileName: "Solder: flux" }),
        line({ billId: "b-kept", fileName: "Rivets" }),
        line({ billId: "b-cafe", fileName: "Café" }),
        line({ billId: "b-none", fileName: "///" }),
        line({ billId: "b-gen" }),
      ];
      const built = build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern: MAKERSPACE_FILES }, PROFILE);
      expect(built).toMatchObject({
        ok: true,
        renamed: [
          { billId: "b-flux", typed: "Solder: flux", used: "Solder flux" },
          { billId: "b-none", typed: "///", used: "Invoice" },
        ],
      });
    });

    it("A known file extension is dropped before names are made unique: edited \"Solder Invoice.pdf\" and generated \"Solder Invoice\" are two names", () => {
      expect(files([line({ fileName: "Solder Invoice.pdf" }), line()])).toEqual(["Solder Invoice", "Solder Invoice 1"]);
      expect(files([line({ fileName: "photo.JPEG" }), line({ fileName: "scan.png.pdf" }), line({ what: "x.heic" })], "{what}")).toEqual(["photo", "scan", "x"]);
      expect(build({ claimName: "2026/November1", lines: [line({ billId: "e1", fileName: "Rivets.gif" }), line({ billId: "e2", fileName: "rivets.WEBP" })] }, { mail: null, fileNamePattern: MAKERSPACE_FILES }, PROFILE)).toMatchObject({ code: "file_name_clash", lines: ["e1", "e2"] });
    });

    it("An edited name changed by dropping its extension is listed in renamed; an unknown extension stays", () => {
      const lines = [line({ billId: "b-pdf", fileName: "Solder Invoice.pdf" }), line({ billId: "b-doc", fileName: "Notes.docx" })];
      const built = build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern: MAKERSPACE_FILES }, PROFILE);
      expect(built).toMatchObject({ ok: true, renamed: [{ billId: "b-pdf", typed: "Solder Invoice.pdf", used: "Solder Invoice" }] });
    });

    it("The form's name follows the owner's past filings: a month's Claim \"2026/December1\" is December_Reimbursement_Form-1, an event's \"2026/Monstropolis Expo26\" or \"2026/Duckburg trip\" is Monstropolis_Expo26_Reimbursement_Form or Duckburg_trip_Reimbursement_Form (owner F5)", () => {
      const form = (claimName: string) => {
        const built = build({ claimName, lines: [] }, { mail: null, fileNamePattern: null }, PROFILE);
        return built.ok ? built.form : built;
      };
      expect(form("2026/December1")).toBe("December_Reimbursement_Form-1");
      expect(form("2027/January12")).toBe("January_Reimbursement_Form-12");
      expect(form("2026/Travel November2")).toBe("Travel_November_Reimbursement_Form-2");
      expect(form("2026/Monstropolis Expo26")).toBe("Monstropolis_Expo26_Reimbursement_Form");
      expect(form("2026/Duckburg trip")).toBe("Duckburg_trip_Reimbursement_Form");
      // A month with a space or a hyphen before its number is a month's Claim too.
      expect(form("2026/December 1")).toBe("December_Reimbursement_Form-1");
      expect(form("2026/December-1")).toBe("December_Reimbursement_Form-1");
      // Cut to 120 characters, the name still ends in what makes it the form's.
      const long = String(form(`2026/${"Long event ".repeat(20)}`));
      expect(long).toMatch(/^Long_event_.*_Reimbursement_Form$/);
      expect(Array.from(long).length).toBeLessThanOrEqual(120);
      // The file-name rules still apply: no path separator or reserved character survives.
      expect(form("2026/Lab: \"open\" day")).toBe("Lab_open_day_Reimbursement_Form");
    });

    it("The form's name and \"mail\" are reserved: a generated name is numbered, an edited one refuses naming its line, case and Unicode form ignored", () => {
      const FORM = "November_Reimbursement_Form-1"; // the form of "2026/November1", the Claim these lines are on
      expect(files([line({ what: FORM }), line({ what: "MAIL" })], "{what}")).toEqual([`${FORM} 1`, "MAIL 1"]);
      expect(files([line({ what: "november_reimbursement_form-1.pdf" })], "{what}")).toEqual(["november_reimbursement_form-1 1"]);
      expect(files([line({ what: "Claim form" })], "{what}")).toEqual(["Claim form"]);
      const lines = [line({ billId: "ok" }), line({ billId: "bad-form", fileName: "NOVEMBER_Reimbursement_Form-1" }), line({ billId: "bad-mail", fileName: "mail.PDF" })];
      expect(build({ claimName: "2026/November1", lines }, { mail: null, fileNamePattern: MAKERSPACE_FILES }, PROFILE)).toMatchObject({ ok: false, code: "file_name_clash", lines: ["bad-form", "bad-mail"] });
    });
  });

  // tasks 4.8i/4.8j (SPEC file names 29 Dec §7): the claim page's sheet and the build read one rule.
  describe("claimFileNames: the build's names, for the page", () => {
    it("is the build's names over the Claim's name and the Fund's pattern (none: the default), with each edited name made safe", () => {
      const lines = [line({ billId: "b-flux", fileName: "Solder: flux" }), line({ billId: "b-gen" }), line({ billId: "b-nb", kind: "no_bill" })];
      expect(claims.claimFileNames("2026/November1", lines, null)).toEqual({
        ok: true,
        names: [{ name: "Solder flux" }, { name: "Solder Invoice" }, { file: null }],
        renamed: [{ billId: "b-flux", typed: "Solder: flux", used: "Solder flux" }],
      });
      expect(claims.claimFileNames("2026/November1", [line({ what: "Rivets" })], "{what}")).toMatchObject({ names: [{ name: "Rivets" }] });
    });

    it("a clash names each group of lines and the name they share: two edited, or one meeting the form or mail.txt", () => {
      const lines = [line({ billId: "b-3", fileName: "Club Kit" }), line({ billId: "b-5", fileName: "mail" }), line({ billId: "b-7", fileName: "club kit" })];
      expect(claims.claimFileNames("2026/November1", lines, null)).toEqual({
        ok: false,
        code: "file_name_clash",
        lines: ["b-3", "b-5", "b-7"],
        groups: [
          { name: "Club Kit", lines: ["b-3", "b-7"] },
          { name: "mail", lines: ["b-5"] },
        ],
      });
    });

    it("names and the mail run in a browser without Map.groupBy (the claim page and the fund sheet run them; Next's default targets, Safari 16.4 and Chrome 111, lack it)", () => {
      const groupBy = Map.groupBy;
      // @ts-expect-error: the browsers the build targets have none
      delete Map.groupBy;
      try {
        const lines = [line({ billId: "b-3", fileName: "Club Kit" }), line({ billId: "b-g" }), line({ billId: "b-h" }), line({ billId: "b-7", fileName: "club kit" })];
        expect(claims.claimFileNames("2026/November1", lines, null)).toMatchObject({ groups: [{ name: "Club Kit", lines: ["b-3", "b-7"] }] });
        expect(claims.claimFileNames("2026/November1", lines.slice(1, 3), null)).toMatchObject({ names: [{ name: "Solder Invoice 1" }, { name: "Solder Invoice 2" }] });
        // the fund sheet fills the mail as you type
        const mailed = fillMail({ to: [], cc: [], subject: "{purpose}", body: "" }, { claimant: "Dexter", claimName: "2026/November1", lines: [line({ purpose: "Robot" }), line()] });
        expect(mailed).toMatchObject({ ok: true, mail: { subject: "Robot" } });
      } finally {
        Map.groupBy = groupBy;
      }
    });
  });

  describe("Form and breakdown", () => {
    const built = (lines: ClaimLine[], mail: Mail | null = null) => build({ claimName: "2026/November1", lines }, { mail, fileNamePattern: MAKERSPACE_FILES }, PROFILE);

    it("Invoice data only: a line from a Payback Expense (Dexter paid back for a Sample Tools order) shows date, Bill number, description and amount, and no payee, Orderer or Payment method", () => {
      const result = built([line({ billId: "b-motors", what: "Stepper motors", vendor: "Sample Tools", person: "Dexter", billNo: "ST-0173", billDate: "2026-11-19", amount: rs("900.00") })]);
      if (!result.ok) throw new Error("expected a package");
      const [form] = result.groups.flatMap((g) => g.lines);
      expect(form).toEqual({ billId: "b-motors", date: "2026-11-19", billNo: "ST-0173", what: "Stepper motors", amount: rs("900.00"), remark: null, noBill: false, file: "Stepper motors Invoice" });
      expect(JSON.stringify(result.groups)).not.toMatch(/Dexter|Sample Tools|payback/i);
    });

    it("Form content: lines grouped by Purposes \"Robotics club\" and \"O-week\", the no-Purpose lines together and first; the rounded total and its words", () => {
      const lines = [
        line({ billId: "b-robo-1", purpose: "Robotics club", what: "Servo", amount: rs("1,180.25") }),
        line({ billId: "b-none-1", what: "Solder", amount: rs("180.00") }),
        line({ billId: "b-week-1", purpose: "O-week", what: "Banner", amount: rs("1,000.00") }),
        line({ billId: "b-robo-2", purpose: "Robotics club", what: "Wheels", amount: rs("0.00") }),
      ];
      const result = built(lines);
      if (!result.ok) throw new Error("expected a package");
      expect(result.groups.map((g) => [g.purpose, g.lines.map((l) => l.billId)])).toEqual([
        [null, ["b-none-1"]], // no Purpose first, with no heading; then Purposes in the order first met
        ["Robotics club", ["b-robo-1", "b-robo-2"]],
        ["O-week", ["b-week-1"]],
      ]);
      expect(formatRupees(result.total)).toBe("₹2,361.00");
      expect(result.totalInWords).toBe("Two Thousand Three Hundred Sixty-One Rupees Only");
    });

    it("Invoice data only: a form line carries date, bill no, text, amount and remark, and no vendor or person", () => {
      const result = built([line({ billId: "b-1", amount: rs("1,180.25"), remark: "₹200.00 refunded" })]);
      expect(result).toMatchObject({ ok: true });
      if (!result.ok) return;
      expect(result.groups[0].lines[0]).toEqual({
        billId: "b-1",
        date: "2026-11-12",
        billNo: "GPB-1042",
        what: "Solder",
        amount: rs("1,180.25"),
        remark: "₹200.00 refunded",
        noBill: false,
        file: "Solder Invoice",
      });
    });

    it("No-bill line on the form: \"Auto to hardware market\", ₹60.00, remark \"No bill (cash)\" is one line, marked no bill, with no file", () => {
      const result = built([line({ billId: "b-auto", kind: "no_bill", what: "Auto to hardware market", amount: rs("60.00"), remark: "No bill (cash)", billNo: null, billDate: null, vendor: "Auto" })]);
      expect(result).toMatchObject({
        ok: true,
        groups: [{ purpose: null, lines: [{ billId: "b-auto", date: null, billNo: null, what: "Auto to hardware market", amount: rs("60.00"), remark: "No bill (cash)", noBill: true, file: null }] }],
      });
    });

    it("Breakdown numbers are the form's S.No: rows counted across the form's groups in order", () => {
      const mail: Mail = { to: [], cc: [], subject: "", body: "{breakdown}" };
      const lines = [
        line({ billId: "b-servo", purpose: "Robotics club", what: "Servo" }),
        line({ billId: "b-solder", what: "Solder" }),
        line({ billId: "b-wheels", purpose: "Robotics club", what: "Wheels" }),
      ];
      const result = built(lines, mail);
      if (!result.ok) throw new Error("expected a package");
      expect(result.groups.flatMap((g) => g.lines.map((l) => l.billId))).toEqual(["b-solder", "b-servo", "b-wheels"]); // S.No 1, 2, 3
      expect(result.mail?.body).toBe("Bill 1 – Solder.\n\nBills 2–3 – Servo, Wheels – for Robotics club.");
    });

    it("A Claim of only no-bill lines builds: total ₹80.00, no file at all", () => {
      const result = built([
        line({ kind: "no_bill", what: "Auto to hardware market", amount: rs("60.00"), remark: "No bill (cash)" }),
        line({ kind: "no_bill", what: "Refund short", amount: rs("20.00"), remark: "Refund short by ₹20.00" }),
      ]);
      if (!result.ok) throw new Error("expected a package");
      expect(result.groups.flatMap((g) => g.lines.map((l) => l.file))).toEqual([null, null]);
      expect(formatRupees(result.total)).toBe("₹80.00");
    });

    it("Mail: filled from the Fund's template; nothing about the Purpose \"O-week\" is added to a subject that does not ask for it", () => {
      const mail: Mail = { to: ["accounts@example.test"], cc: [], subject: "Claim {claim_name}", body: "{bill_count} bills, {total}" };
      expect(built([line({ purpose: "O-week", amount: rs("410.40") })], mail)).toMatchObject({
        ok: true,
        mail: { to: ["accounts@example.test"], cc: [], subject: "Claim 2026/November1", body: "1 bills, ₹411.00" },
      });
    });

    it("A Fund with no mail builds with no mail and nothing unknown", () => {
      expect(built([line()])).toMatchObject({ ok: true, mail: null, unknownInMail: [] });
    });

    it("Q14: an unknown mail variable never refuses: the mail prints it as typed, the rest filled, and lists it once for marking", () => {
      const mail: Mail = { to: ["accounts@example.test"], cc: [], subject: "Claim {claim_name} from {claimnt}", body: "Dear sir, {claimnt} asks {total}." };
      expect(built([line({ amount: rs("410.40") })], mail)).toMatchObject({
        ok: true,
        mail: { to: ["accounts@example.test"], cc: [], subject: "Claim 2026/November1 from {claimnt}", body: "Dear sir, {claimnt} asks ₹411.00." },
        unknownInMail: ["claimnt"],
      });
    });

    it("Q14: an unknown file-name variable still refuses, even beside an unknown mail variable, naming only the file names'", () => {
      const mail: Mail = { to: [], cc: [], subject: "{claimnt}", body: "" };
      expect(build({ claimName: "2026/November1", lines: [line()] }, { mail, fileNamePattern: "{whatt}" }, PROFILE)).toEqual({ ok: false, code: "file_name_pattern_invalid", unknown: ["whatt"] });
    });

    it("Mail from the Claim's lines: {date_range}, {purpose} and {breakdown} filled from the same lines as the form", () => {
      const mail: Mail = { to: [], cc: [], subject: "{purpose} {date_range}", body: "{breakdown}" };
      expect(built([line({ purpose: "O-week", what: "Banner", billDate: "2026-11-03", amount: rs("410.40") })], mail)).toMatchObject({
        ok: true,
        mail: { subject: "O-week 3 Nov 2026", body: "Bill 1 – Banner – for O-week." },
      });
    });

    it("Profile data used: the form carries the Claimant's full name, employee code and designation, and {claimant} is the full name", () => {
      const mail: Mail = { to: [], cc: [], subject: "Claim from {claimant}", body: "" };
      expect(built([line()], mail)).toMatchObject({
        ok: true,
        profile: { fullName: "Johnny Bravo", employeeCode: "LAB-0042", designation: "Junior Research Fellow" },
        mail: { subject: "Claim from Johnny Bravo" },
      });
    });

    it("A profile with a blank full name, employee code or designation refuses the build, naming each blank field", () => {
      const lines = { claimName: "2026/November1", lines: [line()] };
      const templates = { mail: null, fileNamePattern: MAKERSPACE_FILES };
      expect(build(lines, templates, { fullName: "  ", employeeCode: "LAB-0042", designation: "" })).toEqual({
        ok: false,
        code: "missing_profile_field",
        fields: ["fullName", "designation"],
      });
      expect(build(lines, templates, { ...PROFILE, employeeCode: "\t" })).toEqual({ ok: false, code: "missing_profile_field", fields: ["employeeCode"] });
    });
  });
});

// claims "Dues never sends mail"; FUNCTIONAL principle 8; design §6: no send call anywhere in the module.
describe("No send path", () => {
  it("nothing the Claims module exports sends", () => {
    expect(Object.keys(claims).filter((name) => /send|smtp|transport|deliver|dispatch/i.test(name))).toEqual([]);
  });

  // ponytail: a text scan, not a module graph. Every Claims source (recursively, tests aside) may import only the module's
  // own files, @/src/money/money, type-only @/src/books/funds, docxtemplater and pizzip (the form's templating and the mail zip,
  // both in memory, no I/O), and names no dynamic import, runtime or network API. The PDF converter lives outside (src/gotenberg).
  // 4.8d's Gmail draft path will need its own guard: a recording fake of the Gmail client asserting only drafts.create is called.
  it("no Claims source reaches a network, a mailer or a child process", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    const sources = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    expect(sources.length).toBeGreaterThan(0);
    const forbidden = /\bimport\s*\(|\brequire\s*\(|\bBun\.|\bfetch\b|\bWebSocket\b|\bXMLHttpRequest\b|["']node:|["'](net|http|https|child_process|dgram|tls)["']|\.send\s*\(/;
    const findings: string[] = [];
    for (const file of sources) {
      const text = readFileSync(join(dir, file), "utf8");
      const hit = forbidden.exec(text);
      if (hit) findings.push(`${file}: ${hit[0]}`);
      for (const [, typeOnly, from] of text.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
        const allowed = (from.startsWith("./") && !from.includes("..")) || ["@/src/money/money", "docxtemplater", "pizzip"].includes(from) || (from === "@/src/books/funds" && typeOnly);
        if (!allowed) findings.push(`${file}: imports ${from}`);
      }
    }
    expect(findings).toEqual([]);
  });

  // The package build (src/claim-package) reaches Postgres and Paperless through their ports, so its imports are not held to
  // the list above; it still names no network API, child process, runtime or send call of its own.
  it("the Claim package build reaches no network, mailer or child process of its own", () => {
    const dir = fileURLToPath(new URL("../claim-package/", import.meta.url));
    const sources = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    expect(sources.length).toBeGreaterThan(0);
    const forbidden = /\bimport\s*\(|\brequire\s*\(|\bBun\.|\bfetch\b|\bWebSocket\b|\bXMLHttpRequest\b|["']node:|["'](net|http|https|child_process|dgram|tls|nodemailer)["']|\.send\s*\(|\bsmtp\b|sendmail|messages\/send|drafts\/send/i;
    expect(sources.flatMap((file) => {
      const hit = forbidden.exec(readFileSync(join(dir, file), "utf8"));
      return hit ? [`${file}: ${hit[0]}`] : [];
    })).toEqual([]);
  });

  it.todo("Gmail draft: with the compose scope granted, a Gmail draft exists with the form PDF and Bill files attached and the body from the Fund's mail template, and nothing is sent");
  // Zip fallback files and Gmail blocked (.eml): src/claims/mail.test.ts; both are pure bytes-out and covered by the source scan above.
  it.todo("Zip fallback: a \"copy body\" button beside the zip download copies the body (UI)");
  it.todo("No send path: when any step of building, drafting or downloading a Claim completes, no mail has left the system by Dues");
  it.todo("\"Sent it?\": yes marks the Claim submitted; anything else leaves it a draft");
});

describe("plainLine", () => {
  it("controls, line and paragraph separators and bidi controls become one space; zero-width characters go; spaces collapse; ends trimmed", () => {
    expect(claims.plainLine("Hi\r\n\u0085Bcc:\u2028 x\u202E  y\u200Bz\uFEFF ")).toBe("Hi Bcc: x yz");
    expect(claims.plainLine("\u200B\u2060")).toBe("");
  });
});
