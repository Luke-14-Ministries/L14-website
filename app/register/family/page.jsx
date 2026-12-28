import { namesSelf } from '@/lib/wizardPeople';
import { sortByAge } from '@/lib/format';
import Link from 'next/link';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import {
  programOf,
  campKey,
  registrationOpen,
  OPEN_EVENT_COLUMNS,
  enrollmentOption,
  volunteerOption,
} from '@/lib/events';
import FamilyWizard from './FamilyWizard';
import WelcomeNotice from '@/components/WelcomeNotice';
import { emptySupport } from '@/lib/support';
import BackLink from '@/components/BackLink';
import { WaitingInvites } from '@/components/HouseholdInviteNotes';

export const metadata = { title: 'Registration' };

// The database's camp_role values -> the wizard's human-readable labels.
const ROLE_LABEL = {
  camper: 'Camper with disability',
  parent_guardian: 'Parent/Guardian',
  sibling: 'Sibling',
  caregiver: 'Caregiver',
  volunteer: 'Volunteer',
  volunteer_child: 'Volunteer child',
};

// Display order for the agreement block. Anything not listed sorts to the end.
const AGREEMENT_ORDER = [
  'emergency_consent',
  'hold_harmless',
  'event_rules',
  'communication_consent',
  'scholarship_agreement',
  'payment_by_check',
];
const agreementRank = (key) => {
  const i = AGREEMENT_ORDER.indexOf(key);
  return i === -1 ? AGREEMENT_ORDER.length : i;
};

// A server component: it runs on the server, so it can check who is logged in and
// read the published camp weeks straight from the database before rendering.
export default async function FamilyRegisterPage({ searchParams }) {
  const params = await searchParams;
  const user = await getCurrentUser();

  // Registration saves to the family's own account, and row-level security ties
  // every write to a logged-in user -- so the door is a login, not an anonymous
  // form. Send guests to log in (or sign up) and back here.
  if (!user) {
    // ?program= comes along, so a guest sent from the Retreat page lands
    // back on the retreat alone after logging in (5 Nov 2026).
    const program = typeof params?.program === 'string' ? params.program : '';
    const next = encodeURIComponent(
      program ? `/register/family/?program=${encodeURIComponent(program)}` : '/register/family/'
    );
    return (
      <section className="bg-neutral-50 py-12">
        <div className="container-site max-w-xl mx-auto text-center">
          <h1 className="text-3xl font-bold">Registration</h1>
          <p className="mt-4 text-neutral-700">
            Please log in or create an account first. Your registration is saved to
            your account, so you can leave and come back to it. Only you and camp
            staff can see it.
          </p>
          <div className="mt-6 flex gap-3 justify-center">
            <Link href={`/account/?next=${next}`} className="btn-primary">
              Log In
            </Link>
            <Link href={`/account/signup/?next=${next}`} className="btn-outline">
              Create Account
            </Link>
          </div>
        </div>
      </section>
    );
  }

  // Published events (camp weeks, the retreat) and their enrollment option each.
  // RLS already limits this to published rows, so this is safe to run as the family.
  const supabase = await createClient();
  // The family-discount settings come too, so the form's running total can
  // take the discount off as people are added (28 Dec 2026).
  const { data: events, error: eventsError } = await supabase
    .from('events')
    .select(`${OPEN_EVENT_COLUMNS}, family_discount_cents, family_discount_from_person`)
    .eq('published', true)
    .order('starts_on', { ascending: true });
  // CLAUDE.md: never turn a query error into an empty list -- here it would
  // read as "no weeks are open", and a missed read below would prefill an
  // update as a blank registration or skip an agreement.
  if (eventsError) throw new Error(`Open events: ${eventsError.message}`);

  // Honor the registration windows staff set on the Setup page, and -- when
  // the chooser sent a ?program= -- narrow the week picker to that program's
  // sessions, so nobody chooses twice. An unknown program value just falls
  // back to everything open rather than a dead end.
  const chosenProgram =
    typeof params?.program === 'string' ? params.program : null;
  let openEvents = (events ?? []).filter((e) => registrationOpen(e));
  if (chosenProgram) {
    // ?program= carries the chooser's campKey (0154); an older link that
    // carries the name alone still narrows by name.
    const scoped = openEvents.filter((e) => campKey(e) === chosenProgram || programOf(e.name) === chosenProgram);
    if (scoped.length > 0) openEvents = scoped;
  }
  // The line under the title names the program, never the campKey itself
  // ("Camp Celebrate 2027|2027" showed there until 8 Dec 2026, review B2).
  const programLabel = chosenProgram
    ? openEvents[0]
      ? programOf(openEvents[0].name)
      : chosenProgram.split('|')[0]
    : null;

  // The agreements required for the sessions on offer. Loaded through
  // agreement_requirements rather than "all active agreements", so an event
  // that has not had its paperwork reviewed cannot silently inherit someone
  // else's liability text. Deduped by key -- the same six currently apply to
  // every event, and a family signs each one once.
  const openEventIds = openEvents.map((e) => e.id);
  let requiredAgreements = [];
  if (openEventIds.length > 0) {
    // applies_to is filtered EXPLICITLY, and this is a safety filter rather
    // than a tidiness one. Until 30 Aug 2026 this query took every required
    // agreement for the open events and ignored applies_to entirely, so any
    // agreement scoped at somebody else would have been shown to families
    // here. That became concrete with the Apostles' Creed affirmation
    // (migration 0062), which volunteers must sign and which families and
    // campers must never be asked to -- a faith test in front of a family
    // registering a disabled child is a serious thing to ship by accident.
    //
    // 0062 defends itself by having no requirement row at all. This is the
    // second defence, for the next agreement that legitimately needs one.
    // 'volunteer' is not a legal applies_to value yet (0001 allows the two
    // below); when somebody widens that constraint, this list is what keeps
    // the new value out of the family wizard by default rather than by luck.
    const { data: reqRows, error: reqError } = await supabase
      .from('agreement_requirements')
      .select('agreement_id, is_required, applies_to, agreements ( key, title, body, active )')
      .in('event_id', openEventIds)
      .in('applies_to', ['household', 'participant'])
      .eq('is_required', true);
    if (reqError) throw new Error(`Required agreements: ${reqError.message}`);

    const seen = new Set();
    requiredAgreements = (reqRows ?? [])
      .map((r) => r.agreements)
      .filter((a) => a?.active && !seen.has(a.key) && seen.add(a.key))
      .map((a) => ({ key: a.key, title: a.title, body: a.body }))
      // Heaviest first: the two that decide whether someone may attend at all,
      // then the rules, then the three that are informational for most people.
      .sort((a, b) => agreementRank(a.key) - agreementRank(b.key));
  }

  const weeks = openEvents
    .map((e) => {
      const opt = enrollmentOption(e);
      return opt
        ? {
            eventId: e.id,
            optionId: opt.id,
            // The zero-fee second-role option (0069), or null for an event
            // that has not published one — in which case the wizard simply
            // does not offer "also volunteering".
            volunteerOptionId: volunteerOption(e)?.id ?? null,
            // The per-person deposit, so the wizard never says "$50" from
            // memory (14 Oct 2026).
            depositCents: e.deposit_cents ?? 0,
            name: e.name,
            startsOn: e.starts_on,
            endsOn: e.ends_on,
            // Volunteers arrive a day early for orientation (0081).
            volunteerArrivesOn: e.volunteer_arrives_on ?? null,
            feeCents: opt.fee_cents,
            // The family discount (0081/0096), for the running total only:
            // the database works out what is charged when the form is sent.
            familyDiscountCents: e.family_discount_cents ?? 0,
            familyDiscountFromPerson: e.family_discount_from_person ?? null,
            // 8 Dec 2026: the wizard words a retreat as a retreat
            // (eventWords), and says a week staff marked full on Setup is
            // full (0184).
            eventType: e.event_type ?? null,
            full: Boolean(e.waitlist_notice_at),
          }
        : null;
    })
    .filter(Boolean);

  // ---- Prefill. Two tiers:
  //  1. An account with a household gets its saved registration loaded (an
  //     "update", not a blank slate).
  //  2. A FIRST-TIME account still gets its signup details back -- name and
  //     phone were typed into the signup form minutes ago and live in
  //     public.profiles, so re-asking for them made the first registration
  //     feel like starting over. (Reported by the user, 21 Aug 2026.)
  // ?event=<id> picks which registration to prefill; otherwise the most
  // recent. ----
  let existing = null;
  let signedAlready = null;
  // Everyone saved in this household, offered as pick-and-add in the wizard.
  let householdPeople = [];
  // The household's primary contact, so the wizard knows their card by who it
  // is ("I'm coming too"), not only by name (12 Nov 2026).
  let contactPersonId = null;
  // Who is signed in, when that is NOT the household's primary contact (a
  // second login on the household, e.g. a spouse; Larry, 14 Nov 2026): "I'm
  // coming too" then adds them, and they sign for themselves.
  let selfLogin = null;
  let existingEvents = [];
  // "How did you hear about us?" is a first-contact question, so it is asked
  // once per family and never again. CampSite asks it on every enrolment, which
  // is why their export repeats the same answer for every child every year.
  let askHeardAbout = true;
  const [{ data: memberRows, error: memberError }, { data: profile, error: profileError }] = await Promise.all([
    supabase
      .from('household_members')
      .select('household_id, role')
      .eq('profile_id', user.id)
      .limit(1),
    supabase
      .from('profiles')
      .select('first_name, last_name, phone')
      .eq('id', user.id)
      .maybeSingle(),
  ]);
  if (memberError) throw new Error(`Household: ${memberError.message}`);
  if (profileError) throw new Error(`Profile: ${profileError.message}`);
  const householdId = memberRows?.[0]?.household_id;

  // No household yet, but a family has invited this sign-in (0179; 23 Nov
  // 2026, A5-21): say so before the wizard starts a second household.
  let waitingInvites = [];
  if (!householdId) {
    const { data, error } = await supabase.rpc('my_open_household_invites');
    // Optional note (23 Nov 2026, P99): log a failed read and start the wizard
    // without it rather than refusing to show the page.
    if (error) console.error('register: invites to share a household:', error.message);
    else waitingInvites = data ?? [];
  }

  if (householdId) {
    const [{ data: household, error: householdError }, { data: regs, error: regsError }] = await Promise.all([
      supabase
        .from('households')
        .select('email, phone, address_line1, city, state, postal_code, home_church, how_did_you_hear, primary_contact_person_id')
        .eq('id', householdId)
        .maybeSingle(),
      supabase
        .from('registrations')
        .select(
          `id, event_id, family_notes, created_at,
           registration_participants ( camp_role, status, tshirt_size, first_time_attending,
             people ( id, first_name, last_name, preferred_name, date_of_birth, gender, email ) )`
        )
        .eq('household_id', householdId)
        .order('created_at', { ascending: false }),
    ]);
    if (householdError) throw new Error(`Household details: ${householdError.message}`);
    if (regsError) throw new Error(`Registrations: ${regsError.message}`);

    const wanted = typeof params?.event === 'string' ? params.event : null;

    // ONLY the registration actually asked for. The fallback that used to sit
    // here -- `?? (regs ?? [])[0]` -- reached for the most recent registration
    // of ANY event whenever no ?event= was given, and prefilled its people into
    // whatever the family was starting next.
    //
    // Reported 25 Aug: beginning a fresh Adult Adventure registration arrived
    // with the whole Camp Celebrate household already on it, "I'm coming too"
    // ticked, and a child nobody had asked for. Every one of those was the
    // OTHER event's answer, presented as though the family had given it.
    //
    // Starting something new now starts empty. The household's own details
    // still prefill (they belong to the family, not to an event), and every
    // saved person is one click away under "add someone you've already saved"
    // -- chosen deliberately, which is the whole difference.
    const reg = wanted ? (regs ?? []).find((r) => r.event_id === wanted) ?? null : null;

    // Who on THIS registration has already been signed for (per person since
    // 30 Sep 2026). Those people are not asked again -- a release's date is
    // part of the record -- and anyone added later is. Two kinds of record:
    //   * per-person rows (person_id), the current way;
    //   * one household-wide row from before, which covered everyone on the
    //     registration at the moment it was signed, and nobody added after.
    if (reg?.id) {
      const [
        { data: personSigs, error: personSigsError },
        { data: householdSigs, error: householdSigsError },
        { data: partRows, error: partRowsError },
      ] = await Promise.all([
        supabase
          .from('agreement_signatures')
          .select('person_id, signer_name, signed_at')
          .eq('registration_id', reg.id)
          .not('person_id', 'is', null),
        supabase
          .from('agreement_signatures')
          .select('signer_name, signed_at')
          .eq('registration_id', reg.id)
          .eq('household_id', householdId)
          .order('signed_at', { ascending: true })
          .limit(1),
        supabase
          .from('registration_participants')
          .select('person_id, created_at, people ( first_name, last_name )')
          .eq('registration_id', reg.id),
      ]);
      if (personSigsError) throw new Error(`Signatures: ${personSigsError.message}`);
      if (householdSigsError) throw new Error(`Household signatures: ${householdSigsError.message}`);
      if (partRowsError) throw new Error(`Registration participants: ${partRowsError.message}`);
      const signedIds = new Set((personSigs ?? []).map((r) => r.person_id));
      const legacy = householdSigs?.[0] ?? null;
      const names = new Set();
      for (const p of partRows ?? []) {
        const covered =
          signedIds.has(p.person_id) ||
          (legacy?.signed_at && p.created_at && p.created_at <= legacy.signed_at);
        if (covered) {
          names.add(`${p.people?.first_name ?? ''}|${p.people?.last_name ?? ''}`.trim().toLowerCase());
        }
      }
      const first = [...(personSigs ?? []), ...(legacy ? [legacy] : [])].sort((a, b) =>
        (a.signed_at ?? '').localeCompare(b.signed_at ?? '')
      )[0];
      if (first) {
        // eventId travels with it: a signature is given for one event, and the
        // wizard uses this to stop showing it once a different week is picked.
        signedAlready = {
          signerName: first.signer_name,
          signedAt: first.signed_at,
          eventId: reg.event_id ?? null,
          people: [...names],
        };
      }
    }

    // Latest media / directory answer per person, so the form opens showing
    // what this family already told us rather than a blank select that reads
    // as "we never asked".
    const { data: consentRows, error: consentError } = await supabase
      .from('person_consents')
      .select('person_id, kind, granted, recorded_at, people!inner ( household_id )')
      .eq('people.household_id', householdId)
      .order('recorded_at', { ascending: false });
    if (consentError) throw new Error(`Consents: ${consentError.message}`);

    const latestConsent = new Map(); // `${personId}:${kind}` -> 'true' | 'false'
    for (const c of consentRows ?? []) {
      const k = `${c.person_id}:${c.kind}`;
      if (!latestConsent.has(k)) latestConsent.set(k, c.granted ? 'true' : 'false');
    }

    // T-shirt size and "first time?" carry across events: someone who told us
    // their size last summer should not have to hunt for it again. `regs` is
    // newest-first, so the first non-null answer we meet is the freshest one.
    const carried = new Map();
    for (const r of regs ?? []) {
      for (const p of r.registration_participants ?? []) {
        const id = p.people?.id;
        if (!id) continue;
        const prev = carried.get(id) ?? {};
        carried.set(id, {
          tshirt: prev.tshirt ?? p.tshirt_size ?? null,
          firstTime: prev.firstTime ?? p.first_time_attending ?? null,
        });
      }
    }

    const members = (reg?.registration_participants ?? [])
      .filter((p) => p.status !== 'cancelled')
      .map((p) => ({
        // The person's ID rides along invisibly so an edit (a rename included)
        // updates the SAME person instead of creating a look-alike.
        personId: p.people?.id ?? null,
        firstName: p.people?.first_name ?? '',
        lastName: p.people?.last_name ?? '',
        // Carried like the name: reopening a registration showed a blank
        // preferred-name box for everyone already on it (29 Sep, §20.1).
        preferredName: p.people?.preferred_name ?? '',
        // Their own email, asked of an adult volunteer (13 Nov 2026).
        email: p.people?.email ?? '',
        dob: p.people?.date_of_birth ?? '',
        sex: p.people?.gender ?? '',
        // No fallback label: an unrecognised role must be re-chosen, not
        // silently defaulted to the most sensitive answer on the form.
        role: ROLE_LABEL[p.camp_role] ?? '',
        tshirt:
          p.tshirt_size ?? carried.get(p.people?.id)?.tshirt ?? '',
        firstTime: (() => {
          const v = p.first_time_attending ?? carried.get(p.people?.id)?.firstTime;
          // The wizard's select holds strings; null means "not answered".
          return v === true ? 'true' : v === false ? 'false' : '';
        })(),
        // Both open CHECKED every year, including for a family that declined
        // last time. Lawrence's reasoning, 23 Aug: trust is built by attending
        // -- a family who was wary before camp is often comfortable after it,
        // and a permanently remembered "no" never gives them the chance to say
        // yes. A prior refusal is surfaced beside the box instead (see
        // mediaWasNo / directoryWasNo) so nobody flips a considered decision by
        // skimming.
        mediaConsent: 'true',
        directoryConsent: 'true',
        mediaWasNo: latestConsent.get(`${p.people?.id}:media`) === 'false',
        directoryWasNo: latestConsent.get(`${p.people?.id}:directory`) === 'false',
      }));

    // EVERY person in the household, not only those on the last registration.
    // This is what lets the wizard offer "add someone you've already saved"
    // instead of making a family retype the same children each year (24 Aug).
    const { data: allPeople, error: allPeopleError } = await supabase
      .from('people')
      .select('id, first_name, last_name, preferred_name, date_of_birth, gender, phone, email')
      .eq('household_id', householdId)
      .order('created_at');
    if (allPeopleError) throw new Error(`Household members: ${allPeopleError.message}`);
    // Oldest first, as on Manage Household (Lawrence, 23 Nov 2026).
    householdPeople = sortByAge(allPeople).map((p) => ({
      personId: p.id,
      firstName: p.first_name ?? '',
      preferredName: p.preferred_name ?? '',
      lastName: p.last_name ?? '',
      email: p.email ?? '',
      dob: p.date_of_birth ?? '',
      sex: p.gender ?? '',
      phone: p.phone ?? '',
      tshirt: carried.get(p.id)?.tshirt ?? '',
      firstTime: (() => {
        const v = carried.get(p.id)?.firstTime;
        return v === true ? 'true' : v === false ? 'false' : '';
      })(),
      mediaWasNo: latestConsent.get(`${p.id}:media`) === 'false',
      directoryWasNo: latestConsent.get(`${p.id}:directory`) === 'false',
    }));

    // The support profile for everyone in the household (16 Oct 2026: it is
    // asked in the wizard now), so a returning family sees last year's
    // answers and changes what changed. RLS limits this to the household's
    // own rows; the staff-only columns that come with '*' are harmless here
    // and emptySupport() keeps only what the form shows.
    const householdIds = (allPeople ?? []).map((p) => p.id);
    const { data: supportRows, error: supportError } = householdIds.length
      ? await supabase.from('person_support').select('*').in('person_id', householdIds)
      : { data: [] };
    if (supportError) throw new Error(`Support details: ${supportError.message}`);
    const supportById = new Map((supportRows ?? []).map((r) => [r.person_id, r]));
    for (const m of members) {
      m.support = emptySupport(m.personId ? supportById.get(m.personId) ?? null : null);
    }
    for (const h of householdPeople) {
      h.support = emptySupport(supportById.get(h.personId) ?? null);
    }
    // The emergency contact carries across the household (Lawrence, 6 Nov
    // 2026): anyone without one starts with the first one on file, the
    // registering person's first. Each person can still change their own.
    {
      const keys = ['emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship'];
      const from = [...members, ...householdPeople].find((x) => (x.support?.emergency_contact_name ?? '').trim());
      if (from) {
        for (const x of [...members, ...householdPeople]) {
          if ((x.support?.emergency_contact_name ?? '').trim()) continue;
          // Never the person's own name as their emergency contact.
          if (namesSelf(x, from.support.emergency_contact_name)) continue;
          for (const k of keys) x.support[k] = from.support[k] ?? '';
          // A copy: follows the original until changed (FamilyWizard setSupport).
          x.support.emergencyCopied = true;
        }
      }
    }

    // Caregiver links already on file (person_caregivers, 0012 -- Manage
    // Household writes them), so "Who is the caregiver?" opens on the person
    // already linked, and each person's phone, so choosing a caregiver the
    // household can already reach asks for nothing more (26 Oct 2026).
    const phoneById = new Map((allPeople ?? []).map((p) => [p.id, p.phone ?? '']));
    const { data: careLinks, error: careLinksError } = householdIds.length
      ? await supabase
          .from('person_caregivers')
          .select('person_id, caregiver_person_id, position')
          .in('person_id', householdIds)
          .order('position')
      : { data: [], error: null };
    if (careLinksError) throw new Error(`Caregiver links: ${careLinksError.message}`);
    const firstCarer = new Map();
    for (const l of careLinks ?? []) {
      if (!firstCarer.has(l.person_id)) firstCarer.set(l.person_id, l.caregiver_person_id);
    }
    for (const x of [...members, ...householdPeople]) {
      if (!x.personId) continue;
      x.phone = phoneById.get(x.personId) ?? '';
      if (firstCarer.has(x.personId)) x.caregiverKey = `id:${firstCarer.get(x.personId)}`;
    }

    askHeardAbout = !household?.how_did_you_hear;

    // Who the household says its primary contact IS, which is not necessarily
    // whoever happens to be logged in. Reading the profile unconditionally is
    // what made a saved change to the contact look like it had reverted: the
    // save worked, the read threw it away. The profile stays as the fallback
    // for a household that has never named one.
    let contactPerson = null;
    contactPersonId = household?.primary_contact_person_id ?? null;
    // The signed-in login's own person, if it has been linked (0074).
    const { data: ownRows, error: ownError } = await supabase
      .from('people')
      .select('id, first_name, last_name')
      .eq('profile_id', user.id)
      .eq('household_id', householdId)
      .limit(1);
    if (ownError) throw new Error(`Your own details: ${ownError.message}`);
    const own = ownRows?.[0] ?? null;
    // The contact is this login when it is their own person, or (nobody
    // linked yet) when they are the household's owner, which is what 0074
    // and the form have always assumed.
    const loginIsContact = !contactPersonId
      ? true
      : own
        ? own.id === contactPersonId
        : memberRows?.[0]?.role === 'owner';
    if (!loginIsContact) {
      selfLogin = {
        isContact: false,
        personId: own?.id ?? null,
        firstName: own?.first_name ?? profile?.first_name ?? '',
        lastName: own?.last_name ?? profile?.last_name ?? '',
        email: user.email ?? '',
      };
    }
    if (household?.primary_contact_person_id) {
      const { data: pc, error: pcError } = await supabase
        .from('people')
        .select('first_name, last_name')
        .eq('id', household.primary_contact_person_id)
        .maybeSingle();
      if (pcError) throw new Error(`Primary contact: ${pcError.message}`);
      contactPerson = pc ?? null;
    }

    // Which weeks this household is ALREADY registered for, so the wizard can
    // say so rather than letting someone quietly build a second registration
    // for a week they are already on.
    existingEvents = (regs ?? [])
      .map((r) => ({
        eventId: r.event_id,
        registrationId: r.id,
        people: (r.registration_participants ?? []).filter((p) => p.status !== 'cancelled')
          .length,
      }))
      .filter((r) => r.eventId);

    existing = {
      isUpdate: !!reg,
      eventId: reg?.event_id ?? null,
      notes: reg?.family_notes ?? '',
      family: {
        contactFirst: contactPerson?.first_name ?? profile?.first_name ?? '',
        contactLast: contactPerson?.last_name ?? profile?.last_name ?? '',
        email: household?.email ?? user.email ?? '',
        phone: household?.phone ?? profile?.phone ?? '',
        address: household?.address_line1 ?? '',
        city: household?.city ?? '',
        state: household?.state ?? '',
        postalCode: household?.postal_code ?? '',
        church: household?.home_church ?? '',
        heardAbout: '',
        heardAboutFrom: '',
      },
      members,
    };
  } else {
    // No household yet -- first registration on this account. Hand the form
    // what signup already collected so "Your family" opens filled in. members
    // stays empty (the form shows one blank person card), and isUpdate stays
    // false so the wording remains "Submit".
    existing = {
      isUpdate: false,
      eventId: typeof params?.event === 'string' ? params.event : null,
      notes: '',
      family: {
        contactFirst: profile?.first_name ?? '',
        contactLast: profile?.last_name ?? '',
        email: user.email ?? '',
        phone: profile?.phone ?? '',
        address: '',
        city: '',
        state: '',
        postalCode: '',
        church: '',
        heardAbout: '',
        heardAboutFrom: '',
      },
      members: [],
    };
  }

  return (
    <section className="bg-neutral-50 py-12">
      {/* The temporary "new site" card (lib/notices.js), signed-in only --
          the guest branch above returns before this. */}
      <WelcomeNotice />
      <div className="container-site max-w-3xl mx-auto">
        {/* Generic on purpose: the ministry runs several events, and this
            wizard serves all of them -- the event itself is chosen (or
            preselected via ?event=) in step 3. The old hardcoded
            "Camp Celebrate 2027" title presumed camp on every neutral entry. */}
        {/* The signed-in header matches the other account pages (Activities,
            Manage Household): title left, the "Back to dashboard" pill right
            (Lawrence, 26 Oct 2026). The guest page above stays centred, like
            the public site. */}
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h1 className="text-3xl font-bold">Registration</h1>
          {/* hard: a full load, so the dashboard after a submit is never stale. */}
          <BackLink hard />
        </div>
        {programLabel && weeks.length > 0 && (
          <p className="text-lg text-brand-dark font-semibold mt-1">{programLabel}</p>
        )}
        <WaitingInvites invites={waitingInvites} className="mt-4" />
        <p className="text-neutral-600 mt-2 mb-6">
          Logged in as {user.email}.{' '}
          {existing?.isUpdate
            ? 'Your saved registration is below. Make your changes, then update it.'
            : 'Your answers save to your account.'}
        </p>
        {weeks.length === 0 ? (
          <p className="text-neutral-600">
            Registration isn&rsquo;t open just yet. Please check back soon.
          </p>
        ) : (
          <FamilyWizard
            weeks={weeks}
            defaultEmail={user.email}
            existing={existing}
            askHeardAbout={askHeardAbout}
            agreements={requiredAgreements}
            signedAlready={signedAlready}
            householdPeople={householdPeople}
            contactPersonId={contactPersonId}
            selfLogin={selfLogin}
            existingEvents={existingEvents}
          />
        )}
      </div>
    </section>
  );
}
