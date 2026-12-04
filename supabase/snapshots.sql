
-- Saved selections (snapshots) so a centre can revert, and price updates can be approved safely.
create table if not exists public.snapshots (
  id text primary key,
  centre text not null,
  name text not null,
  at bigint,
  auto boolean not null default false,
  data jsonb,
  created_at timestamptz not null default now()
);
alter table public.snapshots enable row level security;
drop policy if exists snap_all on public.snapshots;
create policy snap_all on public.snapshots for all to authenticated
  using      (public.is_admin() or centre = public.my_centre())
  with check (public.is_admin() or centre = public.my_centre());
grant select, insert, update, delete on public.snapshots to authenticated;
