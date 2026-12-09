# Payment-plan tests (scratch database only)

These are checks, not migrations. **Never run them against the real Supabase project**:
they create fake families and payments.

They were written 30 September 2026 alongside migration `0080` and the payment-plan
functions, and they caught a real bug before it shipped. A second or third failed
charge was not recorded as a failure, so the plan never stopped and the charge would
have been retried every day.

## What is here

| File | What it checks |
|---|---|
| `supabase_stubs.sql` | Stand-ins for Supabase's `auth.uid()`, roles and storage, so the migrations run on plain Postgres. |
| `payment_plans_seed.sql` | One family (a camper and a parent — no second volunteer role, since `0086`), one registrar with the grants `0100` gives that role, one camp week. |
| `payment_plans_rules.sql` | The database rules: a family cannot change a fee, the early discount (paid in full, plan, failed payment, staff removing it, late registrants, the cap), charge dates, and who may do what; section 14 undoes a deposit waiver (`0127`) and ends `ALL DEPOSIT WAIVER CHECKS PASSED`. Rows named `expect_…` show the value they should equal; `PASS`/`FAIL` notices are checked automatically. |
| `refunds_rules.sql` | `0107`: a payment never moves back to processing once received, refunded or failed; refunds are capped with fee cover counted across refunds; a refund form's request key is used once; administrators can read the access log; then `0111`, `0133`, and `0190` (`money_change_log.changed_as` is `postgres` for a direct connection, `authenticated` for a login, including through a definer function, and `service_role` for the service key). Run on a database seeded with `payment_plans_seed.sql`; it ends `ALL 0190 CHECKS PASSED`. |
| `registry_search_rules.sql` | `0161`: an adult camper's registry search never clears a volunteer, a full check still does, a registry row switched to a Checkr order starts clean, staff read `provider` through `clearance_status`, and a family reads nothing from it. Run on a database seeded with `payment_plans_seed.sql`; it ends `ALL REGISTRY SEARCH CHECKS PASSED`. |
| `reminders_rules.sql` | `0138`: a status change stamps `status_before` (never by hand); a family reads no reminder rows and cannot pause; a registrar reads, pauses (stamped) and resumes; a reminder is recorded once. Run on a database seeded with `payment_plans_seed.sql`; it ends `ALL REMINDER CHECKS PASSED`. |
| `payment_plans_e2e.ts` | The real webhook and charger code (`functions/_shared/`) against the scratch database, with a stand-in for Stripe. It covers the deposit activating a plan, a dry run, card charges, repeated Stripe events, declines and retries, the plan stopping after three failures, a new bank account restarting it (but not while Stripe's small deposits are unconfirmed, and only once when two events arrive), a bank transfer clearing, a scholarship partway through, and the last charge landing on $0. It ends `ALL PASSED` or exits non-zero. |

### The other rule suites (listed 23 Nov 2026)

Each file's header says which migration it checks and whether it needs the seed. **Seed** means a
fresh database seeded with `payment_plans_seed.sql`, then the suite with `psql -f`; **no seed** means
pass the suite to `run_rls_local.sh` straight after the migrations.

| File | What it checks | Needs |
|---|---|---|
| `activity_overlap_rules.sql` | `0156`: one person cannot hold two activity sittings that overlap on a day. | Seed |
| `activity_signup_rules.sql` | `0177`: what a family may write on activity signups (the event, active, inside the window, not a cancelled place) and that a new place needs a published option at a published, unarchived event. | Seed |
| `background_check_length_rules.sql` | `0158`: how long a background check lasts is a setting for the background-checks write grant, and a change recalculates every expiry. | Seed |
| `contact_email_rules.sql` | `0171`, `0178`, `0180`, `0191`: a new contact email is confirmed first, five links a day, the notice to the old address, merges; the token is made by the database and only the service role asks or confirms. | No seed |
| `deposit_scholarship_rules.sql` | `0168`, `0169`: a granted scholarship pays toward the deposit first; a background check waits for the person's own share. | Seed |
| `export_log_rules.sql` | `0182`: request keys on hand-recorded payments and gifts, and the export log. | No seed |
| `family_scholarship_rules.sql` | `0159`: one family scholarship request, split by fee, re-spread when someone is removed. | Seed |
| `household_invite_rules.sql` | `0174`, `0178`, `0179`, `0186`, `0191`: invites, removing a login (and its pending contact-email change), the empty-household fold-in, waiting invites. | No seed |
| `lower_price_rules.sql` | `0145`: a lowered price reaches people already registered. | Loads the seed itself; pass it to the runner |
| `prayer_rules.sql` | `0141`: the prayer list. | Seed |
| `recurring_gifts_rules.sql` | `0192`: monthly gifts. A donor reads only their own, staff without Giving nothing, Giving read everything (strong session), nobody signed in or anon writes, the webhook cannot delete, one gift per Stripe invoice, a hand-recorded gift never carries an invoice or a monthly gift, every write in `money_change_log`. | No seed |
| `gift_refund_rules.sql` | `0194`: refunding a gift from the Giving page. Only Giving write with a strong session, never anon, a donor or Giving read; no check or clearing gift; a reason; one open request at a time; release clears only a refund Stripe has not accepted; the refund id stored once; no direct write to an online gift; the webhook still marks it refunded. | No seed |
| `staff_answers_rules.sql` | `0081`: family discount, review classes, agreements, deletion requests. | Seed |
| `build_effort_rules.sql` | `0188`: the build effort report's snapshots, read with Giving only, written by nobody through the API. | No seed |
| `offsite_backup_rules.sql` | `0189`: the off-site backup log, written only by the job (as the owner), read by administrators through `offsite_backup_status()`. | No seed |
| `volunteerbadge_rules.sql` | `0165`, `0167`, `0170`, `0187`: VolunteerBadge requests, who sends and reads them, OK to serve from a clear result, marking a taken-back invite cancelled in VolunteerBadge. | Seed |

## On the build machine (Windows, PostgreSQL 16 installed 18 Oct 2026)

`run_rls_local.sh` does the whole recipe against the local server on `localhost:5432`, never
the Supabase project: it drops and recreates `l14_rls_test`, creates the three Supabase roles,
runs `supabase_stubs.sql`, every numbered migration in order (stopping at the first error),
then the test file you name. From Git Bash in the repository:

```bash
bash supabase/tests/run_rls_local.sh                                    # rls_test.sql
bash supabase/tests/run_rls_local.sh supabase/tests/payment_plans_seed.sql
"/c/Program Files/PostgreSQL/16/bin/psql.exe" -h localhost -U postgres -d l14_rls_test -f supabase/tests/payment_plans_rules.sql
```

For `staff_answers_rules.sql`, seed a fresh database the same way and run it instead of
`payment_plans_rules.sql` (each test changes the data). The `postgres` password lives in the
standard psql password file, `%APPDATA%\postgresql\pgpass.conf`, outside the repository.
First full run, 18 Oct 2026: all 101 migrations build cleanly from nothing, `rls_test.sql` ends
`ALL CHECKS PASSED`, and both rule files pass. The seed and both tests were brought up to date
for `0086` (one role per person per event) and `0101` (grants).

## How to run them (Linux or WSL)

1. Start a throwaway Postgres 16, create a database called `t2`, and run
   `supabase_stubs.sql` against it. Then run every `migrations/0*.sql` in order, then
   `payment_plans_seed.sql`.
2. **Rules:** `psql -d t2 -f payment_plans_rules.sql`. Look for `FAIL` or an error.
3. **End to end:** run PostgREST v12 against `t2`, with `authenticator` as the login role
   and `anon`, `authenticated` and `service_role` granted to it, on port 3399. Put a
   service-role JWT (HS256, `{"role":"service_role"}`, signed with PostgREST's
   `jwt-secret`) in `/var/tmp/srv.jwt`. Then `deno run --allow-all payment_plans_e2e.ts`.
   Rebuild `t2` from scratch before each run: the test changes the data it runs on.
