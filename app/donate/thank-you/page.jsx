import Link from 'next/link';
import { getStripe } from '@/lib/stripe/server';
import { dollars } from '@/lib/payments';

export const metadata = { title: 'Thank you' };

// A Checkout Session id as Stripe writes it. Anything else in the address
// is not worth a call to Stripe (23 Nov 2026, security review): the page is
// public, so without this anyone could make the server ask Stripe about any
// string, as often as they liked.
const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

// Where Stripe returns a donor after giving. The gift is recorded by the
// stripe-webhook Edge Function; this page just says thank you and sets
// expectations (including the pending state of a bank-transfer gift).
export default async function DonateThankYouPage({ searchParams }) {
  const params = await searchParams;
  const raw = typeof params?.session_id === 'string' ? params.session_id : '';
  const sessionId = SESSION_ID.test(raw) ? raw : '';

  let amount = null;
  let pending = false;
  // A monthly gift's session (0192): mode subscription, metadata.monthly.
  let monthly = false;
  const stripe = getStripe();
  if (stripe && sessionId) {
    try {
      const s = await stripe.checkout.sessions.retrieve(sessionId);
      // Only a gift's own session shows its amount (metadata.gift, set by
      // createDonationCheckout). A camp payment's session id pasted here
      // gets the plain thank-you, never that family's amount or status.
      if (s.metadata?.gift === '1') {
        amount = s.amount_total;
        pending = s.payment_status !== 'paid';
        monthly = s.mode === 'subscription' && s.metadata?.monthly === '1';
      }
    } catch {
      /* generic message */
    }
  }

  return (
    <section className="bg-brand-light min-h-[60vh] py-14">
      <div className="container-site max-w-md mx-auto">
        <div className="rounded-lg border border-neutral-200 shadow-sm bg-white p-6 sm:p-8 text-center">
          <div className="text-4xl mb-2">💛</div>
          <h1 className="text-3xl font-bold mb-3">
            {monthly ? 'Thank you for giving monthly!' : 'Thank you for your gift!'}
          </h1>
          {monthly ? (
            <p className="text-neutral-700">
              {amount != null ? (
                <>
                  Your monthly gift of <strong>{dollars(amount)}</strong> has started.
                </>
              ) : (
                <>Your monthly gift has started.</>
              )}{' '}
              {pending
                ? "Bank transfers can take a few days to clear. We'll email a receipt when each gift is received."
                : "A receipt is on its way to your email, and you'll get one each month."}{' '}
              The link to cancel or change your card is in each receipt.
            </p>
          ) : (
          <p className="text-neutral-700">
            {amount != null ? (
              <>
                Your gift of <strong>{dollars(amount)}</strong>{' '}
                {pending ? 'is on its way' : 'has been received'}.
              </>
            ) : (
              <>Your gift {pending ? 'is on its way' : 'has been received'}.</>
            )}{' '}
            {pending
              ? 'Bank transfers can take a few days to clear. There is nothing more for you to do.'
              : 'A receipt for your records is on its way to your email.'}
          </p>
          )}
          <p className="mt-4 text-neutral-700">
            Your generosity helps families affected by disability find community and
            connection. Thank you for being part of this.
          </p>
          <p className="mt-4 text-xs text-neutral-500">
            Luke 14 Ministries is a registered 501(c)(3) nonprofit (EIN 82-2389397).
            Donations are tax-deductible; no goods or services are provided in exchange
            for this contribution.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Link href="/" className="btn-primary py-2!">
              Back to the site
            </Link>
            <Link href="/account/dashboard/" className="btn-outline py-2!">
              My giving history
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
