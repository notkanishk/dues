import { describe, expect, it, vi } from "vitest";
import type { createIntake, IntakeOutcome } from "./intake";
import { documentNumber, INBOX_WINDOW_MS, type IntakeJob, INTAKE_QUEUE, NEW_BILL_PRIORITY, resendIntake, runDeadIntakeJob, runIntakeJob, SECRET_HEADER, sendIntake, SWEEP_PRIORITY, sweepInbox, sweepSignedOut, webhook } from "./jobs";

// The paperless webhook and the intake job (task 3.8; PR #56 "What 3.7 must wire"). No database: fakes only.

const SECRET = "a-test-secret-not-a-real-one";
const post = (body: unknown, secret: string | null = SECRET) =>
  new Request("http://dues.test/api/paperless/webhook", {
    method: "POST",
    headers: secret === null ? {} : { [SECRET_HEADER]: secret },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const recorder = () => {
  const queued: number[] = [];
  return { queued, enqueue: async (id: number) => void queued.push(id) };
};

describe("paperless webhook", () => {
  it("queues the document named by id or by its URL, and answers 202", async () => {
    const { queued, enqueue } = recorder();
    expect((await webhook(post({ document_id: 42 }), SECRET, enqueue)).status).toBe(202);
    expect((await webhook(post({ doc_url: "https://paperless.example.org/documents/43/" }), SECRET, enqueue)).status).toBe(202);
    expect((await webhook(post({ doc_id: "44" }), SECRET, enqueue)).status).toBe(202);
    expect(queued).toEqual([42, 43, 44]);
  });

  it("refuses a wrong or missing secret, and everything while no secret is set, queuing nothing", async () => {
    const { queued, enqueue } = recorder();
    expect((await webhook(post({ document_id: 42 }, "wrong"), SECRET, enqueue)).status).toBe(401);
    expect((await webhook(post({ document_id: 42 }, null), SECRET, enqueue)).status).toBe(401);
    expect((await webhook(post({ document_id: 42 }), undefined, enqueue)).status).toBe(503);
    expect(queued).toEqual([]);
  });

  it("trusts nothing but a positive whole id", async () => {
    const { queued, enqueue } = recorder();
    for (const body of ["not json", { document_id: -1 }, { document_id: 1.5 }, { doc_url: "https://x/documents/abc/" }, { title: "Invoice" }])
      expect((await webhook(post(body), SECRET, enqueue)).status).toBe(400);
    expect(queued).toEqual([]);
  });
});

describe("intake job", () => {
  const boss = () => {
    const sent: { name: string; data: unknown; options: unknown }[] = [];
    return { sent, boss: { createQueue: async () => {}, findJobs: async () => [], send: async (name: string, data?: object | null, options?: object) => (sent.push({ name, data, options }), "id") } as never };
  };
  const intakeAnswering = (outcome: IntakeOutcome | Error) =>
    ({ handleDocument: async () => (outcome instanceof Error ? Promise.reject(outcome) : outcome) }) as unknown as ReturnType<typeof createIntake>;

  it("a retry is the next attempt, queued after the reader's delay, under the document's key", async () => {
    const { sent, boss: b } = boss();
    await runIntakeJob(intakeAnswering({ kind: "retry", afterMs: 120_000, attempt: 2, outages: 0 }), b, { paperlessId: 7, attempt: 1 });
    expect(sent).toEqual([{ name: INTAKE_QUEUE, data: { paperlessId: 7, attempt: 2, outages: 0 }, options: { startAfter: 120, singletonKey: "document:7" } }]);
  });

  it("a new bill's retry keeps its priority over the sweep", async () => {
    const { sent, boss: b } = boss();
    await sendIntake(b, 7);
    const first = sent[0]!.data as IntakeJob;
    await runIntakeJob(intakeAnswering({ kind: "retry", afterMs: 120_000, attempt: 2, outages: 0 }), b, first);
    expect(sent[1]).toEqual({ name: INTAKE_QUEUE, data: { paperlessId: 7, attempt: 2, outages: 0, priority: NEW_BILL_PRIORITY }, options: { startAfter: 120, singletonKey: "document:7", priority: NEW_BILL_PRIORITY } });
  });

  it("a deferral (the reader signed out) queues nothing: the sweep at the next sign-in reads it", async () => {
    const { sent, boss: b } = boss();
    await runIntakeJob(intakeAnswering({ kind: "deferred", reason: "signed_out" }), b, { paperlessId: 7, attempt: 3, outages: 2 });
    expect(sent).toEqual([]);
  });

  it("the sweep clears the signed-out mark, then queues each waiting document once, below new bills", async () => {
    const { sent, boss: b } = boss();
    const calls: string[] = [];
    await sweepSignedOut({ setReaderSignedOut: async (on) => void calls.push(`signedOut:${on}`), queueAwaitingReader: async () => (calls.push("queue"), [7, 9]) }, b);
    expect(calls).toEqual(["signedOut:false", "queue"]);
    expect(sent).toEqual([7, 9].map((paperlessId) => ({ name: INTAKE_QUEUE, data: { paperlessId, attempt: 1, priority: SWEEP_PRIORITY }, options: { singletonKey: `document:${paperlessId}`, priority: SWEEP_PRIORITY } })));
  });

  it("a new document (the webhook's) outranks the sweep", async () => {
    const { sent, boss: b } = boss();
    await sendIntake(b, 11);
    expect(sent).toEqual([{ name: INTAKE_QUEUE, data: { paperlessId: 11, attempt: 1, priority: NEW_BILL_PRIORITY }, options: { singletonKey: "document:11", priority: NEW_BILL_PRIORITY } }]);
    expect(NEW_BILL_PRIORITY).toBeGreaterThan(SWEEP_PRIORITY);
  });

  it("a throw reaches pg-boss and queues no next attempt", async () => {
    const { sent, boss: b } = boss();
    await expect(runIntakeJob(intakeAnswering(new Error("paperless refused")), b, { paperlessId: 7, attempt: 1 })).rejects.toThrow("paperless refused");
    expect(sent).toEqual([]);
  });

  it("a document taken queues nothing more", async () => {
    const { sent, boss: b } = boss();
    await runIntakeJob(intakeAnswering({ kind: "logged", events: [] }), b, { paperlessId: 7, attempt: 1 });
    expect(sent).toEqual([]);
  });

  it("a job pg-boss gave up on is left for an admin, never dropped, and logged with the document's number and the error's kind only", async () => {
    const noted: [number, string][] = [];
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // A database error's message carries the bill's values: it must never reach the log.
      const sourceOutput = { name: "DrizzleQueryError", message: "Failed query: insert …\nparams: Mickey Mouse,2100.00", stack: "Error: at take (intake.ts:1)" };
      await runDeadIntakeJob({ documentNotTaken: async (id, reason) => void noted.push([id, reason]) }, { data: { paperlessId: 7, attempt: 1 }, sourceOutput });
      await runDeadIntakeJob({ documentNotTaken: async (id, reason) => void noted.push([id, reason]) }, { data: { paperlessId: 8, attempt: 1 }, sourceOutput: null });
      expect(logged.mock.calls).toEqual([
        ["intake: document 7 failed past its retries; an admin sees it. Error kind: DrizzleQueryError"],
        ["intake: document 8 failed past its retries; an admin sees it. Error kind: none recorded"],
      ]);
    } finally {
      logged.mockRestore();
    }
    expect(noted).toEqual([[7, "failed"], [8, "failed"]]);
  });
});

describe("intake-resend: an operator sends a document Dues could not take to Intake again", () => {
  const boss = (waiting = false) => {
    const sent: { name: string; data: unknown; options: unknown }[] = [];
    return { sent, boss: { createQueue: async () => {}, send: async (name: string, data?: object | null, options?: object) => (sent.push({ name, data, options }), waiting ? null : "id") } as never };
  };
  const books = (notes: Record<number, string>, taken: number[] = []) => ({
    documentTaken: async (id: number) => taken.includes(id),
    documentProblem: async (id: number) => notes[id] ?? null,
  });

  it("sends a noted document's first job, as the webhook would", async () => {
    const { sent, boss: b } = boss();
    expect(await resendIntake(books({ 12: "paperless_unavailable" }), b, 12)).toEqual({ sent: true, message: "Paperless document #12 is sent to Dues again; the worker adds it shortly." });
    expect(sent).toEqual([{ name: INTAKE_QUEUE, data: { paperlessId: 12, attempt: 1, priority: NEW_BILL_PRIORITY }, options: { singletonKey: "document:12", priority: NEW_BILL_PRIORITY } }]);
  });

  it("refuses, plainly, a document Dues has no note on, sending nothing", async () => {
    const { sent, boss: b } = boss();
    expect(await resendIntake(books({}), b, 99)).toEqual({ sent: false, message: "Dues has no note on Paperless document #99, so nothing was sent. Check the number: it is the one in the admin's item." });
    expect(sent).toEqual([]);
  });

  it("does nothing for a document already taken", async () => {
    const { sent, boss: b } = boss();
    expect(await resendIntake(books({ 12: "Expense ID on the bill isn't one of yours" }, [12]), b, 12)).toEqual({ sent: false, taken: true, message: "Paperless document #12 is already in Dues, so nothing was sent." });
    expect(sent).toEqual([]);
  });

  it("says so when a job for it already waits: nothing doubled", async () => {
    const { boss: b } = boss(true);
    expect(await resendIntake(books({ 12: "queued" }), b, 12)).toEqual({ sent: false, message: "Paperless document #12 is already being added, so nothing more was sent." });
  });

  it("reads only a whole positive number as the document", () => {
    expect(["12", " 12 "].map(documentNumber)).toEqual([12, 12]);
    expect(["", "0", "-3", "1.5", "12abc", "#12", undefined].map(documentNumber)).toEqual([null, null, null, null, null, null, null]);
  });
});

describe("inbox sweep: a document a lost webhook left in paperless's Inbox (design §11)", () => {
  const now = new Date("2026-12-28T10:00:00.000Z");
  const boss = () => {
    const sent: { name: string; data: unknown; options: unknown }[] = [];
    return { sent, boss: { createQueue: async () => {}, findJobs: async () => [], send: async (name: string, data?: object | null, options?: object) => (sent.push({ name, data, options }), "id") } as never };
  };
  // paperless's Inbox: each document by when it was added; listInbox gives those added between its two moments.
  const inbox = (added: Record<number, string>) => ({
    listInbox: async (after: Date, before: Date) => ({
      status: "ok" as const,
      value: Object.entries(added).filter(([, at]) => (!after || new Date(at) > after) && new Date(at) < before).map(([id]) => Number(id)),
    }),
  });
  const books = (notes: Record<number, string> = {}, taken: number[] = []) => ({
    documentTaken: async (id: number) => taken.includes(id),
    documentProblem: async (id: number) => notes[id] ?? null,
  });
  const job = (paperlessId: number) => ({ name: INTAKE_QUEUE, data: { paperlessId, attempt: 1, priority: SWEEP_PRIORITY }, options: { singletonKey: `document:${paperlessId}`, priority: SWEEP_PRIORITY } });

  it("sends a document older than the window as a first job, below new bills; one inside the window waits for its webhook", async () => {
    const { sent, boss: b } = boss();
    const before = new Date(now.getTime() - INBOX_WINDOW_MS - 1000).toISOString();
    const inside = new Date(now.getTime() - INBOX_WINDOW_MS + 1000).toISOString();
    await sweepInbox(inbox({ 21: before, 22: inside }), books(), b, () => now);
    expect(sent).toEqual([job(21)]);
  });

  it("never sends a document added before the window's start (3 days ago): the first sweep is no backlog", async () => {
    const { sent, boss: b } = boss();
    const old = new Date(now.getTime() - 3 * 24 * 3600_000).toISOString();
    const recent = new Date(now.getTime() - 3 * 3600_000).toISOString();
    await sweepInbox(inbox({ 41: old, 42: recent }), books(), b, () => now);
    expect(sent).toEqual([job(42)]);
  });

  it("skips a document Dues has taken (a bill waiting in the Inbox until it is ready) or has a note on (an admin's Send again)", async () => {
    const { sent, boss: b } = boss();
    const old = "2026-12-27T00:00:00.000Z";
    await sweepInbox(inbox({ 31: old, 32: old, 33: old }), books({ 32: "unknown_owner" }, [31]), b, () => now);
    expect(sent).toEqual([job(33)]);
  });

  it("paperless unavailable: nothing sent, and the next sweep tries again", async () => {
    const { sent, boss: b } = boss();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await sweepInbox({ listInbox: async () => ({ status: "unavailable" as const, reason: "network" as const }) }, books(), b, () => now);
      expect(warned).toHaveBeenCalledWith("intake: inbox sweep skipped, paperless unavailable");
    } finally {
      warned.mockRestore();
    }
    expect(sent).toEqual([]);
  });

  it("paperless answers in a shape Dues does not know: the log says what it was", async () => {
    const { sent, boss: b } = boss();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await sweepInbox({ listInbox: async () => ({ status: "contract_mismatch" as const, detail: "over 100000 inbox documents" }) }, books(), b, () => now);
      expect(warned).toHaveBeenCalledWith("intake: inbox sweep skipped, paperless contract_mismatch: over 100000 inbox documents");
    } finally {
      warned.mockRestore();
    }
    expect(sent).toEqual([]);
  });
});
