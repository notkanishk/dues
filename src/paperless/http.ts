import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { MAX_BYTES } from "../reading/page-text";
import type { Annotation, DocumentId, Failure, Paperless, PaperlessDocument, Result, UploadMeta } from "./paperless";

// The Paperless HTTP Adapter (design §4): paperless-ngx's REST API with a service-account token.
// Sources: https://docs.paperless-ngx.com/api/ and paperless-ngx v3.5.1 source (src/documents/views.py,
// serialisers.py, filters.py; src/paperless/settings/__init__.py).

/**
 * API version 10, sent on every call as `Accept: application/json; version=10` (docs, "API Versioning"). Served by
 * paperless-ngx 3.0.0 to 3.5.1 (ALLOWED_VERSIONS ["9", "10"]); 2.x stops at 9, and its tasks list differs.
 */
export const API_VERSION = 10;
/** Per call, body included. */
export const TIMEOUT_MS = 30_000;
/** How long `upload` waits for paperless to consume a file (OCR of a photo runs to tens of seconds). */
export const CONSUME_TIMEOUT_MS = 300_000;
export const POLL_MS = 2_000;
const MAX_PAGE = 100_000; // views.py StandardPagination.max_page_size
const DETAIL_MAX = 200; // paperless's words are untrusted: clipped before they travel
const INBOX = "inbox"; // the tag phone shares arrive with (document-intake spec)

export type PaperlessHttpConfig = {
  /** https, with an optional path prefix. */
  baseUrl: string;
  /** The service account's API token. Sent only in the Authorization header; never logged or returned. */
  token: string;
  /** Lets an http base URL through for a loopback host (local dev, tests). */
  allowInsecureLocal?: boolean;
  timeoutMs?: number;
  consumeTimeoutMs?: number;
  pollMs?: number;
};

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|[a-z0-9.-]+\.localhost)$/i;

// Response shapes: only the fields Dues reads; paperless adds more, which zod strips.
const Doc = z.object({
  id: z.number(),
  owner: z.number().nullable(),
  document_type: z.number().nullable(),
  tags: z.array(z.number()),
  custom_fields: z.array(z.object({ field: z.number(), value: z.unknown() })),
  content: z.string(),
  mime_type: z.string(),
  created: z.string(), // a date since API version 9
  // Newest first, root included (serialisers.py get_versions); the newest is the file download and content serve.
  versions: z.array(z.object({ id: z.number(), checksum: z.string(), is_root: z.boolean() })),
});
const Named = z.object({ id: z.number(), name: z.string() });
// No `all` key: StandardPagination adds it only below API version 10.
const page = <T extends z.ZodType>(item: T) => z.object({ next: z.string().nullable(), results: z.array(item) });
const Ids = page(z.object({ id: z.number() }));
const Tasks = page(
  z.object({
    // PaperlessTask.Status: pending, started, success, failure, revoked
    status: z.string(),
    related_document_ids: z.array(z.number()),
    result_data: z.record(z.string(), z.unknown()).nullable(),
  }),
);

type Kind = "tags" | "document_types" | "correspondents" | "custom_fields";
type Send = { query?: Record<string, string | number>; json?: unknown; form?: FormData };
type Sent = Result<{ res: Response; signal: AbortSignal }>;

/** Two emails are one, any case and spaces around; an empty one is no one's. */
export const same = (a: string | null | undefined, b: string) => !!a?.trim() && a.trim().toLowerCase() === b.trim().toLowerCase();
const ok = <T>(value: T) => ({ status: "ok", value }) as const;
const mismatch = (detail: string): Failure => ({ status: "contract_mismatch", detail });
const lost = (signal: AbortSignal): Failure => ({ status: "unavailable", reason: signal.aborted ? "timeout" : "network" });

/** Dues' own Paperless account, as the environment names it (PAPERLESS_URL, PAPERLESS_TOKEN); null while either is unset. */
export const paperlessFromEnv = (env: NodeJS.ProcessEnv = process.env): Paperless | null =>
  env.PAPERLESS_URL && env.PAPERLESS_TOKEN ? paperlessHttp({ baseUrl: env.PAPERLESS_URL, token: env.PAPERLESS_TOKEN }) : null;

export function paperlessHttp(config: PaperlessHttpConfig): Paperless {
  const base = new URL(config.baseUrl.endsWith("/") ? config.baseUrl : `${config.baseUrl}/`);
  const local = base.protocol === "http:" && config.allowInsecureLocal && LOOPBACK.test(base.hostname);
  if (base.protocol !== "https:" && !local) {
    throw new Error("paperless: the base URL must be https (http only for a loopback host with allowInsecureLocal)");
  }
  if (!config.token) throw new Error("paperless: the service-account token is empty");
  const auth = `Token ${config.token}`; // docs, "Authorization": token authentication
  const timeoutMs = config.timeoutMs ?? TIMEOUT_MS;
  const pollMs = config.pollMs ?? POLL_MS;
  const consumeTimeoutMs = config.consumeTimeoutMs ?? CONSUME_TIMEOUT_MS;

  /** One request. Expected HTTP outcomes become values; details name the call, never the token or host. */
  async function send(method: string, path: string, { query, json, form }: Send = {}): Promise<Sent> {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, String(v));
    const signal = AbortSignal.timeout(timeoutMs);
    const headers: Record<string, string> = { Authorization: auth, Accept: `application/json; version=${API_VERSION}` };
    if (json !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      // manual: a redirect is never followed, so the token never goes anywhere but the configured host.
      res = await fetch(url, { method, headers, body: form ?? (json === undefined ? undefined : JSON.stringify(json)), signal, redirect: "manual" });
    } catch {
      return lost(signal);
    }
    if (res.ok) return ok({ res, signal });
    await res.body?.cancel().catch(() => {});
    if (res.status === 404) return { status: "not_found" };
    if (res.status === 401 || res.status === 403) return { status: "refused" };
    if (res.status === 429 || res.status >= 500) return { status: "unavailable", reason: "server" };
    return mismatch(`${method} ${path}: HTTP ${res.status}`); // 3xx, 400, 406 (version not served)
  }

  async function call<T extends z.ZodType>(method: string, path: string, schema: T, init?: Send): Promise<Result<z.infer<T>>> {
    const sent = await send(method, path, init);
    if (sent.status !== "ok") return sent;
    let body: unknown;
    try {
      body = await sent.value.res.json();
    } catch {
      return sent.value.signal.aborted ? lost(sent.value.signal) : mismatch(`${method} ${path}: not JSON`);
    }
    const parsed = schema.safeParse(body);
    return parsed.success ? ok(parsed.data) : mismatch(`${method} ${path}: unexpected response`);
  }

  /** Names for ids. One the account cannot see is left out. */
  async function names(kind: Kind, ids: number[]): Promise<Result<Map<number, string>>> {
    if (ids.length === 0) return ok(new Map());
    const got = await call("GET", `api/${kind}/`, page(Named), { query: { id__in: ids.join(","), page_size: ids.length } });
    return got.status === "ok" ? ok(new Map(got.value.results.map((r) => [r.id, r.name]))) : got;
  }

  /** The id for a name (exact case first; filters.py CHAR_KWARGS has iexact, not exact); created when asked. */
  async function idFor(kind: Kind, name: string, create: boolean): Promise<Result<number | null>> {
    const found = await call("GET", `api/${kind}/`, page(Named), { query: { name__iexact: name } });
    if (found.status !== "ok") return found;
    const hit = found.value.results.find((r) => r.name === name) ?? found.value.results[0];
    if (hit) return ok(hit.id);
    if (!create) return ok(null);
    // MATCH_NONE (models.py MatchingModel): paperless never puts Dues' tags or types on a document by itself.
    const made = await call("POST", `api/${kind}/`, Named, { json: { name, matching_algorithm: 0 } });
    if (made.status === "ok") return ok(made.value.id);
    if (made.status !== "contract_mismatch") return made;
    // A 400 here is the owner/name unique check (serialisers.py validate_unique_together): a racing create won. Look once more.
    const again = await idFor(kind, name, false);
    return again.status === "ok" && again.value !== null ? again : made;
  }

  /** Custom-field ids for names; a missing field is a mismatch, so nothing is written with it. */
  async function fieldIds(named: Record<string, string | number | null>): Promise<Result<Map<number, string | number | null>>> {
    const fields = new Map<number, string | number | null>();
    for (const [name, value] of Object.entries(named)) {
      const field = await idFor("custom_fields", name, false);
      if (field.status !== "ok") return field;
      if (field.value === null) return mismatch(`paperless has no custom field "${name}"`);
      fields.set(field.value, value);
    }
    return ok(fields);
  }

  /** The paperless users with this email, any case. users.py's filters have no email, so the list is read whole. */
  async function usersWith(email: string): Promise<Result<number[]>> {
    // ponytail: one page at paperless's largest; a filter by email if paperless ever serves one.
    const got = await call("GET", "api/users/", page(z.object({ id: z.number(), email: z.string().nullish() })), { query: { page_size: MAX_PAGE } });
    return got.status === "ok" ? ok(got.value.results.filter((u) => same(u.email, email)).map((u) => u.id)) : got;
  }

  /** The one paperless user with this email, any case. */
  async function userWith(email: string): Promise<Result<number> | { status: "no_user" | "users_share_email" }> {
    const hits = await usersWith(email);
    if (hits.status !== "ok") return hits;
    return hits.value.length === 1 ? ok(hits.value[0]!) : { status: hits.value.length ? "users_share_email" : "no_user" };
  }

  /**
   * Dues' own account's email (api/profile/: the token's user; it serves no id, and ui_settings needs a permission Dues
   * lacks). Read once; a failed read is tried again next time.
   */
  let duesEmail: Promise<Result<string>> | undefined;
  const ownEmail = () =>
    (duesEmail ??= call("GET", "api/profile/", z.object({ email: z.string().nullish() })).then((r) => {
      if (r.status !== "ok") duesEmail = undefined;
      return r.status === "ok" ? ok(r.value.email?.trim() ?? "") : r;
    }));

  const created = async (kind: Kind, name: string): Promise<Result<number>> => {
    const id = await idFor(kind, name, true);
    return id.status === "ok" ? ok(id.value!) : id;
  };

  return {
    async getDocument(id) {
      const got = await call("GET", `api/documents/${id}/`, Doc);
      if (got.status !== "ok") return got;
      const d = got.value;
      const [owner, type, tags, fields] = await Promise.all([
        d.owner === null ? ok(null) : call("GET", `api/users/${d.owner}/`, z.object({ email: z.string().nullish() })),
        names("document_types", d.document_type === null ? [] : [d.document_type]),
        names("tags", d.tags),
        names("custom_fields", d.custom_fields.map((f) => f.field)),
      ]);
      if (owner.status !== "ok") return owner;
      const ownerEmail = owner.value?.email?.trim() || null;
      const dues = ownerEmail === null ? ok("") : await ownEmail();
      if (dues.status !== "ok") return dues;
      if (type.status !== "ok") return type;
      if (tags.status !== "ok") return tags;
      if (fields.status !== "ok") return fields;
      // The root's checksum, as findByChecksum searches root documents only (views.py DocumentViewSet.get_queryset).
      const root = d.versions.find((v) => v.is_root);
      if (!root) return mismatch(`document ${id} has no root version`);
      const newest = d.versions[0]!; // newest first, root included: never empty once a root is found
      const document: PaperlessDocument = {
        id: d.id,
        owner: d.owner,
        ownerEmail,
        ownedByDues: ownerEmail !== null && same(ownerEmail, dues.value),
        checksum: root.checksum,
        mime: d.mime_type,
        text: d.content,
        type: (d.document_type !== null && type.value.get(d.document_type)) || null,
        tags: d.tags.flatMap((t) => tags.value.get(t) ?? []),
        fields: Object.fromEntries(d.custom_fields.flatMap((f) => (fields.value.has(f.field) ? [[fields.value.get(f.field)!, f.value]] : []))),
        created: d.created,
        newest: { checksum: newest.checksum, version: newest.id },
      };
      return ok(document);
    },

    async download(id, kind, version) {
      // views.py original_requested: `original=true`; otherwise the archive version when there is one. version: that
      // version's file (versioning.py resolve_requested_version_for_root: the root's own id or one of its versions'), else the newest.
      const sent = await send("GET", `api/documents/${id}/download/`, { query: { ...(kind === "original" && { original: "true" }), ...(version !== undefined && { version }) } });
      if (sent.status !== "ok") return sent;
      const { res, signal } = sent.value;
      const tooBig: Failure = { status: "too_big" };
      if (Number(res.headers.get("content-length")) > MAX_BYTES) {
        await res.body?.cancel().catch(() => {});
        return tooBig;
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for await (const chunk of res.body ?? []) {
          size += chunk.length;
          if (size > MAX_BYTES) {
            await res.body?.cancel().catch(() => {});
            return tooBig;
          }
          chunks.push(chunk);
        }
      } catch {
        return lost(signal);
      }
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const c of chunks) bytes.set(c, (at += c.length) - c.length);
      return ok(bytes);
    },

    async annotate(id, a: Annotation) {
      // Every name is resolved (and created) first; the document is read only then, so its tag and field lists are as
      // fresh as one round trip allows.
      // ponytail: a write landing between our GET and PATCH is still lost; bulk_edit modify_tags/modify_custom_fields
      // (views.py BulkEditView) changes only the named ids, if that window ever matters.
      // Fields and the owner first: a missing one stops the write before any tag or type is created.
      const named = await fieldIds(a.fields ?? {});
      if (named.status !== "ok") return named;
      const fields = named.value;
      const owner = a.owner === undefined ? undefined : await userWith(a.owner);
      if (owner && owner.status !== "ok") return owner;
      const removed: number[] = [];
      for (const name of a.removeTags ?? []) {
        const tag = await idFor("tags", name, false);
        if (tag.status !== "ok") return tag;
        if (tag.value !== null) removed.push(tag.value);
      }
      const added: number[] = [];
      for (const name of a.addTags ?? []) {
        const tag = await created("tags", name);
        if (tag.status !== "ok") return tag;
        added.push(tag.value);
      }
      const patch: Record<string, unknown> = {};
      if (owner) patch.owner = owner.value;
      if (a.type !== undefined) {
        const type = await created("document_types", a.type);
        if (type.status !== "ok") return type;
        patch.document_type = type.value;
      }
      if (a.correspondent !== undefined) {
        const who = await created("correspondents", a.correspondent);
        if (who.status !== "ok") return who;
        patch.correspondent = who.value;
      }
      const got = await call("GET", `api/documents/${id}/`, Doc);
      if (got.status !== "ok") return got;
      const d = got.value;
      if (a.addTags || a.removeTags) {
        const tags = new Set(d.tags);
        for (const t of removed) tags.delete(t);
        for (const t of added) tags.add(t);
        patch.tags = [...tags];
      }
      if (a.fields) {
        // A PATCH replaces the document's whole custom-field list (drf-writable-nested), so the others go back too.
        const merged = new Map<number, unknown>(d.custom_fields.map((f) => [f.field, f.value]));
        for (const [field, value] of fields) merged.set(field, value);
        patch.custom_fields = [...merged].map(([field, value]) => ({ field, value }));
      }
      if (Object.keys(patch).length === 0) return ok(undefined);
      const written = await call("PATCH", `api/documents/${id}/`, z.object({ id: z.number() }), { json: patch });
      return written.status === "ok" ? ok(undefined) : written;
    },

    async upload(bytes: Uint8Array, meta: UploadMeta) {
      // docs, "POSTing documents": multipart field `document`; answers the consume task's UUID as a JSON string.
      const form = new FormData();
      form.append("document", new File([bytes as BlobPart], meta.filename, { type: meta.mime }));
      if (meta.title) form.append("title", meta.title);
      if (meta.fields) {
        // serialisers.py PostDocumentSerializer.validate_custom_fields: a JSON object of field id to value.
        const fields = await fieldIds(meta.fields);
        if (fields.status !== "ok") return fields;
        form.append("custom_fields", JSON.stringify(Object.fromEntries(fields.value)));
      }
      const task = await call("POST", "api/documents/post_document/", z.string(), { form });
      if (task.status !== "ok") return task;
      const deadline = Date.now() + consumeTimeoutMs;
      for (;;) {
        // `/api/tasks/?task_id=`: paginated in API 10 (views.py TasksViewSet.get_queryset); empty until the task is recorded.
        const polled = await call("GET", "api/tasks/", Tasks, { query: { task_id: task.value } });
        // The file is posted: a blip in polling is not the end of the upload, so it waits out the deadline.
        if (polled.status !== "ok" && polled.status !== "unavailable") return polled;
        const t = polled.status === "ok" ? polled.value.results[0] : undefined;
        if (t?.status === "success") {
          const doc = t.related_document_ids[0]; // result_data.document_id (models.py related_document_ids)
          return doc === undefined ? mismatch("upload succeeded with no document id") : ok(doc as DocumentId);
        }
        if (t?.status === "failure" || t?.status === "revoked") {
          // A refused duplicate fails with result_data.duplicate_of (signals/handlers.py task_postrun_handler).
          const dup = t.result_data?.duplicate_of;
          const duplicateOf = typeof dup === "number" ? dup : t.related_document_ids[0];
          const detail = String(t.result_data?.error_message ?? t.status).slice(0, DETAIL_MAX);
          return duplicateOf === undefined ? { status: "rejected", detail } : { status: "rejected", detail, duplicateOf };
        }
        if (Date.now() + pollMs > deadline) return { status: "unavailable", reason: "timeout" };
        await sleep(pollMs);
      }
    },

    async findByChecksum(sha256) {
      // filters.py DocumentFilterSet: `checksum` takes CHAR_KWARGS (iexact); `fields=id` trims the payload.
      const found = await call("GET", "api/documents/", Ids, { query: { checksum__iexact: sha256, fields: "id" } });
      return found.status === "ok" ? ok(found.value.results[0]?.id ?? null) : found;
    },

    async listInbox(addedAfter, addedBefore) {
      // Dues' own uploads (Claim forms) are left out as getDocument's ownedByDues does: every user with Dues' own email.
      // filters.py owner__id__none excludes each id and keeps a document with no owner.
      const own = await ownEmail();
      if (own.status !== "ok") return own;
      const dues = own.value ? await usersWith(own.value) : ok([]);
      if (dues.status !== "ok") return dues;
      // One request at paperless's largest page; no `page`, so there is no page to be missing.
      const query = {
        tags__name__iexact: INBOX,
        added__gt: addedAfter.toISOString(),
        added__lt: addedBefore.toISOString(),
        ...(dues.value.length ? { owner__id__none: dues.value.join(",") } : {}),
        fields: "id",
        page_size: MAX_PAGE,
      };
      const got = await call("GET", "api/documents/", Ids, { query });
      if (got.status === "not_found") return mismatch("GET api/documents/: HTTP 404");
      if (got.status !== "ok") return got;
      if (got.value.next) return mismatch(`over ${MAX_PAGE} inbox documents`);
      return ok(got.value.results.map((r) => r.id));
    },
  };
}
