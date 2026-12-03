import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import type { Server } from "bun";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_BYTES } from "../reading/page-text";
import { API_VERSION, paperlessHttp, type PaperlessHttpConfig } from "./http";

// The Paperless HTTP Adapter against a local Bun server replaying recorded-shape paperless-ngx 3.x responses
// (API version 10) from test/fixtures/paperless. Fictional documents; people are cartoon characters. No network.

const TOKEN = "test-token-not-real-0001";
const FIXTURES = join(import.meta.dirname, "../../test/fixtures/paperless");
// biome-ignore lint: fixtures are any-shaped JSON
const fixture = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

type Seen = { method: string; path: string; query: URLSearchParams; headers: Headers; json?: unknown; form?: FormData };
type Reply = { status?: number; fixture?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>; delayMs?: number };
type Route = Reply | Reply[] | ((seen: Seen) => Reply);

const servers: Server<unknown>[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
  vi.restoreAllMocks();
});

/** Serves `routes` keyed "METHOD /path/"; an array answers in turn, then repeats its last. Unknown routes are 404. */
function fixtureServer(routes: Record<string, Route>) {
  const seen: Seen[] = [];
  const turns = new Map<string, number>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const s: Seen = { method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers };
      const type = req.headers.get("content-type") ?? "";
      if (type.startsWith("application/json")) s.json = await req.json();
      if (type.startsWith("multipart/form-data")) s.form = await req.formData();
      seen.push(s);
      const key = `${req.method} ${url.pathname}`;
      const route = routes[key];
      const turn = turns.get(key) ?? 0;
      turns.set(key, turn + 1);
      const reply = typeof route === "function" ? route(s) : Array.isArray(route) ? route[Math.min(turn, route.length - 1)] : route;
      if (!reply) return Response.json({ detail: "No Document matches the given query." }, { status: 404 });
      if (reply.delayMs) await Bun.sleep(reply.delayMs);
      const body = reply.body ?? JSON.stringify(reply.json ?? fixture(reply.fixture!));
      return new Response(body, { status: reply.status ?? 200, headers: { "content-type": "application/json", ...reply.headers } });
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, seen };
}

/** A list endpoint over fixture pages, filtered as paperless filters `name__iexact` and `id__in`. */
const list = (...names: string[]) => ({ query }: Seen): Reply => {
  const byName = query.get("name__iexact")?.toLowerCase();
  const ids = query.get("id__in")?.split(",").map(Number);
  const results = names.flatMap((n) => fixture(n).results).filter(
    (r: { id: number; name: string }) => (!byName || r.name.toLowerCase() === byName) && (!ids || ids.includes(r.id)),
  );
  return { json: { count: results.length, next: null, previous: null, results } };
};

const library: Record<string, Route> = {
  "GET /api/documents/101/": { fixture: "document-101" },
  "PATCH /api/documents/101/": { fixture: "document-101" },
  "GET /api/users/7/": { fixture: "user-7" },
  "GET /api/tags/": list("tags-1-9"),
  "POST /api/tags/": { status: 201, fixture: "tag-created" },
  "GET /api/document_types/": list("document-types-3"),
  "GET /api/correspondents/": list("correspondents-sample-electronics"),
  "GET /api/custom_fields/": list("custom-fields-2", "custom-fields-amount"),
};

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
        ownerUsername: "mickey",
        checksum: "1e838b06f565bc9f71ed4604c19410dd5e4c0bdc477ea804b0cdb4ff5f604321",
        mime: "image/png",
        text: "Payment successful\nPaid ₹2,500 to Sample Electronics\nUPI Ref 123456789012\n3 Mar 2026, 10:14 am",
        type: "Payment proof",
        tags: ["inbox", "phone"],
        fields: { "Expense ID": "E-213" },
        created: "2026-03-03",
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

  it("has no owner, type or tags to look up when paperless has none", async () => {
    const bare = { ...fixture("document-101"), owner: null, document_type: null, tags: [], custom_fields: [] };
    const { url, seen } = fixtureServer({ "GET /api/documents/101/": { json: bare } });
    expect(await adapter(url).getDocument(101)).toMatchObject({
      status: "ok",
      value: { ownerUsername: null, type: null, tags: [], fields: {} },
    });
    expect(seen.map((s) => s.path)).toEqual(["/api/documents/101/"]);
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

  it("is not_found for a missing document", async () => {
    const { url } = fixtureServer({});
    expect(await adapter(url).download(999, "original")).toEqual({ status: "not_found" });
  });

  it("refuses a declared length over the cap without reading it", async () => {
    // Bun.serve rewrites Content-Length, so a raw socket declares it, sends a few bytes and stalls: reading the body
    // would time out, so contract_mismatch means it was refused unread.
    const raw = createServer((socket) =>
      socket.once("data", () => socket.write(`HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: ${MAX_BYTES + 1}\r\n\r\n%PDF-1.7`)),
    );
    await new Promise<void>((done) => raw.listen(0, "127.0.0.1", done));
    try {
      const { port } = raw.address() as { port: number };
      expect(await adapter(`http://127.0.0.1:${port}`, { timeoutMs: 300 }).download(101, "original")).toMatchObject({ status: "contract_mismatch" });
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
    expect(await adapter(url, { timeoutMs: 10_000 }).download(101, "original")).toMatchObject({ status: "contract_mismatch" });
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
  it("asks once, at paperless's largest page, for inbox document ids added before the cut-off", async () => {
    const { url, seen } = fixtureServer({ "GET /api/documents/": { fixture: "inbox" } });
    expect(await adapter(url).listInbox(new Date("2026-03-04T00:00:00Z"))).toEqual({ status: "ok", value: [101, 102, 104] });
    expect(seen).toHaveLength(1);
    expect(Object.fromEntries(seen[0].query)).toEqual({
      tags__name__iexact: "inbox",
      added__lt: "2026-03-04T00:00:00.000Z",
      fields: "id",
      page_size: "100000",
    });
  });

  it("never answers a 404 as not_found: the list exists, so paperless misread the request", async () => {
    const { url } = fixtureServer({ "GET /api/documents/": { status: 404, json: { detail: "Invalid page." } } });
    expect(await adapter(url).listInbox(new Date("2026-03-04T00:00:00Z"))).toMatchObject({ status: "contract_mismatch" });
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
