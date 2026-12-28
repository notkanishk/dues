# One strict payee rule for screenshots, payment parts included

A payment screenshot attaches by itself to an existing Expense, or to a Payment part waiting for its screenshot, only when its payee can be read and matches: the shop, the recorded payee or a learned alias, and for a part joined from another Payment, that Payment's shop too. A screenshot whose payee can't be read never attaches by itself; it becomes its own Expense, which the Claimant joins in one tap from the payment page ("Already in Dues?"). Parts use the same rule as Expenses, not a looser one.

## Considered Options

- **An unreadable payee rules nothing out, for parts** (the parts design draft): rejected. A part needs only its exact amount, and round amounts repeat, so a screenshot of an unrelated payment could land silently on the wrong part and close it. A wrong attach is money that looks settled when it is not; a new Expense is one tap to join.
- **Two rules, strict for Expenses and loose for parts**: rejected. Two ways to decide one fact, which the owner ruled out on 28 Dec 2026 ("only one method to get or set any information").

## Consequences

- A screenshot with a smudged or missing payee always shows up as its own payment, never as nothing. The cost is one extra tap.
- Deleting a Payment that has another Payment joined into it as a part is refused ("Remove its joined parts first, then delete it."), so every Delete keeps its Undo. Typed-in parts go with the Payment, with Undo.
- Loosen the rule only from real cases that show joins are too frequent (owner, 22 Dec 2026: new money rules only from real cases). `openspec/changes/dues-core-architecture/specs/bill-matching/spec.md` holds the scenario "Unreadable payee, one payee rule with payment parts".
