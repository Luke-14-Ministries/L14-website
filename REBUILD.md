# Rebuilding the site from scratch

What to do if we lose the Supabase account, have to leave Vercel or Cloudflare, or lose the PC that makes
the backups. Written 3 Dec 2026 (Lawrence). **This file is public, like the whole repository: it names
things and gives steps, never a value.** Every password, key and secret is in Bitwarden, under the item
names given here; the account owners are in `Luke14-Account-Register.xlsx` (SharePoint, 02 Accounts and
Setup).

## What we have to rebuild from

| What | Where | Notes |
|---|---|---|
| The code | GitHub `Luke-14-Ministries/L14-website`, plus clones on two PCs | Everything in this repository, including every migration |
| The data (database and Storage files) | SharePoint, Website library, folder **Website Backups (encrypted)**: one `l14-backup-YYYY-MM-DD.tar.gpg` a week; 8 weekly and 12 monthly copies kept | Encrypted with the backup public key. Supabase's own daily backups are inside Supabase and skip Storage, so they don't help if the account is gone |
| The key that opens a backup | Bitwarden: **Luke 14 website backup private key** (shared with the second admin), and on paper with the recovery codes | The note holds the key, its passphrase and its fingerprint. A backup made with an older key needs that older key: never delete one |
| Settings that live in dashboards | This file, `CLAUDE.md` (*Supabase Auth settings that must stay on*), `supabase/EMAIL-TEMPLATE-SNIPPETS.md`, `supabase/PAYMENT-PLANS-SETUP.md`, `DO-THIS-NEXT.md` (*Reference*: DNS records, webhooks) | |

What a backup holds (`backup.ps1` explains each part): `roles.sql` (database roles, no passwords), `schema.sql`
(our tables, functions and policies, and the migration ledger's table), `extras.sql` (extensions, the two
triggers on `auth.users`, the Storage policies, and the cron job's name), `data.sql` (every row of our
tables, sign-in accounts and two-factor devices included; sessions, tokens and logs left out),
`files/<bucket>/...` (every Storage file), and `manifest.json` (rows per table, files per bucket, a SHA-256
for every file).

## Opening a backup

On any Windows PC with Git for Windows (it brings `gpg` and `tar`), PowerShell:

**1.** Copy the newest `l14-backup-....tar.gpg` from the SharePoint folder to a folder **outside OneDrive**,
say `C:\restore`.

**2.** From Bitwarden, save the private key's text as `C:\restore\key.asc`.

**3.** Run, typing the key's passphrase when asked:

```powershell
$gpg = 'C:\Program Files\Git\usr\bin\gpg.exe'
& $gpg --homedir /c/restore/gnupg --import /c/restore/key.asc
& $gpg --homedir /c/restore/gnupg --output /c/restore/backup.tar `
  --decrypt /c/restore/l14-backup-YYYY-MM-DD.tar.gpg
tar -xf C:\restore\backup.tar -C C:\restore
```

**4.** **When finished, delete `C:\restore` entirely**: it holds every family's records in readable form.

`scripts\backup\restore-test.ps1 -PrivateKeyFile C:\restore\key.asc` does all of this and a full trial restore
into a throwaway local copy (Docker needed), then deletes everything it unpacked.

## (a) Locked out of Supabase: a new project

**1.** **New project.** In Supabase, signed in as `admin@`: a new organization if the old one is gone, Pro plan,
region **us-east-1**, Postgres **17** (the backup's `manifest.json` says which version it came from).
Save the new database password in Bitwarden (**Supabase database password**). Note the new project ref.

**2.** **Postgres tools.** Postgres 17 command-line tools on the PC (`winget install PostgreSQL.PostgreSQL.17`,
command-line tools only). Connect as the new project's **Session pooler** user (Supabase -> Connect).

**3.** **Open the newest backup** (above).

**4.** **Load it, in this order**, with `psql` from the Postgres 17 tools, connected to the new project:

```powershell
psql -f roles.sql
psql -f schema.sql
psql -f extras.sql
psql -c "set session_replication_role = replica" -f data.sql
```

Errors are expected from the first two, and only those: `roles.sql` for the platform's own roles, and
`schema.sql` for "schema public already exists" and "permission denied to change default privileges".
`extras.sql` and `data.sql` should load with none. Then check: the row counts in `manifest.json` (`tables`) against `select count(*)` on a few big tables
(`people`, `registrations`, `payments`, `auth.users`). The yearly restore test proves this order works.

**5.** **Storage files.** In the new project make a Storage S3 key (Project Settings -> Storage -> S3
Connection), then from the unpacked folder:

```powershell
$env:S3_ENDPOINT = 'https://<new ref>.storage.supabase.co/storage/v1/s3'
$env:S3_REGION = 'us-east-1'
$env:S3_KEY_ID = Read-Host 'key id'
$env:S3_SECRET = Read-Host 'secret'
node C:\dev\luke14\website\scripts\backup\storage-upload.mjs C:\restore
```

The buckets (`person-photos`, `waiver-confirmations`) and their policies come back with `data.sql` and
`extras.sql`.

**6.** **Auth settings** (Supabase -> Authentication), every row of the table in `CLAUDE.md` (*Supabase Auth
settings that must stay on*): captcha (Turnstile; secret in Bitwarden **Cloudflare Turnstile**), current
password to change it, secure email change, length 10 and leaked-password check, confirm email,
refresh-token reuse detection. **Email templates**: all four from `supabase/EMAIL-TEMPLATE-SNIPPETS.md`.
**SMTP**: Resend, sender `registration@luke14ministries.net` (Bitwarden **Resend**). **Site URL** and
redirect URLs: `https://luke14ministries.net`. Sessions: as in `CLAUDE.md` (*Access control*).

**7.** **Edge functions.** Deploy every folder in `supabase/functions` except `_shared` (`admin-reset-mfa`,
`charge-payment-plans`, `stripe-plans-webhook`, `stripe-refund-webhook`, `stripe-webhook`) with the
Supabase CLI, then set their secrets (names only here): `CRON_SECRET`, `GIFT_FROM`, `RECEIPT_FROM`,
`RESEND_API_KEY`, `SITE_URL`, `STAFF_ALERT_TO`, `STRIPE_PLANS_WEBHOOK_SECRET`,
`STRIPE_REFUND_WEBHOOK_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (`SUPABASE_URL` and
`SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase).

**8.** **The cron job.** `charge-payment-plans-daily`, as `supabase/PAYMENT-PLANS-SETUP.md` says (its name and
time are also in `extras.sql`).

**9.** **Stripe** (Bitwarden **Stripe**): point the **three** webhook endpoints at the new project's function
URLs (`stripe-webhook`, `stripe-plans-webhook`, `stripe-refund-webhook`; the list is in `DO-THIS-NEXT.md`
*Reference*) and put each endpoint's new signing secret into the matching function secret.

**10.** **Vercel** (project `luke14-ministries`, team `luke-14-ministries`), Production environment:
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (the new project's publishable key) and
`SUPABASE_SERVICE_ROLE_KEY` (a new secret key made for Vercel). The rest stay as they are: `CRON_SECRET`,
`REMINDERS_MODE`, `STAFF_SUMMARY_TO`, `SITE_URL`, `STRIPE_SECRET_KEY`, `RESEND_API_KEY`,
`NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `VOLUNTEERBADGE_API_KEY`,
`VOLUNTEERBADGE_TEMPLATE_ID`, `VOLUNTEERBADGE_WEBHOOK_SECRET`. Redeploy.

**11.** **VolunteerBadge**: its webhook points at the site (`/api/webhooks/volunteerbadge/`), which hasn't
moved; nothing to do unless the domain changed. The Vercel crons (`vercel.json`) follow the deploy.

**12.** **The backup job**: put the new project's ref, pooler host and user in
`%LOCALAPPDATA%\L14Backup\config.json` (`projectRef`, `dbHost`, `dbUser`, `s3Endpoint`), then run
`scripts\backup\set-secrets.ps1` for the new password and S3 key.

**13.** **Check**: sign in as staff (two-factor), open a registration, a photo, Event Payments; a test sign-up;
the next morning, that the reminder and VolunteerBadge crons ran (Vercel logs).

## (b) Moving off Vercel, or off Cloudflare

- **Vercel** holds no data. A new host needs: the Next.js 16 build from this repository (not a static export:
  see `CLAUDE.md`, *Blocking facts*), every environment variable in step 10 above, the two crons in
  `vercel.json` (with `CRON_SECRET` sent as a Bearer header), and the domain pointed at it.
- **Cloudflare** holds DNS and the domain registration (admin@ account). Every record, mail ones included,
  is in `DO-THIS-NEXT.md` (*Reference*) and `CLAUDE.md` (*What is in DNS*); copy them exactly, DNS only. The
  domain can be transferred to another registrar after 60 days from the last transfer (19 Nov 2026). Change
  DNS with someone watching, never as the last task of a session.

## (c) A lost or replaced PC: the backup job

Nothing on the PC is needed to restore: the backups are in SharePoint and the key is in Bitwarden. To start
the weekly backups again on another PC (Lawrence's or the second admin's):

1. Git for Windows (brings `gpg`), Node.js, the Postgres command-line tools matching the server's major
   version (17 since late 2026: `winget install PostgreSQL.PostgreSQL.17`, command-line tools only), Docker
   Desktop for the restore test.
2. Clone the repository to `C:\dev\luke14\website` (the task runs `scripts\backup\backup.ps1` from there).
3. Copy `backup-public-key.asc` from the SharePoint backup folder to `%LOCALAPPDATA%\L14Backup\backup-public.asc`
   (a public key is safe to copy), and put the key's fingerprint from the Bitwarden note into
   `%LOCALAPPDATA%\L14Backup\backup-key-fingerprint.txt`: the job encrypts only to the key on record and
   stops if the two differ. Don't make a new key pair unless the private key is lost.
4. In your own terminal, `scripts\backup\set-secrets.ps1` (the database password: Bitwarden **Supabase
   database password**; a new Storage S3 key, and delete the old PC's key in Supabase).
5. `scripts\backup\backup.ps1` once by hand, then `scripts\backup\register-task.ps1` (weekly, Sunday 7 PM,
   catching up if the PC was off). The staff Overview's "Last off-site backup" line shows it worked.

## The yearly restore test

Once a year, and whenever anything about the backup changes (a new key, a new PC, a Postgres upgrade, a
new Supabase project): Docker Desktop running, the private key from Bitwarden saved to a file outside
OneDrive, then in your own terminal

```powershell
cd C:\dev\luke14\website\scripts\backup
powershell -NoProfile -ExecutionPolicy Bypass -File .\restore-test.ps1 -PrivateKeyFile <path>
```

It must end `RESTORE TEST PASSED`; it deletes every decrypted file and the throwaway copy itself. Delete the
key file afterwards. Note the date in `DO-THIS-NEXT.md`.

| Restore test | Result |
|---|---|
| 3 Dec 2026, trial on the local copy (made-up data, a throwaway test key) | Passed: 101/101 tables, 696 rows; 2/2 files verified and restored |
| First live backup (W77, Lawrence's setup) | _to fill in_ |
