import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { claudeCli } from "../src/reading/claude-cli";
import { RawExtraction, type Extractor } from "../src/reading/extractor";
import { locate, type Field } from "../src/reading/locator";
import { PageTextConfig, pageText, type PageText, type Quad } from "../src/reading/page-text";
import { fromConfig } from "../src/reading/pdfium-text-layer";
import { printedRupees } from "../src/reading/printed";
import { READ_RETRY, reader } from "../src/reading/read";

// The gold-set gate (task 3.2k, ADR 0007 swap rule): runs a PageText x Extractor x Locator combination over a gold set
// kept outside the repo, scores each field, and fails a swap that scores below the recorded baseline on any field.
// The gold set holds real bills: only aggregate counts ever leave this file, never a bill's values, text or folder name.
// Format: evals/README.md.

export type Combination = { pageText: PageText; extractor: Extractor; locate: typeof locate };
const FIELDS = ["kind", "vendor_name", "vendor_gstin", "bill_number", "bill_date", "grand_total"] as const;
type ScoredField = (typeof FIELDS)[number];
/**
 * Per field, over every expected bill: value right; reference boxes; of those, box right (covers the whole value) and
 * not located; wrong: a box that is not right, a box drawn where the bill prints no such value, or a value given for a
 * bill the file does not print.
 */
const tally = z.number().int().min(0);
const Count = z.strictObject({ bills: tally, value: tally, boxes: tally, box: tally, not_located: tally, wrong: tally });
export type Count = z.infer<typeof Count>;
const ScoresSchema = z.strictObject(Object.fromEntries(FIELDS.map((f) => [f, Count])) as Record<ScoredField, typeof Count>);
export type Scores = z.infer<typeof ScoresSchema>;
/** evals/baseline.json: the recorded combination, the hash of the gold set it was scored on, and its scores. */
export const Baseline = z.strictObject({ combination: z.string().min(1), gold: z.string().regex(/^[0-9a-f]{64}$/), scores: ScoresSchema });

const Box = z.strictObject({
  page: z.number().int().min(0),
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]).refine(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0, "x0 < x1 and y0 < y1"),
  // text: the union of the value's characters in the text layer (the default); hand: drawn and checked by hand on a raster bill.
  source: z.enum(["text", "hand"]).default("text"),
});
const printed = z.string().nullable();
const BOXED = ["vendor_gstin", "bill_number", "bill_date", "grand_total"] as const;
const Expected = z.strictObject({
  invoices: z.array(z.strictObject({
    kind: RawExtraction.shape.invoices.element.shape.kind,
    vendor_name: printed, vendor_gstin: printed, bill_number: printed, bill_date: printed, grand_total: printed,
    boxes: z.strictObject({ vendor_gstin: Box, bill_number: Box, bill_date: Box, grand_total: Box }).partial(),
  }).refine((b) => BOXED.every((f) => (b[f] === null) === !b.boxes[f]), "a reference box for each printed value, and none for a value not printed")).min(1),
});

const DOCUMENT: Record<string, string> = { "document.pdf": "application/pdf", "document.jpg": "image/jpeg", "document.jpeg": "image/jpeg", "document.png": "image/png" };

/** A gold set problem, worded by position only: safe to print. */
export class GoldSetError extends Error {}

type GoldBill = { expected: z.infer<typeof Expected>; doc: string; bytes: Uint8Array; images: Uint8Array[] };

/**
 * Reads and checks every gold bill before any is scored, and hashes the set: each bill's expected.json and files, in
 * any folder order and under any folder names. Every failure is reported by position, never by folder or content.
 */
// ponytail: holds the whole gold set in memory; stream bill by bill if it outgrows a few hundred bills.
export function load(goldDir: string): { bills: GoldBill[]; hash: string } {
  let names: string[];
  try { names = readdirSync(goldDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
  catch { throw new GoldSetError("the gold set folder could not be read"); }
  if (!names.length) throw new GoldSetError("the gold set has no bills");
  const hashes: string[] = [];
  const bills = names.map((name, n) => {
    const fail = (problem: string) => new GoldSetError(`gold bill ${n + 1} of ${names.length}: ${problem}`);
    const dir = join(goldDir, name);
    const file = (f: string) => { try { return readFileSync(join(dir, f)); } catch { throw fail(`${f} could not be read`); } };
    let files: string[];
    try { files = readdirSync(dir); } catch { throw fail("the folder could not be read"); }
    if (!files.includes("expected.json")) throw fail("no expected.json");
    const text = file("expected.json").toString("utf8");
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw fail("expected.json is not JSON"); }
    const parsed = Expected.safeParse(json);
    if (!parsed.success) throw fail("expected.json does not match the format");
    const doc = files.find((f) => f in DOCUMENT);
    if (!doc) throw fail("no document.*");
    const pageFiles = files.filter((f) => /^page-\d+\.jpe?g$/.test(f)).sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5)));
    const bytes = new Uint8Array(file(doc)), images = pageFiles.map((f) => new Uint8Array(file(f)));
    const h = createHash("sha256").update(text);
    for (const [f, b] of [[doc, bytes], ...pageFiles.map((f, i) => [f, images[i]] as const)] as const) h.update(`\0${f}\0`).update(sha256(b));
    hashes.push(h.digest("hex"));
    return { expected: parsed.data, doc, bytes, images };
  });
  return { bills, hash: sha256(hashes.sort().join("\n")) };
}
const sha256 = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Scores every gold bill; refuses (GoldSetError) if the reader could not read any of them, as such a score means nothing. */
export async function score(goldDir: string, c: Combination): Promise<Scores> {
  const s = Object.fromEntries(FIELDS.map((f) => [f, { bills: 0, value: 0, boxes: 0, box: 0, not_located: 0, wrong: 0 }])) as Scores;
  const read = reader(c.extractor);
  const { bills } = load(goldDir), unread: number[] = [];
  for (const [n, { expected, doc, bytes, images }] of bills.entries()) {
    const pages = await c.pageText.read({ bytes, mime: DOCUMENT[doc], checksum: sha256(bytes) });
    // the production read path, at its last attempt, so an unavailable reader is "couldn't read", not retried.
    const outcome = await read.read({ images, pages }, READ_RETRY.attempts);
    if (outcome.kind !== "reading") { unread.push(n + 1); continue; }
    const got = outcome.extraction.invoices;
    // ponytail: bills pair by position; a reader that orders a multi-bill file differently scores wrong.
    expected.invoices.forEach((want, i) => {
      const inv = got[i];
      const found = inv && Array.isArray(pages) ? c.locate(inv, pages) : undefined;
      for (const f of FIELDS) {
        const t = s[f];
        t.bills++;
        if (inv && same(f, inv[f], want[f])) t.value++;
        if (f === "kind" || f === "vendor_name") continue;
        const ref = want.boxes[f], at = found?.[f as Field];
        if (ref) t.boxes++;
        if (at?.status !== "located") { if (ref) t.not_located++; continue; }
        if (ref && covers(at.boxes, ref)) t.box++; else t.wrong++;
      }
    });
    // a bill the file does not print: every value the reader gives for it is wrong.
    for (const extra of got.slice(expected.invoices.length)) for (const f of FIELDS) if (extra[f] !== null) s[f].wrong++;
  }
  if (unread.length) throw new GoldSetError(`the reader could not read ${unread.length} of ${bills.length} gold bills (${unread.map((n) => `bill ${n}`).join(", ")}): nothing recorded or compared`);
  return s;
}

/** Amounts compare as paise; everything else as printed, spacing aside. Not printed (null) matches only null. */
function same(f: ScoredField, got: string | null, want: string | null) {
  if (got === null || want === null) return got === want;
  if (f === "grand_total") { const [a, b] = [printedRupees(got), printedRupees(want)]; return !!a && a.paise === b?.paise; }
  const norm = (t: string) => t.replace(/\s+/g, " ").trim();
  return norm(got) === norm(want);
}

/**
 * Box right: every box on the reference's page, together covering all of the reference box (so a sliver or half a value never scores) and
 * reaching no more than one reference line height past it on any side (so a box over half the page never scores either).
 * A text-layer reference box is exact, so the box must cover it exactly (to the 0.01pt expected.json is written to); a
 * hand-drawn one on a raster bill gets a quarter line height of slack.
 */
function covers(boxes: { page: number; quad: Quad }[], ref: z.infer<typeof Box>) {
  const xs = boxes.flatMap((b) => b.quad.map((p) => p[0])), ys = boxes.flatMap((b) => b.quad.map((p) => p[1]));
  const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const [r0, s0, r1, s1] = ref.rect, h = s1 - s0, slack = ref.source === "hand" ? h / 4 : 0.01;
  return boxes.every((b) => b.page === ref.page) && x1 > x0 && y1 > y0
    && x0 <= r0 + slack && y0 <= s0 + slack && x1 >= r1 - slack && y1 >= s1 - slack
    && x0 >= r0 - h && y0 >= s0 - h && x1 <= r1 + h && y1 <= s1 + h;
}

const COLUMNS = ["bills", "value", "boxes", "box", "not_located", "wrong"] as const;
const HEAD = ["field", "bills", "value right", "boxes", "box right", "not located", "wrong"];
const pad = (cells: (string | number)[]) => cells.map((c, i) => String(c).padEnd(i ? 12 : 14)).join("").trimEnd();
export function table(s: Scores) {
  return [pad(HEAD), ...FIELDS.map((f) => pad([f, ...COLUMNS.map((k) => (f === "kind" || f === "vendor_name") && (k === "boxes" || k === "box" || k === "not_located") ? "-" : s[f][k])]))].join("\n");
}

/** What the candidate does worse than the baseline: fewer right values or boxes, or more wrong boxes, on any field. */
export function compare(candidate: Scores, baseline: Scores): string[] {
  return FIELDS.flatMap((f) => {
    const [c, b] = [candidate[f], baseline[f]];
    if (c.bills !== b.bills || c.boxes !== b.boxes) return [`${f}: the gold set has ${c.bills} bills, the baseline ${b.bills}; record the current combination again`];
    return [
      ...(c.value < b.value ? [`${f}: value right ${c.value} < ${b.value}`] : []),
      ...(c.box < b.box ? [`${f}: box right ${c.box} < ${b.box}`] : []),
      ...(c.wrong > b.wrong ? [`${f}: wrong ${c.wrong} > ${b.wrong}`] : []),
    ];
  });
}

/**
 * Scores the combination on the gold set, then records it as the baseline or compares it with the baseline. Exit code:
 * 0 recorded or not below, 1 below, 2 refused (a gold set or baseline problem, said by position only, never by content).
 */
export async function gate(o: { gold: string; combination: Combination; name: string; baseline: string | URL; record: boolean }): Promise<number> {
  try {
    const { hash } = load(o.gold);
    let baseline: z.infer<typeof Baseline> | undefined;
    if (!o.record) {
      if (!existsSync(o.baseline)) { console.error("no baseline: run the current combination with --record first"); return 2; }
      let json: unknown;
      try { json = JSON.parse(readFileSync(o.baseline, "utf8")); } catch { json = undefined; }
      const parsed = Baseline.safeParse(json);
      if (!parsed.success) { console.error("baseline.json does not match the format: record the current combination again"); return 2; }
      if (parsed.data.gold !== hash) { console.error("gold set changed: record the current combination again"); return 2; }
      baseline = parsed.data;
    }
    const scores = await score(o.gold, o.combination);
    console.log(`${o.name}\n${table(scores)}`);
    if (!baseline) {
      writeFileSync(o.baseline, `${JSON.stringify({ combination: o.name, gold: hash, scores }, null, 2)}\n`);
      console.log("recorded as the baseline");
      return 0;
    }
    const worse = compare(scores, baseline.scores);
    console.log(worse.length ? `FAIL against ${baseline.combination}:\n${worse.join("\n")}` : `pass: not below ${baseline.combination} on any field`);
    return worse.length ? 1 : 0;
  } catch (e) {
    // a GoldSetError is worded to be safe; any other error's message or stack may hold a path or a bill's text.
    console.error(e instanceof GoldSetError ? e.message : `the gate stopped on an unexpected ${e instanceof Error ? e.name : "error"}`);
    return 2;
  }
}

// ---- CLI: bun evals/gate.ts [--page-text a,b] [--record]; gold set from DUES_GOLD_SET or --gold <dir> ----

// ponytail: one Extractor and one Locator are built; a swap adds its name here.
const EXTRACTORS: Record<string, () => Extractor> = { "claude-cli": () => claudeCli() };

async function main(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const gold = arg("gold") ?? process.env.DUES_GOLD_SET;
  const extractor = arg("extractor") ?? "claude-cli";
  const config = PageTextConfig.safeParse((arg("page-text") ?? "pdfium-text-layer").split(",").map((name) => ({ name })));
  if (!gold || !existsSync(gold) || !config.success || !EXTRACTORS[extractor]) {
    console.error("usage: bun evals/gate.ts --gold <dir> (or DUES_GOLD_SET) [--page-text pdfium-text-layer,...] [--extractor claude-cli] [--record]");
    return 2;
  }
  return gate({
    gold, name: `${config.data.map((p) => p.name).join("+")} x ${extractor} x locate`, record: argv.includes("--record"),
    combination: { pageText: pageText(fromConfig(config.data)), extractor: EXTRACTORS[extractor](), locate },
    baseline: new URL("baseline.json", import.meta.url),
  });
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
