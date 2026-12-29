# Reimbursement Tracker — Functional Spec (v1)

Function only; UI is designed separately. Terms are defined in [GLOSSARY.md](GLOSSARY.md); decisions in [docs/adr/](docs/adr/). Where this spec and `mockup/DESIGN.md` disagree, this spec wins.

## 1. Principles

0. **Multi-Claimant.** Anyone at the makerspace can sign in (Zitadel, OIDC) and track and file their own Claims. Every Expense, Bill and Claim belongs to one Claimant; the Ledger and duplicate check span all Claimants.
1. **Money first.** An Expense exists the moment money leaves the Claimant's account, before any order number or document exists.
2. **One invariant drives everything:** `Open amount = Payment − Σ Bills (at their claimable amount) − Σ Refunds − Σ written off`. Every reminder is some form of "this Expense still has an Open amount, and here is why".
3. **Bills are claimed, not Expenses.** A Bill goes on a Claim when it is Fulfilled and has its document (a Bill of kind `no_bill` has none until "Add a bill", §2 Bill). One Expense can feed several Claims (Amazon splits invoices per delivery).
4. **The tracker owns status; paperless owns documents** (ADR 0001). Files are mirrored between paperless and the Mac folder additively (ADR 0002).
5. **The app builds Claims; Claude is optional** (ADR 0003). Form, PDF and submission package are app features for every Claimant. The bill reader is the Claude Code CLI on the server (ADR 0006); a Claimant's own Claude Code reading over MCP was dropped (owner Q15, 14 Dec 2026). Nothing is sent or submitted without the Claimant.
7. **Statements never enter the app.** Day to day, Refunds and Reimbursements are marked received by hand. Back-fill by Claude outside the app (W6) is not part of the current change; it returns later as its own decision.
6. **Suggest, then confirm.** Matching (document ↔ Expense, Amazon order ↔ Expense) is proposed automatically and confirmed with one action. Never silent.
8. **Dues never sends mail.** Not by itself, in any scenario, by any path. It prepares a Gmail draft or files; the Claimant sends. The Claim is marked submitted only after the Claimant says they sent it (W7).

## 2. Entities

### Expense
| Field | Notes |
|---|---|
| id | Reference, e.g. `E-213` (ADR 0005) |
| status | `draft` · `open` · `settled` · `closed` (§3.1) |
| paid_on | Date of the Payment |
| amount | Payment amount, ₹ 2dp |
| claimant | Owner |
| payment_method | One of the Claimant's own Payment methods (free text they define in settings) |
| payee | Who the money went to: a vendor, or a colleague for a Payback. Dues remembers each payee's type (shop, online order, paying someone back) and learns which vendor it stands for (§2 Payee memory) |
| vendor | Who sold the goods/service (same as payee unless Payback) |
| kind | `online` (order on a site) · `shop` (in person / QR) · `service` (no goods: cab, printing, AWS) |
| orderer | Person who placed the order (default: the Claimant); set on the "What for?" step as "Ordered by": Me or a recent Person |
| payback | true when the Payment was to a colleague who paid the vendor |
| order_ref | Site order number, optional |
| what_for | Free text answer to "What for?"; needed before a Bill goes on a Claim |
| fund | Link to a Fund (§2): where the money comes from and which Claim it files on. Chosen on the "What for?" step (the first Fund in the Claimant's own order preselected, Makerspace by default, or the Fund of the active Purpose); a Purpose's Fund when a Purpose is set |
| purpose | Link to a Purpose (§2), optional; none means the Expense sits in its Fund with no group. Groups the claim form lines and the mail breakdown inside that Fund's Claim |
| upi_ref | 12-digit UPI reference, optional; strongest key for Back-fill de-duplication |
| source | `manual` · `document` · `amazon` · `back-fill` |
| proof_docs | paperless IDs of Payment proofs (payment-app screenshots, card/bank receipts) |
| notes | Free text |

### Bill
| Field | Notes |
|---|---|
| id | `B-431` |
| expense_id | Parent Expense |
| kind | `invoice` · `informal` · `payment_proof` · `no_bill` (no document: the Claimant typed every value; cash entries and an Order's leftover with no invoice, W1, W2) |
| bill_no | As printed; empty for informal, payment proof and no bill |
| bill_date | Date on the bill |
| amount | ₹ 2dp |
| description | Becomes the Claim line description; defaults to the Expense's "what for" |
| fulfilled | bool + `fulfilled_on` |
| paperless_id | Document ID; required before the Bill can be claimed, except for kind `no_bill`, which has none until "Add a bill" attaches one and changes its kind (W1) |
| status | `expected` · `ready` · `claimed` · `reimbursed` · `cancelled` (§3.2) |
| review | `in review` (not every field confirmed) · `confirmed`; alongside `status`, not part of it (§3.2) |
| claim_id | Set when added to a Claim |
| remarks | e.g. "Informal/raw bill attached" (auto for `informal`). Required for `no_bill`: "No bill (cash)" for an entry (W1), "No invoice from seller" for an Order's leftover (W2.9); editable. Printed in the form's remarks column |
| file_name | Name of the Bill's file in the claim mail and package (none for `no_bill`, which has no file), made from the Fund's file-name pattern (§2 Fund); shown at filing review and editable for that one file; an edited name is kept |

### Refund
`id, expense_id, amount, refunded_on, reason (cancelled | returned | partial)`. Status `expected` → `received` (a partial Refund claimed in full shows as handled outside Dues instead); marking it received records the amount actually received (default: the expected amount; it may differ, for example by bank fees), and that amount is the Refund's amount from then on. A partial Refund on a delivered Bill (owner decision O4, 3 Dec 2026) leaves the Bill at its printed amount and is claimed one of two ways, chosen per Refund: net (the default), when the Bill's claimable amount is its amount less the partial Refunds claimed net and its Claim line reads that with the remark "₹200.00 refunded"; or in full, when the money back is handled outside Dues (owner, 4 Dec 2026): that Refund is recorded for history only, outside the Open amount, never waited for, marked received or written off, and not in Advance left. Either way the Expense settles. A partial Refund is less than what is left of the Bill: all of it back is the Return of the rest, which Dues always takes, expecting back what is left (owner P8, 22 Dec 2026); a part claimed in full then counts in the Open amount, as the returned Bill covers nothing. It is not marked received for what is left of the Bill or more; a Refund for a cancelled or returned amount may be received for more. On a Bill already on a submitted Claim, it is always claimed in full: the Bill stays claimed at what was sent, and any money owed back to the university is sorted outside Dues (owner S1, 12 Dec 2026). A Refund received for less can have its difference claimed as a ready No bill "Refund short by ₹20.00" (A3b), while that gap is in the Open amount. Once a Bill has a partial Refund, it is not moved or detached (its rest can be returned), a No bill so is not taken back by an undo, and its amount is not corrected to or below what came back; a shortfall's No bill is not returned, moved or detached, is not resized by a corrected Payment, and takes no partial Refund.

### Claim
`id`, `claimant`, `fund_id` (the Fund it files; each Claim is of exactly one Fund), `name` (made from the Fund's claim-name pattern, e.g. `{Month}{n}`, and assigned **when the submission package is built**, since the Fund's mail can carry it as `{claim_name}`: build month + sequence among that Claimant's named Claims that month, e.g. `2026/November1`; renamed if rebuilt in a later month before submission; frozen once submitted, including after recall; a Claim without a built package shows only "Draft"), `status` (§3.3), `submitted_on` (latest submission), `reimbursed_on`, `total` (Σ Claim lines, rounded **up** to whole rupees, for every Fund), `reimbursed_amount` (the credit actually received, entered when marked reimbursed, defaulting to `total`), `template_snapshot` (the Fund's mail, form, file-name and claim-name templates, as they stood when the Claim was filed; later edits never change a filed Claim), `form_doc` (paperless ID of the form PDF).

**Rounding:** a Claim's total is rounded up to whole rupees for every Fund (not a Fund setting); Claim lines keep exact paise. Both are stored on the Claim; the difference is not tracked anywhere else.

### Owed to university (removed)
Removed 12 Dec 2026 (owner S1): money a Claimant may owe back for a Bill the university paid (returned, partly refunded, or not claimed after all) is sorted outside Dues. Dues records nothing for it and never refuses a recall because of it; nothing appears on a form (no minus lines).

### Ledger line (history)
The existing `ledger.csv` rows (199 at import). Read-only history: date, bill_no, description, amount, claim (a header `batch` is taken as `claim`, as the owner's file names it; owner, 14 Dec 2026). Imported as Ledger lines with no Expense or Bill behind them (design D9), so the duplicate check sees them.

### Claimant (profile)
Identity from Zitadel (subject, name, email). Profile fields the form needs: full name, employee code, designation. Payment methods (list of labels, e.g. "Savings account", "Credit card", "Cash"; editable, can be archived, never hard-coded or seeded; the entry-without-a-bill sheet and the payment prompt preselect the Claimant's own active method labelled "Cash", case-insensitive and trimmed, none if they have none), each with optional match hints (bank name, card last 4, UPI handle) used to recognise it on a payment screenshot. Notification preference (Web Push on/off, daily nudge time). Funds: their own order and which they hide (never shared). Claim naming sequence.

### Fund
| Field | Notes |
|---|---|
| id | Key |
| creator | The Claimant who made it. A new Fund is private to its creator; "Share with team" makes it a team Fund |
| name | e.g. "Makerspace", "Travel grant" |
| mail | A mail builder: To, CC, subject, body. Each Fund keeps its own To and CC; a Claimant's personal version of the Fund can change them. Variables Dues fills: `{claimant}`, `{claim_name}`, `{total}`, `{total_in_words}`, `{bill_count}`, `{date_range}`, `{purpose}`, `{breakdown}` (owner K2, 12 Dec 2026: `{date_range}` is the Claim's Bill dates, earliest to latest: "3–28 Nov 2026", "28 Oct – 3 Nov 2026", "28 Dec 2026 – 3 Jan 2027", one date alone when they are all the same day; when no line has a Bill date, every line a No bill, the lines' Payment dates instead; with no date at all it is empty, and any variable filled empty takes one space with it, so "Claim {date_range} for" reads "Claim for"; `{purpose}` is the Claim's Purposes in the order first met, "Robotics club, O-week"; `{breakdown}` is one line per Claim line, "- Banner: ₹1,000.00", a No bill ending "(no bill)", grouped as on the form: lines of no Purpose first with no heading, then each Purpose under its name, groups apart by a blank line). Nothing goes into the subject or body unless this template puts it there |
| notes | Shown only to Dues users, never in the mail or the form |
| form template | A Word file with placeholders; the PDF is made from it (§4 W7). Any approver names the form prints are part of the template text, not profile data. Owner F1, 12 Dec 2026: store it as a file in Dues. Orchestrator calls, pending owner confirmation: a Word .docx of at most 5 MiB, never changed once stored (a new file is a new one; the same bytes are the same file); only an admin stores one; the Fund, or a Claimant's version of it, names one |
| file_name_pattern | Variables `{purpose}`, `{what}`, `{vendor}`, `{person}`, `{n}`, `{kind}` (§4 W7 File names). Makerspace default `{purpose} - {what} {kind}` |
| claim_name_pattern | e.g. `{Month}{n}` ("September1") |
| what_for_hint | Grey example text on the upload prompt's "What for?" |
| archived | Hidden from the prompt; history kept. The Fund's creator or an admin can unarchive it |

- Settings → Funds. **Makerspace** is a Fund like any other: first by default, its template starting as today's Contingency Reimbursement Form. Each Fund files as its own Claim. No budget or cap for now.
- **Preview.** The Funds page shows the form and the mail side by side, filled from a sample claim, with a switch "Use my last claim".
- **Sharing.** The team version of a Fund is edited by an admin and the Fund's creator. Anyone can make "my version" of a Fund's mail, form, file-name pattern or hint; it overrides only for them, with "Reset to team version". When the team version changes under a personal version, that person sees one line: "Team version updated. Compare"; "Keep mine" acknowledges it.
- **Order and hiding.** Each Claimant orders and hides Funds for themselves only. The upload and payment prompt shows Funds in that order and preselects the first (Makerspace is first only by default, until the Claimant reorders).
- **Snapshot.** A filed Claim keeps the template version it used (`template_snapshot`).

### Purpose
| Field | Notes |
|---|---|
| id | Key |
| claimant | Owner |
| name | e.g. "Robotics club", "O-week trip" |
| fund | The Fund it sits in |
| active | bool. Zero or more Purposes can be active at once; ending one ("End trip") stops it catching payments |

- A Purpose is an optional group inside a Fund. Its Expenses form one breakdown group in that Fund's Claim (the form lines and the `{breakdown}` of the mail). An Expense with no Purpose sits in its Fund with no group.
- An active Purpose preselects its Fund on the prompt. With exactly one active, new payments go into it by default; with two or more, the "What for?" step offers the active Purposes as choices plus None. With two or more active Purposes in different Funds, the first Fund in the Claimant's own order is preselected (Makerspace until they reorder), or the shared Fund when all are in one.
- Moving an Expense between Funds changes the Advance left of the Funds it leaves and enters, where they have an Advance on (§2 Advance). A new Purpose starts on the Fund currently preselected on the prompt.

### Advance (a personal amount on a Fund)
Lives inside a Fund: per Claimant and Fund, never shared (not even with an admin, an exception to "admin may see everything"), off by default. When on, the Claimant enters one total (₹, paise) for that Fund. No top-up or return records: they edit the total. The Fund chip on the prompt reads "Makerspace" and, with the Advance on, "Makerspace · Advance".

`Advance left (Fund) = Advance total − Σ Payments + Σ Refunds received + Σ Reimbursements received`, over the Claimant's Expenses of that Fund. A draft Expense does not lower it, and an Expense closed as duplicate, or as paid back by a colleague's Payback (W9), counts for neither its Payment nor its Refunds; undoing the link counts it again. A Payment lowers it. A Refund or a Reimbursement received raises it by the amount actually received. It can go below zero: the Claimant has their own money in. Funds and Purposes work the same whether the Advance is on or off.

### Payee memory
Per Claimant and payee: the type the Claimant gave (shop, online order, paying someone back) and the one vendor the payee stands for (alias, e.g. a gateway name for a shop; none once it stood for two). Both are used to guess kind and to match Bills (W4).

### Person
`name`, optional `upi_handle`, optional link to a Claimant. Used for Orderer and Payback payees.

## 3. State machines

### 3.1 Expense (derived, never set by hand except `closed`)
```
draft ──confirm──▶ open ──Open amount = 0 and all Bills reimbursed/cancelled──▶ settled
  │                  │
  └──discard──▶ closed ◀──mark duplicate / written off──┘
```
- `draft`: created from an Amazon pick or a Back-fill and not yet confirmed by the Claimant. Shared payment confirmations (W1) and bills (W4) skip `draft` and open the Expense directly.
- `open`: confirmed, Open amount ≠ 0 or some Bill not yet reimbursed.
- **Corrections:** amount, payee, date and Payment method stay editable until one of the Expense's Bills is on a submitted Claim; every edit goes to the audit log. The amount stays editable even then (owner N10): sent lines stay exactly as sent, draft lines follow (listed), and the difference shows as a Mismatch.
- **Written-off remainder.** On an Order that stays open, the expected Bill's remainder can be closed as written off (W2.9, "Not claiming"): the Bill is cancelled, no Refund is expected, and the amount is the written off term of the Open amount, so the Order can settle. It is not an Expense closing and is not blocked by Bills on submitted Claims.
- **Closing** (duplicate / written off; owner S5, 12 Dec 2026: a personal purchase is never logged, so there is no personal close, and a mistaken entry is deleted while not on a sent Claim) asks what happens to each expected Refund (still expected, or written off) and cancels Bills without a document that are on no submitted or reimbursed Claim, taking any on a draft Claim off it first; each Bill with a document, and each No bill on a submitted or reimbursed Claim, gets a choice, nothing preselected: Keep it (only the part no kept Bill or counted Refund covers closes, written off), Move it to another payment, or Don't claim it (off a draft and cancelled; on a submitted Claim, recall it first or leave it on the Claim as sent; reimbursed, it stays reimbursed and nothing more is recorded: any money owed back is sorted outside Dues). See expense-tracking "Closing an Expense". In paperless the documents lose their `reimb:*` tag and gain none.
- **Why it's open** (shown everywhere, drives reminders): `awaiting goods` (Bills expected, not fulfilled) · `refund owed` (Refund expected, other than a partial Refund claimed in full, which is handled outside Dues) · `bill missing` (fulfilled, no document; never for a `no_bill` Bill) · `mismatch ₹X` (nothing expected any more, but Bills + Refunds ≠ Payment) · `ready to file` (open; nothing expected or missing its document; no Refund expected other than one claimed in full; Open amount ₹0.00; nothing claimed and not yet reimbursed; at least one Bill ready; reimbursed and cancelled Bills don't block it) · `in claim` (all covered, a Bill claimed and not yet reimbursed, waiting for Reimbursement). `ready to file` and `in claim` never both apply. Reasons are chosen in the order awaiting goods, refund owed, bill missing, mismatch, in claim, ready to file.

### 3.2 Bill
```
expected ──goods arrive / service done──▶ fulfilled? ──document attached──▶ ready ──added to Claim──▶ claimed ──Reimbursement──▶ reimbursed
   │                                          (ready requires both fulfilled AND paperless_id; a `no_bill` Bill is created fulfilled and `ready`, with no document)
   └──cancelled before fulfilment──▶ cancelled  (creates an expected Refund of the same amount)

review, alongside status:  in review ──Claimant confirms every field──▶ confirmed
                           in review ◀──any value changes, or Undo confirm──┘
```
- `shop` and `service` Expenses create their Bill already fulfilled. An entry without a bill (W1) creates a `no_bill` Bill, fulfilled and `ready` at once.
- **`no_bill` Bills have no review.** The Claimant typed every value, so there is nothing to read or confirm: the Bill is `confirmed` from the start and an edit never reopens review. It stays editable until it is on a submitted Claim. "Add a bill" (W1) turns it into a normal Bill, which is `in review` like any other.
- A bill arriving first creates its Expense and a fulfilled, `ready` Bill (you can only scan what you have); no payment record is needed to claim it.
- Only `ready` Bills can be added to a Claim. Also blocked: a Bill in review (not every field confirmed); a Bill matching a Ledger line (§7); a Bill with an open "Check" match (W4.3, one tap to confirm or move); a Bill held by two Claimants with no Payback link (W9.5); a Bill whose Expense has no "what for" (it can be typed inline while building the Claim, W7).
- **Field confirmation.** The fields read from a Bill's document (bill no, bill date, amount, and the like) are each confirmed by the Claimant; the reader only proposes. A Bill is **confirmed** when every one of its fields is; until then it is **in review**. How a Claimant reviews a Bill is designed in [`docs/research/notes/Bill review UX/design.md`](../research/notes/Bill%20review%20UX/design.md) §7 (variant R, approved 21 Nov 2026); see ADRs [0008](../adr/0008-region-marking-has-no-keyboard-only-path.md) and [0009](../adr/0009-bill-confirm-reopen-undo-model.md).
- **Bill limit.** A Bill whose Total is over the Bill limit (₹10,000.00, one for every Fund; a per-Fund limit is a possible later change, not decided) is marked in review with "Over ₹10,000.00" and why; each Bill is judged on its own Total. It warns and never blocks: no stop, no refusal, and it can be claimed as before. The end of a review batch lists such Bills by Reference and Total.
- **Confirmed → back in review.** Any change to a value on a confirmed Bill, by any path, reopens it: it is in review until confirmed again. Keeping the reader's value changes nothing and does not reopen. Undo is allowed until the Bill is on a submitted Claim: one "Undo confirm" per Bill restores the values from before the confirm and puts the Bill back in review. Every confirm, reopen, edit and undo goes to the audit log (ADR 0009).
- **Recall unlocks.** When a Claim is recalled (§3.3), its Bills become editable again. Each Bill stays confirmed until one of its values changes; then it goes back to review and must be confirmed again (ADR 0009). "Undo confirm" is offered again, because the Bill is no longer on a submitted Claim.
- **To check.** A Bill with a document is **to check** until it is confirmed, wherever its payment stands (a draft payment, a delivery not yet come, held, on a Draft Claim); a Bill on a submitted Claim can't change and is not listed. Home's "Check N bills" line and bill review's list hold exactly these; each Ready row's "to check" counts those among Ready.
- **Review commands.** In bill review the Claimant can also correct the seller and the GSTIN, set a value without confirming it, mark a GSTIN (or a non-Invoice's bill no) "Not on the bill" (confirmed with no value; never the total, date, seller or an Invoice's number), and undo a confirm of fields (exactly those fields, until the Bill is on a submitted Claim). Spots marked on the bill are not stored. In bill review an edit of a value on a confirmed Bill sets it without confirming it: only that field waits to be checked again, the others stay confirmed, and "Confirm bill" confirms every open field. Each change runs through Home's preview: what it changes beyond itself is listed before it runs ("This also happens", Go ahead or Cancel) and in its result; Undo takes a step back through the same preview, only for a step with a reverse command (a total typed where none was read has none; "Undo confirm" only for a confirm made in the same visit). One step runs as one transaction: all its commands or none. Bill review shows each Bill's file as page images, read through Dues' own Paperless account (read only) and rendered on the server; a file Dues can't fetch leaves the read values shown with "Dues couldn't show the bill's file".
- **Corrections after a document is attached:** amount, bill no and date stay editable (e.g. the reader got them wrong). An edit reopens review (above) and marks the Bill "differs from the document"; the label stays until the Claimant confirms the document says so. Every edit goes to the audit log. Locked once the Bill is on a submitted Claim.

### 3.3 Claim
```
draft ──app builds form + package, Claimant sends──▶ submitted ──marked reimbursed──▶ reimbursed
  ▲                                                             │
  └───────────────────────recall (edit and resend)──────────────┘
```
- Adding/removing Bills only in `draft`. A Claimant can have several `draft` Claims.
- Moving an Expense to another Purpose or Fund while its Bill is on a draft Claim takes the Bill off that draft and onto the draft Claim of its new Fund.
- Recall returns the Claim to `draft` with its name; resubmitting updates `submitted_on`. In paperless, recall puts `reimb:ready` back on the Bills' documents and keeps the Claim field.
- On `submitted`: documents → `reimb:claimed` with the Claim field set (not at draft).
- On `reimbursed`: Bills → `reimbursed`, Claim lines appended to the Ledger, documents re-tagged `reimb:reimbursed`.

## 4. Workflows

Each step marks who acts: **K** (the Claimant), **T** (tracker app), **P** (paperless), **C** (Claude, optional; withdrawn for now: the Claimant's own Claude Code reading over MCP was dropped (owner Q15, 14 Dec 2026), §9).

### W1. Log a payment right after paying (phone) — the zero-friction path

**Goal:** paying, then sharing the payment confirmation, is the *only* required action — whatever the Claimant pays with (CRED, GPay, PhonePe, Paytm, BHIM, a bank app, a card). Everything else is automatic or optional later.

1. **K (the only required step):** share the payment confirmation to the paperless uploader, pinned as a Direct Share target so it is one tap: the payment app's success screen (its share button if it gives an image, otherwise screenshot → share), a card/bank receipt, or an order confirmation for card checkouts.
2. **P:** stores it under K's paperless user (owner = Claimant), type `Payment proof`, tag `inbox`; webhook to T.
3. **T: extracts** the fields by sending the page images to the bill reader (ADR 0006): the Claude Code CLI on the server, on the latest Opus, which reads each of every Claimant's bills once, with no opt-in (owner Q15, 14 Dec 2026). Values come back as printed; Dues converts and checks them.
4. **T: logs the Expense immediately** — not a draft, with whatever Dues can read. Kind guessed from the payee (remembered type, known vendor history; Amazon/Robu/Blinkit → `online`, else `shop`), Payment method matched via the Claimant's method hints (bank name, card last 4, UPI handle), "what for" left empty. An order-confirmation screenshot, if shared, fills `order_ref`. Dedupe: a second screenshot with the same UPI ref attaches to the existing Expense instead of creating one. When neither can be read (no ref), two confirmations from the same Claimant within 10 minutes get "Same payment as E-x?" (one tap merges; never automatic).
5. **T: the one question** — Dues asks only "What for?" (a Web Push to K's phone: "₹2,500 to Robu.in logged. What was it for?", actions *Add details* and *Later*; ignoring it is fine). The same step carries:
   - **Ordered by:** Me (default) or a recent Person; stored in `orderer`.
   - **Fund and Purpose:** Funds are shown as choices in the Claimant's own order, the first preselected (Makerspace by default); the chip reads "Makerspace" and, with the Advance on, "Makerspace · Advance". The Fund's "What for?" hint shows as grey example text. An active Purpose preselects its Fund. With exactly one Purpose active, the payment goes into it by default, one tap to put it elsewhere. With two or more active, the step offers the active Purposes as choices plus None. With none active, no Purpose is offered. Kind and order ref stay one tap away.
   - **Payee type:** the first time a payee that is a person (not a shop) appears, Dues asks once: *Shop / Online order / Paying someone back*. The answer is remembered for that payee. "Paying someone back" makes the Expense a Payback (W9).
6. **While waiting for a Bill,** the Expense sits in "Waiting for invoice" (W10). When the Orderer is someone else the line reads "Invoice with <name>".
7. **Later, in batch:** Expenses missing "what for" collect under one attention item ("3 payments need a description"); the daily nudge links there. They can be described in one pass, and "what for" is needed only before a Bill goes on a Claim.

**When extraction fails:** the Expense is still created with the screenshot attached and amount blank, flagged "Couldn't read this payment" — never dropped. K fills the amount once.

**No bill to attach** (cash: autos, rickshaws, small transport): Home has **+ Add without a bill**. One sheet. A no-bill entry carries every field a normal Expense with a Bill has, except those that cannot exist without a document.
- **Fields it has:** *What for* (becomes the claim form line), *Amount*, *Date* of the transaction (default today, any past date allowed), *Fund* (chips in the Claimant's own order, the first preselected; Makerspace is first until they reorder), *Purpose* (optional), *Vendor/payee* (free text, optional, for example "Auto"), *Kind* (shop, service or online; transport is service), *Ordered by*, *Payment method* (preselects the Claimant's own active method labelled "Cash", none if they have none; UPI or card allowed when there is no screenshot), *Payback* (paying a colleague back) and *Remarks* (goes in the form's remarks column; starts as "No bill (cash)", editable).
- **Fields it does not have:** bill number, GSTIN, order reference, UPI reference, documents, matching and review. No document is expected.
- Saving creates an open Expense with those values and one `no_bill` Bill of the same amount (an entry never has an expected Bill), Fulfilled and `ready`: it goes straight into Ready to file. There is nothing to match or review, since the Claimant typed every value. It stays editable from Ready to file until it is on a submitted Claim.
- **Add a bill.** If a bill or screenshot turns up later, "Add a bill" on the entry attaches the document and turns the Bill into a normal Bill of kind `invoice`, `informal` or `payment_proof`, which then goes through review like any other (§3.2). A bill whose file or number another Claimant's Bill holds is never refused: it is attached, and a line on a draft Claim comes off it, held by two until "Link as payback?" settles it (claimed already by them: it stays off any Claim; owner Q10, 13 Dec 2026).
- It counts against the Advance like any other spending on that Fund.
- Any number of no-bill entries can be made for the same day or trip. There is no recents or quick re-add shortcut.
- No self-declaration for now; the remarks column is enough. A Fund may carry a declaration template later (a future possibility, not a requirement).

Back-fill (W6) is withdrawn for now.

**Checks before build:** which paperless uploader app supports Android Direct Share (and iOS share sheet, for iPhone Claimants) and logs in as the Claimant's own paperless user; extraction accuracy on a sample of real confirmations from several apps (CRED, GPay, PhonePe, Paytm, a bank app; ~10 each).

### W2. Online order: delivery, partial delivery, cancellation
1. An `online` Expense is the Order. It starts with **one expected Bill for the full Payment** and reason `awaiting goods`.
2. As each delivery's Invoice arrives (W4 or W5), it is split off the expected Bill as its own fulfilled Bill; the expected remainder shrinks. Each Invoice can be claimed on its own, so an Order can be partly reimbursed. An invoice smaller than the open amount splits the Order the same way when it matches (W4.3). With several Bills waiting (a delivery arrived without its invoice, the rest still expected), the invoice goes onto the one of exactly its amount; else it splits a larger delivered one before the expected Bill; else, larger than every waiting Bill, onto the largest delivered one. What it covers beyond that Bill and the Payment still uncovered comes off the expected Bill (used up, cancelled with no Refund, when it is all); any further excess is a Mismatch. It is never added beside a Bill it could take, so one purchase never spreads over two Expenses (owner Q5, Q6, 14 Dec 2026). If that invoice later moves away, is detached or reads smaller, the Bill it used up waits again for exactly what came back.
3. Cancelling part of an Order reduces the expected remainder by that amount and creates an expected Refund for it; cancelling everything left turns the remainder into a Refund.
4. K marks a Refund received when the money is back.
5. Returned after delivery (Bill not yet on a submitted Claim): Bill → `cancelled` permanently (it can never become ready again, even after a recall) and an expected Refund.
6. Returned after the Bill was on a submitted Claim: the Bill is cancelled but stays a line of that Claim as sent, and an expected Refund is made; any money owed back to the university is sorted outside Dues (owner S1). Has never happened.
7. Replacement with no money change: nothing changes except the Bill stays expected longer.
8. The Order completes (Expense `settled`) when its Bills + Refunds add up to the Payment and every Bill is reimbursed or cancelled.
9. **The Order page.** At the top, the Payment: amount, date, method, proof, order number. Then each Bill (amount, seller, status) with **Move to another payment** (larger than what the target still expects, it uses that up and the rest shows there as a Mismatch, never refused (owner money rule); onto an entry without a bill, a Bill split off it or a document parked as its same file follows the document to the entry's Bill, and it is refused only while a copy is merged into the Bill; never to another Claimant's Expense, an admin included; a Bill on a submitted or reimbursed Claim never moves), **Detach** (becomes its own invoice-only Expense, keeping the Order's kind, which can be corrected) and **Edit** (opens review R). Then **Still expected ₹x** with **Item cancelled** (expects a Refund of that amount; **Refund received** when it lands) and **No more invoices**. A Bill another bill used up reads **Covered by another bill**, never cancelled (owner N9). A line Claimed without a bill moved onto an entry without a bill lowers the entry's own No bill by as much, listed, and only the entry's own No bill, never a line moved in before it; moved off again, the entry's own No bill is its Payment less the lines still on it, listed, in whichever order the lines leave, so it never claims past its Payment and nothing drifts across moves; an entry's own No bill it used up whole reads **Claimed on the moved line** (N13); a cash entry's own line moved onto another cash entry does the same (owner P6, 22 Dec 2026). A bill arriving after a line Claimed without a bill was sent claims only what it adds on a new Claim, later bills sharing the line in the order they arrive, after what bills already sent were sent less comes off; the line stays as sent, and what the bill was sent less is kept while its Claim stands. A bill returned whole expects its whole amount back, however much the line covers; part of a bill returned (an item on it) expects back only that part, as a partial Refund (owner P8, 22 Dec 2026); what of that part, or of the rest or the whole bill returned, the sent line already claimed is listed, and on a bill on a sent Claim the person is told the money comes back from the shop while the sent claim already asks the university for it, settled outside Dues until that Claim is taken back. An own line another line lowered, itself moved away, takes its entry's whole Payment along, listed, and never claims more than that Payment; back home it is the entry's own No bill again (P6). "Don't claim it" on several bills in one close lists each part against the sent line as the close's moves leave it, before any bill is dropped, never more than the line. A bill joining its Order by the order number on it is said as an automatic attach, with Undo (owner P7). "Don't claim it" on a bill the sent line covers lists what of it stays claimed on that line ("₹50 of this bill was already claimed on the ₹300 sent"; proposed words) (P15). A Move or a Return that leaves the sent line claiming money the bills claim too, or a sent bill sent less than the line now justifies, lists the difference; it shows as the Order's Mismatch (N17). A bill with no order number joins its Order only by hand, with Move; the Expense Intake made from that bill is then removed in the same Move, listed ("The ₹870 entry made from this bill is removed: the bill now belongs to <Order>"), and undoing that removal moves the bill back onto it, listed (refused while the bill is on a sent Claim, or once it is gone), while a Payment the person recorded stays, listed ("₹870 paid with no bill left on <Expense>"; proposed words) (N8). A corrected Payment leaves sent lines as sent and lowers draft lines, listed; the difference shows as a Mismatch (N10).
   - **No more invoices** means "stop waiting". It asks one question, "₹270 of this order has no invoice. What happened?", with three options, each with a one-line consequence shown under it:
     - **Refund coming**: "The money is coming back to you. Dues waits for it; nothing is claimed." The remainder becomes an expected Refund; **Refund received** when it lands.
     - **Claim without a bill**: "You still paid it. ₹270 goes on your next claim as a line with no bill." The remainder becomes a `no_bill` Bill with the Order's What for and the remark "No invoice from seller" (editable), `ready` in Ready to file: never more than the Payment leaves uncovered by the Order's other Bills, and not offered when that is nothing (owner Q6: the higher of the Payment and the Bills' own total is claimed, never more). With nothing expected (an Invoice that went onto the expected Bill moved away, an Invoice moved off an Order already closed out, an Invoice smaller than the one delivered Bill), Claim without a bill is still there for the part of the Payment nothing covers, so the Order never claims less than that higher value.
     - **Not claiming**: "You'll cover it yourself. Nothing is filed." The remainder is closed as written off (§3.1). With the Advance on, the amount stays spent.
   - Each choice can be undone from the Order page: the remainder is expected again. A Refund already received, or a Bill on a submitted Claim, is locked (§3.2).
   - A leftover under ₹10 (for example ₹1 from rounding or a coupon) skips the question and offers "₹1 left. Close the order?"; yes is the same as Not claiming. It is never closed silently.

### W3. Shop or service payment
1. W1, with kind `shop` or `service` → one Bill created already fulfilled, reason `bill missing` (not for an entry without a bill, whose `no_bill` Bill is `ready` at once).
2. K scans the paper bill (W4) or, if none exists, marks the payment confirmation as the Bill (`payment_proof`). Bill → `ready`.
3. In paperless a Payment proof loses `inbox` and gets its Expense ID but no `reimb:*` tag, unless it was marked as the Bill.

### W4. A document arrives (phone share, upload, email, Mac drop)
Any document is logged with zero further steps; matching prevents the same purchase becoming two Expenses, whatever order the payment confirmation and the invoice arrive in.
1. P: stores it under the uploader's paperless user, tag `inbox`; webhook to T.
2. T classifies it: **payment confirmation** (→ W1) or **bill** (Invoice / Informal bill), from OCR text.
3. For a bill, T extracts vendor, bill no, bill date, total, and looks for the Claimant's Expense it belongs to. **Amount leads and the vendor is a soft signal**, because a UPI payee name is often a gateway or a person: candidates are Expenses with the same amount and a date within ±10 days (or an exact Expense ID / order no. when known), and online Expenses whose open amount is larger than the invoice (below).
   - **Auto-attach only when** the amount is exact, the date is within the window, AND (the vendor or order number matches, OR there is exactly one candidate). It becomes a fulfilled Bill (splitting an Order's expected Bill when it is an online Expense).
   - **Smaller than the open amount** (an online Order that arrives in parts): the invoice still auto-attaches and splits the Order's expected Bill when the date is within the window AND the order number or the shop matches; with several Bills waiting it splits a larger delivered one first (W2.2). The shop includes the platform and learned aliases. Otherwise it attaches to the best candidate with "Check". An invoice that could split an Order but exactly matches another candidate raises a Check and never splits.
   - **Late invoice for an old Order:** a still-open online Order from the bill's shop outside ±10 days takes the bill, up to its Open amount, with a Check, so one purchase never becomes two Expenses. There is no day cap; the old Order keeps being nudged by Reminders until "No more invoices". A Bill on a submitted or reimbursed Claim never moves; if a reimbursed invoice later turns out to belong to an old Order's payment, that Order is closed with "No more invoices" → "Not claiming" and a remark such as "reimbursed under E-x".
   - **Marketplace invoices** (for example Amazon): the platform is the shop for matching; the "Sold by" seller is detail, so a different seller name never breaks a match. The order number read from the first invoice is saved on the Expense, and later invoices match on it exactly.
   - **After an auto-attach** Dues says once: "₹2,100 invoice added to <shop> · <what for>. ₹2,770 still expected." with Undo and Move.
   - **Anything else** attaches to the best candidate with a visible "Check: could also be E-xxxx" in attention and a one-tap move. Only intake raises a Check (owner C2, 12 Dec 2026); nobody raises one by hand. The Bill can't go on a Claim until the Claimant confirms or moves it. The best candidate is ranked by order number, then exact amount within the window, then vendor, then nearest date, then lowest ID. An order number still leads: an exact-amount candidate only stops an automatic split, it does not outrank an order number match.
   - **Learning:** an answer to a Check on Home (confirm, or a move the Check offered) whose payee is not the bill's shop asks "Is GatewayPay Merchant 78 always Sample Tools?" in its confirm step; only "Always" teaches Dues the payee-to-vendor alias (e.g. a gateway name = a shop), one shop per payee, said in the result; "Only this time" teaches nothing. Any answer naming another shop for that payee leaves it with none, for good, and says so. An alias stands in for the shop's name only: a payment fitting only through it never takes a bill alone while any other payment could, a larger online order included.
   - **Payback:** a payment to a person marked "Paying someone back" expects a Bill of that amount from any vendor. The vendor check is skipped; it matches on amount and date (W9). A Payback is neutral on vendor: with several candidates it raises a Check, and it auto-attaches alone only for its exact amount.
   - **No match** → a new Expense is **logged immediately** from the invoice: amount = bill total, vendor, paid_on = bill date, Payment method "not recorded". If the vendor can't be read it shows "Unknown", and review asks for the vendor once. The Bill is fulfilled and claimable at once — a payment record is never required to claim.
4. **Invoice before payment:** an order confirmation for that Expense attaches to it as Payment proof (order number first, then amount, date and shop), yet leaves it waiting for its payment confirmation; the same confirmation file again is not added twice. A payment confirmation arriving later for that Expense (same amount ±₹1, date ±10 days, payee ≈ vendor or a learned alias) attaches to it as Payment proof and fills paid_on, Payment method and reference — instead of creating a new Expense. When two invoice-only Expenses fit the confirmation equally well, a new Expense is logged, never a guess.
   - **One payment for several invoices:** if the payment equals the sum of 2–3 invoice-only Expenses from the same vendor within ±10 days, T suggests merging them into **one Expense** (one tap, never automatic). Each invoice stays its own Bill, so each is still its own Claim line.
5. T writes back to paperless: removes `inbox`, sets document type, correspondent (vendor), custom fields (§5), tag `reimb:ready`.
- **State moves** are "add one `reimb:*`, remove the other two" in a single API call (`bulk_edit` `modify_tags`, or a PATCH with the full tag set).
- Earlier "draft from document" behaviour is replaced by this; `draft` remains only for Amazon picks and Back-fill.

### W5. Pick my orders from the shared Amazon account (laptop; withdrawn from the current change with the token API, returns later as its own decision)
1. K presses "Read Amazon" in T → hand-off to C.
2. C (Claude in Chrome, logged-in session, read-only) reads orders since the last run: date, order no., items + images, total, ship-to, payment method, placed-by, delivery status per shipment, invoice availability. Posts them to T as candidates.
3. K ticks the orders he paid for (or paid back the orderer for). Each tick → Expense (`online`, orderer from Amazon "placed by") with one expected Bill per shipment; already-delivered shipments are marked fulfilled.
4. For fulfilled shipments, C downloads the invoice PDF and uploads it to P with the Expense ID → W4 auto-attaches (exact Expense ID, no suggestion needed).
5. Candidates matching a Ledger line or an existing Expense (order no.) are shown as already tracked.

### W6. Back-fill (withdrawn from the current change; returns later as its own decision)

(Kept below as the record of the earlier design.)
1. The maintainer asks Claude to back-fill a period. Claude gets the statement (downloads it from the bank's site in Chrome after the maintainer logs in, or reads a file the maintainer provides), parses it, and drops lines already tracked (same amount ±3 days, or UPI ref).
2. Claude asks the maintainer which remaining lines are lab Expenses, then creates them through the app API as `draft` Expenses (source `back-fill`, amount, date, payee, Payment method, UPI ref), attaching any matching documents.
3. The maintainer confirms the drafts in the app like any other draft (W1 step 4).
- The app has no statement upload, parser or reconciliation screen; it only needs the API to create drafts and to list existing Expenses for de-duplication.

### W7. File a Claim (app feature, ADR 0003)
1. **K reviews at filing time, in one sitting:** all ready-to-file Bills first (any Bill still in review is confirmed here), then the filled form and the mail breakdown. T creates a `draft` Claim, runs the duplicate check (§7) across all Claimants, and lists Bills whose Expense lacks "what for" with an inline field.
2. **What goes on which Claim:** each Fund files as its own Claim, with its own total and its own "File" in Ready to file. Purposes are breakdown groups inside that Fund's Claim; Expenses with no Purpose sit together.
3. T fills the Fund's form template from the Claimant profile and Claim lines (grouped by Purpose; lines with no Purpose together; total rounded **up**; amount in words), renders the PDF, and assembles the submission package: form PDF + Bill files + the mail built from the Fund's mail template (To, CC, subject, body with its variables). **Nothing goes into the subject or body unless the Fund's template puts it there.** The Claimant sees the mail draft and can edit it before it is made. T keeps a snapshot of the template version used on the Claim (§2 Fund).
   - **Original files.** The mail and the package carry the original files, untouched: the PDF or image as shared, never a copy with reading boxes.
   - **Attachment size.** Mail attachments are base64-encoded, which adds about a third, and Gmail's 25 MB limit applies to the encoded mail, so the target is about 18 MB of raw files. If over, T shrinks the largest images first, then scanned PDFs, until it fits; text PDFs are left alone. The filing review lists every file shrunk ("3 photos made smaller to fit 25 MB"). The originals in paperless never change. A scanned PDF is shrunk by turning its pages into 150 dpi JPEGs and rebuilding the PDF. If it is still too big, T refuses and names the largest file to remove or replace; a Claim is never split (one mail per form). Open: confirm the limit with one real ~22 MB test draft (§11).
   - **Lines with no bill.** A `no_bill` line is one form line with its text, amount and remark (in the remarks column). The mail breakdown marks it "no bill". It has no attachment and no file name.
   - **File names.** Each Bill that has a file is named from the Fund's pattern. Variables: `{purpose}`, `{what}` (the Bill's description, which defaults to the Expense's "what for"), `{vendor}`, `{person}`, `{n}`, `{kind}` ("Invoice", "Bill", or "Payment" for a payment proof used as the Bill). An empty part is dropped with its separator. `{n}` is added only when two names in one Claim would clash, in one numbering style. Makerspace default `{purpose} - {what} {kind}`, e.g. "Solder Invoice", "Club - Acrylic Beads Invoice". Every file name is shown at filing review and can be edited for that one file; an edited name is kept.
4. T stores the form PDF as a `Claim form` document (a draft writes nothing else to paperless).
5. **Mail, never sent by Dues (principle 8).** Primary path: a Gmail draft (Gmail compose scope) with the form PDF and Bill files attached and the body from the Fund's template. Fallback: download a zip of all files plus a "copy body" button. If Gmail is blocked: an `.eml` file. A later path: the Claimant's own Claude Code (MCP) using its Gmail connector to prepare the draft; this needs its own decision (§9). Registering Dues with Google for Gmail drafts is parked (§11).
6. After the draft or download, T asks "Sent it?". Yes marks the Claim `submitted`. Only now T sets tag `reimb:claimed` and the Claim field on the Bills' documents and on the Claim form document, so Claims shows the whole package.

### W8. Reimbursement arrives
1. Claimant marks the Claim reimbursed when the money arrives (one credit per Claim, paid in full), entering the amount actually received (default: the Claim total); on a Fund with an Advance on it raises that Fund's Advance left (§2) → §3.3 completion: Bills `reimbursed`, Claim lines appended to the Ledger, documents re-tagged.

### W9. Payback to a colleague
1. Colleague paid the vendor; Claimant pays the colleague back (W1).
2. Expense records `payback = true` (the Claimant answered "Paying someone back" for that payee, W1), payee = colleague, vendor = the shop/site once a Bill arrives (kept separately), orderer = colleague. Dues expects a Bill of that amount from any vendor; the vendor check is skipped and it matches on amount and date (W4).
3. If the colleague is also a Claimant and logged that vendor payment as their own Expense, T offers to link it (and may withdraw the offer until it is answered) and the colleague, and only they, confirms ("Mickey says he paid you back ₹900 for Sample Tools: yes / no"); until they do, nothing of theirs moves or shows, and T sees only "held by <colleague>". On yes their Expense closes as "paid back by <Claimant>" and leaves their Advance, and their copy of the Bill merges into the Payback's (one Bill; a document only their copy had is kept). Only that purchase joins: the yes is refused while their Expense holds other Bills, and they are not asked it then. After a no, T may offer again. A Bill three Claimants hold is never linked. Otherwise Bills come from the colleague (forwarded invoice) → W4.
4. A Bill in a colleague's name files as is; no note is needed. The form shows only the invoice (date, bill no, description, amount). Payback, payee, Orderer and Payment method never appear on the form; they live in the app only.
5. **Undo:** either Claimant can undo the link (colleague's Expense reopens with their copy, a kept document goes back) until the Payback's Bill is on a submitted Claim; then it is locked until that Claim is recalled. Nothing else T does to their Bill after the link (move, close, cancel, refund, Check) stops the colleague's undo.
6. **Never linked:** if both Claimants hold the same Bill (§7 match) and no link exists, **both** are blocked from claiming it and both get "Link as payback?"; never first-claimer-wins. If neither logged a Payback, either may say "this was a Payback" to make their own side one.

### W10. Home
Home has **+ Add without a bill** (W1) and three lists: **Waiting for invoice** (Expenses with any live Bill that has no document yet, a `no_bill` Bill never counting; "Invoice with <name>" when the Orderer is someone else), **Ready to file** (Bills ready for a Claim; one "File" per Claim that would be built, W7), and **Filed awaiting money** (submitted Claims not yet reimbursed). For each Fund with an Advance on, Home also shows that Fund's Advance left as a primary block (hidden when off): red below zero, amber at 15% or less of the total, green above that. Below zero it carries "₹x of your own money in". Placement and visuals are the designer's, not the spec's.

## 5. paperless-ngx setup (to be created by Claude; currently fresh install)

**Multi-Claimant:** each Claimant has a paperless user (same Zitadel identity via paperless OIDC login, to confirm with infra). Documents are owned by the uploading Claimant; the tracker's service account can read all and only shows a Claimant their own. The owner on a phone upload is how T knows whose draft Expense to create.

**Status lives in Dues.** Paperless has no status lists (no Ready, Claimed or Reimbursed views); status shows there only as a tag chip. Claimants get no paperless views: Dues is their only screen, and their paperless login exists only so uploads carry their owner.

**Saved views (admin only):**
| View | Filter | Shown |
|---|---|---|
| Inbox | tag `inbox`, oldest first | dashboard; empty means nothing to do |
| Not in Dues | no `inbox` tag, and neither Expense ID nor Claim field set | dashboard; empty means every document is linked |
| Claims | Claim field set, sorted by Claim | sidebar only |

Rule: a dashboard list is one that should be empty, and filters read link fields, never hand-kept ID lists.

**Document types:** Invoice · Informal bill · Payment proof · Claim form.

**Tags:** `inbox` (paperless's own inbox flag, on every consumed document, removed when linked) · `reimb:ready` · `reimb:claimed` · `reimb:reimbursed`. Dues writes no `personal` tag (owner S5, 12 Dec 2026).

**Correspondents:** vendors (auto-learned; created on confirm in W4).

**Custom fields:**
| Field | Type | Purpose |
|---|---|---|
| Expense ID | Text | Tracker link (`E-213`); set on uploads that already know their Expense so W4 can auto-attach |
| Bill ID | Text | `B-431` |
| Amount | Monetary (INR) | Bill amount as confirmed |
| Bill no | Text | As printed |
| Claim | Text | e.g. `jdoe/2026/November1` |

**Storage path:** `{{ owner_username }}/{{ created_year }}/{{ document_type }}/{{ title }}` — paperless media lives on TrueNAS (§6).

**Workflow:**
*Notify tracker* — Document Added and Document Updated (owner P4, 22 Dec 2026; one workflow, the same body) → Webhook `POST <tracker>/hooks/paperless` with document ID.

**Intake channels:** Android uploader app (share menu) for payment screenshots and photos; web upload; optional mail rule per Claimant for forwarded invoices.

**Own uploads:** paperless adds `inbox` to every consumed document, including the tracker's own uploads (Claim forms, Amazon invoices, the historic import). The tracker removes `inbox` from them, or Inbox never empties.

**API use by the tracker:** service-account token; `GET /api/documents/<id>/` (+ OCR content) on webhook; `custom_field_query` to find by Expense/Bill ID; one `PATCH /api/documents/<id>/` per document to set its tags, type, correspondent and fields (the full tag set, read first); `post_document` (+ `/api/tasks/`) for uploads (claim forms, Amazon invoices).

## 6. File storage (ADR 0004)

- Documents live in a dedicated TrueNAS dataset (e.g. `<pool>/reimbursements`) exported over NFS only to the Proxmox host (`<PVE_HOST>`), mapped to one service UID, bind-mounted into the paperless LXC and the tracker LXC. Not on the general SMB share, not in user home folders, never mounted on client machines.
- **Blocked** until the NAS has snapshots, an off-site backup and healthy disks. **Launch on paperless's local disk** with the nightly backup, only until TrueNAS is connected; preparing the NAS is a separate task, and the move needs the maintainer's OK.
- Other Claimants never see or need a folder; the app offers "download Claim" for local copies.
- Historic `Filed/` content is imported once: files into paperless (owner: the maintainer, tagged with their Claim, `inbox` removed), rows already in the Ledger.

### 6.1 The maintainer's Mac folder (ADR 0002, maintainer only)

(Withdrawn from the current change with the token API; returns later as its own decision.) The maintainer keeps a local `Reimbursement` folder in sync with their data in the app. Claude runs the sync on demand ("sync") and before building a Claim.
- **Mapping:** root = their Bills not yet in any Claim; `Working`, `Working2`, `Working3` = their `draft`/`submitted` Claims (one each); `Filed/<year>/<Claim>` = their `reimbursed` Claims. Each folder also holds that Claim's form docx/PDF.
- **Folder → app:** a new file in the root (SHA-256 not yet in paperless) is uploaded to paperless with the maintainer as owner and tag `inbox` → W4.
- **App → folder:** a Bill document missing locally is downloaded into the folder its Bill/Claim maps to; when a Claim changes state, Claude moves its folder accordingly (WorkingN → `Filed/<year>/<Claim>`).
- Additive and keyed by SHA-256 = paperless `checksum` (paperless 3.x uses SHA-256): never deletes or renames across; local renames don't break links.

## 7. Duplicate check

Runs on: confirming an Expense, attaching a Bill, Amazon pick, adding a Bill to a Claim, correcting the number or amount of a Bill on a Claim, moving a Bill on a Draft Claim, or its Expense, to another Fund. Spans all Claimants.
- **Block**: same `bill_no` (case, spaces, `- / . _ #` and the dashes U+2010 to U+2015 ignored, 4+ characters) + same amount + same seller or unknown on either side, as a Ledger line or another Bill (any Claimant); same Amazon order + shipment already tracked; same file checksum already linked to another Bill of the same Claimant; on another Claimant's Bill it is taken in and held by two Claimants, "Link as payback?" (owner Q10, 13 Dec 2026).
- **Warn**: numbers equal only after dropping leading zeros or reading OCR look-alikes as one, or both in either order (O reads as 0 only where it touches a digit and no letter: PO-1, SO42, INVO5 keep a real O); same number and amount but 3 characters or fewer; same number and seller, another amount; same number and amount from two known different sellers. Also: same amount within ±7 days and similar vendor, no bill_no to compare — checked against open Bills **and the Ledger** (catches Informal bills and Payment proofs, which have no number). An empty or separator-only number counts as no number. Resolve "same thing" ("Keep which?": the other Expense closes as a duplicate of the kept one, its Bills with a document move to it or merge into the Bill with the same document, Bills still waiting stay; its notes show on the kept one, not copied; Undo restores both) or "different" (remembered per pair, permanently; that pair never warns again).
- A Payback and the colleague's linked Expense are one purchase, not duplicates (W9 merges them).
- **No match**: two known different sellers whose numbers differ in more than separators; another financial year (read from the number only).
- Cross-Claimant hits show only that the Bill is already claimed (in the Ledger or on a Claim) or, on no Claim yet, held, and by whom, not the other Claimant's details.

## 8. Reminders ("needs attention" rules)

| Rule | Condition |
|---|---|
| Draft waiting | Expense `draft` > 24 hours since logged (hours, not calendar days) |
| Goods late | Bill `expected` > 7 days after paid_on |
| Refund owed | Refund `expected` > 10 days, one Dues waits for, on an open Expense; on a closed one only a partial Refund a Recall turned net on a Bill that close left on its Claim (owner H5, 14 Dec 2026) |
| Mismatch | Nothing expected (no expected Bill or Refund) but Bills + Refunds ≠ Payment; fires at once. Fix: add a Bill, record a Refund, or correct the amount |
| Invoice waiting | Expense in Waiting for invoice > 14 days from paid-on with a Fulfilled Bill lacking a document (a Bill still expected is Goods late's, per Bill): the only invoice reminder, raised once; "Ask <name> for the <vendor> invoice" when the Orderer is someone else |
| Needs description | Expense without "what for" (one grouped item; daily nudge) |
| Couldn't read | Payment proof whose amount couldn't be extracted |
| Check match | Bill attached with another candidate Expense, not yet confirmed |
| Link as payback? | Same Bill held by two Claimants, no Payback link |
| Paid you back? | The paying Claimant offered a link; the colleague answers yes or no |
| A bill you share was returned | Another holder of a shared Bill recorded their copy as returned, while this Claimant's copy is live, not reimbursed, on an open Expense, with nothing of it yet expected back; one per Bill, naming who returned it. Fix: record your part as returned or expected back |
| Claim unpaid | Claim `submitted` > 45 days |
| Possible duplicate | §7 warn |

Items, the daily nudge and Home show the viewer's own; an admin sees other Claimants' only on an "Everyone" view.

## 9. Claude Code reading: dropped (owner Q15, 14 Dec 2026)

One reader, the server's Claude Code CLI, reads each bill once; a Claimant's own Claude Code does not read over MCP. The plan below is kept as history only.

A Claimant's own Claude Code could read their unconfirmed Bills and propose values. MCP is the only door, and it only reads: no token API, for the maintainer either. Behaviour is decided in `docs/research/notes/Claude Code checks UX/decisions.md`; capability spec `document-intake`.

| Job | How |
|---|---|
| Connect | Settings shows one line; pasting it installs the Dues plugin (remote MCP server and a skill) and starts the first run; Dues' own consent page asks Allow / Don't allow |
| Read my bills | The Claimant says "read my bills"; Claude Code reads each unconfirmed Bill and adds a Reading; the Claimant confirms in Dues |
| Result | One line and one link in the terminal; Dues shows no "in progress" or failure state |
| Disconnect | One per Claimant in Settings, on every computer at once: tokens issued before the cut-off time are refused; Readings already made stay |

It cannot confirm a Bill, build or send a Claim, or change anything but add a Reading. Withdrawn for now, to return as their own decision: Back-fill (W6), Amazon picks (W5), the maintainer's folder sync (§6.1), marking a Reimbursement by Claude. Drafting the mail through the Claimant's Claude Code and its Gmail connector is a later path (W7); Dues itself never sends mail.

## 10. Platform and security

- **Identity:** Zitadel (`auth.example.org`), sign-in via Google Workspace only. Zitadel project "Dues" with a confidential OIDC web app (authorization code + PKCE). Authorise from the project roles claim only; `groups` and other custom claims are ignored. Signing in without the `claimant` role gets no access (no self-service onboarding, and no admin-only accounts: access needs `claimant`); project roles `claimant` and `admin` (later `approver`, `finance` if approvals move into the app). Roles granted and reviewed in the Zitadel console for now. Users keyed on Zitadel user ID (`sub`), not email. No local passwords, no second user DB beyond the profile.
- **Sessions (ADR 0010):** roles are read at sign-in and kept with a server-side session, which ends after 7 days idle, 30 days after sign-in, or when the Zitadel token's lifetime passes, whichever is first. So a removed role takes effect at the next sign-in or when that lifetime passes. Sign-out ends the Dues session only. Dev has a demo login (three fictional people) instead of Zitadel; it is off, and its sessions refused, wherever Zitadel settings exist.
- **Admin reads are audited.** An admin opening another Claimant's Expense, Order or Claim is written to the audit log as a read entry (actor the admin, owner the Claimant); a Claimant's own reads are not logged.
- **Profile gaps:** Zitadel has name and email only; employee code and designation are entered by the Claimant once in their profile.
- **paperless-ngx:** its own LXC (`<PAPERLESS_HOST>`). Put behind the internal Caddy as `paperless.example.org`; enable its OIDC login against Zitadel so each Claimant's phone uploads carry their owner. Its disk is small and local; storage moves per §6.
- **Tracker hosting:** own LXC on the Proxmox host (`<PVE_HOST>`) running Docker Compose (app + Postgres), served as `dues.example.org` by the internal Caddy (`<PROXY_HOST>`, whose wildcard cert already covers it). Off campus via NetBird. Not published on the public reverse proxy.
- **Tracker LXC:** a dedicated container (`<APP_HOST>`) on the Proxmox host, on the same internal network as the proxy and paperless, addressed by a DHCP reservation on the router (no in-container static IP, per network policy).
- **The app is the only gate** (the network does not isolate hosts, so the app enforces access itself): every API call checks the session and Claimant ownership. Inbound limits (app port only from the proxy + paperless) are enforced on the tracker host itself (Docker binds Postgres/Gotenberg to the internal network only; nftables in the CT or the Proxmox firewall on net0).
- **Data rules:** money stored as integer paise + currency code; append-only audit log written before every state change (who, what, when, from-state, to-state).
- **Time (infrastructure in UTC, people see local time):**
  - Hosts, containers, Postgres (`timezone`, `log_timezone`) and cron run in **UTC**; cron lines carry a comment with the IST equivalent.
  - Moments (created/updated, state changes, audit log, webhook receipt) are `timestamptz`, stored UTC, exchanged as ISO 8601 with offset (`2026-11-20T09:14:10Z`).
  - Business dates (paid_on, bill_date, refunded_on, submitted_on, reimbursed_on) are plain `date` values: the calendar day as the Claimant experienced it, never converted.
  - Each Claimant has a time-zone setting (IANA name, default `Asia/Kolkata`, suggested from the browser on first sign-in). It decides display, "today", reminder ageing ("Goods late > 7 days") and the submission month used to name Claims.
  - A Payment dated after today in the Claimant's zone is refused.
  - Dates extracted from screenshots and bills are read in the Claimant's zone; a payment at 00:30 IST is that day, not the previous UTC day.
  - paperless keeps `PAPERLESS_TIME_ZONE=Asia/Kolkata` (its display zone and document `created` date).
- **Uploads:** check type (PDF, JPEG, PNG, HEIC), cap size, never execute, downloads served as attachments.
- **Backups:** Postgres dump + document store backed up to a target other than the Proxmox host's local disk; restore tested before go-live.
- **Change control:** every write to Zitadel, TrueNAS, Caddy or pfSense is done one at a time with the maintainer's explicit approval and a backup of the config first.

## 11. Open questions

Remaining items are facts to check, not decisions (item 7 is an open design decision):
1. NAS readiness (snapshots, off-site backup, healthy disks): separate infrastructure task; launch does not wait for it.
2. ~~paperless OIDC~~ **Checked 2026-11-20** (installed source on the paperless host + [fact checks](../research/notes/Tracker%20fact%20checks/fact_checks.md)): allauth 65.16.1 `openid_connect` is installed; config via `PAPERLESS_APPS` + `PAPERLESS_SOCIALACCOUNT_PROVIDERS`, callback `https://<host>/accounts/oidc/<provider_id>/login/callback/`; `PAPERLESS_SOCIAL_AUTO_SIGNUP=true` and `PAPERLESS_SOCIAL_ACCOUNT_DEFAULT_GROUPS` = a group with *Add document* (else uploads get 403); OIDC-only users can generate a profile API token; uploads are owned by the token's user (`owner_id=request.user.id`, client can't override). Uploaders: Android = gmag11 "Paperless NGX Uploader" (share target, pasted API token, no OIDC); iOS = Swift Paperless (share extension, OIDC via a **public PKCE** client, likely a second Zitadel app). Still to test live: Zitadel roles claim (JSON object) → paperless group sync.
3. Server-side form rendering must match the current docx exactly — test LibreOffice conversion against a Word-exported PDF.
4. Which payment apps' success screens can share an image directly vs need a screenshot. Official pages confirm a Share button only for Google Pay and Paytm, and say nothing about image vs text for any app: **device test needed** (CRED, GPay, PhonePe, Paytm, BHIM, a bank app). W1 already falls back to screenshot → share.
5. Gmail compose scope: whether the university Workspace allows it (being checked). Without it, W7 falls back to the zip or `.eml`. Registering Dues with Google for Gmail drafts is parked (owner: later).
6. Attachment size: shrinking is decided (W7); no splitting (owner Q21, 14 Dec 2026): one mail per form, and a mail still over the limit after shrinking is refused (`too_big`) naming the largest file to remove or replace. The limit is to be confirmed with one real ~22 MB test draft.
7. Home screen and the filing flow (W7, W10) are for the designer to shape.
8. ~~Which Fund a new Purpose starts on~~ **Resolved (owner, 2026-11-27):** the Fund currently preselected on the prompt.
3a. Form PDF (item 3) will be tested with Gotenberg on the tracker's own LXC once it exists.

Decided 22 Nov 2026 (owner): payment first, matching by amount, Purposes and the Advance, home lists, mail by draft only. Round 2, same day: partial invoices and the Order page, one invoice reminder, Funds (mail and form templates, sharing, personal Advance), original attachments with sizing, file naming. Round 3, same day: entries without a bill, mail recipients per Fund (no Approvers field), closing what is left of an Order. See [`docs/research/notes/Core flow/decisions.md`](../research/notes/Core%20flow/decisions.md).

Resolved 2026-11-20, round 2: access by `claimant` role via Syndra only · form carries invoice data only (no payback/payee info) · Owed to university: repaid only, never on a form · launch on local disk until TrueNAS is connected.

Resolved 2026-11-20 (logic-prototype grilling, round 1): Check blocks claiming · one payment for several invoices = one Expense, one Claim line per invoice · "different" remembered per pair · Unaccounted replaced by Mismatch · Owed to university is a record · Payback link undoable until submitted · unlinked shared Bill blocks both · missing "what for" blocks, fill inline · corrections after document flagged · rounding stored on Claim only · Claim keeps name after recall · unreadable twins offered as same payment.
