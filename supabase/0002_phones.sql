-- ClassLens 0002: student and parent mobile numbers, and a record of which parents were told
-- about an absence. Safe to run more than once.
alter table public.students add column if not exists phone text not null default ''
  check (length(phone) <= 20);
alter table public.students add column if not exists parent_phone text not null default ''
  check (length(parent_phone) <= 20);
alter table public.attendance_records add column if not exists parent_notified_at timestamptz;
notify pgrst, 'reload schema';

-- Result of the last parent notification ("Sent by SMS", or why it failed).
alter table public.attendance_records add column if not exists parent_notify_note text not null default ''
  check (length(parent_notify_note) <= 300);
notify pgrst, 'reload schema';
