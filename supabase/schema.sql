-- Pricelist Importer for CoreBridge: shared database + access rules.
-- Run this once in the Supabase dashboard: SQL Editor > New query > paste > Run.
-- Safe to re-run.

-- ---------- people ----------
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email   text,
  name    text,
  role    text not null default 'centre' check (role in ('admin','centre')),
  centre  text,                       -- which centre a 'centre' user belongs to
  created_at timestamptz not null default now()
);

-- Every new sign-up gets a profile. The very first account becomes the network admin.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (user_id, email, role)
  values (new.id, new.email,
          case when not exists (select 1 from public.profiles) then 'admin' else 'centre' end)
  on conflict (user_id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Helpers used by the access rules (security definer so they can read profiles without recursion).
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'admin' from public.profiles where user_id = auth.uid()), false)
$$;
create or replace function public.my_centre() returns text
language sql stable security definer set search_path = public as $$
  select centre from public.profiles where user_id = auth.uid()
$$;

-- ---------- data ----------
-- centre is NULL for network-wide pricelists (shared with every centre).
create table if not exists public.pricelists (
  id        text primary key,
  supplier  text not null,
  centre    text,
  file      text,
  note      text,
  sample    boolean not null default false,
  at        bigint,
  items     jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists pricelists_centre_idx on public.pricelists (centre);

-- The materials a centre has ticked, with any per-item edits (name, markup, RRP override...).
create table if not exists public.selections (
  centre  text not null,
  item_id text not null,
  ov      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (centre, item_id)
);

-- Markup rules. scope = 'network' for the network guide, or a centre name for that centre's overrides.
create table if not exists public.rules (
  scope    text not null,
  category text not null,
  data     jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (scope, category)
);

-- Network-wide settings (colour tolerances, per-item unit type, which starter lists are loaded).
create table if not exists public.settings (
  scope text not null default 'network',
  key   text not null,
  value jsonb,
  updated_at timestamptz not null default now(),
  primary key (scope, key)
);

-- ---------- access rules (row level security) ----------
alter table public.profiles   enable row level security;
alter table public.pricelists enable row level security;
alter table public.selections enable row level security;
alter table public.rules      enable row level security;
alter table public.settings   enable row level security;

drop policy if exists profiles_read   on public.profiles;
drop policy if exists profiles_admin  on public.profiles;
create policy profiles_read  on public.profiles for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
create policy profiles_admin on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- Pricelists: everyone sees the network lists; a centre sees its own; admins see all.
-- Writes: admins write anything; a centre writes only its own lists.
drop policy if exists pl_read  on public.pricelists;
drop policy if exists pl_write on public.pricelists;
create policy pl_read on public.pricelists for select to authenticated
  using (centre is null or centre = public.my_centre() or public.is_admin());
create policy pl_write on public.pricelists for all to authenticated
  using      (public.is_admin() or (centre is not null and centre = public.my_centre()))
  with check (public.is_admin() or (centre is not null and centre = public.my_centre()));

drop policy if exists sel_all on public.selections;
create policy sel_all on public.selections for all to authenticated
  using      (public.is_admin() or centre = public.my_centre())
  with check (public.is_admin() or centre = public.my_centre());

drop policy if exists rules_read  on public.rules;
drop policy if exists rules_write on public.rules;
create policy rules_read on public.rules for select to authenticated
  using (scope = 'network' or scope = public.my_centre() or public.is_admin());
create policy rules_write on public.rules for all to authenticated
  using      (public.is_admin() or (scope <> 'network' and scope = public.my_centre()))
  with check (public.is_admin() or (scope <> 'network' and scope = public.my_centre()));

drop policy if exists set_read  on public.settings;
drop policy if exists set_write on public.settings;
create policy set_read  on public.settings for select to authenticated using (true);
create policy set_write on public.settings for all    to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------- permissions ----------
-- Newer Supabase projects do not auto-grant table access to logged-in users. The row level
-- security policies above still decide which rows each person can see or change.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on all functions in schema public to authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant execute on functions to authenticated;

-- Give any account created before the trigger existed a profile (the oldest becomes the network admin).
insert into public.profiles (user_id, email, role)
select u.id, u.email,
       case when u.id = (select id from auth.users order by created_at limit 1) then 'admin' else 'centre' end
from auth.users u
on conflict (user_id) do nothing;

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
-- One CoreBridge connection per centre. The keys are encrypted by the Cloudflare Worker (AES-GCM, using the
-- CB_ENC_KEY secret) before they are saved, so this table only ever holds ciphertext. Run once in the SQL Editor.
create table if not exists public.cb_connections (
  centre text primary key,
  enc jsonb not null,
  hint text,
  updated_at timestamptz not null default now()
);
alter table public.cb_connections enable row level security;
drop policy if exists cb_read on public.cb_connections;
drop policy if exists cb_write on public.cb_connections;
-- admins see every centre; a centre user can only see their own row (still ciphertext)
create policy cb_read on public.cb_connections for select to authenticated
  using (public.is_admin() or centre = public.my_centre());
-- only admins can add, replace or remove a connection
create policy cb_write on public.cb_connections for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.cb_connections to authenticated;
