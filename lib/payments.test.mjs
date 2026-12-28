import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depositOwedCents, firstPaymentCents, registrationDepositCents } from './payments.js';

const two = [
  { person_id: 'a', status: 'submitted' },
  { person_id: 'b', status: 'submitted' },
];

test('depositOwedCents: a granted scholarship pays toward the deposit first (0168)', () => {
  const base = { perPersonCents: 5000, participants: two, balanceCents: 99000 };
  assert.equal(registrationDepositCents(base), 10000);
  assert.equal(depositOwedCents(base), 10000);
  assert.equal(depositOwedCents({ ...base, scholarshipCents: 5000 }), 5000);
  assert.equal(depositOwedCents({ ...base, scholarshipCents: 20000 }), 0);
  // Never more than the balance.
  assert.equal(depositOwedCents({ ...base, balanceCents: 3000 }), 3000);
});

test('firstPaymentCents: the deposit owed, or the usual deposit once a scholarship covered it', () => {
  const base = { perPersonCents: 5000, participants: two, balanceCents: 99000 };
  assert.equal(firstPaymentCents({ ...base, scholarshipCents: 5000 }), 5000);
  assert.equal(firstPaymentCents({ ...base, scholarshipCents: 10000 }), 10000);
});

// 8 Dec 2026: "cover the fee" at the nonprofit card rate, 2.2% + 30c, grossed
// up so the ministry keeps the whole gift; bank 0.8%, never more than $5.
test('cover the fee uses the nonprofit card rate', async () => {
  const { coverFeeCents } = await import('./payments.js');
  assert.equal(coverFeeCents(5000, 'card'), 144); // $50 gift: $1.44, not the old $1.81
  assert.equal(coverFeeCents(10000, 'card'), 256); // $100: $2.56
  assert.equal(coverFeeCents(5000, 'bank'), 41); // $50 by bank: 41c
  assert.equal(coverFeeCents(100000, 'bank'), 500); // capped at $5
  assert.equal(coverFeeCents(0, 'card'), 0);
  // The ministry is left with the gift after Stripe's cut.
  const gross = 5000 + coverFeeCents(5000, 'card');
  assert.ok(gross - Math.round(gross * 0.022 + 30) >= 5000);
});

test('familyDiscountCents: one share per person from the setting on, as recalc_family_discount() does', async () => {
  const { familyDiscountCents } = await import('./payments.js');
  // Camp Celebrate 2027 as set on Setup: $520 a person, $200 off from the third.
  const camp = { feeCents: 52000, fromPerson: 3, amountCents: 20000 };
  assert.equal(familyDiscountCents({ ...camp, people: 0 }), 0);
  assert.equal(familyDiscountCents({ ...camp, people: 2 }), 0);
  assert.equal(familyDiscountCents({ ...camp, people: 3 }), 20000);
  assert.equal(familyDiscountCents({ ...camp, people: 5 }), 60000);
  // Never more than a person's fee.
  assert.equal(familyDiscountCents({ ...camp, people: 3, feeCents: 15000 }), 15000);
  // Off: no amount, no fee, or no setting.
  assert.equal(familyDiscountCents({ ...camp, people: 4, amountCents: 0 }), 0);
  assert.equal(familyDiscountCents({ ...camp, people: 4, feeCents: 0 }), 0);
  assert.equal(familyDiscountCents({ ...camp, people: 4, fromPerson: null }), 0);
  assert.equal(familyDiscountCents(), 0);
});
