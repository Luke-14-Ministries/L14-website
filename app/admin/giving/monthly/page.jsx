import { redirect } from 'next/navigation';
import AdminPageHeader from '@/components/AdminPageHeader';
import Pill from '@/components/Pill';
import EmptyState from '@/components/EmptyState';
import { getStaff, can, bounceNonStaff } from '@/lib/staff';
import { createClient } from '@/lib/supabase/server';
import { dollars } from '@/lib/payments';
import { formatDay } from '@/lib/events';

export const metadata = { title: 'Monthly Gifts · Staff Admin' };

const METHOD_LABEL = { card: 'Card', bank_transfer: 'Bank transfer' };

// Monthly gifts (0192, Lawrence 8 Dec 2026): who gives each month, the
// monthly total, gifts whose last charge failed (amber), and cancelled ones
// with their dates. Giving read, as the Giving page; RLS (recurring_gifts_select)
// is the real gate. Read only: staff change an amount or cancel in Stripe,
// and the stripe-giving-webhook brings the change back here.
export default async function MonthlyGivingPage() {
  const staff = await getStaff();
  if (!staff) await bounceNonStaff('/admin/giving/monthly/');
  if (!can(staff, 'giving')) redirect('/admin');

  const supabase = await createClient();
  const { data, error } = await supabase
    .from('recurring_gifts')
    .select(
      'id, donor_name, email, amount_cents, fund, method, status, next_charge_on, cancel_at_period_end, canceled_at, last_failed_at, failed_count, created_at, profile_id'
    )
    .order('created_at', { ascending: false });
  // CLAUDE.md: never turn a query error into an empty list.
  if (error) throw new Error(`Monthly gifts: ${error.message}`);
  const rows = data ?? [];

  const active = rows.filter((r) => r.status === 'active');
  const pastDue = rows.filter((r) => r.status === 'past_due');
  const canceled = rows.filter((r) => r.status === 'canceled');
  // What comes in each month from gifts still running. Past-due gifts are
  // left out of the total until a charge goes through again; a gift set to
  // stop at the end of its month is left out too.
  const counting = active.filter((r) => !r.cancel_at_period_end);
  const monthlyTotal = counting.reduce((s, r) => s + (r.amount_cents ?? 0), 0);

  const who = (r) => r.donor_name || r.email || 'No name';

  return (
    <div>
      <AdminPageHeader
        title="Monthly Gifts"
        back={{ href: '/admin/giving/', label: 'Giving' }}
        intro={
          <>
            Donors who give each month by card or bank transfer. Each month&rsquo;s charge is also an
            ordinary gift on the Giving page, with its receipt. To change an amount or cancel for a donor,
            do it in Stripe and this page follows. Failed and cancelled gifts are emailed to
            giving@luke14ministries.net.
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <div className="card p-5">
          <div className="text-2xl font-bold">{counting.length}</div>
          <div className="text-sm text-neutral-500">Active monthly givers</div>
        </div>
        <div className="card p-5">
          <div className="text-2xl font-bold">{dollars(monthlyTotal)}</div>
          <div className="text-sm text-neutral-500">Each month, from active gifts</div>
        </div>
        <div className="card p-5">
          <div className={`text-2xl font-bold ${pastDue.length ? 'text-amber-700' : ''}`}>{pastDue.length}</div>
          <div className="text-sm text-neutral-500">Last charge failed</div>
        </div>
      </div>

      {pastDue.length > 0 && (
        <section className="card mb-6 border-amber-300 bg-amber-50">
          <h3 className="text-lg font-bold mb-1 text-amber-900">Last charge failed</h3>
          <p className="text-sm text-amber-900 mb-3">
            Stripe is trying again. The donor has been emailed to update their card.
          </p>
          <GiftTable rows={pastDue} who={who} kind="past_due" />
        </section>
      )}

      <section className="card mb-6">
        <h3 className="text-lg font-bold mb-3">Active</h3>
        {active.length === 0 ? (
          <EmptyState>No active monthly gifts.</EmptyState>
        ) : (
          <GiftTable rows={active} who={who} kind="active" />
        )}
      </section>

      <section className="card">
        <h3 className="text-lg font-bold mb-3">Cancelled</h3>
        {canceled.length === 0 ? (
          <EmptyState>No cancelled monthly gifts.</EmptyState>
        ) : (
          <GiftTable rows={canceled} who={who} kind="canceled" />
        )}
      </section>
    </div>
  );
}

function GiftTable({ rows, who, kind }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left">
            <th className="th-cell">Donor</th>
            <th className="th-cell">Each month</th>
            <th className="th-cell">Fund</th>
            <th className="th-cell">Method</th>
            <th className="th-cell">Started</th>
            <th className="th-cell">
              {kind === 'canceled' ? 'Cancelled' : kind === 'past_due' ? 'Failed' : 'Next gift'}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-neutral-100">
              <td className="td-cell">
                <span className="font-medium">{who(r)}</span>
                {r.email && r.donor_name && <span className="block text-xs text-neutral-500">{r.email}</span>}
                {!r.profile_id && <span className="block text-xs text-neutral-500">Guest</span>}
              </td>
              <td className="td-cell font-semibold">{dollars(r.amount_cents)}</td>
              <td className="td-cell">{r.fund}</td>
              <td className="td-cell">{METHOD_LABEL[r.method] ?? r.method}</td>
              <td className="td-cell">{formatDay(r.created_at)}</td>
              <td className="td-cell">
                {kind === 'canceled' ? (
                  r.canceled_at ? formatDay(r.canceled_at) : '—'
                ) : kind === 'past_due' ? (
                  <Pill tone="todo">
                    {r.last_failed_at ? formatDay(r.last_failed_at) : 'Failed'}
                    {r.failed_count > 1 ? ` · try ${r.failed_count}` : ''}
                  </Pill>
                ) : r.cancel_at_period_end ? (
                  <Pill tone="na">Ends {r.next_charge_on ? formatDay(r.next_charge_on) : 'soon'}</Pill>
                ) : r.next_charge_on ? (
                  formatDay(r.next_charge_on)
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
