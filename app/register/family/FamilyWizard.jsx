'use client';

// Family registration, as ONE scrolling page rather than a four-step
// click-through (CampSite moved the same way; a family filling this in on a
// phone can see the whole shape of what is being asked, scroll back to fix
// something, and never lose answers to a mis-tapped Back button).
//
// The old step machine is gone. What replaces it:
//   - numbered cards, each a section of the form
//   - a sticky summary bar with the running total and the submit button, so
//     "what will this cost / am I done" is always on screen
//   - validation reported against named sections instead of step numbers
//   - since 26 Oct 2026, every card folds (its header is a button) and
//     carries a status chip -- "Complete ✓" or "Needs: ..." -- from the same
//     per-card rules the submit applies (sessionNeeds() ... agreementNeeds())
//
// The support profile (medications, allergies, seizure and behaviour detail,
// emergency contact) is asked HERE, per person, in card 4 -- since 16 October
// 2026 (Larry and Ellen's inked read-through, confirmed on the call). A camper
// cannot be submitted without it; everyone else gets the short version. From
// 24 Aug to 16 Oct it lived only in the per-person form on the dashboard
// (/account/details/[personId]), which stays for edits and for the photo.
// The questions themselves are components/SupportDetailsFields.jsx and the
// rule for what a camper must answer is supportProblems() in lib/support.js,
// both shared with that form.

import { useRef, useState } from 'react';
import Confetti from '@/components/Confetti';
import FoldArrow from '@/components/FoldArrow';
import Link from 'next/link';
import {
  formatPhone,
  formatZip,
  zipLooksValid,
  tidyCity,
  US_STATES,
  emailLooksValid,
  dobProblem,
} from '@/lib/format';
import { submitFamilyRegistration } from './actions';
import { formatDueDate, agreementText, formatDueDateShort, todayInMorristown, isWeekName } from '@/lib/events';
import { familyDiscountCents } from '@/lib/payments';
import { eventWords, FULL_NOTE } from '@/lib/eventWords';
import SupportDetailsFields from '@/components/SupportDetailsFields';
import { emptySupport, hasFullerDetail, supportProblems } from '@/lib/support';
import { hasPhone } from '@/lib/caregivers';
import { VOLUNTEER_CHILD_UNDER } from '@/lib/roles';
import { selfRowIndex, sameName, duplicatePeople, needsOwnEmail, ownEmailProblems, ownEmailMessage, namesSelf, isAdultCamperRole } from '@/lib/wizardPeople';

// The emergency contact carried across the household (Lawrence, 6 Nov 2026):
// see setSupport. A person added to the form starts with the contact the
// others already have, and anyone can change their own.
const EMERGENCY_FIELDS = ['emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship'];
function withHouseholdContact(member, others) {
  const sup = member.support ?? emptySupport(null);
  if ((sup.emergency_contact_name ?? '').trim()) return member;
  // Never the person's own name as their emergency contact (namesSelf).
  const from = others.find(
    (o) => (o.support?.emergency_contact_name ?? '').trim() && !namesSelf(member, o.support.emergency_contact_name)
  );
  if (!from) return member;
  const copy = Object.fromEntries(EMERGENCY_FIELDS.map((k) => [k, from.support[k] ?? '']));
  // emergencyCopied: this person's contact is a copy, so it follows the
  // original until they change it (setSupport). Form state only --
  // supportPatch() saves the three columns and ignores it.
  return { ...member, support: { ...sup, ...copy, emergencyCopied: true } };
}

const emptyMember = {
  personId: null,
  firstName: '',
  preferredName: '',
  lastName: '',
  dob: '',
  sex: '',
  // Their own email: asked only of an adult volunteer (the background check
  // goes there; lib/wizardPeople.js needsOwnEmail, 13 Nov 2026).
  email: '',
  // Deliberately blank: role is a choice the family must make, not a default
  // we make for them -- especially since the old default ("Camper with
  // disability") was also the most sensitive answer on the form, and it stuck
  // silently to anyone who skipped the dropdown.
  role: '',
  alsoVolunteering: false,
  tshirt: '',
  firstTime: '',
  // Permissions, not agreements: a family may say no to either of these and
  // still register. They start CHECKED, which is how the ministry has always
  // run them -- the CEO's account is that chasing individual permissions for a
  // small team is unmanageable, and that in practice a handful of families
  // have pushed back while the large majority are content. Unchecking is one
  // click and always honoured; the prompt asks them to reconsider once, and
  // then gets out of the way.
  mediaConsent: 'true',
  directoryConsent: 'true',
  // Set by the server when this person declined the same permission before.
  // The box still opens checked -- trust grows with attending, and a
  // permanently remembered refusal never lets a family change its mind -- but
  // the previous answer is shown so the change is a decision, not a slip.
  mediaWasNo: false,
  directoryWasNo: false,
  // The support profile (card 4). Travels with the person, so removing or
  // re-ordering rows never detaches it. Prefilled from person_support by the
  // page for anyone already saved in the household.
  support: emptySupport(null),
  // The person's own phone, when the household already has it -- shown so a
  // family choosing them as a caregiver is not asked for it again.
  phone: '',
  // "Who is the caregiver?" (26 Oct 2026): memberKey() of another person on
  // this form, or '' for "not on this registration". The server links them
  // in person_caregivers after the save. caregiverPhone is asked only when
  // the chosen caregiver has no phone on file (lib/caregivers.js: a linked
  // caregiver must be reachable).
  caregiverKey: '',
  caregiverPhone: '',
};

// A person's identity on this form that survives removing or re-ordering
// rows: their saved id, or -- for someone new -- their name. The server
// resolves the same key against the saved registration (actions.js).
function memberKey(m) {
  if (m.personId) return `id:${m.personId}`;
  return `name:${(m.firstName || '').trim().toLowerCase()}|${(m.lastName || '').trim().toLowerCase()}`;
}

// Under 18 on the event's first day, as far as the date of birth says. A
// caregiver is an adult; someone with no date of birth yet is still offered.
function isMinor(dob, onDay) {
  if (!dob) return false;
  const [y, m, d] = dob.split('-').map(Number);
  const [ty, tm, td] = (onDay || todayInMorristown()).split('-').map(Number);
  let age = ty - y;
  if (tm < m || (tm === m && td < d)) age -= 1;
  return age < 18;
}

// "Who is the caregiver?" -- shown under "Will a caregiver be attending?" on
// yes (Lawrence, 26 Oct 2026: "caregiver (if attending) should be able to be
// linked here in registration... indicate to save and come back after they
// are registered"). Module level, never inside the wizard (CLAUDE.md).
function CaregiverPicker({ who, choices, value, onChange, phone, onPhone, idPrefix, duringEvent = 'during camp' }) {
  const chosen = choices.find((c) => c.key === value) ?? null;
  const pickId = `${idPrefix}caregiver-who`;
  const phoneId = `${idPrefix}caregiver-phone`;
  return (
    <div className="mt-3 rounded-sm border border-neutral-200 bg-neutral-50 p-3 text-sm">
      <label htmlFor={pickId} className="block font-semibold mb-1.5">
        Who is {who}&rsquo;s caregiver?
      </label>
      <select
        id={pickId}
        value={chosen ? chosen.key : ''}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-sm border border-neutral-300 bg-white px-3 py-2 sm:max-w-md"
      >
        <option value="">Not on this registration</option>
        {choices.map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </select>
      {chosen && chosen.phone && (
        <p className="mt-2 text-neutral-600">
          We&rsquo;ll link {chosen.first} as {who}&rsquo;s caregiver, so staff know who to reach
          {duringEvent} ({chosen.phone}).
        </p>
      )}
      {chosen && !chosen.phone && (
        <div className="mt-2">
          <label htmlFor={phoneId} className="block font-semibold mb-1">
            {chosen.first}&rsquo;s mobile phone
          </label>
          <input
            id={phoneId}
            type="tel"
            value={phone}
            onChange={(e) => onPhone(e.target.value)}
            onBlur={() => onPhone(formatPhone(phone))}
            className="w-full rounded-sm border border-neutral-300 bg-white px-3 py-2 sm:max-w-xs"
          />
          <p className={`mt-1 text-xs ${hasPhone(phone) ? 'text-neutral-500' : 'text-amber-800'}`}>
            A linked caregiver needs a phone number so staff can reach them {duringEvent}. Without one
            we&rsquo;ll save the registration and you can link {chosen.first} later on Manage
            household.
          </p>
        </div>
      )}
      {!chosen && (
        <p className="mt-2 text-neutral-700">
          {choices.length === 0
            ? 'Add the caregiver in “Who’s coming” (role: Caregiver) and they will appear here. '
            : 'Choose them here if they are coming with this registration. '}
          Only someone in your household can be linked. If they&rsquo;re registering later, save
          this registration now, then link them as {who}&rsquo;s caregiver from your dashboard,
          under <strong>Manage household</strong>. If the caregiver is outside your household (a
          support worker, or a friend registering on their own account), put their name and phone
          under <strong>Anything else about this registration?</strong> at the end, so staff know
          who to reach.
        </p>
      )}
    </div>
  );
}

// Shown once, when a family turns a permission OFF. Written to persuade
// honestly rather than to nag: it says what the cost actually is, and it says
// out loud that some families have good reason and will not be argued with.
// OK keeps the permission; Cancel turns it off.
const RECONSIDER = {
  mediaConsent: (who) =>
    `Photos are how we show people what camp is like. Most of what you see on the website and in print came from a week like this one.\n\n` +
    `If you uncheck this, we'll do our best not to feature ${who} in the photos we share. Some families have good reasons, and we'd rather know.\n\n` +
    `You can change your mind at any time. If anything worries you, email Larry at larry@luke14ministries.net.\n\n` +
    // "Would you be willing" rather than "would you like" -- they have just
    // told us what they'd like by unchecking; the question being asked is
    // whether they are willing to reconsider (wording flagged 24 Aug).
    `Would you be willing to leave photo permission on for ${who}?\n\n` +
    `OK = leave it on.  Cancel = turn it off.`,
  directoryConsent: (who) =>
    `The directory is how families find each other before and after camp. A lot of friendships have started there.\n\n` +
    `Your household appears as one entry with the adults' contact details. Children are never listed on their own.\n\n` +
    `If you leave ${who} out, other families can't reach you. Some families prefer to keep their details private. Would you be willing to stay listed?\n\n` +
    `OK = stay listed.  Cancel = leave us out.`,
};

const TSHIRT_SIZES = [
  'Youth S', 'Youth M', 'Youth L',
  'Adult S', 'Adult M', 'Adult L', 'Adult XL', 'Adult 2XL', 'Adult 3XL',
];

// Kept as a short list rather than free text: CampSite's free-text version
// produced answers like "My Friend" that cannot be counted or reported on.
const HEARD_ABOUT = [
  'A friend or family member',
  'Our church',
  'Another church',
  'Social media',
  'Web search',
  'A Luke 14 staff member or volunteer',
  "We've been before",
  'Other',
];

const money = (cents) =>
  `$${((cents ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 0 })}`;

// "the third", for the family discount's line under the running total.
const ordinalWord = (n) =>
  ({ 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth', 6: 'sixth' })[n] ?? `${n}th`;

const fmtWeek = (w) => {
  // startsOn / endsOn are ISO date strings (YYYY-MM-DD). Format without timezone
  // surprises by parsing the parts directly.
  const d = (s) => {
    const [y, m, day] = s.split('-').map(Number);
    return new Date(y, m - 1, day).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
  };
  return `${w.name} · ${d(w.startsOn)}–${d(w.endsOn)}`;
};

// Age on a given day, from two ISO date strings. Parsed by parts, like
// fmtWeek above, because `new Date('2019-06-12')` is UTC midnight and can
// read as the day before in a US timezone -- which would put a child born on
// the 1st a day the wrong side of their eighteenth birthday.
const ageOn = (dobISO, onISO) => {
  if (!dobISO) return null;
  const [by, bm, bd] = String(dobISO).split('-').map(Number);
  if (!by || !bm || !bd) return null;
  let y, m, d;
  if (onISO && String(onISO).includes('-')) {
    [y, m, d] = String(onISO).split('-').map(Number);
  } else {
    const t = new Date();
    [y, m, d] = [t.getFullYear(), t.getMonth() + 1, t.getDate()];
  }
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
};

const input = 'w-full rounded-sm border border-neutral-300 px-4 py-2.5';
const label = 'block font-semibold mb-1.5 mt-4 first:mt-0';

// ---- The form's starting values ------------------------------------------------
// Module-level so the open/folded state of the cards can be worked out from
// the same starting values the fields get (see `openCards` below).
const startFamily = (existing, defaultEmail) =>
  existing?.family ?? {
    contactFirst: '',
    contactLast: '',
    email: defaultEmail,
    phone: '',
    // The address is four fields, not one (24 Aug). It used to be a single
    // free-text box, which meant the whole thing landed in address_line1 and
    // the household's city/state/ZIP columns stayed empty -- unusable for a
    // mailing label and impossible to check for typos. Separate fields make
    // both possible.
    address: '',
    city: '',
    state: '',
    postalCode: '',
    church: '',
    heardAbout: '',
    heardAboutFrom: '',
  };
const startMembers = (existing) =>
  existing?.members?.length ? existing.members : [{ ...emptyMember }];
const startWeekIdx = (weeks, existing) => {
  const i = weeks.findIndex((w) => w.eventId === existing?.eventId);
  return i >= 0 ? i : 0;
};

const isNamed = (m) => Boolean(m.firstName.trim() && m.lastName.trim());
const personKey = (m) => `${m.firstName.trim()}|${m.lastName.trim()}`.toLowerCase();
const normName = (v) => (v || '').trim().toLowerCase().replace(/\s+/g, ' ');

// ---- Who is signed for, and how -------------------------------------------------
// Used by the Agreements card, its status chip and the submit, so all three
// read the same answer.
function signingFacts({ members, family, week, signedAlready, existing, capacityFor, signer = null }) {
  // A signature belongs to the registration it was given for, and therefore
  // to that EVENT. Reported 25 Aug: switching the event selection left the
  // "already signed" panel in place, so a signature given for Camp Celebrate
  // could roll onto the Adult Adventure Retreat without the words ever being
  // shown again.
  const signedEventId = signedAlready?.eventId ?? existing?.eventId ?? null;
  const signedThisEvent =
    Boolean(signedAlready?.signedAt) && signedEventId != null && week?.eventId === signedEventId;
  const named = members.filter(isNamed);
  const signedNames = new Set(signedThisEvent ? signedAlready?.people ?? [] : []);
  // Who still needs signing for: everyone named who is not already signed for
  // on this registration -- so a person added later is signed for then.
  const toSign = named.filter((m) => !signedNames.has(personKey(m)));
  const alreadySigned = signedThisEvent && toSign.length === 0;
  // Who is signing: the primary contact, or (signer.selfOnly) the signed-in
  // person who isn't the contact, signing only for themselves (14 Nov 2026).
  const signerFull = signer?.full ?? `${family.contactFirst} ${family.contactLast}`;
  const isSigner = (m) => normName(`${m.firstName} ${m.lastName}`) === normName(signerFull);
  // Who is a minor is decided per person, at the START OF CAMP, not today: a
  // seventeen-year-old who turns eighteen in June is an adult at camp in
  // July, and the release covers the week, not the day the form was filled
  // in. Testing, 25 Aug: a registration containing a seven-year-old recorded
  // its release as signed "for themselves", because the capacity defaulted to
  // 'self' and nobody had reason to change it -- so a minor's capacity is
  // settled, never asked. Derived, never stored: storing it would need an
  // effect to keep it honest as dates of birth are typed.
  const isMinor = (m) => {
    const a = ageOn(m.dob, week?.startsOn);
    return a !== null && a < 18;
  };
  const capacityOf = (m) =>
    isSigner(m) ? 'self' : isMinor(m) ? 'parent_guardian' : capacityFor[personKey(m)] ?? '';
  // Signing only for yourself: nobody else is signed for here, so nobody
  // else is asked about (agreementNeeds says who still needs the contact).
  const otherAdults = signer?.selfOnly ? [] : toSign.filter((m) => !isSigner(m) && !isMinor(m));
  const needsAffirmation = otherAdults.some((m) => capacityOf(m) === 'authorized_adult');
  const othersForContact = signer?.selfOnly ? toSign.filter((m) => !isSigner(m)) : [];
  return {
    named,
    signedNames,
    toSign,
    alreadySigned,
    isSigner,
    isMinor,
    capacityOf,
    otherAdults,
    needsAffirmation,
    othersForContact,
  };
}

// ---- What each card still needs (26 Oct 2026) -------------------------------------
// Lawrence: every card folds, and says whether it is missing anything. These
// helpers are THE rules the submit applies -- handleSubmit walks the same
// lists -- so a chip can never say "Complete" about a card the button will
// refuse. Each returns a list of { chip, message, confirm }:
//   chip     the few words after "Needs:" on the card's status chip
//   message  what the submit says when it refuses
//   confirm  set on the two SOFT asks (date of birth, sex): the submit asks
//            with this text and goes ahead on OK, instead of refusing.
// The validators underneath are the shared ones (dobProblem, emailLooksValid,
// supportProblems); the server applies its own copies of the hard ones again.

// "Pip" for one person, "3 people" for more -- short enough for a chip.
const whoList = (names) => (names.length === 1 ? names[0] : `${names.length} people`);
const shownName = (m, i) =>
  m.firstName.trim() || m.lastName.trim()
    ? `${m.firstName} ${m.lastName}`.trim()
    : `Person ${i + 1}`;
const fullNames = (list) => list.map((m) => `${m.firstName} ${m.lastName}`.trim()).join(', ');

// `words` (eventWords, 8 Dec 2026): camp words for a camp week, retreat words
// for the retreat. A retreat registrant read "Please choose a camp week".
const CAMP_WORDS = eventWords([]);
function sessionNeeds({ week, words = CAMP_WORDS }) {
  if (week?.eventId && week?.optionId) return [];
  return [{ chip: 'a session', message: words.chooseMessage }];
}

function familyNeeds({ family, words = CAMP_WORDS }) {
  const out = [];
  // The card said "Complete ✓" with no phone or address (Lawrence, 4 Nov
  // 2026), while every field but Home church reads as required. Who to call
  // and write to are HARD; the mailing address is a SOFT ask, like date of
  // birth: staff and the paper newsletter use it, but a family without one
  // to hand can still register.
  const missing = [];
  if (!family.contactFirst?.trim() || !family.contactLast?.trim()) missing.push('the primary contact’s name');
  if (!family.email?.trim()) missing.push('an email address');
  if (!family.phone?.trim()) missing.push('a phone number');
  if (missing.length > 0) {
    out.push({
      chip: missing.join(', '),
      message: `Please add ${missing.join(', ')} in “Your family or group”. That is how ${words.staff} reach you.`,
    });
  }
  // A malformed email is worth catching here rather than after a
  // confirmation silently fails to arrive (asked for 25 Aug). Loose on
  // purpose -- see emailLooksValid.
  if (family.email && !emailLooksValid(family.email)) {
    out.push({
      chip: 'an email address that looks right',
      message: `That email address doesn't look right: "${family.email}". Please check it in "Your family or group". Your confirmation goes there.`,
    });
  }
  if (!family.address?.trim() || !family.city?.trim() || !family.state?.trim() || !family.postalCode?.trim()) {
    out.push({
      chip: 'a mailing address',
      confirm:
        `No full mailing address entered (street, city, state and ZIP).\n\n${words.Staff} use it for anything sent by mail. Save anyway?`,
    });
  }
  return out;
}

function peopleNeeds({ members, week, words = CAMP_WORDS }) {
  const out = [];
  // Each adult's email for the background check (13-14 Nov 2026). An address
  // that isn't one is HARD. A missing or shared one is SOFT (Lawrence, 14 Nov
  // 2026): asked once at submit, then allowed, so a family with concerns can
  // register and talk it over; staff see the person can't be sent a
  // background check invite until an email is added.
  const emailProblems = ownEmailProblems(members, week?.startsOn);
  for (const p of emailProblems.filter((x) => x.kind === 'invalid')) {
    out.push({ chip: `a complete email for ${p.name.split(' ')[0]}`, message: ownEmailMessage(p) });
  }
  const soft = emailProblems.filter((x) => x.kind !== 'invalid');
  if (soft.length > 0) {
    const names = soft.map((p) => p.name);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    out.push({
      chip: `an email for ${whoList(soft.map((p) => p.name.split(' ')[0]))}`,
      confirm:
        `A background check is required for nearly every adult ${words.comingTo}. ${list} ${names.length === 1 ? 'doesn’t have' : 'don’t have'} an email address of ${names.length === 1 ? 'their' : 'their'} own here, so ${words.staff} can’t send the background check yet.\n\n` +
        'If you have concerns, you can submit now and email info@luke14ministries.net to talk it over or ask about a waiver. Otherwise, press Cancel and add the email in “Who’s coming”.\n\nSubmit without it?',
    });
  }
  const named = members.filter(isNamed);
  // HARD: someone on the form twice (alpha feedback, 12 Nov 2026). The second
  // card was an empty copy, so the chip kept asking for a role the card on
  // screen already had. lib/wizardPeople.js says how "the same person" is told.
  const twice = duplicatePeople(members);
  if (twice.length > 0) {
    out.push({
      chip: `${whoList(twice.map((g) => g.name))} listed twice`,
      message: `${twice[0].name} is listed twice in “Who's coming”. Remove the extra card (the one without their answers).`,
    });
  }
  // HARD: a row with only a first name (or only a last name) was left out of
  // the save without a word, and the success card then named only the people
  // who were saved (alpha feedback, 11 Nov 2026: a son typed in "Who's coming"
  // never reached the registration). Say so before submitting.
  const halfNamed = members
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => Boolean(m.firstName.trim()) !== Boolean(m.lastName.trim()));
  if (halfNamed.length > 0) {
    const { m, i } = halfNamed[0];
    out.push({
      chip: `a first and last name for ${whoList(halfNamed.map((x) => shownName(x.m, x.i)))}`,
      message: `${shownName(m, i)}: please give both a first and a last name in “Who's coming”, or remove the row. Someone with only one name can't be saved.`,
    });
  }
  // 0094: a two-digit year typed into a date box. The server refuses it too
  // (every row, named or not), in the same words.
  const badDob = members
    .map((m, i) => ({ m, i, bad: dobProblem(m.dob) }))
    .filter((x) => x.bad);
  if (badDob.length > 0) {
    out.push({
      chip: `a real date of birth for ${whoList(badDob.map((x) => x.m.firstName.trim() || shownName(x.m, x.i)))}`,
      message: `${shownName(badDob[0].m, badDob[0].i)}: ${badDob[0].bad} In “Who's coming”.`,
    });
  }
  // HARD requirement: role. DOB and sex below are soft confirms, but a
  // missing role has no sensible fallback -- fees, rosters, and volunteer
  // review all key off it. One role per person per event (0086): the
  // dropdown offers one, and the database refuses a second.
  const missingRole = named.filter((m) => !m.role);
  if (missingRole.length > 0) {
    out.push({
      chip: `a role for ${whoList(missingRole.map((m) => m.firstName.trim()))}`,
      message: `Please choose a role for ${fullNames(missingRole)} in “Who's coming”.`,
    });
  }
  // Soft requirement: date of birth. It is one of the ways family members
  // are told apart, so warn (but do not block) when it is missing.
  const missingDob = named.filter((m) => !m.dob);
  if (missingDob.length > 0) {
    out.push({
      chip: `a date of birth for ${whoList(missingDob.map((m) => m.firstName.trim()))}`,
      confirm: `No date of birth entered for ${fullNames(missingDob)}.\n\nBirth dates help us tell family members apart, and help ${words.leadersAt} plan the right activities and accommodations. Save anyway?`,
    });
  }
  // Same soft requirement for sex: program leaders use it for volunteer
  // pairing, adult programming, and rooming assignments.
  const missingSex = named.filter((m) => !m.sex);
  if (missingSex.length > 0) {
    out.push({
      chip: `sex for ${whoList(missingSex.map((m) => m.firstName.trim()))}`,
      confirm: `Sex not selected for ${fullNames(missingSex)}.\n\n${words.Leaders} use it for room assignments, volunteer pairing and program planning. Save anyway?`,
    });
  }
  return out;
}

// Where one person's support and medical details stand on this form
// (Lawrence, 11 Nov 2026: the medical step was easy to miss). 'done': nothing
// supportProblems() asks for is missing and there is an emergency contact (the
// dashboard counts the contact too); 'empty': nothing typed yet; otherwise
// 'started'. Everyone named gets a details block (campers the full version),
// so everyone named has a state.
const DETAIL_META = new Set(['showAll', 'emergencyCopied']);
function detailsState(m) {
  const sup = m.support ?? {};
  const problems = supportProblems(sup, { isCamper: m.role === 'Camper with disability' });
  const contact = (sup.emergency_contact_name ?? '').trim() && (sup.emergency_contact_phone ?? '').trim();
  if (problems.length === 0 && contact) return 'done';
  const typed = Object.entries(sup).some(([k, v]) => {
    if (DETAIL_META.has(k)) return false;
    // A contact copied from someone else on the form is not this person's own work.
    if (sup.emergencyCopied && k.startsWith('emergency_contact_')) return false;
    if (typeof v === 'string') return v.trim() !== '';
    if (Array.isArray(v)) return v.length > 0;
    return v === true || v === false;
  });
  return typed ? 'started' : 'empty';
}
const DETAILS_WORDS = {
  done: 'Medical details: done ✓',
  started: 'Medical details: not finished ↓',
  empty: 'Medical details: not started ↓',
};

function supportNeeds({ members }) {
  // HARD requirement (16 Oct 2026): a camper's support and medical details,
  // and the detail behind any "yes" for everyone. Same rule as the
  // dashboard form; the server applies it again.
  const lacking = members
    .filter(isNamed)
    .map((m) => ({
      m,
      problems: supportProblems(m.support ?? {}, { isCamper: m.role === 'Camper with disability' }),
    }))
    .filter((x) => x.problems.length > 0);
  if (lacking.length === 0) return [];
  const first = lacking[0];
  return [
    {
      chip: `support and medical details for ${whoList(lacking.map((x) => x.m.firstName.trim()))}`,
      message: `Still needed for ${first.m.firstName.trim()}, in “Support and medical details”: ${first.problems.join('; ')}.`,
      // Which person's block the error box's button opens.
      personIndex: members.indexOf(first.m),
      personName: (first.m.preferredName || '').trim() || first.m.firstName.trim(),
    },
  ];
}

function agreementNeeds({ agreements, agreed, signerName, affirmOthers, family, facts, signer = null }) {
  // HARD requirement: the agreements. These are conditions of attending, not
  // preferences -- so unlike the two permissions, an unanswered one stops the
  // submit rather than saving as null.
  if (facts.alreadySigned || agreements.length === 0) return [];
  const out = [];
  const unchecked = agreements.filter((a) => !agreed.has(a.key));
  if (unchecked.length > 0) {
    out.push({
      chip: `${unchecked.length} ${unchecked.length === 1 ? 'agreement' : 'agreements'} checked`,
      message: `Please read and agree to ${unchecked.map((a) => a.title).join(', ')} in the “Agreements” card.`,
    });
  }
  if (!signerName.trim()) {
    out.push({
      chip: 'your typed signature',
      message: 'Please type your full name as your signature at the bottom of the “Agreements” card.',
    });
  }
  const undecided = facts.otherAdults.filter((m) => !facts.capacityOf(m));
  if (undecided.length > 0) {
    out.push({
      chip: `how you are signing for ${whoList(undecided.map((m) => m.firstName.trim()))}`,
      message: `Please say how you're signing for ${undecided
        .map((m) => m.firstName.trim())
        .join(', ')} in the “Agreements” card.`,
    });
  }
  if (facts.needsAffirmation && !affirmOthers) {
    out.push({
      chip: 'the permission confirmation',
      message:
        'Please confirm, in the “Agreements” card, that the other adults you\'re signing for have given you permission.',
    });
  }
  // The signature must name the accountable adult filling in this form --
  // the primary contact from "Your family or group" above. Testing proved the
  // need: "Alberto Gonzales" signed for a family containing no such person. A
  // guardian with a different name corrects the contact fields, which sit
  // one card up and are theirs to edit.
  if (signer?.selfOnly) {
    // The signed-in person isn't the primary contact: they sign for
    // themselves, in their own name, and only for themselves (14 Nov 2026).
    if (signerName.trim() && normName(signerName) !== normName(signer.full)) {
      out.push({
        chip: 'a signature in your own name',
        message: `Sign with your own name, "${signer.full}", as on your account.`,
      });
    }
    if (facts.othersForContact.length > 0) {
      const contact = family.contactFirst.trim() || 'the primary contact';
      out.push({
        chip: 'only yourself to sign for',
        message: `You can sign only for yourself. ${whoList(
          facts.othersForContact.map((m) => m.firstName.trim())
        )} need${facts.othersForContact.length === 1 ? 's' : ''} ${contact}'s signature as the primary contact: ${contact} can add them from their own account, or you can make yourself the primary contact in "Your family or group".`,
      });
    }
    return out;
  }
  if (
    signerName.trim() &&
    normName(signerName) !== normName(`${family.contactFirst} ${family.contactLast}`)
  ) {
    out.push({
      chip: 'a signature matching the primary contact',
      message: `The signature must match the primary contact's name, "${family.contactFirst} ${family.contactLast}". If someone else is filling in this form, change the primary contact in "Your family or group" first, so the signature names the person responsible.`,
    });
  }
  return out;
}

// Every card's list, in card order. `notStarted` marks a card with nothing
// to fill in yet, which reads better than "Complete" over an empty card.
const CARD_KEYS = ['session', 'family', 'people', 'support', 'notes', 'agreements'];
// Each card's title, for the error box's "Go to ..." button.
const CARD_TITLE = {
  session: 'What you’re registering for',
  family: 'Your family or group',
  people: 'Who’s coming',
  support: 'Support and medical details',
  notes: 'Anything else about this registration?',
  agreements: 'Agreements',
};
function cardNeeds(s) {
  const facts = signingFacts(s);
  const named = s.members.filter(isNamed);
  return {
    facts,
    needs: {
      session: sessionNeeds(s),
      family: familyNeeds(s),
      people: peopleNeeds(s),
      support: supportNeeds(s),
      notes: [],
      agreements: agreementNeeds({ ...s, facts }),
    },
    notStarted: {
      people: named.length === 0,
      support: named.length === 0,
    },
  };
}

// What the chip says. `optional` is the notes card: nothing is ever needed
// there, so an empty one says so rather than claiming to be complete.
function cardStatus(items, { notStarted = false, optional = false, filled = false } = {}) {
  if (items.length > 0) {
    const words = items.slice(0, 2).map((x) => x.chip).join(', ');
    const more = items.length > 2 ? ` and ${items.length - 2} more` : '';
    return { tone: 'need', text: `Needs: ${words}${more}` };
  }
  if (notStarted) return { tone: 'idle', text: 'Not started' };
  if (optional && !filled) return { tone: 'idle', text: 'Optional' };
  return { tone: 'done', text: 'Complete ✓' };
}

// The dashboard's pill colours (SupportDetailsCard).
const CHIP_TONE = {
  done: 'bg-green-100 text-green-800',
  need: 'bg-amber-100 text-amber-800',
  idle: 'bg-neutral-100 text-neutral-600',
};

// A numbered card whose header is a real <button>: Enter and Space toggle it,
// and aria-expanded / aria-controls tell a screen reader what it does. The
// body is HIDDEN when folded, never unmounted, so typed answers, chosen
// files and focus all survive folding (Lawrence, 26 Oct 2026).
function Card({ id, n, title, subtitle, open, onToggle, status, children }) {
  const headId = `card-${id}-head`;
  const bodyId = `card-${id}-body`;
  return (
    <section className="scroll-mt-16 rounded-lg border border-neutral-200 shadow-xs bg-white">
      <h2 className="text-xl font-bold">
        <button
          type="button"
          id={headId}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          className={`flex w-full items-start gap-3 rounded-lg px-6 pt-6 sm:px-8 sm:pt-8 text-left scroll-mt-16 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand ${
            open ? 'pb-2' : 'pb-6 sm:pb-8'
          }`}
        >
          <FoldArrow open={open} className="mt-2" />
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand text-white text-sm font-bold">
            {n}
          </span>
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
            <span>{title}</span>
            {status && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold sm:ml-auto ${CHIP_TONE[status.tone]}`}
              >
                {status.text}
              </span>
            )}
          </span>
        </button>
      </h2>
      <div
        id={bodyId}
        role="region"
        aria-labelledby={headId}
        hidden={!open}
        className="px-6 pb-6 sm:px-8 sm:pb-8"
      >
        {subtitle && <p className="text-sm text-neutral-600 mb-4 ml-10">{subtitle}</p>}
        <div className={subtitle ? '' : 'mt-2'}>{children}</div>
      </div>
    </section>
  );
}

// `existing` (from the server page) prefills the whole form when this account
// already has a registration -- so "Edit Registration" opens the saved answers,
// not a blank form. isUpdate flips the wording from Submit to Update.
export default function FamilyWizard({
  weeks,
  defaultEmail = '',
  existing = null,
  askHeardAbout = false,
  agreements = [],
  signedAlready = null,
  // Everyone already saved in this household, whether or not they have ever
  // registered. Offered as one-click adds so a family keeps its roster once
  // and picks from it, rather than retyping the same children every year.
  householdPeople = [],
  // The household's primary contact (households.primary_contact_person_id),
  // so "I'm coming too" knows their card by who it is, not only by name.
  contactPersonId = null,
  // The signed-in login when it isn't the primary contact (page.jsx; 14 Nov
  // 2026): { personId, firstName, lastName, email }. null otherwise.
  selfLogin = null,
  // Weeks this household already has a registration for. Used only to warn:
  // starting a NEW registration no longer inherits another week's people
  // (25 Aug), so the family needs telling when the week they just picked is
  // one they are already on.
  existingEvents = [],
}) {
  const isUpdate = existing?.isUpdate === true;
  // A signature is evidence with a date on it. If this household already
  // signed for this registration, the original stands and we do not ask again
  // -- we show what was signed and when, and offer a copy.


  const [family, setFamily] = useState(() => startFamily(existing, defaultEmail));
  const [members, setMembers] = useState(() => startMembers(existing));
  const [weekIdx, setWeekIdx] = useState(() => startWeekIdx(weeks, existing));
  const [notes, setNotes] = useState(existing?.notes ?? '');
  // Which cards are open. A NEW registration opens every card -- it is read
  // top to bottom. EDITING a saved one opens only the cards that still need
  // something, worked out once from the saved answers (never re-folded as the
  // family types: a card snapping shut under the cursor would lose their
  // place). Lawrence, 26 Oct 2026.
  const [openCards, setOpenCards] = useState(() => {
    if (!isUpdate) return Object.fromEntries(CARD_KEYS.map((k) => [k, true]));
    const startWeek = weeks[startWeekIdx(weeks, existing)] ?? weeks[0];
    const { needs } = cardNeeds({
      week: startWeek,
      words: eventWords(startWeek ? [startWeek.eventType] : []),
      family: startFamily(existing, defaultEmail),
      members: startMembers(existing),
      agreements,
      agreed: new Set(),
      signerName: '',
      affirmOthers: false,
      capacityFor: {},
      signedAlready,
      existing,
    });
    return Object.fromEntries(CARD_KEYS.map((k) => [k, needs[k].length > 0]));
  });
  const [agreed, setAgreed] = useState(() => new Set());
  const [signerName, setSignerName] = useState('');
  // Replaced the capacity radio (25 Aug). "Myself and my household" versus
  // "adults I am the legal guardian for" was still not clear to the person
  // signing -- twice rewritten and twice reported -- and the reason is that it
  // asked for a legal category when what the release needs is a plain claim
  // about THESE people. Lawrence's wording: the signature covers everyone
  // listed above, and the signer states they are able to give it.
  // Per-person signing (Lawrence, 30 Sep 2026). The signer signs for
  // themselves; for minors as their parent or guardian; and for each other
  // adult either as their legal guardian or with that adult's permission --
  // which the signer must affirm. Keyed by "first|last", lower case.
  const [capacityFor, setCapacityFor] = useState(() => ({}));
  const [affirmOthers, setAffirmOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  const week = weeks[weekIdx] ?? weeks[0];
  // "week" when every choice is a camp week, as the register page says
  // (23 Nov 2026); "session" for anything else.
  const unit = weeks.length > 0 && weeks.every((w) => isWeekName(w.name)) ? 'week' : 'session';
  // Camp or retreat words for the event on screen (8 Dec 2026), the way the
  // emails pick them (theEvent() in lib/reminders/templates.js). A retreat
  // registrant read "coming to camp" and "choose a camp week".
  const words = eventWords(week ? [week.eventType] : weeks.map((w) => w.eventType));

  // The capacity a signature is given in is only a QUESTION when the answer
  // is not already on the form. Testing, 25 Aug: a registration containing a
  // seven-year-old recorded its release as signed "for themselves", because
  // the capacity defaulted to 'self' and nobody had reason to change it.
  //
  // If anyone on this registration is under 18, the capacity is settled --
  // an adult signing a release covering a child is signing as their parent
  // or legal guardian, and the form should say so rather than offer a choice
  // it already knows the answer to.
  //
  // When everyone is an adult the choice is real, and specific to this
  // ministry: an adult signing for themselves, or an adult signing for other
  // ADULTS in their legal guardianship, which is an ordinary situation here.
  //
  // Measured at the START OF CAMP, not today: a seventeen-year-old who turns
  // eighteen in June is an adult at camp in July, and the release covers the
  // week, not the day the form was filled in.
  // (Who is a minor is now decided per person -- isMinor() in signingFacts().)
  // Derived, never stored: storing it would need an effect to keep it honest
  // as dates of birth are typed, and an effect that rewrites the user's answer
  // is how a form starts arguing with the person filling it in.
  // One value now, because there is one claim: this signature covers everyone
  // on this registration. Whether that includes children is a fact of the
  // list, not a separate question.


  // Already registered for the week on screen, and this is not that
  // registration being edited? Say so, with the way in. Silence here is how a
  // family ends up with two half-built registrations for the same week.
  const alreadyRegisteredHere =
    !isUpdate && week?.eventId
      ? existingEvents.find((e) => e.eventId === week.eventId) ?? null
      : null;

  // Who signs: the primary contact, unless the signed-in login isn't the
  // contact (selfLogin) and the contact is still someone else; then they sign
  // for themselves, in the name on their account (14 Nov 2026).
  const asOther = Boolean(selfLogin) && selfLogin.isContact === false;
  const loginFull = asOther ? `${selfLogin.firstName} ${selfLogin.lastName}`.trim() : '';
  const signer =
    asOther && loginFull && normName(loginFull) !== normName(`${family.contactFirst} ${family.contactLast}`)
      ? { full: loginFull, selfOnly: true }
      : null;

  // Who is signed for and how (signingFacts), and what each card still
  // needs -- worked out on every render from the same rules the submit uses.
  const { facts, needs, notStarted } = cardNeeds({
    week,
    words,
    family,
    members,
    agreements,
    agreed,
    signerName,
    affirmOthers,
    capacityFor,
    signedAlready,
    existing,
    signer,
  });
  const {
    named,
    signedNames,
    toSign,
    alreadySigned,
    isSigner,
    isMinor,
    capacityOf,
    otherAdults,
    needsAffirmation,
    othersForContact,
  } = facts;
  // The cards on this page (Agreements only when the event has any), and
  // those that still need something.
  const shownCards = CARD_KEYS.filter((k) => k !== 'agreements' || agreements.length > 0);
  const needing = shownCards.filter((k) => needs[k].length > 0);
  // How many things the bar says are left (the phone row, 12 Nov 2026).
  const thingsLeft = needing.reduce((n, k) => n + needs[k].length, 0);
  // Support details with nothing required (no camper) and nothing answered
  // read "Optional", not "Complete ✓" (Lawrence, 4 Nov 2026: complete before
  // anything is entered). A camper's required boxes still say "Needs: ...".
  const supportFilled = members.filter(isNamed).some((m) =>
    Object.entries(m.support ?? {}).some(([key, v]) =>
      key === 'buddy_required'
        ? false
        : Array.isArray(v)
          ? v.length > 0
          : typeof v === 'boolean' || String(v ?? '').trim() !== ''
    )
  );
  const statusOf = (k) =>
    cardStatus(needs[k], {
      notStarted: notStarted[k],
      optional: k === 'notes' || k === 'support',
      filled: k === 'notes' ? notes.trim() !== '' : k === 'support' ? supportFilled : false,
    });
  const toggleCard = (k) => () => setOpenCards((o) => ({ ...o, [k]: !o[k] }));
  const setAllCards = (on) => setOpenCards(Object.fromEntries(CARD_KEYS.map((k) => [k, on])));
  // Open every card that needs something and take the family to the first
  // one (or to `focusKey`, the card a refusal is about). Focus goes to the
  // card's header button, so a keyboard or screen-reader user lands there too.
  // The card (and, for support details, the person) a refusal is about.
  const [errorAt, setErrorAt] = useState(null);
  // The bottom bar on a phone (alpha feedback, 12 Nov 2026: with the keyboard
  // open it filled everything between the field and the keyboard). Below sm
  // it is one short row, its "things left" list folded behind a toggle, and
  // it steps aside while a text box, list or dropdown has focus.
  const [typing, setTyping] = useState(false);
  const [barListOpen, setBarListOpen] = useState(false);
  const isTypingField = (el) => {
    if (!el || !el.tagName) return false;
    if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
    if (el.tagName !== 'INPUT') return false;
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(
      (el.type || 'text').toLowerCase()
    );
  };
  const onFormFocus = (e) => {
    if (isTypingField(e.target)) setTyping(true);
  };
  // Focus moving straight to another box keeps the bar away; anywhere else
  // (a button, a tap on the page) brings it back.
  const onFormBlur = (e) => {
    if (!isTypingField(e.relatedTarget)) setTyping(false);
  };
  // The refusal stays true to the form as it is now (Lawrence, 4 Nov 2026: it
  // still said "read and agree to" after every box was ticked). A refusal
  // about a card shows that card's CURRENT first problem, and goes once the
  // card is fixed; an error from the server shows as it came.
  const liveHard = errorAt ? (needs[errorAt.card] ?? []).find((x) => !x.confirm) ?? null : null;
  const shownError = errorAt ? liveHard?.message ?? '' : error;
  // The error box's button: open that card -- or that person's support
  // details -- and scroll to it, wherever the box happens to sit.
  function goToError() {
    if (!errorAt) return;
    if (errorAt.card === 'support' && errorAt.personIndex != null && errorAt.personIndex >= 0) {
      setOpenCards((o) => ({ ...o, support: true }));
      requestAnimationFrame(() => {
        const el = document.getElementById(`support-person-${errorAt.personIndex}`);
        if (!el) return;
        el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        el.focus({ preventScroll: true });
      });
      return;
    }
    showNeeding(errorAt.card);
  }
  // The "Medical details" link on a person in "Who's coming": open card 4 and
  // go to that person. A timer rather than requestAnimationFrame, which a
  // background tab never runs.
  function goToDetails(i) {
    setOpenCards((o) => ({ ...o, support: true }));
    setTimeout(() => {
      const el = document.getElementById(`support-person-${i}`);
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.focus({ preventScroll: true });
    }, 0);
  }
  function showNeeding(focusKey = needing[0]) {
    setOpenCards((o) => {
      const next = { ...o };
      for (const k of needing) next[k] = true;
      if (focusKey) next[focusKey] = true;
      return next;
    });
    if (!focusKey) return;
    requestAnimationFrame(() => {
      const el = document.getElementById(`card-${focusKey}-head`);
      if (!el) return;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
      el.focus({ preventScroll: true });
    });
  }
  // The words of each agreement for THIS event (v2 agreements carry {{event}}).
  const eventForText = week
    ? { name: week.name, starts_on: week.startsOn, ends_on: week.endsOn }
    : null;
  const anyVolunteer = named.some((m) => m.role === 'Volunteer' || m.role === 'Volunteer child' || m.alsoVolunteering);
  const namedCount = named.length;
  // The total less the family discount (28 Dec 2026): a family registering
  // several people saw the full price times the number of people here and
  // learned of the discount only after paying. Same rule as the database's
  // recalc_family_discount(), through familyDiscountCents() in lib/payments.
  const familyDiscount = familyDiscountCents({
    feeCents: week?.feeCents ?? 0,
    people: namedCount,
    fromPerson: week?.familyDiscountFromPerson ?? null,
    amountCents: week?.familyDiscountCents ?? 0,
  });
  const familyDiscountEach = Math.min(week?.familyDiscountCents ?? 0, week?.feeCents ?? 0);
  const total = (week?.feeCents ?? 0) * namedCount - familyDiscount;

  // Functional updates throughout (12 Nov 2026): a setter that wrote back the
  // array from its own render could put back an older copy of the form.
  const setF = (k) => (e) => {
    const v = e.target.value;
    setFamily((f) => ({ ...f, [k]: v }));
  };
  // One person's support profile. Functional update, because the fields
  // component calls this many times between renders (a blur that tidies a
  // phone number right after the keystroke that typed it).
  //
  // The emergency contact carries across the household (Lawrence, 6 Nov
  // 2026: typing it again for the second and third person was a chore). A
  // change to an ORIGINAL contact (one typed or saved for that person) is
  // copied to everyone whose contact is empty, or still a copy of it; those
  // are marked emergencyCopied. Changing a copy makes it that person's own
  // and copies nothing back -- so two people who once shared a contact can
  // always be split (review, 6 Nov: without the mark they moved in lockstep).
  const setSupport = (i) => (updater) =>
    setMembers((prev) => {
      const before = prev[i]?.support ?? emptySupport(null);
      const after = updater(before);
      const changed = EMERGENCY_FIELDS.some((k) => (after[k] ?? '') !== (before[k] ?? ''));
      if (!changed) {
        return prev.map((m, j) => (j === i ? { ...m, support: after } : m));
      }
      const wasCopy = before.emergencyCopied === true;
      return prev.map((m, j) => {
        if (j === i) return { ...m, support: { ...after, emergencyCopied: false } };
        if (wasCopy) return m;
        const theirs = m.support ?? emptySupport(null);
        const empty = EMERGENCY_FIELDS.every((k) => !(theirs[k] ?? '').trim());
        const stillCopy =
          theirs.emergencyCopied === true &&
          EMERGENCY_FIELDS.every((k) => (theirs[k] ?? '') === (before[k] ?? ''));
        if (!empty && !stillCopy) return m;
        const copy = Object.fromEntries(EMERGENCY_FIELDS.map((k) => [k, after[k] ?? '']));
        return { ...m, support: { ...theirs, ...copy, emergencyCopied: true } };
      });
    });
  const setM = (i, k) => (e) => {
    const v = e.target.value;
    setMembers((prev) => prev.map((m, j) => (j === i ? { ...m, [k]: v } : m)));
  };

  // Permission checkboxes. Turning one ON is instant; turning one OFF asks
  // once, and takes no for an answer.
  // "I'm coming too": one tick adds the primary contact as an attendee.
  // Matching is by name against the contact fields, so the box reads as
  // checked when they are already listed (however that happened), and
  // unticking removes their row only while it is still otherwise empty --
  // once a t-shirt size or role has been chosen, removing quietly would
  // throw away real answers, so the row stays and the Remove button governs.
  //
  // Since 12 Nov 2026 the card is found by the saved person first, then by
  // name (selfRowIndex, lib/wizardPeople.js). Matching by name alone unticked
  // the box whenever the contact's name in "Your family" and the card's name
  // differed, and ticking it again added a second, empty card (alpha feedback:
  // "the role didn't stick").
  // A login that isn't the contact: their own card, by their person, the
  // isSelf mark, or their account's name.
  const selfIdx = asOther
    ? (() => {
        const byId = selfLogin.personId ? members.findIndex((m) => m.personId === selfLogin.personId) : -1;
        if (byId >= 0) return byId;
        const marked = members.findIndex((m) => m.isSelf === true);
        if (marked >= 0) return marked;
        return members.findIndex((m) => sameName(m, { firstName: selfLogin.firstName, lastName: selfLogin.lastName }));
      })()
    : selfRowIndex(members, family, contactPersonId);
  const selfIncluded = selfIdx >= 0;
  // The card "I'm coming too" last took off, so ticking it again puts back
  // their answers rather than an empty card.
  const removedSelf = useRef(null);

  function toggleSelf(e) {
    if (e.target.checked) {
      // Carry EVERYTHING the household already knows, not just the name.
      //
      // This used to copy firstName and lastName and nothing else, so ticking
      // "I'm coming too" left the person retyping their own date of birth and
      // sex -- facts already sitting in `people` and already handed to this
      // component as householdPeople. Reported 31 August, and it had been
      // noticed more than once before that, which is what a form asking for
      // something it already knows earns.
      //
      // Matched by name against the contact fields, the same way selfIncluded
      // matches. Spreading the household record is exactly what the
      // "Already in your household" buttons below do -- same shape, same
      // fields -- so the two ways of adding yourself now behave identically.
      // It also carries personId, which is what removes your own chip from
      // that list instead of offering to add you twice.
      if (selfIncluded) return;
      // Who "I" am: the primary contact, or the signed-in login that isn't.
      const asContact = asOther
        ? { firstName: selfLogin.firstName, lastName: selfLogin.lastName }
        : { firstName: family.contactFirst, lastName: family.contactLast };
      const myId = asOther ? selfLogin.personId : contactPersonId;
      const known =
        (myId && householdPeople.find((h) => h.personId === myId)) ||
        householdPeople.find((h) => sameName(h, asContact));
      const mark = asOther ? 'isSelf' : 'isContact';
      // Already on the form under the household record (a household chip, or
      // the contact's name changed since): never a second card.
      if (known && members.some((m) => m.personId === known.personId)) return;
      const self = removedSelf.current
        ? { ...removedSelf.current, [mark]: true }
        : withHouseholdContact(
            known
              ? { ...emptyMember, ...known }
              : {
                  ...emptyMember,
                  firstName: asContact.firstName.trim(),
                  lastName: asContact.lastName.trim(),
                },
            members
          );
      self[mark] = true;
      removedSelf.current = null;
      // Fill the first still-blank row rather than stacking a new card under
      // an untouched "Person 1".
      setMembers((prev) => {
        const blankIdx = prev.findIndex((m) => !m.firstName.trim() && !m.lastName.trim() && !m.personId);
        return blankIdx >= 0
          ? prev.map((m, j) => (j === blankIdx ? { ...m, ...self } : m))
          : [self, ...prev];
      });
    } else {
      const idx = selfIdx;
      if (idx === -1) return;
      const m = members[idx];
      const untouched = !m.role && !m.tshirt && !m.firstTime && !m.dob && !m.sex;
      // A row with real answers used to be kept SILENTLY -- the tick sprang
      // back and nothing said why, which reads as a broken checkbox (reported
      // 25 Aug). Refusing to throw away answers is still right; doing it
      // without a word was not. Ask, then honour the answer either way.
      if (!untouched) {
        const ok = window.confirm(
          `${m.firstName || 'This person'} already has answers filled in on this registration.\n\nTake them off this registration? Tick the box again to put them back with their answers.`
        );
        if (!ok) return;
      }
      removedSelf.current = m;
      setMembers((prev) => {
        const next = prev.filter((x) => x !== m);
        return next.length ? next : [{ ...emptyMember }];
      });
    }
  }

  const setConsent = (i, k) => (e) => {
    const on = e.target.checked;
    if (!on) {
      const who = members[i]?.firstName?.trim() || 'this person';
      if (!window.confirm(RECONSIDER[k](who))) {
        setMembers((prev) => prev.map((m, j) => (j === i ? { ...m, [k]: 'false' } : m)));
      }
      // Confirmed = they reconsidered and are keeping it on, so nothing to do.
      return;
    }
    setMembers((prev) => prev.map((m, j) => (j === i ? { ...m, [k]: 'true' } : m)));
  };

  async function handleSubmit() {
    // The same lists the cards' chips show, in card order. Any HARD problem
    // refuses the submit with that problem's words, opens every card that
    // needs something and takes the family to the card it is about. The two
    // SOFT ones (a missing date of birth or sex) are asked, not refused.
    for (const k of shownCards) {
      const hard = needs[k].find((x) => !x.confirm);
      if (hard) {
        setError(hard.message);
        setErrorAt({ card: k, personIndex: hard.personIndex ?? null, personName: hard.personName ?? '' });
        showNeeding(k);
        return;
      }
    }
    for (const k of shownCards) {
      for (const x of needs[k]) {
        if (x.confirm && !window.confirm(x.confirm)) {
          showNeeding(k);
          return;
        }
      }
    }
    setError('');
    setErrorAt(null);
    setBusy(true);
    try {
      const res = await submitFamilyRegistration({
        family,
        members,
        eventId: week.eventId,
        optionId: week.optionId,
        volunteerOptionId: week.volunteerOptionId ?? null,
        notes,
        isUpdate,
        agreements: alreadySigned
          ? null
          : {
              signerName: signerName.trim(),
              keys: agreements.map((a) => a.key),
              people: toSign.map((m) => ({
                firstName: m.firstName.trim(),
                lastName: m.lastName.trim(),
                capacity: capacityOf(m),
              })),
              affirmOtherAdults: needsAffirmation && affirmOthers,
            },
      });
      if (res?.ok) {
        setResult(res);
        // The success card replaces the form; bring the page back to the top,
        // where it and the "Back to dashboard" pill are.
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        setError(res?.error || 'Something went wrong. Please try again.');
        // The server's checks are copies of the ones above, so a refusal
        // usually names a card that already shows "Needs"; open those.
        if (needing.length > 0) showNeeding();
      }
    } catch (e) {
      console.error('submitFamilyRegistration:', e);
      setError('Something went wrong submitting your registration. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="rounded-lg border-2 border-brand bg-brand-light p-8 text-center">
        {/* A little celebration for a new registration (4 Nov 2026); not
            for an update. */}
        {!isUpdate && <Confetti />}
        <h2 className="text-2xl font-bold text-brand-dark">
          {isUpdate ? 'Registration updated' : 'Registration submitted'}
        </h2>
        <p className="mt-3 text-lg">
          {/* Names, not a count (Lawrence, 4 Nov 2026): "Information for
              Darlene LaPlue has been saved". A count only if the save kept a
              different number of people than the form named. */}
          Thank you! {(() => {
            const names = members.filter(isNamed).map((m) => `${m.firstName.trim()} ${m.lastName.trim()}`);
            const list =
              names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
            return names.length > 0 && names.length === result.saved
              ? `Information for ${list} has been saved for `
              : `Information for ${result.saved} ${result.saved === 1 ? 'person' : 'people'} has been saved for `;
          })()}
          <strong>{week?.name}</strong>.{' '}
          {isUpdate
            ? `${words.Staff} can see what changed and will follow up if anything needs attention.`
            : `${words.Staff} will review your registration and follow up.`}
        </p>
        {/* The required deposit (Larry, 24 Aug), asked for at the moment the
            family is most ready to hear it -- right after "you're in". Not a
            gate: the registration above is already saved either way. */}
        {/* Gated on whether anything has actually been PAID, not on whether
            this was an update (reported 25 Aug: editing an unpaid registration
            hid the deposit panel). "Update" and "already paid" are different
            facts, and only the second means the ask is finished. The server
            returns depositDue with the save; undefined errs toward asking. */}
        {result.supportError && (
          <p className="mt-4 rounded-sm border border-red-300 bg-red-50 px-4 py-3 text-left text-sm text-red-800">
            {result.supportError}
          </p>
        )}
        {result.contactEmailNotice && (
          <p className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
            {result.contactEmailNotice}
          </p>
        )}
        {result.emailNotice && (
          <p className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
            {result.emailNotice}
          </p>
        )}
        {result.caregiverNotice && (
          <p className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
            {result.caregiverNotice}
          </p>
        )}
        {result.signatureError && (
          <p className="mt-4 rounded-sm border border-red-300 bg-red-50 px-4 py-3 text-left text-sm text-red-800">
            {result.signatureError}
          </p>
        )}
        {/* The deposit is required for APPROVAL, not to submit (Lawrence,
            30 Sep 2026) -- unless the family asks for a full scholarship. */}
        {result.depositDue !== false && (
          <div className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-left text-amber-900">
            <p className="font-semibold">
              {/* The family's own figure, from the save. "$50" was a literal
                  here until 14 Oct 2026, so a family of five read "$50" and
                  then "$250.00 deposit due now" on the dashboard. */}
              {isUpdate ? 'Still outstanding: the ' : 'Next step: the '}
              {result.depositCents ? `$${Math.round(result.depositCents / 100)} ` : ''}
              deposit.
            </p>
            <p className="mt-1 text-sm">
              Your registration is saved. {words.Staff} approve it once the deposit
              ({`$${Math.round((result.depositPerPersonCents ?? 5000) / 100)}`} a person) arrives.
              You can pay it from &ldquo;Ways to pay&rdquo; on your dashboard in about a minute.
              The rest can be paid all at once, in parts, or with a payment plan, at no extra fee.
              If you&rsquo;re requesting a full scholarship, choose &ldquo;Ways to pay&rdquo; and
              request one instead, and staff will be in touch.{' '}
              {result.balanceDue ? (
                <>
                  The balance is due by{' '}
                  <strong>{formatDueDate(result.balanceDue)}</strong>.
                </>
              ) : (
                `${words.Staff} will be in touch about the balance due date.`
              )}
            </p>
          </div>
        )}
        {/* The middle state (Lawrence, 11 Nov 2026): the deposit is in, the
            rest is not, and nothing more must be chosen (requiresPaymentChoice
            is false), so it says when the rest is due and that a plan is an
            option, not a step. */}
        {result.depositDue === false && (result.paidCents ?? 0) > 0 && (result.balanceCents ?? 0) > 0 && (
          <div className="mt-4 rounded-sm border border-green-300 bg-green-50 px-4 py-3 text-left text-green-900">
            <p className="font-semibold">Your place is saved and your deposit is in.</p>
            <p className="mt-1 text-sm">
              Still to do: pay the rest
              {result.balanceDue ? (
                <>
                  {' '}by <strong>{formatDueDate(result.balanceDue)}</strong>
                </>
              ) : null}
              , or choose a payment plan, on{' '}
              <Link href={`/account/finish/${result.registrationId}/`} className="font-semibold underline">
                Ways to pay
              </Link>
              .
            </p>
          </div>
        )}
        {(() => {
          const missing = members.filter(isNamed).filter((m) => detailsState(m) !== 'done');
          if (missing.length === 0) return null;
          const idFor = (m) =>
            m.personId ||
            (result.people ?? []).find(
              (p) =>
                (p.firstName ?? '').toLowerCase() === m.firstName.trim().toLowerCase() &&
                (p.lastName ?? '').toLowerCase() === m.lastName.trim().toLowerCase()
            )?.personId;
          return (
            <div className="mt-4 rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900">
              <p className="font-semibold">Support and medical details still missing for:</p>
              <ul className="mt-1 space-y-0.5">
                {missing.map((m, i) => {
                  const id = idFor(m);
                  const name = `${m.firstName.trim()} ${m.lastName.trim()}`;
                  return (
                    <li key={i}>
                      {id ? (
                        <Link href={`/account/details/${id}/`} className="font-semibold underline">
                          {name}: add them now
                        </Link>
                      ) : (
                        <>{name}: open them from your dashboard</>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })()}
        {/* "Whenever suits" was too generous (flagged 24 Aug): camp staff
            need these to plan, and a form that arrives the week of camp is
            most of the way to useless. Whether they should GATE confirmation
            is a staff decision (Staff Questions §1); this wording is honest
            either way. */}
        {/* Since 16 Oct 2026 the details are saved WITH the registration; the
            one thing still asked for afterward is a photo of each person. */}
        <p className="mt-3 text-neutral-700">
          {/* Reworded 29 Oct 2026 (Lawrence). The {' '} keeps "details" and
              "for" apart: JSX drops the line break after a closing tag. */}
          <strong>Also {words.beforeEvent}:</strong> a photo of each person attending. It&rsquo;s a big
          help to staff in coordinating details at registration and {words.duringEvent}, and it is
          required for your registration to be approved. Open <em>Review support and medical details</em>{' '}
          for each person on your dashboard to add one, and to change anything you told us
          today.
        </p>
        {result.signed > 0 && (
          <p className="mt-3 text-neutral-700">
            Your signed agreements are saved.{' '}
            <Link href="/account/agreements/" className="text-brand underline font-semibold">
              View or print a copy
            </Link>{' '}
            any time.
          </p>
        )}
        {/* No dashboard button here (26 Oct 2026): the page's "Back to
            dashboard" pill is the one way back, and it is a full page load
            (BackLink hard) for the reason this button was -- a stale
            dashboard seconds after registering reads as lost data. */}
      </div>
    );
  }

  return (
    <div className="space-y-6" onFocus={onFormFocus} onBlur={onFormBlur}>
      {/* Editing a saved registration: the complete cards start folded, so
          what still needs doing is what shows. */}
      {isUpdate && (
        <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-sm text-neutral-600">
          <span>Complete cards are folded. Open any to change it.</span>
          <span className="flex items-center gap-2">
            <button
              type="button"
              className="text-brand underline font-semibold"
              onClick={() => setAllCards(true)}
            >
              Open all
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className="text-brand underline font-semibold"
              onClick={() => setAllCards(false)}
            >
              Close all
            </button>
          </span>
        </p>
      )}

      {/* 1 — what they're registering for. First, because it sets the price. */}
      <Card
        id="session"
        n={1}
        open={openCards.session}
        onToggle={toggleCard('session')}
        status={statusOf('session')}
        title="What you're registering for"
        subtitle={
          weeks.length === 1
            ? `One ${unit} is open for registration right now.`
            : `${weeks.length} ${unit}s. Choose the one your family or group is attending.`
        }
      >
        <div className="space-y-2">
          {weeks.map((w, i) => (
            <label
              key={w.optionId}
              className="flex items-center justify-between gap-3 rounded-sm border border-neutral-300 p-3 cursor-pointer has-checked:border-brand has-checked:bg-brand-light"
            >
              <span className="flex items-center gap-3">
                <input
                  type="radio"
                  name="week"
                  checked={weekIdx === i}
                  onChange={() => setWeekIdx(i)}
                />
                <span>
                  <span className="font-semibold">{fmtWeek(w)}</span>
                  {/* Staff's "full" switch on Setup (0184; 8 Dec 2026),
                      per week, so an open week beside it still reads open. */}
                  {w.full && (
                    <span className="block text-sm font-semibold text-amber-800">{FULL_NOTE}</span>
                  )}
                  {w.volunteerArrivesOn && (
                    <span className="block text-xs text-neutral-500">
                      Volunteers arrive {formatDueDateShort(w.volunteerArrivesOn)}, a day
                      early, for orientation.
                    </span>
                  )}
                </span>
              </span>
              <span className="text-sm text-neutral-600 shrink-0">
                {money(w.feeCents)}/person
              </span>
            </label>
          ))}
        </div>

        {/* Starting a new registration no longer inherits another week's
            people (25 Aug), which is right — but it means a family who is
            already on this week would otherwise see an empty form and build a
            second, half-finished registration beside the real one. */}
        {alreadyRegisteredHere && (
          <p className="mt-3 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2 text-sm">
            <span className="font-semibold">
              You already have a registration for this {unit}
            </span>{' '}
            ({alreadyRegisteredHere.people}{' '}
            {alreadyRegisteredHere.people === 1 ? 'person' : 'people'}). This form is blank
            because it starts a new one.{' '}
            <a
              href={`/register/family/?event=${alreadyRegisteredHere.eventId}`}
              className="font-semibold text-brand underline"
            >
              Open the one you already have
            </a>{' '}
            to add or change people on it.
          </p>
        )}
      </Card>

      {/* 2 — the family's own details. */}
      <Card
        id="family"
        n={2}
        open={openCards.family}
        onToggle={toggleCard('family')}
        status={statusOf('family')}
        title="Your family or group"
        subtitle={`We've filled in what we know from your account. The primary contact is who ${words.staff} will call or email about this registration. If that should be someone else, change the details below.`}
      >
        {/* Every box has an id its label points at, and the contact boxes say
            what they are (autoComplete), so a browser's autofill puts the
            account holder's own details HERE and nowhere else (alpha
            feedback, 11 Nov 2026: with no names or hints on any box, autofill
            had to guess, and a label click focused nothing). */}
        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className={label} htmlFor="fw-contact-first">Primary contact first name</label>
            <input
              id="fw-contact-first"
              name="contact-given-name"
              autoComplete="given-name"
              className={input}
              value={family.contactFirst}
              onChange={setF('contactFirst')}
            />
          </div>
          <div>
            <label className={label} htmlFor="fw-contact-last">Primary contact last name</label>
            <input
              id="fw-contact-last"
              name="contact-family-name"
              autoComplete="family-name"
              className={input}
              value={family.contactLast}
              onChange={setF('contactLast')}
            />
          </div>
        </div>
        {/* Said out loud because it is now true: naming a contact adds them to
            the household (0037). Before, the name went into the household's
            own name field and no such person existed anywhere -- which is how
            a household ended up called "Victoria" with only Lawrence in it. */}
        <p className="mt-1.5 text-sm text-neutral-500">
          The primary contact is added to your household, whether or not they&rsquo;re
          attending. You can change who it is later on Manage household.
        </p>
        <label className={label} htmlFor="fw-email">Email</label>
        <input
          id="fw-email"
          name="email"
          type="email"
          autoComplete="email"
          className={input}
          value={family.email}
          onChange={setF('email')}
        />
        <label className={label} htmlFor="fw-phone">Phone</label>
        <input
          id="fw-phone"
          name="tel"
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          className={input}
          value={family.phone}
          onChange={setF('phone')}
          onBlur={() => setFamily((f) => ({ ...f, phone: formatPhone(f.phone) }))}
        />
        {/* Street / city / state / ZIP as four fields. The checks are all
            free and local: a state DROPDOWN (the commonest bad value becomes
            impossible), a ZIP tidied to 5 or ZIP+4 with a gentle hint if it
            is neither, and city case repaired only when it is all-caps or
            all-lower (so "McMinnville" is never "corrected"). No address
            lookup service is called -- see the Staff Questions log for why
            that is a deliberate choice and what it would take to add one. */}
        <label className={label} htmlFor="fw-address">Street address</label>
        <input
          id="fw-address"
          name="address-line1"
          autoComplete="address-line1"
          className={input}
          value={family.address}
          onChange={setF('address')}
          placeholder="123 Main St, Apt 4"
        />
        <div className="grid sm:grid-cols-[2fr_1fr_1fr] gap-4">
          <div>
            <label className={label} htmlFor="fw-city">City</label>
            <input
              id="fw-city"
              name="address-level2"
              autoComplete="address-level2"
              className={input}
              value={family.city}
              onChange={setF('city')}
              onBlur={() => setFamily((f) => ({ ...f, city: tidyCity(f.city) }))}
            />
          </div>
          <div>
            <label className={label} htmlFor="fw-state">State</label>
            <select
              id="fw-state"
              name="address-level1"
              autoComplete="address-level1"
              className={input}
              value={family.state}
              onChange={setF('state')}
            >
              <option value="">—</option>
              {US_STATES.map(([code, name]) => (
                <option key={code} value={code} title={name}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="fw-zip">ZIP</label>
            <input
              id="fw-zip"
              name="postal-code"
              autoComplete="postal-code"
              className={input}
              value={family.postalCode}
              onChange={setF('postalCode')}
              onBlur={() => setFamily((f) => ({ ...f, postalCode: formatZip(f.postalCode) }))}
              inputMode="numeric"
              placeholder="37814"
            />
            {!zipLooksValid(family.postalCode) && (
              <p className="mt-1 text-xs text-amber-700">
                A ZIP code is five digits, or nine like 37814-1234.
              </p>
            )}
          </div>
        </div>
        <label className={label} htmlFor="fw-church">Home church (optional)</label>
        <input id="fw-church" className={input} value={family.church} onChange={setF('church')} />

        {/* Asked once per family, never again -- the server only sends
            askHeardAbout when this household has no answer on file. */}
        {askHeardAbout && (
          <>
            <label className={label}>How did you hear about Luke 14 Ministries?</label>
            <select className={input} value={family.heardAbout} onChange={setF('heardAbout')}>
              <option value="">Choose…</option>
              {HEARD_ABOUT.map((h) => (
                <option key={h}>{h}</option>
              ))}
            </select>
            {family.heardAbout && (
              <>
                <label className={label}>
                  Who told you about us? (optional)
                </label>
                <input
                  className={input}
                  value={family.heardAboutFrom}
                  onChange={setF('heardAboutFrom')}
                  placeholder="e.g. a friend’s name, or your church"
                />
              </>
            )}
          </>
        )}
      </Card>

      {/* 3 — the people. */}
      <Card
        id="people"
        n={3}
        open={openCards.people}
        onToggle={toggleCard('people')}
        status={statusOf('people')}
        title="Who's coming"
        subtitle="Everyone attending, including you if you're coming. Each person gets their own place and fee."
      >
        <div className="space-y-6">
          {/* Said ONCE, at the top, rather than in small grey type under every
              person (reported 25 Aug). It is the most important thing on this
              card that is not a field: what this form does NOT ask for, and
              where the rest gets asked. */}
          <div className="rounded-sm border border-brand/30 bg-brand-light/60 px-4 py-3 text-sm">
            <p className="font-semibold text-brand-dark">
              Names and roles here; support and medical details below.
            </p>
            <p className="mt-1 text-neutral-700">
              Once you&rsquo;ve named a person, their questions (allergies, medications, what
              helps on a hard day, an emergency contact) appear in{' '}
              <em>Support and medical details</em> (section 4). For a camper, those are required
              before you {isUpdate ? 'update' : 'submit'}.
            </p>
          </div>

          {/* Every adult's background check, said plainly before anyone is
              named (the board, 14 Nov 2026; Lawrence's points: the safety
              policy, an email for each adult, VolunteerBadge's secure link,
              and who to ask). */}
          <div className="rounded-sm border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
            <p className="font-semibold">A background check for every adult</p>
            <p className="mt-1">
              For everyone&rsquo;s safety, Luke 14 does a background check on every adult (18 or
              older) {words.comingTo}: volunteers, family members and campers. Each adult needs an email
              address below. Our background check provider, VolunteerBadge, will email them a link to
              its secure site, where they give permission and fill in their details. We never see
              Social Security numbers.
            </p>
            <p className="mt-1">
              Questions or concerns? Email{' '}
              <a href="mailto:info@luke14ministries.net" className="font-semibold underline">
                info@luke14ministries.net
              </a>
              . You can still {isUpdate ? 'update' : 'submit'} without an adult&rsquo;s email and talk it over
              with us afterward.
            </p>
          </div>

          {/* One tick instead of retyping the name from the card above.
              Requested in testing (24 Aug): the primary contact is usually
              attending, and typing your own name twice on one form is the
              kind of small silliness people notice. */}
          <label className="flex items-center gap-3 rounded-sm border border-dashed border-neutral-300 bg-neutral-50 px-4 py-3 cursor-pointer">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={selfIncluded}
              onChange={toggleSelf}
            />
            <span className="text-sm">
              <span className="font-semibold">I&rsquo;m coming too.</span> Adds{' '}
              {asOther
                ? selfLogin.firstName.trim() || 'you'
                : family.contactFirst.trim() || 'the primary contact'}{' '}
              to the people attending.
            </span>
          </label>
          {members.map((m, i) => (
            <div key={i} className="rounded-sm border border-neutral-200 p-4">
              <div className="flex justify-between items-center">
                <h3 className="font-bold">
                  {m.firstName.trim() || m.lastName.trim()
                    ? `${m.firstName} ${m.lastName}`.trim()
                    : `Person ${i + 1}`}
                </h3>
                {members.length > 1 && (
                  <button
                    type="button"
                    className="text-red-600 text-sm underline"
                    onClick={() => setMembers((prev) => prev.filter((_, j) => j !== i))}
                  >
                    Remove
                  </button>
                )}
              </div>
              {isNamed(m) && (() => {
                const state = detailsState(m);
                return (
                  <button
                    type="button"
                    onClick={() => goToDetails(i)}
                    className={`mt-1 text-sm underline ${state === 'done' ? 'text-green-700' : 'font-semibold text-amber-800'}`}
                  >
                    {DETAILS_WORDS[state]}
                  </button>
                );
              })()}
              <div className="grid sm:grid-cols-2 gap-4 mt-2">
                <div>
                  <label className={label} htmlFor={`fw-p${i}-first`}>First name</label>
                  <input
                    id={`fw-p${i}-first`}
                    name={`person-${i}-first`}
                    autoComplete="off"
                    className={input}
                    value={m.firstName}
                    onChange={setM(i, 'firstName')}
                  />
                </div>
                <div>
                  <label className={label} htmlFor={`fw-p${i}-last`}>Last name</label>
                  <input
                    id={`fw-p${i}-last`}
                    name={`person-${i}-last`}
                    autoComplete="off"
                    className={input}
                    value={m.lastName}
                    onChange={setM(i, 'lastName')}
                  />
                </div>
              </div>
              {/* items-end (29 Oct 2026, Lawrence): when the nametag label
                  wraps to two lines, all three boxes drop together and stay
                  in one row. */}
              <div className="grid sm:grid-cols-3 sm:items-end gap-4">
                <div>
                  <label className={label} htmlFor={`fw-p${i}-dob`}>Date of birth</label>
                  <input
                    id={`fw-p${i}-dob`}
                    name={`person-${i}-dob`}
                    autoComplete="off"
                    type="date"
                    className={input}
                    value={m.dob}
                    onChange={setM(i, 'dob')}
                    min="1900-01-01"
                    max={todayInMorristown()}
                  />
                </div>
                <div>
                  <label className={label} htmlFor={`fw-p${i}-sex`}>Sex</label>
                  <select id={`fw-p${i}-sex`} className={input} value={m.sex} onChange={setM(i, 'sex')}>
                    <option value="">Choose…</option>
                    <option>Male</option>
                    <option>Female</option>
                  </select>
                </div>
                <div>
                  <label className={label} htmlFor={`fw-p${i}-preferred`}>
                    Preferred name (for nametags), if different
                  </label>
                  {/* E45, second half. It was asked only on Manage household,
                      which a family registering a NEW person has no reason to
                      visit — so the nametag list stayed empty for exactly the
                      people most likely to need one. Registration is where the
                      names actually arrive, so it is asked here too. Same
                      column either way, so setting it in one place shows in
                      the other. */}
                  <input
                    id={`fw-p${i}-preferred`}
                    autoComplete="off"
                    className={input}
                    value={m.preferredName}
                    onChange={setM(i, 'preferredName')}
                    placeholder={m.firstName || 'Leave blank to use their first name'}
                  />
                </div>
                {/* Two columns wide (26 Oct 2026): "Camper with disability" was
                    cut off in a one-column box with room beside it. */}
                <div className="sm:col-span-2">
                  {/* The name in the label (12 Nov 2026): on a phone the card's
                      heading is off the screen by the time you reach this box. */}
                  <label className={label} htmlFor={`fw-p${i}-role`}>
                    {m.firstName.trim() ? `Role for ${m.firstName.trim()}` : 'Role'}
                  </label>
                  <select
                    id={`fw-p${i}-role`}
                    className={`${input} sm:max-w-md`}
                    value={m.role}
                    onChange={setM(i, 'role')}
                  >
                    <option value="" disabled>
                      Choose a role…
                    </option>
                    <option value="Camper with disability">Camper with disability</option>
                    <option value="Parent/Guardian">Parent/Guardian</option>
                    {/* Label widened 25 Aug: a parent or volunteer may bring a
                        child who is nobody's sibling. The VALUE stays "Sibling"
                        because the server maps it to the camp_role enum -- the
                        option carried no value attribute, so relabelling alone
                        would have written every sibling as a camper. */}
                    <option value="Sibling">Sibling / Child</option>
                    <option value="Caregiver">Caregiver</option>
                    <option value="Volunteer">Volunteer</option>
                    <option value="Volunteer child">Volunteer child (under 16)</option>
                  </select>
                  {/* The age checks are hints here and flags for staff, never a
                      block (Lawrence, 6 Nov 2026; roleAgeFlags() in lib/roles.js
                      gives staff the same three). */}
                  {(() => {
                    const a = ageOn(m.dob, week?.startsOn);
                    const who = m.firstName.trim() || 'This person';
                    let hint = '';
                    if (m.role === 'Volunteer child' && a !== null && a >= VOLUNTEER_CHILD_UNDER) {
                      hint = `${who} will be ${a} ${words.atEvent}. Volunteer child is for under 16, so Volunteer may fit better. ${words.Staff} will check.`;
                    } else if (m.role === 'Volunteer' && a !== null && a < VOLUNTEER_CHILD_UNDER) {
                      hint = `${who} will be ${a} ${words.atEvent}. A volunteer under 16 registers as Volunteer child (under 16).`;
                    } else if (
                      m.role === 'Volunteer child' &&
                      !members.some(
                        (o) =>
                          (o.role === 'Volunteer' || o.role === 'Parent/Guardian') &&
                          (ageOn(o.dob, week?.startsOn) ?? 18) >= 18
                      )
                    ) {
                      hint = 'A volunteer child serves alongside an adult. Add the volunteering parent or adult to this registration too.';
                    }
                    return hint ? <p className="mt-1 text-sm text-amber-800">{hint}</p> : null;
                  })()}
                  {needsOwnEmail(m, week?.startsOn) && (() => {
                    const who = m.firstName.trim() || 'This person';
                    const camper = isAdultCamperRole(m.role);
                    const isContact = i === selfIdx || camper;
                    // On a non-contact login's own card, their account's
                    // address, not the household's (the contact's).
                    const household = asOther ? (selfLogin.email || '').trim() : (family.email || '').trim();
                    return (
                      <div className="mt-3 sm:max-w-md">
                        <label className={label} htmlFor={`fw-p${i}-email`}>
                          {camper ? `${who}’s email for the background check` : `${who}’s own email (for the background check)`}
                        </label>
                        <input
                          id={`fw-p${i}-email`}
                          name={`person-${i}-email`}
                          type="email"
                          inputMode="email"
                          autoComplete={isContact ? 'email' : 'off'}
                          className={input}
                          value={m.email ?? ''}
                          onChange={setM(i, 'email')}
                        />
                        <p className="mt-1 text-sm text-neutral-600">
                          {camper
                            ? `VolunteerBadge, the company that runs our background checks, emails the link here. It can be a parent’s or guardian’s address, if they will help ${who} with it.`
                            : `VolunteerBadge, the company that runs our background checks, emails ${who} the link here. Each adult needs their own address.`}
                        </p>
                        {isContact && household && !(m.email ?? '').trim() && (
                          <button
                            type="button"
                            onClick={() => setMembers((prev) => prev.map((x, j) => (j === i ? { ...x, email: household } : x)))}
                            className="mt-1 text-sm text-brand underline"
                          >
                            Use {household}
                          </button>
                        )}
                      </div>
                    );
                  })()}

                  {/* "Also volunteering" was offered here from 29 Aug to
                      14 Oct 2026 (0069): a parent who also volunteers, as a
                      second zero-fee row. Retired on Lawrence's ruling with
                      Ellen -- one role per person per event, and the database
                      now refuses a second live row (0086). A parent who wants
                      to volunteer registers as a volunteer. */}
                </div>
              </div>
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className={label}>T-shirt size</label>
                  <select className={input} value={m.tshirt} onChange={setM(i, 'tshirt')}>
                    <option value="">Choose…</option>
                    {TSHIRT_SIZES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={label}>First time at a Luke 14 event?</label>
                  <select className={input} value={m.firstTime} onChange={setM(i, 'firstTime')}>
                    <option value="">Choose…</option>
                    <option value="true">Yes, first time</option>
                    <option value="false">No, I&rsquo;ve been before</option>
                  </select>
                </div>
              </div>
              {/* NO medical questions on this card. The two "short version"
                  free-text boxes that sat here until 24 Aug duplicated the
                  details form and broke its completion status. The questions
                  are asked once, in card 4, with the same component the
                  dashboard form uses. */}

              {/* Permissions live with the PERSON they are about, and each is
                  free to be "no" without affecting the registration. */}
              <div className="mt-4 space-y-3 rounded-sm bg-neutral-50 p-4">
                <p className="text-sm font-semibold text-neutral-700">
                  Permissions for {m.firstName.trim() || 'this person'}
                </p>
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0"
                    checked={m.mediaConsent === 'true'}
                    onChange={setConsent(i, 'mediaConsent')}
                  />
                  <span className="text-sm">
                    <span className="font-semibold">Photos and videos.</span> We may feature{' '}
                    {m.firstName.trim() || 'this person'} in what we publish: our website,
                    social media and printed pieces.
                    {/* Deliberately worded as a PREFERENCE we will work hard to
                        honour, not a guarantee we can enforce. Luke 14 has two
                        paid staff and runs on volunteers, and a week of camp
                        produces thousands of frames; promising that a named
                        person will never appear anywhere is a promise the
                        ministry cannot keep. Naming the route for a specific
                        concern is worth more than a broad assurance. */}
                    <span className="block mt-1 text-xs text-neutral-500">
                      If you uncheck this, we&rsquo;ll do our best not to feature{' '}
                      {m.firstName.trim() || 'this person'} in the photos we share. We take
                      thousands of photos each week, so they may still show up in the
                      background of a group shot. If you see one you&rsquo;re not comfortable
                      with, email Larry at{' '}
                      <span className="font-semibold">larry@luke14ministries.net</span> and
                      we&rsquo;ll take care of it.
                    </span>
                    {/* Unticking flags the registration for staff review
                        (Lawrence, 30 Sep 2026) -- it never blocks it. */}
                    {m.mediaConsent !== 'true' && (
                      <span className="mt-1 block rounded-sm bg-amber-50 border border-amber-200 px-2 py-1 text-xs text-amber-900">
                        Photo permission is off for {m.firstName.trim() || 'this person'}. A
                        staff member will talk it through with you. If anything worries you,
                        email Larry at larry@luke14ministries.net.
                      </span>
                    )}
                    {m.mediaWasNo && m.mediaConsent === 'true' && (
                      <span className="mt-1 block rounded-sm bg-amber-50 border border-amber-200 px-2 py-1 text-xs text-amber-900">
                        Last time you told us you&rsquo;d rather we didn&rsquo;t. We ask
                        again each year in case you feel differently now. Uncheck the box if
                        you haven&rsquo;t changed your mind.
                      </span>
                    )}
                  </span>
                </label>
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 shrink-0"
                    checked={m.directoryConsent === 'true'}
                    onChange={setConsent(i, 'directoryConsent')}
                  />
                  <span className="text-sm">
                    <span className="font-semibold">Participant directory.</span> Include{' '}
                    {m.firstName.trim() || 'this person'} in the list shared with the other
                    families attending.
                    <span className="block mt-1 text-xs text-neutral-500">
                      It&rsquo;s how families connect before and after camp. Your household
                      appears as one entry with the adults&rsquo; contact details. Children are
                      never listed on their own. Uncheck the box to be left out.
                    </span>
                    {m.directoryWasNo && m.directoryConsent === 'true' && (
                      <span className="mt-1 block rounded-sm bg-amber-50 border border-amber-200 px-2 py-1 text-xs text-amber-900">
                        Last time you asked to be left out. We ask again each year in
                        case you feel differently now. Uncheck the box if you haven&rsquo;t
                        changed your mind.
                      </span>
                    )}
                  </span>
                </label>
              </div>
            </div>
          ))}
          {/* Saved household members who are not on this registration yet.
              One click each. The role is deliberately left blank -- it can
              differ per event (a sibling one year, a volunteer the next), so
              it is the one thing we never carry over. */}
          {(() => {
            const onForm = new Set(
              members.map((m) => m.personId).filter(Boolean)
            );
            // Not someone already on the form under the same name, either
            // (typed in by hand): tapping them would list them twice.
            const available = householdPeople.filter(
              (p) => !onForm.has(p.personId) && !members.some((m) => sameName(m, p))
            );
            if (available.length === 0) return null;
            return (
              <div className="rounded-sm border border-neutral-200 bg-neutral-50 p-4">
                                <p className="text-sm font-semibold">Already in your household</p>
                <p className="mt-0.5 text-xs text-neutral-600">
                  Tap a name to add them to this registration. &ldquo;Household&rdquo; means
                  everyone on your account, related or not. A group home or church group works
                  the same way.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {available.map((p) => (
                    <button
                      key={p.personId}
                      type="button"
                      onClick={() =>
                        setMembers((prev) =>
                          prev.some((m) => m.personId === p.personId)
                            ? prev
                            : [
                                ...prev.filter(
                                  // Drop a still-blank row so adding someone doesn't
                                  // leave an empty card stranded above them.
                                  (m) => m.firstName.trim() || m.lastName.trim() || m.personId
                                ),
                                withHouseholdContact({ ...emptyMember, ...p }, prev),
                              ]
                        )
                      }
                      className="rounded-full border border-brand bg-white px-3 py-1.5 text-sm font-semibold text-brand hover:bg-brand-light"
                    >
                      + {p.firstName} {p.lastName}
                    </button>
                  ))}
                </div>
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn-outline py-2!"
              onClick={() => setMembers((prev) => [...prev, withHouseholdContact({ ...emptyMember }, prev)])}
            >
              + Add someone new
            </button>
            <span className="text-sm text-neutral-500">
              We&rsquo;ll remember anyone you add here for next time.
            </span>
          </div>
        </div>
      </Card>

      {/* 4 — support and medical details, per person (Larry and Ellen's inked
          read-through, 15 Oct 2026; confirmed on the 16 Oct call: "that's
          correct"). Required for every camper before submit; the short
          version for everyone else, with "tell us more" one click away. The
          dashboard's per-person form stays for edits and for the photo. */}
      <Card
        id="support"
        n={4}
        open={openCards.support}
        onToggle={toggleCard('support')}
        status={statusOf('support')}
        title={(() => {
          const named = members.filter(isNamed);
          if (named.length === 0) return 'Support and medical details';
          const done = named.filter((m) => detailsState(m) === 'done').length;
          return `Support and medical details (${done} of ${named.length} done)`;
        })()}
        subtitle="Required for each camper before you submit. Write “N/A” in any box where there is nothing to say. Volunteers and other adults get the short version."
      >
        {named.length === 0 ? (
          <p className="text-sm text-neutral-600">
            Nobody named yet. Add the people attending in &ldquo;Who&rsquo;s coming&rdquo; above
            and their questions will appear here.
          </p>
        ) : (
          <div className="space-y-6">
            {members.map((m, i) => {
              if (!m.firstName.trim() || !m.lastName.trim()) return null;
              const camper = m.role === 'Camper with disability';
              const sup = m.support ?? emptySupport(null);
              const who = (m.preferredName || '').trim() || m.firstName.trim();
              // Open for a camper, for anyone who already has fuller detail
              // on file, and for anyone who asked.
              const open = camper || sup.showAll === true || hasFullerDetail(sup);
              return (
                <div
                  key={i}
                  id={`support-person-${i}`}
                  tabIndex={-1}
                  className="scroll-mt-4 rounded-sm border border-neutral-200 p-4"
                >
                  <h3 className="font-bold">
                    {`${m.firstName} ${m.lastName}`.trim()}
                    <span className="ml-2 text-sm font-normal text-neutral-500">
                      {!m.role
                        ? 'choose a role above'
                        : camper
                          ? 'camper: full details required'
                          : `${m.role.toLowerCase()}: short version`}
                    </span>
                  </h3>
                  <div className="mt-3">
                    <SupportDetailsFields
                      f={sup}
                      setF={setSupport(i)}
                      name={who}
                      isCamper={camper}
                      showAll={open}
                      onShowAll={() => setSupport(i)((p) => ({ ...p, showAll: true }))}
                      idPrefix={`p${i}-`}
                      caregiverSlot={
                        <CaregiverPicker
                          who={who}
                          duringEvent={words.duringEvent}
                          // Everyone else named on the form who is not a child.
                          choices={members
                            .filter(
                              (o, j) =>
                                j !== i &&
                                o.firstName.trim() &&
                                o.lastName.trim() &&
                                !isMinor(o.dob, week?.startsOn)
                            )
                            .map((o) => ({
                              key: memberKey(o),
                              first: (o.preferredName || '').trim() || o.firstName.trim(),
                              label: `${o.firstName.trim()} ${o.lastName.trim()}${o.role ? ` (${o.role})` : ''}`,
                              // The household phone counts for the primary
                              // contact, as on Manage Household (carerPhone).
                              phone:
                                (o.phone || '').trim() ||
                                (o.firstName.trim().toLowerCase() === family.contactFirst.trim().toLowerCase() &&
                                o.lastName.trim().toLowerCase() === family.contactLast.trim().toLowerCase()
                                  ? (family.phone || '').trim()
                                  : ''),
                            }))}
                          value={m.caregiverKey}
                          onChange={(v) =>
                            setMembers((prev) => prev.map((x, j) => (j === i ? { ...x, caregiverKey: v } : x)))
                          }
                          phone={m.caregiverPhone}
                          onPhone={(v) =>
                            setMembers((prev) => prev.map((x, j) => (j === i ? { ...x, caregiverPhone: v } : x)))
                          }
                          idPrefix={`p${i}-`}
                        />
                      }
                    />
                    {(() => {
                      // Say where a carried-over contact came from, so a
                      // different one is changed here rather than missed.
                      const name = (sup.emergency_contact_name ?? '').trim();
                      if (!name || sup.emergencyCopied !== true) return null;
                      const from = members.find(
                        (o, j) =>
                          j !== i &&
                          isNamed(o) &&
                          o.support?.emergencyCopied !== true &&
                          EMERGENCY_FIELDS.every((k) => (o.support?.[k] ?? '') === (sup[k] ?? ''))
                      );
                      if (!from) return null;
                      const fromWho = (from.preferredName || '').trim() || from.firstName.trim();
                      return (
                        <p className="mt-2 text-sm text-neutral-600">
                          Same emergency contact as {fromWho}. Change it above if {who}&rsquo;s is different.
                        </p>
                      );
                    })()}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* 5 — free text. */}
      <Card
        id="notes"
        n={5}
        open={openCards.notes}
        onToggle={toggleCard('notes')}
        status={statusOf('notes')}
        title="Anything else about this registration?"
        subtitle={`Optional. For ${words.staff}, about the registration as a whole. A note about one person goes with their details above.`}
      >
        <textarea
          className={input}
          rows={4}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Card>

      {/* 6 — the agreements. Signed once by the person filling in the form,
          and recorded for EACH person it covers (Lawrence, 30 Sep 2026). */}
      {agreements.length > 0 && (
        <Card
          id="agreements"
          n={6}
          open={openCards.agreements}
          onToggle={toggleCard('agreements')}
          status={statusOf('agreements')}
          title="Agreements"
          subtitle={
            alreadySigned
              ? 'Already signed for everyone on this registration. Nothing to do here.'
              : 'Please read each one. Your typed name at the bottom signs them, for each person listed below.'
          }
        >
          {alreadySigned ? (
            <div className="rounded-sm border border-green-300 bg-green-50 px-4 py-3">
              <p className="text-green-900">
                Signed by <strong>{signedAlready.signerName}</strong> on{' '}
                {new Date(signedAlready.signedAt).toLocaleDateString('en-US', {
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
                .
              </p>
              <p className="mt-1 text-sm text-green-800">
                We don&rsquo;t ask you to sign again when you update a registration. The
                date on a release is part of the record. Anyone you add later is signed
                for when you add them.{' '}
                <Link href="/account/agreements/" className="underline font-semibold">
                  View or print your copy
                </Link>
                .
              </p>
            </div>
          ) : (
            <>
              {signedNames.size > 0 && (
                <p className="mb-3 rounded-sm border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-900">
                  Already signed for on this registration:{' '}
                  {named
                    .filter((m) => signedNames.has(personKey(m)))
                    .map((m) => m.firstName.trim())
                    .join(', ')}
                  . The agreements below are for the people added since.
                </p>
              )}
              <div className="space-y-3">
                {agreements.map((a) => (
                  <label
                    key={a.key}
                    className="block rounded-sm border border-neutral-300 p-4 cursor-pointer has-checked:border-brand has-checked:bg-brand-light"
                  >
                    <span className="flex items-start gap-3">
                      <input
                        type="checkbox"
                        className="mt-1 h-4 w-4 shrink-0"
                        checked={agreed.has(a.key)}
                        onChange={(e) => {
                          const next = new Set(agreed);
                          if (e.target.checked) next.add(a.key);
                          else next.delete(a.key);
                          setAgreed(next);
                        }}
                      />
                      <span>
                        <span className="block font-bold">{a.title}</span>
                        <span className="mt-1 block text-sm text-neutral-700">
                          {agreementText(a.body, eventForText)}
                        </span>
                      </span>
                    </span>
                  </label>
                ))}
              </div>

              <div className="mt-6 rounded-sm border border-neutral-300 bg-neutral-50 p-4">
                <p className={label}>Who you are signing for</p>
                <ul className="mt-1 divide-y divide-neutral-200 rounded-sm border border-neutral-200 bg-white text-sm">
                  {toSign.map((m) => {
                    const k = personKey(m);
                    const name = `${m.firstName.trim()} ${m.lastName.trim()}`;
                    return (
                      <li key={k} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <span className="font-semibold">{name}</span>
                        {isSigner(m) ? (
                          <span className="text-neutral-600">Yourself</span>
                        ) : signer?.selfOnly ? (
                          <span className="text-amber-800">
                            Needs {family.contactFirst.trim() || 'the primary contact'}&rsquo;s signature
                          </span>
                        ) : isMinor(m) ? (
                          <span className="text-neutral-600">As their parent or legal guardian</span>
                        ) : (
                          <select
                            className="rounded-sm border border-neutral-300 px-2 py-1"
                            value={capacityFor[k] ?? ''}
                            onChange={(e) => setCapacityFor({ ...capacityFor, [k]: e.target.value })}
                          >
                            <option value="">How are you signing?</option>
                            <option value="legal_guardian">I am their legal guardian</option>
                            <option value="authorized_adult">They have given me permission</option>
                          </select>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {needsAffirmation && (
                  <label className="mt-3 flex items-start gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={affirmOthers}
                      onChange={(e) => setAffirmOthers(e.target.checked)}
                    />
                    <span>
                      I confirm that{' '}
                      {otherAdults
                        .filter((m) => capacityOf(m) === 'authorized_adult')
                        .map((m) => m.firstName.trim())
                        .join(', ')}{' '}
                      {otherAdults.filter((m) => capacityOf(m) === 'authorized_adult').length === 1
                        ? 'has'
                        : 'have'}{' '}
                      given me permission to sign these agreements on their behalf.
                    </span>
                  </label>
                )}
                <div className="mt-4 sm:max-w-sm">
                  {/* Must match exactly (Lawrence, 4 Nov 2026), so the label
                      says the name to type -- the primary contact's, as given
                      above -- not a fuller legal name. */}
                  <label className={label}>
                    Type your name to sign{' '}
                    <span className="font-normal text-neutral-500">
                      {signer?.selfOnly ? (
                        <>(your own name, as on your account: {signer.full})</>
                      ) : (
                        <>
                          (must match the primary contact
                          {`${family.contactFirst} ${family.contactLast}`.trim()
                            ? `: ${`${family.contactFirst} ${family.contactLast}`.trim()}`
                            : ''}
                          )
                        </>
                      )}
                    </span>
                  </label>
                  <input
                    className={`${input} font-serif italic text-lg`}
                    value={signerName}
                    onChange={(e) => setSignerName(e.target.value)}
                    placeholder="Your full name"
                    autoComplete="name"
                  />
                </div>
                <p className="mt-3 text-xs text-neutral-600">
                  Dated {new Date().toLocaleDateString('en-US', {
                    month: 'long',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                  . Typing your name here counts the same as signing on paper. Your
                  signature is recorded for each person above, with the version of each
                  agreement you saw. You&rsquo;ll find a copy on your dashboard afterward.
                </p>
              </div>
            </>
          )}
        </Card>
      )}

      {/* The standalone copy of this message used to live here. It was removed
          on 25 Aug: the sticky bar below shows the same sentence, so scrolling
          to the bottom showed it twice. One message, in the place you are
          looking when you press the button. */}

      {/* The running total and the way out, pinned to the bottom of the
          viewport so a long scroll never hides either. */}
      {/* Below sm (12 Nov 2026): hidden while a box has focus, one short row,
          the list behind "N things left". From sm up it is as it was. */}
      <div
        className={`sticky bottom-0 z-20 -mx-4 sm:mx-0 border-t border-neutral-200 bg-white/95 backdrop-blur-sm px-4 py-2 sm:py-3 shadow-[0_-2px_10px_rgba(0,0,0,0.06)] sm:rounded-lg sm:border ${
          typing ? 'max-sm:hidden' : ''
        }`}
      >
        {/* The ONLY copy of this message (25 Aug). It lives here because this
            is where the person is looking when they press the button; the
            standalone copy that used to sit above showed the same sentence
            twice once you scrolled to the bottom. */}
        {shownError && (
          <p
            role="alert"
            className="mb-2 sm:mb-3 rounded-sm border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            {/* Two lines at most on a phone; the button goes to the whole story. */}
            <span className="max-sm:line-clamp-2">{shownError}</span>
            {errorAt && (
              <button type="button" onClick={goToError} className="max-sm:mt-1 max-sm:block sm:ml-2 font-semibold underline">
                {errorAt.card === 'support' && errorAt.personName
                  ? `Open ${errorAt.personName}’s support and medical details`
                  : `Go to “${CARD_TITLE[errorAt.card] ?? 'that section'}”`}
              </button>
            )}
          </p>
        )}
        <div className="flex items-center justify-between gap-2 sm:flex-wrap sm:gap-3">
          <div className="min-w-0">
            <p className="font-bold max-sm:text-sm">
              {namedCount === 0
                ? 'No one added yet'
                : `${namedCount} ${namedCount === 1 ? 'person' : 'people'} · ${money(total)}`}
            </p>
            {/* Said where the total is, so the drop has a reason. One short
                line on a phone; the rule itself from sm up. */}
            {familyDiscount > 0 && (
              <p className="text-xs text-green-700">
                Includes {money(familyDiscount)} family discount
                <span className="hidden sm:inline">
                  : {money(familyDiscountEach)} off each person from the{' '}
                  {ordinalWord(week.familyDiscountFromPerson)}
                </span>
              </p>
            )}
            <p className="hidden text-xs text-neutral-500 sm:block">
              {week ? fmtWeek(week) : `Choose a ${unit} above`} · you pay from your
              dashboard afterward
            </p>
            {/* What each card still needs, said here, each a way to it
                (Lawrence, 4 Nov 2026: "1 card needs something" meant
                scrolling up to find out what). On a phone it folds behind
                "N things left" (12 Nov 2026). */}
            {namedCount > 0 && needing.length > 0 && (
              <>
                <button
                  type="button"
                  className="text-left text-xs font-semibold text-amber-700 underline sm:hidden"
                  aria-expanded={barListOpen}
                  aria-controls="fw-bar-left"
                  onClick={() => setBarListOpen((o) => !o)}
                >
                  {thingsLeft} {thingsLeft === 1 ? 'thing' : 'things'} left
                </button>
                <ul id="fw-bar-left" className={`mt-1 space-y-0.5 ${barListOpen ? '' : 'max-sm:hidden'}`}>
                  {needing.map((k) => (
                    <li key={k}>
                      <button
                        type="button"
                        className="text-left text-xs font-semibold text-amber-700 underline"
                        onClick={() => {
                          setBarListOpen(false);
                          showNeeding(k);
                        }}
                      >
                        {CARD_TITLE[k]}: {needs[k].map((x) => x.chip).join(', ')}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3 sm:gap-4">
            <Link
              href="/account/dashboard/"
              title="Leave without saving changes"
              className="text-neutral-500 font-semibold hover:text-neutral-700 hover:underline max-sm:text-sm"
            >
              Cancel
            </Link>
            <button
              type="button"
              className="btn-gold py-2! disabled:opacity-50 max-sm:px-4! max-sm:text-sm"
              disabled={busy || namedCount === 0}
              title={namedCount === 0 ? 'Add at least one person first' : undefined}
              onClick={handleSubmit}
            >
              {busy ? (
                'Saving…'
              ) : (
                <>
                  <span className="sm:hidden">{isUpdate ? 'Update' : 'Submit'}</span>
                  <span className="max-sm:hidden">{isUpdate ? 'Update Registration' : 'Submit Registration'}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* DEPOSIT DECISION settled 30 Sep 2026 (Lawrence): submit freely; the
          deposit is needed for approval unless a full scholarship is asked
          for. The wording below says so. Older history follows.

          This used to say "ask at camp@luke14ministries.net" -- written before
          the scholarship request existed in the site. It sent a family off to
          compose an email for something the platform now handles, and put the
          burden of asking on the person least likely to want to (26 Aug).

          The reassurance stays where it is, because THIS is the moment it is
          needed: someone looking at $495 and wondering whether to carry on.
          Only the instruction changes -- and it now says the asking happens
          after submitting, so nobody stops here believing they must sort the
          money out first.

          ⚠ REVISIT AFTER THE DEPOSIT DECISION (Decisions doc, question 9).
          This assumes today's behaviour: a registration reaches staff whether
          or not the deposit is paid. If the deposit becomes required to
          submit, this line is the FIRST place that has to say so -- a family
          reading "submit your registration, then..." and being refused at the
          button has been misled by us. The deposit paragraph in the
          confirmation email changes with it. */}
      <p className="text-center text-sm text-neutral-500 pb-2">
        Don&rsquo;t let cost decide this. You can submit without paying. A{' '}
        {week?.depositCents ? `$${Math.round(week.depositCents / 100)}` : '$50'} deposit
        per person is needed for approval, unless you request a full scholarship: choose
        &ldquo;Ways to pay&rdquo; on your dashboard after you submit. Asking doesn&rsquo;t
        affect anyone&rsquo;s place.
        {anyVolunteer && week?.volunteerArrivesOn
          ? ` Volunteers arrive ${formatDueDateShort(week.volunteerArrivesOn)}, a day before campers, for orientation.`
          : ''}
        {isUpdate
          ? ` Updating replaces your saved answers for this ${unit}. Nobody is added twice.`
          : ''}
      </p>
    </div>
  );
}
