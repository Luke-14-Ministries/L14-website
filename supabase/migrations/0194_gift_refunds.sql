-- 0194_gift_refunds.sql
--
-- Refunding an online gift from the staff Giving page (Lawrence, 8 Dec 2026:
-- "can you build the refund from our admin portal, instead of having to go
-- out to stripe?").
--
-- How it works, and who writes what:
--   * Staff with Giving WRITE press Refund on an online gift and give a reason.
--   * request_gift_refund() reserves it first: it locks the gift, checks it can
--     be refunded, and stamps who asked, when and why. A second press, or a
--     second staff member at the same moment, is refused while one is open.
--   * The site then asks Stripe for a FULL refund of the gift's PaymentIntent.
--     If Stripe refuses, release_gift_refund() clears the reservation. If
--     Stripe accepts, set_gift_refund_id() stores Stripe's refund id.
--   * The gift's STATUS is still changed only by stripe-refund-webhook (as for
--     a refund made in Stripe's dashboard): it marks the gift refunded when
--     Stripe says the refund succeeded, so the gift leaves the year-end
--     statement. A card refund is usually confirmed within a minute; a bank
--     refund can take days. No signed-in login can set a gift refunded itself.
--   * Only full refunds. A part refund of a gift stays a Stripe-dashboard job
--     that the webhook logs for a person to settle (it was rare enough not to
--     build).
--
-- Gifts with no PaymentIntent (checks, cash, other) are not refunded here:
-- no money moves through the site for them.

alter table public.gifts
  add column if not exists refund_requested_at timestamptz,
  add column if not exists refund_requested_by uuid references public.profiles (id) on delete set null,
  add column if not exists refund_reason text,
  add column if not exists stripe_refund_id text;

comment on column public.gifts.refund_requested_at is
  'When staff asked for a refund from the Giving page (0194). Set only by request_gift_refund().';
comment on column public.gifts.refund_requested_by is
  'Who asked for the refund (0194).';
comment on column public.gifts.refund_reason is
  'The staff member''s reason for the refund, in their words (0194).';
comment on column public.gifts.stripe_refund_id is
  'Stripe''s refund id once Stripe accepted the refund (0194). Status still comes from stripe-refund-webhook.';

create unique index if not exists gifts_stripe_refund_id_unique
  on public.gifts (stripe_refund_id) where stripe_refund_id is not null;

-- Online gifts were never writable by a signed-in login (gifts_manual_update
-- covers check/cash/other only), so the new columns need no policy change:
-- they are written only through the functions below.

-- ---------------------------------------------------------------------------
-- request_gift_refund: reserve the refund. Returns what the site needs to ask
-- Stripe: the PaymentIntent, the amount, and the reservation's time (part of
-- the idempotency key, so a retry after a refused try is a new request).
create or replace function public.request_gift_refund(p_gift uuid, p_reason text)
returns table (payment_intent text, amount_cents integer, requested_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  g public.gifts%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.can_manage_giving() then
    raise exception 'Only staff with Giving write may refund a gift.' using errcode = '42501';
  end if;
  if length(v_reason) < 5 then
    raise exception 'Please give a short reason for the refund.' using errcode = '22023';
  end if;

  select * into g from public.gifts where id = p_gift for update;
  if not found then
    raise exception 'That gift was not found.' using errcode = 'P0002';
  end if;
  if g.stripe_payment_intent_id is null then
    raise exception 'This gift was not given online, so there is nothing to refund through Stripe.' using errcode = '22023';
  end if;
  if g.status = 'refunded' or g.stripe_refund_id is not null then
    raise exception 'This gift has already been refunded.' using errcode = '22023';
  end if;
  if g.status <> 'succeeded' then
    raise exception 'Only a gift that has been received can be refunded (this one is %).', g.status using errcode = '22023';
  end if;
  -- One open request at a time. A request left open by a crash (the site
  -- stopped between Stripe and the database) frees itself after 15 minutes;
  -- a retry then cannot refund twice, because Stripe refuses a second full
  -- refund of the same charge.
  if g.refund_requested_at is not null and g.refund_requested_at > now() - interval '15 minutes' then
    raise exception 'A refund for this gift was asked for a moment ago. Refresh the page to see it.' using errcode = '55P03';
  end if;

  update public.gifts
     set refund_requested_at = now(),
         refund_requested_by = (select auth.uid()),
         refund_reason = left(v_reason, 500)
   where id = p_gift;

  return query select g.stripe_payment_intent_id, g.amount_cents, now();
end;
$$;

-- release_gift_refund: Stripe refused, so the reservation is cleared and the
-- gift is as it was. Never clears a refund Stripe accepted.
create or replace function public.release_gift_refund(p_gift uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_giving() then
    raise exception 'Only staff with Giving write may refund a gift.' using errcode = '42501';
  end if;
  update public.gifts
     set refund_requested_at = null,
         refund_requested_by = null,
         refund_reason = null
   where id = p_gift
     and stripe_refund_id is null;
end;
$$;

-- set_gift_refund_id: Stripe accepted; keep its refund id with the gift.
-- Only on a gift with an open request, and only once.
create or replace function public.set_gift_refund_id(p_gift uuid, p_refund_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_giving() then
    raise exception 'Only staff with Giving write may refund a gift.' using errcode = '42501';
  end if;
  if p_refund_id is null or p_refund_id !~ '^re_[A-Za-z0-9]+$' then
    raise exception 'That is not a Stripe refund id.' using errcode = '22023';
  end if;
  update public.gifts
     set stripe_refund_id = p_refund_id
   where id = p_gift
     and refund_requested_at is not null
     and stripe_refund_id is null;
end;
$$;

revoke all on function public.request_gift_refund(uuid, text) from public, anon;
revoke all on function public.release_gift_refund(uuid) from public, anon;
revoke all on function public.set_gift_refund_id(uuid, text) from public, anon;
grant execute on function public.request_gift_refund(uuid, text) to authenticated, service_role;
grant execute on function public.release_gift_refund(uuid) to authenticated, service_role;
grant execute on function public.set_gift_refund_id(uuid, text) to authenticated, service_role;
