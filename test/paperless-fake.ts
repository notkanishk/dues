import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "bun";

// The recorded-response paperless fake: a local Bun server replaying paperless-ngx 3.x responses (API version 10) from
// test/fixtures/paperless. Stop `servers` after each test. Fictional documents; people are cartoon characters. No network.

const FIXTURES = join(import.meta.dirname, "fixtures/paperless");
// biome-ignore lint: fixtures are any-shaped JSON
export const fixture = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

export type Seen = { method: string; path: string; query: URLSearchParams; headers: Headers; json?: unknown; form?: FormData };
export type Reply = { status?: number; fixture?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>; delayMs?: number };
export type Route = Reply | Reply[] | ((seen: Seen) => Reply);

export const servers: Server<unknown>[] = [];
/** Serves `routes` keyed "METHOD /path/"; an array answers in turn, then repeats its last. Unknown routes are 404. */
export function fixtureServer(routes: Record<string, Route>) {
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
export const list = (...names: string[]) => ({ query }: Seen): Reply => {
  const byName = query.get("name__iexact")?.toLowerCase();
  const ids = query.get("id__in")?.split(",").map(Number);
  const results = names.flatMap((n) => fixture(n).results).filter(
    (r: { id: number; name: string }) => (!byName || r.name.toLowerCase() === byName) && (!ids || ids.includes(r.id)),
  );
  return { json: { count: results.length, next: null, previous: null, results } };
};

export const library: Record<string, Route> = {
  "GET /api/documents/101/": { fixture: "document-101" },
  "PATCH /api/documents/101/": { fixture: "document-101" },
  "GET /api/users/7/": { fixture: "user-7" },
  "GET /api/profile/": { fixture: "profile" },
  "GET /api/tags/": list("tags-1-9"),
  "POST /api/tags/": { status: 201, fixture: "tag-created" },
  "GET /api/document_types/": list("document-types-3"),
  "GET /api/correspondents/": list("correspondents-sample-electronics"),
  "GET /api/custom_fields/": list("custom-fields-2", "custom-fields-amount"),
};
