
-- Results of the network overview's CoreBridge checks (one row per centre). Head office only.
create table if not exists public.cb_checks (
  centre text primary key,
  at bigint,
  data jsonb,
  updated_at timestamptz not null default now()
);
alter table public.cb_checks enable row level security;
drop policy if exists cbc_admin on public.cb_checks;
create policy cbc_admin on public.cb_checks for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.cb_checks to authenticated;
