import { redirect } from 'next/navigation';
import AdminPageHeader from '@/components/AdminPageHeader';
import { getStaff, can, bounceNonStaff } from '@/lib/staff';
import { createClient } from '@/lib/supabase/server';
import RecordGiftForm from './RecordGiftForm';
import { dayInMorristown, formatDay, whenInMorristown } from '@/lib/events';
import GivingExportBar from './GivingExportBar';
import { paymentStatusPill } from '@/lib/payments';
import { DONATION_FUNDS } from '@/lib/funds';
import { monthlyGivingMode } from '@/lib/giving';
import Pill from '@/components/Pill';
import GiftRefundButton from './GiftRefundButton';

export const metadata = { title: 'Giving · Staff Admin' };

const money = (c) => `$${((c ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

// A refund asked for in the last 15 minutes and not yet accepted by Stripe is
// still in flight: no second button (request_gift_refund() refuses it too).
// Older, it was left by a crash and may be asked again.
function refundRecentlyAsked(g) {
  if (!g.refund_requested_at) return false;
  return new Date(g.refund_requested_at).getTime() > nowMs() - 15 * 60 * 1000;
}
function nowMs() {
  return Date.now();
}

const METHOD_LABEL = {
  card: 'Card',
  bank_transfer: 'Bank transfer',
  check: 'Check',
  cash: 'Cash',
  other: 'Other',
};

// Donor giving records -- deliberately a SEPARATE page from camp payments,
// behind its own permission (can_view_giving; admins implicitly). A registrar
// reconciling camp fees has no need to see who gave what. RLS (migration 0010)
// is the real gate; this check just gives a friendly redirect.
export default async function AdminGivingPage({ searchParams }) {
  const params = await searchParams;
  const fFrom = typeof params?.from === 'string' ? params.from : '';
  const fTo = typeof params?.to === 'string' ? params.to : '';
  const fFund = typeof params?.fund === 'string' ? params.fund : '';
  const fMethod = typeof params?.method === 'string' ? params.method : '';

  const staff = await getStaff();
  if (!staff) await bounceNonStaff('/admin/giving/');
  if (!can(staff, 'giving')) redirect('/admin');

  const supabase = await createClient();
  const { data: gifts, error } = await supabase
    .from('gifts')
    .select(
      'id, donor_name, email, amount_cents, fund, method, status, received_on, created_at, note, recurring_gift_id, ' +
        'stripe_payment_intent_id, refund_requested_at, refund_reason, stripe_refund_id, recurring_gifts ( status )'
    )
    .order('created_at', { ascending: false });
  // CLAUDE.md: never turn a query error into an empty list -- the totals would
  // read as "no gifts".
  if (error) throw new Error(`Gifts: ${error.message}`);

  // Filter by date (received_on, falling back to created date), fund, method.
  // Totals below reflect the filtered set, and the CSV carries the same filters.
  const giftDate = (g) => dayInMorristown(g.received_on ?? g.created_at);
  const allGifts = gifts ?? [];
  const fundOptions = [...new Set(allGifts.map((g) => g.fund).filter(Boolean))].sort();
  const all = allGifts.filter(
    (g) =>
      (!fFrom || giftDate(g) >= fFrom) &&
      (!fTo || giftDate(g) <= fTo) &&
      (!fFund || g.fund === fFund) &&
      (!fMethod || g.method === fMethod)
  );
  // The cards say what period they cover (Lawrence, 15 Oct 2026): with no
  // dates set they are ALL TIME, which a reader was taking for a recent
  // window. Named from the filters, or from the earliest gift on file.
  const earliest = allGifts.map(giftDate).filter(Boolean).sort()[0] ?? null;
  const periodLabel = fFrom && fTo
    ? `${fFrom} to ${fTo}`
    : fFrom
      ? `from ${fFrom}`
      : fTo
        ? `up to ${fTo}`
        : earliest
          ? `all time, since ${earliest}`
          : 'all time';
  const good = all.filter((g) => g.status === 'succeeded' || g.status === 'processing');
  const total = good.reduce((s, g) => s + (g.amount_cents ?? 0), 0);
  const byFund = new Map();
  for (const g of good) byFund.set(g.fund, (byFund.get(g.fund) ?? 0) + (g.amount_cents ?? 0));

  // The year-end statements, one button at top right (23 Nov 2026 review):
  // they were only reachable by choosing "Donor statements" in the export
  // dropdown, which nobody looking for January's letters thought to open.
  // It carries the dates in the filter; the statements page takes this
  // calendar year when none are set.
  const statementQs = new URLSearchParams();
  if (fFrom) statementQs.set('from', fFrom);
  if (fTo) statementQs.set('to', fTo);
  const statementHref = `/admin/giving/statements/${statementQs.size ? `?${statementQs}` : ''}`;
  // Monthly gifts (0192): the page's link once the flag is past off, or as
  // soon as any monthly charge is on file. With the flag off and none on
  // file, this page is as it was.
  // Refunds from this page (0194): Giving write, online gifts received in full.
  const canRefund = can(staff, 'write:giving');
  const showMonthly =
    monthlyGivingMode(process.env.MONTHLY_GIVING) !== 'off' || allGifts.some((g) => g.recurring_gift_id);

  return (
    <div>
      <AdminPageHeader
        title="Giving"
        actions={
          <>
            {showMonthly && (
              <a href="/admin/giving/monthly/" className="btn-outline btn-sm">
                Monthly gifts
              </a>
            )}
            <a href={statementHref} className="btn-outline btn-sm">
              Year-end statements (print)
            </a>
          </>
        }
        intro={
          <>
            Tax-deductible donations, kept separate from camp payments (which are not deductible).
            Online gifts are recorded automatically. Enter mailed checks, cash and PayPal gifts below.
            {/* The Donate form's choices, from lib/funds.js (23 Nov 2026,
                review A4-25): staff could not see the list anywhere. Changing
                it is a code change, so the page says who to ask. */}
            <span className="mt-1 block">
              Funds donors can choose: {DONATION_FUNDS.join(', ')}. Ask Lawrence to change the list.
            </span>
          </>
        }
      />

      {/* Plain GET form: works with no JavaScript, and the URL becomes a
          shareable/bookmarkable report ("gifts to the camp fund this quarter"). */}
      <form method="get" className="card mb-3 flex flex-wrap items-end gap-3 p-4">
        <label className="block">
          <span className="field-label">From</span>
          <input type="date" name="from" defaultValue={fFrom} className="field-sm w-auto" />
        </label>
        <label className="block">
          <span className="field-label">To</span>
          <input type="date" name="to" defaultValue={fTo} className="field-sm w-auto" />
        </label>
        <label className="block">
          <span className="field-label">Fund</span>
          <select name="fund" defaultValue={fFund} className="field-sm w-auto">
            <option value="">All funds</option>
            {fundOptions.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="field-label">Method</span>
          <select name="method" defaultValue={fMethod} className="field-sm w-auto">
            <option value="">All methods</option>
            {Object.entries(METHOD_LABEL).map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn-primary btn-sm">Apply</button>
        {(fFrom || fTo || fFund || fMethod) && (
          <a href="/admin/giving" className="text-sm text-neutral-500 underline">Clear</a>
        )}
      </form>
      {/* Exports: report, then format (GivingExportBar.jsx). Right under the
          filter since 23 Nov 2026 (design scheme): both files follow it. */}
      <GivingExportBar from={fFrom} to={fTo} fund={fFund} method={fMethod} />

      <p className="text-sm text-neutral-600 mb-2">
        Showing <span className="font-semibold">{periodLabel}</span>
        {fFund && <> · {fFund}</>}
        {fMethod && <> · {fMethod}</>}
        {!fFrom && !fTo && <>. Set From and To above to choose a period.</>}
      </p>
      <div className="grid gap-4 sm:grid-cols-3 mb-8">
        <div className="card p-5">
          <div className="text-2xl font-bold">{money(total)}</div>
          <div className="text-sm text-neutral-500">Total gifts (incl. clearing) · {periodLabel}</div>
        </div>
        <div className="card p-5">
          <div className="text-2xl font-bold">{good.length}</div>
          <div className="text-sm text-neutral-500">Gifts recorded · {periodLabel}</div>
        </div>
        <div className="card p-5">
          <div className="text-sm font-semibold mb-1">By fund <span className="font-normal text-neutral-500">· {periodLabel}</span></div>
          {byFund.size === 0 ? (
            <p className="text-sm text-neutral-500">No gifts yet.</p>
          ) : (
            <ul className="text-sm space-y-0.5">
              {[...byFund.entries()].map(([f, c]) => (
                <li key={f} className="flex justify-between">
                  <span className="text-neutral-600">{f}</span>
                  <span className="font-semibold">{money(c)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <RecordGiftForm />

        <div className="card">
          <h3 className="font-bold mb-3">Recent gifts</h3>
          {all.length === 0 ? (
            <p className="text-neutral-500 text-sm">No gifts yet.</p>
          ) : (
            <ul className="divide-y divide-neutral-100 text-sm">
              {all.slice(0, 50).map((g) => (
                <li key={g.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="font-medium">{g.donor_name || g.email || 'Anonymous'}</span>{' '}
                    <span className="text-neutral-500">
                      · {formatDay(giftDate(g))} · {g.fund}
                    </span>
                    <br />
                    <span className="font-semibold">{money(g.amount_cents)}</span>
                    <span className="text-neutral-500"> · {METHOD_LABEL[g.method] ?? g.method}</span>
                    {g.recurring_gift_id && (
                      <>
                        {' '}
                        <Pill tone="info">Monthly</Pill>
                      </>
                    )}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${paymentStatusPill(g.status).cls}`}>
                      {paymentStatusPill(g.status).text}
                    </span>
                    {canRefund &&
                      g.stripe_payment_intent_id &&
                      g.status === 'succeeded' &&
                      !g.stripe_refund_id &&
                      !refundRecentlyAsked(g) && (
                        <GiftRefundButton
                          giftId={g.id}
                          amountLabel={money(g.amount_cents)}
                          method={g.method}
                          monthlyRunning={!!g.recurring_gift_id && g.recurring_gifts?.status !== 'canceled'}
                        />
                      )}
                  </span>
                  {g.refund_requested_at && (
                    <span className="w-full text-xs text-neutral-600">
                      {g.status === 'refunded' ? 'Refunded' : 'Refund sent to Stripe, waiting for Stripe to confirm'}
                      {' · asked '}
                      {whenInMorristown(g.refund_requested_at)}
                      {g.refund_reason && <> · {g.refund_reason}</>}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
