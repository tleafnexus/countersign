# Countersign

A small, self-hosted registration portal. People register a program, confirm their email address, and get a
signed license key. The program checks the key by itself, so it keeps working whether or not Countersign is
running.

- **[Connection standard](docs/connection-standard.md):** what a program must add to work with Countersign
- **[Design plan](docs/design-plan.md):** what was decided, and why
- **[Sample keys](test/sample-keys.json):** for a program's own tests

## Install

You need Docker, a web address served over HTTPS by a reverse proxy or tunnel, and an account with a mail service.

1. Copy `docker-compose.yml` and `.env.example` to a folder on the server, and rename the second one to `.env`.
2. Fill in `.env`. Save `COUNTERSIGN_SECRET` in a password manager too.
3. Run `docker compose up -d`.
4. Point the proxy or tunnel for your public address at port **7229**.
5. Open the admin page at `http://<server>:7230` from your own network, and sign in.
6. Under **Programs**, add the first one. Save the private half of its spare key when it's shown, because it's shown only once.
7. Register a test copy on the public site from start to finish.

> **Port 7230 is the admin page.** Never forward it to the internet or put it behind the public proxy.

If you use SMTP2GO, add the domain in `MAIL_FROM` under *Sending → Verified Senders* and create its DNS records first.
Use a `MAIL_FROM` address that can receive replies, or set `CONTACT_EMAIL`.

## Everyday use

| To do this | Go to |
| --- | --- |
| See who registered, search, filter, or export to CSV | Registrations |
| Give someone a Supporter or Lifetime key | Open their registration, change the kind, and save |
| Issue a key without the public form | Registrations → Add a registration |
| Fix a name, re-send a key, or erase someone's details | Open their registration |
| Void a mistaken, duplicate, test or refunded license, or undo that | Open their registration. To find voided ones, set Status to Voided |
| Get the public keys to build into a program | Programs → the program |
| Check on email or backups | Email, System |

Countersign emails `ADMIN_EMAIL` about each registration, and sends a summary every Monday. If the summary stops, check on it.

## Updates

```
docker compose pull && docker compose up -d
```

If you run it from a Git copy of this repository, `git pull && docker compose up -d --build` works too.

The database updates itself when needed, after saving a copy named `before-update-…` in the backup folder.

## Backups

A backup is made every night in the backup folder and kept for 30 days. **System → Back up now** makes one right away.
`COUNTERSIGN_SECRET` and the spare keys are not in the backups.

To restore one:

```
docker compose stop
docker compose run --rm countersign node tools/restore.js countersign-YYYY-MM-DD_HHMM.sqlite
docker compose up -d
```

The database it replaces is kept in the data folder. Erasing someone's details doesn't reach backups made
earlier, so after restoring an old one, erase them again.

## If a signing key is lost or stolen

Go to **Programs → the program → Switch to the spare** and paste in the private half you saved. If the old key was
stolen, tick the box, and everyone it signed for is sent a new key. Then add the new public key it shows you to the
program's next release. If `COUNTERSIGN_SECRET` is lost, choose a new one, restart, and switch to the spare the same way.

## Development

Needs Node.js 22 or later.

```
npm ci
npm test
COUNTERSIGN_SECRET=$(openssl rand -base64 32) ADMIN_PASSWORD=at-least-12-characters npm start
```

| File | What it does |
| --- | --- |
| `server/keys.js` | Signs and checks keys. Needs nothing else, so other Node programs can copy it |
| `server/core.js` | Programs, registrations, licenses and signing keys |
| `server/public.js`, `server/admin.js` | The public site with the requests programs make, and the admin page |
| `server/mail.js`, `server/backup.js`, `server/jobs.js` | Sending, backups, and what runs when |
| `tools/make-samples.js` | Makes new sample keys. Programs that copied the old ones need the new file |

No license has been chosen for this code yet, so all rights are reserved.
