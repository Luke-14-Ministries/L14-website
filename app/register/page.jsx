import Link from 'next/link';
import BackLink, { TITLE_ROW } from '@/components/BackLink';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import { programOf, campKey, registrationOpen, OPEN_EVENT_COLUMNS, enrollmentOption, isWeekName } from '@/lib/events';
import { programFullNote } from '@/lib/eventWords';

export const metadata = { title: 'Register' };

// The neutral front door to registration. Program pages still deep-link
// straight into the right flow -- this page exists for everyone who arrives
// WITHOUT that intent: the dashboard's "register" buttons, the empty
// household page, a bookmark.
//
// One card per PROGRAM (Camp Celebrate, the Retreat, ...), not per session --
// a family choosing "Camp Celebrate" here and their week inside the wizard is
// one decision each. Listing every week here AND asking again at step 3 was
// the redundancy this replaced. Only programs with at least one OPEN event
// appear; the ministry opens and closes registration per event on the admin
// Setup page.

const fmtDate = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

const money = (cents) =>
  `$${((cents ?? 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 0 })}`;

export default async function RegisterPage() {
  const user = await getCurrentUser();
  const supabase = await createClient();

  const { data: events, error: eventsError } = await supabase
    .from('events')
    .select(OPEN_EVENT_COLUMNS)
    .eq('published', true)
    .order('starts_on', { ascending: true });
  // CLAUDE.md: never turn a query error into an empty list -- here it would
  // read as "registration is closed for everything".
  if (eventsError) throw new Error(`Open events: ${eventsError.message}`);

  const open = (events ?? []).filter((e) => registrationOpen(e));

  // Group sessions into programs: "Camp Celebrate 2027 — Week 1/2" becomes one
  // "Camp Celebrate 2027" card spanning both weeks.
  const programs = [];
  for (const e of open) {
    // 0154: one card per camp -- name and year (campKey) -- titled by name.
    const key = campKey(e);
    let p = programs.find((x) => x.key === key);
    if (!p) {
      p = { key, title: programOf(e.name), events: [] };
      programs.push(p);
    }
    p.events.push(e);
  }

  return (
    <section className="bg-neutral-50 py-12 min-h-[60vh]">
      <div className="container-site max-w-2xl mx-auto">
        {/* Signed in, the account pages' header (26 Oct 2026): title left,
            the Back to dashboard pill right. A visitor keeps the public hero. */}
        {user ? (
          <div className={TITLE_ROW}>
            <h1 className="text-3xl font-bold">Register</h1>
            <BackLink />
          </div>
        ) : (
          <h1 className="text-3xl font-bold text-center">Register</h1>
        )}
        <p className={`${user ? 'mt-2' : 'text-center mt-3'} text-neutral-600 mb-8`}>
          {/* Shorter (23 Nov 2026); the volunteer note is said once, here,
              instead of on every card. */}
          One account covers your whole family and every event. Registering a group home or
          church group? Use the same form and add everyone you&rsquo;re bringing.
        </p>
        {programs.length > 0 && (
          <p className={`${user ? '' : 'text-center'} -mt-4 mb-8 text-sm text-neutral-600`}>
            Volunteering? Register here too and choose <strong>Volunteer</strong> as your role.
            You&rsquo;ll fill out the{' '}
            <Link href="/register/volunteer/" className="text-brand underline font-semibold">
              volunteer application
            </Link>{' '}
            after.
          </p>
        )}

        {programs.length === 0 ? (
          <p className="text-center text-neutral-600">
            Registration isn&rsquo;t open just yet. Please check back soon.
          </p>
        ) : (
          <div className="space-y-4">
            {programs.map((p) => {
              const starts = p.events.map((e) => e.starts_on).sort()[0];
              const ends = p.events.map((e) => e.ends_on).sort().slice(-1)[0];
              const fees = [
                ...new Set(
                  p.events.map(
                    (e) => enrollmentOption(e)?.fee_cents
                  )
                ),
              ];
              // Staff's "full" switch on Setup (0184; 8 Dec 2026): said per
              // event, so one full week beside an open one reads right.
              const fullNote = programFullNote(
                p.events.map((e) => ({ name: e.name, full: Boolean(e.waitlist_notice_at) }))
              );
              return (
                <div
                  key={p.key}
                  className="rounded-lg border border-neutral-200 bg-white shadow-xs p-6"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-xl font-bold">{p.title}</h2>
                    <p className="text-sm text-neutral-500">
                      {fmtDate(starts)} &ndash; {fmtDate(ends)} &middot;{' '}
                      {fees.length === 1
                        ? `${money(fees[0])}/person`
                        : `from ${money(Math.min(...fees))}/person`}
                    </p>
                  </div>
                  {p.events.length > 1 && (
                    <p className="mt-1 text-sm text-neutral-600">
                      {p.events.length}{' '}
                      {p.events.every((e) => isWeekName(e.name)) ? 'weeks' : 'sessions'}. You&rsquo;ll
                      choose yours on the next page.
                    </p>
                  )}
                  {fullNote && (
                    <p className="mt-2 text-sm font-semibold text-amber-800">{fullNote}</p>
                  )}
                  {/* One way in (29 Oct 2026, Lawrence): a volunteer
                      registers through the same form, choosing the role
                      Volunteer; the old second "Volunteer" link looked like
                      a separate registration but led to the application,
                      which comes after. */}
                  <div className="mt-4">
                    <Link
                      href={`/register/family/?program=${encodeURIComponent(p.key)}`}
                      className="btn-primary py-2!"
                    >
                      Register
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!user && (
          <p className="mt-8 text-center text-sm text-neutral-600">
              Already have an account?{' '}
              <Link
                href="/account/?next=%2Fregister%2F"
                className="text-brand underline font-semibold"
              >
                Log in
              </Link>
              . You&rsquo;ll come straight back here.
          </p>
        )}
      </div>
    </section>
  );
}
