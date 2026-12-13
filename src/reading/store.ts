import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { readings } from "@/src/db/schema";
import { RawExtraction, type ReaderSource } from "./extractor";
import type { Reading } from "./fold";

// The Readings store (design §3 "Readings", task 3.2b): append-only, one Reading per document and reader (name, model,
// version), so a repeated or resumed read adds nothing. It holds the RawExtraction only: never page text or a prompt.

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

export function createReadings(db: NodePgDatabase) {
  return {
    async add(r: NewReading) {
      const { name: extractor, model, version, family } = r.source;
      await db
        .insert(readings)
        .values({ paperlessId: r.paperlessId, checksum: r.checksum, extractor, model, version, family, by: r.by, claimantId: r.claimantId, extraction: RawExtraction.parse(r.extraction) })
        .onConflictDoNothing({ target: [readings.paperlessId, readings.extractor, readings.model, readings.version] });
    },
    /** A document's Readings, as the fold takes them; each named by its reader. */
    async of(paperlessId: number): Promise<Reading[]> {
      const rows = await db.select().from(readings).where(eq(readings.paperlessId, paperlessId)).orderBy(readings.id);
      return rows.map((r) => ({ id: `${r.extractor}/${r.model}/${r.version}`, family: r.family, extraction: RawExtraction.parse(r.extraction) }));
    },
  };
}
