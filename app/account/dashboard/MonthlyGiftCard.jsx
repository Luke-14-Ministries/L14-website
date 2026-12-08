// "Your monthly gift" on the dashboard's My Giving card (0192, 8 Dec 2026):
// the amount, the fund, the next date and the Manage button, which opens
// Stripe's Customer Portal for this login's own Stripe customer
// (openGivingPortal in giving-actions.js). A server component: the button is
// a plain form posting to the server action.

import { dollars } from '@/lib/payments';
import { formatDay } from '@/lib/events';
import { openGivingPortal } from './giving-actions';

const NOTICE = {
  error: 'We couldn’t open your monthly gift settings just now. Please try again in a minute, or email giving@luke14ministries.net.',
  none: 'We couldn’t find a monthly gift for this account. If you gave as a guest, use the link in your receipt.',
};

export default function MonthlyGiftCard({ gifts, notice }) {
  const message = NOTICE[notice] ?? null;
  return (
    <div className="mb-4 rounded-sm border border-brand/30 bg-brand-light p-4 text-sm">
      <h3 className="font-bold text-base mb-2">
        {gifts.length > 1 ? 'Your monthly gifts' : 'Your monthly gift'}
      </h3>
      {gifts.length > 0 && (
        <ul className="space-y-2 mb-3">
          {gifts.map((g) => (
            <li key={g.id} className="text-neutral-700">
              <span className="font-semibold">{dollars(g.amount_cents)} a month</span> to {g.fund}
              <br />
              {g.status === 'past_due' ? (
                <span className="text-amber-800">
                  Your last monthly gift didn&rsquo;t go through. Please update your card.
                </span>
              ) : g.cancel_at_period_end ? (
                <span className="text-neutral-600">
                  Cancelled. It won&rsquo;t be charged again
                  {g.next_charge_on ? ` (ends ${formatDay(g.next_charge_on)})` : ''}.
                </span>
              ) : g.next_charge_on ? (
                <span className="text-neutral-600">Next gift: {formatDay(g.next_charge_on)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {message && <p className="mb-3 text-amber-800">{message}</p>}
      {gifts.length > 0 && (
        <form action={openGivingPortal}>
          <button type="submit" className="btn-outline py-2!">
            Manage monthly gift
          </button>
          <p className="mt-2 text-xs text-neutral-500">
            Cancel or change your card on Stripe&rsquo;s secure page. To change the amount, cancel and
            start a new monthly gift.
          </p>
        </form>
      )}
    </div>
  );
}
