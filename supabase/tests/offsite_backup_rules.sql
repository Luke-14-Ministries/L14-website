-- Checks for migration 0189 (the off-site backup log). Run on a fresh
-- database after every migration (no seed needed):
--   L14_DB=l14_offsite bash supabase/tests/run_rls_local.sh supabase/tests/offsite_backup_rules.sql
-- Raises on failure; ends ALL OFFSITE BACKUP CHECKS PASSED.
\set ON_ERROR_STOP on
\pset footer off

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000018901', 'admin189@example.test'),
  ('00000000-0000-0000-0000-000000018902', 'staff189@example.test'),
  ('00000000-0000-0000-0000-000000018903', 'fam189@example.test');
insert into public.staff (profile_id, role) values
  ('00000000-0000-0000-0000-000000018901', 'admin'),
  ('00000000-0000-0000-0000-000000018902', 'coordinator');
insert into public.staff_grants (profile_id, area, level) values
  ('00000000-0000-0000-0000-000000018902', 'registration', 'write'),
  ('00000000-0000-0000-0000-000000018902', 'giving', 'write');

-- The job writes as the owner.
insert into public.offsite_backups (taken_at, file_name, bytes, sha256, counts) values
  ('2026-11-01', 'l14-backup-2026-11-01.tar.gpg', 100, repeat('a', 64), '{"tables": 1}'),
  ('2026-11-08', 'l14-backup-2026-11-08.tar.gpg', 200, repeat('b', 64), '{"tables": 1}');

\echo == 1 a bad row is refused even for the owner
do $$
begin
  begin
    insert into public.offsite_backups (file_name, bytes, sha256, counts)
    values ('notes.txt', 1, repeat('c', 64), '{}');
    raise exception 'FAIL 1: a file name that is not a backup was stored';
  exception when check_violation then raise notice 'PASS 1 only backup file names';
  end;
end $$;

\echo == 2 an administrator sees the newest backup only through the function
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000018901', true),
       set_config('request.jwt.claims', '{"aal":"aal2"}', true) \g /dev/null
do $$
declare f text; n int;
begin
  select file_name into f from public.offsite_backup_status();
  if f is distinct from 'l14-backup-2026-11-08.tar.gpg' then raise exception 'FAIL 2: newest read as %', f; end if;
  raise notice 'PASS 2 the administrator reads the newest backup';
  begin
    select count(*) into n from public.offsite_backups;
    raise exception 'FAIL 2b: the table itself was readable';
  exception when insufficient_privilege then raise notice 'PASS 2b no direct read, even for an administrator';
  end;
  begin
    insert into public.offsite_backups (file_name, bytes, sha256, counts)
    values ('l14-backup-2026-12-01.tar.gpg', 1, repeat('d', 64), '{}');
    raise exception 'FAIL 2c: a signed-in login wrote a backup row';
  exception when insufficient_privilege then raise notice 'PASS 2c no write through the API';
  end;
end $$;
rollback;

\echo == 3 other staff and a family get no row; a weak session gets none
begin;
set local role authenticated;
do $$
declare who uuid; n int;
begin
  foreach who in array array['00000000-0000-0000-0000-000000018902', '00000000-0000-0000-0000-000000018903']::uuid[] loop
    perform set_config('request.jwt.claim.sub', who::text, true);
    perform set_config('request.jwt.claims', '{"aal":"aal2"}', true);
    select count(*) into n from public.offsite_backup_status();
    if n <> 0 then raise exception 'FAIL 3: % got % rows', who, n; end if;
  end loop;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000018901', true);
  perform set_config('request.jwt.claims', '{"aal":"aal1"}', true);
  select count(*) into n from public.offsite_backup_status();
  if n <> 0 then raise exception 'FAIL 3b: an administrator without two-factor got a row'; end if;
  raise notice 'PASS 3 only an administrator, with a strong session';
end $$;
rollback;

\echo == 4 an anonymous visitor cannot call the function
begin;
set local role anon;
do $$
begin
  begin
    perform public.offsite_backup_status();
    raise exception 'FAIL 4: anon called the function';
  exception when insufficient_privilege then raise notice 'PASS 4 anon refused';
  end;
end $$;
rollback;

\echo ALL OFFSITE BACKUP CHECKS PASSED
