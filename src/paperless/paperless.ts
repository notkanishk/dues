// The Paperless port (design §4, ADR 0001): paperless-ngx keeps every file, its OCR text and checksum; Dues reads
// documents and writes browsing metadata back. Names in, names out: tag, type, correspondent and custom-field ids
// never leave the Adapter. Expected outcomes are values, never thrown.

export type DocumentId = number;
/** One file of a document, by paperless's version id (each version is a document row; the root's id is the document's). */
export type VersionId = number;

export type PaperlessDocument = {
  id: DocumentId;
  /** The paperless user who owns it, by id; null: no owner. */
  owner: number | null;
  /** That user's email (null: no owner, or one with no email): the Claimant it belongs to, if any (document-intake). */
  ownerEmail: string | null;
  /** Its owner is Dues' own Paperless account (a bill Dues sent and has not handed over yet): never a Claimant's. */
  ownedByDues: boolean;
  /** SHA-256 of the stored original, lower-case hex (ADR 0002). */
  checksum: string;
  mime: string;
  /** paperless's OCR or text-layer content. */
  text: string;
  type: string | null;
  tags: string[];
  /** Custom fields by name, values as paperless stores them. */
  fields: Record<string, unknown>;
  /** The document's date, YYYY-MM-DD. */
  created: string;
  /**
   * Its newest file (paperless versions, newest first; the root when it has none): the one a download serves. Its checksum
   * differs from `checksum` once someone adds a new version of the file (owner P13: a newer file). version: its id.
   */
  newest: { checksum: string; version: VersionId };
};

/**
 * Set semantics, safe to repeat; one write, so a `reimb:*` state move (add one, remove the others) lands together.
 * Tags, types and correspondents are created when missing; a custom field must already exist (task 3.13).
 */
export type Annotation = {
  type?: string;
  correspondent?: string;
  addTags?: readonly string[];
  removeTags?: readonly string[];
  fields?: Record<string, string | number | null>;
  /** Hands the document to the paperless user with this email (its owner); paperless lets only its owner or an admin do it. */
  owner?: string;
};

/** fields: custom fields by name, set on the new document as it is consumed (an Expense ID links it to that payment). */
export type UploadMeta = { filename: string; mime: string; title?: string; fields?: Record<string, string> };

export type Failure =
  /** Network, timeout or a 5xx/429: try again later. */
  | { status: "unavailable"; reason: "network" | "timeout" | "server" }
  | { status: "not_found" }
  /** download: the file is over the size Dues reads (MAX_BYTES), so it was refused unread. */
  | { status: "too_big" }
  /** 401/403: the token is wrong or the service account lacks a permission. */
  | { status: "refused" }
  /** paperless answered something Dues does not understand, or is not set up as Dues expects. */
  | { status: "contract_mismatch"; detail: string };

export type Result<T> = { status: "ok"; value: T } | Failure;

export type Paperless = {
  getDocument(id: DocumentId): Promise<Result<PaperlessDocument>>;
  /** archive: paperless's searchable PDF when it made one, else the original. version: that version's file; absent: the newest. */
  download(id: DocumentId, kind: "archive" | "original", version?: VersionId): Promise<Result<Uint8Array>>;
  /** no_user / users_share_email: the owner asked for is no Paperless user's email, or more than one's; nothing written. */
  annotate(id: DocumentId, annotation: Annotation): Promise<Result<void> | { status: "no_user" | "users_share_email" }>;
  /**
   * Resolves only once paperless has consumed the file. rejected: paperless's consumer refused it (bad type, or a
   * duplicate where duplicates are refused: then `duplicateOf` names the document already holding it); `detail` is
   * paperless's words, clipped. Any `unavailable` after the POST may still end in a document: check findByChecksum
   * before retrying.
   */
  upload(
    bytes: Uint8Array,
    meta: UploadMeta,
  ): Promise<Result<DocumentId> | { status: "rejected"; detail: string; duplicateOf?: DocumentId }>;
  findByChecksum(sha256: string): Promise<Result<DocumentId | null>>;
  /** Documents still tagged `inbox`, added between the two moments, that Dues' own account does not own. */
  listInbox(addedAfter: Date, addedBefore: Date): Promise<Result<DocumentId[]>>;
};
