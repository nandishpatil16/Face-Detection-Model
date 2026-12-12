-- ClassLens 0003: institution-wide settings (one row). Everyone signed in can read them;
-- only administrators can change them. Safe to run more than once.
create table if not exists public.app_settings (
  id int primary key default 1 check (id = 1),
  institution_name text not null default '' check (length(institution_name) <= 120),
  institution_address text not null default '' check (length(institution_address) <= 200),
  academic_year text not null default '' check (length(academic_year) <= 30),
  min_attendance int not null default 75 check (min_attendance between 1 and 100),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;
alter table public.app_settings enable row level security;
grant select, update on public.app_settings to authenticated;
drop policy if exists "read settings" on public.app_settings;
create policy "read settings" on public.app_settings for select to authenticated using (true);
drop policy if exists "admin update settings" on public.app_settings;
create policy "admin update settings" on public.app_settings for update to authenticated
  using (public.has_role(auth.uid(), 'admin')) with check (public.has_role(auth.uid(), 'admin'));
notify pgrst, 'reload schema';
