// The Everyone page as data (everyone spec 25 Dec, tests 6, 7, 9 and the states): order, every word, which rows link.
import { describe, expect, it } from "vitest";
import { plain } from "@/app/_home/words";
import { everyoneView, type Raw } from "./view";

const rs = (rupees: number) => ({ paise: rupees * 100, currency: "INR" as const });
type Read = Raw["read"];
type PersonRead = Read["people"][number];
type Need = PersonRead["needs"][number];
const person = (name: string, more: Partial<PersonRead> = {}): PersonRead => ({ claimantId: `c-${name}`, name, email: `${name.toLowerCase().replace(/\W/g, "")}@example.org`, needs: [], toCheck: 0, waiting: [], ready: [], sent: [], ...more });
const pay = { draft: false, reference: "E-207", amount: rs(6400), whatFor: "Soldering stations", payee: "Sample Electronics", paidOn: "2026-12-09" };
const need = (n: Record<string, unknown>) => ({ claimantId: "c-x", pay: null, billAmount: null, could: [], ...n }) as unknown as Need;
const raw = (people: PersonRead[], nobody: Read["nobody"] = []): Raw => ({ name: "Daisy Duck", today: "2026-12-25", zone: "Asia/Kolkata", read: { people, nobody, funds: [{ id: "f-1", name: "Makerspace" }, { id: "f-2", name: "Travel grant" }] } });

const mickey = person("Mickey Mouse", {
  needs: [
    need({ rule: "invoice_waiting", title: "Invoice waiting", expenseId: "e-207", days: 16, reference: "E-207", pay }),
    need({ rule: "link_as_payback", title: "Link as payback?", billId: "b-431", reference: "B-431", heldBy: "Dexter", next: "mark_payback", pay: { ...pay, payee: "Sample Tools" }, billAmount: rs(2100) }),
    need({ rule: "mismatch", title: "Mismatch", expenseId: "e-198", amount: rs(100), reference: "E-198", pay: { ...pay, reference: "E-198", payee: "Duckburg Components" } }),
  ],
  waiting: [
    { expenseId: "e-213", reference: "E-213", payee: "Acme Online", vendor: null, whatFor: "Stepper drivers", fundId: "f-1", paidOn: "2026-12-22", paid: rs(4870), waits: rs(2770) },
    { expenseId: "e-207", reference: "E-207", payee: "Sample Electronics", vendor: null, whatFor: "Soldering stations", fundId: "f-1", paidOn: "2026-12-09", paid: rs(6400), waits: rs(6400) },
  ],
  ready: [{ fundId: "f-1", bills: 5, toCheck: 1, answer: 2, amount: rs(11530) }],
  sent: [{ claimId: "c5", label: "2026/December1", fundId: "f-1", bills: 4, total: rs(8240), submittedOn: "2026-12-04" }],
});

describe("people", () => {
  it("6: A to Z, case-insensitive; nothing open goes to one line; the sentence counts both", () => {
    const v = everyoneView(raw([person("pluto"), mickey, person("Blossom", { sent: mickey.sent }), person("Goofy")]));
    expect(v.people.map((p) => p.name)).toEqual(["Blossom", "Mickey Mouse"]);
    expect(v.rest).toEqual(["Goofy", "pluto"]);
    expect(v.sentence).toEqual(["2 people have something open.", "2 have nothing open."]);
    expect(v.sub).toEqual(["Your own payments and claims are on Home.", "Someone with no payment and no claim yet is not listed."]);
  });

  it("18: the count line names only the parts that are not zero", () => {
    const v = everyoneView(raw([mickey, person("Blossom", { sent: mickey.sent })]));
    expect(v.people.map((p) => p.line)).toEqual(["1 sent.", "3 things need them, 2 waiting for a bill, 1 ready to claim, 1 sent."]);
  });

  it("the same name twice: each row carries its email; once, none", () => {
    const v = everyoneView(raw([person("Dexter", { sent: mickey.sent }), { ...person("Dexter", { sent: mickey.sent }), claimantId: "c-2", email: "dexter2@example.org" }, mickey]));
    expect(v.people.map((p) => p.email)).toEqual(["dexter@example.org", "dexter2@example.org", null]);
  });

  it("9: Waiting and Sent link to their look pages, longest wait first; Ready never links; needs link only the rows Home links", () => {
    const p = everyoneView(raw([mickey])).people[0]!;
    expect(p.waiting.map((w) => [w.href, w.days])).toEqual([["/everyone/payments/E-207", 16], ["/everyone/payments/E-213", 3]]);
    expect(p.waiting[1]!.part && plain(p.waiting[1]!.part)).toBe("₹2,100.00 of ₹4,870.00 has its bill.");
    expect(p.sent.map((s) => [s.href, s.days, s.line, s.on])).toEqual([["/everyone/claims/c5", 21, "Makerspace, 4 bills", "4 Dec"]]);
    expect(p.ready).toEqual([{ key: "f-1", fund: "Makerspace", line: "5 bills: 1\u00a0to check, 2\u00a0need an answer.", amount: rs(11530) }]);
    expect(p.needs.map((n) => [n.title, n.href])).toEqual([
      ["Dexter has this bill too", null],
      ["Doesn't add up", "/everyone/payments/E-198"],
      ["Bill still missing", "/everyone/payments/E-207"],
    ]);
  });
});

describe("r2 item 7: Couldn't read links to its look only when the payment is confirmed", () => {
  it("a confirmed payment links; a draft, by any row, stays plain", () => {
    const rows = (draft: boolean) =>
      everyoneView(raw([person("Mickey Mouse", { needs: [need({ rule: "couldnt_read", expenseId: "e-3", reference: "E-3", pay: { ...pay, draft } }), need({ rule: "mismatch", expenseId: "e-1", amount: rs(100), reference: "E-1", pay: { ...pay, draft } })] })])).people[0]!.needs.map((n) => [n.title, n.href]);
    expect(rows(false)).toEqual([["Couldn't read the amount", "/everyone/payments/E-207"], ["Doesn't add up", "/everyone/payments/E-207"]]);
    expect(rows(true)).toEqual([["Couldn't read the amount", null], ["Doesn't add up", null]]);
  });
});

describe("7: words for another person", () => {
  const nexts = ["offer", "waiting", "share_waiting", "mark_payback", "share_or_pick", "both_paybacks", "fix_expense", "payback_not_open", "picked", "say_share", "shares_too_much"];
  const rules = [
    need({ rule: "paid_you_back", billId: "b-1", reference: "B-1", paidBackBy: "Dexter", amount: rs(900), vendor: "Sample Tools" }),
    need({ rule: "mismatch", expenseId: "e-1", amount: rs(100), reference: "E-1", pay }),
    need({ rule: "mismatch", expenseId: "e-2", amount: rs(-100), reference: "E-2", pay }),
    need({ rule: "couldnt_read", expenseId: "e-3", reference: "E-3", pay }),
    need({ rule: "needs_description", expenseIds: ["e-1", "e-2", "e-3"], references: [] }),
    need({ rule: "draft_waiting", expenseId: "e-4", reference: "E-220" }),
    need({ rule: "goods_late", expenseId: "e-5", billId: "b-5", days: 16, reference: "E-5", pay, billAmount: rs(6400) }),
    need({ rule: "refund_owed", expenseId: "e-6", refundId: "r-6", days: 9, reference: "R-6", pay }),
    need({ rule: "claim_unpaid", claimId: "c-4", days: 34, reference: "2026/November2" }),
    ...nexts.map((next) => need({ rule: "link_as_payback", billId: `b-${next}`, reference: "B-431", heldBy: "Dexter", next, takenOffDraft: true, left: rs(900), pay, billAmount: rs(2100) })),
  ];
  const v = everyoneView(raw([person("Mickey Mouse", { needs: rules, toCheck: 3 })]));
  const rows = v.people[0]!.needs.map((n) => `${n.title} · ${plain(n.text)}`);

  it("never says you or your", () => {
    for (const r of rows) expect(r, r).not.toMatch(/\byou(r)?\b/i);
  });

  it("names the person where the sheet does", () => {
    expect(rows).toContain("Did Dexter pay Mickey Mouse back? · ₹900.00 for Sample Tools. Only Mickey Mouse can answer.");
    expect(rows).toContain("Doesn't add up · ₹100.00 of what Mickey Mouse paid Sample Electronics has no bill or refund.");
    expect(rows).toContain("Doesn't add up · The bills come to ₹100.00 more than Mickey Mouse paid Sample Electronics.");
    expect(rows).toContain("Couldn't read the amount · Sample Electronics, paid 9 Dec.");
    expect(rows).toContain("3 payments don't say what they were for · Dues needs them for the claim form.");
    expect(rows).toContain("A payment isn't confirmed · E-220 came in and isn't confirmed yet.");
    expect(rows).toContain("Not arrived yet · ₹6,400.00 for Soldering stations, paid 16 days ago.");
    expect(rows).toContain("Refund not back yet · Expected 9 days ago.");
    expect(rows).toContain("No money yet for claim 2026/November2 · Sent 34 days ago.");
    expect(rows).toContain("3 bills to check · Dues read 3 new bills. Mickey Mouse confirms what it read before they can be claimed.");
    expect(rows).toContain("Dexter has this bill too · Bill B-431, ₹2,100.00 from Sample Electronics. Mickey Mouse paid Dexter back for it, and has not asked Dexter to confirm. It came off Mickey Mouse's next claim until this is sorted.");
    expect(rows).toContain("Dexter has this bill too · Bill B-431, ₹2,100.00 from Sample Electronics. Mickey Mouse has not said how much of it they paid. ₹900.00 of the bill is left. It came off Mickey Mouse's next claim until this is sorted.");
  });

  it("word sheet B3 and B7: how many have the bill when the holders are read, and the bill's amount in the parts line", () => {
    const three = need({ rule: "link_as_payback", billId: "b-7", reference: "B-431", heldBy: "Dexter", next: "share_or_pick", pay, billAmount: rs(6000), choose: { chosen: null, holders: ["c-1", "c-2", "c-3"].map((c, i) => ({ billId: `b-${i}`, claimantId: c, name: c })) } });
    const unread = need({ rule: "link_as_payback", billId: "b-8", reference: "B-432", heldBy: "Dexter", next: "share_or_pick", pay, billAmount: rs(6000) });
    const much = need({ rule: "link_as_payback", billId: "b-9", reference: "B-433", heldBy: "Dexter", next: "shares_too_much", pay, billAmount: rs(6000) });
    const said = everyoneView(raw([person("Mickey Mouse", { needs: [three, unread, much] })])).people[0]!.needs.map((n) => plain(n.text));
    expect(said).toEqual([
      "Bill B-431, ₹6,000.00 from Sample Electronics. Three people have this bill. Ask an admin to choose who claims it.",
      "Bill B-432, ₹6,000.00 from Sample Electronics. More than two people have this bill. Ask an admin to choose who claims it.",
      "Bill B-433, ₹6,000.00 from Sample Electronics. Their parts add up to more than the ₹6,000.00 bill.",
    ]);
  });

  it("keeps Home's order: questions, things to fix, late (longest first), waiting on someone", () => {
    const titles = v.people[0]!.needs.map((n) => n.title);
    expect(titles[0]).toBe("Did Dexter pay Mickey Mouse back?");
    expect(titles.indexOf("No money yet for claim 2026/November2")).toBeLessThan(titles.indexOf("Not arrived yet"));
    expect(titles.at(-1)).toBe("Dexter has this bill too");
  });
});

describe("states", () => {
  it("nobody else yet: the head only", () => {
    const v = everyoneView(raw([]));
    expect(v).toMatchObject({ empty: true, sentence: ["Nobody else has a payment or a claim yet.", "Nothing for you to do."], sub: ["Your own payments and claims are on Home."], people: [], rest: [] });
  });

  it("people but nothing open: the sentence says so and everyone is in the one line", () => {
    const v = everyoneView(raw([person("Goofy"), person("Minnie Mouse")]));
    expect(v.sentence).toEqual(["Nobody has anything open.", "Nothing for you to do."]);
    expect(v.rest).toEqual(["Goofy", "Minnie Mouse"]);
  });

  it("belongs to nobody: the signed-out reader first, then documents oldest first, each with Dues' own words", () => {
    const v = everyoneView(
      raw(
        [],
        [
          { rule: "document_not_taken", title: "Same file as bill B-431", text: "Paperless document #415 is the same file…", paperlessId: 415, since: new Date("2026-12-22T05:00:00Z"), claimantId: null },
          { rule: "newer_file_kept", title: "Newer file for Mickey Mouse's bill B-418", text: "…", billId: "b-418", paperlessId: 420, claimantId: null },
          { rule: "document_not_taken", title: "Couldn't add Paperless document #412", text: "It has no owner in Paperless.", paperlessId: 412, since: new Date("2026-12-19T05:00:00Z"), claimantId: null },
          { rule: "reader_signed_out", title: "The bill reader is signed out", text: "No documents are read…", claimantId: null },
        ] as Read["nobody"],
      ),
    );
    expect(v.empty).toBe(false);
    expect(v.nobody.map((d) => [d.title, d.since, d.low])).toEqual([
      ["The bill reader is signed out", null, true],
      ["Couldn't add Paperless document #412", "Since 19 Dec", false],
      ["Same file as bill B-431", "Since 22 Dec", false],
      ["Newer file for Mickey Mouse's bill B-418", null, false],
    ]);
  });
});

describe("the admin's two jobs (slice 3)", () => {
  const holders = [
    { claimantId: "c-d", name: "Dexter", billId: "b-dex", reference: "B-430", expenseId: "e-d", payment: "E-90", bills: [] },
    { claimantId: "c-m", name: "Mickey Mouse", billId: "b-431", reference: "B-431", expenseId: "e-207", payment: "E-207", bills: [] },
  ];
  const shared = (choose: unknown) => person("Mickey Mouse", { needs: [need({ rule: "link_as_payback", title: "Link as payback?", billId: "b-431", reference: "B-431", heldBy: "Dexter", next: "picked", billAmount: rs(2100), choose })] });

  it("16: a bill several people hold carries its chooser, names A to Z and who is chosen now; none where the read gave none", () => {
    const row = everyoneView(raw([shared({ holders, chosen: "b-dex" })])).people[0]!.needs[0]!;
    expect(row.choose).toEqual({ holders: [{ billId: "b-dex", name: "Dexter" }, { billId: "b-431", name: "Mickey Mouse" }], chosen: "b-dex" });
    expect(everyoneView(raw([shared(null)])).people[0]!.needs[0]!.choose).toBeNull();
    expect(everyoneView(raw([mickey])).people[0]!.needs.every((n) => n.choose === null)).toBe(true);
  });

  it("ES15: a chosen bill is no need: its own quiet group, the document glyph, outside the count; who claims by the read's marker", () => {
    const you = { claimantId: "c-a", name: "Daisy Duck", billId: "b-day", reference: "B-432", expenseId: "e-a", payment: "E-91", bills: [], you: true };
    const named = holders.map((h) => ({ ...h, you: false }));
    const chosen = (h: unknown[], c: string | null) => need({ rule: "chosen", claimantId: "c-Mickey Mouse", billId: "b-431", reference: "B-431", billAmount: rs(2100), choose: { holders: h, chosen: c } });
    const at = (n: ReturnType<typeof need>) => everyoneView(raw([person("Mickey Mouse", { needs: [n] })])).people[0];
    const dex = at(chosen(named, "b-dex"))!;
    expect(dex.needs).toEqual([]);
    expect(dex.line).toBe("Nothing for them to do."); // the count line names no need, and is never a bare full stop
    expect(dex.chosen.map((r) => [r.glyph, r.title, plain(r.text)])).toEqual([["file", "Dexter has this bill too", "Bill B-431, ₹2,100.00. Dexter claims this bill."]]);
    // the admin's own copy, by its marker: You, in the title and the line
    const mine = at(chosen([named[1]!, you], "b-day"))!;
    expect(mine.chosen.map((r) => [r.title, plain(r.text)])).toEqual([["You have this bill too", "Bill B-431, ₹2,100.00. You claim this bill."]]);
    // a name not read is never You; nothing chosen: no row at all
    expect(plain(at(chosen([{ ...named[0]!, name: "" }, named[1]], "b-dex"))!.chosen[0]!.text)).not.toContain("You");
    expect(at(chosen(named, null))).toBeUndefined();
  });

  it("E2: a shared bill's title names the admin's own copy You, by the read's marker", () => {
    const you = { claimantId: "c-a", name: "Daisy Duck", billId: "b-day", reference: "B-432", expenseId: "e-a", payment: "E-91", bills: [], you: true };
    const row = everyoneView(raw([person("Mickey Mouse", { needs: [need({ rule: "link_as_payback", title: "Link as payback?", claimantId: "c-Mickey Mouse", billId: "b-431", reference: "B-431", heldBy: "Daisy Duck", you: true, next: "share_or_pick", choose: { holders: [you, { ...holders[1]!, claimantId: "c-Mickey Mouse", you: false }], chosen: null } })] })])).people[0]!.needs[0]!;
    expect(row.title).toBe("You have this bill too");
    expect(row.choose?.holders.map((h) => h.name)).toEqual(["Mickey Mouse", "You"]);
  });

  it("E2: every row naming another holder names the admin's own copy You, by the read's marker, never by name", () => {
    const P = { claimantId: "c-Mickey Mouse", billId: "b-431", reference: "B-431", you: true };
    const rows = (needs: Need[]) => everyoneView(raw([person("Mickey Mouse", { needs })])).people[0]!.needs.map((n) => `${n.title} · ${plain(n.text)}`);
    expect(rows([need({ rule: "possible_duplicate", ...P, otherId: "b-1", heldBy: "Daisy Duck" })])).toEqual(["Same bill twice? · You have a bill like B-431."]);
    expect(rows([need({ rule: "possible_duplicate", ...P, otherId: "b-1", claimedBy: "Daisy Duck" })])).toEqual(["Same bill twice? · You already claimed a bill like B-431."]);
    const nexts = ["offer", "waiting", "both_paybacks", "fix_expense", "payback_not_open", "picked"];
    const said = rows(nexts.map((next) => need({ rule: "link_as_payback", ...P, billId: `b-${next}`, heldBy: "Daisy Duck", next })));
    expect(said).toEqual([
      "You have this bill too · Bill B-431. Mickey Mouse paid you back for it, and has not asked you to confirm.",
      "You have this bill too · Bill B-431. Mickey Mouse and you both say you paid the other back.",
      "You have this bill too · Bill B-431. You say you paid Mickey Mouse back, but Mickey Mouse's payment has other bills on it.",
      "You have this bill too · Bill B-431. You can't confirm it while Mickey Mouse's payment is closed or not confirmed.",
      "You have this bill too · Bill B-431. An admin chose you to claim it. Mickey Mouse does not claim it.",
      "You have this bill too · Bill B-431. Waiting for your answer.",
    ]);
    expect(rows([need({ rule: "paid_you_back", ...P, paidBackBy: "Daisy Duck", amount: rs(900), vendor: "Sample Tools" })])).toEqual(["Did you pay Mickey Mouse back? · ₹900.00 for Sample Tools. Only Mickey Mouse can answer."]);
    // the same rows of another holder keep that holder's name
    expect(rows([need({ rule: "possible_duplicate", ...P, you: undefined, otherId: "b-1", heldBy: "Dexter" })])).toEqual(["Same bill twice? · Dexter has a bill like B-431."]);
  });

  it("16 (row 16): only a document refused as a bill its owner already claimed offers 'It's a different bill'", () => {
    const doc = (paperlessId: number, claimedBefore: boolean, adding = false) => ({ rule: "document_not_taken", title: `Couldn't add Paperless document #${paperlessId}`, text: "…", paperlessId, since: new Date("2026-12-20T05:00:00Z"), claimedBefore, adding, claimantId: null });
    const v = everyoneView(raw([mickey], [doc(41, true), doc(42, false), doc(43, true, true)] as Read["nobody"]));
    expect(v.nobody.map((d) => [d.different, d.adding])).toEqual([[41, false], [null, false], [null, true]]);
    // Books' sentence tells the admin to choose the button; once said, the button is gone, so the sentence goes too.
    expect(v.nobody.map((d) => d.text)).toEqual(["…", "…", null]);
  });

  it("Send again (28 Dec): on a document whose note ends in sending it again, by its number; never while Dues is adding it", () => {
    const doc = (paperlessId: number, resend: boolean, adding = false) => ({ rule: "document_not_taken", title: `Couldn't add Paperless document #${paperlessId}`, text: "…", paperlessId, since: null, claimedBefore: adding, adding, resend, claimantId: null });
    const v = everyoneView(raw([mickey], [doc(51, true), doc(52, false), doc(53, true, true), { rule: "reader_signed_out", title: "Bill reader signed out", text: "…", claimantId: null }] as Read["nobody"]));
    expect(v.nobody.map((d) => d.resend)).toEqual([null, 51, null, null]);
  });
});
