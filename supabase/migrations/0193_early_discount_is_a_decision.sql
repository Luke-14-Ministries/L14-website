-- 0193_early_discount_is_a_decision.sql
--
-- 8 Dec 2026 (Lawrence, from the security audit). When a family's payment plan
-- stops or is cancelled, staff decide whether the family keeps the early
-- registration discount (payment_plans.keeps_early_discount). Until now anyone
-- with Payments write could make that choice, while every other decision that
-- changes what a family owes (scholarships, hand-set discounts, waiving a
-- deposit) needs Payments write AND Registration write, can_decide_scholarships()
-- (0102: money people record money; they don't decide what a family owes).
-- Lawrence: "make it match the others". On 8 Dec all six staff with Payments
-- write also had Registration write, so nobody loses a button today.
--
-- This restates guard_payment_plan_writes() from 0144 in full, with one added
-- rule: a signed-in change to keeps_early_discount needs can_decide_scholarships().
-- The owner (the webhook, the charger, family_cancel_payment_plan(), which
-- leaves the decision untouched) still passes as before.

begin;

create or replace function public.guard_payment_plan_writes()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  -- The owner (webhook, charger, migrations, a cascade from a deleted
  -- registration) passes; OLD on a delete, or the row is silently skipped.
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op = 'INSERT' then
    raise exception 'Payment plans are created when a family chooses one; they are not entered by hand.';
  end if;
  if tg_op = 'DELETE' then
    raise exception 'A payment plan is cancelled, not deleted.';
  end if;
  if new.registration_id        is distinct from old.registration_id
     or new.payment_schedule_id is distinct from old.payment_schedule_id
     or new.schedule            is distinct from old.schedule
     or new.stripe_customer_id  is distinct from old.stripe_customer_id
     or new.stripe_payment_method_id is distinct from old.stripe_payment_method_id
     or new.payment_method_kind is distinct from old.payment_method_kind
     or new.payment_method_label is distinct from old.payment_method_label
     or new.consent_text        is distinct from old.consent_text
     or new.consented_by        is distinct from old.consented_by
     or new.consented_at        is distinct from old.consented_at
     or new.activated_at        is distinct from old.activated_at
     or new.deposit_payment_intent_id is distinct from old.deposit_payment_intent_id
     -- 0123: what the family agreed to is not changed by hand.
     or new.returned_payment_fee_cents is distinct from old.returned_payment_fee_cents
     or new.created_at          is distinct from old.created_at then
    raise exception 'Only a plan''s status, early-discount decision, cancellation stamps and note are changed by staff.';
  end if;
  -- 0193: keeping or dropping the early discount changes what the family owes,
  -- so it is a decision, as scholarships and discounts are.
  if new.keeps_early_discount is distinct from old.keeps_early_discount
     and not public.can_decide_scholarships() then
    raise exception 'Keeping or dropping the early discount needs both Payments and Registration edit access.'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;

-- The restatement took.
do $$
begin
  if position('can_decide_scholarships' in pg_get_functiondef('public.guard_payment_plan_writes()'::regprocedure)) = 0 then
    raise exception '0193: guard_payment_plan_writes() was not restated';
  end if;
end $$;

commit;
