import Link from 'next/link';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { yearsSince } from '@/lib/format';
import VolunteerApplication from './VolunteerApplication';
import BackBar from '@/components/BackBar';
import BackLink, { TITLE_ROW } from '@/components/BackLink';
import { isVolunteerRole } from '@/lib/roles';
import { getCampFacts } from '@/lib/campFacts';

export const metadata = { title: 'Volunteer' };

// "$495", or "$495.50" when there are cents (the line said "$495" by hand).
const wholeDollars = (cents) =>
  `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

// The volunteer application, for real. The sequence is: create an account,
// register (choosing the role "Volunteer" — solo volunteers are simply a
// household of one), then complete the short application here. Staff review
// applications on the admin Volunteers page; background-check paperwork never
// touches this site (a yes/no and dates live in volunteer_clearances,
// documents stay in the restricted SharePoint folder).
export default async function VolunteerPage() {
  const user = await getCurrentUser();

  // ---- Logged out: explain the sequence. ----
  if (!user) {
    // The price from Setup (8 Dec 2026), not a typed "$495". It is the camp's
    // ENROLLMENT price (getCampFacts().priceCents, enrollmentOption()), the
    // same figure Volunteer Information shows: a volunteer registers with the
    // role Volunteer against that option and pays it. The volunteer option
    // (volunteerOption(), 0069) is the zero-fee second role for someone
    // already paying in another role, so it is never what a volunteer pays.
    // No camp published ahead: no figure.
    const camp = await getCampFacts();
    const price =
      camp?.priceCents != null
        ? `${wholeDollars(camp.priceCents)}${camp.samePrice ? '' : ' and up'} per week`
        : null;
    return (
      <section className="bg-neutral-50 py-12">
        <div className="container-site max-w-3xl mx-auto">
          <h1 className="text-3xl font-bold text-center">Volunteer with us</h1>
          <p className="text-center text-neutral-600 mt-3 mb-8">
            {price
              ? `${camp.program} volunteers: ${price}, and worth every minute.`
              : 'Serving at camp is worth every minute.'}
          </p>
          <div className="rounded-lg bg-white border border-neutral-200 shadow-xs p-6 mb-6">
            <h2 className="text-lg font-bold mb-3">How volunteering works</h2>
            <ol className="list-decimal pl-5 space-y-2 text-neutral-700">
              <li>
                <span className="font-semibold">Create an account</span> (or log in). It takes a
                minute.
              </li>
              <li>
                <span className="font-semibold">Register for the week</span> you&rsquo;d like to
                serve and choose <span className="font-semibold">Volunteer</span> as your role.
                One registration covers your whole family. Coming on your own? Register
                yourself.
              </li>
              <li>
                <span className="font-semibold">Fill out the volunteer application</span> on this
                page: where you&rsquo;d like to serve and a little about you. Our team reviews it.
                {/* The background check's consent is VolunteerBadge's own form (0165,
                    13 Nov 2026); we say it is coming and collect none here. */}
                {' '}If you&rsquo;re 18 or older, after our team reviews your application you&rsquo;ll get an email from VolunteerBadge, the company that runs our background checks. It asks for your permission and your details on their secure site; the background check runs only after you agree there. We never see your Social Security number.
              </li>
            </ol>
          </div>
          <div className="text-center">
            <Link href="/account/signup/?next=/register/volunteer/" className="btn-primary px-8!">
              Create an account
            </Link>
            <p className="mt-4 text-neutral-600">
              Already have one?{' '}
              <Link href="/account/?next=/register/volunteer/" className="text-brand underline font-semibold">
                Log in
              </Link>
              . Either way, you&rsquo;ll come straight back here to finish.
            </p>
          </div>
        </div>
      </section>
    );
  }

  const supabase = await createClient();

  // Which household(s) this login belongs to, by membership — the same
  // explicit scoping every account page uses; RLS is the backstop.
  const { data: memberships, error: membershipsError } = await supabase
    .from('household_members')
    .select('household_id')
    .eq('profile_id', user.id);
  // CLAUDE.md: never turn a query error into an empty list -- here it would
  // read as "register for the week first".
  if (membershipsError) throw new Error(`Household: ${membershipsError.message}`);
  const householdIds = (memberships ?? []).map((m) => m.household_id);

  const { data: registrations, error: registrationsError } = householdIds.length
    ? await supabase
        .from('registrations')
        .select(
          `id,
           events ( id, name, starts_on, ends_on, archived_at ),
           registration_participants ( id, camp_role, status,
             people ( id, first_name, last_name, date_of_birth ) )`
        )
        .in('household_id', householdIds)
        .order('created_at', { ascending: false })
    : { data: [] };
  if (registrationsError) throw new Error(`Registrations: ${registrationsError.message}`);

  // Every registered volunteer in the household, newest event first.
  const volunteers = [];
  for (const r of registrations ?? []) {
    for (const p of r.registration_participants ?? []) {
      if (!isVolunteerRole(p.camp_role) || p.status === 'cancelled') continue;
      // Not for an archived event (4 Nov 2026): nothing left to apply for.
      if (r.events?.archived_at) continue;
      volunteers.push({ participant: p, event: r.events });
    }
  }

  // ---- Registered, but nobody has the Volunteer role yet. ----
  if (volunteers.length === 0) {
    return (
      <section className="bg-neutral-50 py-12">
        <div className="container-site max-w-3xl mx-auto">
          <div className={TITLE_ROW}>
            <h1 className="text-3xl font-bold">Volunteer with us</h1>
            <BackLink />
          </div>
          <div className="rounded-lg bg-white border border-neutral-200 shadow-xs p-6 mt-8">
            <h2 className="text-lg font-bold mb-2">First, register for the week</h2>
            <p className="text-neutral-700 mb-4">
              To volunteer, register for the camp week you&rsquo;d like to serve and choose{' '}
              <span className="font-semibold">Volunteer</span> as your role. You can register
              your family at the same time. After you register, there&rsquo;s a volunteer
              application to fill out. You&rsquo;ll find the link on your dashboard.
            </p>
            <div>
              <Link href="/register/family" className="btn-primary px-8!">
                Register now
              </Link>
              <p className="mt-3 text-sm text-neutral-600">
                Or check{' '}
                <Link href="/account/dashboard" className="text-brand underline font-semibold">
                  your dashboard
                </Link>{' '}
                to see what you&rsquo;ve already registered for.
              </p>
            </div>
          </div>
        </div>
      </section>
    );
  }

  // Existing applications for these volunteers.
  const volIds = volunteers.map((v) => v.participant.id);
  const { data: apps, error: appsError } = await supabase
    .from('volunteer_applications')
    .select(
      'registration_participant_id, first_time_volunteering, preferred_areas, church_attendance, faith_statement, relevant_skills, disability_experience, first_time_disability_ministry, accompanying_adult_person_id, status, creed_affirmed, languages'
    )
    .in('registration_participant_id', volIds);
  if (appsError) throw new Error(`Volunteer applications: ${appsError.message}`);
  const appByPart = new Map((apps ?? []).map((a) => [a.registration_participant_id, a]));

  // A person's most recent application on ANY of their registrations -- the
  // other week, or last year -- starts a new one filled in (Lawrence, 4 Nov
  // 2026: coming both weeks meant typing it all twice). Their own saved
  // answers on this registration still win; this only fills an empty form.
  const volPersonIds = [...new Set(volunteers.map((v) => v.participant.people?.id).filter(Boolean))];
  const { data: earlier, error: earlierError } = volPersonIds.length
    ? await supabase
        .from('volunteer_applications')
        .select(
          `first_time_volunteering, preferred_areas, church_attendance, faith_statement, relevant_skills,
           disability_experience, first_time_disability_ministry, accompanying_adult_person_id, languages, updated_at,
           registration_participants!inner ( person_id, registrations ( events ( name ) ) )`
        )
        .in('registration_participants.person_id', volPersonIds)
        .order('updated_at', { ascending: false })
    : { data: [], error: null };
  if (earlierError) throw new Error(`Earlier volunteer applications: ${earlierError.message}`);
  const latestByPerson = new Map();
  for (const a of earlier ?? []) {
    const pid = a.registration_participants?.person_id;
    if (pid && !latestByPerson.has(pid)) latestByPerson.set(pid, a);
  }

  // The family wizard already asked for the home church; hand it to the
  // application as the default so nobody types it twice. Their own earlier
  // answer on a saved application still wins.
  const { data: hh, error: hhError } = await supabase
    .from('households')
    .select('home_church')
    .in('id', householdIds)
    .limit(1);
  if (hhError) throw new Error(`Household: ${hhError.message}`);
  const defaultChurch = hh?.[0]?.home_church ?? '';

  // The Apostles' Creed affirmation (migration 0062, item L2).
  //
  // Looked up BY KEY, not through agreement_requirements, and that is the
  // whole safety design: this agreement deliberately has no requirement row,
  // so the family registration wizard -- which reads requirements -- cannot
  // surface it. Faith questions are for volunteers only (Larry, 29 Aug).
  //
  // Highest active version wins, so a future reworded version 2 takes over
  // here while every signature already given still points at the text its
  // signer actually read.
  const { data: creedRows, error: creedError } = await supabase
    .from('agreements')
    .select('id, title, body, version')
    .eq('key', 'apostles_creed')
    .eq('active', true)
    .order('version', { ascending: false })
    .limit(1);
  if (creedError) throw new Error(`Apostles' Creed: ${creedError.message}`);
  const creed = creedRows?.[0] ?? null;

  // Who has already affirmed it. Scoped to this household's volunteers, and
  // to THIS version -- somebody who signed version 1 has not affirmed a
  // version 2 they have never seen, and the form should ask again.
  let creedSignedBy = new Set();
  if (creed) {
    const personIds = volunteers.map((v) => v.participant.people?.id).filter(Boolean);
    if (personIds.length) {
      const { data: sigs, error: sigsError } = await supabase
        .from('agreement_signatures')
        .select('person_id')
        .eq('agreement_id', creed.id)
        .in('person_id', personIds);
      if (sigsError) throw new Error(`Creed signatures: ${sigsError.message}`);
      creedSignedBy = new Set((sigs ?? []).map((r) => r.person_id));
    }
  }

  // Adults in the household, for a minor volunteer's accompanying adult.
  const { data: householdPeople, error: householdPeopleError } = await supabase
    .from('people')
    .select('id, first_name, last_name, date_of_birth')
    .in('household_id', householdIds);
  if (householdPeopleError) throw new Error(`Household members: ${householdPeopleError.message}`);
  // ISO dates read as database output, not as dates. Parsed by parts because
  // new Date('2026-10-29') is UTC midnight and shows as the 28th in the US.
  const fmtRange = (a, b) => {
    const one = (iso) => {
      if (!iso) return '';
      const [y, m, d] = String(iso).split('-').map(Number);
      if (!y) return '';
      return new Date(y, m - 1, d).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
    };
    const from = one(a);
    const to = one(b);
    if (!from) return '';
    const year = String(a).slice(0, 4);
    return ` · ${from}${to ? `–${to}` : ''}, ${year}`;
  };

  const isAdult = (dob) => {
    if (!dob) return true; // unknown DOB: let them be chosen; staff review catches oddities
    const age = yearsSince(dob);
    return age >= 18;
  };
  const adults = (householdPeople ?? [])
    .filter((p) => isAdult(p.date_of_birth))
    .map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}` }));

  return (
    <section className="bg-neutral-50 py-12">
      <div className="container-site max-w-3xl mx-auto">
        <div className={TITLE_ROW}>
          <h1 className="text-3xl font-bold">Volunteer application</h1>
          <BackLink />
        </div>
        {/* Shorter (23 Nov 2026): the background check explanation is said
            once, under the Submit button, where the next step happens. */}
        <p className="text-neutral-600 mt-2 mb-8">
          Tell us where you&rsquo;d like to serve and a little about yourself. Our team reviews
          every application.
        </p>
        <div className="space-y-6">
          {volunteers.map(({ participant, event }) => (
            <VolunteerApplication
              key={participant.id}
              participantId={participant.id}
              personName={`${participant.people?.first_name ?? ''} ${participant.people?.last_name ?? ''}`.trim()}
              isMinor={participant.people?.date_of_birth ? !isAdult(participant.people.date_of_birth) : false}
              personId={participant.people?.id}
              eventName={`${event?.name ?? 'Event'}${fmtRange(event?.starts_on, event?.ends_on)}`}
              existing={appByPart.get(participant.id) ?? null}
              prefill={
                appByPart.get(participant.id)
                  ? null
                  : latestByPerson.get(participant.people?.id) ?? null
              }
              adults={adults}
              defaultChurch={defaultChurch}
              // A volunteer child is not asked the Creed, faith or areas (6 Nov 2026).
              isChild={participant.camp_role === 'volunteer_child'}
              creed={participant.camp_role === 'volunteer_child' ? null : creed}
              // The box opens as it was LAST saved (0075): an applicant who
              // unticked it stays unticked, whatever the signature history says.
              creedAlreadySigned={
                appByPart.get(participant.id)?.creed_affirmed ??
                creedSignedBy.has(participant.people?.id)
              }
            />
          ))}
        </div>
        {/* The way out is the header's Back to dashboard pill, and the
            floating one below once scrolled (reported from mobile testing:
            after submitting, people were stranded). */}

        <BackBar />
      </div>
    </section>
  );
}
