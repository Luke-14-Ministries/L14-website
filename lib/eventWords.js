// Words that change with the kind of event, and the "full" notes the public
// pages and the registration wizard share. Pure: no database, no React, so
// server pages, the client wizard and node --test can all import it.
//
// Two jobs, both from the 8 Dec 2026 review of what Setup says against what
// the public pages say:
//
// 1. CAMP OR RETREAT. The wizard serves every event, but it said "coming to
//    camp" and "Please choose a camp week" to people registering for the
//    Adult Adventure Retreat. eventWords() picks the words from the
//    event_type of what is on offer, the same way theEvent() in
//    lib/reminders/templates.js adapts the emails: camp words for camp weeks
//    (and for a row with no type, as the emails do), retreat words for a
//    retreat, plain words for anything else or a mix.
//
// 2. FULL. Staff tick "Tell families this event is full" on Setup
//    (events.waitlist_notice_at, 0184). Registration stays open and a new
//    registration joins the waiting list. These helpers word that note per
//    event, so a camp with one full week and one open week reads right.

const isCampType = (t) => !t || t === 'camp_week';

// 'camp' | 'retreat' | 'event' for a list of event_type values (or one).
export function eventKind(types) {
  const list = Array.isArray(types) ? types : [types];
  if (list.every(isCampType)) return 'camp';
  if (list.every((t) => t === 'retreat')) return 'retreat';
  return 'event';
}

const WORDS = {
  camp: {
    theEvent: 'camp',
    atEvent: 'at camp',
    duringEvent: 'during camp',
    beforeEvent: 'before camp',
    comingTo: 'coming to camp',
    Staff: 'Camp staff',
    staff: 'camp staff',
    Leaders: 'Camp leaders',
    leadersAt: 'program leaders at camp',
    chooseMessage: 'Please choose a camp week before submitting.',
  },
  retreat: {
    theEvent: 'the retreat',
    atEvent: 'at the retreat',
    duringEvent: 'during the retreat',
    beforeEvent: 'before the retreat',
    comingTo: 'coming to the retreat',
    Staff: 'Our staff',
    staff: 'our staff',
    Leaders: 'Retreat leaders',
    leadersAt: 'leaders at the retreat',
    chooseMessage: 'Please choose a date before submitting.',
  },
  event: {
    theEvent: 'the event',
    atEvent: 'at the event',
    duringEvent: 'during the event',
    beforeEvent: 'before the event',
    comingTo: 'coming to the event',
    Staff: 'Our staff',
    staff: 'our staff',
    Leaders: 'Our leaders',
    leadersAt: 'our leaders',
    chooseMessage: 'Please choose an event before submitting.',
  },
};

// The words for what is on offer: { kind, theEvent, atEvent, ... }.
export function eventWords(types) {
  const kind = eventKind(types);
  return { kind, ...WORDS[kind] };
}

// "Week 1" from "Camp Celebrate 2027 — Week 1"; the whole name when there is
// no " — " part.
export function sessionLabel(name) {
  const n = String(name ?? '').trim();
  const part = n.split(' — ')[1];
  return part ? part.trim() : n;
}

// The note for one event (a week in the wizard's picker).
export const FULL_NOTE = 'Full. Registering now joins the waiting list.';

// The note for a program's card on the Register page, from its open events
// as [{ name, full }]. null when none is full. Every event full: the plain
// note. Some full: names them, so the open week still reads as open.
export function programFullNote(events) {
  const list = events ?? [];
  const full = list.filter((e) => e.full);
  if (full.length === 0) return null;
  if (full.length === list.length) return FULL_NOTE;
  const names = full.map((e) => sessionLabel(e.name));
  const joined = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return full.length === 1
    ? `${joined} is full. Registering for it joins the waiting list.`
    : `${joined} are full. Registering for them joins the waiting list.`;
}

// What a home page program card's badge says about registration, from
// getCampFacts() / getRetreatFacts(). null when there is nothing to say.
// A camp's weeks carry their own `full`; a retreat has only the top-level one.
export function homeRegistrationLine(facts) {
  if (!facts) return null;
  if (facts.state === 'open') {
    if (facts.full) return 'Full: registering joins the waiting list';
    const fullWeeks = (facts.weeks ?? []).filter((w) => w.full).map((w) => sessionLabel(w.name));
    if (fullWeeks.length > 0) {
      return `Registration open (${fullWeeks.join(' and ')} full)`;
    }
    return 'Registration open';
  }
  if (facts.state === 'soon') return facts.opensOn ? `Registration opens ${facts.opensOn}` : 'Registration opens soon';
  return null;
}

// One value when every item has the same non-blank one, else null. For a
// Setup note (the arrival note) shared by a camp's weeks.
export function sharedValue(values) {
  const list = (values ?? []).map((v) => String(v ?? '').trim());
  if (list.length === 0 || list.some((v) => !v)) return null;
  return new Set(list).size === 1 ? list[0] : null;
}
