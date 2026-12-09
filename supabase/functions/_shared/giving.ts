// Gift emails for the edge functions: the donor's receipts and notices, and
// the alerts to the giving team. Used by stripe-giving-webhook (monthly gifts,
// 0192) and stripe-refund-webhook (the donor's refund email, 8 Dec 2026). The
// one-time receipt in stripe-webhook predates this file and stays there; it
// borrows only FUND_PREFERENCE_LINE (9 Dec 2026).
//
// Two differences from the plan emails in plans.ts, both on purpose:
//   * the sender is GIFT_FROM (giving@ by default), and the footer is the
//     501(c)(3) acknowledgment, not the "not tax-deductible" camp line;
//   * nothing is written to message_log. Staff with Registration read see
//     message_log, and who gave what is the Giving grant's alone (0101). The
//     one-time gift receipt has never been logged there either.

import { esc } from './plans.ts';

export { esc };

const DEFAULT_GIFT_FROM = 'Luke 14 Ministries <giving@luke14ministries.net>';
// Failed and cancelled monthly gifts are told to the giving team (Lawrence,
// 8 Dec 2026). GIVING_ALERT_TO overrides it, as STAFF_ALERT_TO does for plans.
const DEFAULT_GIVING_ALERT_TO = 'giving@luke14ministries.net';

// The donor's designation is a preference (Lawrence's wording, 8 Dec 2026). Printed in
// every monthly receipt, in the same words as the Donate form.
export const FUND_PREFERENCE_LINE =
  "Your designation shows your preference. We give it priority, but if ministry needs require it, or gifts to one area outpace its needs, we may use your gift where it's needed most.";

// Stripe's portal login link for guests (STRIPE_PORTAL_LOGIN_URL, a function
// secret; the same value as the Vercel setting). Only a Stripe billing login
// address is printed, so a mistyped secret hides the line.
export function portalLoginUrl(): string | null {
  const v = (Deno.env.get('STRIPE_PORTAL_LOGIN_URL') ?? '').trim();
  return /^https:\/\/billing\.stripe\.com\/p\/login\/[A-Za-z0-9_-]+$/.test(v) ? v : null;
}

const DONOR_FOOTER = `<p style="font-size:12px;color:#888">Luke 14 Ministries is a registered 501(c)(3) tax-exempt organization (EIN 82-2389397). Your donation is tax-deductible to the extent allowed by law, and no goods or services were provided in exchange for this contribution. Please keep this receipt for your records. Questions? <a href="mailto:giving@luke14ministries.net" style="color:#14606a">giving@luke14ministries.net</a> · (423) 748-4954.</p>`;
// A refund is not a receipt: no tax line, nothing to keep for the records.
export const REFUND_FOOTER = `<p style="font-size:12px;color:#888">Luke 14 Ministries, Morristown, Tennessee. Questions? <a href="mailto:giving@luke14ministries.net" style="color:#14606a">giving@luke14ministries.net</a> · (423) 748-4954.</p>`;
const STAFF_FOOTER = `<p style="font-size:12px;color:#888">Sent by the website's monthly giving webhook (stripe-giving-webhook).</p>`;

export function giftShell(title: string, body: string, footer: string = DONOR_FOOTER): string {
  return `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#222">
  <div style="background:#14606a;color:#fff;padding:18px 24px;border-radius:8px 8px 0 0">
    <h1 style="margin:0;font-size:20px">Luke 14 Ministries</h1>
    <p style="margin:4px 0 0;font-size:13px;opacity:.85">${title}</p>
  </div>
  <div style="border:1px solid #dde3e4;border-top:none;padding:20px 24px;border-radius:0 0 8px 8px;font-size:14px">
    ${body}
    ${footer}
  </div>
</div>`;
}

// A table of label/value rows, values already escaped by the caller.
export function giftTable(rows: Array<[string, string]>): string {
  return `<table style="width:100%;border-collapse:collapse;font-size:14px">${rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:4px 12px 4px 0;color:#555">${esc(k)}</td><td style="padding:4px 0;text-align:right">${v}</td></tr>`
    )
    .join('')}</table>`;
}

export type GiftSent = { ok: boolean; id: string | null; error: string | null };

async function resend(to: string, subject: string, html: string): Promise<GiftSent> {
  try {
    const key = Deno.env.get('RESEND_API_KEY');
    if (!key) return { ok: false, id: null, error: 'RESEND_API_KEY is not set, so nothing was sent.' };
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: Deno.env.get('GIFT_FROM') ?? DEFAULT_GIFT_FROM, to: [to], subject, html }),
    });
    const text = await resp.text();
    if (!resp.ok) return { ok: false, id: null, error: `The mail provider refused it (${resp.status}): ${text.slice(0, 300)}` };
    let id: string | null = null;
    try {
      id = (JSON.parse(text) as { id?: string }).id ?? null;
    } catch {
      id = null;
    }
    return { ok: true, id, error: null };
  } catch (e) {
    return { ok: false, id: null, error: `The mail provider could not be reached: ${String((e as Error)?.message ?? e)}` };
  }
}

// Where the ministry writes to a donor (Lawrence, 8-9 Dec 2026): a donor who
// was signed in when giving is written to at their household's contact email,
// the same rule as every family email (CLAUDE.md: the sign-in email is only
// for signing in). Looked up at send time, so a gift set up before the rule,
// or a contact email changed since, still reaches the right place. A guest, a
// login with no household, or a failed lookup falls back to the address
// Stripe has. The admin client is the function's service-role client.
// deno-lint-ignore no-explicit-any
export async function donorAddress(admin: any, profileId: string | null, fallback: string | null): Promise<string | null> {
  if (!profileId) return fallback;
  try {
    const { data: m, error } = await admin.from('household_members').select('household_id').eq('profile_id', profileId);
    if (error) {
      console.error(`[giving] household lookup failed: ${error.message}`);
      return fallback;
    }
    const ids = [...new Set(((m ?? []) as Array<{ household_id: string }>).map((r) => r.household_id))];
    if (ids.length === 0) return fallback;
    const { data: h, error: hErr } = await admin
      .from('households')
      .select('email')
      .in('id', ids)
      .not('email', 'is', null)
      .limit(1)
      .maybeSingle();
    if (hErr) {
      console.error(`[giving] contact email lookup failed: ${hErr.message}`);
      return fallback;
    }
    return (h?.email as string | undefined)?.trim() || fallback;
  } catch (e) {
    console.error(`[giving] contact email lookup error: ${String((e as Error)?.message ?? e)}`);
    return fallback;
  }
}

// To the donor. Never thrown: the money write it follows has already happened.
export async function sendGiftEmail(m: {
  to: string | null;
  subject: string;
  title: string;
  body: string;
  what: string;
  staff?: boolean;
  footer?: string;
}): Promise<GiftSent> {
  if (!m.to) {
    console.warn(`[giving] no address for ${m.what}: not sent`);
    return { ok: false, id: null, error: 'No email address on file.' };
  }
  const sent = await resend(m.to, m.subject, giftShell(m.title, m.body, m.footer ?? (m.staff ? STAFF_FOOTER : DONOR_FOOTER)));
  if (sent.ok) console.log(`[giving] ${m.what} emailed`);
  else console.error(`[giving] ${m.what} failed: ${sent.error}`);
  return sent;
}

// To the giving team.
export async function alertGiving(m: { subject: string; body: string; what: string }): Promise<GiftSent> {
  const to = Deno.env.get('GIVING_ALERT_TO') ?? DEFAULT_GIVING_ALERT_TO;
  return await sendGiftEmail({
    to,
    subject: `[Monthly giving] ${m.subject}`,
    title: 'Monthly giving alert',
    body: m.body,
    what: m.what,
    staff: true,
  });
}
