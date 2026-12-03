import { ADMIN_NAV } from '@/lib/adminNav';
import AdminPageHeader from '@/components/AdminPageHeader';
import Link from 'next/link';
import { isCurrentEventRow, eventInScope, isEventScope, SCOPE_ALL, whenInMorristown } from '@/lib/events';
import EventFilter from '@/components/EventFilter';
import Notice from '@/components/Notice';
import { redirect } from 'next/navigation';
import { can, bounceNonStaff } from '@/lib/staff';
import {
  loadAdminBadges,
  currentStaff,
  BADGE_TITLES,
  RED_BADGE_TITLES,
  MAIL_BADGE_TITLES,
  WINDOW_BADGES,
} from '@/lib/adminBadges';
import { createClient } from '@/lib/supabase/server';
import { planFailingSince, planFailingNext } from '@/lib/plans';

import ResizableTable from '@/components/ResizableTable';
export const metadata = { title: 'Overview · Staff Admin' };

// The Overview reads in plain language: how many FAMILIES have signed up, how
// many PEOPLE are coming, and what needs staff attention. One per-event table
// carries the detail; nothing is shown twice. (A "registration" is one
// family's sign-up for one event — the labels here avoid assuming staff know
// that vocabulary.)
// One headline number on the Overview. Module level rather than inside the
// page function: this is a server component, so nothing remounts, but the
// lint (react-hooks/static-components) cannot tell, and the habit is worth
// not having.
// Whole days since a timestamp (the off-site backup line). Module level: the
// clock is read here, not in the component's render.
function daysSince(ts) {
  return Math.floor((Date.now() - new Date(ts).getTime()) / 86400000);
}

function Stat({ label, sub, value, tone, href }) {
  const number = tone === 'amber' ? 'text-amber-700' : tone === 'red' ? 'text-red-700' : '';
  const body = (
    <>
      <div className={`text-3xl font-bold ${number}`}>
        {value}
      </div>
      <div className="text-sm font-semibold text-neutral-700">{label}</div>
      <div className="text-xs text-neutral-500">{sub}</div>
    </>
  );
  const cls = `block rounded-lg bg-white border shadow-xs p-5 ${
    tone === 'amber' ? 'border-amber-300' : tone === 'red' ? 'border-red-300 bg-red-50!' : 'border-neutral-200'
  }`;
  // A number that is also the way to the work (14 Oct 2026): "37 awaiting
  // review" opens the review queue.
  return href ? (
    <Link href={href} className={`${cls} hover:shadow-md hover:border-brand`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// The amber card for payment plans with a failed payment still being retried
// (Lawrence, 27 Oct 2026: flag after ONE failure). Not a Stat: it names the
// families, each linked to their registration's plan (#plan opens the Money
// card), so the card itself cannot also be one link. Module level, like Stat.
function FailingPlansCard({ plans }) {
  return (
    <div className="rounded-lg border border-amber-300 bg-white p-5 shadow-xs">
      <div className="text-3xl font-bold text-amber-700">{plans.length}</div>
      <div className="text-sm font-semibold text-neutral-700">
        {plans.length === 1 ? 'Plan payment failed' : 'Plan payments failed'}, retrying
      </div>
      <ul className="mt-1 space-y-0.5 text-xs">
        {plans.map((p) => (
          <li key={p.registrationId}>
            <Link href={`/admin/registrations/${p.registrationId}/#plan`} className="font-semibold text-brand underline">
              {p.household}
            </Link>
            <span className="text-neutral-500"> · {p.next}</span>
          </li>
        ))}
      </ul>
      <Link href="/admin/review/?show=plan" className="mt-1 inline-block text-xs text-neutral-500 underline">
        All payment plan problems
      </Link>
    </div>
  );
}

// [one, many] or a phrase, picked by the count (the same words as the menu's
// tooltips, lib/adminBadges.js).
const words = (t, n) => (Array.isArray(t) ? t[n === 1 ? 0 : 1] : t);

// What is waiting on staff, one linked line per queue with something in it,
// in the sidebar's order (the order a season's work comes). It replaced the
// "New registrations awaiting review" list on 23 Nov 2026 (review): that list
// was Awaiting Review's first column again, and said nothing about the other
// queues. The numbers are the menu's own (loadAdminBadges), so the card and
// the badges always agree. Module level, like Stat.
function WaitingCard({ lines }) {
  return (
    <div id="waiting" className="card scroll-mt-4 mb-8">
      <h3 className="font-bold mb-1">Waiting on staff</h3>
      {lines.length === 0 ? (
        <p className="text-sm text-neutral-500">Nothing is waiting on staff.</p>
      ) : (
        <>
          <p className="text-sm text-neutral-500 mb-3">
            Every current event, the same numbers as the menu. Open one to work through it.
          </p>
          <ul className="divide-y divide-neutral-100">
            {lines.map((l) => (
              <li key={l.key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
                <Link href={l.href} className="min-w-0 text-brand underline font-medium">
                  <span className={`font-bold ${l.red ? 'text-red-700' : 'text-amber-700'}`}>{l.count}</span>{' '}
                  {l.words}
                </Link>
                <span className="text-sm text-neutral-500">{l.page}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default async function AdminOverview({ searchParams }) {
  const params = await searchParams;
  const staff = await currentStaff();
  if (!staff) await bounceNonStaff('/admin/');
  // The Overview is registration numbers (4 Nov 2026). Anyone without
  // Registration read -- a prayer-team login -- goes to the first page in the
  // sidebar they can open instead.
  if (!can(staff, 'read:registration')) {
    const first = ADMIN_NAV.find((n) => n.href !== '/admin' && can(staff, n.need));
    redirect(first ? first.href : '/account/dashboard/?noaccess=1');
  }

  const supabase = await createClient();

  // The event dropdown (Lawrence, 4 Nov 2026: "Week 1 vs Week 2"; first
  // pills, then the shared dropdown every page uses): ?event= narrows the
  // headline numbers and the plan and reply cards to one
  // event or one of the three scopes every page shares -- All, All (current)
  // (none chosen, the default), All (archived) (eventInScope, lib/events.js).
  // The By-event table follows the scope; with one event chosen it keeps
  // every current event, the chosen one highlighted. The scopes replaced the
  // table's own "Show past events" link the same day.
  const { data: eventRows, error: eventRowsError } = await supabase
    .from('events')
    .select('id, name, starts_on, ends_on, archived_at, capacity, waitlist_notice_at')
    .order('starts_on');
  if (eventRowsError) throw new Error(`Events: ${eventRowsError.message}`);
  const scope =
    typeof params?.event === 'string' &&
    (isEventScope(params.event) || (eventRows ?? []).some((e) => e.id === params.event))
      ? params.event
      : '';
  // One event's id, when one is chosen rather than a scope.
  const chosenEvent = scope && !isEventScope(scope) ? scope : null;
  const inScope = (ev) => eventInScope(ev, scope);
  // The By-event table: the scope, or with one event chosen, every current
  // event plus that one (highlighted).
  const inTable = (ev) => eventInScope(ev, chosenEvent ? '' : scope) || (chosenEvent && ev?.id === chosenEvent);

  // As staff, row-level security returns the whole ministry, not one household.
  // Stopped payment plans (22 Oct 2026): money, so only for Payments read --
  // the grant payment_plans_select asks (0101) -- and the card links to the
  // review queue's Plan problems tab, which counts the same way. Since
  // 27 Oct 2026 the same read also feeds the amber card for plans still
  // running with a failed payment (planFailingSince()).
  // The tab is on Awaiting review, which needs Registration read as well.
  const seesStoppedPlans = can(staff, 'read:payments') && can(staff, 'read:registration');
  const [
    { data: regs, error: regsError },
    { data: parts, error: partsError },
    { data: planRows, error: planError },
  ] = await Promise.all([
    supabase.from('registrations').select('id, households ( display_name ), events ( id, name, starts_on, ends_on, archived_at )'),
    supabase
      .from('registration_participants')
      .select('status, registration_id, people ( first_name, last_name )'),
    seesStoppedPlans
      ? supabase
          .from('payment_plans')
          .select('registration_id, status, payment_method_changed_at, payment_installments ( status, attempts, last_error, last_attempt_at )')
          .in('status', ['failed', 'active', 'paused'])
      : Promise.resolve({ data: [], error: null }),
  ]);
  // CLAUDE.md: never turn a query error into an empty list -- the Overview
  // would read as "no registrations".
  if (regsError) throw new Error(`Registrations: ${regsError.message}`);
  if (partsError) throw new Error(`People registered: ${partsError.message}`);
  if (planError) throw new Error(`Payment plans: ${planError.message}`);

  const registrations = regs ?? [];
  const participants = parts ?? [];

  const regById = new Map();
  // The event behind each id, for the current/past split and the scope.
  // Everything here is keyed by the event's id, never its name (Lawrence,
  // 4 Nov 2026): two events with one name -- "Week 1" in two years, should
  // the year ever leave the names -- would otherwise share a row.
  const UNASSIGNED = '~unassigned';
  const eventMeta = new Map();
  for (const r of registrations) {
    regById.set(r.id, {
      household: r.households?.display_name ?? 'Family',
      eventId: r.events?.id ?? UNASSIGNED,
      event: r.events?.name ?? 'Unassigned',
      // The headline numbers follow the scope: by
      // default the CURRENT events only (Lawrence, 4 Nov 2026: an archived
      // test event was still counted) -- the rule every staff page uses.
      current: inScope(r.events),
    });
    if (r.events?.id) eventMeta.set(r.events.id, r.events);
  }

  // Per-event rollup: families, people coming (not cancelled/draft),
  // confirmed, pending review. Cancelled/draft are counted once for the
  // footnote, not mixed into the headline numbers.
  const byEvent = new Map();
  const eventRow = (ev) => {
    if (!byEvent.has(ev)) {
      byEvent.set(ev, {
        families: new Set(),
        people: 0,
        confirmed: 0,
        pending: 0,
        waitlisted: 0,
      });
    }
    return byEvent.get(ev);
  };
  let cancelled = 0;
  let draft = 0;

  for (const p of participants) {
    const meta = regById.get(p.registration_id);
    const ev = meta?.eventId ?? UNASSIGNED;
    if (p.status === 'cancelled') {
      cancelled += 1;
      continue;
    }
    if (p.status === 'draft') {
      draft += 1;
      continue;
    }
    const row = eventRow(ev);
    row.families.add(p.registration_id);
    row.people += 1;
    if (p.status === 'confirmed') row.confirmed += 1;
    // Waitlisted is a decision staff have ALREADY made, not work outstanding.
    // Counting it as "awaiting review" (as this did until 25 Aug) put a
    // number on the page that no amount of reviewing could ever clear, and
    // made the headline disagree with the list underneath it, which only ever
    // showed 'submitted'. Same rule as the nav badges: an amber number has to
    // be reachable by doing the work.
    if (p.status === 'submitted') row.pending += 1;
    if (p.status === 'waitlisted') row.waitlisted += 1;
  }

  const totalFamilies = new Set(
    participants
      .filter((p) => p.status !== 'cancelled' && p.status !== 'draft' && regById.get(p.registration_id)?.current)
      .map((p) => p.registration_id)
  ).size;
  const currentRows = [...byEvent.entries()]
    .filter(([id]) => (eventMeta.has(id) ? inScope(eventMeta.get(id)) : false))
    .map(([, r]) => r);
  const totalPeople = currentRows.reduce((s, r) => s + r.people, 0);
  const totalConfirmed = currentRows.reduce((s, r) => s + r.confirmed, 0);
  const totalPending = currentRows.reduce((s, r) => s + r.pending, 0);
  const totalWaitlisted = currentRows.reduce((s, r) => s + r.waitlisted, 0);

  // Each event's places (events.capacity; null is no limit), by id, as the
  // rollup is keyed. Shown at the top for the events in scope and as a column
  // in By event (Lawrence, 4 Nov 2026: "total camp count relative to
  // capacity ... overview near top").
  const capacityOf = new Map((eventRows ?? []).map((e) => [e.id, e.capacity ?? null]));
  // Places are a question about events still filling: the current ones in
  // scope, or the one event chosen -- not a line for every past event under
  // All, nor any under All (archived).
  const placesLine = (eventRows ?? [])
    .filter((e) => (chosenEvent ? e.id === chosenEvent : inScope(e) && isCurrentEventRow(e)))
    .map((e) => {
      const r = byEvent.get(e.id) ?? { confirmed: 0, pending: 0 };
      const over = e.capacity != null && r.confirmed + r.pending > e.capacity;
      return {
        id: e.id,
        name: e.name,
        over,
        // Staff's "tell families it's full" switch on Setup (0184).
        full: Boolean(e.waitlist_notice_at),
        text:
          e.capacity != null
            ? `${r.confirmed} confirmed of ${e.capacity} places (${Math.max(0, e.capacity - r.confirmed)} left)`
            : `${r.confirmed} confirmed · no capacity set`,
        waiting: r.pending,
      };
    });

  // Families who wrote back in the app and nobody has read it (0126). First on
  // the page (Lawrence, 26 Oct 2026): a reply sat unseen among the sign-ups.
  // Names and events only since 28 Oct; the message is on the registration.
  let replies = [];
  if (can(staff, 'read:registration')) {
    const { data: replyRegs, error: replyError } = await supabase
      .from('registrations')
      .select('id, family_replied_at, households ( display_name ), events!inner ( id, name, starts_on, ends_on, archived_at )')
      .eq('family_reply_unread', true)
      // Not an archived event's, as on the nav badge.
      .is('events.archived_at', null)
      .order('family_replied_at', { ascending: true });
    if (replyError) throw new Error(`Family replies: ${replyError.message}`);
    // Every non-archived event's unless one event or a scope is chosen.
    replies = (replyRegs ?? []).filter((r) => !scope || inScope(r.events)).map((r) => ({
      id: r.id,
      family: r.households?.display_name ?? 'Family',
      event: r.events?.name ?? '',
    }));
  }

  // Registrations at a current event whose plan stopped after three failed
  // payments -- the same rule as the review queue's tab -- and, amber, those
  // whose plan is still running with a failed payment waiting to retry.
  const eventOfReg = new Map(registrations.map((r) => [r.id, r.events]));
  const currentPlans = (planRows ?? []).filter((p) => {
    const ev = eventOfReg.get(p.registration_id);
    return inScope(ev);
  });
  const plansStopped = currentPlans.filter((p) => p.status === 'failed').length;
  const plansFailing = currentPlans
    .map((p) => ({ plan: p, failing: planFailingSince(p) }))
    .filter((x) => x.failing)
    .sort((a, b) => String(a.failing.since ?? '').localeCompare(String(b.failing.since ?? '')))
    .map(({ plan, failing }) => ({
      registrationId: plan.registration_id,
      household: regById.get(plan.registration_id)?.household ?? 'Family',
      next: planFailingNext(failing),
    }));
  // The "Waiting on staff" card: the menu's amber numbers (and its unread
  // replies and red background-check count), one line each, in sidebar
  // order. Only queues this staffer can open; loadAdminBadges() already
  // counts only those.
  const { badges, mailBadges, redBadges } = await loadAdminBadges();

  // The weekly encrypted off-site backup (0189, Lawrence 3 Dec 2026; it runs on
  // Lawrence's PC, REBUILD.md): administrators see when it last ran, amber
  // past 10 days, so a job that stopped quietly gets noticed.
  let backupLine = null;
  if (can(staff, 'admin')) {
    const { data: bk, error: bkError } = await supabase.rpc('offsite_backup_status');
    if (bkError) {
      backupLine = { tone: 'error', text: `The last off-site backup couldn’t be read: ${bkError.message}` };
    } else if (!bk?.[0]) {
      backupLine = { tone: 'warn', text: 'No off-site backup has been recorded yet. REBUILD.md says how to set it up.' };
    } else {
      const days = daysSince(bk[0].taken_at);
      const ago = days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
      backupLine =
        days > 10
          ? { tone: 'warn', text: `Last off-site backup: ${ago} (${whenInMorristown(bk[0].taken_at)}). It should run weekly on Lawrence’s PC; check the task there (REBUILD.md, case c).` }
          : { tone: 'ok', text: `Last off-site backup: ${ago} (${whenInMorristown(bk[0].taken_at)}).` };
    }
  }
  const waitingLines = [];
  for (const n of ADMIN_NAV) {
    if (!can(staff, n.need)) continue;
    const amber = WINDOW_BADGES.has(n.href) ? 0 : badges[n.href] ?? 0;
    const mail = mailBadges[n.href] ?? 0;
    const red = redBadges[n.href] ?? 0;
    if (amber > 0) {
      waitingLines.push({ key: n.href, href: `${n.href}/`, count: amber, words: words(BADGE_TITLES[n.href], amber), page: n.label });
    }
    if (mail > 0) {
      waitingLines.push({
        key: `${n.href}-mail`,
        href: n.href === '/admin/review' ? '/admin/review/?show=replied' : `${n.href}/`,
        count: mail,
        words: words(MAIL_BADGE_TITLES[n.href], mail),
        page: n.label,
      });
    }
    if (red > 0) {
      waitingLines.push({ key: `${n.href}-red`, href: `${n.href}/`, count: red, words: words(RED_BADGE_TITLES[n.href], red), page: n.label, red: true });
    }
  }

  const extraCards =
    (plansStopped > 0 ? 1 : 0) + (plansFailing.length > 0 ? 1 : 0) + (replies.length > 0 ? 1 : 0);

  return (
    <div>
      <AdminPageHeader title="Overview" className="mb-4" />

      <EventFilter
        events={(eventRows ?? []).map((e) => ({
          id: e.id,
          name: e.name,
          startsOn: e.starts_on,
          endsOn: e.ends_on,
          archivedAt: e.archived_at,
        }))}
        selected={scope || null}
        basePath="/admin"
        allowAll
      />

      {placesLine.length > 0 && (
        <ul className="mb-4 space-y-0.5 text-sm text-neutral-700">
          {placesLine.map((l) => (
            <li key={l.id} className={l.over ? 'font-semibold text-amber-900' : ''}>
              <span className="font-semibold">{l.name}:</span> {l.text}
              {l.waiting > 0 && ` · ${l.waiting} awaiting review`}
              {l.over && ' · approving everyone waiting would go over capacity'}
              {/* The way to say so on the public pages (23 Nov 2026 review,
                  A4-23): Setup's full switch, for administrators. */}
              {l.full ? (
                ' · families are told it’s full'
              ) : (
                l.over &&
                can(staff, 'write:setup') && (
                  <>
                    {' · '}
                    <Link href={`/admin/setup/#event-${l.id}`} className="font-normal text-brand underline">
                      Tell families it&rsquo;s full
                    </Link>
                  </>
                )
              )}
            </li>
          ))}
        </ul>
      )}

      <div
        className={`grid grid-cols-1 gap-4 mb-8 ${
          extraCards >= 3
            ? 'sm:grid-cols-3 lg:grid-cols-6'
            : extraCards === 2
              ? 'sm:grid-cols-2 lg:grid-cols-5'
              : extraCards === 1
                ? 'sm:grid-cols-2 lg:grid-cols-4'
                : 'sm:grid-cols-3'
        }`}
      >
        <Stat
          label="Families signed up"
          sub="each family registers once per event"
          value={totalFamilies}
        />
        <Stat
          label="People coming"
          sub={`across those families · ${totalConfirmed} confirmed`}
          value={totalPeople}
        />
        <Stat
          label="Awaiting review"
          sub={
            totalPending > 0
              ? 'open the queue to confirm or waitlist'
              : totalWaitlisted > 0
                ? `nothing waiting on staff · ${totalWaitlisted} waitlisted`
                : 'nothing waiting on staff'
          }
          value={totalPending}
          tone={totalPending > 0 ? 'amber' : undefined}
          href="/admin/review/"
        />
        {/* Unread family replies: one card with the envelope and a count, like
            the others (Lawrence, 28 Oct 2026: the box was still too much). One
            reply opens that registration; more open Awaiting review's tab. */}
        {replies.length > 0 && (
          <Stat
            label={replies.length === 1 ? 'Family wrote back' : 'Families wrote back'}
            sub={replies.length === 1 ? replies[0].family : 'unread replies'}
            value={<><span aria-hidden className="mr-1 text-2xl">✉</span>{replies.length}</>}
            tone="amber"
            href={
              replies.length === 1
                ? `/admin/registrations/${replies[0].id}/#family-messages`
                : '/admin/review/?show=replied'
            }
          />
        )}
        {seesStoppedPlans && plansStopped > 0 && (
          <Stat
            label="Payment plans stopped"
            sub="three failed payments · call the family"
            value={plansStopped}
            tone="red"
            href="/admin/review/?show=plan"
          />
        )}
        {seesStoppedPlans && plansFailing.length > 0 && <FailingPlansCard plans={plansFailing} />}
      </div>

      <WaitingCard lines={waitingLines} />

      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h3 className="font-bold">By event</h3>
          <Link href="/admin/rosters" className="btn-outline btn-sm">
            View full rosters
          </Link>
        </div>
        {/* Every event in the scope at once (16 Oct 2026: every CURRENT
            event): the table is the point of this section, so one event chosen
            at the top of the page (4 Nov 2026) highlights a row here rather
            than hiding the others. Past and archived events are the scopes
            All and All (archived), which replaced a "Show past events" link
            here. A registration with no event shows under All. */}
        {(() => {
          const shownRows = [...byEvent.entries()].filter(([id]) =>
            eventMeta.has(id) ? inTable(eventMeta.get(id)) : scope === SCOPE_ALL
          );
          return (
            <>
              {byEvent.size === 0 ? (
                <p className="text-neutral-500">No sign-ups yet.</p>
              ) : shownRows.length === 0 ? (
                <p className="text-neutral-500">
                  No sign-ups at the chosen events. Choose <em>All</em> above to see every event.
                </p>
              ) : (
          <div className="overflow-x-auto">
            <ResizableTable storageKey="overview">
            <table className="w-full text-left text-sm">
              <thead className="text-neutral-500">
                <tr>
                  <th className="py-2 pr-4 font-semibold">Event</th>
                  <th className="py-2 pr-4 font-semibold text-right">Families</th>
                  <th className="py-2 pr-4 font-semibold text-right">People</th>
                  <th className="py-2 pr-4 font-semibold text-right">Confirmed</th>
                  <th className="py-2 pr-4 font-semibold text-right">Places</th>
                  <th className="py-2 pr-4 font-semibold text-right">Waitlisted</th>
                  <th className="py-2 font-semibold text-right">Awaiting review</th>
                </tr>
              </thead>
              <tbody>
                {shownRows.map(([ev, r]) => (
                  <tr
                    key={ev}
                    id={eventMeta.has(ev) ? `event-${ev}` : undefined}
                    className={`border-t border-neutral-100 ${chosenEvent && ev === chosenEvent ? 'bg-brand-light' : ''}`}
                  >
                    <td className="py-2 pr-4 font-medium">{eventMeta.get(ev)?.name ?? 'Unassigned'}</td>
                    <td className="py-2 pr-4 text-right">{r.families.size}</td>
                    <td className="py-2 pr-4 text-right">{r.people}</td>
                    <td className="py-2 pr-4 text-right text-green-700 font-semibold">{r.confirmed}</td>
                    <td className="py-2 pr-4 text-right text-neutral-600">
                      {capacityOf.get(ev) != null ? capacityOf.get(ev) : <span className="text-neutral-400">no limit</span>}
                    </td>
                    <td className="py-2 pr-4 text-right text-neutral-600">{r.waitlisted}</td>
                    <td className={`py-2 text-right font-semibold ${r.pending > 0 ? 'text-amber-700' : 'text-neutral-400'}`}>
                      {r.pending}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </ResizableTable>
          </div>
              )}
            </>
          );
        })()}
        {(cancelled > 0 || draft > 0) && (
          <p className="mt-3 text-xs text-neutral-400">
            Not counted above:
            {cancelled > 0 ? ` ${cancelled} canceled` : ''}
            {cancelled > 0 && draft > 0 ? ' ·' : ''}
            {draft > 0 ? ` ${draft} unfinished (draft)` : ''}
            .
          </p>
        )}
      </div>

      {backupLine &&
        (backupLine.tone === 'ok' ? (
          <p className="mt-6 text-xs text-neutral-500">{backupLine.text}</p>
        ) : (
          <Notice tone={backupLine.tone} className="mt-6">
            {backupLine.text}
          </Notice>
        ))}
    </div>
  );
}
