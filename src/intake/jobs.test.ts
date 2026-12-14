import { describe, expect, it } from "vitest";
import type { createIntake, IntakeOutcome } from "./intake";
import { type IntakeJob, INTAKE_QUEUE, NEW_BILL_PRIORITY, runDeadIntakeJob, runIntakeJob, SECRET_HEADER, sendIntake, SWEEP_PRIORITY, sweepSignedOut, webhook } from "./jobs";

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

  it("a job pg-boss gave up on is left for an admin, never dropped", async () => {
    const noted: [number, string][] = [];
    await runDeadIntakeJob({ documentNotTaken: async (id: number, reason: string) => void noted.push([id, reason]) }, { paperlessId: 7, attempt: 1 });
    expect(noted).toEqual([[7, "failed"]]);
  });
});
