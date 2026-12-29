# Makerspace Reimbursement

Makerspace members pay for lab supplies and services out of their own pockets and claim the money back from the university. This context tracks each payment from the moment it is made until the university pays it back, for every Claimant.

## People

**Claimant**:
A person who pays for lab things and files Claims in their own name; every Expense, Bill and Claim belongs to exactly one Claimant.
_Avoid_: User, employee, member

**Approver**:
A person who approves or processes a Claimant's Claims, such as the lab head who approves and the accounts contact who pays.
_Avoid_: Manager, reviewer

**Orderer**:
The person who placed the order with the vendor: the Claimant or a colleague, a Person. Tracked because colleagues often order on the lab's shared accounts. A Payback's Orderer is the person paid back. Shown as "Ordered by".
_Avoid_: Buyer, placed by, requester

**Person**:
A name on the one team list everyone can pick from, as an Orderer or as someone paid back. Each Claimant has their own from their first sign-in, whatever names others share; others join when first typed under "Ordered by" or paid back. Among Persons linked to no Claimant, the same name (any case, any spacing) is one Person; two Claimants may share a name. A name never decides who someone is: a Person is linked to a Claimant only at sign-in or by that Claimant's yes to a payback link.
_Avoid_: Contact, user, people list

**Payee kind**:
What a Claimant said a payee is: a shop, an online order, a service, or someone they paid back. Asked once for a payee the reader calls a person, then remembered for that Claimant's later payments to them; each Claimant's answer is their own. A payee no one asked about counts as a shop.
_Avoid_: Payee type, category

**Alias**:
A Claimant's own note that a payee stands for one shop, such as a payment gateway's name for the shop paid through it. Learned only when the Claimant answers a Check and, asked "Is GatewayPay Merchant 78 always Sample Tools?", chooses Always ("Only this time" learns nothing); said as "From now on, Dues knows GatewayPay Merchant 78 is Sample Tools." A later answer naming another shop for the same payee leaves it with no Alias, for good, and says so: "Dues no longer takes GatewayPay Merchant 78 as Sample Tools: this one was Duckburg Components." Matching then counts the payee as the shop's name, never as a reason to pick one of two payments that fit, and a payment that fits only through it never takes a bill alone while any other payment could.
_Avoid_: Mapping, nickname

**Order confirmation**:
A shop's confirmation that an online order was placed. Taken as Payment proof of the one payment it matches (its order number; else amount within ₹1, within 10 days, the shop or its Alias), a payment logged from its invoice included, filling the order number if none is set; never a Bill, and never proof that the payment was made, so that payment's screenshot still finds it, and a payment made from its invoice still goes when its bill moves to the real payment. One that matches no payment, or two, is not added; the same file again under another Paperless number is not added twice while the payment holding it is open (deleted or closed since: Send again adds it).
_Avoid_: Order receipt, invoice

**Owner**:
The Claimant whose Expense a change touches. Not always the person making the change: an admin acting on a Claimant's books changes that Claimant's data, and the Claimant stays the Owner. For a change to a Fund itself, the Owner is the Fund's creator; a Fund no Claimant created, such as Makerspace, is owned by the admin making the change. A Claimant's own version, order or hiding of a Fund is that Claimant's.
_Avoid_: Holder, account owner, the actor

## Money out

**Expense**:
One Payment a Claimant made for the lab, together with everything that follows from it (order, deliveries, refunds, Bills). An Expense can produce several Bills, claimed separately as each is fulfilled.
_Avoid_: Item, purchase, transaction

**Order**:
What an online Expense buys from a vendor: one order number, invoiced in one or more Bills (Amazon issues one Invoice per delivery). An Order is complete when its Bills and Refunds add up to the Payment.
_Avoid_: Purchase, cart

**Payment**:
The money leaving a Claimant's account for an Expense.
_Avoid_: Transaction, debit

**Payment part**:
One of the goes a Payment was made in, when one Expense was paid in more than one go ("Paid in 2 goes"): its own amount, date, Payment method and screenshot. The parts add up to the Payment. A part is typed in ("Add a part"), or another of the Claimant's Payments joined in, whose order number and shop then count for it too. The first part is the Payment as first recorded and is never removed.
_Avoid_: Instalment, split payment

**Paid together**:
One Payment that paid for two or three Bills from one shop, each first logged as its own Expense from its invoice. Dues only asks, on that Payment ("Paid for these together?"): yes puts each Bill on it, each still its own Claim line, and the other Expenses leave the lists; no is remembered for that set. Neither has an Undo. Different from a Payment part, where one Expense was paid in several goes.
_Avoid_: Merge (in the app), combine

**Payment method**:
One of a Claimant's own ways of paying, defined by them (e.g. a savings account, a credit card, a UPI app), recorded on each Payment.
_Avoid_: Funding account, card, bank

**Payback**:
A Claimant's Payment to a colleague who already paid a vendor for the lab. The Payback is the Expense; if the colleague had logged the original payment as their own Expense, the colleague confirms the link, their Expense closes as "paid back by" the Claimant, and their copy of the Bill merges into the Payback's.
_Avoid_: Reimbursing someone, refund to colleague

**Share**:
The part of one Bill a Claimant paid, when several people paid it together and each holds the same Bill. Each claims only their own Share, and all the Shares together are never more than the Bill. A Claimant who paid all of it has no Share. Different from a Payback, where one person paid it all and another paid them back.
_Avoid_: Split, portion, contribution

**Picked to claim**:
An admin's choice of which Claimant claims a Bill that two or more Claimants hold, when they do not settle it themselves. The other Claimants are passed over: they can no longer claim it, and each is told by a Notice who claims it. The pick lasts only while the picked Claimant's Bill does; when it goes, the others hold the Bill again.
_Avoid_: Assigned, winner, owner of the bill

**Refund**:
Money a vendor returns for an Expense after a cancellation, a return, or part of a delivered Bill (a partial Refund). An Expense can have several Refunds. Once received, a Refund counts at the amount actually received, which can differ from the amount expected; a shortfall can be claimed as a No bill. A partial Refund's Bill is claimed net of it, or Claimed in full.
_Avoid_: Reversal, cashback

**Open amount**:
The part of an Expense's Payment not yet covered by a Bill at its Claimable amount, a Refund, or an amount written off: goods still coming, a refund still owed, or a bill not yet in hand. A partial Refund claimed in full is outside it. An Expense is settled when its Open amount is zero, every Refund Dues waits for has arrived and every Bill is reimbursed or cancelled.
_Avoid_: Balance, pending, outstanding

**Claimed in full**:
How a Claimant may file a Bill that has a partial Refund: at its printed amount, the money back handled outside Dues. Such a partial Refund is recorded for history only: Dues never waits for it, never writes it off, and it does not count in the Open amount or Advance left. A partial Refund on a Bill already on a submitted Claim is claimed in full while that Claim stands, as it was sent at the printed amount (any money owed back to the university is sorted outside Dues); once the Claim is recalled, the Bill is claimed net of it.
_Avoid_: Gross, ignore the refund

**Claim the difference**:
Filing the shortfall of a Refund received for less than expected (a shortfall) as a ready No bill remarked "Refund short by ₹20.00", once per Refund, while that gap is still in the Open amount.
_Avoid_: Top-up, adjustment

**Ready to file**:
The reason an open Expense shows once nothing is expected or missing, no Refund is expected (one claimed in full is handled outside Dues and never waited for), its Open amount is zero, nothing is claimed and awaiting Reimbursement, and at least one Bill is ready. Reimbursed and cancelled Bills do not block it. It gives way to in claim once a Bill is claimed.

**Fund**:
Where an Expense's money comes from and how it is claimed: a name, a mail and form template, and optionally the Claimant's own Advance. Each Fund files as its own Claim. Each Claimant orders their Funds, and the first in their order is the default Fund; Makerspace is first until they reorder.
_Avoid_: Budget, account, pot

**Template copy**:
The mail and form templates a Claim's files were made with, kept with that Claim so a later edit to the Fund's templates, team or personal, never changes its record. Made again while the Claim is a draft; fixed once it is sent. The copy a Claim was first sent with is kept too, unchanged by any recall or resend.
_Avoid_: Snapshot, template version

**Purpose**:
An optional group inside a Fund that a Claimant puts Expenses into, such as a trip or an event. Its Expenses form one breakdown group in that Fund's Claim.
_Avoid_: Category, project, tag

**Advance**:
A personal amount on a Fund, off by default and never shared: money Finance credited to the Claimant's own bank account for that Fund's purchases, kept as one total the Claimant enters. What is left of it is the total minus the Claimant's money still out on that Fund's Expenses; below zero means the Claimant's own money is in.
_Avoid_: Float, wallet, imprest

**Delete** (an Expense):
Taking out an Expense logged by mistake, so it is gone from every list, check and total, as if never logged. Its Bills come off any Draft Claim. Refused while any of its Bills is on a submitted or reimbursed Claim, or while it is in a Payback link or a Same thing, each of which is undone its own way first. The history keeps that it existed, and Undo brings it back. Different from closing, which keeps the Expense in the Claimant's history as written off or a duplicate.
_Avoid_: Remove, discard, void

## Proof

**Reference**:
The short label Dues gives each Expense, Bill and Refund, such as E-213 or B-431, unique across all Claimants and never changed. Distinct from the Bill number the vendor prints.
_Avoid_: ID, tracker ID, invoice number

**Bill**:
The unit that is claimed: usually a document that proves part or all of an Expense to the university. Once its document is attached, or it is saved without one, it is one of four kinds: Invoice, Informal bill, Payment proof, No bill. An expected Bill has no kind yet.
_Avoid_: Receipt, voucher

**Bill limit**:
The amount above which Finance usually turns down a single Bill, ₹10,000.00 today. A Bill over it is marked, never blocked.
_Avoid_: cap, threshold, ceiling

**Fulfilled**:
A Bill whose goods have all arrived (or whose service is done). Only Fulfilled Bills can go on a Claim.
_Avoid_: Delivered, complete

**Used up** (of a Bill):
A Bill still waiting for its invoice (an Order's expected Bill or a delivered one), or a line Claimed without a bill, that an invoice or a moved Bill covered in full, so the Order no longer waits for it and claims it once, through that invoice. No Refund comes for it. If that money comes back (the invoice moves away, or reads smaller), the Bill is waiting again for what came back; a line Claimed without a bill, never more than it was. People read it as "Covered by another bill", never "cancelled".
_Avoid_: Consumed, absorbed, fulfilled

**Check**:
A doubt Dues raises, only as it takes in a Bill, when the Bill fits more than one of the Claimant's Expenses: the Bill goes on the better fit, and the Check names the other Expenses it could also be. Until the Claimant confirms the match or moves the Bill to one of those, the Bill cannot go on a Claim.
_Avoid_: Flag, ambiguity, review

**Reading**:
What the reader says a document holds, as printed. Dues has one reader, the latest Claude Opus on the Dues server, and it reads each bill once. Readings only propose; the Claimant confirms.
_Avoid_: OCR result, parse, extraction

**Confirmed** (of a Bill):
A Bill with a document whose values the Claimant has confirmed in bill review, field by field or all at once with "Confirm bill"; a single value can be confirmed too. A value the Claimant typed counts as confirmed. A later Reading never changes a confirmed value. A Bill with no document is never confirmed: there is nothing to confirm against.
_Avoid_: Verified, approved, reviewed

**To check** (of a Bill):
A Bill with a document that is not yet confirmed: some of its values still wait for the Claimant. It stays to check while held or on a Draft Claim; checking never takes it off either. A confirmed Bill the Claimant moves to another payment is to check again, and off any Claim until confirmed again.
_Avoid_: Estimated (that is about the total only), unreviewed, pending

**Not on the bill**:
What the Claimant says of a value the bill does not print (a GSTIN, a number on an informal bill): confirmed as absent, so it no longer waits. The total, the date and the seller are always on the bill, and so is an Invoice's number.
_Avoid_: Missing, blank, N/A

**Estimated**:
A Bill's amount as read from its document whose total the Claimant has not yet confirmed (unverified); its other values don't matter. Ready to file shows how much of a File is estimated and how much is not. Not estimated covers a confirmed total and a Bill with no document, which carries the Claimant's own amount and is neither estimated nor confirmed.
_Avoid_: Unverified total, guess, provisional

**Newer file**:
A later file of a Bill's document, added in Paperless after Dues took the first. The Bill keeps the first file's values and cannot go on a Claim until the Claimant chooses "Use the newer file", which reads it again for review as a new Bill, or "Keep the first file". The Bill holds its first file until the newer one is read and accepted; one refused then (the same file as another Bill, or a bill already claimed) is set aside and the Claimant told. A Bill on a submitted Claim always keeps its first file.
_Avoid_: Version, replacement, re-upload

**Invoice**:
A Bill issued by the vendor with a bill number, typically a GST tax invoice.
_Avoid_: Tax receipt

**Seller**:
The business that issued a Bill, known by its GSTIN, else its name as printed ("Sold by"). Two Bills have the same seller when their GSTINs or their names match. A name made only of company-form words, such as "Pvt Ltd" or "& Co", counts as no name: the seller is unknown. Not the payee: the Payment may go to a marketplace or a colleague instead.
_Avoid_: Merchant, payee

**Informal bill**:
A handwritten or unnumbered Bill from a shop, such as a cash memo or estimate slip.
_Avoid_: Raw bill, kacha bill

**Payment proof**:
A screenshot of the Payment itself, used as the Bill when the vendor gives nothing else.
_Avoid_: UPI receipt, screenshot

**No bill**:
A Bill with no document, typed by the Claimant and claimed with a remark: a cash payment, or the part of an Order's Payment no invoice covers. A document added later turns it into a normal Bill.
_Avoid_: Cash memo, self-bill

**Claimed without a bill**:
The part of an Order's Payment that no invoice covers, claimed as a No bill because the Claimant said the invoice will not come ("Claim without a bill"). Never more than that uncovered part: an invoice that arrives later takes its amount off the line, or uses it up. Once the line is sent on a Claim it stays exactly as sent; a later invoice then claims only what it adds beyond the line (the difference), and later invoices share the line in the order they arrive. Moved onto an Entry without a bill, the line lowers the entry's own No bill by as much (never another moved line), which reads "Claimed on the moved line"; moved off again, the entry's own No bill is its Payment less the lines still on it. A cash entry's own line moved onto another cash entry does the same; away from its entry it claims that entry's whole Payment, never more, and back home it is the entry's own No bill again. A line other bills lowered or used up comes back, by its own Claimant's next command, as far as its Payment is uncovered again, never past the amount the person gave it (or it was made at), else the expected Bill it was claimed for.
_Avoid_: Leftover No bill

**Entry without a bill**:
An Expense logged with one No bill for its whole Payment, such as an auto fare paid in cash. "Entry" means only this; a Claim line or a Statement line is never an entry.
_Avoid_: Cash expense, no-bill expense

## Getting paid back

**Claim**:
One submitted form of one Fund and the Bills sent with it, filed by one Claimant and named by the Fund's claim-name pattern, e.g. 2026/September1; once submitted the name never changes, even after a recall.
_Avoid_: Batch, report, reimbursement

**Recall**:
Taking a submitted Claim back to draft to change and send it again, before it is reimbursed. It keeps its name; a Draft Claim of the same Fund made since joins it, a Bill left on it is taken off and cancelled, and a Bill returned since it was sent comes off it.
_Avoid_: Withdraw, unsubmit, reopen

**Leave on Claim**:
A choice when closing an Expense whose Bill is on a submitted Claim: not claiming the Bill, but leaving it on that Claim as sent instead of recalling it. Any money owed back once the Claim is reimbursed is sorted outside Dues.
_Avoid_: Keep, abandon

**Draft Claim**:
A Claim still being put together, before it is submitted. A Claimant has at most one per Fund, and it exists only while it holds a Bill: the first Bill added makes it, and it goes when the last one leaves.
_Avoid_: Empty draft, basket

**Held**:
Said of someone else's Bill that matches yours but is not yet on a submitted Claim, including one on their Draft Claim. It becomes claimed once that Claim is submitted. You are told only who holds it.
_Avoid_: Reserved, taken

**Claim line**:
One row on a Claim; always exactly one Fulfilled Bill at its Claimable amount.
_Avoid_: Row, entry

**Claimable amount**:
What a Bill is claimed for: the higher of its printed amount and what was paid for it, less the partial Refunds on it claimed net, remarked "₹200.00 refunded". It is more than the printed amount only for the Expense's only Bill, when the Payment is higher and the Claimant has said why (remarked "Bill ₹300.00; paid ₹350.00: <reason>"), and never by more than the Refunds and amounts written off leave of the Payment. On a submitted Claim a Bill stays claimed at what it was sent for. The Bill itself keeps its printed amount.
_Avoid_: Net amount, adjusted amount

**Reimbursement**:
The single bank credit from the university that pays a Claim in full.
_Avoid_: Payout, settlement

**Owed to university** (retired):
Not kept by Dues (owner, 12 Dec 2026). Money a Claimant may owe back for a Bill the university paid, but which was returned, partly refunded or not claimed, is sorted outside Dues.
_Avoid_: Clawback, negative claim

**Ledger**:
The record of every Claim line ever submitted by any Claimant, used to stop a Bill being claimed twice, including by two different people.
_Avoid_: History, filed list

**Different bill** (said by an admin):
An admin's word that a document refused because its number and amount match a bill already claimed is in fact another bill, so Dues takes it in and that Ledger match no longer stops it, for as long as the Bill keeps that number and amount. Never said of the same file, nor by an admin of their own document.
_Avoid_: Override, force add, not a duplicate

## Statements

**Statement line**:
One row of a bank or card statement: a Payment, a Refund, a Reimbursement, or something unrelated to the lab. Only used when a Claimant back-fills past Expenses.
_Avoid_: Transaction, entry

**Back-fill**:
Recording Expenses after the fact from a bank or card statement, for payments that were never logged when they happened.
_Avoid_: Retro upload, reconciliation, import

## Attention

**Attention item**:
Something in a Claimant's books that needs them now, such as goods late, a refund owed, a Claim unpaid, or a shared bill another holder returned (record your own part if it came back too). It exists exactly while its condition holds and goes away by itself when the condition ends; nobody dismisses it.
_Avoid_: Notification, alert, task, to-do

**Notice**:
A one-time message telling a Claimant what Dues, an admin, or another Claimant did to their books without them, such as "Invoice added" after an automatic attach, or "Someone else claims this bill" after an admin's pick. Unlike an Attention item it needs nothing done: it stays until the Claimant acknowledges it, or until what it reports can no longer be undone, and it never comes back.
_Avoid_: Attention item, toast, notification

**Nudge**:
A reminder Dues sends to a Claimant's devices outside the app: "What was it for?" right after a payment is logged, and once a day, at the time the Claimant chose, when they have Attention items. Only devices where the Claimant turned reminders on get it; ignoring it changes nothing, and everything it says is also in the app.
_Avoid_: Notification, alert, push (for the reminder itself)

**Same thing**:
The answer to a Possible duplicate that says two Expenses of one Claimant are one. The Claimant is asked "Keep which?"; the other Expense closes as a duplicate of the kept one. Its Bills with a document join the kept Expense, except one whose document the kept Expense already has, which is merged into that Bill so one invoice never shows twice; a Bill still waiting for its document stays behind. Its notes are not moved: the kept Expense shows them, marked as the duplicate's. Undo puts everything back as it was. Across two Claimants the same answer is a Payback instead.
_Avoid_: Merge Expenses, delete the duplicate
