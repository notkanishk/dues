import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBooks, type Result } from "@/src/books/books";
import type { Actor } from "@/src/books/core";
import { db, pool } from "@/src/db/index";
import { bills, claimants, claims, expenses, paymentMethods } from "@/src/db/schema";
import { act, changesBeyond } from "./act";
import { readHome } from "./load";
import { UNDO_COMMANDS } from "./view";
import * as W from "./words";

// Home spec tests 3, 6, 7, 10 and 11 through Home's one action, against a real Postgres. Mickey paid Dexter back for a
// Sample Tools order; both hold its bill. Fresh people and amounts in every test; invented shops.
const MAKERSPACE = "00000000-0000-7000-8000-000000000001";
const NOW = new Date("2026-11-25T06:30:00.000Z");
const books = createBooks({ db, now: () => NOW, enqueue: async () => {} });
const named = async (name: string): Promise<Actor> => {
  const actor: Actor = { claimantId: randomUUID(), roles: ["claimant"], via: "session" };
  await db.insert(claimants).values({ id: actor.claimantId, sub: randomUUID(), name, email: `${name.toLowerCase()}-${randomUUID()}@example.org` });
  return actor;
};
const ok = (r: Result) => {
  if (!r.ok) throw new Error(`expected Ok, got ${JSON.stringify(r)}`);
  return r;
};
const holding = async (actor: Actor, paise: number, billNo: string, payback: boolean) => {
  const added = ok(await books.execute(actor, { type: "LogExpense", kind: "shop", amount: { paise, currency: "INR" }, paidOn: "2026-11-19", payee: payback ? "Dexter" : "Sample Tools", payback, whatFor: "Stepper motors" })).events.find((e) => e.type === "BillAdded");
  if (added?.type !== "BillAdded") throw new Error("expected a Bill");
  await db.update(bills).set({ kind: "invoice", billNo, paperlessId: randomInt(10 ** 6) }).where(eq(bills.id, added.billId));
  return { billId: added.billId, expenseId: added.expenseId };
};
/** Mickey offered the link: Dexter is asked "Did Mickey pay you back?". */
const offered = async () => {
  const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
  const paise = randomInt(10 ** 9, 2 ** 47);
  const billNo = `ST-${randomInt(10 ** 9)}`;
  const mine = await holding(mickey, paise, billNo, true);
  const theirs = await holding(dexter, paise, billNo, false);
  ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine.billId }));
  return { dexter, theirs };
};
const asked = async (actor: Actor) => {
  const r = await books.items(actor, NOW);
  if (!r.ok) throw new Error("expected items");
  return r.items.filter((i) => i.rule === "paid_you_back");
};

beforeAll(() => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set; these tests need a real Postgres");
});
afterAll(() => pool.end());

describe("an answer on Home", () => {
  it("3: Yes, which also closes a payment, is previewed first: This also happens, and nothing changes until its fingerprint comes back", async () => {
    const { dexter, theirs } = await offered();
    const yes = { type: "AnswerPaybackLink", billId: theirs.billId, answer: "yes" };
    const first = await act(books, dexter, yes);
    if (!first.ok || first.state !== "preview") throw new Error("expected a preview");
    expect(first.lines.map(W.plain)).toEqual(expect.arrayContaining([expect.stringMatching(/ is closed: Mickey paid you back\.$/)]));
    expect(await asked(dexter)).toHaveLength(1); // nothing executed
    const done = await act(books, dexter, yes, first.fingerprint);
    expect(done).toMatchObject({ ok: true, state: "done", undo: { type: "UndoPaybackLink", billId: theirs.billId } });
    expect(done.ok && done.lines.map(W.plain).join(" ")).toMatch(/ was closed: Mickey paid you back\..* Nothing for you to do\.$/);
    expect(await asked(dexter)).toHaveLength(0);
  });

  it("3: a fingerprint that is not the books' preview now (they moved, or it was made up) gets the new preview, not the change", async () => {
    const { dexter, theirs } = await offered();
    const yes = { type: "AnswerPaybackLink", billId: theirs.billId, answer: "yes" };
    const first = await act(books, dexter, yes);
    const stale = await act(books, dexter, yes, "made-up");
    expect(stale).toEqual(first); // the same preview, again
    expect(await asked(dexter)).toHaveLength(1);
  });

  it("No changes nothing else: its preview lists nothing, and it counts with that preview's fingerprint, with no Undo", async () => {
    const { dexter, theirs } = await offered();
    const no = { type: "AnswerPaybackLink", billId: theirs.billId, answer: "no" };
    const p = await act(books, dexter, no);
    if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
    expect(p.lines).toEqual([]);
    expect(await act(books, dexter, no, p.fingerprint)).toEqual({ ok: true, state: "done", lines: [["You said Mickey has not paid you back. Nothing changed. Nothing for you to do."]], undo: null });
  });

  it("6: the Undo it offers is one of the six, goes through the same preview, and undoes it", async () => {
    const { dexter, theirs } = await offered();
    const yes = { type: "AnswerPaybackLink", billId: theirs.billId, answer: "yes" };
    const p = await act(books, dexter, yes);
    const r = await act(books, dexter, yes, p.ok && p.state === "preview" ? p.fingerprint : "");
    if (!r.ok || r.state !== "done" || !r.undo) throw new Error("expected an Undo");
    expect(UNDO_COMMANDS).toContain(r.undo.type);
    const u = await act(books, dexter, r.undo);
    if (!u.ok || u.state !== "preview") throw new Error("expected the Undo's preview");
    expect(u.lines).toEqual([]);
    expect(await asked(dexter)).toHaveLength(0); // previewing the Undo changed nothing
    expect(await act(books, dexter, r.undo, u.fingerprint)).toEqual({ ok: true, state: "done", lines: [W.UNDONE], undo: null });
  });

  it("refuses a command Home does not send, and a malformed one, before Books sees it", async () => {
    const dexter = await named("Dexter");
    expect(await act(books, dexter, { type: "DeleteExpense", expenseId: randomUUID() })).toEqual({ ok: false });
    expect(await act(books, dexter, { type: "AnswerPaybackLink", billId: 7, answer: "maybe" })).toEqual({ ok: false });
  });
});

describe("Withdraw an offer (28 Dec)", () => {
  /** Mickey offered; his own Bill's id too. */
  const offer = async () => {
    const [mickey, dexter] = [await named("Mickey"), await named("Dexter")];
    const paise = randomInt(10 ** 9, 2 ** 47);
    const billNo = `ST-${randomInt(10 ** 9)}`;
    const mine = await holding(mickey, paise, billNo, true);
    const theirs = await holding(dexter, paise, billNo, false);
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine.billId }));
    return { mickey, dexter, mine, theirs, withdraw: { type: "WithdrawPaybackOffer" as const, billId: mine.billId } };
  };
  const mine = async (actor: Actor) => {
    const r = await books.items(actor, NOW);
    if (!r.ok) throw new Error("expected items");
    return r.items.filter((i) => i.rule === "link_as_payback");
  };

  it("the payer's: previewed first, the result says the same change in the past, ends Nothing for you to do, and offers Undo", async () => {
    const { mickey, dexter, withdraw } = await offer(); // the offered state itself: src/books/paybacks.test.ts
    const p = await act(books, mickey, withdraw);
    if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
    expect(p.lines.map(W.plain)).toEqual(["Dexter won't be asked whether you paid them back."]);
    expect(await asked(dexter)).toHaveLength(1); // nothing executed
    const done = await act(books, mickey, withdraw, p.fingerprint);
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain)).toEqual(["You withdrew your question to Dexter.", ...p.lines.map(W.plain), "Nothing for you to do."]);
    expect(done.undo).toEqual({ type: "OfferPaybackLink", billId: withdraw.billId });
    // Dexter's item is gone, and nothing of his says he was asked (one Home read: each is a full read)
    const his = await books.items(dexter, NOW);
    if (!his.ok) throw new Error("expected items");
    expect(his.items.filter((i) => i.rule === "paid_you_back")).toHaveLength(0);
    expect(JSON.stringify(his.items.filter((i) => i.rule === "link_as_payback"))).not.toMatch(/offered/);
    const after = await mine(mickey); // one Home read for both checks: each is a full read
    expect(after).toMatchObject([{ next: "offer" }]);
    expect(after[0]).not.toHaveProperty("offered");
  });

  it("the payer's Undo asks again: Dexter is asked once more", async () => {
    const { mickey, dexter, withdraw } = await offer();
    ok(await books.execute(mickey, withdraw));
    expect(await asked(dexter)).toHaveLength(0);
    const undo = { type: "OfferPaybackLink", billId: withdraw.billId } as const;
    const u = await act(books, mickey, undo);
    const again = u.ok && u.state === "preview" ? await act(books, mickey, undo, u.fingerprint) : u;
    expect(again).toMatchObject({ ok: true, state: "done" });
    expect(await asked(dexter)).toHaveLength(1);
  });

  // Once Dexter answered, that Undo is Withdraw refused, in its existing words: "refused once answered" below.
  it("Ask … to confirm offers Undo, which is Withdraw and withdraws the question (Q4, 29 Dec)", async () => {
    const { mickey, dexter, withdraw } = await offer();
    ok(await books.execute(mickey, withdraw)); // back to "Ask Dexter to confirm"
    const ask = { type: "OfferPaybackLink", billId: withdraw.billId } as const;
    const p = await act(books, mickey, ask);
    const done = await act(books, mickey, ask, p.ok && p.state === "preview" ? p.fingerprint : "");
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.undo).toEqual(withdraw);
    ok(await books.execute(mickey, done.undo!));
    expect(await asked(dexter)).toHaveLength(0);
  });

  it("the asked side never withdraws: not Mickey's question, nor his own copy; nothing changes", async () => {
    const { dexter, theirs, withdraw } = await offer();
    const notYours = { ok: false, said: "Only the person who asked can withdraw this question. Nothing changed. Reload Home to see yours." };
    // Mickey's bill is not found for Dexter (r2: only forbidden, or his own asked copy, is "not yours")
    expect(await act(books, dexter, withdraw)).toEqual({ ok: false, said: W.NEED.payback.answered });
    expect(await act(books, dexter, { type: "WithdrawPaybackOffer", billId: theirs.billId })).toEqual(notYours);
    expect(await asked(dexter)).toHaveLength(1);
  });

  it("refused once answered, with what to do next", async () => {
    const { mickey, dexter, theirs, withdraw } = await offer();
    const no = { type: "AnswerPaybackLink", billId: theirs.billId, answer: "no" };
    const p = await act(books, dexter, no);
    await act(books, dexter, no, p.ok && p.state === "preview" ? p.fingerprint : "");
    expect(await act(books, mickey, withdraw)).toEqual({ ok: false, said: "This question was already answered or withdrawn. Nothing changed. Reload Home to see where it stands." });
  });

  it("r2: an Undo the engine refuses by then says why and what to do next, not the generic failure", async () => {
    const { mickey, withdraw } = await offer();
    const p = await act(books, mickey, withdraw);
    const done = await act(books, mickey, withdraw, p.ok && p.state === "preview" ? p.fingerprint : "");
    if (!done.ok || done.state !== "done" || !done.undo) throw new Error("expected done with Undo");
    ok(await books.execute(mickey, done.undo)); // asked again elsewhere: the Undo is refused now
    expect(await act(books, mickey, done.undo)).toEqual({ ok: false, said: "Couldn't ask Dexter: the bill changed since. Reload Home to see where it stands." });
  });

  it("r2: a bill the payer cannot find (not_found) is not 'not yours': it gets the answered-or-withdrawn words", async () => {
    const { mickey } = await offer();
    expect(await act(books, mickey, { type: "WithdrawPaybackOffer", billId: randomUUID() })).toEqual({ ok: false, said: W.NEED.payback.answered });
  });
});

describe("4: an Undo says what it changes beyond itself", () => {
  const refs = { bill: (id: string) => (id === "b-1" ? "B-1" : null), expense: (id: string) => (id === "e-1" ? "E-1" : null), purpose: () => null };
  const at = { billId: "b-1", expenseId: "e-1" };
  it("taking a payback back: only the bill coming off the next claim", () => {
    const events = [
      { type: "BillRemovedFromClaim", ...at, claimId: "c-1" },
      { type: "DocumentReturned", ...at, fromBillId: "b-2", paperlessId: 1 },
      { type: "BillMergeUndone", billId: "b-2", expenseId: "e-2", intoBillId: "b-1" },
      { type: "PaybackLinkUndone", expenseId: "e-2", paybackExpenseId: "e-1", claimantId: "c-2" },
    ] as never;
    expect(changesBeyond({ type: "UndoPaybackLink", billId: "b-2" }, events, refs, "now").map(W.plain)).toEqual(["B-1 comes off your next claim."]);
  });
  it("taking a bill Dues added back off: the bill leaving and its own new payment are the Undo itself", () => {
    const events = [
      { type: "BillRemovedFromClaim", ...at, claimId: "c-1" },
      { type: "DocumentUnlinked", ...at, paperlessId: 1, toExpenseId: "e-9", over: null },
      { type: "BillWithdrawn", ...at, amount: { paise: 100, currency: "INR" } },
      { type: "ExpenseLogged", expenseId: "e-9", purposeId: null },
      { type: "BillAdded", billId: "b-9", expenseId: "e-9" },
    ] as never;
    expect(changesBeyond({ type: "UndoAttach", billId: "b-1" }, events, refs, "now").map(W.plain)).toEqual(["B-1 comes off your next claim."]);
  });
});

describe("round 3, A3: a bill that waits for less or more says by how much", () => {
  const rs = (paise: number) => ({ paise, currency: "INR" as const });
  // B-1 on E-1 waited for ₹500.00 before the change.
  const refs = { bill: (id: string) => (id === "b-1" ? "B-1" : null), expense: (id: string) => (id === "e-1" ? "E-1" : null), purpose: () => null, billAmount: (id: string) => (id === "b-1" ? rs(50_000) : null) };
  const at = { billId: "b-1", expenseId: "e-1" };
  it("the difference, exact to the paisa, not the new total; two moves on one bill each say their own step", () => {
    const events = [
      { type: "ExpectedBillReduced", ...at, amount: rs(29_975) },
      { type: "ExpectedBillIncreased", ...at, amount: rs(31_000) },
    ] as never;
    expect(changesBeyond({ type: "ConfirmMatch", billId: "b-9" }, events, refs, "now").map(W.plain)).toEqual(["E-1 waits for ₹200.25 less.", "E-1 waits for ₹10.25 more."]);
    expect(changesBeyond({ type: "ConfirmMatch", billId: "b-9" }, events, refs, "past").map(W.plain)).toEqual(["E-1 now waits for ₹200.25 less.", "E-1 now waits for ₹10.25 more."]);
  });
  it("R5: a bill that waits again starts from nothing: the next move says how much it now waits for, more", () => {
    const events = [
      { type: "ExpectedBillReopened", ...at },
      { type: "ExpectedBillIncreased", ...at, amount: rs(200_000) },
    ] as never;
    expect(changesBeyond({ type: "ConfirmMatch", billId: "b-9" }, events, refs, "now").map(W.plain)).toEqual(["E-1 waits for its bill again.", "E-1 waits for ₹2,000.00 more."]);
  });
  it("with no amount from before, it says the new amount as the amount, never as a difference", () => {
    const events = [{ type: "ExpectedBillReduced", ...at, amount: rs(29_975) }] as never;
    expect(changesBeyond({ type: "ConfirmMatch", billId: "b-9" }, events, { ...refs, billAmount: () => null }, "now").map(W.plain)).toEqual(["E-1 waits for ₹299.75 for its bill."]);
  });
});

describe("the two sheets", () => {
  /** Previewed, then executed with the preview's fingerprint, as the sheet does. */
  const save = async (actor: Actor, command: Record<string, unknown>, key?: string) => {
    const p = await act(books, actor, command);
    if (!p.ok || p.state !== "preview") throw new Error(`expected a preview, got ${JSON.stringify(p)}`);
    return { preview: p.lines.map(W.plain), done: await act(books, actor, command, p.fingerprint, key) };
  };

  it("10: + Payment and + Payment with no bill log what was typed; over ₹10,000.00 still saves", async () => {
    const courage = await named("Courage");
    const pay = { type: "LogExpense", kind: "shop", amount: { paise: 1_250_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Sample Tools", whatFor: "Solder wire, 2 rolls" };
    expect(await save(courage, pay)).toEqual({ preview: [], done: { ok: true, state: "done", lines: [], undo: null } });
    const nb = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 26_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto", whatFor: "Auto to Sample Tools" };
    expect((await save(courage, nb)).done).toMatchObject({ ok: true, state: "done" });
    const home = await books.home(courage);
    if (!home.ok) throw new Error("expected Home");
    const [waiting] = home.waitingForInvoice;
    const e = await books.expense(courage, waiting.expenseId);
    expect(e.ok && [e.expense.amount, e.expense.payee, e.expense.whatFor, e.expense.paidOn]).toEqual([{ paise: 1_250_000, currency: "INR" }, "Sample Tools", "Solder wire, 2 rolls", "2026-11-20"]);
    expect(home.readyToFile.flatMap((f) => f.billIds)).toHaveLength(1); // the no-bill payment is ready to claim
  });

  it("2: the sheet's lines are the engine's: no claim line the engine does not make, and the purpose only when one is sent", async () => {
    const courage = await named("Courage");
    const blank = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 26_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto" };
    expect(await save(courage, blank)).toEqual({ preview: [], done: { ok: true, state: "done", lines: [], undo: null } });
    const made = ok(await books.execute(courage, { type: "CreatePurpose", name: "O-week", fundId: MAKERSPACE })).events[0];
    if (made?.type !== "PurposeCreated") throw new Error("expected a Purpose");
    const trip = { ...blank, whatFor: "Auto to Sample Tools", fundId: MAKERSPACE, purposeId: made.purposeId };
    const r = await save(courage, trip);
    expect(r.preview).toEqual(["It goes under O-week."]);
    expect(r.done.ok && r.done.state === "done" && r.done.lines.map(W.plain)).toEqual(["It went under O-week."]);
  });

  it("1: the same key on a retry saves one payment, not two", async () => {
    const courage = await named("Courage");
    const nb = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 31_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto", whatFor: "Auto to Sample Tools" };
    const key = randomUUID();
    await save(courage, nb, key);
    await save(courage, nb, key);
    const home = await books.home(courage);
    expect(home.ok && home.readyToFile.flatMap((f) => f.billIds)).toHaveLength(1);
  });

  it("A4: a retry after a lost answer, with a field changed, says what was saved and that the change was not", async () => {
    const courage = await named("Courage");
    const nb = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 26_050, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto", whatFor: "Auto to Sample Tools" };
    const key = randomUUID();
    await save(courage, nb, key); // went through; the answer was lost
    const same = (await save(courage, nb, key)).done;
    expect(same.ok && same.state === "done" && same.replay && [W.plain(same.replay.saved), same.replay.notSaved]).toEqual(["Payment added: ₹260.50 to Auto.", null]);
    const edited = (await save(courage, { ...nb, amount: { paise: 30_000, currency: "INR" }, paidOn: "2026-11-21" }, key)).done;
    expect(edited.ok && edited.state === "done" && edited.replay && [W.plain(edited.replay.saved), W.plain(edited.replay.notSaved!)]).toEqual([
      "Payment added: ₹260.50 to Auto.",
      "Your later change to what you paid and paid on was not saved.",
    ]);
    const kind = (await save(courage, { ...nb, kind: "online" }, key)).done;
    expect(kind.ok && kind.state === "done" && kind.replay?.notSaved && W.plain(kind.replay.notSaved)).toBe("Your later change to kind of payment was not saved.");
    const home = await books.home(courage);
    expect(home.ok && home.readyToFile.flatMap((f) => f.billIds)).toHaveLength(1);
  });

  it("brief r2 item 5: a retry with another Paid with says that change was not saved", async () => {
    const courage = await named("Courage");
    const method = async (label: string) => (ok(await books.execute(courage, { type: "CreatePaymentMethod", label })).events[0] as { paymentMethodId: string }).paymentMethodId;
    const [cash, card] = [await method("Cash"), await method("Card")];
    const nb = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 26_050, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto", paymentMethodId: cash };
    const key = randomUUID();
    await save(courage, nb, key); // went through; the answer was lost
    const same = (await save(courage, nb, key)).done;
    expect(same.ok && same.state === "done" && same.replay?.notSaved).toBe(null);
    const other = (await save(courage, { ...nb, paymentMethodId: card }, key)).done;
    expect(other.ok && other.state === "done" && other.replay?.notSaved && W.plain(other.replay.notSaved)).toBe("Your later change to paid with was not saved.");
  });

  it("R4: the What-for sheet's retry after a lost answer says what was saved, never \"Nothing changed\"", async () => {
    const courage = await named("Courage");
    const logged = ok(await books.execute(courage, { type: "LogNoBillEntry", kind: "service", amount: { paise: 90_000, currency: "INR" }, paidOn: "2026-11-22", payee: "Auto" })).events[0];
    if (logged?.type !== "ExpenseLogged") throw new Error("expected a payment");
    const say = { type: "CorrectExpense", expenseId: logged.expenseId, whatFor: "Auto to Sample Tools" };
    const key = randomUUID();
    await save(courage, say, key); // went through; the answer was lost
    const same = await act(books, courage, say, undefined, key);
    expect(same.ok && same.state === "done" && same.replay && [W.plain(same.replay.saved), same.replay.notSaved]).toEqual(["Saved what it was for: Auto to Sample Tools.", null]);
    const edited = await act(books, courage, { ...say, whatFor: "Auto to Sample Electronics" }, undefined, key);
    expect(edited.ok && edited.state === "done" && edited.replay && [W.plain(edited.replay.saved), W.plain(edited.replay.notSaved!)]).toEqual([
      "Saved what it was for: Auto to Sample Tools.",
      "Your later change to what for was not saved.",
    ]);
  });

  it("8: a payment method sent is the one saved", async () => {
    const courage = await named("Courage");
    const [method] = await db.insert(paymentMethods).values({ claimantId: courage.claimantId, label: "Cash" }).returning();
    const nb = { type: "LogNoBillEntry", kind: "shop", amount: { paise: 12_000, currency: "INR" }, paidOn: "2026-11-20", payee: "Auto", whatFor: "Auto", paymentMethodId: method.id };
    await save(courage, nb);
    const saved = await db.select({ method: expenses.paymentMethodId }).from(expenses).where(eq(expenses.claimantId, courage.claimantId));
    expect(saved).toEqual([{ method: method.id }]);
  });
});

describe("The advance foots (round 3, A1)", () => {
  // Decided (round 4): a bill that can't be claimed until the person answers counts in Ready, and the Ready row says so.
  it("every rupee of Out sits in exactly one part: Waiting + Ready + Sent = Out", async () => {
    const daisy = await named("Daisy");
    ok(await books.execute(daisy, { type: "SetAdvance", fundId: MAKERSPACE, total: { paise: 5_000_000, currency: "INR" } }));
    const rs = (paise: number) => ({ paise, currency: "INR" as const });
    ok(await books.execute(daisy, { type: "LogExpense", kind: "shop", amount: rs(640_000), paidOn: "2026-11-20", payee: "Sample Electronics", whatFor: "Soldering stations" }));
    ok(await books.execute(daisy, { type: "LogNoBillEntry", kind: "service", amount: rs(44_000), paidOn: "2026-11-21", payee: "Auto", whatFor: "Auto to Sample Tools" }));
    // A no-bill payment with no What for: in Out, and (the bug) in no part.
    ok(await books.execute(daisy, { type: "LogNoBillEntry", kind: "service", amount: rs(90_000), paidOn: "2026-11-22", payee: "Auto" }));
    const view = await readHome(books, daisy, { name: "Daisy", timeZone: "Asia/Kolkata" }, NOW);
    const a = view.advances.find((x) => x.fundId === MAKERSPACE)!;
    expect(a.amounts.out.paise).toBe(774_000);
    expect(a.amounts.waiting.paise + a.amounts.ready.paise + a.amounts.sent.paise).toBe(a.amounts.out.paise);
  });

  it("the capture day foots: an order's added bill is in Ready only, blocked bills in Ready, to the paisa of Out", async () => {
    const rs = (paise: number) => ({ paise, currency: "INR" as const });
    const [daisy, mickey] = [await named("Daisy"), await named("Mickey")];
    ok(await books.execute(daisy, { type: "SetAdvance", fundId: MAKERSPACE, total: rs(5_000_000) }));
    const log = (kind: "shop" | "online", paise: number, payee: string, whatFor: string, paidOn = "2026-11-15") => books.execute(daisy, { type: "LogExpense", kind, amount: rs(paise), paidOn, payee, whatFor });
    ok(await log("shop", 640_000, "Sample Electronics", "Soldering stations", "2026-11-08"));
    ok(await log("shop", 250_000, "Sample Tools", "Stepper motors", "2026-11-22"));
    ok(await log("online", 487_000, "Sample Tools", "Solder"));
    // Intake reads a ₹2,100.00 bill for the Solder order: it attaches, ₹2,770.00 still expected.
    ok(await books.execute({ ...daisy, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6), read: { type: "bill", total: rs(210_000), billDate: "2026-11-21", vendor: "Sample Tools", platform: null, orderRef: null, expenseId: null }, billKind: "invoice", billNo: `SI-${randomInt(10 ** 6)}` }));
    ok(await books.execute(daisy, { type: "LogNoBillEntry", kind: "service", amount: rs(44_000), paidOn: "2026-11-21", payee: "Auto", whatFor: "Auto to Sample Tools" }));
    ok(await books.execute(daisy, { type: "LogNoBillEntry", kind: "service", amount: rs(90_000), paidOn: "2026-11-22", payee: "Auto" })); // no What for
    // "Did Mickey pay you back?": Daisy's ₹1,150.00 bill waits for her answer.
    const billNo = `ST-${randomInt(10 ** 9)}`;
    const mine = await holding(mickey, 115_000, billNo, true);
    await holding(daisy, 115_000, billNo, false);
    ok(await books.execute(mickey, { type: "OfferPaybackLink", billId: mine.billId }));
    // Sent: one ₹24,845.00 claim.
    const sentBill = ok(await books.execute(daisy, { type: "LogNoBillEntry", kind: "service", amount: rs(2_484_500), paidOn: "2026-11-01", payee: "Sample Fab", whatFor: "Laser cutting" })).events.find((e) => e.type === "BillAdded");
    if (sentBill?.type !== "BillAdded") throw new Error("expected a Bill");
    const created = ok(await books.execute(daisy, { type: "CreateClaim", billIds: [sentBill.billId] })).events[0];
    if (created?.type !== "ClaimCreated") throw new Error("expected a Claim");
    await db.update(claims).set({ name: `2026/December${randomInt(10 ** 6)}`, nameMonth: "2026-12" }).where(eq(claims.id, created.claimId));
    ok(await books.execute(daisy, { type: "SubmitClaim", claimId: created.claimId, submittedOn: "2026-11-24" }));

    const view = await readHome(books, daisy, { name: "Daisy", timeZone: "Asia/Kolkata" }, NOW);
    const a = view.advances.find((x) => x.fundId === MAKERSPACE)!;
    expect([a.amounts.out, a.amounts.waiting, a.amounts.ready, a.amounts.sent].map((m) => m.paise)).toEqual([4_110_500, 1_167_000, 459_000, 2_484_500]);
    expect(a.parts.waiting + a.parts.ready + a.parts.sent).toBe(a.amounts.out.paise);
    // Waiting holds only what still waits for a bill: the row, its sentence and the Needs-you line.
    const solder = view.waiting.find((w) => w.whatFor === "Solder")!;
    expect([solder.amount?.paise, solder.part && W.plain(solder.part)]).toEqual([277_000, "₹2,100.00 of ₹4,870.00 has its bill."]);
    const late = view.needs.filter((r) => r.title === "Not arrived yet").map((r) => W.plain(r.text));
    expect(late).toContain("₹2,770.00 for Solder, paid 10 days ago. Add its bill when it arrives, or mark the item cancelled.");
    // Ready: the full figure, and the row says which bills wait for an answer. To check (decided 23 Dec): the Solder bill
    // and Daisy's held bill, each read from a file and not yet confirmed.
    expect(view.ready).toEqual([expect.objectContaining({ fund: "Makerspace", amount: rs(459_000), line: "4 bills: 2\u00a0to check, 2\u00a0need your answer." })]);
  });
});

// Fix round 2 of payment parts (r2 16): "Same" on a payment paid in several goes is refused in specific, true words.
describe("Same payment twice? on a payment paid in 2 goes", () => {
  const rs = (paise: number) => ({ paise, currency: "INR" as const });
  it("is refused naming the payment, its goes, and where to remove them", async () => {
    const mickey = await named("Mickey");
    const log = async () => ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rs(300_000), paidOn: "2026-11-19", payee: "Sample Tools" })).events[0] as { expenseId: string };
    const [asker, other] = [(await log()).expenseId, (await log()).expenseId];
    ok(await books.execute(mickey, { type: "AddPart", expenseId: asker, amount: rs(100_000), paidOn: "2026-11-20" }));
    await db.update(expenses).set({ samePaymentAs: other }).where(eq(expenses.id, asker));
    const [row] = await db.select({ ref: expenses.reference }).from(expenses).where(eq(expenses.id, asker));
    expect(await act(books, mickey, { type: "AnswerSamePayment", expenseId: asker, answer: "same" })).toEqual({ ok: false, said: `${row!.ref} was paid in 2 goes, so it can't close as the same payment. Remove its parts on ${row!.ref} first.` });
  });
});


// Move on the "invoice added" notice (bill-matching "after an automatic attach"; brief 28 Dec home gaps): the engine's
// MoveAttach through Home's one action. Mickey's Sample Tools order waits for ₹4,870.00; a ₹2,100.00 invoice attached to it.
describe("Move on the invoice-added notice", () => {
  const rs = (paise: number) => ({ paise, currency: "INR" as const });
  const refOf = async (id: string) => (await db.select({ r: expenses.reference }).from(expenses).where(eq(expenses.id, id)))[0]!.r;
  const attached = async () => {
    const mickey = await named("Mickey");
    const order = ok(await books.execute(mickey, { type: "LogExpense", kind: "online", amount: rs(487_000), paidOn: "2026-11-19", payee: "Sample Tools", whatFor: "Solder" })).events[0] as { expenseId: string };
    const read = { type: "bill" as const, total: rs(210_000), billDate: "2026-11-21", vendor: "Sample Tools", platform: null, orderRef: "ORD-88", expenseId: null };
    const r = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), read, billKind: "invoice", billNo: `SI-${randomInt(10 ** 6)}` }));
    const billId = (r.events.findLast((x) => x.type === "BillAdded" || x.type === "BillDocumentAttached") as { billId: string }).billId;
    const wire = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rs(210_000), paidOn: "2026-11-20", payee: "Duckburg Components", whatFor: "Wire" })).events[0] as { expenseId: string };
    return { mickey, billId, from: order.expenseId, to: wire.expenseId, fromRef: await refOf(order.expenseId), toRef: await refOf(wire.expenseId) };
  };
  const waiting = async (actor: Actor, id: string) => {
    const r = await books.expense(actor, id);
    if (!r.ok) throw new Error("expected the payment");
    return r.expense.bills.map((b) => [b.amount?.paise ?? null, b.status]);
  };

  it("previews the move, what else changes and that it has no Undo; then says it in the past tense with how to move it back", async () => {
    const { mickey, billId, from, to, fromRef, toRef } = await attached();
    const move = { type: "MoveAttach", billId, toExpenseId: to };
    const p = await act(books, mickey, move);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error("expected the question");
    expect(p.lines.map(W.plain)).toEqual([`The ₹2,100.00 bill moves from ${fromRef} to ${toRef}.`, `${fromRef} waits for ₹2,100.00 more.`, `${toRef} gets order number ORD-88.`, "There's no Undo for this."]);
    expect(await waiting(mickey, from)).toEqual([[277_000, "expected"], [210_000, "ready"]]); // the preview changed nothing
    const done = await act(books, mickey, { ...move, always: false }, p.ask.once, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain)).toEqual([`The ₹2,100.00 bill moved from ${fromRef} to ${toRef}.`, `${fromRef} now waits for ₹2,100.00 more.`, `${toRef} now has order number ORD-88.`, `To move it back, open ${toRef} and use Move to another payment.`]);
    expect(await waiting(mickey, from)).toEqual([[487_000, "expected"]]);
    // MoveBill back is no exact reverse (the other payment kept with no bill, the auto-attach record lost): no Undo
    expect(done.undo).toBeNull();
  });

  it("onto a ₹1,000.00 entry on a Draft Claim: names the bill by its own ₹2,100.00, and says it waits for checking", async () => {
    const { mickey, billId, fromRef } = await attached();
    const [e, b] = ok(await books.execute(mickey, { type: "LogNoBillEntry", kind: "shop", amount: rs(100_000), paidOn: "2026-11-20", whatFor: "Soldering tips", payee: "Gizmo Parts Bazaar" })).events;
    if (e?.type !== "ExpenseLogged" || b?.type !== "BillAdded") throw new Error("expected an entry");
    ok(await books.execute(mickey, { type: "CreateClaim", billIds: [b.billId] }));
    const ref = await refOf(e.expenseId);
    const move = { type: "MoveAttach", billId, toExpenseId: e.expenseId };
    const p = await act(books, mickey, move);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error("expected the question");
    expect(p.lines.map(W.plain)).toEqual(expect.arrayContaining([`The ₹2,100.00 bill moves from ${fromRef} to ${ref}.`, `The bill on ${ref} waits for you to check it.`]));
    const done = await act(books, mickey, { ...move, always: false }, p.ask.once, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain)).toEqual(expect.arrayContaining([`The ₹2,100.00 bill moved from ${fromRef} to ${ref}.`, `The bill on ${ref} waits for you to check it.`]));
  });

  // Owner, 29 Dec evening: Home's Move asks as a Check's Move does; each answer's preview is its result, and only Always learns.
  it("asks Is … always …? in place of Go ahead; Always previews what Dues will know and says it after", async () => {
    const { mickey, billId, to, fromRef, toRef } = await attached();
    const move = { type: "MoveAttach", billId, toExpenseId: to };
    const p = await act(books, mickey, move);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error(`expected the question, got ${JSON.stringify(p)}`);
    expect(p.ask.question).toBe("Is Duckburg Components always Sample Tools?");
    const learnt = "From now on, Dues knows Duckburg Components is Sample Tools.";
    expect(p.lines.map(W.plain)).not.toContain(learnt);
    // Always's own preview: the fingerprint the question carries, and the line it will teach
    const yes = await act(books, mickey, { ...move, always: true });
    if (!yes.ok || yes.state !== "preview") throw new Error("expected Always's preview");
    expect(yes.fingerprint).toBe(p.ask.always);
    expect(yes.lines.map(W.plain)).toContain(learnt);
    // the question's fingerprint runs nothing without its choice
    expect(await act(books, mickey, move, p.ask.always, randomUUID())).toMatchObject({ ok: true, state: "preview", ask: p.ask });
    const done = await act(books, mickey, { ...move, always: true }, p.ask.always, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain)).toEqual([`The ₹2,100.00 bill moved from ${fromRef} to ${toRef}.`, `${fromRef} now waits for ₹2,100.00 more.`, `${toRef} now has order number ORD-88.`, learnt, `To move it back, open ${toRef} and use Move to another payment.`]);
  });

  it("Only this time: moved, and nothing learned or said", async () => {
    const { mickey, billId, to } = await attached();
    const move = { type: "MoveAttach", billId, toExpenseId: to };
    const p = await act(books, mickey, move);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error("expected the question");
    const once = await act(books, mickey, { ...move, always: false });
    if (!once.ok || once.state !== "preview") throw new Error("expected Only this time's preview");
    expect([once.fingerprint, once.lines]).toEqual([p.ask.once, p.lines]);
    const done = await act(books, mickey, { ...move, always: false }, p.ask.once, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain).join(" ")).not.toMatch(/From now on/);
  });

  it("over what the other payment was: says by how much its bills now exceed it", async () => {
    const { mickey, billId } = await attached();
    const small = ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rs(150_000), paidOn: "2026-11-20", payee: "Duckburg Components", whatFor: "Wire" })).events[0] as { expenseId: string };
    const ref = await refOf(small.expenseId);
    const p = await act(books, mickey, { type: "MoveAttach", billId, toExpenseId: small.expenseId });
    if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
    expect(p.lines.map(W.plain)).toContain(`The bills on ${ref} come to ₹2,100.00 more than you paid.`);
  });

  it("a payment the engine won't move it to is refused in its words, and nothing changes", async () => {
    const { mickey, billId, from } = await attached();
    expect(await act(books, mickey, { type: "MoveAttach", billId, toExpenseId: from })).toEqual({ ok: false, said: "That payment can't take this bill now. Pick another one." });
    expect(await waiting(mickey, from)).toEqual([[277_000, "expected"], [210_000, "ready"]]);
  });
});

// Aliases (SPEC-people §3; Q1 Q3, 29 Dec): a Check's answer whose payee is not the bill's shop asks "Is … always …?" in its
// confirm step; each choice has its own preview, and only Always learns. A learned name meeting another shop is cleared, said.
describe("A Check's answer asks whether the payee is always the shop", () => {
  const rs = (paise: number) => ({ paise, currency: "INR" as const });
  /** Two payments of one amount, the nearer to payee: a Sample Tools invoice lands there with a Check. */
  const checked = async (mickey: Actor, payee: string, paise: number, shop = "Sample Tools") => {
    const pay = async (to: string, paidOn: string) => ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rs(paise), paidOn, payee: to, whatFor: "Solder" }));
    await pay(payee, "2026-11-20");
    await pay("Duckburg Components", "2026-11-15");
    const read = { type: "bill" as const, total: rs(paise), billDate: "2026-11-20", vendor: shop, platform: null, orderRef: null, expenseId: null };
    const r = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), read, billKind: "invoice", billNo: `SI-${randomInt(10 ** 6)}` }));
    return { type: "ConfirmMatch" as const, billId: (r.events.find((e) => e.type === "CheckRaised") as { billId: string }).billId };
  };
  const learnt = "From now on, Dues knows GatewayPay Merchant 77 is Sample Tools.";

  it("Always: the question in place of Go ahead, then the result says what Dues now knows", async () => {
    const mickey = await named("Mickey");
    const confirm = await checked(mickey, "GatewayPay Merchant 77", 52_000 + randomInt(1000));
    const p = await act(books, mickey, confirm);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error(`expected the question, got ${JSON.stringify(p)}`);
    expect(p.ask.question).toBe("Is GatewayPay Merchant 77 always Sample Tools?");
    expect(p.lines.map(W.plain)).not.toContain(learnt);
    // the question's own fingerprint runs nothing without its choice, and each choice only with its own
    expect(await act(books, mickey, confirm, p.ask.always, randomUUID())).toMatchObject({ ok: true, state: "preview", ask: p.ask });
    expect(await act(books, mickey, { ...confirm, always: false }, p.ask.always, randomUUID())).toMatchObject({ ok: true, state: "preview" });
    const done = await act(books, mickey, { ...confirm, always: true }, p.ask.always, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain)).toContain(learnt);
  });

  it("Only this time: confirmed, and nothing learned or said", async () => {
    const mickey = await named("Mickey");
    const confirm = await checked(mickey, "GatewayPay Merchant 77", 54_000 + randomInt(1000));
    const p = await act(books, mickey, confirm);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error("expected the question");
    const done = await act(books, mickey, { ...confirm, always: false }, p.ask.once, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain).join(" ")).not.toMatch(/From now on/);
  });

  it("a learned name meeting another shop: no question, cleared, the same words before and after", async () => {
    const mickey = await named("Mickey");
    const payee = `GatewayPay Merchant ${randomInt(10 ** 6)}`;
    ok(await books.execute(mickey, { ...(await checked(mickey, payee, 55_000 + randomInt(1000))), always: true }));
    const confirm = await checked(mickey, payee, 56_000 + randomInt(1000), "Courage Hardware");
    const p = await act(books, mickey, confirm);
    if (!p.ok || p.state !== "preview") throw new Error("expected a preview");
    expect(p.ask).toBeUndefined();
    expect(p.lines.map(W.plain)).toContain(`Dues no longer takes ${payee} as Sample Tools: this one is Courage Hardware.`);
    const done = await act(books, mickey, confirm, p.fingerprint, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error("expected done");
    expect(done.lines.map(W.plain)).toContain(`Dues no longer takes ${payee} as Sample Tools: this one was Courage Hardware.`);
    expect(done.lines.map(W.plain).at(-1)).toBe("Nothing for you to do."); // fix round 1, 5: a result clearing a name ends with a next step
  });
});

// SPEC-undo-29dec §2: moving a Check's bill has no Undo (it would not bring the Check back), so it says how to move it back.
describe("Move on a Check", () => {
  it("ends with the payment page's own step for moving it back, and offers no Undo", async () => {
    const mickey = await named("Mickey");
    const rs = (paise: number) => ({ paise, currency: "INR" as const });
    const paise = 53_000 + randomInt(1000);
    const pay = async (payee: string, paidOn: string) => ok(await books.execute(mickey, { type: "LogExpense", kind: "shop", amount: rs(paise), paidOn, payee, whatFor: "Solder" }));
    await pay("GatewayPay Merchant 78", "2026-11-20");
    const other = (await pay("Duckburg Components", "2026-11-15")).events.find((e) => e.type === "ExpenseLogged") as { expenseId: string };
    const read = { type: "bill" as const, total: rs(paise), billDate: "2026-11-20", vendor: "Sample Tools", platform: null, orderRef: null, expenseId: null };
    const r = ok(await books.execute({ ...mickey, via: "intake" }, { type: "LogDocument", paperlessId: randomInt(10 ** 6, 2 ** 31 - 1), read, billKind: "invoice", billNo: `SI-${randomInt(10 ** 6)}` }));
    const check = r.events.find((e) => e.type === "CheckRaised") as { billId: string };
    const move = { type: "MoveBill", billId: check.billId, toExpenseId: other.expenseId };
    const p = await act(books, mickey, move);
    if (!p.ok || p.state !== "preview" || !p.ask) throw new Error(`expected the question, got ${JSON.stringify(p)}`);
    expect(p.ask.question).toBe("Is Duckburg Components always Sample Tools?"); // a move the Check offered asks too (Q1)
    const done = await act(books, mickey, { ...move, always: false }, p.ask.once, randomUUID());
    if (!done.ok || done.state !== "done") throw new Error(`expected done, got ${JSON.stringify(done)}`);
    const [{ reference }] = await db.select({ reference: expenses.reference }).from(expenses).where(eq(expenses.id, other.expenseId));
    expect(done.lines.map(W.plain).at(-1)).toBe(`To move it back, open ${reference} and use Move to another payment.`);
    expect(done.undo).toBeNull();
  });
});
