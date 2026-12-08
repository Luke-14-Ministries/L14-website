import 'server-only';

// A family's contact email (households.email), confirmed before it is used
// (0171, Lawrence 23 Nov 2026). Reminders, staff emails and checkout receipts
// all go to that address, so a typo there used to mean a family silently
// missed everything. Now a new address gets a link, and the old one keeps
// getting mail until the link is pressed. The family's own login email needs
// no link: Supabase confirmed it at sign-up.
//
// The token is random and goes only into the emailed link; the database keeps
// its SHA-256 hash, so a leaked table row confirms nothing.
//
// 23 Nov 2026 (security review, 0178): at most 5 links a household a day (the
// database refuses the sixth); each send is logged as the family
// (logOwnEmail), not with the service-role key; and once an address changes,
// the address it replaced gets one notice, so a change nobody in the family
// made does not go unnoticed.
//
// 8 Dec 2026 (security audit, 0191): the token is made by the DATABASE, in
// issue_household_email_change(), which only the service role may run. The
// site used to make it here and pass its hash with the family's own session,
// so any signed-in login could call the function directly with a hash of a
// token it chose, then confirm the change itself without the email. Now this
// file checks the family's session first (assertMine, family_session_ok()),
// then asks through the one service-role client (lib/supabase/admin.js) and
// emails the token it gets back. Confirming is service-role only as well
// (confirmContactEmail below, for /auth/confirm-contact/done), so every
// confirmed change goes through the route that emails the old address.

import { sendEmail, emailShell, logOwnEmail } from '@/lib/email';
import { createAdminClient } from '@/lib/supabase/admin';
import { assertMine } from '@/lib/myHousehold';
import { familyError } from '@/lib/dbErrors';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function contactEmailConfirmEmail({ origin, token, newEmail, oldEmail }) {
  const href = `${origin}/auth/confirm-contact/?token=${encodeURIComponent(token)}`;
  const subject = 'Please confirm your contact email for Luke 14 Ministries';
  const html = emailShell({
    origin,
    title: 'Confirm your contact email',
    bodyHtml: `<p style="margin:0 0 12px;">Someone signed in to a Luke 14 Ministries family account asked to use <strong>${esc(newEmail)}</strong> as the household's contact email. That is where camp reminders and payment receipts go.</p>
<p style="margin:0 0 12px;">Press the button to confirm. ${
      oldEmail
        ? `Until you do, email keeps going to ${esc(oldEmail)}.`
        : 'Until you do, email goes to the address the account signs in with.'
    } The link works for 3 days.</p>
<p style="margin:0;">If this wasn't you, ignore this email and nothing changes.</p>`,
    buttonText: 'Confirm this email',
    buttonHref: href,
  });
  return { subject, html };
}

// The notice to the address that was replaced (0178).
export function contactEmailChangedEmail({ origin, newEmail }) {
  const subject = 'Your Luke 14 Ministries contact email was changed';
  const text = [
    `The contact email for your family's account on the Luke 14 Ministries site is now ${newEmail}.`,
    'Camp reminders and payment receipts go there from now on, not to this address.',
    'If you did not expect this, write to registration@luke14ministries.net.',
  ].join('\n\n');
  const html = emailShell({
    origin,
    title: 'Your contact email was changed',
    bodyHtml: `<p style="margin:0 0 12px;">The contact email for your family's account on the Luke 14 Ministries site is now <strong>${esc(newEmail)}</strong>. Camp reminders and payment receipts go there from now on, not to this address.</p>
<p style="margin:0;">If you did not expect this, write to <a href="mailto:registration@luke14ministries.net" style="color:#ffffff;">registration@luke14ministries.net</a>.</p>`,
  });
  return { subject, html, text };
}

const sameAddress = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

const SAVE_FAILED = 'Your new contact email could not be saved.';
const NOT_SET_UP =
  'Contact email changes are not working just now. Please try again later, or write to registration@luke14ministries.net.';

// After a link is pressed on the signed-out confirm page. Logged through
// log_contact_change_notice() (service role since 0191), which needs the
// link's own token and writes once. A failure is noted and never undoes the
// change.
async function noticeAfterConfirm({ admin, origin, token, newEmail, previousEmail }) {
  if (!previousEmail || sameAddress(previousEmail, newEmail)) return;
  const mail = contactEmailChangedEmail({ origin, newEmail });
  const sent = await sendEmail({ to: previousEmail, subject: mail.subject, html: mail.html, text: mail.text });
  const { error } = await admin.rpc('log_contact_change_notice', {
    p_token: token,
    p_status: sent?.ok ? 'sent' : 'failed',
    p_provider_message_id: sent?.id ?? null,
    p_error: sent?.ok ? null : String(sent?.error ?? '').slice(0, 1000),
  });
  if (error) console.error('contact email change notice log:', error.message);
}

// Press the link (the POST from /auth/confirm-contact/). Holding the token is
// the proof, so no sign-in is needed. The route is the only caller of
// confirm_household_email_change() (service role, 0191), and every change it
// confirms emails the address it replaced, here. Returns { ok }.
export async function confirmContactEmail({ token, origin }) {
  const admin = createAdminClient();
  if (!admin) {
    console.error('confirm contact email: the service-role client is not configured');
    return { ok: false };
  }
  const { data, error } = await admin.rpc('confirm_household_email_change', { p_token: token });
  if (error) console.error('confirm contact email:', error.message);
  const row = Array.isArray(data) ? data[0] ?? null : null;
  if (!row?.new_email) return { ok: false };
  // A failed notice never undoes the change, and never shows as a failure.
  try {
    await noticeAfterConfirm({ admin, origin, token, newEmail: row.new_email, previousEmail: row.previous_email });
  } catch (e) {
    console.error('contact email change notice:', e?.message);
  }
  return { ok: true };
}

// Ask for a new contact address. Returns { ok, status, error }:
//   status 'unchanged' -- it is already the contact email;
//   status 'applied'   -- it is the login email, set straight away;
//   status 'pending'   -- a link was emailed to it.
// `supabase` is the family's own client and proves who is asking: signed
// in, in this household, past the two-factor step. Only then does the
// service-role client record the request and hand back the token (0191);
// the family's session never chooses or sees one.
export async function requestContactEmailChange({ supabase, householdId, email, origin, oldEmail }) {
  const {
    data: { user } = {},
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: 'You have been signed out. Please sign in again.' };
  const { error: scopeError } = await assertMine(supabase, { household: householdId });
  if (scopeError) return { ok: false, error: scopeError };
  const { data: sessionOk, error: sessionError } = await supabase.rpc('family_session_ok');
  if (sessionError) return { ok: false, error: familyError('requestContactEmailChange session', sessionError, SAVE_FAILED) };
  if (sessionOk !== true) return { ok: false, error: 'Enter your two-factor code first.' };

  const admin = createAdminClient();
  if (!admin) {
    console.error('requestContactEmailChange: the service-role client is not configured');
    return { ok: false, error: NOT_SET_UP };
  }
  const { data, error } = await admin.rpc('issue_household_email_change', {
    p_household_id: householdId,
    p_profile_id: user.id,
    p_login_email: user.email ?? null,
    p_email: email,
  });
  if (error) return { ok: false, error: familyError('requestContactEmailChange', error, SAVE_FAILED) };
  const row = Array.isArray(data) ? data[0] ?? null : null;
  const status = row?.status;
  const token = row?.token;
  if (!['unchanged', 'applied', 'pending'].includes(status)) {
    console.error('requestContactEmailChange: unexpected answer', status);
    return { ok: false, error: NOT_SET_UP };
  }
  if (status === 'applied' && oldEmail && !sameAddress(oldEmail, email)) {
    // Their own login email, set at once: tell the address it replaced.
    const newEmail = String(email).trim().toLowerCase();
    const mail = contactEmailChangedEmail({ origin, newEmail });
    const sent = await sendEmail({ to: oldEmail, subject: mail.subject, html: mail.html, text: mail.text });
    await logOwnEmail(supabase, {
      householdId,
      to: oldEmail,
      templateKey: 'contact_email_changed',
      subject: mail.subject,
      sent,
      bodyText: mail.text,
    });
  }
  if (status !== 'pending') return { ok: true, status };
  if (!token) {
    console.error('requestContactEmailChange: pending without a token');
    return { ok: false, error: NOT_SET_UP };
  }

  const to = String(email).trim().toLowerCase();
  const { subject, html } = contactEmailConfirmEmail({ origin, token, newEmail: to, oldEmail });
  const sent = await sendEmail({ to, subject, html });

  // In the family's Emails sent like every other email to a family. The body
  // is left out on purpose: it carries the link, and a stored link would
  // confirm the address for whoever read the log.
  await logOwnEmail(supabase, {
    householdId,
    to,
    templateKey: 'contact_email_confirm',
    subject,
    sent,
    bodyText: '(Confirmation link for a new contact email. The link is not kept.)',
  });

  if (!sent?.ok) {
    return {
      ok: false,
      status,
      error: `The confirmation email to ${to} could not be sent. Please try again in a minute, or write to registration@luke14ministries.net.`,
    };
  }
  return { ok: true, status };
}

// The address Stripe's checkout starts with, so the receipt goes where the
// family's other camp email goes (Lawrence, 23 Nov 2026). The household's
// confirmed contact email, else the login's. The payer can still change it
// in checkout (a grandparent paying), and the webhook records what was used.
export async function checkoutEmail(supabase, registrationId, loginEmail) {
  const { data, error } = await supabase
    .from('registrations')
    .select('households ( email )')
    .eq('id', registrationId)
    .maybeSingle();
  if (error) console.error('checkout email (household):', error.message);
  return (data?.households?.email ?? '').trim() || loginEmail || undefined;
}
