// Run with: npm run test:lib   (node --test, no packages needed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  eventKind,
  eventWords,
  sessionLabel,
  programFullNote,
  homeRegistrationLine,
  sharedValue,
  FULL_NOTE,
} from './eventWords.js';

test('eventKind: camp weeks (and a row with no type) are camp, as the emails read them', () => {
  assert.equal(eventKind(['camp_week', 'camp_week']), 'camp');
  assert.equal(eventKind([null]), 'camp');
  assert.equal(eventKind([]), 'camp');
  assert.equal(eventKind('camp_week'), 'camp');
});

test('eventKind: a retreat is a retreat; anything else or a mix is plain', () => {
  assert.equal(eventKind(['retreat']), 'retreat');
  assert.equal(eventKind('retreat'), 'retreat');
  assert.equal(eventKind(['dinner']), 'event');
  assert.equal(eventKind(['camp_week', 'retreat']), 'event');
});

test('eventWords: a retreat registrant never reads camp words (review 8 Dec 2026)', () => {
  const r = eventWords(['retreat']);
  assert.equal(r.comingTo, 'coming to the retreat');
  assert.equal(r.chooseMessage, 'Please choose a date before submitting.');
  assert.equal(r.Staff, 'Our staff');
  for (const v of Object.values(r)) assert.doesNotMatch(String(v), /\bcamp\b/i);
});

test('eventWords: camp weeks keep the wording the wizard always had', () => {
  const c = eventWords(['camp_week']);
  assert.equal(c.comingTo, 'coming to camp');
  assert.equal(c.chooseMessage, 'Please choose a camp week before submitting.');
  assert.equal(c.Staff, 'Camp staff');
  assert.equal(c.atEvent, 'at camp');
});

test('sessionLabel: the part after " — ", or the whole name', () => {
  assert.equal(sessionLabel('Camp Celebrate 2027 — Week 1'), 'Week 1');
  assert.equal(sessionLabel('Adult Adventure Retreat 2027'), 'Adult Adventure Retreat 2027');
  assert.equal(sessionLabel(null), '');
});

test('programFullNote: nothing when no event is full', () => {
  assert.equal(programFullNote([{ name: 'A — Week 1', full: false }]), null);
  assert.equal(programFullNote([]), null);
});

test('programFullNote: every event full gives the plain note', () => {
  assert.equal(programFullNote([{ name: 'Adult Adventure Retreat 2027', full: true }]), FULL_NOTE);
  assert.equal(
    programFullNote([
      { name: 'Camp Celebrate 2027 — Week 1', full: true },
      { name: 'Camp Celebrate 2027 — Week 2', full: true },
    ]),
    FULL_NOTE
  );
});

test('programFullNote: one full week beside an open one names only the full week', () => {
  assert.equal(
    programFullNote([
      { name: 'Camp Celebrate 2027 — Week 1', full: true },
      { name: 'Camp Celebrate 2027 — Week 2', full: false },
    ]),
    'Week 1 is full. Registering for it joins the waiting list.'
  );
  assert.equal(
    programFullNote([
      { name: 'X — Week 1', full: true },
      { name: 'X — Week 2', full: true },
      { name: 'X — Week 3', full: false },
    ]),
    'Week 1 and Week 2 are full. Registering for them joins the waiting list.'
  );
});

test('homeRegistrationLine: open, full, one week full, soon and nothing', () => {
  assert.equal(homeRegistrationLine(null), null);
  assert.equal(homeRegistrationLine({ state: 'open', full: false, weeks: [] }), 'Registration open');
  assert.equal(homeRegistrationLine({ state: 'open', full: true }), 'Full: registering joins the waiting list');
  assert.equal(
    homeRegistrationLine({
      state: 'open',
      full: false,
      weeks: [
        { name: 'Camp Celebrate 2027 — Week 1', full: true },
        { name: 'Camp Celebrate 2027 — Week 2', full: false },
      ],
    }),
    'Registration open (Week 1 full)'
  );
  assert.equal(homeRegistrationLine({ state: 'soon', opensOn: 'January 15, 2027' }), 'Registration opens January 15, 2027');
  assert.equal(homeRegistrationLine({ state: 'soon' }), 'Registration opens soon');
  assert.equal(homeRegistrationLine({ state: 'closed' }), null);
});

test('sharedValue: one note only when every week has the same one', () => {
  assert.equal(sharedValue(['Monday 2:00 PM', ' Monday 2:00 PM ']), 'Monday 2:00 PM');
  assert.equal(sharedValue(['Monday 2:00 PM', 'Tuesday 2:00 PM']), null);
  assert.equal(sharedValue(['Monday 2:00 PM', null]), null);
  assert.equal(sharedValue([]), null);
});
