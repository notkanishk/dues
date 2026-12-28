## ADDED Requirements

### Requirement: Ledger of submitted Claim lines
The system SHALL keep a Ledger of every Claim line ever submitted by any Claimant, SHALL append a Claim's lines when it is reimbursed (see claims), and the Ledger MUST be read-only history.

#### Scenario: Append on reimbursement
- **WHEN** a Claim is marked reimbursed
- **THEN** each of its Claim lines is added to the Ledger

#### Scenario: Read-only
- **WHEN** any user attempts to edit or delete a Ledger line
- **THEN** the system refuses

### Requirement: Ledger import
The system SHALL import the existing ledger rows (date, Bill number, description, amount, Claim) once as Ledger lines (no Expense or Bill behind them) so the duplicate check sees them, and a repeated import MUST NOT create duplicates.

#### Scenario: Imported rows
- **WHEN** the import runs on 199 rows
- **THEN** 199 Ledger lines exist, each owned by the Claimant whose history it is and visible to the duplicate check
- **AND** no Expense, Bill or Claim is created, and one audit entry records the batch

#### Scenario: Re-run
- **WHEN** the import runs a second time on the same rows
- **THEN** no further Ledger lines are created

#### Scenario: Dry run
- **WHEN** the import runs as a dry run
- **THEN** it reports the row count, each Claim's row count and total, the rows that share a Bill number and amount with each other (flagged, still imported), and the rows it cannot read, and writes nothing

#### Scenario: Unreadable row
- **WHEN** a row's date, Bill number, amount or Claim cannot be read
- **THEN** a dry run names its line and the column at fault, and a real run is refused until it is fixed

#### Scenario: Month-first dates
- **WHEN** a numeric date in the file, written with slashes, dashes or dots, reads only month first (04/13/2025, 04-13-2025)
- **THEN** every numeric date in that file is refused as of ambiguous locale, since 05/04/2025 could then be either day
- **AND** dates written YYYY-MM-DD or with a month name stay accepted

#### Scenario: Row with no date
- **WHEN** a row has no date
- **THEN** it is imported, and the dry run reports how many rows have no date

#### Scenario: Partial overlap
- **WHEN** the Claimant already has imported lines and the import would add any of its rows: some but not all (an edited, reordered or inserted row), or all of them (an edit may change every row's key)
- **THEN** a real run is refused unless the admin allows a partial import, and the dry run says which case it is (first import, re-run, partial, or none of these rows stored)
- **AND** a first import (no imported lines yet) and a full re-run (nothing new) need no such allowance

#### Scenario: Target named
- **WHEN** the import script runs
- **THEN** its report opens with the Claimant's name and email and the database host and name (never its user or password), and it refuses to run when no database is configured

### Requirement: When the check runs
The system SHALL run the duplicate check across all Claimants when an Expense is confirmed, when a Bill is attached, when an Amazon pick is made, when a Bill is added to a Claim, when the number or amount of a Bill on a Claim is corrected, when a Reading or an attach changes a Bill's number, amount, seller or file while it is on a Claim, and once more for every Bill on a Claim when it is submitted. Every run asks one rule, the number rules and the same file alike.

#### Scenario: Run on attach
- **WHEN** a Bill is attached
- **THEN** the check runs

#### Scenario: Run on Amazon pick
- **WHEN** an Amazon order is picked
- **THEN** the check runs

#### Scenario: Run on a Reading or an attach to a Claim line
- **WHEN** a Reading or an attached document gives a Bill on a draft Claim a new number, amount, seller or file
- **THEN** the check runs, and a block refuses the change

#### Scenario: Run on submit
- **WHEN** a Claim is submitted while one of its Bills is blocked (a pair formed after it went on)
- **THEN** the submit is refused, naming those Bills, and the Claim stays a draft

#### Scenario: Run on correction
- **WHEN** a Claimant corrects the number or amount of a Bill on a draft Claim
- **THEN** the check runs, and a block refuses the correction

### Requirement: Block rules
The system SHALL block, not merely warn, only when a match is near certain, because blocking wrongly is worse than warning. A Bill is blocked against a Ledger line or another Bill of any Claimant when all of these hold: the Bill numbers are the same once case, spaces and the separators `-` `/` `.` `_` `#` and the dashes U+2010 to U+2015 (hyphen to horizontal bar, as en and em dashes) are ignored; the amounts are the same; the seller is the same (by GSTIN or name), or unknown on either side (as on old Ledger lines); and the number has 4 or more characters. The system SHALL also block when the same Amazon order and shipment is already tracked, or when the same file checksum is already linked to another Bill of the same Claimant. The same file on another Claimant's Bill is never blocked at upload: it is taken in, and the two Bills are held by two Claimants, the shared block and the Payback prompt of paybacks "Unlinked shared Bill blocks both Claimants", whatever either reading says (owner Q10, 13 Dec 2026), until every holder says a share that fits the bill or an admin picks who claims it (paybacks "Several people paid one bill", "An admin picks who claims"). Another Bill here, and in the warn rules, is a live one: never a Bill of a deleted Expense (expense-tracking "Deleting an Expense"), which blocks, warns of and holds a file for nothing.

#### Scenario: Same number and amount
- **WHEN** a Bill with number SI-0042 and amount ₹1,180.00 matches a Ledger line with the same number and amount
- **THEN** it is blocked

#### Scenario: Separators and case ignored
- **WHEN** a Bill numbered INV/24-25/0173 from Duckburg Components meets one numbered inv 24-25-0173 from the same seller, both ₹1,180.00
- **THEN** it is blocked

#### Scenario: Same GSTIN, two names
- **WHEN** a Bill numbered SI-0042 of ₹1,180.00 with GSTIN 29AAACD1234F1Z5 as Duckburg Components meets one with the same number, amount and GSTIN as Duckburg Traders
- **THEN** it is blocked

#### Scenario: GSTIN on one, same name on both
- **WHEN** a Bill numbered SI-0042 of ₹1,180.00 with GSTIN 29AAACD1234F1Z5 as Duckburg Components meets one with the same number and amount as Duckburg Components, whose GSTIN was not read
- **THEN** it is blocked

#### Scenario: Same number, different amount
- **WHEN** the numbers and the seller are the same but the amounts differ
- **THEN** the block rule does not fire; the pair is warned about instead (see "Warn rules")

#### Scenario: Another Claimant's Bill
- **WHEN** the matching Bill belongs to a different Claimant
- **THEN** it is blocked

#### Scenario: Same Amazon shipment
- **WHEN** an order and shipment already tracked is picked again
- **THEN** it is blocked

#### Scenario: Same file
- **WHEN** a file whose checksum is already linked to another Bill of the same Claimant is attached
- **THEN** it is blocked

#### Scenario: Same file from another Claimant
- **WHEN** a file whose checksum is already linked to another Claimant's Bill is attached
- **THEN** it is attached, and both Bills are held by two Claimants: neither can be claimed and both are asked "Link as payback?" (owner Q10, 13 Dec 2026)

### Requirement: An admin's "It's a different bill"
The system SHALL let an admin, and only an admin, take in a document Intake refused because its number and amount match a bill its owner already claimed (a Ledger line), when it is really a different bill: the action "It's a different bill: add it" (owner P5a, 22 Dec 2026). It SHALL list what it does before it is confirmed, SHALL record the admin's say-so under their name, and SHALL tell the owner. Never for the same file, which stays absolute, never for any other refusal, and never by an admin on their own document. The say-so is a Books command and event (SayDifferentBill, DifferentBillSaid), audited in the owner's books under the admin's name.

#### Scenario: Different bill added
- **WHEN** an admin chooses "It's a different bill: add it" for a document refused as already claimed, and confirms
- **THEN** the document is sent to Intake again and taken despite that match, the Bill names that admin, and that Ledger match no longer blocks it from a Claim
- **AND** the admin reads what was done, in the past tense: "Dues started adding Paperless document #N to Dee Dee's bill, though its number and amount match a bill Dee Dee already claimed." and "Your name was kept with it, and Dee Dee is told once it is added."
- **AND** its owner reads a Notice: "Bill B-12 (₹770.00) was added. Its number and amount match a bill you already claimed, but Mandark said it's a different bill, so Dues added it. Nothing for you to do."

#### Scenario: Only for the match it was said for
- **WHEN** the Bill's number or amount later changes, so it matches another bill already claimed
- **THEN** the duplicate guard blocks it again: the say-so holds only for the number and amount it was given for
- **AND** it lifts only its owner's own Ledger lines the refusal matched, never another person's with the same number and amount, which still block; a match with no line of the owner's own is never said for
- **AND** it is for the document as refused: Intake notes the number, amount and lines it refused for, and a document read again that no longer matches exactly that (a newer version, say) is refused again, and the say-so goes
- **AND** the lines noted are every one of the owner's own lines the match meets, those already said for too, so a line of theirs added before the re-take is refused once and then said for with the first
- **AND** a wait before the re-take (the reader signed out or queued, Paperless unreachable, an error) never ends the say-so: only a refusal does
- **AND** it lifts that match only: any other block (another bill of theirs on a claim) still refuses the document
- **AND** a refusal with another block besides that match (a bill reimbursed in Dues is both a Ledger line and a bill on its claim) names that other block and never offers the action, so it is never offered where it could not finish (28 Dec 2026)

#### Scenario: Before confirm
- **WHEN** an admin chooses the action without confirming
- **THEN** Dues lists what it will do and changes nothing: "Dues adds Paperless document #N to Dee Dee's bill, though its number and amount match a bill Dee Dee already claimed." and "Dee Dee is told you said it's a different bill, and your name is kept with it."

#### Scenario: Never the same file
- **WHEN** the refusal was the same file twice, or anything but a match with a bill already claimed
- **THEN** the action is refused

### Requirement: Warn rules
The system SHALL warn, asking "same thing or different?" once, when two Bill numbers match only after dropping leading zeros or after reading OCR look-alikes as one (O and 0; I, l and 1; S and 5; B and 8; Z and 2), or after both in either order (O is read as 0 only where it touches a digit and no letter, so a real O beside a letter, as in PO-1, SO42 or INVO5, stays a letter); when the numbers and amounts are the same but the number has 3 characters or fewer; when the numbers and the seller are the same but the amounts differ (a revised invoice or credit note); or when the numbers and amounts are the same, the number has 4 or more characters, and the two sellers are both known and different. The system SHALL also warn when two Bills or Ledger lines have the same amount within ±7 days and a similar vendor and no Bill number to compare, checking open Bills and the Ledger so that Informal bills and Payment proofs are covered. The system SHALL also warn, whatever the amounts, when a Bill an auto-attach's Move took off an Expense, landing over its new Expense's Payment or as an extra Bill there, meets a leftover No bill later claimed on that Expense ("Claim without a bill"), the moved Bill's Ledger line included once it is reimbursed: the Move gave that Expense its expected amount back, so if the invoice was its purchase after all, one purchase would be claimed twice. A Move that fits its new Expense is not such a Bill. "Same thing" on that pair MUST be refused with a reason that names the way out: undo the Order's close-out. An empty Bill number, or one of separators only, counts as no number: the number rules do not apply to it, and this ±7-day rule does.

#### Scenario: Leading zeros
- **WHEN** a Bill numbered SI-0042 meets one numbered SI-42
- **THEN** "Possible duplicate" is raised, not a block

#### Scenario: OCR look-alikes
- **WHEN** a Bill numbered B0O8 meets one numbered B008
- **THEN** "Possible duplicate" is raised, not a block

#### Scenario: Look-alike before zeros
- **WHEN** a Bill numbered I0042 meets one numbered 10042
- **THEN** "Possible duplicate" is raised, not a block

#### Scenario: A real O stays a letter
- **WHEN** a Bill numbered PO-1 meets one numbered P-1, or SO42 meets S42, or INVO5 meets INV5
- **THEN** no warning is raised by the number rules

#### Scenario: Short number
- **WHEN** two shop bills numbered 12, both ₹100.00, come from two shops
- **THEN** "Possible duplicate" is raised, not a block

#### Scenario: Revised invoice
- **WHEN** two Bills from the same seller share a number and differ in amount
- **THEN** "Possible duplicate" is raised

#### Scenario: Same number and amount from two known sellers
- **WHEN** a Bill numbered SI-0042 of ₹1,180.00 from Duckburg Components meets one numbered SI-0042 of ₹1,180.00 from Gizmo Parts Bazaar
- **THEN** "Possible duplicate" is raised, not a block

#### Scenario: Inside the window
- **WHEN** an Informal bill of ₹450.00 and an open Bill of ₹450.00 from a similar vendor are 6 days apart
- **THEN** "Possible duplicate" is raised

#### Scenario: Separator-only number
- **WHEN** a Bill numbered "-" of ₹450.00 and an open Bill with no number of ₹450.00 from a similar vendor are 6 days apart
- **THEN** "Possible duplicate" is raised by the ±7-day rule

#### Scenario: Outside the window
- **WHEN** the two are 8 days apart
- **THEN** no warning is raised

#### Scenario: A Move's invoice and the leftover it left behind
- **WHEN** a ₹2,100.00 invoice auto-attached to an Order is moved to another Expense, and the Order's ₹4,870.00 left is later claimed without a bill
- **THEN** "Possible duplicate" is raised on the No bill, naming the moved invoice

#### Scenario: Ledger covered
- **WHEN** a Payment proof matches a Ledger line by amount, date and vendor
- **THEN** a warning is raised

### Requirement: No match
The system MUST NOT block or warn on Bill numbers when the two sellers are both known and different and the numbers differ in anything but separators, or when the financial year differs. The financial year is read from the number only (24-25 in 17/24-25), never from the bill date.

#### Scenario: Another financial year
- **WHEN** a Bill numbered 17/24-25 meets one numbered 17/25-26
- **THEN** neither a block nor a warning is raised

#### Scenario: Different known sellers
- **WHEN** a Bill numbered SI-0042 from Duckburg Components meets one numbered SI-42 from Gizmo Parts Bazaar
- **THEN** neither a block nor a warning is raised, though the same pair from one seller would be warned about

### Requirement: Resolving a warning
The system SHALL let the Claimant resolve a warning as "same thing" or "different", and "different" MUST be remembered permanently for that pair so it never warns again. "Same thing" on one Claimant's two Bills SHALL ask "Keep which?" and close the other Expense as a duplicate of the kept one: each of its Bills with a document moves to the kept Expense, except one whose document the kept Expense already has, which is merged into that Bill and stays so one invoice never appears twice; a Bill with no document stays, uncancelled. Its notes MUST NOT be copied: the kept Expense shows them, marked as the duplicate's. The preview and the result MUST list every change, and say when the kept Expense's Bills will show more than its Payment, replacing nothing. It answers only a warning open now: a pair answered "different", or two Bills that do not warn, is refused. It MUST be refused, with a plain reason that says whether keeping the other one would work, while the Expense to close has a Bill on a submitted or reimbursed Claim, a Refund or a write-off; is a Payback, or holds a Bill offered to link or that a colleague's copy is merged into; or was itself kept by an earlier "same thing" (an Expense closed as its duplicate, or a Bill moved to it), whose Undo needs it open. While the kept Expense's Bills show more than its Payment by at least one moved Bill's claimable amount (that Bill could be claimed twice), none of its Bills is filed, and a Draft Claim holding one is not sent: Ready to file shows each with that block and the amount over, until the amounts are corrected; a smaller excess, such as a Reading a little over, is a Mismatch only and files (owner Q6, Q9, 14 Dec 2026). Undo MUST restore both Expenses exactly, and MUST be refused once anything done since depends on the result: the kept Expense's Payment corrected; a moved Bill that another duplicate's copy is merged into; a moved Bill, or the Bill a copy was merged into, moved off the kept Expense, cancelled or returned, with money back on it, in a Payback link, or on a submitted or reimbursed Claim.

#### Scenario: Same thing
- **WHEN** the Claimant resolves a warning as the same thing and keeps E-12
- **THEN** the other Expense closes as a duplicate of E-12, its Bills with a document move to E-12 or merge into the Bill holding the same document, and its notes show on E-12

#### Scenario: Bills will exceed the Payment
- **WHEN** E-12's waiting Bill of ₹450.00 stays and the moved Invoice of ₹450.00 joins it on a ₹450.00 Payment
- **THEN** the preview and the result say E-12 will show ₹450.00 more than paid, and nothing is cancelled

#### Scenario: Over the Payment, not filed
- **WHEN** E-12 shows ₹450.00 more in Bills than its Payment after "same thing"
- **THEN** neither Bill is filed, each showing it is ₹450.00 over the Payment, until an amount is corrected

#### Scenario: Chain refused
- **WHEN** E-11 was closed as a duplicate of E-12 and the Claimant then answers "same thing" keeping E-13 over E-12
- **THEN** the command is refused, saying keeping E-12 would work, and undoing E-11 still restores it exactly

#### Scenario: Claimed Bill refuses
- **WHEN** the Expense to close has a Bill on a submitted Claim
- **THEN** the command is refused, saying keeping the other one would work if it would

#### Scenario: Undo
- **WHEN** the Claimant undoes it before anything depends on it
- **THEN** the closed Expense reopens and its Bills are back where they were, unmerged

#### Scenario: Different remembered
- **WHEN** the Claimant resolves a pair as different
- **THEN** that pair never warns again

#### Scenario: Different on a pair with another Claimant's Bill (owner, 28 Dec 2026)
- **WHEN** Mickey resolves as different his Bill and Minnie's Bill, which is on no submitted Claim
- **THEN** the preview and the result say Minnie's warning about the pair ends too and she is told, with no Undo
- **AND** Minnie gets a Notice naming Mickey and her own Bill only, saying that if they are the same she tells an admin, until she acknowledges it, also once her Bill is on a submitted Claim
- **AND** each pair said different gets its own Notice naming its own sayer, and acknowledging one leaves the others
- **AND** a retry of the same "different" (its answer lost) says what it did, that Minnie was told included
- **AND** a pair with a Bill already claimed (a Ledger line, or a Bill on a submitted Claim) offers no "different" to the Claimant and the system refuses one, also when it was claimed after the preview: they are asked to tell an admin
- **AND** a Bill that looks like both a claimed Bill and another Claimant's live Bill offers "different" for the live one
- **AND** a pair holding none of the Claimant's own Bills is refused

#### Scenario: Other pairs unaffected
- **WHEN** a third item matches one of the pair
- **THEN** a new warning is raised for the new pair

### Requirement: Cross-Claimant disclosure
The system SHALL show a Claimant who hits another Claimant's Bill only that the Bill is already claimed (in the Ledger or on a submitted Claim) or, when it is on no submitted Claim yet (a Draft Claim's too), held, and by whom, and MUST NOT show the other Claimant's details.

#### Scenario: Cross-Claimant hit
- **WHEN** a Claimant's Bill matches another Claimant's Ledger line
- **THEN** the message states that it is already claimed and by whom
- **AND** no amount, description or Expense of the other Claimant is shown beyond what is needed to identify the match

#### Scenario: Cross-Claimant Bill on no submitted Claim yet
- **WHEN** a Claimant's Bill matches another Claimant's Bill that is on no Claim, or only on a Draft Claim
- **THEN** the message states that it is held, not claimed, and by whom

#### Scenario: Cross-Claimant Bill on a submitted Claim
- **WHEN** a Claimant's Bill matches another Claimant's Bill on a submitted Claim
- **THEN** the message states that it is already claimed and by whom
