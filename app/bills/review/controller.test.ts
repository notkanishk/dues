import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/src/books/core";
import type { ActResult, ReviewCommand } from "@/src/review/bill-review";
import { fixtureReview } from "@/src/review/fixture";
import { canUndo, controller, initial, refusalText, type Store, undoList } from "./controller";
import { primaryInfo } from "./text";
import { historyKey } from "./undo-history";

// Spec test 10, at the controller's seam: the undo dialog opens on what this visit did, changes nothing until
// `undo-last` answers ok, and an open "Page and reader disagree" choice is its newest step.
let n = 0;
async function screen(opts: { hold?: boolean | ReviewCommand["type"] } = {}) {
  const actor: Actor = { claimantId: `ctl-${n++}`, roles: ["claimant"], via: "session" };
  fixtureReview.address?.(actor, { reset: true });
  const batch = await fixtureReview.load(actor);
  let st: Store = initial(batch, null);
  const sent: ReviewCommand[] = [];
  let release: (() => void) | null = null;
  const act = vi.fn(async (cmd: ReviewCommand): Promise<ActResult> => {
    sent.push(cmd);
    if (cmd.type === (opts.hold === true ? "undo-last" : opts.hold)) await new Promise<void>((r) => (release = r));
    return fixtureReview.act(actor, cmd);
  });
  const c = controller(
    () => st,
    (s) => (st = s),
    { act, reload: (v) => fixtureReview.load(actor, v), say: () => {}, phone: () => false, showBill: () => {} },
  );
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { c, get: () => st, sent, act, actor, settle, release: () => release?.() };
}
/** A dialog key, as the undo dialog maps it. */
const key = (k: string, mod: { meta?: boolean; shift?: boolean } = {}) => ({ key: k, metaKey: !!mod.meta, ctrlKey: false, shiftKey: !!mod.shift, onButton: false });

describe("the undo dialog", () => {
  it("with nothing done, opens nothing and says Nothing to undo", async () => {
    const t = await screen();
    t.c.historyOpen();
    expect(t.get().undoDialog).toBeNull();
    expect(t.get().status).toBe("Nothing to undo");
    expect(t.sent).toEqual([]);
  });

  it("opening it sends nothing and changes no Bill", async () => {
    const t = await screen();
    t.c.confirmBill(); // B-431 is clean
    await t.settle();
    const bills = JSON.stringify(t.get().bills);
    const sent = t.sent.length;
    t.c.historyOpen();
    expect(t.get().undoDialog).toMatchObject({ n: 1 });
    expect(t.sent.length).toBe(sent);
    expect(JSON.stringify(t.get().bills)).toBe(bills);
  });

  it("Cmd+Z chooses one further back, Shift+Cmd+Z one nearer; Enter undoes back to the chosen step", async () => {
    const t = await screen();
    t.c.confirmBill(); // B-431
    await t.settle();
    t.c.pick("date", 1); // B-432's date
    await t.settle();
    t.c.historyOpen();
    const press = (k: ReturnType<typeof key>) => {
      const a = historyKey(k, t.get().undoDialog!.n, undoList(t.get()).length);
      if (a === "apply") t.c.historyApply();
      else if (a) t.c.historyChoose(a.choose);
    };
    press(key("z", { meta: true }));
    expect(t.get().undoDialog!.n).toBe(2);
    press(key("z", { meta: true })); // only two steps: stays at two
    expect(t.get().undoDialog!.n).toBe(2);
    press(key("z", { meta: true, shift: true }));
    expect(t.get().undoDialog!.n).toBe(1);
    press(key("z", { meta: true }));
    press(key("Enter"));
    await t.settle();
    expect(t.sent.at(-1)).toEqual({ type: "undo-last", visit: t.get().visit, steps: 2 });
    expect(t.get().undoDialog).toBeNull();
    expect(t.get().status).toBe("Undone: 2 changes");
    expect(t.get().bills.map((b) => b.confirmed)).toEqual([false, false, false, false, false]);
    expect(t.get().bills[1].fields.date.candidates).not.toBeNull();
    expect(canUndo(t.get())).toBe(false);
  });

  it("Esc closes it and sends nothing", async () => {
    const t = await screen();
    t.c.confirmBill();
    await t.settle();
    const sent = t.sent.length;
    t.c.historyOpen();
    t.c.historyClose(); // the dialog's cancel event, which Esc fires
    await t.settle();
    expect(t.get().undoDialog).toBeNull();
    expect(t.sent.length).toBe(sent);
    expect(t.get().bills[0].confirmed).toBe(true);
  });

  it("Enter on a button inside the dialog is the button's, not an undo", () => {
    expect(historyKey({ ...key("Enter"), onButton: true }, 1, 2)).toBeNull();
  });

  it("nothing changes until undo-last answers ok", async () => {
    const t = await screen({ hold: true });
    t.c.confirmBill();
    await t.settle();
    t.c.historyOpen();
    const bills = JSON.stringify(t.get().bills);
    t.c.historyApply();
    await t.settle();
    expect(t.get().busy).toBe(true);
    expect(t.get().undoDialog).not.toBeNull();
    expect(JSON.stringify(t.get().bills)).toBe(bills);
    expect(t.get().steps.length).toBe(1);
    t.release();
    await t.settle();
    await t.settle();
    expect(t.get().bills[0].confirmed).toBe(false);
    expect(t.get().steps.length).toBe(0);
  });

  it("a refused undo closes the dialog, shows the recorded Bill, lets the steps go and says why", async () => {
    const t = await screen();
    t.c.confirmBill(); // B-431
    await t.settle();
    // the Bill changes in another visit, so this visit's step no longer matches it
    const other = await fixtureReview.load(t.actor);
    const b = t.get().bills[0];
    await fixtureReview.act(t.actor, { type: "undo-confirm", ref: b.ref, version: b.version, visit: other.visit });
    t.c.historyOpen();
    t.c.historyApply();
    await t.settle();
    expect(t.get().undoDialog).toBeNull();
    expect(t.get().steps).toEqual([]);
    expect(t.get().status).toBe("This bill changed somewhere else. Check it again.");
    expect(t.get().bills[0].confirmed).toBe(false); // what is recorded
  });
});

describe("the toast's Undo and Undo confirm", () => {
  it("send undo-confirm for their Bill and open no dialog", async () => {
    const t = await screen();
    t.c.confirmBill(); // B-431, the toast names it; the bench moves on to B-432
    await t.settle();
    expect(t.get().toast?.ref).toBe("B-431");
    t.c.undoConfirm(t.get().toast!.ref);
    await t.settle();
    expect(t.sent.at(-1)).toMatchObject({ type: "undo-confirm", ref: "B-431" });
    expect(t.get().undoDialog).toBeNull();
    expect(t.get().bills[0].confirmed).toBe(false);
    t.c.confirmBill(); // B-431 again, then Undo confirm on the bill in view
    await t.settle();
    t.c.openBill(0);
    t.c.undoConfirm();
    await t.settle();
    expect(t.sent.at(-1)).toMatchObject({ type: "undo-confirm", ref: "B-431" });
    expect(t.get().undoDialog).toBeNull();
  });
});

describe("an open Page and reader disagree choice", () => {
  async function disagree() {
    const t = await screen();
    t.c.startLocate("total");
    t.c.finishLocate("total", "4,998.00", { page: 1, rect: [82, 28.5, 4, 2] }); // B-431 read ₹18,643.42
    expect(t.get().pending).not.toBeNull();
    return t;
  }
  it("counts as something to undo, and is the newest step, named and with no change line", async () => {
    const t = await disagree();
    expect(t.get().steps).toEqual([]);
    expect(canUndo(t.get())).toBe(true);
    const list = undoList(t.get());
    expect(list.length).toBe(1);
    expect(list[0]).toEqual({ entry: { kind: "from-page", field: "total", ref: "B-431" }, bills: [] });
    t.c.historyOpen();
    expect(t.get().undoDialog).toMatchObject({ n: 1 });
  });
  it("undoing it alone drops it and sends nothing", async () => {
    const t = await disagree();
    t.c.historyOpen();
    t.c.historyApply();
    await t.settle();
    expect(t.sent).toEqual([]);
    expect(t.get().pending).toBeNull();
    expect(t.get().undoDialog).toBeNull();
    expect(t.get().status).toBe("Undone: total from the page, B-431");
  });
  it("chosen with older steps, undo-last goes with one step fewer", async () => {
    const t = await screen();
    t.c.confirmBill(); // B-431, then on to B-432
    await t.settle();
    t.c.startLocate("total");
    t.c.finishLocate("total", "4,998.00", { page: 1, rect: [69.5, 61.6, 13.5, 3.2] }); // B-432 read ₹2,360.00
    expect(t.get().pending).not.toBeNull();
    expect(undoList(t.get()).map((s) => s.entry.kind)).toEqual(["bill-confirm", "from-page"]);
    t.c.historyOpen();
    t.c.historyChoose(2);
    t.c.historyApply();
    await t.settle();
    expect(t.sent.at(-1)).toMatchObject({ type: "undo-last", steps: 1 });
    expect(t.get().pending).toBeNull();
    expect(t.get().status).toBe("Undone: 2 changes");
    expect(t.get().bills[0].confirmed).toBe(false);
  });
});

describe("typed input runs the page's validators", () => {
  it("a typed GSTIN that is not one is refused, not saved as differing", async () => {
    const t = await screen();
    t.c.startEdit("gstin");
    t.c.commitEdit("gstin", "NOT-A-GSTIN");
    await t.settle();
    expect(t.sent).toEqual([]);
    expect(t.get().status).toBe("That isn’t a GSTIN");
    expect(t.get().editing).toBe("gstin");
    expect(t.get().editError).toBe("That isn’t a GSTIN");
  });
  it("only a refused value is the editor's error; a stale or failed save is not", async () => {
    const t = await screen();
    t.c.startEdit("billNo");
    t.act.mockResolvedValueOnce({ ok: false, refusal: { why: "stale" }, bills: [] });
    t.c.commitEdit("billNo", "INV-9");
    await t.settle();
    expect(t.get().status).toBe("This bill changed somewhere else. Check it again.");
    expect(t.get().editError).toBe("");
    t.act.mockResolvedValueOnce({ ok: false, refusal: { why: "invalid", field: "billNo", what: "value" }, bills: [] });
    t.c.commitEdit("billNo", "INV-9");
    await t.settle();
    expect(t.get().editError).toBe("Nothing there");
    t.c.cancelEdit();
    expect(t.get().editError).toBe("");
  });
  it("a refused action is not called a bad value", async () => {
    const t = await screen();
    t.c.startLocate("total");
    t.c.finishLocate("total", null, { page: 9, rect: [10, 10, 10, 3] }); // B-431 has no page 9
    await t.settle();
    expect(t.sent.at(-1)?.type).toBe("mark");
    expect(t.get().status).toBe("Can’t do that to the total");
  });
});

describe("undoing only the open choice, from another bill", () => {
  it("goes back to its bill and drops the choice, its toast and nothing else", async () => {
    const t = await screen();
    t.c.startLocate("total");
    t.c.finishLocate("total", "4,998.00", { page: 1, rect: [82, 28.5, 4, 2] }); // B-431
    t.c.go(1); // to B-432, the choice stays open on B-431
    expect(t.get().idx).toBe(1);
    expect(t.get().pending?.ref).toBe("B-431");
    t.c.emit({ toast: { text: "Confirmed B-431", t: 1, ref: "B-431" } });
    t.c.historyOpen();
    t.c.historyApply();
    await t.settle();
    expect(t.sent).toEqual([]);
    expect(t.get().idx).toBe(0);
    expect(t.get().pending).toBeNull();
    expect(t.get().toast).toBeNull();
    expect(t.get().status).toBe("Undone: total from the page, B-431");
  });
  it("keeps another bill's toast", async () => {
    const t = await screen();
    t.c.startLocate("total");
    t.c.finishLocate("total", "4,998.00", { page: 1, rect: [82, 28.5, 4, 2] }); // B-431
    t.c.go(1);
    t.c.emit({ toast: { text: "Confirmed B-433", t: 1, ref: "B-433" } });
    t.c.historyOpen();
    t.c.historyApply();
    expect(t.get().idx).toBe(0);
    expect(t.get().toast?.ref).toBe("B-433");
  });
  it("after a reload that lost its bill, only drops the choice and stays put", async () => {
    const t = await screen();
    t.c.startLocate("total");
    t.c.finishLocate("total", "4,998.00", { page: 1, rect: [82, 28.5, 4, 2] }); // B-431
    t.c.go(1);
    t.c.emit({ bills: t.get().bills.filter((b) => b.ref !== "B-431"), idx: 1 }); // on B-433
    t.c.historyOpen();
    t.c.historyApply();
    expect(t.get().idx).toBe(1);
    expect(t.get().pending).toBeNull();
    expect(t.get().undoDialog).toBeNull();
  });
  it("a refused undo also drops the open choice", async () => {
    const t = await screen();
    t.c.confirmBill(); // B-431
    await t.settle();
    t.c.startLocate("total");
    t.c.finishLocate("total", "4,998.00", { page: 1, rect: [69.5, 61.6, 13.5, 3.2] }); // B-432
    const other = await fixtureReview.load(t.actor);
    const b = t.get().bills[0];
    await fixtureReview.act(t.actor, { type: "undo-confirm", ref: b.ref, version: b.version, visit: other.visit });
    t.c.historyOpen();
    t.c.historyChoose(2);
    t.c.historyApply();
    await t.settle();
    expect(t.get().status).toBe("This bill changed somewhere else. Check it again.");
    expect(t.get().pending).toBeNull();
  });
});

describe("the editor's error does not outlive its field", () => {
  it("a refused value in one field is gone once another field is opened, pointed at or the edit moves on", async () => {
    const t = await screen();
    t.c.startEdit("gstin");
    t.c.commitEdit("gstin", "NOT-A-GSTIN");
    expect(t.get().editError).toBe("That isn’t a GSTIN");
    t.c.startLocate("billNo");
    expect(t.get().editError).toBe("");
    t.c.startEdit("gstin");
    t.c.commitEdit("gstin", "NOT-A-GSTIN");
    t.c.setFocus("billNo");
    expect(t.get().editError).toBe("");
    t.c.startEdit("gstin");
    t.c.commitEdit("gstin", "NOT-A-GSTIN");
    t.c.startEdit("billNo");
    expect(t.get().editError).toBe("");
  });
});

describe("starting an edit", () => {
  it("clears an old status, so a refusal shown beside the editor is always this edit's", async () => {
    const t = await screen();
    t.c.skip();
    expect(t.get().status).not.toBe("");
    t.c.startEdit("billNo");
    expect(t.get().status).toBe("");
  });
});

describe("the Bill limit, crossed by an answer (12 Dec)", () => {
  it("says the Total is now, or no longer, over it, after anything else it says; nothing while typing", async () => {
    const { heard } = await import("./controller");
    const t = await screen();
    t.c.startEdit("total"); // B-431, ₹18,643.42: over
    let seen = heard({}, t.get()).seen;
    t.c.commitEdit("total", "9,000.00");
    await t.settle();
    let h = heard(seen, t.get());
    expect(h.text).toMatch(/Total is no longer over ₹10,000\.00$/);
    seen = h.seen;
    t.c.startEdit("total");
    t.c.commitEdit("total", "10,000.00"); // exactly the limit: not over, no crossing
    await t.settle();
    h = heard(seen, t.get());
    expect(h.text).not.toMatch(/over ₹10,000/);
    seen = h.seen;
    t.c.startEdit("total");
    t.c.commitEdit("total", "10,000.01");
    await t.settle();
    h = heard(seen, t.get());
    expect(h.text).toMatch(/Total is now over ₹10,000\.00$/);
    expect(heard(h.seen, t.get()).text).toBe(""); // said once
  });

  it("judges the Bill the answer changed: undo-last back on another Bill says it is no longer over", async () => {
    const { heard } = await import("./controller");
    const t = await screen();
    t.c.go(1); // B-432, under
    t.c.startEdit("total");
    t.c.commitEdit("total", "12,000.00");
    await t.settle();
    t.c.go(1); // B-433
    const seen = heard({}, t.get()).seen;
    t.c.historyOpen();
    t.c.historyApply();
    await t.settle();
    expect(t.get().bills[t.get().idx].ref).toBe("B-432");
    expect(heard(seen, t.get()).text).toMatch(/^Undone: [^]*Bill B-432, [^]*Total is no longer over ₹10,000\.00$/);
  });
  it("judges the Bill the answer changed, even after moving on while it was sent", async () => {
    const { heard } = await import("./controller");
    const t = await screen({ hold: "set" });
    t.c.startEdit("total"); // B-431, over
    t.c.commitEdit("total", "9,000.00");
    t.c.go(1);
    const seen = heard({}, t.get()).seen;
    t.release();
    await t.settle();
    expect(heard(seen, t.get()).text).toBe("B-431's total is no longer over ₹10,000.00");
  });
  it("names a Bill that crossed when it is not the one on screen, both ways", async () => {
    const { heard } = await import("./controller");
    const t = await screen({ hold: "set" });
    t.c.go(1); // B-432, under
    t.c.startEdit("total");
    t.c.commitEdit("total", "12,000.00");
    t.c.go(1);
    let seen = heard({}, t.get()).seen;
    t.release();
    await t.settle();
    let h = heard(seen, t.get());
    expect(h.text).toBe("B-432's total is now over ₹10,000.00");
    seen = h.seen;
    expect(heard(seen, t.get()).text).toBe(""); // said once
  });
  it("several Bills crossing at once are said in one line, batch order, by direction", async () => {
    const { heard } = await import("./controller");
    const t = await screen();
    t.c.go(1); // B-432, under
    t.c.startEdit("total");
    t.c.commitEdit("total", "12,000.00");
    await t.settle();
    t.c.go(1); // B-433, under
    t.c.startEdit("total");
    t.c.commitEdit("total", "13,000.00");
    await t.settle();
    t.c.go(1);
    const seen = heard({}, t.get()).seen;
    t.c.historyOpen();
    t.c.historyChoose(2);
    t.c.historyApply();
    await t.settle();
    expect(heard(seen, t.get()).text).toMatch(/2 bills are no longer over ₹10,000\.00: B-432, B-433$/);
  });
  it("the several-Bills line counts each direction, singular or plural", async () => {
    const W = await import("./words");
    expect(W.LIMIT_WORDS.crossedN([["B-431", "B-433"], ["B-434"]], "₹10,000.00")).toBe(
      "2 bills are now over ₹10,000.00: B-431, B-433. 1 bill is no longer over ₹10,000.00: B-434",
    );
    expect(W.LIMIT_WORDS.crossedN([[], ["B-432", "B-433"]], "₹10,000.00")).toBe("2 bills are no longer over ₹10,000.00: B-432, B-433");
  });
  it("arriving at the Bill that crossed over says it once, in the arrival", async () => {
    const { heard } = await import("./controller");
    const t = await screen();
    t.c.startEdit("total"); // B-431, over
    t.c.commitEdit("total", "9,000.00");
    await t.settle();
    t.c.go(1);
    const seen = heard({}, t.get()).seen;
    t.c.historyOpen();
    t.c.historyApply(); // undo-last: back to B-431, over again
    await t.settle();
    const text = heard(seen, t.get()).text;
    expect(text).toMatch(/Bill B-431, [^]*, over ₹10,000\.00$/);
    expect(text).not.toMatch(/Total is now over/);
  });
});

describe("S4: paid more than the bill", () => {
  /** B-433 (paid ₹30.00 more), its total and date confirmed: only the reason is left. */
  async function onB433() {
    const t = await screen();
    t.c.openBill(2);
    t.c.confirmField("total", 0);
    await t.settle();
    t.c.confirmField("date", 0);
    await t.settle();
    return t;
  }
  it("Enter puts the caret in the field and sends nothing; an empty answer sends nothing", async () => {
    const t = await onB433();
    const sent = t.sent.length;
    expect(t.get().focus).toBe("total");
    t.c.doPrimary();
    expect(t.get().reason).toBe("why");
    t.c.saveReason("   ");
    t.c.saveReason("");
    await t.settle();
    expect(t.sent.length).toBe(sent);
  });
  it("a saved reason goes to the seam trimmed; the stop clears, focus goes to the primary; the toast names the claim", async () => {
    const t = await onB433();
    t.c.saveReason("  Photocopies added at the counter ");
    await t.settle();
    expect(t.sent.at(-1)).toMatchObject({ type: "reason", ref: "B-433", reason: "Photocopies added at the counter" });
    expect(t.get().focus).toBe("confirm");
    t.c.saveReason("Photocopies added at the counter"); // the same answer again: nothing to send
    await t.settle();
    expect(t.sent.at(-1)?.type).toBe("reason");
    const n = t.sent.length;
    t.c.doPrimary();
    await t.settle();
    expect(t.sent.length).toBe(n + 1);
    expect(t.get().toast?.text).toBe("Confirmed B-433 · claim ₹1,180.00");
  });
  it("test 8: a confirm the seam refuses for no reason says so on the status line", async () => {
    const t = await onB433();
    // the screen believes a reason is saved; the seam has none
    t.c.emit({ bills: t.get().bills.map((b) => (b.ref === "B-433" ? { ...b, reason: "Photocopies" } : b)) });
    t.c.confirmBill();
    await t.settle();
    expect(t.sent.at(-1)?.type).toBe("confirm-bill");
    expect(t.get().status).toBe("Say why you paid more first.");
    expect(t.get().focus).toBe("total");
  });
});

// Round 2 (23 Dec): Home's preview path on the review screen. A command whose preview lists other changes waits under
// its action for Go ahead; Cancel and Esc run nothing; the result lists the same changes in the past tense.
describe("This also happens", () => {
  const also = [["E-1 waits for ", { a: "₹300.00" }, " less."]] as const;
  async function asking() {
    const actor: Actor = { claimantId: `ask-${n++}`, roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    let st: Store = initial(await fixtureReview.load(actor), null);
    const calls: [ReviewCommand, string | undefined][] = [];
    const said: string[] = [];
    const act = async (cmd: ReviewCommand, fp?: string): Promise<ActResult> => {
      calls.push([cmd, fp]);
      if (fp !== "fp-1") return { ok: true, preview: { lines: also, fingerprint: "fp-1" }, bills: [] };
      const r = await fixtureReview.act(actor, cmd);
      return r.ok ? { ...r, lines: [["E-1 now waits for ", { a: "₹300.00" }, " less."]] } : r;
    };
    const c = controller(() => st, (s) => (st = s), { act, reload: (v) => fixtureReview.load(actor, v), say: (t) => said.push(t), phone: () => false, showBill: () => {} });
    c.startEdit("total");
    c.commitEdit("total", "15,000.00");
    await new Promise((r) => setTimeout(r, 0));
    return { c, get: () => st, calls, said };
  }
  it("opens under the field that asked, runs nothing, and blocks every other command until answered", async () => {
    const t = await asking();
    expect(t.get().asking).toMatchObject({ field: "total", lines: also, fingerprint: "fp-1" });
    expect(t.get().editing).toBe("total"); // the editor stays, read-only, under the block
    expect(t.said.at(-1)).toBe("This also happens: E-1 waits for ₹300.00 less.");
    t.c.confirmBill();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.calls).toHaveLength(1);
  });
  it("Go ahead sends the same command with the preview's fingerprint; the status then says what else changed", async () => {
    const t = await asking();
    t.c.goAhead();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.calls.map(([c, fp]) => [c.type, fp])).toEqual([["set", undefined], ["set", "fp-1"]]);
    expect(t.get().asking).toBeNull();
    expect(t.get().status).toMatch(/E-1 now waits for ₹300\.00 less\.$/);
  });
  it("an undo asks the same way; its status and what else changed are two sentences", async () => {
    const t = await asking();
    t.c.goAhead();
    await new Promise((r) => setTimeout(r, 0));
    t.c.historyOpen();
    t.c.historyApply();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.get().asking?.fingerprint).toBe("fp-1");
    t.c.goAhead();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.get().status).toMatch(/^Undone: [^]*\S\. E-1 now waits for ₹300\.00 less\.$/);
    expect(t.get().status).not.toMatch(/\.\./);
  });
  it("Cancel runs nothing and gives focus back to the editor that asked", async () => {
    const t = await asking();
    t.c.cancelAsk();
    expect([t.get().asking, t.get().reason, t.get().editing, t.calls.length]).toEqual([null, "ask-back", "total", 1]);
  });
});

describe("brief 28 Dec: keep a value, and a newer file", () => {
  /** A screen over the fixture's first bill, its answers given here. */
  async function over(answer: (cmd: ReviewCommand) => ActResult, patch: Record<string, unknown> = {}) {
    const actor: Actor = { claimantId: `ctl-n-${n++}`, roles: ["claimant"], via: "session" };
    fixtureReview.address?.(actor, { reset: true });
    const batch = await fixtureReview.load(actor);
    const bills = batch.bills.map((b, i) => (i === 0 ? { ...b, ...patch } : b));
    let st: Store = initial({ ...batch, bills }, bills[0].ref);
    const sent: ReviewCommand[] = [];
    const c = controller(() => st, (s) => (st = s), { act: async (cmd) => (sent.push(cmd), answer(cmd)), reload: async () => batch, say: () => {}, phone: () => false, showBill: () => {} });
    return { c, get: () => st, sent, bills };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("Keep sends keep-value and says what was kept, in the past, ending with what to do", async () => {
    const t = await over(() => ({ ok: true, bills: [] }));
    const b = t.bills[0];
    const f = { ...b.fields, billNo: { ...b.fields.billNo, value: "DC/26-27/01848", differs: true } };
    t.get().bills[0] = { ...b, fields: f };
    t.c.keepValue();
    await settle();
    expect(t.sent.map((x) => x.type)).toEqual(["keep-value"]);
    expect(t.get().status).toBe("Kept DC/26-27/01848 as the bill number. Nothing for you to do.");
  });

  it("a confirmed bill with a newer file is not done; Use and Keep send theirs and say the result; Books' refusal is said in its words", async () => {
    const newer = { title: "t", text: "x", use: "Use the newer file", keep: "Keep the first file", pages: null };
    const all = (await fixtureReview.load({ claimantId: `ctl-all-${n++}`, roles: ["claimant"], via: "session" })).bills;
    expect(initial({ visit: "v", bills: all.map((b) => ({ ...b, confirmed: true, newer })) }, null).done).toBe(false);
    const t = await over((cmd) => (cmd.type === "use-newer" ? { ok: false, refusal: { why: "newer-file", because: "locked" }, bills: [] } : { ok: true, bills: [] }), { newer });
    t.c.useNewer();
    await settle();
    expect(t.get().status).toBe("This bill is on a claim you’ve sent, so the first file stays on it. To use the newer file, take that claim back first.");
    t.c.keepFirst();
    await settle();
    expect(t.sent.map((x) => x.type)).toEqual(["use-newer", "keep-first"]);
    expect(t.get().status).toBe(`Kept the first file for ${t.bills[0].ref}. Nothing for you to do.`);
    const u = await over(() => ({ ok: true, bills: [] }), { newer });
    u.c.useNewer();
    await settle();
    expect(u.get().status).toBe(`Chose the newer file for ${u.bills[0].ref}. Dues is reading it; check this bill again once it’s read.`);
  });

  // ---- fix round 2 (28 Dec) ----
  const newer = { title: "t", text: "x", use: "Use the newer file", keep: "Keep the first file", pages: null };

  it("a confirmed bill with a newer file: the primary points at the choice, never Next bill, and sends nothing", async () => {
    const t = await over(() => ({ ok: true, bills: [] }), { confirmed: true, newer });
    const b = t.get().bills[0];
    expect(primaryInfo(b, { bills: t.get().bills }, { focus: "confirm", locating: null, done: false }).label).toBe("Choose which file to use");
    t.c.doPrimary();
    expect([t.get().idx, t.get().reason, t.sent]).toEqual([0, "newer", []]);
  });

  it("no field to name: one line for the bill, and Keep says the bill's values were kept, never fields nobody touched", async () => {
    const t = await over(() => ({ ok: true, bills: [] }), { differs: true });
    t.c.keepValue();
    await settle();
    expect(t.sent.map((x) => x.type)).toEqual(["keep-value"]);
    expect(t.get().status).toBe(`Kept the values of ${t.bills[0].ref}. Nothing for you to do.`);
  });

  it("after Keep or a file choice, that bill's earlier steps and its toast's Undo are gone; another bill's stay", async () => {
    for (const run of [(c: Awaited<ReturnType<typeof over>>["c"]) => c.keepValue(), (c: Awaited<ReturnType<typeof over>>["c"]) => c.useNewer(), (c: Awaited<ReturnType<typeof over>>["c"]) => c.keepFirst()]) {
      const t = await over(() => ({ ok: true, bills: [] }), { differs: true, newer });
      const [a, b] = t.bills;
      const step = (ref: string) => ({ entry: { kind: "edit" as const, field: "total" as const, ref }, bills: [] });
      Object.assign(t.get(), { steps: [step(a.ref), step(b.ref), step(a.ref)], toast: { text: "x", t: 1, ref: a.ref } });
      run(t.c);
      await settle();
      expect([t.get().steps.map((s) => s.entry.ref), t.get().toast]).toEqual([[b.ref], null]);
    }
  });

  it("a file choice already made: said in newer-file words", () => {
    expect(refusalText({ why: "newer-file", because: "chosen" })).toBe("The file for this bill was already chosen. Nothing for you to do.");
  });
});
