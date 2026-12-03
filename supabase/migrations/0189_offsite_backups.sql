-- 0189_offsite_backups.sql
--
-- 3 Dec 2026 (Lawrence). A weekly encrypted off-site backup of the live
-- database and storage runs on Lawrence's PC (scripts/backup/backup.ps1;
-- REBUILD.md says how to restore). After each good run the job records one
-- row here, so a silent failure is noticed: the staff Overview shows
-- administrators "Last off-site backup: N days ago", amber past 10 days.
--
-- What a row holds: when, the file's name, size and SHA-256, and row and file
-- COUNTS. Never data, never a key.
--
-- Access: the job writes as the database owner (its own connection), so no
-- signed-in role gets any grant on the table. Administrators read the newest
-- row through offsite_backup_status(), a definer function that checks
-- is_admin() itself.

begin;

create table public.offsite_backups (
  id              uuid primary key default gen_random_uuid(),
  taken_at        timestamptz not null default now(),
  file_name       text not null check (file_name ~ '^l14-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?\.tar\.gpg$'),
  bytes           bigint not null check (bytes > 0),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  counts          jsonb not null check (jsonb_typeof(counts) = 'object'),
  key_fingerprint text
);

comment on table public.offsite_backups is
  'One row per good weekly off-site backup (0189): when, the encrypted file''s name, size and SHA-256, and row/file counts. No data, no keys. Written by the backup job as the owner; read by administrators through offsite_backup_status().';

create index offsite_backups_taken_idx on public.offsite_backups (taken_at desc);

alter table public.offsite_backups enable row level security;
revoke all on public.offsite_backups from public, anon, authenticated;

create function public.offsite_backup_status()
returns table (taken_at timestamptz, file_name text, bytes bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select b.taken_at, b.file_name, b.bytes
    from public.offsite_backups b
   where public.is_admin()
   order by b.taken_at desc
   limit 1;
$$;

comment on function public.offsite_backup_status() is
  'The newest off-site backup (0189), for administrators only; anyone else gets no row.';

revoke all on function public.offsite_backup_status() from public, anon;
grant execute on function public.offsite_backup_status() to authenticated, service_role;

commit;
