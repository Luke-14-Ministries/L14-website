// The Donate form's amount rules, shared by the form (to grey the button and
// word the problem) and createDonationCheckout (which decides). Monthly giving
// rules are Lawrence's, 8 Dec 2026: $5 minimum, presets $10/$25/$50/$100/$500
// plus a custom amount, and the same online cap as a one-time gift.
//
// No 'use client' and no server-only imports, so a server component, a server
// action and the browser can all use it.

export const ONE_TIME_PRESETS = [25, 50, 100, 250, 500];
export const MONTHLY_PRESETS = [10, 25, 50, 100, 500];

export const ONE_TIME_MIN_CENTS = 100;
export const MONTHLY_MIN_CENTS = 500;

// The largest gift taken online (security audit L2, 18 Oct 2026). Above it,
// card testers get an easy probe and Stripe answers with its own raw error;
// a gift that size is a conversation with the ministry anyway. A monthly gift
// is capped per month at the same figure.
export const MAX_GIFT_CENTS = 50_000_00;

export const FREQUENCIES = ['once', 'monthly'];

// The words for a gift amount that cannot go through, or null when it can.
// `cents` is the gift before any fee cover.
export function giftAmountProblem(cents, frequency = 'once') {
  const n = Math.round(Number(cents));
  const monthly = frequency === 'monthly';
  const min = monthly ? MONTHLY_MIN_CENTS : ONE_TIME_MIN_CENTS;
  if (!Number.isFinite(n) || n < min) {
    return monthly
      ? 'Please enter a monthly gift of at least $5.00.'
      : 'Please enter a gift of at least $1.00.';
  }
  if (n > MAX_GIFT_CENTS) {
    return monthly
      ? 'For a monthly gift over $50,000, please contact the ministry and we\'ll arrange it with you directly.'
      : 'For a gift over $50,000, please contact the ministry and we\'ll arrange it with you directly.';
  }
  return null;
}

// MONTHLY_GIVING (8 Dec 2026): off (the default, and anything unrecognized),
// staff (only signed-in staff see the Monthly option) or on.
export function monthlyGivingMode(raw) {
  const v = String(raw ?? '').trim().toLowerCase();
  return v === 'on' || v === 'staff' ? v : 'off';
}

// Is the Monthly option offered to this visitor?
export function monthlyOffered(mode, isStaff) {
  return mode === 'on' || (mode === 'staff' && Boolean(isStaff));
}

// Stripe's portal login link for guests, only when it looks like one. A
// mistyped setting hides the line rather than printing a broken link.
export function portalLoginUrl(raw) {
  const v = String(raw ?? '').trim();
  return /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_-]+$/.test(v) ? v : null;
}
