alter table public.attendance_sessions add column faces jsonb not null default '[]'::jsonb;
alter table public.attendance_sessions add column notes text not null default '';