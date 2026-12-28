## ADDED Requirements

### Requirement: Payback Expense
The system SHALL record a Payment to a colleague who already paid the vendor as an Expense with the Payback flag set, payee the colleague, vendor the shop or site kept separately, and Orderer the colleague.

#### Scenario: Recording a Payback
- **WHEN** a Claimant pays a colleague ₹900.00 for a Sample Tools order
- **THEN** an Expense exists with payback true, payee the colleague, vendor Sample Tools and Orderer the colleague

#### Scenario: Payee and vendor distinct
- **WHEN** a Payback Expense is viewed
- **THEN** payee and vendor are shown as separate fields

### Requirement: Payback is the Claimant's answer
The system SHALL treat a payment as a Payback only when the Claimant answered "Paying someone back" for that payee (see document-intake), and SHALL expect a Bill of that amount from any vendor, with the vendor filled in from the Bill when it arrives. See bill-matching.

#### Scenario: Vendor from the Bill
- **WHEN** a Bill from Sample Tools is attached to a Payback Expense
- **THEN** the Expense's vendor is Sample Tools

### Requirement: A Bill in a colleague's name
The system SHALL file a Bill in a colleague's name as it is, with no note needed.

#### Scenario: Colleague's name on the Bill
- **WHEN** a Bill on a Payback Expense is in Daisy's name
- **THEN** it is claimed as it is with no note

### Requirement: Offer to link the colleague's Expense
The system SHALL, when the colleague is a Claimant who logged that vendor payment as their own Expense, let the paying Claimant offer to link it, and SHALL ask the colleague to confirm ("Mickey says he paid you back ₹900.00 for Sample Tools: yes / no"). On the colleague's yes it SHALL close the colleague's Expense as "paid back by" the paying Claimant and merge the colleague's copy of the shared Bill into the Payback Expense's Bill, keeping a document only the colleague's copy had. Only the paid-back purchase joins the Payback: the colleague's yes MUST be refused while their Expense holds any other Bill or a Refund. Nothing of the colleague's moves or shows until they say yes; their no clears the offer, and its result shows the colleague nothing of the paying Claimant's. Only the colleague answers; an admin MUST NOT answer for them. The paying Claimant, and no admin for them, MAY withdraw an unanswered offer and MAY offer again after a no. An offer MUST be refused when the colleague's side is a Payback too, once a copy is merged, or while a third Claimant holds a copy. The link is offered by payee: only when the colleague holding the bill is the Claimant linked to the Payback's payee, or the payee is linked to no Claimant; a payee linked to another Claimant refuses the offer and reads "Daisy isn't the one who holds this bill." A yes to a payee linked to no Claimant links that payee to the colleague, said in "This also happens". The colleague MUST NOT be asked a yes that would be refused. Every change a link makes is listed before it is confirmed and in its result: the offer cleared and the retag of the colleague's documents on a yes; that the colleague's Expense counts in their Advance again on an undo.

#### Scenario: Link offered
- **WHEN** the paying Claimant offers the link
- **THEN** nothing of the colleague's changes
- **AND** the colleague is asked "Mickey says he paid you back ₹900.00 for Sample Tools: yes / no"

#### Scenario: Link confirmed
- **WHEN** the colleague says yes
- **THEN** the colleague's Expense is closed as "paid back by" the paying Claimant
- **AND** the Payback Expense holds one copy of the Bill, with a document if either copy had one

#### Scenario: Link declined
- **WHEN** the colleague says no
- **THEN** nothing of theirs changes and the offer is cleared
- **AND** the paying Claimant may offer again

#### Scenario: Offer withdrawn
- **WHEN** the paying Claimant withdraws an offer the colleague has not answered
- **THEN** the offer is cleared and the colleague is no longer asked
- **AND** on Home only the paying Claimant's waiting row offers Withdraw; its preview and its result say the colleague is no longer asked, and its Undo makes the offer again while the offer would be taken, and an Undo refused by then says why and what to do next
- **AND** a Withdraw once the offer is answered, or by anyone but the paying Claimant, is refused with what to do next

#### Scenario: Admin cannot answer
- **WHEN** an admin answers an offer made to another Claimant
- **THEN** the answer is refused

#### Scenario: Three Claimants hold the Bill
- **WHEN** a third Claimant holds a copy of the shared Bill, before or after a link
- **THEN** an offer, and a yes to an earlier offer, are refused

#### Scenario: Other purchases on the colleague's Expense
- **WHEN** the colleague's Expense holds another Bill as well as the shared one
- **THEN** the colleague's yes is refused

#### Scenario: Paid back leaves the colleague's Advance
- **WHEN** the link is confirmed
- **THEN** the colleague's Expense no longer counts against their Advance

#### Scenario: Link not offered
- **WHEN** the colleague has no Claimant link or has no matching Expense
- **THEN** no link is offered

#### Scenario: Never silent
- **WHEN** a link candidate exists
- **THEN** nothing moves until the colleague confirms

### Requirement: Bills from a colleague without a link
The system SHALL accept Bills for a Payback Expense as forwarded invoices that follow normal intake in document-intake.

#### Scenario: Forwarded invoice
- **WHEN** the colleague forwards an invoice and the Claimant uploads it
- **THEN** it is matched and attached to the Payback Expense like any bill

### Requirement: Payback details stay off the form
The system SHALL keep Payback, payee, Orderer and Payment method in the app only, and a Claim form for a Payback Bill MUST show only the invoice date, Bill number, description and amount.

#### Scenario: Form content
- **WHEN** a Claim line comes from a Payback Expense
- **THEN** the form shows date, Bill number, description and amount and none of payee, Orderer or Payment method

### Requirement: Undo of the link
The system SHALL let either Claimant, and no admin for them, undo the link, reopening the colleague's Expense with their copy of the Bill, giving back a document the merge kept and putting `reimb:ready` back on the colleague's documents, until the Payback's Bill is on a submitted Claim, and MUST lock the link from then on until that Claim is recalled. Nothing else the paying Claimant does to their Bill after the link (move, close, cancel, refund, Check) MAY stop the colleague's undo. When the paying Claimant had cancelled their Bill, the colleague's copy is theirs to claim again, and the undo's preview and result say so. The colleague's undo shows them only the changes to their own books; the paying Claimant's audit records the rest.

#### Scenario: Undo before submission
- **WHEN** a link is undone while the Payback's Bill is on no submitted Claim
- **THEN** the colleague's Expense reopens with their copy of the Bill

#### Scenario: Undo blocked
- **WHEN** the Payback's Bill is on a submitted Claim
- **THEN** the undo is refused

#### Scenario: The payer's later changes do not trap the colleague
- **WHEN** the paying Claimant returns their Bill or closes the Payback after the link
- **THEN** the colleague's undo still reopens their Expense

#### Scenario: Claimable again
- **WHEN** the link is undone after the paying Claimant returned their Bill
- **THEN** the preview and result say the colleague's copy is theirs to claim again, and no Check is raised

#### Scenario: Unlocked by recall
- **WHEN** that Claim is recalled to draft
- **THEN** the undo is allowed again

### Requirement: Unlinked shared Bill blocks both Claimants
The system SHALL, when two Claimants hold the same Bill (a duplicate-guard match, or the same file, owner Q10, 13 Dec 2026) and no Payback link exists, unless every holder said a share that fits (see "Several people paid one bill") or an admin picked who claims (see "An admin picks who claims"), block both from claiming it and show both "Link as payback?", and MUST NOT let the first Claimant to claim win. A Bill of a deleted Expense is held by no one (expense-tracking "Deleting an Expense"), and an Expense holding a Bill a colleague has offered to link cannot be deleted.

#### Scenario: Both blocked
- **WHEN** Claimants A and B each hold the same ₹900.00 Bill with no Payback link
- **THEN** neither can add it to a Claim
- **AND** both see "Link as payback?"

#### Scenario: Same file, numbers read differently
- **WHEN** Claimants A and B each hold a Bill with the same file, and the bill numbers were read differently or not at all
- **THEN** neither can add it to a Claim
- **AND** both see "Link as payback?"

#### Scenario: The first copy on a draft does not win
- **WHEN** Claimant A's copy is on a draft Claim and Claimant B's upload of the same file arrives
- **THEN** A's copy is taken off that draft (never off a submitted Claim), and A's "Link as payback?" says so
- **AND** B's result shows nothing of A's

#### Scenario: Add a bill onto a line on a draft, the file another Claimant's
- **WHEN** Claimant B adds a bill to a line on B's draft Claim, and that file or its number is held by Claimant A's Bill
- **THEN** the bill is taken in, never refused: B's line comes off the draft, B's result and B's "Link as payback?" say so
- **AND** A's copy on a draft comes off it too, by file or by number alike, and a draft left with no line is removed
- **AND** when A's copy is on a submitted or reimbursed Claim, B's line stays off any draft and cannot be claimed, naming A as having claimed it, on Ready to file as in the refusal; neither is asked "Link as payback?"
- **AND** an offer A made to link still stands, A's copy on a submitted or reimbursed Claim: B's "Paid you back?" yes links B's copy into A's Payback and closes B's Expense, and A's line on its Claim stays as it was; A is shown nothing about the pair, nothing being A's to do

#### Scenario: Taken off the draft is said once
- **WHEN** a Bill was taken off a draft because the other copy arrived
- **THEN** its "Link as payback?" says so only until the pair is answered (a link, a no, a withdrawn offer, the link's Undo) or comes apart, and never again

#### Scenario: The payer's own file again after a link
- **WHEN** the payer's copy was linked into a colleague's Payback and the payer uploads the same file again
- **THEN** it is refused as the payer's own same file, and the Payback's line stays where it is

#### Scenario: Linking releases the Bill
- **WHEN** the link is confirmed
- **THEN** only the Payback Expense holds the Bill and its Claimant can claim it

#### Scenario: Other Claimant's details hidden
- **WHEN** Claimant A sees the block, before or after offering the link
- **THEN** only "held by" that Claimant is shown, not their Expense, Bill or its state

#### Scenario: This was a Payback
- **WHEN** two Claimants hold the same Bill and neither logged a Payback
- **THEN** both are offered "this was a Payback", which makes their own Expense the Payback

#### Scenario: This was a Payback, undone
- **WHEN** the Claimant who marked their Expense as the Payback undoes it, before offering it or while no offer is open
- **THEN** it is no longer the Payback (its only way back, audited); while it is offered or linked, closed, or while any Bill on it is on a submitted or reimbursed Claim (a sent line never changes), the Undo is refused, saying why

### Requirement: Several people paid one bill
The system SHALL let each holder of a Bill several Claimants hold say "I paid only part of this bill" and enter their share, more than nothing and less than the bill, and SHALL claim each such Bill at its share, remarked "Part of bill ₹6,000.00" on its Claim line, and count it at its share in its Expense's Open amount (owner N18, 15 Dec 2026). The shares of all holders together MUST never be more than the bill: a share that would take them past it is refused, saying how much of the bill is left. Once every holder has said a share and they fit, no holder's copy blocks another's, on a Claim or not, and they are not asked "Link as payback?"; until then all stay blocked as an unlinked shared Bill, and the item names every holder who still has to say their share. With three or more holders and no share said yet, the item invites each to say their share or ask an admin to pick who claims it. A share is said only for a Bill another Claimant holds too: alone it is refused, saying so. Every change of a share is checked against every other live holder's share, whether theirs already fit or not. Saying the same share again changes nothing. With a share said, its line is the share and never more: "paid more than the bill" does not apply (who paid more raises their share within what is left). A Draft Claim line that moves because its share changed is listed before confirming and in the result. "I paid all of it" takes a share back, refused while its Bill is on a Draft Claim and another holder's copy is on a Claim (two Claims would hold the whole bill). A share cannot be set or changed while its Bill is on a submitted or reimbursed Claim, or in a Payback offer or link. The Payback link stays for the case where one person paid it all: a share does not refuse the offer, and once the link is made every share on the bill is cleared, each listed before confirming and in the result, and the payer claims the whole bill. The offer and its yes MUST be refused while the payer's copy is on a submitted or reimbursed Claim at a share (recall it first): a sent line never changes; a payer's sent copy without a share links and its line stays. Paid more than a share leaves the difference as the Expense's Open amount, a Mismatch, never lost (who paid more raises their share within what is left). A share as much as the bill or more counts as the whole bill. Both claims carry the same file. Works for any number of holders. A share is the bill's own part everywhere its Claimant's money is read (a design decision of 22 Dec 2026 under the owner's money rules: never the same money twice, never lose money silently, every automatic change listed): what a line Claimed without a bill already claims of the bill comes off the share, never below ₹0.00, the line remarked "Part of bill ₹6,000.00; ₹3,000.00 claimed earlier without a bill"; filing is stopped past the higher of the Payment and the share. A shared bill moved into or out of an Order, its total corrected, or its share said, changed or cleared moves what its Payment covers by its own part only (the share, or the whole total once the share no longer counts), each change listed; moved onto an entry without a bill, the share goes with it, listed. A partial Refund on it is at most the share less what came back already, and all of that is the return of the rest; a share at or below what already came back on it is refused. A returned shared bill expects the share back; the other holders' copies never change, the result names who else holds the bill, and each of them, while their copy is still claimed or claimable, has an Attention item naming who recorded it as returned and their bill, asking them to record their own part if it came back too (never a Notice: it needs something done; a pick's Notice on that copy stays as it is). An admin's pick that clears the picked copy's share moves what its Payment covers as clearing the share does, listed; one that passes over a copy whose sent lines Claimed without a bill already claim part of it lists that part, as "Don't claim it" does.

#### Scenario: Each claims their own share
- **WHEN** Mickey and Dexter each paid ₹3,000.00 of a ₹6,000.00 bill, both hold its file, and each says their share is ₹3,000.00
- **THEN** each can claim their Bill, each line at ₹3,000.00 remarked "Part of bill ₹6,000.00"

#### Scenario: One share said
- **WHEN** Mickey says his share is ₹2,500.00 and Dexter has said none
- **THEN** neither can claim it; Mickey waits for Dexter, and Dexter is asked to say his share, ₹3,500.00 being left

#### Scenario: Shares past the bill
- **WHEN** Mickey's share is ₹4,000.00 and Dexter says ₹3,000.00 of a ₹6,000.00 bill
- **THEN** Dexter's share is refused, saying ₹2,000.00 is left, and nothing changes

#### Scenario: Three people
- **WHEN** three people each say a share of ₹2,000.00 of a ₹6,000.00 bill
- **THEN** all three can claim their Bill

#### Scenario: Raised past the bill once the shares fit
- **WHEN** Mickey's and Dexter's shares of ₹3,000.00 each fit a ₹6,000.00 bill and Mickey raises his to ₹5,999.00
- **THEN** it is refused, saying ₹3,000.00 is left

#### Scenario: Paid more with a share
- **WHEN** Mickey paid ₹3,500.00 with a reason and his share of the ₹6,000.00 bill is ₹3,000.00
- **THEN** his line is ₹3,000.00, remarked "Part of bill ₹6,000.00"

#### Scenario: A Payback link clears the shares
- **WHEN** Mickey and Dexter each said ₹3,000.00 of a ₹6,000.00 bill, then Mickey offers the Payback link and Dexter says yes
- **THEN** both shares are cleared, each listed, and Mickey claims ₹6,000.00

#### Scenario: A Payback link while the payer's share is sent
- **WHEN** Mickey's copy is on his submitted Claim at his ₹2,500.00 share of a ₹6,000.00 bill and he offers the Payback link, or Dexter says yes to one offered before
- **THEN** it is refused as on a sent claim, and the sent line stays ₹2,500.00

#### Scenario: Paid more than the share
- **WHEN** Mickey paid ₹3,500.00 and his share of the ₹6,000.00 bill is ₹3,000.00
- **THEN** his Expense's Open amount is ₹500.00, a Mismatch

#### Scenario: A share beside a line Claimed without a bill
- **WHEN** Mickey's ₹5,000.00 Order sent ₹1,000.00 with a bill and ₹4,000.00 without one, then his ₹3,000.00 share of a ₹6,000.00 bill joins it
- **THEN** the bill's line is ₹0.00, remarked "Part of bill ₹6,000.00; ₹3,000.00 claimed earlier without a bill", and the ₹5,000.00 is claimed once

#### Scenario: Taken back while the other copy is on a Claim
- **WHEN** Mickey's copy is on his Draft Claim at his share, Dexter's is on a Claim, and Mickey says "I paid all of it"
- **THEN** it is refused as already on a claim, and nothing changes

### Requirement: An admin picks who claims
The system SHALL let an admin, one who holds a copy too (owner E2, 28 Dec 2026), and no holder who is not an admin, pick which holder claims a Bill two or more Claimants hold (owner N19, 15 Dec 2026; two too, owner P9, 22 Dec 2026), for when a holder never answers. Every other holder's copy is passed over: taken off its Draft Claim, never claimed (blocked, naming who claims it), out of every other guard and prompt, and its Claimant is told once by a Notice, "Someone else claims this bill", naming who. The picked copy is no longer blocked by them. The passed-over Notice says when the copy was taken off its Draft Claim. The picked holder is told too, "You claim this bill", naming the admin who picked. A share the picked holder said is cleared by the pick, listed before confirming and in the result, and their Notice says so: they claim the whole bill; a pick MUST be refused while that share is on a submitted or reimbursed Claim. The admin MAY pick again (owner ES15, 28 Dec 2026), until the picked copy or any other is on a submitted or reimbursed Claim, which frees the newly picked copy and passes over the one picked before; a copy passed over already now points at the new pick, and its Claimant is neither told nor listed again (nothing changes for them); the bill stays listed for admins with who claims it while it can be picked again. A pick MUST be refused with one holder (a Payback link leaves none other), once every holder said a share and they fit (nobody is blocked), and while another holder's copy is on a submitted or reimbursed Claim. A pick holds only while the picked copy is live and as it was picked: when it goes (its Expense deleted or closed as a duplicate, the Bill cancelled, merged or its row gone), or its total, bill number or file changes, the pick ends, listed before confirming and in the result; each passed-over copy is held again under the usual rules (shares, a Payback link, or a new pick while two or more hold it), and its Claimant is told by a Notice, "The pick for this bill ended"; the picked holder's "You claim this bill" ends too, replaced by the same Notice and listed like the others. While a pick holds, a share on the picked copy MUST be refused, saying an admin picked them to claim the whole bill; a holder whose copy arrives after the pick is blocked as an unlinked shared Bill whatever share they say, does not block the picked copy, and is told an admin picked who claims it (they may ask an admin to pick again). A change to the picked copy's total, bill number or file while it is on a submitted or reimbursed Claim MUST be refused instead: a sent line never changes. The pick, each passed-over copy and each ended pick are audited in their Claimant's books.

#### Scenario: Admin picks
- **WHEN** Mickey, Dexter and Courage hold one bill and an admin picks Dexter's copy
- **THEN** Dexter can claim it; Mickey and Courage cannot, are told "Someone else claims this bill" naming Dexter, and are no longer asked "Link as payback?"

#### Scenario: A holder cannot pick
- **WHEN** a holder who is not an admin picks
- **THEN** the pick is refused

#### Scenario: An admin who holds a copy picks
- **WHEN** Minnie, an admin, and Dexter hold one bill and Minnie picks either copy, her own included
- **THEN** the pick is made as any admin's, listed before confirming and in the result, and audited with who picked

#### Scenario: Picked again with a third holder passed over
- **WHEN** Mickey, Dexter and Courage hold one bill, an admin picked Mickey's copy, then picks Dexter's
- **THEN** Mickey is passed over and told; Courage's copy is passed over for Dexter's now, with no new Notice, and the pick's lines and "Dues tells" do not name Courage

#### Scenario: Two holders
- **WHEN** Mickey and Dexter hold a ₹6,000.00 bill, Mickey said ₹2,500.00 and Dexter never answers, so both are blocked, and an admin picks Dexter's copy
- **THEN** Dexter claims ₹6,000.00; Mickey cannot, and is told "Someone else claims this bill" naming Dexter

#### Scenario: A pair settled by a Payback link
- **WHEN** Mickey and Dexter linked their copies as a Payback
- **THEN** a pick is refused

#### Scenario: Picked again
- **WHEN** the admin picks Mickey's copy after Dexter's
- **THEN** Mickey can claim it and Dexter's copy is passed over

#### Scenario: Shares already fit
- **WHEN** Mickey, Dexter and Courage each said ₹2,000.00 of a ₹6,000.00 bill and an admin picks
- **THEN** the pick is refused: their shares already add up to no more than the bill, so nobody is blocked

#### Scenario: The picked copy goes
- **WHEN** an admin picked Dexter's copy and Dexter deletes that Expense
- **THEN** the pick ends, listed with the delete; Mickey and Courage hold the bill again under the usual rules, each told "The pick for this bill ended"

#### Scenario: The picked holder had said a share
- **WHEN** Mickey said ₹2,000.00 of a ₹6,000.00 bill that Dexter and Courage also hold, and an admin picks Mickey
- **THEN** Mickey's share is cleared, listed, he claims ₹6,000.00, and his Notice says his share was cleared

#### Scenario: A fourth holder after the pick
- **WHEN** an admin picked Dexter's copy of a ₹6,000.00 bill Mickey and Courage also hold, then Johnny logs the same file and says his share is ₹1,000.00, and Dexter says his is ₹1,000.00
- **THEN** Dexter's share is refused, as an admin picked him to claim the whole bill; Johnny cannot claim it and is told an admin picked who claims it; Dexter claims ₹6,000.00 once

#### Scenario: The picked copy is corrected
- **WHEN** an admin picked Dexter's copy and Dexter corrects its total to ₹600.00
- **THEN** the pick ends, listed with the correction, and Mickey, Courage and Dexter are told "The pick for this bill ended"; had Dexter's copy been on a sent Claim, the correction is refused

### Requirement: Payback is not a duplicate
The system SHALL treat a Payback and the colleague's linked Expense as one purchase, and MUST NOT report them as duplicates of each other. See duplicate-guard.

#### Scenario: Linked pair
- **WHEN** a Payback Expense and the colleague's Expense are linked
- **THEN** no duplicate block or warning is raised between them
