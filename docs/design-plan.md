# Countersign design plan

Countersign is a small self-hosted registration portal. Someone registers a program, confirms their email, and receives a signed key that the program checks by itself. Installed programs never depend on Countersign to keep running, so an outage only affects new registrations and re-sent or updated keys.

See the [README](../README.md) for how to run it.

## Decisions

All of these are settled. Question 7 can be revisited at any time.

| # | Question | Status | Answer |
| --- | --- | --- | --- |
| 1 | Should PACT adopt the six clarifications to its key format? | Decided | Yes, before any copy of PACT that checks keys is released |
| 2 | How long is the grace period after a term key expires? | Decided | 90 days, then read-only |
| 3 | When does PACT need read-only mode? | Decided | With the first paid edition. Until then, an expired key only shows a notice |
| 4 | What happens if someone removes an expired term key? | Decided | PACT remembers it and stays read-only until a valid key is entered |
| 5 | Which registration fields are required? | Decided | Entity, contact name and email. Role, type of employer (public, private or non-profit) and use case are optional. Each product has its own page, so product isn’t a question on the form |
| 6 | What web address will the portal use, and which mail service sends for it? | Decided | countersign.steadlinesystems.com, sending through SMTP2GO |
| 7 | Should the Countersign repository stay public? | Public for now | It can go private around a paid edition. Reading the code doesn’t let anyone make a key, because that takes the private signing key, which is never in the repository |
| 8 | Can people register from inside PACT, and receive upgraded keys there? | Decided | Yes, for any program that follows the connection standard. The daily check for updated keys is off by default |

## What is already decided

- **Name:** Countersign for now. Trademarks and domains have not been checked.
- **Products:** PACT first, then BargainFlow, and possibly GoodCopy.
- **Licenses:** free and lifetime at the start, with room to add paid term licenses later.
- **Purpose:** to see who registered. As with [Immich’s product keys](https://immich.app/blog/immich-product-keys), registering unlocks nothing.
- **Email:** a registrant confirms their address before a key is issued.
- **Offline:** programs keep working when Countersign is down.
- **Hosting:** Docker, with as little monitoring and updating as possible.
- **Standard:** Countersign owns the [connection standard](connection-standard.md), and PACT and every other program build to it.

**Left out of the first version:** payments, customer accounts, key revocation, usage tracking and install check-ins.

## How registration works

```mermaid
flowchart LR
  R[Registrant] <-->|website| C[Countersign<br>signs keys, keeps the records]
  O[Owner] -->|private admin port| C
  C --> M[Mail service] --> I[Registrant's inbox]
  I -->|confirmation link, then key| R
  R -.->|an admin pastes the key| P[PACT<br>checks it offline]
```

1. Each product has its own registration page. The registrant opens the one for their program, such as `/pact`, and fills in the form. Countersign fills in the product from the page, so nobody has to choose it.
2. Countersign saves the request as unconfirmed and emails a link that lasts 72 hours.
3. The link opens a page with a **Confirm and get my key** button. Opening the link alone does nothing, because workplace mail filters often open links before a person does.
4. Pressing the button issues the key, shows it on screen with a copy button, and emails it. The product is written inside the key and in the owner’s records.
5. An admin pastes the key into PACT. This works on networks with no outside access.

**Lost key:** the registrant enters their email and Countersign re-sends the same key. The page gives the same answer whether or not the address is registered, so nobody can use it to look up who registered.

**Email that never arrives:** The owner can confirm a registration by hand and pass the key along another way.

**Public form:** it only issues `registered` keys. The owner issues `supporter` and `lifetime` keys from the admin page.

## Registering from inside PACT

The connection standard gives the exact details for any program. PACT sends the registration and installs the key itself, and can later pick up an upgrade from `registered` to `supporter` or `lifetime`. Pasting a key always stays available, because some networks block outside connections.

**First registration**

1. A site admin fills in the registration form inside PACT. The page says what will be sent and where.
2. PACT sends the form to Countersign, along with a random pickup code that only that copy of PACT knows.
3. The registrant confirms through the emailed link, as on the website.
4. PACT uses its pickup code to collect the key, checks the signature, and installs it.

**Upgrades**

The owner changes the kind on the admin page, and Countersign issues a new key and emails it. PACT picks it up the next time it asks. Countersign can’t push it, because it usually can’t reach a program inside someone else’s network.

- PACT asks when an admin presses **Check for an updated key**, or once a day if they turn that on. The daily check is off by default.
- PACT sends only its current key, which proves which registration it belongs to. It sends no usage information.

**Safeguards**

- PACT installs a new key only if the signature is valid and the product and registration ID match.
- A check can never remove a key, lower its kind, or add or shorten an end date. Anything like that has to be pasted in by an admin. Once there is a paid edition, there is one exception: PACT can add an end date if an admin pressed the button and agrees to the date shown.
- The new key keeps the original issue date, so grandfathering still holds.
- If Countersign can’t be reached, PACT says so and carries on as before.

**Effort:** modest. Countersign needs two small additions, one to accept a registration and one to hand over a key. PACT needs the form, the update button and the daily-check setting.

**RM-49.8 needs an exception:** it says PACT “never contacts any server”. The new wording could be: PACT contacts only Countersign, and only when a site admin registers, checks for an updated key, or turns on the daily check.

## Key format

Countersign owns the key format and everything else a program needs to connect. The official version is the [Countersign connection standard](connection-standard.md), and this section is a summary.

A key has three parts separated by periods, and comes to about 280 characters:

```
PACT1.<payload>.<signature>
```

The payload is this JSON, encoded as base64url. The signature is Ed25519.

```json
{"v":1,"product":"pact","kid":"k1","id":"R-0001",
 "entity":"Valencia County ECC","contact":"J. Smith",
 "kind":"lifetime","issued":"2027-02-01"}
```

These rules come from PACT’s original format in RM-49.8:

- PACT ignores fields it doesn't recognize, and rejects a key with an unknown `v`.
- `expires` is reserved as an optional date. Free keys never carry it.
- Keys never contain an email address or phone number.
- PACT accepts a list of public keys by `kid`, so signing keys can be replaced.

### Agreed additions

These six points are now part of the standard. PACT needs them before it checks its first key, because installed copies are hard to change later.

| # | Rule | Why |
| --- | --- | --- |
| 1 | Sign the text `PACT1.<payload>` exactly as it appears in the key. Use base64url without `=` padding. | RM-49.8 says "exactly those payload bytes", which could mean the JSON or its encoded text |
| 2 | Accept a validly signed key with an unknown `kind`, and display the kind as written. | A later kind, such as a paid term, won't be rejected by older copies |
| 3 | Reject a key whose `product` isn't `pact`. | A BargainFlow key can't register PACT |
| 4 | Use a separate signing key for each product. | A leaked key for one product can't be used to forge another's |
| 5 | Build two public keys into PACT: `k1` for daily use and `k2` as a spare. | If `k1` is lost, Countersign switches to `k2` and existing copies accept the new keys |
| 6 | Remove spaces and line breaks from a pasted key before checking it. | Email programs often wrap long lines |

Other products would use the same layout with their own prefix, chosen when each one adds registration.

## Expiry, for future paid licenses

These rules only concern paid term keys. Free and lifetime keys carry no end date, so none of it can affect them. Countersign sets the date, and the program enforces it.

| Phase | Example for a key that expires 2028-06-30 | What happens |
| --- | --- | --- |
| Active | Through 2028-05-30 | Everything works |
| Renewal notice | 2028-05-31 to 2028-06-30 | Everything works, and site admins see a notice |
| Grace, 90 days | 2028-07-01 to 2028-09-28 | Everything works, and the notice says when editing will stop |
| Read-only | From 2028-09-29 | Creating and editing stop until a new key is entered |

**What always works in read-only:**

- Viewing, searching, printing and exporting
- Backups and restores
- Signing in, and removing a person’s access
- Entering a new key, which restores editing at once without a connection

**Removing an expired key:** an unregistered copy of PACT has full editing, so deleting an expired key would otherwise bring editing back. PACT would remember that a term key was used. Someone determined could still get around this, which is acceptable for an honor system.

**When to build it:** PACT can start by showing only a notice when a key has expired. No term keys will exist until there is a paid edition, so read-only mode can ship with that edition.

**RM-49.8 needs a wording change:** it says registering “never unlocks or removes anything”. That stays true for free keys, but needs an exception for an expired term key.

**Open question for PACT:** should staff still be able to acknowledge policies in read-only? The recommendation is yes, because those acknowledgments are records an agency may need.

## Records, admin page and security

### What Countersign stores

| Record | Contents |
| --- | --- |
| Product | Name, page address, key prefix, email wording |
| Signing key | Product, `kid`, public key, encrypted private key, whether it is in use |
| Registration | ID, product, entity, contact, role, type of employer, email, use case, confirmed date, private notes. Type of employer is never put in the key |
| Issued key | The exact key text, kind, issue date, optional end date, registration it belongs to |
| Activity log | Keys issued and re-sent, corrections, voids, admin sign-ins |

Countersign keeps the exact key text, so a re-sent key is identical to the original. If a name needs correcting, the replacement key keeps the original issue date. That date is the proof for grandfathering.

### Admin page

- List, search and filter registrations by product, kind, type of employer and date, and export them to CSV. Totals show how many are public, private and non-profit.
- Re-send a key, correct a registration, or confirm one by hand.
- Void a license made by mistake, or one that was a duplicate, a test or refunded. It leaves the list and totals, and its key is no longer sent or updated. The record and ID stay, and a void can be undone. A copy that already has the key keeps working.
- Issue a key of any kind by hand, such as Lifetime keys for the first test sites.
- Add a product, create its signing keys, and copy the public key to build into the program.

### Security

- **Admin access:** the admin page runs on its own port, which is never exposed to the internet. It also needs a password.
- **Private keys:** they are encrypted in the database with a secret kept outside it. A stolen backup alone can’t be used to issue keys.
- **Spare key:** the private half of `k2` is downloaded once, kept offline, and not left on the server.
- **Form abuse:** limits per visitor and per email address, a hidden field that catches bots, and a daily cap on outgoing mail.

### Privacy

- The form says what is collected, why, and what will appear inside the key.
- Product news is a separate checkbox, off by default.
- Unconfirmed requests are deleted after 30 days.
- If someone asks to be removed, their contact details are erased. The ID, entity, type of employer, kind and issue date stay as proof of the license.

## Hosting and upkeep

Countersign runs as one Docker container with a SQLite database file. The public site will be countersign.steadlinesystems.com, reached over HTTPS through a reverse proxy or a tunnel.

**Technology:** the same tools PACT already uses, which are Node.js, Express, SQLite and Nodemailer. That leaves one set of tools to know and update. Node.js 24 is the suggested version, with [security support until April 2028](https://endoflife.date/nodejs).

**Email:** SMTP2GO sends the mail. Its free plan allows [1,000 emails a month and 200 a day](https://support.smtp2go.com/hc/en-gb/articles/223087947-Free-Plan). Each registration uses three: two to the registrant and one notice to the owner. That covers about 330 registrations a month. The domain steadlinesystems.com needs to be verified with SMTP2GO, and needs a DMARC record, so the mail reaches government inboxes. Past the monthly limit, SMTP2GO rejects mail instead of holding it, so Countersign keeps failed messages and retries them.

**Backups:** a nightly copy goes to a second folder or disk and is kept for 30 days, as PACT does. The encryption secret and the spare signing key go in a password manager, since neither is in the backup.

**Monitoring:** Countersign emails the owner for each new registration, and sends a weekly summary with the last backup time. If the weekly email doesn’t arrive, something needs attention.

**Updates:** GitHub builds the image and proposes dependency updates automatically. The owner installs a new version by pulling the image, and the database updates itself on start after making a backup.

### If something goes wrong

| Problem | Effect on installed programs | Fix |
| --- | --- | --- |
| Countersign is down | None | Restart it. Only new registrations and re-sends wait |
| The database is lost | None | Restore last night’s backup |
| The encryption secret or `k1` is lost | None. Existing keys keep working | Switch to the spare `k2` |
| A private key is stolen | Forged keys would look genuine | Switch to `k2`, and remove the stolen key from the next PACT release. Keys signed with it then need replacing |

## Build order

Steps 2 to 5 are built, along with Countersign’s side of registering from inside a program. In step 1, PACT still has to update RM-49.8. Steps 6 and 7 come after that.

1. **Settle the standard.** The owner approves the connection standard, and PACT updates RM-49.8 to follow it.
2. **Signing and the shared test.** Countersign creates keys and a file of sample keys, all signed with a test-only key pair.
3. **Registration.** The form, confirmation email, key page and lost-key page.
4. **Admin page.** Search, re-send, corrections, export and issuing by hand.
5. **Packaging.** The Docker image, backups, a tested restore, the weekly email and setup instructions.
6. **Go live.** Create the real PACT signing keys, build both public keys into PACT, and issue Lifetime keys to the first test sites.
7. **BargainFlow.** Add it as a second product.

PACT still needs its own side of registering from inside the program. The website form comes first either way, because blocked networks will always need it.

### The shared test

Both projects test against the same file of sample keys. PACT must accept or reject each one as listed:

| Sample key | Expected result |
| --- | --- |
| One of each kind, including a name with accented letters | Accepted |
| Split across lines with extra spaces | Accepted |
| Contains an extra field, or an unknown `kind` | Accepted |
| Signed with the spare key | Accepted |
| Carries a past `expires` date | Recognized, and shown as expired |
| One character changed | Rejected |
| Unknown `v`, unknown `kid`, or another product | Rejected |

A rejected key only shows a message. It never affects what PACT can do.

### Possible later additions

- Paid term licenses, with payments and renewal reminders by email
- An optional check-in for the owner’s own installs, showing each program’s version and when it was last seen. PACT is excluded, because RM-49.8 doesn’t allow it to report on itself
