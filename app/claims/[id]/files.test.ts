// "Make the files" against a real Postgres, with fake Paperless, converter, shrinker and page image (never the real
// Paperless: read only, and not here). Claim spec 23 Dec part 1, tests 6, 7, 9; brief: own only, plain words per refusal,
// Dues keeps nothing. Invented shops and amounts; cartoon names.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import PizZip from "pizzip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import { type Actor, BILL_FIELDS } from "@/src/books/core";
import { sha256Of } from "@/src/books/funds";
import { db, pool } from "@/src/db/index";
import { bills, claimants, claims, documents } from "@/src/db/schema";
import * as HW from "@/app/_home/words";
import { claimAct } from "./act";
import { type FilesDeps, makeFiles } from "./files";
import { readClaimPage } from "./load";
import * as W from "./words";

const books = createBooks({ db, now: () => new Date("2026-12-23T06:30:00.000Z"), enqueue: async () => {} });
const PROFILE = { fullName: "Kim Possible", employeeCode: "LAB-0042", designation: "Research Scholar" };
const MAIL = { to: ["accounts@example.org"], cc: ["labhead@example.org"], subject: "Reimbursement {claim_name}", body: "Please find {claim_name} for {total}.\n{breakdown}" };
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const person = async (name: string, admin = false): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: admin ? ["claimant", "admin"] : ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const fund = async (actor: Actor, mail: typeof MAIL | null = MAIL) => {
  const e = ok(await books.execute(actor, { type: "CreateFund", name: `Toontown grant ${randomUUID().slice(0, 6)}`, mail })).events[0];
  if (e?.type !== "FundCreated") throw new Error("expected a fund");
  return e.fundId;
};
const fileOf = (id: number) => Uint8Array.from({ length: 400 }, (_, i) => (i < 4 ? (id >>> (8 * i)) & 255 : (i + id) % 251));
/** A shop payment in the fund whose bill is a Paperless document Dues took for the person. */
const billed = async (actor: Actor, fundId: string, paise: number, whatFor: string) => {
  const doc = 1_000_000 + Math.floor(Math.random() * 1_000_000_000);
  const [logged, added] = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: { paise, currency: "INR" }, paidOn: "2026-12-12", payee: "Gizmo Parts Bazaar", whatFor, fundId })).events;
  if (logged?.type !== "ExpenseLogged" || added?.type !== "BillAdded") throw new Error("expected a payment");
  await db.update(bills).set({ kind: "invoice", billNo: `GPB-${doc}`, billDate: "2026-12-12", paperlessId: doc, fulfilledOn: "2026-12-12", confirmedFields: [...BILL_FIELDS] }).where(eq(bills.id, added.billId));
  await db.insert(documents).values({ paperlessId: doc, claimantId: actor.claimantId, billId: added.billId, checksum: sha256Of(fileOf(doc)) });
  const [b] = await db.select({ reference: bills.reference }).from(bills).where(eq(bills.id, added.billId));
  return { billId: added.billId, ref: b!.reference };
};
const draft = async (actor: Actor, ...billIds: string[]) => {
  const c = ok(await books.execute(actor, { type: "CreateClaim", billIds })).events.find((x) => x.type === "ClaimCreated");
  if (c?.type !== "ClaimCreated") throw new Error("expected a claim");
  return c.claimId;
};
const paperless = (gone = false): FilesDeps["paperless"] => ({
  async getDocument(id) {
    return gone ? { status: "not_found" } : { status: "ok", value: { id, owner: null, ownerEmail: null, ownedByDues: false, checksum: "0".repeat(64), mime: "application/pdf", text: "", type: null, tags: [], fields: {}, created: "2026-12-12", newest: { checksum: sha256Of(fileOf(id)), version: id } } };
  },
  async download(id) {
    return gone ? { status: "not_found" } : { status: "ok", value: fileOf(id) };
  },
});
const deps = (over: Partial<FilesDeps> = {}): FilesDeps => ({
  books,
  profile: async () => PROFILE,
  paperless: paperless(),
  converter: { convert: async () => ({ ok: true, pdf: new TextEncoder().encode("%PDF-fake") }) },
  shrinker: { shrink: async () => null },
  textLayer: { source: { name: "pdfium-text-layer", model: "", version: "fake" }, read: async () => [] },
  genericForm: new Uint8Array(readFileSync("src/claims/claim-form.docx")),
  pageImage: async () => new Uint8Array([0xff, 0xd8, 0xff]),
  ...over,
});
const nameOf = async (id: string) => (await db.select({ name: claims.name }).from(claims).where(eq(claims.id, id)))[0]?.name ?? null;

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

/** A name stored on a bill as NameBillFiles keeps it; straight to the row, so names that clash (stored before a later
 * month renamed the claim, or on a bill moved onto the draft) can be set up too: NameBillFiles itself never stores a clash. */
const storeName = (billId: string, fileName: string) => db.update(bills).set({ fileName }).where(eq(bills.id, billId));

describe("Make the files", () => {
  it("9: names the claim and returns the files the package holds, in its order, with their sizes, the mail, the zip and the bills' digest", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const a = await billed(kim, f, 118_050, "Solder wire");
    const b = await billed(kim, f, 86_550, "Multimeter probes");
    const id = await draft(kim, a.billId, b.billId);
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    expect(made.name).toBe("2026/December1");
    expect(made.folder).toBe("2026-December1");
    expect(await nameOf(id)).toBe("2026/December1");
    expect(made.files.map((x) => [x.name, x.size])).toEqual([
      ["December_Reimbursement_Form-1.pdf", 9],
      ["Solder wire Invoice.pdf", 400],
      ["Multimeter probes Invoice.pdf", 400],
      ["mail.txt", expect.any(Number)],
    ]);
    expect(Object.keys(new PizZip(made.zip).files)).toEqual(made.files.map((x) => x.name));
    expect(made.mail).toMatchObject({ to: MAIL.to, cc: MAIL.cc, subject: "Reimbursement 2026/December1" });
    expect(made.linesDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(made.page).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    // the claim keeps a copy of the templates the files were made with (4.8f, owner Q9)
    const [kept] = await db.select({ copy: claims.templateCopy }).from(claims).where(eq(claims.id, id));
    // the fund sets no form file, so the copy names the built-in form by the sha256 of the bytes filled
    const builtIn = { key: "built-in", sha256: createHash("sha256").update(readFileSync("src/claims/claim-form.docx")).digest("hex") };
    expect(kept!.copy).toEqual({ mail: MAIL, fileNamePattern: null, claimNamePattern: null, form: builtIn });
    // a template edit after the files were made (a new form file and a new mail) leaves the copy as it was
    const gru = await person("Gru", true);
    const stored = await books.storeFormTemplate(gru, new PizZip(readFileSync("src/claims/claim-form.docx")).file("customXml/edited.xml", randomUUID()).generate({ type: "uint8array" }));
    if (!stored.ok) throw new Error("expected a stored form");
    ok(await books.execute(kim, { type: "EditFund", fundId: f, formTemplate: stored.id, mail: { ...MAIL, subject: "Edited {claim_name}" } }));
    expect((await db.select({ copy: claims.templateCopy }).from(claims).where(eq(claims.id, id)))[0]!.copy).toEqual(kept!.copy);
    // made again in the same month: the name stays
    const again = await makeFiles(deps(), kim, id);
    expect(again.ok && again.name).toBe("2026/December1");
  });

  it("stale files: the page's read carries the claim's lines digest, computed as the build's; a change to the bills changes it", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const [a, b] = [await billed(kim, f, 10_000, "Solder wire"), await billed(kim, f, 20_000, "Glue sticks")];
    const id = await draft(kim, a.billId, b.billId);
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    const page = async () => (await readClaimPage(books, kim, id, { name: "Kim" }))!.linesDigest;
    expect(await page()).toBe(made.linesDigest);
    ok(await books.execute(kim, { type: "RemoveBill", billId: b.billId }));
    expect(await page()).not.toBe(made.linesDigest);
  });

  // 4.8m, the form made is the form sent (design §6). Two tests, each under the 5 s limit over a tunnel.
  const sentClaim = async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const [a, b] = [await billed(kim, f, 10_000, "Solder wire"), await billed(kim, f, 20_000, "Glue sticks")];
    const id = await draft(kim, a.billId, b.billId);
    const send = { type: "SubmitClaim", claimId: id, submittedOn: "2026-12-23" };
    const sendWith = (made: string, fingerprint?: string) => claimAct(books, kim, id, send, fingerprint, undefined, { today: "2026-12-23", made });
    return { kim, id, b, sendWith };
  };
  it("4.8m: Make the files attaches the form; a line changed since by any path (here its What for) refuses Yes, I sent it in plain words, nothing sent", async () => {
    const { kim, id, b, sendWith } = await sentClaim();
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    const [{ expenseId }] = (await db.select({ expenseId: bills.expenseId }).from(bills).where(eq(bills.id, b.billId))) as [{ expenseId: string }];
    ok(await books.execute(kim, { type: "CorrectExpense", expenseId, whatFor: "Hot glue sticks" }));
    expect(await sendWith(made.linesDigest)).toEqual({ ok: false, said: W.SEND_REFUSED.changed });
    expect((await db.select({ status: claims.status }).from(claims).where(eq(claims.id, id)))[0]?.status).toBe("draft");
  });
  it("4.8m, preview = result: the files made send the claim; what Go ahead lists is what runs", async () => {
    const { kim, id, sendWith } = await sentClaim();
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    const pre = await sendWith(made.linesDigest);
    if (!pre.ok || pre.state !== "preview") throw new Error(JSON.stringify(pre));
    expect(pre.lines.map(HW.plain)).toEqual(["Claim 2026/December1 moves to Sent, waiting for money.", "Its 2 bills can't change until the money comes or you take the claim back.", "Its name is fixed from now on."]);
    const done = await sendWith(made.linesDigest, pre.fingerprint);
    expect(done.ok && done.state === "done" && done.lines.map(HW.plain)).toEqual(["Claim 2026/December1 is sent, waiting for money.", "Its 2 bills can't change until the money comes or you take the claim back.", "Its name is fixed from now on.", "Nothing for you to do until it comes."]);
  });

  it("4.8f (owner Q9, 29 Dec): sent, recalled, made again and sent again, the copy is the new files' templates and the first-sent copy stays the first", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const id = await draft(kim, (await billed(kim, f, 10_000, "Solder wire")).billId);
    const copies = async () => (await db.select({ copy: claims.templateCopy, first: claims.firstSentCopy }).from(claims).where(eq(claims.id, id)))[0]!;
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    expect((await copies()).first).toBeNull(); // made, never sent: no first-sent copy
    ok(await books.execute(kim, { type: "SubmitClaim", claimId: id, submittedOn: "2026-12-23", formDigest: made.linesDigest }));
    expect((await copies()).copy?.mail).toEqual(MAIL);
    expect((await copies()).first?.mail).toEqual(MAIL);
    ok(await books.execute(kim, { type: "RecallClaim", claimId: id }));
    ok(await books.execute(kim, { type: "EditFund", fundId: f, mail: { ...MAIL, subject: "Second try {claim_name}" } }));
    expect((await copies()).copy?.mail).toEqual(MAIL); // recalled, not yet made again: the copy is still the sent files'
    const again = await makeFiles(deps(), kim, id);
    if (!again.ok) throw new Error(JSON.stringify(again));
    expect((await copies()).copy?.mail).toEqual({ ...MAIL, subject: "Second try {claim_name}" });
    ok(await books.execute(kim, { type: "SubmitClaim", claimId: id, submittedOn: "2026-12-24", formDigest: again.linesDigest }));
    expect(await copies()).toMatchObject({ copy: { mail: { ...MAIL, subject: "Second try {claim_name}" } }, first: { mail: MAIL } });
  });

  it("first sent with no copy (no files made): a later resend never becomes the first-sent copy", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const id = await draft(kim, (await billed(kim, f, 10_000, "Solder wire")).billId);
    const first = async () => (await db.select({ first: claims.firstSentCopy }).from(claims).where(eq(claims.id, id)))[0]!.first;
    ok(await books.execute(kim, { type: "NameClaim", claimId: id })); // named, no files made: no copy to keep
    ok(await books.execute(kim, { type: "SubmitClaim", claimId: id, submittedOn: "2026-12-23" }));
    ok(await books.execute(kim, { type: "RecallClaim", claimId: id }));
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    ok(await books.execute(kim, { type: "SubmitClaim", claimId: id, submittedOn: "2026-12-24", formDigest: made.linesDigest }));
    expect(await first()).toBeNull();
  });

  it("a fund with no mail: no mail.txt and no mail", async () => {
    const kim = await person("Kim");
    const f = await fund(kim, null);
    const id = await draft(kim, (await billed(kim, f, 10_000, "Solder wire")).billId);
    const made = await makeFiles(deps(), kim, id);
    expect(made.ok && made.files.map((x) => x.name)).toEqual(["December_Reimbursement_Form-1.pdf", "Solder wire Invoice.pdf"]);
    expect(made.ok && made.mail).toBeNull();
  });

  it("Q14: an unknown mail variable makes the files; the mail keeps it as typed and names it for marking", async () => {
    const kim = await person("Kim");
    const f = await fund(kim, { ...MAIL, subject: "Reimbursement {claim_name} from {claimnt}", body: "Dear sir, {claimnt} asks {total}." });
    const id = await draft(kim, (await billed(kim, f, 10_000, "Solder wire")).billId);
    const made = await makeFiles(deps(), kim, id);
    expect(made).toMatchObject({ ok: true, unknownInMail: ["claimnt"], mailFrom: { mine: false, mayEdit: true }, mail: { body: "Dear sir, {claimnt} asks ₹100.00." } });
    expect(made.ok && made.mail?.subject).toMatch(/^Reimbursement .+ from \{claimnt\}$/);
  });

  it("Q14: an unknown file-name variable refuses in the file names' words, naming it; a bad Word file keeps the form's words", async () => {
    const kim = await person("Kim");
    const name = `Toontown grant ${randomUUID().slice(0, 6)}`;
    const e = ok(await books.execute(kim, { type: "CreateFund", name, mail: MAIL, fileNamePattern: "{whatt} {kind}" })).events[0];
    if (e?.type !== "FundCreated") throw new Error("expected a fund");
    const id = await draft(kim, (await billed(kim, e.fundId, 10_000, "Solder wire")).billId);
    expect(await makeFiles(deps(), kim, id)).toEqual({ ok: false, said: W.REFUSED.fileNames(name, ["whatt"]) });
    expect(W.REFUSED.fileNames("Makerspace", ["whatt"])).toBe("The Makerspace fund's file names use {whatt}, which Dues doesn't fill. Ask the person who added the Makerspace fund, or an admin, to fix its file names.");
    const f2 = await fund(kim);
    const id2 = await draft(kim, (await billed(kim, f2, 10_000, "Solder wire")).billId);
    expect(await makeFiles(deps({ genericForm: new Uint8Array([1, 2, 3]) }), kim, id2)).toMatchObject({ ok: false, said: expect.stringContaining("form can't be filled") });
    expect(await nameOf(id)).toBeNull();
  });

  it("own only: another's claim, an admin's look too, is refused and stays unnamed", async () => {
    const [kim, minnie] = [await person("Kim"), await person("Minnie", true)];
    const f = await fund(kim);
    const id = await draft(kim, (await billed(kim, f, 10_000, "Solder wire")).billId);
    expect(await makeFiles(deps(), minnie, id)).toEqual({ ok: false, said: W.REFUSED.gone });
    expect(await nameOf(id)).toBeNull();
  });

  it("a bill on the claim that is not checked: refused, naming it, until it is checked or taken off; nothing is named", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const [a, b] = [await billed(kim, f, 10_000, "Solder wire"), await billed(kim, f, 20_000, "Glue sticks")];
    const id = await draft(kim, a.billId, b.billId);
    await db.update(bills).set({ confirmedFields: [] }).where(eq(bills.id, b.billId));
    expect(await makeFiles(deps(), kim, id)).toEqual({ ok: false, said: W.REFUSED.toCheck([b.ref]) });
    expect(await nameOf(id)).toBeNull();
    ok(await books.execute(kim, { type: "RemoveBill", billId: b.billId }));
    expect((await makeFiles(deps(), kim, id)).ok).toBe(true);
  });

  it("file names (SPEC 29 Dec §3, §7): each bill file names its bill, renamed with what was typed when Dues changed it; a clash of names is refused in the new words", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const [a, b, c] = [await billed(kim, f, 10_000, "Solder"), await billed(kim, f, 20_000, "Rivets"), await billed(kim, f, 30_000, "Wire")];
    const id = await draft(kim, a.billId, b.billId, c.billId);
    await storeName(a.billId, "Solder: flux");
    await storeName(b.billId, "Club Kit");
    const made = await makeFiles(deps(), kim, id);
    if (!made.ok) throw new Error(JSON.stringify(made));
    expect(made.files.map((x) => [x.name, x.billId, x.typed])).toEqual([
      ["December_Reimbursement_Form-1.pdf", null, null],
      ["Solder flux.pdf", a.billId, { text: "Solder: flux", changed: true }],
      ["Club Kit.pdf", b.billId, { text: "Club Kit", changed: false }],
      ["Wire Invoice.pdf", c.billId, null],
      ["mail.txt", null, null],
    ]);
    await storeName(c.billId, "club kit");
    // the words are built per group: one on mail.txt's name, two on another
    await storeName(a.billId, "mail");
    expect(await makeFiles(deps(), kim, id)).toEqual({
      ok: false,
      said: `${a.ref}'s file can't be named mail: the form or mail.txt has that name. Change it under File names. ${b.ref} and ${c.ref} would both be named Club Kit. Change one of them under File names. Then make the files.`,
    });
    expect(W.REFUSED.clash([{ name: "Club Kit", refs: ["B-1", "B-2", "B-3"] }])).toBe("B-1, B-2 and B-3 would all be named Club Kit. Change all but one under File names. Then make the files.");
  });

  it("7: each refusal is said in plain words, naming the bill; nothing is named", async () => {
    const kim = await person("Kim");
    const f = await fund(kim);
    const a = await billed(kim, f, 10_000, "Solder wire");
    const id = await draft(kim, a.billId);
    expect(await makeFiles(deps({ profile: async () => ({ ...PROFILE, employeeCode: "" }) }), kim, id)).toEqual({ ok: false, said: W.REFUSED.profile(["employeeCode"]), profile: true });
    expect(await makeFiles(deps({ paperless: paperless(true) }), kim, id)).toEqual({ ok: false, said: W.REFUSED.missing(a.ref) });
    expect(await makeFiles(deps({ converter: { convert: async () => ({ ok: false, code: "converter_unavailable" }) } }), kim, id)).toEqual({ ok: false, said: W.REFUSED.converter });
    expect(await makeFiles(deps({ paperless: { ...paperless(), download: async () => ({ status: "too_big" }) } }), kim, id)).toEqual({ ok: false, said: W.REFUSED.fileTooBig(a.ref) });
    expect(await nameOf(id)).toBeNull();
    expect(W.REFUSED.profile(["fullName", "designation"])).toBe("Dues couldn't fill the form: your full name and designation are missing. Add them under Your details, then make the files.");
  });
});
