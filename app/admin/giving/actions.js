'use server';

// Recording a mailed check or cash DONATION. Runs as the signed-in staff
// member; the gifts_manual_insert policy (migration 0010) is the real gate --
// it requires the giving grant (admin, or can_view_giving) and allows only the
// check/cash/other methods. Online gifts come exclusively from the Stripe
// webhook.

import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { getStaff, can } from '@/lib/staff';
import { getStripe } from '@/lib/stripe/server';
import { todayInMorristown } from '@/lib/events';
import { withReason } from '@/lib/dbErrors';
import { MAX_MANUAL_CENTS, receivedOnProblem, requestKeyOf } from '@/lib/manualMoney';
import { DONATION_FUNDS } from '@/lib/funds';

const MANUAL_METHODS = ['check', 'cash', 'other'];

export async function recordManualGift({ donorName, email, amountCents, fund, method, receivedOn, note, requestKey }) {
  const staff = await getStaff();
  if (!can(staff, 'write:giving')) {
    return { ok: false, error: 'You don’t have access to record gifts.' };
  }
  if (!MANUAL_METHODS.includes(method)) {
    return { ok: false, error: 'Method must be check, cash, or other.' };
  }
  const amt = Math.round(Number(amountCents));
  if (!Number.isFinite(amt) || amt < 1) {
    return { ok: false, error: 'Please enter an amount greater than zero.' };
  }
  if (amt > MAX_MANUAL_CENTS) {
    return { ok: false, error: 'That amount is over $50,000, which looks like a typo. Check it and try again.' };
  }
  const dateProblem = receivedOnProblem(receivedOn);
  if (dateProblem) return { ok: false, error: dateProblem };
  // One of the Donate page's funds (lib/funds.js), the list the form offers;
  // blank is the first, as before. A typed fund would split the Giving
  // page's totals and the QuickBooks export by a misspelling.
  const chosenFund = fund || DONATION_FUNDS[0];
  if (!DONATION_FUNDS.includes(chosenFund)) {
    return { ok: false, error: 'Choose one of the funds on the list.' };
  }

  const supabase = await createClient();
  const { error } = await supabase.from('gifts').insert({
    donor_name: donorName?.trim() || null,
    email: email?.trim() || null,
    amount_cents: amt,
    fund: chosenFund,
    method,
    status: 'succeeded',
    received_on: receivedOn || todayInMorristown(),
    recorded_by: staff.userId,
    note: note?.trim() ? note.trim() : null,
    request_key: requestKeyOf(requestKey),
  });
  if (error) {
    if (error.code === '23505') {
      return { ok: false, duplicate: true, error: 'This was already recorded. Refresh the page.' };
    }
    return { ok: false, error: withReason('The gift could not be recorded.', error) };
  }

  revalidatePath('/admin/giving');
  return { ok: true };
}

// Refunding an ONLINE gift from this page (0194, Lawrence 8 Dec 2026: no more
// going out to Stripe for it). Always the whole gift. The order matters:
//   1. request_gift_refund() reserves it in the database (Giving write, a
//      strong session, a reason; refused while another request is open or
//      once it has been refunded), and records who asked and why;
//   2. Stripe is asked for the refund; if it refuses, the reservation is
//      released and nothing has changed;
//   3. Stripe's refund id is kept with the gift.
// The gift reads Refunded when stripe-refund-webhook hears Stripe confirm it
// (a card in about a minute, a bank account in a few days), the same path a
// refund made in Stripe's dashboard takes, so the year-end statement drops it.
// For a monthly gift, staff can also stop the monthly gift: the subscription
// is cancelled in Stripe now, and stripe-giving-webhook emails the donor and
// giving@ as it does for any cancel.
const PLAIN_REFUSALS = new Set(['42501', '22023', '55P03', 'P0002']);

export async function refundGift({ giftId, reason, stopMonthly = false }) {
  const staff = await getStaff();
  if (!can(staff, 'write:giving')) {
    return { ok: false, error: 'You don’t have access to refund gifts.' };
  }
  if (typeof giftId !== 'string' || !/^[0-9a-f-]{36}$/i.test(giftId)) {
    return { ok: false, error: 'That gift was not found. Refresh the page.' };
  }
  const why = (reason || '').trim();
  if (why.length < 5) return { ok: false, error: 'Please give a short reason for the refund.' };

  const stripe = getStripe();
  if (!stripe) {
    console.error('refundGift: STRIPE_SECRET_KEY is not set.');
    return { ok: false, error: 'Refunds aren’t set up on this site, so nothing was refunded. Tell an administrator.' };
  }

  const supabase = await createClient();
  const { data: rows, error: reserveError } = await supabase.rpc('request_gift_refund', {
    p_gift: giftId,
    p_reason: why,
  });
  if (reserveError) {
    console.error('refundGift reserve:', reserveError.code, reserveError.message);
    return {
      ok: false,
      error: PLAIN_REFUSALS.has(reserveError.code)
        ? reserveError.message
        : withReason('The refund could not be started, so nothing was refunded.', reserveError),
    };
  }
  const r = Array.isArray(rows) ? rows[0] : rows;
  if (!r?.payment_intent) {
    return { ok: false, error: 'The refund could not be started, so nothing was refunded. Refresh the page.' };
  }

  let refund;
  try {
    refund = await stripe.refunds.create(
      {
        payment_intent: r.payment_intent,
        reason: 'requested_by_customer',
        metadata: {
          gift_id: giftId,
          refunded_by: staff.userId,
          recorded_reason: why.slice(0, 400),
        },
      },
      // One key per reservation: a retry after a dropped connection gets the
      // refund Stripe already made, never a second one.
      { idempotencyKey: `gift-refund:${giftId}:${new Date(r.requested_at).getTime()}` }
    );
  } catch (e) {
    console.error('refundGift stripe:', e?.type, e?.code, e?.message);
    const { error: releaseError } = await supabase.rpc('release_gift_refund', { p_gift: giftId });
    if (releaseError) console.error('refundGift release:', releaseError.message, { gift: giftId });
    if (e?.code === 'charge_already_refunded') {
      return {
        ok: false,
        error: 'Stripe says this gift has already been refunded. It will show Refunded here once Stripe’s notice arrives.',
      };
    }
    return {
      ok: false,
      error: 'Stripe did not accept the refund, so nothing was sent. Check the gift in Stripe, then try again.',
    };
  }

  const { error: idError } = await supabase.rpc('set_gift_refund_id', { p_gift: giftId, p_refund_id: refund.id });
  // Not fatal: the money has gone back and the webhook will mark the gift.
  if (idError) console.error('refundGift refund id:', idError.message, { gift: giftId, refund: refund.id });

  // Stop the monthly gift too, when asked.
  let stopped = null;
  if (stopMonthly) {
    stopped = await stopMonthlyForGift(supabase, stripe, giftId, staff.userId);
  }

  revalidatePath('/admin/giving');
  revalidatePath('/admin/giving/monthly');
  return { ok: true, refundStatus: refund.status, stopped };
}

// Cancels the gift's monthly subscription in Stripe now. Returns 'stopped',
// 'already' (nothing left to stop) or 'failed'; never throws, because the
// refund before it has already happened.
async function stopMonthlyForGift(supabase, stripe, giftId, staffId) {
  const { data: gift, error } = await supabase
    .from('gifts')
    .select('recurring_gift_id, recurring_gifts ( stripe_subscription_id, status )')
    .eq('id', giftId)
    .maybeSingle();
  if (error) {
    console.error('refundGift stop (read):', error.message);
    return 'failed';
  }
  const sub = gift?.recurring_gifts;
  if (!sub?.stripe_subscription_id || sub.status === 'canceled') return 'already';
  try {
    await stripe.subscriptions.cancel(sub.stripe_subscription_id, {
      cancellation_details: { comment: `Stopped from the staff Giving page with a refund (${staffId}).` },
    });
    return 'stopped';
  } catch (e) {
    console.error('refundGift stop (stripe):', e?.type, e?.code, e?.message);
    return e?.code === 'resource_missing' ? 'already' : 'failed';
  }
}
