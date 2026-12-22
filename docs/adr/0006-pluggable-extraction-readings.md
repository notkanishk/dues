# Pluggable extraction: Readings from pulled providers and pushed Claude Code

> **Amended 15 Dec 2026 (owner N1):** the signed-out item's words, in [the 14 Dec amendment](#amendment-14-dec-2026-one-reader): whoever runs the Dues server signs the reader in, not any admin.
>
> **Amended 14 Dec 2026 (owner Q15, Q16, Q18), see [the amendment](#amendment-14-dec-2026-one-reader) below:** one reader, the Claude Code CLI on the server on the latest Opus, reads each bill once. No model-family votes, no Readings from a Claimant's own Claude Code, and no reader's name shown to a person. The history below stands as written.
>
> **Amended 3 Dec 2026 (owner decisions C1–C4), see [the amendment](#amendment-3-dec-2026-the-claude-code-cli-reads-every-bill) below:** the pulled reader is the Claude Code CLI on the server (`claude-cli` Adapter, Claude Opus 5.5), for every Claimant's bills, with no opt-in. It replaces the `openai-compatible` Adapter and BharatCode. The push path, Readings and the fold are unchanged.
>
> **Superseded in part by [ADR 0007](0007-typescript-only-modular-reading-pipeline.md) (2026-11-21):** highlight boxes and grounding now come from PageText (PDF text layer or PP-OCRv6) plus the Locator, not from paperless's OCR text and word positions. Providers, Readings and the fold are unchanged.

Bills are read by vision-language models, not by OCR plus rules (an experiment on 42 real bills: rules 21% fully right; GLM-5.3 Flash, Claude Sonnet and Haiku 79–82%; models fail on different bills). Two kinds of reader feed one contract. **Providers** are pulled by Dues after upload through one OpenAI-compatible Adapter; each provider is a configuration row `{name, baseUrl, model, keyEnv, privacy: internal|external}` in an ordered list, so BharatCode today and Gemma on the makerspace GPU tomorrow differ only in config. **Claude Code** is pushed by the Claimant: a Dues plugin (an MCP connection plus one skill) lets their own Claude Code, on their own subscription, read their pending bills and submit what it read. Every reader returns values exactly as printed with their labels; Dues alone converts to paise and dates, runs validators and computes confidence. Each submission is stored as an append-only **Reading**; the proposal the Claimant confirms is a fold over all Readings of a document, and agreement between model families raises confidence. Readings only ever propose; confirmed values and Bills on submitted Claims are never overwritten.

## Considered Options

- **OCR + rules extractor** (the original design): rejected on accuracy (21%); dropped entirely, "Couldn't read" covers a total outage.
- **A route planner per document kind and handwriting** (flexible design B): rejected for now; one ordered list filtered by privacy is enough with one or two providers.
- **Dues calling the Claimant's Claude Code**: impossible (it runs on their machine); Claude Code calls Dues instead, as another driving Adapter beside the web UI.
- **Provider-reported confidence**: rejected; not comparable across models.

## Evidence

Prototype on 42 real bills (aggregates only; data stays private), GLM vision model: text PDF as text layer plus 100 dpi image gave 0 broken fields and 55% fewer prompt tokens than the text layer plus a 200 dpi image; text only, a 1280 px cap (broke GSTINs), crop, 2048 px upscale, region bands, and paperless OCR text for raster images were dropped (no gain or worse). The second-reading triggers caught only 5 of 8 bills with a wrong key field (the keep rule needed ≥ 80%). Agreement across model families works for totals but not for dates and bill numbers (6 cases where both agree on the wrong value). Detail: design §3.

## Consequences

- Paperless adds nothing before the model. After it: OCR text grounds values (ambiguous numeric date does not count, total > 0, bill number label risk), archive-PDF word positions give highlight boxes (located: totals 26 of 38, date 24, bill number 21 located and right, GSTIN 17; photos and handwriting often not, shown as "not located"), and its checksum catches duplicates. Its own date is not a Reading (15 right, 6 wrong, 17 none).
- Agreement between families raises confidence but never replaces confirmation by the Claimant (ADR 0009).
- External providers send document content outside the internal network. Each provider is marked `internal` or `external`; external ones are used for a Claimant's documents only if that Claimant has opted in (off by default). A Claimant using their own Claude Code makes that choice themselves.
- A provider that answers `refused` (expired or revoked key, plan ended) is skipped until reconfigured; the next provider in the list takes over.
- Books accepts a revised extraction for a document and updates only unconfirmed fields.
- The model name Claude Code reports is self-declared; the same Claimant plus the same model family counts as one vote.

## Amendment, 3 Dec 2026: the Claude Code CLI reads every bill

The owner decided (C1–C4, 27 Nov and 3 Dec 2026): "just replace bharatcode with claude code cli". Dues pulls every Reading from the Claude Code CLI, run headless on the server by a `claude-cli` Adapter behind the same Extractor port; the `canned` fake stays the second Adapter, so the Seam stays real.

- **All bills (C1).** Every Claimant's bills are read this way. The earlier rule that only BharatCode may receive bill images or text, and the per-Claimant opt-in for external providers, do not apply to this reader: there is no opt-in setting for it.
- **Model (C2):** Claude Opus 5.5 (`--model claude-opus-5-5`, Claude Code 2.1.280 or later; the image pins 2.1.332).
- **Sign-in (C3):** a subscription token from `claude setup-token`, for a Claude account kept for Dues, not the maintainer's own. One root command on the host (`dues-claude-login`) signs in or switches; the token never passes through chat. The same command accepts a Console API key instead.
- **Terms (C3a, owner informed).** Anthropic's terms (code.claude.com, legal and compliance) say services acting for other users should use a Console API key, and subscription limits assume individual use; `--bare` isolation also needs an API key. Shown this, the owner chose the subscription token anyway. Switching to an API key is one run of `dues-claude-login`.
- **Isolation without `--bare`.** Each read runs in a fresh directory holding only that bill's pages and text layer, with an empty per-run config dir, only the Read tool, no MCP, no slash commands, `dontAsk`, reads allowed only inside that directory (`Read(./**)`, system paths such as `/proc` and `/tmp` denied, and the block setting), no CLAUDE.md files, an allow-listed environment with exactly one credential, and a hard timeout that stops the whole process group. With an API key the Adapter also passes `--bare`.
- **Outcomes** come from the CLI's result fields, never from a successful result's text, because a bill's own text can be echoed there. 401 or 403, or an error result with no API status saying the CLI is not logged in: `refused` (skip the reader until someone signs in again). A missing `claude` binary: `unavailable` (`not_installed`), a deploy fault. A usage limit, an outage, a crash or a timeout: `unavailable`, with a reason the caller uses to schedule its retry. No valid `structured_output`, or a model refusal: `contract_mismatch`. Any permission denial means the bill tried to make the reader do more than read: `contract_mismatch` (suspicious), and that reading is never used.
- **Later.** An `openai-compatible` Adapter (for example Gemma on the makerspace GPU) can return as another Adapter behind the same port, with its own privacy rule then.
- **Gate.** Opus 5.5 through the CLI has not yet been scored on the gold set; the swap rule of ADR 0007 applies before it reads real bills.

## Amendment, 14 Dec 2026: one reader

The owner decided (Q15, Q18): one reader, the server's Claude Code CLI on the latest Opus, reads each bill once; "nothing else needed". Q16: no reader's name reaches a person. This amends the decision above and the 3 Dec amendment; their text is kept as history.

- **No push path.** A Claimant's own Claude Code no longer reads over MCP: no plugin, no MCP server, no consent page, no Disconnect. The Readings store accepts only Intake's Reading (`by: provider`); the `claude_code` value stays allowed by the table's check for rows already written, and none were.
- **No model-family votes.** With one reader there is no second family to agree: cross-family agreement, `familyOf` and "Two readings agree" are removed. The `readings.family` column stays, written empty, until a migration drops it. The Consequences above about agreement between families and self-declared model names no longer apply.
- **Unchanged.** Readings stay append-only and folded into one proposal; a second Reading of one document (for example after a reader change) still only adds care. Validators, not the reader, decide what stops.
- **Signed out (owner H3, H4).** A refused read marks the reader signed out (`reader_signed_out`): an admin sees one item, ~~"The bill reader is signed out: an admin runs dues-claude-login on the server"~~ *Amended 15 Dec 2026 (owner N1):* "The bill reader is signed out", whose sentence says whoever runs the Dues server runs `dues-claude-login` on it (a root command on the host, not something any admin can do), until the worker restarts (each `dues-claude-login` recreates it) or a read succeeds. The documents that waited are read again once, by a sweep at worker start, behind any new bill; their read retries start afresh, accepted.
