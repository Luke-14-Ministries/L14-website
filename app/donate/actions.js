'use server';

// Creates a Stripe Checkout Session for a donation.
//
// Unlike camp payments, a gift needs NO login -- a donor who has never touched
// the registration system can give. If someone IS logged in, the gift is linked
// to their profile so it appears in their dashboard giving history. The
// stripe-webhook Edge Function records the gift once the money moves.
//
// "Cover the fee" on a GIFT simply increases the gift -- it is all donation,
// all deductible -- so the total is recorded as one amount rather than being
// tracked separately the way camp-payment fee covers are.
//
// MONTHLY GIFTS (0192, Lawrence 8 Dec 2026): frequency 'monthly' starts a
// Stripe subscription instead, behind MONTHLY_GIVING (off / staff / on; the
// server checks it again here, whatever the form sent). $5 minimum, the same
// cap. The subscription's own metadata carries the fund and the amounts, so
// stripe-giving-webhook can record every month's charge from it. The live
// stripe-webhook ignores these sessions: it records a gift only with a
// PaymentIntent, and a subscription-mode session has none.

import { headers } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { getStripe } from '@/lib/stripe/server';
import { coverFeeCents } from '@/lib/payments';
import { verifyTurnstile } from '@/lib/turnstile';
import { siteOrigin } from '@/lib/origin';
import { DONATION_FUNDS } from '@/lib/funds';
import { giftAmountProblem, monthlyGivingMode, monthlyOffered } from '@/lib/giving';
import { getStaff } from '@/lib/staff';
import { myHouseholdIds } from '@/lib/myHousehold';

// The server-side whitelist is the same list the form shows (lib/funds.js).
// Imported, not exported from here: a 'use server' file may only export async
// functions -- any other export crashes the page at runtime.
const FUNDS = DONATION_FUNDS;

// The minimums and the cap (security audit L2, 18 Oct 2026: $50,000 online,
// because above it card testers get an easy probe) are lib/giving.js, shared
// with the form.

export async function createDonationCheckout({ amountCents, fund, method, coverFee, captchaToken, frequency = 'once' }) {
  if (method !== 'card' && method !== 'bank') {
    return { ok: false, error: 'Please choose a payment method.' };
  }
  if (frequency !== 'once' && frequency !== 'monthly') {
    return { ok: false, error: 'Please choose One-Time or Monthly.' };
  }
  const monthly = frequency === 'monthly';
  if (monthly) {
    // The flag, checked here as well as on the page: with it off a crafted
    // request is refused, and with it on "staff" only signed-in staff pass.
    const mode = monthlyGivingMode(process.env.MONTHLY_GIVING);
    const staff = mode === 'staff' ? await getStaff() : null;
    if (!monthlyOffered(mode, Boolean(staff))) {
      return { ok: false, error: 'Monthly giving is not available yet. Please choose One-Time.' };
    }
  }
  const base = Math.round(Number(amountCents));
  const amountProblem = giftAmountProblem(base, frequency);
  if (amountProblem) return { ok: false, error: amountProblem };
  const chosenFund = FUNDS.includes(fund) ? fund : FUNDS[0];
  // After the amount checks, so the cap's own sentence shows even where Stripe
  // is not configured (a local test machine).
  const stripe = getStripe();
  if (!stripe) {
    return { ok: false, error: 'Online giving is not switched on yet. Please check back soon.' };
  }

  // Logged in? Link the gift to them (and let Stripe pre-fill their email).
  // Not logged in is fine -- Stripe collects the email at checkout.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const fee = coverFee ? coverFeeCents(base, method) : 0;
  const total = base + fee; // all of it is the gift

  const h = await headers();
  // The bot check, as on the contact form (lib/turnstile.js). Gift checkout
  // needs no login, so without it the page is a free card-testing endpoint.
  // Unlike Contact it stays shut when the check cannot run on the live site
  // (23 Nov 2026): a laptop or a preview without the keys still works.
  const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || undefined;
  // On the live site it is shut whenever the check cannot run, keys missing
  // included (security review, 8 Dec 2026): an open Donate form is a free
  // card-testing endpoint. Both keys were confirmed in Vercel Production on
  // 24 Nov, so the 24 Nov fallback that let a missing key through is gone; a
  // missing key now shows as refused gifts and Setup's NOT RUNNING line.
  const check = await verifyTurnstile(captchaToken, ip, {
    failOpen: process.env.VERCEL_ENV !== 'production',
    action: 'donate',
  });
  if (check.unavailable) {
    return {
      ok: false,
      error: 'Online giving is having trouble just now. Please try again in a few minutes, or give by mail with the form on this page.',
    };
  }
  if (!check.ok) {
    return { ok: false, error: 'That check timed out. Please check the box again and press Give.', retryCaptcha: true };
  }

  // Stripe's return addresses: the site's own, never the request's Host
  // header (lib/origin.js, 23 Nov 2026).
  const origin = await siteOrigin();

  const metadata = {
    gift: '1',
    fund: chosenFund,
    base_cents: String(total), // the whole amount is the donation
    method,
    profile_id: user?.id ?? '',
  };

  // Receipts go to the household's CONTACT email, not the sign-in email
  // (CLAUDE.md: everything the ministry sends goes there; Lawrence, 8 Dec
  // 2026, after his test monthly receipt went to his login address). The
  // sign-in email is the fallback when the household has none.
  let donorEmail = user?.email ?? null;
  if (user) {
    const { ids } = await myHouseholdIds(supabase);
    if (ids?.length) {
      const { data: hh, error: hhErr } = await supabase
        .from('households')
        .select('email')
        .in('id', ids)
        .not('email', 'is', null)
        .limit(1)
        .maybeSingle();
      if (hhErr) console.error('createDonationCheckout (contact email):', hhErr.message);
      else if (hh?.email) donorEmail = hh.email;
    }
  }

  if (monthly) {
    // A signed-in donor who already has a Stripe customer from an earlier
    // monthly gift keeps it, so one portal shows all their monthly gifts.
    // Their own rows only (an explicit profile filter, not RLS alone: staff
    // with Giving read can read every row).
    let customer = null;
    if (user) {
      const { data: prior, error: priorErr } = await supabase
        .from('recurring_gifts')
        .select('stripe_customer_id')
        .eq('profile_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      // Not fatal: Stripe makes a new customer instead, and the error is logged.
      if (priorErr) console.error('createDonationCheckout (prior customer):', priorErr.message);
      customer = prior?.stripe_customer_id ?? null;
    }
    // A returning monthly giver keeps their Stripe customer; make sure its
    // email is the contact email, so the next receipts go there too.
    if (customer && donorEmail) {
      try {
        await stripe.customers.update(customer, { email: donorEmail });
      } catch (e) {
        console.error('createDonationCheckout (customer email):', e?.type, e?.message);
      }
    }
    const monthlyMetadata = {
      ...metadata,
      monthly: '1',
      gift_cents: String(base),
      fee_cover_cents: String(fee),
    };
    try {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        allowed_payment_method_types: method === 'bank' ? ['us_bank_account'] : ['card'],
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'usd',
              unit_amount: total,
              recurring: { interval: 'month' },
              product_data: { name: `Monthly donation: ${chosenFund}` },
            },
          },
        ],
        ...(customer ? { customer } : donorEmail ? { customer_email: donorEmail } : {}),
        success_url: `${origin}/donate/thank-you/?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/donate/`,
        metadata: monthlyMetadata,
        subscription_data: {
          metadata: monthlyMetadata,
          description: `Monthly donation to Luke 14 Ministries: ${chosenFund}`,
        },
      });
      return { ok: true, url: session.url };
    } catch (e) {
      console.error('createDonationCheckout (monthly):', e?.type, e?.code, e?.message);
      return { ok: false, error: 'We could not start the monthly gift. Please try again in a minute.' };
    }
  }

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      allowed_payment_method_types: method === 'bank' ? ['us_bank_account'] : ['card'],
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: total,
            product_data: { name: `Donation: ${chosenFund}` },
          },
        },
      ],
      ...(donorEmail ? { customer_email: donorEmail } : {}),
      success_url: `${origin}/donate/thank-you/?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/donate/`,
      metadata,
      payment_intent_data: { metadata },
    });
    return { ok: true, url: session.url };
  } catch (e) {
    // The detail to the log; the donor gets words (audit L4).
    console.error('createDonationCheckout:', e?.type, e?.code, e?.message);
    return { ok: false, error: 'We could not start the gift. Please try again in a minute.' };
  }
}
