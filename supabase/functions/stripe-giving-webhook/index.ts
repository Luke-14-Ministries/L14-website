// Stripe webhook for MONTHLY GIFTS (0192, Lawrence 8 Dec 2026).
//
// A separate function with its own endpoint and signing secret
// (STRIPE_GIVING_WEBHOOK_SECRET), so the live stripe-webhook that records
// one-time gifts and camp payments is never redeployed for this. Deploy it
// with verify_jwt off, as the other Stripe webhooks: Stripe signs the body,
// it sends no Supabase JWT, and constructEventAsync below is the check.
//
// The five events, all idempotent (Stripe retries; events arrive in any order):
//   checkout.session.completed    a Monthly checkout finished: the
//                                 recurring_gifts row is created (or synced)
//   invoice.paid                  one gifts row per invoice (unique
//                                 stripe_invoice_id), status succeeded,
//                                 received_on the ministry's day; the receipt
//                                 is claimed by stamping receipt_emailed_at,
//                                 so a retry never sends it twice
//   invoice.payment_failed        past_due, the attempt count, one email to
//                                 the donor and one alert to giving@ per
//                                 failing invoice
//   customer.subscription.updated sync status, amount, next date and a
//                                 scheduled cancel (one notice per cancel)
//   customer.subscription.deleted canceled, with the date (one notice)
//
// Every write first makes sure the recurring_gifts row exists, from the
// subscription as Stripe has it NOW (retrieved, not the event's copy), so it
// does not matter which event arrives first, and a late event cannot move a
// gift backwards. A database error answers 500 so Stripe retries; an email
// failure never does (the money is already recorded).
//
// Only subscriptions whose metadata says gift=1 and monthly=1 (set by
// createDonationCheckout in app/donate/actions.js) are ours; anything else
// is answered 200 "ignored".

import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import Stripe from 'npm:stripe@23.0.0';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { SITE, dollars, ministryToday } from '../_shared/plans.ts';
import {
  FUND_PREFERENCE_LINE,
  alertGiving,
  esc,
  giftTable,
  portalLoginUrl,
  sendGiftEmail,
  donorAddress,
} from '../_shared/giving.ts';
import {
  centsFrom,
  idOf,
  invoiceAttemptCount,
  invoiceNextAttempt,
  invoicePaidAt,
  invoicePaidCents,
  invoicePaymentIntentId,
  invoiceSubscriptionId,
  invoiceSubscriptionMetadata,
  isMonthlyGiftMetadata,
  ministryDay,
  ourStatus,
  paymentIntentFromInvoicePayments,
  subscriptionMonthlyCents,
  subscriptionPeriodEnd,
} from '../_shared/giving_stripe.js';

const DEFAULT_FUND = 'General Operating Fund';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RecurringGift = {
  id: string;
  profile_id: string | null;
  donor_name: string | null;
  email: string | null;
  stripe_customer_id: string;
  stripe_subscription_id: string;
  amount_cents: number;
  fund: string;
  method: 'card' | 'bank_transfer';
  status: 'active' | 'past_due' | 'canceled';
  next_charge_on: string | null;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
  failure_emailed_invoice_id: string | null;
  cancel_emailed_at: string | null;
};
const RG_COLUMNS =
  'id, profile_id, donor_name, email, stripe_customer_id, stripe_subscription_id, amount_cents, fund, method, status, next_charge_on, cancel_at_period_end, canceled_at, failure_emailed_invoice_id, cancel_emailed_at';

class DbError extends Error {}

function fail(where: string, message: string, status: number) {
  console.error(`[stripe-giving-webhook] ${where}: ${message}`);
  return new Response(`${where}: ${message}`, { status });
}

const isoFromUnix = (t: unknown) => (typeof t === 'number' && t > 0 ? new Date(t * 1000).toISOString() : null);

function dayWords(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

// How a donor cancels or changes their card: the dashboard when the gift is
// tied to their login, and Stripe's portal login link for everyone (when the
// secret is set).
function manageParagraph(rg: RecurringGift): string {
  const portal = portalLoginUrl();
  const parts: string[] = [];
  if (rg.profile_id) {
    parts.push(
      `To cancel or update your card, sign in and use <strong>Manage monthly gift</strong> on your <a href="${SITE}/account/dashboard/" style="color:#14606a">dashboard</a>.`
    );
    if (portal) {
      parts.push(
        `You can also <a href="${portal}" style="color:#14606a">manage it with Stripe</a> using this email address.`
      );
    }
  } else if (portal) {
    parts.push(
      `To cancel or update your card, <a href="${portal}" style="color:#14606a">manage your monthly gift with Stripe</a>. Stripe will email a link to this address.`
    );
  } else {
    parts.push(
      'To cancel or update your card, email <a href="mailto:giving@luke14ministries.net" style="color:#14606a">giving@luke14ministries.net</a>.'
    );
  }
  return `<p style="font-size:13px;color:#555">${parts.join(' ')}</p>`;
}

function staffLines(rg: RecurringGift, extra: Array<[string, string]> = []): string {
  return giftTable([
    ['Donor', esc(rg.donor_name || '(no name)')],
    ['Email', esc(rg.email || '(none on file)')],
    ['Monthly amount', esc(dollars(rg.amount_cents))],
    ['Designated to', esc(rg.fund)],
    ['Method', rg.method === 'bank_transfer' ? 'Bank transfer' : 'Card'],
    ['Signed in when giving', rg.profile_id ? 'Yes' : 'No (guest)'],
    ['Stripe customer', esc(rg.stripe_customer_id)],
    ...extra,
  ]) + `<p><a href="${SITE}/admin/giving/monthly/" style="color:#14606a">Monthly gifts on the staff site</a></p>`;
}

// ---------------------------------------------------------------------------
// The recurring_gifts row, from the subscription as Stripe has it now.
// ---------------------------------------------------------------------------
async function syncRecurringGift(
  admin: SupabaseClient,
  stripe: Stripe,
  subRef: string | Stripe.Subscription,
  hint: { email?: string | null; name?: string | null } = {}
): Promise<RecurringGift | null> {
  const subId = idOf(subRef);
  if (!subId) return null;
  let sub: Stripe.Subscription;
  try {
    sub = await stripe.subscriptions.retrieve(subId);
  } catch (e) {
    // Fall back to the event's own copy, if it came with one.
    if (typeof subRef === 'object') sub = subRef;
    else throw new Error(`could not retrieve ${subId}: ${String((e as Error)?.message ?? e)}`);
  }
  const md = (sub.metadata ?? {}) as Record<string, string>;
  if (!isMonthlyGiftMetadata(md)) return null;

  const status = ourStatus(sub.status) ?? 'active';
  // A scheduled end: cancel_at_period_end, or a cancel_at date (the portal
  // can use either, depending on its settings and the API version).
  const scheduledEnd = Boolean(sub.cancel_at_period_end) || Boolean((sub as { cancel_at?: number | null }).cancel_at);
  const sync = {
    status,
    amount_cents: subscriptionMonthlyCents(sub) ?? centsFrom(md.base_cents),
    // With a scheduled end this is the day it ends (no charge then).
    next_charge_on:
      status === 'canceled'
        ? null
        : ministryDay((sub as { cancel_at?: number | null }).cancel_at ?? subscriptionPeriodEnd(sub)),
    cancel_at_period_end: status !== 'canceled' && scheduledEnd,
    canceled_at:
      status === 'canceled'
        ? isoFromUnix((sub as { ended_at?: number | null }).ended_at) ??
          isoFromUnix(sub.canceled_at) ??
          new Date().toISOString()
        : null,
    fund: md.fund || DEFAULT_FUND,
  };

  const { data: found, error: findErr } = await admin
    .from('recurring_gifts')
    .select(RG_COLUMNS)
    .eq('stripe_subscription_id', subId)
    .maybeSingle();
  if (findErr) throw new DbError(`find ${subId}: ${findErr.message}`);

  if (found) {
    const row = found as RecurringGift;
    // A cancelled subscription never comes back in Stripe, so a late event
    // never moves it back either.
    const patch: Record<string, unknown> =
      row.status === 'canceled' ? { amount_cents: sync.amount_cents } : { ...sync };
    if (!row.email && hint.email) patch.email = hint.email;
    if (!row.donor_name && hint.name) patch.donor_name = hint.name;
    if (!(Number(patch.amount_cents) > 0)) delete patch.amount_cents;
    if (Object.keys(patch).length === 0) return row;
    const { data: upd, error: updErr } = await admin
      .from('recurring_gifts')
      .update(patch)
      .eq('id', row.id)
      .select(RG_COLUMNS)
      .single();
    if (updErr) throw new DbError(`update ${subId}: ${updErr.message}`);
    return upd as RecurringGift;
  }

  // New: who it is, from the checkout or invoice, else Stripe's customer.
  const customerId = idOf(sub.customer);
  if (!customerId) throw new Error(`${subId} has no customer`);
  let email = hint.email ?? null;
  let name = hint.name ?? null;
  if (!email || !name) {
    try {
      const c = await stripe.customers.retrieve(customerId);
      if (!('deleted' in c && c.deleted)) {
        email = email ?? (c as Stripe.Customer).email ?? null;
        name = name ?? (c as Stripe.Customer).name ?? null;
      }
    } catch (e) {
      console.error(`[stripe-giving-webhook] customer ${customerId}: ${String((e as Error)?.message ?? e)}`);
    }
  }
  const amount = sync.amount_cents;
  if (!(amount > 0)) throw new Error(`${subId} has no amount`);
  const giftCents = centsFrom(md.gift_cents);
  const insert = {
    ...sync,
    amount_cents: amount,
    profile_id: UUID.test(md.profile_id ?? '') ? md.profile_id : null,
    donor_name: name,
    email,
    stripe_customer_id: customerId,
    stripe_subscription_id: subId,
    gift_cents: giftCents > 0 ? giftCents : null,
    fee_cover_cents: centsFrom(md.fee_cover_cents),
    method: md.method === 'bank' ? 'bank_transfer' : 'card',
  };
  let { data: ins, error: insErr } = await admin.from('recurring_gifts').insert(insert).select(RG_COLUMNS).single();
  if (insErr?.code === '23503') {
    // The donor's login was deleted since they gave: keep the gift, unlinked.
    ({ data: ins, error: insErr } = await admin
      .from('recurring_gifts')
      .insert({ ...insert, profile_id: null })
      .select(RG_COLUMNS)
      .single());
  }
  if (insErr?.code === '23505') {
    // Another delivery created it a moment ago: sync that row instead.
    return await syncRecurringGift(admin, stripe, subId, hint);
  }
  if (insErr) throw new DbError(`insert ${subId}: ${insErr.message}`);
  console.log(`[stripe-giving-webhook] monthly gift ${subId} on file (${status})`);
  return ins as RecurringGift;
}

// ---------------------------------------------------------------------------
// invoice.paid: one gift per invoice, and its receipt once.
// ---------------------------------------------------------------------------
async function onInvoicePaid(admin: SupabaseClient, stripe: Stripe, inv: Stripe.Invoice): Promise<string> {
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return 'ignored (no subscription)';
  const rg = await syncRecurringGift(admin, stripe, subId, {
    email: inv.customer_email ?? null,
    name: inv.customer_name ?? null,
  });
  if (!rg) return 'ignored (not a monthly gift)';

  const cents = invoicePaidCents(inv);
  if (!(cents > 0)) return 'nothing to record ($0 invoice)';

  // The PaymentIntent, so a refund in Stripe finds this gift
  // (stripe-refund-webhook looks gifts up by stripe_payment_intent_id).
  let pi = invoicePaymentIntentId(inv);
  if (!pi) {
    try {
      const list = await stripe.invoicePayments.list({ invoice: inv.id, limit: 10 });
      pi = paymentIntentFromInvoicePayments(list);
    } catch (e) {
      console.error(`[stripe-giving-webhook] invoice payments for ${inv.id}: ${String((e as Error)?.message ?? e)}`);
    }
  }

  const md = invoiceSubscriptionMetadata(inv) as Record<string, string>;
  const receivedOn = ministryDay(invoicePaidAt(inv)) ?? ministryToday();
  const row = {
    profile_id: rg.profile_id,
    donor_name: rg.donor_name ?? inv.customer_name ?? null,
    email: inv.customer_email ?? rg.email,
    amount_cents: cents,
    fund: md.fund || rg.fund || DEFAULT_FUND,
    method: rg.method,
    status: 'succeeded',
    received_on: receivedOn,
    stripe_payment_intent_id: pi,
    stripe_invoice_id: inv.id,
    recurring_gift_id: rg.id,
    note: 'Monthly gift, given online.',
  };
  // Insert once; a retry finds the row and changes nothing (a refund since
  // must not be turned back into succeeded).
  const { error: insErr } = await admin
    .from('gifts')
    .upsert(row, { onConflict: 'stripe_invoice_id', ignoreDuplicates: true });
  if (insErr) throw new DbError(`gift for ${inv.id}: ${insErr.message}`);
  const { data: gift, error: getErr } = await admin
    .from('gifts')
    .select('id, status, stripe_payment_intent_id, amount_cents, fund, received_on, email')
    .eq('stripe_invoice_id', inv.id)
    .single();
  if (getErr) throw new DbError(`read gift for ${inv.id}: ${getErr.message}`);
  if (!gift.stripe_payment_intent_id && pi) {
    const { error } = await admin.from('gifts').update({ stripe_payment_intent_id: pi }).eq('id', gift.id);
    if (error) console.error(`[stripe-giving-webhook] payment intent on gift ${gift.id}: ${error.message}`);
  }

  const { error: rgErr } = await admin.from('recurring_gifts').update({ failed_count: 0 }).eq('id', rg.id);
  if (rgErr) throw new DbError(`reset failures ${rg.id}: ${rgErr.message}`);

  // The receipt, claimed: only the delivery whose stamp took sends.
  const { data: claimed, error: claimErr } = await admin
    .from('gifts')
    .update({ receipt_emailed_at: new Date().toISOString() })
    .eq('id', gift.id)
    .is('receipt_emailed_at', null)
    .eq('status', 'succeeded')
    .select('id');
  if (claimErr) throw new DbError(`claim receipt ${gift.id}: ${claimErr.message}`);
  if (!claimed || claimed.length === 0) return 'ok (receipt already sent)';

  const next =
    rg.status !== 'canceled' && !rg.cancel_at_period_end && rg.next_charge_on
      ? [['Next monthly gift', esc(dayWords(rg.next_charge_on))] as [string, string]]
      : [];
  const sent = await sendGiftEmail({
    to: await donorAddress(admin, rg.profile_id, gift.email),
    subject: `Donation receipt: ${dollars(gift.amount_cents)} monthly gift. Thank you!`,
    title: 'Thank you for your monthly gift!',
    body: `${giftTable([
      ['Gift', `<strong>${esc(dollars(gift.amount_cents))}</strong>`],
      ['Designated to', esc(gift.fund)],
      ['Method', rg.method === 'bank_transfer' ? 'Bank transfer' : 'Card'],
      ['Date', esc(dayWords(gift.received_on))],
      ...next,
    ])}
    <p style="font-size:13px;color:#555">Your monthly generosity helps families affected by disability find community and connection. Thank you.</p>
    <p style="font-size:13px;color:#555">${esc(FUND_PREFERENCE_LINE)}</p>
    ${manageParagraph(rg)}`,
    what: `monthly receipt for ${inv.id}`,
  });
  if (!sent.ok) {
    // Give the claim back, so resending the event from Stripe's dashboard
    // sends the receipt. Not a 500: the gift is recorded.
    await admin.from('gifts').update({ receipt_emailed_at: null }).eq('id', gift.id);
  }
  return 'ok';
}

// ---------------------------------------------------------------------------
// invoice.payment_failed: past_due, and one notice per failing invoice.
// ---------------------------------------------------------------------------
async function onPaymentFailed(admin: SupabaseClient, stripe: Stripe, inv: Stripe.Invoice): Promise<string> {
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return 'ignored (no subscription)';
  const rg = await syncRecurringGift(admin, stripe, subId, {
    email: inv.customer_email ?? null,
    name: inv.customer_name ?? null,
  });
  if (!rg) return 'ignored (not a monthly gift)';

  const attempts = Math.max(invoiceAttemptCount(inv), 1);
  if (rg.status !== 'canceled') {
    const { error } = await admin
      .from('recurring_gifts')
      .update({ status: 'past_due', failed_count: attempts, last_failed_at: new Date().toISOString() })
      .eq('id', rg.id);
    if (error) throw new DbError(`past_due ${rg.id}: ${error.message}`);
  }

  // Claimed per invoice: Stripe sends this event on every retry.
  const { data: claimed, error: claimErr } = await admin
    .from('recurring_gifts')
    .update({ failure_emailed_invoice_id: inv.id })
    .eq('id', rg.id)
    .or(`failure_emailed_invoice_id.is.null,failure_emailed_invoice_id.neq.${inv.id}`)
    .select('id');
  if (claimErr) throw new DbError(`claim failure notice ${rg.id}: ${claimErr.message}`);
  if (!claimed || claimed.length === 0) return 'ok (already told)';

  const nextTry = ministryDay(invoiceNextAttempt(inv));
  const amount = Number(inv.amount_due) > 0 ? Number(inv.amount_due) : rg.amount_cents;
  await sendGiftEmail({
    to: await donorAddress(admin, rg.profile_id, inv.customer_email ?? rg.email),
    subject: `Your monthly gift of ${dollars(amount)} did not go through`,
    title: 'Your monthly gift did not go through',
    body: `<p>Your monthly gift of <strong>${esc(dollars(amount))}</strong> to ${esc(rg.fund)} did not go through.</p>
    <p>${nextTry ? `We'll try again on ${esc(dayWords(nextTry))}. If your card has changed, please update it before then.` : 'Please update your card or bank account to keep your monthly gift going.'}</p>
    ${manageParagraph(rg)}
    <p style="font-size:13px;color:#555">Thank you for your faithful support.</p>`,
    what: `failure notice for ${inv.id}`,
  });
  await alertGiving({
    subject: `Failed: ${rg.donor_name || rg.email || 'a donor'}, ${dollars(amount)} a month`,
    body: `<p>A monthly gift did not go through. Stripe will try again${nextTry ? ` on ${esc(dayWords(nextTry))}` : ' as its retry settings say'}, and the donor has been emailed.</p>
    ${staffLines(rg, [
      ['Try number', String(attempts)],
      ['Stripe invoice', esc(inv.id)],
    ])}`,
    what: `failure alert for ${inv.id}`,
  });
  return 'ok';
}

// ---------------------------------------------------------------------------
// customer.subscription.updated / .deleted: sync, and one notice per cancel.
// ---------------------------------------------------------------------------
async function onSubscriptionChanged(
  admin: SupabaseClient,
  stripe: Stripe,
  sub: Stripe.Subscription,
  deleted: boolean
): Promise<string> {
  const rg = await syncRecurringGift(admin, stripe, sub);
  if (!rg) return 'ignored (not a monthly gift)';

  const ending = rg.status === 'canceled' || rg.cancel_at_period_end;
  if (!ending) {
    // The donor undid a scheduled cancel: the next cancel gets its notice.
    if (rg.cancel_emailed_at) {
      const { error } = await admin.from('recurring_gifts').update({ cancel_emailed_at: null }).eq('id', rg.id);
      if (error) throw new DbError(`clear cancel notice ${rg.id}: ${error.message}`);
    }
    return 'ok (synced)';
  }

  const { data: claimed, error: claimErr } = await admin
    .from('recurring_gifts')
    .update({ cancel_emailed_at: new Date().toISOString() })
    .eq('id', rg.id)
    .is('cancel_emailed_at', null)
    .select('id');
  if (claimErr) throw new DbError(`claim cancel notice ${rg.id}: ${claimErr.message}`);
  if (!claimed || claimed.length === 0) return 'ok (already told)';

  const reason = (sub as { cancellation_details?: { reason?: string | null } }).cancellation_details?.reason ?? null;
  const forFailure = reason === 'payment_failed';
  const donorBody = forFailure
    ? `<p>Your monthly gift of <strong>${esc(dollars(rg.amount_cents))}</strong> to ${esc(rg.fund)} has stopped, because the last payment did not go through after several tries.</p>
       <p>If you'd like to keep giving monthly, you can start a new monthly gift on our <a href="${SITE}/donate/" style="color:#14606a">Donate page</a>.</p>`
    : `<p>Your monthly gift of <strong>${esc(dollars(rg.amount_cents))}</strong> to ${esc(rg.fund)} has been cancelled. You won't be charged again.</p>
       <p>Thank you for every gift you've given. If this wasn't what you meant to do, you can start a new monthly gift on our <a href="${SITE}/donate/" style="color:#14606a">Donate page</a>, or email <a href="mailto:giving@luke14ministries.net" style="color:#14606a">giving@luke14ministries.net</a>.</p>`;
  await sendGiftEmail({
    to: await donorAddress(admin, rg.profile_id, rg.email),
    subject: forFailure ? 'Your monthly gift has stopped' : 'Your monthly gift has been cancelled',
    title: forFailure ? 'Your monthly gift has stopped' : 'Your monthly gift has been cancelled',
    body: donorBody,
    what: `cancel notice for ${rg.stripe_subscription_id}`,
  });
  await alertGiving({
    subject: `${forFailure ? 'Stopped after failed payments' : 'Cancelled'}: ${rg.donor_name || rg.email || 'a donor'}, ${dollars(rg.amount_cents)} a month`,
    body: `<p>${
      forFailure
        ? 'A monthly gift has stopped because its payments failed.'
        : deleted
          ? 'A monthly gift has been cancelled.'
          : 'A monthly gift has been cancelled. No further charges will be made.'
    } The donor has been emailed.</p>
    ${staffLines(rg, [['Stripe reason', esc(reason ?? 'not given')]])}`,
    what: `cancel alert for ${rg.stripe_subscription_id}`,
  });
  return 'ok';
}

// ---------------------------------------------------------------------------
Deno.serve(async (req) => {
  const stripeKey = Deno.env.get('STRIPE_SECRET_KEY');
  const webhookSecret = Deno.env.get('STRIPE_GIVING_WEBHOOK_SECRET');
  if (!stripeKey) return fail('config', 'STRIPE_SECRET_KEY is not set', 500);
  if (!webhookSecret) return fail('config', 'STRIPE_GIVING_WEBHOOK_SECRET is not set', 500);

  const stripe = new Stripe(stripeKey);
  const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const sig = req.headers.get('stripe-signature');
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(body, sig ?? '', webhookSecret);
  } catch (e) {
    return fail('signature', (e as Error).message, 400);
  }

  try {
    let result = 'ignored';
    switch (event.type) {
      case 'checkout.session.completed': {
        const s = event.data.object as Stripe.Checkout.Session;
        if (s.mode !== 'subscription' || !isMonthlyGiftMetadata(s.metadata)) break;
        const subId = idOf(s.subscription);
        if (!subId) {
          result = 'nothing to record (no subscription)';
          break;
        }
        const rg = await syncRecurringGift(admin, stripe, subId, {
          email: s.customer_details?.email ?? s.customer_email ?? null,
          name: s.customer_details?.name ?? null,
        });
        result = rg ? 'ok' : 'ignored (not a monthly gift)';
        break;
      }
      case 'invoice.paid':
        result = await onInvoicePaid(admin, stripe, event.data.object as Stripe.Invoice);
        break;
      case 'invoice.payment_failed':
        result = await onPaymentFailed(admin, stripe, event.data.object as Stripe.Invoice);
        break;
      case 'customer.subscription.updated':
        result = await onSubscriptionChanged(admin, stripe, event.data.object as Stripe.Subscription, false);
        break;
      case 'customer.subscription.deleted':
        result = await onSubscriptionChanged(admin, stripe, event.data.object as Stripe.Subscription, true);
        break;
      default:
        break;
    }
    console.log(`[stripe-giving-webhook] ${event.type} ${event.id}: ${result}`);
    return new Response(result, { status: 200 });
  } catch (e) {
    // Database errors and Stripe lookups: 500, so Stripe retries. Every
    // step above is safe to repeat.
    return fail(event.type, String((e as Error)?.message ?? e), 500);
  }
});
