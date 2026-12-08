-- Checks for migration 0192 (monthly gifts: recurring_gifts, and the new
-- gifts columns). Run on a fresh database after every migration (no seed
-- needed):
--   L14_DB=l14_recurring bash supabase/tests/run_rls_local.sh supabase/tests/recurring_gifts_rules.sql
-- Raises on failure; ends ALL RECURRING GIFT CHECKS PASSED.
\set ON_ERROR_STOP on
\pset footer off

-- Two donors, staff with Registration read only, staff with Giving read and
-- staff with Giving write.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000019201', 'donor-a192@example.test'),
  ('00000000-0000-0000-0000-000000019202', 'donor-b192@example.test'),
  ('00000000-0000-0000-0000-000000019203', 'staff-reg192@example.test'),
  ('00000000-0000-0000-0000-000000019204', 'staff-giving192@example.test'),
  ('00000000-0000-0000-0000-000000019205', 'staff-givingw192@example.test');
insert into public.staff (profile_id, role) values
  ('00000000-0000-0000-0000-000000019203', 'coordinator'),
  ('00000000-0000-0000-0000-000000019204', 'coordinator'),
  ('00000000-0000-0000-0000-000000019205', 'coordinator');
insert into public.staff_grants (profile_id, area, level) values
  ('00000000-0000-0000-0000-000000019203', 'registration', 'read'),
  ('00000000-0000-0000-0000-000000019204', 'giving', 'read'),
  ('00000000-0000-0000-0000-000000019205', 'giving', 'write');

-- What the webhook would write, as service_role.
begin;
set local role service_role;
insert into public.recurring_gifts
  (id, profile_id, donor_name, email, stripe_customer_id, stripe_subscription_id,
   amount_cents, gift_cents, fee_cover_cents, fund, method, status, next_charge_on)
values
  ('00000000-0000-0000-0000-000000019210', '00000000-0000-0000-0000-000000019201', 'Donor A', 'donor-a192@example.test',
   'cus_test_a', 'sub_test_a', 2583, 2500, 83, 'Camp Celebrate', 'card', 'active', '2027-01-08'),
  ('00000000-0000-0000-0000-000000019211', '00000000-0000-0000-0000-000000019202', 'Donor B', 'donor-b192@example.test',
   'cus_test_b', 'sub_test_b', 1000, 1000, 0, 'General Operating Fund', 'bank_transfer', 'past_due', '2027-01-15'),
  ('00000000-0000-0000-0000-000000019212', null, 'Guest', 'guest192@example.test',
   'cus_test_g', 'sub_test_g', 500, 500, 0, 'Wheels for Kenya', 'card', 'canceled', null);
-- A monthly charge, as an ordinary gift.
insert into public.gifts
  (profile_id, donor_name, email, amount_cents, fund, method, status, received_on,
   stripe_payment_intent_id, stripe_invoice_id, recurring_gift_id, note)
values
  ('00000000-0000-0000-0000-000000019201', 'Donor A', 'donor-a192@example.test', 2583, 'Camp Celebrate', 'card',
   'succeeded', '2026-12-08', 'pi_test_a1', 'in_test_a1', '00000000-0000-0000-0000-000000019210', 'Monthly gift, given online.');
update public.recurring_gifts set failed_count = 1, last_failed_at = now()
 where id = '00000000-0000-0000-0000-000000019211';
commit;
\echo PASS 0 service_role writes recurring_gifts and a monthly gift

\echo == 1 a donor sees only their own monthly gift
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000019201', true),
       set_config('request.jwt.claims', '{"aal":"aal1"}', true) \g /dev/null
do $$
declare n int; mine int;
begin
  select count(*), count(*) filter (where stripe_subscription_id = 'sub_test_a') into n, mine
    from public.recurring_gifts;
  if n <> 1 or mine <> 1 then raise exception 'FAIL 1: donor A sees % rows (% their own)', n, mine; end if;
  raise notice 'PASS 1 donor sees only their own';
end $$;
rollback;

\echo == 2 staff without Giving see nothing
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000019203', true),
       set_config('request.jwt.claims', '{"aal":"aal2"}', true) \g /dev/null
do $$
declare n int;
begin
  select count(*) into n from public.recurring_gifts;
  if n <> 0 then raise exception 'FAIL 2: staff without Giving see % rows', n; end if;
  raise notice 'PASS 2 staff without Giving see nothing';
end $$;
rollback;

\echo == 3 staff with Giving read see every row, only with a strong session
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000019204', true),
       set_config('request.jwt.claims', '{"aal":"aal1"}', true) \g /dev/null
do $$
declare n int;
begin
  select count(*) into n from public.recurring_gifts;
  if n <> 0 then raise exception 'FAIL 3: a password-only Giving session sees % rows', n; end if;
  raise notice 'PASS 3 weak session sees nothing';
end $$;
select set_config('request.jwt.claims', '{"aal":"aal2"}', true) \g /dev/null
do $$
declare n int;
begin
  select count(*) into n from public.recurring_gifts;
  if n <> 3 then raise exception 'FAIL 3: Giving read sees % of 3 rows', n; end if;
  raise notice 'PASS 3 Giving read sees all 3';
end $$;
rollback;

\echo == 4 nobody signed in writes recurring_gifts
do $$
declare
  who text;
  n int;
begin
  foreach who in array array[
    '00000000-0000-0000-0000-000000019201',  -- the donor, on their own row
    '00000000-0000-0000-0000-000000019205'   -- Giving write
  ] loop
    perform set_config('request.jwt.claim.sub', who, true);
    perform set_config('request.jwt.claims', '{"aal":"aal2"}', true);
    set local role authenticated;
    begin
      insert into public.recurring_gifts (stripe_customer_id, stripe_subscription_id, amount_cents, method)
      values ('cus_x', 'sub_x_' || who, 500, 'card');
      raise exception 'FAIL 4: % inserted a monthly gift', who;
    exception when insufficient_privilege then null;
    end;
    begin
      update public.recurring_gifts set amount_cents = 1 where true;
      get diagnostics n = row_count;
      raise exception 'FAIL 4: % updated % monthly gifts', who, n;
    exception when insufficient_privilege then null;
    end;
    begin
      delete from public.recurring_gifts where true;
      get diagnostics n = row_count;
      raise exception 'FAIL 4: % deleted % monthly gifts', who, n;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise notice 'PASS 4 no signed-in insert, update or delete';
end $$;

\echo == 5 anon sees nothing and writes nothing
begin;
set local role anon;
do $$
declare n int;
begin
  begin
    select count(*) into n from public.recurring_gifts;
    if n <> 0 then raise exception 'FAIL 5: anon sees % rows', n; end if;
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.recurring_gifts (stripe_customer_id, stripe_subscription_id, amount_cents, method)
    values ('cus_anon', 'sub_anon', 500, 'card');
    raise exception 'FAIL 5: anon inserted a monthly gift';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS 5 anon sees and writes nothing';
end $$;
rollback;

\echo == 6 the webhook cannot delete; each invoice is one gift; a hand-recorded gift is never a charge
do $$
begin
  set local role service_role;
  begin
    delete from public.recurring_gifts where id = '00000000-0000-0000-0000-000000019212';
    raise exception 'FAIL 6: service_role deleted a monthly gift';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.gifts (amount_cents, fund, method, status, stripe_invoice_id, recurring_gift_id)
    values (2583, 'Camp Celebrate', 'card', 'succeeded', 'in_test_a1', '00000000-0000-0000-0000-000000019210');
    raise exception 'FAIL 6: one invoice recorded twice';
  exception when unique_violation then null;
  end;
  reset role;
  begin
    insert into public.gifts (amount_cents, fund, method, status, stripe_invoice_id)
    values (2500, 'Camp Celebrate', 'check', 'succeeded', 'in_hand_1');
    raise exception 'FAIL 6: a check carried an invoice id';
  exception when check_violation then null;
  end;
  begin
    insert into public.gifts (amount_cents, fund, method, status, recurring_gift_id)
    values (2500, 'Camp Celebrate', 'cash', 'succeeded', '00000000-0000-0000-0000-000000019210');
    raise exception 'FAIL 6: cash was tied to a monthly gift';
  exception when check_violation then null;
  end;
  raise notice 'PASS 6 no delete, invoice unique, hand-recorded gifts stay hand-recorded';
end $$;

\echo == 7 a donor reads their own monthly charge through gifts; Giving write cannot tie a check to a monthly gift
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000019201', true),
       set_config('request.jwt.claims', '{"aal":"aal1"}', true) \g /dev/null
do $$
declare n int;
begin
  select count(*) into n from public.gifts where recurring_gift_id is not null;
  if n <> 1 then raise exception 'FAIL 7: donor A sees % monthly charges', n; end if;
  raise notice 'PASS 7 donor reads their monthly charge';
end $$;
rollback;
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000019205', true),
       set_config('request.jwt.claims', '{"aal":"aal2"}', true) \g /dev/null
do $$
begin
  begin
    insert into public.gifts (donor_name, amount_cents, fund, method, status, recurring_gift_id)
    values ('Mailed', 2500, 'Camp Celebrate', 'check', 'succeeded', '00000000-0000-0000-0000-000000019210');
    raise exception 'FAIL 7: Giving write tied a check to a monthly gift';
  exception when check_violation or insufficient_privilege then null;
  end;
  raise notice 'PASS 7 a check stays a check';
end $$;
rollback;

\echo == 8 every write is in money_change_log
do $$
declare n int;
begin
  select count(*) into n from public.money_change_log
   where table_name = 'recurring_gifts'
     and row_id = '00000000-0000-0000-0000-000000019211';
  if n <> 2 then raise exception 'FAIL 8: % log rows for the insert and the update (want 2)', n; end if;
  select count(*) into n from public.money_change_log
   where table_name = 'recurring_gifts' and op = 'UPDATE'
     and row_id = '00000000-0000-0000-0000-000000019211'
     and after ? 'failed_count' and not after ? 'amount_cents';
  if n <> 1 then raise exception 'FAIL 8: the update is not logged as a diff'; end if;
  raise notice 'PASS 8 logged';
end $$;

\echo == ALL RECURRING GIFT CHECKS PASSED
