-- Checks for migrations 0171 and 0178 (a new contact email is confirmed first;
-- five links a day, the notice to the old address, families logging their
-- own emails), 0180 (a merge with two pending changes) and 0191 (the token is
-- made by the database, service role only; confirming is service role only). Run on a
-- fresh database after every migration (no seed needed):
--   L14_DB=l14_email bash supabase/tests/run_rls_local.sh
--   psql ... -d l14_email -f supabase/tests/contact_email_rules.sql
-- Raises on failure; ends ALL CONTACT EMAIL CHECKS PASSED.
\set ON_ERROR_STOP on
\pset footer off

-- One family (login fam@example.test, contact old@example.test) and a stranger.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'fam@example.test'),
  ('00000000-0000-0000-0000-0000000000e2', 'other@example.test');
insert into public.households (id, display_name, email)
values ('00000000-0000-0000-0000-0000000000f1', 'Test family', 'old@example.test');
insert into public.household_members (household_id, profile_id, role)
values ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e1', 'owner');

\echo == 1 a family cannot write a new contact email directly
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"fam@example.test"}', true) \g /dev/null
do $$
begin
  begin
    update public.households set email = 'typo@example.test' where id = '00000000-0000-0000-0000-0000000000f1';
    raise exception 'FAIL 1: a family wrote an unconfirmed contact email';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    raise notice 'PASS 1 direct write refused';
  end;
  -- Their own login email and clearing it are still allowed.
  update public.households set email = 'FAM@example.test' where id = '00000000-0000-0000-0000-0000000000f1';
  update public.households set email = null where id = '00000000-0000-0000-0000-0000000000f1';
  -- Other columns save as before.
  update public.households set phone = '423-555-0100' where id = '00000000-0000-0000-0000-0000000000f1';
  raise notice 'PASS 1 login email, clearing and other columns allowed';
end $$;
rollback;

\echo == 2 request through the server (service role), read back without the hash
-- Since 0191 the site asks through the service role, passing the signed-in
-- profile and login email; the database makes the token and returns it once.
begin;
set local role service_role;
do $$
declare
  v text;
  tok text;
begin
  select c.status, c.token into v, tok
    from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
           '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'New@Example.test ') c;
  if v <> 'pending' then raise exception 'FAIL 2: request said %', v; end if;
  if tok is null or tok !~ '^[0-9a-f]{64}$' then raise exception 'FAIL 2: token looks wrong: %', tok; end if;
  perform set_config('test.tok2', tok, true);
  raise notice 'PASS 2 pending, a 64-character token made by the database';
end $$;
set local role postgres;
do $$
declare n int;
begin
  -- Only the hash is kept, in both tables.
  select count(*) into n from public.household_email_changes
   where new_email = 'new@example.test'
     and token_hash = encode(sha256(convert_to(current_setting('test.tok2'), 'UTF8')), 'hex');
  if n <> 1 then raise exception 'FAIL 2: pending row missing or not hashed'; end if;
  select count(*) into n from public.household_email_change_requests
   where token_hash = encode(sha256(convert_to(current_setting('test.tok2'), 'UTF8')), 'hex')
     and requested_by = '00000000-0000-0000-0000-0000000000e1';
  if n <> 1 then raise exception 'FAIL 2: request log row missing'; end if;
  select count(*) into n from public.household_email_changes where token_hash = current_setting('test.tok2');
  if n <> 0 then raise exception 'FAIL 2: the plain token was stored'; end if;
  raise notice 'PASS 2 only the hash is stored';
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"fam@example.test"}', true) \g /dev/null
do $$
declare
  n int;
begin
  select count(*) into n from public.household_email_changes where new_email = 'new@example.test';
  if n <> 1 then raise exception 'FAIL 2: family cannot see its pending change'; end if;
  begin
    perform token_hash from public.household_email_changes;
    raise exception 'FAIL 2: family read the token hash';
  exception when insufficient_privilege then raise notice 'PASS 2 token hash hidden';
  end;
  -- Still the old address until confirmed.
  select count(*) into n from public.households where email = 'old@example.test';
  if n <> 1 then raise exception 'FAIL 2: address changed before confirmation'; end if;
end $$;
set local role service_role;
do $$
declare v text; tok text;
begin
  -- A second request inside a minute is refused, in the same words.
  begin
    perform 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
              '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'new2@example.test');
    raise exception 'FAIL 2: a second link inside a minute was allowed';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm not like 'We just sent a link%' then raise exception 'FAIL 2: wrong refusal: %', sqlerrm; end if;
    raise notice 'PASS 2 one link a minute';
  end;
  -- A bad address is refused in the family's words.
  begin
    perform 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
              '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'not-an-address');
    raise exception 'FAIL 2: a bad address was taken';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm not like '%doesn''t look right%' then raise exception 'FAIL 2: wrong refusal: %', sqlerrm; end if;
  end;
  -- The address already in use is 'unchanged' and clears the pending link.
  select c.status, c.token into v, tok from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
         '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'old@example.test') c;
  if v <> 'unchanged' or tok is not null then raise exception 'FAIL 2: current address said % / %', v, tok; end if;
  if exists (select 1 from public.household_email_changes where household_id = '00000000-0000-0000-0000-0000000000f1') then
    raise exception 'FAIL 2: unchanged left the pending link';
  end if;
  -- Their login email applies at once, no token.
  select c.status, c.token into v, tok from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
         '00000000-0000-0000-0000-0000000000e1', 'FAM@example.test', 'fam@example.test') c;
  if v <> 'applied' or tok is not null then raise exception 'FAIL 2: login email said % / %', v, tok; end if;
  if not exists (select 1 from public.households where id = '00000000-0000-0000-0000-0000000000f1' and email = 'fam@example.test') then
    raise exception 'FAIL 2: login email not applied';
  end if;
  raise notice 'PASS 2 bad address, unchanged and login email as before';
end $$;
rollback;

\echo == 3 the confirm route (service role) confirms once; wrong, used and expired links do nothing
begin;
set local role service_role;
select set_config('test.tok3', c.token, true)
  from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
         '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'new@example.test') c \g /dev/null
-- 0191: a signed-out visitor and a signed-in login can no longer confirm or
-- log the notice themselves, even holding the right token.
set local role anon;
do $$
begin
  begin
    perform 1 from public.confirm_household_email_change(current_setting('test.tok3'));
    raise exception 'FAIL 3: anon confirmed directly';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.log_contact_change_notice(current_setting('test.tok3'), 'sent');
    raise exception 'FAIL 3: anon logged a notice directly';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS 3 anon cannot confirm or log';
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"fam@example.test"}', true) \g /dev/null
do $$
begin
  begin
    perform 1 from public.confirm_household_email_change(current_setting('test.tok3'));
    raise exception 'FAIL 3: a signed-in login confirmed directly';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS 3 authenticated cannot confirm';
end $$;
set local role service_role;
do $$
declare v text; prev text; hh uuid;
begin
  select c.new_email into v from public.confirm_household_email_change('wrong-token-wrong-token-1') c;
  if v is not null then raise exception 'FAIL 3: a wrong token confirmed'; end if;
  select c.new_email, c.previous_email, c.household_id into v, prev, hh
    from public.confirm_household_email_change(current_setting('test.tok3')) c;
  if v is distinct from 'new@example.test' then raise exception 'FAIL 3: the right token gave %', v; end if;
  -- 0178: it says what it replaced, for the notice to the old address.
  if prev is distinct from 'old@example.test' or hh is distinct from '00000000-0000-0000-0000-0000000000f1' then
    raise exception 'FAIL 3: previous address % / household %', prev, hh;
  end if;
  v := null;
  select c.new_email into v from public.confirm_household_email_change(current_setting('test.tok3')) c;
  if v is not null then raise exception 'FAIL 3: a used token confirmed again'; end if;
  -- The notice to the old address is logged once, only with the token.
  if public.log_contact_change_notice('wrong-token-wrong-token-1', 'sent') then
    raise exception 'FAIL 3: a wrong token logged a notice';
  end if;
  if not public.log_contact_change_notice(current_setting('test.tok3'), 'sent', 're_123') then
    raise exception 'FAIL 3: the notice was not logged';
  end if;
  if public.log_contact_change_notice(current_setting('test.tok3'), 'sent') then
    raise exception 'FAIL 3: the notice was logged twice';
  end if;
  raise notice 'PASS 3 confirm once through the service role; notice logged once';
end $$;
set local role postgres;
do $$
declare n int;
begin
  select count(*) into n from public.households where id = '00000000-0000-0000-0000-0000000000f1' and email = 'new@example.test';
  if n <> 1 then raise exception 'FAIL 3: the address did not change'; end if;
  -- An expired link.
  insert into public.household_email_changes (household_id, new_email, token_hash, expires_at)
  values ('00000000-0000-0000-0000-0000000000f1', 'late@example.test',
          encode(sha256(convert_to('token-token-token-token-9', 'UTF8')), 'hex'), now() - interval '1 minute');
  if exists (select 1 from public.confirm_household_email_change('token-token-token-token-9')) then
    raise exception 'FAIL 3: an expired link confirmed';
  end if;
  select count(*) into n from public.message_log
   where template_key = 'contact_email_changed' and to_email = 'old@example.test';
  if n <> 1 then raise exception 'FAIL 3: % notice rows to the old address', n; end if;
  raise notice 'PASS 3 expired link refused; one notice row';
end $$;
rollback;

\echo == 4 a stranger cannot ask for, see or cancel a change for another family
begin;
set local role service_role;
select 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
         '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'new@example.test') \g /dev/null
do $$
begin
  -- The server passes the stranger's own profile id; the function checks it.
  begin
    perform 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
              '00000000-0000-0000-0000-0000000000e2', 'other@example.test', 'evil@example.test');
    raise exception 'FAIL 4: a stranger asked for a change';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm <> 'That is not your household.' then raise exception 'FAIL 4: wrong refusal: %', sqlerrm; end if;
  end;
  begin
    perform 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
              null, null, 'evil@example.test');
    raise exception 'FAIL 4: no profile asked for a change';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  raise notice 'PASS 4 the function checks the membership itself';
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e2', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"other@example.test"}', true) \g /dev/null
do $$
declare n int;
begin
  select count(*) into n from public.household_email_changes;
  if n <> 0 then raise exception 'FAIL 4: a stranger sees % pending rows', n; end if;
  begin
    perform public.cancel_household_email_change('00000000-0000-0000-0000-0000000000f1');
    raise exception 'FAIL 4: a stranger cancelled a change';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  begin
    insert into public.household_email_changes (household_id, new_email, token_hash)
    values ('00000000-0000-0000-0000-0000000000f1', 'evil@example.test', repeat('a', 64));
    raise exception 'FAIL 4: a signed-in user wrote the table';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS 4 strangers refused';
end $$;
rollback;

\echo == 5 five links a day; Cancel does not reset the count (0178, through 0191's path)
begin;
set local role postgres;
insert into public.household_email_change_requests (household_id, new_email, token_hash, requested_at)
select '00000000-0000-0000-0000-0000000000f1', 'n' || g || '@example.test', repeat('b', 64), now() - interval '2 hours'
  from generate_series(1, 5) g;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"fam@example.test"}', true) \g /dev/null
do $$
begin
  perform public.cancel_household_email_change('00000000-0000-0000-0000-0000000000f1');
  begin
    perform 1 from public.household_email_change_requests;
    raise exception 'FAIL 5: a family read the request log';
  exception when insufficient_privilege then null;
  end;
end $$;
set local role service_role;
do $$
declare v text;
begin
  begin
    perform 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
              '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'sixth@example.test');
    raise exception 'FAIL 5: a sixth link in a day was sent';
  exception when raise_exception then
    if sqlerrm like 'FAIL%' then raise; end if;
    if sqlerrm not like '%enough confirmation links for today%' then raise exception 'FAIL 5: wrong refusal: %', sqlerrm; end if;
  end;
  -- The family's own login email still applies at once (no mail is sent).
  select c.status into v from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
         '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'fam@example.test') c;
  if v <> 'applied' then raise exception 'FAIL 5: the login email was refused (%)', v; end if;
  raise notice 'PASS 5 five a day, Cancel does not reset it, log not readable';
end $$;
rollback;

\echo == 6 a family logs its own household's emails, nothing else (0178)
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"fam@example.test"}', true) \g /dev/null
do $$
declare i int;
begin
  perform public.log_own_household_email('00000000-0000-0000-0000-0000000000f1', null, 'x@example.test',
            'household_invite', 'Subject', 'sent');
  begin
    perform public.log_own_household_email('00000000-0000-0000-0000-0000000000f1', null, 'x@example.test',
              'family_update', 'Subject', 'sent');
    raise exception 'FAIL 6: a staff template was logged by a family';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if;
  end;
  begin
    perform public.log_own_household_email('00000000-0000-0000-0000-0000000000f1', null, 'x@example.test',
              'household_invite', 'Subject', 'delivered');
    raise exception 'FAIL 6: a family set a delivery status';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if;
  end;
  -- Feedback notes: five an hour.
  for i in 1..5 loop
    perform public.log_own_household_email(null, null, 'anything', 'website_feedback', 'Feedback', 'sent');
  end loop;
  if public.my_feedback_notes_this_hour() <> 5 then raise exception 'FAIL 6: feedback count wrong'; end if;
  begin
    perform public.log_own_household_email(null, null, 'anything', 'website_feedback', 'Feedback', 'sent');
    raise exception 'FAIL 6: a sixth note in an hour was logged';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if;
  end;
  -- Families still read nothing in message_log (RLS: staff only).
  if exists (select 1 from public.message_log) then raise exception 'FAIL 6: a family read message_log'; end if;
  raise notice 'PASS 6 own household logged, staff templates and statuses refused, five notes an hour';
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e2', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"other@example.test"}', true) \g /dev/null
do $$
begin
  begin
    perform public.log_own_household_email('00000000-0000-0000-0000-0000000000f1', null, 'x@example.test',
              'household_invite', 'Subject', 'sent');
    raise exception 'FAIL 6: a stranger logged into another family''s record';
  exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if;
  end;
  raise notice 'PASS 6 stranger refused';
end $$;
set local role postgres;
do $$
declare n int;
begin
  select count(*) into n from public.message_log where template_key = 'website_feedback' and to_email = 'info@luke14ministries.net'
     and sent_by = '00000000-0000-0000-0000-0000000000e1';
  if n <> 5 then raise exception 'FAIL 6: feedback rows % (address not fixed?)', n; end if;
  raise notice 'PASS 6 feedback rows go to info@ and carry the sender';
end $$;
rollback;

\echo == 7 merging two households that each have a pending contact email (0180)
begin;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000e9', 'admin@example.test');
insert into public.staff (profile_id, role) values ('00000000-0000-0000-0000-0000000000e9', 'admin');
insert into public.households (id, display_name, email)
values ('00000000-0000-0000-0000-0000000000f2', 'Second family', 'second@example.test');
insert into public.household_members (household_id, profile_id, role)
values ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000e2', 'owner');
insert into public.household_email_changes (household_id, new_email, token_hash) values
  ('00000000-0000-0000-0000-0000000000f1', 'kept-new@example.test', 'hash-kept-0180'),
  ('00000000-0000-0000-0000-0000000000f2', 'merged-new@example.test', 'hash-merged-0180');
insert into public.household_invites (household_id, email, token_hash, invited_by)
values ('00000000-0000-0000-0000-0000000000f2', 'friend@example.test', 'hash-invite-0180',
        '00000000-0000-0000-0000-0000000000e2');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e9', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2"}', true) \g /dev/null
do $$
begin
  perform public.admin_merge_households('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f2');
  raise notice 'PASS 7 merge with two pending contact emails succeeds';
end $$;
set local role postgres;
do $$
declare n int; v text;
begin
  select new_email into v from public.household_email_changes where household_id = '00000000-0000-0000-0000-0000000000f1';
  if v is distinct from 'kept-new@example.test' then raise exception 'FAIL 7: kept pending change is %', v; end if;
  select count(*) into n from public.household_email_changes where new_email = 'merged-new@example.test';
  if n <> 0 then raise exception 'FAIL 7: the merged household''s pending change survived'; end if;
  select count(*) into n from public.household_invites
   where token_hash = 'hash-invite-0180' and cancelled_at is null;
  if n <> 0 then raise exception 'FAIL 7: the merged household''s open invite is still open'; end if;
  select role into v from public.household_members
   where household_id = '00000000-0000-0000-0000-0000000000f1' and profile_id = '00000000-0000-0000-0000-0000000000e2';
  if v is distinct from 'adult' then raise exception 'FAIL 7: the login that came across is % (expected adult)', v; end if;
  select count(*) into n from public.admin_account_log where action = 'merge_households'
     and target_household_id = '00000000-0000-0000-0000-0000000000f2';
  if n <> 1 then raise exception 'FAIL 7: merge not in the account log'; end if;
  raise notice 'PASS 7 kept change survives, merged change and invite gone, one owner, logged';
end $$;
rollback;


\echo == 8 the 8 Dec 2026 bypass is closed: no browser-facing role makes or confirms a token (0191)
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true) \g /dev/null
select set_config('request.jwt.claims', '{"aal":"aal2","email":"fam@example.test"}', true) \g /dev/null
do $$
begin
  -- The old hash-taking function is gone.
  begin
    perform public.request_household_email_change('00000000-0000-0000-0000-0000000000f1', 'mine@example.test',
              encode(sha256(convert_to('token-i-chose-token-i-chose', 'UTF8')), 'hex'));
    raise exception 'FAIL 8: the hash-taking function still runs';
  exception when undefined_function then null;
  end;
  -- The token-making function is service role only.
  begin
    perform 1 from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
              '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'mine@example.test');
    raise exception 'FAIL 8: a signed-in login made a token';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS 8 authenticated cannot reach the hash-taking or token-making function';
end $$;
set local role postgres;
do $$
begin
  if to_regprocedure('public.request_household_email_change(uuid, text, text)') is not null then
    raise exception 'FAIL 8: request_household_email_change(uuid, text, text) still exists';
  end if;
  if has_function_privilege('anon', 'public.issue_household_email_change(uuid, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.issue_household_email_change(uuid, uuid, text, text)', 'execute') then
    raise exception 'FAIL 8: issue_household_email_change is open to a browser-facing role';
  end if;
  if not has_function_privilege('service_role', 'public.issue_household_email_change(uuid, uuid, text, text)', 'execute')
     or not has_function_privilege('service_role', 'public.confirm_household_email_change(text)', 'execute')
     or not has_function_privilege('service_role', 'public.log_contact_change_notice(text, text, text, text)', 'execute') then
    raise exception 'FAIL 8: service_role cannot run the contact-email functions';
  end if;
  raise notice 'PASS 8 grants: service_role only';
end $$;
-- A full change through the new path: ask, confirm, notice, all as the server.
set local role service_role;
select set_config('test.tok8', c.token, true)
  from public.issue_household_email_change('00000000-0000-0000-0000-0000000000f1',
         '00000000-0000-0000-0000-0000000000e1', 'fam@example.test', 'full@example.test') c \g /dev/null
do $$
declare v text; prev text;
begin
  select c.new_email, c.previous_email into v, prev from public.confirm_household_email_change(current_setting('test.tok8')) c;
  if v is distinct from 'full@example.test' or prev is distinct from 'old@example.test' then
    raise exception 'FAIL 8: full change gave % / %', v, prev;
  end if;
  if not public.log_contact_change_notice(current_setting('test.tok8'), 'sent', 're_full') then
    raise exception 'FAIL 8: the notice was not logged';
  end if;
end $$;
set local role postgres;
do $$
declare n int;
begin
  select count(*) into n from public.households where id = '00000000-0000-0000-0000-0000000000f1' and email = 'full@example.test';
  if n <> 1 then raise exception 'FAIL 8: the address did not change'; end if;
  select count(*) into n from public.household_email_change_requests
   where new_email = 'full@example.test' and confirmed_at is not null and previous_email = 'old@example.test'
     and notice_logged_at is not null;
  if n <> 1 then raise exception 'FAIL 8: the request row was not marked confirmed and noticed'; end if;
  select count(*) into n from public.message_log where template_key = 'contact_email_changed' and to_email = 'old@example.test';
  if n <> 1 then raise exception 'FAIL 8: % notice rows', n; end if;
  if exists (select 1 from public.household_email_changes where household_id = '00000000-0000-0000-0000-0000000000f1') then
    raise exception 'FAIL 8: the pending row was left behind';
  end if;
  raise notice 'PASS 8 a full change through the new path works and tells the old address';
end $$;
rollback;

\echo ALL CONTACT EMAIL CHECKS PASSED
