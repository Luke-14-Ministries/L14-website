# CLAUDE.md — Luke 14 Ministries website & registration platform

The standing brief for any Claude session in this repository. Read it before touching anything; it
outranks habits carried in from other Next.js projects. **Its numbers drift — check them (see
*Working rules*) before relying on one.** History and reasons live in `DECISIONS.md`; this file
says what is true now and what not to break.

---

## What this project is

Luke 14 Ministries is a disability ministry in Morristown, Tennessee — a registered 501(c)(3).
This repository is the ministry's public website **and** its own camp registration platform.

The financial case: Campsite costs the ministry about **7.4% all-in** (July 2026 statement: a 4%
software fee, ~3% card processing and ~$41/month flat — Implementation Plan §3c). Replacing it is
the whole case. Vendors carry only the real risk: payments (Stripe), database and auth (Supabase),
hosting (Vercel), edge protection now and DNS plus the domain registration from launch day
(Cloudflare), identity and documents (Microsoft 365).

Two constraints shape every decision:

1. **A volunteer built this, and a volunteer has to be able to maintain it.** Prefer the boring,
   well-documented option over the clever one. Explain *why* in comments and in `DECISIONS.md`.
2. **It must be live before next camp season's registration opens**, and the maintainer's
   availability drops sharply once the academic semester starts. Front-load. Do not start
   architectural rewrites in October.

---

## Where things stand — 12 November 2026

**Live at <https://luke14ministries.net> since the evening of 12 Nov 2026 (Stage C).** The
nameservers moved to Cloudflare, Supabase's Site URL and `SITE_URL` (Vercel Production and the
function secrets) name the real domain, and the four preview switches were reversed together
(`dc36479`). Stripe has been live since 29 Oct (Stage B) and `REMINDERS_MODE=live` since 4 Nov.
**A push to `main` now reaches families within minutes.** C7, the transfer to Cloudflare Registrar,
finished 19 Nov 2026. Since 23 Nov 2026 `luke14-ministries.vercel.app` 308-redirects every path to
the same path on the real domain (checked from outside 22 Dec), and the preview address is off
Supabase's redirect list. Left of Stage C: C10's last phone checks (a prayer sign-up from a new
address and the brochure QR code; sign-up and a password reset passed in November) and C11 the records. C6's email check and H3 (a card
payment on a phone) were done 23 Nov 2026. **Testing Script 7** (SharePoint, `01 Plans and Decisions`) holds the
checks for after go-live. The working checklist is `DO-THIS-NEXT.md` (its *Go live* section, A1–C11);
open policy questions are in `Luke14-Staff-Questions.md` §1.

**Archived means gone from every current list (Lawrence, 4 Nov 2026).** An archived event is out of
every staff list's default, every badge and queue, and every family nag; records (statements, a
person's page, Event Payments' *All events*, exports) keep it. New list, badge or reminder code
follows the same rule (`isCurrentEventRow`, or `archived_at is null` where history is wanted). A real
past event stays on a family's dashboard, folded; Setup can clear an archived test event from family
dashboards (`0147`).

**Database.** Supabase project `luke14-prod` (ref `nnbcxqxwkivadzognpno`). Migrations run through
**`0194`** (the files, 8 Dec 2026; `0192` is monthly giving, `0194` refunds a gift from the Giving page; the live ledger can trail them until a push is applied, so check
Supabase `list_migrations` before assuming the newest are live). **Never edit a migration that has been run; new work takes the next number.** The CLI
ledger begins at `0012` (`0001`–`0011` predate it) and some files are more than one ledger row
(`0023`, `0028`, `0032`, `0059`, `0070`) — both expected, neither is drift.

**The RLS harness.** `supabase/migrations/rls_test.sql` seeds personas (families, staff at several
grant levels, the camp doctor, an anonymous visitor) and must end `ALL CHECKS PASSED`. Run it
locally — PostgreSQL 16 is on the build machine and in cloud sessions (where the script starts the
server itself): `bash supabase/tests/run_rls_local.sh` builds a fresh database from every migration
and runs it. The other suites are every `*_rules.sql` in
`supabase/tests/` (twenty on 21 Dec 2026, among them `activity_signup_rules.sql` for `0177` and
`export_log_rules.sql` for `0182`; `supabase/tests/README.md` lists them). Most need a fresh database
**seeded first** (a suite's header says when it needs no seed: `export_log_rules.sql`,
`household_invite_rules.sql` and a few others run straight after the migrations, passed to the runner):
`L14_DB=<name> bash supabase/tests/run_rls_local.sh supabase/tests/payment_plans_seed.sql`, then
`psql -d <name> -f supabase/tests/<suite>.sql` (`lower_price_rules.sql` loads the seed itself, so pass
it to the runner instead). Run straight after the migrations, without the seed, they fail on their
first insert. Run the harness after any
access change; `L14_DB=<name>` gives a second copy when two runs overlap.

**Auth** works end to end: sign-up → confirmation → session → dashboard, with
`handle_new_user()` creating the `public.profiles` row; login, logout, password reset, two-factor.
The two-factor page steps the session up to AAL2 before adding or removing a device.

**Emailed links survive mail scanners and work across devices because of the button page.**
Sign-up and reset emails point at `/auth/confirm/?token_hash=…`; pressing the button verifies the
token server-side with `verifyOtp()`, so a scanner that fetches the page spends nothing and no code
verifier is needed. Template wording: `supabase/EMAIL-TEMPLATE-SNIPPETS.md` (auth mail sends through
Resend from `registration@luke14ministries.net`). Tokens still start `pkce_` — `@supabase/ssr`
forces PKCE regardless, so there is no flow setting to protect. **Protect the templates:** pointed
back at `/auth/callback` with `{{ .ConfirmationURL }}`, links become `?code=` links tied to one
browser again.

**Still open in the code:** the public Newsletter page and the Wheels for Kenya sign-up still link out to Google Forms, and Host a
Speaker to an Airtable form; the Pray page's form is the site's own since `0141`. Of the automatic
emails, draft items 5.4 (before camp) and 5.5 (giving statement ready) are not built, and Ellen and
Katie's wording mark-up is still to come (`lib/reminders/templates.js`).

**Next, in order (go-live, Phase 4 — the steps are DO-THIS-NEXT *Go live*; Stage A is done):**

1. ~~G1 — Script 6 finished~~ — closed 29 Oct.
2. ~~G2 — Purge ALL test data~~ — done 29 Oct (`DECISIONS.md`; the copy taken first, the schema
   `purge_backup_20261029`, was dropped 23 Nov 2026, `0173`).
3. ~~G3 — The security audit~~ — done 29 Oct (Next 16.4.2 for a critical advisory; `DECISIONS.md`). After the purge (the RLS harness, the advisor, `0101`'s mapping, every
   server action's grant, `npm audit`).
4. ~~G4 — The board's yes~~ — Larry, 29 Oct.
5. **Stage B — the money switch** (staff only, at the preview address): `STRIPE_SECRET_KEY` live in
   Vercel **Production only** (B1); the live key, the **three** live signing secrets and a new
   `CRON_SECRET` in Supabase (B2); redeploy the four Stripe functions (B3); small real payments,
   a refund, a check and a plan by staff (B4). The three live endpoints already exist (A2); a missed
   refund webhook fails silently (migration `0054`). Stripe payouts are automatic, daily, no minimum
   balance (W44, 20 Oct).
6. **Stage C — the address** — *done 12 Nov 2026*: C2–C5 (nameservers to Cloudflare at 8:32 PM ET),
   C8 (Site URL and `SITE_URL`), C9 (`dc36479`; the 2026 Retreat was archived 2 Nov), C7 (registrar,
   19 Nov); C6, the preview-address redirect and Microsoft DKIM signing on 23 Nov. **Left:** C10's last
   phone checks and C11 the records.

---

## Traps already fallen into — rules for code

- **Every new table needs explicit role grants alongside its RLS policies** — RLS without
  `grant ... to authenticated` is permission denied. Since 30 October 2026 Supabase grants nothing
  automatically to new tables, so this is the rule for every migration, not a habit. The two tables
  without a signed-in grant, `mfa_trusted_sessions` and `household_email_change_requests` (`0178`),
  are reached only through their functions, on purpose.
- **Every new function needs an explicit `grant execute` too** (`0175`, 23 Nov 2026). PUBLIC no
  longer gets EXECUTE by default. Write `grant execute on function public.f(args) to authenticated,
  service_role;` in the same migration as the function (leave out `authenticated` only when no family
  or staff login calls it), or the site gets "permission denied for function". Live's own defaults
  never gave `service_role` new functions (local's did), so 0175 adds that default to make them
  match; name `service_role` anyway, because a local-only pass proves nothing about live. Signed-out visitors (`anon`) may run
  exactly `is_staff()` and `household_invite_preview(text)` (`0191`, 8 Dec 2026: confirming a contact
  email and logging its notice became service-role only, through the confirm route); adding one is a decision, and `rls_test.sql` checks the list. Trigger functions need no grant. A
  test's own `pg_temp` helper run as `authenticated` needs `grant execute ... to public` as well.
- **Never swallow a query error, and never turn one into an empty list.** `/admin/search` returned
  "Nothing matches" for every query for weeks because it did.
- **`/account/*` "my data" queries scope by household membership explicitly** — never rely on RLS
  alone; staff RLS is broad.
- **PostgREST embeds with two foreign keys to one table are refused (PGRST201).** `people ↔
  households` has two paths since `0037`: name the key (`households!people_household_id_fkey`) on
  every such embed, or use separate simple lookups.
- **A server component never calls a function exported from a `'use client'` file.** Rendering its
  components is fine; calling a helper (`checkAnchor()`, `slotLabel()`) throws at request time, only
  on the branch that reaches it, so the build passes (26 Oct: `/admin/activities` crashed once the
  review queue had a row). Shared helpers live in `lib/` (`lib/activitySlots.js`, `lib/waiverAnchors.js`).
- **Never define a component inside another component's body** — React remounts it every render
  (it silently emptied the staff table's job-title boxes). Hoist it to module level; pass props.
- **Adding a column to `person_support` is not finished until `log_family_change()` is
  redefined** to include it.
- **Never "the first published option".** `event_options.find((o) => o.published)` became a money
  bug once an event had two options. Use `enrollmentOption()` in `lib/events.js`.
- **Every event read that feeds a due date must select `events.balance_due_on`.**
- **Supabase refuses every login without a captcha token**, so Claude's own browser cannot sign in
  on localhost as things stand. For a bot round, Lawrence switches Supabase's captcha off
  (Authentication → Attack Protection) and back on afterwards, and resets two-factor on the staff
  bots, which re-enrol on first login (Script 4 and Script 5 rounds). Bots never solve the widget.
  **Switch it back on the same day.** After the 22 Oct round it was left off until 28 Oct, so
  sign-up, sign-in and reset ran six days without the bot check; the Turnstile widget on the page
  shows nothing is wrong, because Supabase is the only place the answer is checked.
- **A `SECURITY DEFINER` view must filter its own rows.** `program_roster`, `clearance_status` and
  `registration_review` are definer on purpose; each carries its own `where`. `0098` recreated
  `registration_review` without one and any family could read every registration's flags (fixed in
  `0102`/`0103`). `CREATE OR REPLACE VIEW` keeps the column list but not the intent — the harness
  checks a family sees no rows from each.
- **A `SECURITY DEFINER` trigger sees `current_user` as its owner.** A guard that asks "is the caller
  staff / a family?" inside one never fires; `0105`'s guards are invoker functions for that reason
  (the harness caught it).
- **A `need` with a colon is split into level and area by `can()`.** `decide:scholarships` is handled
  before the split; it was refused for everyone until 18 Oct. A new compound need goes there too.
- **No bare `DELETE` or `UPDATE` in SQL the site calls.** Supabase runs the site's requests with
  pg-safeupdate, which refuses either without a `WHERE` (`where true` is enough). `admin_create_event()`
  emptied its scratch maps that way and creating an event never worked from Setup until `0122`; the
  local harness runs through psql, where the extension is not loaded, so it cannot catch this.
- **A BEFORE DELETE trigger must return `old`, never `new`.** On a delete NEW is null, and a BEFORE trigger
  that returns null silently skips the row, cascades included, leaving a child whose foreign key "reads
  valid" but points at nothing. `guard_payment_plan_writes()` did this until `0144` (found in the G2 purge:
  a deleted registration's plan survived). Write the owner's early exit as `return coalesce(new, old)`.
- **Dark mode swaps colour variables, so a new SOLID colour needs one line** (`app/theme-dark.css`,
  generated by `scripts/gen-dark-css.py`, 6 Nov 2026). A pale fill or a coloured word needs nothing.
  A filled button or badge with white words in a colour not yet on the script's keep list
  (`bg-red-700`, `bg-amber-600`, `bg-brand`…) turns pale in dark mode under its white words: add it
  to `keep` and re-run. Never add `dark:` classes; never import a string into a server component
  from a `'use client'` file (it arrives as a stand-in, which broke the theme script once).
- **A function rewritten in place must check the rewrite took.** Python on Windows writes CRLF, and a
  multi-line `replace()` on `pg_get_functiondef()` then silently matches nothing; `0102` caught it with
  a post-check. Prefer restating a function in full.

**One function, one answer** — use these, do not re-derive:

| Question | Use |
|---|---|
| Is this event current? (to two weeks after it ends, a year ahead, never archived) | `isCurrentEventRow()` in `lib/events.js`; every page that picks an event uses the shared `EventFilter` — one searchable dropdown (current events, then *Other events*), no pills and no second dropdown, no exceptions (Lawrence, 4 Nov 2026). A page's "all" is three choices, *All* / *All (current)* (the default) / *All (archived)* (`?event=all` / none / `?event=archived`): filter with `eventInScope()` and `EVENT_SCOPES` in `lib/events.js` |
| When is the balance due? | `balanceDueOn()` (`lib/events.js`) / `balance_due_on()` (SQL) — both read the event's column |
| How is a stored timestamp printed? (ministry time, never the raw UTC string) | `whenInMorristown()` (a moment) / `dayInMorristown()` (a day) in `lib/events.js` |
| Are these weeks one camp? (both-weeks discount, camp facts, chooser, Setup's later weeks) | `campKey()` in `lib/events.js` -- the name before " — " **and** the start year; `recalc_multi_week_discount()` pairs the same way (`0154`) |
| Agreement text for an event | `agreementText()` in `lib/events.js` (fills `{{event}}`) |
| Background-check status shown | `clearancePill()` in `lib/format.js` |
| Is a date of birth real? | `dobProblem()` in `lib/format.js` (a trigger on `people` refuses before 1900 or in the future) |
| Are the support details complete? | `supportProblems()` in `lib/support.js` (browser and `submitFamilyRegistration`) |
| Is a volunteer application complete? | `volunteerApplicationProblem()` in `lib/volunteer.js` (browser and `submitVolunteerApplication`) |
| How are allergies printed? | `allergenWords()` / `allergySummary()` in `lib/support.js` |
| What refund to suggest | `refundSuggestion()` in `lib/payments.js` — a suggestion, never a lock |
| Must a family choose a payment route? | `requiresPaymentChoice()` in `lib/plans.js` — returns `false` |
| Is this household, person, registration or participant the signed-in family's own? (every `/account/*` and wizard action, before RLS) | `assertMine()` / `myHouseholdIds()` in `lib/myHousehold.js` (23 Nov 2026); family-facing database errors go through `familyError()` in `lib/dbErrors.js` |
| What does a staff CSV export send? | `csvResponse()` and `logExport()` in `lib/csv.js` (no-store headers; each download recorded in `export_log`, `0182`, listed on Access Changes) |
| May this staff member…? | `can(staff, 'read:<area>' \| 'write:<area>')`, vocabulary in `lib/grants.js` |
| May they decide a scholarship, a hand-set discount or a deposit waiver? | `can(staff, 'decide:scholarships')` / `can_decide_scholarships()` — Payments **and** Registration write (`0102`) |
| Which activity waivers are outstanding? (our waiver unsigned, or the provider's confirmation not uploaded or rejected by staff, on an active signup) | the `activity_waivers_outstanding` view (`0120`, restated `0124` with `upload_status`/`review_note`; security invoker — families their own rows, staff all); never re-derive it on a page |
| How is a yes/no or short status shown in a staff table or print sheet? | `StatusMark` (✓ ✗ ⚠ —, brief words only where needed, full words as tooltip) and `StatusLegend` in `components/StatusMark.jsx`; a background check is `clearanceMark()` in `lib/format.js`, and its heading is "Background check", never "Check" (Lawrence, 28 Oct 2026) |
| When did a stopped payment plan stop? | `planStoppedAt()` in `lib/plans.js` (the third failed try; the plan's `updated_at` as fallback) |
| Is a running plan's payment failing? (active or paused, a failed charge still to retry) | `planFailingSince()` in `lib/plans.js` (when, try count, paused); words via `planFailingNext()` |

---

## Access control — read before touching a policy

**Staff access needs a strong session** (`0104`, `0106`): `is_staff()`, `is_admin()`, `has_grant()`,
`leads_program()` and the doctor's access all require `session_is_strong()` — a code-verified
session (`aal2`) or one registered from a remembered browser (`mark_session_trusted()`; 30 days for
families, 7 for staff). A password alone reaches nothing staff can see. **When probing the live
database by hand, a staff persona's JWT claims need `"aal":"aal2"`.** `getStaff().strong` mirrors it
in the app; the middleware holds every signed-in page and server action to the code step.

**Families' two-factor is in the database too** (`0176`): `family_session_ok()` (a code-verified or
remembered-browser session, or a login with no verified device) is asked by the household helpers
(`my_household_ids()` and the family write functions), so a password alone reaches no family data
once a device is set up. `mfa_trusted_devices` is written only by `remember_this_browser()` (signed-in
logins have no insert or update on it). `profiles` is **column-granted**: a login may update only
`first_name`, `last_name`, `phone`, `phone_work`, `sms_opt_in` and `email_news`, so a new column a
login should edit needs its own `grant update (...)`. `profiles.password_changed_at` is stamped by the
`on_auth_password_changed` trigger on `auth.users`, never by the login.

**Grants, not roles** (`0100`, `0101`). `staff_grants` holds (profile, area, read|write); every
change is logged in `staff_access_log` as `grant:<area>`. Policies and guards ask
`has_grant(area, level)`; **read `0101`'s mapping table before touching a policy** — it is the
decision. Definitions of activities, slots and rooms are Setup write (an administrator);
placements are their own areas; money reads need `payments` read. The role column means one thing,
`admin` (`is_admin()`: granting, accounts, naming a leader, the doctor's dated grant); `registrar`
and `coordinator` are labels. Old names `sensitive`, `giving`, `background_checks` are aliases
(`read:sensitive`, `read:giving`, `write:background_checks`); `registrar` / `coordinator` / `door`
return false. Presets on Staff & Access set ticks; Giving is never in a preset.

**Scholarship decisions are a family act** (`0102`): they need Payments write *and* Registration
write, so Finance (payments write, registration read) records money but does not decide.
`registration_review` is money: rows only for Payments read (`0103`) — it stays definer, because as
an invoker view a reviewer without Payments read would see every family as "neither". Publishing
buddies or rooms goes through `set_event_publication()` (`0103`), which checks Buddies or Rooming
write; the stamps live on `events`, whose own policy needs Setup write. Program leaders stay a grant
on the Program Groups page; the preset Lawrence wanted (16 Oct) is not built.

**Since `0113`:** a family's new participant row is `draft` or `submitted`, never confirmed, and
`submitted_at` is set by the database; attaching a login to a household is the administrator's,
through `admin_link_login_to_household()`; confirming an agreement signature is Registration write;
`message_log` is read-only for staff (the one staff write is `log_family_email()`, `0120`; the plan edge functions write it as service_role, `0121`; a family's own sign-in logs its own household's family emails through `log_own_household_email()`, `0178`, fixed templates, `logOwnEmail()` in `lib/email.js`); `pay_in_full_amount()` needs Payments read or your own
registration. The money columns left `registration_participants` for `participant_money` the same
day (`0114`, see *Money*).

**Rule of thumb for any access question (Lawrence):** when it is not obvious what a role or person
should have, default to **read**; write is granted on top, for a named person, and logged.

**Program placement is coordination** (`0090`): through `place_in_program()`, a definer function
that touches only `program_id`; the participants table's UPDATE policy is not opened. Naming a
leader is administrator-only, in the database as well as the app.

**Registrar-guarded states on `registrations`:** waiting on the family (`awaiting_family_since`,
`awaiting_family_reason`, `0089`) and on hold (`hold_since`, `hold_reason`, `hold_by`, `0098` —
confirmed and waitlisted people go back to `submitted`; approve, waitlist or "lift" clears it).
**Families reply through `family_reply_to_staff()`** (`0126`) — the only way a family moves
`awaiting_family_*`: it adds their message to the registration's thread (`registration_family_messages`,
`author_kind` staff | family; no signed-in INSERT — staff write through `staff_message_to_family()`),
clears waiting-on-the-family and stamps `family_replied_at`; staff *Mark as read* stamps
`family_reply_seen_at` (generated `family_reply_unread` is the one rule). The invoker guard
`guard_awaiting_family()` refuses any signed-in caller setting those columns directly. No email goes
out on a reply — the app is the one place it arrives (Lawrence, 26 Oct).
`registration_review` carries `on_hold`; the review queue's badge counts *waiting on staff*,
including a registration with an unread family reply.
**A person's status carries who changed it, when, and — waitlisted — why** (`0128`:
`status_changed_at`/`_by`, stamped by the invoker trigger `stamp_participant_status()`;
`waitlist_reason`, Registration write, required by the app, cleared off the waitlist, **read by the
family** on their dashboard).
**Review flags that inform do not hold the Review card open** (`deposit_waived`, `media_declined`,
`creed_not_affirmed`). **The Creed flag is read from `creed_status`** (`0130`, invoker, no money —
Registration read sees it; `registration_review`'s copy is ignored by the pages). *Talked with Larry*
is per person in `creed_conversations` (Registration read; written only by `mark_creed_discussed()` /
`clear_creed_discussed()`, Registration write, stamped by the database) and covers a person only under
the name they had then — someone added or renamed since raises the flag again and holds the Review
card open (Lawrence, 26 Oct). Photo-declined links to the photographer's
list, `/admin/rosters/photos/` (Registration read; faces for Sensitive read).
Staff idle logout is 60 minutes.

**Background checks** (`0091`–`0095`). `person_clearances.verdict` is the ministry's word (`ok`,
`follow_up`, `not_permitted`), set by a holder of the background-checks write grant; who and when
are stamped by trigger, the check date is required once paperwork is on file, expiry follows from
`clearance_interval_months()` (a setting since `0158`, changed on *Background Checks*, its own item in the People section, which recalculates every expiry; **12** = annual Basic Plus), and every change lands in
`clearance_review_log`. The `clearance_status` definer view gives all staff three facts: on file,
current, verdict, and `provider`. Adults only — under 18 shows "Under 18 — not screened". **Everyone 18 or older on the event's first day is screened** (`0161`/`0162`, Lawrence 10–11 Nov 2026): volunteers by a full VolunteerBadge check (since `0165`; Checkr checks already on file count until they expire) and the gate below; **every other role** (camper, parent/guardian, sibling, caregiver, any later non-volunteer role — `isRegistryRole()` in `lib/roles.js`) by a current full check or a staff search of the public sex-offender registry (nsopw.gov), `provider = 'registry_search'`. **Since the board's decision of 14 Nov 2026 the full check through VolunteerBadge is the default for family adults too** (parents, siblings, caregivers: `group: 'family'` in `lib/screeningCandidates.js`, their own template, `background_check_settings.vb_template_family`, `0170`; a confirmed result is `screening_reason = 'adult_participant'`); the registry search is the fallback for anyone who declines (folded under their row on Background Checks), and stays the default for adult campers until VolunteerBadge says how a guardian completes one. Volunteers and family adults are listed apart. A check waits for the person's own share of the deposit (`person_deposit_in()`, `0169`; a granted scholarship counts toward the deposit first, `0168`). A registry search is recorded only through `record_registry_search()` (`0162`: the background-checks write grant, a place at an upcoming event where they are 18+ on its first day, no volunteer place, never over a current full check). A missing search is a flag on the Review card; **`not_permitted` holds approval for anyone, from any button** (`guard_not_permitted_place()`, `0162`), and a background-check invite is refused for someone marked `not_permitted` (`person_not_permitted()` in `0165`'s triggers; `registry_search_not_carried()` for the retired Checkr order). The queue, counts and nav badge share `lib/backgroundChecks.js` (`loadScreeningPeople`, `registryBucket`, `countRegistryDue`). **A registry search never clears a volunteer** — the gate refuses it, and `clearancePill()` reads it as "Registry search only" unless called with `{ forRegistry: true }`; any new reader of a volunteer's check must do the same. **A volunteer is approved only with a check on file, current and marked OK to serve, and the place and the application are one decision** (`0152`: `guard_volunteer_place()`, `guard_volunteer_application()`, `sync_volunteer_application()`). Screening reads the
household's email and phone where the person has none.

**Volunteers are screened through VolunteerBadge (VB) since `0165` (13 Nov 2026; Larry approved VB).**
Send Background Check Invites sends VB invites in batches (`POST /applications`); VB emails the volunteer, whose
own form on VB's site takes the FCRA disclosure and authorization, their ID and their SSN. The check
runs only after they sign there; that signature is the consent, and our pages only say it is coming.
`lib/volunteerBadgeApi.js` may call only `GET /templates`, `POST /applications`, `GET /credits`,
`GET /volunteers[/id]` and `GET /checks/{id}` (never `POST /checks`, `/checks/instant` or
`/volunteers`, which take an SSN or a date of birth from us). **One webhook** (Lawrence 14 Nov 2026):
`app/api/webhooks/volunteerbadge/` takes only a signed `application.submitted`
(`VOLUNTEERBADGE_WEBHOOK_SECRET`; `lib/volunteerBadgeWebhook.js`) and writes VB's volunteer id on
the invite whose `vb_application_id` it names, nothing else. Refresh and the daily cron
(`app/api/cron/volunteerbadge/`, 12:30 UTC) use that volunteer, or else find one by the address
invited (VB never retries a webhook), then require first-name agreement, last-name agreement (suffixes aside) and, when both sides have one, an agreeing date of birth, and a full check started after the invite. **Every send is refused unless
VB's credit balance covers it plus invites already out and not yet charged** (rechecked on the server;
unknown counts as refused). A clear result counts only through `confirm_volunteerbadge_clear()`
(staff's OK to serve), which refuses a completion date that doesn't fit the invite and keeps a
newer current ok check already on file (`0167`); sandbox rows never clear anyone, and a `vb_test_` key emails only
`@luke14ministries.net`. "Resend without ID step" (a reason of 10+ characters, sent to VB) is per person
and recorded on the row. Ordering is the Background checks **write** grant, and Staff & Access asks
before giving it. The live key is only in Vercel Production; local and Preview use `vb_test_`.
Checkr's bulk-file flow is retired; its columns and checks on file stay.

### Program leaders are not staff — a second kind of person reaches `/admin`

A **program leader** has **no row in `staff`**, no role, and none of the permissions in
`lib/staff.js`. What they have is a grant in `program_leaders` naming one program at one event, and
the only thing it buys is the right to read the `program_roster` **view**, filtered to that program.
One leader per program may be marked **lead** (`0071`/`0072`) — a label, not a permission.

- **The view is the permission.** `program_roster` carries names, ages, a buddy, and *flags* for
  allergies and support needs — never the narrative columns. `0061` deliberately adds **no** policy
  to `registration_participants`, `people` or `person_support`: a leader who can select the
  participant row can select every column on it.
- **`program_roster` is a `SECURITY DEFINER` view, and that is intended.** A leader holds no read on
  the tables underneath; the view's own `where public.is_staff() or public.leads_program(...)` is the
  row filter. Supabase's advisor reports it as an ERROR; the acceptance is in `DECISIONS.md`,
  30 August. **Do not "fix" it by switching to `SECURITY INVOKER`** — that silently empties every
  leader's roster.
- **Leaders are held to the two-factor rule too**, in `app/admin/layout.jsx` — what they see is a
  list of disabled children's first names.

---

## Money — read before touching it

- **Discounts are rules recomputed from stored facts, each in its own column, each capped at what
  the person owes:** both weeks `discount_cents` (`recalc_multi_week_discount()`, `0070`), early
  registration `early_discount_cents` (`recalc_early_registration_discount()`, `0080`), family
  `family_discount_cents` (`recalc_family_discount()`, `0081`; run before the early recalc —
  `recalcEarly()` does both). Each recalc **touches only discounts carrying its own
  `discount_reason`**; a manual staff discount is invisible to it. Amounts are event settings
  (`family_discount_cents`, `family_discount_from_person`, `multi_week_discount_percent`, `0096`);
  `recalc_event_discounts()` re-runs them after Setup saves. The registration form's running total
  takes the family discount off before submitting with `familyDiscountCents()` (`lib/payments.js`,
  28 Dec 2026), a copy of the SQL rule: change both together. **Only volunteers get the both-weeks
  discount** (Lawrence, 22 Oct): confirmed by staff and volunteering at both weeks; a camper
  attending both weeks gets none — the constants `c_require_vol_both` and `c_require_confirmed`
  at the top of `recalc_multi_week_discount()` say so.
- **"Deposit received" means the whole deposit** — $50 per fee-paying person, or a waiver (`0109`); a
  short payment is *No full deposit yet* with the `deposit_short` flag. The camp's medical contact
  is `event_medical_contacts` (`0109`): staff, leaders and households registered for the event only.
- **Due date** is `events.balance_due_on` (July 1 for the camp weeks, set on Setup, `0096`).
- **Submitting needs nothing paid; approval needs the deposit** ($50 per person) or a full-scholarship
  request. `registration_review` gives three classes (deposit received — `succeeded` money only;
  full scholarship requested — what the family **asked** for, or what staff granted, never a
  grant read as a request (`0112`); neither) and flags (deposit short, photo permission declined, Creed
  not affirmed). Someone who may decide scholarships can **waive the deposit** (`waive_deposit()`:
  the mark plus a per-person deposit scholarship, a pending request left pending — `0103`; the view
  then reads `deposit_paid` with `deposit_waived`, and no page asks the family for it). **It can be
  undone** (`undo_deposit_waiver()`, `0127`; *Undo waiver…* on the Review card; same check, reason
  required): each person's scholarship from before the waiver comes back from `money_change_log`
  where it is still the waiver's (one staff changed since is left alone), the mark clears, the
  discounts re-run, and nobody is un-approved — the registration reads its real deposit again.
- **A family can ask for one scholarship for the whole registration** (`0159`/`0160`, Lawrence
  10 Nov 2026): a percentage, an amount or no figure, in `family_scholarship_requests` (one per
  registration, so per week). Staff award **dollars** (`decide_family_scholarship()`, decide-scholarships
  check, note required), split over the people **by each person's fee, never more than each owes**
  (`split_by_weight()`), and each share is written to that person's `scholarships` row
  (`family_request_id`) and `participant_money` — so every reader of scholarships works unchanged; a
  100% ask is stored per person as a request with no figure (= all they owe). A registration has a
  family request **or** per-person requests (`guard_scholarship_family_link()`). Someone removed after
  the award: the total is re-spread over the others; someone added: no share; both flag the request
  (`needs_review_since`/`_reason`) for staff. Shared loader: `lib/familyScholarships.js`.
- **One role per person per event** (`0086`); the wizard does not offer a second and the database
  refuses it.
- **Payment plans** (`0080`): created only by `stripe-plans-webhook`; families read, never write; the
  daily `charge-payment-plans` function shares logic with the webhook via
  `supabase/functions/_shared/`. Families cannot edit money columns on `registration_participants`.
  **Resume rebuilds the schedule with a lead** (`build_plan_installments(plan, today, p_min_lead_days)`,
  `0143`): no charge sooner than the plan notice plus a day (8 days card, 11 bank), and past the last
  charge date the whole balance is one charge then — before `0143` a late Resume scheduled nothing.
  A finished plan reads *Completed*, never "Paid in full": money added since shows on the plan card.
  **Not live until `supabase/PAYMENT-PLANS-SETUP.md` is done.** A family can cancel their own plan from the
  dashboard (`family_cancel_payment_plan()`, `0135`: household check in the function, refused while a
  charge is clearing; staff then decide the early discount). Plans and pay-in-full are offered at
  `/account/finish/[registrationId]` ("Ways to pay"; `registration_payment_routes` view; bank first,
  with one line that it costs the camp less than a card and a thank-you for choosing it). **Every plan email** — the family's
  receipt, payment problem and plan-stopped notices, and the staff alerts — goes through
  `sendEmail()` in `_shared/plans.ts` and is logged to `message_log` (`plan_*` keys, `0121`); a log
  failure never stops a charge being recorded. Staff alerts name the household in the subject and
  carry the money, the family's email and phone and a link to the registration. **A plan in
  trouble is a flag, not a status change**, raised after the FIRST failed payment (Lawrence,
  27 Oct): a plan still running (active or paused) with a failed charge waiting to retry
  (`planFailingSince()`) is amber; a stopped plan (`failed`, after three tries, `planStoppedAt()`)
  is red. Both show on Awaiting Review's *Plan problems* tab, as Overview cards (amber, naming
  the families; red) and as a line on the plan card — Payments read (`payment_plans_select`,
  `0101`).
- **A person's money lives in `participant_money`** (`0114`, one row per participant:
  `fee_cents`, `scholarship_cents`, `discount_cents`, `discount_reason`, `early_discount_cents`,
  `family_discount_cents`), **not on `registration_participants`** — those columns are gone. Read it
  through the embed `participant_money ( … )` on any participants select; the row is visible to the
  family it belongs to and to Payments read, and **null means "not yours to see", never zero**.
  Nobody signed in writes it: the fee is filled by a definer trigger from the event option (and
  re-copied when the option changes); **a price lowered on Setup reaches everyone already
  registered, a raise reaches nobody** (`lower_registered_fees()`, `0145`, Setup write; a person
  whose scholarship plus discount exceeds the new price is skipped and counted); staff decisions go through
  `set_participant_adjustments(participant, scholarship, discount, reason)` (Payments **and**
  Registration write; capped at the fee; the reason is written verbatim, so pass the current one
  back when only the scholarship changes); the discount rules and `waive_deposit()` run as owner.
  `registration_balances` joins it and so **returns no row** to staff without Payments read — a
  `.maybeSingle()` caller shows "—", never 0, and the deposit check asks for the full deposit.
- **Returned-bank-payment fee** (`0123`): an event setting on Setup (`events.returned_payment_fee_cents`,
  $0 = off), disclosed beside the bank choice (Ways to pay, the dashboard pay panel) and in the plan
  agreement **only when over $0**. What is charged is the **snapshot the family saw** — Checkout
  metadata `returned_fee_cents`, stored on `payment_plans.returned_payment_fee_cents` — never the
  event's current value. Only a bank debit the bank actually **returned** adds it (the latest
  charge failed with a failure code — `bankDebitReturned()`; a try Stripe refuses at once adds
  none), once per PaymentIntent and at most once per plan installment, through
  `record_returned_payment_fee()` (service role; the edge functions via `recordReturnedFee()` in
  `_shared/plans.ts`). Fees live in `registration_fees` (household and Payments read; no signed-in
  writer — staff add with `add_registration_fee()` (Payments write) and waive with
  `waive_registration_fee()` (`can_decide_scholarships()`: a decision). Families read their whole
  rows (RLS is per row), so family pages select only kind, amount, date, reason and waived.
  `registration_balances.fees_cents` is the unwaived total and **`balance_cents` includes it**, so a
  plan's remaining charges collect a fee and `settledBalance()` never closes a plan with one unpaid;
  the early-registration rule and `registration_payment_routes` set fees aside (a fee does not make
  a paid family "not finished"). A new reader of the balance that re-derives "net due"
  from the columns must add `fees_cents`.
- **The money audit trail** (`0111`): every write to `payments`, `payment_refunds`, `payment_plans`,
  `coupons`, `coupon_redemptions`, `participant_money` and `registration_fees` lands in `money_change_log`, with the caller's role in `changed_as` since `0190` (administrators read it, on *Money Changes*, `/admin/payments/changes/`, 23 Nov 2026). A
  refund row is edited only while pending and its money never changes; a payment with a refund on
  file stays with its family; `payments.status` follows the refunds on file. **Plans are created
  only by Stripe's webhook** — staff change status, the early-discount decision, the cancel stamps
  and the note. **Coupons have no signed-in writer** until a screen exists. Scholarship plus
  hand-set discount is capped at the fee in the database. The discount rules (`recalc_*`) run for
  staff, the family's own registration or a server-side caller; the "both weeks" volunteer
  discount needs volunteer rows staff have **confirmed**. `registration_paid_cents()` is the
  deposit question for staff with Registration read or Payments read (`0175`; the balances view
  runs with the caller's rights).
- **Paid counts a payment refunded in full** (`0133`): `registration_balances`, `registration_paid_cents()`
  and `registration_review` sum payments with status `succeeded` / `processing` / **`refunded`** and subtract
  succeeded refunds. Summing only `succeeded` subtracted a refunded payment's refunds twice ("Paid
  $-180"). Any new reader of "paid" counts `refunded` payments in the gross.
- **Stripe SDK 23 is on Stripe's `endive` API family.** `2026-09-30.endive` removed `payment_method_types`:
  Checkout Sessions and PaymentIntents restrict the method with **`allowed_payment_method_types`**. The
  site's library (23.4.0 since 22 Dec 2026) sends `2026-12-16.endive`; the edge functions import
  `npm:stripe@23.0.0` (pinned, so a redeploy cannot pick up a newer API by surprise) and send
  `2026-09-30.endive`. Within one family Stripe makes only additions; a new major library brings a new
  family, which can remove things, so read its changelog against the site's Stripe calls before merging.
- **Refunds:** `charge.refunded` → `supabase/functions/stripe-refund-webhook/` (which also emails the payer once a refund is *succeeded*, `refund_receipt`, W66 — claimed by stamping `payment_refunds.receipt_emailed_at`, `0146`, because a card refund is already succeeded when the staff screen records it); per-family refunds via
  `refundPayment` in `app/admin/registrations/[id]/actions.js`; the over-refund guard and
  pending-refund accounting are `0038`/`0044`/`0053`/`0054`. Since `0107` the row is reserved before
  Stripe is called (the guard locks the payment), each form sends a one-time `request_key`, and the
  webhook fills the reserved row (`metadata.refund_row_id`). A payment's status never moves back to
  processing once received, refunded or failed.
  A refund pending more than 10 days is flagged (`isStaleRefund()`, `lib/payments.js`) with
  **Re-check with Stripe** (`app/admin/payments/refundRecheckAction.js`, Payments write): it asks Stripe for
  that refund and records the status only, through the existing pending-only update path.
- **Monthly gifts** (`0192`, 8 Dec 2026, behind `MONTHLY_GIVING` off/staff/on; **on for everyone since
  9 Dec 2026**, after a real $5 staff gift, its cancel and its refund): a Checkout subscription from `createDonationCheckout`; `recurring_gifts`
  (written only by `supabase/functions/stripe-giving-webhook/`, its own endpoint and secret); each charge is
  an ordinary `gifts` row (unique `stripe_invoice_id`, receipt claimed by `receipt_emailed_at`). Rules for
  amounts and the flag are `lib/giving.js`; the Stripe invoice readers are
  `supabase/functions/_shared/giving_stripe.js`. The live `stripe-webhook` ignores these sessions (no
  PaymentIntent). Gift emails never go to `message_log` (Giving grant only). **A gift is refunded from the
  Giving page** (`0194`, Giving write, whole gift, reason required): `request_gift_refund()` reserves it, the
  site asks Stripe (`refundGift` in `app/admin/giving/actions.js`), `release_gift_refund()` undoes a refused
  try; the gift reads Refunded only when `stripe-refund-webhook` hears Stripe confirm it, and that move (the email's claim) emails the donor from giving@.
- **Agreements are signed per person:** one `agreement_signatures` row per person per agreement,
  `signer_role` = `self` | `parent_guardian` | `legal_guardian` | `authorized_adult` (the last needs
  the signer's explicit affirmation). Written by `app/register/family/actions.js`, not the RPC;
  people added later are signed for then; old household-wide rows still cover whoever was on the
  registration when signed. The scholarship and pay-by-check agreements are retired. The Creed
  agreement is at version 3 (`0088`). An agreement can also be a condition of **one activity**
  (`agreement_requirements.activity_id`, first used in `0116` for the Horseback Riding Waiver): the
  Activities page opens it when the rider is ticked onto the activity and saves the signup only with
  the signature (`app/account/activities/actions.js`, scoped to the caller's household). Staff set an
  activity's waiver on the Activities page editor's **Waiver** block (`0117`, 21 Oct): none, the
  outside provider's form (`provider_name`/`provider_url`), or the ministry's own — reused from
  another activity at its current version, or written there. New text is **version n+1 of the same
  key, never an edit in place**; the old version is retired only once no activity points at it, and
  only the edited activity moves. `admin_create_event()` copies activity-scoped requirements since
  `0117` (0083 filtered on `event_id`, which an activity row never has).

**Registration details.** A camper's support and medical details are asked inside the wizard
(card 4) and are a condition of submitting (`0097`; `submitFamilyRegistration` writes
`person_support` and stamps `details_saved_at`); `components/SupportDetailsFields.jsx` serves the
wizard and the dashboard form. Allergens are a tick list (`person_support.allergens`, fixed
vocabulary, `allergy_other`, and `allergy_medications` behind the Medications tick, `0164`; `allergy_detail` means "what happens"); rows saved before `0097` show
"Other: …" until re-saved. Outside-provider waivers need an uploaded confirmation (`0087`, private
bucket `waiver-confirmations`), **and staff review it** (`0124`): each upload is *awaiting check*
(`review_status` pending), *accepted*, or *rejected* with a reason the family reads — rejected is
outstanding again and the family uploads over it. Only `review_waiver_upload()` (Registration
write) sets the review; an invoker guard refuses any direct signed-in change and resets it to
pending whenever the file is replaced. A waiver or provider added after people signed up is a **flag, not a
status change** (`0120`): the review queue's *Waiver outstanding* tab, an amber line on the
registration, the family's dashboard card and Activities page (`signActivityWaiver` signs alone).
**The automatic emails** (`0138`, 27 Oct 2026): a daily Vercel Cron (`vercel.json`, 13:00 UTC) calls
`/api/cron/reminders/` (Vercel's `CRON_SECRET` as a Bearer header), which runs `lib/reminders/run.js`
with the site's **one service-role client**, `lib/supabase/admin.js` (`SUPABASE_SERVICE_ROLE_KEY` in
Vercel; `server-only`). The rules are the dashboard's own (`lib/familyNeeds.js`: `depositDueNow`,
`supportState`; `lib/payments.js`; `lib/plans.js`) and the dates are `lib/reminders/schedule.js`
(decided 27 Oct: deposit and balance monthly on the 15th, then 2 weeks before the balance due date and
on it, then weekly past due; missing details monthly, then 2 weeks and 5 days before camp; a plan
notice 1 week before each payment, 10 days for a bank account (`planNoticeDays()`, 29 Oct); confirmations and off-the-waitlist the next morning; not-submitted
at 3/10/17/24 days; a staff summary on Mondays). Wording: `lib/reminders/templates.js`. One email per
family per day; `reminder_sends` records each thing said once (kind, item_key); a staff **Pause
reminders** (`reminder_pauses`, `set_reminder_pause()`, Registration write) stops the nagging kinds.
**`REMINDERS_MODE`**: unset/`test` emails only @luke14ministries.net (others recorded `skipped`),
`live` emails everyone, `off` stops it. Email Families shows the next 7 days.
**Staff email to families lives at `/admin/email-families`** (Registration write): staff-pressed,
never automatic, one email per household through `lib/email.js`, each logged to `message_log`.
Staff see what was sent in **Emails sent** on each registration page (`loadEmailLog()`) and **Emails
sent to families** on Email Families (`searchEmailLog()`, grouped by send and event with
`groupEmailsBySend()` / `groupSendsByEvent()`; filters in the URL as `q` and `sent_*` — all in `lib/emailLog.js`); since `0132` a send keeps Resend's message id
(`provider_message_id`), linked as *delivery*. Since `0134` the plain text as sent is kept too (`body_text`, under
*What it said* on each line); staff holding Registration read or Payments read see it (`0175`; the
same rule covers statements of need, `family_scholarship_requests`), families do not read `message_log`.
Volunteers arrive a day early (`events.volunteer_arrives_on`).
**A family's contact email (`households.email`) is confirmed before it is used** (`0171`, Lawrence
23 Nov 2026): a new address goes to `household_email_changes` and gets a link (`lib/contactEmail.js`,
`/auth/confirm-contact/`); the old one keeps getting mail until it is pressed. Since `0191` the database
makes the token (`issue_household_email_change()`, service role only) and only the confirm route can
confirm, so the old address is told of every confirmed change. The family's own login
email needs no link; staff with Registration write still set one directly. `guard_household_email()`
refuses any other direct family write. Checkout starts with that address (`checkoutEmail()`), so
receipts go where reminders go. **Everything the ministry sends a family goes to that address; the sign-in
email is only for signing in and password resets** (Lawrence, 23 Nov 2026): the news tick lives beside it on
Manage Household, and the newsletter list (`admin_newsletter_list()`, `0172`) exports it, falling back
to the sign-in email.
**A family can invite another adult to share its household** (W75, `0174`, Lawrence 23 Nov 2026):
Manage Household's *Who can sign in* card emails a link (`lib/householdInvite.js`, `/auth/household-invite/`);
only the token's hash is stored, it lasts 7 days, and `accept_household_invite()` accepts it only for a
signed-in login **whose own email is the one invited** and that has no household yet (two households are
still a staff merge, `0151`). The new login joins as `adult` and, if named, claims that person.
**Since `0178`** (security review, 23 Nov 2026): 10 invites a day per household or login (cancelled
ones counted), and a named person must be 18+ or have no date of birth; a login whose own household is
**provably empty** (only them, only their own person row, nothing else in the database pointing at it,
`household_is_empty_signup()`) has it removed and joins; a join is a line on Changes to Review
(`family_change_log`, `household_members` / `login`) and emails the household's contact address and the
inviter. **The person who set up the household (owner) or staff with Registration write remove a sign-in**
with `remove_household_login()` (never the owner, never yourself). The invite page shows names only while
the invite is open. Contact-email links: 5 a household a day, counted in `household_email_change_requests`
(Cancel does not reset it); a confirmed or applied change emails the replaced address once. The daily
reminders run clears invites 30 days past use and expired links (`forget_old_household_links()`).
"Send us feedback" is 5 an hour per login (`my_feedback_notes_this_hour()`).
Data-deletion requests: `/account/delete-data` → `/admin/deletion-requests`; nothing is deleted
automatically.

**Activity groups** (`0125`, 26 Oct): rafts, and any activity's groups, at
`/admin/activities/groups/?activity=<id>` (with `/print/` — ending in the names-only outfitter list —
and `/export/`), linked "Rafts →" / "Groups →" from each activity. Activities read sees it, Activities
write places. **A camper's paired buddy travels with their camper** — one unit, placed and removed
together, the buddy listed once even if they also signed up (`buildUnits()` in
`lib/activityGroups.js`; the actions recompute it from the database). One row per person per
activity in `activity_group_members`. `activities.min_age` (8 for rafting) is a red *Under 8 — check
with camp staff* flag, never a block; group size (default 6) is a warning, never a lock.

---

## Design scheme — staff pages (23 Nov 2026)

One piece per job; use it rather than copying a string of utilities from a neighbouring file.

- **Page top:** `components/AdminPageHeader.jsx` (title, `actions`, `back`, `intro`). Bare on the gray
  background with cards below; never a white card around the whole page. Order: title, intro, filters,
  then any export row that follows those filters.
- **Headings:** page title h2 (`text-xl font-bold`, from AdminPageHeader); a section h3 `text-lg font-bold`;
  a card title h3 bold (h4 under a section heading), in the page's own colour, never teal.
- **Cards:** the `card` class (`card p-4` for a tighter one); `FoldCard` uses it (`as` sets the level).
- **Buttons:** `btn-primary` / `btn-outline` / `btn-danger` with a size: `btn-sm` is the staff standard,
  `btn-xs` inside a table row; the plain size is for the public site and Check-In's main button. No
  `py-N!` overrides.
- **Fields:** `field` (text box, select, text area, with the focus ring), `field-sm` in a row or a crowded
  filter line, `field-label` above. Add `w-auto` for a field that should not fill its line.
- **Status pills:** `components/Pill.jsx`, round, toned by `PILL_TONE` in `lib/format.js`: red `hold`
  (holds approval), solid red `blocked` (Not permitted), amber `todo`, green `done`, blue `waiting` (on
  someone else), gray `na`, teal `info`. A helper's class string goes in `cls`. The key's words are
  `PILL_TONE_WORDS` (shown under Background Checks' intro).
- **Filter rows:** `components/FilterChips.jsx` (wrapping, solid teal selected, count bubble; `href` for a
  server page, `onClick` for a client list). Event choice stays the one `EventFilter`.
- **Messages:** `components/Notice.jsx` (`error` for any failed save or load, `warn`, `ok`, `info`);
  `components/EmptyState.jsx` (`plain` when a list is simply empty, `missing` when something expected
  is not there).
- **Tables:** `th-cell` / `td-cell`, sentence-case headers; `components/SortMark.jsx` (↕ idle, ▲/▼);
  yes/no cells are `StatusMark` with a `StatusLegend` on print sheets; `ResizableTable` says when a table
  has more columns than fit.
- **Dark mode:** `card`, `field`, `field-sm` and `btn-danger` are on `scripts/gen-dark-css.py`'s lists; a new
  class that draws white or a solid colour from inside itself needs a line there too.

## Stack

Next.js 16 (App Router, **JavaScript — not TypeScript**), Tailwind CSS 4 (CSS-first: the brand
colours and fonts are `@theme` tokens in `app/globals.css`, `lib/` is scanned by its `@source` line,
there is no `tailwind.config.js`), Vercel; Supabase (Postgres +
Auth); Stripe. The request-time hook is `proxy.js` (Next 16's name for `middleware.js`; comments
saying "the middleware" mean it). `app/` routes, `components/` shared UI, `lib/` helpers, `public/`
static assets. `.github/workflows/build.yml` lints and builds every push to `main`.

---

## Blocking facts — read these before writing code

- **`output: 'export'` is gone — do not put it back.** It disables all server code. `next.config.mjs`
  carries `trailingSlash: true` and the security headers (the content security policy is
  enforced since 23 Nov 2026: a new outside service must be added to it or it will not load); **`trailingSlash` stays** (removing it turns
  `/about/` into `/about` across every link). Anything calling this site a "static export" is out of
  date.
- **GitHub Pages is retired — do not revive it.** Hosting is Vercel only, through its GitHub
  integration. The repository is `https://github.com/Luke-14-Ministries/L14-website.git` (formerly `website`,
  and before that `luke-14-ministries.github.io`; GitHub redirects). The `Production` environment under Settings →
  Environments is **Vercel's** — leave it alone. **`build.yml` is not a deploy workflow**; if it
  ever grows a step that uploads, publishes or deploys, something has gone wrong.
- **`NEXT_PUBLIC_BASE_PATH` must stay unset on Vercel.** Setting it breaks every link and image and
  looks like a CSS problem. `asset()` in `lib/site.js` still reads it and returns paths unchanged —
  known dead weight in 16 files, not a bug to fix.
- **Search engines are welcome since 12 Nov 2026 (C9, `dc36479`).** `public/robots.txt` allows `/`
  and keeps `/admin/`, `/account/`, `/auth/` and `/api/` out; `app/layout.jsx` has no `robots`
  noindex and no `"(Preview Build)"` title suffix; `components/PreviewBanner.jsx` is deleted. Do not
  bring any of them back on the live site. The planned test site (DO-THIS-NEXT Stage D) needs its own
  noindex and banner, set for that deployment only.

### What is in DNS *(verified 12 November 2026)*

`luke14ministries.net`:

- **Nameservers: Cloudflare's two** (`christina` and `jakub.ns.cloudflare.com`) since 12 Nov 2026,
  8:32 PM ET. The zone is managed in Cloudflare (Free plan, the admin@ account), **every record DNS
  only** (grey cloud): orange-clouding a record in front of Vercel breaks its certificates.
  **DNSSEC is off.**
- **The website:** `@` A `216.150.1.1` and `www` CNAME `782fe78bad88eaba.vercel-dns-017.com`, the
  values Vercel gave. In Vercel, the bare domain is the Production domain and `www` 308-redirects to
  it. The Squarespace site is retired from the address (it stays in the Squarespace account until that
  plan ends).
- **Microsoft 365's DKIM CNAMEs** `selector1._domainkey` and `selector2._domainkey` are in the zone
  (A7); signing in Microsoft 365 is on since 23 Nov 2026.
- **Microsoft 365 also has `autodiscover`, `lyncdiscover` and `sip` CNAMEs** (Outlook and Teams
  sign-in); keep them.
- **The registrar is Cloudflare Registrar since 19 Nov 2026** (C7), in the same admin@ account as the
  zone. The registrant is the ministry (admin@, changed 13 Nov before the transfer). Registry status
  *client transfer prohibited* (locked); registered until 21 Oct 2028, renewing at cost.
- **Mail is Microsoft 365** — MX `luke14ministries-net.mail.protection.outlook.com`, plus an `MS=`
  verification token.
- **SPF is `v=spf1 include:spf.protection.outlook.com ~all`** — a *soft* fail (`~all`, seen 28 Oct 2026; it was `-all` on 7 Aug). Adding a sender means
  editing this exact line; an error silently breaks every staff email. Change it carefully, with
  someone watching, and never as the last task of a session.
- **DMARC is `p=none` with reports to Cloudflare** (since 23 Nov 2026): `v=DMARC1; p=none;
  rua=mailto:…@dmarc-reports.cloudflare.net;`, read in Cloudflare → Email → DMARC Management. Moving to
  `p=quarantine` (with SPF `-all`) waits until the reports show every real sender passing.
- **Mailchimp is DKIM-authenticated on this domain** (`k2._domainkey`, `k3._domainkey` → `dkim2/dkim3.mcsv.net`, found by Cloudflare's scan on 28 Oct 2026; the 7 August check missed them). SPF does not list it and does not need to. The DNS copy and the records to keep are in DO-THIS-NEXT, *Reference*.
- **Anthropic's domain verification** (`anthropic-domain-verification-…` TXT on `@`): it proves the
  domain to Claude for its Microsoft Entra single sign-on (set up 22 Nov 2026). Since 23 Nov SSO is
  offered but not required, so a broken SSO cannot lock anyone out; keep the record all the same.

---

## Security rules — non-negotiable

These are the ministry's rules, agreed at board level. Do not relax them for convenience.

- **No secret ever enters this repository, OneDrive, or SharePoint.** Not in a commit, not in a
  comment, not "temporarily." Keys live in Vercel's environment variables plus the shared
  password vault. `.env.local` is gitignored; `.env.example` is the committed template and
  contains names only, never values.
- **The one exception is an ENCRYPTED backup (Lawrence, 3 Dec 2026).** The weekly off-site backup of
  the database and Storage files, encrypted with the backup public key, is kept in SharePoint (Website
  library, *Website Backups (encrypted)*; `scripts/backup/`, `REBUILD.md`, `DECISIONS.md`). Nothing
  readable changes: no camper record and no secret goes into SharePoint or OneDrive in readable form,
  and the backup's private key never goes into SharePoint, OneDrive, this repository or a chat (it is in
  Bitwarden for two people, and on paper with the recovery codes).
- **Live Stripe keys live only in Vercel Production and the Supabase function secrets** (since
  29 Oct 2026). Preview deployments and local work use test keys and fake money.
- **The Supabase `service_role` / secret key bypasses row-level security entirely.** It never
  goes in the browser, in this repository, in SharePoint, or in a chat transcript. Server-side
  only, from an environment variable, and only where genuinely required. **The site uses it through one
  client**: `lib/supabase/admin.js`, for the automatic emails (a daily job has no signed-in person) and
  the prayer list's sign-up, confirm and unsubscribe (`0141`; they work through a secret token no
  signed-in or anonymous role may read; the staff pages that reach it, the prayer send and removal and
  Email Families' 7-day preview, check Prayer list write or Registration write first), and the daily
  VolunteerBadge check (`0165`, `app/api/cron/volunteerbadge/`, Lawrence 13 Nov 2026: it reads and
  updates `volunteerbadge_requests` only, never confirms or sends), and VB's signed
  `application.submitted` webhook (`app/api/webhooks/volunteerbadge/`, Lawrence 14 Nov 2026: it
  writes VB's volunteer id on one invite and refreshes it, nothing else); `server-only` fails the build if it is ever imported into
  browser code. Nothing else may use it. Its importers are exactly `app/api/cron/reminders/route.js`,
  `app/admin/email-families/page.jsx`, `app/pray/actions.js`, `app/admin/prayer/actions.js`,
  `app/api/cron/volunteerbadge/route.js`, `app/api/webhooks/volunteerbadge/route.js` and
  `lib/contactEmail.js` (`0191`, 8 Dec 2026: the database makes the contact-email link's token in a
  service-role-only function so no login can pick its own, after the family's own session is checked;
  the signed-out confirm route confirms through it so the old address is always told) (listed in the
  file's header too); family emails sent from a family's own action are logged as the
  family since `0178`, not through it. The key in Vercel is a dedicated Supabase secret key made for
  Vercel on 28 Oct (A1), Production only.
- **Row-level security is enforced at the database level**, not in application code. Every table
  holding family data gets RLS policies. A query that works because the app "wouldn't ask for
  that row" is not secured.
- **No real family data in the preview.** It is a mock-up, and mock-ups leak.
- **No Social Security number, and no report content, ever enters this system.** That is the
  principle, and it holds. **One known edge (VolunteerBadge, `0165`, Lawrence's decision 13 Nov
  2026):** VB's single-volunteer record (`GET /volunteers/{id}`), the only way to find a check
  without a webhook, arrives with the date of birth, the SSN's last four digits and the home
  address, and roster rows carry phone numbers. `lib/volunteerBadgeApi.js` cuts every answer to an
  allow-list the moment it is parsed (`pickVolunteer`, `pickCheck`, `pickRosterRow`), and strips
  report links from everything, so none of it is stored, logged, shown or passed on; it exists only
  in that one function's memory for an instant. Since `0166` the client also compares VB's date of
  birth with ours there (`volunteer(id, { birthdate })`), and only the answer leaves it, as `dobAgrees`
  yes / no / unknown; a no refuses the link. The possible-match notes on Send Background Check Invites never
  read a person's VB record. Lawrence is asking VB for a slimmer answer; switch
  to it if offered. Never widen those allow-lists beyond names (roster last names were added
  13 Nov 2026 at Lawrence's request, for the possible-match note on Send Background Check Invites), log a raw
  VB answer, or put VB's own error text about a person in a message. `volunteerbadge_requests` holds pointers, status words, dates, and VB's first and last name on the record an invite was tied to with a yes/no for the date of birth (`0166`); never the date itself. What is actually stored has grown: alongside
  `background_check_on_file`, `background_check_date` and `expires_on`, migration `0029` added a
  `volunteer_clearances` table with Checkr integration columns — `provider`,
  `checkr_candidate_id`, `checkr_invitation_id`, `checkr_report_id`, `checkr_package`,
  `checkr_status`, `adjudication`, `invitation_sent_at`, `report_completed_at`, `last_synced_at`.
  These are identifiers, a status and timestamps: pointers into Checkr, never the screening data
  itself. Checkr's **hosted invitation** flow is what keeps it that way — the volunteer types
  their SSN and date of birth into Checkr's own form, and we receive only pass/fail. It cannot
  leak from us because we never have it. **`0029` was a placeholder and no longer is** — corrected
  30 August, having said "nothing writes them yet" for four days after it stopped being true.
  `0056`–`0060` built the flow out and `app/admin/background-checks/screening/actions.js` writes
  `person_clearances` today: `provider`, `checkr_status`, `checkr_report_id`,
  `checkr_candidate_id`, `checkr_package`, and a `screening_results` jsonb holding one verdict
  WORD per screening. The guarantee is unchanged and is the reason the file-based flow was chosen
  over Checkr's API — verdict words and pointers, never report content, and no SSN at any point. The
  underlying paperwork still lives in a
  permission-restricted SharePoint folder. Never in email, never in the app. (Checkr's flow is
  retired since `0165`; the VolunteerBadge flow keeps the same rule, with the edge described
  above.) A future flow that would collect PII into this table is a board decision, not a pull
  request.
- **Never paste a key, token, or camper's personal information into a Claude conversation.** A
  secret that appears in a transcript is compromised and must be rotated.
- **Two-factor authentication on every account** — GitHub, Vercel, Supabase, Stripe, Microsoft.
  Prefer authenticator-app (TOTP) over passkeys on shared ministry accounts: a passkey is bound
  to one device and cannot be shared between two admins; a TOTP seed can live in the vault.

### Supabase Auth settings that must stay on

The site's code assumes these dashboard settings (Supabase → Authentication). None of them can be
seen from the repository, so a change in the dashboard breaks things silently. Tick each when
checked and write the date (security review, 23 Nov 2026; Lawrence to check first).

| Setting | Where | Why the site needs it | Last checked |
|---|---|---|---|
| Captcha (Turnstile) on | Attack Protection | Sign-up, sign-in, reset and resend check the widget's token only at Supabase (see *Traps*) | |
| Require current password to change it | Providers → Email (or Sign In / Up) | The dashboard's Change password asks for it; a reset link is exempt | |
| Secure email change (both addresses) | Providers → Email | The Contact page and `/auth/confirm/changed/` say both links are needed | |
| Minimum password length 10, leaked-password check on | Providers → Email / Attack Protection | The forms say "at least 10"; `lib/authErrors.js` words the breach refusal | |
| Confirm email on | Providers → Email | Sign-up lands on Check your email; the Log in form offers the link again | |
| Refresh-token reuse detection on | Sessions | A stolen refresh token used twice ends the session | |
| All four link templates (Confirm sign up, Reset password, Change email address, Magic link) point at `/auth/confirm/?token_hash=…` | Emails | The button page spends the token on a POST; `{{ .ConfirmationURL }}` brings back scanner-spent links (`supabase/EMAIL-TEMPLATE-SNIPPETS.md`) | |

---

## Working rules

- **Never let OneDrive or SharePoint sync this repository.** It corrupts `.git`. The working copy
  lives at `C:\dev\luke14`. Documents go to SharePoint; code does not.
- **Ownership is the ministry's, not a person's.** Production accounts are created under
  `admin@luke14ministries.net`. Never bind a ministry account to a personal GitHub login, and
  never add `admin@` as a verified email on a personal GitHub account.
- **The domain is live (12 Nov 2026).** Any DNS change now changes the live site or the ministry's
  email. Make it in Cloudflare, DNS only, with someone watching, never as the last task of a session,
  and keep the mail records exactly as *What is in DNS* lists them.
- **Record decisions in `DECISIONS.md`** — one short entry per real choice, written when it is made,
  newest at the bottom. Dated narrative goes there, not here.
- **Check this file's numbers before trusting them, and fix any that are wrong in the same
  session.** The hand-edited document drifts; the regenerated ones do not. Two commands settle most
  of it:

  ```powershell
  (Get-ChildItem supabase\migrations -Filter '0*.sql').Name | Select-Object -Last 2  # the real high-water mark
  git log -1 --date=short --format=%ad                                              # how old "where things stand" is
  ```

  The filter matters: `README.md` and `rls_test.sql` in that folder sort after every numbered file.
  A claim about what is *built* cannot be checked this way and goes stale hardest.
- **SharePoint documents: edit the Markdown, regenerate the PDF** with `md files\render.py`
  (`render_checklist.py` for testing scripts). **The ink guard:** a PDF changed by a person since the
  script last wrote it (ink, comments) is not overwritten. Copy it to
  `00 Comments and Critiques\Testing notes` under a dated name **before** re-running with `--force`.
- **Pull before you work, and again before you push** (Lawrence, 11 Nov 2026). Three people push to
  `main` from three PCs: Lawrence's sessions, Larry's, and Cowork through Claude Code. Every session,
  without being reminded:
  - run `git pull --ff-only` (or `git fetch` then rebase) **before starting work**, and **again right
    before pushing**;
  - **never force-push to `main`**;
  - if the pull brings in changes to files you edited, **re-read those files and re-run lint, build and
    the affected tests** before pushing;
  - **before writing a new migration**, check its number against `origin/main`
    (`git ls-tree --name-only origin/main supabase/migrations/`) **and** the live ledger
    (Supabase `list_migrations`), so two people never take the same next number.
- **Cloud sessions** (claude.ai/code) run on the organization environment *Luke 14 Testing*, whose
  setup script runs `npm ci` in the session's own checkout, installs `bcrypt`, `pyotp` and
  `playwright` for Python, and lets the local test PostgreSQL take localhost logins without a
  password, for the RLS harness (21 Dec 2026). A cloud session clones `main` fresh, pushes to a
  `claude/…` branch and opens a draft pull request; merging it is the step that reaches families. It
  commits as "Claude" unless asked to use the person's own name for that session; the shared
  environment must never set a name, or every user's commits would carry it. Work that needs
  files kept only on a PC (the SharePoint PDFs and `render.py`, `.env.local`) is a local session's.
- **Commit in small, described steps.** The commit log is documentation for a future volunteer.
- **Ask before adding a dependency.** Every package is something someone has to keep updated.
- Commit identity is the ministry account, not a personal address. Check `git config user.email`
  if commits start showing up attributed oddly.

---

## Phase roadmap

- **Phase 0** — accounts, ownership, vault, register, governance. Done except printed recovery codes.
- **Phases 1–2** — the core (schema with RLS, sign-up, wizard, Stripe test mode) and the full staff
  admin. **Complete.**
- **Phase 3** — review by real people on the preview URL. Done October 2026.
- **Phase 4 — launch, in three sittings** (DO-THIS-NEXT *Go live*). Stage A (ready ahead) done
  28 Oct; the gate G1–G4 29 Oct; Stage B live Stripe keys 29 Oct – 4 Nov; **Stage C, the domain,
  12 Nov 2026** (the registrar transfer done 19 Nov; the after-checks still open). Board approval for B and C: given by
  Larry, 29 Oct 2026 (`DECISIONS.md`). (Vercel Pro: done 20 Oct.)
- **Now: live.** Small fixes go straight to `main` and reach families in minutes; medium and large
  changes are meant to go through the test site first (DO-THIS-NEXT Stage D, once C has settled).

---

## Hosting

Vercel is on **Pro** since 20 October 2026, with tax-exempt status applied. Hobby was legitimate for
Phases 1–3 only: it is non-commercial (Vercel counts donations as commerce) and one seat. Pro is
$20 per developer seat per month; viewer seats are free, so the second administrator can be added
without cost. Implementation Plan §8.

---

## Where the documentation lives

SharePoint library *Luke 14 Ministries Team Site — Website* (Markdown in each folder's `md files\`):

- `GLOSSARY.md` (root `md files\`) — the project's words in plain English. When a non-technical team
  member asks what a word means, answer in its terms and point them at `Luke14-Glossary.pdf`.
- `IMPLEMENTATION-PLAN.md` — why, and the phase plan (`01 Plans and Decisions`).
- `Luke14-Staff-Questions.md` — open questions (§1) and what staff decided (`01`).
- `Luke14-Access-Model-Plan.md`, `Luke14-Build-Plan-2026-10-16.md` — the grants model; the
  16 October build list (`01`).
- `Luke14-Testing-Script-6.md` — the current test script; `Luke14-Testing-Script-5.md` is the
  record (`01`).
- `DO-THIS-NEXT.md` — the working checklist, including going live in three sittings with every key,
  DNS record and webhook to move (`02 Accounts and Setup`).
- `Luke14-Account-Register.xlsx` — every account, owner and second admin; no passwords, ever (`02`).
- `Luke14-Web-Admin-Handbook.md` — procedures, for the second admin (root).

Repository: `CONTRIBUTING.md` (conventions), `DECISIONS.md` (the decision log),
`supabase/PAYMENT-PLANS-SETUP.md`, `supabase/EMAIL-TEMPLATE-SNIPPETS.md`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
