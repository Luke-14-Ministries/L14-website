// Run with: npm run test:lib   (node --test, no packages needed)
// The readers stripe-giving-webhook uses on Stripe's invoice and subscription
// objects (supabase/functions/_shared/giving_stripe.js). The shapes below are
// written from Stripe's API reference for 2025-03-31 onward and the older
// ones; they still need proving against real test-mode events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  idOf,
  invoiceSubscriptionId,
  invoiceSubscriptionMetadata,
  invoicePaymentIntentId,
  paymentIntentFromInvoicePayments,
  invoicePaidCents,
  invoicePaidAt,
  invoiceAttemptCount,
  invoiceNextAttempt,
  ministryDay,
  subscriptionPeriodEnd,
  subscriptionMonthlyCents,
  ourStatus,
  isMonthlyGiftMetadata,
  centsFrom,
} from '../supabase/functions/_shared/giving_stripe.js';

const md = { gift: '1', monthly: '1', fund: 'Camp Celebrate', profile_id: '' };

const endiveInvoice = {
  id: 'in_1',
  amount_paid: 2583,
  attempt_count: 1,
  next_payment_attempt: null,
  status_transitions: { paid_at: 1796774400 }, // 2026-12-09 00:00 UTC
  parent: {
    type: 'subscription_details',
    subscription_details: { subscription: 'sub_1', metadata: md },
  },
  lines: { data: [{ parent: { subscription_item_details: { subscription: 'sub_1' } } }] },
  payments: {
    data: [
      { status: 'canceled', payment: { type: 'payment_intent', payment_intent: 'pi_old' } },
      { status: 'paid', payment: { type: 'payment_intent', payment_intent: { id: 'pi_paid' } } },
    ],
  },
};

test('idOf takes a string or an expanded object', () => {
  assert.equal(idOf('sub_1'), 'sub_1');
  assert.equal(idOf({ id: 'sub_2' }), 'sub_2');
  assert.equal(idOf(null), null);
  assert.equal(idOf({}), null);
});

test('the subscription id, current shape first, then lines, then the old field', () => {
  assert.equal(invoiceSubscriptionId(endiveInvoice), 'sub_1');
  assert.equal(
    invoiceSubscriptionId({ lines: { data: [{ parent: { subscription_item_details: { subscription: 'sub_L' } } }] } }),
    'sub_L'
  );
  assert.equal(invoiceSubscriptionId({ subscription: 'sub_old' }), 'sub_old');
  assert.equal(invoiceSubscriptionId({ parent: { subscription_details: { subscription: { id: 'sub_x' } } } }), 'sub_x');
  assert.equal(invoiceSubscriptionId({ lines: { data: [] } }), null);
  assert.equal(invoiceSubscriptionId(null), null);
});

test('the subscription metadata copied onto the invoice', () => {
  assert.deepEqual(invoiceSubscriptionMetadata(endiveInvoice), md);
  assert.deepEqual(invoiceSubscriptionMetadata({ subscription_details: { metadata: { a: '1' } } }), { a: '1' });
  assert.deepEqual(invoiceSubscriptionMetadata({}), {});
});

test('the PaymentIntent that paid the invoice', () => {
  assert.equal(invoicePaymentIntentId(endiveInvoice), 'pi_paid');
  assert.equal(invoicePaymentIntentId({ payment_intent: 'pi_legacy' }), 'pi_legacy');
  assert.equal(invoicePaymentIntentId({ payments: { data: [] } }), null);
  assert.equal(paymentIntentFromInvoicePayments(endiveInvoice.payments), 'pi_paid');
  assert.equal(paymentIntentFromInvoicePayments([{ status: 'open', payment: { payment_intent: 'pi_open' } }]), 'pi_open');
  assert.equal(paymentIntentFromInvoicePayments(null), null);
});

test('amounts, dates and attempts', () => {
  assert.equal(invoicePaidCents(endiveInvoice), 2583);
  assert.equal(invoicePaidCents({ amount_paid: 0 }), 0);
  assert.equal(invoicePaidCents({}), 0);
  assert.equal(invoicePaidAt(endiveInvoice), 1796774400);
  assert.equal(invoicePaidAt({ status_transitions: { paid_at: null } }), null);
  assert.equal(invoiceAttemptCount({ attempt_count: 3 }), 3);
  assert.equal(invoiceAttemptCount({}), 0);
  assert.equal(invoiceNextAttempt({ next_payment_attempt: 1797000000 }), 1797000000);
  assert.equal(invoiceNextAttempt(endiveInvoice), null);
});

test('the ministry day, not UTC', () => {
  // 00:00 UTC on 9 Dec is still 8 Dec in Morristown.
  assert.equal(ministryDay(1796774400), '2026-12-08');
  assert.equal(ministryDay(null), null);
  assert.equal(ministryDay(0), null);
});

test('the next charge: the items period end, then the old field', () => {
  assert.equal(
    subscriptionPeriodEnd({ items: { data: [{ current_period_end: 1799000000 }, { current_period_end: 1798000000 }] } }),
    1798000000
  );
  assert.equal(subscriptionPeriodEnd({ current_period_end: 1797500000, items: { data: [{}] } }), 1797500000);
  assert.equal(subscriptionPeriodEnd({}), null);
});

test('what a subscription charges each month', () => {
  assert.equal(subscriptionMonthlyCents({ items: { data: [{ price: { unit_amount: 2583 }, quantity: 1 }] } }), 2583);
  assert.equal(subscriptionMonthlyCents({ items: { data: [{ price: { unit_amount: 500 }, quantity: 2 }] } }), 1000);
  assert.equal(subscriptionMonthlyCents({ items: { data: [{ plan: { amount: 700 } }] } }), 700);
  assert.equal(subscriptionMonthlyCents({ items: { data: [] } }), null);
});

test('Stripe statuses as ours', () => {
  assert.equal(ourStatus('active'), 'active');
  assert.equal(ourStatus('incomplete'), 'active');
  assert.equal(ourStatus('past_due'), 'past_due');
  assert.equal(ourStatus('unpaid'), 'past_due');
  assert.equal(ourStatus('canceled'), 'canceled');
  assert.equal(ourStatus('incomplete_expired'), 'canceled');
  assert.equal(ourStatus('something_new'), null);
});

test('only our monthly gifts are ours', () => {
  assert.equal(isMonthlyGiftMetadata(md), true);
  assert.equal(isMonthlyGiftMetadata({ gift: '1' }), false);
  assert.equal(isMonthlyGiftMetadata({ kind: 'plan_deposit' }), false);
  assert.equal(isMonthlyGiftMetadata(null), false);
  assert.equal(centsFrom('2500'), 2500);
  assert.equal(centsFrom(''), 0);
  assert.equal(centsFrom('-5'), 0);
});
