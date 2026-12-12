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
 * Per field, over every expected invoice: value right; reference boxes; of those, box right (covers the whole value)
 * and not located; wrong: a box that is not right, or a box drawn where the bill prints no such value.
 */
export type Count = { invoices: number; value: number; boxes: number; box: number; not_located: number; wrong: number };
export type Scores = Record<ScoredField, Count>;

const Box = z.strictObject({ page: z.number().int().min(0), rect: z.tuple([z.number(), z.number(), z.number(), z.number()]) });
const printed = z.string().nullable();
const Expected = z.strictObject({
  invoices: z.array(z.strictObject({
    kind: RawExtraction.shape.invoices.element.shape.kind,
    vendor_name: printed, vendor_gstin: printed, bill_number: printed, bill_date: printed, grand_total: printed,
    boxes: z.strictObject({ vendor_gstin: Box, bill_number: Box, bill_date: Box, grand_total: Box }).partial(),
  })).min(1),
});

const DOCUMENT: Record<string, string> = { "document.pdf": "application/pdf", "document.jpg": "image/jpeg", "document.jpeg": "image/jpeg", "document.png": "image/png" };

export async function score(goldDir: string, c: Combination): Promise<Scores> {
  const s = Object.fromEntries(FIELDS.map((f) => [f, { invoices: 0, value: 0, boxes: 0, box: 0, not_located: 0, wrong: 0 }])) as Scores;
  const read = reader(c.extractor);
  const bills = readdirSync(goldDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const [n, bill] of bills.entries()) {
    const dir = join(goldDir, bill), files = readdirSync(dir);
    const parsed = Expected.safeParse(JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")));
    const doc = files.find((f) => f in DOCUMENT);
    if (!parsed.success || !doc) throw new Error(`gold bill ${n + 1} of ${bills.length}: ${doc ? "expected.json does not match the format" : "no document.*"}`);
    const bytes = new Uint8Array(readFileSync(join(dir, doc)));
    const pages = await c.pageText.read({ bytes, mime: DOCUMENT[doc], checksum: createHash("sha256").update(bytes).digest("hex") });
    const images = files.filter((f) => /^page-\d+\.jpe?g$/.test(f)).sort((a, b) => parseInt(a.slice(5)) - parseInt(b.slice(5))).map((f) => new Uint8Array(readFileSync(join(dir, f))));
    // the production read path; its last attempt, so an unavailable reader is "couldn't read" and scores wrong, not retried.
    const outcome = await read.read({ images, pages }, READ_RETRY.attempts);
    const got = outcome.kind === "reading" ? outcome.extraction.invoices : [];
    // ponytail: invoices pair by position; a reader that orders a multi-invoice file differently scores wrong.
    parsed.data.invoices.forEach((want, i) => {
      const inv = got[i];
      const found = inv && Array.isArray(pages) ? c.locate(inv, pages) : undefined;
      for (const f of FIELDS) {
        const t = s[f];
        t.invoices++;
        if (inv && same(f, inv[f], want[f])) t.value++;
        if (f === "kind" || f === "vendor_name") continue;
        const ref = want.boxes[f], at = found?.[f as Field];
        if (ref) t.boxes++;
        if (at?.status !== "located") { if (ref) t.not_located++; continue; }
        if (ref && covers(at.boxes[0], ref)) t.box++; else t.wrong++;
      }
    });
  }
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
 * Box right: on the reference's page, covering all of the reference box (so a sliver never scores) and reaching no
 * more than one reference line height past it on any side (so a box over half the page never scores either).
 */
// ponytail: slack is a quarter of the line height, for hand-drawn reference boxes; tighten if the gold set shows loose boxes passing.
function covers(at: { page: number; quad: Quad }, ref: z.infer<typeof Box>) {
  const xs = at.quad.map((p) => p[0]), ys = at.quad.map((p) => p[1]);
  const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const [r0, s0, r1, s1] = ref.rect, h = s1 - s0, slack = h / 4;
  return at.page === ref.page
    && x0 <= r0 + slack && y0 <= s0 + slack && x1 >= r1 - slack && y1 >= s1 - slack
    && x0 >= r0 - h && y0 >= s0 - h && x1 <= r1 + h && y1 <= s1 + h;
}

const COLUMNS = ["invoices", "value", "boxes", "box", "not_located", "wrong"] as const;
const HEAD = ["field", "invoices", "value right", "boxes", "box right", "not located", "wrong"];
const pad = (cells: (string | number)[]) => cells.map((c, i) => String(c).padEnd(i ? 12 : 14)).join("").trimEnd();
export function table(s: Scores) {
  return [pad(HEAD), ...FIELDS.map((f) => pad([f, ...COLUMNS.map((k) => (f === "kind" || f === "vendor_name") && k !== "invoices" && k !== "value" ? "-" : s[f][k])]))].join("\n");
}

/** What the candidate does worse than the baseline: fewer right values or boxes, or more wrong boxes, on any field. */
export function compare(candidate: Scores, baseline: Scores): string[] {
  return FIELDS.flatMap((f) => {
    const [c, b] = [candidate[f], baseline[f]];
    if (c.invoices !== b.invoices || c.boxes !== b.boxes) return [`${f}: the gold set has ${c.invoices} invoices, the baseline ${b.invoices}; record the current combination again`];
    return [
      ...(c.value < b.value ? [`${f}: value right ${c.value} < ${b.value}`] : []),
      ...(c.box < b.box ? [`${f}: box right ${c.box} < ${b.box}`] : []),
      ...(c.wrong > b.wrong ? [`${f}: wrong ${c.wrong} > ${b.wrong}`] : []),
    ];
  });
}

// ---- CLI: bun evals/gate.ts [--page-text a,b] [--record]; gold set from DUES_GOLD_SET or --gold <dir> ----

// ponytail: one Extractor and one Locator are built; a swap adds its name here.
const EXTRACTORS: Record<string, () => Extractor> = { "claude-cli": () => claudeCli() };
const BASELINE = new URL("baseline.json", import.meta.url);

async function main(argv: string[]) {
  const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
  const gold = arg("gold") ?? process.env.DUES_GOLD_SET;
  const extractor = arg("extractor") ?? "claude-cli";
  const config = PageTextConfig.safeParse((arg("page-text") ?? "pdfium-text-layer").split(",").map((name) => ({ name })));
  if (!gold || !existsSync(gold) || !config.success || !EXTRACTORS[extractor]) {
    console.error("usage: bun evals/gate.ts --gold <dir> (or DUES_GOLD_SET) [--page-text pdfium-text-layer,...] [--extractor claude-cli] [--record]");
    return 2;
  }
  const name = `${config.data.map((p) => p.name).join("+")} x ${extractor} x locate`;
  const scores = await score(gold, { pageText: pageText(fromConfig(config.data)), extractor: EXTRACTORS[extractor](), locate });
  console.log(`${name}\n${table(scores)}`);
  if (argv.includes("--record")) {
    writeFileSync(BASELINE, `${JSON.stringify({ combination: name, scores }, null, 2)}\n`);
    console.log("recorded as the baseline");
    return 0;
  }
  if (!existsSync(BASELINE)) { console.error("no baseline: run the current combination with --record first"); return 2; }
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  const worse = compare(scores, baseline.scores);
  console.log(worse.length ? `FAIL against ${baseline.combination}:\n${worse.join("\n")}` : `pass: not below ${baseline.combination} on any field`);
  return worse.length ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
