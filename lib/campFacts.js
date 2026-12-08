// The camp's dates, price and early-registration offer for the PUBLIC pages,
// read from the events staff set on Setup (Lawrence, 28 Oct 2026: "update
// dates and early-registration to automatically match setup in the admin
// portal"). Camper Information and Volunteer Information printed them by hand
// and went stale: a "register in September" offer was still up in late
// October. Now they say whatever Setup says, and nothing at all when Setup
// has no camp week ahead.
//
// Server only (reads with the visitor's own client; published events are
// public). The weeks are the next camp: the published, unarchived camp_week
// events grouped by the part of the name before " — " (the pairing used
// everywhere else), taking the earliest program whose LAST week has not
// ended. So it keeps itself right through the year (Lawrence, 28 Oct 2026:
// "make sure this stays sensible as time goes on"):
//   - during camp, Week 2 is still listed with Week 1 once Week 1 is over;
//   - once the last week ends it moves to next year's camp if Setup has one,
//     and says "dates posted soon" if not;
//   - the early offer disappears the day after its last day;
//   - the headline (campHeadline) says open, opening soon, closed or
//     underway from the registration window on Setup.
// Nothing here needs editing for a new year: staff create the events.
//
// Since 0184 (23 Nov 2026) it also reads each event's location, arrival note
// and the staff switch that tells families an event is full. Blank fields
// leave the pages' own wording in place, so nothing changes on the site
// until staff fill them on Setup.

import { createClient } from '@/lib/supabase/server';
import { enrollmentOption, registrationOpen, todayInMorristown, dayInMorristown, OPEN_EVENT_COLUMNS, campKey } from '@/lib/events';
import { sharedValue } from '@/lib/eventWords';

const program = (name) => String(name ?? '').split(' — ')[0].trim();

// The Setup facts the public pages print besides dates and price (0184).
// waitlist_notice_at and event_type come with OPEN_EVENT_COLUMNS (8 Dec 2026).
const NOTE_COLUMNS = 'location, arrival_note';
const clean = (v) => String(v ?? '').trim() || null;

// The opening day as the pages print it, "January 15, 2027" (23 Nov 2026):
// the headline, the home page and the retreat page said "opens 2027-01-15",
// the raw day from dayInMorristown().
function opensLabel(ts) {
  const iso = dayInMorristown(ts);
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

// ISO day arithmetic at noon UTC, so no time zone moves the date.
function isoMinusDays(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export async function getCampFacts() {
  const supabase = await createClient();
  const today = todayInMorristown();
  const { data, error } = await supabase
    .from('events')
    .select(`${OPEN_EVENT_COLUMNS}, early_registration_ends_on, early_registration_discount_cents, multi_week_discount_percent, ${NOTE_COLUMNS}`)
    .eq('published', true)
    .is('archived_at', null)
    .eq('event_type', 'camp_week')
    // A month back, so a week that has already ended still comes along with
    // its program's later week (a camp's weeks sit within a fortnight).
    .gte('ends_on', isoMinusDays(today, 31))
    .order('starts_on', { ascending: true });
  // CLAUDE.md: never an empty answer for a failed read -- here it would read
  // as "no camp this year".
  if (error) throw new Error(`Camp dates: ${error.message}`);
  const byProgram = new Map();
  for (const w of data ?? []) {
    // 0154: one camp is the name before " — " and the year (campKey).
    const key = campKey(w);
    if (!byProgram.has(key)) byProgram.set(key, []);
    byProgram.get(key).push(w);
  }
  // Rows arrive by start date, so the first program still to finish is the
  // next (or the current) camp.
  const next = [...byProgram.entries()].find(([, ws]) =>
    ws.some((w) => (w.ends_on ?? w.starts_on ?? '') >= today)
  );
  if (!next) return null;
  const [, these] = next;
  const first = program(these[0].name);
  const fees = these.map((w) => enrollmentOption(w)?.fee_cents).filter((c) => c != null);
  const earlyWeeks = these.filter(
    (w) => (w.early_registration_discount_cents ?? 0) > 0 && w.early_registration_ends_on && w.early_registration_ends_on >= today
  );
  const open = these.some((w) => registrationOpen(w));
  const opensAt = these
    .map((w) => w.registration_opens_at)
    .filter((t) => t && new Date(t) > new Date())
    .sort()[0];
  const allClosed = these.every((w) => w.registration_closes_at && new Date(w.registration_closes_at) < new Date());
  const underway = Boolean(these[0].starts_on) && these[0].starts_on <= today;
  // Full (0184): every week still taking registrations has staff's "full"
  // switch on. One week full and one not is said beside that week's dates.
  const openWeeks = these.filter((w) => registrationOpen(w));
  const full = openWeeks.length > 0 && openWeeks.every((w) => w.waitlist_notice_at);
  // One location for the camp when the weeks agree (they always have);
  // the first week's otherwise.
  const locations = [...new Set(these.map((w) => clean(w.location)).filter(Boolean))];
  // The both-weeks discount for volunteers (23 Nov 2026, review A4-26): the
  // database takes the LATER week's percent off the later week
  // (recalc_multi_week_discount, 0155), so the page quotes that week's.
  // Zero, or a camp with one week, says nothing.
  const lastWeek = these[these.length - 1];
  const bothWeeksPercent = these.length > 1 ? Number(lastWeek.multi_week_discount_percent ?? 0) : 0;
  return {
    program: first,
    full,
    location: locations[0] ?? null,
    // Setup's Arrival note (0184), returned since 8 Dec 2026: it was read but
    // dropped, so Camper and Volunteer Information kept their own times. One
    // note when every week has the same; otherwise each week's own, below.
    arrivalNote: sharedValue(these.map((w) => w.arrival_note)),
    year: (these[0].starts_on ?? '').slice(0, 4),
    open,
    // 'open' | 'underway' | 'closed' | 'soon' -- what the headline says.
    state: open ? 'open' : underway ? 'underway' : allClosed ? 'closed' : 'soon',
    opensOn: opensAt ? opensLabel(opensAt) : null,
    weeks: these.map((w) => ({
      name: w.name,
      startsOn: w.starts_on,
      endsOn: w.ends_on,
      volunteerArrivesOn: w.volunteer_arrives_on ?? null,
      arrivalNote: clean(w.arrival_note),
      full: Boolean(w.waitlist_notice_at) && registrationOpen(w),
    })),
    // One price when every week costs the same; the lowest otherwise.
    priceCents: fees.length ? Math.min(...fees) : null,
    samePrice: new Set(fees).size <= 1,
    bothWeeksPercent: bothWeeksPercent > 0 ? bothWeeksPercent : 0,
    // The offer, while it lasts: the latest last day and the amount off.
    early: earlyWeeks.length
      ? {
          endsOn: earlyWeeks.map((w) => w.early_registration_ends_on).sort().pop(),
          cents: Math.max(...earlyWeeks.map((w) => w.early_registration_discount_cents)),
        }
      : null,
  };
}

// The Adult Adventure Retreat's facts for its public page, read from Setup the
// same way (Lawrence, 5 Nov 2026: "wire the retreat page to Setup too"). The
// page printed the dates, price and spots by hand and sent people to CampSite;
// once a year was over it advertised a retreat already past. Now it is the
// earliest published, unarchived retreat event that has not ended, or null
// ("dates posted soon") when Setup has none ahead. Same shape as
// getCampFacts() where they overlap, so campHeadline() reads either.
export async function getRetreatFacts() {
  const supabase = await createClient();
  const today = todayInMorristown();
  const { data, error } = await supabase
    .from('events')
    .select(`${OPEN_EVENT_COLUMNS}, capacity, early_registration_ends_on, early_registration_discount_cents, ${NOTE_COLUMNS}`)
    .eq('published', true)
    .is('archived_at', null)
    .eq('event_type', 'retreat')
    .gte('ends_on', today)
    .order('starts_on', { ascending: true })
    .limit(1);
  if (error) throw new Error(`Retreat dates: ${error.message}`);
  const r = data?.[0];
  if (!r) return null;
  const open = registrationOpen(r);
  const opensAt = r.registration_opens_at && new Date(r.registration_opens_at) > new Date() ? r.registration_opens_at : null;
  const closed = Boolean(r.registration_closes_at) && new Date(r.registration_closes_at) < new Date();
  const underway = Boolean(r.starts_on) && r.starts_on <= today;
  return {
    program: program(r.name),
    year: (r.starts_on ?? '').slice(0, 4),
    open,
    state: open ? 'open' : underway ? 'underway' : closed ? 'closed' : 'soon',
    full: open && Boolean(r.waitlist_notice_at),
    location: clean(r.location),
    arrivalNote: clean(r.arrival_note),
    opensOn: opensAt ? opensLabel(opensAt) : null,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    priceCents: enrollmentOption(r)?.fee_cents ?? null,
    capacity: r.capacity ?? null,
    // The register chooser's own key, so the wizard offers this retreat only.
    registerHref: `/register/family/?program=${encodeURIComponent(campKey(r))}`,
    early:
      (r.early_registration_discount_cents ?? 0) > 0 && r.early_registration_ends_on && r.early_registration_ends_on >= today
        ? { endsOn: r.early_registration_ends_on, cents: r.early_registration_discount_cents }
        : null,
  };
}

// The one headline the public camp pages share, so they never disagree.
// The "full" line is for families (0184): the volunteer page passes
// { volunteers: true }, since the switch is about family places and the camp
// still needs volunteers.
export function campHeadline(camp, { volunteers = false } = {}) {
  if (!camp) return 'Camp Celebrate';
  // 0184: staff's switch, while registration is open.
  if (camp.state === 'open' && camp.full && !volunteers) {
    return `${camp.program} is full. You can still register to join the waiting list.`;
  }
  if (camp.state === 'open') return `${camp.program} registration is now OPEN!`;
  if (camp.state === 'underway') return `${camp.program} is underway!`;
  if (camp.state === 'closed') return `${camp.program} registration has closed`;
  return camp.opensOn
    ? `${camp.program} registration opens ${camp.opensOn}`
    : `${camp.program}: registration opens soon`;
}

// The camp's venue as the pages always named it, with its current page on
// the Tennessee Baptist Mission Board's site (checked 23 Nov 2026, review
// A4-08; the pages linked an archive.org copy of the 2018 page). Setup's
// Location wins when staff fill it; the link stays only while that Location
// still names Carson Springs, since a new venue needs its own.
export const CAMP_VENUE = {
  name: 'Carson Springs Baptist Conference Center in Newport, TN',
  href: 'https://tnbaptist.org/conference-centers/carson-springs/',
};
// shortName (8 Dec 2026) is for a sentence about the venue: Carson Springs
// by its short name while the Location still names it, Setup's Location as
// typed otherwise (Camper Information named Carson Springs whatever Setup said).
export function venueFor(camp) {
  const name = camp?.location ?? CAMP_VENUE.name;
  const carson = /carson springs/i.test(name);
  return {
    name,
    href: carson ? CAMP_VENUE.href : null,
    shortName: carson ? 'Carson Springs Baptist Conference Center' : name,
  };
}

// The weekday of an ISO day ("Monday"), or null.
export function weekdayOf(iso) {
  if (!iso) return null;
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
}

// One weekday for every week, or null when the weeks disagree (each page then
// keeps its own wording rather than naming the wrong day for one week).
export function sharedWeekday(isoDays) {
  const days = [...new Set(isoDays.filter(Boolean).map(weekdayOf))];
  return days.length === 1 ? days[0] : null;
}

// "July 19–23" (or "July 30 – August 3" across a month end).
export function dayRange(fromIso, toIso) {
  if (!fromIso) return '';
  const f = (iso, opts) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
  if (!toIso || toIso === fromIso) return f(fromIso, { month: 'long', day: 'numeric' });
  return fromIso.slice(5, 7) === toIso.slice(5, 7)
    ? `${f(fromIso, { month: 'long', day: 'numeric' })}–${f(toIso, { day: 'numeric' })}`
    : `${f(fromIso, { month: 'long', day: 'numeric' })} – ${f(toIso, { month: 'long', day: 'numeric' })}`;
}
