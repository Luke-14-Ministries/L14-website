import Link from 'next/link';
import { telHref } from '@/lib/phone';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getStaff } from '@/lib/staff';
import RegistrationCard from './RegistrationCard';
import RegistrationsPanel from './RegistrationsPanel';
import CancelRequest from './CancelRequest';
import SupportDetailsCard from './SupportDetailsCard';
import {
  depositOwedCents,
  registrationHeads,
  participantMoney,
  dollars,
  fullScholarshipRequested,
  CLEARING_PILL,
} from '@/lib/payments';
import { sortByAge } from '@/lib/format';
import { balanceDueOn, formatDueDate, formatDueDateShort, dayInMorristown, formatDay } from '@/lib/events';
import { requiresPaymentChoice, feeLabel, planHasProblem } from '@/lib/plans';
import PlanPanel from './PlanPanel';
import FeedbackBox from './FeedbackBox';
import ReplyToStaff from './ReplyToStaff';
import { getProgramLeadership } from '@/lib/programs';
import WelcomeNotice from '@/components/WelcomeNotice';
import { InviteProblem, WaitingInvites } from '@/components/HouseholdInviteNotes';
import { householdPhrase } from '@/lib/householdInvite';
import { depositDueNow, supportState, volunteerApplicationNeeded } from '@/lib/familyNeeds';
import { rejectedOutsideView } from '@/lib/rejectedUploads';
import { CHOOSES_ACTIVITIES } from '@/lib/activityRoles';
import { isVolunteerRole, FAMILY_ROLE_LABEL as ROLE_LABEL } from '@/lib/roles';
import MonthlyGiftCard from './MonthlyGiftCard';

export const metadata = { title: 'Dashboard' };

// Age is derived from date of birth against today -- never stored (a stored age
// goes stale silently). Returns null when no DOB is on file.
function ageFrom(dob) {
  if (!dob) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  const had =
    now.getMonth() + 1 > m || (now.getMonth() + 1 === m && now.getDate() >= d);
  if (!had) age -= 1;
  return age;
}

// "Jul 20–24" / "Oct 29 – Nov 1". Short enough for a title bar, and it is what
// makes a chronological list read as chronological.
function eventDates(ev) {
  const s = ev?.starts_on;
  const e = ev?.ends_on;
  if (!s) return '';
  const fmt = (iso, withYear = false) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
    });
  };
  if (!e || e === s) return fmt(s, true);
  const sameMonth = s.slice(0, 7) === e.slice(0, 7);
  return sameMonth
    ? `${fmt(s)}\u2013${e.split('-')[2].replace(/^0/, '')}, ${e.slice(0, 4)}`
    : `${fmt(s)} \u2013 ${fmt(e, true)}`;
}

// Money is always dollars() (lib/payments.js): two decimals, every time. The
// page had its own formatter with no minimum, and printed "$742.5 balance"
// (Lawrence's screenshot, 26 Oct 2026).

// "Pip", "Pip and Rook", "Pip, Rook and Wren".
function nameList(names) {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Is the deposit being asked for right now? depositDueNow() in
// lib/familyNeeds.js, shared with the automatic emails since 27 Oct 2026.

// The Needs that are a payment wanted now: the Ways to pay button is solid
// for these and an outline otherwise.
const MONEY_NEEDS = new Set([
  'choose how to pay',
  'deposit',
  'payment plan stopped',
  'plan payment failed',
  'balance past due',
]);


const STATUS = {
  draft: ['Draft', 'bg-neutral-100 text-neutral-700'],
  submitted: ['Submitted, awaiting review', 'bg-amber-100 text-amber-800'],
  waitlisted: ['Waitlisted', 'bg-orange-100 text-orange-800'],
  confirmed: ['Confirmed', 'bg-green-100 text-green-800'],
  cancelled: ['Canceled', 'bg-neutral-200 text-neutral-500'],
};

const STAFF_ROLE_LABEL = {
  admin: 'Administrator',
  registrar: 'Registrar',
  coordinator: 'Coordinator',
};

// SoonButton (a disabled "coming soon" button) went on 23 Nov 2026 with its
// last use, Manage Recurring Gift: a control that does nothing is removed
// until the thing exists, not shown greyed out.

// Server component: the queries run on the server as the logged-in family, and
// row-level security guarantees these can only ever return this household's own
// rows -- so what renders here is real data, scoped to them.
export default async function DashboardPage({ searchParams }) {
  const params = await searchParams;
  // Set by Stripe's cancel_url when someone backs out of (or fails) a
  // checkout. Landing here with a plain notice replaces being stranded deep
  // in Stripe's back-history (reported 24 Aug).
  const payCancelled = params?.pay === 'cancelled';
  // Set when a signed-in family account opens a staff page (app/admin/layout,
  // bounceNonStaff in lib/staff.js).
  const noAccess = params?.noaccess === '1';
  // Back from saving a new bank account for a plan (updatePlanPaymentMethod).
  // A bank typed in by hand switches only after Stripe's small deposits are
  // confirmed (11 Nov 2026), so say so rather than imply it's done.
  const planBankSaved = params?.plan === 'updated' && params?.m === 'bank';
  // Back from joining a household by invite (23 Nov 2026, A5-05), or from a
  // waiting invite that could not be joined (?invite=<code>; only the site's
  // own codes print anything).
  const justJoined = params?.joined === '1';
  const inviteProblem = typeof params?.invite === 'string' ? params.invite : '';
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/account/?next=/account/dashboard/');

  // The same login may also be staff. This is the one-account design: staff are
  // ordinary accounts flagged in public.staff, not a separate login. When that
  // is true we surface a clear door into the staff area -- and the staff area
  // links back here -- so a person who is both a parent and a volunteer (or
  // registrar) always knows which "hat" they are wearing. Their family view
  // (here) still shows only their own household; the staff view shows everyone.
  const staff = await getStaff();
  // A program leader is not staff (0061) and had no door to their roster from
  // here -- they had to type /admin (Lawrence, 26 Oct 2026). Only leaders who
  // are not also staff: staff already have the Staff Area button.
  const leaderships = staff ? [] : await getProgramLeadership();

  // CLAUDE.md: never swallow a query error. Every read on this page throws on
  // failure unless it says otherwise -- an empty card here reads as "nothing
  // owed", "nobody registered" or "no payments".
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('first_name, last_name')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) throw new Error(`Your account details: ${profileError.message}`);

  // "Welcome, Pat" (23 Nov 2026): the first name alone, the way the camp
  // office would say it; the email only when no name is saved yet.
  const greeting = profile?.first_name?.trim() || user.email;

  // Which household(s) this login actually BELONGS to, by membership. This
  // scoping is essential for the one-account design: staff RLS can read every
  // family's rows, so a bare query here would show a staff member other
  // families' data on their own personal dashboard. Membership keeps the
  // family hat and the staff hat separate.
  const { data: memberships, error: memberError } = await supabase
    .from('household_members')
    .select('household_id')
    .eq('profile_id', user.id);
  if (memberError) throw new Error(`Your household: ${memberError.message}`);
  const householdIds = (memberships ?? []).map((m) => m.household_id);

  // Invites sent to this sign-in's confirmed address and not yet joined
  // (0179; 23 Nov 2026, A5-21): the relative who signed up on their own, or
  // lost the email, sees it here rather than starting a second household.
  // The card is optional (23 Nov 2026, P99): a failed read is logged and the
  // dashboard carries on without it, so one function (or a deploy that reaches
  // live before 0179) never breaks every family's dashboard.
  const { data: waitingData, error: waitingError } = await supabase.rpc('my_open_household_invites');
  if (waitingError) console.error('dashboard: invites to share a household:', waitingError.message);
  const waitingInvites = waitingError ? [] : waitingData ?? [];

  // people!people_household_id_fkey — the constraint is named EXPLICITLY, and
  // it has to be. Since 0037 there are two foreign keys between households and
  // people (people.household_id -> households, and
  // households.primary_contact_person_id -> people), so a bare `people ( ... )`
  // is ambiguous: PostgREST refuses the whole query rather than guess. That
  // failure is what emptied this card on 24 Aug -- the error was discarded, the
  // card fell back to its empty state, and a family with people on file was
  // told it had none.
  const { data: households, error: householdError } = householdIds.length
    ? await supabase
        .from('households')
        .select(
          'id, display_name, primary_contact_person_id, people!people_household_id_fkey ( id, first_name, last_name, date_of_birth )'
        )
        .in('id', householdIds)
    : { data: [], error: null };
  if (householdError) {
    // Never silently. An empty card that means "we couldn't load this" must not
    // look like an empty card that means "you have nobody".
    console.error('dashboard household query:', householdError.message);
  }
  const household = households?.[0] ?? null;
  // Oldest first, as on Manage Household (Lawrence, 23 Nov 2026).
  const members = sortByAge(household?.people);

  // Faces beside names (requested 24 Aug). Signed URLs, because the bucket is
  // private; an hour's expiry outlives any dashboard visit. The logged-in
  // person's own avatar is found by matching their profile name against the
  // household -- there is no direct profile->person link, and a name match is
  // exactly as good as the data it is drawn from, which is fine for a
  // greeting and would not be fine for anything with consequences.
  const photoUrlByPerson = new Map();
  if (members.length) {
    const { data: photoRows, error: photoError } = await supabase
      .from('person_photos')
      .select('person_id, storage_path')
      .in('person_id', members.map((m) => m.id));
    if (photoError) throw new Error(`Photos: ${photoError.message}`);
    for (const row of photoRows ?? []) {
      if (!row.storage_path) continue;
      const { data: signed, error: signError } = await supabase.storage
        .from('person-photos')
        // 15 minutes, not an hour (Script 5, 18 Oct 2026): a child's photo link
        // should not outlive the visit. Each page load signs fresh ones.
        .createSignedUrl(row.storage_path, 900);
      // Logged, not thrown: a photo link that would not sign should not take
      // the dashboard down; that person shows no photo.
      if (signError) console.error('dashboard photo link:', signError.message);
      if (signed?.signedUrl) photoUrlByPerson.set(row.person_id, signed.signedUrl);
    }
  }
  const normName = (s) => (s || '').trim().toLowerCase();
  const selfPerson = members.find(
    (m) =>
      normName(m.first_name) === normName(profile?.first_name) &&
      normName(m.last_name) === normName(profile?.last_name)
  );
  const myAvatarUrl = selfPerson ? photoUrlByPerson.get(selfPerson.id) ?? null : null;

  // Registrations for this household, newest first, with the event and each
  // participant.
  const { data: registrations, error: registrationsError } = householdIds.length
    ? await supabase
        .from('registrations')
        .select(
          `id, family_notes, created_at, awaiting_family_since, awaiting_family_reason,
           family_replied_at, family_reply_unread,
           hold_since, hold_reason, deposit_waived_at,
           events ( id, name, event_type, starts_on, ends_on, archived_at, hidden_from_families_at, deposit_cents, balance_due_on, campus_map_url, returned_payment_fee_cents, location,
                    event_medical_contacts ( name, phone ) ),
           registration_participants ( id, camp_role, status, checked_in_at, waitlist_reason,
             participant_money ( fee_cents, discount_cents, early_discount_cents, family_discount_cents ),
             people ( id, first_name, last_name, date_of_birth ) )`
        )
        .in('household_id', householdIds)
        .order('created_at', { ascending: false })
    : { data: [] };
  if (registrationsError) throw new Error(`Your registrations: ${registrationsError.message}`);

  // Ordered by WHEN THE EVENT IS, not when the family happened to register
  // (asked for 25 Aug). Two tiers, because a plain ascending sort by date puts
  // last month's camp above next month's retreat — technically chronological
  // and exactly wrong for a dashboard, where the thing coming up is the thing
  // you came to deal with.
  //
  //   1. Upcoming first, soonest at the top.
  //   2. Then past events, most recent first — still reachable, out of the way.
  //
  // "Past" is judged on ends_on, so an event running today is still upcoming.
  // Falls back to created_at when an event has no dates at all, which keeps
  // the order stable rather than arbitrary.
  const todayISO = new Date().toISOString().slice(0, 10);
  const eventEnd = (r) => r.events?.ends_on ?? r.events?.starts_on ?? '';
  const eventStart = (r) => r.events?.starts_on ?? r.events?.ends_on ?? '';
  // An archived event counts as past too (Lawrence, 4 Nov 2026): staff have
  // taken it off every current list, so it should stop asking the family for
  // things. Its card stays, folded among the past ones, money and all.
  const isArchived = (r) => Boolean(r.events?.archived_at);
  const isPast = (r) => {
    const end = eventEnd(r);
    return (Boolean(end) && end < todayISO) || isArchived(r);
  };

  // An event staff cleared from family dashboards (0147: a test event, or one
  // cancelled before it ran) is left out altogether. Its records stay.
  const regs = [...(registrations ?? [])].filter((r) => !r.events?.hidden_from_families_at).sort((a, b) => {
    const aPast = isPast(a);
    const bPast = isPast(b);
    if (aPast !== bPast) return aPast ? 1 : -1;

    const aStart = eventStart(a);
    const bStart = eventStart(b);
    if (!aStart && !bStart) {
      return (b.created_at ?? '').localeCompare(a.created_at ?? '');
    }
    if (!aStart) return 1;
    if (!bStart) return -1;

    // Upcoming: soonest first. Past: most recent first.
    return aPast ? bStart.localeCompare(aStart) : aStart.localeCompare(bStart);
  });
  const regIds = regs.map((r) => r.id);

  // The conversation with camp staff, per registration: staff notes (0019)
  // and the family's own replies (0126), OLDEST first so it reads as a
  // thread. Scoped by regIds (own household's registrations) -- never RLS
  // alone, which hands a staff member every family's rows.
  const { data: staffMsgs, error: staffMsgsError } = regIds.length
    ? await supabase
        .from('registration_family_messages')
        .select('registration_id, body, created_at, author_kind')
        .in('registration_id', regIds)
        .order('created_at', { ascending: true })
    : { data: [], error: null };
  if (staffMsgsError) throw new Error(`Notes from camp staff: ${staffMsgsError.message}`);
  const msgsByReg = new Map();
  for (const m of staffMsgs ?? []) {
    if (!msgsByReg.has(m.registration_id)) msgsByReg.set(m.registration_id, []);
    msgsByReg.get(m.registration_id).push(m);
  }

  // Waivers still owed on activity places already held (0120): one line per
  // person per activity, read from the one view that answers it, scoped to
  // this household explicitly (staff RLS on the view is every family).
  const { data: viewRows, error: owedError } = householdIds.length
    ? await supabase
        .from('activity_waivers_outstanding')
        .select('registration_participant_id, registration_id, person_id, activity_id, activity_name, kind, upload_status, review_note')
        .in('household_id', householdIds)
    : { data: [], error: null };
  if (owedError) throw new Error(`Outstanding waivers: ${owedError.message}`);

  // Plus a volunteer's rejected outfitter confirmation: uploaded "ready in
  // case" with no signup, so the view never sees it, and nothing told the
  // family to upload it again (26 Oct 2026). Scoped to this household's
  // registrations.
  const owedRows = [
    ...(viewRows ?? []),
    ...(await rejectedOutsideView(supabase, viewRows, { registrationIds: regs.map((r) => r.id) })),
  ];
  // Activities nobody has chosen yet (Lawrence, 24 Nov 2026: no family had
  // picked any, and nothing pointed them there). A gentle, optional line on the
  // registration card, never a "Needs:" item: an upcoming event that has
  // activities, a submitted or confirmed person who chooses them
  // (CHOOSES_ACTIVITIES), and not one interest or sign-up from anyone on the
  // registration. Scoped to this household's registrations, never RLS alone.
  const choosers = regs
    .filter((r) => !isPast(r))
    .flatMap((r) =>
      (r.registration_participants ?? [])
        .filter((p) => CHOOSES_ACTIVITIES.has(p.camp_role) && !['cancelled', 'draft'].includes(p.status))
        .map((p) => ({ regId: r.id, eventId: r.events?.id, participantId: p.id }))
    );
  const chooserEventIds = [...new Set(choosers.map((c) => c.eventId).filter(Boolean))];
  const [{ data: offeredRows, error: offeredError }, { data: pickedRows, error: pickedError }] = await Promise.all([
    chooserEventIds.length
      ? supabase.from('activities').select('event_id').in('event_id', chooserEventIds).eq('active', true)
      : Promise.resolve({ data: [], error: null }),
    choosers.length
      ? supabase
          .from('activity_signups')
          .select('registration_participant_id')
          .in('registration_participant_id', choosers.map((c) => c.participantId))
          .neq('status', 'cancelled')
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (offeredError) throw new Error(`Activities offered: ${offeredError.message}`);
  if (pickedError) throw new Error(`Activities chosen: ${pickedError.message}`);
  const eventsWithActivities = new Set((offeredRows ?? []).map((a) => a.event_id));
  const pickedParticipants = new Set((pickedRows ?? []).map((x) => x.registration_participant_id));
  const regsWithPicks = new Set(choosers.filter((c) => pickedParticipants.has(c.participantId)).map((c) => c.regId));
  const activitiesToChoose = new Set(
    choosers.filter((c) => eventsWithActivities.has(c.eventId) && !regsWithPicks.has(c.regId)).map((c) => c.regId)
  );
  const firstNameByPerson = new Map();
  for (const r of regs) {
    for (const p of r.registration_participants ?? []) {
      if (p.people?.id) firstNameByPerson.set(p.people.id, p.people.first_name ?? '');
    }
  }
  // Where each line lands on the Activities page (26 Oct 2026: a volunteer's
  // horseback line opened a page with nowhere to sign it): a camper's own
  // picker, a volunteer's block, or the event's card for anyone else.
  // With more than one event on the list, each line names its event -- two
  // identical "Horseback riding" lines were one per camp week.
  const roleByParticipant = new Map();
  const eventNameByReg = new Map();
  for (const r of regs) {
    eventNameByReg.set(r.id, r.events?.name ?? '');
    for (const p of r.registration_participants ?? []) roleByParticipant.set(p.id, p.camp_role);
  }
  const owedEvents = new Set((owedRows ?? []).map((o) => o.registration_id));
  const owedAnchor = (o) => {
    const role = roleByParticipant.get(o.registration_participant_id);
    if (role === 'camper') return `person-${o.registration_participant_id}`;
    if (isVolunteerRole(role)) return `vol-${o.registration_participant_id}`;
    return `reg-${o.registration_id}`;
  };
  const waiversOwed = (owedRows ?? [])
    .map((o) => ({
      key: `${o.registration_id}:${o.person_id}:${o.activity_id}:${o.kind}`,
      registrationId: o.registration_id,
      anchor: owedAnchor(o),
      eventName: owedEvents.size > 1 ? eventNameByReg.get(o.registration_id) || null : null,
      text:
        o.kind === 'ours'
          ? `${o.activity_name}: ${firstNameByPerson.get(o.person_id) || 'someone'} needs a waiver signed`
          : o.upload_status === 'rejected'
            ? // Camp staff rejected the upload (0124): say why, and ask again.
              `${o.activity_name}: camp staff couldn't accept the confirmation for ${firstNameByPerson.get(o.person_id) || 'someone'} (${o.review_note || 'no reason given'}). Please upload it again.`
            : `${o.activity_name}: upload the outfitter's confirmation for ${firstNameByPerson.get(o.person_id) || 'someone'}`,
    }))
    .sort((a, b) => String(a.eventName ?? '').localeCompare(String(b.eventName ?? '')) || a.text.localeCompare(b.text));

  // Support-profile status per person. Registration ends by promising a fuller
  // form for each attendee; this is how the family finds it, and how they can
  // tell at a glance which ones are still outstanding.
  // One entry per PERSON, carrying EVERY role they hold -- not the first one
  // encountered. The old version stopped at the first participant row for a
  // person, which read as a lie the moment somebody held two: a tester
  // registered as a volunteer at one event and a camper at another saw only
  // "Volunteer", then got the full camper support form and reasonably reported
  // it as a bug (31 Aug). The form was right; this line was wrong.
  const byPerson = new Map();
  for (const r of regs) {
    if (isArchived(r)) continue;
    for (const p of r.registration_participants ?? []) {
      const id = p.people?.id;
      if (!id || p.status === 'cancelled') continue;
      if (!byPerson.has(id)) {
        byPerson.set(id, {
          id,
          name: `${p.people?.first_name ?? ''} ${p.people?.last_name ?? ''}`.trim(),
          firstName: p.people?.first_name ?? '',
          dob: p.people?.date_of_birth ?? null,
          roles: [],
        });
      }
      byPerson.get(id).roles.push({
        role: p.camp_role,
        eventName: r.events?.name ?? '',
      });
    }
  }
  // Oldest first, as on Manage Household (Lawrence, 23 Nov 2026).
  const attendingPeople = sortByAge([...byPerson.values()], (p) => p.dob, (p) => p.firstName);
  const attendingIds = new Set(attendingPeople.map((p) => p.id));

  // "Details on file" means exactly one thing: the details form itself was
  // saved for this person, evidenced by the stamp only that form writes.
  // The previous version inferred it from content and marked BOTH of a
  // family's people done when one form was filled (found in testing, 24 Aug)
  // -- because the registration wizard wrote to some of the same columns.
  // THREE states, not two (31 Aug). Saving the form once used to earn a green
  // "Details on file" even with no photograph and no emergency contact -- a
  // tester saved a mostly-blank form and got the same reassurance as somebody
  // who had filled it in properly. Green is a promise to staff as much as to
  // the family, and it should not be given away for pressing Save.
  //
  // The two things checked beyond the save are the two the form itself calls
  // for by name: the photo ("A photo is required for camp") and the emergency
  // contact ("the one part of the form we'd really like filled in"). Neither
  // BLOCKS -- 0032 decided deliberately that a family without a photo to hand
  // can still hold a place -- so this is amber, never a barrier.
  //
  // Safe to read content here, unlike the 24 Aug bug this replaces: that one
  // inferred completion from columns the registration WIZARD also writes, and
  // so marked a whole family done when one form was filled. Neither the photo
  // nor the emergency contact is ever written by the wizard.
  const supportStatus = new Map(); // personId -> 'complete' | 'incomplete' | 'empty'
  const supportMissing = new Map(); // personId -> ['a photo', 'an emergency contact']
  if (attendingPeople.length) {
    const personIds = attendingPeople.map((p) => p.id);
    const [{ data: supportRows, error: supportError }, { data: photoRows, error: photoError }] = await Promise.all([
      supabase
        .from('person_support')
        // Every column: a camper's required answers (lib/support.js) are
        // checked here too, so the family hears before Update refuses them.
        .select('*')
        .in('person_id', personIds),
      supabase.from('person_photos').select('person_id').in('person_id', personIds),
    ]);
    if (supportError) throw new Error(`Support details: ${supportError.message}`);
    if (photoError) throw new Error(`Photos: ${photoError.message}`);
    const hasPhoto = new Set((photoRows ?? []).map((r) => r.person_id));
    // supportState() in lib/familyNeeds.js -- the same answer the automatic
    // emails use (27 Oct 2026). A camper's required support details (16 Oct)
    // count: the wizard refuses to update a registration until they are in.
    for (const row of supportRows ?? []) {
      const person = attendingPeople.find((ap) => ap.id === row.person_id);
      const isCamper = (person?.roles ?? []).some((r) => r.role === 'camper');
      const { state, missing } = supportState({ row, hasPhoto: hasPhoto.has(row.person_id), isCamper });
      supportStatus.set(row.person_id, state);
      if (missing.length) supportMissing.set(row.person_id, missing);
    }
  }

  // Everyone reviewed? Then the card has done its job and can fold itself to
  // a line (asked for 25 Aug). It is NOT removed: families come back to change
  // a medication or an emergency contact, and a card that vanished when
  // complete would send them hunting.
  const allDetailsDone =
    attendingPeople.length > 0 &&
    attendingPeople.every((p) => supportStatus.get(p.id) === 'complete');
  // Who still owes details: the count on the card's pill, and its open/closed
  // memory's key (SupportDetailsCard.jsx).
  const supportTodo = attendingPeople.filter((p) => supportStatus.get(p.id) !== 'complete');

  // Registered volunteers who haven't filed their volunteer application yet —
  // surfaced as a nudge below, because the application is a separate short
  // form at /register/volunteer and is easy to miss.
  // Not for an event that is over or archived: there is nothing left to
  // apply for.
  const volunteerParts = regs.filter((r) => !isPast(r)).flatMap((r) =>
    (r.registration_participants ?? []).filter(
      (p) => isVolunteerRole(p.camp_role) && p.status !== 'cancelled'
    )
  );
  let volunteersNeedingApp = [];
  const volAppStatus = new Map();
  if (volunteerParts.length) {
    const { data: vapps, error: vappsError } = await supabase
      .from('volunteer_applications')
      .select('registration_participant_id, status')
      .in('registration_participant_id', volunteerParts.map((p) => p.id));
    if (vappsError) throw new Error(`Volunteer applications: ${vappsError.message}`);
    for (const a of vapps ?? []) volAppStatus.set(a.registration_participant_id, a.status);
    volunteersNeedingApp = volunteerParts.filter((p) => volunteerApplicationNeeded(volAppStatus.get(p.id)));
  }
  // "Reviewed separately" matters: the registration pill (e.g. Confirmed)
  // tracks the week's registration, while the application is reviewed by the
  // volunteer team on its own track — without the qualifier the two read as
  // contradictory ("Confirmed" beside "under review").
  const VOL_APP_LABEL = {
    applied: 'submitted; the volunteer team reviews it separately',
    approved: 'approved',
    declined: 'not approved; you can update it and send it again',
    withdrawn: 'withdrawn',
  };

  // What each registration still owes, computed by the registration_balances
  // view (fees minus discounts, scholarships, coupons and payments already in).
  const { data: balances, error: balancesError } = regIds.length
    ? await supabase
        .from('registration_balances')
        .select(
          'registration_id, fee_cents, discount_cents, scholarship_cents, coupon_cents, paid_cents, balance_cents, refund_pending_cents'
        )
        .in('registration_id', regIds)
    : { data: [] };
  if (balancesError) throw new Error(`Balances: ${balancesError.message}`);
  const balByReg = new Map((balances ?? []).map((b) => [b.registration_id, b]));

  // Fees on these registrations (0123): a returned bank payment, or one staff
  // added -- waived ones too, struck through, so the family sees what
  // happened to them. Scoped to this household's registrations explicitly.
  // Only what a family is shown: kind, amount, date, reason, waived -- never
  // the staff columns (who added or waived it, the waiver's reason, ids).
  // RLS lets a family read its own whole row, so the page is what limits it.
  const { data: feeRows, error: feeError } = regIds.length
    ? await supabase
        .from('registration_fees')
        .select('registration_id, kind, amount_cents, reason, created_at, waived_at')
        .in('registration_id', regIds)
        .order('created_at')
    : { data: [], error: null };
  if (feeError) throw new Error(`Dashboard fees: ${feeError.message}`);
  const feesByReg = new Map();
  for (const f of feeRows ?? []) {
    if (!feesByReg.has(f.registration_id)) feesByReg.set(f.registration_id, []);
    feesByReg.get(f.registration_id).push(f);
  }
  const balanceByReg = new Map((balances ?? []).map((b) => [b.registration_id, b.balance_cents]));

  // Every payment on this household's registrations, newest first. Shown as a
  // history under each registration, so "what have we paid and has it
  // cleared?" never needs a phone call.
  const { data: paymentRows, error: paymentError } = regIds.length
    ? await supabase
        .from('payments')
        .select('registration_id, amount_cents, fee_cover_cents, method, status, received_on, created_at')
        .in('registration_id', regIds)
        .order('created_at', { ascending: false })
    : { data: [] };
  if (paymentError) throw new Error(`Payments: ${paymentError.message}`);

  // Refunds, shown to the family alongside their payments. A refund they
  // cannot see is a refund they telephone about -- and their balance has
  // already changed to account for it, so hiding the cause would make the
  // number look wrong.
  const { data: refundRows, error: refundError } = regIds.length
    ? await supabase
        .from('payment_refunds')
        .select('registration_id, amount_cents, fee_cover_cents, status, reason, refunded_on, created_at')
        .in('registration_id', regIds)
        .in('status', ['pending', 'succeeded'])
        .order('created_at', { ascending: false })
    : { data: [] };
  if (refundError) throw new Error(`Refunds: ${refundError.message}`);
  const refundsByReg = new Map();
  for (const r of refundRows ?? []) {
    if (!refundsByReg.has(r.registration_id)) refundsByReg.set(r.registration_id, []);
    refundsByReg.get(r.registration_id).push(r);
  }
  // Buddies, but only where staff have PUBLISHED them: the RLS policy on
  // buddy_assignments checks buddies_published(event_id), so an unpublished
  // pairing simply returns nothing here. No client-side gate needed -- the
  // database refuses to hand it over, which is the right place for that rule.
  const myParticipantIds = regs.flatMap((r) =>
    (r.registration_participants ?? []).map((p) => p.id)
  );

  // Scholarship requests on these registrations, for one question only: has
  // the family asked for a FULL scholarship (then no deposit is asked --
  // fullScholarshipRequested in lib/payments.js). Scoped to this household's
  // own participants explicitly.
  const { data: scholarshipRows, error: scholarshipError } = myParticipantIds.length
    ? await supabase
        .from('scholarships')
        .select('registration_participant_id, requested_cents, granted_cents, status')
        .in('registration_participant_id', myParticipantIds)
    : { data: [], error: null };
  if (scholarshipError) throw new Error(`Dashboard scholarships: ${scholarshipError.message}`);
  const buddyNameByParticipant = new Map();
  if (myParticipantIds.length) {
    const { data: buddyRows, error: buddyError } = await supabase
      .from('buddy_assignments')
      .select(
        `camper_participant_id,
         buddy:registration_participants!buddy_assignments_buddy_participant_id_fkey (
           people ( first_name, last_name ) )`
      )
      .in('camper_participant_id', myParticipantIds)
      .is('ended_at', null);
    if (buddyError) throw new Error(`Buddies: ${buddyError.message}`);
    for (const b of buddyRows ?? []) {
      const n = `${b.buddy?.people?.first_name ?? ''} ${b.buddy?.people?.last_name ?? ''}`.trim();
      if (n) buddyNameByParticipant.set(b.camper_participant_id, n);
    }
  }

  // Where each person is sleeping, once staff have published. Same story as
  // buddies: the RLS policy checks lodging_published(event_id), so an
  // unpublished draft returns nothing and no client-side gate is needed.
  const lodgingByParticipant = new Map();
  if (myParticipantIds.length) {
    // `parent:parent_id ( name )` is the self-join spelling PostgREST accepts
    // for lodgings' own parent_id; the constraint-name hint used here until
    // 29 Sep 2026 was refused (PGRST200) and the error was dropped, so no
    // family ever saw "Staying in" -- Testing Script 4 §11.10. The RLS side
    // of the same fault is migration 0077. Errors here are logged, not lost.
    const { data: bedRows, error: bedError } = await supabase
      .from('lodging_assignments')
      .select(
        'registration_participant_id, lodgings ( name, schematic_url, parent:parent_id ( name, schematic_url ) )'
      )
      .in('registration_participant_id', myParticipantIds);
    if (bedError) console.error('dashboard: lodging query failed:', bedError.message);
    for (const b of bedRows ?? []) {
      const room = b.lodgings?.name;
      if (!room) continue;
      const parent = b.lodgings?.parent?.name;
      // "Lodge 103", not "Lodge — Lodge 103": the venue names rooms with the
      // building already in them (29 Sep 2026). Only prefix when it is not.
      const label =
        parent && !room.toLowerCase().startsWith(parent.toLowerCase()) ? `${parent} ${room}` : room;
      lodgingByParticipant.set(b.registration_participant_id, {
        label,
        // The plan of the BUILDING the room is in (0078); a top-level place
        // may carry its own.
        schematicUrl: b.lodgings?.parent?.schematic_url || b.lodgings?.schematic_url || null,
      });
    }
  }

  // Open cancellation requests, so a registration that has one shows its
  // status instead of offering to raise another.
  const cancelByReg = new Map();
  if (regIds.length) {
    const { data: cancelRows, error: cancelError } = await supabase
      .from('registration_cancellation_requests')
      .select('id, registration_id, participant_ids, reason, requested_at')
      .in('registration_id', regIds)
      .eq('status', 'open');
    // Read as "none open", a failed read would offer to raise a second request.
    if (cancelError) throw new Error(`Cancellation requests: ${cancelError.message}`);
    for (const c of cancelRows ?? []) cancelByReg.set(c.registration_id, c);
  }

  const paymentsByReg = new Map();
  for (const p of paymentRows ?? []) {
    if (!paymentsByReg.has(p.registration_id)) paymentsByReg.set(p.registration_id, []);
    paymentsByReg.get(p.registration_id).push(p);
  }
  // Money currently mid-flight (a bank transfer that hasn't settled). The
  // balance view already counts it as paid; the UI says "clearing" instead of
  // "paid" so the two states never get confused.
  const pendingByReg = new Map();
  for (const p of paymentRows ?? []) {
    if (p.status === 'processing') {
      pendingByReg.set(
        p.registration_id,
        (pendingByReg.get(p.registration_id) ?? 0) + (p.amount_cents ?? 0)
      );
    }
  }

  // Payment plans and "has this family finished registering?" (0080). Both
  // scoped by the household's own registration ids, never by RLS alone.
  const [{ data: routeRows, error: routeError }, { data: planRows, error: planError }] = regIds.length
    ? await Promise.all([
        supabase
          .from('registration_payment_routes')
          .select('registration_id, route')
          .in('registration_id', regIds),
        supabase
          .from('payment_plans')
          .select(
            `id, registration_id, schedule, status, payment_method_label, payment_method_changed_at,
             payment_installments ( id, due_on, amount_cents, status, attempts, last_error, next_attempt_on, last_attempt_at )`
          )
          .in('registration_id', regIds),
      ])
    : [{ data: [] }, { data: [] }];
  if (routeError) throw new Error(`Payment routes: ${routeError.message}`);
  if (planError) throw new Error(`Payment plans: ${planError.message}`);
  const routeByReg = new Map((routeRows ?? []).map((x) => [x.registration_id, x.route]));
  const planByReg = new Map(
    (planRows ?? []).map((p) => [
      p.registration_id,
      {
        ...p,
        payment_installments: [...(p.payment_installments ?? [])].sort((a, b) =>
          a.due_on.localeCompare(b.due_on)
        ),
      },
    ])
  );
  // What paying in full right now costs, early discount included, for every
  // registration that still owes something.
  const owingIds = regIds.filter((id) => (balanceByReg.get(id) ?? 0) > 0);
  const fullRows = await Promise.all(
    owingIds.map((id) => supabase.rpc('pay_in_full_amount', { p_registration_id: id }))
  );
  const fullError = fullRows.find((r) => r.error)?.error;
  if (fullError) throw new Error(`Pay-in-full amounts: ${fullError.message}`);
  const payInFullByReg = new Map(owingIds.map((id, i) => [id, fullRows[i]?.data ?? null]));
  // Not finished: a camp week with nobody cancelled-out, where the family has
  // not yet chosen pay in full / plan / scholarship.
  const unfinished = (r) =>
    requiresPaymentChoice(r.events) &&
    routeByReg.get(r.id) === 'none' &&
    (r.registration_participants ?? []).some((p) => p.status !== 'cancelled');

  // This person's own giving history. The explicit profile filter matters:
  // staff can read ALL gifts under RLS, but "My Giving" must only ever show
  // their own -- even for an administrator wearing their family hat.
  const { data: giftRows, error: giftError } = await supabase
    .from('gifts')
    .select('amount_cents, fund, method, status, received_on, created_at')
    .eq('profile_id', user.id)
    .order('created_at', { ascending: false });
  if (giftError) throw new Error(`Your giving: ${giftError.message}`);
  const myGifts = giftRows ?? [];
  // This login's monthly gifts that are still running (0192), the same
  // explicit profile filter. Shown whatever MONTHLY_GIVING says, so a donor
  // can always reach the Manage button for a gift they already have.
  const { data: monthlyRows, error: monthlyError } = await supabase
    .from('recurring_gifts')
    .select('id, amount_cents, fund, status, next_charge_on, cancel_at_period_end')
    .eq('profile_id', user.id)
    .neq('status', 'canceled')
    .order('created_at', { ascending: false });
  if (monthlyError) throw new Error(`Your monthly gift: ${monthlyError.message}`);
  const myMonthly = monthlyRows ?? [];
  const givingNotice = typeof params?.giving === 'string' ? params.giving : '';
  const givenTotal = myGifts
    .filter((g) => g.status === 'succeeded' || g.status === 'processing')
    .reduce((s, g) => s + (g.amount_cents ?? 0), 0);

  // Adaptive layout: most of the ministry's supporters are donors, not camp
  // families (contributions are ~84% of revenue on the 2024 Form 990). A
  // donor with no registrations gets a giving-first dashboard; a camp family
  // sees registrations first. One login, emphasis to match the person.
  const donorFirst = regs.length === 0 && (myGifts.length > 0 || myMonthly.length > 0);

  const PAY_METHOD_LABEL = {
    card: 'Card',
    bank_transfer: 'Bank transfer',
    check: 'Check',
    cash: 'Cash',
    other: 'Other',
  };
  const PAY_STATUS = {
    pending: ['Started', 'bg-neutral-100 text-neutral-600'],
    processing: ['Clearing the bank', CLEARING_PILL],
    succeeded: ['Received', 'bg-green-100 text-green-800'],
    failed: ['Failed, not received', 'bg-red-100 text-red-800'],
    refunded: ['Refunded', 'bg-neutral-200 text-neutral-600'],
  };
  // "Nov 15, 2026", as on the statement (23 Nov 2026, review).
  const payDate = (p) => formatDay(p.received_on ?? p.created_at);

  // WHAT EACH REGISTRATION STILL NEEDS FROM THE FAMILY (Lawrence, 26 Oct
  // 2026: rows with something outstanding open with an amber "Needs:" chip,
  // and the card's title counts them). Built only from facts this page has
  // already read, scoped to the household, each from the place that already
  // answers it -- nothing here is a new rule:
  //   deposit                 depositDueNow() -- the deposit pill and banner
  //   choose how to pay       unfinished() (off while requiresPaymentChoice is)
  //   payment plan            planHasProblem() -- the plan card's red panel
  //   balance past due        owes, and balanceDueOn() is behind us
  //   staff asked a question  registrations.awaiting_family_since (0089)
  //   support details         the Support details card's own status: anything
  //                           but "Details on file" for someone on it
  //   waivers                 the activity_waivers_outstanding view (0120)
  // The page does not read signatures, so an unsigned agreement is not here.
  // Support details and waivers are about going, so a past event's
  // registration does not ask for them.
  const scholarshipsByPart = scholarshipRows ?? [];
  const needsByReg = new Map();
  for (const r of regs) {
    const bal = balByReg.get(r.id);
    const live = (r.registration_participants ?? []).filter((p) => p.status !== 'cancelled');
    const depositDue = depositDueNow({
      registration: r,
      balance: bal,
      clearingCents: pendingByReg.get(r.id) ?? 0,
      // A granted scholarship counts toward the deposit first (0168).
      depositCents: depositOwedCents({
        perPersonCents: r.events?.deposit_cents,
        participants: r.registration_participants,
        balanceCents: bal?.balance_cents,
        scholarshipCents: bal?.scholarship_cents,
      }),
      fullScholarship: fullScholarshipRequested(live, scholarshipsByPart),
    });
    const needs = [];
    // The same list as links, for the card's "Still to do" line (Lawrence,
    // 11 Nov 2026). Built from the SAME checks, in the same order, so the line
    // and the "Needs:" chip can never disagree. href null: the fix is inside
    // the card itself (the plan panel, the reply box), which opens itself
    // when anything is outstanding.
    const todo = [];
    const waysToPay = `/account/finish/${r.id}/`;
    if (unfinished(r)) {
      needs.push('choose how to pay');
      todo.push({ text: 'choose how to pay', href: waysToPay });
    }
    if (depositDue) {
      needs.push('deposit');
      todo.push({ text: 'pay the deposit', href: waysToPay });
    }
    const plan = planByReg.get(r.id);
    if (plan && plan.status !== 'pending' && planHasProblem(plan)) {
      const t = plan.status === 'failed' ? 'payment plan stopped' : 'plan payment failed';
      needs.push(t);
      todo.push({ text: plan.status === 'failed' ? 'your payment plan stopped (see below)' : 'a plan payment failed (see below)', href: null });
    }
    const dueOn = balanceDueOn(r.events);
    if ((bal?.balance_cents ?? 0) > 0 && dueOn && dueOn < todayISO) {
      needs.push('balance past due');
      todo.push({ text: 'the balance is past due', href: waysToPay });
    }
    if (r.awaiting_family_since) {
      needs.push('staff asked a question');
      todo.push({ text: 'answer a question from staff (below)', href: null });
    }
    if (!isPast(r)) {
      // Named for what is actually missing (Lawrence, 29 Oct 2026: a
      // volunteer read "support details" when only the photo was left). A
      // person missing only the photo is listed under "a photo of"; anyone
      // else -- form never saved, or more than the photo missing -- under
      // "support details for".
      const seen = new Set();
      const supportNames = [];
      const photoNames = [];
      for (const p of live) {
        const id = p.people?.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if ((supportStatus.get(id) ?? 'empty') !== 'complete') {
          const missing = supportMissing.get(id) ?? [];
          const name = p.people?.first_name || 'someone';
          if (missing.length === 1 && missing[0] === 'a photo') photoNames.push({ id, name });
          else supportNames.push({ id, name });
        }
      }
      if (photoNames.length) needs.push(`a photo of ${nameList(photoNames.map((x) => x.name))}`);
      // "Support and medical details" is the form's one name (23 Nov 2026), so
      // parents know allergies and medications are in it.
      if (supportNames.length) needs.push(`support and medical details for ${nameList(supportNames.map((x) => x.name))}`);
      // One link per person: the photo is added on the same details page.
      // kind: which card at the top of the page already lists it (see todo= below).
      for (const x of photoNames) todo.push({ text: `a photo of ${x.name}`, href: `/account/details/${x.id}/`, kind: 'support' });
      for (const x of supportNames) todo.push({ text: `${x.name}'s support and medical details`, href: `/account/details/${x.id}/`, kind: 'support' });
      for (const o of (owedRows ?? []).filter((x) => x.registration_id === r.id)) {
        const who = firstNameByPerson.get(o.person_id) || 'someone';
        const t =
          o.kind === 'ours'
            ? `${o.activity_name} waiver for ${who}`
            : `${o.activity_name} confirmation for ${who}`;
        needs.push(t);
        todo.push({ text: t, href: `/account/activities/?registration=${r.id}`, kind: 'waiver' });
      }
    }
    needsByReg.set(r.id, { needs, todo, depositDue });
  }
  const needCount = [...needsByReg.values()].filter((x) => x.needs.length > 0).length;
  // "All set" only when the money is settled too (Lawrence, 23 Nov 2026: not
  // the right word "when a balance is still owed (and not on a payment
  // plan)"). A balance with a plan running as it should is handled; a balance
  // with no plan reads "Registered" instead. One rule for the card and the
  // heading.
  const balanceStillOwed = (r) => {
    if (!((balByReg.get(r.id)?.balance_cents ?? 0) > 0)) return false;
    const plan = planByReg.get(r.id);
    return !(plan?.status === 'active' && !planHasProblem(plan));
  };
  const owingCount = regs.filter((r) => (needsByReg.get(r.id)?.needs.length ?? 0) === 0 && balanceStillOwed(r)).length;
  // The card's remembered "closed" holds only while the same registrations
  // need something; a new one opens it again (visitChoice.js).
  const registrationsStateKey = `l14.dashboard.registrations:${regs
    .filter((r) => needsByReg.get(r.id)?.needs.length)
    .map((r) => r.id)
    .join(',')}`;

  // Order, settled 25 Aug after a first attempt got it backwards.
  //
  // THE STAFF DOOR IS NAVIGATION. It is the site-wide nav for the handful of
  // accounts that have a second place to be, and navigation belongs at the top
  // whether or not it is urgent. Burying it under the registrations treated it
  // as an aside, which it is not.
  //
  // THE SUPPORT CARD MOVES. Unfinished, it is a to-do that has to catch the eye
  // at login, so it sits ABOVE the registrations. Finished, it is a record of
  // something done, and records belong with the thing they are about: since
  // 27 Oct 2026 that is each person's line in My Household, and the card is
  // not drawn — a list that never moves teaches people to stop reading it.
  const supportCard = (
    <>
        {/* The support profiles registration promises. One card, one row per
            person attending, so the promise made at the end of the wizard has
            somewhere to land. */}
        {attendingPeople.length > 0 && (
          <SupportDetailsCard
            allDone={allDetailsDone}
            count={attendingPeople.length}
            todoCount={supportTodo.length}
            stateKey={`l14.dashboard.support:${supportTodo.map((p) => p.id).join(',')}`}
          >
            <p className="mt-1 text-sm text-neutral-600">
              A short form for each person attending: allergies, medications, what helps on
              a hard day, and an emergency contact. Most of it is optional. Please fill in
              what applies, because staff use it to plan support, meals and medical care.
            </p>
            <ul className="mt-4 divide-y divide-neutral-100">
              {attendingPeople.map((p) => {
                const state = supportStatus.get(p.id) ?? 'empty';
                const missing = supportMissing.get(p.id) ?? [];
                const PILL = {
                  complete: ['bg-green-100 text-green-800', 'Details on file'],
                  incomplete: ['bg-amber-100 text-amber-800', 'Incomplete'],
                  empty: ['bg-amber-100 text-amber-800', 'Not started'],
                };
                const [pillClass, pillText] = PILL[state];
                return (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{p.name}</span>
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${pillClass}`}>
                          {pillText}
                        </span>
                      </span>
                      {/* Every role this person holds, not just the first. A
                          person can be a volunteer at one event and a camper at
                          another, and showing one of them makes the other look
                          like a mistake. */}
                      <span className="mt-0.5 block text-xs text-neutral-500">
                        {p.roles
                          .map(
                            (r) =>
                              `${ROLE_LABEL[r.role] ?? r.role}${r.eventName ? ` · ${r.eventName}` : ''}`
                          )
                          .join('  |  ')}
                      </span>
                      {/* Says WHAT is missing. "Incomplete" on its own sends
                          somebody back through five sections hunting for it. */}
                      {missing.length > 0 && (
                        <span className="mt-0.5 block text-xs text-amber-800">
                          Still needed: {missing.join(' and ')}
                        </span>
                      )}
                    </span>
                    <Link
                      href={`/account/details/${p.id}/`}
                      className={
                        state === 'empty'
                          ? 'btn-primary py-1.5! text-sm'
                          : 'btn-outline py-1.5! text-sm'
                      }
                    >
                      {/* Each button names the form it opens (15 Oct 2026):
                          "Finish it" here and "Complete it now" on the
                          volunteer banner read as one task, and they are two. */}
                      {state === 'empty'
                        ? 'Start support and medical details'
                        : state === 'incomplete'
                          ? 'Complete support and medical details'
                          : 'Review support and medical details'}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </SupportDetailsCard>
        )}
    </>
  );

  return (
    <section className="bg-neutral-50 min-h-[70vh] py-12">
      {/* The temporary "new site" card (lib/notices.js); renders nothing on
          the server and nothing once dismissed or past its date. */}
      <WelcomeNotice />
      <div className="container-site">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
          <div>
            <h1 className="flex items-center gap-3 text-3xl font-bold">
              {myAvatarUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={myAvatarUrl}
                  alt=""
                  className="h-11 w-11 rounded-full object-cover border border-neutral-200"
                />
              )}
              Welcome, {greeting}
            </h1>
            <p className="text-neutral-500">Logged in as {user.email}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {/* Staff door -- only when this login is also active staff: one
                dark button beside Log Out, so it stays on the name's line and
                reads as part of who you are, not as one more registration card
                (Lawrence, 21 Oct 2026). The grants this login holds are the
                tooltip (2 Sep): a grant left on is a screen that shows medical
                or donor detail to anyone looking over a shoulder. */}
            {staff &&
              (() => {
                const grants = [
                  // The grants (0100), not the old staff columns, which can lag.
                  staff.grants?.sensitive && 'Sensitive',
                  staff.grants?.giving && 'Giving',
                  staff.grants?.background_checks === 'write' && 'Background checks',
                ].filter(Boolean);
                const held = [staff.title || STAFF_ROLE_LABEL[staff.role] || staff.role, ...grants].join(' · ');
                return (
                  <Link
                    href="/admin"
                    title={`Staff access: ${held}`}
                    className="rounded-sm bg-brand-dark px-5 py-2 font-semibold text-white hover:bg-brand"
                  >
                    Staff Area
                  </Link>
                );
              })()}
            {!staff && leaderships.length > 0 && (
              <Link
                href="/admin/my-program/"
                title={`You lead: ${leaderships.map((l) => `${l.programName} · ${l.eventName}`).join('; ')}`}
                className="rounded-sm bg-brand-dark px-5 py-2 font-semibold text-white hover:bg-brand"
              >
                My Program
              </Link>
            )}
            {/* A form, not a link. See app/auth/signout/route.js for why. */}
            <form action="/auth/signout/" method="post">
              <button type="submit" className="btn-outline py-2!">
                Log Out
              </button>
            </form>
          </div>
        </div>

        {noAccess && !staff && (
          <div className="mb-8 rounded-lg border border-amber-300 bg-amber-50 p-5" role="status">
            <p className="font-semibold">You don&rsquo;t have access to the staff area.</p>
            <p className="mt-1 text-sm text-neutral-700">
              This account is a family account, so we brought you to your own page. If you
              think you should have staff access, email{' '}
              <a href="mailto:info@luke14ministries.net" className="text-brand underline">
                info@luke14ministries.net
              </a>
              .
            </p>
          </div>
        )}

        {justJoined && household && (
          <div className="mb-8 rounded-lg border border-green-300 bg-green-50 p-5 text-green-900" role="status">
            You&rsquo;ve joined the <span className="font-semibold">{householdPhrase(household.display_name)}</span>.
            Everything below is shared with the other adults on it.
          </div>
        )}

        <InviteProblem code={inviteProblem} className="mb-8" />
        <WaitingInvites invites={waitingInvites ?? []} />

        {planBankSaved && (
          <div className="mb-8 rounded-lg border border-neutral-300 bg-white p-5" role="status">
            <p className="font-semibold">Your new bank account is saved.</p>
            <p className="mt-1 text-sm text-neutral-600">
              If you signed in to your bank, your payment plan uses it now. If you typed in your
              routing and account numbers, Stripe will send two small deposits to that account in a
              day or two and email you how to confirm them. We&rsquo;ll switch your plan once you
              do. Until then it keeps the card or bank account it had.
            </p>
          </div>
        )}

        {payCancelled && (
          <div className="mb-8 rounded-lg border border-neutral-300 bg-white p-5">
            <p className="font-semibold">That payment wasn&rsquo;t completed.</p>
            <p className="mt-1 text-sm text-neutral-600">
              Nothing was charged, and your balance below is unchanged. You can try again
              whenever you&rsquo;re ready. Paying by bank transfer sends more of your payment
              to the ministry. If a card was declined, your bank can usually tell you why.
            </p>
          </div>
        )}

        {/* A plan payment that did not go through, at the top like the
            volunteer application (Lawrence, 27 Oct 2026): the plan's own red
            box is inside the registration card, which a family may not open.
            The button goes to that box, where the card is changed. */}
        {regs
          .filter((r) => needsByReg.get(r.id)?.needs.some((n) => n === 'plan payment failed' || n === 'payment plan stopped'))
          .map((r) => {
            const stopped = needsByReg.get(r.id).needs.includes('payment plan stopped');
            return (
              <div
                key={`plan-problem-${r.id}`}
                className="mb-8 rounded-lg border border-red-300 bg-red-50 p-5 flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <p className="font-semibold text-red-900">
                    {stopped ? 'Your payment plan has stopped' : 'A payment on your plan didn’t go through'}:{' '}
                    {r.events?.name ?? 'your registration'}
                  </p>
                  <p className="text-sm text-red-800">
                    {stopped
                      ? 'Camp staff will be in touch. Saving a new card or bank account starts the plan again.'
                      : 'Change the card or bank account on the plan so the next payment goes through.'}
                  </p>
                </div>
                <a href={`#plan-${r.id}`} className="btn-primary py-2!">
                  Change card or bank account
                </a>
              </div>
            );
          })}

        {volunteersNeedingApp.length > 0 && (
          <div className="mb-8 rounded-lg border border-amber-300 bg-amber-50 p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              {/* One name for one form (Lawrence, 27 Oct 2026): the banner,
                  its button and the line under the volunteer's name all say
                  "the volunteer application". */}
              <p className="font-semibold text-amber-900">
                Volunteer application needed for{' '}
                {volunteersNeedingApp
                  .map((p) => `${p.people?.first_name ?? ''} ${p.people?.last_name ?? ''}`.trim())
                  .join(', ')}
              </p>
              <p className="text-sm text-amber-800">
                Your registration is in. The volunteer application tells us where you&rsquo;d
                like to serve, and it starts the volunteer review.
              </p>
            </div>
            <Link href="/register/volunteer" className="btn-primary py-2!">
              Complete the volunteer application
            </Link>
          </div>
        )}


        {/* Waivers owed on places already held (0120) -- a waiver or an
            outside provider staff added after the signup. Each line opens
            the Activities page at that registration, where it is signed or
            uploaded. */}
        {waiversOwed.length > 0 && (
          <div className="mb-8 rounded-lg border border-amber-300 bg-amber-50 p-5">
            <p className="font-semibold text-amber-900">
              {waiversOwed.length === 1 ? 'A waiver still needed' : 'Waivers still needed'}
            </p>
            <ul className="mt-2 space-y-1 text-sm">
              {waiversOwed.map((w) => (
                <li key={w.key}>
                  <Link
                    href={`/account/activities/?registration=${w.registrationId}#${w.anchor}`}
                    className="font-semibold text-amber-900 underline"
                  >
                    {w.text}
                  </Link>
                  {w.eventName && <span className="text-amber-800"> · {w.eventName}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* A to-do while anyone's details are owed. Once all are on file the
            card goes: support details belong to the PERSON (person_support is
            keyed by person, not event), so each one's "on file" line sits with
            them in My Household (Lawrence, 27 Oct 2026: "should support
            details be in manage household?"). */}
        {!allDetailsDone && supportCard}

        {/* TWO COLUMNS, NOT FOUR CELLS.
            This was one 3-column grid holding four cards in row order, which
            put My Account Settings in row 2 -- and row 2 cannot begin until the
            tall Registrations card in row 1 ends. The result was a column of
            white space under My Household and the settings card stranded most
            of a screen below it (26 Aug). items-start stops a card stretching;
            it cannot stop a row starting late.

            Each side is now its own flex column, so the right-hand cards stack
            against each other instead of against a row boundary. order-* still
            drives the donor-first swap, and now does it within a column.

            The wrappers are `contents` below lg, which removes them from
            layout entirely so all four cards are direct grid children again on
            a phone. That matters: on one narrow column the old reading order
            was Registrations, Household, Giving, Settings, and wrapping would
            have pushed Household below Giving -- demoting "your people" under
            "your money" on the screen most families will actually use. With
            display:contents the order-* classes still place all four, so the
            phone keeps the order it had and only the wide layout changes. */}
        <div className="grid gap-6 lg:grid-cols-3 lg:items-start">
          <div className="contents lg:flex lg:flex-col lg:gap-6 lg:col-span-2">
          {/* Registrations -- real */}
          <RegistrationsPanel
            className={donorFirst ? 'order-3' : 'order-1'}
            needCount={needCount}
            owingCount={owingCount}
            hasRegistrations={regs.length > 0}
            stateKey={registrationsStateKey}
          >

            {regs.length === 0 ? (
              <div className="rounded-sm border border-dashed border-neutral-300 p-6 text-center text-neutral-600">
                <p>You haven&rsquo;t registered anyone yet.</p>
                <Link href="/register/" className="btn-primary py-2! mt-4 inline-block">
                  Register for an Event
                </Link>
              </div>
            ) : (
              <div className="space-y-4">
                {regs.map((r) => {
                  // Oldest first, as on Manage Household (Lawrence, 23 Nov 2026).
                  const parts = sortByAge(r.registration_participants, (p) => p.people?.date_of_birth, (p) => p.people?.first_name);
                  // Each person's fee is on participant_money (0114), read
                  // through the embed above. A family always sees its own
                  // rows, so a missing object is a fault, not a free place:
                  // the title bar then says "—" instead of a total that is
                  // quietly too small (participantMoney logs the miss).
                  const moneyRows = parts.map((p) => participantMoney(p, 'dashboard'));
                  const total = moneyRows.every(Boolean)
                    ? moneyRows.reduce((s, m) => s + m.fee_cents, 0)
                    : null;

                  // What this registration still wants, said on the title bar
                  // so a COLLAPSED card is still honest about it. Computed
                  // here, on the server, from the same balance rows the body
                  // uses -- the bar and the card can never disagree.
                  const bal = balByReg.get(r.id);
                  const clearing = pendingByReg.get(r.id) ?? 0;
                  // Per PERSON (31 Aug). See registrationDepositCents.
                  const depositCents = depositOwedCents({
                    perPersonCents: r.events?.deposit_cents,
                    participants: r.registration_participants,
                    balanceCents: bal?.balance_cents,
                    scholarshipCents: bal?.scholarship_cents,
                  });
                  // One rule for the pill, the banner and the Needs chip.
                  const { needs, todo, depositDue } = needsByReg.get(r.id);
                  const owes = (bal?.balance_cents ?? 0) > 0;
                  // The event's own date (0096); null for events without one,
                  // whose pill stays as it was.
                  const dueOn = balanceDueOn(r.events);

                  // The balance pill comes first on EVERY card that owes
                  // anything, so the same slot always answers the same
                  // question and three cards can be read down the page. The
                  // deposit is a second pill rather than a replacement: it is
                  // a different fact -- what is being asked for right now --
                  // and swapping one for the other made "$1,400 balance" and
                  // "$50 deposit due" look like the same measurement taken on
                  // two registrations (flagged 26 Aug: "not wrong, just
                  // inconsistent").
                  const notFinished = unfinished(r);
                  // A plan running as it should is the balance handled
                  // (Lawrence, 27 Oct 2026: "should somehow indicate a payment
                  // plan is in progress"): one calm pill with what is left and
                  // the next charge, not the amber balance. A plan with a
                  // problem keeps the amber balance; its Needs chip says why.
                  const runningPlan = planByReg.get(r.id);
                  const planOk =
                    owes && runningPlan?.status === 'active' && !planHasProblem(runningPlan);
                  const nextCharge = planOk
                    ? runningPlan.payment_installments.find((i) => ['scheduled', 'processing'].includes(i.status))
                    : null;
                  // Money on its way is its own fact, so it rides BESIDE a plan
                  // or a balance rather than being hidden by them (1 Nov 2026:
                  // a plan's deposit still clearing showed only the grey plan
                  // pill). Blue means "on its way, nothing to do"; the plan
                  // pill stays grey -- arranged, nothing to do -- and the two
                  // are different facts.
                  const clearingPill =
                    clearing > 0 ? [{ text: `${dollars(clearing)} clearing the bank`, tone: 'clearing' }] : [];
                  const status = notFinished
                    ? [{ text: 'Not finished: choose how to pay', tone: 'ask' }]
                    : planOk
                    ? [
                        {
                          text: `Payment plan · ${dollars(bal.balance_cents)} left${
                            nextCharge ? ` · next ${formatDueDateShort(nextCharge.due_on)}` : ''
                          }`,
                          tone: 'neutral',
                        },
                        ...clearingPill,
                      ]
                    : owes
                    ? [
                        {
                          text: dueOn
                            ? `${dollars(bal.balance_cents)} balance · due ${formatDueDateShort(dueOn)}`
                            : `${dollars(bal.balance_cents)} balance`,
                          tone: 'amber',
                        },
                        ...(depositDue
                          ? [{ text: `${dollars(depositCents)} deposit due now`, tone: 'ask' }]
                          : []),
                        ...clearingPill,
                      ]
                    : clearing > 0
                      ? clearingPill
                      : bal
                        ? [{ text: 'Paid in full', tone: 'green' }]
                        : null;

                  // Open by default when something is outstanding; closed
                  // otherwise, with "All set" -- or nothing at all for a past
                  // event that owes nothing (Lawrence, 26 Oct 2026).
                  const defaultOpen = needs.length > 0;
                  const allSet = needs.length === 0 && !(isPast(r) && !owes);

                  return (
                    <RegistrationCard
                      key={r.id}
                      eventName={r.events?.name ?? 'Camp registration'}
                      dateLabel={eventDates(r.events)}
                      // Not for a past event: where it was is no help now.
                      place={isPast(r) ? '' : r.events?.location ?? ''}
                      past={isPast(r)}
                      peopleLabel={(() => {
                        const n = registrationHeads(parts);
                        return `${n} ${n === 1 ? 'person' : 'people'}`;
                      })()}
                      totalLabel={total == null ? '—' : dollars(total)}
                      status={status}
                      // A need the pill already says is not said twice
                      // (Lawrence, 27 Oct 2026: "Needs: deposit" beside "$100
                      // deposit due now"). It still counts: it opens the card
                      // and the "need something" tally reads the full list.
                      needs={needs.filter(
                        (n) => !(n === 'deposit' && depositDue) && !(n === 'choose how to pay' && notFinished)
                      )}
                      allSet={allSet}
                      owing={balanceStillOwed(r)}
                      activitiesHref={
                        activitiesToChoose.has(r.id) ? `/account/activities/?registration=${r.id}` : null
                      }
                      // Dropped when every line repeats a card at the top of
                      // the page (23 Nov 2026): the support and medical
                      // details card while anyone's are owed, the waivers box
                      // while any are. One errand, said once.
                      todo={
                        (isPast(r) && !owes) ||
                        todo.every(
                          (t) =>
                            (t.kind === 'support' && !allDetailsDone) ||
                            (t.kind === 'waiver' && waiversOwed.length > 0)
                        )
                          ? []
                          : todo
                      }
                      // What "complete" means here: nothing to do now. A balance
                      // not yet due is said, so "nothing more to do" is never
                      // said to a family who still owes before camp.
                      complete={
                        allSet && !isPast(r)
                          ? planOk
                            ? 'Your payment plan takes care of the rest.'
                            : owes
                              ? dueOn
                                ? `The ${dollars(bal.balance_cents)} balance is due by ${formatDueDate(dueOn)}.`
                                : `The ${dollars(bal.balance_cents)} balance is still to pay.`
                              : 'Nothing more to do until camp.'
                          : null
                      }
                      stateKey={`l14.dashboard.registration:${r.id}:${needs.join('|')}`}
                      defaultOpen={defaultOpen}
                    >
                      {/* The camp's medical contact, for the people going
                          (0109): the database returns it only to a household
                          with someone registered and not cancelled. */}
                      {(() => {
                        const raw = r.events?.event_medical_contacts;
                        const mc = Array.isArray(raw) ? raw[0] : raw;
                        if (isPast(r) || !(mc?.name || mc?.phone)) return null;
                        return (
                          <p className="mt-3 text-sm text-neutral-700">
                            <span className="font-semibold">Medical contact at camp:</span>{' '}
                            {mc.name}
                            {mc.name && mc.phone ? ' · ' : ''}
                            {mc.phone && (
                              <a href={telHref(mc.phone) ?? undefined} className="text-brand underline">
                                {mc.phone}
                              </a>
                            )}
                          </p>
                        );
                      })()}
                      <ul className="mt-3 divide-y divide-neutral-100">
                        {parts.map((p, i) => {
                          const [statusLabel, cls] = STATUS[p.status] ?? STATUS.submitted;
                          // "Submitted, awaiting review" said nothing about
                          // what was missing (23 Nov 2026). A volunteer's
                          // review starts with the application, so their pill
                          // says whether it is in; everyone else waits on staff.
                          const label =
                            p.status !== 'submitted'
                              ? statusLabel
                              : isVolunteerRole(p.camp_role)
                                ? volunteerApplicationNeeded(volAppStatus.get(p.id))
                                  ? 'Registered, application needed'
                                  : 'Application in, awaiting review'
                                : 'Registered, awaiting staff review';
                          return (
                            <li key={i} className="py-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  {p.people?.first_name} {p.people?.last_name}
                                  <span className="text-neutral-500"> · {ROLE_LABEL[p.camp_role] ?? p.camp_role}</span>
                                </span>
                                <span className={`rounded-full px-3 py-1 text-xs font-semibold ${cls}`}>
                                  {label}
                                </span>
                              </div>
                              {/* Why camp staff put this person on the waitlist
                                  (0128), in their words -- written knowing the
                                  family reads it here. */}
                              {p.status === 'waitlisted' && p.waitlist_reason && (
                                <p className="mt-1 text-xs text-orange-900">
                                  Why {p.people?.first_name || 'this person'} is on the waitlist: {p.waitlist_reason}
                                </p>
                              )}
                              {lodgingByParticipant.get(p.id) && (
                                <p className="mt-1 text-xs text-neutral-600">
                                  Staying in:{' '}
                                  <span className="font-semibold">
                                    {lodgingByParticipant.get(p.id).label}
                                  </span>
                                  {/* Check-in is the trigger for the map and the
                                      building plan (0078): the room may be shown
                                      earlier if staff published, but the way to
                                      find it appears when you have arrived. */}
                                  {p.checked_in_at && (r.events?.campus_map_url || lodgingByParticipant.get(p.id).schematicUrl) && (
                                    <>
                                      {' · '}
                                      {r.events?.campus_map_url && (
                                        <a
                                          href={r.events.campus_map_url}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="text-brand underline"
                                        >
                                          Campus map
                                        </a>
                                      )}
                                      {r.events?.campus_map_url && lodgingByParticipant.get(p.id).schematicUrl && ' · '}
                                      {lodgingByParticipant.get(p.id).schematicUrl && (
                                        <a
                                          href={lodgingByParticipant.get(p.id).schematicUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="text-brand underline"
                                        >
                                          Building plan
                                        </a>
                                      )}
                                    </>
                                  )}
                                </p>
                              )}
                              {buddyNameByParticipant.get(p.id) && (
                                <p className="mt-1 text-xs text-neutral-600">
                                  Buddy for the week:{' '}
                                  <span className="font-semibold">
                                    {buddyNameByParticipant.get(p.id)}
                                  </span>
                                </p>
                              )}
                              {/* Siblings and buddies (ruling 29 Sep 2026): a
                                  sibling MAY be paired with a buddy when a
                                  volunteer is free, and the family must not
                                  read that as a promise. Said here, on the one
                                  page every family sees, because the support
                                  form no longer asks about buddies at all. */}
                              {p.camp_role === 'sibling' &&
                                p.status !== 'cancelled' &&
                                !buddyNameByParticipant.get(p.id) && (
                                  <p className="mt-1 text-xs text-neutral-500">
                                    {/* Lawrence's wording, 14 Oct 2026, replacing a blunter
                                        opener found by the Script 4 round. */}
                                    Camp Celebrate commits to matching up a buddy for every camper.
                                    If there are additional volunteer resources, it may be possible
                                    for siblings to be paired with a buddy as well. Please feel free
                                    to reach out to discuss any concerns with the camp staff at{' '}
                                    <a
                                      href="mailto:registration@luke14ministries.net"
                                      className="text-brand underline"
                                    >
                                      registration@luke14ministries.net
                                    </a>
                                    .
                                  </p>
                                )}
                              {/* Volunteers keep a permanent path back to their
                                  application — the amber banner only covers the
                                  not-yet-filed case. */}
                              {isVolunteerRole(p.camp_role) && p.status !== 'cancelled' && !isPast(r) && (
                                <p className="mt-1 text-xs text-neutral-500">
                                  Volunteer application:{' '}
                                  {VOL_APP_LABEL[volAppStatus.get(p.id)] ?? 'not started'} ·{' '}
                                  <Link href="/register/volunteer" className="text-brand underline font-semibold">
                                    {volAppStatus.has(p.id) && volAppStatus.get(p.id) !== 'withdrawn'
                                      ? 'View or edit the volunteer application'
                                      : 'Complete the volunteer application'}
                                  </Link>
                                </p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                      {r.family_notes && (
                        <p className="mt-3 text-sm text-neutral-600">
                          <span className="font-semibold">Notes to staff:</span> {r.family_notes}
                        </p>
                      )}

                      {/* Staff sent this registration back for more information
                          (0089, 15 Oct 2026). Amber, because it is the family's
                          move; since 0126 the family answers right here, which
                          clears it and puts the registration back in front of
                          staff, and the box turns calm. Since 28 Oct 2026 the
                          same card carries the whole thread (staff notes and
                          the family's replies), folded when there is nothing
                          new to read. Always rendered, so its "Sent" line
                          survives the refresh after a send. */}
                      <ReplyToStaff
                        registrationId={r.id}
                        awaitingSince={r.awaiting_family_since ?? null}
                        awaitingReason={r.awaiting_family_reason ?? null}
                        repliedAt={r.family_replied_at ?? null}
                        replyUnread={Boolean(r.family_reply_unread)}
                        // Every current registration (Lawrence, 28 Oct 2026, Script 6
                        // 17.22: with no conversation yet there was no way to start
                        // one). A past event's card stays quiet.
                        offerWrite={!isPast(r)}
                        messages={(msgsByReg.get(r.id) ?? []).map((m) => ({
                          body: m.body,
                          at: dayInMorristown(m.created_at),
                          fromFamily: m.author_kind === 'family',
                        }))}
                      />

                      {/* Staff put the registration on hold to re-check a
                          change (0098, 16 Oct 2026). Amber, but it is staff's
                          move: nothing is asked of the family unless staff
                          write. */}
                      {r.hold_since && !r.awaiting_family_since && (
                        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm">
                          <p className="font-bold text-amber-900">Camp staff are re-checking this registration</p>
                          {r.hold_reason && <p className="mt-1 text-amber-900">{r.hold_reason}</p>}
                          <p className="mt-1 text-xs text-amber-900">
                            Your places are held while they look. You don&rsquo;t need to do
                            anything unless staff get in touch. Questions? Email{' '}
                            <a href="mailto:registration@luke14ministries.net" className="underline">
                              registration@luke14ministries.net
                            </a>
                            .
                          </p>
                        </div>
                      )}

                      {/* Payment history: every payment on this registration, with
                          its status -- including any fee-cover amount, recorded
                          separately because it never counts toward the balance. */}
                      {(paymentsByReg.get(r.id) ?? []).length > 0 && (
                        <div className="mt-4 rounded-sm border border-neutral-100 bg-neutral-50 p-3">
                          <p className="text-sm font-semibold mb-2">Payments</p>
                          <ul className="divide-y divide-neutral-100 text-sm">
                            {(paymentsByReg.get(r.id) ?? []).map((p, i) => {
                              const [label, cls] = PAY_STATUS[p.status] ?? PAY_STATUS.pending;
                              return (
                                <li
                                  key={i}
                                  className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                                >
                                  <span className="text-neutral-700">
                                    {payDate(p)} · {PAY_METHOD_LABEL[p.method] ?? p.method} ·{' '}
                                    <span className="font-semibold">{dollars(p.amount_cents)}</span>
                                    {(p.fee_cover_cents ?? 0) > 0 && (
                                      <span className="text-neutral-500">
                                        {' '}
                                        + {dollars(p.fee_cover_cents)} processing fee
                                      </span>
                                    )}
                                  </span>
                                  <span
                                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${cls}`}
                                  >
                                    {label}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                          {/* Refunds sit with the payments they reverse, not in
                              a separate place: the family's question is "what
                              happened to my money", and that is one story. */}
                          {(refundsByReg.get(r.id) ?? []).length > 0 && (
                            <ul className="mt-2 border-t border-neutral-200 pt-2 text-sm">
                              {(refundsByReg.get(r.id) ?? []).map((rf, i) => (
                                <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-1">
                                  <span className="text-neutral-700">
                                    {formatDay(rf.refunded_on ?? rf.created_at)} · Refunded{' '}
                                    <span className="font-semibold">{dollars(rf.amount_cents)}</span>
                                    {(rf.fee_cover_cents ?? 0) > 0 && (
                                      <span className="text-neutral-500">
                                        {' '}+ {dollars(rf.fee_cover_cents)} processing fee
                                      </span>
                                    )}
                                    {rf.reason && (
                                      <span className="text-neutral-500"> · {rf.reason}</span>
                                    )}
                                    {/* Where the money actually goes, in the
                                        family's terms. They do not know or care
                                        that the ministry uses Stripe (26 Aug);
                                        they care that $10 is coming back and
                                        roughly when, so that they do not ring up
                                        on day two. */}
                                    <span className="block text-xs text-neutral-500">
                                      {rf.status === 'succeeded'
                                        ? 'Sent back to the card or bank account you paid from.'
                                        : 'On its way back to the card or bank account you paid from. This usually takes a few days.'}
                                    </span>
                                  </span>
                                  <span
                                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                                      rf.status === 'succeeded'
                                        ? 'bg-green-100 text-green-800'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {rf.status === 'succeeded' ? 'Refunded' : 'Refund on its way'}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {(() => {
                        const moneyBox = (() => {
                        const b = balByReg.get(r.id);
                        if (!b) return null;
                        const reductions =
                          (b.scholarship_cents ?? 0) + (b.discount_cents ?? 0) + (b.coupon_cents ?? 0);
                        const fees = feesByReg.get(r.id) ?? [];
                        if (reductions === 0 && fees.length === 0) return null;
                        const bal = b.balance_cents ?? 0;
                        return (
                          <div className="w-full max-w-xs shrink-0 rounded-sm border border-neutral-200 bg-neutral-50 px-4 py-2 text-sm">
                            <div className="flex justify-between py-0.5">
                              <span className="text-neutral-500">Fees</span>
                              <span>{dollars(b.fee_cents)}</span>
                            </div>
                            {(b.scholarship_cents ?? 0) > 0 && (
                              <div className="flex justify-between py-0.5 text-green-700">
                                <span>Scholarship</span>
                                <span>−{dollars(b.scholarship_cents)}</span>
                              </div>
                            )}
                            {(b.discount_cents ?? 0) > 0 && (
                              <div className="flex justify-between py-0.5 text-green-700">
                                <span>Discount</span>
                                <span>−{dollars(b.discount_cents)}</span>
                              </div>
                            )}
                            {(b.coupon_cents ?? 0) > 0 && (
                              <div className="flex justify-between py-0.5 text-green-700">
                                <span>Coupon</span>
                                <span>−{dollars(b.coupon_cents)}</span>
                              </div>
                            )}
                            {/* 0123: each fee on its own line, with its date; a
                                waived one struck through and marked. */}
                            {fees.map((f, i) => (
                              <div
                                key={i}
                                className={`flex justify-between gap-2 py-0.5 ${f.waived_at ? 'text-neutral-400' : 'text-amber-800'}`}
                              >
                                <span>
                                  {feeLabel(f)} ({formatDay(f.created_at)})
                                  {f.waived_at && <span className="ml-1 text-xs">waived</span>}
                                </span>
                                <span className={f.waived_at ? 'line-through' : ''}>{dollars(f.amount_cents)}</span>
                              </div>
                            ))}
                            <div className="flex justify-between py-0.5">
                              <span className="text-neutral-500">Paid</span>
                              {/* Nothing paid reads "$0", never "−$0". */}
                              <span>{(b.paid_cents ?? 0) > 0 ? `−${dollars(b.paid_cents)}` : dollars(0)}</span>
                            </div>
                            {/* Beside the balance, never inside it (0053). A
                                refund that has not landed is not money the
                                family has back, and it must not quietly turn
                                into something they owe. */}
                            {(b.refund_pending_cents ?? 0) > 0 && (
                              <div className="flex justify-between py-0.5 text-amber-800">
                                <span>Refund on its way</span>
                                <span>{dollars(b.refund_pending_cents)}</span>
                              </div>
                            )}
                            <div className="flex justify-between py-0.5 border-t border-neutral-200 font-semibold">
                              <span>{bal < 0 ? 'Credit' : 'Balance'}</span>
                              <span className={bal < 0 ? 'text-green-700' : bal > 0 ? 'text-amber-700' : ''}>
                                {bal < 0 ? `−${dollars(-bal)}` : dollars(bal)}
                              </span>
                            </div>
                          </div>
                        );
                      })();
                        const hasMoneyBox = Boolean(moneyBox);
                        return (
                          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start">
                            {moneyBox}
                      {/* Money buttons: beside the money box, stacked (Lawrence,
                          14 Nov 2026), or in a row when there is no box. The
                          registration's own buttons are the next row: two
                          different errands (flagged 26 Aug). Money first, then
                          the registration itself: who is coming, what they will
                          do, what has been signed.
                          One way in to paying (Lawrence, 27 Oct 2026: the
                          dashboard's Pay deposit / Payment plan / Request help
                          buttons were "redundant with the next page"). Every
                          way to pay -- the deposit, any amount, in full, a
                          plan, a scholarship request -- is on Ways to pay,
                          which also links the statement. */}
                      <div className={hasMoneyBox ? 'flex flex-col items-start gap-2 text-center sm:items-stretch' : 'flex flex-wrap items-center gap-3'}>
                        {(() => {
                          const owing = balanceByReg.get(r.id) ?? 0;
                          const clearingNow = pendingByReg.get(r.id) ?? 0;
                          // Solid only while a payment is needed NOW -- the
                          // deposit, a plan problem, a past-due balance (the
                          // same Needs as the pills). A running plan, or a
                          // balance not yet due, gets the quiet outline: still
                          // there for an extra payment (27 Oct 2026).
                          const payNow = needsByReg
                            .get(r.id)
                            .needs.some((n) => MONEY_NEEDS.has(n));
                          // Two different truths, two different badges: money
                          // still clearing the bank is NOT the same as paid.
                          if (owing <= 0) {
                            return clearingNow > 0 ? (
                              <span
                                className={`inline-flex items-center rounded-full ${CLEARING_PILL} px-3 py-1 text-sm font-semibold`}
                                title="A bank transfer may take a few days to clear. Nothing more to do."
                              >
                                Paid · {dollars(clearingNow)} clearing the bank
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-green-100 text-green-800 px-3 py-1 text-sm font-semibold">
                                Paid in full ✓
                              </span>
                            );
                          }
                          // On a phone (23 Nov 2026) Ways to pay is the one solid,
                          // full-width button whenever anything is owed, and it
                          // carries the amount and the due date, so the card's
                          // main errand is the first thing under a thumb.
                          const dueOnPay = balanceDueOn(r.events);
                          const phoneDue = dueOnPay
                            ? dueOnPay < todayISO
                              ? ' · past due'
                              : ` · due ${formatDueDateShort(dueOnPay)}`
                            : '';
                          return (
                            <>
                              <span className="contents sm:hidden">
                                <Link href={`/account/finish/${r.id}/`} className="btn-primary py-2! w-full text-center">
                                  Ways to pay · {dollars(owing)}
                                  {phoneDue}
                                </Link>
                              </span>
                              <span className="hidden sm:contents">
                                <Link
                                  href={`/account/finish/${r.id}/`}
                                  title="Pay the deposit, any amount or in full, set up a payment plan, or request help with the fee."
                                  className={payNow ? 'btn-primary py-2!' : 'btn-outline py-2!'}
                                >
                                  Ways to pay
                                </Link>
                              </span>
                              {clearingNow > 0 && (
                                <span
                                  className={`rounded-full ${CLEARING_PILL} px-2.5 py-0.5 text-xs font-semibold`}
                                  title="A bank transfer may take a few days to clear. Nothing more to do."
                                >
                                  {dollars(clearingNow)} clearing the bank
                                </span>
                              )}
                            </>
                          );
                        })()}
                        {/* A button from the small breakpoint up; on a phone,
                            a text link under the card's buttons (below). */}
                        <span className="hidden sm:contents">
                          <Link
                            href={`/account/statement/${r.id}`}
                            title="A printable statement: fees, scholarships, payments, and balance."
                            className="btn-outline py-2!"
                          >
                            Statement
                          </Link>
                        </span>
                      </div>
                          </div>
                        );
                      })()}

                      {/* Not finished (30 Sep 2026): camp weeks need a
                          payment choice. Replaces the deposit banner below,
                          because the deposit is now part of that choice. */}
                      {unfinished(r) && (
                        <div className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                          <p className="font-semibold">Your registration isn&rsquo;t finished yet.</p>
                          <p className="mt-1">
                            Choose how you&rsquo;ll pay: in full, with a payment plan, or by
                            requesting help with the fee.
                          </p>
                          <Link href={`/account/finish/${r.id}/`} className="btn-primary mt-2 inline-block py-2!">
                            Choose how to pay
                          </Link>
                        </div>
                      )}
                      {planByReg.get(r.id) && planByReg.get(r.id).status !== 'pending' && (
                        <PlanPanel
                          registrationId={r.id}
                          plan={planByReg.get(r.id)}
                          installments={planByReg.get(r.id).payment_installments}
                          balanceCents={balanceByReg.get(r.id)}
                        />
                      )}

                      {/* Deposit-due banner (Larry, 24 Aug: the $50 deposit is
                          REQUIRED). Implemented as a strong, explained ask
                          rather than a hard gate -- the registration is
                          already saved by the time anyone reads this, and a
                          family stuck at a payment wall abandons; a family
                          told plainly why the deposit matters pays it. Shown
                          only while NOTHING has been paid or is clearing. */}
                      {(() => {
                        const b = balByReg.get(r.id);
                        const dep = depositOwedCents({
                          perPersonCents: r.events?.deposit_cents,
                          participants: r.registration_participants,
                          balanceCents: b?.balance_cents,
                          scholarshipCents: b?.scholarship_cents,
                        });
                        // Distinct people, not participant rows -- a parent who is
                        // also volunteering is one head (§14.3, 29 Sep).
                        const heads = registrationHeads(r.registration_participants);
                        // Waived by staff (0096), something paid or clearing,
                        // or a full scholarship asked for: nothing is asked
                        // (depositDueNow, the pill's rule too).
                        if (!needsByReg.get(r.id).depositDue) return null;
                        // Camp weeks ask for the deposit through "choose how
                        // to pay" (and a plan takes it as its first payment).
                        if (unfinished(r) || planByReg.get(r.id)) return null;
                        return (
                          <div className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                            <p className="font-semibold">
                              Please pay the {dollars(dep)} deposit so staff can approve this registration.
                              {heads > 1 && dep === (r.events?.deposit_cents ?? 0) * heads
                                ? ` That is ${dollars(r.events?.deposit_cents ?? 0)} for each of the ${heads} people on it.`
                                : ''}
                              {(b?.scholarship_cents ?? 0) > 0 ? ' Your scholarship has already paid part of it.' : ''}
                            </p>
                            <p className="mt-1">
                              If you&rsquo;d like to request a full scholarship instead, choose it under
                              &ldquo;Ways to pay&rdquo; above. No deposit is needed then, and staff will be
                              in touch.
                            </p>
                            <p className="mt-1">
                              The deposit tells us your family is coming, so we can book vendors and
                              reserve places for the right number of people. You can pay the rest all at
                              once, in parts, or with a payment plan, with no extra fee.
                              {balanceDueOn(r.events) ? (
                                <>
                                  {' '}The balance is due by{' '}
                                  <strong>{formatDueDate(balanceDueOn(r.events))}</strong>.
                                </>
                              ) : (
                                ' Camp staff will be in touch about the due date.'
                              )}
                            </p>
                          </div>
                        );
                      })()}

                      {/* Two equal columns on a phone, a wrapping row above it
                          (23 Nov 2026). */}
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
                        <Link
                          href={`/register/family/?event=${r.events?.id ?? ''}`}
                          title="Opens your saved registration so you can make changes."
                          className="btn-outline py-2! text-center"
                        >
                          Edit Registration
                        </Link>
                        {/* Activities live on their own page: a family with
                            three people and eleven activities is more screen
                            than a dashboard card should carry. */}
                        {/* The family chooses (CHOOSES_ACTIVITIES, 27 Oct 2026);
                            volunteers sign waivers and upload providers'
                            confirmations. A registration with neither has
                            nothing there, so the button does not appear. */}
                        {(r.registration_participants ?? []).some(
                          (p) =>
                            (CHOOSES_ACTIVITIES.has(p.camp_role) || isVolunteerRole(p.camp_role)) &&
                            p.status !== 'cancelled'
                        ) && (
                          // This registration's event only (Script 6 item 7.1,
                          // 26 Oct): the page links on to all events.
                          <Link
                            href={`/account/activities/?registration=${r.id}`}
                            title="Choose activities for your family; volunteers sign waivers and upload outside providers' confirmations here too."
                            className="btn-outline py-2! text-center"
                          >
                            {/* Volunteers go where their camper goes; on that
                                page they only sign activity waivers (Lawrence,
                                4 Nov 2026: "Choose activities" read wrong for a
                                volunteer-only registration). */}
                            {(r.registration_participants ?? []).some(
                              (p) => CHOOSES_ACTIVITIES.has(p.camp_role) && p.status !== 'cancelled'
                            )
                              ? 'Choose activities'
                              : 'Activity waivers'}
                          </Link>
                        )}
                        {/* Agreements are event things, so the primary route
                            to them lives with the event (flagged 24 Aug); the
                            account-settings link remains as a second door. */}
                        <span className="hidden sm:contents">
                          <Link
                            href="/account/agreements/"
                            title="The agreements you signed for this registration, with the exact wording."
                            className="btn-outline py-2!"
                          >
                            Signed agreements
                          </Link>
                        </span>
                      </div>
                      {/* On a phone the two records are text links, so the
                          buttons above are only the things to do. */}
                      <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm sm:hidden">
                        <Link href={`/account/statement/${r.id}`} className="font-semibold text-brand underline">
                          Statement
                        </Link>
                        <Link href="/account/agreements/" className="font-semibold text-brand underline">
                          Signed agreements
                        </Link>
                      </p>

                      {/* Last, quiet, and behind a disclosure. Cancelling is
                          rare and consequential; it does not belong beside
                          Pay as an equal-weight button. */}
                      <CancelRequest
                        registrationId={r.id}
                        people={parts.map((p) => ({
                          participantId: p.id,
                          name: `${p.people?.first_name ?? ''} ${p.people?.last_name ?? ''}`.trim(),
                        }))}
                        openRequest={cancelByReg.get(r.id) ?? null}
                      />
                    </RegistrationCard>
                  );
                })}
                <Link href="/register/family" className="btn-outline py-2! inline-block">
                  New Registration
                </Link>
              </div>
            )}
          </RegistrationsPanel>

          {/* Giving -- real history, giving-first for donors */}
          <div id="giving" className={`rounded-lg bg-white border border-neutral-200 shadow-xs p-6 ${donorFirst ? 'order-1' : 'order-3'}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
              <h2 className="text-xl font-bold">My Giving</h2>
              {givenTotal > 0 && (
                <span className="text-sm text-neutral-600">
                  Total given: <strong>{dollars(givenTotal)}</strong>
                </span>
              )}
            </div>

            {(myMonthly.length > 0 || givingNotice) && (
              <MonthlyGiftCard gifts={myMonthly} notice={givingNotice} />
            )}

            {myGifts.length === 0 ? (
              <p className="text-neutral-500">
                No gifts on record for this account yet. When you give online while logged
                in, your gifts and receipts appear here.
              </p>
            ) : (
              <ul className="divide-y divide-neutral-100 text-sm mb-2">
                {myGifts.map((g, i) => {
                  const [label, cls] = PAY_STATUS[g.status] ?? PAY_STATUS.pending;
                  return (
                    <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="text-neutral-700">
                        {formatDay(g.received_on ?? g.created_at)} ·{' '}
                        <span className="font-semibold">{dollars(g.amount_cents)}</span>
                        <span className="text-neutral-500"> · {g.fund}</span>
                      </span>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${cls}`}>
                        {label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}

            <p className="mt-3 text-sm text-neutral-600">
              Luke 14 Ministries is a registered <strong>501(c)(3)</strong> nonprofit
              organization, and <strong>donations are tax-deductible</strong> to the extent
              allowed by law. Event registration payments, such as camp and retreats, are not.
              They cover event costs such as food, lodging and activities.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              {/* Same destination as the header's Donate button, and that is
                  deliberate: this one completes the giving card's story ("your
                  history, and here is where a new gift goes"), while the header
                  button serves people anywhere on the site. One consistent
                  label, logged in or not, donor or not. */}
              <Link href="/donate" className="btn-gold py-2!">
                Make a New Gift
              </Link>
              {/* The donor's own statement (27 Oct 2026), the same sheet staff
                  print; shown once a gift has settled. */}
              {myGifts.some((g) => g.status === 'succeeded') && (
                <Link href="/account/giving-statement/" className="btn-outline py-2!">
                  Giving statement
                </Link>
              )}
            </div>
          </div>

          </div>

          <div className="contents lg:flex lg:flex-col lg:gap-6">
          {/* Household -- real */}
          <div className={`rounded-lg bg-white border border-neutral-200 shadow-xs p-6 ${donorFirst ? 'order-4' : 'order-2'}`}>
            <h2 className="text-xl font-bold mb-4">My Household</h2>
            {householdError ? (
              <p className="text-amber-800">
                We couldn&rsquo;t load your household just now. Refreshing the page usually
                fixes it. If it doesn&rsquo;t, please let us know.
              </p>
            ) : members.length === 0 ? (
              <p className="text-neutral-500">
                No family members on file yet. Add them below, or register and we&rsquo;ll
                add them for you.
              </p>
            ) : (
              <ul className="space-y-2 text-neutral-700">
                {members.map((m) => {
                  const age = ageFrom(m.date_of_birth);
                  const photo = photoUrlByPerson.get(m.id);
                  return (
                    <li key={m.id} className="flex items-center gap-3">
                      {photo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={photo}
                          alt=""
                          className="h-9 w-9 shrink-0 rounded-full object-cover border border-neutral-200"
                        />
                      ) : (
                        <span
                          aria-hidden
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-neutral-100 text-xs font-bold text-neutral-400"
                        >
                          {(m.first_name?.[0] ?? '') + (m.last_name?.[0] ?? '')}
                        </span>
                      )}
                      <span>
                        {m.first_name} {m.last_name}
                        <span className="text-neutral-500">
                          {age != null ? ` (age ${age})` : ' (no date of birth yet)'}
                        </span>
                        {/* Named here so "who do staff call?" is answerable
                            from the dashboard, and so changing the contact
                            visibly changes something (0037). */}
                        {household?.primary_contact_person_id === m.id && (
                          <span
                            className="ml-2 inline-block whitespace-nowrap rounded-full bg-neutral-100 px-2 py-0.5 text-xs font-semibold text-neutral-600"
                            title="Camp staff contact this person about your household"
                          >
                            primary contact
                          </span>
                        )}
                        {allDetailsDone && attendingIds.has(m.id) && (
                          <span className="block text-xs text-neutral-500">
                            Support and medical details on file ✓ ·{' '}
                            <Link href={`/account/details/${m.id}/`} className="text-brand underline">
                              Review
                            </Link>
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-4">
              <Link href="/account/household/" className="btn-outline py-2! inline-block">
                Manage household
              </Link>
            </div>
          </div>

          {/* Account settings -- change password works today */}
          <div className={`rounded-lg bg-white border border-neutral-200 shadow-xs p-6 ${donorFirst ? 'order-2' : 'order-4'}`}>
            <h2 className="text-xl font-bold mb-4">My Account Settings</h2>
            <ul className="space-y-2 text-neutral-700">
              {/* Each link is the page's own name, as its heading and browser tab
                  say it (23 Nov 2026), with a short gray line for what is on it.
                  Two different emails (Lawrence, 23 Nov 2026) stay named apart:
                  the login email here, the household's (where camp email goes)
                  under Manage household. The two household links (contact
                  details, and who can log in, A5-22) are one now: one page. */}
              <li>
                <Link href="/account/contact" className="text-brand underline">
                  My account details
                </Link>
                <span className="block text-xs text-neutral-500">Your name, phone and login email</span>
              </li>
              <li>
                <Link href="/account/household/" className="text-brand underline">
                  Manage household
                </Link>
                <span className="block text-xs text-neutral-500">
                  Household email and address (where camp email goes){household ? ', and who can log in' : ''}
                </span>
              </li>
              <li>
                <Link href="/account/reset-password" className="text-brand underline">
                  Change password
                </Link>
              </li>
              <li>
                <Link href="/account/security" className="text-brand underline">
                  Extra login security (a code from your phone)
                </Link>
              </li>
              <li>
                {/* A family should never have to ask us what they signed. */}
                <Link href="/account/agreements" className="text-brand underline">
                  Signed agreements
                </Link>
              </li>
              <li>
                <Link href="/account/household/#news" className="text-brand underline">
                  Email preferences
                </Link>
              </li>
              <li>
                <Link href="/account/delete-data" className="text-brand underline">
                  Delete my data
                </Link>
              </li>
            </ul>
          </div>

          {/* In the right-hand, general column under Account settings, not under
              the registrations (Lawrence, 26 Oct 2026): asked for, not competing
              with registering. Last in the order on a phone. */}
          <div className="order-5">
            <FeedbackBox />
          </div>
          </div>
        </div>


      </div>
    </section>
  );
}
