import BackLink, { TITLE_ROW } from '@/components/BackLink';
import { redirect } from 'next/navigation';
import { createClient, getCurrentUser } from '@/lib/supabase/server';
import PrintButton from './PrintButton';
import { agreementText, formatDay } from '@/lib/events';
import { familyError } from '@/lib/dbErrors';

// One name per account page, in sentence case, the same in the heading, the
// dashboard's links and the browser tab (23 Nov 2026).
export const metadata = { title: 'Signed agreements' };

// A family's copy of what they signed.
//
// Two reasons this page exists rather than a download link. First, it is
// standard practice for an electronic signature to be accompanied by the
// ability to retain a copy of what was agreed to -- a checkbox with no record
// behind it is weak evidence for the ministry as well as unfair to the family.
// Second, our agreements are versioned by key + version and signatures point at
// the specific row, so we can show the EXACT text someone agreed to years
// later, even after the board revises the wording. "You agreed to the 2026
// forms" is not the same claim.
//
// Saving a copy is the browser's print-to-PDF, which every phone and desktop
// has, rather than a generated file we would then have to store and secure.

// Ministry time, said as such (23 Nov 2026, review): the server runs on UTC,
// so a signature at 9pm in Morristown printed as the next morning.
const TZ = 'America/New_York';
const fmtDateTime = (iso) =>
  `${new Date(iso).toLocaleString('en-US', {
    timeZone: TZ,
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })} ET`;

const SIGNER_ROLE_LABEL = {
  // "for themselves" was a mis-caption, not just terse: the option it
  // renders says "myself and my household", so a release covering a whole
  // family read as though it covered one person (spotted 25 Aug on a
  // registration containing a seven-year-old).
  // The value every signature taken from 25 Aug onward carries. The older
  // four are kept because the rows that used them are still on file, and a
  // signature is never rewritten.
  all_registered: 'on behalf of everyone on this registration',
  self: 'for themselves and their household',
  parent: 'as a parent',
  guardian: 'as parent or legal guardian',
  account_holder: 'as the account holder',
};

// Per-person signatures (30 Sep 2026): the capacity each person was signed for in.
const PERSON_ROLE_LABEL = {
  self: 'themselves',
  parent_guardian: 'parent or legal guardian',
  legal_guardian: 'legal guardian',
  authorized_adult: 'with their permission',
};

const CONSENT_LABEL = {
  media: 'Photos and video: may be featured in published material',
  directory: 'Included in the participant directory',
};

export default async function AgreementsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/account/?next=/account/agreements/');

  const supabase = await createClient();
  const { data: memberRows, error: memberError } = await supabase
    .from('household_members')
    .select('household_id')
    .eq('profile_id', user.id)
    .limit(1);
  // Without this check a failed lookup reads as "no household, nothing signed".
  if (memberError) throw new Error(`Your household: ${memberError.message}`);
  const householdId = memberRows?.[0]?.household_id;

  let signatures = [];
  let consents = [];
  let queryError = null;

  if (householdId) {
    // Standing rule on this project: never swallow a query error. A blank page
    // where a signature should be is exactly the kind of thing someone would
    // read as "we never signed anything".
    const [sigRes, personSigRes, conRes] = await Promise.all([
      supabase
        .from('agreement_signatures')
        .select(
          `id, signed_at, signer_name, signer_role, status, agreement_id,
           agreements ( key, version, title, body ),
           registrations ( events ( name, starts_on, ends_on ) )`
        )
        .eq('household_id', householdId)
        .order('signed_at', { ascending: false }),
      // Per-person signatures carry no household_id -- they belong to the
      // person -- so they are found through the person (30 Sep 2026).
      supabase
        .from('agreement_signatures')
        .select(
          `id, signed_at, signer_name, signer_role, status, agreement_id,
           agreements ( key, version, title, body ),
           registrations ( events ( name, starts_on, ends_on ) ),
           people!inner ( first_name, last_name, household_id )`
        )
        .eq('people.household_id', householdId)
        .order('signed_at', { ascending: false }),
      supabase
        .from('person_consents')
        .select('id, kind, granted, recorded_at, people!inner ( id, first_name, last_name, household_id )')
        .eq('people.household_id', householdId)
        .order('recorded_at', { ascending: false }),
    ]);
    signatures = [...(sigRes.data ?? []), ...(personSigRes.data ?? [])].sort((a, b) =>
      (b.signed_at ?? '').localeCompare(a.signed_at ?? '')
    );
    consents = conRes.data ?? [];
    // The database's words go to the server log, not the page.
    const readError = sigRes.error || personSigRes.error || conRes.error;
    queryError = readError ? familyError('agreements page', readError, "We couldn't load your agreements.") : null;
  }

  // Group signatures by the event they were signed for, newest first. A family
  // that has attended three years running should see three clean blocks, not
  // eighteen rows.
  // Within an event, one entry per agreement version, listing everyone it was
  // signed for -- a family of four signed per person should read as one text
  // and four names, not four copies of the same paragraph.
  const byEvent = new Map();
  for (const s of signatures) {
    const name = s.registrations?.events?.name ?? 'General';
    if (!byEvent.has(name)) byEvent.set(name, { event: s.registrations?.events ?? null, rows: [], byAgreement: new Map() });
    const g = byEvent.get(name);
    g.rows.push(s);
    if (!g.byAgreement.has(s.agreement_id)) g.byAgreement.set(s.agreement_id, { agreement: s.agreements, sigs: [] });
    g.byAgreement.get(s.agreement_id).sigs.push(s);
  }

  // Latest answer per person per kind -- the current permission. Earlier rows
  // are history and stay in the database, but showing a family a withdrawn
  // "yes" alongside their "no" would only confuse.
  const currentConsents = [];
  const seenConsent = new Set();
  for (const c of consents) {
    const k = `${c.people?.id}:${c.kind}`;
    if (seenConsent.has(k)) continue;
    seenConsent.add(k);
    currentConsents.push(c);
  }

  return (
    <section className="print-sheet bg-neutral-50 py-12 min-h-[60vh] print:min-h-0 print:bg-white print:py-0">
      <div className="container-site max-w-3xl mx-auto">
        <div className="print:hidden">
          {/* The account pages' header (26 Oct 2026): title left, the Back to
              dashboard pill right; Print, this page's action, below the intro. */}
          <div className={TITLE_ROW}>
            <h1 className="text-3xl font-bold">Signed agreements</h1>
            <BackLink />
          </div>
          <p className="text-neutral-600 mt-2">
            Everything your household has signed, with the exact wording.
          </p>
          {signatures.length > 0 && (
            <div className="mt-4 mb-8">
              <PrintButton />
            </div>
          )}
        </div>

        {/* Only visible on paper / in the PDF. The logo matters here in a way
            it does not on screen: this page becomes a standalone document that
            may be printed, filed, or emailed on years later, and a page of
            legal text with no letterhead does not read as the ministry's. */}
        <div className="hidden print:block mb-6 border-b-2 border-neutral-800 pb-3">
          <img
            src="/images/Luke_14_Ministries_Logo__285_x_2_in_29.png"
            alt="Luke 14 Ministries"
            className="h-14 w-auto mb-3"
          />
          <h1 className="text-3xl font-bold">Signed agreements</h1>
          <p className="text-sm text-neutral-600">
            Account: {user.email} · Printed{' '}
            {new Date().toLocaleDateString('en-US', {
              timeZone: TZ,
              month: 'long',
              day: 'numeric',
              year: 'numeric',
            })}
          </p>
        </div>

        {queryError && (
          <p className="rounded-sm border border-red-300 bg-red-50 px-4 py-3 text-red-800">
            {queryError}
          </p>
        )}

        {!householdId || signatures.length === 0 ? (
          <p className="mt-6 text-neutral-600">
            Nothing signed yet. The agreements come up when you register, and your signed copy
            shows here after that.
          </p>
        ) : (
          <div className="space-y-8">
            {[...byEvent.entries()].map(([eventName, { event, rows, byAgreement }]) => (
              <div
                key={eventName}
                className="rounded-lg border border-neutral-200 bg-white shadow-xs p-6 sm:p-8 print:border-0 print:shadow-none print:p-0"
              >
                <h2 className="text-xl font-bold">{eventName}</h2>
                <p className="mt-1 text-sm text-neutral-600">
                  Signed by <strong>{rows[0].signer_name}</strong>
                  {rows[0].people ? '' : ` ${SIGNER_ROLE_LABEL[rows[0].signer_role] ?? ''}`} on{' '}
                  {fmtDateTime(rows[0].signed_at)}.
                </p>
                <div className="mt-4 space-y-4">
                  {[...byAgreement.values()].map(({ agreement, sigs }) => {
                    const people = sigs.filter((x) => x.people);
                    return (
                      <div key={sigs[0].id} className="rounded-sm border border-neutral-200 p-4">
                        <p className="font-bold">
                          {agreement?.title}{' '}
                          <span className="font-normal text-xs text-neutral-500">
                            (version {agreement?.version})
                          </span>
                        </p>
                        <p className="mt-1 text-sm text-neutral-700">
                          {agreementText(agreement?.body, event)}
                        </p>
                        {people.length > 0 && (
                          <p className="mt-2 text-xs text-neutral-600">
                            Signed for:{' '}
                            {people
                              .map(
                                (x) =>
                                  `${x.people.first_name} ${x.people.last_name} (${
                                    PERSON_ROLE_LABEL[x.signer_role] ?? x.signer_role
                                  }, ${new Date(x.signed_at).toLocaleDateString('en-US', {
                                    timeZone: TZ,
                                    month: 'short',
                                    day: 'numeric',
                                    year: 'numeric',
                                  })})`
                              )
                              .join('; ')}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {currentConsents.length > 0 && (
          <div className="mt-8 rounded-lg border border-neutral-200 bg-white shadow-xs p-6 sm:p-8 print:border-0 print:shadow-none print:p-0">
            <h2 className="text-xl font-bold">Permissions</h2>
            <p className="mt-1 text-sm text-neutral-600">
              These are choices, not agreements. You can change either one at any
              time.
            </p>
            <ul className="mt-4 space-y-2">
              {currentConsents.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline gap-2 text-sm">
                  <span className="font-semibold">
                    {c.people?.first_name} {c.people?.last_name}
                  </span>
                  <span className="text-neutral-600">· {CONSENT_LABEL[c.kind] ?? c.kind}:</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                      c.granted ? 'bg-green-100 text-green-800' : 'bg-neutral-200 text-neutral-700'
                    }`}
                  >
                    {c.granted ? 'Yes' : 'No'}
                  </span>
                  <span className="text-xs text-neutral-400">
                    recorded {formatDay(c.recorded_at)}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-neutral-500 print:hidden">
              To change one, open your registration and update the person&rsquo;s
              answer, or contact camp staff. We keep a record of what was permitted
              and when, because a photo we publish can outlast the permission. If a
              particular photo ever concerns you, email{' '}
              <span className="font-semibold">info@luke14ministries.net</span>. We take
              thousands of photos each week, so we can&rsquo;t promise nobody appears in
              the background of a group shot, but we will take care of a specific
              request promptly.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
