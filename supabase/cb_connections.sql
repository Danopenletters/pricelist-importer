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
