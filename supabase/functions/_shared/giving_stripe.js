// Pure readers for the Stripe objects behind monthly gifts (0192), shared by
// stripe-giving-webhook and tested with node (lib/givingStripe.test.mjs).
// Plain JavaScript on purpose, so Deno and `npm run test:lib` both load it.
//
// WHY DEFENSIVE: the functions pin Stripe API 2026-09-30.endive (stripe@23).
// Since API 2025-03-31 (basil) an invoice no longer carries `subscription` or
// `payment_intent` at the top level: the subscription is under
// invoice.parent.subscription_details (with a copy of the subscription's
// metadata taken when the invoice was finalized), each line names it under
// line.parent.subscription_item_details, and the money is in
// invoice.payments (a list that webhooks may leave out). The subscription's
// period end moved from the subscription onto each item. Each reader below
// tries the current place first and the old one after, and returns null
// rather than throwing, so a shape we did not expect is a logged gap, never a
// crash. Everything here must still be proven in Stripe test mode
// (DECISIONS.md, 8 Dec 2026).

/** The id of a Stripe field that may be an id string or an expanded object. */
export function idOf(v) {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && typeof v.id === 'string') return v.id;
  return null;
}

/** The subscription id an invoice belongs to, or null. */
export function invoiceSubscriptionId(invoice) {
  if (!invoice || typeof invoice !== 'object') return null;
  const fromParent = idOf(invoice.parent?.subscription_details?.subscription);
  if (fromParent) return fromParent;
  for (const line of invoice.lines?.data ?? []) {
    const fromLine =
      idOf(line?.parent?.subscription_item_details?.subscription) ??
      idOf(line?.subscription);
    if (fromLine) return fromLine;
  }
  return idOf(invoice.subscription); // before API 2025-03-31
}

/** The subscription's metadata as copied onto the invoice, or {}. */
export function invoiceSubscriptionMetadata(invoice) {
  const md = invoice?.parent?.subscription_details?.metadata;
  if (md && typeof md === 'object') return md;
  const legacy = invoice?.subscription_details?.metadata; // before basil
  return legacy && typeof legacy === 'object' ? legacy : {};
}

/**
 * The PaymentIntent that paid an invoice, from invoice.payments when it is
 * present (the paid entry first), else the pre-basil top-level field.
 */
export function invoicePaymentIntentId(invoice) {
  if (!invoice || typeof invoice !== 'object') return null;
  const rows = invoice.payments?.data ?? [];
  const pick = rows.find((p) => p?.status === 'paid') ?? rows[0];
  const fromPayments = idOf(pick?.payment?.payment_intent);
  if (fromPayments) return fromPayments;
  return idOf(invoice.payment_intent);
}

/** Same, from a list of InvoicePayment objects (stripe.invoicePayments.list). */
export function paymentIntentFromInvoicePayments(list) {
  const rows = Array.isArray(list) ? list : list?.data ?? [];
  const pick = rows.find((p) => p?.status === 'paid') ?? rows[0];
  return idOf(pick?.payment?.payment_intent);
}

/** Cents actually paid on an invoice (0 when unknown). */
export function invoicePaidCents(invoice) {
  const n = Number(invoice?.amount_paid ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** When the invoice was paid, in Unix seconds, or null. */
export function invoicePaidAt(invoice) {
  const t = invoice?.status_transitions?.paid_at;
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** Stripe's count of tries on this invoice (1 after the first failure). */
export function invoiceAttemptCount(invoice) {
  const n = Number(invoice?.attempt_count ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** When Stripe will try again, in Unix seconds, or null (no more tries). */
export function invoiceNextAttempt(invoice) {
  const t = invoice?.next_payment_attempt;
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** A Unix time as the ministry's calendar day (Morristown), YYYY-MM-DD. */
export function ministryDay(unixSeconds) {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return null;
  return new Date(unixSeconds * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

/** The end of the subscription's current period (the next charge), Unix seconds. */
export function subscriptionPeriodEnd(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const ends = (sub.items?.data ?? [])
    .map((i) => i?.current_period_end)
    .filter((t) => Number.isFinite(t) && t > 0);
  if (ends.length) return Math.min(...ends);
  const legacy = sub.current_period_end; // before basil
  return Number.isFinite(legacy) && legacy > 0 ? legacy : null;
}

/** What the subscription charges each month, in cents, or null. */
export function subscriptionMonthlyCents(sub) {
  let total = 0;
  let found = false;
  for (const item of sub?.items?.data ?? []) {
    const unit = Number(item?.price?.unit_amount ?? item?.plan?.amount);
    const qty = Number(item?.quantity ?? 1);
    if (Number.isFinite(unit) && unit > 0) {
      total += unit * (Number.isFinite(qty) && qty > 0 ? qty : 1);
      found = true;
    }
  }
  return found ? Math.round(total) : null;
}

/**
 * Stripe's subscription status as one of ours: active, past_due, canceled.
 * incomplete (the first payment still settling, or waiting on the donor's
 * bank) counts as active; incomplete_expired (it never went through) as
 * canceled; unpaid and paused as past_due, so staff see them in amber.
 */
export function ourStatus(stripeStatus) {
  switch (stripeStatus) {
    case 'active':
    case 'trialing':
    case 'incomplete':
      return 'active';
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled';
    case 'past_due':
    case 'unpaid':
    case 'paused':
      return 'past_due';
    default:
      return null;
  }
}

/** Is this one of our monthly gifts? (createDonationCheckout's metadata.) */
export function isMonthlyGiftMetadata(md) {
  return Boolean(md && md.gift === '1' && md.monthly === '1');
}

/** A whole number of cents from a metadata string, or 0. */
export function centsFrom(v) {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
