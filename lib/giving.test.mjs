// Run with: npm run test:lib   (node --test, no packages needed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  giftAmountProblem,
  monthlyGivingMode,
  monthlyOffered,
  portalLoginUrl,
  MONTHLY_PRESETS,
  MAX_GIFT_CENTS,
} from './giving.js';

test('one-time gifts: $1 minimum, $50,000 cap', () => {
  assert.equal(giftAmountProblem(100, 'once'), null);
  assert.match(giftAmountProblem(99, 'once'), /at least \$1\.00/);
  assert.equal(giftAmountProblem(MAX_GIFT_CENTS, 'once'), null);
  assert.match(giftAmountProblem(MAX_GIFT_CENTS + 1, 'once'), /over \$50,000/);
  assert.match(giftAmountProblem('abc'), /at least \$1\.00/);
});

test('monthly gifts: $5 minimum, same cap', () => {
  assert.match(giftAmountProblem(499, 'monthly'), /monthly gift of at least \$5\.00/);
  assert.equal(giftAmountProblem(500, 'monthly'), null);
  assert.equal(giftAmountProblem(MAX_GIFT_CENTS, 'monthly'), null);
  assert.match(giftAmountProblem(MAX_GIFT_CENTS + 1, 'monthly'), /monthly gift over \$50,000/);
  assert.match(giftAmountProblem(NaN, 'monthly'), /at least \$5\.00/);
  assert.match(giftAmountProblem(-1000, 'monthly'), /at least \$5\.00/);
});

test('every monthly preset passes the rules', () => {
  assert.deepEqual(MONTHLY_PRESETS, [10, 25, 50, 100, 500]);
  for (const p of MONTHLY_PRESETS) assert.equal(giftAmountProblem(p * 100, 'monthly'), null);
});

test('MONTHLY_GIVING reads off unless it says staff or on', () => {
  assert.equal(monthlyGivingMode(undefined), 'off');
  assert.equal(monthlyGivingMode(''), 'off');
  assert.equal(monthlyGivingMode('yes'), 'off');
  assert.equal(monthlyGivingMode('OFF'), 'off');
  assert.equal(monthlyGivingMode(' Staff '), 'staff');
  assert.equal(monthlyGivingMode('on'), 'on');
});

test('who sees the Monthly option', () => {
  assert.equal(monthlyOffered('off', true), false);
  assert.equal(monthlyOffered('staff', false), false);
  assert.equal(monthlyOffered('staff', true), true);
  assert.equal(monthlyOffered('on', false), true);
});

test('portal login link: only a Stripe billing login address', () => {
  assert.equal(portalLoginUrl('https://billing.stripe.com/p/login/test_abc123'), 'https://billing.stripe.com/p/login/test_abc123');
  assert.equal(portalLoginUrl(' https://billing.stripe.com/p/login/aBc_9 '), 'https://billing.stripe.com/p/login/aBc_9');
  assert.equal(portalLoginUrl(''), null);
  assert.equal(portalLoginUrl(undefined), null);
  assert.equal(portalLoginUrl('http://billing.stripe.com/p/login/abc'), null);
  assert.equal(portalLoginUrl('https://evil.example/p/login/abc'), null);
  assert.equal(portalLoginUrl('javascript:alert(1)'), null);
});
