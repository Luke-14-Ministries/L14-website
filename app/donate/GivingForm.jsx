'use client';

// The live giving form. Hands off to Stripe's hosted checkout -- no card
// details ever touch this site. One-time gifts are live. Monthly gifts (0192,
// 8 Dec 2026) are behind MONTHLY_GIVING: the page passes monthlyEnabled only
// when this visitor may see them, and without it the form is exactly as it
// was, with the "Monthly · soon" button.

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { createDonationCheckout } from './actions';
import { BANK_SIGN_IN_NOTE, coverFeeCents, dollars } from '@/lib/payments';
import Turnstile, { turnstileEnabled } from '@/components/Turnstile';
import { DONATION_FUNDS } from '@/lib/funds';
import { MONTHLY_MIN_CENTS, MONTHLY_PRESETS, ONE_TIME_MIN_CENTS, ONE_TIME_PRESETS } from '@/lib/giving';

const funds = DONATION_FUNDS;

export default function GivingForm({ signedInEmail, monthlyEnabled = false, portalUrl = null }) {
  const [frequency, setFrequency] = useState('once');
  const monthly = monthlyEnabled && frequency === 'monthly';
  const presets = monthly ? MONTHLY_PRESETS : ONE_TIME_PRESETS;
  const minCents = monthly ? MONTHLY_MIN_CENTS : ONE_TIME_MIN_CENTS;
  const [amount, setAmount] = useState(50);
  const [custom, setCustom] = useState('');
  const [fund, setFund] = useState(funds[0]);
  const [method, setMethod] = useState('card');
  const [coverFee, setCoverFee] = useState(false);
  const [error, setError] = useState('');
  const [pending, start] = useTransition();
  // The bot check (as on the contact form). Tokens are single use, so any
  // failed attempt bumps the widget for a fresh one.
  const [captchaToken, setCaptchaToken] = useState(null);
  const [captchaBump, setCaptchaBump] = useState(0);

  const effective = custom ? Number(custom) || 0 : amount;
  const baseCents = Math.round(effective * 100);
  // What covering the fee WOULD add -- always computed, so the checkbox label
  // shows the real number before the person decides, not $0.00.
  const prospectiveFee = baseCents >= minCents ? coverFeeCents(baseCents, method) : 0;
  const feeCents = coverFee ? prospectiveFee : 0;
  const totalCents = baseCents + feeCents;

  function submit(e) {
    e.preventDefault();
    setError('');
    if (turnstileEnabled && !captchaToken) {
      setError('Please complete the “I am human” check just above the button.');
      return;
    }
    start(async () => {
      const res = await createDonationCheckout({
        amountCents: baseCents,
        fund,
        method,
        coverFee,
        captchaToken,
        frequency: monthly ? 'monthly' : 'once',
      });
      if (!res.ok) {
        setError(res.error);
        setCaptchaToken(null);
        setCaptchaBump((n) => n + 1);
        return;
      }
      window.location.href = res.url;
    });
  }

  return (
    <form
      className="rounded-lg border border-neutral-200 shadow-sm p-6 sm:p-8 bg-white"
      onSubmit={submit}
    >
      <h3 className="text-2xl font-bold mb-4">Give Online</h3>

      {/* The guest-or-account choice, made BEFORE the gift rather than
          discovered after. Guest giving stays one click away -- no pressure --
          but anyone who might want their giving history in one place gets the
          chance to log in first and come straight back here. */}
      {signedInEmail ? (
        <p className="mb-5 rounded-sm border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-800">
          Signed in as <strong>{signedInEmail}</strong>. This gift will show in
          your giving history, with its receipt.
        </p>
      ) : (
        <div className="mb-5 rounded-sm border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-700">
          <p>
            <strong>Giving as a guest.</strong> You&rsquo;ll get a receipt by email.
          </p>
          <p className="mt-1.5 text-neutral-600">
            Want to look back at your giving later, for receipts or a year-end
            statement?{' '}
            <Link href="/account/?next=/donate/" className="text-brand underline font-medium">
              Log in
            </Link>{' '}
            or{' '}
            <Link href="/account/signup/?next=/donate/" className="text-brand underline font-medium">
              create a free account
            </Link>{' '}
            first. You&rsquo;ll come right back to this page.
          </p>
        </div>
      )}

      {monthlyEnabled ? (
        <div className="flex rounded-sm overflow-hidden border border-brand mb-5" role="group" aria-label="How often">
          {[
            ['once', 'One-Time', 50],
            ['monthly', 'Monthly', 25],
          ].map(([v, label, start]) => (
            <button
              key={v}
              type="button"
              aria-pressed={frequency === v}
              onClick={() => {
                if (frequency === v) return;
                setFrequency(v);
                setAmount(start);
                setCustom('');
              }}
              className={`flex-1 py-2.5 font-semibold ${
                frequency === v ? 'bg-brand text-white' : 'bg-white text-brand hover:bg-brand-light'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : (
        <div className="flex rounded-sm overflow-hidden border border-brand mb-5">
          <button type="button" className="flex-1 py-2.5 font-semibold bg-brand text-white">
            One-Time
          </button>
          <button
            type="button"
            disabled
            title="Monthly giving is coming soon"
            className="flex-1 py-2.5 font-semibold bg-white text-neutral-400 cursor-not-allowed"
          >
            Monthly <span className="text-xs">· soon</span>
          </button>
        </div>
      )}

      <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 mb-3">
        {presets.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => {
              setAmount(p);
              setCustom('');
            }}
            className={`rounded-sm border py-2.5 font-semibold ${
              !custom && amount === p
                ? 'bg-brand text-white border-brand'
                : 'border-neutral-300 hover:border-brand'
            }`}
          >
            ${p}
          </button>
        ))}
      </div>
      <input
        type="number"
        min={monthly ? '5' : '1'}
        step="0.01"
        placeholder={monthly ? 'Custom amount ($5 minimum)' : 'Custom amount'}
        aria-label={monthly ? 'Custom monthly amount' : undefined}
        value={custom}
        onChange={(e) => setCustom(e.target.value)}
        className="w-full rounded-sm border border-neutral-300 px-4 py-2.5 mb-5"
      />

      <label className="block font-semibold mb-1.5">Designate my gift to</label>
      <select
        value={fund}
        onChange={(e) => setFund(e.target.value)}
        className={`w-full rounded-sm border border-neutral-300 px-4 py-2.5 ${monthly ? 'mb-2' : 'mb-5'}`}
      >
        {funds.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      {/* Lawrence, 8 Dec 2026: for a monthly gift the fund is a preference,
          said plainly where the donor chooses it. */}
      {monthly && (
        <p className="mb-5 text-sm text-neutral-600">
          Your designation shows your preference. We give it priority, but if ministry needs require
          it, or gifts to one area outpace its needs, we may use your gift where it&apos;s needed most.
        </p>
      )}

      <label className="block font-semibold mb-1.5">Payment method</label>
      <div className="flex gap-2 mb-4">
        {[
          ['card', 'Card', 'Instant confirmation'],
          ['bank', 'Bank transfer', 'Lower processing fee, so more of your gift reaches the ministry'],
        ].map(([v, label, sub]) => (
          <label
            key={v}
            className={`flex-1 cursor-pointer rounded-sm border px-3 py-2 text-sm text-center ${
              method === v ? 'border-brand bg-brand-light' : 'border-neutral-300'
            }`}
          >
            <input
              type="radio"
              name="gift-method"
              className="sr-only"
              checked={method === v}
              onChange={() => setMethod(v)}
            />
            <span className={`block ${method === v ? 'font-semibold' : 'font-medium'}`}>{label}</span>
            <span className="block text-xs text-neutral-500 mt-0.5">{sub}</span>
          </label>
        ))}
      </div>
      {method === 'bank' && <p className="-mt-2 mb-4 text-sm text-neutral-600">{BANK_SIGN_IN_NOTE}</p>}

      <label className="flex items-start gap-2 text-sm mb-5">
        <input
          type="checkbox"
          checked={coverFee}
          onChange={(e) => setCoverFee(e.target.checked)}
          className="mt-0.5"
        />
        <span>
          Add {dollars(prospectiveFee)} to cover processing, so my whole gift reaches the
          ministry. <span className="text-neutral-500">(optional, and it all counts as part
          of your donation)</span>
        </span>
      </label>

      <Turnstile onToken={setCaptchaToken} resetKey={captchaBump} action="donate" />

      {error && (
        <p className="mb-4 rounded-sm border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}

      <button type="submit" disabled={pending || baseCents < minCents} className="btn-gold w-full text-lg">
        {pending ? 'Starting…' : monthly ? `Give ${dollars(totalCents)} monthly` : `Give ${dollars(totalCents)}`}
      </button>
      {monthly ? (
        <p className="mt-3 text-sm text-neutral-500 text-center">
          Secure checkout by Stripe. We&rsquo;ll charge {dollars(totalCents)} each month, starting today,
          and email you a receipt each time.{' '}
          {signedInEmail ? (
            <>You can cancel or change your card any time from your dashboard.</>
          ) : (
            <>You can cancel or change your card any time with the link in each receipt.</>
          )}
        </p>
      ) : (
        <p className="mt-3 text-sm text-neutral-500 text-center">
          Secure checkout by Stripe. Luke 14 Ministries is a registered 501(c)(3).
          Donations are tax-deductible, and we&rsquo;ll email you a receipt.
        </p>
      )}
      {/* For guests who already give monthly: Stripe's portal login emails
          them a link to cancel or change their card. Only with the flag. */}
      {portalUrl && (
        <p className="mt-2 text-sm text-neutral-500 text-center">
          Already give monthly?{' '}
          <a href={portalUrl} className="underline" target="_blank" rel="noopener">
            Cancel or change your card
          </a>
          .
        </p>
      )}
    </form>
  );
}
