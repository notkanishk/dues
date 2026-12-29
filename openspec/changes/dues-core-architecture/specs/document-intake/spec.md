## ADDED Requirements

### Requirement: Intake from paperless-ngx
The system SHALL receive a webhook from paperless-ngx for every added or updated document (one workflow, both triggers, the same body, so Dues cannot tell the two apart and SHALL be right for either: owner P4, 22 Dec 2026), SHALL read the document and its OCR text through the paperless-ngx API with a service-account token, and SHALL treat the document's paperless-ngx owner as the Claimant it belongs to. Documents arrive stored under the uploader's own paperless-ngx user with the tag `inbox` and type Payment proof when shared from a phone.

#### Scenario: Owner decides the Claimant
- **WHEN** a webhook announces a document owned by Claimant A
- **THEN** any Expense or Bill created from it belongs to Claimant A

#### Scenario: Owner matched by email only
- **WHEN** the document's paperless-ngx owner has the email of exactly one Claimant, ignoring case
- **THEN** that Claimant is the owner
- **AND** an owner with no email, an email no Claimant has, or one several Claimants share is no match, each told apart for an admin (owner N1, 15 Dec 2026); the email's local part or a similar address never decides

#### Scenario: Unknown owner
- **WHEN** a webhook announces a document whose owner is not a Claimant
- **THEN** the system creates nothing from it
- **AND** an admin sees "Couldn't add Paperless document #N" for it, with one plain sentence saying why and what fixes it (never a code), until it is taken: no owner in Paperless, an owner with no email, an email no one in Dues has (the owner signs in to Dues once), or one several people in Dues share (each gets their own email) each have their own sentence

#### Scenario: Never dropped
- **WHEN** a document cannot be taken: Books refuses it, paperless-ngx stays unavailable past a bounded number of tries, or its job fails past its retries
- **THEN** an admin sees "Couldn't add Paperless document #N" for it, with one plain sentence saying why and what fixes it, or that nothing is needed; a reason with no words of its own gets a safe generic sentence, never its code (owner N1, 15 Dec 2026)
- **AND** a job that failed past its retries has its error logged by the worker on a line naming the document, and its sentence says so

#### Scenario: Webhook lost
- **WHEN** a document has been in paperless-ngx's Inbox for more than an hour and less than two days, Dues' own account does not own it, and Dues has neither taken it nor noted why it could not
- **THEN** the Inbox sweep, every 30 minutes, sends it to Intake as its webhook would have, below new bills (task 9.6, 28 Dec 2026)
- **AND** the webhook's job and the sweep's for one document make one Bill, and one read
- **AND** a document added within the hour waits for its webhook; one added more than two days ago is never sent (a lost webhook is always recent, so an old Inbox is no backlog); Dues' own uploads (Claim forms) are not sent; one Dues has taken (a bill stays in the Inbox until it is ready), noted (an admin's Send again), or has a job waiting or running for is not sent; paperless-ngx unavailable sends nothing until the next sweep

#### Scenario: Sent again
- **WHEN** the cause of a document Dues could not take is fixed, and whoever runs the Dues server runs `intake-resend <N>` in the worker (deploy/README.md), the backup once Paperless also calls on "Document Updated"
- **THEN** the document is sent to Intake again as a new one, and its sentence says to choose Send again (the command stays for whoever runs the server)
- **AND** a document Dues has no note on, or has taken since, is refused plainly and nothing is sent; a job already waiting for it is not doubled
- **AND** an admin can do the same from the item with a quiet "Send again" (28 Dec 2026), on every note whose sentence ends in sending it again (never a near-certain duplicate's): it says first what sending does, sends only after Go ahead, then says what happened and the next step ("Nothing for you to do." when it is already in Dues); it and the command are one path, refused alike; anyone not an admin by session is refused. The note names Send again, never the shell command (round 2, 28 Dec 2026); deploy/README.md keeps the command for operators, and a failed one's note still gives its `why` command, the only way to read the error

#### Scenario: Fixed in Paperless
- **WHEN** a document Dues could not take is changed in Paperless (its owner set, say), and Paperless calls again
- **THEN** Intake tries to take it again exactly as `intake-resend` would: never taken twice, the same-file rule holding
- **AND** the file it checks, reads and keeps is the document's newest (the one a download serves), by its Paperless version, so Dues' own write-back that follows raises no newer file

#### Scenario: Dues' own write-back
- **WHEN** Paperless calls again for a document Dues has taken and whose file is unchanged (Dues' own write-back of tags and fields is an update too)
- **THEN** nothing changes, nothing is read, nothing is queued and nothing is noted, so no call leads to another

#### Scenario: File too big
- **WHEN** a document's file is over 50 MB, the most Dues reads
- **THEN** nothing is read or created, it is not retried, and an admin reads why, naming the person: "Its file is over 50 MB, the most Dues reads, so Dues didn't read it. Dexter adds a smaller copy (a lighter scan or photo) to this same document in Paperless as a new version; if Dues hasn't taken it in within a few minutes, choose Send again. This note goes once Dues takes it in."
- **AND** once a smaller version is added, the next call takes the document in and the note goes

#### Scenario: Repeated webhook
- **WHEN** the same document ID is announced twice
- **THEN** it is processed once

### Requirement: Classification
The system SHALL classify each new document from its OCR text as a payment confirmation or a bill (Invoice or Informal bill) and SHALL route a payment confirmation to logging a Payment and a bill to matching.

#### Scenario: Payment confirmation
- **WHEN** the OCR text shows a payment success screen with an amount and a reference
- **THEN** the document is classified as a payment confirmation

#### Scenario: Bill
- **WHEN** the OCR text shows a bill number, vendor and total
- **THEN** the document is classified as a bill and passed to bill-matching

### Requirement: Payment confirmation extraction
The system SHALL extract from a payment confirmation, independent of the payment app, the amount in rupees, the payee, the date and time, the transaction reference (a 12-digit UPI reference, UTR or transaction ID) and the paying bank or card as shown, using the configured extractors (ADR 0006).

#### Scenario: Extraction from a UPI screenshot
- **WHEN** a confirmation reads "Paid ₹2,500 to Sample Electronics, UPI Ref 123456789012"
- **THEN** amount 250000 paise, payee Sample Electronics and reference 123456789012 are extracted


### Requirement: Zero-friction logging of a Payment
The system SHALL log an Expense immediately, open and not draft, for each payment confirmation, with whatever can be read, with kind guessed from the payee (remembered payee type, known vendor history, or online for marketplace vendors, otherwise shop), Payment method matched through the Claimant's hints, and "what for" left empty, so that sharing the confirmation is the only required action.

#### Scenario: Immediate Expense
- **WHEN** a payment confirmation of ₹2,500.00 to a known online vendor arrives
- **THEN** an open Expense of ₹2,500.00 of kind online exists with the confirmation as Payment proof
- **AND** "what for" is empty

#### Scenario: Method matched
- **WHEN** the confirmation shows a card ending 1234 that matches a Payment method hint
- **THEN** that Payment method is recorded on the Expense

#### Scenario: Order confirmation shared
- **WHEN** an order confirmation arrives and exactly one open payment of the Claimant's matches it, a payment logged from its invoice included: its order number first; else its Payment within ±₹1, paid within ±10 days, and the shop or a learned alias
- **THEN** it attaches to that payment as Payment proof and is not treated as a Bill
- **AND** it fills the order number only when none is set, and a kind Intake guessed becomes Online order

#### Scenario: Order confirmation with no payment
- **WHEN** an order confirmation matches no payment, or the payment that fits already has another order number
- **THEN** nothing is logged, the document stays in paperless's Inbox, and an admin is told no payment matches it
- **AND** (owner Q4, open: whether it should log a new online payment instead)

#### Scenario: Order confirmation after its invoice
- **WHEN** an invoice was logged as a payment, then its order confirmation arrives, then its payment screenshot
- **THEN** the confirmation is Payment proof of that payment, yet no proof that it was paid: the screenshot still finds the same payment
- **AND** there is ONE payment holding both proofs
- **AND** the confirmation says it is one itself (its proof is an order confirmation), never by how it was read

#### Scenario: Its bill moves to the real payment
- **WHEN** an invoice was logged as a payment and its order confirmation taken, then its bill moves to the payment the Claimant recorded (a Check's move, the payment page's Move, Close, or a merge)
- **THEN** the payment made from the invoice goes, as it would with no confirmation: its money is never counted twice

#### Scenario: The same order confirmation twice
- **WHEN** the same order confirmation file arrives again under another Paperless number
- **THEN** it is not added again, and the admin's note says "This order confirmation is already on E-12. Nothing for you to do."
- **AND** once E-12 is deleted or closed, the note names no payment and offers Send again, which adds it to the payment it fits

#### Scenario: Order confirmation two payments fit
- **WHEN** two payments fit an order confirmation equally
- **THEN** nothing is logged, and an admin is told two payments fit it, never which one Dues guessed

#### Scenario: Method unmatched
- **WHEN** no Payment method hint matches
- **THEN** the Payment method is left unset for the Claimant to choose

### Requirement: Same reference means same Payment
The system SHALL attach a second confirmation carrying the same transaction reference to the existing Expense as further Payment proof instead of creating a new Expense.

#### Scenario: Second screenshot of one Payment
- **WHEN** a confirmation arrives with the same UPI reference as an existing Expense of the same Claimant
- **THEN** it is attached to that Expense as Payment proof
- **AND** no new Expense is created

#### Scenario: The reference's Expense was closed as a duplicate
- **WHEN** the Expense holding that UPI reference was closed as a duplicate of another
- **THEN** the confirmation is attached to the Expense that was kept

### Requirement: "Same payment as E-x?" without a reference
The system SHALL, when neither of two confirmations from the same Claimant carries a readable reference and they arrive within 10 minutes of each other, offer "Same payment as E-x?" and merge only after the Claimant confirms with one tap, and MUST NOT merge automatically. "Same" SHALL close one of the two as a duplicate of the other, as "same thing" does (duplicate-guard "Resolving a warning", its refusals and its Undo included): the one whose amount couldn't be read when only one couldn't, else the one that asks "Same payment as E-x?"; its confirmations move with it as Payment proof. "Different" SHALL clear the offer.

#### Scenario: Offer within 10 minutes
- **WHEN** two unreadable-reference confirmations from one Claimant arrive 6 minutes apart
- **THEN** the second Expense is offered as "Same payment as" the first

#### Scenario: No offer after 10 minutes
- **WHEN** they arrive 11 minutes apart
- **THEN** no offer is made

#### Scenario: Never automatic
- **WHEN** the offer is not confirmed
- **THEN** both Expenses remain separate

#### Scenario: Same
- **WHEN** the Claimant answers "same" on E-41, offered as the same payment as E-40, whose amount couldn't be read
- **THEN** E-40 closes as a duplicate of E-41 by the "same thing" rules (duplicate-guard), its confirmation moving to E-41 as Payment proof, and the Undo of "same thing" restores both and asks again

#### Scenario: Different
- **WHEN** the Claimant answers "different"
- **THEN** the offer is cleared and not made again for that pair

### Requirement: Couldn't read this payment
The system SHALL, when no amount can be extracted from a payment confirmation, still create the Expense with the confirmation attached and the amount blank, flagged "Couldn't read this payment", MUST NOT drop the document, and SHALL let the Claimant enter the amount once.

#### Scenario: Unreadable amount
- **WHEN** a confirmation's amount cannot be extracted
- **THEN** an Expense exists with the document attached, a blank amount and the flag "Couldn't read this payment"

#### Scenario: Amount supplied
- **WHEN** the Claimant enters the amount
- **THEN** the flag is cleared

### Requirement: Bill intake
The system SHALL extract from a bill the vendor, Bill number, Bill date and total, and SHALL pass them to bill-matching; a bill with no matching Expense MUST create an Expense immediately, as described in expense-tracking.

#### Scenario: Extracted bill fields
- **WHEN** a bill reads "Sample Tools, Invoice SI-0042, 3 March 2026, ₹1,180.00"
- **THEN** vendor Sample Tools, Bill number SI-0042, date 3 March 2026 and total 118000 paise are extracted

#### Scenario: No match logs an Expense
- **WHEN** no Expense matches the bill
- **THEN** an open Expense is created with amount equal to the bill total, vendor from the bill, paid-on date equal to the Bill date and Payment method "not recorded"

#### Scenario: Vendor unreadable
- **WHEN** no Expense matches and the vendor cannot be read
- **THEN** the Expense's vendor shows "Unknown"
- **AND** review asks for the vendor once

#### Scenario: Total or date unreadable
- **WHEN** a bill's total or Bill date cannot be read, or its date is after today
- **THEN** it is still logged as a Bill of its kind, never as Payment proof, with the blank left for review ("Couldn't read") and no match tried

#### Scenario: Nothing readable on a typed document
- **WHEN** the reader reads nothing from a document paperless types as Invoice or Informal bill
- **THEN** it is logged as a Bill of that kind with its total left for review, never as Payment proof
- **AND** the Bill is not ready until the blank is entered

### Requirement: Duplicate files and bills at intake
The system SHALL consult duplicate-guard before attaching a Bill, and a file already linked to another Bill of the same Claimant MUST NOT be attached again. A file already linked to another Claimant's Bill SHALL be taken in, never refused: the two Bills are held by two Claimants (paybacks "Unlinked shared Bill blocks both Claimants"; owner Q10, 13 Dec 2026).

#### Scenario: Same file twice
- **WHEN** a document with the checksum of a file already linked to a Bill of the same Claimant arrives
- **THEN** it is not attached to a second Bill and the Claimant is told which Bill holds it
- **AND** an admin sees "Same file as bill R", saying nothing is needed
- **AND** once the Expense holding that Bill is deleted, the admin sees "Being added" until Dues takes the document in

#### Scenario: Same file from two people
- **WHEN** a document with the checksum of a file already linked to another Claimant's Bill arrives
- **THEN** it is taken in like any bill, and both Claimants see "Link as payback?" instead of a refusal (owner Q10, 13 Dec 2026)

### Requirement: Write-back to paperless-ngx
The system SHALL, after a document is linked, remove the `inbox` tag, set the document type, set the correspondent to the vendor, fill the custom fields (Expense ID, Bill ID, Amount, Bill number, Claim) and set the tag `reimb:ready`, a Payment proof not marked as the Bill SHALL lose `inbox` and get its type and Expense ID but no correspondent and no `reimb:*` tag, any document moved to another Expense SHALL get that Expense's ID, and the tracker MUST remain the record of truth if paperless-ngx metadata disagrees.

#### Scenario: Bill linked
- **WHEN** a Bill's document is attached
- **THEN** the document loses `inbox`, gets its type and correspondent, the fields Expense ID, Bill ID, Amount and Bill number, and the tag `reimb:ready`

#### Scenario: Payment proof follows its payment
- **WHEN** a Payment proof not marked as the Bill is attached, or moves to another Expense (Same payment and its Undo, a Payment part added or removed)
- **THEN** it loses `inbox`, gets the type Payment proof and the Expense ID of the Expense it is on now, and no correspondent (a hand edit in paperless-ngx stays) and no `reimb:*` tag; deleted with its Expense, it goes back to `inbox` with its Expense ID empty, and its Undo writes it again; a Claim's write-back leaves it alone

#### Scenario: A moved document names its new Expense
- **WHEN** a Bill's document moves to another Expense (Move, Detach, a close that moves it, Same payment, Keep which, or their Undo)
- **THEN** its Expense ID is written again as the Expense it is on now, its tags unchanged

#### Scenario: Disagreement
- **WHEN** a paperless-ngx field differs from the tracker's value
- **THEN** the tracker's value is used and the field is rewritten

### Requirement: Documents referenced, not copied
The system SHALL reference documents by paperless-ngx document ID and MUST NOT copy file contents into its own store.

#### Scenario: Reference only
- **WHEN** a Bill is attached to a document
- **THEN** the Bill stores the paperless-ngx document ID and no copy of the file

### Requirement: Uploads with a known Expense ID
The system SHALL attach a document carrying the Expense ID custom field directly to that Expense without suggesting candidates.

#### Scenario: Exact Expense ID
- **WHEN** an uploaded invoice carries Expense ID E-213
- **THEN** it is attached to E-213 as a Fulfilled Bill with no Check

#### Scenario: Expense ID of a settled or closed Expense
- **WHEN** a bill carries the Expense ID of the Claimant's settled or closed Expense, whether or not its total and date were read
- **THEN** that Expense is left as it is and the bill is matched or logged as if it named none

#### Scenario: Expense ID that is not the Claimant's
- **WHEN** a document carries an Expense ID that is another Claimant's or no Expense's
- **THEN** it is matched as if it named none
- **AND** an admin sees "Check Paperless document #N" for it, saying Dues ignored its Expense ID field and matched it as usual

### Requirement: Add the bill from a waiting payment
The system SHALL let a Claimant add a bill to their own payment that waits for one (Needs a bill, Not arrived yet): the file goes to paperless-ngx with that payment's Expense ID, is handed to the Claimant's paperless user (found by their email), and is queued for intake once. The Claimant still comes only from the document's owner (owner P2 = A, 28 Dec 2026).

#### Scenario: Sent
- **WHEN** a Claimant picks a PDF or a photo of at most 20 MB on their waiting payment
- **THEN** it reaches paperless-ngx with Expense ID set to that payment, its owner becomes the Claimant's paperless user, and one intake job is queued
- **AND** the Claimant reads "Dues sent your bill to Paperless. It shows here once Dues has read it. Nothing for you to do."

#### Scenario: No longer waiting
- **WHEN** the payment no longer waits for a bill (a stale page), by the same read that shows the button
- **THEN** nothing is sent and the Claimant reads "This payment already has its bill, or was closed. Nothing was sent. Reload the page to see it."

#### Scenario: Refused before sending
- **WHEN** the file is over 20 MB or is not a PDF, JPEG, PNG or WebP
- **THEN** nothing is sent and the limit is said in plain words

#### Scenario: Duplicate
- **WHEN** paperless-ngx already holds the file as document N (by its checksum), or refuses it as a duplicate of N
- **THEN** nothing is uploaded twice; when N is the Claimant's own (its paperless owner is theirs, or it is their Bill in Dues) they read that it is already document #N, naming that bill and its payment when Dues has it; otherwise "This file is already in Paperless under someone else. Nothing was sent. Ask an admin if it's yours."

#### Scenario: Their own earlier upload
- **WHEN** paperless-ngx already holds the file as document N carrying this payment's Expense ID (an upload that timed out, or was not handed over)
- **THEN** it is handed over and queued as if just sent

#### Scenario: Handover refused
- **WHEN** paperless-ngx refuses the change of owner, or no paperless user (or more than one) has the Claimant's email, compared in any case
- **THEN** the Claimant reads "Bill sent, not yet yours in Paperless" in the partial result's look, ending "An admin sorts this out. Nothing for you to do.", and an admin sees the document under "Belongs to nobody yet" with that reason and its fix: set its owner in paperless-ngx to the Claimant, then send it again
- **AND** a later intake note about its owner never replaces that note; once its owner is the Claimant, sending it again takes it in and the note goes

#### Scenario: Paperless calls while Dues still owns it
- **WHEN** paperless-ngx's Document Added call is taken before the handover lands
- **THEN** it is noted as not handed over yet, and that note is cleared when the queued intake takes the document

#### Scenario: Dues' own account is never a Claimant
- **WHEN** a document's owner is Dues' own paperless account, even one whose email a Claimant has
- **THEN** it is not handed over yet: no Expense is made for anyone

### Requirement: Intake channels
The system SHALL treat documents from the phone uploader share menu, web upload, a per-Claimant mail rule and the maintainer's folder drop identically once they reach paperless-ngx.

#### Scenario: Any channel
- **WHEN** a document reaches paperless-ngx by mail rule
- **THEN** it follows the same intake steps as a phone share

### Requirement: Needs-description nudge
The system SHALL send a Web Push notification to the Claimant after Intake logs a Payment from a payment confirmation without a "what for", reading for example "₹2,500 to Sample Electronics logged. What was it for?", with actions Add details (the "What for?" step) and Later, and ignoring it MUST NOT affect anything. See reminders for push delivery rules.

#### Scenario: Nudge after logging
- **WHEN** a Payment is logged and push is on
- **THEN** the Claimant receives the nudge with Add details and Later

#### Scenario: Ignored
- **WHEN** the Claimant ignores the nudge
- **THEN** the Expense stays open and nothing else changes

#### Scenario: Add details
- **WHEN** the Claimant taps Add details and enters "Robotics club"
- **THEN** the Expense's "what for" is "Robotics club"

### Requirement: "What for?" step
The system SHALL ask only "What for?" after a Payment is logged, and on the same step SHALL offer "Ordered by" (Me chosen, the three Persons this Claimant picked last, or "Someone else", which opens a Name field listing every Person A to Z; stored as the Orderer; hidden for a Payback, whose Orderer is its payee), "Claim from" (the Expense's Fund chosen) and "Trip or event" (only when that Fund has an active one; those plus None), and, only when asked, the Kind of payment (see "Payee type asked once"). Save needs What for; Later as before. The Edit sheet has Ordered by too, and the payment's Details show "Ordered by Daisy" only when it is not the Claimant.

#### Scenario: Default Orderer
- **WHEN** the Claimant answers "What for?" and leaves "Ordered by" alone
- **THEN** the Orderer is the Claimant

#### Scenario: Ordered by a colleague
- **WHEN** the Claimant picks Daisy under "Ordered by"
- **THEN** the Orderer is Daisy

### Requirement: Payee type asked once
The system SHALL, the first time a payee the reader calls a person (not a shop) appears, ask one question on the "What for?" step, "Kind of payment" with none chosen: "Shop", "Online order", "Service" or "Paying someone back"; SHALL remember the answer for that payee, per Claimant (each Claimant's answer is their own); SHALL give the same answer to that Claimant's other open payments to that payee not yet asked and not Paybacks (a Payback is never turned back); and MUST NOT ask again for that payee. A payee the reader could not call a person counts as a shop and is never asked. The remembered answer is Intake's kind for that payee's later payments. "Paying someone back" makes the Expense a Payback whose Orderer is the payee, who joins the People (see paybacks, identity-access). The same four chips are the Kind of payment on Add payment and on the Edit sheet, which corrects a wrong answer. "This also happens" lists, before and after: "From now on, Dues treats payments to Daisy as paying someone back.", each other payment that takes the same answer by its number with what changes ("E-214 to Daisy changes from Shop to Service.", "E-214 to Daisy becomes a payback, ordered by Daisy: …"), and "E-213 becomes a payback: Dues waits for a ₹900.00 bill from any shop.". Changing other payments has no Undo: the preview says "There's no Undo for this." and the result "To change one back, open it and use Edit." The What for? step reads each next payment fresh after an answer, so nothing is asked twice. Becoming a Payback, by "This was a Payback", the Kind chip or the What for? step, sets the Payback and its Orderer (the payee) together, and with no payee clears the Orderer; leaving it makes the Claimant the Orderer again, and the Edit sheet shows Ordered by Me as it does, unless Ordered by names someone in the same save, which is stored as picked. The Undo of "This was a Payback" gives back the Orderer the payment had before it.

#### Scenario: First time
- **WHEN** a payment to a person payee Daisy appears for the first time
- **THEN** the Claimant is asked Shop, Online order, Service or Paying someone back

#### Scenario: Remembered
- **WHEN** the Claimant answered Paying someone back and pays Daisy again
- **THEN** the Expense is a Payback and no question is asked

#### Scenario: Shop payee
- **WHEN** the payee is a shop
- **THEN** no question is asked
### Requirement: One bill reader, swappable
The system SHALL read every Claimant's documents with the Claude Code CLI on the server (the `claude-cli` Adapter, owner decision C1), with no opt-in, behind the Extractor port, so that another reader, such as a future internal one on the makerspace GPU, is added as another Adapter without changing its callers. The system SHALL stop sending documents to a reader that answers `refused` until someone signs it in again, and SHALL retry a reading that answered `unavailable` later, a bounded number of times. One reader reads each bill once, on the latest Claude Opus (owner Q15, Q18, 14 Dec 2026); no reader's name reaches a person (Q16). A Claimant's own Claude Code reading over MCP is dropped (owner Q15, 14 Dec 2026), with its connection, consent page, terminal report and connect line.

#### Scenario: Every bill
- **WHEN** any Claimant uploads a bill
- **THEN** the Claude Code reader reads it, whatever the Claimant's settings

#### Scenario: Signed-out reader
- **WHEN** the reader answers `refused`
- **THEN** it is sent no more documents until someone signs it in again
- **AND** nothing is logged from a document meanwhile: it waits, recorded for the sweep; the worker heartbeat says the reader is signed out
- **AND** an admin's Everyone view shows exactly one item, "The bill reader is signed out", whose sentence says whoever runs the Dues server runs `dues-claude-login` on it, from the refused read until the worker starts again or a read succeeds (owner H3), in place of an item for each waiting document
- **AND** only a document that would be read waits: a Claim form Dues uploaded, a document with no or an unknown owner, or a file already on a Bill is handled as when signed in; a skipped document no longer waits, and any other admin note on it stays
- **AND** Dues learns of a sign-out only when a read is refused: with no document to read, no item shows

#### Scenario: Signed in again
- **WHEN** whoever runs the Dues server runs `dues-claude-login` on it (a root command on the host), which recreates the worker
- **THEN** the admin's item clears, and every document that waited is queued once, as a sweep, to be read again (owner H4); a restart during the sweep queues them again, and a job already waiting for a document is not doubled
- **AND** until it is read, an admin's Everyone view shows each waiting document as "Waiting to be read", with nothing to do
- **AND** a new bill's job, and its retries, go before the sweep's, so a sweep backlog never delays it
- **AND** a swept document starts its read retries afresh: retry counts reset once per sign-in (accepted, owner 14 Dec 2026)
- **AND** a document whose Bill was taken meanwhile, a confirmed one included, is never read again

#### Scenario: Reader unavailable
- **WHEN** the reader answers `unavailable` for a document
- **THEN** that document is read again later, a bounded number of times

#### Scenario: Swap by Adapter
- **WHEN** the maintainer adds another reader as an Adapter behind the Extractor port
- **THEN** new documents can be read by it with no change to the code that asks for a reading

### Requirement: Readings and proposals
The system SHALL store each extractor's result for a document as an append-only Reading recording the extractor name, model and version, SHALL treat a repeated submission from the same extractor version as the same Reading, and SHALL build the proposal shown to the Claimant from all Readings of the document. Readings MUST only propose: a value the Claimant confirmed (in Bill review only, never by Intake), a Bill on a submitted Claim, or the amount of a Bill on a Draft Claim, MUST NOT change. A Reading is kept only for the document's own Claimant, and only the server's reader makes one (no Claimant's Reading is accepted, owner Q15); its printed values are kept clipped as Intake keeps them. The seller and GSTIN a document's Readings give land on its Bill in the same step that logs it. A second Reading (a document read before a reader change) only adds care: it MUST NOT remove a stop or confirm anything.

#### Scenario: Two readers agree
- **WHEN** two Readings of a document both read total 1180.25/- and Bill number SI-0042
- **THEN** both fields are proposed with the value both read, carry no mark of who read them, and still wait for the Claimant's confirmation

#### Scenario: Agreement removes no stop
- **WHEN** two Readings agree on a total that the validators already flag
- **THEN** the total still stops for the Claimant

#### Scenario: Two readers differ
- **WHEN** they read totals of ₹700.00 and ₹7,000.00
- **THEN** the total stops showing both values, naming no reader (one reader reads, owner 14 Dec 2026), and neither is accepted automatically

#### Scenario: Only four fields stop on a difference
- **WHEN** two Readings differ on total, date, bill number or GSTIN
- **THEN** that field stops
- **AND WHEN** they differ on vendor or description
- **THEN** nothing stops: the value found on the page is shown and the other is kept on record (Readings and audit log)

#### Scenario: Compared after conversion
- **WHEN** one Reading has total "2270-00" and the other ₹2,270.00, or bill numbers "SI 0042" and "si0042"
- **THEN** they are equal and nothing stops: bill numbers compare ignoring spaces and case only, so "INV/1/23" and "INV/12/3" differ

#### Scenario: Differing total with a default
- **WHEN** two totals differ and exactly one equals the Payment or is found exactly on the page under a total label
- **THEN** that value is choice 1 and Enter takes it

#### Scenario: Differing total with no default
- **WHEN** two totals differ and both or neither equal the Payment or are found exactly on the page under a total label (a line item's amount is not)
- **THEN** Enter chooses nothing, the line reads "Choose 1 or 2", and the Claimant presses 1 or 2 or types the value

#### Scenario: Date and bill number ordering
- **WHEN** two dates or two bill numbers differ
- **THEN** the candidates are ordered as in the approved review design (Bill review UX §2.6), with no new default rule: the date nearest the Payment's first, the bill number printed under an invoice label first

#### Scenario: No "Two readings agree"
- **WHEN** two Readings of a document agree on any field
- **THEN** no "Two readings agree" line shows: one reader reads, so there is no second model family to agree (owner, 14 Dec 2026)

#### Scenario: Late Reading never overwrites
- **WHEN** a Reading arrives after the Claimant confirmed the total
- **THEN** the confirmed total stays and the Reading is kept only as history

#### Scenario: Reading on a Draft Claim's Bill
- **WHEN** a Reading of a different total arrives for a Bill on the Claimant's Draft Claim
- **THEN** it is refused and the Claim's money stays as the Claimant put it; a Reading that leaves the total alone still fills the other unconfirmed fields

#### Scenario: Reading moves an Order's expected remainder
- **WHEN** a Reading changes the total of an Order's delivered Bill, nothing confirmed
- **THEN** the expected remainder moves by the difference, recorded as its own change in the audit log

#### Scenario: Payback keeps the payer's own values
- **WHEN** a Payback's Bill without a document takes the colleague's document on linking (document kept)
- **THEN** every value the payer entered on it counts as confirmed, so no later Reading of that document changes it

#### Scenario: Reading arrives while the Bill is open
- **WHEN** a Reading arrives for a Bill the Claimant has open
- **THEN** the values on screen stay as they are and nothing changes under their hand
- **AND** if the Reading differs on a field that stops, one line says so and that field becomes a stop before the Bill can be confirmed

#### Scenario: Handwritten bills
- **WHEN** a document is classified as a handwritten bill
- **THEN** its fields always need the Claimant's confirmation, whatever the agreement

#### Scenario: Printed values converted by Dues
- **WHEN** a Reading has grand total "2270-00"
- **THEN** the proposed total is ₹2,270.00

#### Scenario: Same file already read
- **WHEN** a document arrives whose file this reader (same name, model and version) already read for another document
- **THEN** the file is not read again: that Reading is kept as this document's Reading, for this document's own Claimant, and the same fold runs on it

### Requirement: A newer file
When Paperless calls again for a document Dues took as a Bill and the document's newest file (a Paperless version) is not the one Dues holds, the system SHALL keep the first file's values, SHALL mark the Bill "newer file waiting" and tell the Claimant, and SHALL keep the Bill off every Claim until the Claimant chooses "Use the newer file" or "Keep the first file" (owner P13, N11; 22 Dec 2026). The package mails the file Dues holds, by its Paperless version, and refuses before any download while a newer file is waiting. No screen yet: commands, events, the read model and the attention item only.

#### Scenario: Found
- **WHEN** Paperless calls again and the newest file of a Bill's document differs from the file Dues holds, from a newer file already waiting, and from one the Claimant chose not to use
- **THEN** nothing is read, the Bill keeps its values, and the Claimant's item reads "Bill B-12 (₹640.00) has a newer file in Paperless" with "Use the newer file" and "Keep the first file"
- **AND** the Bill cannot go on a Claim, and a Claim holding it cannot be submitted, until they choose
- **AND** a Bill on a Draft Claim comes off it, and the item says "It came off your next claim."
- **AND** a Bill of an Expense not finished yet (a draft) is raised and chosen on like any other

#### Scenario: Use the newer file
- **WHEN** the Claimant chooses "Use the newer file"
- **THEN** Intake reads the newer file and its values are proposed for review as for a new Bill (nothing confirmed), and the item ends
- **AND** the Bill holds its first file until that read is taken; only then does it hold the newer file
- **AND** the same-file rule applies when they choose and again when it is read: a newer file another live Bill of theirs holds is refused, naming that Bill
- **AND** the Bill stays off Claims until the newer file is read
- **AND** a newer file whose number and amount match a bill already claimed (a Ledger line) is refused when it is read (Newer file not used), so it is never claimed twice

#### Scenario: Newer file not used
- **WHEN** the newer file is refused when it is read (the same file as another of their bills, a bill already claimed, or over 50 MB, the most Dues reads)
- **THEN** the first file stays in force with its values, the newer file is never raised again, and the Claimant reads "Bill B-12 (₹640.00) keeps its first file" with why and "Choose "Keep the first file" to clear this."
- **AND** an admin reads "Newer file not used for Dexter's bill B-12 (₹640.00)", ending "Nothing for you to do", until Dexter clears it; for a bill already claimed it says only that ("a bill already claimed"), never whose, since it may be a colleague's

#### Scenario: Closed or deleted while it is read
- **WHEN** the Expense is closed or deleted after "Use the newer file" and before the read
- **THEN** the read ends with the first file kept, and nothing is queued for it again

#### Scenario: Keep the first file
- **WHEN** the Claimant chooses "Keep the first file"
- **THEN** the item ends and that newer file is never raised again; the first file is the one mailed

#### Scenario: On a sent Claim
- **WHEN** a newer file is found for a Bill on a submitted or reimbursed Claim
- **THEN** the first file stays on it and is never swapped; the Claimant is told so in plain words, and an admin is told by name, ending "Nothing for you to do"
- **AND** "Use the newer file" is refused until the Claim is recalled; "Keep the first file" clears both items
- **AND** the admin's line names the person and the bill with its amount: "Newer file for Courage's bill B-12 (₹640.00)"
