import PageHero from '@/components/PageHero';
import GivingForm from './GivingForm';
import { asset } from '@/lib/site';
import { createClient } from '@/lib/supabase/server';
import { getStaff } from '@/lib/staff';
import { monthlyGivingMode, monthlyOffered, portalLoginUrl } from '@/lib/giving';

export const metadata = { title: 'Donate' };

const impacts = [
  'Providing practical resources and ongoing support for families',
  'Hosting inclusive events and celebrations where everyone is welcomed',
  'Training churches to become places of genuine belonging',
  'Equipping volunteers to serve individuals and families affected by disability, both locally and around the world',
];

export default async function DonatePage() {
  // Who is giving? Signed-in donors get their gift saved to their account;
  // guests get a gentle heads-up BEFORE they give, so the choice is theirs.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Monthly giving (0192) behind MONTHLY_GIVING: off (default) shows the page
  // exactly as before; staff shows it to signed-in staff only; on, to all.
  // The guests' portal link (STRIPE_PORTAL_LOGIN_URL) shows only with it.
  const mode = monthlyGivingMode(process.env.MONTHLY_GIVING);
  const staff = mode === 'staff' && user ? await getStaff() : null;
  const monthlyEnabled = monthlyOffered(mode, Boolean(staff));
  const portalUrl = monthlyEnabled ? portalLoginUrl(process.env.STRIPE_PORTAL_LOGIN_URL) : null;

  return (
    <>
      <PageHero
        image={asset('/images/IMG_6446.jpg')}
        title="Donate"
        subtitle="Giving is a great way to make a difference in the lives of those with disability"
      />

      <section className="container-site py-14">
        <div className="grid gap-10 lg:grid-cols-2 items-start">
          <div>
            <h2 className="text-3xl font-bold mb-6">
              Thank you for considering Luke 14 Ministries with your donation.
            </h2>
            <div className="prose-site">
              <p>
                By making a donation, you are supporting our mission to help
                those impacted by disability find community and connection.
                Your support makes our programs possible and directly impacts
                lives by:
              </p>
              <ul className="list-disc pl-6 space-y-2">
                {impacts.map((i) => (
                  <li key={i}>{i}</li>
                ))}
              </ul>
              <p>
                Join us in making a difference! Contribute to our General
                Operating Fund or support a specific program like Camp
                Celebrate, Luke 14 Party or Wheels for Kenya close to your
                heart.
              </p>
              <p>
                If you prefer to make your donation via mail, please use{' '}
                <a
                  href="/resources/contribution-and-pledge-form.pdf"
                  target="_blank"
                  rel="noopener"
                  className="text-brand underline"
                >
                  this form
                </a>
                .
              </p>
              <p className="bg-brand-light rounded-sm p-4">
                We also welcome donations of camp supplies for Camp Celebrate,
                medical supplies for our Wheels for Kenya program, and supplies
                for our Luke 14 Party. If you have something you are interested
                in donating, please contact{' '}
                <a
                  href="mailto:darlene@luke14ministries.net"
                  className="text-brand underline"
                >
                  darlene@luke14ministries.net
                </a>{' '}
                to see if we can find a use for your donation!
              </p>
              {/* PayPal gifts never reach the site on their own: staff enter
                  them on Giving, so the donor is told why one is late on a
                  statement (23 Nov 2026, review A4-24). The link stays until
                  Lawrence decides whether PayPal is still wanted. */}
              <p className="text-sm text-neutral-500">
                You can also give through our current PayPal donation page{' '}
                <a
                  href="https://www.paypal.com/donate?hosted_button_id=EJUVCFZ59AU2W"
                  target="_blank"
                  rel="noopener"
                  className="underline"
                >
                  here
                </a>
                . Gifts through PayPal are recorded by our office and may take a
                few days to show on your giving statement.
              </p>
            </div>
          </div>
          <GivingForm
            signedInEmail={user?.email ?? null}
            monthlyEnabled={monthlyEnabled}
            portalUrl={portalUrl}
          />
        </div>
      </section>
    </>
  );
}
