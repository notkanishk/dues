import { createServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture, fixtureServer, library, list, type Seen, servers } from "@/test/paperless-fake";
import { MAX_BYTES } from "../reading/page-text";
import { API_VERSION, paperlessHttp, type PaperlessHttpConfig } from "./http";

// The Paperless HTTP Adapter against a local Bun server replaying recorded-shape paperless-ngx 3.x responses
// (API version 10) from test/fixtures/paperless. Fictional documents; people are cartoon characters. No network.

const TOKEN = "test-token-not-real-0001";
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
  vi.restoreAllMocks();
});

const adapter = (url: string, more: Partial<PaperlessHttpConfig> = {}) =>
  paperlessHttp({ baseUrl: url, token: TOKEN, allowInsecureLocal: true, timeoutMs: 1_000, ...more });

describe("every call", () => {
  it("sends the token and pins API version 10 in the Accept header", async () => {
    const { url, seen } = fixtureServer(library);
    await adapter(url).getDocument(101);
    expect(API_VERSION).toBe(10);
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) {
      expect(s.headers.get("authorization")).toBe(`Token ${TOKEN}`);
      expect(s.headers.get("accept")).toBe("application/json; version=10");
    }
  });

  it.each([
    [404, "not_found"],
    [401, "refused"],
    [403, "refused"],
    [500, "unavailable"],
    [502, "unavailable"],
    [503, "unavailable"],
    [429, "unavailable"],
    [406, "contract_mismatch"],
    [400, "contract_mismatch"],
  ])("answers HTTP %i as %s, never throwing", async (status, expected) => {
    const { url } = fixtureServer({ "GET /api/documents/101/": { status, json: { detail: "Invalid token." } } });
    expect(await adapter(url).getDocument(101)).toMatchObject({ status: expected });
  });

  it("answers a body that does not parse as contract_mismatch", async () => {
    const { url } = fixtureServer({
      "GET /api/documents/101/": { body: "<html>Bad Gateway</html>", headers: { "content-type": "text/html" } },
    });
    expect(await adapter(url).getDocument(101)).toMatchObject({ status: "contract_mismatch" });
    const missing = { ...fixture("document-101"), mime_type: undefined };
    const s2 = fixtureServer({ ...library, "GET /api/documents/101/": { json: missing } });
    expect(await adapter(s2.url).getDocument(101)).toMatchObject({ status: "contract_mismatch" });
  });

  it("answers a slow server as unavailable: timeout", async () => {
    const { url } = fixtureServer({ "GET /api/documents/101/": { fixture: "document-101", delayMs: 300 } });
    expect(await adapter(url, { timeoutMs: 50 }).getDocument(101)).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("answers a closed port as unavailable: network", async () => {
    const { url } = fixtureServer({});
    servers.pop()!.stop(true);
    expect(await adapter(url).getDocument(101)).toEqual({ status: "unavailable", reason: "network" });
  });

  it("never follows a redirect, so the token never reaches another port", async () => {
    const other = fixtureServer(library);
    const { url } = fixtureServer({ "GET /api/documents/101/": { status: 302, body: "", headers: { location: `${other.url}/api/documents/101/` } } });
    expect(await adapter(url).getDocument(101)).toMatchObject({ status: "contract_mismatch" });
    expect(other.seen).toEqual([]);
  });

  it("never puts the token in a result or a log line", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const results: unknown[] = [];
    for (const status of [401, 403, 404, 500, 406]) {
      const { url } = fixtureServer({ "GET /api/documents/101/": { status, json: { detail: `echo ${TOKEN}` } } });
      results.push(await adapter(url).getDocument(101));
    }
    const { url } = fixtureServer({});
    servers.pop()!.stop(true);
    results.push(await adapter(url).getDocument(101));
    expect(JSON.stringify(results)).not.toContain(TOKEN);
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
  });
});

describe("base URL", () => {
  it("takes https, with or without a path prefix", async () => {
    expect(() => paperlessHttp({ baseUrl: "https://paperless.example.test", token: TOKEN })).not.toThrow();
    expect(() => paperlessHttp({ baseUrl: "https://paperless.example.test/paperless/", token: TOKEN })).not.toThrow();
  });

  it("refuses http unless allowed, and allows it only for a loopback host", () => {
    expect(() => paperlessHttp({ baseUrl: "http://paperless.example.test", token: TOKEN })).toThrow(/https/);
    expect(() => paperlessHttp({ baseUrl: "http://127.0.0.1:8000", token: TOKEN })).toThrow(/https/);
    expect(() => paperlessHttp({ baseUrl: "http://paperless.example.test", token: TOKEN, allowInsecureLocal: true })).toThrow(/https/);
    for (const local of ["http://127.0.0.1:8000", "http://localhost:8000", "http://[::1]:8000", "http://paperless.localhost"]) {
      expect(() => paperlessHttp({ baseUrl: local, token: TOKEN, allowInsecureLocal: true })).not.toThrow();
    }
  });

  it("refuses an empty token without echoing it", () => {
    expect(() => paperlessHttp({ baseUrl: "https://paperless.example.test", token: "" })).toThrow(/token/);
  });

  it("keeps a path prefix", async () => {
    const { url, seen } = fixtureServer({});
    await adapter(`${url}/paperless`).getDocument(101);
    expect(seen[0].path).toBe("/paperless/api/documents/101/");
  });
});

describe("getDocument", () => {
  it("returns the document with names, not ids, for owner, type, tags and fields", async () => {
    const { url, seen } = fixtureServer(library);
    expect(await adapter(url).getDocument(101)).toEqual({
      status: "ok",
      value: {
        id: 101,
        owner: 7,
        ownerEmail: "mickey@lab.example.org",
        ownedByDues: false,
        checksum: "1e838b06f565bc9f71ed4604c19410dd5e4c0bdc477ea804b0cdb4ff5f604321",
        mime: "image/png",
        text: "Payment successful\nPaid ₹2,500 to Sample Electronics\nUPI Ref 123456789012\n3 Mar 2026, 10:14 am",
        type: "Payment proof",
        tags: ["inbox", "phone"],
        fields: { "Expense ID": "E-213" },
        created: "2026-03-03",
        newest: { checksum: "1e838b06f565bc9f71ed4604c19410dd5e4c0bdc477ea804b0cdb4ff5f604321", version: 101 },
      },
    });
    expect(seen.every((s) => s.method === "GET")).toBe(true);
    expect(seen.find((s) => s.path === "/api/tags/")?.query.get("id__in")).toBe("1,9");
  });

  it("returns the root version's checksum, the one findByChecksum searches, not the newest version's", async () => {
    const { url } = fixtureServer({ ...library, "GET /api/documents/101/": { fixture: "document-101-versioned" } });
    expect(await adapter(url).getDocument(101)).toMatchObject({
      status: "ok",
      value: { checksum: "1e838b06f565bc9f71ed4604c19410dd5e4c0bdc477ea804b0cdb4ff5f604321" },
    });
  });

  it("names the newest version's file, the one a download serves, beside the root's (owner P13: a newer file)", async () => {
    const { url } = fixtureServer({ ...library, "GET /api/documents/101/": { fixture: "document-101-versioned" } });
    expect(await adapter(url).getDocument(101)).toMatchObject({
      status: "ok",
      value: { newest: { checksum: "9b74c9897bac770ffc029102a200c5de4c0bdc477ea804b0cdb4ff5f60aa77e1", version: 131 } },
    });
  });

  it("has no owner, type or tags to look up when paperless has none", async () => {
    const bare = { ...fixture("document-101"), owner: null, document_type: null, tags: [], custom_fields: [] };
    const { url, seen } = fixtureServer({ "GET /api/documents/101/": { json: bare } });
    expect(await adapter(url).getDocument(101)).toMatchObject({
      status: "ok",
      value: { owner: null, ownerEmail: null, type: null, tags: [], fields: {} },
    });
    expect(seen.map((s) => s.path)).toEqual(["/api/documents/101/"]);
  });

  it("has no owner email when the paperless user has none", async () => {
    const { url } = fixtureServer({ ...library, "GET /api/users/7/": { json: { ...fixture("user-7"), email: "" } } });
    expect(await adapter(url).getDocument(101)).toMatchObject({ status: "ok", value: { owner: 7, ownerEmail: null } });
  });

  it("knows a document Dues' own account owns: its owner's email is Dues' own (paperless's profile), in any case", async () => {
    const { url } = fixtureServer({ ...library, "GET /api/users/7/": { json: { ...fixture("user-7"), email: "Dues@Lab.example.org" } } });
    expect(await adapter(url).getDocument(101)).toMatchObject({ status: "ok", value: { owner: 7, ownedByDues: true } });
  });

  it("is refused when the service account may not see the owner", async () => {
    const { url } = fixtureServer({ ...library, "GET /api/users/7/": { status: 403, json: { detail: "You do not have permission to perform this action." } } });
    expect(await adapter(url).getDocument(101)).toEqual({ status: "refused" });
  });
});

describe("download", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 fictional archive of document 101");

  it("asks for the original only when told, and returns the bytes", async () => {
    const route = { body: pdf, headers: { "content-type": "application/pdf" } };
    const { url, seen } = fixtureServer({ "GET /api/documents/101/download/": route });
    expect(await adapter(url).download(101, "archive")).toEqual({ status: "ok", value: pdf });
    expect(await adapter(url).download(101, "original")).toEqual({ status: "ok", value: pdf });
    expect(seen[0].query.has("original")).toBe(false);
    expect(seen[1].query.get("original")).toBe("true");
  });

  it("asks for one version's file when told (views.py _resolve_file_doc: ?version=<id>), and the newest otherwise", async () => {
    const route = { body: pdf, headers: { "content-type": "application/pdf" } };
    const { url, seen } = fixtureServer({ "GET /api/documents/101/download/": route });
    expect(await adapter(url).download(101, "original", 101)).toEqual({ status: "ok", value: pdf });
    expect(seen[0].query.get("version")).toBe("101");
    expect(seen[0].query.get("original")).toBe("true");
    await adapter(url).download(101, "original");
    expect(seen[1].query.has("version")).toBe(false);
  });

  it("is not_found for a missing document", async () => {
    const { url } = fixtureServer({});
    expect(await adapter(url).download(999, "original")).toEqual({ status: "not_found" });
  });

  it("refuses a declared length over the cap without reading it", async () => {
    // Bun.serve rewrites Content-Length, so a raw socket declares it, sends a few bytes and stalls: reading the body
    // would time out, so too_big means it was refused unread.
    const raw = createServer((socket) =>
      socket.once("data", () => socket.write(`HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: ${MAX_BYTES + 1}\r\n\r\n%PDF-1.7`)),
    );
    await new Promise<void>((done) => raw.listen(0, "127.0.0.1", done));
    try {
      const { port } = raw.address() as { port: number };
      expect(await adapter(`http://127.0.0.1:${port}`, { timeoutMs: 300 }).download(101, "original")).toEqual({ status: "too_big" });
    } finally {
      raw.close();
      raw.unref();
    }
  });

  it("stops a streamed body at the cap", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const body = new ReadableStream({
      pull(c) {
        if (sent > MAX_BYTES) return c.close();
        sent += chunk.length;
        c.enqueue(chunk);
      },
    });
    const { url } = fixtureServer({ "GET /api/documents/101/download/": { body, headers: { "content-type": "application/pdf" } } });
    expect(await adapter(url, { timeoutMs: 10_000 }).download(101, "original")).toEqual({ status: "too_big" });
  });

  it("times out a body that stalls", async () => {
    const body = new ReadableStream({ start(c) { c.enqueue(pdf); } }); // never closes
    const { url } = fixtureServer({ "GET /api/documents/101/download/": { body, headers: { "content-type": "application/pdf" } } });
    expect(await adapter(url, { timeoutMs: 100 }).download(101, "original")).toEqual({ status: "unavailable", reason: "timeout" });
  });
});

describe("findByChecksum", () => {
  const sha = "1e838b06f565bc9f71ed4604c19410dd5e4c0bdc477ea804b0cdb4ff5f604321";

  it("finds the document whose original has that SHA-256", async () => {
    const { url, seen } = fixtureServer({ "GET /api/documents/": { fixture: "documents-by-checksum" } });
    expect(await adapter(url).findByChecksum(sha)).toEqual({ status: "ok", value: 101 });
    expect(seen[0].query.get("checksum__iexact")).toBe(sha);
  });

  it("is null when none has it", async () => {
    const { url } = fixtureServer({ "GET /api/documents/": { fixture: "empty-list" } });
    expect(await adapter(url).findByChecksum(sha)).toEqual({ status: "ok", value: null });
  });
});

describe("listInbox", () => {
  const from = new Date("2026-03-02T00:00:00Z");
  const to = new Date("2026-03-04T00:00:00Z");
  // Dues' own account (profile.json's email) is paperless user 3 here; Mickey (7) is a member.
  const users = { json: { ...fixture("users"), results: fixture("users").results.map((u: { id: number }) => (u.id === 3 ? { ...u, email: "dues@lab.example.org" } : u)) } };

  it("asks once, at paperless's largest page, for inbox documents added inside the window and not Dues' own uploads", async () => {
    const { url, seen } = fixtureServer({ "GET /api/documents/": { fixture: "inbox" }, "GET /api/profile/": { fixture: "profile" }, "GET /api/users/": users });
    expect(await adapter(url).listInbox(from, to)).toEqual({ status: "ok", value: [101, 102, 104] });
    const asked = seen.filter((s) => s.path === "/api/documents/");
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(asked[0]!.query)).toEqual({
      tags__name__iexact: "inbox",
      added__gt: "2026-03-02T00:00:00.000Z",
      added__lt: "2026-03-04T00:00:00.000Z",
      owner__id__none: "3",
      fields: "id",
      page_size: "100000",
    });
  });

  it("leaves out no owner when no paperless user has Dues' own email", async () => {
    const { url, seen } = fixtureServer({ "GET /api/documents/": { fixture: "inbox" }, "GET /api/profile/": { fixture: "profile" }, "GET /api/users/": { fixture: "users" } });
    expect(await adapter(url).listInbox(from, to)).toEqual({ status: "ok", value: [101, 102, 104] });
    expect(seen.find((s) => s.path === "/api/documents/")!.query.has("owner__id__none")).toBe(false);
  });

  it("never answers a 404 as not_found: the list exists, so paperless misread the request", async () => {
    const { url } = fixtureServer({ "GET /api/documents/": { status: 404, json: { detail: "Invalid page." } }, "GET /api/profile/": { fixture: "profile" }, "GET /api/users/": users });
    expect(await adapter(url).listInbox(from, to)).toMatchObject({ status: "contract_mismatch" });
  });
});

describe("annotate", () => {
  it("writes type, correspondent, the whole tag set and every field in one PATCH, creating a missing tag", async () => {
    const { url, seen } = fixtureServer(library);
    const result = await adapter(url).annotate(101, {
      type: "Payment proof",
      correspondent: "Sample Electronics",
      addTags: ["reimb:ready"],
      removeTags: ["inbox", "reimb:filed"],
      fields: { Amount: "INR2500.00" },
    });
    expect(result).toEqual({ status: "ok", value: undefined });
    expect(seen.find((s) => s.method === "POST")).toMatchObject({ path: "/api/tags/", json: { name: "reimb:ready", matching_algorithm: 0 } });
    const writes = seen.filter((s) => s.method === "PATCH");
    expect(writes).toHaveLength(1);
    expect(writes[0].json).toEqual({
      tags: [9, 12],
      document_type: 3,
      correspondent: 5,
      custom_fields: [
        { field: 2, value: "E-213" },
        { field: 4, value: "INR2500.00" },
      ],
    });
  });

  it("resolves every name first, then reads the document and writes it straight away", async () => {
    const { url, seen } = fixtureServer(library);
    await adapter(url).annotate(101, {
      type: "Payment proof",
      correspondent: "Sample Electronics",
      addTags: ["reimb:ready"],
      removeTags: ["inbox"],
      fields: { Amount: "INR2500.00" },
    });
    expect(seen.slice(-2).map((s) => `${s.method} ${s.path}`)).toEqual(["GET /api/documents/101/", "PATCH /api/documents/101/"]);
    expect(seen.filter((s) => s.path === "/api/documents/101/")).toHaveLength(2);
  });

  it("takes the tag a racing create made, when its own create is refused", async () => {
    const made = fixture("tag-created");
    const { url, seen } = fixtureServer({
      ...library,
      "GET /api/tags/": [{ fixture: "empty-list" }, { json: { count: 1, next: null, previous: null, results: [made] } }],
      "POST /api/tags/": { status: 400, json: { error: "Object violates owner / name unique constraint" } },
    });
    expect(await adapter(url).annotate(101, { addTags: ["reimb:ready"] })).toEqual({ status: "ok", value: undefined });
    expect(seen.find((s) => s.method === "PATCH")?.json).toEqual({ tags: [1, 9, 12] });
  });

  it("sends only what it was given", async () => {
    const { url, seen } = fixtureServer(library);
    expect(await adapter(url).annotate(101, { removeTags: ["inbox"] })).toEqual({ status: "ok", value: undefined });
    expect(seen.find((s) => s.method === "PATCH")?.json).toEqual({ tags: [9] });
  });

  it("overwrites a field paperless already holds", async () => {
    const { url, seen } = fixtureServer(library);
    await adapter(url).annotate(101, { fields: { "Expense ID": "E-214" } });
    expect(seen.find((s) => s.method === "PATCH")?.json).toEqual({ custom_fields: [{ field: 2, value: "E-214" }] });
  });

  it("hands the document to the paperless user with that email (any case): its owner, in the one PATCH", async () => {
    const { url, seen } = fixtureServer({ ...library, "GET /api/users/": { fixture: "users" } });
    expect(await adapter(url).annotate(101, { owner: "mickey@lab.example.org" })).toEqual({ status: "ok", value: undefined });
    expect(seen.filter((s) => s.method === "PATCH").map((s) => s.json)).toEqual([{ owner: 7 }]);
  });

  it("is refused when paperless refuses the change of owner (403)", async () => {
    const { url } = fixtureServer({ ...library, "GET /api/users/": { fixture: "users" }, "PATCH /api/documents/101/": { status: 403, json: { detail: "Insufficient permissions." } } });
    expect(await adapter(url).annotate(101, { owner: "mickey@lab.example.org" })).toEqual({ status: "refused" });
  });

  it("writes nothing when no paperless user has that email: no_user", async () => {
    const { url, seen } = fixtureServer({ ...library, "GET /api/users/": { fixture: "users" } });
    expect(await adapter(url).annotate(101, { owner: "dexter@lab.example.org" })).toEqual({ status: "no_user" });
    expect(seen.some((s) => s.method === "PATCH")).toBe(false);
  });

  it("writes nothing when more than one paperless user has that email, in any case: users_share_email", async () => {
    const users = fixture("users");
    users.results.push({ ...users.results[1], id: 8, username: "mickey2", email: "MICKEY@lab.example.org" });
    const { url, seen } = fixtureServer({ ...library, "GET /api/users/": { json: users } });
    expect(await adapter(url).annotate(101, { owner: "mickey@lab.example.org" })).toEqual({ status: "users_share_email" });
    expect(seen.some((s) => s.method === "PATCH")).toBe(false);
  });

  it("writes nothing when a custom field does not exist in paperless", async () => {
    const { url, seen } = fixtureServer(library);
    expect(await adapter(url).annotate(101, { addTags: ["reimb:ready"], fields: { Claim: "C-12" } })).toMatchObject({ status: "contract_mismatch" });
    expect(seen.filter((s) => s.method !== "GET")).toEqual([]);
  });

  it("is not_found for a missing document", async () => {
    const { url } = fixtureServer({});
    expect(await adapter(url).annotate(999, { addTags: ["reimb:ready"] })).toEqual({ status: "not_found" });
  });
});

describe("upload", () => {
  const form = new TextEncoder().encode("%PDF-1.7 fictional claim form for Dexter");
  const meta = { filename: "claim-form.pdf", mime: "application/pdf", title: "Claim C-12" };

  it("posts the file, waits for consumption and returns the new document's id", async () => {
    const { url, seen } = fixtureServer({
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": [{ fixture: "empty-list" }, { fixture: "task-started" }, { fixture: "task-success" }],
    });
    expect(await adapter(url, { pollMs: 5 }).upload(form, meta)).toEqual({ status: "ok", value: 118 });
    const post = seen[0];
    const file = post.form?.get("document") as File;
    expect(file.name).toBe("claim-form.pdf");
    expect(file.type).toBe("application/pdf");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(form);
    expect(post.form?.get("title")).toBe("Claim C-12");
    const polls = seen.filter((s) => s.path === "/api/tasks/");
    expect(polls).toHaveLength(3);
    for (const p of polls) expect(p.query.get("task_id")).toBe("5d2f6c3e-8a41-4b7e-9f0d-2c6a1e9b7f30");
  });

  it("sends custom fields by id, as one JSON object, so Intake reads them on the new document", async () => {
    const { url, seen } = fixtureServer({
      ...library,
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": { fixture: "task-success" },
    });
    expect(await adapter(url, { pollMs: 5 }).upload(form, { ...meta, fields: { "Expense ID": "E-214" } })).toEqual({ status: "ok", value: 118 });
    const post = seen.find((s) => s.path === "/api/documents/post_document/");
    expect(JSON.parse(String(post?.form?.get("custom_fields")))).toEqual({ "2": "E-214" });
  });

  it("posts nothing when a custom field does not exist in paperless", async () => {
    const { url, seen } = fixtureServer({ ...library, "POST /api/documents/post_document/": { fixture: "post-document" } });
    expect(await adapter(url).upload(form, { ...meta, fields: { Claim: "C-12" } })).toMatchObject({ status: "contract_mismatch" });
    expect(seen.some((s) => s.method === "POST")).toBe(false);
  });

  it("is rejected, with paperless's reason, when consumption fails", async () => {
    const { url } = fixtureServer({
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": { fixture: "task-failure" },
    });
    expect(await adapter(url, { pollMs: 5 }).upload(form, meta)).toEqual({
      status: "rejected",
      detail: "claim-form.pdf: Unsupported mime type application/x-msdownload",
    });
  });

  it("is rejected with the document it duplicates", async () => {
    const { url } = fixtureServer({
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": { fixture: "task-duplicate" },
    });
    expect(await adapter(url, { pollMs: 5 }).upload(form, meta)).toMatchObject({ status: "rejected", duplicateOf: 101 });
  });

  it("clips paperless's reason to 200 characters", async () => {
    const failed = fixture("task-failure");
    failed.results[0].result_data.error_message = "x".repeat(5_000);
    const { url } = fixtureServer({
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": { json: failed },
    });
    expect(await adapter(url, { pollMs: 5 }).upload(form, meta)).toEqual({ status: "rejected", detail: "x".repeat(200) });
  });

  it("keeps polling through an unavailable poll: the file is already posted", async () => {
    const { url } = fixtureServer({
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": [{ status: 503, json: { detail: "busy" } }, { fixture: "task-success" }],
    });
    expect(await adapter(url, { pollMs: 5 }).upload(form, meta)).toEqual({ status: "ok", value: 118 });
  });

  it("is unavailable: timeout when consumption never finishes", async () => {
    const { url } = fixtureServer({
      "POST /api/documents/post_document/": { fixture: "post-document" },
      "GET /api/tasks/": { fixture: "task-started" },
    });
    expect(await adapter(url, { pollMs: 5, consumeTimeoutMs: 60 }).upload(form, meta)).toEqual({ status: "unavailable", reason: "timeout" });
  });

  it("is refused when the account may not add documents", async () => {
    const { url } = fixtureServer({ "POST /api/documents/post_document/": { status: 403, body: "Insufficient permissions", headers: { "content-type": "text/html" } } });
    expect(await adapter(url).upload(form, meta)).toEqual({ status: "refused" });
  });
});
