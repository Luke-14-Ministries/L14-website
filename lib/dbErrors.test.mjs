// Run with: npm run test:lib   (node --test, no packages needed)
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { familyError } from './dbErrors.js';

// familyError logs every error it is given; keep the test output quiet.
let realError;
beforeEach(() => {
  realError = console.error;
  console.error = () => {};
});
afterEach(() => {
  console.error = realError;
});

const HELP = ' Please try again, or email registration@luke14ministries.net if it keeps happening.';
const FALLBACK = "We couldn't save your registration.";

test('no error gives the fallback alone', () => {
  assert.equal(familyError('t', null, FALLBACK), FALLBACK);
});

test('our own raise exception sentences pass through', () => {
  assert.equal(
    familyError('t', { code: 'P0001', message: 'This household already has 5 invites waiting. Cancel one first.' }, FALLBACK),
    'This household already has 5 invites waiting. Cancel one first.'
  );
  assert.equal(familyError('t', { code: '22023', message: 'Write your reply first.' }, FALLBACK), 'Write your reply first.');
  assert.equal(
    familyError('t', { code: '42501', message: 'Enter your two-factor code first.' }, FALLBACK),
    'Enter your two-factor code first.'
  );
});

test("Postgres's own refusals never reach the family", () => {
  for (const err of [
    { code: '42501', message: 'new row violates row-level security policy for table "people"' },
    { code: '42501', message: 'permission denied for function family_cancel_payment_plan' },
    { code: '23505', message: 'duplicate key value violates unique constraint "registrations_household_event_key"' },
    { code: '23514', message: 'new row for relation "participant_money" violates check constraint "money_cap"' },
    { code: '23503', message: 'insert or update on table "people" violates foreign key constraint "people_household_id_fkey"' },
    { code: '22001', message: 'value too long for type character varying(500)' },
    { code: 'P0002', message: 'query returned no rows' },
    { code: '42703', message: 'column people.nickname does not exist' },
    { code: 'PGRST201', message: 'Could not embed because more than one relationship was found' },
  ]) {
    assert.equal(familyError('t', err, FALLBACK), FALLBACK + HELP, err.message);
  }
});

test('sentences our triggers raise under a constraint code pass through', () => {
  const oneRole =
    'One role per person per event: this person is already registered for this event as camper. Cancel that first, or pick a different person.';
  assert.equal(familyError('t', { code: '23505', message: oneRole }, FALLBACK), oneRole);
  const dob = 'Date of birth 0214-03-01 is not a real date — check the year (four digits, e.g. 2014).';
  assert.equal(familyError('t', { code: '23514', message: dob }, FALLBACK), dob);
  assert.equal(
    familyError('t', { code: '23514', message: 'Enter a percentage from 1 to 100.' }, FALLBACK),
    'Enter a percentage from 1 to 100.'
  );
});

test('a Stripe or network error gives the fallback', () => {
  const stripe = Object.assign(new Error('Invalid integer: 12.5'), { code: 'parameter_invalid_integer' });
  assert.equal(familyError('t', stripe, "We couldn't open the payment page."), "We couldn't open the payment page." + HELP);
  assert.equal(familyError('t', new Error('fetch failed'), FALLBACK), FALLBACK + HELP);
});

test('a lost session says so', () => {
  assert.equal(
    familyError('t', { code: 'P0001', message: 'not authenticated' }, FALLBACK),
    'You have been signed out. Please sign in again.'
  );
});
