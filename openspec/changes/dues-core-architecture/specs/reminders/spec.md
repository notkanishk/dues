## ADDED Requirements

### Requirement: Needs-attention rules
The system SHALL raise an attention item for each of these conditions: Draft waiting (an Expense draft for more than 24 hours since it was logged); Goods late (a Bill expected more than 7 days after the paid-on date); Refund owed (a Refund Dues waits for, expected for more than 10 days, on an open Expense; on a closed one, only a partial Refund a Recall turned from claimed in full to claimed net on a Bill that close left on its Claim, owner H5); Mismatch (nothing expected but Bills plus Refunds plus the amount written off differ from the Payment, raised at once); Invoice waiting (an Expense in Waiting for invoice for more than 14 days after the paid-on date with a Fulfilled Bill that lacks a document, raised once; the only invoice reminder); Needs description (an Expense without "what for"); Couldn't read (a Payment proof whose amount could not be extracted); Check match (a Bill attached with another candidate Expense, not confirmed); Link as payback? (the same Bill held by two Claimants with no link); Paid you back? (the paying Claimant offered a link to the colleague, see paybacks); Claim unpaid (a Claim submitted more than 45 days); Possible duplicate (a duplicate-guard warning); A bill you share was returned (another holder of a shared Bill recorded their copy as returned while this Claimant's copy is still claimed or claimable, until it is returned or any of it is expected back; see paybacks).

#### Scenario: Draft waiting
- **WHEN** a draft Expense is 25 hours old
- **THEN** "Draft waiting" is raised

#### Scenario: Draft not yet due
- **WHEN** a draft Expense is 20 hours old
- **THEN** no item is raised

#### Scenario: Goods late
- **WHEN** a Bill has been expected for 8 days after paid-on
- **THEN** "Goods late" is raised

#### Scenario: Goods not yet late
- **WHEN** the Bill has been expected for 7 days
- **THEN** no item is raised

#### Scenario: No 3-day Bill missing item
- **WHEN** a Fulfilled Bill has had no document for 4 days and the Expense was paid 4 days ago
- **THEN** no item is raised

#### Scenario: Refund owed
- **WHEN** a Refund has been expected for 11 days
- **THEN** "Refund owed" is raised

#### Scenario: Refund owed on a closed Expense after a Recall
- **WHEN** an Expense closed with its Bill left on its submitted Claim, a partial Refund recorded on that Bill while it was sent, and the Claim is recalled, so the Bill is claimed net of that Refund, which has been expected for 11 days
- **THEN** "Refund owed" is raised for it, as for any other expected Refund

#### Scenario: No Refund owed for a Refund a close kept expected
- **WHEN** an Expense closed with a Refund kept still expected, expected for 11 days
- **THEN** "Refund owed" is not raised (nothing on a closed Expense clears it)

#### Scenario: Mismatch fires at once
- **WHEN** nothing is expected and Bills plus Refunds differ from the Payment
- **THEN** "Mismatch" is raised immediately with the difference

#### Scenario: Claim unpaid
- **WHEN** a Claim has been submitted for 46 days
- **THEN** "Claim unpaid" is raised

#### Scenario: Couldn't read
- **WHEN** a Payment proof has no extracted amount
- **THEN** "Couldn't read" is raised

#### Scenario: Check match
- **WHEN** a Bill has an unconfirmed Check
- **THEN** "Check match" is raised

#### Scenario: Link as payback
- **WHEN** two Claimants hold the same Bill with no link
- **THEN** "Link as payback?" is raised for both

#### Scenario: Link as payback says why no link can be made
- **WHEN** an offer or a yes would be refused
- **THEN** "Link as payback?" says why instead of offering or waiting: "can't link: held by 3", "other side already a Payback", or, for the colleague whose Expense would refuse the yes, "fix your Expense first", or, for the Payback's Claimant whose Expense is a draft or closed, "can't link: your Expense is a draft or closed"

#### Scenario: Paid you back
- **WHEN** the paying Claimant offers the link
- **THEN** the colleague's "Link as payback?" becomes "Paid you back?" with yes and no

#### Scenario: No yes while the payer's Expense is a draft or closed
- **WHEN** the paying Claimant offered the link and their Payback Expense is a draft or closed
- **THEN** the colleague is not asked "Paid you back?": their "Link as payback?" shows waiting, and nothing of the paying Claimant's Expense is shown

#### Scenario: Possible duplicate
- **WHEN** a duplicate-guard warning is open
- **THEN** "Possible duplicate" is raised

#### Scenario: A bill you share was returned
- **WHEN** Dee Dee records her copy of a bill Mickey also holds as returned, and Mickey's copy B-432 is still claimable
- **THEN** Mickey sees "Dee Dee recorded bill B-432 as returned. If your part came back too, record it on your payment." (draft words), and any Notice on his copy (such as "The pick for this bill ended") stays as it was
- **THEN** once Mickey records his copy as returned, or any of it expected back, the item is gone

### Requirement: Items clear when the condition ends
The system SHALL remove an attention item as soon as its condition no longer holds, without a manual dismissal.

#### Scenario: Refund received
- **WHEN** an expected Refund is marked received
- **THEN** its "Refund owed" item disappears

#### Scenario: Description added
- **WHEN** the missing "what for" is filled in
- **THEN** it leaves the "Needs description" item

### Requirement: Ageing in the Claimant's zone
The system SHALL measure every age in a rule in calendar days in the Claimant's time zone, except Draft waiting, which SHALL count hours since the draft was logged (more than 24).

#### Scenario: Zone-based ageing
- **WHEN** a Claimant in Asia/Kolkata has a Bill expected since the paid-on date 8 calendar days ago in that zone
- **THEN** "Goods late" is raised even if fewer than 8 UTC days have elapsed

#### Scenario: Draft waiting counts hours
- **WHEN** a draft was logged at 23:00 yesterday and it is 12:00 today, 13 hours later
- **THEN** no "Draft waiting" is raised, though a calendar day has turned

### Requirement: Needs description grouped
The system SHALL present Expenses without "what for" as one grouped item (for example "3 payments need a description") that opens a single pass to describe them all, and the description MUST be required only before a Bill goes on a Claim.

#### Scenario: Grouped item
- **WHEN** three Expenses lack "what for"
- **THEN** one item "3 payments need a description" is shown

#### Scenario: Not required until claiming
- **WHEN** an Expense lacks "what for" and none of its Bills is being claimed
- **THEN** nothing is blocked

### Requirement: Web Push delivery
The system SHALL deliver the nudge of document-intake and a daily nudge at the Claimant's chosen time as Web Push notifications only when the Claimant has push on, the daily nudge SHALL count only the Claimant's own items and link to the grouped Needs description item, and nothing in the app MUST depend on a notification being seen. The daily nudge is sent at most once a day, as soon as the time has passed in the Claimant's zone (a late run still sends it), and only while the Claimant can still sign in (their newest live session gives the claimant role). Pushes go only to the browsers' push services (FCM, Mozilla, Apple, Windows), each send waits at most a few seconds, a nudge is never retried, and a device the push service refuses as gone or as made with other keys is turned off.

#### Scenario: Daily nudge
- **WHEN** the Claimant's daily time arrives and attention items exist
- **THEN** one push links to the attention list

#### Scenario: Late or repeated run
- **WHEN** the daily job runs after the Claimant's time, or runs again the same day
- **THEN** the Claimant gets one daily nudge that day

#### Scenario: No access
- **WHEN** the Claimant has signed out everywhere, or their sign-in has ended or lost the claimant role
- **THEN** no daily nudge is sent

#### Scenario: Nothing to say
- **WHEN** no attention item exists at the daily time
- **THEN** no push is sent

#### Scenario: Push off
- **WHEN** the Claimant has push off
- **THEN** no push is sent and items still appear in the app

### Requirement: Invoice waiting reminder
The system SHALL raise one invoice reminder, and only one, when an Expense has waited for its Bill for more than 14 days after the paid-on date and any of its live Bills is Fulfilled without a document, while goods still expected on another Bill are raised only as Goods late, and the item SHALL read "Ask <name> for the <vendor> bill" when the Orderer is someone else ("Ask <name> for the bill." when no shop is known, as for a Payback).

#### Scenario: Own order
- **WHEN** an Expense with the Claimant as Orderer, its goods arrived (Fulfilled), has waited 15 days for its Bill
- **THEN** one "Invoice waiting" item is raised

#### Scenario: Colleague ordered
- **WHEN** an Expense ordered by Daisy from Sample Tools, its goods arrived (Fulfilled), has waited 15 days
- **THEN** the item reads "Ask Daisy for the Sample Tools bill"

#### Scenario: Only once
- **WHEN** the reminder has been raised and the Expense still waits
- **THEN** no second reminder is raised

#### Scenario: Not yet due
- **WHEN** an Expense has waited 14 days
- **THEN** no item is raised

#### Scenario: Entry without a bill
- **WHEN** an entry without a bill is 15 days old
- **THEN** no "Invoice waiting" item is raised

#### Scenario: Shop Expense with no document
- **WHEN** a shop Expense whose Bill is Fulfilled has no document 15 days after paid-on
- **THEN** the same "Invoice waiting" item is raised and no other invoice reminder exists

#### Scenario: Split order still waiting
- **WHEN** an online order has two Bills, one with its invoice and one Fulfilled with none, 15 days after paid-on
- **THEN** one "Invoice waiting" item is raised and the Expense stays in Waiting for invoice

#### Scenario: Goods not yet Fulfilled
- **WHEN** an online order's goods are still expected 15 days after paid-on
- **THEN** only "Goods late" is raised, and "Invoice waiting" follows once the goods are Fulfilled without a document

#### Scenario: Split order, one Bill late and one Fulfilled without a document
- **WHEN** an online order has one Bill Fulfilled with no document and one Bill still expected, 15 days after paid-on
- **THEN** both "Goods late" (for the expected Bill) and "Invoice waiting" (for the Expense) are raised

### Requirement: The viewer's own items
The system SHALL show the attention items, the daily nudge and Home's lists for the viewer's own books by default, and SHALL show an admin other Claimants' only on an "Everyone" view the admin chooses.

#### Scenario: Admin's default view
- **WHEN** an admin opens the attention list or Home
- **THEN** only the admin's own items and entries are shown

#### Scenario: Everyone view
- **WHEN** an admin chooses the "Everyone" view
- **THEN** every Claimant's items and entries are shown, each with its Claimant

#### Scenario: Not for a Claimant
- **WHEN** a Claimant who is not an admin asks for the "Everyone" view
- **THEN** only their own items and entries are shown
