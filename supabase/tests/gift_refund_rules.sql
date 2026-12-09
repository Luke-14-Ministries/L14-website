-- Checks for migration 0194 (refunding an online gift from the staff Giving
-- page). Run on a fresh database after every migration (no seed needed):
--   L14_DB=l14_giftrefund bash supabase/tests/run_rls_local.sh supabase/tests/gift_refund_rules.sql
-- Raises on failure; ends ALL GIFT REFUND CHECKS PASSED.
\set ON_ERROR_STOP on
\pset footer off

-- A donor, staff with Giving read, staff with Giving write.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000019401', 'donor194@example.test'),
  ('00000000-0000-0000-0000-000000019402', 'staff-giving194@example.test'),
  ('00000000-0000-0000-0000-000000019403', 'staff-givingw194@example.test');
insert into public.staff (profile_id, role) values
  ('00000000-0000-0000-0000-000000019402', 'coordinator'),
  ('00000000-0000-0000-0000-000000019403', 'coordinator');
insert into public.staff_grants (profile_id, area, level) values
  ('00000000-0000-0000-0000-000000019402', 'giving', 'read'),
  ('00000000-0000-0000-0000-000000019403', 'giving', 'write');

-- An online card gift, an online gift still clearing, and a check.
begin;
set local role service_role;
insert into public.gifts
  (id, profile_id, donor_name, email, amount_cents, fund, method, status, received_on, stripe_payment_intent_id)
values
  ('00000000-0000-0000-0000-000000019410', '00000000-0000-0000-0000-000000019401', 'Donor', 'donor194@example.test',
   500, 'General Operating Fund', 'card', 'succeeded', '2026-12-08', 'pi_test_194a'),
  ('00000000-0000-0000-0000-000000019411', '00000000-0000-0000-0000-000000019401', 'Donor', 'donor194@example.test',
   2500, 'Camp Celebrate', 'bank_transfer', 'processing', null, 'pi_test_194b'),
  ('00000000-0000-0000-0000-000000019412', null, 'Mailer', null,
   1000, 'General Operating Fund', 'check', 'succeeded', '2026-12-01', null);
commit;

create or replace function pg_temp.as_login(uid text, aal text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true),
         set_config('request.jwt.claims', json_build_object('sub', uid, 'aal', aal)::text, true);
$$;
grant execute on function pg_temp.as_login(text, text) to public;

\echo == 1 anon and the donor may not refund
do $$
begin
  if has_function_privilege('anon', 'public.request_gift_refund(uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.release_gift_refund(uuid)', 'execute')
     or has_function_privilege('anon', 'public.set_gift_refund_id(uuid, text)', 'execute') then
    raise exception 'FAIL 1a: anon may run a gift refund function';
  end if;
  raise notice 'PASS 1a anon has no execute';
end $$;
begin;
set local role authenticated;
select pg_temp.as_login('00000000-0000-0000-0000-000000019401', 'aal2');
do $$
begin
  perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'I changed my mind');
  raise exception 'FAIL 1b: the donor reserved a refund';
exception when insufficient_privilege then
  raise notice 'PASS 1b donor refused';
end $$;
rollback;

\echo == 2 Giving read may not refund; Giving write needs a strong session
begin;
set local role authenticated;
select pg_temp.as_login('00000000-0000-0000-0000-000000019402', 'aal2');
do $$
begin
  perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'Donor asked for it back');
  raise exception 'FAIL 2a: Giving read reserved a refund';
exception when insufficient_privilege then
  raise notice 'PASS 2a Giving read refused';
end $$;
rollback;
begin;
set local role authenticated;
select pg_temp.as_login('00000000-0000-0000-0000-000000019403', 'aal1');
do $$
begin
  perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'Donor asked for it back');
  raise exception 'FAIL 2b: Giving write with a password-only session reserved a refund';
exception when insufficient_privilege then
  raise notice 'PASS 2b password-only session refused';
end $$;
rollback;

\echo == 3 what cannot be refunded
begin;
set local role authenticated;
select pg_temp.as_login('00000000-0000-0000-0000-000000019403', 'aal2');
do $$
begin
  begin
    perform public.request_gift_refund('00000000-0000-0000-0000-000000019412', 'Donor asked for it back');
    raise exception 'FAIL 3a: a check was reserved for a Stripe refund';
  exception when invalid_parameter_value then
    raise notice 'PASS 3a a check is refused';
  end;
  begin
    perform public.request_gift_refund('00000000-0000-0000-0000-000000019411', 'Donor asked for it back');
    raise exception 'FAIL 3b: a gift still clearing was reserved';
  exception when invalid_parameter_value then
    raise notice 'PASS 3b a clearing gift is refused';
  end;
  begin
    perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'no');
    raise exception 'FAIL 3c: a refund with no real reason was reserved';
  exception when invalid_parameter_value then
    raise notice 'PASS 3c a reason is required';
  end;
end $$;
rollback;

\echo == 4 reserve, refuse a second press, release, reserve again, store the id
begin;
set local role authenticated;
select pg_temp.as_login('00000000-0000-0000-0000-000000019403', 'aal2');
do $$
declare r record; g record;
begin
  select * into r from public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'Test gift, refunding it');
  if r.payment_intent <> 'pi_test_194a' or r.amount_cents <> 500 or r.requested_at is null then
    raise exception 'FAIL 4a: reservation returned %', r;
  end if;
  select * into g from public.gifts where id = '00000000-0000-0000-0000-000000019410';
  if g.refund_requested_by <> '00000000-0000-0000-0000-000000019403' or g.refund_reason <> 'Test gift, refunding it'
     or g.status <> 'succeeded' then
    raise exception 'FAIL 4a: gift after reservation %', row(g.refund_requested_by, g.refund_reason, g.status);
  end if;
  raise notice 'PASS 4a reserved, status unchanged';

  begin
    perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'Pressed it twice');
    raise exception 'FAIL 4b: a second press reserved again';
  exception when lock_not_available then
    raise notice 'PASS 4b a second press is refused';
  end;

  perform public.release_gift_refund('00000000-0000-0000-0000-000000019410');
  select * into g from public.gifts where id = '00000000-0000-0000-0000-000000019410';
  if g.refund_requested_at is not null or g.refund_reason is not null then
    raise exception 'FAIL 4c: release left %', row(g.refund_requested_at, g.refund_reason);
  end if;
  raise notice 'PASS 4c release clears the reservation';

  perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'Test gift, second try');
  begin
    perform public.set_gift_refund_id('00000000-0000-0000-0000-000000019410', 'not a refund');
    raise exception 'FAIL 4d: a bad refund id was stored';
  exception when invalid_parameter_value then
    raise notice 'PASS 4d a bad refund id is refused';
  end;
  perform public.set_gift_refund_id('00000000-0000-0000-0000-000000019410', 're_test194');
  perform public.set_gift_refund_id('00000000-0000-0000-0000-000000019410', 're_other194');
  select * into g from public.gifts where id = '00000000-0000-0000-0000-000000019410';
  if g.stripe_refund_id <> 're_test194' then
    raise exception 'FAIL 4e: refund id is %', g.stripe_refund_id;
  end if;
  raise notice 'PASS 4e the refund id is stored once';

  perform public.release_gift_refund('00000000-0000-0000-0000-000000019410');
  select * into g from public.gifts where id = '00000000-0000-0000-0000-000000019410';
  if g.refund_requested_at is null then
    raise exception 'FAIL 4f: release cleared a refund Stripe accepted';
  end if;
  raise notice 'PASS 4f release never clears an accepted refund';

  begin
    perform public.request_gift_refund('00000000-0000-0000-0000-000000019410', 'Once more');
    raise exception 'FAIL 4g: an accepted refund was reserved again';
  exception when invalid_parameter_value then
    raise notice 'PASS 4g an accepted refund cannot be asked again';
  end;
end $$;
commit;

\echo == 5 staff cannot write the refund columns or the status directly
begin;
set local role authenticated;
select pg_temp.as_login('00000000-0000-0000-0000-000000019403', 'aal2');
do $$
declare n int;
begin
  update public.gifts set status = 'refunded', refund_reason = 'by hand'
   where id = '00000000-0000-0000-0000-000000019410';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL 5: staff updated an online gift directly'; end if;
  raise notice 'PASS 5 online gifts are not writable directly';
end $$;
rollback;

\echo == 6 the webhook (service_role) still marks it refunded
begin;
set local role service_role;
update public.gifts set status = 'refunded' where id = '00000000-0000-0000-0000-000000019410';
commit;
do $$
begin
  if (select status from public.gifts where id = '00000000-0000-0000-0000-000000019410') <> 'refunded' then
    raise exception 'FAIL 6: webhook could not mark the gift refunded';
  end if;
  raise notice 'PASS 6 webhook marks refunded';
end $$;

\echo ALL GIFT REFUND CHECKS PASSED
