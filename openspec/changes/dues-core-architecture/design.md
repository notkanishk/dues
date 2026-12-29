# Design: Dues core architecture

Roadmap phase: this design covers the whole core (Phases 0–5, see Roadmap); the change itself targets **Phase 0–1**.

Related: [proposal](proposal.md) · capability specs under `specs/<capability>/spec.md` (`platform-foundations`, `identity-access`, `expense-tracking`, `document-intake`, `bill-matching`, `paybacks`, `claims`, `duplicate-guard`, `reminders`; written in parallel, this design follows the proposal's capability list, not their exact text) · [FUNCTIONAL.md](../../../docs/spec/FUNCTIONAL.md) · [GLOSSARY.md](../../../GLOSSARY.md) · ADRs [0001](../../../docs/adr/0001-tracker-db-owns-status-paperless-owns-documents.md), [0002](../../../docs/adr/0002-additive-folder-paperless-sync-by-checksum.md), [0003](../../../docs/adr/0003-app-builds-claims-claude-optional.md), [0004](../../../docs/adr/0004-documents-on-dedicated-nfs-dataset.md) · stack research in `docs/research/notes/Tracker stack choice/`. No other changes exist yet.

## Context

Dues follows every Payment a Claimant makes for the lab until the university reimburses it. One invariant drives the product: `Open amount = Payment − Σ Bills − Σ Refunds`. Documents arrive through paperless-ngx (phone share → webhook); Postgres owns status, paperless owns documents (ADR 0001). The app builds Claims itself (ADR 0003). Sign-in is Zitadel OIDC with a `claimant` role.

Constraints that shape the design:

- **One maintainer.** Few moving parts; boring technology; every rule in one place.
- **TypeScript only (ADR 0007, 2026-11-21).** One TypeScript app, Next.js 16 on Bun with Node 26 LTS as fallback (Drizzle, pg-boss, docxtemplater, Gotenberg, onnxruntime-node). Another language or a GPU model joins only as an HTTP Adapter behind an existing port. The web framework (Next.js 16 proposed) awaits the owner's confirmation, so the design stays in Modules and Interfaces, not files and frameworks.
- **The app is the only gate.** The network does not isolate hosts; every read and write is scoped by Claimant inside the app.
- **Money rules.** Integer paise; moments as UTC `timestamptz`; business dates as plain `date`; suggest, then confirm; append-only audit log.
- **Scale is small.** Tens of Claimants, hundreds of Expenses each, a few Claims a month. Correctness and Locality beat throughput everywhere.

Vocabulary used below: **Module**, **Interface** (everything a caller must know: types, invariants, ordering, error modes, config), **Implementation**, **Depth** (Leverage at the Interface), **Seam**, **Adapter**, **Leverage**, **Locality**. One Adapter is a hypothetical Seam; two Adapters make a real one. Seams are introduced only where something actually varies.

## Goals / Non-Goals

**Goals**

- Every money rule and state transition lives in one deep Module with a command-shaped Interface that is also the test surface.
- A change of framework changes Adapters and the shell, not the Module map.
- Reading a bill is a pipeline of swappable parts (PageText, Extractor, Locator, validators) behind language-agnostic contracts; a part in another language or on a GPU joins as an HTTP Adapter (ADR 0007).
- Authorization is enforced at one Seam; no query can forget the Claimant scope.
- Webhooks and Reading submissions are safe to repeat; concurrent documents for one Expense cannot corrupt the Open amount or create twin Expenses.
- External systems (paperless, Gotenberg, Zitadel, Web Push) can be down without losing or corrupting money state.

**Non-Goals**

- UI design (separate track, starts after Phase 1).
- Approvals inside the app, statement upload or parsing, sending email from the app, multi-currency, multi-instance scaling.
- Event sourcing, a generic workflow engine, a plugin system, a repository layer over Postgres.
- Mirroring status into paperless as a source of truth (ADR 0001).

## Module map

```
 driving Adapters (no rules of their own)
 ┌────────┐ ┌───────────────┐ ┌──────────────────┐ ┌──────┐
 │ Web UI │ │ MCP (read)    │ │ paperless webhook│ │ cron │
 └───┬────┘ └──────┬────────┘ └────────┬─────────┘ └──┬───┘
     │ Actor       │ Actor             │ doc id       │
     ▼             ▼                   ▼              ▼
 ┌─────────────────────┐        ┌──────────┐    ┌───────────┐
 │ Claimants (identity)│◀───────│  Intake  │    │ Reminders │
 └─────────────────────┘        └─┬──┬───┬─┘    └──┬─────┬──┘
                       Extractor ◀┘  │   │ commands │     │
                        (Seam)       │   ▼          ▼     ▼
 ┌──────────────┐   Paperless ◀──────┘ ┌──────────────┐ ┌──────────┐
 │ Claim package│──▶ (Seam)  ◀──┐      │    Books     │ │ Notifier │
 └──┬───────────┘               │      │ (pure core + │ │  (Seam)  │
    │ PdfConverter (Seam)       │      │  Matching)   │ └────▲─────┘
    ▼                      ┌────┴────┐ └──────┬───────┘      │
 Gotenberg                 │Reactions│◀─jobs──┤ same tx      │
                           └────┬────┘        ▼              │
                                └──────▶  Postgres ──────────┘
```

Reading pipeline, inside Intake (design §3a): `PageText` (Seam: pdfium-text-layer, ppocr-onnx, canned) gives `Page[]`; `Locator` (pure) turns an invoice plus `Page[]` into boxes; validators (pure) compare proposal, readings and boxes. `Extractor` (Seam) is the third swappable part.

Dependency direction: everything points **towards Books**; Books points at Postgres, the pure Matching rules and an `enqueue` function, and at nothing else. Books never calls paperless, Gotenberg, Zitadel or Web Push.

**Where state lives.** Postgres: Expenses, Bills, Refunds, Claims, Claim lines, Ledger, Payback links, duplicate decisions, Claimant profiles, sessions, tokens, idempotency keys, audit log, job queue, push subscriptions. paperless: every file, its OCR text and checksum. Dues stores only the paperless document ID and SHA-256 checksum. Tags and custom fields written to paperless are a convenience; if they disagree with Postgres, Postgres wins (ADR 0001). The maintainer's Mac folder holds copies only (ADR 0002).

### 1. Books (the deep Module)

Named **Books**, not "ledger", because GLOSSARY reserves **Ledger** for the record of Claim lines. Covers capabilities `expense-tracking`, `paybacks`, `duplicate-guard`, the state half of `claims`, and the audit log of `platform-foundations`.

- **Interface**
  - `execute(actor, command, opts?: {idempotencyKey}) → Ok{events[]} | Rejected{reason}`. One entry point for every write.
  - Command families (exact list belongs to the specs): Expense (`LogExpense`, `LogDocument`, `CreateDraft`, `ConfirmDraft`, `DiscardDraft`, `CorrectExpense`, `Describe`, `CloseExpense`, `MergeExpenses`); Bill (`MarkFulfilled`, `UseProofAsBill`, `CorrectBill`, `ConfirmDiffers`, `CancelBill`, `ReturnBill`, `ConfirmMatch`, `MoveBill`); Refund (`ExpectRefund`, `MarkRefundReceived`; writing a Refund off happens inside `CloseExpense`); Claim (`CreateClaim`, `AddBill`, `RemoveBill`, `AttachClaimForm`, `SubmitClaim`, `RecallClaim`, `MarkReimbursed`); Fund (`CreateFund`, `EditFund`, `ShareFund`, `SetPersonalVersion`, `ResetToTeamVersion`, `ArchiveFund`, `SetAdvance`, `OrderFunds`); Order page (`DetachBill`, `ExpectRefund` for "Item cancelled", `CloseOrder` for "No more invoices" and "Close the order?", `UndoCloseOrder`); Payback (`LinkPayback`, `UndoPaybackLink`); duplicates (`ResolveDuplicate same|different`); `ProposeOrderCandidates`, `PickOrder`; `ImportLedgerLines` (admin).
  - Queries, all taking `actor`: `expenses(filter)`, `expense(id)`, `order(id)` (the Order page), `claims()`, `claim(id)`, `claimSnapshot(id)` (input to Claim package), `attentionSnapshot()` (input to Reminders), `ownsDocument(paperlessId)`, `syncManifest()`.
  - **Invariants** the caller may rely on: `Open amount = Payment − Σ claimable amounts of Bills − Σ Refunds (a partial Refund claimed in full not at all) − Σ written off` always holds in what queries return; money is integer paise; a Bill on a submitted Claim is locked, and so are its Expense's amount, payee, date and Payment method; only `ready` Bills enter a Claim; a Bill never appears on two Claims or twice in the Ledger; every accepted command appends its events to the audit log in the same transaction as the state change; a rejected command changes nothing.
  - **Ordering**: commands for one Claimant are serialised (see D5). Events in one result are in application order.
  - **Error modes** (typed, never thrown for domain reasons): `not_found` (also returned for another Claimant's entity, so existence does not leak), `forbidden`, `invalid_transition`, `locked`, `blocked_duplicate{claimedBy}` (name only, no details of the other Claimant's data), `blocked_check`, `needs_description`, `needs_choice{billIds}` (a close without a choice for each Bill it asks about; expense-tracking "Closing an Expense"), `stale_form`, `idempotency_conflict`, `validation`.
  - **Config**: matching and duplicate thresholds (±10 days, ±7 days, ±₹1) and the Order leftover threshold (₹10, `LEFTOVER_QUESTION_FROM`) as named constants in one place.
- **Hides**: all four state machines; derivation of Expense status, Open amount and "why it's open"; splitting an Order's expected Bill; cancellation → expected Refund; Claim naming and rounding up to whole rupees; the duplicate guard (block and warn, remembered "different" pairs); Payback linking and undo; Matching; tracker ID allocation (`E-…`, `B-…`); locking; the audit log; idempotency records; the Claimant scope.
- **Implementation shape**: functional core, imperative shell. Core: `decide(slice, command, actor, now) → events | rejection` and `apply(slice, event) → slice`, pure. Shell: open transaction → take lock(s) → load the slice the command touches → `decide` → `apply` → write changed rows, audit rows and follow-up jobs → commit.
- **Dependencies**: Postgres; a clock (passed in); an `enqueue(tx, job)` function (passed in); Matching (pure, called inside `decide`).
- **Seams**: none towards the store (D3). `enqueue` has two Adapters: the real queue and a recording list in tests.
- **Tested through its Interface**: scenario tests issue commands through `execute` against a real Postgres and assert on events, rejections and query results; one scenario per state transition and money rule, mirroring the spec scenarios. Property tests on the pure core: for any command sequence, Open amount equals recomputation from Bills and Refunds, and folding `apply` over the emitted events reproduces the stored state (proves the audit log is complete). Concurrency tests run two commands in parallel (D5).

### 2. Matching (pure, inside Books' boundary)

- **Interface**: `propose(documentFacts, candidateExpenses, config) → Proposal`, where Proposal is one of `attach(expense)`, `attachWithCheck(best, others[])`, `newExpense`, `attachProof(expense)`, `samePaymentSuggestion(expense)`, `mergeSuggestion(expenses[])`. Deterministic; no I/O; never returns an Expense outside the candidates it was given.
- **Hides**: vendor/payee similarity, date windows, amount tolerance, exact-ID short-circuit (Expense ID or order number), tie-breaking, the "one Payment for several invoices" sum search.
- **Why separate from the rest of Books' core**: it is the part most likely to be tuned (capability `bill-matching`), and its tests are a table of fixtures → Proposal. Deletion test: delete it and the scoring spreads through `decide` for `LogDocument`; kept.
- **Dependencies / Seams**: none. Only caller: Books.

### 3. Extractor (pulled providers) and Readings (ADR 0006)

One contract, one reader. A provider is `Document → RawExtraction`, called by Dues (since 3 Dec 2026 the Claude Code CLI on the server, ADR 0006 amendment); it reads each bill once (owner Q15, Q18, 14 Dec 2026). The Claimant's own Claude Code pushing Readings over MCP is dropped by owner Q15, 14 Dec 2026.

- **Port** `Extractor.extract({images[], textLayer?, schema}) → RawExtraction | unavailable | refused | contract_mismatch`.
  - `RawExtraction` (contract 2): `{ invoices: [{ kind, vendor_name, vendor_gstin, bill_number, bill_date, grand_total, …, each with its printed label }] }`, values **as printed**. Defined once in Zod (`src/reading/extractor.ts`); the JSON Schema generated from it is sent to the CLI as `--json-schema`, is the MCP tool input, and is the fixture format.
  - **Invariants**: no conversion, no confidence, no Claimant data; a file may hold several invoices; unreadable fields are null, never guessed.
  - **Error modes**, each with a reason:
    - `unavailable{reason: quota | transient | version | timeout | not_installed}`: retry later; bounded retry belongs to the caller, which uses the reason to choose when. `not_installed`: the CLI is missing from the image, or `/run/dues-reader` from the worker, a deploy fault. `transient` includes a run whose output passed 1 MiB.
    - `refused`: signed out, expired or revoked (API 401/403, or an error result saying the CLI is not logged in); skip this reader until someone signs in again. Intake records it (`reader_signed_out`): an admin sees one item until the worker restarts or a read succeeds, and the documents that waited are swept once at the next worker start (owner H3, H4, 14 Dec 2026).
    - `contract_mismatch{reason: invalid | model_refusal | suspicious}`: no usable reading. `suspicious` means the bill tried to make the reader do more than read; that reading is never used.
- **The reader call** (`src/reading/read.ts`, tasks 3.1a, 3.2c, 3.2d): what Intake calls, `reader(extractor).read({images, pages}, attempt)`, one reader per worker process. It sends the document's PageText words beside the images (a text PDF's text layer, a raster bill's OCR; none when no page has words), and answers `reading` (store it), `retry{afterMs}` (`unavailable`: read again as the next attempt after the delay `READ_RETRY` names for its reason, at most 4 reads in all) or `couldnt_read{reason}` (store no Reading: out of attempts, a `contract_mismatch` of any reason, or `refused`, after which that reader sends nothing more until signing in again recreates the worker).
- **Adapters**:
  - `claude-cli`: the Claude Code CLI, headless, model Claude Opus 5.5, one run per bill, one run at a time per worker process, so one bill's directory at a time exists under `/run/dues-reader`. It replaces `openai-compatible` and BharatCode (owner, 3 Dec 2026).
  - `canned`: fake for tests.
  - Two Adapters, a real Seam. No rules Adapter. An `openai-compatible` Adapter (for example Gemma on the GPU host) can return as a third.
- **Config**: one reader, no rows. The worker's environment holds exactly one credential, `CLAUDE_CODE_OAUTH_TOKEN` (a subscription token, owner's choice) or `ANTHROPIC_API_KEY` (a Console API key, which adds `--bare`), written by the host command `dues-claude-login`. No other config.
- **Privacy**: every Claimant's bills go to Anthropic (owner decision C1, 3 Dec 2026). There is no per-Claimant opt-in for this reader. The credential reaches only the worker and, from it, only the CLI. Each run sees only that bill's files: a fresh directory under `/run/dues-reader` (a tmpfs in the read-only worker) with its pages and text layer, an empty per-run config dir, only the Read tool, allowed only for `./**`, with `/proc`, `/app`, `/etc`, `/root`, `/home`, `/var`, `/tmp`, `/sys`, `/dev` and `/opt` denied and reads outside the directory blocked, no MCP, no CLAUDE.md files, an allow-listed environment. Bill content never goes into argv or logs.
- **Hides**: the prompt; writing the pages and text layer into the run's directory; the flags and isolation; the schema request; classifying the outcome from the result's fields (its text only on an error result, to tell a missing login; a bill's text can be echoed in a success); the timeout and stopping the CLI's whole process group. Page rendering (text PDF: text layer + 100 dpi image; other PDFs 200 dpi; photos ≤ 2048 px; ≤ 4 pages) produces the port's `images[]` before the call.
- **Tested through its Interface**: the `claude-cli` Adapter against a fake `claude` executable on PATH that records its argv, environment, working directory and files and replays result outputs; no real Claude calls in tests. A test call on the host (`dues-claude-status`) after each sign-in.

**Readings.** Every result is stored as a Reading `{documentRef, checksum, extractor{name, model, version}, by: provider, actor, raw, at}` (`by: claude-code`, a pushed Reading, is dropped by owner Q15, 14 Dec 2026): append-only, unique on (document, extractor name, model, version). A file this reader (same name, model, version) already read for another document is not read again: that Reading is kept as this document's, for its own Claimant, and folded the same way. The proposal is an order-independent fold over a document's Readings: Intake converts printed values (paise, ISO dates with plausibility checks, handwritten `2270-00` = ₹2,270.00), runs validators (GSTIN check digit, 12-digit UPI reference, value grounded in the page text, via the Locator; the list is §3a) and derives confidence from validators. A second Reading only adds care: Readings that differ stop total, date, bill number and GSTIN (compared after conversion, bill numbers ignoring spaces and case only, not the duplicate guard's separator-dropping `normaliseBillNo`; vendor and description never stop, the page value shows and the other stays on record); a candidate names no reader (one reader reads, owner 14 Dec 2026); a differing total's candidate that equals the Payment or is found exactly on the page under a total label (the Locator's `labelled`, a total's own label) is choice 1 only when it is the only one, else the fold sets `choose` ("Choose 1 or 2"); agreement removes no stop and never confirms. One reader reads each bill (owner, 14 Dec 2026), so there is no model-family vote and no "Two readings agree"; the `readings.family` column stays, unused. Handwritten bills never auto-accept. The fold (`src/reading/fold.ts`) takes the Readings, the PageText pages, the configured validators and the confirmed fields, and returns per invoice and field the converted value, its box, the signals, and clean or a stop with its reasons. It also takes today's date. A field is clean only under its label on the page; over-stopping is the accepted cost, a wrong clean total can reach a claim. The Locator reports whether the box it picks is labelled: the reader's label words are the words just before the box, both compared as lower-case words with `INR`, `Rs`, `₹` and brackets dropped. On the box's line they are the nearest words to its left, with no number between and a gap of at most 3 line heights (a currency word bridges); when the box starts its line, they end the line immediately above, at most 1.5 line heights above and over the box. A header over a column of two or more numbers labels none of them, and a count with its unit (`Nos`, `Pcs`, `Qty`) breaks a label: `Total 3 Nos ₹4,720.00` labels nothing. The fold stops on `label_risk` unless the box is labelled and the label is the field's own. A total's label is, as the whole label, one of `grand total`, `total amount`, `net amount`, `net payable`, `amount payable`, `invoice total`, `total payable`, `bill amount` or a bare `total`; nothing else (`Total Savings`, `Total Due`, `Amount Paid`, `Sub Total`, `Total incl. taxes`…). Totals are judged across the whole document (`several_totals`): every amount on any page under a total label is a candidate, and the read total is clean only if it is the one distinct candidate value, or both the largest and the last candidate (reading order, last page last); a bare `Total` is clean only if no more specific total label appears anywhere on the document. A bill date's label names the invoice or bill (`Invoice Date`, `Bill Date`, `Inv Date`, `Date of Invoice`), or is a bare `Date` or `Dated` when no other date label appears on the document; never a due, delivery, acknowledgement, order, dispatch, e-way, supply, PO, challan, payment, validity or printed date. A bill number's label holds invoice, inv or bill, and not against, original, proforma, credit note, debit note, ref, reference, order, PO, e-way, ack or challan; a receipt's own `Bill No.` stays clean by design, a `Receipt No.` stops (owner, Q38). Its own plausibility rules hold whatever validators are configured: a total above zero and at most ₹10,00,00,000.00; a bill date not after today and not older than 18 months (both named constants, the owner may move them; `implausible_date`); a two-digit year only within 2000 to this year, else no date. A vendor is found on the page only as whole words, with at least 3 letters. Readings with duplicate ids stop every field (`duplicate_reading`); a field confirmed as none stays confirmed. No Readings, or Readings with no invoices, fold to `[]`: nothing read, which the caller tells apart from a document with no Readings. Page labels alone cannot guarantee a total (four review rounds each found a new layout), so the fold also takes the Payment matched to the document's Expense and makes the comparison itself (owner, Q42, 12 Dec 2026): a total is clean only when the page-label rules pass, the document holds one invoice (Readings with several invoices stop every total and bill date, `several_invoices`), and the Expense's other confirmed Bills plus it equal the Payment exactly, so a one-Bill Expense's total equals the Payment and any Bill that leaves room stops (`conflict` otherwise, Bill review UX §2.2); a bill date is clean only within 10 days of the Payment date (`PAYMENT_DAYS`, `conflict`), an ISO `YYYY-MM-DD` that is never parsed month-first; any other Payment date stops. The Payment must come from outside the document: when any Reading calls it a Payment proof, its total and bill date always stop (`no_payment`). Other Bills' totals are never negative. With no Payment matched yet the total and the date stop (`no_payment`): invoice-first bills always get one look. Agreeing with the Payment never removes a page stop. Reviewing the folded proposal field by field is designed in `docs/research/notes/Bill review UX/design.md` §7 (variant R, approved 21 Nov 2026); see ADRs 0008 and 0009.

**Extraction approach and verdict (task 1.1; prototype on branch `prototype/explorations`, data stays in `private/`).** Scored on a gold set of 42 real bills with a GLM vision model, through the one provider Adapter. Only aggregate counts and verdicts are recorded here.

- **Keep.** For text PDFs, send the PDF text layer plus a 100 dpi page image: 0 broken fields and 55% fewer prompt tokens than the text layer plus a 200 dpi image.
- **Keep (raster bills).** The Extractor sends PageText (`ppocr-onnx`) text beside the image, as text PDFs already send their text layer. On 24 raster bills, 2 runs: date right 19–20 to 20–21, bill number 14–15 to 15–16, total and GSTIN unchanged; +18% prompt tokens; run-to-run agreement 114/120 against 113/120.
- **Drop.** Text only (no image); a 1280 px cap (it broke GSTINs); document crop; a 2048 px upscale (worse); region bands; paperless's Tesseract text added to the prompt for raster images (no gain, +18% tokens over the raster baseline). Text from PP-OCR is a different case; see Keep.
- **No second reading by trigger.** Triggers that call for a second reading caught only 5 of 8 bills with a wrong key field (the keep rule needed ≥ 80%). Agreement between two model families works for totals but not for dates and bill numbers: 6 cases where both families agree on the wrong value. Agreement raises confidence; it never replaces review (ADR 0009).
- **Paperless's role: nothing before the model; two jobs after it.** It keeps the archive file (the page source for PageText) and the checksum, which catches duplicate uploads. Its OCR text is no longer used for grounding: it found 40 of 77 values on raster bills against 66 for PP-OCRv6 (ADR 0007). Its own created date is dropped as a Reading (15 right, 6 wrong, 17 none of 38).
- **Grounding rules** (validator rules, unchanged): an ambiguous numeric date does not count as grounded; a total must be > 0; a bill number carries label risk (a "Reference Number" read as the bill number).
- **Boxes** now come from PageText plus the Locator over paperless's archive PDF (§3a, evidence in ADR 0007). Scored strictly (a box is right only if it covers the whole value; on raster pages against hand-checked reference boxes), total / date / bill number / GSTIN: on 14 text PDFs the text layer boxes 14 / 14 / 13 / 13 of 14 / 14 / 14 / 13, and PP-OCRv6 small run on the same pages matches it; on 24 photos and scans, small plus the `medium` second pass boxes 22 / 16 / 15 / 13 of 24 / 21 / 16 / 13, with no wrong box (21 Nov 2026). The earlier figure of 34 / 28 / 28 / 26 on 38 bills counted boxes found, not boxes right. Photos and handwriting are sometimes not located; the review UI then shows "not located" with no box.
- **Review.** What the Claimant sees and does with these boxes and values is in `docs/research/notes/Bill review UX/design.md` §7 (variant R, approved 21 Nov 2026) and ADRs 0008 and 0009; not restated here. The differing-values stop, the no-default total and the "Reading arrives while open" line are behaviour decided 21–22 Nov 2026 in `docs/research/notes/Claude Code checks UX/decisions.md`; visuals pending.
- **Rendering is now:** text PDF = text layer + 100 dpi image; other PDFs and photos = images as above. The contract (`RawExtraction`, contract 2) is frozen (task 1.6, ADR 0007).

### 3a. Reading pipeline: PageText, Locator, validators (ADR 0007)

Three parts sit between a stored document and a highlighted, validated proposal. Each can be swapped by config; every swap passes the gold-set gate (swap rule below).

**PageText (Seam).**

- **Interface**: `read({bytes, mime, checksum}) → Page[] | unavailable`; `checksum` is the stored document's SHA-256, the first part of the cache key. `Page = {width, height, source{name, model, version}, words: [{text, quad, conf?}]}`, in page points.
- **Adapters**:
  - `pdfium-text-layer`: `@embedpdf/pdfium` character boxes grouped into words; exact; about 0.01 s a page.
  - `ppocr-onnx`: PP-OCRv6 through `onnxruntime-node`. Config tier `tiny | small | medium`, default `small`; `intraOpNumThreads` 2 (the thread cap is what made it fast: 13.9 s to 2.95 s a page); one page per worker to bound memory. `small` took 2.95 s a page and 2.7 GB; `medium` 8.5 s a page and 3.4 GB for a 6-page worker, and over 38 bills located only 2 more totals and 2 more dates. So `medium` runs again only on raster pages, for fields the `small` pass left not located, as a background job. Model files with denormal weights zeroed are harmless but not the speed fix (no gain on AMD Zen 3). The ocr-node library pads each page by about 10 px before detection; word boxes subtract the pad so they sit in page coordinates. It returns **word boxes**, cut from each recognised line at the character positions the recogniser's CTC decoding gives, never by splitting a line box in proportion to its characters. A word box starts a full character width left of its first CTC position, because the recogniser places characters slightly right of where they are printed. The line-to-page transform is copied before its native buffer is freed (reading it after free collapsed every word to the line start). (Owner check, 21 Nov 2026: a proportional split put a GSTIN box beside the GSTIN, because the OCR line also held text from the next table cell.)
  - `canned`: fake for tests.
  - Later: `http-ocr` for a GPU service (for example Nemotron OCR v2 or PaddleOCR-VL), the same port in any language.
- **Config**: `pageText: [{name, …}]`, in order. A born-digital page with a text layer uses it; other pages use OCR. Routing is hidden from callers.
- **Hides**: rasterising, the worker pool, model files, thread caps.
- **Caching**: results are stored per (document checksum, source name, model, version), so boxes are reproducible and are recomputed when a source changes.

**Locator (pure Module, no Seam).**

- **Interface**: `locate(invoice: RawExtraction invoice, pages: Page[]) → per field {boxes: [{page, quad}], source} | not_located`.
- **Hides**: the matcher: digit look-alikes (O/0, l/1, S/5, B/8, Z/2); bill number and GSTIN compared on letters and digits only, look-alikes folded, 1 edit at 8+ characters or 2 at 14+; handwritten `2270-00` amounts; dates with spaced separators; and `pick`, which keeps the match whose preceding text best fits the printed label.
- **Invariants** (owner check of the bake-off overlays, 21 Nov 2026):
  - Never a box without a match (variant R). A value that is not located (for example a handwritten date) shows no box.
  - **A box covers the whole value.** The value may span several words (a handwritten `4` apart from `331`, rupees and paise in separate columns); the box is the union of all of them. A match on only part of the value's digits is not a match, so it gives `not_located`, never a partial box.
  - **A degenerate box is not a match.** A box far narrower than the value's characters need at that line height (a sliver) means the value is `not_located` and no box is drawn. A box that merely exists never scores as right; the gate checks it covers the whole value. (An owner-ordered visual check found 10 of the experiment's "located" raster boxes were slivers of about 6 px covering none of the value.)
  - **One box per field.** When the same value is printed twice (an e-invoice acknowledgement date and the bill date), `pick` keeps the one whose label fits.
- Model grounding is not an Adapter. It is a hypothetical Seam, added only if the gate shows a need.

**Validators ("comparing").** The fold's validators are a named list of pure functions `(proposal, located) → Signal`, chosen by config: grounded-in-text (via the Locator), arithmetic, GSTIN check digit, UPI reference, plausibility (cross-family agreement removed with the second reader, owner 14 Dec 2026). Adding or removing one is a config change.

**Extractor** (§3): for raster bills it now sends PageText text beside the image, as it does the text layer for text PDFs (decided 21 Nov 2026; evidence in §3). The Extractor's prompt therefore depends on a PageText read finishing first for raster pages.

**Swap rule.** Any Adapter or validator change must pass the gold-set gate. A script in `evals/` runs any PageText x Extractor x Locator combination against a private gold set kept outside the repo and prints the per-field table. A box counts as right only if it covers the whole value: on text pages, every character box of the value from the text layer; on raster pages, a hand-checked reference box for that field (an overlap with another engine is not enough). The swap must not score below the current one on any field. Only aggregate numbers are recorded.

**Tested through its Interface**: PageText contract tests against fictional PDFs and the canned fake; Locator as a table of fictional pages and values to boxes; each validator as a table; the gate on the private gold set.

### 4. Paperless (Adapter Module)

- **Interface**: `getDocument(id) → {id, ownerUsername, checksum, mime, text, type, tags, fields, created}`; `download(id, "archive" | "original") → bytes`; `annotate(id, {type?, correspondent?, addTags?, removeTags?, fields?})` (set semantics, safe to repeat; one API call, so a state move is add one `reimb:*` and remove the other two together: `bulk_edit` `modify_tags` or a PATCH with the full tag set); `upload(bytes, meta) → id` (resolves only when paperless has finished consuming); `findByChecksum(sha256) → id?`; `listInbox(olderThan) → ids`.
  - **Error modes**: `not_found`, `unavailable` (network, timeout, 5xx/429: retry), `refused` (401/403: token or a missing permission), `contract_mismatch` (a response that does not parse, 400/406, a custom field paperless lacks), `too_big` (a download over 50 MB, refused unread); `upload` also `rejected` (paperless's consumer refused the file). Returned, never thrown.
  - **API**: version 10 pinned in the `Accept` header, served by paperless-ngx 3.0.0 to 3.5.1 (`src/paperless/http.ts` cites the source).
- **Hides**: the service-account token, tag / type / custom-field ID lookup and creation, `post_document` + task polling, `bulk_edit`, pagination, API version header.
- **Seam**: real HTTP Adapter and an in-memory fake (used by Intake, Reactions and Claim package tests). The real Adapter has a small contract-test suite run against a live paperless in Phase 0 and before upgrades.

### 5. Intake

Capability `document-intake`.

- **Interface**: `handleDocument(paperlessId) → Logged{events} | Skipped{reason} | Parked{reason}` (pull: runs the configured providers); `pending(actor) → [{documentRef, checksum, mime, have: [extractor]}]` (the Actor's unconfirmed Bills only) (`pending` and `propose`, the push side for a Claimant's Claude Code, are dropped by owner Q15, 14 Dec 2026). All safe to call any number of times for the same document. `Skipped`: documents Dues uploaded itself (Claim forms) and documents already linked. `Parked`: the paperless owner is not a Claimant; surfaced to an admin, never dropped.
- **Hides**: fetching the document, owner → Claimant resolution, calling the reader (§3), Readings and their fold (§3), matching `instrument` to the Claimant's Payment method hints, building the `LogDocument` command, the "couldn't read" path (Expense still logged with a blank amount), write-back to paperless.
- **Deliberately not here**: the match decision. Intake reports a fact (`LogDocument{documentRef, extraction}`); Books decides under its lock what the fact means (D5).
- **Dependencies**: Paperless, Extractor, PageText, Locator, Claimants, Books.
- **Driving Adapters**: the paperless webhook (pull). The Dues MCP server (dropped by owner Q15, 14 Dec 2026; it was: push; the only door for a Claude Code, read only: it lists unconfirmed Bills, fetches pages and adds a Reading, and cannot confirm a Bill or touch a Claim; OAuth through Zitadel, scope `extraction`, tools `documents_to_read`, `read_document`, `submit_extraction`), shipped to Claimants as a Claude Code plugin (remote MCP server + one skill: "read my bills"). There is no token API and no maintainer-only variant.
  - **Client registration**: a pre-registered static client ID, or a Client ID Metadata Document, so Zitadel's dynamic client registration stays closed.
  - **Consent**: Dues shows its own page (Allow / Don't allow) around the sign-in redirect, because Zitadel has no per-application consent screen.
  - **One connection per Claimant**: Disconnect in Settings records a cut-off time per Claimant; the MCP server refuses any token issued before it (`claude mcp remove` on a computer does not revoke). Readings already made stay. The audit log holds each run; the Claimant gets no run log.
  - **No run state**: Dues keeps no in-progress or failure state; the last read (date, count) comes from the Readings. A Reading arriving for an open Bill never changes it under the hand.
  - **Connect line**: Settings shows one line of the shape `claude plugin install <plugin> --marketplace <repo> -y && claude "read my bills"`.
  - **Open (MCP spike)**: does the browser open by itself on the first tool call? If not, the skill prints one sign-in link. Does a pre-registered client or a Client ID Metadata Document work against Zitadel?
- **Tested through its Interface**: fake Paperless + canned Extractor + real Books; assert on Books state and on the annotations the fake received. Repeat-delivery and out-of-order tests (invoice first, confirmation first, both at once).

### 6. Claim package

The rendering half of capability `claims`.

- **Interface**: `build(claim, fundTemplates, profile) → ClaimPackage` is pure and synchronous: the profile, the lines grouped by Purpose with their file names, the total and its words, the filled mail (`{to, cc, subject, body}`, null when the Fund has none) and the renamed file names. `renderForm(package, template, converter)` makes the form .docx and PDF. Sizing is separate and async: `fitMail(formPdf, billFiles, shrinker) → {ok: true, formPdf, files, shrunk[], note} | {ok: false, code: "too_big", billId}` (one mail per form, never split: owner Q21), whose `MailFiles` are the only input `mailZip` and `mailEml` take, so no mail path gets raw originals. `fundTemplates` is the Claimant's effective version of the Fund's mail, form, file-name and claim-name templates; the Claim keeps a snapshot of it. Returns results; stores nothing. One function puts these together for a web route or a job: `buildClaimPackage(deps, actor, claimId)` (`src/claim-package`) names the draft (`NameClaim`, stored only once the rest succeeded), fills the Fund's form file or the generic one, downloads each Bill's original from Paperless and returns the name, package, form .docx and PDF, the mail's files, the filled mail, the zip and the .eml. The caller records the form with `AttachClaimForm{claimId, linesDigest}` (`claims.form_digest`; the digest is Books' `linesDigest(slice, claimId)`, which `claimForPackage` and the build return, the one rule); `SubmitClaim` is rejected `stale_form` if Claim lines changed since, and `AttachClaimForm` itself when the digest is not the lines' now. `SubmitClaim{formDigest}` names the files the person mailed: rejected `stale_form` unless it is both the form attached and the lines' digest now (two tabs: files made before a change are never sent as the newer form); optional, and the claim page always sends it. The digest covers each line's file (Paperless id and checksum, so a newer file of the same document counts) and its Purpose by name, as the form prints it. Uploading the form through Paperless (its `paperlessId`) waits for the caller that uploads it; the claim page keeps Paperless read-only.
  - **Invariants**: the form shows invoice data only (no Payback, payee, Orderer or Payment method); total is the rounded-up figure stored on the Claim, lines keep exact paise; same input → byte-identical docx.
  - **Error modes**: `converter_unavailable`, `template_invalid` (the Word form can't be filled: a tag Dues does not fill, or a broken file), `file_name_pattern_invalid{unknown}` (the file-name pattern names a variable Dues does not fill; a mail variable Dues does not fill is not refused: the mail keeps it as typed and the package lists it in `unknownInMail` for the claim page to mark, owner Q14), `missing_profile_field{fields}` (every blank one of full name, employee code, designation), `file_name_clash{lines}` (two names edited at the filing review are one file name, or one is "Claim form" or "mail", which the package keeps for its own files; or, in the zip and .eml, a Bill file whose name with its extension is already taken; case and Unicode form ignored), `file_missing{lines}` (a Claim line that has a file has none among the Bill files; names the lines; no zip or .eml is built), `no_mail` (the Fund has no mail template; an .eml has no To, Subject or body, so none is built; the zip still is, without mail.txt). `buildClaimPackage` returns these and its own, each typed, none thrown, and a refused build names nothing: `not_found` (no such Claim the Actor reaches), `invalid_transition` (not a draft), `forbidden`, `file_missing{lines}` (a Bill with no document taken, or Paperless has none), `file_not_claimants{lines}` (the document was taken for another Claimant), `file_changed{lines}` (Paperless serves bytes whose SHA-256 is not the checksum Dues took, or, for a document taken with none, Paperless's root checksum), `file_too_big{lines}` (a Bill file over the 50 MB Dues downloads), `paperless_unavailable`, `too_big{billId}` (still over the target after shrinking), `name_moved` (another build of the Claimant's kept taking the name, 3 times). A PDF whose text layer cannot be read is not refused: it is not known to be scanned, so it goes out unshrunk with a logged warning naming its Bill.
- **Hides**: the tagged template, row loop, amount in words (lakh / crore), grouping by Purpose inside the Fund's Claim, the Fund's mail variables (nothing is added to the subject or body that the template does not put there), file naming from the Fund's pattern (a clash gets {n}), attachment sizing (original files; about 18 MB raw target, the form PDF counted; shrink the largest images, then scanned PDFs, never text PDFs, stopping once it fits and keeping a copy only when smaller; still too big, a `too_big` refusal naming the largest file, never a split (owner Q21); `fitMail` in `src/claims/sizing.ts` behind a `Shrinker` Seam whose Adapter, `src/images/shrinker.ts`, makes a photo a JPEG at most 2048 px and never upscales, and a scanned PDF its pages as 150 dpi JPEGs (pdftoppm; at most 2200 px on the longer side; pdfinfo and pdftoppm killed after 30 s) rebuilt into a PDF by Gotenberg (`jpegsToPdf`, JPEG export quality 75, its own 120 s timeout); any failure leaves the PDF as it was; with the reader's resize in `src/images/jpeg.ts`), order, merge or zip, and the mail paths: a Gmail draft (compose scope) with a zip, copy-body and `.eml` fallback. Dues never sends mail by any path (FUNCTIONAL principle 8); the Gmail Adapter creates drafts only and has no send call.
- **Seam**: `PdfConverter.convert(docx) → pdf` and `merge(pdfs) → pdf`, with a Gotenberg Adapter and a fake. Template filling is not a Seam (one implementation).
- **Tested through its Interface**: golden test on filled `word/document.xml` and page count; a field-by-field text check of the PDF from real Gotenberg (every row's date, bill no, description, amount, receipt and remark, plus total and amount in words, against the Claim data); the fake converter for everything else.
- **Direction (spike 1.2, 21 Nov 2026; results in `docs/research/notes/Claim form PDF/results.md`)**:
  - **The .docx is always generated and kept** with the Claim. Owner, 21 Nov 2026: "it is good to have a docx version always".
  - **The PDF is made from that same .docx by Gotenberg 9.9 (LibreOffice) with its default fonts.** There is one template, so the .docx and the PDF cannot drift apart. Measured: same page count and page-break row as Word, 0 of 112 fields missing, 104 MiB, 0.1 s warm.
  - **The PDF must keep the form's general format and structure with no information loss.** Owner, 21 Nov 2026: "the pdf should just have the same general format and structure with no information loss". Pixel match with Word is not required. A golden test checks the text, field by field.
  - **Typst and HTML (Chromium) were considered and not chosen**, because each needs a second template, which means drift. Typst passed the no-information-loss check (0 of 112 fields missing, 2 pages, header row repeated), so the rejection is about drift, not about loss.
  - The filler is docxtemplater (ADR 0007).
  - Word on the Claimant's computer is a possible fallback that is not planned.

### 7. Claimants (identity and profile)

Capability `identity-access`.

- **Interface**: `authenticate(request) → Actor | unauthenticated | forbidden`, where `Actor = {claimantId, roles, via: session | mcp | intake}`; OIDC `signIn` / `callback` / `signOut`, the dev `demoSignIn`, and `login(query)` (which login state to show); `profile(actor)`, `updateProfile`, Payment methods (add, rename, archive, hints), time zone; the MCP connection (`connection(actor)`, `disconnect` records a cut-off time; MCP tokens issued before it are refused); `claimantForPaperlessUser(username) → claimantId?`.
  - **Invariants**: no `claimant` role → `forbidden`, no partial access; keyed on Zitadel `sub`, never email; an Actor is the only way to reach Books. Roles come only from Zitadel's project roles claim of project "Dues" (`groups` ignored) and are read at sign-in onto the session; a session ends 7 days idle, 30 days after sign-in, or when the Zitadel token's lifetime passes (ADR 0010), so a removed role takes effect at the next sign-in or then. Sign-out is local. A demo session is refused wherever OIDC settings exist.
- **Hides**: the Zitadel roles-claim shape, discovery, PKCE, the ID token check (WebCrypto, RS256), the session table, token hashing, first-sign-in profile creation, the demo people.
- **Seam**: none of its own. Zitadel is reached through an injected `fetch`, so tests run the whole sign-in against a fake Zitadel and a real Postgres. The claim → roles mapping is a pure function tested with token fixtures (fictional until the Phase 0 spike records real ones); tests of other Modules construct an Actor directly.
- **Gate**: `proxy.ts` calls `authenticate` for every request except `/login`, the four sign-in routes (`/auth/sign-in`, `/auth/callback`, `/auth/demo`, `/auth/sign-out`) and `/api/health`; any other `/auth/` path is gated.

### 8. Reminders

Capability `reminders`.

- **Interface**: `items(actor, now) → AttentionItem[]` (pure derivation over `Books.attentionSnapshot`, using the Claimant's time zone for "today"); `sendDailyNudges(now)` (cron).
- **Hides**: the rule table and its thresholds, grouping ("3 payments need a description"), nudge wording, per-Claimant nudge time.
- **Reuses, does not re-derive**: "why it's open" and Mismatch come from Books; Reminders adds ageing only.
- **Dependencies**: Books (query), Claimants (zone, preference), Notifier.
- **Tested**: snapshot + date → items, one row per rule.

### 9. Notifier

- **Interface**: `notify(claimantId, {title, body, url, actions?}) → sent | no_subscription`; `subscribe(actor, subscription)`, `unsubscribe`. Failure to deliver is never an error to the caller.
- **Hides**: VAPID keys, subscription storage, pruning expired subscriptions.
- **Seam**: Web Push Adapter and a recording fake.

### 10. Reactions (job handlers; follow-ups to Books events)

Not a deep Module: a short list of idempotent handlers, each `(event, deps) → void`, enqueued by Books in the same transaction as the event. Paperless write-back (tags `reimb:*`, custom fields, correspondent) and the "logged, what was it for?" nudge. They may fail and retry without affecting status. Tested by calling the handler with fakes.

### 11. Driving Adapters

- **Web UI**: renders queries, issues commands. No money rule, transition check or scope check lives here.
- **Dues MCP server** (dropped by owner Q15, 14 Dec 2026; capability `document-intake`, §5): the only door for a Claimant's Claude Code, read only. It maps to Intake's `pending`, a page fetch and `propose`; it adds only transport, validation and the Disconnect cut-off check. Deletion test: delete it and nothing else changes; it is an Adapter, not a Module. Withdrawn from this change: the token-based Assistant API and the maintainer helpers (Back-fill drafts, Amazon picks, invoice upload by ID, marking a Reimbursement, folder sync); they return later as their own decision.
- **paperless webhook**: checks the shared secret, enqueues `intake(documentId)`, answers `202`. Trusts nothing in the body except the ID.
- **Uploads** through the app (web upload) are validated (type, size) and passed straight to `Paperless.upload`; the app keeps no file.
- **Downloads** are proxied by the app after `Books.ownsDocument(actor, id)`; Claimants are never handed an unscoped paperless link.

### Outside the app

- **Maintainer folder sync** (ADR 0002): not part of this change; it returns later as its own decision.
- **Jobs**: the queue library is used directly (pg-boss or the chosen stack's equivalent). No wrapper beyond the `enqueue(tx, job)` function Books accepts.

## Decisions

### D1. One deep Books Module instead of one Module per capability

Expense, Bill, Refund, Claim, Payback, duplicate guard, Ledger and audit log share one invariant and one transaction. **Rationale**: almost every rule crosses entities (cancelling a Bill creates a Refund; reimbursing a Claim changes Bills and appends Ledger lines; a Payback link moves Bills between two Claimants' Expenses). Split by entity, each Module's Interface would have to expose the others' internals. One Interface (`execute` + a few queries) gives the most Leverage and keeps every money rule in one place (Locality). **Alternatives**: a Module per capability (rejected: shallow, chatty, cross-Module transactions); a separate duplicate-guard Module (rejected: needs every Books table and must run inside Books' transaction).

### D2. State tables plus an append-only audit log; not event-sourced

`decide` returns events; the shell applies them to ordinary state rows and appends the same events to the audit log, in one transaction, audit rows first. State is never rebuilt from the log. **How commands, events and audit relate**: command = what an Actor asked; events = what Books decided happened; audit row = one event plus who, when, command, idempotency key, entity, from-state, to-state and payload. **Rationale**: the duplicate guard and Reminders are cross-row queries that want plain tables and unique indexes; one maintainer should not own projections, upcasting and replay tooling; the requirement is an audit trail, not time travel. The pure core still gives the testing benefit of event sourcing, and the replay property test proves the log is complete enough to become the source later if ever needed. The audit table is append-only in the database (the app's role has no `UPDATE` / `DELETE` on it). **Alternatives**: full event sourcing (rejected as above); audit by database triggers (rejected: records row diffs, not who and why); audit written by callers (rejected: forgettable).

### D3. Store facts, derive status; no store Seam

Stored: facts (amounts, dates, fulfilled-on, document link, Claim membership, Claim status, `draft`, `closed` + reason). Derived by one pure function at read time: Expense `open` / `settled`, Open amount, "why it's open", Bill status. **Rationale**: a derived value that is not stored cannot drift from the invariant. Known ceiling: derivation on every list read; materialise only if a list becomes slow. There is no repository Interface or in-memory store: the pure core needs no database to test, and the shell's behaviour (locks, unique indexes, transactions) is exactly what a fake would not reproduce. Tests of the Interface use a real Postgres. **Alternatives**: stored status columns kept in sync (rejected: drift); in-memory store Adapter (rejected: second implementation of the hard part, tests the fake).

### D4. Idempotency: natural keys first, idempotency keys second

- **Webhook**: the handler only enqueues `intake(documentId)` with the document ID as the job's singleton key. `LogDocument` is idempotent on the paperless document ID (unique link); a repeat returns the original result. Removing the `inbox` tag is Intake's last step, so a periodic sweep of `Paperless.listInbox(addedAfter, addedBefore)` re-enqueues anything a lost webhook left behind (`sweepInbox`, `src/intake/jobs.ts`: every 30 minutes on the worker's pg-boss schedule, documents added between two days and an hour ago that Dues' own account does not own, skipping those Dues has taken or noted or that have an intake job waiting or running (pg-boss's `short` policy guards only a waiting one); the schedule is removed while intake is off; a job that failed past its retries is noted, and an admin's Send again sends it). Documents Dues uploaded itself are skipped, and Dues removes the `inbox` tag paperless auto-applies to them (Claim forms, invoices uploaded for a known Expense), or Inbox never empties.
- **MCP Reading submission**: a Reading is unique on (document, extractor name, model, version), so a repeated or resumed run is the same Reading and nothing doubles. No other write exists on the MCP server.
- **Reactions and paperless writes**: set semantics, safe to repeat.

**Rationale**: paperless will redeliver or miss; Claude Code runs resume. **Alternatives**: trusting webhook delivery (rejected); dedupe only in the queue (rejected: UI and API writes bypass it).

### D5. Concurrency: serialise writes per Claimant; decide matches under the lock

`execute` takes a transaction-scoped Postgres advisory lock on the Claimant ID before loading the slice. The owners are the Claimants of the Expenses the command touches, read before the lock; once the slice loads they are checked again, and if any loaded Expense's owner is not one whose lock is held (a Bill changed owner in between), the transaction rolls back and the command reruns, up to 3 times. Commands touching two Claimants (Payback link, cross-Claimant duplicate resolution) take both locks in ID order. Moving a Bill between two Claimants' Expenses is refused (`invalid_transition`), an admin's included, until a spec allows it. The match decision is made by Books inside `LogDocument`, not by Intake beforehand, so two documents for one Expense arriving together are processed one after the other against current state: the second sees the first's Bill, the shrunken expected remainder, or the Expense the first one just created. Cross-Claimant duplicate blocks are backed by the database (Bills on Claims: an exclusion constraint, so that two known different sellers are not blocked; Ledger lines: a unique index), so a race across two Claimants fails closed. The guard in Books may be stricter than that backstop, never looser: it finds one seller by GSTIN or by name, while the constraint reads one key per seller (the GSTIN, else the name), so a GSTIN read on one copy only is the guard's alone to block. **Known ceiling**: one writer per Claimant at a time; irrelevant at this scale; move to per-Expense row locks only if it ever matters. **Alternatives**: optimistic version columns with retry (rejected: cannot protect "no Expense exists yet", the twin-Expense race); serialising only in the queue (rejected: UI commands race with Intake); `SERIALIZABLE` isolation (rejected: retry handling everywhere).

### D6. Authorization at one Seam: the Actor parameter of Books

Every Books command and query requires an Actor, produced only by `Claimants.authenticate` (session, or the MCP connection's token) or by Intake (`via: intake`, the document owner's Claimant). No Books operation accepts a Claimant ID from request input. Scoping is applied in the one place Books loads rows; foreign entities are `not_found`. The only cross-Claimant reads are internal to the duplicate guard and Payback linking, and their results are redacted to "already claimed (or held), by whom". Payback linking's one cross-Claimant load of rows (`loadExpenses(…, everyones)`) is reached only through `paybackSide`: for an answer, the Payback Bill offered to the Actor's own copy while the two are a shared match; for an undo, the other side of a confirmed link the Actor's own Bill is in. It loads that Expense and its Claims for the core to decide on and never returns them; both Claimants are locked in ID order (D5), as they are for an offer and "this was a Payback", which read who else holds the Bill. Only the colleague answers an offer: an admin's wider scope does not let them answer for another Claimant. MCP tokens carry the issuing Claimant's scope and nothing more, and are refused if issued before that Claimant's Disconnect cut-off. `admin` may see and do everything across all Claimants: an admin Actor signed in by session passes the ownership filter (over MCP or Intake an admin has only their own Claimant's scope), and every admin change to another Claimant's data is audited with the admin as actor and the Claimant as owner (open question 9). Access needs the `claimant` role; `admin` only widens scope. **Rationale**: the app is the only gate, so the scope must be impossible to forget. **Alternatives**: checks in route handlers (rejected: one missed handler leaks); Postgres row-level security (deferred: the duplicate guard legitimately reads across Claimants, and a second enforcement point is only worth it if a second writer to the database appears).

### D7. Extractors return printed values; Dues owns conversion and confidence (revised by ADR 0006)

See Module 3. Intake applies the thresholds and chains Adapters. **Rationale**: this is the one place the language may differ, so the contract is JSON, stateless and Claimant-free; it can be served in-process or by a worker with no change to callers, and the experiment's corpus is its test suite. **Alternatives**: separate classifier and extractor Seams (rejected: same input, always called together); extractor matching Payment methods or Expenses itself (rejected: leaks Claimant data across the Seam and makes fixtures stateful).

### D8. Books never calls external systems; follow-ups are jobs enqueued in the same transaction

Paperless write-back and notifications are Reactions. **Rationale**: status changes must commit when paperless is down (ADR 0001: paperless metadata is a convenience); enqueueing in the transaction means a committed event always has its follow-up and a rolled-back one never does. **Alternatives**: calling paperless inside the command (rejected: couples money state to its availability); tailing the audit log as an outbox (rejected: commit-order gaps make a correct tailer subtle; the queue already lives in Postgres).

### D9. The Ledger is its own append-only table

Ledger lines hold claimant, Claim name, bill number, bill date, description, amount, optional Bill ID and checksum, and source (`claim` | `import`). `MarkReimbursed` appends one line per Claim line; the import appends history. The duplicate guard checks live Bills and the Ledger. **Rationale**: FUNCTIONAL describes imported history as "Bills without an Expense"; a Bill without an Expense would break the rule that every Bill belongs to an Expense and force null checks through the core. A Ledger line with no Bill behind it says the same thing without the exception. **Alternative**: nullable `expense_id` on Bills (rejected as above). To be confirmed against the `duplicate-guard` spec.

### D10. Stack-neutral shape: one app image, a worker process, Postgres, Gotenberg

Web process and worker process from the same image (Debian slim, since the worker runs the Claude Code CLI, which needs bash and glibc; only the worker holds its credential); Postgres holds data and queue; Gotenberg as a sidecar; an OCR worker (PageText `ppocr-onnx`, same image, bounded memory) and, later, optional HTTP OCR services. All bound to the internal network on `<APP_HOST>`, served as `dues.example.org` through the internal proxy. Nothing in the Module map depends on Next.js, Drizzle or pg-boss specifically.

## Risks / Trade-offs

- [Books grows into a large Module] → Its Interface stays one `execute` and a handful of queries; inside, one file per command family over the shared pure core. Size inside is acceptable; surface growth is the thing to resist.
- [Derive-on-read becomes slow] → Hundreds of rows per Claimant; materialise behind the same queries if measured slow.
- [Per-Claimant lock held during a slow command] → Commands do no I/O other than Postgres (D8); extraction and rendering happen outside the lock.
- [Extraction accuracy on real payment confirmations is poor] → Never blocks logging: the Expense is created with a blank amount and "couldn't read"; the vision second pass is another Adapter behind the same Seam.
- [Auto-attach on "one clear match" is wrong] → Every attach is an audited event and reversible with `MoveBill` until the Bill is on a submitted Claim; thresholds live in one config.
- [Form PDF differs from the Word output; fonts substituted in Gotenberg] → Phase 0 spike with a golden test; mount the fonts; if the template tool fails, revisit the filler behind Claim package (ADR 0007: any other language would join only over HTTP).
- [paperless webhook lost, or delivered before OCR text is ready] → Inbox sweep; Intake retries with backoff when text is empty before declaring "couldn't read".
- [~~paperless rejects an identical file~~ — false: paperless-ngx 3.x consumes identical files by default and only logs a warning (`PAPERLESS_CONSUMER_DELETE_DUPLICATES` unset = false; checked in `documents/consumer.py` on the paperless host, 2026-11-20); a second Claimant's copy reaches Dues as its own document and the checksum rule in duplicate-guard raises "same Bill held by two Claimants" path.
- [Zitadel roles claim shape differs from the docs] → Phase 0 spike records real tokens as fixtures for the mapping function.
- [Real documents contain personal data; repo is public] → Fixtures synthetic or redacted; real corpus only under `private/`.
- [Audit payloads hold personal data forever] → Accepted for an internal tool; payloads carry IDs and changed fields, not document text.
- [No store Seam means tests need Postgres] → Accepted: one container, and the tests then cover the locks and indexes that carry the guarantees.
- [Framework confirmation slips] → Phases 0–1 work on Books' pure core and the contracts; only the shell waits.

## Migration Plan

**Import of existing claim history into the Ledger**

1. A script outside the app (maintainer's machine) reads the existing history file and produces rows: date, bill number, description, amount in paise, Claim name. It also uploads the historic filed documents to paperless under the maintainer's user, tagged with their Claim and with `inbox` removed (ADR 0002 checksum rule makes re-runs additive).
2. `ImportLedgerLines{claimantId, rows, dryRun}` (admin Actor). The one-off script reaches it as the other maintainer helpers do (`scripts/import-ledger.ts`, run where DATABASE_URL reaches the database, as a signed-in admin; a dry run unless `--commit`). Each row gets a deterministic key (hash of its normalised content plus its position in its Claim); re-running imports nothing twice.
3. Dry run first: reports row count, total per Claim, rows that already collide with each other on bill number + amount (history is recorded as it happened, collisions are flagged, not rejected), and unparseable rows. The maintainer compares counts and totals with the source before the real run.
4. Real run appends Ledger lines with `source = import`, one audit event per batch. No Expenses, Bills or Claims are created.
5. Imported documents trigger the webhook; Intake skips documents carrying a historic Claim tag.

**Rollout**

1. Phase 0 spikes on throwaway instances.
2. Provision `<APP_HOST>` (app, worker, Postgres, Gotenberg); Zitadel project, roles and clients; paperless OIDC, document types, tags, custom fields, webhook. Each write to shared infrastructure one at a time with the maintainer's approval and a config backup first.
3. Restore test of the Postgres dump before go-live.
4. Maintainer only: import the Ledger, then run the hand workflow and Dues side by side for one full Claim.
5. Grant `claimant` to further members one at a time.

**Rollback**

- Before other Claimants join: stop the app; the hand workflow is untouched and still authoritative. The import is re-runnable, so the database can be dropped and rebuilt.
- After: restore the last Postgres dump; documents are unaffected (paperless owns them); paperless tags and fields can be rewritten from Postgres by replaying Reactions.
- Schema migrations are forward-only and additive within a phase; a release that needs a destructive migration ships it one release after the code stops using the old shape.

## Open Questions

1. ~~Web framework~~ **Resolved (owner, 2026-11-21):** Next.js 16 on Bun (ADR 0007); Bun compatibility checked in task 1.7, Node 26 LTS as fallback.
2. ~~Claim name timing~~ **Resolved (maintainer, 2026-11-20):** the name is fixed when the package is built (the Fund's mail can carry it as {claim_name}), renamed if rebuilt in a later month before submission, frozen once submitted. Was: Does the form or the package file naming carry the Claim name? The name is assigned at first submission, but the package is built before it. If yes, the name must be reserved when the package is built.
3. ~~Same file from two Claimants~~ **Resolved:** paperless-ngx 3.x consumes identical files by default and only logs a warning (`PAPERLESS_CONSUMER_DELETE_DUPLICATES` unset = false; checked in `documents/consumer.py` on the paperless host, 2026-11-20). Dues receives both copies; duplicate-guard's checksum rule and the payback prompt handle them. Keep `CONSUMER_DELETE_DUPLICATES` off. Was: Two Claimants holding the same file: paperless rejects the second identical upload. How does the second Claimant's copy reach Dues (surface paperless's duplicate error, or link by checksum on request)?
4. Does the paperless webhook action allow a custom secret header, and does it fire before OCR text is available? (Phase 0 live test.)
5. Zitadel roles claim: exact shape in real tokens, and whether paperless group sync works with it.
6. ~~Submission package~~ **Resolved:** today's workflow sends the form PDF and each Bill file as separate email attachments; no merge. "Download Claim" offers a zip.
7. Do paperless archive PDFs exist for every Bill file type, including HEIC?
8. ~~IDs~~ **Resolved (maintainer, 2026-11-20), ADR 0005:** UUIDv7 keys inside; References `E-213`, `B-431`, `R-12` from one global sequence per type (`O-1`, Owed to university, retired by owner S1), unpadded. Was: Tracker IDs (`E-…`, `B-…`): one global sequence or per Claimant?
9. ~~Admin scope~~ **Resolved (maintainer, 2026-11-20):** `admin` may see and do everything across all Claimants. The Actor carries the role; the single authorization Seam lets an admin Actor signed in by session pass the ownership filter (over MCP or Intake an admin has only their own Claimant's scope), and every admin change on another Claimant's data is audited with the admin as actor.
   - **The Advance is outside admin scope. Confirmed by the owner, 2026-11-27 (A2).** An admin by session never sees, sets or sums another Claimant's Advance: identity-access says the Advance "MUST NOT share it with any other Claimant", and that narrower rule applies over "Admin sees everything" ("read and act on every Claimant's data"). Built so: `SetAdvance` reaches only Funds the Actor has, and the `advances` query sums only the Actor's own Expenses through Books' one Claimant filter, never the admin-wide scope.
   - **Advance audit payloads hold the total.** `AdvanceTurnedOn` and `AdvanceTotalChanged` entries carry the amount, owned by the Claimant. No audit reader exists yet; a future admin audit reader must redact these totals, or it shares the Advance the rule above keeps private.
10. ~~Stored status~~ **Resolved:** no spec scenario requires a stored status column; derive-on-read stands. Was: is derive-on-read acceptable for the specs' wording of "status", or do any scenarios require a stored status?
11. ~~Ledger table~~ **Resolved:** `duplicate-guard` spec now imports history as Ledger lines (D9). Was: Ledger as its own table (D9) vs the functional spec's "Bills without an Expense": confirm with the `duplicate-guard` spec.
12. MCP spike (task 6.0; dropped by owner Q15, 14 Dec 2026, with the MCP server): does the browser open by itself on the first tool call from Claude Code, or must the skill print one sign-in link? Does a pre-registered client ID, or a Client ID Metadata Document, work against Zitadel with dynamic registration closed?
13. Gmail compose scope: does the university Workspace allow it (being checked)? Without it the zip and `.eml` paths carry the mail step.
14. Attachment size: shrinking (about 18 MB raw target, largest images first, then scanned PDFs, never text PDFs) are decided; no split (owner Q21), a refusal naming the largest file instead; a scanned PDF is rebuilt from 150 dpi JPEG pages through Gotenberg (owner Q20). Evidence for the target: the owner's last filed mail carried 19.85 MB of attachments and Gmail took it only after files were compressed by hand.
15. ~~Leftover threshold~~ **Resolved (owner, 2026-11-22), decisions 55 and 56:** a leftover under ₹10 skips the question and offers "₹1 left. Close the order?" (yes = Not claiming). "No more invoices" asks one three-way question: Refund coming (expected Refund), Claim without a bill (a `no_bill` Bill, `ready`), Not claiming (remainder written off, counted in the Open amount, Advance unchanged). Each can be undone from the Order page.
16. ~~Which Fund a new Purpose starts on~~ **Resolved (owner, 2026-11-27), decision F3:** a new Purpose starts on the Fund currently preselected on the prompt (expense-tracking, Purpose).
17. Registering Dues with Google for Gmail drafts (OAuth client, verification): parked, owner: later.
18. ~~Approvers list in the profile~~ **Resolved (owner, 2026-11-22), decision 54:** removed. Each Fund keeps its own To and CC; a personal version of a Fund can change them.
19. Filing (tasks 4.8a/4.8b, 11 Dec 2026), asked of the owner; each recommendation is today's or the planned behaviour:
   - **FL1.** When the amount received differs from the Claim total, store it and change nothing else (Ledger lines, Bills and Open amount stay; the Advance left uses the amount received; the Claim reads "received ₹2,300.00 of ₹2,361.00")? Recommended: yes (today's behaviour).
   - **FL2.** Accept, store and show an amount received above the Claim total? Recommended: yes (today's behaviour).
   - **FL3.** A Fund's File total includes the lines of that Fund's draft Claim (filing adds onto it, C3)? Today it covers only the ready Bills. Recommended: yes. **Answered (owner, 12 Dec 2026): yes, and "make it very clear how much is from ready to file and how much is estimated (unverified)"; a File's total is its ready Bills' and the draft's total is shown beside it, never summed; since 13 Dec 2026 (3.2b) each carries its estimated and not-estimated parts, exact (the total rounds up).**
   - **FL4.** A draft Claim shows on Home, merged into its Fund's File? Today it is on none of the Home lists. Recommended: yes. **Answered (owner, 12 Dec 2026): yes. Built: the draft shows in its Fund's File with its own total; a Fund with only a draft has a File that reports `canFile: false`.**

## Verification

**Pending stack decision.** Build and test commands are fixed when the experiment concludes (if the TypeScript candidate wins: a typecheck, a unit + integration test run against a Postgres container, and a browser test run; exact commands to be recorded here and in `AGENTS.md`).

What will be verified, whatever the stack:

- **Books, pure core**: property tests for the Open amount invariant and for replay (events folded through `apply` equal stored state); table tests per state machine.
- **Books, Interface**: one scenario test per spec scenario through `execute` against real Postgres; rejection reasons asserted; audit rows asserted for every accepted command; append-only enforced (an `UPDATE` on the audit table fails).
- **Authorization**: for every query and command, a second Claimant's Actor gets `not_found`; a test enumerates the Interface so a new operation cannot skip it.
- **Idempotency**: same webhook twice → one Expense; same Reading submitted twice → one Reading.
- **Concurrency**: two `LogDocument` commands in parallel for one Expense (two invoices; invoice + payment confirmation with no Expense yet) → one Expense, correct Open amount; two Claimants adding the same Bill to Claims in parallel → exactly one succeeds.
- **Matching**: fixture table → Proposal, including several candidates and one Payment for several invoices.
- **Extractor**: the corpus contract suite against every Adapter; accuracy per field reported, with the threshold agreed after the experiment.
- **Intake**: fake Paperless + canned Extractor; repeat, out-of-order, unreadable, unknown owner, self-uploaded document.
- **Claim package**: golden `word/document.xml` and page count; rendered-page comparison against a Word-exported reference (Phase 0); amount-in-words table including lakh and crore.
- **Paperless Adapter**: contract tests against a live paperless.
- **Import**: dry-run totals equal the source; second run imports zero rows.
- **Operations**: restore from backup tested; time rules (a Payment at 00:30 in the Claimant's zone lands on that day).

## Roadmap phases

- **Phase 0: stack decision and spikes.** Conclude the invoice-parsing experiment and freeze the Extractor contract. Spikes: docx fill vs the Word output; Gotenberg fonts; Zitadel roles-claim shape (record fixtures); paperless OIDC live test (including webhook header and timing); payment-app share device test. Each spike closes an Open Question or a Risk.
- **Phase 1: foundations, identity, Expense core.** Deployment shape, money and time rules, audit log, Claimants (sign-in, role gate, profile, Payment methods, time zone), Books with Expense / Bill / Refund commands, Open amount, corrections, closing, entries without a bill, closing what is left of an Order. Ledger import.
- **Phase 2: document intake and matching.** Paperless Adapter, webhook, Intake, Extractor Adapter(s), Matching, Check matches, write-back Reactions, inbox sweep.
- **Phase 3: Claims, form and PDF.** Claim commands, naming, rounding, Claim package, Gotenberg, submission, recall, Reimbursement → Ledger.
- **Phase 4: duplicates hardening, Paybacks, Reminders and Web Push.** Warn rules and remembered pairs, Payback link and undo, unlinked shared Bills, attention rules, Notifier.
- **Phase 5: Claude Code over MCP** (dropped by owner Q15, 14 Dec 2026). The read-only MCP server, the consent page, Disconnect with its cut-off, the plugin and its one-line install. Maintainer helpers (Back-fill, Amazon picks, folder sync) are out of this change.
- **UI design** runs in parallel once Phase 1 has fixed the Books Interface; the UI is a driving Adapter and can change without touching a rule.


## Decisions recorded after review (2026-11-20)

- Amounts keep the paise printed on their document everywhere; only a Claim's total is rounded up (platform-foundations).
- Claim name fixed at package build, frozen at submission (claims).
- `admin` sees and does everything, audited (identity-access).
- UUIDv7 keys plus global unpadded References (ADR 0005, platform-foundations).
- Pluggable extraction (ADR 0006, amended 3 Dec 2026): the Claude Code CLI on the server (`claude-cli` Adapter, Claude Opus 5.5) reads every bill once, with no opt-in (amended 14 Dec 2026, owner Q15: one reader; the Claimant's Claude Code over MCP dropped); append-only Readings folded into one proposal; rules extractor dropped.

## Decisions recorded 2026-11-27 (owner)

Owner: "rest im okay with the recommendations." and "keep no cap, go ahead". Each line points to the spec requirement it changes or confirms; "built" means the code already does it.

**Matching (bill-matching)**
- M1: an invoice that could split an Order but exactly matches another candidate raises a Check and never splits. "A smaller invoice splits the Order"; "Auto-attach only on a strong match".
- M2: a still-open online Order from the bill's shop takes the bill outside ±10 days, up to its Open amount, with a Check; no day cap; Reminders keep nudging the old Order until "No more invoices". "Candidate Expenses for a bill".
- M3: a Payback is neutral on vendor; with several candidates it raises a Check; alone it auto-attaches only for its exact amount. "Bill for a Payback matches on amount and date".
- M4: two equally fitting invoice-only Expenses for one payment confirmation give a new Expense, never a guess. "Late payment confirmation attaches to the Expense".
- M5: Check ranking: order number, exact amount within the window, vendor, nearest date, lowest ID. "Anything else raises a Check".
- M6: a Bill on a submitted or reimbursed Claim never moves; a late-found reimbursed invoice closes the old Order as "Not claiming". "A Bill on a submitted or reimbursed Claim never moves".

**Payment methods (identity-access, expense-tracking)**
- P1 (build): "Default Cash" preselects the Claimant's own active Payment method labelled "Cash", none if absent; nothing seeded. "Claimant-defined Payment methods"; "Entry without a bill".

**Advance**
- A1 (built): draft Expenses do not lower Advance left. "Advance balance".
- A2 (built): the Advance is never shown to another Claimant, an admin included; this settles the pending line in Open Question 9. "Advance is a personal amount on a Fund"; "Role gate"; "Admin sees everything".
- A3 (build): "Refund received" records the amount actually received. "Order cancellation and Refunds"; "Open amount invariant"; "Advance balance".
- A4 (build): an Expense closed as duplicate counts for neither its Payment nor its Refunds in Advance left. "Advance balance".

**Funds and Purposes**
- F1 (build): the upload prompt preselects the first Fund in the Claimant's own order. "Funds on the upload prompt".
- F2 (built): with two or more active Purposes in different Funds, Makerspace is preselected, or the shared Fund when all are in one. "Purpose". Reconciled by R1 below.
- F3: a new Purpose starts on the Fund currently preselected on the prompt; resolves Open Question 16. "Purpose".
- F4 (build): the Fund's creator or an admin can unarchive a Fund. "Funds define how a Claim is made" (claims).
- F5 (built): "Keep mine" acknowledges "Team version updated". "Personal versions and the snapshot" (claims).

**Access and audit**
- X1 (built): no one, an admin included, moves a Bill between two Claimants' Expenses. "The Order page" (Move).
- X2 (build): an admin opening another Claimant's Expense, Order or Claim is audited as a read entry; own reads are not logged. "Admin sees everything".
- X3 (built): access needs the `claimant` role; there are no admin-only accounts. "Role gate".

**Orders, Refunds, closing**
- O1 (built; changed by the owner money rule, never block): a Bill larger than the target's remainder moves, the rest a Mismatch there. "The Order page".
- O2 (built): a detached Expense keeps the Order's kind. "The Order page".
- O3 (build with Claims): closing an Expense takes its Bills off a draft Claim and cancels them. "Closing an Expense".
- O4 (built in part; corrected 3 Dec 2026; claimed in full decided 4 Dec 2026, reversible): a partial Refund on a delivered Bill makes only the net claimable by default (₹1,000.00 Invoice, ₹200.00 back: claimable ₹800.00, remark "₹200.00 refunded", the Bill keeps its printed ₹1,000.00); per partial Refund the Claimant may file the full amount instead. Owner, 4 Dec: "will manage the difference outside of Dues", so a partial Refund claimed in full is recorded for history only: it is outside the Open amount, never blocks settling (no "refund owed"), is never marked received, never raises Advance left, is never written off on closing, and its gap is never claimed as a shortfall. Reversible: should Dues later track that money, the Refund's stored `claim_as` says which Refunds to bring back in. Less than the whole Bill only (all of it back is a Return). On a Bill already on a submitted Claim the partial Refund is claimed in full; any money owed back is sorted outside Dues (owner S1, 12 Dec 2026: Owed to university removed). Model: the Refund stores its `claim_as` (net | full); the claimable amount, the remark and "handled outside Dues" are derived (D3). "Partial Refund on a delivered Bill"; "Open amount invariant"; "Claim eligibility of Bills" (claims).

**Status and display**
- S1 (build): a sixth open reason, ready to file; it cannot coexist with in claim. "Why an Expense is open".
- S2: "Differs from the document" shows until the Claimant confirms the document says so; FUNCTIONAL §3.2 corrected to match. "Bill corrections after a document is attached".
- S3 (build with sign-in, task 2.7): a Payment dated after today in the Claimant's time zone is refused. "Expense ownership and fields".
- S4 (built): negative amounts show as "-₹1.50". "Money stored as integer paise" (platform-foundations).

**Reconciliations (orchestrator, 3 Dec; within the intent of the owner's answers above)**
- R1 (F1 × F2 × entry sheet): the default Fund everywhere is the first Fund in the Claimant's own order; Makerspace only until they reorder. This replaces F2's "Makerspace is preselected" and applies to the entry-without-a-bill sheet. "Purpose"; "Funds on the upload prompt"; "Entry without a bill".
- R2 (S1, precise): ready to file = open; nothing expected or missing its document; no Refund expected; Open amount ₹0.00; nothing claimed and not yet reimbursed; at least one Bill ready. Reimbursed and cancelled Bills don't block it. Order: awaiting goods, refund owed, bill missing, mismatch, in claim, ready to file. "Why an Expense is open".
- R3 (M1 × "order number preferred"): an order number still leads the Check ranking (M5); M1 only stops an automatic split when another candidate has the exact amount. "Candidate Expenses for a bill"; "Anything else raises a Check".
- R4 (X2): the audit-log requirement of platform-foundations lists admin read entries (actor the admin, owner the Claimant) beside changes.
- R5 (A3): a Refund received for less than expected leaves a small Open amount shown as "mismatch ₹x", settled like any mismatch (correct or write off), or by A3b. "Why an Expense is open".
- A3b (built; owner 3 Dec 2026): the shortfall of a Refund received for less is reimbursed: one-tap "Claim the difference" adds a ready no-bill Bill of the difference ("Refund short by ₹20.00"), once per Refund, undoable until submitted; the Expense settles once it is reimbursed. "Claim the difference".
