// Shared helpers for "which events can someone register for right now?" --
// used by the /register chooser and the family wizard so the two can never
// disagree about what's open.
//
// Two ideas live here:
//
// PROGRAM. The ministry thinks in programs (Camp Celebrate, the Retreat, the
// Party); the database stores each registrable session as its own event row
// ("Camp Celebrate 2027 — Week 1"). The program is the part of the name
// before the " — " separator, so grouping needs no schema change -- but it
// does make that em-dash separator load-bearing in event names. Name new
// events "Program Name — Session" and grouping is automatic; an event with
// no " — " is simply its own program (right for the Retreat or the Party).
//
// OPEN. An event accepts registrations when ALL of these hold:
//   - published (the master switch, admin-set on the Setup page)
//   - it has a published pricing option
//   - registration_opens_at is unset or in the past
//   - registration_closes_at is unset or in the future
//   - the event's last day (ends_on) is not yet behind us, in Morristown
//     (23 Nov 2026: a week left Published with no close time took sign-ups
//     after it was over; staff can still add people from the admin side)
// The opens/closes timestamps existed in the schema from day one; the Setup
// page is what finally lets staff set them, and this function is what makes
// every public surface honor them.

export const programOf = (name) => (name ?? '').split(' — ')[0].trim();

// Which weeks are ONE camp (0154, Lawrence 4 Nov 2026): the name before
// " — " AND the year the week starts. The name alone would join one year's
// Week 2 to the next year's Week 1 if the year ever left the names.
// recalc_multi_week_discount() pairs the same way. programOf() stays the
// words shown; this is only for "are these the same camp?".
export function campKey(event) {
  const starts = String(event?.starts_on ?? event?.startsOn ?? '');
  return `${programOf(event?.name)}|${starts.slice(0, 4)}`;
}

// Is this a camp week ("Camp Celebrate 2027 — Week 1")? The register page
// and the wizard say "weeks" rather than "sessions" when every choice is one
// (23 Nov 2026): families call them weeks.
export function isWeekName(name) {
  return /\s—\s*Week\s+\d+\s*$/i.test(String(name ?? ''));
}

// STAFF-ASSIGNED vs SORTED ON ARRIVAL (decided 2 Oct 2026). Camp weeks have
// rooms, buddies and programs assigned in advance on the staff pages. A
// retreat does not: everything is sorted by hand when people arrive, so the
// Rooms, Buddies and Programs pages (and their nav badges, and the program
// leader's view) show CAMPS only. Every other type -- retreat, dinner, other --
// gets the limited set (registration, payments, check-in, medical), which is
// the safe default for anything new (Lawrence, 3 Oct 2026). Keyed on
// event_type so it is one line to change; the pages that use it must select
// `event_type`.
//
// Known next step: the Luke 14 Party/dinner may one day register here and
// want buddies but never rooms. When it does, split this into one list per
// tool rather than adding 'dinner' here, which would also give it rooms.
export const STAFF_ASSIGNED_TYPES = ['camp_week'];
export const staffAssigns = (event) => STAFF_ASSIGNED_TYPES.includes(event?.event_type);

// How each event_type reads on staff pages. The events_type check constraint
// allows these four; the New event form offers only Camp and Retreat.
export const EVENT_TYPE_LABELS = {
  camp_week: 'Camp',
  retreat: 'Retreat',
  dinner: 'Dinner',
  other: 'Other',
};

export function registrationOpen(event, now = new Date()) {
  if (!event?.published) return false;
  // Archived (0099) is never open, whatever the window says.
  if (event.archived_at) return false;
  // The ENROLLMENT option, not just any published one: an event that had only
  // the zero-fee volunteer add-on published would otherwise read as open for
  // registration with nothing a family could actually book.
  const opt = enrollmentOption(event);
  if (!opt) return false;
  if (event.registration_opens_at && new Date(event.registration_opens_at) > now) return false;
  if (event.registration_closes_at && new Date(event.registration_closes_at) < now) return false;
  // Over is closed, whatever the window says (23 Nov 2026). A plain date
  // compared with the ministry's calendar day, not UTC's.
  if (event.ends_on && event.ends_on < todayInMorristown(now.getTime())) return false;
  return true;
}

// The columns the chooser and wizard both need; keep the two queries identical.
// event_type and waitlist_notice_at since 8 Dec 2026: the wizard words a
// retreat as a retreat (lib/eventWords.js), and staff's "full" switch on
// Setup (0184) reaches the Register page, the week picker and the home page.
export const OPEN_EVENT_COLUMNS =
  'id, name, event_type, starts_on, ends_on, volunteer_arrives_on, published, archived_at, deposit_cents, balance_due_on, registration_opens_at, registration_closes_at, waitlist_notice_at, event_options ( id, fee_cents, published, participant_role )';

// THE option a family registers against: the general enrollment one, which is
// the one carrying the fee.
//
// Both callers used to do `.find((o) => o.published)` and take whatever came
// back first. That was fragile from the day it was written and became a money
// bug the moment 0069 published a SECOND option per event — the zero-fee
// volunteer role. Whichever the array happened to yield first would have set
// the price on the chooser page and the fee written onto every participant, so
// a bad draw registers a whole family at $0.
//
// participant_role IS the distinction: null means "this option does not decide
// the role", which is the general enrollment. Anything else is a role-specific
// add-on and is never what a family is choosing between weeks.
export function enrollmentOption(event) {
  const opts = event?.event_options ?? [];
  return (
    opts.find((o) => o.published && o.participant_role == null) ??
    // Nothing role-neutral: fall back to any published option rather than
    // rendering a week with no price, but never to an unpublished one.
    opts.find((o) => o.published) ??
    null
  );
}

// The zero-fee row used when somebody already registered in another role is
// ALSO volunteering (0069). Null for an event that has not published one.
export function volunteerOption(event) {
  return (event?.event_options ?? []).find(
    (o) => o.published && o.participant_role === 'volunteer'
  ) ?? null;
}

// ---------------------------------------------------------------------------
// THE CLOCK, read in one place.
//
// Every staff page opens on "current" events: ended less than 30 days ago and
// starting within the next twelve months (agreed 25 Aug 2026). Until
// 16 September 2026 eight pages each had their own copy of that arithmetic,
// and components/EventFilter.jsx had a ninth. This is now the only one, so a
// change to either edge happens once and a page's default can never disagree
// with the event dropdown's current group.
//
// A note on WHY these are functions and not inline Date.now() calls. The
// lint rule react-hooks/purity (eslint-plugin-react-hooks 7) flags a bare
// Date.now() or new Date() inside a component, because in a CLIENT component
// that re-renders, a value that moves between renders produces unstable UI.
// Every caller of these helpers is a SERVER component: it renders once per
// request, and reading the clock at request time is exactly what "today"
// means there. Routing the read through here is not a way round the rule.
// It is the one place the read belongs, and it happens to be a place the
// rule does not look. If a CLIENT component ever needs "now", it should get
// it from props (decided on the server) or from an effect, not from here.
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

// A calendar date, YYYY-MM-DD in UTC, `days` from now. Negative for the past.
export function dateISO(days = 0, now = Date.now()) {
  return new Date(now + days * DAY_MS).toISOString().slice(0, 10);
}

// A full ISO timestamp `daysAgo` days ago, for comparing against created_at
// and paid_at columns.
export function sinceISO(daysAgo, now = Date.now()) {
  return new Date(now - daysAgo * DAY_MS).toISOString();
}

// The "current events" window: { cutoff, horizon }, both YYYY-MM-DD.
// `horizon` is one CALENDAR year ahead, not 365 days, so a leap day does not
// shift it -- the same arithmetic the pages used before it moved here.
export function eventWindow(now = Date.now()) {
  const horizon = new Date(now);
  horizon.setFullYear(horizon.getFullYear() + 1);
  return {
    // "Current" ends TWO WEEKS after the event ends (Larry and Ellen's inked
    // read-through, 15 Oct 2026; Lawrence 16 Oct). It was 30 days from 24 Aug
    // to 16 Oct; follow-up work after a week is real but short.
    cutoff: dateISO(-CURRENT_GRACE_DAYS, now),
    horizon: horizon.toISOString().slice(0, 10),
  };
}
export const CURRENT_GRACE_DAYS = 14;

// THE one test for "is this event current", on a database row (snake_case
// columns, as every staff page reads them). Ten pages carried their own copy
// of the comparison until 16 Oct 2026, and two of them had already drifted
// (no horizon). An ARCHIVED event (0099, events.archived_at, set on Setup) is
// never current, whatever its dates. components/EventFilter.jsx has the
// camelCase twin, isCurrentEvent(), for the shapes pages hand it.
export function isCurrentEventRow(e, win) {
  // Safe to pass straight to .filter(): Array.filter hands the INDEX as the
  // second argument, which once made every event "not current" on five pages
  // (18 Oct 2026). Anything that is not a window object means "use today's".
  const w = win && typeof win === 'object' && win.cutoff ? win : eventWindow();
  if (!e || e.archived_at) return false;
  const ends = e.ends_on ?? e.starts_on ?? '9999';
  const starts = e.starts_on ?? e.ends_on ?? '0000';
  return ends >= w.cutoff && starts <= w.horizon;
}

// THE "all" choices of a staff page's event dropdown (Lawrence, 4 Nov 2026:
// "filter (eg roster) for all should include an 'All', 'All (current)' and
// 'All (archived)'"). The value travels as ?event= like an event id:
//   'all'       every event, archived included
//   ''          All (current) -- the default: isCurrentEventRow(), so upcoming
//               events are in it and archived ones never are
//   'archived'  archived events only
// The same three, same words, on every page that has an "all" choice
// (EventFilter's allowAll). Here and not in EventFilter.jsx because server
// pages and export routes filter with eventInScope() too, and a server
// component must never call a helper exported from a 'use client' file.
// Nav badges and work queues do not use this: archived is never counted there.
export const SCOPE_ALL = 'all';
export const SCOPE_ARCHIVED = 'archived';
export const EVENT_SCOPES = [
  { value: SCOPE_ALL, label: 'All' },
  { value: '', label: 'All (current)' },
  { value: SCOPE_ARCHIVED, label: 'All (archived)' },
];
export const isEventScope = (scope) => scope === SCOPE_ALL || scope === SCOPE_ARCHIVED || scope === '';
export const eventScopeLabel = (scope) => EVENT_SCOPES.find((s) => s.value === (scope ?? ''))?.label ?? null;

// Is this event (a database row, snake_case) in the chosen scope? `scope` is
// '' / 'all' / 'archived' as above, or one event's id. No event (a row with
// none) is only in 'all'.
export function eventInScope(ev, scope = '', win) {
  if (scope === SCOPE_ALL) return true;
  if (!ev) return false;
  if (scope === SCOPE_ARCHIVED) return Boolean(ev.archived_at);
  if (scope) return ev.id === scope;
  return isCurrentEventRow(ev, win);
}

// What a printed sheet or a heading says it covers, for a scope or one
// event's name.
export function eventScopeHeading(scope, chosenName) {
  if (scope === SCOPE_ALL) return 'All events, past and archived included';
  if (scope === SCOPE_ARCHIVED) return 'Archived events';
  if (scope) return chosenName ?? 'Selected event';
  return 'Current and upcoming events';
}

// Event Payments' scope -- the page, and its balances and payments CSVs, which
// must agree with it. '' = current events (the default), 'upcoming' (next 90
// days or running), 'recent' (ended in the last 90 days), 'all', or one
// event's id -- and 'archived' (4 Nov 2026, the shared EVENT_SCOPES above:
// archived events only). The default IS isCurrentEventRow() -- the rule every other staff
// page uses (two weeks after an event ends, a year ahead, never archived); it
// was "90 days each way" until 26 Oct 2026, which left Camp Celebrate 2027
// out of the balances while its registration was open (Script 6, 13.40). The
// 90-day choices go through isCurrentEventRow() with their own window, so an
// ARCHIVED event is never in a time scope (Script 5, 18 Oct 2026); 'all' and
// a chosen event still include it. Needs events.archived_at.
// The QuickBooks CSV does not use this: it is money received in a date range,
// across every event (app/admin/exports/payments/route.js).
export function inPaymentsScope(ev, scope, now = Date.now()) {
  if (scope === 'all') return true;
  if (!ev) return !scope; // registrations with no event: default + all only
  if (scope === SCOPE_ARCHIVED) return Boolean(ev.archived_at);
  if (scope && scope !== 'upcoming' && scope !== 'recent') return ev.id === scope;
  if (!scope) return isCurrentEventRow(ev, eventWindow(now));
  const today = dateISO(0, now);
  const plus90 = dateISO(90, now);
  const minus90 = dateISO(-90, now);
  if (scope === 'upcoming') return isCurrentEventRow(ev, { cutoff: today, horizon: plus90 });
  return isCurrentEventRow(ev, { cutoff: minus90, horizon: today }) && (ev.ends_on ?? ev.starts_on ?? '9999') < today;
}

// ---------------------------------------------------------------------------
// THE BALANCE DUE DATE (decided by Larry, 30 September 2026).
//
// The balance-due date is a DATE ON THE EVENT (0096, 16 Oct 2026): July 1 for
// both camp weeks, set on Setup, published to families and not enforced.
// This replaces the 30 September rule (fourteen days before the week), which
// Larry's read-through overrode: "we publish July 1 as the due date." Events
// with no date return null, and every caller keeps the "staff will be in
// touch about the due date" wording for them.
// ---------------------------------------------------------------------------

// 16 Oct 2026 (0096): the due date is a DATE ON THE EVENT, set on Setup --
// July 1 for both camp weeks (Larry), a published date rather than an
// enforced one. The fourteen-days-before rule is gone; so is the SQL twin's
// arithmetic (balance_due_on() now reads the same column). Needs the event's
// `balance_due_on` -- select it wherever an event is read for money.
export function balanceDueOn(event) {
  return event?.balance_due_on ?? null;
}

// "Saturday, July 3, 2027" -- for sentences families read.
export function formatDueDate(iso) {
  if (!iso) return '';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
}

// "Jul 3, 2027" -- for tables and statements.
export function formatDueDateShort(iso) {
  if (!iso) return '';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric',
  });
}

// One day as staff and families read it, "Nov 15, 2026" (23 Nov 2026,
// review): dates of birth, "registered", a payment's day, the Submitted
// column. Pages printed the same day as "2026-11-15", "11/15/2026" and
// "Nov 15"; the computer form stays only in files (CSV) and sort keys. Takes
// a plain YYYY-MM-DD or a stored timestamp (read as its Morristown day, via
// dayInMorristown); '' for nothing. Pure -- client components may call it.
export function formatDay(value) {
  const day = dayInMorristown(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? formatDueDateShort(day) : day;
}

// Today's date in Morristown, YYYY-MM-DD. "Overdue" means the ministry's
// calendar day has passed the due date, not UTC's (which turns over at 8pm).
// Server components only -- see THE CLOCK above.
export function todayInMorristown(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(now));
}

// The Morristown calendar day of a stored timestamp, YYYY-MM-DD: what a page
// prints for "since", "asked", "printed" or a file name. A timestamp's first
// ten characters are its UTC day, which runs a day ahead every US evening
// (Script 5: a note written at 9pm read as tomorrow). A value that is already
// a plain date (received_on, a date column) is returned unchanged; '' for
// nothing. Pure -- it reads no clock, so client components may call it.
export function dayInMorristown(ts) {
  if (!ts) return '';
  const s = String(ts);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? s.slice(0, 10) : todayInMorristown(ms);
}

// A stored timestamp as a moment in ministry time, "Oct 22, 3:21 AM" -- what
// Recent Changes and Access changes print. Never the raw ISO string, whose
// clock is UTC (four or five hours ahead of Morristown). '' for nothing. Pure.
export function whenInMorristown(ts) {
  return ts
    ? new Date(ts).toLocaleString('en-US', {
        timeZone: 'America/New_York',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';
}

// ---------------------------------------------------------------------------
// The event's name as agreements and families read it (0081, Lawrence 30 Sep
// 2026): "Camp Celebrate, July 19–23, 2027". The program name drops a trailing
// year, since the dates carry it; dates are parsed by parts so a US timezone
// never moves a day.
// ---------------------------------------------------------------------------
function partsDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return { y, m, d, date: new Date(Date.UTC(y, m - 1, d)) };
}
const MONTH = (dt) => dt.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long' });

export function eventDateRange(startsOn, endsOn) {
  if (!startsOn) return '';
  const a = partsDate(startsOn);
  if (!endsOn || endsOn === startsOn) return `${MONTH(a.date)} ${a.d}, ${a.y}`;
  const b = partsDate(endsOn);
  if (a.y !== b.y) return `${MONTH(a.date)} ${a.d}, ${a.y} – ${MONTH(b.date)} ${b.d}, ${b.y}`;
  if (a.m !== b.m) return `${MONTH(a.date)} ${a.d} – ${MONTH(b.date)} ${b.d}, ${b.y}`;
  return `${MONTH(a.date)} ${a.d}–${b.d}, ${b.y}`;
}

export function eventLabel(event) {
  if (!event) return 'this event';
  const program = programOf(event.name).replace(/\s+(19|20)\d\d$/, '').trim() || 'this event';
  const dates = eventDateRange(event.starts_on ?? event.startsOn, event.ends_on ?? event.endsOn);
  return dates ? `${program}, ${dates}` : program;
}

// An event's name as a dropdown lists it (Lawrence, 4 Nov 2026): with the
// year added when the name does not already carry it, so "TEST retreat"
// still says which one once there are several years of them. A native
// <option> takes plain text only, hence a dot rather than grey type.
export function eventNameWithYear(event) {
  const name = String(event?.name ?? '');
  const year = String(event?.starts_on ?? event?.startsOn ?? '').slice(0, 4);
  return /^\d{4}$/.test(year) && !name.includes(year) ? `${name} · ${year}` : name;
}

// An agreement's words for one event. Version 2 agreements carry {{event}};
// older versions have none and come back unchanged.
export function agreementText(body, event) {
  return String(body ?? '').replaceAll('{{event}}', eventLabel(event));
}

// The day volunteers arrive: a day before campers for Camp Celebrate
// (orientation), otherwise the start date. ISO string or null.
export function volunteerArrivesOn(event) {
  return event?.volunteer_arrives_on ?? event?.volunteerArrivesOn ?? null;
}

// A short form of an event name for a narrow column: "Camp Celebrate 2027 —
// Week 2" reads "CC 2027 · Wk 2", "Adult Adventure Retreat 2026" reads
// "AAR 2026". Anything else comes back whole. The full name belongs in a
// title attribute beside it, so hovering still tells the whole story. Asked
// for on 14 Oct 2026: the Rosters event column was wrapping to four lines.
export function shortEventName(name) {
  const n = String(name ?? '');
  let m = n.match(/^Camp Celebrate (\d{4})\s+—\s+Week (\d+)$/);
  if (m) return `CC ${m[1]} · Wk ${m[2]}`;
  m = n.match(/^Adult Adventure Retreat (\d{4})$/);
  if (m) return `AAR ${m[1]}`;
  return n;
}

// ---------------------------------------------------------------------------
// The days an activity's times may fall on (0119, Lawrence 22 Oct 2026): the
// event's first day to its last, starting on the volunteers' arrival day when
// that is earlier (orientation-evening sittings are real). Week 1's only Salon
// sitting was dated four days before the week, and nothing said no. The
// browser's date input, the server action and a trigger on activity_slots all
// hold this one range. { first, last } as ISO dates, or null when the event's
// dates are not known. Pure -- client components may call it.
// ---------------------------------------------------------------------------
export function activityDayBounds(event) {
  const start = event?.starts_on ?? event?.startsOn ?? '';
  const end = event?.ends_on ?? event?.endsOn ?? '';
  if (!start || !end) return null;
  const arrives = volunteerArrivesOn(event);
  return { first: arrives && arrives < start ? arrives : start, last: end };
}

// "Mon 19 Jul" -- the day form the slot range is written in (the trigger in
// 0119 prints the same with to_char 'Dy FMDD Mon'). Parsed by parts, so no
// timezone moves the day.
export function formatDayShort(iso) {
  if (!iso) return '';
  const { date } = partsDate(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  // Fixed names rather than toLocaleDateString: en-GB says "Sept", Postgres "Sep".
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    date.getUTCMonth()
  ];
  return `${wd} ${date.getUTCDate()} ${mon}`;
}

// The sentence a refused slot gets, word for word the trigger's.
export function slotOutsideEventMessage(activityName, eventName, bounds) {
  return `A time for ${activityName || 'this activity'} must fall during ${
    eventName || 'its event'
  }: ${formatDayShort(bounds.first)} to ${formatDayShort(bounds.last)}.`;
}
