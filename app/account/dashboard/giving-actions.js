'use server';

// "Manage monthly gift" on the dashboard (0192, Lawrence 8 Dec 2026): opens
// Stripe's hosted Customer Portal, where the donor cancels or changes their
// card. Changing the amount in v1 is cancel and start again, or staff change
// it in Stripe.
//
// Scoped to the signed-in login: the Stripe customer comes from THIS login's
// own recurring_gifts row (an explicit profile_id filter, never RLS alone,
// because staff with Giving read can read every row), and only a customer id
// read that way is ever sent to Stripe. The form sends nothing else.

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getStripe } from '@/lib/stripe/server';
import { siteOrigin } from '@/lib/origin';

export async function openGivingPortal() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect('/account/?next=/account/dashboard/');

  const { data: gift, error } = await supabase
    .from('recurring_gifts')
    .select('stripe_customer_id')
    .eq('profile_id', user.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error('openGivingPortal:', error.message);
    redirect('/account/dashboard/?giving=error#giving');
  }
  if (!gift?.stripe_customer_id) redirect('/account/dashboard/?giving=none#giving');

  const stripe = getStripe();
  if (!stripe) redirect('/account/dashboard/?giving=error#giving');

  let url = null;
  try {
    const origin = await siteOrigin();
    const session = await stripe.billingPortal.sessions.create({
      customer: gift.stripe_customer_id,
      return_url: `${origin}/account/dashboard/#giving`,
    });
    url = session.url;
  } catch (e) {
    // The detail to the log; the donor gets words on the dashboard.
    console.error('openGivingPortal (Stripe):', e?.type, e?.code, e?.message);
  }
  // redirect() outside the try: it works by throwing.
  redirect(url ?? '/account/dashboard/?giving=error#giving');
}
