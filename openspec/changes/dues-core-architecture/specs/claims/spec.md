## ADDED Requirements

### Requirement: Claim record
The system SHALL record each Claim with an id, owning Claimant, the one Fund it files, name, status (draft, submitted or reimbursed), latest submitted-on date, reimbursed-on date, total, amount actually received, the snapshot of the Fund's templates it used and the paperless-ngx document of its form. A Claimant SHALL have at most one draft Claim per Fund, so adding a Bill never asks which draft it goes on; submitted and reimbursed Claims of that Fund may stand beside it.

#### Scenario: One draft per Fund
- **WHEN** a Claimant who has a draft Claim of the Makerspace Fund starts another Claim of the Makerspace Fund
- **THEN** no second draft is made: the Bills go on the existing draft
- **AND** a draft Claim of the Fund "Travel grant" may be started beside it

#### Scenario: Owner only
- **WHEN** a Claimant lists Claims
- **THEN** only their own Claims are returned

### Requirement: Claim eligibility of Bills
The system SHALL allow only ready Bills on a Claim and MUST block a Bill that matches a Ledger line, that has an open Check, that is held by two Claimants with no Payback link, or whose Expense has no "what for" until it is filled in. A Claim line is always exactly one Fulfilled Bill at its claimable amount, exact in paise: its amount (its Claimant's share when they paid only part of it, remarked "Part of bill ₹6,000.00"; see paybacks "Several people paid one bill") less the partial Refunds on it claimed net, with the remark "₹200.00 refunded" when there are any (see expense-tracking "Partial Refund on a delivered Bill"), or more when it was paid more (see expense-tracking "Paid more than the bill"), remarked "Bill ₹300.00; paid ₹350.00: <reason>" after the line's own remark. A Bill on a submitted Claim stays claimed at what it was sent for while that Claim stands, whatever its Expense does after; once the Claim is recalled it is claimed as its Expense then stands. A Draft Claim line that moves because what a Bill was paid more moved (a corrected Payment, a Bill joining or leaving its Expense, or its Claim recalled, from what it was sent at), or because its share changed, is listed before confirming and in the result. A line claimed at a share is never more than the share. A no-bill Bill is ready without a document and can be claimed.

#### Scenario: Not ready
- **WHEN** a Claimant adds an expected Bill to a Claim
- **THEN** the system refuses

#### Scenario: Open Check
- **WHEN** a Bill has an open Check (see bill-matching)
- **THEN** it cannot be added until the Check is confirmed or the Bill moved

#### Scenario: Ledger match
- **WHEN** a Bill matches a Ledger line (see duplicate-guard)
- **THEN** it cannot be added

#### Scenario: Unlinked shared Bill
- **WHEN** a Bill is held by two Claimants with no Payback link (see paybacks)
- **THEN** it cannot be added by either Claimant

#### Scenario: Missing what for
- **WHEN** a Bill's Expense has no "what for"
- **THEN** the system shows an inline field and the Bill can be added once it is filled

#### Scenario: No-bill Bill is claimable
- **WHEN** a ready no-bill Bill of ₹60.00 is added to a Claim
- **THEN** it is accepted although it has no document

#### Scenario: Exact line amount
- **WHEN** a Bill of ₹1,180.25 is added
- **THEN** its Claim line is ₹1,180.25 in paise precision

#### Scenario: Line net of a partial Refund
- **WHEN** a Bill printed ₹1,000.00 with a partial Refund of ₹200.00 claimed net is added
- **THEN** its Claim line is ₹800.00 with remark "₹200.00 refunded"

#### Scenario: Line filed in full
- **WHEN** the same Bill's partial Refund is claimed in full
- **THEN** its Claim line is ₹1,000.00 with no refund remark

#### Scenario: Line paid more than the bill
- **WHEN** a ₹300.00 bill paid ₹350.00, with the reason "Driver charged a night fare" saved, is added
- **THEN** its Claim line is ₹350.00 with remark "Bill ₹300.00; paid ₹350.00: Driver charged a night fare"

#### Scenario: Sent paid more stays as sent
- **WHEN** that Bill is on a submitted Claim and a ₹50.00 Bill is moved onto its Expense, or the Bill is returned
- **THEN** its Claim line stays ₹350.00, a return expects a ₹350.00 Refund, the Reimbursement records it at ₹350.00, and the moved ₹50.00 Bill is not filed (the same money twice)

#### Scenario: Line for a Refund short
- **WHEN** the no-bill Bill from "Claim the difference" of ₹20.00 is added
- **THEN** its Claim line is ₹20.00 with remark "Refund short by ₹20.00"

### Requirement: Building a draft Claim
The system SHALL create a draft Claim from the Bills a Claimant selects, with all ready Bills selected by default, and SHALL run the duplicate check across all Claimants when Bills are added. Each Fund MUST file as its own Claim, with its own total and its own "File" in Ready to file, and Purposes MUST be breakdown groups inside that Fund's Claim. Review MUST happen at filing time in one sitting: the Claimant reviews every ready-to-file Bill, then the filled form and the mail breakdown.

#### Scenario: Default selection
- **WHEN** a Claimant starts a Claim with three ready Bills
- **THEN** all three are selected

#### Scenario: One Claim per Fund
- **WHEN** a Claimant has ready Bills in the Makerspace Fund and ready Bills in the Fund "Travel grant"
- **THEN** each Fund files as its own Claim with its own total and its own "File" in Ready to file
- **AND** the two never share a Claim

#### Scenario: Purposes group inside a Fund's Claim
- **WHEN** a Fund's ready Bills sit under Purposes "Robotics club" and "O-week" and under no Purpose
- **THEN** they file as one Claim whose lines are grouped by those Purposes, with the no-Purpose lines together and first, under no heading

#### Scenario: One sitting
- **WHEN** a Claimant starts filing
- **THEN** they review all ready-to-file Bills first, then the filled form and the mail breakdown

#### Scenario: Duplicate check on add
- **WHEN** a Bill is added to a draft Claim
- **THEN** the duplicate check runs across all Claimants

#### Scenario: Expense moved while its Bill is on a draft
- **WHEN** an Expense moves to a Purpose in another Fund while its Bill is on a draft Claim of the first Fund
- **THEN** the Bill is taken off that draft and put on the draft Claim of its new Fund

#### Scenario: Bill moved to another Fund while on a draft
- **WHEN** a Bill on the Makerspace draft is moved to an Expense in the Fund "Travel grant"
- **THEN** the Bill is taken off that draft and put on the "Travel grant" draft Claim, made if it has none, and the duplicate check runs as it goes on

#### Scenario: Moved to another Fund with an open Check
- **WHEN** a Bill on the Makerspace draft whose Check is still open is moved, or its Expense is moved, into the Fund "Travel grant"
- **THEN** the Bill moves and is taken off the Makerspace draft, but joins no draft of "Travel grant" while its Check is open
- **AND** the result names both as the action's events: the Bill taken off its draft, and the draft removed if it held no other Bill

#### Scenario: Move inside the same Fund
- **WHEN** an Expense moves to another Purpose of the same Fund while its Bill is on a draft Claim
- **THEN** the Bill stays on that Claim and moves to the new Purpose's group

### Requirement: A draft Claim exists only while it holds a Bill
The system SHALL create a Fund's draft Claim when the first Bill of that Fund is added to a Claim, and SHALL remove the draft in the same action whenever its last Bill leaves it, by any path (removed, returned, closed, moved or detached off it, or its Expense moved to another Fund or left without a "what for"). The removal SHALL be recorded in the audit log and named in the action's result (see platform-foundations "Automatic changes are shown"). No draft Claim MUST ever be left without a Bill.

#### Scenario: First Bill creates the draft
- **WHEN** a Claimant adds a ready Bill of the Makerspace Fund and the Fund has no draft Claim
- **THEN** a draft Claim of the Makerspace Fund is created holding that Bill

#### Scenario: Last Bill removed
- **WHEN** a Claimant removes B-431, the only Bill on the Makerspace draft
- **THEN** B-431 is ready again and the draft is removed in the same action
- **AND** the result says the draft had no Bills left and is gone

#### Scenario: Last Bill leaves by another path
- **WHEN** the only Bill on a draft is returned, or its Expense is closed or moved to another Fund
- **THEN** the draft is removed in the same action, and the result names it

#### Scenario: Other Bills keep the draft
- **WHEN** one of two Bills on a draft leaves it
- **THEN** the draft stays, holding the other Bill

### Requirement: Draft edits only
The system SHALL allow Bills to be added to or removed from a Claim only while it is a draft, and a Bill removed from a draft MUST return to ready. The system SHALL let a Claimant discard a draft Claim: every Bill on it returns to ready and the draft is gone; the audit log keeps that it existed.

#### Scenario: Remove from draft
- **WHEN** a Bill is removed from a draft Claim
- **THEN** its status becomes ready and it no longer records the Claim

#### Scenario: Discard draft
- **WHEN** a Claimant discards a draft Claim holding two Bills
- **THEN** both Bills are ready again and the draft is gone

#### Scenario: Submitted Claim
- **WHEN** a Claimant adds a Bill to a submitted Claim
- **THEN** the system refuses

### Requirement: Total rounded up
The system SHALL compute a Claim's total as the sum of its Claim lines rounded up to whole rupees, for every Fund and not as a Fund setting, SHALL keep Claim lines at exact paise, SHALL store both on the Claim, and MUST NOT track the rounding difference anywhere else.

#### Scenario: Round up
- **WHEN** Claim lines sum to ₹2,360.25
- **THEN** the total is ₹2,361.00

#### Scenario: Already whole
- **WHEN** Claim lines sum to ₹2,360.00
- **THEN** the total is ₹2,360.00

#### Scenario: One paisa over
- **WHEN** Claim lines sum to ₹2,360.01
- **THEN** the total is ₹2,361.00

#### Scenario: Lines unchanged
- **WHEN** the total is rounded up
- **THEN** each Claim line keeps its exact paise amount

#### Scenario: Every Fund
- **WHEN** a Claim of a Fund other than Makerspace has lines summing to ₹410.40
- **THEN** its total is ₹411.00

### Requirement: Funds define how a Claim is made
The system SHALL give each Fund a name; a mail builder (To, CC, subject, body), where each Fund keeps its own To and CC and a Claimant's personal version of the Fund can change them, with the variables {claimant}, {claim_name}, {total}, {total_in_words}, {bill_count}, {date_range}, {purpose} and {breakdown}; notes shown only to Dues users and MUST NOT be put in the mail or the form; a form template (a Word file with placeholders, from which the PDF is made, stored in Dues as a file); a file-name pattern; a claim-name pattern such as {Month}{n}; a "What for?" hint shown as grey example text on the upload prompt; and an Archive that hides the Fund from the prompt while its history is kept and that the Fund's creator or an admin can undo (unarchive), with the same rights as archiving. Makerspace SHALL be a Fund like any other, first by default, with its template starting as today's Contingency Reimbursement Form. No budget or cap exists for a Fund for now.

#### Scenario: Own recipients
- **WHEN** two Funds have different To and CC
- **THEN** a Claim of each uses its own Fund's To and CC, and a Claimant's personal version of a Fund can change them for that Claimant only

#### Scenario: Fund fields
- **WHEN** a Claimant opens a Fund in Settings → Funds
- **THEN** they can edit its name, mail, notes, form template, file-name pattern, claim-name pattern and "What for?" hint, and archive it

#### Scenario: Notes stay inside Dues
- **WHEN** a Fund has notes and a Claim of that Fund is built
- **THEN** the notes appear in neither the mail nor the form

#### Scenario: Makerspace is a Fund
- **WHEN** a Claimant signs in for the first time
- **THEN** Makerspace exists as a Fund, first in their order, with its template starting as today's Contingency Reimbursement Form

#### Scenario: Archive
- **WHEN** a Fund is archived
- **THEN** it is no longer offered on the upload prompt and its filed Claims stay

#### Scenario: Unarchive
- **WHEN** the Fund's creator or an admin unarchives an archived Fund
- **THEN** it is offered on the upload prompt again

#### Scenario: Unarchive refused
- **WHEN** a Claimant who is neither the Fund's creator nor an admin tries to unarchive a team Fund
- **THEN** the system refuses

#### Scenario: Claim name from the Fund's pattern
- **WHEN** a Claim of a Fund whose claim-name pattern is {Month}{n} is built in September as that Claimant's first Claim that month
- **THEN** its name follows that pattern (see "Claim naming")

### Requirement: The mail holds only what the Fund's template puts there
The system SHALL fill the mail's To, CC, subject and body from the Fund's mail builder and MUST NOT add anything to the subject or body that the template does not put there (the Purpose name is not added to the subject by itself). The Claimant SHALL see the mail draft and be able to edit it before it is made. Dues never sends it.

#### Scenario: Variables filled
- **WHEN** the body is "Claim {claim_name}: {bill_count} bills, {total} ({total_in_words})" and the Claim has 3 Bills totalling ₹2,361.00
- **THEN** the body reads with that Claim's name, 3, ₹2,361.00 and the total in words

#### Scenario: Nothing extra in the subject
- **WHEN** the Fund's subject template does not contain {purpose} and the Claim has the Purpose "O-week"
- **THEN** the subject does not mention "O-week"

#### Scenario: Breakdown
- **WHEN** the body contains {breakdown}
- **THEN** it has one line per run of form rows of one Purpose, numbered by the form's S.No and with no amounts, lines apart by a blank line: "Bills 3–4 – Servo, Wheels – for Robotics club."; each line of no Purpose is its own line, "Bill 1 – Solder." (owner H9, as the filed mails)

#### Scenario: Date range
- **WHEN** the body contains {date_range} and the Claim's Bills are dated 3 and 28 November 2026
- **THEN** it reads "3–28 Nov 2026"; across months "28 Oct – 3 Nov 2026", across years "28 Dec 2026 – 3 Jan 2027", and one date alone when all are the same day

#### Scenario: Date range of No bills
- **WHEN** the body contains {date_range} and no line of the Claim has a Bill date (every line a No bill)
- **THEN** it is the range of those lines' Payment dates; with none of those either it is empty, and an empty variable takes one space with it ("Claim {date_range} for" reads "Claim for")

#### Scenario: Several Purposes
- **WHEN** the subject contains {purpose} and the Claim has lines of "Robotics club" and then "O-week"
- **THEN** it reads "Robotics club, O-week"

#### Scenario: No-bill line in the breakdown
- **WHEN** the body contains {breakdown} and a line comes from a no-bill Bill
- **THEN** that line is marked "no bill": "Bill 1 – Auto to hardware market (no bill)."

#### Scenario: Unknown variable at filing
- **WHEN** the Fund's subject or body holds a variable Dues does not fill, such as the typo {claimnt}, and the Claimant makes the files
- **THEN** the files are made; the mail prints {claimnt} as typed, the rest filled; the claim page marks it where it stands and says under the mail "Not a variable: {claimnt}. Fix it in Settings, in the fund's claim mail."; Copy copies it as typed (owner Q14)

#### Scenario: Edit before it is made
- **WHEN** the Claimant changes a word in the draft body
- **THEN** the draft that is made carries the change and the Fund's template is unchanged

### Requirement: Preview of the form and the mail
The system SHALL show on the Funds page the form and the mail side by side, filled from a sample claim, with a switch "Use my last claim", and SHALL show the same preview of the draft at filing.

#### Scenario: Sample claim
- **WHEN** a Claimant opens a Fund's preview
- **THEN** the form and the mail are shown side by side, filled from a sample claim

#### Scenario: Use my last claim
- **WHEN** the Claimant switches on "Use my last claim"
- **THEN** the preview is filled from their last Claim of that Fund, under the name "Make the files" would give it now

### Requirement: Personal versions and the snapshot
The system SHALL let any Claimant make "my version" of a Fund's mail, form, file-name pattern or "What for?" hint, which overrides the team version only for them and can be undone with "Reset to team version"; SHALL show one line, "Team version updated. Compare", when the team version changes under a personal version, which "Keep mine" acknowledges; and SHALL keep with each filed Claim a snapshot of the template version it used, which later edits MUST NOT change. Who edits the team version is in identity-access.

#### Scenario: My version
- **WHEN** a Claimant edits the mail of a team Fund as "my version"
- **THEN** their Claims use their version and other Claimants still use the team version

#### Scenario: Reset
- **WHEN** the Claimant taps "Reset to team version"
- **THEN** their Claims use the team version again

#### Scenario: Team version changed
- **WHEN** an admin edits the team mail while a Claimant has a personal version
- **THEN** that Claimant sees "Team version updated. Compare"

#### Scenario: Keep mine
- **WHEN** a Claimant who sees "Team version updated. Compare" chooses "Keep mine"
- **THEN** the line is acknowledged and their personal version stays

#### Scenario: Snapshot keeps past Claims
- **WHEN** a Fund's mail template is edited after a Claim was filed
- **THEN** the filed Claim still shows the version it used

#### Scenario: The copy is taken when the files are made
- **WHEN** a Claimant makes a draft Claim's files
- **THEN** the Claim keeps a copy of the effective mail and form templates (the Fund's or the Claimant's own version) those files were made with, the form named by its stored file, or as the built-in form, with the SHA-256 of the exact bytes filled, and anything that later shows that Claim's form or mail uses the copy, never the live template
- **AND** a stored form file is never changed or deleted, so the copy's form always names the bytes it was made with

#### Scenario: A draft's copy follows its newest files
- **WHEN** a Claimant makes a draft Claim's files again after a template edit
- **THEN** the copy is replaced by the templates of the new files; once the Claim is sent its copy never changes, until it is recalled and its files made again

#### Scenario: The first-sent copy is kept through a recall
- **WHEN** a sent Claim is recalled, its files made again after a template edit, and it is sent again
- **THEN** its copy is the new files' templates, and the first-sent copy (the copy as it stood when the Claim was first sent) is unchanged; a Claim never sent has none
- **AND** nothing shows the first-sent copy yet: it is stored only

### Requirement: Form and PDF generation
The system SHALL fill the Fund's form template from the Claimant profile and the Claim lines (a no-bill line is one line with its text, amount and remark in the remarks column), and any approver names the form prints are part of the template text, not profile data, grouped by Purpose with lines of no Purpose together and first (no heading, so they never read as part of a Purpose), with the rounded total and the amount in words, SHALL render it to PDF with Gotenberg from that template, and for Makerspace the output MUST match the university's current form.

#### Scenario: Form content
- **WHEN** a draft Claim has lines under Purposes "Robotics club" and "O-week"
- **THEN** the form lists the lines grouped by those Purposes
- **AND** shows the rounded total and the amount in words

#### Scenario: Profile data used
- **WHEN** the form is produced
- **THEN** it carries the Claimant's full name, employee code and designation

#### Scenario: No-bill line on the form
- **WHEN** a Claim holds a no-bill Bill "Auto to hardware market" of ₹60.00 with remark "No bill (cash)"
- **THEN** the form has one line with that text, amount and remark

#### Scenario: Invoice data only
- **WHEN** a line comes from a Payback Expense
- **THEN** no Payback information appears (see paybacks)

### Requirement: Submission package
The system SHALL assemble a package of the form PDF, the Bill files and a mail built from the Fund's mail template (To, CC, subject, body), SHALL store the form as a Claim form document, and MUST NOT send the mail or submit anything without the Claimant.

#### Scenario: Package contents
- **WHEN** the package is built
- **THEN** it contains the form PDF, every Bill file (a no-bill line has none), and a mail whose To, CC, subject and body come from the Fund's mail template

#### Scenario: Form stored
- **WHEN** the form PDF is produced
- **THEN** it is stored as a document of type Claim form and no tag or Claim field is written yet

### Requirement: Original files in the package
The system SHALL put the original files in the claim mail and the package, untouched: the PDF or image as shared, never a copy with reading boxes. The one exception is attachment sizing: a mail over its target may carry smaller copies of some files, each listed in the filing review, while the originals in paperless stay untouched.

#### Scenario: Original attached
- **WHEN** a Bill's file was shared as a photo and has reading boxes in Dues
- **THEN** the mail carries the photo as shared, without the boxes

### Requirement: Mail attachments fit Gmail's limit
The system SHALL target about 18 MB of raw files per mail, because base64 in mail lines adds about 37% (18 MB becomes about 24.6 MB) and Gmail's 25 MB limit applies to the encoded mail. If the files are over, the system SHALL shrink the largest images first, then scanned PDFs (a PDF with no text layer), until they fit, MUST leave text PDFs alone (a PDF not known to be scanned is one), MUST list every shrunk file in the filing review (for example "3 photos made smaller to fit 25 MB"), and MUST NOT change the originals in paperless. A scanned PDF SHALL be shrunk by rendering its pages as JPEGs at 150 dpi and rebuilding the PDF, and a copy MUST be kept only when smaller. If the files are still too big, the system MUST NOT split the Claim (one mail per form, owner Q21) and SHALL refuse, naming the largest file: "Still over 25 MB after making files smaller: remove or replace the largest file". The limit is to be confirmed with one real draft of about 22 MB.

#### Scenario: Under the target
- **WHEN** a Claim's files total 12 MB
- **THEN** nothing is shrunk

#### Scenario: Shrink images first
- **WHEN** a Claim's files total 24 MB with large photos and a scanned PDF
- **THEN** the largest photos are shrunk first, then scanned PDFs if still over, until about 18 MB or less
- **AND** the filing review says, for example, "3 photos made smaller to fit 25 MB"

#### Scenario: Text PDFs untouched
- **WHEN** a text PDF is among the files and the Claim is over the target
- **THEN** that PDF is not shrunk

#### Scenario: Originals unchanged
- **WHEN** files are shrunk for a mail
- **THEN** the originals in paperless are unchanged

#### Scenario: Still too big
- **WHEN** the files are still over the target after shrinking
- **THEN** Dues refuses with "Still over 25 MB after making files smaller: remove or replace the largest file", naming it, and offers no split

#### Scenario: Shrinking stops once the files fit
- **WHEN** shrinking the largest photo brings the files to the target or under
- **THEN** no other file is shrunk

#### Scenario: A file that cannot be made smaller
- **WHEN** a file's smaller copy cannot be made, or is no smaller than the file
- **THEN** the mail carries the original and the filing review does not list it

### Requirement: File names from the Fund's pattern
The system SHALL name each Bill's file that has one in the package from the Fund's file-name pattern with the variables {purpose}, {what}, {vendor}, {person}, {n} and {kind}, where {what} is the Bill's description (which defaults to the Expense's "what for") and {kind} is "Invoice", "Bill", or "Payment" for a payment proof used as the Bill; SHALL drop an empty part with its separator; SHALL add {n} only when two names in one Claim would clash, in one numbering style; SHALL show every file name on the claim page and let the Claimant edit it for that one file while the Claim is being prepared; and MUST keep an edited name with its Bill. The Makerspace default is "{purpose} - {what} {kind}".

#### Scenario: Makerspace default with no Purpose
- **WHEN** an Invoice for the Expense "Solder" has no Purpose
- **THEN** its file is named "Solder Invoice"

#### Scenario: Makerspace default with a Purpose
- **WHEN** an Invoice for "Acrylic Beads" sits under the Purpose "Club"
- **THEN** its file is named "Club - Acrylic Beads Invoice"

#### Scenario: Payment proof as the Bill
- **WHEN** a payment proof is used as the Bill for "Solder"
- **THEN** its file is named "Solder Payment"

#### Scenario: Clash
- **WHEN** two Bills in one Claim would both be named "Solder Invoice"
- **THEN** a number is added to each, in one numbering style

#### Scenario: No-bill line has no name
- **WHEN** a Claim holds a no-bill Bill
- **THEN** no attachment and no file name exist for it

#### Scenario: Edited name kept
- **WHEN** the Claimant edits one file's name at the filing review
- **THEN** that name is used for that file and kept

#### Scenario: Edited names clash
- **WHEN** the Claimant edits two file names at the filing review to "Club Kit" and "club kit", or to "Café" typed in two Unicode forms
- **THEN** the package is not built, the case and Unicode form being ignored, and both lines are named so the Claimant can fix one

#### Scenario: Unknown variable in the file-name pattern
- **WHEN** the Fund's file-name pattern holds a variable Dues does not fill, such as {whatt}
- **THEN** "Make the files" is refused and nothing is named: "The Makerspace fund's file names use {whatt}, which Dues doesn't fill. Ask the person who added the Makerspace fund, or an admin, to fix its file names." The form's words ("can't be filled as it is") are kept for a Word form that can't be filled

#### Scenario: Names the package keeps
- **WHEN** a name, edited or generated, ends in .pdf, .jpg, .jpeg, .png, .webp, .heic or .gif, or is the form's own name (as the zip names it) or "mail"
- **THEN** the extension is dropped from the name, the file type's own extension being added to the file, and listed with what was typed when edited
- **AND** a generated form name or "mail" is numbered, an edited one refuses the build naming its line

#### Scenario: Edited name made safe is shown
- **WHEN** the Claimant edits a file's name to "Solder: flux" and making it safe gives "Solder flux"
- **THEN** the filing review shows the name as typed and the name used

### Requirement: Dues never sends mail
The system MUST NOT send mail by itself, in any scenario, by any path. It SHALL only prepare a Gmail draft or give the Claimant files, and the Claimant sends.

#### Scenario: Gmail draft
- **WHEN** the package is complete and the Gmail compose scope is granted
- **THEN** a Gmail draft exists with the form PDF and Bill files attached and the body from the Fund's mail template
- **AND** nothing is sent

#### Scenario: Zip fallback
- **WHEN** a Gmail draft is not available
- **THEN** the Claimant downloads a zip holding the form PDF, named as the owner's past filings are (a month's Claim 2026/December1, "December 1" or "December-1": "December_Reimbursement_Form-1.pdf"; an event's 2026/Monstropolis Expo26 or 2026/Duckburg trip: "Monstropolis_Expo26_Reimbursement_Form.pdf", "Duckburg_trip_Reimbursement_Form.pdf"; the .eml attaches it under the same name), each Bill's file under its file name with its extension, and "mail.txt" with To, CC, Subject and the body (left out when the Fund has no mail), and a "copy body" button copies the body
- **AND** a Bill's file that is missing refuses the zip, naming its line
- **AND** the app sends nothing

#### Scenario: Gmail blocked
- **WHEN** Gmail is blocked
- **THEN** the Claimant gets an .eml file, an unsent draft with To, Cc, Subject and body and the form and each Bill's file attached under the same names as in the zip, and sends it themselves
- **AND** a Fund with no mail template, or a missing Bill file, refuses the .eml

#### Scenario: No send path
- **WHEN** any step of building, drafting or downloading a Claim completes
- **THEN** no mail has left the system by Dues

#### Scenario: Later Claude Code path
- **WHEN** the Claimant's own Claude Code prepares a draft through its Gmail connector (a later path, not part of this change)
- **THEN** it is still only a draft

### Requirement: "Sent it?" marks submitted
The system SHALL, after the draft or download, ask "Sent it?", and a yes SHALL mark the Claim submitted as in Submitting a Claim.

#### Scenario: Yes
- **WHEN** the Claimant answers yes
- **THEN** the Claim is submitted

#### Scenario: Not yet
- **WHEN** the Claimant does not answer yes
- **THEN** the Claim stays a draft

### Requirement: Claim naming
The system SHALL assign a Claim its name when its submission package is built, as the build year and month name plus the sequence among the names that Claimant was ever given that month (for example 2026/November1) following the Fund's claim-name pattern, the month being taken in the Claimant's time zone, because the Fund's mail can carry it as {claim_name}. If the package is rebuilt in a later month before the Claim is marked submitted, the system SHALL rename it for that month and rebuild the package. Once the Claim is marked submitted its name MUST never change, including after a recall. A name once given MUST never be given to another of that Claimant's Claims, whatever removed the Claim that held it (discarded, its last Bill gone, or its draft removed on a recall), because a built package may have been mailed under it. A Claim without a built package MUST show only "Draft".

#### Scenario: First of the month
- **WHEN** a Claimant builds the package of their first Claim in November
- **THEN** its name is 2026/November1

#### Scenario: Second of the month
- **WHEN** the same Claimant builds the package of another Claim in November
- **THEN** its name is 2026/November2

#### Scenario: Sequence per Claimant
- **WHEN** a different Claimant builds the package of their first Claim in November
- **THEN** its name is 2026/November1

#### Scenario: Rebuilt in a later month
- **WHEN** a Claim's package was built on 30 November as 2026/November2 and is rebuilt on 2 December before being marked submitted
- **THEN** it is renamed 2026/December1 and the package is rebuilt with the new name

#### Scenario: Name fixed at submission
- **WHEN** a Claim named 2026/November2 is marked submitted in December
- **THEN** its name stays 2026/November2

#### Scenario: Draft unnamed
- **WHEN** a Claim is a draft whose package was never built
- **THEN** it is shown as "Draft"

#### Scenario: A name is never given again
- **WHEN** 2026/November1 is submitted, a draft of the same Fund is built as 2026/November2, and recalling 2026/November1 takes in that draft's Bills and removes it
- **THEN** the Claimant's next Claim built in November is 2026/November3

#### Scenario: Name of a removed Claim
- **WHEN** 2026/November1 is submitted, recalled, and then discarded or emptied of its last Bill, so its draft goes
- **THEN** the Claimant's next Claim built in November is 2026/November2, never 2026/November1

### Requirement: Submitting a Claim
The system SHALL move a draft Claim to submitted when the Claimant marks it submitted after sending, recording the submission date and, in one paperless call, setting the Claim field and tag `reimb:claimed` on the Bills' documents and the Claim form document, and the Bills MUST be claimed.

#### Scenario: Marking submitted
- **WHEN** the Claimant marks a draft Claim submitted
- **THEN** its status is submitted with the submitted-on date and its Bills are claimed

#### Scenario: Empty Claim
- **WHEN** a draft Claim has no Claim lines
- **THEN** it cannot be submitted

#### Scenario: Never the same money twice
- **WHEN** a draft Claim's lines would take an Expense's claims (its lines on sent Claims and on this one) above the higher of its Payment and its own Bills (every Bill but a line claimed without a bill)
- **THEN** it is not submitted, refused with the plain reason "over_payment" naming the Expense and its Bills on this Claim, and nothing changes (owner money rule: never claim the same money twice; the last safety net behind lowering such a line)

#### Scenario: The form sent is the form made
- **WHEN** a draft Claim's form was made (its lines' digest attached with it) and a line changed since by any path, as a ₹870.00 line claimed without a bill lowered automatically when an invoice was read again
- **THEN** it is not submitted, refused "stale_form", and nothing changes; once the form is made again from the lines as they are, it is submitted

#### Scenario: The files mailed are the files sent
- **WHEN** one tab made and mailed the files, a line changed, and another tab made the files again, and the first tab says it sent its files
- **THEN** it is not submitted, refused "stale_form" (its files are not the form made last), and nothing changes; the second tab's files send it. A line's file chosen anew (another document, or a newer file of it) or its Purpose's name changing counts as a line changed

#### Scenario: Not ready to file when it would claim twice
- **WHEN** ₹3,000.00 and ₹2,000.00 claimed without a bill of a ₹5,000.00 Order are on a sent Claim and the ₹2,000.00 invoice arrives
- **THEN** that invoice's Bill is not ready to file, with the reason "over_payment" naming it and its Expense, so it never reaches a Draft, and the Draft's other lines still file

#### Scenario: A cancelled Bill leaves its Draft
- **WHEN** a Bill on a Draft Claim is cancelled or used up by any path (a close, a return, an invoice, a Reading, an Undo)
- **THEN** it comes off the Draft first (the Draft goes with its last line), and a Draft never counts a cancelled line

### Requirement: Recall
The system SHALL let a Claimant recall a submitted Claim to draft for editing and resending, a recalled Claim MUST keep its name, its documents MUST go back to `reimb:ready` keeping the Claim field, and resubmitting SHALL update the submitted-on date to the latest submission.

#### Scenario: Name kept
- **WHEN** Claim 2026/November1 is recalled and resubmitted
- **THEN** its name is still 2026/November1
- **AND** submitted-on is the date of the resubmission

#### Scenario: Recalled back to draft
- **WHEN** a submitted Claim is recalled
- **THEN** its status is draft and its Bills can be added or removed

#### Scenario: Reimbursed Claim
- **WHEN** a Claimant recalls a reimbursed Claim
- **THEN** the system refuses

#### Scenario: A Bill left on it is cancelled
- **WHEN** a submitted Claim holding B-432, left on it when its Expense closed (Leave on Claim), is recalled
- **THEN** B-432 comes off the Claim and is cancelled, and its document loses `reimb:claimed` as the close that left it would have retagged it
- **AND** if that close kept another Bill, so the Expense is still open, what B-432 covered is written off with that close's reason, never more than the Open amount then shows: a gap a correction made since stays a mismatch (expense-tracking "Keep it, then a gap reopens")
- **AND** the confirm step lists all of that before anything changes (platform-foundations "Automatic changes are shown")

#### Scenario: Returned Bill stays cancelled
- **WHEN** a Bill returned before submission was cancelled and the Claim is recalled
- **THEN** that Bill cannot return to the Claim (see expense-tracking)

#### Scenario: A Bill returned after submission comes off
- **WHEN** a submitted Claim of ₹400.00 and ₹600.00 lines is recalled after the ₹600.00 Bill was returned
- **THEN** the returned Bill comes off the Claim, as its expected Refund covers it, and the Claim resubmitted totals ₹400.00

#### Scenario: A partial Refund recorded while sent refiles net
- **WHEN** a submitted Claim holding a No bill of ₹1,000.00 with a partial Refund of ₹200.00 recorded while it was sent is recalled
- **THEN** the Refund is claimed net from then on and expected until received, and the line reads ₹800.00 with remark "No bill (cash); ₹200.00 refunded" (two remarks on one line are joined with "; ", owner K5)
- **AND** a partial Refund the Claimant chose to claim in full before submitting stays claimed in full

### Requirement: Reimbursement completes a Claim
The system SHALL, when the Claimant marks a submitted Claim reimbursed with the amount actually received (default: the Claim total), move its Bills to reimbursed, append its Claim lines to the Ledger, re-tag the documents `reimb:reimbursed` and record the reimbursed-on date, and a Reimbursement SHALL pay the Claim in full as one credit.

#### Scenario: Marking reimbursed
- **WHEN** a submitted Claim is marked reimbursed
- **THEN** its Bills become reimbursed
- **AND** its Claim lines are appended to the Ledger
- **AND** its documents are tagged `reimb:reimbursed`

#### Scenario: Amount received recorded
- **WHEN** a Claim of total ₹2,361.00 is marked reimbursed with ₹2,361.00 received
- **THEN** the amount received is stored and, for a Fund with an Advance on, that Fund's Advance left rises by it (see expense-tracking)

#### Scenario: Draft cannot be reimbursed
- **WHEN** a draft Claim is marked reimbursed
- **THEN** the system refuses

#### Scenario: Expense settles
- **WHEN** this completes the last unreimbursed Bill of a fully covered Expense
- **THEN** the Expense becomes settled (see expense-tracking)

### Requirement: Local copies of a Claim
The system SHALL offer a download of a Claim's form and Bills so that Claimants never need a shared folder.

#### Scenario: Download
- **WHEN** a Claimant downloads a Claim
- **THEN** the form PDF and the Bill files are delivered as attachments
