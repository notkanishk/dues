import { describe, expect, it, vi } from "vitest";
import type { createIntake, IntakeOutcome } from "./intake";
import { documentNumber, type IntakeJob, INTAKE_QUEUE, NEW_BILL_PRIORITY, resendIntake, runDeadIntakeJob, runIntakeJob, SECRET_HEADER, sendIntake, SWEEP_PRIORITY, sweepSignedOut, webhook } from "./jobs";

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
    return { sent, boss: { createQueue: async () => {}, send: async (name: string, data?: object | null, options?: object) => (sent.push({ name, data, options }), "id") } as never };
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
    expect(await resendIntake(books({ 12: "paperless_unavailable" }), b, 12)).toEqual({ sent: true, message: "Paperless document #12 is sent to Dues again; the worker takes it in shortly." });
    expect(sent).toEqual([{ name: INTAKE_QUEUE, data: { paperlessId: 12, attempt: 1, priority: NEW_BILL_PRIORITY }, options: { singletonKey: "document:12", priority: NEW_BILL_PRIORITY } }]);
  });

  it("refuses, plainly, a document Dues has no note on, sending nothing", async () => {
    const { sent, boss: b } = boss();
    expect(await resendIntake(books({}), b, 99)).toEqual({ sent: false, message: "Dues has no note on Paperless document #99, so nothing was sent. Check the number: it is the one in the admin's item." });
    expect(sent).toEqual([]);
  });

  it("does nothing for a document already taken", async () => {
    const { sent, boss: b } = boss();
    expect(await resendIntake(books({ 12: "Expense ID on the bill isn't one of yours" }, [12]), b, 12)).toEqual({ sent: false, message: "Paperless document #12 is already in Dues, so nothing was sent." });
    expect(sent).toEqual([]);
  });

  it("says so when a job for it already waits: nothing doubled", async () => {
    const { boss: b } = boss(true);
    expect(await resendIntake(books({ 12: "queued" }), b, 12)).toEqual({ sent: false, message: "Paperless document #12 is already waiting to be taken in, so nothing more was sent." });
  });

  it("reads only a whole positive number as the document", () => {
    expect(["12", " 12 "].map(documentNumber)).toEqual([12, 12]);
    expect(["", "0", "-3", "1.5", "12abc", "#12", undefined].map(documentNumber)).toEqual([null, null, null, null, null, null, null]);
  });
});
