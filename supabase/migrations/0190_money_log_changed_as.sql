-- 0190: the money audit trail records who really wrote (security audit, 8 Dec 2026).
--
-- log_money_change() is a SECURITY DEFINER trigger, and inside a definer
-- function current_user is the function's owner. So since 0111 every row in
-- money_change_log has said changed_as = 'postgres': a Stripe webhook, a staff
-- member's save and a hand edit in the SQL editor all looked the same, and the
-- Money Changes page's test for 'service_role' never matched.
--
-- The role the request runs as is the `role` setting. PostgREST (every call
-- from the site, the edge functions and anything holding the service key) does
-- SET ROLE to the key's role -- authenticated, service_role or anon -- and a
-- definer function changes current_user without touching that setting, so it
-- still names the caller here, including when a staff member's save reaches
-- the table through a definer function such as set_participant_adjustments().
-- A direct connection (the SQL editor, pg_cron, a migration) sets no role, and
-- the setting reads 'none'; then the login itself, session_user, is recorded,
-- which is 'postgres' for the SQL editor.
--
-- The JWT's own role claim (request.jwt.claims) is deliberately not used: a
-- SQL editor session can set claims to act out a family for a test without
-- taking on that role, and the log should name the privileges actually used.
--
-- changed_by (auth.uid()) is unchanged. Rows written before this migration
-- keep 'postgres'; the Money Changes page says that older rows cannot tell a
-- server-side writer from the SQL editor.
--
-- Restated in full from 0114 (CLAUDE.md: restate, then check it took); only
-- the changed_as value differs. CREATE OR REPLACE keeps the function's owner
-- and grants (a trigger function needs no EXECUTE grant; whatever 0175 left on
-- it stays), and the post-check below proves both.

begin;

create temp table _0190_acl on commit drop as
  select p.proacl::text as acl, pg_get_userbyid(p.proowner) as owner
    from pg_proc p
   where p.oid = 'public.log_money_change()'::regprocedure;

create or replace function public.log_money_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_before jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_after  jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  -- Before the diff strips it. participant_money's key is participant_id (0114).
  v_row_id uuid := coalesce((v_after ->> 'id')::uuid, (v_before ->> 'id')::uuid,
                            (v_after ->> 'participant_id')::uuid, (v_before ->> 'participant_id')::uuid);
  -- The caller's role, not the owner's (0190): PostgREST's SET ROLE survives a
  -- definer function; a direct connection has none, so name the login.
  v_as text := coalesce(nullif(current_setting('role', true), 'none'), session_user);
  k text;
begin
  -- Only the columns that changed, so the log reads as a diff.
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(v_after) loop
      if v_after -> k = v_before -> k then
        v_after := v_after - k; v_before := v_before - k;
      end if;
    end loop;
    if v_after = '{}'::jsonb then return null; end if;
    v_after := v_after - 'updated_at'; v_before := v_before - 'updated_at';
    if v_after = '{}'::jsonb then return null; end if;
  end if;
  insert into public.money_change_log (table_name, row_id, op, changed_by, changed_as, before, after)
  values (tg_table_name, v_row_id, tg_op, (select auth.uid()), v_as, v_before, v_after);
  return null;
end;
$$;

comment on column public.money_change_log.changed_as is
  'The database role the write ran as (0190): authenticated (a login; changed_by says who), service_role (Stripe webhooks, plan charges, automatic jobs, anything using the service key), anon, or the direct login such as postgres (the SQL editor, a migration, pg_cron). Rows from before 0190 all say postgres.';

-- Post-check: the new definition took, the old one is gone, and the owner,
-- grants, security and triggers are as they were.
do $$
declare
  d text := pg_get_functiondef('public.log_money_change()'::regprocedure);
  b record;
  n int;
begin
  if position('current_setting(''role'', true)' in d) = 0
     or position('session_user' in d) = 0
     or position('participant_id' in d) = 0 then
    raise exception '0190: log_money_change() was not rewritten';
  end if;
  if position('current_user' in d) > 0 then
    raise exception '0190: log_money_change() still records current_user';
  end if;
  if not (select prosecdef from pg_proc where oid = 'public.log_money_change()'::regprocedure) then
    raise exception '0190: log_money_change() is no longer security definer';
  end if;
  select * into b from _0190_acl;
  if (select p.proacl::text from pg_proc p where p.oid = 'public.log_money_change()'::regprocedure) is distinct from b.acl
     or (select pg_get_userbyid(p.proowner) from pg_proc p where p.oid = 'public.log_money_change()'::regprocedure) <> b.owner then
    raise exception '0190: log_money_change() owner or grants changed';
  end if;
  -- 0111 (five tables), 0114 (participant_money), 0123 (registration_fees).
  select count(*) into n from pg_trigger
   where tgfoid = 'public.log_money_change()'::regprocedure and not tgisinternal;
  if n < 7 then
    raise exception '0190: only % money log triggers found, expected 7', n;
  end if;
end $$;

commit;
