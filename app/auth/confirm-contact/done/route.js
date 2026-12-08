// The button on /auth/confirm-contact/ posts here (0171). A route, not a
// server action: a server action is held to the two-factor code step by the
// proxy, and this link must work for whoever holds it, signed in or not.
//
// Since 0178 (23 Nov 2026) confirming also says which household and which
// address it replaced, and the old address gets one notice. Since 0191
// (8 Dec 2026) this route is the ONLY way to confirm:
// confirm_household_email_change() is service-role only, called through
// confirmContactEmail() in lib/contactEmail.js, so a change can no longer be
// confirmed straight through the database API without that notice going out.
// Holding the token is still the proof. Neither address goes into the redirect.

import { NextResponse } from 'next/server';
import { confirmContactEmail } from '@/lib/contactEmail';
import { siteOrigin } from '@/lib/origin';

export async function POST(request) {
  const { origin } = new URL(request.url);
  let token = '';
  try {
    token = String((await request.formData()).get('token') ?? '');
  } catch {
    /* not a form post: treated as an unknown link below */
  }
  let ok = false;
  if (token) {
    // The one answer for the site's address (lib/origin.js; 23 Nov 2026, P99).
    ({ ok } = await confirmContactEmail({ token, origin: await siteOrigin() }));
  }
  // 303 so the browser follows with a GET. The address is never put in the URL.
  return NextResponse.redirect(`${origin}/auth/confirm-contact/?status=${ok ? 'ok' : 'expired'}`, { status: 303 });
}
