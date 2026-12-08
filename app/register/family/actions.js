'use server';

import { dobProblem, formatPhone } from '@/lib/format';
// Server action for the family registration wizard.
//
// The whole write now happens in ONE atomic Postgres function,
// public.submit_family_registration (migration 0003): household -> membership ->
// people (+ support) -> registration -> participants, in a single transaction, so a
// half-failed submit rolls back cleanly instead of leaving a partial record. The
// function runs as the family (SECURITY INVOKER), so row-level security still
// applies to every row. It is also idempotent: resubmitting matches existing people
// by name + date of birth and updates them rather than creating duplicates.

import { siteOrigin } from '@/lib/origin';
import { revalidatePath } from 'next/cache';
import { supportPatch, supportProblems } from '@/lib/support';
import { myHouseholdIds } from '@/lib/myHousehold';
import { familyError } from '@/lib/dbErrors';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { sendEmail, registrationConfirmationEmail, logOwnEmail } from '@/lib/email';
import { requestContactEmailChange } from '@/lib/contactEmail';

import { balanceDueOn, registrationOpen, OPEN_EVENT_COLUMNS } from '@/lib/events';
import { requiresPaymentChoice } from '@/lib/plans';
import { hasPhone, caregiverLinkProblem } from '@/lib/caregivers';
import { duplicatePeople, needsOwnEmail, ownEmailProblems, ownEmailMessage, tidyEmail } from '@/lib/wizardPeople';

// What an HTML email said, as plain text for message_log.body_text.
const htmlToText = (html) =>
  String(html ?? '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&rsquo;|&#39;/g, '’')
    .replace(/&ldquo;|&rdquo;|&quot;/g, '"')
    .replace(/&mdash;/g, '—')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();

// The wizard's key for a person on the form (memberKey in FamilyWizard.jsx):
// their saved id, or for someone new their name. Resolved against the saved
// registration once everyone exists.
const keyOfId = (id) => `id:${id}`;
const keyOfName = (first, last) =>
  `name:${(first || '').trim().toLowerCase()}|${(last || '').trim().toLowerCase()}`;

// What a family reads when the save fails for a reason not meant for them.
// familyError() logs the database's words and adds the "try again or email
// us" line; a sentence our own functions raise for families passes through.
const SAVE_FAILED = "We couldn't save your registration.";

// Wizard's human-readable roles -> the camp_role enum in 0001_core_schema.sql.
const ROLE_MAP = {
  'Camper with disability': 'camper',
  'Parent/Guardian': 'parent_guardian',
  'Sibling': 'sibling',
  'Caregiver': 'caregiver',
  // Volunteers register through the same family flow (a solo volunteer is
  // simply a household of one). The fuller volunteer APPLICATION -- experience,
  // preferred areas, background-check hand-off -- is a separate roadmap item;
  // this makes the fee-carrying registration itself possible today.
  'Volunteer': 'volunteer',
  // 0155 (6 Nov 2026): a child under 16 who serves alongside the volunteers.
  'Volunteer child': 'volunteer_child',
};

export async function submitFamilyRegistration(payload) {
  const user = await getCurrentUser();
  if (!user) {
    return { ok: false, error: 'Your session has expired. Please log in and try again.' };
  }

  const {
    family = {},
    members = [],
    eventId,
    optionId,
    volunteerOptionId = null,
    notes,
    agreements = null,
  } = payload || {};
  if (!eventId || !optionId) {
    // Neutral (8 Dec 2026): with no event chosen there is no type to word
    // it by, and the retreat's registrants read "camp week" here too.
    return { ok: false, error: 'Please choose what you’re registering for before submitting.' };
  }

  // 0094: a two-digit year typed into a date box is refused here, in words,
  // before the database refuses it in a constraint's.
  for (const m of members || []) {
    const bad = dobProblem(m.dob);
    if (bad) return { ok: false, error: bad };
  }

  // A row with one name but not the other was dropped here in silence (alpha
  // feedback, 11 Nov 2026). The wizard now refuses it before submitting; this
  // is the same rule on the server, in words, rather than a quiet skip.
  const halfNamed = (members || []).find(
    (m) => Boolean((m.firstName || '').trim()) !== Boolean((m.lastName || '').trim())
  );
  if (halfNamed) {
    const who = (halfNamed.firstName || halfNamed.lastName || '').trim();
    return {
      ok: false,
      error: `${who}: please give both a first and a last name in “Who's coming”, or remove the row.`,
    };
  }

  // The wizard's own two checks, again here (12 Nov 2026): someone listed
  // twice, and someone with no role. A missing role used to become "camper"
  // below without a word, which is the most sensitive answer on the form.
  const twice = duplicatePeople(members || []);
  if (twice.length > 0) {
    return {
      ok: false,
      error: `${twice[0].name} is listed twice in “Who's coming”. Remove the extra card.`,
    };
  }
  const noRole = (members || []).find(
    (m) => (m.firstName || '').trim() && (m.lastName || '').trim() && !ROLE_MAP[m.role]
  );
  if (noRole) {
    return {
      ok: false,
      error: `Please choose a role for ${noRole.firstName.trim()} ${noRole.lastName.trim()} in “Who's coming”.`,
    };
  }

  // Keep only members with a real name, and translate the role label to the enum
  // the database stores.
  const mapped = (members || [])
    .filter((m) => (m.firstName || '').trim() && (m.lastName || '').trim())
    .map((m) => ({
      personId: m.personId || null,
      firstName: m.firstName.trim(),
      lastName: m.lastName.trim(),
      // E45. Not sent to the RPC — it does not write this column — so it is
      // applied below, beside the volunteer second role, off the same read-back.
      preferredName: (m.preferredName || '').trim(),
      dob: m.dob || null,
      sex: m.sex || null,
      role: ROLE_MAP[m.role] || 'camper',
      // Not sent to the RPC — it takes one option and writes one row per
      // person. The second, zero-fee volunteer row is written below.
      // Retired 14 Oct 2026: one role per person per event (0086). Pinned to
      // false so a stale browser tab cannot still send it.
      alsoVolunteering: false,
      // Enrollment questions. The selects hold strings, and '' means "not
      // answered" -- which has to reach the database as null, not as a blank,
      // so an answer given last time is never wiped by a skipped dropdown.
      tshirt: m.tshirt || null,
      firstTime: m.firstTime === '' || m.firstTime == null ? null : m.firstTime,
      // Permissions. Unanswered stays null on purpose: silence is neither a
      // grant nor a refusal, and recording it as "no" would misrepresent a
      // family that simply skipped the question.
      mediaConsent: m.mediaConsent === '' || m.mediaConsent == null ? null : m.mediaConsent,
      directoryConsent:
        m.directoryConsent === '' || m.directoryConsent == null ? null : m.directoryConsent,
      // The support profile (16 Oct 2026), sanitised the same way the
      // dashboard form's save is. Not sent to the RPC -- written below, off
      // the read-back, once the people exist. Null when a stale tab sends
      // nothing, which the camper check below refuses.
      support: m.support && typeof m.support === 'object' ? supportPatch(m.support) : null,
      // The answers as given, for the check below: supportPatch turns an
      // unanswered yes/no into false, which would pass it (18 Oct review).
      rawSupport: m.support && typeof m.support === 'object' ? m.support : null,
      // "Who is the caregiver?" (26 Oct 2026): the form key of another person
      // on this registration, linked below once both are saved. Never sent to
      // the RPC; never required.
      caregiverKey: typeof m.caregiverKey === 'string' ? m.caregiverKey.slice(0, 200) : '',
      caregiverPhone: typeof m.caregiverPhone === 'string' ? m.caregiverPhone.trim().slice(0, 40) : '',
    }));
  if (mapped.length === 0) {
    return {
      ok: false,
      error: 'Please add at least one family member with a first and last name.',
    };
  }

  // A camper's support and medical details are a condition of submitting
  // (Larry, 16 Oct 2026). The wizard says so first; this is the check a
  // server action needs because it is a public endpoint.
  for (const m of mapped) {
    const problems = supportProblems(m.rawSupport ?? {}, { isCamper: m.role === 'camper' });
    if (problems.length > 0) {
      return {
        ok: false,
        error: `Support and medical details for ${m.firstName}: ${problems.join('; ')}.`,
      };
    }
  }

  // SIGNATURES ARE PER PERSON (Lawrence, 30 Sep 2026). The person filling in
  // the form signs once, and that signature is recorded against EACH person it
  // covers, with the capacity it was given in:
  //   self            the signer, for themselves
  //   parent_guardian a minor at the start of the event (parent or guardian)
  //   legal_guardian  an adult in the signer's legal guardianship
  //   authorized_adult another adult on the registration, who has given the
  //                   signer permission -- which the signer must affirm
  // Anyone already signed for on this registration is not signed again: a
  // release's date is part of the record. People added later get their own
  // signature then. Written after the save (below), not by the RPC, which
  // only ever knew a household-wide signature.
  const norm = (s) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const CAPACITIES = new Set(['self', 'parent_guardian', 'legal_guardian', 'authorized_adult']);
  let signature = null;
  if (agreements && (agreements.signerName || '').trim() && Array.isArray(agreements.keys)) {
    const people = (Array.isArray(agreements.people) ? agreements.people : [])
      .filter((p) => CAPACITIES.has(p?.capacity) && (p.firstName || '').trim() && (p.lastName || '').trim())
      .map((p) => ({
        key: `${p.firstName.trim()}|${p.lastName.trim()}`.toLowerCase(),
        capacity: p.capacity,
      }));
    // The signature names the primary contact -- the accountable adult -- or
    // (14 Nov 2026) the signed-in person signing ONLY for themselves, in the
    // name on their account or their own linked person. The database checks
    // a self signature against the person it is for (0073).
    if (norm(agreements.signerName) !== norm(`${family.contactFirst} ${family.contactLast}`)) {
      const signer = norm(agreements.signerName);
      const { data: me } = await (await createClient())
        .from('profiles')
        .select('first_name, last_name')
        .eq('id', user.id)
        .maybeSingle();
      const { data: mine } = await (await createClient())
        .from('people')
        .select('first_name, last_name')
        .eq('profile_id', user.id)
        .limit(1);
      const myNames = [me, mine?.[0]].filter(Boolean).map((x) => norm(`${x.first_name ?? ''} ${x.last_name ?? ''}`));
      const onlyMe = people.length > 0 && people.every((p) => p.capacity === 'self' && norm(p.key.replace('|', ' ')) === signer);
      if (!myNames.includes(signer) || !onlyMe) {
        return {
          ok: false,
          error: "The signature must match the primary contact's name, or your own name if you are signing only for yourself.",
        };
      }
    }
    if (people.some((p) => p.capacity === 'authorized_adult') && agreements.affirmOtherAdults !== true) {
      return {
        ok: false,
        error:
          'Please confirm that the other adults you are signing for have given you permission to sign on their behalf.',
      };
    }
    signature = {
      signerName: agreements.signerName.trim(),
      keys: agreements.keys.filter((k) => typeof k === 'string'),
      people,
      affirmOtherAdults: agreements.affirmOtherAdults === true,
    };
  }

  const supabase = await createClient();
  let eventStartsOn = null;

  // A NEW registration needs the event open (published, inside its window,
  // not archived). The page already hides closed events; this is the check a
  // public endpoint needs (18 Oct review: a family could register for an
  // archived event by calling the action). Editing an existing registration
  // after close stays allowed.
  //
  // "Existing" means THIS family's registration (lib/myHousehold.js, 23 Nov
  // 2026). Read through RLS alone, a staff login that is also a parent saw
  // every family's registrations, so any one of them made a closed event
  // look like an edit and let the staff parent register after close.
  {
    const { ids: myHouseholds, error: idsError } = await myHouseholdIds(supabase);
    if (idsError) return { ok: false, error: idsError };
    const [{ data: ev, error: evError }, { data: existingReg, error: existingError }] = await Promise.all([
      supabase.from('events').select(OPEN_EVENT_COLUMNS).eq('id', eventId).maybeSingle(),
      myHouseholds.length
        ? supabase.from('registrations').select('id').eq('event_id', eventId).in('household_id', myHouseholds).limit(1)
        : Promise.resolve({ data: [], error: null }),
    ]);
    // A failed read is not "closed" and not "no registration yet".
    const openCheckError = evError ?? existingError;
    if (openCheckError) {
      return { ok: false, error: familyError('submitFamilyRegistration open check', openCheckError, SAVE_FAILED) };
    }
    if (!existingReg?.length && !registrationOpen(ev)) {
      return { ok: false, error: 'Registration for that event is not open.' };
    }
    eventStartsOn = ev?.starts_on ?? null;
  }

  // An adult volunteer's own email, the form's rule again (13 Nov 2026).
  // Only an address that isn't one is refused here. A missing or shared one
  // was asked about at submit and allowed (Lawrence, 14 Nov 2026): staff see
  // the person can't be sent a background check invite until one is added.
  const emailProblems = ownEmailProblems(members || [], eventStartsOn).filter((p) => p.kind === 'invalid');
  if (emailProblems.length > 0) return { ok: false, error: ownEmailMessage(emailProblems[0]) };

  // The contact email (0171, 23 Nov 2026). A new address is never written
  // here: the registration saves with the confirmed one (the household's, or
  // the login's for a first registration) and the typed one is sent a link
  // after the save. The database refuses anything else from a family.
  let contactEmail = (user.email ?? '').trim().toLowerCase();
  let wantedEmail = null;
  {
    const { data: mine, error: mineError } = await supabase
      .from('household_members')
      .select('households ( id, email )')
      .eq('profile_id', user.id)
      .limit(1)
      .maybeSingle();
    if (mineError) return { ok: false, error: familyError('submitFamilyRegistration household', mineError, SAVE_FAILED) };
    if (mine?.households) contactEmail = (mine.households.email ?? '').trim().toLowerCase();
    const typed = (family.email ?? '').trim().toLowerCase();
    const login = (user.email ?? '').trim().toLowerCase();
    if (typed && typed !== contactEmail && typed !== login) wantedEmail = typed;
    else if (typed) contactEmail = typed;
  }

  const { data, error } = await supabase.rpc('submit_family_registration', {
    payload: {
      // The phone tidied here as well as on blur: autofill fills the box
      // without the blur (alpha feedback, 11 Nov 2026).
      family: { ...family, email: contactEmail, phone: formatPhone(family.phone ?? '') },
      members: mapped,
      eventId,
      optionId,
      notes: notes || '',
      // No `agreements` key: signatures are written per person below.
    },
  });

  if (error) {
    const msg = error.message || '';
    if (/camp option unavailable/i.test(msg)) {
      return { ok: false, error: 'That camp option is no longer available. Please refresh and try again.' };
    }
    if (/not authenticated/i.test(msg)) {
      return { ok: false, error: 'Your session has expired. Please log in and try again.' };
    }
    return { ok: false, error: familyError('submitFamilyRegistration', error, SAVE_FAILED) };
  }

  // THE SAVE SUCCEEDED -- now throw away every cached copy of a page that
  // just became wrong.
  //
  // Reported 24 Aug: a family finished registering, clicked "Go to My
  // Dashboard", and landed on "You haven't registered anyone yet" with an
  // empty household. A refresh fixed it. That is Next's CLIENT router cache:
  // the dashboard had been visited before the registration, its payload was
  // held for reuse, and a <Link> navigation is entitled to serve that copy
  // rather than ask the server again. Nothing was lost -- the page was simply
  // a minute out of date, which is exactly what it is designed to do and
  // exactly wrong here.
  //
  // revalidatePath inside a server action clears BOTH the server cache and
  // the client's router cache for the path, so the next navigation fetches
  // fresh. The registration action never called it (the details form did,
  // which is why that one always looked right).
  for (const p of [
    '/account/dashboard',
    '/account/household',
    '/register/family',
    '/admin/rosters',
    '/admin/registrations',
    '/admin/changes',
    '/admin/checkin',
  ]) {
    revalidatePath(p);
  }

  // Confirmation email -- a courtesy attached to a save that already
  // succeeded, so any failure here is logged inside sendEmail and swallowed.
  // The site sent NOTHING on submit until 24 Aug; the CampSite system
  // families are used to always confirmed, and silence after a submit reads
  // as doubt. Recipient preference: the email typed on the form (it may
  // deliberately differ from the login), falling back to the login.
  try {
    const origin = await siteOrigin();
    const { data: ev, error: evError } = await supabase
      .from('events')
      .select('name, deposit_cents, event_type, starts_on, balance_due_on')
      .eq('id', eventId)
      .maybeSingle();
    if (evError) throw new Error(evError.message);
    // The confirmed contact address (a newly typed one is only sent a link).
    const to = contactEmail || user.email;
    if (origin && to && ev?.name) {
      const { subject, html } = registrationConfirmationEmail({
        origin,
        eventName: ev.name,
        saved: data?.saved ?? mapped.length,
        isUpdate: Boolean(payload?.isUpdate),
        // Per PERSON, matching the dashboard (31 Aug). Sending "$50" to a
        // family of two and then showing them $100 on the dashboard is how a
        // family arrives believing they have paid what was asked.
        depositCents: (ev?.deposit_cents ?? 0) * (data?.saved ?? mapped.length),
        depositPerPersonCents: ev?.deposit_cents ?? 0,
        // Two weeks before a camp week starts; null for other events, and the
        // email then says nothing about a due date (lib/events.js).
        balanceDueOn: balanceDueOn(ev),
        // Camp weeks: point at the last step instead of "pay whenever".
        finishHref:
          requiresPaymentChoice(ev) && data?.registrationId
            ? `${origin}/account/finish/${data.registrationId}/`
            : null,
      });
      const sent = await sendEmail({ to, subject, html });
      // Kept in the email log like every other email to a family (Lawrence,
      // 4 Nov 2026: Darlene's confirmation arrived but Emails sent said
      // none). Since 0178 (23 Nov 2026) the family's own sign-in writes it
      // through log_own_household_email(), which finds the household from the
      // registration and checks it is theirs; the service-role key is no
      // longer used here. A failure to log is noted and never undoes the
      // registration.
      if (data?.registrationId) {
        await logOwnEmail(supabase, {
          registrationId: data.registrationId,
          to,
          templateKey: payload?.isUpdate ? 'registration_updated' : 'registration_confirmation',
          subject,
          sent,
          bodyText: htmlToText(html),
        });
      }
    }
  } catch (e) {
    console.error('registration confirmation email:', e?.message);
  }

  // The both-weeks discount is a RULE over stored facts, not something this
  // form works out (0070). Re-run it for everyone on this registration: the
  // second week is usually registered weeks after the first, so this is the
  // moment the pair becomes true. Re-running is safe -- the function clears
  // what it previously wrote and re-earns it.
  //
  // Never fatal. A registration that saved must not be reported as failed
  // because a discount could not be recalculated; staff can re-run it, and the
  // family's places are the thing that matters here.
  // SECOND ROLE: a parent (or sibling, or caregiver) who is also volunteering.
  //
  // Written here rather than inside submit_family_registration because that
  // function takes ONE event option and writes one row per person, and it is a
  // hundred and forty lines of money code. Adding a second row from outside
  // needs no change to it at all: the unique is (registration_id, person_id,
  // event_option_id), and RLS lets a family insert into their own registration
  // (registration_id in my_registration_ids()), so this runs under exactly the
  // permissions the rest of the submit does.
  //
  // No fee is sent. Since 0114 a participant's money lives on participant_money
  // and the family never writes it: a database trigger creates the row with the
  // event option's fee, and the second-role option is the zero-fee one (0069),
  // so the person is still charged once, on their first role. See the
  // DECISIONS.md entry: a zero is easier to audit than two numbers that must
  // always cancel.
  //
  // Never fatal. The registration is already saved; a missing second role is a
  // thing staff can add, where a failed submit is a family with no place.
  // An adult volunteer's email that couldn't be saved is said, not swallowed
  // (review, 13 Nov 2026): the background check would otherwise go to the
  // household's address and the box would come back blank.
  const emailNotSaved = [];
  let emailWanted = 0;
  try {
    const wantVolunteer = new Set(
      mapped
        .filter((m) => m.alsoVolunteering)
        .map((m) => `${m.firstName}|${m.lastName}`.toLowerCase())
    );
    const wantPreferred = new Map(
      mapped
        .filter((m) => m.preferredName)
        .map((m) => [`${m.firstName}|${m.lastName}`.toLowerCase(), m.preferredName])
    );
    // Only an adult volunteer is asked, so only theirs is written; the age
    // is on the event's first day, read above.
    const wantEmail = new Map(
      (members || [])
        .filter((m) => needsOwnEmail(m, eventStartsOn) && tidyEmail(m.email))
        .map((m) => [`${String(m.firstName).trim()}|${String(m.lastName).trim()}`.toLowerCase(), tidyEmail(m.email)])
    );
    emailWanted = wantEmail.size;
    const regId2 = data?.registrationId;

    // ONE read-back serving both jobs below. Deliberately NOT nested inside the
    // volunteer branch: preferred names must be written whether or not anybody
    // ticked "also volunteering", and putting this inside that `if` meant they
    // were saved only for families who happened to have a volunteer — caught
    // before it shipped, but it is exactly the shape of bug that hides.
    if (regId2 && (wantVolunteer.size > 0 || wantPreferred.size > 0 || wantEmail.size > 0)) {
      const { data: saved, error: savedError } = await supabase
        .from('registration_participants')
        .select('person_id, event_option_id, people ( first_name, last_name, email )')
        .eq('registration_id', regId2);
      if (savedError) throw new Error(savedError.message);

      const already = new Set(
        (saved ?? [])
          .filter((r) => r.event_option_id === volunteerOptionId)
          .map((r) => r.person_id)
      );

      // E45, preferred names, off the SAME read-back. The RPC does not write
      // people.preferred_name, and adding it there would mean reopening a
      // hundred and forty lines of money code for a display field.
      if (wantPreferred.size > 0) {
        const seen = new Set();
        for (const r of saved ?? []) {
          const key = `${r.people?.first_name ?? ''}|${r.people?.last_name ?? ''}`.toLowerCase();
          const want = wantPreferred.get(key);
          if (!want || !r.person_id || seen.has(r.person_id)) continue;
          seen.add(r.person_id);
          const { error: prefError } = await supabase
            .from('people')
            .update({ preferred_name: want })
            .eq('id', r.person_id);
          if (prefError) console.error('preferred name:', prefError.message);
        }
      }

      // An adult volunteer's own email (13 Nov 2026), off the same read-back.
      if (wantEmail.size > 0) {
        const seen = new Set();
        for (const r of saved ?? []) {
          const key = `${r.people?.first_name ?? ''}|${r.people?.last_name ?? ''}`.toLowerCase();
          const want = wantEmail.get(key);
          if (!want || !r.person_id || seen.has(r.person_id)) continue;
          seen.add(r.person_id);
          if (tidyEmail(r.people?.email) === want) continue;
          const { error: emailError } = await supabase.from('people').update({ email: want }).eq('id', r.person_id);
          if (emailError) {
            console.error('own email:', emailError.message);
            emailNotSaved.push(`${r.people?.first_name ?? ''} ${r.people?.last_name ?? ''}`.trim());
          }
        }
      }

      const rows = (!volunteerOptionId || wantVolunteer.size === 0 ? [] : (saved ?? []))
        .filter((r) => {
          const key = `${r.people?.first_name ?? ''}|${r.people?.last_name ?? ''}`.toLowerCase();
          return wantVolunteer.has(key) && !already.has(r.person_id);
        })
        // A person can appear twice in `saved` once this has run before; keep one.
        .filter((r, i, arr) => arr.findIndex((x) => x.person_id === r.person_id) === i)
        .map((r) => ({
          registration_id: regId2,
          person_id: r.person_id,
          event_option_id: volunteerOptionId,
          camp_role: 'volunteer',
          status: 'submitted',
          submitted_at: new Date().toISOString(),
          furthest_step: 5,
        }));

      if (rows.length > 0) {
        const { error: volError } = await supabase
          .from('registration_participants')
          .insert(rows);
        if (volError) console.error('second volunteer role:', volError.message);
      }
    }
  } catch (e) {
    console.error('second volunteer role:', e?.message);
    // The read-back failed, so no email was written.
    if (emailWanted > 0 && emailNotSaved.length === 0) emailNotSaved.push('the adult volunteers');
  }
  const emailNotice = emailNotSaved.length
    ? `Your registration was saved, but the email for ${emailNotSaved.join(', ')} wasn’t. Open the registration again and add it, or tell the office: the background check is sent there.`
    : null;

  try {
    // Read the people back off the saved registration rather than trusting the
    // payload: a person registering for the first time has NO personId going in
    // — the RPC creates them — so using mapped[].personId would skip exactly
    // the family this is most likely to be wrong for.
    const regId = data?.registrationId;
    if (regId) {
      const { data: savedParts, error: savedPartsError } = await supabase
        .from('registration_participants')
        .select('person_id')
        .eq('registration_id', regId);
      if (savedPartsError) throw new Error(savedPartsError.message);
      const ids = [...new Set((savedParts ?? []).map((r) => r.person_id).filter(Boolean))];
      const results = await Promise.all(
        ids.map((id) => supabase.rpc('recalc_multi_week_discount', { p_person_id: id }))
      );
      for (const { error: recalcError } of results) {
        if (recalcError) console.error('multi-week discount recalc:', recalcError.message);
      }
    }
  } catch (e) {
    console.error('multi-week discount recalc:', e?.message);
  }

  // The family discount (0081): the 3rd and later person on a registration
  // gets $50 off. Before the early discount, which leaves room for it.
  try {
    if (data?.registrationId) {
      const { error: recalcError } = await supabase.rpc('recalc_family_discount', {
        p_registration_id: data.registrationId,
      });
      if (recalcError) console.error('family discount recalc:', recalcError.message);
    }
  } catch (e) {
    console.error('family discount recalc:', e?.message);
  }

  // Per-person signatures (see the comment at the top). Never fatal to a save
  // that has happened -- but unlike the discounts, a signature that did not
  // record is reported, because the registration is not complete without it.
  let signed = 0;
  let signatureError = null;
  if (signature && data?.registrationId && signature.keys.length > 0) {
    try {
      // A failed read throws to the catch below, which reports the signatures
      // as not recorded -- never "signed nothing" in silence.
      const [
        { data: agreementRows, error: agreementError },
        { data: parts, error: partsError },
        { data: ev, error: evError },
      ] = await Promise.all([
        supabase
          .from('agreements')
          .select('id, key, version')
          .in('key', signature.keys)
          .eq('active', true)
          .order('version', { ascending: false }),
        supabase
          .from('registration_participants')
          .select('person_id, status, people ( first_name, last_name, date_of_birth )')
          .eq('registration_id', data.registrationId),
        supabase.from('events').select('starts_on').eq('id', eventId).maybeSingle(),
      ]);
      const readError = agreementError ?? partsError ?? evError;
      if (readError) throw new Error(readError.message);
      const latest = new Map();
      for (const a of agreementRows ?? []) if (!latest.has(a.key)) latest.set(a.key, a.id);
      const agreementIds = [...latest.values()];

      const { data: already, error: alreadyError } = await supabase
        .from('agreement_signatures')
        .select('agreement_id, person_id')
        .eq('registration_id', data.registrationId)
        .not('person_id', 'is', null);
      if (alreadyError) throw new Error(alreadyError.message);
      const have = new Set((already ?? []).map((r) => `${r.agreement_id}|${r.person_id}`));

      const capacityByName = new Map(signature.people.map((p) => [p.key, p.capacity]));
      const startsOn = ev?.starts_on ?? null;
      const ageAt = (dob) => {
        if (!dob || !startsOn) return null;
        const [by, bm, bd] = dob.split('-').map(Number);
        const [y, m, d] = startsOn.split('-').map(Number);
        return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
      };
      const NOTE = {
        self: 'Signed for themselves.',
        parent_guardian: 'Signed by their parent or legal guardian.',
        legal_guardian: 'Signed by their legal guardian.',
        authorized_adult:
          'Signed on their behalf; the signer affirmed this adult gave permission to sign for them.',
      };

      const rows = [];
      const seen = new Set();
      for (const r of parts ?? []) {
        if (!r.person_id || r.status === 'cancelled' || seen.has(r.person_id)) continue;
        seen.add(r.person_id);
        const key = `${r.people?.first_name ?? ''}|${r.people?.last_name ?? ''}`.toLowerCase();
        let capacity = capacityByName.get(key);
        if (!capacity) continue; // not on the form this time, so not signed for now
        // The server decides what it can: a minor at camp is always signed
        // for by a parent or guardian, whatever the form said.
        const age = ageAt(r.people?.date_of_birth ?? null);
        if (age !== null && age < 18) capacity = 'parent_guardian';
        else if (capacity === 'self' && norm(`${r.people?.first_name} ${r.people?.last_name}`) !== norm(signature.signerName)) {
          capacity = 'authorized_adult';
        }
        if (capacity === 'authorized_adult' && !signature.affirmOtherAdults) continue;
        for (const agreementId of agreementIds) {
          if (have.has(`${agreementId}|${r.person_id}`)) continue;
          rows.push({
            agreement_id: agreementId,
            person_id: r.person_id,
            registration_id: data.registrationId,
            status: 'signed_here',
            signer_name: signature.signerName,
            signer_role: capacity,
            note: NOTE[capacity],
          });
        }
      }
      if (rows.length > 0) {
        const { error: sigError } = await supabase.from('agreement_signatures').insert(rows);
        if (sigError) {
          console.error('per-person signatures:', sigError.message);
          signatureError =
            'Your registration was saved, but the agreements could not be recorded. Please open it again from your dashboard and sign.';
        } else {
          signed = rows.length;
        }
      }
    } catch (e) {
      console.error('per-person signatures:', e?.message);
      signatureError =
        'Your registration was saved, but the agreements could not be recorded. Please open it again from your dashboard and sign.';
    }
  }

  // SUPPORT DETAILS (16 Oct 2026): written here, after the save, keyed by
  // name against the read-back -- a person registering for the first time has
  // no personId going in, and the RPC (money code) is left alone. Under the
  // family's own permissions: person_support's policy is "a person in a
  // household I belong to", which the RPC has just made true. Reported if it
  // fails, like a signature: the family believes these are saved, and for a
  // camper they were a condition of submitting.
  let supportError = null;
  try {
    const regId = data?.registrationId;
    const bySupportKey = new Map(
      mapped
        .filter((m) => m.support)
        .map((m) => [`${m.firstName}|${m.lastName}`.toLowerCase(), m.support])
    );
    if (regId && bySupportKey.size > 0) {
      const { data: parts, error: partsError } = await supabase
        .from('registration_participants')
        .select('person_id, people ( first_name, last_name )')
        .eq('registration_id', regId);
      if (partsError) throw new Error(partsError.message);
      const now = new Date().toISOString();
      const seen = new Set();
      // Whose details landed, so anyone left over is NAMED to the family
      // rather than skipped in silence (alpha feedback, 11 Nov 2026: "some
      // fields saved and some didn't").
      const recorded = new Set();
      const failed = [];
      for (const r of parts ?? []) {
        const key = `${r.people?.first_name ?? ''}|${r.people?.last_name ?? ''}`.toLowerCase();
        const patch = bySupportKey.get(key);
        if (!patch || !r.person_id || seen.has(r.person_id)) continue;
        seen.add(r.person_id);
        const row = { ...patch, person_id: r.person_id, details_saved_at: now };
        if (row.emergency_contact_phone) row.emergency_contact_phone = formatPhone(row.emergency_contact_phone);
        const { error: supErr } = await supabase
          .from('person_support')
          .upsert(row, { onConflict: 'person_id' });
        if (supErr) {
          console.error('support details:', supErr.message);
          failed.push(r.people?.first_name || 'someone');
        } else {
          recorded.add(key);
        }
      }
      const missed = mapped
        .filter((m) => m.support && !recorded.has(`${m.firstName}|${m.lastName}`.toLowerCase()))
        .map((m) => m.firstName);
      if (missed.length > 0) {
        supportError = `Your registration was saved, but the support and medical details for ${missed.join(', ')} could not be recorded${failed.length ? '' : ' (we could not match them to the saved registration)'}. Please open ${missed.length === 1 ? 'them' : 'each of them'} from your dashboard ("Support and medical details") and save again.`;
      }
      revalidatePath('/admin/medical');
      revalidatePath('/admin/dietary');
      revalidatePath('/admin/buddies');
    }
  } catch (e) {
    console.error('support details:', e?.message);
    supportError =
      'Your registration was saved, but the support and medical details could not all be recorded. Please open each person from your dashboard and check them.';
  }

  // CAREGIVER LINKS (Lawrence, 26 Oct 2026): "caregiver (if attending) should
  // be able to be linked here in registration". For each person whose family
  // answered yes to "Will a caregiver be attending?" and chose someone on
  // this registration, add a person_caregivers link (0012) -- the same table
  // Manage Household writes. Both people must be on THIS registration, which
  // the RPC has just saved under the caller's household (and the table's
  // policy checks the household again). A link already on file is left alone;
  // a new one needs the caregiver to have a phone (lib/caregivers.js), taken
  // from the form when the household had none. Never a reason to fail the
  // submit: anything not linked is said in caregiverNotice, pointing at
  // Manage Household.
  let caregiverNotice = null;
  const wantLinks = mapped.filter((m) => m.rawSupport?.has_caregiver === true && m.caregiverKey);
  if (data?.registrationId && wantLinks.length > 0) {
    const notes = [];
    try {
      const { data: saved, error: savedError } = await supabase
        .from('registration_participants')
        .select('person_id, status, people ( id, first_name, last_name, phone )')
        .eq('registration_id', data.registrationId);
      if (savedError) throw new Error(savedError.message);
      const byKey = new Map();
      for (const r of saved ?? []) {
        if (!r.people?.id || r.status === 'cancelled') continue;
        byKey.set(keyOfId(r.people.id), r.people);
        byKey.set(keyOfName(r.people.first_name, r.people.last_name), r.people);
      }
      for (const m of wantLinks) {
        const cared = byKey.get(m.personId ? keyOfId(m.personId) : keyOfName(m.firstName, m.lastName));
        const carer = byKey.get(m.caregiverKey);
        if (!cared || !carer || cared.id === carer.id) {
          notes.push(`${m.firstName}'s caregiver could not be matched on this registration`);
          continue;
        }
        const { data: links, error: linksError } = await supabase
          .from('person_caregivers')
          .select('caregiver_person_id, position')
          .eq('person_id', cared.id);
        if (linksError) throw new Error(linksError.message);
        if ((links ?? []).some((l) => l.caregiver_person_id === carer.id)) continue;
        const free = [1, 2].find((n) => !(links ?? []).some((l) => l.position === n));
        if (!free) {
          notes.push(`${m.firstName} already has two linked caregivers`);
          continue;
        }
        let phone = carer.phone;
        // The primary contact's number is the household phone typed on this
        // form (alpha feedback, 11 Nov 2026; carerPhone in lib/caregivers.js
        // is the same rule on Manage Household).
        const isContact =
          (carer.first_name ?? '').trim().toLowerCase() === (family.contactFirst ?? '').trim().toLowerCase() &&
          (carer.last_name ?? '').trim().toLowerCase() === (family.contactLast ?? '').trim().toLowerCase();
        if (!hasPhone(phone) && isContact && hasPhone(family.phone)) phone = family.phone;
        if (!hasPhone(phone) && hasPhone(m.caregiverPhone)) {
          const { error: phoneError } = await supabase
            .from('people')
            .update({ phone: formatPhone(m.caregiverPhone) })
            .eq('id', carer.id);
          if (phoneError) throw new Error(phoneError.message);
          phone = m.caregiverPhone;
        }
        const bad = caregiverLinkProblem({ name: carer.first_name, phone });
        if (bad) {
          notes.push(`${carer.first_name} was not linked as ${m.firstName}'s caregiver (no phone number)`);
          continue;
        }
        const { error: linkError } = await supabase
          .from('person_caregivers')
          .insert({ person_id: cared.id, caregiver_person_id: carer.id, position: free });
        if (linkError) throw new Error(linkError.message);
      }
    } catch (e) {
      console.error('caregiver links:', e?.message);
      notes.push('the caregiver links could not all be saved');
    }
    if (notes.length > 0) {
      caregiverNotice = `Your registration was saved, but ${notes.join('; ')}. You can link caregivers in your household from your dashboard, under Manage household. For a caregiver outside your household, tell staff their name and phone.`;
    }
    revalidatePath('/account/household');
  }

  // The early-registration discount (0080) is recomputed too: adding someone
  // to a registration that is already on a plan earns them their share.
  try {
    if (data?.registrationId) {
      const { error: recalcError } = await supabase.rpc('recalc_early_registration_discount', {
        p_registration_id: data.registrationId,
      });
      if (recalcError) console.error('early discount recalc:', recalcError.message);
    }
  } catch (e) {
    console.error('early discount recalc:', e?.message);
  }

  // Whether the deposit is still outstanding, so the success card asks for it
  // only when it is genuinely unpaid. The panel used to be hidden on any
  // update, which meant editing an unpaid registration silently dropped the
  // one thing we most need the family to do (reported 25 Aug). "Update" and
  // "already paid" are different facts. A failure here leaves this undefined
  // and the card errs toward asking, which is the safe direction.
  let depositDue;
  // Paid and still owed, so the success card can tell "deposit in, rest to
  // pay" from "nothing paid" (Lawrence, 11 Nov 2026). null when unread.
  let paidCents = null;
  let balanceCents = null;
  let depositCents = null;
  let depositPerPersonCents = null;
  let balanceDue = null;
  let needsPaymentChoice = false;
  let paymentChosen = false;
  try {
    const regId = data?.registrationId;
    if (regId) {
      const [{ data: bal, error: balError }, { data: ev2, error: ev2Error }] = await Promise.all([
        supabase
          .from('registration_balances')
          .select('paid_cents, balance_cents')
          .eq('registration_id', regId)
          .maybeSingle(),
        supabase
          .from('events')
          .select('deposit_cents, event_type, starts_on, balance_due_on')
          .eq('id', eventId)
          .maybeSingle(),
      ]);
      // A failed balance read once read as "nothing due"; to the catch, which
      // leaves depositDue undefined and the card asking.
      if (balError) throw new Error(balError.message);
      if (ev2Error) throw new Error(ev2Error.message);
      const deposit = ev2?.deposit_cents ?? 0;
      // The family's whole deposit, for the confirmation card. It said "$50"
      // whatever the family size until 14 Oct 2026 (Script 4 round, Track F).
      depositPerPersonCents = deposit;
      depositCents = deposit * (data?.saved ?? mapped.length);
      balanceDue = balanceDueOn(ev2);
      needsPaymentChoice = requiresPaymentChoice(ev2);
      if (needsPaymentChoice) {
        const { data: rt, error: rtError } = await supabase
          .from('registration_payment_routes')
          .select('route')
          .eq('registration_id', regId)
          .maybeSingle();
        if (rtError) throw new Error(rtError.message);
        paymentChosen = Boolean(rt?.route && rt.route !== 'none');
      }
      depositDue =
        deposit > 0 && (bal?.paid_cents ?? 0) === 0 && (bal?.balance_cents ?? 0) > 0;
      paidCents = bal?.paid_cents ?? null;
      balanceCents = bal?.balance_cents ?? null;
    }
  } catch (e) {
    console.error('deposit-due check:', e?.message);
  }

  // Who is on the registration now, by name, so the success card can link
  // each person still missing details to their own page. Never fatal.
  let people = [];
  try {
    if (data?.registrationId) {
      const { data: rows, error: peopleError } = await supabase
        .from('registration_participants')
        .select('person_id, people ( first_name, last_name )')
        .eq('registration_id', data.registrationId)
        .neq('status', 'cancelled');
      if (peopleError) throw new Error(peopleError.message);
      people = (rows ?? []).map((r) => ({
        personId: r.person_id,
        firstName: r.people?.first_name ?? '',
        lastName: r.people?.last_name ?? '',
      }));
    }
  } catch (e) {
    console.error('people read-back:', e?.message);
  }

  // The new contact email, typed on the form, gets its link now that the
  // household certainly exists (0171). Never fatal: the registration saved.
  let contactEmailNotice = null;
  if (wantedEmail) {
    try {
      const { data: mine } = await supabase
        .from('household_members')
        .select('household_id')
        .eq('profile_id', user.id)
        .limit(1)
        .maybeSingle();
      if (mine?.household_id) {
        const origin = await siteOrigin();
        const res = await requestContactEmailChange({
          supabase,
          householdId: mine.household_id,
          email: wantedEmail,
          origin,
          oldEmail: contactEmail || user.email || null,
        });
        if (res.ok && res.status === 'pending') {
          contactEmailNotice = `We emailed a link to ${wantedEmail} to confirm it as your contact email. Until you press it, camp email goes to ${contactEmail || user.email}.`;
        } else if (!res.ok) {
          contactEmailNotice = `Your new contact email (${wantedEmail}) is not in use yet: ${res.error} You can save it again on the Household page.`;
        }
      }
    } catch (e) {
      console.error('contact email request:', e?.message);
    }
  }

  return {
    ok: true,
    registrationId: data?.registrationId,
    contactEmailNotice,
    paidCents,
    balanceCents,
    people,
    saved: data?.saved ?? mapped.length,
    signed,
    signatureError,
    supportError,
    caregiverNotice,
    emailNotice,
    depositDue,
    depositCents,
    depositPerPersonCents,
    balanceDue,
    // Always false since 30 Sep 2026 (see requiresPaymentChoice in
    // lib/plans.js); kept so the flow can be turned back on in one place.
    needsPaymentChoice,
    paymentChosen,
  };
}
