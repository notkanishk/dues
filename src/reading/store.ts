import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { documents, readings } from "@/src/db/schema";
import { familyOf, RawExtraction, type ReaderSource } from "./extractor";
import type { Reading } from "./fold";

// The Readings store (design §3 "Readings", task 3.2b): append-only, one Reading per document and reader (name, model,
// version), so a repeated or resumed read adds nothing. It holds the RawExtraction only: never page text or a prompt.

/** What Dues keeps of a printed name, and of any other printed value (a number, GSTIN, date, amount or label). */
export const MAX_NAME = 200;
export const MAX_ID = 64;
export const clip = (s: string | null | undefined, max: number) => s?.trim().slice(0, max).trim() || null;

export type NewReading = {
  paperlessId: number;
  checksum: string;
  source: ReaderSource;
  /** provider: Intake pulled it; claude_code: a Claimant's own Claude Code pushed it (MCP). */
  by: "provider" | "claude_code";
  /** Whose document it is. */
  claimantId: string;
  extraction: RawExtraction;
};

/** Every printed value clipped as Intake clips it, so no Reading stores more than Dues would ever show. */
const clipped = (e: RawExtraction): RawExtraction => ({
  invoices: e.invoices.map((i) => {
    const out = { ...i };
    for (const k of Object.keys(out) as (keyof typeof out)[]) if (k !== "kind") (out as Record<string, string | null>)[k] = clip(out[k], k === "vendor_name" ? MAX_NAME : MAX_ID);
    return out;
  }),
});

export function createReadings(db: NodePgDatabase) {
  return {
    /**
     * Keeps a Reading; false when the document is not this Claimant's: Dues took it for someone else, or (a pushed
     * Reading) Dues has not taken it yet, so whose it is is not known. Intake reads before it takes a document.
     */
    async add(r: NewReading): Promise<boolean> {
      const [taken] = await db.select({ claimantId: documents.claimantId }).from(documents).where(eq(documents.paperlessId, r.paperlessId));
      if (taken ? taken.claimantId !== r.claimantId : r.by !== "provider") return false;
      const { name: extractor, model, version } = r.source;
      const family = familyOf(r.source);
      await db
        .insert(readings)
        .values({ paperlessId: r.paperlessId, checksum: r.checksum, extractor, model, version, family, by: r.by, claimantId: r.claimantId, extraction: clipped(RawExtraction.parse(r.extraction)) })
        .onConflictDoNothing({ target: [readings.paperlessId, readings.extractor, readings.model, readings.version] });
      return true;
    },
    /**
     * What this reader (name, model, version) already read of the same file, for any document and any Claimant: one who
     * holds the same file holds the same values. Pulled Readings only; a pushed one is a Claimant's own.
     */
    // ponytail: no index on readings.checksum; a scan is fine at a lab's volume, add one if this shows up slow.
    async earlierReading(checksum: string, source: ReaderSource): Promise<RawExtraction | null> {
      const [row] = await db
        .select({ extraction: readings.extraction })
        .from(readings)
        .where(and(eq(readings.checksum, checksum), eq(readings.extractor, source.name), eq(readings.model, source.model), eq(readings.version, source.version), eq(readings.by, "provider")))
        .orderBy(readings.id)
        .limit(1);
      return row ? RawExtraction.parse(row.extraction) : null;
    },
    /**
     * A document's Readings for its Claimant, as the fold takes them; each named as the Claimant is told who read it: a
     * pushed one is always their own Claude Code (only the document's Claimant may push), a pulled one its provider's name.
     */
    async of(paperlessId: number, claimantId: string): Promise<Reading[]> {
      const rows = await db.select().from(readings).where(and(eq(readings.paperlessId, paperlessId), eq(readings.claimantId, claimantId))).orderBy(readings.id);
      return rows.map((r) => ({ id: `${r.extractor}/${r.model}/${r.version}`, family: r.family, reader: r.by === "claude_code" ? "your Claude Code" : r.extractor, extraction: RawExtraction.parse(r.extraction) }));
    },
  };
}
