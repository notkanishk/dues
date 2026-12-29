## ADDED Requirements

### Requirement: Candidate Expenses for a bill
The system SHALL look for the Claimant's Expenses a bill belongs to, leading with the amount: a candidate has an Open amount equal to the bill total and an Expense date within ±10 days of the Bill date, and an online Expense whose Open amount is larger than the bill total is also a candidate (see "A smaller invoice splits the Order"). The vendor is a soft signal, because a UPI payee name is often a gateway or a person. An exact Expense ID or order number, when known, MUST lead the ranking (see "Anything else raises a Check"); an exact amount on another candidate only stops an automatic split, never the order number's lead. A still-open online Order from the bill's shop is also a candidate outside the ±10 days, for a bill no larger than its Open amount, with a Check, so that one purchase never becomes two Expenses; there is no day cap, and the old Order keeps being nudged by Reminders until "No more invoices".

#### Scenario: Clear candidate
- **WHEN** a bill of ₹1,180.00 from Sample Tools has one Expense with Open amount ₹1,180.00, 3 days earlier, under any payee name
- **THEN** that Expense is the only candidate

#### Scenario: Amount differs
- **WHEN** a shop Expense's Open amount is ₹1,000.00 and the bill total is ₹1,180.00
- **THEN** it is not a candidate

#### Scenario: Outside the window
- **WHEN** a shop Expense is 11 days from the Bill date
- **THEN** it is not a candidate

#### Scenario: Old open Order takes the bill
- **WHEN** a ₹2,100.00 Invoice from Sample Tools is dated 40 days after a ₹4,870.00 online Expense from Sample Tools, whose Open amount is still ₹4,870.00
- **THEN** the Invoice attaches to that Order, up to its Open amount, with a Check
- **AND** no second Expense is logged

#### Scenario: No day cap
- **WHEN** the same Invoice is dated 400 days after the Order and the Order is still open
- **THEN** it still attaches to that Order with a Check

#### Scenario: Old Order keeps being nudged
- **WHEN** the Invoice attached to the old Order does not use up its Open amount
- **THEN** Reminders keep raising "Goods late" for it until the Claimant chooses "No more invoices"

#### Scenario: Other Claimants excluded
- **WHEN** a bill belongs to Claimant A
- **THEN** only Claimant A's Expenses are considered

### Requirement: Auto-attach only on a strong match
The system SHALL attach a bill of exactly the Open amount automatically as a Fulfilled Bill only when the date is within the window AND (the vendor or order number matches, OR there is exactly one candidate). A bill smaller than the Open amount follows "A smaller invoice splits the Order". An invoice that could split an Order but exactly matches another candidate MUST raise a Check and MUST NOT split (see "A smaller invoice splits the Order"). An order number still leads the Check ranking: the exact-amount rule only stops an automatic split, and it applies only when another candidate has the exact amount.

#### Scenario: Vendor matches
- **WHEN** a bill matches one of two candidates on amount, date and vendor
- **THEN** it attaches to that Expense automatically

#### Scenario: Single candidate, vendor differs
- **WHEN** the payee on the only candidate is a gateway name unlike the bill's vendor
- **THEN** it attaches automatically

#### Scenario: Several candidates, no vendor or order match
- **WHEN** two candidates share the amount and date and neither matches by vendor or order number
- **THEN** it is not attached automatically (see the Check below)

### Requirement: A smaller invoice splits the Order
The system SHALL attach a bill smaller than an online Expense's Open amount automatically, splitting the Order's expected Bill, when the date is within the window AND the order number or the shop matches. The shop includes the platform and learned aliases. Otherwise the bill MUST attach to the best candidate with a Check. An invoice that could split an Order but exactly matches another candidate MUST raise a Check and MUST NOT split it.
Where several Bills of the Order wait for their invoice, the bill SHALL go onto the one of exactly its amount; else, when it is smaller than a delivered Bill waiting for its invoice, it SHALL split that Bill the same way (the waiting Bill keeps the rest); else it splits the expected Bill; else, larger than every waiting Bill, it SHALL go onto the largest delivered one whatever the amount. It MUST NOT be added as a new Bill beside a waiting Bill, so one purchase never ends up split across two Expenses (owner Q5, 14 Dec 2026). What an invoice covers beyond the Bill it lands on and the Payment still uncovered is goods the Order still waits for: that much SHALL come off the expected Bill, which is used up (cancelled, no Refund) when it is all, so the Order no longer waits for goods an invoice covers; any further excess is a Mismatch that never blocks filing (owner Q6). A later Reading or correction of an invoice that split a delivered waiting Bill SHALL move its difference onto that Bill while it still waits, however the invoice was attached (automatically, by its Expense ID, or under a Check); otherwise onto the expected Bill. A Reading or correction that grows an invoice SHALL take off the Bills still waiting only what the Payment no longer leaves uncovered, as an attach does, using one up when it reaches ₹0, never refusing the Reading. Money given back (the invoice moved, detached or read smaller) when no Bill waits SHALL reopen the Bill it used up at exactly what came back, never its old amount plus it, so the money is never stranded; a leftover No bill takes back no more than it was. Undo SHALL give back exactly what was taken, reopening each Bill used up; a leftover No bill only as far as the Payment is then uncovered, so nothing is claimed twice, and one a later Reading used up again stays used up, Undo still taken. A Payment corrected lower, or a Bill moved in, SHALL first cover what the Payment left uncovered, then come off the expected Bill and then each leftover No bill, latest first, using each up when it is all, and leave the rest a Mismatch, never refused. A leftover No bill on a Draft Claim SHALL be lowered (or used up and taken off the draft) like one off every Claim, the line and its new amount listed in the command's result; one on a submitted Claim stays as sent, the rest a Mismatch. A bill that arrives after a line Claimed without a bill was sent SHALL claim only what it adds beyond that line, on a new Claim, with the remark "Bill ₹400.00; ₹300.00 claimed earlier without a bill" (owner's words, Q3, 27 Dec 2026); the line stays as sent, and the Order shows the bill covering both (owner N17, 15 Dec 2026). Several later bills SHALL share the line in the order they arrive; one it covers whole claims ₹0.00 and filing stops it. A bill returned whole SHALL expect its whole amount back, however much the line covers; part of it returned SHALL expect back only that part, as a partial Refund, the line and what the bill was sent less unchanged (owner P8, 22 Dec 2026). "Don't claim it" on a bill the sent line covers SHALL list what of it stays claimed on that line (owner P15, proposed words). What a bill was sent less SHALL be kept with it while its Claim stands, so a later return, correction or recall never changes a sent line; a line Claimed without a bill on a Draft Claim MUST NOT be lowered below what such sent bills left to it, and any draft line that moves is listed. A Claim recalled puts its lines Claimed without a bill back on a draft, lowerable again: what the bills now cover of them is lowered as an arriving bill lowers a draft line, listed, so the draft never asks more than the Payment. A line Claimed without a bill off every sent Claim that bills lowered or used up SHALL come back as far as the Payment is then uncovered (a bill's own part lowered, a bill moved away, the Payment corrected up, a recall), up to the amount a person gave it (typed, even above the expected Bill, as far as the Payment covers it) or an Order's own line was made at, else the expected Bill it was claimed for, the same whatever order the commands came in, listed; only by its own Claimant's command, never by another person's (it comes back on their own next command on it, listed to them); and no deploy raises one by itself (a line below its expected Bill when this rule arrived keeps that amount as its own); one used up and back returns to the Draft Claim its Order's other Bills are on. (Both: design decisions of 22 Dec 2026 under the owner's money rules: never the same money twice, never lose money silently, every automatic change listed; sent lines never change.)

#### Scenario: Several Bills waiting: a smaller invoice splits the delivered one
- **WHEN** a ₹4,870.00 Order has ₹870.00 still expected and a delivered ₹4,000.00 Bill waiting for its invoice, and a ₹2,100.00 Invoice of it arrives
- **THEN** a Fulfilled Bill of ₹2,100.00 is attached and the delivered Bill waits for ₹1,900.00
- **AND** a later ₹1,900.00 Invoice goes onto that waiting Bill, and an ₹870.00 one onto the expected Bill, all on the one Expense

#### Scenario: A Reading revises the invoice that split the delivered Bill
- **WHEN** the ₹2,100.00 Invoice that split that delivered Bill to ₹1,900.00 is read again as ₹2,000.00
- **THEN** the delivered Bill waits for ₹2,000.00, the expected Bill stays ₹870.00, and the Open amount is unchanged
- **AND** a later ₹2,000.00 Invoice goes onto the delivered Bill exactly

#### Scenario: Larger than every waiting Bill
- **WHEN** that Order (₹4,000.00 delivered and waiting, ₹870.00 expected) meets a ₹4,100.00 Invoice
- **THEN** it goes onto the delivered Bill, no Bill is added, and ₹770.00 is still expected; a later ₹770.00 Invoice goes onto the expected Bill
- **AND** a ₹4,870.00 Invoice instead uses the expected Bill up: the Order is ready to file with no Mismatch; a ₹5,000.00 one leaves a ₹130.00 Mismatch that does not block filing

#### Scenario: A Reading grows a split invoice to the whole delivery
- **WHEN** the ₹2,100.00 Invoice that split the delivered ₹4,000.00 Bill is read again as ₹4,000.00
- **THEN** the delivered Bill is used up, the Invoice is ₹4,000.00, ₹870.00 is still expected, and Undo restores the delivered Bill's ₹4,000.00

#### Scenario: The rest of an Order's bill after a line Claimed without a bill was sent
- **WHEN** a ₹1,000.00 Order's ₹700.00 invoice and ₹300.00 Claimed without a bill are on a sent Claim, and the ₹400.00 invoice for the rest arrives
- **THEN** it joins the Order and claims ₹100.00 on a new Claim, the ₹300.00 stays as sent, ₹100.00 shows as a Mismatch, and a recall of the first Claim leaves the ₹100.00 as it is
- **AND** once the ₹100.00 is sent, returning the ₹700.00 invoice, or recalling the first Claim and correcting it to ₹750.00, leaves the ₹100.00 as sent; the ₹300.00 on the draft stays, and ₹150.00 shows as a Mismatch

#### Scenario: Two bills after the line Claimed without a bill
- **WHEN** after the same sent Claim a ₹50.00 invoice arrives, then the ₹400.00 one
- **THEN** the ₹50.00 claims ₹0.00 and filing stops it, and the ₹400.00 claims ₹150.00: ₹1,150.00 claimed in all, once

#### Scenario: Money given back reopens the Bill an invoice used up
- **WHEN** a ₹4,870.00 Invoice went onto the delivered ₹4,000.00 Bill and used the ₹870.00 expected Bill up, and it is then moved to another Expense, or detached
- **THEN** the expected Bill waits again for ₹4,870.00 and the Order's Open amount stays ₹0.00
- **AND** read again as ₹4,800.00 instead, the expected Bill waits again for ₹70.00, and Undo restores ₹870.00 expected and the delivered ₹4,000.00

#### Scenario: A grown Reading takes what is uncovered first
- **WHEN** a ₹1,000.00 Order has a ₹400.00 Invoice, ₹500.00 expected and ₹100.00 uncovered, and the Invoice is read again as ₹500.00
- **THEN** ₹500.00 is still expected and the Open amount is ₹0.00
- **AND** with the Payment's amount blank instead, nothing is known to be uncovered: the ₹100.00 it grew by comes off the expected Bill

#### Scenario: A Bill moved into an entry without a bill
- **WHEN** a ₹2,100.00 Invoice's Bill is moved into a ₹4,870.00 cash entry
- **THEN** its document goes onto the entry's No bill, as "Add a bill" does: the entry holds one ₹2,100.00 Bill and ₹2,770.00 is open, never ₹6,970.00 claimed

#### Scenario: Undo after a Reading reopened a Bill a moved Bill used up
- **WHEN** an ₹870.00 Bill moved into the Order used its expected Bill up, a ₹4,000.00 Invoice went onto the delivered Bill, and it is read again as ₹3,950.00 (the expected Bill waits again for ₹50.00)
- **THEN** Undo uses the expected Bill up again: nothing waits beside the moved ₹870.00 Bill

#### Scenario: A Payment typo corrected back
- **WHEN** an Invoice used the expected Bill up, and the Payment is corrected from ₹4,870.00 to ₹5,870.00 (the expected Bill waits again for ₹1,000.00) and back to ₹4,870.00
- **THEN** the expected Bill is used up again, never refused

#### Scenario: A second Reading uses that Bill up again
- **WHEN** that Invoice read as ₹3,950.00 (the expected Bill waits again for ₹50.00) is read again as ₹4,000.00
- **THEN** the expected Bill is used up again, and Undo is still taken: nothing waits beside the moved ₹870.00 Bill

#### Scenario: Payment corrected below what is still expected
- **WHEN** a ₹5,000.00 Order with a ₹3,000.00 Invoice and ₹2,000.00 expected has its Payment corrected to ₹2,500.00
- **THEN** the expected Bill is used up and ₹500.00 shows as a Mismatch, never refused

#### Scenario: Undo never gives a leftover back past the Payment
- **WHEN** an Invoice used up a leftover No bill, and since then other Invoices cover the whole Payment
- **THEN** Undo or Move of that Invoice gives the leftover back only what the Payment then leaves uncovered (nothing here), so the Order never claims more than the higher of its Payment and its Bills
- **AND** the Notice names that leftover and the amount it would not get back before Undo or Move is chosen

#### Scenario: A line claimed without a bill on a Draft Claim
- **WHEN** a ₹5,000.00 Order with a ₹3,000.00 Bill has its ₹2,000.00 claimed without a bill on a Draft Claim, and its Payment is corrected to ₹4,000.00
- **THEN** that draft line is lowered to ₹1,000.00, listed in the result, so ₹4,000.00 is claimed, never ₹5,000.00

#### Scenario: A Payment corrected up and back
- **WHEN** that Order, nothing on a Claim, has its Payment corrected to ₹5,100.00 (₹100.00 Mismatch) and back to ₹5,000.00
- **THEN** the ₹2,000.00 claimed without a bill stays ₹2,000.00: the ₹100.00 uncovered goes first

#### Scenario: Closing an Expense whose Move gives money back
- **WHEN** an Order whose ₹4,870.00 Invoice used its expected Bill up is closed, moving that Invoice to another Expense
- **THEN** the expected Bill the Move reopens is not claimed, as every Bill without a document in a close, and nothing is left waiting on the closed Order

#### Scenario: Order number matches
- **WHEN** a ₹2,100.00 Invoice dated within the window carries the order number of a ₹4,870.00 online Expense with an expected Bill of ₹4,870.00
- **THEN** a Fulfilled Bill of ₹2,100.00 is attached automatically
- **AND** the expected Bill is ₹2,770.00

#### Scenario: Shop matches
- **WHEN** a ₹2,100.00 Invoice from Sample Tools, dated within the window and with no order number, meets a ₹4,870.00 online Expense whose shop is Sample Tools
- **THEN** it is attached automatically and the expected Bill is ₹2,770.00

#### Scenario: Neither matches
- **WHEN** a ₹2,100.00 Invoice dated within the window matches neither the order number nor the shop of the only larger online Expense
- **THEN** it attaches to that Expense with a Check
- **AND** it cannot be claimed until the Check is confirmed or the Bill moved

#### Scenario: Outside the window
- **WHEN** the Invoice date is outside the window
- **THEN** it is not attached automatically

#### Scenario: Could split, but matches another candidate exactly
- **WHEN** a ₹2,100.00 Invoice from Sample Tools, dated within the window, could split a ₹4,870.00 online Expense from Sample Tools and also exactly matches the ₹2,100.00 Open amount of another Expense
- **THEN** the Order is not split
- **AND** a Check is raised

#### Scenario: Exact amount unchanged
- **WHEN** an Invoice equals the Open amount
- **THEN** "Auto-attach only on a strong match" applies as written

### Requirement: Marketplace invoices match on the platform
The system SHALL treat the platform of a marketplace invoice (for example Amazon) as the shop for matching, SHALL treat the "Sold by" seller as detail that MUST NOT break a match, SHALL save the order number read from the first invoice on the Expense, and SHALL match later invoices on that order number exactly.

#### Scenario: Different seller
- **WHEN** an Amazon invoice is "Sold by Sample Seller" and the Expense's shop is Amazon
- **THEN** the shop matches

#### Scenario: Order number saved
- **WHEN** the first invoice of an Order is attached
- **THEN** its order number is saved on the Expense

#### Scenario: Later invoice by order number
- **WHEN** a later invoice, sold by another seller, carries that order number
- **THEN** it matches the Expense exactly

#### Scenario: Order number of a joined go
- **WHEN** E-214 (Amazon order 402-…, paid to Sample Tools) was joined into the open Expense E-213 as one of its goes, and a later invoice carries order 402-…
- **THEN** it matches E-213 by that order number, as E-213's own would match, and no new Expense is logged
- **AND** E-213's own order number is not changed; only the Claimant's own joined goes count, and a payment with no joined goes matches as before
- **AND** once E-213 is settled, such an invoice is a new Expense, as one naming E-213's own order number is (a marketplace splits one order into several invoices, so a second invoice for one order is often real)

### Requirement: Dues says what an auto-attach did
The system SHALL, after an automatic attach, say once "₹2,100 invoice added to <vendor> · <what for>. ₹2,770 still expected." with Undo and Move, as a Notice (not an Attention item): it stays until the Claimant acknowledges it, the Bill's Claim is submitted, or Undo would be refused, and it never comes back, a recall included. "Still expected" SHALL count every Bill of the Expense still waiting for its invoice, a Fulfilled one included. Every other waiting Bill the attach or a later Reading changed SHALL be named in the same Notice, one line each with its amount, so nothing about money changes silently: used up ("₹870 no longer expected: this bill covers it."), taken off in part ("₹100 less expected: this bill covers it."), or waiting again ("₹50 expected again: this bill no longer covers it."); a split's own amount is in "still expected". A line claimed without a bill SHALL be named as that, never as expected (proposed words, for the owner to approve: "₹870 claimed without a bill taken off: this bill covers it.", "₹100 less claimed without a bill: this bill covers it.", "₹50 more claimed without a bill: this bill no longer covers it."). A bill attached by its Expense ID, or under a Check, is not an automatic attach. Undo SHALL leave the Expense exactly as it was before the attach (each expected Bill given back exactly what the attach and each later Reading of the Bill moved onto or off it, so a revised total loses nothing and nothing is given twice; a waiting Bill waiting again with its own values; an order number the attach saved cleared) and MUST NOT leave the document linked to nothing: it becomes its own invoice-only Expense, as a bill that matches nothing does, listed with the Undo. Move SHALL do the same on the first Expense and attach the document to another open Expense of the Claimant's whose Open amount is known (never one settled, nor one whose Payment or any live Bill's amount is blank) by intake's rules: onto an entry without a bill as "Add a bill" does; onto the Bill waiting for it only when the amount fits as matching would; else as an extra Bill. Whichever way it lands, Dues says how much the Expense's Bills then exceed its Payment; that is a Mismatch like any other over-covered Expense's and never blocks filing: each Bill is claimed at its own amount (owner Q6, 14 Dec 2026). The first invoice's order number SHALL be saved on the Expense it moves to. Move is all or nothing. Both MUST be refused once anything done since depends on the attach: the Bill on a submitted or reimbursed Claim (until recalled), a field confirmed or edited, money back on it, a Check, a Payback offer or link, a colleague's or a duplicate's copy merged into it (refused saying "payback" or "kept": that copy stays on its closed Expense until its own Undo, so nothing can point it elsewhere), or an expected Bill that can no longer take back exactly what was moved off or onto it (gone, closed out, arrived, or it would reach zero); the Notice MUST NOT offer an Undo that would be refused. A Bill split off the attached Bill, or a document parked as its same file, SHALL follow the document to the Bill it goes to, never refusing. Whatever Undo or Move would take off a leftover No bill past what it gives back SHALL be named in the Notice before either is chosen, and listed in the result. A Bill on a draft Claim comes off it first, listed. A bill attached with no Check (one fit only, a later bill joining its Order by the order number on it included) is an automatic attach and SHALL be said the same way (owner P7, 22 Dec 2026).

#### Scenario: Message after an auto-attach
- **WHEN** a ₹2,100.00 Invoice attaches to a Sample Tools Expense "Solder" with ₹2,770.00 still expected
- **THEN** Dues says "₹2,100 invoice added to Sample Tools · Solder. ₹2,770 still expected." once, with Undo and Move

#### Scenario: Undo
- **WHEN** the Claimant taps Undo
- **THEN** the Bill is detached and the expected Bill is ₹4,870.00 again
- **AND** the invoice is its own invoice-only Expense of ₹2,100.00

#### Scenario: Undo after a later Reading
- **WHEN** a later Reading revised the ₹2,100.00 Bill to ₹2,150.00, leaving ₹2,720.00 expected, and the Claimant taps Undo
- **THEN** the expected Bill is ₹4,870.00 again and the invoice's own Expense is ₹2,150.00

#### Scenario: Undo when the expected Bill cannot take it back
- **WHEN** a later Reading revised the ₹2,100.00 Bill to ₹2,000.00, moving ₹100.00 onto the ₹870.00 expected Bill, and the Payment was then corrected ₹1,000.00 lower, leaving ₹70.00 expected
- **THEN** Undo and Move are refused, saying the expected Bill has changed, and the message is no longer shown

#### Scenario: Move
- **WHEN** the Claimant taps Move and picks E-12, a ₹2,100.00 shop Expense whose Bill waits for its invoice
- **THEN** the expected Bill is ₹4,870.00 again and the invoice is attached to E-12's Bill

#### Scenario: Move where it does not fit
- **WHEN** the Claimant moves the ₹2,100.00 invoice to E-13, a ₹1,500.00 shop Expense
- **THEN** it is an extra Bill on E-13, Dues says E-13's Bills now exceed its Payment by ₹2,100.00, E-13 shows a Mismatch, and its Bills still file, each at its own amount

#### Scenario: Move has no Undo
- **WHEN** the Claimant moves the ₹2,100.00 invoice to E-12 (round 2, 28 Dec 2026)
- **THEN** before Go ahead Dues names the bill by its own amount ("The ₹2,100.00 bill moves from E-11 to E-12.") and says "There's no Undo for this.", since moving it back is no exact reverse
- **AND** the result ends "To move it back, open E-12 and use Move to another payment." (the payment page's own step) and offers no Undo
- **AND** where it lands on an entry on a Draft Claim, which keeps the entry's own amount, Dues also says "The bill on E-12 waits for you to check it."

#### Scenario: Undo after confirming
- **WHEN** the Claimant has confirmed the Bill's total, or it is on a submitted Claim
- **THEN** Undo and Move are refused and the message is no longer shown

### Requirement: Anything else raises a Check
The system SHALL attach any bill that is not auto-attached to the best candidate, SHALL raise a visible "Check: could also be <Expense ID>" in attention (none when no other Expense fits: a Check names at least one) with a one-tap move, SHALL let the Claimant confirm or move it, and MUST keep the Bill off every Claim until then. The best candidate SHALL be ranked by order number, then exact amount within the window, then vendor, then nearest date, then lowest ID. See claims for the claim block. Only intake SHALL raise a Check, as it attaches the bill; the system MUST refuse a Check raised by anyone else (a Claimant, an admin, a Claude Code token) as forbidden (owner C2, 12 Dec 2026).

#### Scenario: Only intake raises a Check
- **WHEN** a signed-in Claimant, an admin or a Claude Code token asks to raise a Check on a Bill
- **THEN** the system refuses it as forbidden and nothing changes

#### Scenario: Check raised
- **WHEN** a bill fits two Expenses with no vendor or order match
- **THEN** it is attached to the better fit
- **AND** the Check "could also be" the other Expense is raised

#### Scenario: Moving a Check's bill has no Undo
- **WHEN** the Claimant answers a Check with "Move to E-12" (29 Dec 2026, SPEC-undo §2)
- **THEN** the result offers no Undo, since moving it back would not bring the Check back, and ends "To move it back, open E-12 and use Move to another payment."
- **AND** a Bill that was confirmed goes back to To check, listed before Go ahead and in the result, as any moved bill does (expense-tracking "A moved bill is checked again"; owner Q6, 29 Dec 2026)

#### Scenario: Check ranking
- **WHEN** a bill fits two Expenses, one matching on vendor and one matching on exact amount within the window, and neither matches on order number
- **THEN** the Expense matching on exact amount within the window is the better fit and the Bill attaches to it
- **AND** the Check "could also be" names the other

#### Scenario: Order number leads the ranking
- **WHEN** a ₹1,200.00 Invoice carries the order number of a ₹3,000.00 online Expense, and another Expense has an Open amount of exactly ₹1,200.00 within the window
- **THEN** it is attached to the Expense matching on order number, as the better fit, with a Check naming the other: the expected Bill is split now (₹1,200.00 Fulfilled, ₹1,800.00 still expected), and the new Bill cannot go on a Claim until the Check is confirmed
- **AND** "Move" to the other Expense undoes the split and leaves ₹3,000.00 expected again

#### Scenario: Ranking ends at the lowest ID
- **WHEN** two Expenses tie on order number, amount, vendor and date distance
- **THEN** the one with the lower ID is the better fit

#### Scenario: Confirm
- **WHEN** the Claimant confirms the match
- **THEN** the Check is cleared and the Bill can be claimed

#### Scenario: Move
- **WHEN** the Claimant moves the Bill to the other Expense
- **THEN** the Bill belongs to that Expense and the Check is cleared

#### Scenario: Open Check blocks claiming
- **WHEN** a Bill has an open Check
- **THEN** it cannot be added to a Claim

#### Scenario: Split an online Order
- **WHEN** a ₹1,200.00 Invoice has no Expense with an Open amount of ₹1,200.00 but fits an online Expense with an expected Bill of ₹3,000.00 by order number
- **THEN** the order number match attaches it, a Fulfilled Bill of ₹1,200.00 is created and the expected Bill is ₹1,800.00 (see "A smaller invoice splits the Order")

### Requirement: Confirmed matches teach payee aliases
The system SHALL, when the Claimant answers a Check on Home (confirms it, or moves the bill to a payment the Check offered) and that payment's payee is not the bill's shop and has no alias yet, ask in the answer's confirm step "Is GatewayPay Merchant 78 always Sample Tools?" with two answers, "Always" and "Only this time", neither pre-chosen, Cancel kept (below 1180 px on its own full-width line after the answers, as every confirm step's Cancel on Home, owner Q5, 29 Dec 2026); either completes the answer. Only "Always" remembers the payee as an alias of the bill's shop, and the result says "From now on, Dues knows GatewayPay Merchant 78 is Sample Tools."; "Only this time" remembers nothing. Any other answer to a Check (the payment page's Move, Close's move, a merge's move) learns nothing. Home's Move of a bill Dues attached by itself ("Done for you", moved to another payment) asks the same question for the payment it lands on, the same way, and Always and Only this time do the same (owner, 29 Dec 2026 evening); with no answer it learns nothing. An alias is per Claimant, one shop per payee, never learned when the payee is the shop or for a Payback. Any answer naming another shop for a payee that has an alias leaves that payee with no alias, never learned again, and says so before and after: "Dues no longer takes GatewayPay Merchant 78 as Sample Tools: this one was Duckburg Components." An alias only stands in for the shop's name: it never loosens the day or amount limits, and a payment that fits only through an alias never takes a bill alone while any other open payment could (a larger online order with room for it included): a Check is raised, with the alias's payment first.

#### Scenario: Alias learned
- **WHEN** the Claimant confirms a bill from Sample Tools against an Expense whose payee is "GatewayPay Merchant 77", and answers "Always"
- **THEN** the alias "GatewayPay Merchant 77" = Sample Tools is remembered, and the result says so

#### Scenario: Only this time
- **WHEN** the Claimant answers "Only this time" instead
- **THEN** the bill is confirmed and nothing is remembered or said about the payee

#### Scenario: Home's Move asks too
- **WHEN** the Claimant moves a Sample Tools bill Dues attached by itself to a payment to "Duckburg Components" from Home's "Done for you"
- **THEN** the confirm step asks "Is Duckburg Components always Sample Tools?" with Always and Only this time, each previewed as it runs
- **AND** only "Always" remembers it, and the result says so after the move's own lines

#### Scenario: Alias used
- **WHEN** a later bill from Sample Tools meets an Expense with payee "GatewayPay Merchant 77"
- **THEN** the vendor counts as matching
- **AND** when another payment fits too, a larger online order with room included, a Check is raised with that Expense first, never an automatic attach

#### Scenario: Alias made none
- **WHEN** the Claimant later answers a Check putting a bill from Courage Hardware on a payment to "GatewayPay Merchant 77"
- **THEN** that payee has no alias from then on, and none is ever learned for it again
- **AND** the preview and the result say "Dues no longer takes GatewayPay Merchant 77 as Sample Tools: this one was Courage Hardware.", in the same words on every path that moves the bill (Home, the payment page's Move, and any Close, merge or Undo of a delete whose move answers the Check), and the result ends with its next step or "Nothing for you to do."

### Requirement: A Bill on a submitted or reimbursed Claim never moves
The system MUST lock a Bill that is on a submitted or reimbursed Claim so that it can never move to another Expense. When a reimbursed invoice later turns out to belong to the payment of an old Order, the Claimant SHALL close that Order with "No more invoices", then "Not claiming", with a remark, for example "reimbursed under E-x".

#### Scenario: Locked after submission
- **WHEN** a Bill is on a submitted Claim and the Claimant tries to move it to another Expense
- **THEN** the system refuses

#### Scenario: Locked after reimbursement
- **WHEN** a Bill is on a reimbursed Claim and the Claimant tries to move it
- **THEN** the system refuses

#### Scenario: Reimbursed invoice belongs to an old Order
- **WHEN** a ₹2,100.00 Invoice was reimbursed under Expense E-12 and turns out to belong to the payment of the old Order E-7
- **THEN** the Bill stays on E-12
- **AND** the Claimant closes E-7 with "No more invoices" → "Not claiming" and the remark "reimbursed under E-12"

### Requirement: No match logs a new Expense
The system SHALL, when no Expense matches, log a new invoice-only Expense at once from the bill, and the Bill MUST be claimable immediately. If the vendor cannot be read it MUST show "Unknown" and review MUST ask for the vendor once. See document-intake.

#### Scenario: No candidate
- **WHEN** a bill of ₹640.00 dated 4 March has no candidate Expense
- **THEN** an Expense of ₹640.00 paid on 4 March with Payment method "not recorded" exists
- **AND** its Bill is Fulfilled and ready

#### Scenario: Unknown vendor
- **WHEN** the same bill's vendor cannot be read
- **THEN** the Expense's vendor shows "Unknown" and review asks for it once

### Requirement: Bill for a Payback matches on amount and date
The system SHALL expect, for a payment to a person marked "Paying someone back", a bill of that amount from any vendor, SHALL skip the vendor check, and SHALL match on amount and date. A Payback is neutral on vendor: with several candidates the bill MUST raise a Check, and a bill attaches automatically to a Payback alone only for its exact amount. See paybacks.

#### Scenario: Any vendor
- **WHEN** a ₹900.00 bill from Sample Tools arrives 2 days after a ₹900.00 Payback to Daisy
- **THEN** it matches the Payback Expense without a vendor comparison

#### Scenario: Several candidates
- **WHEN** a ₹900.00 bill from Sample Tools fits a ₹900.00 Payback to Daisy and another ₹900.00 Expense
- **THEN** it attaches to the better fit and a Check is raised

#### Scenario: Alone, exact amount
- **WHEN** a ₹900.00 bill fits only the ₹900.00 Payback
- **THEN** it attaches automatically

### Requirement: Late payment confirmation attaches to the Expense
The system SHALL attach a payment confirmation arriving after the bill, with amount within ±₹1, date within ±10 days and payee similar to the vendor or its recorded payee (or a learned alias; for a Payment part that was a payment joined in as one of its goes, that payment's shop too), to the existing Expense as Payment proof, filling paid-on date, Payment method and reference, instead of creating a new Expense.

#### Scenario: Within tolerance
- **WHEN** a confirmation of ₹1,179.50 arrives for an Expense created from a ₹1,180.00 bill 2 days earlier
- **THEN** it is attached to that Expense as Payment proof and paid-on, Payment method and reference are filled

#### Scenario: Outside amount tolerance
- **WHEN** the confirmation is ₹1,178.00
- **THEN** it is not attached and a new Expense is logged

#### Scenario: Outside date window
- **WHEN** the confirmation date is 11 days from the Expense date
- **THEN** it is not attached

#### Scenario: Paid to a joined go's shop
- **WHEN** E-214, paid to Sample Tools, was joined into E-213 (paid to Fizzy Hardware), and a confirmation paid to Sample Tools fits the part E-214 became, still waiting for its screenshot
- **THEN** it attaches to that part, as one paid to Fizzy Hardware would
- **AND** Sample Tools counts for no other part of E-213, for no bill, and for E-213 waiting for its own screenshot: a ₹1,200 confirmation paid to Sample Tools that fits only E-213's typed ₹1,200 part is a new Expense

#### Scenario: Unreadable payee, one payee rule with payment parts
- **WHEN** a confirmation whose payee can't be read fits an invoice-only Expense or a Payment part waiting for its screenshot (a part needs the exact amount; parts fix round 3, 28 Dec 2026)
- **THEN** it attaches to neither and a new Expense is logged; the person joins it from the payment page ("Already in Dues?")

#### Scenario: Two equally fitting invoice-only Expenses
- **WHEN** a confirmation of ₹1,180.00 fits two invoice-only Expenses of ₹1,180.00 from Sample Tools equally well
- **THEN** a new Expense is logged and the confirmation is not attached to either

### Requirement: Invoice before payment
The system SHALL keep working when the invoice arrives before the payment confirmation: the bill logs an Expense (see "No match logs a new Expense"), the late confirmation attaches to it, and a merge of several invoice-only Expenses is only suggested, in one tap, never automatically.

#### Scenario: Invoice first
- **WHEN** an Invoice arrives and later a matching payment confirmation arrives
- **THEN** the confirmation attaches to the invoice's Expense as Payment proof (see "Late payment confirmation attaches to the Expense")

#### Scenario: Merge is never automatic
- **WHEN** two invoice-only Expenses fit one later payment
- **THEN** a merge is suggested and nothing is merged until the Claimant confirms

### Requirement: One Payment for several invoices
The system SHALL suggest, but MUST NOT perform automatically, merging into one Expense when a payment equals the sum of two or three invoice-only Expenses from the same vendor within ±10 days, and each invoice MUST remain its own Bill and Claim line. The payment is logged as its own Expense, as any confirmation is, and the suggestion is asked on it ("Paid for these together?"). A yes uses up the payment's Bill still waiting for its document, then moves each invoice's Bill onto it as "Move to another payment" does, and each invoice-only Expense goes with its Bill, its order confirmations moving to the payment, listed; all or nothing. It is asked, and a yes taken, only while the suggestion still holds: the payment still waits for its Bill, and each invoice-only Expense is still there, the same Claimant's, with its one Bill, the Bills together within ±₹1 of the payment; otherwise (a bill added to the payment, its amount or an invoice's corrected, a payment proof) nothing merges. Each moved document's Paperless fields are written back with the payment's Expense ID. A difference within ±₹1 shows as any one Bill differing from its payment by as much: a Mismatch, each Bill claimed at its own amount. A no clears the suggestion for good. Neither has an Undo, and the confirm step lists every change first.

#### Scenario: Suggest the merge
- **WHEN** a payment of ₹1,500.00 arrives and two same-vendor invoice-only Expenses of ₹900.00 and ₹600.00 exist within ±10 days
- **THEN** merging them into one Expense is suggested

#### Scenario: Merge confirmed
- **WHEN** the Claimant confirms
- **THEN** one Expense exists with two Bills of ₹900.00 and ₹600.00
- **AND** each is its own Claim line when claimed

#### Scenario: Sum within ±₹1
- **WHEN** the payment is ₹1,499.50 for invoices of ₹900.00 and ₹600.00
- **THEN** the merge is still suggested

#### Scenario: Four invoices
- **WHEN** the payment equals the sum of four invoice-only Expenses
- **THEN** no merge is suggested

#### Scenario: Declined
- **WHEN** the Claimant declines the suggestion
- **THEN** the Expenses stay separate
- **AND** the same set is never suggested again on that payment

#### Scenario: One of them changed
- **WHEN** one of the suggested invoice-only Expenses was deleted before the Claimant confirms
- **THEN** nothing is merged and the Claimant is told one of those payments changed

#### Scenario: The payment changed
- **WHEN** the payment's bill was added, or its amount or an invoice's amount corrected, after the suggestion
- **THEN** the question is no longer asked, and a yes sent anyway merges nothing and says the payment or one of those changed
