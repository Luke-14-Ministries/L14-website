-- 0192_recurring_gifts.sql
--
-- 8 Dec 2026 (Lawrence). Monthly giving, phase 1. A donor chooses Monthly on
-- the Donate page and Stripe Checkout starts a subscription. A NEW edge
-- function, stripe-giving-webhook, keeps this table in step with Stripe and
-- turns every monthly charge into an ordinary gifts row (status succeeded),
-- so receipts, the dashboard, the year-end statement, the Giving page and the
-- exports work unchanged. The live stripe-webhook is not touched.
--
-- 1. recurring_gifts: one row per Stripe subscription. Written ONLY by the
--    edge function as service_role. Nobody signed in inserts, updates or
--    deletes. A donor reads their own rows (profile_id, linked when they were
--    signed in while giving); staff read every row with the Giving grant,
--    the same rule as gifts since 0101. Every write lands in money_change_log
--    (0111), as payment_plans do, so a cancellation or an amount change has a
--    history.
-- 2. gifts gains recurring_gift_id, stripe_invoice_id (unique: one gift per
--    Stripe invoice, so Stripe's retries never record a charge twice) and
--    receipt_emailed_at (the claim stamp: only the delivery whose stamp took
--    sends the receipt, as payment_refunds.receipt_emailed_at in 0146).
--    A hand-recorded gift (check, cash, other) can never carry the first two.
--
-- Status words: active, past_due (a charge failed and Stripe is retrying),
-- canceled (Stripe's spelling, so the edge function maps nothing by hand).

begin;

-- ---------------------------------------------------------------------------
-- 1. recurring_gifts
-- ---------------------------------------------------------------------------
create table public.recurring_gifts (
  id                         uuid primary key default gen_random_uuid(),
  -- Null for a guest donor. Guests manage their gift through Stripe's portal
  -- login link (STRIPE_PORTAL_LOGIN_URL), printed in every receipt.
  profile_id                 uuid references public.profiles (id) on delete set null,
  donor_name                 text,
  email                      text,
  stripe_customer_id         text not null,
  stripe_subscription_id     text not null unique,
  -- What Stripe charges each month: the gift plus any fee cover. All of it is
  -- the donation, as with one-time gifts.
  amount_cents               integer not null check (amount_cents > 0),
  -- The gift the donor chose, and what they added to cover the fee, as the
  -- checkout carried them. Null/0 when staff changed the amount in Stripe.
  gift_cents                 integer check (gift_cents is null or gift_cents > 0),
  fee_cover_cents            integer not null default 0 check (fee_cover_cents >= 0),
  -- A preference: the ministry honors it, and may use the gift where needs
  -- are greatest (the Donate form says so). Free text, as gifts.fund.
  fund                       text not null default 'General Operating Fund',
  method                     text not null check (method in ('card', 'bank_transfer')),
  status                     text not null default 'active'
                               check (status in ('active', 'past_due', 'canceled')),
  -- The ministry's calendar day of the next charge (Stripe's period end).
  next_charge_on             date,
  -- The donor (or staff) asked Stripe to stop after the current month.
  cancel_at_period_end       boolean not null default false,
  canceled_at                timestamptz,
  last_failed_at             timestamptz,
  -- Stripe's attempt count on the failing invoice; 0 once a charge succeeds.
  failed_count               integer not null default 0 check (failed_count >= 0),
  -- Claim stamps, so each notice goes once however often Stripe retries:
  -- the invoice whose failure was already emailed, and when the "your
  -- monthly gift is ending" notice went (cleared if the donor undoes it).
  failure_emailed_invoice_id text,
  cancel_emailed_at          timestamptz,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now()
);

comment on table public.recurring_gifts is
  'Monthly gifts (0192): one row per Stripe subscription, written only by the stripe-giving-webhook edge function (service_role). Donors read their own; Giving read sees all. Each charge is a gifts row.';

create index recurring_gifts_profile_idx on public.recurring_gifts (profile_id, created_at desc);
create index recurring_gifts_status_idx on public.recurring_gifts (status, created_at desc);

create trigger recurring_gifts_updated_at
  before update on public.recurring_gifts
  for each row execute function public.set_updated_at();

alter table public.recurring_gifts enable row level security;

create policy recurring_gifts_select on public.recurring_gifts
  for select to authenticated
  using (profile_id = (select auth.uid()) or public.has_grant('giving', 'read'));

-- No insert, update or delete policy and no such grant for anyone signed in.
revoke all on public.recurring_gifts from public, anon, authenticated;
grant select on public.recurring_gifts to authenticated;
-- The webhook writes as service_role, which bypasses RLS but not grants.
-- No delete: a cancelled monthly gift stays on file with its dates.
grant select, insert, update on public.recurring_gifts to service_role;

-- The money audit trail (0111), as payments and payment_plans.
drop trigger if exists recurring_gifts_money_log on public.recurring_gifts;
create trigger recurring_gifts_money_log
  after insert or update or delete on public.recurring_gifts
  for each row execute function public.log_money_change();

-- ---------------------------------------------------------------------------
-- 2. gifts: which monthly gift a charge belongs to, and its Stripe invoice
-- ---------------------------------------------------------------------------
alter table public.gifts
  add column if not exists recurring_gift_id uuid references public.recurring_gifts (id) on delete set null,
  add column if not exists stripe_invoice_id text,
  add column if not exists receipt_emailed_at timestamptz;

comment on column public.gifts.recurring_gift_id is
  'The monthly gift (0192) this charge belongs to; null for a one-time or hand-recorded gift.';
comment on column public.gifts.stripe_invoice_id is
  'The Stripe invoice a monthly charge paid (0192). Unique: the webhook records each invoice once.';
comment on column public.gifts.receipt_emailed_at is
  'When the monthly receipt was claimed for sending (0192). Only the delivery whose stamp took sends.';

-- Not partial, so PostgREST's on_conflict can name it; nulls stay distinct.
create unique index if not exists gifts_stripe_invoice_uidx on public.gifts (stripe_invoice_id);
create index if not exists gifts_recurring_gift_idx on public.gifts (recurring_gift_id);

-- A hand-recorded gift is never a Stripe charge. The staff insert and update
-- policies allow only check, cash and other, so with these no signed-in
-- writer can tie a gift to a monthly gift or take an invoice id.
alter table public.gifts drop constraint if exists gifts_invoice_is_online;
alter table public.gifts add constraint gifts_invoice_is_online
  check (stripe_invoice_id is null or method in ('card', 'bank_transfer'));
alter table public.gifts drop constraint if exists gifts_recurring_is_online;
alter table public.gifts add constraint gifts_recurring_is_online
  check (recurring_gift_id is null or method in ('card', 'bank_transfer'));

-- Post-check: the grants took (CLAUDE.md, first trap).
do $$
begin
  if not has_table_privilege('authenticated', 'public.recurring_gifts', 'select') then
    raise exception '0192: authenticated cannot read recurring_gifts';
  end if;
  if has_table_privilege('authenticated', 'public.recurring_gifts', 'insert')
     or has_table_privilege('authenticated', 'public.recurring_gifts', 'update')
     or has_table_privilege('authenticated', 'public.recurring_gifts', 'delete') then
    raise exception '0192: authenticated may write recurring_gifts';
  end if;
  if not has_table_privilege('service_role', 'public.recurring_gifts', 'insert')
     or not has_table_privilege('service_role', 'public.recurring_gifts', 'update') then
    raise exception '0192: service_role cannot write recurring_gifts';
  end if;
end $$;

commit;
