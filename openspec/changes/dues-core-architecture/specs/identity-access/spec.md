## ADDED Requirements

### Requirement: Sign-in through Zitadel
The system SHALL authenticate users only through Zitadel (OIDC authorization code with PKCE, confidential web client, project "Dues"), SHALL key each user on the Zitadel subject and not on email, and MUST NOT store local passwords or keep a second user database beyond the Claimant profile. The system SHALL check the ID token itself (signature, issuer, audience, authorized party, expiry, issue time, nonce) before trusting any claim in it, and MUST NOT store Zitadel's tokens.

#### Scenario: First sign-in creates a profile
- **WHEN** a user with a valid Zitadel session and the `claimant` role signs in for the first time
- **THEN** the system creates a Claimant profile keyed on the Zitadel subject with name and email from Zitadel

#### Scenario: Later sign-in refreshes name and email
- **WHEN** a Claimant whose name or email changed in Zitadel signs in again
- **THEN** the same Claimant profile now carries the new name and email

#### Scenario: Email change keeps the account
- **WHEN** a Claimant's email changes in Zitadel
- **THEN** the same Claimant profile is used because the subject is unchanged

#### Scenario: Return to where the Claimant was going
- **WHEN** a signed-out person opens a page of Dues and then signs in
- **THEN** the system brings them back to that page, and never to a page outside Dues

### Requirement: Role gate
The system SHALL read roles only from Zitadel's project roles claim for the "Dues" project, and MUST ignore `groups` and every other custom claim. The system SHALL grant access only when that claim contains `claimant`, and SHALL give no access, and no self-service onboarding, to a user without it. The `admin` role MUST be recognised as a separate role that may see and do everything in the app, across all Claimants (including other Claimants' Expenses, Bills and Claims), except another Claimant's Advance (see "Advance is a personal amount on a Fund"); every admin action on another Claimant's data MUST be written to the audit log with the admin as actor. Access needs the `claimant` role: there are no admin-only accounts. Roles are granted and reviewed outside the app, in the Zitadel console for now. Roles are read at sign-in and kept with the session; every page except the login and the sign-in steps needs a session.

#### Scenario: Missing role
- **WHEN** a user signs in through Zitadel without the `claimant` role
- **THEN** the system shows no data and offers no way to request access in the app

#### Scenario: Roles in groups do not count
- **WHEN** a user's token carries `claimant` only in `groups` or another custom claim
- **THEN** the system treats them as having no role

#### Scenario: Role removed
- **WHEN** a Claimant's `claimant` role is removed in Zitadel
- **THEN** the system refuses them at their next sign-in, or once their session's Zitadel token lifetime passes, whichever comes first

#### Scenario: Admin without the claimant role
- **WHEN** a user signs in through Zitadel with the `admin` role and without the `claimant` role
- **THEN** the system shows no data

### Requirement: Sessions
The system SHALL keep each sign-in as a session on the server, holding no Zitadel token, and SHALL end it 7 days after its last use, 30 days after the sign-in, or when the Zitadel token's lifetime passes, whichever comes first; after that the person signs in again. Sign-out SHALL end the Dues session only, leaving the Zitadel session as it is.

#### Scenario: Idle session
- **WHEN** a Claimant has not used Dues for 7 days
- **THEN** their next request goes to the login

#### Scenario: Absolute limit
- **WHEN** 30 days have passed since a Claimant signed in, however often they used Dues
- **THEN** their next request goes to the login

#### Scenario: Zitadel token lifetime
- **WHEN** the lifetime of the Zitadel token a session was opened with passes
- **THEN** the next request goes to the login, where Zitadel is asked again

#### Scenario: Sign out
- **WHEN** a Claimant chooses Sign out
- **THEN** their Dues session ends and they are on the login
- **AND** their Zitadel session is untouched

### Requirement: Demo login on dev
The system SHALL offer, only where no Zitadel settings exist and the demo login is switched on, a login that picks one of three fictional people: Dexter (`claimant`), Mickey (`claimant` and `admin`) and Courage (no role). The system MUST NOT start with neither Zitadel settings nor the demo login switched on, MUST refuse a session made by the demo login wherever Zitadel settings exist, and MUST NOT show any demo person on a login that has Zitadel settings.

#### Scenario: Demo person without a role
- **WHEN** Courage is picked on the demo login
- **THEN** the system shows the refused state, as for a Zitadel user without the `claimant` role

#### Scenario: Demo session where Zitadel is set
- **WHEN** a session made by the demo login reaches a Dues that has Zitadel settings
- **THEN** the request goes to the login

#### Scenario: No sign-in configured
- **WHEN** the web process starts with neither Zitadel settings nor the demo login switched on
- **THEN** it refuses to start

#### Scenario: Demo login on an https origin
- **WHEN** the web process starts with the demo login switched on and an https app origin
- **THEN** it refuses to start, so production can never fall back to the demo login

### Requirement: Login states
The login SHALL say what happened in the approved words only (`app/login/words.ts`), and nothing else. Its resting line is "God knows what you spent." and "Finance doesn’t.", with the pill "Sign in with Zitadel". A failure keeps "Nothing you did." with the next step, and its pill says "Try again". A refused address SHALL come only from a one-minute cookie, never from the URL, and SHALL be shown once. Every state but resting is also said once to a screen reader.

#### Scenario: Resting
- **WHEN** a person without a session opens the login
- **THEN** it shows "God knows what you spent." and "Finance doesn’t." with the pill "Sign in with Zitadel"

#### Scenario: Signed out
- **WHEN** a Claimant signs out
- **THEN** the login rests as above and a screen reader hears "Signed out."

#### Scenario: Signing in
- **WHEN** a person presses "Sign in with Zitadel"
- **THEN** the browser leaves for Zitadel at once and a screen reader hears "Signing in with Zitadel."
- **AND** when they come back with a session, the pill says "Signing in…", a screen reader hears "Signed in.", and the page goes on to where they were going, or Home

#### Scenario: Refused
- **WHEN** Courage (courage@example.org) signs in without the `claimant` role
- **THEN** the login shows "courage@example.org has no access to Dues." and "Ask a makerspace admin for access.", with the pill "Use another account"
- **AND** the address is gone when the login is opened again
- **AND** "Use another account" opens Zitadel's account chooser, so the same account is not handed straight back

#### Scenario: Zitadel unreachable
- **WHEN** Zitadel does not answer (no connection, a timeout, or a 5xx) while a sign-in starts or finishes
- **THEN** the login shows "Zitadel isn’t answering." and "Nothing you did. Try again in a minute.", with the pill "Try again"

#### Scenario: Sign-in didn't finish
- **WHEN** Zitadel answers but the sign-in cannot complete: the person cancels at Zitadel, the state does not match, Zitadel refuses the code or answers 4xx or unreadable, the ID token is refused, or the session cannot be saved
- **THEN** the login shows "Sign-in didn’t finish." and "Nothing you did. Try again.", with the pill "Try again"

#### Scenario: Profile missing
- **WHEN** Zitadel's ID token carries no name or no email
- **THEN** the login shows "Zitadel didn’t send your name or email." and "Nothing you did. Tell a makerspace admin.", with the pill "Try again"

#### Scenario: Session expired keeps the page
- **WHEN** Mickey's session has ended and he opens a page of Dues
- **THEN** the login shows "Signed out after a while." and "Sign in to pick up where you left off.", with the pill "Sign in with Zitadel"
- **AND** once he signs in he is back on that page

### Requirement: Claimant profile
The system SHALL keep for each Claimant the full name, employee code and designation the university form needs. Zitadel supplies only name and email, so the full name starts as the sign-in name, which the Claimant can change, and the employee code and designation are entered once by the Claimant. The profile holds no Approvers field: each Fund's mail builder holds its own To and CC, which a Claimant's personal version of the Fund can change (see claims).

#### Scenario: Profile gaps filled once
- **WHEN** a Claimant first signs in
- **THEN** the full name starts as the sign-in name, which the Claimant can change
- **AND** employee code and designation are empty
- **AND** the Claimant can enter them once and they are reused on every Claim
- **AND** a later sign-in never changes the full name

#### Scenario: Claim blocked by an incomplete profile
- **WHEN** a Claimant without an employee code builds a Claim form
- **THEN** the system asks for the missing field before producing the form

#### Scenario: No Approvers field
- **WHEN** a Claimant opens their profile
- **THEN** it has no Approvers field, and recipients come from the Fund's To and CC

### Requirement: Claimant-defined Payment methods
The system SHALL let each Claimant define, rename and archive their own Payment methods (for example a savings account, a credit card, a UPI app), MUST NOT hard-code or seed any Payment method, and SHALL let each carry optional match hints (bank name, card last four digits, UPI handle) used to recognise it on a payment confirmation. The entry-without-a-bill sheet and the payment prompt SHALL preselect the Claimant's own active Payment method whose label is "Cash" (case-insensitive, trimmed), and none when they have none.

#### Scenario: Method with hints
- **WHEN** a Claimant defines "Travel card" with the hint "card ending 1234"
- **THEN** a payment confirmation showing a card ending 1234 is matched to "Travel card"

#### Scenario: Archived method
- **WHEN** a Claimant archives a Payment method
- **THEN** it is no longer offered for new Payments
- **AND** existing Expenses that used it keep it

#### Scenario: Default Cash
- **WHEN** a Claimant has an active Payment method labelled " cash " and opens the entry-without-a-bill sheet
- **THEN** that method is preselected

#### Scenario: Default Cash on the payment prompt
- **WHEN** the same Claimant opens the payment prompt
- **THEN** that method is preselected

#### Scenario: No Cash method
- **WHEN** a Claimant has no active Payment method labelled "Cash"
- **THEN** no Payment method is preselected and none is created for them

#### Scenario: Archived Cash
- **WHEN** a Claimant's only method labelled "Cash" is archived
- **THEN** no Payment method is preselected

#### Scenario: Methods are private
- **WHEN** one Claimant defines a Payment method
- **THEN** other Claimants do not see it

#### Scenario: Paid with on a new payment
- **WHEN** a Claimant with active methods "HDFC card" and "Cash" opens the Payment sheet or the entry-without-a-bill sheet
- **THEN** "Paid with" offers Cash and HDFC card, alphabetical, Cash chosen, and the payment records the one they choose

#### Scenario: Settings is always one's own
- **WHEN** an admin by session opens Settings
- **THEN** it lists only their own Payment methods, Purposes and private Funds, with every team Fund, and refuses a change naming another Claimant's (settings spec 28 Dec 2026, owner question 3; the admin's wider reach, D6, stays for other screens)

### Requirement: Claimant time zone
The system SHALL store an IANA time zone for each Claimant, defaulting to Asia/Kolkata and suggested from the browser on first sign-in, and SHALL use it for display, "today", reminder ageing and the submission month of a Claim name.

#### Scenario: Default zone
- **WHEN** a Claimant's browser reports no usable zone on first sign-in
- **THEN** the zone is Asia/Kolkata

#### Scenario: Suggested zone
- **WHEN** a Claimant's browser reports Europe/Berlin on first sign-in
- **THEN** the system suggests Europe/Berlin and applies it only after the Claimant confirms

#### Scenario: One spelling stored
- **WHEN** a Claimant saves a zone by an old name, as a browser lists it or reports the device's, such as Asia/Calcutta
- **THEN** the system stores its IANA name, Asia/Kolkata

#### Scenario: Zone decides the month
- **WHEN** a Claimant in Asia/Kolkata submits at 01:00 IST on 1 December, which is 19:30 UTC on 30 November
- **THEN** the Claim's submission month is December

### Requirement: Notification preferences
The system SHALL store per device whether Web Push is on (one push subscription per device, turned on and off in Settings, "Reminders on this device"), and per Claimant the time of the daily nudge (09:00 until set), and MUST NOT send a push to a device where it is off. A Claimant has push off when no device has it on. A device's push is on for the person who last turned it on there, and Settings shows it on only when Dues has this browser stored for the signed-in person. Signing out turns it off on that device. See reminders for what is sent.

#### Scenario: Push off
- **WHEN** a Claimant has Web Push off
- **THEN** no push is sent to that Claimant

#### Scenario: Browser says no
- **WHEN** a Claimant turns reminders on and the browser refuses permission
- **THEN** reminders stay off on that device and Settings says how to allow notifications

#### Scenario: Daily time
- **WHEN** a Claimant sets the daily nudge to 09:00
- **THEN** the daily nudge is due from 09:00 in that Claimant's zone, once that day

#### Scenario: Sign-out
- **WHEN** a Claimant signs out on a device with reminders on
- **THEN** reminders are off on that device and no push reaches it

### Requirement: People for Orderers and Payback payees
The system SHALL keep one team list of Persons (name, optional UPI handle, optional link to a Claimant), names visible to every Claimant, for use as Orderer and as Payback payee, filled only by each Claimant's first sign-in (linked), a name typed under "Ordered by" ("Daisy joins the names everyone can pick."), and a payee answered "Paying someone back". Each Claimant has their own Person, whatever names others share. Among unlinked Persons the same name (any case, any run of spaces, tabs or line breaks, ends trimmed) is one Person, by one rule in the app and in the database. A typed name is never refused: it names the unlinked Person of that name, else the one linked Person of that name, else a new unlinked one; two people adding one new name at once get one Person. A Claimant may be linked to several (a payee linked by their yes to a Payback link); a linked Person is never re-linked. There is no screen to manage the list yet.

#### Scenario: Linked Person
- **WHEN** a Person is linked to a Claimant
- **THEN** that link is available when offering a Payback link (see paybacks)

#### Scenario: Unlinked Person
- **WHEN** a Person has no Claimant link
- **THEN** the Person can still be chosen as Orderer or payee

### Requirement: Admin sees everything
The system SHALL let a user with the `admin` role read and act on every Claimant's data, except another Claimant's Advance, SHALL record the acting admin in the audit log for each change, and SHALL record in the audit log, as a read entry with the admin as actor and the Claimant as owner, each time an admin opens another Claimant's Expense, Order or Claim. A Claimant's own reads are not logged.

#### Scenario: Admin views another Claimant's Claim
- **WHEN** an admin opens another Claimant's submitted Claim
- **THEN** the system shows it in full

#### Scenario: Admin read audited
- **WHEN** an admin opens another Claimant's Expense, Order or Claim
- **THEN** the audit log records a read entry with the admin as actor and the Claimant as owner

#### Scenario: Own reads not logged
- **WHEN** a Claimant opens their own Expense, Order or Claim
- **THEN** no read entry is written

#### Scenario: Admin change audited
- **WHEN** an admin corrects another Claimant's Expense amount
- **THEN** the audit log records the admin as actor and the Claimant as owner

### Requirement: Every Claimant's bills are read, with no opt-in
The system SHALL have every Claimant's bills read by the bill reader, the Claude Code CLI on the server (owner decision C1), and MUST NOT keep a per-Claimant setting that allows or stops it.

#### Scenario: New Claimant
- **WHEN** a new Claimant signs in for the first time and uploads a bill
- **THEN** the Claude Code reader reads it, and no setting was asked for or offered

#### Scenario: No setting
- **WHEN** a Claimant opens Settings
- **THEN** there is no setting for who reads their bills

### Requirement: Advance is a personal amount on a Fund
The system SHALL keep per Claimant and Fund whether the Advance is on and, when on, one total amount in paise, off by default, and MUST NOT share it with any other Claimant, even on a team Fund and even with an admin: it is an exception to "admin may see everything". The system MUST NOT keep top-up or return records: the Claimant edits the total. See expense-tracking for the balance.

#### Scenario: Default off
- **WHEN** a new Claimant signs in for the first time
- **THEN** their Advance is off on every Fund

#### Scenario: Turn on
- **WHEN** a Claimant turns the Advance on for Makerspace and enters ₹10,000.00
- **THEN** their Makerspace Advance total is ₹10,000.00

#### Scenario: Edit the total
- **WHEN** the Claimant changes the total to ₹15,000.00
- **THEN** the total is ₹15,000.00 and no top-up record is made

#### Scenario: Never shared
- **WHEN** a Fund is shared with the team and one Claimant has an Advance on it
- **THEN** other Claimants see no Advance on that Fund and their own is unaffected

#### Scenario: Not shown to an admin
- **WHEN** an admin looks at a Claimant's Fund with an Advance on
- **THEN** the admin sees no Advance total, balance or block for that Claimant

### Requirement: Fund sharing and edit rights
The system SHALL keep a new Fund private to its creator, SHALL make it a team Fund when the creator chooses "Share with team", and SHALL let only an admin and the Fund's creator edit the team version. Any Claimant MAY make a personal version of a team Fund's mail, form, file-name pattern or "What for?" hint that affects only them (see claims). Every admin edit of a team Fund MUST be written to the audit log with the admin as actor.

#### Scenario: Private by default
- **WHEN** a Claimant creates a Fund
- **THEN** only they can see and use it

#### Scenario: Share with team
- **WHEN** the creator chooses "Share with team"
- **THEN** every Claimant can use the Fund

#### Scenario: Who edits the team version
- **WHEN** a Claimant who is neither an admin nor the creator tries to edit the team version
- **THEN** the system refuses, and offers "my version" instead

#### Scenario: Admin edit
- **WHEN** an admin edits a team Fund's mail
- **THEN** it takes effect for every Claimant without a personal version and the audit log records the admin as actor

#### Scenario: Creator edit
- **WHEN** the creator edits the team version
- **THEN** it takes effect for every Claimant without a personal version
