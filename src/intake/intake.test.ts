import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type DocumentReason, READER_SIGNED_OUT } from "@/src/books/books";
import { claimantsForPaperlessUser } from "@/src/claimants/claimants";
import type { Actor, LogExpense } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { auditLog, bills, claimants, claims, documentProblems, documents, expenses, ledgerLines, readings } from "@/src/db/schema";
import type { Annotation, DocumentId, Paperless, PaperlessDocument } from "@/src/paperless/paperless";
import type { ExtractResult, RawExtraction } from "@/src/reading/extractor";
import { cannedPageText } from "@/src/reading/page-text";
import { reader } from "@/src/reading/read";
import { createReadings } from "@/src/reading/store";
import { WRITE_BACK, writeBack } from "@/src/reactions/paperless";
import { createIntake, imagesOf, orderRefIn } from "./intake";
import { type IntakeJob, runIntakeJob, sendIntake, sweepInbox, sweepSignedOut } from "./jobs";

// Intake (tasks 3.7, 3.8) through its Interface against a real Postgres: a fake paperless, a scripted reader, real Books.
// Fictional shops and Cartoon Network Claimants only.

let clock = new Date("2026-12-10T09:00:00.000Z");
const jobs: unknown[] = [];
const books = createBooks({ db, now: () => clock, enqueue: async (_tx, job) => void jobs.push(job) });

// The in-memory Paperless fake (design §4 Seam): documents by id; nothing written back here.
const docs = new Map<DocumentId, PaperlessDocument>();
const downloads: { id: DocumentId; version: number | undefined }[] = [];
const paperless: Paperless = {
  getDocument: async (id) => (docs.has(id) ? { status: "ok", value: docs.get(id)! } : { status: "not_found" }),
  // Each version's file is its own; every download is recorded, with the version it asked for.
  download: async (id, _kind, version) => (downloads.push({ id, version }), docs.has(id) ? { status: "ok", value: new TextEncoder().encode(`file ${id}@${version ?? "newest"}`) } : { status: "not_found" }),
  annotate: async (_id: DocumentId, _a: Annotation) => ({ status: "ok", value: undefined }),
  upload: async () => ({ status: "rejected", detail: "not in this fake" }),
  findByChecksum: async () => ({ status: "ok", value: null }),
  listInbox: async () => ({ status: "ok", value: [] }),
};

// The reader answers each document by its id, as scripted by the test.
const answers = new Map<DocumentId, ExtractResult>();
let reading: DocumentId = 0;
const SCRIPTED = { name: "scripted", model: "none", version: "1" };
let extracts = 0; // the reader's paid calls, as the recording fake counts them
const extractor = { source: SCRIPTED, extract: async () => ((extracts++), answers.get(reading) ?? { status: "contract_mismatch" as const, reason: "invalid" as const }) };
const claimantsFor = (email: string) => claimantsForPaperlessUser(db, email);
/** The one Claimant with this email (test setup only). */
const claimantFor = async (email: string) => (await claimantsFor(email))[0];
const intake = createIntake({
  books,
  readings: createReadings(db),
  claimantsFor,
  paperless,
  reader: reader(extractor),
  pageText: cannedPageText({ name: "canned", model: "none", version: "0" }, { status: "unavailable", reason: "unsupported" }),
  now: () => clock,
});
const handle = (id: DocumentId, attempt = 1) => ((reading = id), intake.handleDocument(id, attempt));

let nextId = 9_000_000 + Math.floor(Math.random() * 1_000_000);
type Read = Partial<RawExtraction["invoices"][number]>;
const read = (r: Read): ExtractResult => ({
  status: "read",
  extraction: {
    invoices: [{ kind: "payment_confirmation", vendor_name: null, vendor_gstin: null, bill_number: null, bill_number_label: null, bill_date: null, bill_date_label: null, grand_total: null, grand_total_label: null, ...r }],
  },
});
/** A document owned by the paperless user with this email (null: no owner), read as `answer`. */
function arrives(owner: string | null, answer: ExtractResult, extra: Partial<PaperlessDocument> = {}): DocumentId {
  const id = nextId++;
  const doc = { id, owner: owner === null ? null : 3, ownerEmail: owner, ownedByDues: false, checksum: `${id}`.padStart(64, "0"), mime: "image/jpeg", text: "", type: "Payment proof", tags: ["inbox"], fields: {}, created: "2026-12-10", ...extra };
  docs.set(id, { ...doc, newest: extra.newest ?? { checksum: doc.checksum, version: id } }); // no newer version unless given
  answers.set(id, answer);
  return id;
}

/** A Claimant row; `username` is the email their paperless user has. */
async function claimant(email = `dexter-${randomUUID().slice(0, 8)}@lab.example.org`, name = "Dexter"): Promise<{ actor: Actor; username: string }> {
  const [row] = await db.insert(claimants).values({ sub: `test:${randomUUID()}`, name, email }).returning({ id: claimants.id });
  return { actor: { claimantId: row!.id, roles: ["claimant"], via: "session" }, username: email };
}
const admin: Actor = { claimantId: randomUUID(), roles: ["claimant", "admin"], via: "session" }; // Mandark: a row in beforeAll
/** The admin's items for this document Dues could not take (document_not_taken). */
const notTaken = async (id: DocumentId) => {
  const r = await books.items(admin, clock, "everyone");
  if (!r.ok) throw new Error("items");
  return r.items.filter((i): i is Extract<typeof i, { rule: "document_not_taken" }> => i.rule === "document_not_taken" && i.paperlessId === id);
};
/** The admin's one "reader signed out" item, on this view. */
const readerItems = async (view: "own" | "everyone" = "everyone") => {
  const r = await books.items(admin, clock, view);
  if (!r.ok) throw new Error("items");
  return r.items.filter((i) => i.rule === "reader_signed_out");
};
/** The reason stored for this document (document_problems), as Intake or Books wrote it. */
const problemOf = async (id: DocumentId) => (await db.select({ reason: documentProblems.reason }).from(documentProblems).where(eq(documentProblems.paperlessId, id)))[0]?.reason;
const expensesOf = (actor: Actor) => db.select().from(expenses).where(eq(expenses.claimantId, actor.claimantId)).orderBy(expenses.id);
const rupees = (paise: number) => ({ paise, currency: "INR" as const });
const ok = <R extends { ok: boolean }>(result: R) => {
  if (!result.ok) throw new Error(`expected Ok, got ${JSON.stringify(result)}`);
  return result;
};

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
  await db.insert(claimants).values({ id: admin.claimantId, sub: `test:${randomUUID()}`, name: "Mandark", email: `mandark-${randomUUID().slice(0, 8)}@lab.example.org` });
});
afterAll(() => pool.end());

describe("Intake: payment confirmations (3.7)", () => {
  it("logs an open Expense at once, with the confirmation as Payment proof and the method its hints match", async () => {
    const { actor, username } = await claimant();
    await books.execute(actor, { type: "CreatePaymentMethod", label: "Lab card", hints: { cardLast4: "4242" } });
    await books.execute(actor, { type: "CreatePaymentMethod", label: "Cash" });
    const id = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "₹2,500.00", bill_number: "123456789012", bill_date: "9 Dec 2026" }), {
      text: "Paid ₹2,500 to Sample Electronics from card XXXX 4242",
    });

    const out = await handle(id);
    expect(out).toMatchObject({ kind: "logged" });
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ amountPaise: 250000, payee: "Sample Electronics", paidOn: "2026-12-09", upiRef: "123456789012", kind: "shop", source: "document", whatFor: null });
    const methods = await books.paymentMethods(actor);
    if (!methods.ok) throw new Error("no methods");
    expect(e!.paymentMethodId).toBe(methods.paymentMethods.find((m) => m.label === "Lab card")!.id);
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toMatchObject([{ expenseId: e!.id, upiRef: "123456789012" }]);
    const view = await books.expense(actor, e!.id);
    expect(view).toMatchObject({ ok: true, expense: { status: "open", amount: rupees(250000) } });
  });

  it("leaves the method unset when no hint, or more than one, matches; a marketplace payee is online", async () => {
    const { actor, username } = await claimant();
    await handle(arrives(username, read({ vendor_name: "Robu.in", grand_total: "1,299.00", bill_number: "223456789012" }), { text: "Paid to Robu.in" }));
    expect(await expensesOf(actor)).toMatchObject([{ paymentMethodId: null, kind: "online", paidOn: "2026-12-10" }]);
  });

  it("the same UPI reference attaches to the existing Expense instead of logging a second", async () => {
    const { actor, username } = await claimant();
    await handle(arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "2500", bill_number: "323456789012" })));
    const second = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "2500", bill_number: "323456789012" }));
    expect(await handle(second)).toMatchObject({ kind: "logged", events: [{ type: "PaymentProofAttached" }] });
    const all = await expensesOf(actor);
    expect(all).toHaveLength(1);
    expect(await db.select().from(documents).where(eq(documents.expenseId, all[0]!.id))).toHaveLength(2);
  });

  it("unreadable: an Expense with the document attached, a blank amount and \"Couldn't read\"; entering the amount clears it", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, { status: "contract_mismatch", reason: "invalid" });
    await handle(id);
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ amountPaise: null, source: "document", paidOn: "2026-12-10" });
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toMatchObject([{ expenseId: e!.id, couldntRead: "invalid" }]);
    const items = async () => {
      const r = await books.items(actor, clock);
      return r.ok ? r.items.map((i) => i.rule) : [];
    };
    expect(await items()).toContain("couldnt_read");

    expect(await books.execute(actor, { type: "CorrectExpense", expenseId: e!.id, amount: rupees(45000) })).toMatchObject({ ok: true });
    expect(await items()).not.toContain("couldnt_read");
    const view = await books.expense(actor, e!.id);
    expect(view).toMatchObject({ ok: true, expense: { amount: rupees(45000), openAmount: rupees(0), bills: [{ amount: rupees(45000) }] } });
  });

  it("two unreadables within 10 minutes: the second is offered as \"Same payment as\" the first, never merged; 11 minutes: no offer", async () => {
    const { actor, username } = await claimant();
    clock = new Date("2026-12-10T10:00:00.000Z");
    await handle(arrives(username, read({ vendor_name: "Sample Electronics" })));
    clock = new Date("2026-12-10T10:06:00.000Z");
    await handle(arrives(username, read({ vendor_name: "Sample Electronics" })));
    clock = new Date("2026-12-10T10:30:00.000Z");
    await handle(arrives(username, read({})));
    const [first, second, third] = await expensesOf(actor);
    expect(second!.samePaymentAs).toBe(first!.id);
    expect(third!.samePaymentAs).toBeNull();
    const r = await books.items(actor, clock);
    if (!r.ok) throw new Error("items");
    expect(r.items.filter((i) => i.rule === "same_payment")).toMatchObject([{ expenseId: second!.id, otherId: first!.id, reference: second!.reference, otherReference: first!.reference }]);
  });

  it("a repeat webhook is a no-op", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "250.00", bill_number: "423456789012" }));
    await handle(id);
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" });
    expect(await expensesOf(actor)).toHaveLength(1);
    // And under the lock: the same LogDocument twice logs once.
    const command = { type: "LogDocument", paperlessId: id, read: { type: "payment", amount: rupees(25000), paidOn: "2026-12-10", payee: "X", payeeStandsFor: [], upiRef: null, receivedAt: clock.toISOString() } } as const;
    expect(await books.execute({ ...actor, via: "intake" }, command)).toEqual({ ok: true, events: [], jobs: [] });
    expect(await expensesOf(actor)).toHaveLength(1);
  });

  it("an owner who is not a Claimant: nothing is created, and an admin sees the document", async () => {
    const id = arrives("mandark-not-a-claimant@lab.example.org", read({ grand_total: "10" }));
    expect(await handle(id)).toEqual({ kind: "parked", reason: "unknown_owner" });
    expect(await notTaken(id)).toMatchObject([{ title: `Couldn't add Paperless document #${id}`, text: expect.stringContaining("matches no one in Dues"), claimantId: null }]);
    expect(await notTaken(id)).toHaveLength(1); // the same document again is one item
    const ownerless = arrives(null, read({ grand_total: "10" }));
    expect(await handle(ownerless)).toEqual({ kind: "parked", reason: "no_owner" });
    expect(await notTaken(ownerless)).toMatchObject([{ text: expect.stringContaining("It has no owner in Paperless.") }]);
    // An owner whose paperless user has no email: told apart from no owner, as its remedy differs.
    const emailless = arrives(null, read({ grand_total: "10" }), { owner: 7 });
    expect(await handle(emailless)).toEqual({ kind: "parked", reason: "owner_no_email" });
    expect(await notTaken(emailless)).toMatchObject([{ text: expect.stringContaining("Its owner in Paperless has no email") }]);
    // Only an admin on the Everyone view sees them.
    const own = await books.items(admin, clock);
    expect(own.ok && own.items.some((i) => i.rule === "document_not_taken")).toBe(false);
  });

  it("an admin never reads a raw code: every stored reason, and an unknown one, comes as a title and a sentence", async () => {
    const reasons: DocumentReason[] = [
      "signed_out", "queued", "no_owner", "owner_no_email", "unknown_owner", "owner_email_shared", "not_found", "paperless_unavailable", "failed", "same_file",
      "validation: amount", "validation: total", "validation: checksum", "blocked_duplicate: ledger", "blocked_duplicate: on_claim", "blocked_duplicate: shared", "blocked_duplicate: picked", "not_found: order", "blocked_check: order", "forbidden",
    ];
    const ids = [...reasons, "some_future_code" as DocumentReason].map((reason) => [arrives(null, read({})), reason] as const); // a code a later version writes
    await Promise.all(ids.map(([id, reason]) => books.documentNotTaken(id, reason)));
    const listed = await books.items(admin, clock, "everyone");
    if (!listed.ok) throw new Error("items");
    for (const [id, reason] of ids) {
      const item = listed.items.find((i): i is Extract<typeof i, { rule: "document_not_taken" }> => i.rule === "document_not_taken" && i.paperlessId === id);
      expect(item).toMatchObject({ title: expect.any(String), text: expect.any(String) });
      expect(item).not.toHaveProperty("reason");
      for (const words of [item!.title, item!.text]) {
        expect(words).not.toContain(reason);
        expect(words).not.toMatch(/\b[a-z]+_[a-z_]+\b/); // no snake_case code at all
      }
    }
  });

  it("a duplicate LogDocument refuses is noted with its blocker, in words of its own", async () => {
    const { username } = await claimant();
    const refusing = { ...books, execute: async () => ({ ok: false as const, reason: "blocked_duplicate" as const, blocker: "on_claim" as const }) };
    const id = arrives(username, read({ grand_total: "10" }));
    reading = id;
    const refused = createIntake({ books: refusing, readings: createReadings(db), claimantsFor, paperless, reader: reader(extractor), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    expect(await refused.handleDocument(id)).toEqual({ kind: "rejected", reason: "blocked_duplicate", blocker: "on_claim" });
    expect(await problemOf(id)).toBe("blocked_duplicate: on_claim");
    expect(await notTaken(id)).toMatchObject([{ text: expect.stringContaining("already on a claim, so it would be claimed twice") }]);
  });

  it("matches the owner only by the whole email, any case: never by its local part, never on another domain, never one of several", async () => {
    const local = `mandark-${randomUUID().slice(0, 8)}`;
    const { actor } = await claimant(`${local}@lab.example.org`);
    // The same local part on another domain, and the bare local part as paperless's username might be: not this Claimant.
    expect(await handle(arrives(`${local}@evil.example.com`, read({ grand_total: "10" })))).toEqual({ kind: "parked", reason: "unknown_owner" });
    expect(await handle(arrives(local, read({ grand_total: "10" })))).toEqual({ kind: "parked", reason: "unknown_owner" });
    expect(await expensesOf(actor)).toHaveLength(0);
    expect(await handle(arrives(`${local.toUpperCase()}@Lab.Example.org`, read({ grand_total: "10" })))).toMatchObject({ kind: "logged" });
    expect(await expensesOf(actor)).toHaveLength(1);
    // Two Claimants with one email: neither is guessed.
    const twice = `courage-${randomUUID().slice(0, 8)}@farm.example.org`;
    await claimant(twice);
    await claimant(twice);
    const shared = arrives(twice, read({ grand_total: "10" }));
    expect(await handle(shared)).toEqual({ kind: "parked", reason: "owner_email_shared" });
    expect(await notTaken(shared)).toMatchObject([{ text: expect.stringContaining("belongs to more than one person in Dues") }]);
  });

  it("the reader asks to read again later: the retry and the next attempt pass through, nothing is logged", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, { status: "unavailable", reason: "transient" });
    expect(await handle(id, 1)).toEqual({ kind: "retry", afterMs: 120_000, attempt: 2, outages: 0 });
    expect(await expensesOf(actor)).toHaveLength(0);
  });
});

// Order confirmations (SPEC-people §4; task 3.8b): Payment proof of the one payment they match, never a Bill; no match logs
// nothing (owner Q4 is open), noted for an admin as any document Dues can't place.
describe("Intake: order confirmations (3.8b)", () => {
  const order = (r: Read, orderNo: string | null) => [read({ kind: "order_confirmation", vendor_name: "Sample Electronics", bill_date: "5 Dec 2026", ...r }), { text: orderNo ? `Thanks for your order. Order Number: ${orderNo}` : "Thanks for your order." }] as const;
  /** A screenshot of a ₹2,500.00 payment to Sample Electronics on 9 Dec: Intake guesses Shop. */
  const screenshot = async (username: string, actor: Actor) => {
    await handle(arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "₹2,500.00", bill_number: `${Date.now()}`.slice(-12).padStart(12, "7"), bill_date: "9 Dec 2026" })));
    const [e] = await expensesOf(actor);
    return e!;
  };
  const billsOf = (expenseId: string) => db.select().from(bills).where(eq(bills.expenseId, expenseId));

  it("attaches to the one payment matching amount ±₹1, ±10 days and shop: Payment proof, its order number filled, a guessed kind made Online order; never a Bill", async () => {
    const { actor, username } = await claimant();
    const e = await screenshot(username, actor);
    expect(e.kind).toBe("shop");
    const id = arrives(username, ...order({ grand_total: "₹2,500.80" }, "SE-778812"));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const after = await expensesOf(actor);
    expect(after).toHaveLength(1); // no new payment
    expect(after[0]).toMatchObject({ id: e.id, orderRef: "SE-778812", kind: "online", amountPaise: 250000 });
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toMatchObject([{ expenseId: e.id, billId: null }]);
    expect(await billsOf(e.id)).toMatchObject([{ paperlessId: null, fulfilledOn: null }]); // its one bill still to come, now with the goods
  });

  it("its order number alone finds the payment; an order number set is never overwritten", async () => {
    const { actor, username } = await claimant();
    ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(90000), paidOn: "2026-11-01", payee: "Dexter's Lab Supplies", orderRef: "DL-445566" }));
    const id = arrives(username, ...order({ grand_total: "₹1,500.00", vendor_name: "Somewhere Else" }, "DL-445566"));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ orderRef: "DL-445566", kind: "shop" }); // typed by its Claimant: not a guess
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toMatchObject([{ expenseId: e!.id }]);
  });

  // Invoice-first (Q7, 29 Dec): a payment logged from its invoice takes its order confirmation, and a payment screenshot
  // after it still finds that same payment (#123's P1): the confirmation is no payment proof.
  const proofsOf = (expenseId: string) => db.select({ paperlessId: documents.paperlessId }).from(documents).where(eq(documents.expenseId, expenseId)).orderBy(documents.paperlessId);
  const invoiceFirst = async (username: string, actor: Actor) => {
    await handle(arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Electronics", bill_number: `SE-${Date.now()}`, bill_date: "5 Dec 2026", grand_total: "2,500.00" }), { type: "Invoice" }));
    const [invoiceOnly] = await expensesOf(actor);
    const confirmation = arrives(username, ...order({ grand_total: "₹2,500.00" }, "SE-909090"));
    expect(await handle(confirmation)).toMatchObject({ kind: "logged", events: expect.arrayContaining([expect.objectContaining({ type: "PaymentProofAttached", expenseId: invoiceOnly!.id })]) });
    return { invoiceOnly: invoiceOnly!, confirmation };
  };
  it("invoice then its order confirmation: one payment, the confirmation its proof and its order number filled", async () => {
    const { actor, username } = await claimant();
    const { invoiceOnly, confirmation } = await invoiceFirst(username, actor);
    expect(await expensesOf(actor)).toMatchObject([{ id: invoiceOnly.id, orderRef: "SE-909090" }]);
    expect(await proofsOf(invoiceOnly.id)).toEqual([{ paperlessId: confirmation }]);
  });
  it("invoice, order confirmation, then payment screenshot: ONE payment holding both proofs", async () => {
    const { actor, username } = await claimant();
    const { invoiceOnly, confirmation } = await invoiceFirst(username, actor);
    const shot = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "₹2,500.00", bill_number: `${Date.now()}`.slice(-12).padStart(12, "6"), bill_date: "6 Dec 2026" }));
    expect(await handle(shot)).toMatchObject({ kind: "logged", events: [{ type: "PaymentProofAttached", expenseId: invoiceOnly.id }] });
    expect(await expensesOf(actor)).toMatchObject([{ id: invoiceOnly.id, paidOn: "2026-12-06" }]);
    expect(await proofsOf(invoiceOnly.id)).toEqual([{ paperlessId: confirmation }, { paperlessId: shot }]);
  });

  it("the same confirmation file under a second Paperless number is not added again: the admin note names the payment (Q2, 29 Dec)", async () => {
    const { actor, username } = await claimant();
    const e = await screenshot(username, actor);
    const first = arrives(username, ...order({ grand_total: "₹2,500.00" }, "SE-121212"));
    expect(await handle(first)).toMatchObject({ kind: "logged" });
    const [answer, text] = order({ grand_total: "₹2,500.00" }, "SE-121212");
    const again = arrives(username, answer, { ...text, checksum: docs.get(first)!.checksum });
    expect(await handle(again)).toMatchObject({ kind: "rejected" });
    expect(await proofsOf(e.id)).toHaveLength(2); // its screenshot and the first confirmation, never the second
    expect(await db.select().from(documents).where(eq(documents.paperlessId, again))).toEqual([]);
    expect(await notTaken(again)).toMatchObject([{ text: `This order confirmation is already on ${e.reference}. Nothing for you to do.`, resend: false }]);
  });

  // Fix round 1 (#126, P2): a duplicate refused for a payment that is gone since is not stuck: its note names no gone
  // payment and offers Send again, which takes it to the payment it now fits.
  for (const gone of ["deleted", "closed"] as const) {
    it(`a duplicate confirmation refused for a payment ${gone} since: Send again takes it to the right payment`, async () => {
      const { actor, username } = await claimant();
      const e = await screenshot(username, actor);
      const first = arrives(username, ...order({ grand_total: "₹2,500.00" }, null));
      expect(await handle(first)).toMatchObject({ kind: "logged" });
      const [answer, text] = order({ grand_total: "₹2,500.00" }, null);
      const again = arrives(username, answer, { ...text, checksum: docs.get(first)!.checksum });
      expect(await handle(again)).toMatchObject({ kind: "rejected" });
      ok(await books.execute(actor, gone === "deleted" ? { type: "DeleteExpense", expenseId: e.id } : { type: "CloseExpense", expenseId: e.id, reason: "written_off", refunds: {} }));
      const [note] = await notTaken(again);
      expect(note).toMatchObject({ resend: true });
      expect(note!.text).not.toContain(e.reference);
      const right = await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(250000), paidOn: "2026-12-09", payee: "Sample Electronics" });
      if (!right.ok) throw new Error("setup");
      const rightId = (right.events[0] as { expenseId: string }).expenseId;
      expect(await handle(again)).toMatchObject({ kind: "logged", events: expect.arrayContaining([expect.objectContaining({ type: "PaymentProofAttached", expenseId: rightId })]) });
    });
  }

  it("another order number already set is no match, and no match logs no payment: noted for an admin, in words", async () => {
    const { actor, username } = await claimant();
    ok(await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(250000), paidOn: "2026-12-09", payee: "Sample Electronics", orderRef: "SE-111111" }));
    const other = arrives(username, ...order({ grand_total: "₹2,500.00" }, "SE-222222"));
    expect(await handle(other)).toEqual({ kind: "rejected", reason: "not_found", field: "order" });
    const nothing = arrives(username, ...order({ grand_total: "₹77.00" }, null));
    expect(await handle(nothing)).toEqual({ kind: "rejected", reason: "not_found", field: "order" });
    expect(await expensesOf(actor)).toMatchObject([{ orderRef: "SE-111111" }]); // the one payment, its number kept
    expect(await db.select().from(documents).where(eq(documents.paperlessId, nothing))).toEqual([]);
    expect(await notTaken(nothing)).toMatchObject([{ text: expect.stringContaining("no payment") }]);
  });

  it("two payments that fit: no guess, nothing added, and the admin note says two payments fit (fix round 1, P3)", async () => {
    const { actor, username } = await claimant();
    for (const payee of ["Sample Electronics", "SAMPLE ELECTRONICS"]) ok(await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(250000), paidOn: "2026-12-09", payee }));
    const both = arrives(username, ...order({ grand_total: "₹2,500.00" }, null));
    expect(await handle(both)).toEqual({ kind: "rejected", reason: "blocked_check", field: "order" });
    expect(await notTaken(both)).toMatchObject([{ text: expect.stringContaining("two payments of") }]);
  });
});

describe("Intake: bills (3.7, 3.8)", () => {
  it("invoice first logs an Expense with Payment method \"not recorded\"; a late confirmation attaches and fills it", async () => {
    const { actor, username } = await claimant();
    await books.execute(actor, { type: "CreatePaymentMethod", label: "Lab UPI", hints: { upiHandle: "dexter@okbank" } });
    const bill = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: "SI-0042", bill_date: "3 December 2026", grand_total: "1,180.00" }), { type: "Invoice" });
    await handle(bill);
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ amountPaise: 118000, vendor: "Sample Tools", paidOn: "2026-12-03", paymentMethodId: null, source: "document" });
    const view = await books.expense(actor, e!.id);
    expect(view).toMatchObject({ ok: true, expense: { openAmount: rupees(0), bills: [{ kind: "invoice", billNo: "SI-0042", billDate: "2026-12-03", amount: rupees(118000), status: "ready" }] } });
    // W4.5: the linked document leaves Inbox and shows ready, by the write-back job queued in the same transaction.
    if (!view.ok) return;
    expect(jobs).toContainEqual({ name: WRITE_BACK, data: { billId: view.expense.bills[0]!.id, paperlessId: bill, addTags: ["reimb:ready"], removeTags: ["inbox"] } });

    const confirmation = arrives(username, read({ vendor_name: "Sample Tools", grand_total: "1,179.50", bill_number: "523456789012", bill_date: "5-Dec-2026" }), { text: "UPI dexter@okbank" });
    expect(await handle(confirmation)).toMatchObject({ kind: "logged", events: [{ type: "PaymentProofAttached", expenseId: e!.id }] });
    const after = await expensesOf(actor);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ paidOn: "2026-12-05", upiRef: "523456789012", amountPaise: 118000 });
    expect(after[0]!.paymentMethodId).not.toBeNull();
  });

  it("attaches an exact invoice to a shop payment's Bill, and saves the first invoice's order number on an Order", async () => {
    const { actor, username } = await claimant();
    const shop = await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(45000), paidOn: "2026-12-08", payee: "Courage's Corner Store" });
    const order = await books.execute(actor, { type: "LogExpense", kind: "online", amount: rupees(300000), paidOn: "2026-12-08", payee: "Amazon" });
    if (!shop.ok || !order.ok) throw new Error("setup");
    const shopId = (shop.events[0] as { expenseId: string }).expenseId;
    const orderId = (order.events[0] as { expenseId: string }).expenseId;

    await handle(arrives(username, read({ kind: "receipt", vendor_name: "Courage's Corner Store", bill_number: "CC-17", bill_date: "8 Dec 2026", grand_total: "450.00" }), { type: "Invoice" }));
    expect(await books.expense(actor, shopId)).toMatchObject({ ok: true, expense: { bills: [{ kind: "invoice", billNo: "CC-17", status: "ready" }] } });

    const part = arrives(username, read({ kind: "ecommerce_invoice", vendor_name: "Amazon", bill_number: "AMZ-1", bill_date: "9 Dec 2026", grand_total: "1,000.00" }), {
      type: "Invoice",
      text: "Tax Invoice\nOrder Number: 402-1234567-7654321\nSold by Gizmo Retail",
    });
    await handle(part);
    const [row] = await db.select().from(expenses).where(eq(expenses.id, orderId));
    expect(row!.orderRef).toBe("402-1234567-7654321");
    expect(await books.expense(actor, orderId)).toMatchObject({
      ok: true,
      expense: { bills: [{ amount: rupees(200000), status: "expected" }, { amount: rupees(100000), billNo: "AMZ-1", status: "ready" }] },
    });
  });

  it("an attach that raises a Check emits CheckRaised in the same decision as the attach", async () => {
    const { actor, username } = await claimant();
    for (const payee of ["Sample Tools", "Gizmo Parts Bazaar"]) await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(90000), paidOn: "2026-12-08", payee });
    const out = await handle(arrives(username, read({ kind: "tax_invoice", vendor_name: "Somewhere Else", bill_number: "SE-1", bill_date: "8 Dec 2026", grand_total: "900.00" }), { type: "Invoice" }));
    expect(out).toMatchObject({ kind: "logged", events: [{ type: "BillDocumentAttached" }, { type: "CheckRaised" }] });
    if (out.kind !== "logged") return;
    const [attached, check] = out.events as unknown as [{ billId: string }, { billId: string; couldAlsoBe: string[] }];
    expect(check.billId).toBe(attached.billId);
    expect(check.couldAlsoBe).toHaveLength(1);
  });

  it("an upload carrying its Expense ID attaches to that Expense with no Check", async () => {
    const { actor, username } = await claimant();
    const logged = await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(70000), paidOn: "2026-12-01", payee: "Sample Tools" });
    if (!logged.ok) throw new Error("setup");
    const id = (logged.events[0] as { expenseId: string }).expenseId;
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, id));
    const out = await handle(arrives(username, read({ kind: "tax_invoice", vendor_name: "Other", bill_number: "X-9", bill_date: "2 Nov 2026", grand_total: "650.00" }), { type: "Invoice", fields: { "Expense ID": reference } }));
    expect(out).toMatchObject({ kind: "logged", events: [{ type: "BillDocumentAttached", expenseId: id, amount: rupees(65000) }] });
  });
});

describe("Intake: what a reader leaves for review", () => {
  it("Same file twice: an identical re-upload is not read or attached; the Claimant is told once which Bill holds it, an admin why", async () => {
    const { actor, username } = await claimant();
    const invoice = read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "450" });
    const first = arrives(username, invoice, { type: "Invoice" });
    const logged = await handle(first);
    expect(logged).toMatchObject({ kind: "logged" });
    const holder = logged.kind === "logged" ? (logged.events.find((e) => e.type === "BillAdded") as { billId: string }).billId : "";
    const [{ reference }] = (await db.select({ reference: bills.reference }).from(bills).where(eq(bills.id, holder))) as [{ reference: string }];
    expect(await db.select({ checksum: documents.checksum }).from(documents).where(eq(documents.paperlessId, first))).toEqual([{ checksum: docs.get(first)!.checksum }]);
    const again = arrives(username, invoice, { type: "Invoice", checksum: docs.get(first)!.checksum });
    const before = extracts;
    expect(await handle(again)).toEqual({ kind: "rejected", reason: "blocked_duplicate", blocker: "file", billIds: [holder] });
    expect(extracts).toBe(before); // never a paid read
    expect(await notTaken(again)).toMatchObject([{ title: `Same file as bill ${reference}` }]);
    expect(await problemOf(again)).toBe("same_file"); // a code: the holding Bill is bill_id, never read from the text
    const noticesOf = async () => {
      const r = await books.notices(actor);
      if (!r.ok) throw new Error("notices");
      return r.notices;
    };
    expect(await noticesOf()).toEqual([{ notice: "same_file", title: "Same file twice", paperlessId: again, billId: holder, reference }]);
    expect(await books.notices((await claimant()).actor)).toEqual({ ok: true, notices: [] }); // the owner's alone
    ok(await books.execute(actor, { type: "AcknowledgeNotice", billId: holder, paperlessId: again }));
    expect(await noticesOf()).toEqual([]);
    // Acknowledged once: the same document again does not bring it back.
    await handle(again);
    expect(await noticesOf()).toEqual([]);
    expect(await books.execute(actor, { type: "AcknowledgeNotice", billId: holder, paperlessId: again })).toEqual({ ok: false, reason: "invalid_transition" });
  });

  it("Same file from two people: the second person's copy is taken in, not refused, and both are asked \"Link as payback?\" (owner Q10)", async () => {
    const [first, second] = [await claimant(undefined, "Mickey"), await claimant()];
    const invoice = read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "470" });
    const one = arrives(first.username, invoice, { type: "Invoice" });
    expect(await handle(one)).toMatchObject({ kind: "logged" });
    // The second copy is not read again: it takes the first copy's Reading (same file, same reader).
    const two = arrives(second.username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_date: "3 Dec 2026", grand_total: "470" }), { type: "Invoice", checksum: docs.get(one)!.checksum });
    expect(await handle(two)).toMatchObject({ kind: "logged" });
    expect(await notTaken(two)).toEqual([]);
    expect(await books.notices(second.actor)).toEqual({ ok: true, notices: [] });
    const asked = async (actor: Actor) => {
      const r = await books.items(actor, clock);
      if (!r.ok) throw new Error("items");
      return r.items.filter((i) => i.rule === "link_as_payback");
    };
    expect(await asked(first.actor)).toEqual([expect.objectContaining({ heldBy: "Dexter", next: "mark_payback" })]);
    expect(await asked(second.actor)).toEqual([expect.objectContaining({ heldBy: "Mickey", next: "mark_payback" })]);
  });

  it("Same file twice whose holding Bill's Expense is then deleted: the delete queues its intake again, and its Undo never takes it back", async () => {
    const { actor, username } = await claimant();
    const invoice = read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "460" });
    const first = arrives(username, invoice, { type: "Invoice" });
    const logged = await handle(first);
    if (logged.kind !== "logged") throw new Error("setup");
    const holder = (logged.events.find((e) => e.type === "BillAdded") as { billId: string; expenseId: string });
    const [{ reference }] = (await db.select({ reference: bills.reference }).from(bills).where(eq(bills.id, holder.billId))) as [{ reference: string }];
    const again = arrives(username, invoice, { type: "Invoice", checksum: docs.get(first)!.checksum });
    expect(await handle(again)).toMatchObject({ kind: "rejected", blocker: "file" });
    // The parked document is sent to Intake again, as paperless's webhook would, in the delete's own transaction.
    expect((ok(await books.execute(actor, { type: "DeleteExpense", expenseId: holder.expenseId })) as { jobs: readonly unknown[] }).jobs).toContainEqual({ name: "intake", data: { paperlessId: again, attempt: 1 } });
    expect(await notTaken(again)).toMatchObject([{ title: "Being added", text: expect.stringContaining(`The expense holding bill ${reference}, the same file, was deleted`) }]);
    const taken = await handle(again);
    if (taken.kind !== "logged") throw new Error(`expected it taken, got ${JSON.stringify(taken)}`);
    expect(await notTaken(again)).toEqual([]);
    // One file never sits on two live Bills: the Undo is refused, naming the Bill that holds it now, and nothing changes.
    const nowHolder = (taken.events.find((e) => e.type === "BillAdded") as { billId: string }).billId;
    expect(await books.execute(actor, { type: "UndoDeleteExpense", expenseId: holder.expenseId })).toEqual({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [nowHolder] });
    expect(await db.select({ deletedAt: expenses.deletedAt }).from(expenses).where(eq(expenses.id, holder.expenseId))).toEqual([{ deletedAt: expect.any(Date) }]);
    expect(await db.select({ billId: documents.billId }).from(documents).where(eq(documents.paperlessId, again))).toEqual([{ billId: nowHolder }]);
  });

  it("an invoice whose total can't be read is a Bill stopped for review, never Payment proof; its number is no UPI reference", async () => {
    const { actor, username } = await claimant();
    const before = jobs.length;
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: "SI-0077", bill_date: "3 Dec 2026", grand_total: null }), { type: "Invoice" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ amountPaise: null, upiRef: null, vendor: "Sample Tools", paidOn: "2026-12-03" });
    const view = await books.expense(actor, e!.id);
    expect(view).toMatchObject({ ok: true, expense: { bills: [{ kind: "invoice", billNo: "SI-0077", amount: null }] } });
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toMatchObject([{ expenseId: null, upiRef: null }]);
    expect(jobs.length).toBe(before); // not ready: the document stays in paperless's Inbox
    const r = await books.items(actor, clock);
    expect(r.ok && r.items.filter((i) => i.rule === "couldnt_read")).toMatchObject([{ expenseId: e!.id }]);
  });

  it("a bill date Books refuses still logs the document, with the date left for review (W4: any document is logged)", async () => {
    const { actor, username } = await claimant();
    // No readable date, and paperless's own date is after today: no date at all.
    const id = arrives(username, read({ kind: "receipt", vendor_name: "Sample Tools", bill_number: "R-1", grand_total: "300.00" }), { type: "Invoice", created: "2027-01-05" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ amountPaise: 30000, paidOn: null });
    const view = await books.expense(actor, e!.id);
    expect(view).toMatchObject({ ok: true, expense: { bills: [{ amount: rupees(30000), billDate: null, status: "expected" }] } });
    const r = await books.items(actor, clock);
    expect(r.ok && r.items.filter((i) => i.rule === "couldnt_read")).toMatchObject([{ expenseId: e!.id }]);
    // The date entered: the Bill is ready (marked as differing from its document, as any value entered on one is).
    if (!view.ok) return;
    const billId = view.expense.bills[0]!.id;
    expect(await books.execute(actor, { type: "CorrectBill", billId, billDate: "2026-12-04" })).toMatchObject({ ok: true });
    expect(await books.expense(actor, e!.id)).toMatchObject({ ok: true, expense: { bills: [{ billDate: "2026-12-04", status: "ready" }] } });
  });

  it("dates by today in Kolkata, not UTC: at 00:30 IST a bill dated today is today, not the future", async () => {
    const { actor, username } = await claimant();
    clock = new Date("2026-12-10T19:00:00.000Z"); // 11 Dec, 00:30 in Kolkata; still 10 Dec in UTC
    await handle(arrives(username, read({ kind: "receipt", vendor_name: "Sample Tools", bill_number: "R-2", bill_date: "11 Dec 2026", grand_total: "120.00" }), { type: "Invoice", created: "2026-12-01" }));
    expect(await expensesOf(actor)).toMatchObject([{ paidOn: "2026-12-11" }]);
    clock = new Date("2026-12-10T09:00:00.000Z");
  });

  it("clips what the reader wrote to sensible lengths", async () => {
    const { actor, username } = await claimant();
    const long = "Z".repeat(5000);
    await handle(arrives(username, read({ vendor_name: long, grand_total: "10.00", bill_number: `9${"1".repeat(500)}` })));
    const [e] = await expensesOf(actor);
    expect(e!.payee!.length).toBe(200);
    expect(e!.upiRef!.length).toBe(64);
    await handle(arrives(username, read({ kind: "tax_invoice", vendor_name: long, bill_number: long, bill_date: "3 Dec 2026", grand_total: "77.00" }), { type: "Invoice" }));
    const bill = (await expensesOf(actor)).find((x) => x.vendor);
    expect(bill!.vendor!.length).toBe(200);
    const view = await books.expense(actor, bill!.id);
    expect(view.ok && view.expense.bills[0]!.billNo!.length).toBe(64);
  });
});

describe("Intake: Readings (3.2b)", () => {
  it("stores the Reading it got, with its reader and nothing but the extraction, and folds it into the Bill, vendor and GSTIN too", async () => {
    const { actor, username } = await claimant();
    const answer = read({ kind: "tax_invoice", vendor_name: "Sample Tools", vendor_gstin: "00AAKCD4821M1ZR", bill_number: "SI-0042", bill_date: "3 December 2026", grand_total: "1,180.00" });
    const id = arrives(username, answer, { type: "Invoice", text: "TAX INVOICE Sample Tools" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const stored = await db.select().from(readings).where(eq(readings.paperlessId, id));
    expect(stored).toEqual([
      expect.objectContaining({ checksum: `${id}`.padStart(64, "0"), extractor: "scripted", model: "none", version: "1", by: "provider", claimantId: actor.claimantId, extraction: answer.status === "read" && answer.extraction }),
    ]);
    const [bill] = await db.select().from(bills).where(eq(bills.paperlessId, id));
    expect(bill).toMatchObject({ amountPaise: 118000, billNo: "SI-0042", billDate: "2026-12-03", vendor: "Sample Tools", gstin: "00AAKCD4821M1ZR", confirmedFields: [], differsFromDocument: false });
  });

  it("the vendor and GSTIN land with the Bill in LogDocument's one transaction: nothing after it can lose them", async () => {
    const { username } = await claimant();
    // Books that dies after its first command: only what LogDocument itself wrote survives.
    let commands = 0;
    const once = { ...books, execute: (...args: Parameters<typeof books.execute>) => (commands++ ? Promise.reject(new Error("crashed")) : books.execute(...args)) };
    const crashy = createIntake({ books: once, readings: createReadings(db), claimantsFor, paperless, reader: reader(extractor), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", vendor_gstin: "00AAKCD4821M1ZR", bill_number: "SI-0043", bill_date: "3 December 2026", grand_total: "1,180.00" }), { type: "Invoice" });
    reading = id;
    expect(await crashy.handleDocument(id, 1)).toMatchObject({ kind: "logged" });
    expect(commands).toBe(1);
    const [bill] = await db.select().from(bills).where(eq(bills.paperlessId, id));
    expect(bill).toMatchObject({ vendor: "Sample Tools", gstin: "00AAKCD4821M1ZR" });
  });

  it("two Readings that disagree on a value fold to none: the Bill's total is left blank for review, what they agree on stays", async () => {
    const { username } = await claimant();
    const printed = { kind: "tax_invoice" as const, vendor_name: "Sample Tools", bill_number: "SI-0045", bill_date: "3 December 2026" };
    const id = arrives(username, read({ ...printed, grand_total: "1,180.00" }), { type: "Invoice" });
    const other = read({ ...printed, grand_total: "1,108.00" });
    if (other.status !== "read") throw new Error("setup");
    await createReadings(db).add({ paperlessId: id, checksum: docs.get(id)!.checksum, source: { name: "other", model: "m", version: "1" }, claimantId: (await claimantFor(username))!, extraction: other.extraction });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [bill] = await db.select().from(bills).where(eq(bills.paperlessId, id));
    expect(bill).toMatchObject({ amountPaise: null, billNo: "SI-0045", billDate: "2026-12-03", vendor: "Sample Tools" });
  });

  it("a Reading names no reader and counts no model family (owner, 14 Dec 2026: one reader)", async () => {
    const { username } = await claimant();
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: "SI-0046", bill_date: "3 December 2026", grand_total: "1,180.00" }), { type: "Invoice" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const claimantId = (await claimantFor(username))!;
    expect((await createReadings(db).of(id, claimantId)).map((r) => Object.keys(r).sort())).toEqual([["extraction", "id"]]);
    expect(await db.select({ family: readings.family }).from(readings).where(eq(readings.paperlessId, id))).toEqual([{ family: "" }]); // the column stays, unused
  });

  it("couldn't read: no Reading is stored", async () => {
    const { username } = await claimant();
    const id = arrives(username, { status: "contract_mismatch", reason: "suspicious" });
    await handle(id);
    expect(await db.select().from(readings).where(eq(readings.paperlessId, id))).toEqual([]);
  });

  it("the same reader's Reading of a document again is the same Reading", async () => {
    const store = createReadings(db);
    const id = nextId++;
    const one = { paperlessId: id, checksum: "c", source: SCRIPTED, claimantId: randomUUID(), extraction: { invoices: [] } };
    await store.add(one);
    await store.add({ ...one, extraction: { invoices: [] } });
    expect(await store.of(id, one.claimantId)).toHaveLength(1);
  });

  it("the Readings store keeps a document's Readings to its Claimant, and clips what was read as Intake does", async () => {
    const store = createReadings(db);
    const { actor, username } = await claimant();
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: "SI-0044", bill_date: "3 December 2026", grand_total: "250.00" }), { type: "Invoice" });
    await handle(id); // taken: the documents row names this Claimant
    const invoice = (r: Read) => ({ invoices: [{ kind: "receipt" as const, vendor_name: null, vendor_gstin: null, bill_number: null, bill_number_label: null, bill_date: null, bill_date_label: null, grand_total: null, grand_total_label: null, ...r }] });
    const another = { paperlessId: id, checksum: "c", extraction: invoice({ vendor_name: "S".repeat(500), bill_number: "9".repeat(500) }) };
    // A Reading for this document as someone else's is refused; as theirs it is stored, clipped.
    expect(await store.add({ ...another, source: { ...SCRIPTED, name: "other" }, claimantId: randomUUID() })).toBe(false);
    expect(await store.add({ ...another, source: { ...SCRIPTED, name: "own" }, claimantId: actor.claimantId })).toBe(true);
    expect(await db.select({ by: readings.by }).from(readings).where(eq(readings.paperlessId, id))).toEqual([{ by: "provider" }, { by: "provider" }]); // never a Claimant's (owner Q15)
    const mine = await store.of(id, actor.claimantId);
    expect(mine.map((r) => r.id)).toEqual(["scripted/none/1", "own/none/1"]);
    expect(mine[1]!.extraction.invoices[0]).toMatchObject({ vendor_name: "S".repeat(200), bill_number: "9".repeat(64) });
    expect(await store.of(id, randomUUID())).toEqual([]);
  });
});

describe("Intake: the same file read once", () => {
  const invoice = () => read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "530" });
  /** Mickey's copy is read and logged; returns its id. */
  const firstCopy = async () => {
    const mickey = await claimant(undefined, "Mickey");
    const one = arrives(mickey.username, invoice(), { type: "Invoice" });
    expect(await handle(one)).toMatchObject({ kind: "logged" });
    return one;
  };
  const billOf = async (id: DocumentId) => (await db.select().from(bills).where(eq(bills.paperlessId, id)))[0];

  it("a second person's copy of a file the same reader already read is not read again: its Reading is reused, the same values logged", async () => {
    const one = await firstCopy();
    const dexter = await claimant();
    // Were it read, it would be "couldn't read": the values below can only come from the first Reading.
    const two = arrives(dexter.username, { status: "contract_mismatch", reason: "invalid" }, { type: "Invoice", checksum: docs.get(one)!.checksum });
    const readsSoFar = extracts;
    expect(await handle(two)).toMatchObject({ kind: "logged" });
    expect(extracts).toBe(readsSoFar); // no paid read
    expect(await billOf(two)).toMatchObject({ amountPaise: 53000, billDate: "2026-12-03", vendor: "Sample Tools", billNo: (await billOf(one))!.billNo });
    expect(await db.select().from(readings).where(eq(readings.paperlessId, two))).toEqual([
      expect.objectContaining({ checksum: docs.get(one)!.checksum, extractor: "scripted", model: "none", version: "1", by: "provider", claimantId: dexter.actor.claimantId }),
    ]);
  });

  it("a file with another checksum is read", async () => {
    await firstCopy();
    const dexter = await claimant();
    const two = arrives(dexter.username, invoice(), { type: "Invoice" });
    const readsSoFar = extracts;
    expect(await handle(two)).toMatchObject({ kind: "logged" });
    expect(extracts).toBe(readsSoFar + 1);
  });

  it("the same file is read again by another version of the reader", async () => {
    const one = await firstCopy();
    const dexter = await claimant();
    const two = arrives(dexter.username, invoice(), { type: "Invoice", checksum: docs.get(one)!.checksum });
    let asked = 0;
    const newer = createIntake({ books, readings: createReadings(db), claimantsFor, paperless, reader: reader({ source: { ...SCRIPTED, version: "2" }, extract: async () => ((asked++), answers.get(two)!) }), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    expect(await newer.handleDocument(two, 1)).toMatchObject({ kind: "logged" });
    expect(asked).toBe(1);
  });

  it("while the reader is signed out the document waits, even when the same file was read before", async () => {
    const one = await firstCopy();
    const dexter = await claimant();
    const two = arrives(dexter.username, { status: "contract_mismatch", reason: "invalid" }, { type: "Invoice", checksum: docs.get(one)!.checksum });
    const out = reader({ source: SCRIPTED, extract: async () => ({ status: "refused" }) });
    await out.read({ images: [], pages: [] }, 1); // refused: signed out from now on
    expect(out.signedOut).toBe(true);
    const signedOut = createIntake({ books, readings: createReadings(db), claimantsFor, paperless, reader: out, pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    expect(await signedOut.handleDocument(two, 1)).toMatchObject({ kind: "deferred", reason: "signed_out" });
    expect(await billOf(two)).toBeUndefined();
  });
});

describe("Intake: references and outages", () => {
  it("a confirmation repeating a closed Expense's UPI reference attaches to it as Payment proof; no second Expense", async () => {
    const { actor, username } = await claimant();
    await handle(arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "250.00", bill_number: "723456789012" })));
    const [e] = await expensesOf(actor);
    expect(await books.execute(actor, { type: "CloseExpense", expenseId: e!.id, reason: "written_off", refunds: {} })).toMatchObject({ ok: true });
    const again = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "250.00", bill_number: "723456789012" }));
    expect(await handle(again)).toMatchObject({ kind: "logged", events: [{ type: "PaymentProofAttached", expenseId: e!.id, changes: {} }] });
    expect(await expensesOf(actor)).toHaveLength(1);
  });

  it("a confirmation carrying an Expense ID attaches to that Expense, whatever it reads", async () => {
    const { actor, username } = await claimant();
    const logged = await books.execute(actor, { type: "LogExpense", kind: "shop", amount: rupees(70000), paidOn: "2026-12-01", payee: "Sample Tools" });
    if (!logged.ok) throw new Error("setup");
    const id = (logged.events[0] as { expenseId: string }).expenseId;
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, id));
    const out = await handle(arrives(username, read({ vendor_name: "Elsewhere", grand_total: "5.00", bill_number: "823456789012" }), { fields: { "Expense ID": reference } }));
    expect(out).toMatchObject({ kind: "logged", events: [{ type: "PaymentProofAttached", expenseId: id }] });
    expect(await expensesOf(actor)).toHaveLength(1);
  });

  it("paperless down: tried again a bounded number of times, then left for an admin", async () => {
    const id = nextId++;
    const down = { ...paperless, getDocument: async () => ({ status: "unavailable" as const, reason: "server" as const }) };
    const flaky = createIntake({ books, readings: createReadings(db), claimantsFor, paperless: down, reader: reader(extractor), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    expect(await flaky.handleDocument(id, 1, 0)).toEqual({ kind: "retry", afterMs: 30 * 60_000, attempt: 1, outages: 1 });
    expect(await flaky.handleDocument(id, 1, 19)).toEqual({ kind: "parked", reason: "paperless_unavailable" });
    expect(await notTaken(id)).toMatchObject([{ text: expect.stringContaining("couldn't reach Paperless") }]);
  });

  it("one document logged at once twice, by one Claimant or two, is taken once (the lock, then the documents key)", async () => {
    const { actor } = await claimant();
    const other = (await claimant()).actor;
    const id = nextId++;
    const command = { type: "LogDocument", paperlessId: id, read: { type: "payment", amount: rupees(4200), paidOn: "2026-12-10", payee: "X", payeeStandsFor: [], upiRef: null, receivedAt: clock.toISOString() } } as const;
    const runs = await Promise.allSettled([books.execute({ ...actor, via: "intake" }, command), books.execute({ ...actor, via: "intake" }, command), books.execute({ ...other, via: "intake" }, command)]);
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toHaveLength(1);
    expect([...(await expensesOf(actor)), ...(await expensesOf(other))]).toHaveLength(1);
    // The loser either saw it taken (no events) or lost the key race (a throw, which the job retries, then skips).
    expect(runs.filter((r) => r.status === "fulfilled" && r.value.ok && r.value.events.length > 0)).toHaveLength(1);
  });
});

describe("Intake: what an Expense ID or a reference names (review round 2)", () => {
  /** An Expense of the Actor's, logged by hand; its id and Reference. */
  const logged = async (actor: Actor, command: Omit<LogExpense, "type">) => {
    const r = await books.execute(actor, { type: "LogExpense", ...command });
    if (!r.ok) throw new Error("setup");
    const [e, bill] = r.events as unknown as [{ expenseId: string }, { billId: string }];
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, e.expenseId));
    return { id: e.expenseId, billId: bill.billId, reference };
  };
  const halfRead = (expenseId: string) =>
    [read({ kind: "tax_invoice", vendor_name: "Sample Mart", bill_number: "SM-1", bill_date: "2 Dec 2026", grand_total: null }), { type: "Invoice", fields: { "Expense ID": expenseId } }] as const;

  it("a half-read bill naming a settled Expense leaves it settled and logs a new Expense", async () => {
    const { actor, username } = await claimant();
    const settled = await logged(actor, { kind: "online", amount: rupees(80000), paidOn: "2026-12-01", payee: "Sample Mart" });
    await books.execute(actor, { type: "CancelBill", billId: settled.billId });
    const view = await books.expense(actor, settled.id);
    if (!view.ok) throw new Error("setup");
    await books.execute(actor, { type: "MarkRefundReceived", refundId: view.expense.refunds[0]!.id, refundedOn: "2026-12-02" });
    expect(await books.expense(actor, settled.id)).toMatchObject({ ok: true, expense: { status: "settled" } });

    expect(await handle(arrives(username, ...halfRead(settled.reference)))).toMatchObject({ kind: "logged" });
    expect(await books.expense(actor, settled.id)).toMatchObject({ ok: true, expense: { status: "settled", bills: [{ id: settled.billId }] } });
    expect(await expensesOf(actor)).toHaveLength(2);
  });

  it("a half-read bill naming an open Expense of the Claimant's goes on it", async () => {
    const { actor, username } = await claimant();
    const open = await logged(actor, { kind: "shop", amount: rupees(70000), paidOn: "2026-12-01", payee: "Sample Mart" });
    expect(await handle(arrives(username, ...halfRead(open.reference)))).toMatchObject({ kind: "logged", events: [{ type: "BillAdded", expenseId: open.id }] });
    expect(await expensesOf(actor)).toHaveLength(1);
  });

  it("an Expense ID that is not one of the Claimant's is noted for an admin, and the document is matched as usual", async () => {
    const { actor, username } = await claimant();
    const others = await logged((await claimant()).actor, { kind: "shop", amount: rupees(70000), paidOn: "2026-12-01", payee: "Sample Mart" });
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Mart", bill_number: "SM-2", bill_date: "2 Dec 2026", grand_total: "700.00" }), { type: "Invoice", fields: { "Expense ID": others.reference } });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect(await expensesOf(actor)).toHaveLength(1);
    expect(await notTaken(id)).toMatchObject([{ title: `Check Paperless document #${id}`, text: expect.stringContaining("names no expense of its owner's") }]);
    const missing = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "5.00", bill_number: "923456789013" }), { fields: { "Expense ID": "E-99999999" } });
    expect(await handle(missing)).toMatchObject({ kind: "logged" });
    expect(await notTaken(missing)).toMatchObject([{ title: `Check Paperless document #${missing}` }]);
    // A repeat webhook (while the first job ran): skipped as taken, and the admin's note stays.
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" });
    expect(await notTaken(id)).toMatchObject([{ title: `Check Paperless document #${id}` }]);
  });

  it("an Expense ID naming the Claimant's own deleted Expense: matched as usual, with no admin note", async () => {
    const { actor, username } = await claimant();
    const gone = await logged(actor, { kind: "shop", amount: rupees(71000), paidOn: "2026-12-01", payee: "Sample Mart" });
    ok(await books.execute(actor, { type: "DeleteExpense", expenseId: gone.id }));
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Mart", bill_number: "SM-3", bill_date: "2 Dec 2026", grand_total: "710.00" }), { type: "Invoice", fields: { "Expense ID": gone.reference } });
    const out = await handle(id);
    expect(out.kind === "logged" && out.events[0]?.type).toBe("ExpenseLogged"); // its own Expense, as a bill that matches nothing
    expect(await notTaken(id)).toEqual([]);
  });

  it("a document already taken is never noted as not taken", async () => {
    const { username } = await claimant();
    const id = arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "5.00", bill_number: "923456789014" }));
    await handle(id);
    await books.documentNotTaken(id, "failed"); // a dead-lettered retry of a job that had already logged it
    expect(await notTaken(id)).toEqual([]);
  });

  it("a repeated UPI reference skips an Expense closed as a duplicate and goes to the one kept", async () => {
    const { actor, username } = await claimant();
    const kept = await logged(actor, { kind: "shop", amount: rupees(40000), paidOn: "2026-12-01", payee: "Sample Mart" });
    const twin = await logged(actor, { kind: "shop", amount: rupees(40000), paidOn: "2026-12-01", payee: "Sample Mart", upiRef: "933456789012" });
    expect(await books.execute(actor, { type: "KeepWhich", billId: twin.billId, otherId: kept.billId, keep: kept.billId })).toMatchObject({ ok: true });
    const out = await handle(arrives(username, read({ vendor_name: "Sample Mart", grand_total: "400.00", bill_number: "933456789012" })));
    expect(out).toMatchObject({ kind: "logged", events: [{ type: "PaymentProofAttached", expenseId: kept.id }] });
    expect(await expensesOf(actor)).toHaveLength(2);
  });
});

describe("Intake: a document the reader can't read at all (review round 2)", () => {
  it("paperless's own type Invoice makes it a Bill stopped for review, never Payment proof", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, { status: "contract_mismatch", reason: "invalid" }, { type: "Invoice" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [e] = await expensesOf(actor);
    expect(e).toMatchObject({ amountPaise: null, upiRef: null });
    expect(await books.expense(actor, e!.id)).toMatchObject({ ok: true, expense: { bills: [{ kind: "invoice", amount: null }] } });
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toMatchObject([{ expenseId: null }]);
  });
});

describe("Intake: the reader signed out (PR #56; owner H3, H4, 14 Dec 2026)", () => {
  // A fresh reader that is signed out: once refused it stays so for this process, so the shared one is not touched.
  const signedOutIntake = () => {
    const calls = { asked: 0 };
    const intake = createIntake({ books, readings: createReadings(db), claimantsFor, paperless, reader: reader({ source: SCRIPTED, extract: async () => ((calls.asked++), { status: "refused" }) }), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    return { intake, calls };
  };
  afterEach(() => books.setReaderSignedOut(false)); // the mark is global: leave other tests a signed-in reader

  it("logs nothing and takes no document: the document waits, and an admin sees one item until a read succeeds", async () => {
    const { actor, username } = await claimant();
    const { intake: signedOut, calls } = signedOutIntake();
    const id = arrives(username, read({}));
    expect(await signedOut.handleDocument(id, 2)).toEqual({ kind: "deferred", reason: "signed_out" });
    expect(await signedOut.handleDocument(id, 2)).toEqual({ kind: "deferred", reason: "signed_out" });
    expect(calls.asked).toBe(1); // once signed out, the reader is not asked again
    expect(await expensesOf(actor)).toEqual([]);
    expect(await db.select().from(documents).where(eq(documents.paperlessId, id))).toEqual([]);
    expect(await problemOf(id)).toBe("signed_out"); // recorded for the sweep at the next sign-in
    expect(await readerItems()).toEqual([{ rule: "reader_signed_out", ...READER_SIGNED_OUT, claimantId: null }]);
    expect(await notTaken(id)).toEqual([]); // the one item stands for every waiting document
    expect(await readerItems("own")).toEqual([]); // an admin's Everyone view only
    // Signed in again (a fresh worker, a fresh reader): the same document is read and logged, and the item clears.
    answers.set(id, read({ vendor_name: "Sample Electronics", grand_total: "10.00", bill_number: "623456789012" }));
    expect(await handle(id, 2)).toMatchObject({ kind: "logged" });
    expect(await expensesOf(actor)).toMatchObject([{ amountPaise: 1000 }]);
    expect(await problemOf(id)).toBeUndefined();
    expect(await readerItems()).toEqual([]);
  });

  it("the item follows the reader, not the documents: set by a refused read, cleared at worker start", async () => {
    const { username } = await claimant();
    const { intake: signedOut } = signedOutIntake();
    const id = arrives(username, read({}));
    await signedOut.handleDocument(id);
    expect(await readerItems()).toHaveLength(1);
    await books.setReaderSignedOut(false); // the worker starts (dues-claude-login recreates it)
    expect(await readerItems()).toEqual([]);
    expect(await notTaken(id)).toMatchObject([{ title: "Waiting to be read", text: `Paperless document #${id} is waiting for the bill reader; nothing to do, Dues adds it once it is read.` }]); // no longer covered by the reader's item
    await books.queueAwaitingReader(); // the sweep queues it
    expect(await notTaken(id)).toMatchObject([{ title: "Waiting to be read", text: `Paperless document #${id} is waiting for the bill reader; nothing to do, Dues adds it once it is read.` }]); // never the raw "queued"
  });

  it("a Claim form is never deferred for the reader: it is not read", async () => {
    const { username } = await claimant();
    const { intake: signedOut, calls } = signedOutIntake();
    await signedOut.handleDocument(arrives(username, read({}))); // the reader is now signed out
    const form = arrives(username, read({}), { type: "Claim form" });
    expect(await signedOut.handleDocument(form)).toEqual({ kind: "skipped", reason: "own_upload" });
    expect(calls.asked).toBe(1);
    expect(await problemOf(form)).toBeUndefined();
  });

  it("never waits on the reader: a document with no owner, an unknown owner, or a file already on a Bill", async () => {
    const { username } = await claimant();
    const invoice = read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "470" });
    const held = arrives(username, invoice, { type: "Invoice" });
    expect(await handle(held)).toMatchObject({ kind: "logged" }); // signed in: the file is now on a Bill
    const { intake: signedOut, calls } = signedOutIntake();
    await signedOut.handleDocument(arrives(username, read({}))); // the reader is now signed out
    expect(await signedOut.handleDocument(arrives(null, read({})))).toEqual({ kind: "parked", reason: "no_owner" });
    expect(await signedOut.handleDocument(arrives("mandark-not-a-claimant@lab.example.org", read({})))).toEqual({ kind: "parked", reason: "unknown_owner" });
    const again = arrives(username, invoice, { type: "Invoice", checksum: docs.get(held)!.checksum });
    expect(await signedOut.handleDocument(again)).toMatchObject({ kind: "rejected", reason: "blocked_duplicate", blocker: "file" });
    expect(calls.asked).toBe(1); // only the first document reached the reader
  });

  it("a skipped document leaves no admin item, even one it waited on the reader for", async () => {
    const { username } = await claimant();
    const form = arrives(username, read({}), { type: "Claim form" });
    await books.documentNotTaken(form, "signed_out"); // deferred before the Claim-form check came first
    expect(await handle(form)).toEqual({ kind: "skipped", reason: "own_upload" });
    expect(await problemOf(form)).toBeUndefined();
  });

  it("the sweep takes each waiting document, and one marked queued by a sweep that crashed before sending is sent at the next start", async () => {
    const { username } = await claimant();
    const { intake: signedOut } = signedOutIntake();
    const [a, b] = [arrives(username, read({})), arrives(username, read({}))];
    await signedOut.handleDocument(a);
    await signedOut.handleDocument(b);
    expect(await books.queueAwaitingReader()).toEqual(expect.arrayContaining([a, b])); // marked queued, then the worker crashed
    const sent: number[] = [];
    const boss = { createQueue: async () => {}, send: async (_q: string, data: object | null) => (sent.push((data as { paperlessId: number }).paperlessId), "id") } as never;
    await sweepSignedOut(books, boss); // the next worker start
    expect(sent).toEqual(expect.arrayContaining([a, b])); // pg-boss's singletonKey drops a send for a job already waiting
  });
});

describe("Intake: Paperless calls again when a document changes (owner P4, 22 Dec 2026)", () => {
  // Paperless's Dues workflow calls on "Document Added" and "Document Updated" with the same body, so Intake cannot tell
  // the two apart and must be right for both.
  const auditOf = (actor: Actor) => db.select().from(auditLog).where(eq(auditLog.ownerId, actor.claimantId));

  it("Dues' own write-back fires \"updated\": the call that follows changes nothing, reads nothing and queues nothing (no loop)", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "640" }), { type: "Invoice" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const queued = jobs.filter((j) => (j as { name: string }).name === WRITE_BACK && (j as { data: { paperlessId?: number } }).data.paperlessId === id);
    expect(queued).toHaveLength(1);
    // The write-back runs against Paperless, which then fires "Document Updated" for the same document.
    const annotated: DocumentId[] = [];
    await writeBack({ db, paperless: { ...paperless, annotate: async (doc) => (annotated.push(doc), { status: "ok", value: undefined }) } })((queued[0] as { data: never }).data);
    expect(annotated).toEqual([id]);
    const [jobsBefore, readsBefore, auditBefore] = [jobs.length, extracts, (await auditOf(actor)).length];
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" });
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" });
    expect(jobs.length).toBe(jobsBefore); // no write-back again, so no "updated" again
    expect(extracts).toBe(readsBefore); // never a paid read
    expect((await auditOf(actor)).length).toBe(auditBefore);
    expect(await problemOf(id)).toBeUndefined(); // nothing for an admin
  });

  it("a document Dues could not take is taken once it is fixed in Paperless, as intake-resend takes it", async () => {
    const { actor, username } = await claimant();
    const id = arrives(null, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "650" }), { type: "Invoice" });
    expect(await handle(id)).toEqual({ kind: "parked", reason: "no_owner" });
    docs.set(id, { ...docs.get(id)!, owner: 3, ownerEmail: username }); // its owner set in Paperless: "Document Updated"
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect(await problemOf(id)).toBeUndefined();
    expect(await expensesOf(actor)).toHaveLength(1);
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" }); // never taken twice
  });

  it("a document given a newer file before Dues took it: the newest is the one checked, read and kept, so Dues' own write-back raises nothing", async () => {
    const { actor, username } = await claimant();
    const id = arrives(null, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "651" }), { type: "Invoice" });
    expect(await handle(id)).toEqual({ kind: "parked", reason: "no_owner" });
    const newest = { checksum: `${id}`.padStart(64, "e"), version: id + 500_000 };
    docs.set(id, { ...docs.get(id)!, owner: 3, ownerEmail: username, newest }); // a smaller copy added as a version, and its owner set
    downloads.length = 0;
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect(downloads).toEqual([{ id, version: newest.version }]);
    expect(await db.select({ checksum: documents.checksum, version: documents.version }).from(documents).where(eq(documents.paperlessId, id))).toEqual([newest]);
    expect(await db.select({ checksum: readings.checksum }).from(readings).where(eq(readings.paperlessId, id))).toEqual([{ checksum: newest.checksum }]);
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" }); // never a false "newer file"
    expect(await expensesOf(actor)).toHaveLength(1);
  });

  it("the same-file rule still holds on a call again: a refused copy stays refused, and is not read", async () => {
    const { username } = await claimant();
    const invoice = read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "660" });
    const first = arrives(username, invoice, { type: "Invoice" });
    await handle(first);
    const again = arrives(username, invoice, { type: "Invoice", checksum: docs.get(first)!.checksum });
    expect(await handle(again)).toMatchObject({ kind: "rejected", blocker: "file" });
    const before = extracts;
    expect(await handle(again)).toMatchObject({ kind: "rejected", blocker: "file" });
    expect(extracts).toBe(before);
    expect(await problemOf(again)).toBe("same_file");
  });
});

describe("Intake: the Inbox sweep and the webhook for one document (task 9.6)", () => {
  it("both send it, both jobs run: one Bill, one read", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: `SI-${randomUUID().slice(0, 6)}`, bill_date: "3 Dec 2026", grand_total: "910" }), { type: "Invoice" });
    const sent: IntakeJob[] = [];
    const boss = { createQueue: async () => {}, findJobs: async () => [], send: async (_name: string, data: IntakeJob) => (sent.push(data), "id") } as never;
    // The sweep finds it in paperless's Inbox (its webhook's job not run yet), and the webhook's job is queued too.
    await sweepInbox({ listInbox: async () => ({ status: "ok", value: [id] }) }, books, boss, () => clock);
    await sendIntake(boss, id);
    expect(sent.map((j) => j.paperlessId)).toEqual([id, id]);
    const readsBefore = extracts;
    for (const job of sent) await runIntakeJob({ handleDocument: (doc, attempt, outages) => ((reading = doc), intake.handleDocument(doc, attempt, outages)) }, boss, job);
    expect(await db.select({ id: bills.id }).from(bills).where(eq(bills.paperlessId, id))).toHaveLength(1);
    expect(await expensesOf(actor)).toHaveLength(1);
    expect(extracts).toBe(readsBefore + 1);
  });
});

describe("Intake: a newer file for a bill Dues already took (owner P13, N11; 22 Dec 2026)", () => {
  // Paperless keeps a document's files as versions; adding one fires "Document Updated" on the document (owner P4).
  const shop = (total: string, no = `SI-${randomUUID().slice(0, 6)}`) => read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: no, bill_date: "3 Dec 2026", grand_total: total });
  const billOf = async (id: DocumentId) => (await db.select().from(bills).where(eq(bills.paperlessId, id)))[0]!;
  const docOf = async (id: DocumentId) => (await db.select().from(documents).where(eq(documents.paperlessId, id)))[0]!;
  let nextVersion = 50_000_000 + Math.floor(Math.random() * 1_000_000);
  /** A newer file of this document in Paperless, read as `answer`; its version id and checksum. */
  const newerFile = (id: DocumentId, answer: ExtractResult) => {
    const version = nextVersion++;
    const checksum = `${version}`.padStart(64, "f");
    docs.set(id, { ...docs.get(id)!, newest: { checksum, version } });
    answers.set(id, answer);
    return { checksum, version };
  };
  const itemsFor = async (actor: Actor, view: "own" | "everyone" = "own") => {
    const r = await books.items(actor, clock, view);
    if (!r.ok) throw new Error("items");
    return r.items;
  };
  const itemsOf = async (actor: Actor) => (await itemsFor(actor)).filter((i) => i.rule === "newer_file");
  const adminKept = async (billId: string) => (await itemsFor(admin, "everyone")).filter((i) => i.rule === "newer_file_kept" && i.billId === billId);
  /** Taken, confirmed and on a draft Claim. */
  const onDraft = async (actor: Actor, username: string, total: string) => {
    const id = arrives(username, shop(total), { type: "Invoice" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const bill = await billOf(id);
    ok(await books.execute(actor, { type: "CorrectExpense", expenseId: bill.expenseId, whatFor: "Soldering kit" }));
    ok(await books.execute(actor, { type: "ConfirmFields", billId: bill.id, fields: ["total", "date", "billNo", "vendor", "gstin"] }));
    const result = await books.execute(actor, { type: "CreateClaim", billIds: [bill.id] });
    const created = result.ok ? result.events[0] : undefined;
    if (created?.type !== "ClaimCreated") throw new Error(`expected ClaimCreated, got ${JSON.stringify(result)}`);
    await db.update(claims).set({ name: `2026/December-${id}`, nameMonth: "2026-12" }).where(eq(claims.id, created.claimId)); // as its package build names it
    expect((await billOf(id)).claimId).toBe(created.claimId);
    return { id, bill, claimId: created.claimId };
  };

  it("found: the first file's values stay, the person is told in plain words, the bill can't go on a claim, and it is raised once", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, shop("640"), { type: "Invoice" });
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const before = await billOf(id);
    const readsBefore = extracts;
    const { checksum } = newerFile(id, shop("700"));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect(extracts).toBe(readsBefore); // nothing read until the person chooses
    expect(await billOf(id)).toMatchObject({ amountPaise: before.amountPaise, billNo: before.billNo });
    expect((await docOf(id)).newer).toMatchObject({ checksum });
    const [item, ...more] = await itemsOf(actor);
    expect(more).toEqual([]);
    expect(item).toMatchObject({
      billId: before.id,
      title: `Bill ${before.reference} (₹640.00) has a newer file in Paperless`,
      text: `Use the newer file, or keep the first file. Until you choose, bill ${before.reference} (₹640.00) can't go on a claim.`,
      choices: ["Use the newer file", "Keep the first file"],
    });
    expect(await books.execute(actor, { type: "CreateClaim", billIds: [before.id] })).toMatchObject({ ok: false, detail: "newer_file" });
    const auditBefore = (await db.select().from(auditLog).where(eq(auditLog.ownerId, actor.claimantId))).length;
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" }); // the same newer file again: nothing new
    expect((await db.select().from(auditLog).where(eq(auditLog.ownerId, actor.claimantId))).length).toBe(auditBefore);
  });

  it("on a draft: it comes off the claim, and the item says so", async () => {
    const { actor, username } = await claimant();
    const { id, bill } = await onDraft(actor, username, "641");
    newerFile(id, shop("701"));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [item] = await itemsOf(actor);
    expect(item).toMatchObject({ text: `It came off your next claim. Use the newer file, or keep the first file. Until you choose, bill ${bill.reference} (₹641.00) can't go on a claim.` });
    expect((await billOf(id)).claimId).toBeNull();
  });

  it("\"Use the newer file\": read again, its values put up for review as for a new bill, and the item ends", async () => {
    const { actor, username } = await claimant();
    const { id, bill } = await onDraft(actor, username, "642");
    const { checksum, version } = newerFile(id, shop("702"));
    await handle(id);
    expect(await books.execute(actor, { type: "UseNewerFile", billId: bill.id })).toMatchObject({ ok: true, events: [{ type: "NewerFileUsed" }] });
    const job = jobs.at(-1) as { name: string; data: { paperlessId: number } };
    expect(job).toMatchObject({ name: "intake", data: { paperlessId: id } });
    expect(await itemsOf(actor)).toEqual([]);
    expect(await books.execute(actor, { type: "CreateClaim", billIds: [bill.id] })).toMatchObject({ ok: false, detail: "newer_file" }); // until it is read
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const after = await billOf(id);
    expect(after.amountPaise).toBe(70200);
    expect(after.confirmedFields).toEqual([]); // reviewed again, as a new bill
    expect(await docOf(id)).toMatchObject({ checksum, version, newer: null, reread: false });
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" });
    ok(await books.execute(actor, { type: "ConfirmFields", billId: bill.id, fields: ["total", "date", "billNo", "vendor", "gstin"] }));
    ok(await books.execute(actor, { type: "CreateClaim", billIds: [bill.id] }));
  });

  it("\"Keep the first file\": the item ends, and the same newer file is never raised again", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, shop("643"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    const { checksum } = newerFile(id, shop("703"));
    await handle(id);
    ok(await books.execute(actor, { type: "KeepFirstFile", billId: bill.id }));
    expect(await itemsOf(actor)).toEqual([]);
    expect(await docOf(id)).toMatchObject({ newer: null, setAside: checksum });
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" });
    expect(await itemsOf(actor)).toEqual([]);
    expect(await books.execute(actor, { type: "UseNewerFile", billId: bill.id })).toMatchObject({ ok: false, reason: "invalid_transition" });
  });

  it("the same-file rule holds: a newer file another bill of theirs already holds is refused", async () => {
    const { actor, username } = await claimant();
    const other = arrives(username, shop("644"), { type: "Invoice" });
    await handle(other);
    const id = arrives(username, shop("645"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    docs.set(id, { ...docs.get(id)!, newest: { checksum: docs.get(other)!.checksum, version: nextVersion++ } });
    await handle(id);
    expect(await books.execute(actor, { type: "UseNewerFile", billId: bill.id })).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "file", billIds: [(await billOf(other)).id] });
  });

  it("a newer file another bill takes before it is read is refused: the first file stays, the person and the admins are told", async () => {
    const { actor, username } = await claimant(undefined, "Dexter");
    const id = arrives(username, shop("647"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    const first = (await docOf(id)).checksum;
    const { checksum } = newerFile(id, shop("707"));
    await handle(id);
    ok(await books.execute(actor, { type: "UseNewerFile", billId: bill.id }));
    // Before it is read, the same file arrives as a document of its own and is taken onto another bill.
    const copy = arrives(username, shop("707"), { type: "Invoice", checksum });
    expect(await handle(copy)).toMatchObject({ kind: "logged" });
    const other = await billOf(copy);
    expect(await handle(id)).toMatchObject({ kind: "logged", events: [{ type: "NewerFileRefused", refused: { why: "same_file", billId: other.id } }] });
    expect(await docOf(id)).toMatchObject({ checksum: first, version: null, reread: false, setAside: checksum }); // the first file stays in force
    expect((await billOf(id)).amountPaise).toBe(64700);
    const [item, ...more] = await itemsOf(actor);
    expect(more).toEqual([]);
    expect(item).toMatchObject({
      title: `Bill ${bill.reference} (₹647.00) keeps its first file`,
      text: `Dues didn't use the newer file: it is the same file as bill ${other.reference}, already in Dues. The first file stays. Choose "Keep the first file" to clear this.`,
      choices: ["Keep the first file"],
    });
    expect(await adminKept(bill.id)).toEqual([
      expect.objectContaining({
        title: `Newer file not used for Dexter's bill ${bill.reference} (₹647.00)`,
        text: `Dues didn't use the newer file of Paperless document #${id} for Dexter's bill ${bill.reference} (₹647.00): it is the same file as another of Dexter's bills. The first file stays, and Dexter is told. Nothing for you to do.`,
      }),
    ]);
    expect(await handle(id)).toEqual({ kind: "skipped", reason: "linked" }); // never raised again
    ok(await books.execute(actor, { type: "KeepFirstFile", billId: bill.id }));
    expect(await itemsOf(actor)).toEqual([]);
    expect(await adminKept(bill.id)).toEqual([]);
  });

  it("a newer file that is a bill already claimed is refused when read: the first file stays, the person and the admins are told", async () => {
    const { actor, username } = await claimant(undefined, "Dexter");
    const no = `LG-${randomUUID().slice(0, 6)}`;
    const id = arrives(username, shop("648"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    const first = await docOf(id);
    // A colleague's claimed bill: the admin's words never say Dexter claimed it.
    await db.insert(ledgerLines).values({ claimantId: (await claimant(undefined, "Courage")).actor.claimantId, claimName: "2026/November1", billNo: no, amountPaise: 64900, source: "import" });
    const { checksum } = newerFile(id, shop("649", no));
    await handle(id);
    ok(await books.execute(actor, { type: "UseNewerFile", billId: bill.id }));
    expect(await handle(id)).toMatchObject({ kind: "logged", events: [{ type: "NewerFileRefused", refused: { why: "claimed" } }] });
    expect(await docOf(id)).toMatchObject({ checksum: first.checksum, reread: false, setAside: checksum }); // the first file stays in force
    expect(await billOf(id)).toMatchObject({ billNo: bill.billNo, amountPaise: 64800 });
    const [item, ...more] = await itemsOf(actor);
    expect(more).toEqual([]);
    expect(item).toMatchObject({
      title: `Bill ${bill.reference} (₹648.00) keeps its first file`,
      text: 'Dues didn\'t use the newer file: its number and amount match a bill already claimed, so it would be claimed twice. The first file stays. Choose "Keep the first file" to clear this.',
      choices: ["Keep the first file"],
    });
    expect(await adminKept(bill.id)).toEqual([
      expect.objectContaining({ text: `Dues didn't use the newer file of Paperless document #${id} for Dexter's bill ${bill.reference} (₹648.00): its number and amount match a bill already claimed. The first file stays, and Dexter is told. Nothing for you to do.` }),
    ]);
    ok(await books.execute(actor, { type: "KeepFirstFile", billId: bill.id }));
    expect(await itemsOf(actor)).toEqual([]);
    expect(await adminKept(bill.id)).toEqual([]);
  });

  it("a newer file over 50 MB is not used: the first file stays, the person and the admins are told", async () => {
    const { actor, username } = await claimant(undefined, "Dexter");
    const id = arrives(username, shop("651"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    const first = await docOf(id);
    const { checksum, version } = newerFile(id, shop("711"));
    await handle(id);
    ok(await books.execute(actor, { type: "UseNewerFile", billId: bill.id }));
    const big = { ...paperless, download: async (doc: DocumentId, kind: "archive" | "original", v?: number) => (v === version ? { status: "too_big" as const } : paperless.download(doc, kind, v)) };
    const bigIntake = createIntake({ books, readings: createReadings(db), claimantsFor, paperless: big, reader: reader(extractor), pageText: cannedPageText({ name: "canned", model: "none", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    reading = id;
    expect(await bigIntake.handleDocument(id)).toMatchObject({ kind: "logged", events: [{ type: "NewerFileRefused", refused: { why: "too_big" } }] });
    expect(await docOf(id)).toMatchObject({ checksum: first.checksum, reread: false, setAside: checksum });
    expect((await billOf(id)).amountPaise).toBe(65100);
    const [item] = await itemsOf(actor);
    expect(item).toMatchObject({
      title: `Bill ${bill.reference} (₹651.00) keeps its first file`,
      text: 'Dues didn\'t use the newer file: it is over 50 MB, the most Dues reads. The first file stays. To use a smaller copy, add it to the same document in Paperless as a new version; or choose "Keep the first file" to clear this.',
    });
    expect(await adminKept(bill.id)).toEqual([
      expect.objectContaining({ text: `Dues didn't use the newer file of Paperless document #${id} for Dexter's bill ${bill.reference} (₹651.00): it is over 50 MB, the most Dues reads. The first file stays, and Dexter is told. Nothing for you to do.` }),
    ]);
    ok(await books.execute(actor, { type: "KeepFirstFile", billId: bill.id }));
    expect(await itemsOf(actor)).toEqual([]);
  });

  it("its payment deleted while the chosen newer file waits to be read: the read ends, and nothing is queued again", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, shop("649"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    newerFile(id, shop("709"));
    await handle(id);
    ok(await books.execute(actor, { type: "UseNewerFile", billId: bill.id }));
    expect(await books.queueAwaitingReader()).toContain(id);
    ok(await books.execute(actor, { type: "DeleteExpense", expenseId: bill.expenseId }));
    expect(await handle(id)).toMatchObject({ kind: "logged", events: [{ type: "NewerFileKept" }] });
    expect(await docOf(id)).toMatchObject({ reread: false, newer: null });
    expect(await books.queueAwaitingReader()).not.toContain(id);
  });

  it("on a payment not finished yet (a draft): stored and told like any other, and chosen on", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, shop("650"), { type: "Invoice" });
    await handle(id);
    const bill = await billOf(id);
    await db.update(expenses).set({ draft: true }).where(eq(expenses.id, bill.expenseId));
    const { checksum } = newerFile(id, shop("710"));
    expect(await handle(id)).toMatchObject({ kind: "logged", events: [{ type: "NewerFileFound" }] });
    expect((await docOf(id)).newer).toMatchObject({ checksum });
    expect(await itemsOf(actor)).toEqual([expect.objectContaining({ billId: bill.id, choices: ["Use the newer file", "Keep the first file"] })]);
    ok(await books.execute(actor, { type: "KeepFirstFile", billId: bill.id }));
    expect(await docOf(id)).toMatchObject({ newer: null, setAside: checksum });
  });

  it("on a sent claim: never swapped; the person and the admins are told, and \"Keep the first file\" clears it", async () => {
    const { actor, username } = await claimant(undefined, "Courage");
    const { id, bill, claimId } = await onDraft(actor, username, "646");
    ok(await books.execute(actor, { type: "SubmitClaim", claimId, submittedOn: "2026-12-10" }));
    newerFile(id, shop("706"));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    const [item] = await itemsOf(actor);
    expect(item).toMatchObject({ text: "It's on a claim you've sent, so the first file stays on it. To use the newer file, take that claim back first; or keep the first file." });
    expect(await adminKept(bill.id)).toEqual([
      expect.objectContaining({
        title: `Newer file for Courage's bill ${bill.reference} (₹646.00)`,
        text: `Courage's bill ${bill.reference} (₹646.00) is on a claim already sent, so Dues keeps the first file on it and didn't swap in the newer file of Paperless document #${id}. Courage is told. Nothing for you to do.`,
      }),
    ]);
    expect(await books.execute(actor, { type: "UseNewerFile", billId: bill.id })).toMatchObject({ ok: false });
    expect((await billOf(id)).amountPaise).toBe(64600);
    ok(await books.execute(actor, { type: "KeepFirstFile", billId: bill.id }));
    expect(await itemsOf(actor)).toEqual([]);
    expect(await adminKept(bill.id)).toEqual([]);
  });
});

describe("Intake: an admin's \"It's a different bill: add it\" (owner P5a, 22 Dec 2026)", () => {
  // Intake refuses the Claimant's own copy of a bill already claimed only where an Expense ID puts it on an entry on a
  // claim (core.ts logDocument). An admin who knows it is a different bill takes it in anyway; never for the same file.
  const service = (total: string, no: string) => read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: no, bill_date: "3 Dec 2026", grand_total: total });
  /** An entry without a bill on a draft claim, and a document for it whose number and amount match a bill already claimed. */
  const refused = async ({ colleague = false, ownOnClaim = false } = {}) => {
    const { actor, username } = await claimant(undefined, "Dee Dee");
    const no = `LG-${randomUUID().slice(0, 6)}`;
    const logged = await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(77000), paidOn: "2026-12-03", whatFor: "Soldering kit" });
    const entry = logged.ok ? logged.events[1] : undefined;
    if (entry?.type !== "BillAdded") throw new Error("expected BillAdded");
    // ownOnClaim: another bill of hers with that number and amount, on the same claim (a second block, on_claim).
    const also: string[] = [];
    if (ownOnClaim) {
      const other = arrives(username, service("770", no), { type: "Invoice" });
      expect(await handle(other)).toMatchObject({ kind: "logged" });
      const [b] = await db.select().from(bills).where(eq(bills.paperlessId, other));
      ok(await books.execute(actor, { type: "CorrectExpense", expenseId: b!.expenseId, whatFor: "Soldering kit" }));
      ok(await books.execute(actor, { type: "ConfirmFields", billId: b!.id, fields: ["total", "date", "billNo", "vendor", "gstin"] }));
      also.push(b!.id);
    }
    const created = await books.execute(actor, { type: "CreateClaim", billIds: [entry.billId, ...also] });
    const claim = created.ok ? created.events[0] : undefined;
    if (claim?.type !== "ClaimCreated") throw new Error(`expected ClaimCreated, got ${JSON.stringify(created)}`);
    const [line] = await db.insert(ledgerLines).values({ claimantId: actor.claimantId, claimName: "2026/November1", billNo: no, amountPaise: 77000, source: "import" }).returning({ id: ledgerLines.id });
    // colleague: Courage claimed a bill with the same number and amount too (another person's Ledger line).
    if (colleague) await db.insert(ledgerLines).values({ claimantId: (await claimant(undefined, "Courage")).actor.claimantId, claimName: "2026/November1", billNo: no, amountPaise: 77000, source: "import" });
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, entry.expenseId));
    const id = arrives(username, service("770", no), { type: "Invoice", fields: { "Expense ID": reference } });
    // A second block of her own (on_claim) is named instead: the say-so lifts the Ledger match only, so it is not offered.
    const blocker = ownOnClaim ? "on_claim" : "ledger";
    expect(await handle(id)).toMatchObject({ kind: "rejected", blocker });
    expect(await problemOf(id)).toBe(`blocked_duplicate: ${blocker}`);
    return { actor, id, no, line: line!.id, billId: entry.billId, claimId: claim.claimId };
  };

  it("the say-so lifts only her own claimed bill it was given for, never a colleague's with the same number and amount", async () => {
    const { actor, id, line, billId } = await refused({ colleague: true });
    ok(await books.differentBill(admin, id, { confirm: true }));
    await handle(id);
    // Taken in (another person's copy never refuses an upload, owner Q10) but off its draft claim, said for her line only.
    const [bill] = await db.select().from(bills).where(eq(bills.id, billId));
    expect(bill).toMatchObject({ paperlessId: id, claimId: null, differentBy: admin.claimantId, differentFor: { lines: [line] } });
    // Courage's bill still stops it: it never goes on a claim, so it is never claimed twice.
    expect(await books.execute(actor, { type: "CreateClaim", billIds: [billId] })).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
  });

  it("the say-so is for the document as refused: a newer version matching another claimed bill is refused again", async () => {
    const { actor, id } = await refused();
    ok(await books.differentBill(admin, id, { confirm: true }));
    const other = `LG-${randomUUID().slice(0, 6)}`;
    await db.insert(ledgerLines).values({ claimantId: actor.claimantId, claimName: "2026/November2", billNo: other, amountPaise: 77000, source: "import" });
    // Before Intake takes it again, the document gets a new version: another bill, matching that other claimed bill.
    docs.set(id, { ...docs.get(id)!, newest: { checksum: `${id}`.padStart(64, "e"), version: id + 900_000 } });
    answers.set(id, service("770", other));
    expect(await handle(id)).toMatchObject({ kind: "rejected", blocker: "ledger" });
    expect(await problemOf(id)).toBe("blocked_duplicate: ledger");
  });

  it("the say-so lifts the claimed-bill match only: with a second block (another bill of hers on a claim) it is never offered", async () => {
    const { id } = await refused({ ownOnClaim: true });
    expect(await books.differentBill(admin, id, { confirm: false })).toMatchObject({ ok: false });
    expect(await books.differentBill(admin, id, { confirm: true })).toMatchObject({ ok: false });
    expect(await handle(id)).toMatchObject({ kind: "rejected", blocker: "on_claim" });
    expect(await problemOf(id)).toBe("blocked_duplicate: on_claim");
  });

  // Practice Paperless, 28 Dec 2026: the bill already claimed was claimed in Dues and reimbursed, so it is both a Ledger
  // line (written at reimbursement) and a live bill on its claim. The refusal reads "claimed before" and offers the say-so,
  // which lifts the Ledger line only: the re-take is refused again, on_claim. The offer must be one that can finish.
  it("a bill claimed and reimbursed in Dues: the say-so is never offered and accepted only to be refused again", async () => {
    const { actor, username } = await claimant(undefined, "Dee Dee");
    const no = `LG-${randomUUID().slice(0, 6)}`;
    const first = arrives(username, service("770", no), { type: "Invoice" });
    expect(await handle(first)).toMatchObject({ kind: "logged" });
    const [b] = await db.select().from(bills).where(eq(bills.paperlessId, first));
    ok(await books.execute(actor, { type: "CorrectExpense", expenseId: b!.expenseId, whatFor: "Soldering kit" }));
    ok(await books.execute(actor, { type: "ConfirmFields", billId: b!.id, fields: ["total", "date", "billNo", "vendor", "gstin"] }));
    const made = await books.execute(actor, { type: "CreateClaim", billIds: [b!.id] });
    const claimed = made.ok ? made.events[0] : undefined;
    if (claimed?.type !== "ClaimCreated") throw new Error(`expected ClaimCreated, got ${JSON.stringify(made)}`);
    await db.update(claims).set({ name: `2026/December-${randomUUID().slice(0, 6)}`, nameMonth: "2026-12" }).where(eq(claims.id, claimed.claimId));
    ok(await books.execute(actor, { type: "SubmitClaim", claimId: claimed.claimId, submittedOn: "2026-12-05" }));
    ok(await books.execute(actor, { type: "MarkReimbursed", claimId: claimed.claimId, reimbursedOn: "2026-12-06" }));
    // A payment with no bill on a new draft claim, and a different document (another file) with that number and amount for it.
    const logged = await books.execute(actor, { type: "LogNoBillEntry", kind: "service", amount: rupees(77000), paidOn: "2026-12-03", whatFor: "Soldering kit" });
    const entry = logged.ok ? logged.events[1] : undefined;
    if (entry?.type !== "BillAdded") throw new Error("expected BillAdded");
    ok(await books.execute(actor, { type: "CreateClaim", billIds: [entry.billId] }));
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, entry.expenseId));
    const id = arrives(username, service("770", no), { type: "Invoice", fields: { "Expense ID": reference } });
    expect(await handle(id)).toMatchObject({ kind: "rejected" });
    const offered = (await books.differentBill(admin, id, { confirm: false })).ok;
    const reason = await problemOf(id);
    let retake: string | undefined;
    if (offered) {
      ok(await books.differentBill(admin, id, { confirm: true }));
      await handle(id);
      retake = await problemOf(id);
    }
    // Was { reason: "blocked_duplicate: ledger", offered: true, retake: "blocked_duplicate: on_claim" }: the refusal now names
    // the block the say-so can't lift (already on a claim) and offers no button.
    expect({ reason, offered, retake }).toEqual({ reason: "blocked_duplicate: on_claim", offered: false, retake: undefined });
  });

  it("the say-so outlasts a wait for the reader: signed out at re-take, it is taken once read", async () => {
    const { id, billId } = await refused();
    ok(await books.differentBill(admin, id, { confirm: true }));
    await db.delete(readings).where(eq(readings.paperlessId, id)); // its reading is not kept (a new reader model): read again
    const signedOut = createIntake({ books, readings: createReadings(db), claimantsFor, paperless, reader: reader({ source: SCRIPTED, extract: async () => ({ status: "refused" }) }), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    try {
      expect(await signedOut.handleDocument(id)).toEqual({ kind: "deferred", reason: "signed_out" });
    } finally {
      await books.setReaderSignedOut(false);
    }
    await books.queueAwaitingReader();
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect((await db.select().from(bills).where(eq(bills.id, billId)))[0]).toMatchObject({ paperlessId: id, differentBy: admin.claimantId });
  });

  // Final verify of round 4: a say-so kept through a wait must never lift another person's claimed bill (owner moved in Paperless).
  it("a say-so never lifts another person's claimed bill: Courage's document carrying the say-so given for Dee Dee's line never goes on a claim with it", async () => {
    const { id, no } = await refused();
    ok(await books.differentBill(admin, id, { confirm: true }));
    const [given] = await db.select({ by: documentProblems.differentBy, for: documentProblems.differentFor }).from(documentProblems).where(eq(documentProblems.paperlessId, id));
    const { actor: courage, username } = await claimant(undefined, "Courage");
    const logged = await books.execute(courage, { type: "LogNoBillEntry", kind: "service", amount: rupees(77000), paidOn: "2026-12-03", whatFor: "Soldering kit" });
    const entry = logged.ok ? logged.events[1] : undefined;
    if (entry?.type !== "BillAdded") throw new Error("expected BillAdded");
    ok(await books.execute(courage, { type: "CreateClaim", billIds: [entry.billId] })); // her entry on her draft, as Dee Dee's was
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, entry.expenseId));
    // Her document, its note still carrying the say-so given for Dee Dee's line (as after a wait, the owner changed).
    const theirs = arrives(username, service("770", no), { type: "Invoice", fields: { "Expense ID": reference } });
    await db.insert(documentProblems).values({ paperlessId: theirs, reason: "signed_out", updatedAt: new Date(), differentBy: given!.by, differentFor: given!.for });
    await handle(theirs);
    // Dee Dee's claimed line is never lifted for her: no bill with that file sits on a claim, nor carries the say-so.
    const held = await db.select({ claimId: bills.claimId, by: bills.differentBy }).from(bills).where(eq(bills.paperlessId, theirs));
    expect(held.filter((b) => b.claimId !== null || b.by !== null)).toEqual([]);
  });

  it("a claimed bill of hers imported between refusal and re-take is noted with the first: one more say-so takes it in", async () => {
    const { actor, id, no, line } = await refused();
    ok(await books.differentBill(admin, id, { confirm: true }));
    const [second] = await db.insert(ledgerLines).values({ claimantId: actor.claimantId, claimName: "2026/November2", billNo: no, amountPaise: 77000, source: "import" }).returning({ id: ledgerLines.id });
    expect(await handle(id)).toMatchObject({ kind: "rejected", blocker: "ledger" });
    const [noted] = await db.select({ for: documentProblems.differentFor }).from(documentProblems).where(eq(documentProblems.paperlessId, id));
    expect(noted?.for?.lines).toEqual([line, second!.id].sort());
    ok(await books.differentBill(admin, id, { confirm: true }));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
  });

  it("a second say-so before Intake takes it is refused: one audit row, one intake job", async () => {
    const { actor, id } = await refused();
    ok(await books.differentBill(admin, id, { confirm: true }));
    const queued = jobs.length;
    expect(await books.differentBill(admin, id, { confirm: true })).toMatchObject({ ok: false, reason: "invalid_transition" });
    expect(jobs.length).toBe(queued);
    const said = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, actor.claimantId), eq(auditLog.event, "DifferentBillSaid")));
    expect(said).toHaveLength(1);
    expect(await handle(id)).toMatchObject({ kind: "logged" }); // the first say-so still takes it in
  });

  it("lists what it will do before it is confirmed, then takes the document in, names the admin, and tells the person", async () => {
    const { actor, id, billId, claimId } = await refused();
    const [note] = await notTaken(id);
    expect(note?.text).toContain("If it is a different bill, choose “It's a different bill: add it”.");
    expect(note).toMatchObject({ adding: false });
    const queued = jobs.length;
    const preview = await books.differentBill(admin, id, { confirm: false });
    expect(preview).toEqual({
      ok: true,
      action: "It's a different bill: add it",
      changes: [
        `Dues adds Paperless document #${id} to Dee Dee's bill, though its number and amount match a bill Dee Dee already claimed.`,
        "Dee Dee is told you said it's a different bill, and your name is kept with it.",
      ],
    });
    expect(jobs.length).toBe(queued); // nothing done before confirm
    // After confirm, what it did, in the past tense (WORDS rule 7).
    expect(await books.differentBill(admin, id, { confirm: true })).toEqual({
      ok: true,
      action: "It's a different bill: add it",
      changes: [
        `Dues started adding Paperless document #${id} to Dee Dee's bill, though its number and amount match a bill Dee Dee already claimed.`,
        "Your name was kept with it, and Dee Dee is told once it is added.",
      ],
    });
    expect(jobs.at(-1)).toEqual({ name: "intake", data: { paperlessId: id, attempt: 1 } });
    // Until Intake takes it, it stays listed, now said for: the page offers no second say-so (POLISH Fact 1).
    expect(await notTaken(id)).toEqual([expect.objectContaining({ adding: true })]);
    // A command and its event through Books (design D2): in Dee Dee's books, under the admin's name.
    const said = await db.select().from(auditLog).where(and(eq(auditLog.actorId, admin.claimantId), eq(auditLog.ownerId, actor.claimantId), eq(auditLog.event, "DifferentBillSaid")));
    expect(said).toEqual([expect.objectContaining({ command: "SayDifferentBill", ownerId: actor.claimantId, payload: { type: "DifferentBillSaid", paperlessId: id, claimantId: actor.claimantId, dryRun: false } })]);
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect(await problemOf(id)).toBeUndefined();
    const [bill] = await db.select().from(bills).where(eq(bills.id, billId));
    expect(bill).toMatchObject({ paperlessId: id, differentBy: admin.claimantId, claimId });
    const added = await db.select().from(auditLog).where(and(eq(auditLog.ownerId, actor.claimantId), eq(auditLog.event, "DifferentBillAdded")));
    expect(added.map((a) => a.payload)).toEqual([expect.objectContaining({ by: admin.claimantId })]);
    const notices = await books.notices(actor);
    if (!notices.ok) throw new Error("notices");
    expect(notices.notices).toContainEqual(
      expect.objectContaining({
        notice: "different_bill",
        billId,
        title: `Bill ${bill!.reference} (₹770.00) was added`,
        text: `Its number and amount match a bill you already claimed, but Mandark said it's a different bill, so Dues added it. Nothing for you to do.`,
      }),
    );
    // Its claim goes: the match with the bill already claimed no longer stops it.
    await db.update(claims).set({ name: `2026/December-${id}`, nameMonth: "2026-12" }).where(eq(claims.id, claimId));
    expect(await books.execute(actor, { type: "SubmitClaim", claimId, submittedOn: "2026-12-10" })).toMatchObject({ ok: true });
    expect(await books.execute(actor, { type: "AcknowledgeNotice", billId })).toMatchObject({ ok: true });
    const after = await books.notices(actor);
    expect(after.ok && after.notices.filter((n) => n.notice === "different_bill")).toEqual([]);
  });

  it("the say-so is for that number and amount only: a bill changed to match another bill already claimed is blocked again", async () => {
    const { actor, id, billId, claimId } = await refused();
    ok(await books.differentBill(admin, id, { confirm: true }));
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect((await db.select().from(bills).where(eq(bills.id, billId)))[0]).toMatchObject({ differentFor: { paise: 77000 } });
    const other = `LG-${randomUUID().slice(0, 6)}`;
    await db.insert(ledgerLines).values({ claimantId: actor.claimantId, claimName: "2026/November2", billNo: other, amountPaise: 77000, source: "import" });
    // On its draft claim the corrected number meets the guard at once: the say-so was not for that match.
    expect(await books.execute(actor, { type: "CorrectBill", billId, billNo: other })).toMatchObject({ ok: false, reason: "blocked_duplicate", blocker: "ledger" });
    expect((await db.select().from(bills).where(eq(bills.id, billId)))[0]!.claimId).toBe(claimId); // as it was: still the bill said for
  });

  it("an admin never says it of their own document", async () => {
    const { actor, id } = await refused();
    const own: Actor = { ...actor, roles: ["claimant", "admin"] };
    expect(await books.differentBill(own, id, { confirm: false })).toEqual({ ok: false, reason: "forbidden" });
    expect(await books.differentBill(own, id, { confirm: true })).toEqual({ ok: false, reason: "forbidden" });
  });

  it("only an admin, only for a bill refused as already claimed: never for the same file", async () => {
    const { actor, id } = await refused();
    expect(await books.differentBill(actor, id, { confirm: true })).toMatchObject({ ok: false, reason: "forbidden" });
    const { username } = await claimant();
    const first = arrives(username, service("771", `SF-${randomUUID().slice(0, 6)}`), { type: "Invoice" });
    await handle(first);
    const copy = arrives(username, service("771", "SF-0"), { type: "Invoice", checksum: docs.get(first)!.checksum });
    await handle(copy);
    expect(await problemOf(copy)).toBe("same_file");
    expect(await books.differentBill(admin, copy, { confirm: true })).toMatchObject({ ok: false, reason: "invalid_transition" });
    const parked = arrives(null, service("772", "NO-1"), { type: "Invoice" });
    await handle(parked);
    expect(await books.differentBill(admin, parked, { confirm: false })).toMatchObject({ ok: false, reason: "invalid_transition" });
    expect(await books.differentBill(admin, nextId + 1000, { confirm: false })).toMatchObject({ ok: false, reason: "not_found" });
  });
});

describe("Intake: a file too big to read (22 Dec 2026)", () => {
  it("is parked with an admin line, not retried or dead-lettered, and nothing is read", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: "BIG-1", bill_date: "3 Dec 2026", grand_total: "640" }), { type: "Invoice" });
    const big = { ...paperless, download: async () => ({ status: "too_big" as const }) };
    const bigIntake = createIntake({ books, readings: createReadings(db), claimantsFor, paperless: big, reader: reader(extractor), pageText: cannedPageText({ name: "canned", model: "none", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    const before = extracts;
    expect(await bigIntake.handleDocument(id, 1)).toEqual({ kind: "parked", reason: "too_big" });
    expect(extracts).toBe(before);
    expect(await expensesOf(actor)).toEqual([]);
    expect(await problemOf(id)).toBe("too_big");
    expect(await notTaken(id)).toEqual([
      expect.objectContaining({
        title: `Couldn't add Paperless document #${id}`,
        text: `Its file is over 50 MB, the most Dues reads, so Dues didn't read it. Dexter adds a smaller copy (a lighter scan or photo) to this same document in Paperless as a new version; if Dues hasn't added it within a few minutes, choose Send again. This note goes once Dues adds it.`,
      }),
    ]);
  });
});

describe("Intake: a file too big to read, replaced (22 Dec 2026)", () => {
  it("a smaller copy added as a new version is taken in, and the note goes", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, read({ kind: "tax_invoice", vendor_name: "Sample Tools", bill_number: "BIG-2", bill_date: "3 Dec 2026", grand_total: "641" }), { type: "Invoice" });
    const small = id + 700_000;
    const sized = { ...paperless, download: async (doc: DocumentId, kind: "archive" | "original", version?: number) => (version === small ? paperless.download(doc, kind, version) : { status: "too_big" as const }) };
    const sizedIntake = createIntake({ books, readings: createReadings(db), claimantsFor, paperless: sized, reader: reader(extractor), pageText: cannedPageText({ name: "canned", model: "none", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    reading = id;
    expect(await sizedIntake.handleDocument(id)).toEqual({ kind: "parked", reason: "too_big" });
    docs.set(id, { ...docs.get(id)!, newest: { checksum: `${id}`.padStart(64, "d"), version: small } }); // "Document Updated"
    expect(await sizedIntake.handleDocument(id)).toMatchObject({ kind: "logged" });
    expect(await problemOf(id)).toBeUndefined();
    expect(await notTaken(id)).toEqual([]);
    expect(await expensesOf(actor)).toHaveLength(1);
  });
});

describe("Intake: a bill added from Dues, being handed to its person (owner P2 = A, 28 Dec 2026)", () => {
  const DUES = "dues-service@lab.example.org"; // Dues' own Paperless account
  const bill = () => read({ kind: "tax_invoice", vendor_name: "Acme Hardware", grand_total: "₹413.00", bill_number: `AC-${randomUUID().slice(0, 6)}`, bill_date: "9 Dec 2026" });
  const RESEND = "choose Send again";

  it("the race: Paperless calls while Dues still owns it (not handed over yet); the take once it is the person's clears that note", async () => {
    const { actor, username } = await claimant();
    const id = arrives(DUES, bill(), { type: null, ownedByDues: true });
    expect(await handle(id)).toMatchObject({ kind: "parked", reason: "handover_failed" });
    docs.set(id, { ...docs.get(id)!, ownerEmail: username, ownedByDues: false }); // the handover lands
    expect(await handle(id)).toMatchObject({ kind: "logged" });
    expect(await problemOf(id)).toBeUndefined();
    expect(await notTaken(id)).toEqual([]);
    expect((await expensesOf(actor)).length).toBe(1);
  });

  it("Dues' own account is never a Claimant, even when its email is one's: its document is not handed over yet", async () => {
    const { actor } = await claimant(`dues-${randomUUID().slice(0, 8)}@lab.example.org`, "Courage");
    const [{ email }] = await db.select({ email: claimants.email }).from(claimants).where(eq(claimants.id, actor.claimantId));
    const id = arrives(email, bill(), { type: null, ownedByDues: true });
    expect(await handle(id)).toMatchObject({ kind: "parked", reason: "handover_failed" });
    expect(await expensesOf(actor)).toEqual([]);
  });

  it("a refused handover's note stands when Paperless calls late, and its fix works: set the owner, send it again, the note goes", async () => {
    const { actor, username } = await claimant(undefined, "Courage");
    const id = arrives(DUES, bill(), { type: null, ownedByDues: true });
    await books.documentNotTaken(id, "handover_refused", actor.claimantId);
    expect(await handle(id)).toMatchObject({ kind: "parked", reason: "handover_failed" });
    expect(await problemOf(id)).toBe("handover_refused");
    expect(await notTaken(id)).toMatchObject([
      {
        title: `Couldn't add Paperless document #${id}`,
        text: `Dues sent it to Paperless for Courage, but Paperless didn't let Dues make it theirs. Set its owner in Paperless to Courage, then ${RESEND}. So it doesn't happen again, give Dues' Paperless account permission to change owners.`,
      },
    ]);
    docs.set(id, { ...docs.get(id)!, ownerEmail: username, ownedByDues: false }); // the admin sets its owner in Paperless
    expect(await handle(id)).toMatchObject({ kind: "logged" }); // the resend
    expect(await notTaken(id)).toEqual([]);
  });

  it("no Paperless user with the person's email, or two: the note says so and its fix", async () => {
    const { actor } = await claimant(undefined, "Courage");
    const none = arrives(DUES, bill(), { ownedByDues: true });
    const two = arrives(DUES, bill(), { ownedByDues: true });
    await books.documentNotTaken(none, "handover_no_user", actor.claimantId);
    await books.documentNotTaken(two, "handover_email_shared", actor.claimantId);
    expect((await notTaken(none))[0]?.text).toBe(`No Paperless user has Courage's email, so Dues couldn't make it theirs there. Make one with that email, set it as this document's owner, then ${RESEND}.`);
    expect((await notTaken(two))[0]?.text).toBe(`More than one Paperless user has Courage's email, so Dues couldn't tell which is theirs. Give each Paperless user their own email, set Courage's as this document's owner, then ${RESEND}.`);
  });
});

describe("orderRefIn", () => {
  it.each([
    ["Order Number: 402-1234567-7654321", "402-1234567-7654321"],
    ["Order ID #OD123456789012", "OD123456789012"],
    ["order no. 55512", null], // too short to be an order number
    ["Invoice Number: SI-0042", null],
  ])("%s → %s", (text, ref) => expect(orderRefIn(text)).toBe(ref));
});

describe("imagesOf (design §3 rendering)", () => {
  it.skipIf(!Bun.which("pdftoppm"))("a PDF's pages as JPEGs; anything unrenderable is no image, never a throw", async () => {
    const pdf = await Bun.file("test/fixtures/evals/gold/dexter-lab/document.pdf").bytes();
    const pages = await imagesOf(pdf, "application/pdf", true);
    expect(pages.length).toBeGreaterThan(0);
    expect([...pages[0]!.slice(0, 2)]).toEqual([0xff, 0xd8]);
    expect(await imagesOf(new TextEncoder().encode("not a pdf"), "application/pdf", false)).toEqual([]);
    expect(await imagesOf(new TextEncoder().encode("not a png"), "image/png", false)).toEqual([]);
  });
});
