## ADDED Requirements

### Requirement: Expense ownership and fields
The system SHALL record each Expense with an id, paid-on date, Payment amount, owning Claimant, Payment method, payee, vendor, kind (online, shop or service), Orderer (default the Claimant), Payback flag, optional order reference, a free-text "what for", the Fund it is claimed from, an optional link to a Purpose inside that Fund, optional UPI reference, source (manual, document, amazon or back-fill), Payment proof documents and notes, and every Expense, Bill and Refund MUST belong to exactly one Claimant. A Payment dated after today in the Claimant's time zone MUST be refused.

#### Scenario: Payment dated in the future
- **WHEN** a Claimant in Asia/Kolkata records a Payment dated tomorrow in Asia/Kolkata
- **THEN** the system refuses

#### Scenario: Today in the Claimant's zone
- **WHEN** a Claimant in Asia/Kolkata records at 01:00 IST on 1 December a Payment dated 1 December, which is still 30 November in UTC
- **THEN** the Payment is accepted

#### Scenario: Default Orderer
- **WHEN** a Claimant adds an Expense without naming an Orderer
- **THEN** the Orderer is the Claimant

#### Scenario: Owner-only access
- **WHEN** a Claimant lists Expenses
- **THEN** only Expenses owned by that Claimant are returned

### Requirement: Expense lifecycle
The system SHALL give each Expense one status of draft, open, settled or closed, SHALL derive the status from its Bills, Refunds and Open amount, and MUST NOT let a Claimant set it by hand except by closing.

#### Scenario: Confirming a draft
- **WHEN** a Claimant confirms a draft Expense
- **THEN** its status becomes open

#### Scenario: Discarding a draft
- **WHEN** a Claimant discards a draft Expense
- **THEN** its status becomes closed

#### Scenario: Shared documents skip draft
- **WHEN** an Expense is created from a shared payment confirmation or a shared Bill
- **THEN** it is created open and never draft (see document-intake)

#### Scenario: Settling
- **WHEN** an open Expense has an Open amount of zero and every Bill is reimbursed or cancelled
- **THEN** its status becomes settled

#### Scenario: Not settled while a Bill is unreimbursed
- **WHEN** the Open amount is zero but one Bill is claimed and not yet reimbursed
- **THEN** the Expense stays open

#### Scenario: Status cannot be set directly
- **WHEN** a Claimant tries to set an Expense to settled by hand
- **THEN** the system refuses

### Requirement: Open amount invariant
The system SHALL compute every Expense's Open amount as the Payment minus the sum of its Bills' claimable amounts minus the sum of its Refunds (a received Refund at the amount actually received; a partial Refund on a Bill claimed in full not at all, as it is handled outside Dues) minus the amount written off, in integer paise, and SHALL treat an Expense as settled in amount only when the Open amount is zero. A Bill's claimable amount is its amount less the partial Refunds on it claimed net (see "Partial Refund on a delivered Bill"), so a partial Refund leaves the Open amount where it was either way; a Bill paid more is claimed higher (see "Paid more than the bill").

#### Scenario: Partly covered
- **WHEN** an Expense has a Payment of ₹1,000.00, one Bill of ₹400.00 and no Refunds
- **THEN** the Open amount is ₹600.00

#### Scenario: Bills and Refunds together
- **WHEN** an Expense has a Payment of ₹1,000.00, Bills of ₹700.00 and a Refund of ₹300.00
- **THEN** the Open amount is ₹0.00

#### Scenario: Refund received for less than expected
- **WHEN** an Expense has a Payment of ₹1,000.00, a Bill of ₹700.00 and an expected Refund of ₹300.00 that is marked received for ₹295.00
- **THEN** the Open amount is ₹5.00

#### Scenario: Partial Refund claimed net
- **WHEN** an Expense has a Payment of ₹1,000.00, a Bill of ₹1,000.00 and a partial Refund of ₹200.00 on it claimed net
- **THEN** the Bill's claimable amount is ₹800.00 and the Open amount is ₹0.00

#### Scenario: Partial Refund claimed in full
- **WHEN** the same partial Refund is claimed in full
- **THEN** the Bill's claimable amount is ₹1,000.00 and the Open amount is ₹0.00

#### Scenario: Written off
- **WHEN** an Expense has a Payment of ₹1,000.00, a Bill of ₹730.00 and ₹270.00 written off
- **THEN** the Open amount is ₹0.00

#### Scenario: Exact in paise
- **WHEN** a Payment of ₹100.05 has a Bill of ₹100.04
- **THEN** the Open amount is exactly 1 paise

### Requirement: Why an Expense is open
The system SHALL show, wherever an open Expense appears, exactly one reason it is open, chosen in this order: awaiting goods (a Bill is expected and not Fulfilled), refund owed (a Refund is expected, other than a partial Refund claimed in full, which Dues never waits for), bill missing (a Bill is Fulfilled but has no document, except a no-bill Bill), mismatch (nothing is expected but Bills plus Refunds plus the amount written off differ from the Payment, with the amount), in claim (everything is covered and at least one Bill is claimed and not yet reimbursed, waiting for Reimbursement), ready to file (the Expense is open; nothing is expected or missing its document; no Refund is expected, other than a partial Refund claimed in full; the Open amount is ₹0.00; nothing is claimed and not yet reimbursed; and at least one Bill is ready). Reimbursed and cancelled Bills never block ready to file. Ready to file and in claim never both apply: ready to file needs nothing claimed and unreimbursed, and in claim needs at least one Bill so.

#### Scenario: Awaiting goods
- **WHEN** an online Expense has an expected Bill
- **THEN** its reason is awaiting goods

#### Scenario: Refund owed
- **WHEN** no Bill is expected and a Refund is expected
- **THEN** its reason is refund owed

#### Scenario: Bill missing
- **WHEN** a Bill is Fulfilled and has no document
- **THEN** its reason is bill missing

#### Scenario: No bill is never bill missing
- **WHEN** a no-bill Bill is Fulfilled and has no document
- **THEN** its reason is not bill missing

#### Scenario: Mismatch
- **WHEN** no Bill or Refund is expected and Bills plus Refunds are ₹50.00 less than the Payment
- **THEN** its reason is "mismatch ₹50.00"
- **AND** it appears at once with no waiting period

#### Scenario: Ready to file
- **WHEN** an open Expense of ₹1,180.00 has one ready Bill of ₹1,180.00, an Open amount of ₹0.00 and nothing on a Claim
- **THEN** its reason is ready to file

#### Scenario: One reimbursed and one ready
- **WHEN** an open Expense of ₹2,000.00 has a reimbursed Bill of ₹1,200.00 and a ready Bill of ₹800.00 on no Claim, with an Open amount of ₹0.00
- **THEN** its reason is ready to file

#### Scenario: Ready to file gives way to in claim
- **WHEN** that Bill is added to a Claim
- **THEN** its reason is in claim, not ready to file

#### Scenario: Refund received for less shows a mismatch
- **WHEN** an Expense of ₹1,000.00 has a Bill of ₹700.00 and an expected Refund of ₹300.00 that is marked received for ₹295.00
- **THEN** its reason is "mismatch ₹5.00"
- **AND** it is settled like any mismatch, by correcting an amount or writing the ₹5.00 off, or by claiming the difference (see "Claim the difference")

#### Scenario: Reason order
- **WHEN** a reason from earlier in the order also applies
- **THEN** the earlier one is shown, in the order awaiting goods, refund owed, bill missing, mismatch, in claim, ready to file

#### Scenario: In claim
- **WHEN** all Bills are covered and at least one is claimed and not reimbursed
- **THEN** its reason is in claim

### Requirement: Expense corrections and their lock
The system SHALL keep an Expense's amount, payee, date and Payment method editable until one of its Bills is on a submitted Claim, SHALL write each edit to the audit log, and MUST refuse these edits once any of its Bills is on a submitted Claim, except the Payment's amount (owner N10, 15 Dec 2026): corrected while a line is sent, every line on a submitted Claim SHALL stay exactly as sent (an entry's own No bill included, which no longer follows its Payment), lines on a Draft Claim SHALL follow, each change listed in the result, and the Expense SHALL show any difference as a Mismatch; filing MUST still never claim more than the higher of the Payment and the Bills.

#### Scenario: Edit before submission
- **WHEN** a Claimant corrects a Payment amount while no Bill is on a submitted Claim
- **THEN** the amount changes and an audit entry is written

#### Scenario: A bill to come follows the corrected Payment
- **WHEN** a ₹2,770.00 payment, a shop's or an order's, whose only bill is a bill to come with no document waiting for ₹2,770.00, and with no used-up bill to bring back, is corrected to ₹2,000.00 (or raised)
- **THEN** its only bill changes to the new amount, listed before confirming and in the result (owner, 23 Dec 2026); a Bill with its document, one waiting for another amount, or one beside other bills is left as it is: a used-up bill comes back, and any other difference shows as a Mismatch

#### Scenario: Edit blocked after submission
- **WHEN** a Claimant edits the payee or date of an Expense with a Bill on a submitted Claim
- **THEN** the system refuses

#### Scenario: Payment corrected while a line is sent
- **WHEN** a ₹5,000.00 Order's ₹2,000.00 Claimed without a bill is on a submitted Claim, its ₹3,000.00 invoice on a Draft Claim, and the Payment is corrected to ₹4,000.00
- **THEN** the correction is made, the ₹2,000.00 stays as sent, ₹1,000.00 shows as a Mismatch, and the Draft Claim is not filed while it would claim ₹5,000.00 of a ₹4,000.00 Payment with ₹3,000.00 in Bills

#### Scenario: Unlocked by recall
- **WHEN** the only Claim holding its Bills is recalled to draft
- **THEN** the Expense's fields are editable again

### Requirement: Closing an Expense
The system SHALL let a Claimant close an Expense as duplicate or written off (a personal purchase is never logged, so there is no personal close: owner S5, 12 Dec 2026), MUST ask for each expected Refund whether it stays expected or is written off (never for a partial Refund claimed in full, which is not asked about and never written off), and SHALL cancel the Expense's Bills that have no document and are on no submitted or reimbursed Claim (expected, ready or on a draft), and every Bill still expected (not yet Fulfilled) with or without a document, taking any of them off a draft Claim first.

For each Fulfilled Bill with a document, and each Bill without one (a No bill) on a submitted or reimbursed Claim, except a Bill an earlier close left on its Claim (Leave on Claim), which stays left on its Claim and is never asked about again (undoing it is a recall of that Claim), the system SHALL ask what to do with it, with nothing preselected, and MUST keep "Close" off until each such Bill has a choice:
- **Keep it**: the Bill stays exactly where it is (ready, on a draft, on a submitted Claim or reimbursed); only the part of the Payment no kept Bill or counted Refund covers closes, written off with the close reason, and the Expense stays open with the Bill in it. Keep it is not offered, and is refused, when closing as duplicate: a duplicate's invoice belongs to another payment, so it is moved or not claimed. It is not offered, and is refused, while the Payment or the Bill's amount is blank, as what is left is unknown. A close whose kept Bills' claimable amounts total more than the Payment less its Refunds, what is already written off and Bills left on their Claim (as the Open amount counts them, "Open amount invariant"; a Refund this close writes off still counts) is refused on its Bills, to correct the amounts first, so the Open amount never ends below ₹0.00; the close sheet names that limit. When the Refunds and what is written off already reach the Payment, nothing is left to keep: Keep it is not offered, and is refused, the close sheet says to correct the amounts first, and the limit reads ₹0.00, never below.
- **Move it to another payment**: the Bill moves to another of the Claimant's Expenses with its Claim state, then the Expense closes. Not offered for a Bill on a submitted or reimbursed Claim, which never moves (bill-matching).
- **Don't claim it**: for a ready Bill or one on a draft Claim, the Bill comes off the draft and is cancelled; for a Bill on a submitted Claim not yet reimbursed, the system offers to recall that Claim first, after which the Bill is handled as on a draft, or the Claimant leaves it on the Claim as sent; for a Bill on a reimbursed Claim, the Bill stays reimbursed and only that decision is recorded, so no later close asks about it again. Any money owed back to the university is sorted outside Dues (owner S1, 12 Dec 2026).

The Expense closes when no Bill is kept. A close that keeps a Bill leaves the Expense open: with the rest written off its Open amount is ₹0.00, so its reason follows "Why an Expense is open" (ready to file while a kept Bill is ready, in claim while one is claimed), and it settles once every kept Bill is reimbursed or cancelled. It is never closed on its own: a later change that reopens a gap (a corrected Payment or Bill) shows as a mismatch, as for any Expense. As it is not closed, kept and moved Bills keep their tags, and the document of each Bill the close cancels is retagged on its own, as on a close. A close that does not name a choice for each such Bill is refused as `needs_choice`, naming those Bills, and changes nothing.

#### Scenario: Nothing preselected
- **WHEN** a Claimant starts closing E-213, whose B-431 of ₹730.00 has a document
- **THEN** Keep it, Move it and Don't claim it are offered for B-431 with none chosen, and "Close" stays off until one is

#### Scenario: Refused until each Bill has a choice
- **WHEN** a close of E-213 names no choice for B-431
- **THEN** it is refused as `needs_choice` naming B-431, and nothing changes

#### Scenario: Keep it, ready
- **WHEN** a Claimant closes E-213 (paid ₹2,770.00) as written off and keeps B-431 of ₹730.00, which is ready
- **THEN** B-431 stays ready, the ₹2,040.00 without a document is written off, and E-213 stays open with an Open amount of ₹0.00 and the reason ready to file
- **AND** were B-431 on a draft Claim, it stays there and the reason is in claim

#### Scenario: Keep it, then a gap reopens
- **WHEN** a Claimant has kept B-431 in closing E-213 and then corrects E-213's Payment from ₹2,770.00 to ₹2,800.00
- **THEN** E-213 stays open with the reason mismatch of ₹30.00, and nothing more is written off
- **AND** had that close also left B-432 of ₹500.00 on 2026/December1, and B-431 been corrected ₹30.00 lower, recalling 2026/December1 writes off only B-432's ₹500.00, and the mismatch of ₹30.00 stays

#### Scenario: No Keep it for a duplicate
- **WHEN** a Claimant closes E-213 as duplicate
- **THEN** only Move it and Don't claim it are offered for B-431, and a close that keeps it is refused

#### Scenario: Kept Bills over the Payment
- **WHEN** a Claimant closes E-213 (paid ₹2,770.00) as written off and keeps B-431 whose amount reads ₹2,770.01
- **THEN** the close is refused on its Bills, to correct the amounts first, and nothing changes

#### Scenario: Kept Bills over what the Refunds leave
- **WHEN** B-430's ₹2,040.00 of E-213 (paid ₹2,770.00) was cancelled, an expected Refund, and a Claimant closes E-213 as written off keeping B-431 whose amount reads ₹1,000.00
- **THEN** the close is refused on its Bills, as at most ₹730.00 may be kept, and nothing changes

#### Scenario: Nothing left to keep
- **WHEN** B-430's ₹2,040.00 of E-213 was cancelled, an expected Refund, and E-213's Payment reads ₹2,000.00
- **THEN** Keep it is not offered for B-431, the close sheet says to correct the amounts first and names ₹0.00 as the limit, and a close that keeps it is refused

#### Scenario: A Bill still expected is not asked about
- **WHEN** a Claimant closes an Order whose expected Bill has a document and whose Fulfilled B-431 is moved to E-209
- **THEN** the expected Bill is cancelled without a choice, and no kept Bill changes

#### Scenario: Keep it
- **WHEN** a Claimant closes E-213 (paid ₹2,770.00) as written off and keeps B-431 of ₹730.00, which is on a submitted Claim
- **THEN** B-431 stays on that Claim untouched, the ₹2,040.00 without a document is written off, and E-213 stays open until B-431 is reimbursed

#### Scenario: Move it to another payment
- **WHEN** a Claimant closes E-213 as duplicate and moves B-431 to E-209
- **THEN** B-431 belongs to E-209 with its Claim state, and E-213 is closed

#### Scenario: Don't claim it, on a draft Claim
- **WHEN** a Claimant closes an Expense and chooses Don't claim it for its Bill of ₹250.00 on a draft Claim
- **THEN** the Bill leaves that draft Claim and is cancelled

#### Scenario: Don't claim it, on a submitted Claim
- **WHEN** a Claimant chooses Don't claim it for B-431 on submitted Claim 2026/December1, not yet reimbursed
- **THEN** the system offers to recall 2026/December1 first, after which B-431 comes off it and is cancelled
- **AND** if the Claimant leaves it on the Claim instead, B-431 stays on it as sent, and its reimbursement records nothing more

#### Scenario: A Bill left on its Claim is not asked again
- **WHEN** a Claimant who kept B-431 and left B-432 on 2026/December1 in closing E-213 closes E-213 again
- **THEN** only B-431 is asked about; B-432 stays on 2026/December1 as left
- **AND** a close naming a choice for B-432 is refused on its Bills, and nothing changes

#### Scenario: Don't claim it, reimbursed
- **WHEN** a Claimant chooses Don't claim it for B-431 on a reimbursed Claim
- **THEN** B-431 stays reimbursed, only that decision is recorded for it (no later close asks again), and the Expense closes

#### Scenario: Close as written off
- **WHEN** a Claimant closes an open Expense as written off whose Bills have no document and are on no submitted Claim
- **THEN** those Bills become cancelled, any on a draft Claim taken off it first, with no choice asked
- **AND** each expected Refund is kept expected or written off as the Claimant chooses

#### Scenario: No bill on a submitted Claim
- **WHEN** a Claimant closes an Expense whose No bill of ₹60.00 is on a submitted Claim
- **THEN** Keep it and Don't claim it are offered for it with none chosen, as for a Bill with a document on a submitted Claim
- **AND** Move it is not offered, as a Bill on a submitted Claim never moves (bill-matching)

#### Scenario: A partial Refund claimed in full is not written off
- **WHEN** a Claimant closes an Expense whose Bill of ₹1,000.00 has a partial Refund of ₹200.00 claimed in full, and chooses Don't claim it for the Bill
- **THEN** closing cancels the Bill, that Refund is not asked about and is not written off, and the Open amount is the cancelled Bill's ₹1,000.00: the Refund moves none of it
- **AND** with Keep it instead, the Bill and its Refund stay untouched

#### Scenario: Paperless tags on close
- **WHEN** an Expense is closed
- **THEN** its documents lose their `reimb:*` tag
- **AND** no close adds a tag (there is no `personal` tag)
- **AND** a close that keeps a Bill retags only the documents of the Bills it cancels, one by one: each loses its `reimb:*` tag; kept and moved Bills keep theirs
- **AND** a Bill an earlier close left on its Claim keeps the tags that close gave it

#### Scenario: Closed from open or draft
- **WHEN** an Expense is closed from either draft or open
- **THEN** its status becomes closed

### Requirement: Deleting an Expense
The system SHALL let a Claimant, or an admin by session for them, delete an Expense logged by mistake (owner H6, 14 Dec 2026), whatever its status, so that it is gone from every list, read and check: the Expense page, Home and Ready to file, attention items, Possible duplicates and the Claim guard's duplicate checks, Matching, and the Advance. A delete is soft: the Expense and its Bills keep their rows, the audit log records it (from its state to `deleted`), and "Undo" brings it back exactly as it was, but off any Claim. Each of its Bills on a Draft Claim comes off it first, and the draft goes if it empties. In paperless its documents go back to the `inbox` tag, lose their `reimb:*` tag, and have Dues' fields written empty; Dues keeps each document taken, so Intake does not log it again while the delete can still be undone; so the preview names each document the Expense holds, whoever logged it, with only what puts it elsewhere first and works now: "Move to another payment" for a Bill's document, "Undo attach" for a Bill Intake auto-attached, and otherwise that the document stays with Dues until the delete is undone (a Payment proof). A document Intake refused as the same file as one of its Bills is held by it no longer: the delete sends it to Intake again, which takes it, and an admin sees it named so until then. Undo refuses, naming the Bill, while a live Bill of the Claimant holds the same file as one of the deleted Expense's Bills, so one file never sits on two live Bills. A document whose Expense ID names the deleted Expense is matched as if that Expense did not exist. The preview and the result list every change, those in paperless included.

The system MUST refuse a delete, and change nothing, while any of its Bills is on a submitted or reimbursed Claim (`locked`, naming those Bills; recall the Claim first, and the Ledger is never touched); while it is in a Payback link, offered by either Claimant or confirmed (undo, withdraw or answer that first); or while it is either side of a Same thing (undo that first).

#### Scenario: Deleted from a Draft Claim
- **WHEN** a Claimant deletes E-213, whose B-431 is the only Bill on their Draft Claim
- **THEN** B-431 comes off the draft, the draft goes, E-213 is gone from every list, and its document is tagged `inbox` without Dues' fields

#### Scenario: Refused while a colleague offers a Payback link
- **WHEN** a Claimant deletes E-213 while a colleague has offered to link their Payback to B-431
- **THEN** it is refused, and nothing changes

#### Scenario: Refused on a sent Claim
- **WHEN** a Claimant deletes E-213 while B-431 is on the submitted Claim 2026/December1
- **THEN** it is refused as `locked` naming B-431, and nothing changes

#### Scenario: Undo
- **WHEN** the Claimant undoes the delete of E-213
- **THEN** E-213 is back with its Bills, none of them on a Claim, and its documents leave the `inbox`

#### Scenario: Preview names each document
- **WHEN** a Claimant previews deleting E-213, whose B-431 holds a document Intake auto-attached and which holds a Payment proof
- **THEN** the preview names B-431's document with "Move to another payment" and "Undo attach", and the proof as staying with Dues until the delete is undone

#### Scenario: Undo refused when the file is taken again
- **WHEN** a document refused as the same file as B-431 was taken by Intake after E-213 was deleted, onto B-440, and the Claimant undoes the delete
- **THEN** it is refused naming B-440, and nothing changes

### Requirement: Bill lifecycle
The system SHALL give each Bill one status of expected, ready, claimed, reimbursed or cancelled, and SHALL make a Bill ready only when it is Fulfilled and has a paperless-ngx document, except a Bill of kind no bill, which has none and is ready when created.

#### Scenario: Ready needs both
- **WHEN** a Bill is Fulfilled and then a document is attached
- **THEN** its status becomes ready

#### Scenario: Fulfilled without document
- **WHEN** a Bill is Fulfilled and has no document
- **THEN** it is not ready

#### Scenario: Document without fulfilment
- **WHEN** a document is attached to a Bill that is not Fulfilled
- **THEN** it stays expected

#### Scenario: Added to a Claim
- **WHEN** a ready Bill is added to a Claim
- **THEN** its status becomes claimed and it records that Claim

#### Scenario: Reimbursed
- **WHEN** the Claim holding a claimed Bill is marked reimbursed
- **THEN** the Bill's status becomes reimbursed

#### Scenario: Cancelled before fulfilment
- **WHEN** an expected Bill of ₹800.00 is cancelled
- **THEN** its status becomes cancelled
- **AND** an expected Refund of ₹800.00 is created

### Requirement: Bill kinds and remarks
The system SHALL classify every Bill, once its document is attached or it is saved as No bill, as an Invoice, an Informal bill, a Payment proof or a No bill (no document), SHALL leave the Bill number empty for all but an Invoice, SHALL add the remark "Informal/raw bill attached" automatically to an Informal bill, and MUST require remarks on a No bill.

#### Scenario: Informal bill remark
- **WHEN** a Bill of kind Informal bill is created
- **THEN** its remarks contain "Informal/raw bill attached"

#### Scenario: No number on a Payment proof
- **WHEN** a Payment proof is marked as the Bill
- **THEN** its Bill number is empty

#### Scenario: No bill needs remarks
- **WHEN** a No bill is saved with empty remarks
- **THEN** the system refuses

### Requirement: Shop and service Bills start Fulfilled
The system SHALL create the Bill of a shop or service Expense (other than an entry without a bill) already Fulfilled with the reason bill missing until its document is attached, and SHALL let the Claimant mark the payment confirmation itself as the Bill (Payment proof) when no other document exists.

#### Scenario: Shop Expense
- **WHEN** a shop Expense of ₹250.00 is logged
- **THEN** one Fulfilled Bill of ₹250.00 exists and the reason is bill missing

#### Scenario: Payment proof as Bill
- **WHEN** the Claimant marks the payment confirmation as the Bill
- **THEN** a Payment proof Bill of ₹250.00 is ready

### Requirement: Entry without a bill
The system SHALL offer "+ Add without a bill" on Home, one sheet that creates an open Expense and one Bill of kind no bill of the same amount, Fulfilled and ready, so it goes straight into Ready to file. The entry SHALL carry What for, Amount, Date of the transaction (default today, any past date allowed), Fund (the first in the Claimant's own order, preselected; Makerspace is first until they reorder), an optional Purpose, an optional free-text Vendor/payee, Kind (shop, service or online), Ordered by, Payment method (preselecting the Claimant's own active Payment method labelled "Cash", case-insensitive and trimmed, and none if they have none, see identity-access; UPI or card allowed when there is no screenshot), Payback, and Remarks (the form's remarks column, starting as "No bill (cash)", editable). It MUST NOT have a bill number, GSTIN, order reference, UPI reference, document, matching or review. It SHALL be editable from Ready to file until it is on a submitted Claim, SHALL count against the Advance like any other spending on its Fund, MUST NOT appear in Waiting for invoice or raise an invoice reminder, and MUST NOT offer a recents list or quick re-add; any number of entries can be made for the same day or trip. "Add a bill" on the entry SHALL attach a document and turn it into a normal Bill, which goes through review like any other, keeping the entry's remarks; a total that couldn't be read SHALL be left blank for review, never filled in as if read. On a Draft Claim the document MUST NOT change the money: the entry's amount stays, marked "differs from the document" for review when the document reads otherwise or not at all.

#### Scenario: Cash ride
- **WHEN** a Claimant who has a Payment method "Cash" adds ₹60.00 "Auto to hardware market" in Makerspace with the preselected Payment method
- **THEN** an open Expense of ₹60.00 with Payment method Cash exists, kind service
- **AND** one no-bill Bill of ₹60.00 with remarks "No bill (cash)" is ready in Ready to file

#### Scenario: Entry follows the Claimant's Fund order
- **WHEN** a Claimant who has moved "Travel grant" above Makerspace opens the sheet
- **THEN** "Travel grant" is the first Fund and is preselected

#### Scenario: No Cash method
- **WHEN** a Claimant with no Payment method labelled "Cash" opens the sheet
- **THEN** no Payment method is preselected

#### Scenario: Past date
- **WHEN** the Claimant sets the Date to a day last week
- **THEN** the entry takes that date

#### Scenario: Nothing to match or review
- **WHEN** an entry is saved
- **THEN** no document, matching or review exists for it and it has no bill number, GSTIN, order reference or UPI reference

#### Scenario: Editable until submitted
- **WHEN** the Claimant changes the amount while the Bill is ready or on a draft Claim
- **THEN** the amount changes
- **AND** when the Bill is on a submitted Claim the system refuses

#### Scenario: Counts against the Advance
- **WHEN** a ₹60.00 entry is saved in a Fund whose Advance is on
- **THEN** that Fund's Advance left falls by ₹60.00

#### Scenario: Not waiting for an invoice
- **WHEN** an entry is saved
- **THEN** it is not in Waiting for invoice and no Invoice waiting item is raised for it

#### Scenario: Several entries, no shortcut
- **WHEN** a Claimant adds three entries for one day
- **THEN** three Expenses exist and no recents list or quick re-add is offered

#### Scenario: Add a bill later
- **WHEN** the Claimant uses "Add a bill" on an entry and attaches an invoice
- **THEN** the Bill becomes a normal Bill and is in review until confirmed

#### Scenario: Add a bill on a Draft Claim
- **WHEN** the entry of ₹600.00 is on a Draft Claim and its invoice reads ₹610.00
- **THEN** the Bill keeps ₹600.00, marked "differs from the document", and the draft's total does not change

### Requirement: A Bill arriving first
The system SHALL create, for a Bill that arrives with no matching Expense, an Expense and a Fulfilled ready Bill, and MUST NOT require a payment record before the Bill can be claimed. See document-intake for how the Expense is logged.

#### Scenario: Claimable without a payment record
- **WHEN** an Invoice for ₹1,180.00 arrives and matches no Expense
- **THEN** a new Expense and a ready Bill of ₹1,180.00 exist
- **AND** the Bill is claimable without a Payment confirmation

### Requirement: Order splitting
The system SHALL start an online Expense with one expected Bill for the full Payment and reason awaiting goods, SHALL split each delivery's Invoice off the expected Bill as its own Fulfilled Bill so the expected remainder shrinks, and SHALL let each Invoice be claimed on its own.

#### Scenario: Initial expected Bill
- **WHEN** an online Expense of ₹3,000.00 is created
- **THEN** it has one expected Bill of ₹3,000.00

#### Scenario: First delivery
- **WHEN** an Invoice of ₹1,200.00 is attached to that Order
- **THEN** a Fulfilled Bill of ₹1,200.00 exists
- **AND** the expected Bill is ₹1,800.00

#### Scenario: Partly reimbursed Order
- **WHEN** the first Invoice is claimed and reimbursed while ₹1,800.00 remains expected
- **THEN** the Expense stays open

#### Scenario: Smaller invoice
- **WHEN** an Invoice smaller than the open amount matches by order number or shop (see bill-matching)
- **THEN** it splits the expected Bill the same way

### Requirement: The Order page
The system SHALL show an online Expense as an Order page: at the top the Payment (amount, date, method, proof, order number); then each Bill (amount, seller, status, and what its Claim line claims) with Move to another payment, Detach (the Bill becomes its own invoice-only Expense) and Edit (opens review); then "Still expected ₹x" with "Item cancelled" (expects a Refund of that amount, and "Refund received" when it lands) and "No more invoices", which SHALL ask "₹270 of this order has no invoice. What happened?" (see "Closing what is left of an Order"). A leftover under ₹10 (for example ₹1 from rounding or a coupon) SHALL skip that question and prompt "₹1 left. Close the order?", and MUST NOT be closed silently. A Bill another bill used up SHALL read "Covered by another bill", never "cancelled" (owner N9, 15 Dec 2026). A line Claimed without a bill moved onto an entry without a bill SHALL lower the entry's own No bill by as much (used up when that is all of it), listed before confirm and in the result, so the entry never claims the same money twice; never refused, and on a sent Claim the entry's line stays as sent, the rest a Mismatch (owner N13 (b), 15 Dec 2026). Moved off that entry again, the entry's own No bill SHALL be its Payment less the lines still on it, listed, so with none left it is an entry without a bill again; an entry's own No bill a moved line used up whole SHALL read "Claimed on the moved line", never "Covered by another bill" (no bill covered it). A cash entry's own line Claimed without a bill moved onto another cash entry SHALL do the same, listed (owner P6, 22 Dec 2026); away from its entry it SHALL claim that entry's whole Payment and never more, and back home it is the entry's own No bill again. A bill with no order number that became its own invoice-only Expense SHALL be joined to its Order by hand with Move to another payment (owner N8, 15 Dec 2026); a Move that takes the last Bill of an Expense Intake made from that bill SHALL remove that Expense in the same Move, listed before confirm and in the result, its order confirmations going with the bill to the payment it lands on, listed too ("The order confirmation went with it to E-15."), never a payment proof, and back with the Undo of that removal (owner Q1, 29 Dec 2026); a Payment the person recorded SHALL stay, nothing refused, listed as paid with no bill left on it.

#### Scenario: Page contents
- **WHEN** a Claimant opens an Order with a Payment of ₹4,870.00 and one Bill of ₹2,100.00
- **THEN** the page shows the Payment first, the Bill with its seller and status, and "Still expected ₹2,770"

#### Scenario: Move
- **WHEN** the Claimant moves a Bill to another payment
- **THEN** the Bill belongs to that Expense

#### Scenario: A moved bill is checked again
- **WHEN** the Claimant moves B-431, which has its document, some or all of its fields confirmed, and is on the next Makerspace claim, to E-12, by any Move: Move to another payment, a close's Move, a Check's Move, "Paid for these together?", or Make it its own payment (owner Q6, 29 Dec 2026: a moved bill goes through the same process as any other bill)
- **THEN** every field it had confirmed is unconfirmed, so it is To check again, and it comes off the next claim; it goes on no claim by itself, even once confirmed again
- **AND** the step lists it before Go ahead, "B-431 goes back to To check: confirm it again before it can be claimed.", and the result says it in the past, "B-431 went back to To check: …"
- **AND** a Bill with no field confirmed, or an entry without a bill, moves as it is; the invoice-added notice's Move never takes a Bill with a confirmed field
- **AND** the payment page's Undo of that Move puts the confirmations back exactly, and only while B-431 is exactly as the Claimant last saw it: refused, "This bill changed after it moved, so Undo can't put it back exactly. Check it on the payment it is on now, or move it again from there.", once a field was confirmed since, it was marked as differing, to read again or with a newer file, or a confirmed value or its file changed; a Move that also took the Bill off a claim has no Undo, since moving it back cannot put it on that claim again
- **AND** Same bill twice (KeepWhich) is exempt: the Bill it keeps stays on the same payment, so it did not move to another payment

#### Scenario: A moved bill onto an entry on the next claim
- **WHEN** the Claimant moves confirmed B-431 onto E-12, a cash entry whose no-bill line B-440 is on the next Makerspace claim
- **THEN** B-440 takes B-431's document and is To check, and both come off the next claim (the claim is removed if that leaves it empty), each listed before Go ahead and in the result: "B-431 comes off your next claim." and "B-440 comes off your next claim."

#### Scenario: Move of a Bill larger than the target's remainder
- **WHEN** the Claimant moves a Bill of ₹2,100.00 to an Expense with ₹1,500.00 still to cover
- **THEN** the Bill moves; what that Expense still expected is used up and the ₹600.00 more shows there as a Mismatch, never refused (owner money rule: never block)
- **AND** into an entry without a bill of ₹1,500.00, its document goes onto the entry's No bill, the result says it is ₹600.00 over, and it is marked as moved from the first Expense, so a leftover claimed there later warns as a Possible duplicate

#### Scenario: A line Claimed without a bill moved onto a cash entry
- **WHEN** ₹2,000.00 Claimed without a bill on an Order is moved onto a ₹2,500.00 entry without a bill whose No bill is on a Draft Claim
- **THEN** the entry's No bill is lowered to ₹500.00, listed before confirm and in the result, the entry claims ₹2,500.00 in all, and the Order shows ₹2,000.00 open
- **AND** moved back onto the Order, the entry's No bill is ₹2,500.00 again, listed, and it is an entry without a bill again; one the line used up whole reads "Claimed on the moved line" (no bill covered it) until it comes back

#### Scenario: A bill with no order number joined by hand
- **WHEN** a ₹870.00 invoice with no order number became its own Expense, and the Claimant moves it onto the ₹4,870.00 Order whose ₹4,100.00 invoice left ₹770.00 expected
- **THEN** the expected ₹770.00 is used up, ₹100.00 shows as a Mismatch, and each invoice is claimed once
- **AND** the Expense Intake made from that invoice is removed in the same Move, listed before confirm and in the result: "The ₹870 entry made from this bill is removed: the bill now belongs to <Order>" (proposed words), so its ₹870.00 is never claimed again without a bill
- **AND** had the Claimant recorded that Payment, it stays and nothing is refused; the Move lists "₹870 paid with no bill left on <Expense>" (proposed words)

#### Scenario: Covered by another bill
- **WHEN** an invoice covers a delivered Bill completely
- **THEN** that Bill reads "Covered by another bill", never "cancelled"

#### Scenario: Move into an entry while something points at the Bill
- **WHEN** the Bill would go onto an entry without a bill while a Bill was split off it, or a document is parked as the same file
- **THEN** it moves, and that Bill or document now points at the entry's Bill, which holds the document
- **AND** while a copy is merged into it, the Move is refused saying "kept", as Undo and Move of an automatic attach are, and nothing changes

#### Scenario: Never between two Claimants
- **WHEN** anyone, an admin included, tries to move a Bill to an Expense of another Claimant
- **THEN** the system refuses

#### Scenario: Detach
- **WHEN** the Claimant detaches a Bill
- **THEN** it becomes its own invoice-only Expense

#### Scenario: Detached Expense keeps the Order's kind
- **WHEN** a Bill is detached from an online Order
- **THEN** its Expense keeps the Order's kind (online) and can be corrected

#### Scenario: Edit
- **WHEN** the Claimant taps Edit on a Bill
- **THEN** review of that Bill opens

#### Scenario: Item cancelled
- **WHEN** the Claimant taps "Item cancelled" for ₹500.00 of the expected ₹2,770.00
- **THEN** an expected Refund of ₹500.00 exists and the expected Bill is ₹2,270.00
- **AND** "Refund received" is offered when the money lands

#### Scenario: Small leftover
- **WHEN** ₹1 is left after the Bills and Refunds
- **THEN** the page asks "₹1 left. Close the order?" and the Order stays open until the Claimant says yes

#### Scenario: Leftover of ₹10 or more
- **WHEN** ₹10.00 is left and the Claimant taps "No more invoices"
- **THEN** the three-way question is asked, not "Close the order?"

### Requirement: Closing what is left of an Order
The system SHALL treat "No more invoices" as "stop waiting" and ask one question with three options, each with a one-line consequence under it. **Refund coming** ("The money is coming back to you. Dues waits for it; nothing is claimed.") SHALL turn the remainder into an expected Refund. **Claim without a bill** ("You still paid it. ₹270 goes on your next claim as a line with no bill.") SHALL turn the remainder into a no-bill Bill with the Order's What for and the editable remark "No invoice from seller", ready in Ready to file; never more than the Payment leaves uncovered by the Order's other Bills, and not offered when that is nothing (owner Q6, 14 Dec 2026). Claim without a bill SHALL also be available whenever part of an Order's Payment is uncovered and no Bill is expected (the expected Bill's Invoice moved or detached away, an Invoice moved off an Order already closed out, an Invoice smaller than the one delivered Bill it went onto): a no-bill Bill of exactly that part, undoable as the others, so the Order claims the higher of its Payment and its Bills and never less (owner: take the higher value). **Not claiming** ("You'll cover it yourself. Nothing is filed.") SHALL close the remainder as written off, which counts in the Open amount so the Order can settle, and MUST leave the amount spent against an Advance. Each choice SHALL be undoable from the Order page, with the remainder expected again; a Refund already received or a Bill on a submitted Claim is locked. A leftover under ₹10 SHALL skip the question and offer "₹1 left. Close the order?", where yes is the same as Not claiming; Claim without a bill with nothing expected follows the same rule.

#### Scenario: The question
- **WHEN** ₹270.00 of an Order is still expected and the Claimant taps "No more invoices"
- **THEN** the page asks "₹270 of this order has no invoice. What happened?" with Refund coming, Claim without a bill and Not claiming, each with its consequence line

#### Scenario: Refund coming
- **WHEN** the Claimant chooses Refund coming
- **THEN** an expected Refund of ₹270.00 exists, nothing is claimed, and "Refund received" is offered when it lands

#### Scenario: Claim without a bill
- **WHEN** the Claimant chooses Claim without a bill
- **THEN** a no-bill Bill of ₹270.00 with the Order's What for and remark "No invoice from seller" is ready in Ready to file
- **AND** the remark can be edited

#### Scenario: Claim without a bill with nothing expected
- **WHEN** an Order's ₹4,870.00 Invoice went onto its expected Bill and then moved to another Expense, or its one delivered Bill's Invoice reads ₹4,000.00, or an Invoice moves off an Order already closed out
- **THEN** Claim without a bill is still available for the part of the Payment nothing covers (₹4,870.00; ₹870.00; the moved Invoice's amount), so the Order claims the higher of its Payment and its Bills, never more
- **AND** its Undo takes that no-bill Bill back

#### Scenario: Not claiming
- **WHEN** the Claimant chooses Not claiming
- **THEN** ₹270.00 is written off, nothing is filed, and the Order can settle once its Bills are reimbursed
- **AND** with the Advance on, Advance left does not rise

#### Scenario: Undo
- **WHEN** the Claimant undoes a choice from the Order page while it is not locked
- **THEN** ₹270.00 is expected again

#### Scenario: Leftover under ₹10
- **WHEN** ₹1.00 is left
- **THEN** no question is asked, the page offers "₹1 left. Close the order?", and yes writes the ₹1.00 off like Not claiming

#### Scenario: Leftover under ₹10 with nothing expected, undone
- **WHEN** ₹5.00 of an Order's Payment is uncovered with no Bill expected, the Claimant says yes to "Close the order?", and later undoes it, even after the Payment was corrected
- **THEN** exactly the ₹5.00 written off leaves Σ written off and counts in the Open amount again, so it is asked again; nothing is written off twice or left behind

#### Scenario: Two small write-offs, undone one at a time
- **WHEN** ₹5.00 was written off by "Close the order?", the Payment was then corrected up ₹3.00 and that ₹3.00 written off too, and the Claimant undoes on the Order page
- **THEN** each Undo takes back one write-off, the latest first: ₹3.00 is open again, and a second Undo opens the ₹5.00

#### Scenario: Never silent
- **WHEN** a leftover under ₹10 exists and the Claimant does not answer
- **THEN** the Order stays open

### Requirement: Order cancellation and Refunds
The system SHALL reduce the expected remainder by a cancelled amount and create an expected Refund of the same amount, SHALL turn the whole remainder into a Refund when everything left is cancelled, SHALL support several Refunds per Expense with reason cancelled, returned or partial (see "Partial Refund on a delivered Bill"), and SHALL let the Claimant mark a Refund received, recording the amount actually received (default the expected amount; it may differ, for example by bank fees). A partial Refund SHALL be received for less than what is left of its Bill after its other partial Refunds, and the system MUST refuse more (validation), as it refuses recording one; a Refund for a cancelled or returned amount may be received for more.

#### Scenario: Partial cancellation
- **WHEN** ₹500.00 of an expected remainder of ₹1,800.00 is cancelled
- **THEN** the expected remainder is ₹1,300.00
- **AND** an expected Refund of ₹500.00 exists

#### Scenario: Cancel everything left
- **WHEN** the entire remainder of ₹1,300.00 is cancelled
- **THEN** the expected Bill becomes cancelled
- **AND** an expected Refund of ₹1,300.00 exists

#### Scenario: Refund received
- **WHEN** a Claimant marks an expected Refund received
- **THEN** its status becomes received and the refunded-on date is recorded
- **AND** the amount received defaults to the expected amount

#### Scenario: Amount received differs
- **WHEN** a Claimant marks an expected Refund of ₹500.00 received for ₹495.00
- **THEN** ₹495.00 is the Refund's amount from then on, in the Open amount and in Advance left

#### Scenario: Partial Refund received for the whole Bill
- **WHEN** a partial Refund of ₹100.00 claimed net on a Bill of ₹1,000.00 is marked received for ₹5,000.00, or for ₹1,000.00
- **THEN** the system refuses, and the Open amount and Advance left do not change

#### Scenario: Several Refunds
- **WHEN** an Expense has a cancelled Refund and a returned Refund
- **THEN** both count against the Open amount

### Requirement: Partial Refund on a delivered Bill
The system SHALL let a Claimant record a partial Refund on a delivered Bill, of less than what is left of the Bill after its earlier partial Refunds, and SHALL keep the Bill at its printed amount. Each partial Refund SHALL record how the Bill is claimed: net (the default), when the Bill's claimable amount and its Claim line are its amount less the partial Refunds claimed net, with the remark "₹200.00 refunded", and the Refund is expected until received, blocks settling while expected, and counts at the amount actually received in Advance left; or in full, when the Bill is claimed at its printed amount and the money back is handled outside Dues (owner, 4 Dec 2026), so the Refund is recorded for history only: it is outside the Open amount, never blocks settling, is never marked received, never raises Advance left, is never written off, its difference cannot be claimed, and it shows as handled outside Dues, never as expected. On a Bill on a submitted Claim the Refund is claimed in full while that Claim stands (the Claim was sent at the printed amount; "net" is refused), and any money owed back to the university is sorted outside Dues (owner S1, 12 Dec 2026); once that Claim is recalled, the Refund is claimed net (see claims "Recall"). The system MUST refuse a partial Refund on an expected or cancelled Bill (invalid transition), on a shortfall's no-bill Bill from "Claim the difference" (invalid transition), on a Bill on a reimbursed Claim (locked), or of more than is left of the Bill (validation). All that is left back SHALL be the Return of the rest, which the system SHALL always take, on a Bill with earlier partial Refunds too, expecting back what is left; a partial Refund claimed in full then counts in the Open amount (owner P8, 22 Dec 2026). A partial Refund, or a Return of the rest or of the whole Bill, that the sent lines Claimed without a bill already claim part of SHALL list that part; on a Bill on a submitted Claim the system SHALL say that the money comes back from the shop while the sent Claim already asks the university for it.

Once a Bill has a partial Refund, the system MUST refuse to return, move or detach it, MUST refuse either undo ("No more invoices" or "Claim the difference") that would take back a no-bill Bill with one, and MUST refuse to correct the Bill's amount, or an entry's Payment, to or below the total of its partial Refunds: some of the Bill is always left.

#### Scenario: Claimed net by default
- **WHEN** a partial Refund of ₹200.00 is recorded on a delivered Invoice of ₹1,000.00
- **THEN** the Bill stays ₹1,000.00, its claimable amount is ₹800.00 with remark "₹200.00 refunded", and the Open amount is ₹0.00
- **AND** once the Refund is received and the ₹800.00 reimbursed, the Expense is settled

#### Scenario: Filed in full
- **WHEN** the Claimant chooses "file the full ₹1,000.00" for that partial Refund
- **THEN** the Bill's claimable amount is ₹1,000.00 with no remark, the ₹200.00 is handled outside Dues, the Open amount is ₹0.00 and the reason is not refund owed
- **AND** once the ₹1,000.00 is reimbursed, the Expense is settled, with the Refund never marked received
- **AND** the Order page shows the Refund as handled outside Dues, not expected

#### Scenario: Filed in full is never received
- **WHEN** the Claimant marks a partial Refund claimed in full received
- **THEN** the system refuses, and Advance left does not change

#### Scenario: Several partial Refunds
- **WHEN** partial Refunds of ₹200.00 and ₹150.00 claimed net are on a Bill of ₹1,000.00
- **THEN** its claimable amount is ₹650.00 with remark "₹350.00 refunded"

#### Scenario: All that is left
- **WHEN** a Bill of ₹1,000.00 already has ₹200.00 back and a partial Refund of ₹800.00 is recorded
- **THEN** the system refuses: the Bill is returned instead

#### Scenario: The whole Bill
- **WHEN** a partial Refund of ₹1,000.00 is recorded on a Bill of ₹1,000.00
- **THEN** the system refuses: the Bill is returned instead

#### Scenario: Already on a submitted Claim
- **WHEN** a partial Refund of ₹200.00 is recorded on a Bill of ₹1,000.00 on a submitted Claim
- **THEN** the Refund is claimed in full and the Bill stays claimed at ₹1,000.00 until that Claim is recalled; nothing more is recorded

#### Scenario: Not on an expected, cancelled, shortfall or reimbursed Bill
- **WHEN** a partial Refund is recorded on an Order's expected Bill, on a cancelled Bill, on a shortfall's no-bill Bill or on a Bill on a reimbursed Claim
- **THEN** the system refuses

#### Scenario: A Bill with money back stays put
- **WHEN** a Bill has a partial Refund and the Claimant returns, moves or detaches it, or corrects its amount to or below the ₹200.00 back
- **THEN** the system refuses

#### Scenario: Undo keeps a No bill with money back
- **WHEN** a no-bill Bill from "No more invoices" or "Claim the difference" has a partial Refund and the Claimant undoes that choice
- **THEN** the system refuses

### Requirement: Claim the difference
The system SHALL, for a Refund received for less than expected whose difference shows in the Open amount, offer one-tap "Claim the difference", which adds a no-bill Bill of the difference, Fulfilled and ready, with the Expense's What for and the remark "Refund short by ₹20.00", so the Expense can settle once it is reimbursed. It SHALL be offered once per Refund while that Bill stands, and SHALL be undoable until the Bill is on a submitted Claim. It MUST NOT be offered, and the system MUST refuse it, for a Refund received in full or for more, for one still expected, for a partial Refund claimed in full, or when the Open amount is blank or less than the difference (a correction already covered it). The no-bill Bill it adds names its Refund: the system MUST refuse to return, move or detach it, and a corrected Payment MUST NOT resize it (it is never an entry's own no-bill Bill), so the difference is claimed once.

#### Scenario: Refund short by a bank fee
- **WHEN** a Refund of ₹800.00 is received as ₹780.00 and the Claimant taps "Claim the difference"
- **THEN** a no-bill Bill of ₹20.00 with remark "Refund short by ₹20.00" is ready, the Open amount is ₹0.00 and the reason is ready to file
- **AND** once that Bill is reimbursed, the Expense is settled

#### Scenario: Once per Refund
- **WHEN** the Claimant claims the difference of the same Refund again
- **THEN** the system refuses

#### Scenario: Undo
- **WHEN** the Claimant undoes it before the Bill is on a submitted Claim
- **THEN** the Bill is gone and the reason is "mismatch ₹20.00" again

#### Scenario: Already covered
- **WHEN** the Payment was corrected down by ₹20.00 after the Refund came back ₹20.00 short, so the Open amount is ₹0.00
- **THEN** the system refuses to claim the difference

#### Scenario: Its Bill stays with its Refund
- **WHEN** the Claimant returns, moves or detaches the ₹20.00 no-bill Bill
- **THEN** the system refuses

### Requirement: Return after delivery before submission
The system SHALL, when a Bill not on a submitted Claim is returned, make it cancelled permanently, create an expected Refund, and MUST NOT let the Bill become ready again, including after a Claim is recalled.

#### Scenario: Return of a ready Bill
- **WHEN** a ready Bill of ₹600.00 is returned
- **THEN** it becomes cancelled
- **AND** an expected Refund of ₹600.00 exists

#### Scenario: Cancelled Bill stays cancelled
- **WHEN** a Claim that once held a returned Bill is recalled and edited
- **THEN** the returned Bill is still cancelled and cannot be added again

### Requirement: Return after submission
The system SHALL, when a Bill on a submitted Claim is returned, cancel it and create an expected Refund, and SHALL keep it a line of that Claim as sent. Money a Claimant may owe back to the university is sorted outside Dues (owner S1, 12 Dec 2026): the system MUST NOT record it, MUST NOT show it on any form or as a negative line, and MUST NOT refuse a recall because of it.

#### Scenario: Return after submission
- **WHEN** a Bill of ₹600.00 on a submitted Claim is returned
- **THEN** it is cancelled, a Refund of ₹600.00 is expected, and the Claim keeps its ₹600.00 line
- **AND** nothing else is recorded and no attention item is raised

#### Scenario: Recall after a return
- **WHEN** the Claimant recalls that Claim
- **THEN** the recall is not refused, and the returned Bill stays cancelled and comes off the Claim, so it is never claimed again beside its Refund

### Requirement: Replacement without money change
The system SHALL leave all amounts and statuses unchanged when an item is replaced with no money change, except that the Bill remains expected for longer.

#### Scenario: Replacement
- **WHEN** a delivered item is replaced and no money moves
- **THEN** the expected Bill and the Open amount do not change

### Requirement: Order completion
The system SHALL mark an Order's Expense settled when its Bills plus Refunds equal the Payment and every Bill is reimbursed or cancelled.

#### Scenario: Complete Order
- **WHEN** a Payment of ₹1,000.00 has a reimbursed Bill of ₹700.00 and a received Refund of ₹300.00
- **THEN** the Expense is settled

#### Scenario: Refund still expected
- **WHEN** the Refund of ₹300.00 is expected and not received
- **THEN** the Expense is not settled (see "Settling needs received Refunds")

### Requirement: Bill limit warning
The system SHALL mark in bill review every Bill whose Total, as the screen shows it, is strictly greater than the Bill limit (₹10,000.00 for the one Fund today), judging each Bill on its own Total, never a file's sum or the Payment. The mark MUST be a warning only: it MUST NOT add a stop, block a confirm or keep the Bill off a Claim. It SHALL follow the recorded Total, never the keys being typed, and the end of the batch SHALL list the confirmed Bills over the limit by Reference and Total.

#### Scenario: Over the limit
- **WHEN** a Bill's Total is ₹10,000.01
- **THEN** bill review shows "Over ₹10,000.00" and "Finance usually turns down a single bill this large. You can still claim it."
- **AND** the Claimant can confirm and claim it as before

#### Scenario: At the limit
- **WHEN** a Bill's Total is exactly ₹10,000.00
- **THEN** no mark is shown

#### Scenario: An invoice of several in one file
- **WHEN** a file holds two invoices of ₹6,490.00 and ₹12,400.00
- **THEN** only the ₹12,400.00 Bill is marked

### Requirement: Bill corrections after a document is attached
The system SHALL keep a Bill's amount, Bill number and date editable after its document is attached, SHALL show "differs from the document" from the edit until the Claimant confirms the document says so, SHALL write each edit to the audit log, and MUST lock these fields once the Bill is on a submitted Claim.

#### Scenario: Reader got the amount wrong
- **WHEN** a Claimant changes a Bill's amount from ₹1,180.00 to ₹1,108.00 after the document is attached
- **THEN** the Bill shows "differs from the document"
- **AND** an audit entry is written

#### Scenario: Mark stays until the document is confirmed
- **WHEN** the Claimant has edited a Bill's amount and has not confirmed that the document says so
- **THEN** the Bill still shows "differs from the document", whatever else has been confirmed

#### Scenario: Confirmed against the document
- **WHEN** the Claimant confirms the document shows the edited values
- **THEN** the "differs from the document" mark is cleared

#### Scenario: An edit to a value the document prints
- **WHEN** the Claimant sets a field to a value the document's Readings give (one of an ambiguous date's two values, or the value read typed back), and, where the file has page text, found on its page
- **THEN** no "differs from the document" mark is left for it, and a mark the Bill showed before is listed as cleared before ("will no longer differ") and after ("no longer differs") the edit runs
- **AND** bill review shows the mark on the field whose value no Reading gives, found on the page or not, with "Keep" and the value, which confirms it

#### Scenario: No field to name
- **WHEN** a Bill holds "differs from the document" but Dues can name no field (nothing was read, or every value is one read)
- **THEN** bill review shows one line for the Bill, "Changed by hand after the bill came in.", with "Keep these values", which clears it
- **AND** an edit never clears it unseen when nothing was read to compare with

#### Scenario: Locked after submission
- **WHEN** a Claimant edits the amount of a Bill on a submitted Claim
- **THEN** the system refuses

### Requirement: Bill review commands on a Bill's document values
The system SHALL let the Claimant, in bill review, correct a Bill's seller and GSTIN as well as its amount, Bill number and date (a GSTIN only in the form the reader checks); SHALL confirm what the Claimant typed unless the correction says not to, so a value can be set and left for checking; SHALL let the Claimant mark the GSTIN, or the Bill number of a Bill that is not an Invoice, as "Not on the bill", which confirms it with no value, and MUST refuse that for the total, the date, the seller and an Invoice's number; and SHALL let the Claimant undo a confirm of fields, taking back exactly the fields named, only while the Bill is not on a submitted or reimbursed Claim. Each command's changes, its own and any automatic ones, are listed before it is confirmed and in its result, and each is written to the audit log. Spots the Claimant marks on the bill are not stored. One step of bill review (an edit, a confirm, an Undo over several Bills) runs as one transaction: all its commands or none, each deciding on the ones before it. Undo is offered only for a step with a reverse: a total typed where none was read has none, and "Undo confirm" undoes only a confirm made in the same visit. "Not on the bill" for the last open field waits for why the Claimant paid more, as "Confirm bill" does.

#### Scenario: Seller corrected and confirmed
- **WHEN** the Claimant changes a Bill's seller from "Duckburg Components" to "Duckburg Components Pvt Ltd"
- **THEN** the seller is saved, marked as differing from the document, and confirmed

#### Scenario: A value set without confirming it
- **WHEN** the Claimant sets a Bill's date to 14 Nov 2026 and says not to confirm it
- **THEN** the date is saved and still waits to be checked

#### Scenario: GSTIN not on the bill
- **WHEN** the Claimant marks the GSTIN of a Bill as not on the bill
- **THEN** the GSTIN is confirmed with no value
- **AND** marking the total as not on the bill is refused

#### Scenario: Undo a confirm
- **WHEN** the Claimant undoes the confirm of a Bill whose five fields were confirmed together
- **THEN** those five fields wait to be checked again, the values unchanged
- **AND** on a submitted Claim the undo is refused

#### Scenario: An edit on a confirmed Bill reopens only that field
- **WHEN** the Claimant changes the date of a confirmed Bill in bill review
- **THEN** the date is saved and waits to be checked again
- **AND** the total, Bill number, seller and GSTIN stay confirmed

#### Scenario: A correction that moves other money is listed first
- **WHEN** the Claimant raises a delivered Bill's total from ₹1,200.00 to ₹1,500.00 on a ₹3,000.00 Order
- **THEN** bill review lists "waits for ₹300.00 less" for the Order before anything changes
- **AND** the change runs only on Go ahead, and its result says the same in the past tense

#### Scenario: Bill review and Home count the same Bills
- **WHEN** a Claimant has two Bills to check, one of them on a Draft Claim
- **THEN** Home shows "Check 2 bills", its Ready row says "2 to check", and bill review lists those two Bills

#### Scenario: A Bill to check wherever its payment stands
- **WHEN** a Claimant has a Bill to check on Ready, one held because its payment has no What for, and one whose delivery has not come
- **THEN** Home shows "Check 3 bills" and bill review lists all three; a Bill on a submitted Claim is not listed

#### Scenario: An undo of several Bills is all or none
- **WHEN** the Claimant undoes two corrections on two Bills of one Order
- **THEN** each move of the Order's rest is listed from where the one before left it, and either both Bills go back or neither does

### Requirement: Settling needs received Refunds
The system SHALL NOT mark an Expense settled while any Refund is still expected, even when the Open amount is zero. A partial Refund claimed in full is never waited for and does not hold settling back.

#### Scenario: Expected Refund blocks settled
- **WHEN** the Open amount is zero, all Bills are reimbursed or cancelled and one Refund is expected
- **THEN** the Expense stays open with reason refund owed

### Requirement: Purpose
The system SHALL let a Claimant keep named Purposes, each with a name, its Fund and an active flag; a Purpose is an optional group inside a Fund, and an Expense MAY link to one Purpose of its Fund; Purposes are breakdown groups inside that Fund's Claim. Zero or more Purposes MAY be active at once, an active Purpose MUST preselect its Fund, and ending a Purpose MUST stop it catching new payments without changing Expenses already in it. Each Purpose belongs to one Claimant. A new Purpose SHALL start on the Fund currently preselected on the prompt.

#### Scenario: New Purpose
- **WHEN** a Claimant creates the Purpose "Robotics trip" in the Fund "Travel grant"
- **THEN** it belongs to that Fund and is active

#### Scenario: New Purpose starts on the preselected Fund
- **WHEN** a Claimant creates a Purpose while the prompt has "Travel grant" preselected
- **THEN** the Purpose starts on "Travel grant"

#### Scenario: No Purpose
- **WHEN** an Expense has no Purpose
- **THEN** it sits in its Fund with no group

#### Scenario: Active Purpose preselects its Fund
- **WHEN** the Purpose "Robotics trip" of the Fund "Travel grant" is the only active Purpose and a payment is logged
- **THEN** the prompt preselects "Travel grant" and the payment goes into that Purpose by default, and one tap puts it elsewhere

#### Scenario: Two active Purposes
- **WHEN** two Purposes are active and a payment is logged
- **THEN** the "What for?" step offers both as choices plus None

#### Scenario: Active Purposes in different Funds
- **WHEN** two or more Purposes are active in different Funds
- **THEN** the first Fund in the Claimant's own order is preselected (Makerspace until they reorder), or the shared Fund when all are in one

#### Scenario: No active Purpose
- **WHEN** no Purpose is active
- **THEN** the step offers no Purpose and the Expense has none

#### Scenario: End trip
- **WHEN** the Claimant ends a Purpose
- **THEN** it stops catching new payments and its existing Expenses keep it

#### Scenario: Other Claimants excluded
- **WHEN** a Claimant lists Purposes
- **THEN** only their own are returned

### Requirement: Funds on the upload prompt
The system SHALL show Funds as choices on the upload and payment prompt in the Claimant's own order, preselecting the first Fund in that order (Makerspace is first only by default, until the Claimant reorders), SHALL let each Claimant order and hide Funds for themselves only, and SHALL show the chip as "Makerspace" and, with the Advance on, "Makerspace · Advance". The Fund's "What for?" hint MUST show as grey example text.

#### Scenario: Default order
- **WHEN** a Claimant who has not ordered their Funds opens the prompt
- **THEN** Makerspace is first and preselected

#### Scenario: Own order
- **WHEN** a Claimant moves "Travel grant" above Makerspace
- **THEN** their prompt lists it first and preselects it, and other Claimants' prompts are unchanged

#### Scenario: Hidden Fund
- **WHEN** a Claimant hides a Fund
- **THEN** it is not offered on their prompt and other Claimants still see it

#### Scenario: Chip with the Advance
- **WHEN** the Advance of Makerspace is on for the Claimant
- **THEN** the chip reads "Makerspace · Advance"

#### Scenario: Hint
- **WHEN** the chosen Fund has the "What for?" hint "e.g. soldering supplies"
- **THEN** it shows as grey example text in the "What for?" field

### Requirement: Funds and Purposes work with the Advance on or off
The system SHALL treat Funds and Purposes the same whether a Claimant's Advance is on or off.

#### Scenario: Advance off
- **WHEN** a Claimant has no Advance on any Fund
- **THEN** they still choose Funds, use Purposes and file one Claim per Fund

### Requirement: Advance balance
The system SHALL, when a Claimant's Advance on a Fund is on, compute that Fund's Advance left as the Advance total minus the sum of Payments plus the sum of Refunds received plus the sum of Reimbursements received, over the Claimant's Expenses of that Fund, using the amount actually received; draft Expenses MUST NOT lower it; an Expense closed as duplicate counts for neither its Payment nor its Refunds; a partial Refund claimed in full is never received, so never counts; Expenses of other Funds MUST NOT affect it; it MAY go below zero.

#### Scenario: Payment lowers it
- **WHEN** the Makerspace Advance total is ₹10,000.00 and a ₹2,500.00 Payment is logged in Makerspace
- **THEN** Advance left is ₹7,500.00

#### Scenario: Reimbursement raises it
- **WHEN** a Claim that includes that Expense is reimbursed and ₹2,500.00 is received
- **THEN** Advance left is ₹10,000.00

#### Scenario: Refund raises it
- **WHEN** a Refund of ₹500.00 on a Makerspace Expense is marked received
- **THEN** Advance left rises by ₹500.00

#### Scenario: Refund received for less
- **WHEN** an expected Refund of ₹500.00 on a Makerspace Expense is marked received for ₹495.00
- **THEN** Advance left rises by ₹495.00

#### Scenario: Draft does not lower it
- **WHEN** a draft Expense of ₹800.00 exists in Makerspace
- **THEN** Advance left does not change until it is confirmed

#### Scenario: Duplicate counts for nothing
- **WHEN** an Expense of ₹1,000.00 with a received Refund of ₹100.00 is closed as duplicate
- **THEN** neither the Payment nor the Refund counts in Advance left

#### Scenario: Other Fund untouched
- **WHEN** a ₹4,000.00 Payment is logged in the Fund "Travel grant", which has no Advance on
- **THEN** the Makerspace Advance left does not change

#### Scenario: Below zero
- **WHEN** Advance left would be -₹300.00
- **THEN** it is -₹300.00, meaning ₹300.00 of the Claimant's own money is in

#### Scenario: Moving an Expense
- **WHEN** an Expense moves from the Fund "Travel grant" into Makerspace
- **THEN** the Makerspace Advance left falls by its Payment, and it rises again if the Expense moves back

### Requirement: Home lists and the Advance block
The system SHALL present Home as three lists, Waiting for invoice (open Expenses with any live Bill that has no document yet, a no-bill Bill never counting), Ready to file (ready Bills, with one "File" for each Claim that would be built; a Fund's draft Claim shows in that Fund's File with its own total, apart from the ready Bills, and a Fund with only a draft Claim still has a File that cannot be filed yet; each total SHALL show how much of it is estimated (a Bill's amount read from its document whose total is not yet confirmed) and how much is not (a confirmed total, or the Claimant's own amount on a Bill with no document), each part exact in paise while the total is rounded up, so the parts may sum below it and the UI MUST label the total as rounded up (owner FL3)) and Filed awaiting money (submitted Claims not yet reimbursed), each list holding the viewer's own entries (an admin sees others' only on the "Everyone" view, see reminders); an Expense whose Orderer is someone else MUST read "Bill with <name>" in Waiting for invoice; and for each Fund whose Advance is on, Home SHALL show that Fund's Advance left as a primary block, red below zero, amber when 15% or less of the total is left and green above that, carrying "₹x of your own money in" below zero, and MUST hide the block when that Fund's Advance is off. Placement and visuals are not specified.

#### Scenario: Three lists
- **WHEN** a Claimant opens Home
- **THEN** they see Waiting for invoice, Ready to file and Filed awaiting money

#### Scenario: The Advance's parts add up to Out (Home round 4, decided)
- **WHEN** a Claimant's Advance has ₹41,105.00 out, a ₹4,870.00 order with a ₹2,100.00 bill added, a no-bill payment with no What for and a bill waiting on "Did Mickey pay you back?"
- **THEN** every rupee of Out sits in exactly one part, to the paisa: Waiting for invoice holds only what still waits for a bill (₹2,770.00 of that order), and a ready Bill that cannot be filed until the Claimant answers (a block, an open Check, a newer file) counts in Ready to file, whose File says how many need an answer

#### Scenario: Draft Claim in its Fund's File
- **WHEN** a Claimant has a draft Claim of the Makerspace Fund holding two Bills and one more ready Bill of that Fund
- **THEN** Ready to file shows one Makerspace File holding the ready Bill with its total and the draft Claim with its own total

#### Scenario: Estimated and not estimated apart (owner FL3)
- **WHEN** a Makerspace File holds a Bill of ₹100.00 whose total the Claimant confirmed (its other fields not), a No bill of ₹40.25 and a Bill of ₹200.00 read from its document and not yet confirmed
- **THEN** the File shows ₹140.25 not estimated and ₹200.00 estimated apart, exact, beside its total of ₹341.00 (rounded up), and its draft Claim's total is split the same way

#### Scenario: Fund with only a draft Claim
- **WHEN** a Claimant has a draft Claim of the Travel Fund and no ready Bill of that Fund
- **THEN** Ready to file shows a Travel File that says it cannot be filed now, with the draft Claim's Bills and name beside it to open

#### Scenario: Add without a bill
- **WHEN** a Claimant opens Home
- **THEN** "+ Add without a bill" is offered

#### Scenario: Bill with a colleague
- **WHEN** a Payment's Orderer is Daisy and no Bill has arrived
- **THEN** its line in Waiting for invoice reads "Bill with Daisy"

#### Scenario: Green
- **WHEN** the Advance total is ₹10,000.00 and ₹1,600.00 or more is left
- **THEN** the block is green

#### Scenario: Amber
- **WHEN** the Advance total is ₹10,000.00 and ₹1,500.00 is left
- **THEN** the block is amber

#### Scenario: Red
- **WHEN** Advance left is -₹300.00
- **THEN** the block is red and reads "₹300.00 of your own money in"

#### Scenario: Advance off
- **WHEN** the Claimant's Advance on a Fund is off
- **THEN** no Advance block is shown for that Fund

#### Scenario: One block per Fund
- **WHEN** the Advance is on for two Funds
- **THEN** Home shows one block for each

### Requirement: Paid more than the bill
The system SHALL claim the higher of a Bill's printed amount and what was paid for it (owner S4, 14 Dec 2026). When an Expense's only live Bill was paid more than its amount, the Claimant gives a short reason (1 to 80 characters once trimmed; blank is refused), saved as a Bill correction and taken away by clearing it; the Bill is then claimed at what of the Payment its Refunds and the amount written off leave, never more, so what is claimed and written off never exceeds what was paid. A reason counts only for the Payment it was given for: once the Payment is corrected the Bill is claimed at its own amount until the reason is saved again, and counts again if the Payment is corrected back. Without a reason that counts, or with a second live Bill on the Expense, it is claimed at its own amount and the gap stays in the Open amount. The system MUST refuse Bill review's Confirm bill while the Payment is higher and no reason counts, whether by confirming or by typing the last open field (refused the same way), and nothing else: a single field's confirm and every money command go on. A Bill higher than its Payment is claimed at its amount with no reason asked, and the Bill limit warning reads the printed total only.

#### Scenario: Reason saved
- **WHEN** an Expense has a Payment of ₹350.00 and its only Bill of ₹300.00, and the Claimant saves "Driver charged a night fare"
- **THEN** the Bill's claimable amount is ₹350.00 and the Open amount is ₹0.00

#### Scenario: Written off before the reason
- **WHEN** an Order of ₹305.00 has its ₹300.00 Bill and ₹5.00 written off (Not claiming), and a reason is then saved
- **THEN** the Bill's claimable amount stays ₹300.00, so ₹300.00 claimed and ₹5.00 written off make ₹305.00; undoing the write-off makes it ₹305.00

#### Scenario: Payment corrected after the reason
- **WHEN** that Payment is corrected to ₹3,500.00
- **THEN** the Bill's claimable amount is ₹300.00 and the Open amount ₹3,200.00; corrected back to ₹350.00, it is ₹350.00 again

#### Scenario: Confirm without a reason
- **WHEN** the Claimant confirms every review field of that ₹300.00 Bill with no reason saved
- **THEN** the confirm is refused, naming the reason

### Requirement: The Finished page
The system SHALL list, on one page, the Claimant's OWN Expenses that are closed or settled and their OWN Claims that are reimbursed (owner Q7, 22 Dec 2026), never another Claimant's, an admin's by session included; never a draft, deleted or open Expense, nor a Claim not yet reimbursed. The page is read only, and reading only one's own writes no audit entry. A settled Expense reads "Money received" only when one of its Bills was reimbursed; one whose Bills were all cancelled with no Refund awaited reads "Nothing left to claim", there and on its own page. Its search filters the rows already read, with no request per keystroke, and every row listed shows why it matched.

#### Scenario: Only one's own finished rows
- **WHEN** an admin opens the Finished page while another Claimant has a reimbursed Claim
- **THEN** only the admin's own closed and settled Expenses and reimbursed Claims are listed

#### Scenario: Settled with no money from the university
- **WHEN** an Order's only Bill is cancelled and its Refund received, so the Expense is settled
- **THEN** it reads "Nothing left to claim", never that the university paid it
