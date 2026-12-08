'use server';

import { dobProblem, formatPhone } from '@/lib/format';
import { carerPhone, caregiverPhoneProblem, hasPhone } from '@/lib/caregivers';
// Manage Household: families edit their own household's contact info, their
// people's basic details (incl. a phone per adult), and each person's two
// linked caregivers. RLS is the real gate everywhere: households_update /
// people_update are scoped to my_household_ids(), and person_caregivers_write
// additionally requires both ends of a link to be in the caller's household.

import { revalidatePath } from 'next/cache';
import { siteOrigin } from '@/lib/origin';
import { createClient } from '@/lib/supabase/server';
import { requestContactEmailChange } from '@/lib/contactEmail';
import { sendHouseholdInvite } from '@/lib/householdInvite';
import { assertMine, myHouseholdIds } from '@/lib/myHousehold';
import { familyError } from '@/lib/dbErrors';

// Each action below first proves the household, person or invite is the
// caller's own (lib/myHousehold.js, 23 Nov 2026). RLS stays the real gate for
// families, but a staff login that is also a family passes RLS for EVERY
// household, so without this a staff parent's dashboard could edit someone
// else's. Database errors reach the page through familyError(): our own
// sentences pass, Postgres's words go to the server log.
const SAVE_FAILED = 'Your changes could not be saved.';

// A new contact email waits for its link (0171, 23 Nov 2026); the old one
// keeps getting mail until then. Shared by the save below and "send again".
async function askForContactEmail(supabase, householdId, wanted) {
  const { data: hh, error: hhError } = await supabase
    .from('households')
    .select('email')
    .eq('id', householdId)
    .maybeSingle();
  if (hhError) return { ok: false, error: familyError('askForContactEmail', hhError, 'Your household could not be read.') };
  const current = (hh?.email ?? '').trim();
  const res = await requestContactEmailChange({
    supabase,
    householdId,
    email: wanted,
    origin: await siteOrigin(),
    oldEmail: current || null,
  });
  if (!res.ok) return res;
  if (res.status === 'pending') {
    return {
      ok: true,
      warning: `We emailed a link to ${wanted.trim().toLowerCase()}. Press it to start using that address.${
        current ? ` Until then, email keeps going to ${current}.` : ''
      }`,
    };
  }
  return { ok: true };
}

// A deliberately loose check: something@something.tld. Anything stricter
// starts rejecting addresses that genuinely work, and the cost of a false
// refusal here (a family cannot save) is far worse than a typo we catch later.
const emailLooksValid = (v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());

const clean = (v) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : s;
};

// Explicit household scope, not RLS alone (CLAUDE.md): staff RLS is broad, so
// a staff member who is also a family must still only edit their own people.
// Returns { person } (id, names, date of birth, phone, household_id) or
// { error } -- a read error is reported, never treated as "not found".
async function myPerson(supabase, personId) {
  const { ids: householdIds, error: idsError } = await myHouseholdIds(supabase);
  if (idsError) return { error: idsError };
  if (householdIds.length === 0) return { error: 'That person is not in your household.' };
  const { data: person, error } = await supabase
    .from('people')
    .select('id, first_name, last_name, date_of_birth, phone, household_id')
    .eq('id', personId)
    .in('household_id', householdIds)
    .maybeSingle();
  if (error) return { error: familyError('myPerson', error, 'That person could not be read.') };
  if (!person) return { error: 'That person is not in your household.' };
  return { person };
}

// First names of the people `personId` is a linked caregiver for, within the
// household. Two simple reads rather than an embed: person_caregivers has two
// keys to people, which PostgREST refuses to guess between.
async function caresForNames(supabase, personId, householdId) {
  const { data: links, error } = await supabase
    .from('person_caregivers')
    .select('person_id')
    .eq('caregiver_person_id', personId);
  if (error) return { error: familyError('caresForNames', error, 'Caregiver links could not be read.') };
  const ids = (links ?? []).map((l) => l.person_id);
  if (ids.length === 0) return { names: [] };
  const { data: people, error: peopleError } = await supabase
    .from('people')
    .select('id, first_name')
    .in('id', ids)
    .eq('household_id', householdId)
    .order('created_at');
  if (peopleError) return { error: familyError('caresForNames', peopleError, 'Caregiver links could not be read.') };
  return { names: (people ?? []).map((p) => p.first_name) };
}

export async function updateHouseholdInfo(householdId, form) {
  if (!emailLooksValid(form.email)) {
    return { ok: false, error: 'That email address doesn’t look right. Please check it.' };
  }
  const supabase = await createClient();
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const patch = {
    display_name: clean(form.display_name) ?? undefined,
    phone: clean(formatPhone(form.phone ?? '')),
    address_line1: clean(form.address_line1),
    city: clean(form.city),
    state: clean(form.state),
    postal_code: clean(form.postal_code),
  };
  // The primary contact is a PERSON in this household (migration 0037),
  // chosen from a dropdown of people we actually hold -- not a name typed
  // into a box. '' means "not set" and stores as null. RLS already scopes the
  // household; the check below additionally proves the chosen person belongs
  // to it, so a tampered form cannot point a household at a stranger.
  if ('primary_contact_person_id' in form) {
    const chosen = clean(form.primary_contact_person_id);
    if (chosen) {
      const { data: inHousehold, error: inHouseholdError } = await supabase
        .from('people')
        .select('id')
        .eq('id', chosen)
        .eq('household_id', householdId)
        .maybeSingle();
      if (inHouseholdError) return { ok: false, error: familyError('updateHouseholdInfo contact', inHouseholdError, SAVE_FAILED) };
      if (!inHousehold) return { ok: false, error: 'That person is not in this household.' };
    }
    patch.primary_contact_person_id = chosen;
  }
  const { error } = await supabase.from('households').update(patch).eq('id', householdId);
  if (error) return { ok: false, error: familyError('updateHouseholdInfo', error, SAVE_FAILED) };

  // The email last, on its own: a new address is not written here but sent a
  // link (askForContactEmail). Blank clears it, as it always has.
  let emailResult = { ok: true };
  const wanted = clean(form.email);
  if (wanted) {
    emailResult = await askForContactEmail(supabase, householdId, wanted);
  } else if ('email' in (form ?? {})) {
    const { error: clearError } = await supabase.from('households').update({ email: null }).eq('id', householdId);
    if (clearError) emailResult = { ok: false, error: familyError('updateHouseholdInfo email', clearError, SAVE_FAILED) };
  }
  revalidatePath('/account/household');
  revalidatePath('/account/dashboard');
  return emailResult;
}

export async function resendContactEmailLink(householdId) {
  const supabase = await createClient();
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const { data: pending, error } = await supabase
    .from('household_email_changes')
    .select('new_email')
    .eq('household_id', householdId)
    .maybeSingle();
  if (error) return { ok: false, error: familyError('resendContactEmailLink', error, 'The waiting change could not be read.') };
  if (!pending) return { ok: false, error: 'There is no change waiting. Save the new email again.' };
  const res = await askForContactEmail(supabase, householdId, pending.new_email);
  revalidatePath('/account/household');
  return res;
}

export async function cancelContactEmailChange(householdId) {
  const supabase = await createClient();
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const { error } = await supabase.rpc('cancel_household_email_change', { p_household_id: householdId });
  if (error) return { ok: false, error: familyError('cancelContactEmailChange', error, 'The change could not be canceled.') };
  revalidatePath('/account/household');
  return { ok: true };
}

export async function updatePersonInfo(personId, form) {
  const supabase = await createClient();
  const { person: current, error: scopeError } = await myPerson(supabase, personId);
  if (scopeError) return { ok: false, error: scopeError };

  // A cleared name used to be dropped from the patch and the save then
  // reported "Saved" -- so the form said yes, the name stayed, and the card
  // header did not move (reported 25 Aug). Silently ignoring an edit is worse
  // than refusing it: the person believes something happened. Refuse, and say
  // why. Everything else on this form may legitimately be blanked.
  if ('first_name' in form && !clean(form.first_name)) {
    return { ok: false, error: 'A first name is needed. It is how staff will know who they are.' };
  }
  if ('last_name' in form && !clean(form.last_name)) {
    return { ok: false, error: 'A last name is needed.' };
  }

  // ⭐ IDENTITY IS FROZEN ONCE SOMEONE IS REGISTERED (reported 25 Aug: a
  // registered "Raphael TEST4" was renamed to "Tom Bombadil" and the system
  // allowed it).
  //
  // The name and date of birth are not just labels here. Rosters, check-in
  // lists, signed agreements and medical pages all print the name, and the
  // registration RPC matches returning people by name + DATE OF BIRTH — so
  // editing either silently detaches a person from their own history and
  // creates a duplicate at the next registration. Staff would be looking at a
  // roster for someone who no longer exists under that name.
  //
  // Deliberately NOT "cancel your registration to fix a typo": that is a
  // heavy price for a common mistake, and it would push families toward
  // cancelling real places. Staff can correct it on the admin side, where the
  // consequences are visible.
  const nextFirst = clean(form.first_name);
  const nextLast = clean(form.last_name);
  const nextDob = clean(form.date_of_birth);
  if (nextFirst || nextLast || nextDob) {
    const changed =
      (nextFirst && nextFirst !== (current?.first_name ?? '')) ||
      (nextLast && nextLast !== (current?.last_name ?? '')) ||
      (nextDob && nextDob !== (current?.date_of_birth ?? ''));

    if (changed) {
      const { count, error: countError } = await supabase
        .from('registration_participants')
        .select('id', { count: 'exact', head: true })
        .eq('person_id', personId)
        .neq('status', 'cancelled');
      if (countError) return { ok: false, error: familyError('updatePersonInfo registrations', countError, 'Their registrations could not be read.') };
      if ((count ?? 0) > 0) {
        return {
          ok: false,
          error:
            'This person is on a registration, so their name and date of birth are locked. Camp rosters and signed agreements already use them. Email the ministry and staff can correct it.',
        };
      }
    }
  }
  if (!emailLooksValid(form.email)) {
    return { ok: false, error: 'That email address doesn’t look right. Please check it.' };
  }
  {
    const bad = dobProblem(clean(form.date_of_birth));
    if (bad) return { ok: false, error: bad };
  }
  // A linked caregiver must have a phone (lib/caregivers.js) -- the same
  // sentence the card shows before it ever gets here.
  if ('phone' in form) {
    const { names, error: cgError } = await caresForNames(supabase, personId, current.household_id);
    if (cgError) return { ok: false, error: cgError };
    let phone = form.phone;
    if (names.length > 0 && !hasPhone(phone)) {
      const { data: hh, error: hhError } = await supabase
        .from('households')
        .select('phone, primary_contact_person_id')
        .eq('id', current.household_id)
        .maybeSingle();
      if (hhError) return { ok: false, error: familyError('updatePersonInfo household', hhError, 'Your household could not be read.') };
      phone = carerPhone({ id: personId, phone }, hh);
    }
    const bad = caregiverPhoneProblem({
      name: nextFirst ?? current.first_name,
      phone,
      caresFor: names,
    });
    if (bad) return { ok: false, error: bad };
  }

  const patch = {
    first_name: clean(form.first_name) ?? undefined,
    last_name: clean(form.last_name) ?? undefined,
    // Left alone when the form doesn't send it: a locked date of birth is a
    // disabled box, which a form never submits (0177, 23 Nov 2026). Sending
    // null there would ask the database to blank it, and it refuses.
    date_of_birth: 'date_of_birth' in form ? clean(form.date_of_birth) : undefined,
    // Blank never wipes a known value — same rule as the wizard.
    gender: clean(form.gender) ?? undefined,
    // E45. Not in the locked set above on purpose — see the note by the field
    // in HouseholdManager. `?? null` rather than `?? undefined` so clearing it
    // actually clears it: unlike a legal name, "no preferred name" is a real
    // answer meaning "just use their first name".
    preferred_name: clean(form.preferred_name) ?? null,
    phone: clean(formatPhone(form.phone ?? '')),
    email: clean(form.email),
  };
  const { error } = await supabase
    .from('people')
    .update(patch)
    .eq('id', personId)
    .eq('household_id', current.household_id);
  if (error) return { ok: false, error: familyError('updatePersonInfo', error, SAVE_FAILED) };
  revalidatePath('/account/household');
  revalidatePath('/account/dashboard');
  return { ok: true };
}

// Add a person to this household directly, without going through a
// registration.
//
// Until 24 Aug the ONLY way a person came into existence was by being typed
// into the registration wizard, which put the family's own roster behind an
// event. Asked for in exactly the terms of an airline's saved-traveller list:
// keep the family up to date once, then pick people from it when registering.
// Row-level security has allowed this since 0001 (people_insert is scoped to
// my_household_ids()); only the UI was missing.
export async function addHouseholdPerson(householdId, form) {
  const supabase = await createClient();
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const first = clean(form.first_name);
  const last = clean(form.last_name);
  if (!first || !last) {
    return { ok: false, error: 'Please give a first and last name.' };
  }
  {
    const bad = dobProblem(clean(form.date_of_birth));
    if (bad) return { ok: false, error: bad };
  }
  const { data, error } = await supabase
    .from('people')
    .insert({
      household_id: householdId,
      first_name: first,
      last_name: last,
      date_of_birth: clean(form.date_of_birth),
      gender: clean(form.gender),
      phone: clean(formatPhone(form.phone ?? '')),
      email: clean(form.email),
    })
    .select('id')
    .maybeSingle();
  if (error) return { ok: false, error: familyError('addHouseholdPerson', error, 'That person could not be added.') };
  revalidatePath('/account/household');
  revalidatePath('/account/dashboard');
  revalidatePath('/register/family');
  return { ok: true, personId: data?.id };
}

// Remove a person from the household -- guarded twice.
//
// A person who appears on ANY registration is part of a record the ministry
// has acted on: a roster was printed, a fee was charged, an agreement was
// signed naming the household. Deleting them would quietly change history, so
// it is refused here and pointed at staff, who can cancel a participant
// properly. Someone who has never registered is just a wrong entry, and
// deleting a wrong entry is exactly right.
export async function removeHouseholdPerson(personId) {
  const supabase = await createClient();
  // Theirs first (myPerson): every read below is then about a person in the
  // caller's own household, and the delete is filtered by that household too.
  const { person, error: scopeError } = await myPerson(supabase, personId);
  if (scopeError) return { ok: false, error: scopeError };
  const REMOVE_FAILED = 'They could not be removed.';

  const { count: partCount, error: partError } = await supabase
    .from('registration_participants')
    .select('id', { count: 'exact', head: true })
    .eq('person_id', personId);
  if (partError) return { ok: false, error: familyError('removeHouseholdPerson registrations', partError, REMOVE_FAILED) };
  if ((partCount ?? 0) > 0) {
    return {
      ok: false,
      error:
        'This person is on a registration, so they can’t be removed here. Contact the ministry and staff can cancel their place properly.',
    };
  }

  // The primary contact is pointed at by the household row. Deleting them
  // would silently blank that pointer (ON DELETE SET NULL), leaving a
  // household nobody is responsible for -- so ask for a new contact first.
  // Each guard's read is checked: a failed one must stop the delete, not wave
  // it through as "no reason to keep them".
  const { data: asContact, error: asContactError } = await supabase
    .from('households')
    .select('id')
    .eq('primary_contact_person_id', personId)
    .maybeSingle();
  if (asContactError) return { ok: false, error: familyError('removeHouseholdPerson contact', asContactError, REMOVE_FAILED) };
  if (asContact) {
    return {
      ok: false,
      error:
        'This person is your primary contact. Choose a different primary contact first, then remove them.',
    };
  }

  // Someone who SIGNED for this household is not removable either (reported
  // 25 Aug: a primary contact who had signed the releases was demoted and then
  // deleted, and the system allowed it). The two guards above both missed it,
  // because a named contact carries no participant row of their own.
  //
  // Deleting them would leave signatures naming a person the household no
  // longer contains -- the roster and the signed record contradicting each
  // other, which is exactly the state you cannot explain later. Matched by
  // name because a household-level signature records the signer's name rather
  // than a person id.
  {
    const fullName = `${person.first_name ?? ''} ${person.last_name ?? ''}`.trim();
    if (fullName) {
      const { data: sigs, error: sigsError } = await supabase
        .from('agreement_signatures')
        .select('signed_at, signer_name')
        .eq('household_id', person.household_id)
        .ilike('signer_name', fullName);
      if (sigsError) return { ok: false, error: familyError('removeHouseholdPerson signatures', sigsError, REMOVE_FAILED) };
      if ((sigs ?? []).length > 0) {
        return {
          ok: false,
          error: `${fullName} has signed agreements for your family, so their record has to stay. Contact the ministry if this needs sorting out.`,
        };
      }
    }
  }

  const { data: removed, error } = await supabase
    .from('people')
    .delete()
    .eq('id', personId)
    .eq('household_id', person.household_id)
    .select('id');
  if (error) return { ok: false, error: familyError('removeHouseholdPerson', error, REMOVE_FAILED) };
  // No error and nothing deleted: someone else removed them first.
  if (!removed?.length) return { ok: false, error: 'Nothing was removed. Refresh the page and try again.' };
  revalidatePath('/account/household');
  revalidatePath('/account/dashboard');
  revalidatePath('/register/family');
  return { ok: true };
}

// Replace a person's caregiver links with the given pair (either may be null).
//
// Both ends must be in the caller's own household (checked here as well as by
// person_caregivers_write), and a NEW link needs a caregiver with a phone
// (lib/caregivers.js) -- their own, or the household's for the primary
// contact (carerPhone). A new link still waiting on a phone is NOT made and
// is returned in `skipped` (first names); the other link is still saved
// (alpha feedback, 11 Nov 2026: a suggested caregiver with no phone blocked
// saving a son's name). A link already on file is kept even if that
// caregiver has no phone -- existing data is flagged on the page, not
// rewritten. Everything is read before the old links are deleted.
export async function setCaregivers(personId, caregiver1Id, caregiver2Id) {
  const supabase = await createClient();
  const { person, error: scopeError } = await myPerson(supabase, personId);
  if (scopeError) return { ok: false, error: scopeError };

  const chosen = [...new Set([caregiver1Id, caregiver2Id].filter(Boolean))];
  const skip = new Set();
  const skipped = [];
  if (chosen.length > 0) {
    const { data: existing, error: exError } = await supabase
      .from('person_caregivers')
      .select('caregiver_person_id')
      .eq('person_id', personId);
    if (exError) return { ok: false, error: familyError('setCaregivers links', exError, 'Caregiver links could not be read.') };
    const [{ data: carers, error: carerError }, { data: hh, error: hhError }] = await Promise.all([
      supabase
        .from('people')
        .select('id, first_name, phone')
        .in('id', chosen)
        .eq('household_id', person.household_id),
      supabase
        .from('households')
        .select('phone, primary_contact_person_id')
        .eq('id', person.household_id)
        .maybeSingle(),
    ]);
    if (carerError) return { ok: false, error: familyError('setCaregivers people', carerError, 'Caregivers could not be read.') };
    if (hhError) return { ok: false, error: familyError('setCaregivers household', hhError, 'Your household could not be read.') };
    if ((carers ?? []).length !== chosen.length) {
      return { ok: false, error: 'A linked caregiver has to be someone in your household.' };
    }
    const already = new Set((existing ?? []).map((l) => l.caregiver_person_id));
    for (const c of carers) {
      if (already.has(c.id)) continue;
      if (!hasPhone(carerPhone(c, hh))) {
        skip.add(c.id);
        skipped.push(c.first_name);
      }
    }
  }

  const { error: delError } = await supabase
    .from('person_caregivers')
    .delete()
    .eq('person_id', personId);
  if (delError) return { ok: false, error: familyError('setCaregivers delete', delError, SAVE_FAILED) };

  // Positions follow the slots the family filled, minus anyone skipped.
  const keep = [caregiver1Id, caregiver2Id].filter((id, i, all) => id && !skip.has(id) && all.indexOf(id) === i);
  const rows = keep.map((id, i) => ({ person_id: personId, caregiver_person_id: id, position: i + 1 }));
  if (rows.length > 0) {
    const { error } = await supabase.from('person_caregivers').insert(rows);
    if (error) return { ok: false, error: familyError('setCaregivers insert', error, SAVE_FAILED) };
  }
  revalidatePath('/account/household');
  return { ok: true, skipped };
}

// Save one person's phone and nothing else: the "Laurie's phone" box beside a
// caregiver choice on someone else's card (alpha feedback, 11 Nov 2026). A
// separate action so the rest of that person's card is never touched.
export async function setPersonPhone(personId, phone) {
  const supabase = await createClient();
  const { person, error: scopeError } = await myPerson(supabase, personId);
  if (scopeError) return { ok: false, error: scopeError };
  const value = clean(formatPhone(phone ?? ''));
  if (!value) return { ok: true };
  const { error } = await supabase
    .from('people')
    .update({ phone: value })
    .eq('id', personId)
    .eq('household_id', person.household_id);
  if (error) return { ok: false, error: familyError('setPersonPhone', error, SAVE_FAILED) };
  revalidatePath('/account/household');
  return { ok: true };
}

// A new account sets up its household before registering (0149; Lawrence,
// 4 Nov 2026). create_my_household() makes the household, the caller as its
// owner and its primary contact, and refuses a second one. The registration
// wizard later finds it and fills in the rest.
export async function createMyHousehold(form) {
  const first = clean(form?.firstName);
  const last = clean(form?.lastName);
  if (!first || !last) return { ok: false, error: 'Give your first and last name.' };
  const supabase = await createClient();
  const { error } = await supabase.rpc('create_my_household', {
    p_first_name: first,
    p_last_name: last,
    // Tidied here too: autofill fills the box without the blur that tidies it.
    p_phone: clean(formatPhone(form?.phone ?? '')),
  });
  if (error) {
    // Say why (alpha feedback, 11 Nov 2026: "Please try again" left a family
    // retrying something that could not work).
    console.error('createMyHousehold:', error.message);
    const msg = error.message ?? '';
    return {
      ok: false,
      error: msg.includes('already have a household')
        ? 'You already have a household. Reload the page to manage it.'
        : msg.includes('not authenticated')
          ? 'You have been logged out. Please log in again, then set up your household.'
          : msg.includes('first and last name')
            ? 'Give your first and last name.'
            : `Your household could not be set up (${msg || 'no reason given'}). Please try again, or email registration@luke14ministries.net if it keeps happening.`,
    };
  }
  revalidatePath('/account/household');
  revalidatePath('/account/dashboard');
  return { ok: true };
}

// W75 (0174): invite another adult to share this household.
export async function inviteAdult(householdId, form) {
  const email = String(form?.email ?? '').trim();
  if (!emailLooksValid(email) || !email) {
    return { ok: false, error: 'That email address doesn’t look right. Please check it.' };
  }
  const supabase = await createClient();
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const [{ data: hh, error: hhError }, { data: me }] = await Promise.all([
    supabase.from('households').select('display_name').eq('id', householdId).maybeSingle(),
    supabase.auth.getUser(),
  ]);
  if (hhError) return { ok: false, error: familyError('inviteAdult household', hhError, 'Your household could not be read.') };
  let inviterName = '';
  if (me?.user) {
    const { data: prof } = await supabase.from('profiles').select('first_name, last_name').eq('id', me.user.id).maybeSingle();
    inviterName = [prof?.first_name, prof?.last_name].filter(Boolean).join(' ');
  }
  const res = await sendHouseholdInvite({
    supabase,
    householdId,
    email,
    personId: clean(form?.person_id),
    origin: await siteOrigin(),
    householdName: hh?.display_name ?? '',
    inviterName,
  });
  revalidatePath('/account/household');
  return res;
}

export async function cancelInvite(inviteId) {
  const supabase = await createClient();
  // This household's own invite only (security review, 8 Dec 2026): the
  // function also admits staff with Registration write, so a staff parent
  // could otherwise cancel another family's invite from this page.
  const { data: inv, error: invError } = await supabase
    .from('household_invites')
    .select('household_id')
    .eq('id', inviteId)
    .maybeSingle();
  if (invError) return { ok: false, error: familyError('cancelInvite', invError, 'The invitation could not be canceled.') };
  const { error: scopeError } = await assertMine(supabase, { household: inv?.household_id });
  if (!inv || scopeError) return { ok: false, error: scopeError ?? 'That invitation was not found.' };
  const { error } = await supabase.rpc('cancel_household_invite', { p_invite_id: inviteId });
  if (error) return { ok: false, error: familyError('cancelInvite', error, 'The invitation could not be canceled.') };
  revalidatePath('/account/household');
  return { ok: true };
}

// Take another adult's sign-in off this household (0178, 23 Nov 2026). Only
// the person who set the household up may (or staff); the database checks
// that, and that the owner and you yourself are never removed this way.
export async function removeHouseholdLogin(householdId, profileId) {
  const supabase = await createClient();
  // Your own household only, checked here as well (security review, 8 Dec
  // 2026): the function also admits staff with Registration write.
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const { error } = await supabase.rpc('remove_household_login', {
    p_household_id: householdId,
    p_profile_id: profileId,
  });
  if (error) return { ok: false, error: familyError('removeHouseholdLogin', error, 'That login could not be removed.') };
  revalidatePath('/account/household');
  return { ok: true, message: 'Removed. They can no longer log in to this household.' };
}
