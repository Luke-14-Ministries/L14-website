-- 0191 -- The contact-email link's token is made where the family never sees
-- it, and every confirmed change tells the old address (security audit,
-- 8 Dec 2026)
--
-- The finding: request_household_email_change(household, email, token_hash)
-- (0171, restated 0176 and 0178) took the token's HASH from the caller, and
-- any signed-in household login could call it straight through the Supabase
-- API. So a login could pick its own token, send its hash, then call
-- confirm_household_email_change(token) itself and change the contact email
-- without the link ever being emailed or pressed. The notice to the old
-- address is sent only by the confirm page's route, so it was skipped too.
--
-- What changes:
--   1. issue_household_email_change() replaces it. The DATABASE makes the
--      token and keeps only its hash, and only service_role may call it, so
--      no browser-facing role ever chooses or sees a token. The site calls it
--      from lib/contactEmail.js through its one service-role client, after
--      checking with the family's own session that the caller is in the
--      household (assertMine) and passes the two-factor step
--      (family_session_ok()). The server passes the signed-in profile id and
--      login email it got from Supabase Auth; the function still checks the
--      membership itself. Every other rule is kept as it was: the address
--      format, "unchanged", the login-email shortcut, one link a minute, five
--      a day (household_email_change_requests), and the same sentences.
--      The token is two gen_random_uuid() values (core Postgres, a strong
--      random source, 244 random bits) as 64 hex characters. That avoids
--      depending on which schema pgcrypto sits in (extensions on Supabase,
--      public in the local harness).
--   2. The old caller-supplied-hash function is dropped, not just revoked,
--      so nothing can reach it.
--   3. The old-address notice can no longer be skipped. The simplest way:
--      confirm_household_email_change() and log_contact_change_notice() are
--      now service_role only (they were anon and authenticated). The one
--      caller is /auth/confirm-contact/done, which confirms through
--      lib/contactEmail.js with the service-role client and then always
--      emails the replaced address (a failed send is logged as failed and
--      never undoes the change). Holding the token is still the proof; the
--      link still works signed out, because the route is what calls the
--      database, not the visitor. No other role can confirm, so there is no
--      path that changes the address without the route sending the notice.
--      Signed-out visitors may now run exactly is_staff() and
--      household_invite_preview(text) (rls_test.sql checks the list).
--
-- The bodies of confirm_household_email_change() and
-- log_contact_change_notice() are unchanged (0178); only who may run them.

-- =====================================================================
-- 1. Ask for a change: the token is made here, service_role only
-- =====================================================================
create or replace function public.issue_household_email_change(
  p_household_id uuid,
  p_profile_id uuid,
  p_login_email text,
  p_email text
)
returns table (status text, token text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(nullif(trim(p_email), ''));
  v_login text := lower(nullif(trim(p_login_email), ''));
  v_current text;
  v_last timestamptz;
  v_token text;
  v_hash text;
begin
  if p_profile_id is null then raise exception 'not authenticated'; end if;
  if p_household_id is null or not exists (
    select 1 from public.household_members hm
     where hm.household_id = p_household_id and hm.profile_id = p_profile_id
  ) then
    raise exception 'That is not your household.';
  end if;
  if v_email is null or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then
    raise exception 'That email address doesn''t look right. Please check it.';
  end if;

  -- The household row is locked so two requests at once cannot both pass
  -- the limits below.
  select lower(nullif(trim(h.email), '')) into v_current
    from public.households h where h.id = p_household_id
   for update;

  if v_email = v_current then
    delete from public.household_email_changes c where c.household_id = p_household_id;
    return query select 'unchanged'::text, null::text;
    return;
  end if;

  if v_email = v_login then
    update public.households h set email = v_email where h.id = p_household_id;
    delete from public.household_email_changes c where c.household_id = p_household_id;
    return query select 'applied'::text, null::text;
    return;
  end if;

  -- One link a minute is plenty, and stops the button being used to send
  -- mail to a stranger over and over.
  select c.requested_at into v_last
    from public.household_email_changes c where c.household_id = p_household_id;
  if v_last is not null and v_last > now() - interval '1 minute' then
    raise exception 'We just sent a link. Please wait a minute before asking for another.';
  end if;
  -- And five a day (0178), counted where Cancel cannot clear it.
  if (select count(*) from public.household_email_change_requests r
       where r.household_id = p_household_id and r.requested_at > now() - interval '24 hours') >= 5 then
    raise exception 'That is enough confirmation links for today. Please try again tomorrow, or write to registration@luke14ministries.net.';
  end if;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_hash := encode(sha256(convert_to(v_token, 'UTF8')), 'hex');

  insert into public.household_email_change_requests (household_id, new_email, token_hash, requested_by)
  values (p_household_id, v_email, v_hash, p_profile_id);

  insert into public.household_email_changes (household_id, new_email, token_hash, requested_by)
  values (p_household_id, v_email, v_hash, p_profile_id)
  on conflict (household_id) do update
    set new_email = excluded.new_email,
        token_hash = excluded.token_hash,
        requested_by = excluded.requested_by,
        requested_at = now(),
        expires_at = now() + interval '3 days';
  return query select 'pending'::text, v_token;
end;
$$;

comment on function public.issue_household_email_change(uuid, uuid, text, text) is
  'Ask for a new household contact email (0191). Makes the link''s token, stores only its hash, returns (status, token): unchanged, applied (the login''s own email) or pending. service_role only: lib/contactEmail.js calls it after checking the family''s session.';
revoke all on function public.issue_household_email_change(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.issue_household_email_change(uuid, uuid, text, text) to service_role;

-- =====================================================================
-- 2. The caller-supplied-hash path is gone
-- =====================================================================
drop function if exists public.request_household_email_change(uuid, text, text);

-- =====================================================================
-- 3. Confirming and its notice: only the confirm route (service_role)
-- =====================================================================
revoke all on function public.confirm_household_email_change(text) from public, anon, authenticated;
grant execute on function public.confirm_household_email_change(text) to service_role;

revoke all on function public.log_contact_change_notice(text, text, text, text) from public, anon, authenticated;
grant execute on function public.log_contact_change_notice(text, text, text, text) to service_role;

-- =====================================================================
-- 4. Check it took
-- =====================================================================
do $$
begin
  if to_regprocedure('public.request_household_email_change(uuid, text, text)') is not null then
    raise exception '0191: the hash-taking request function still exists';
  end if;
  if has_function_privilege('authenticated', 'public.issue_household_email_change(uuid, uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public.issue_household_email_change(uuid, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.confirm_household_email_change(text)', 'execute')
     or has_function_privilege('anon', 'public.confirm_household_email_change(text)', 'execute')
     or has_function_privilege('authenticated', 'public.log_contact_change_notice(text, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.log_contact_change_notice(text, text, text, text)', 'execute') then
    raise exception '0191: a browser-facing role can still make or confirm a contact-email change';
  end if;
  if not has_function_privilege('service_role', 'public.issue_household_email_change(uuid, uuid, text, text)', 'execute')
     or not has_function_privilege('service_role', 'public.confirm_household_email_change(text)', 'execute')
     or not has_function_privilege('service_role', 'public.log_contact_change_notice(text, text, text, text)', 'execute') then
    raise exception '0191: service_role cannot run the contact-email functions';
  end if;
end $$;
