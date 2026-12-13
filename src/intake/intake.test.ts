import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { claimants, documents, expenses } from "@/src/db/schema";
import type { Annotation, DocumentId, Paperless, PaperlessDocument } from "@/src/paperless/paperless";
import type { ExtractResult, RawExtraction } from "@/src/reading/extractor";
import { cannedPageText } from "@/src/reading/page-text";
import { reader } from "@/src/reading/read";
import { createIntake, imagesOf, orderRefIn, readerStatus } from "./intake";

// Intake (tasks 3.7, 3.8) through its Interface against a real Postgres: a fake paperless, a scripted reader, real Books.
// Fictional shops and Cartoon Network Claimants only.

let clock = new Date("2026-12-10T09:00:00.000Z");
const jobs: unknown[] = [];
const books = createBooks({ db, now: () => clock, enqueue: async (_tx, job) => void jobs.push(job) });

// The in-memory Paperless fake (design §4 Seam): documents by id; nothing written back here.
const docs = new Map<DocumentId, PaperlessDocument>();
const paperless: Paperless = {
  getDocument: async (id) => (docs.has(id) ? { status: "ok", value: docs.get(id)! } : { status: "not_found" }),
  download: async (id) => (docs.has(id) ? { status: "ok", value: new TextEncoder().encode(`file ${id}`) } : { status: "not_found" }),
  annotate: async (_id: DocumentId, _a: Annotation) => ({ status: "ok", value: undefined }),
  upload: async () => ({ status: "rejected", detail: "not in this fake" }),
  findByChecksum: async () => ({ status: "ok", value: null }),
  listInbox: async () => ({ status: "ok", value: [] }),
};

// The reader answers each document by its id, as scripted by the test.
const answers = new Map<DocumentId, ExtractResult>();
let reading: DocumentId = 0;
const extractor = { extract: async () => answers.get(reading) ?? { status: "contract_mismatch" as const, reason: "invalid" as const } };
const intake = createIntake({
  db,
  books,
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
/** A document owned by `owner` (paperless username), read as `answer`. */
function arrives(owner: string | null, answer: ExtractResult, extra: Partial<PaperlessDocument> = {}): DocumentId {
  const id = nextId++;
  docs.set(id, { id, ownerUsername: owner, checksum: `${id}`.padStart(64, "0"), mime: "image/jpeg", text: "", type: "Payment proof", tags: ["inbox"], fields: {}, created: "2026-12-10", ...extra });
  answers.set(id, answer);
  return id;
}

/** A Claimant row whose paperless username is their email's local part. */
async function claimant(): Promise<{ actor: Actor; username: string }> {
  const username = `dexter-${randomUUID().slice(0, 8)}`;
  const [row] = await db.insert(claimants).values({ sub: `test:${username}`, name: "Dexter", email: `${username}@lab.example.org` }).returning({ id: claimants.id });
  return { actor: { claimantId: row!.id, roles: ["claimant"], via: "session" }, username };
}
const expensesOf = (actor: Actor) => db.select().from(expenses).where(eq(expenses.claimantId, actor.claimantId)).orderBy(expenses.id);
const rupees = (paise: number) => ({ paise, currency: "INR" as const });

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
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
    expect(await books.execute({ ...actor, via: "intake" }, command)).toEqual({ ok: true, events: [] });
    expect(await expensesOf(actor)).toHaveLength(1);
  });

  it("an owner who is not a Claimant: nothing is created", async () => {
    expect(await handle(arrives("mandark-not-a-claimant", read({ grand_total: "10" })))).toEqual({ kind: "parked", reason: "unknown_owner" });
    expect(await handle(arrives(null, read({ grand_total: "10" })))).toEqual({ kind: "parked", reason: "unknown_owner" });
  });

  it("the reader asks to read again later: the retry and the next attempt pass through, nothing is logged", async () => {
    const { actor, username } = await claimant();
    const id = arrives(username, { status: "unavailable", reason: "transient" });
    expect(await handle(id, 1)).toEqual({ kind: "retry", afterMs: 120_000, attempt: 2 });
    expect(await expensesOf(actor)).toHaveLength(0);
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
    expect(jobs).toContainEqual({ name: "paperless.setTags", data: { billId: view.expense.bills[0]!.id, paperlessId: bill, addTags: ["reimb:ready"], removeTags: ["inbox"] } });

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

describe("Intake: the reader signed out (PR #56)", () => {
  it("the document is logged as couldn't read, and the reader status says signed out until a read succeeds", async () => {
    const { actor, username } = await claimant();
    // A fresh reader: once refused it stays signed out for this process, so the shared one is not touched.
    const signedOut = createIntake({ db, books, paperless, reader: reader({ extract: async () => ({ status: "refused" }) }), pageText: cannedPageText({ name: "c", model: "n", version: "0" }, { status: "unavailable", reason: "unsupported" }), now: () => clock });
    // After every document earlier runs left in the shared test database.
    const [{ latest }] = await db.select({ latest: sql<string | null>`max(${documents.createdAt})` }).from(documents);
    clock = new Date(Math.max(clock.getTime(), latest ? Date.parse(latest) : 0) + 60_000);
    await signedOut.handleDocument(arrives(username, read({})), 1);
    expect(await expensesOf(actor)).toMatchObject([{ amountPaise: null }]);
    expect(await readerStatus(db)).toBe("signed_out");
    clock = new Date(clock.getTime() + 60_000);
    await handle(arrives(username, read({ vendor_name: "Sample Electronics", grand_total: "10.00", bill_number: "623456789012" })));
    expect(await readerStatus(db)).toBe("ok");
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
