-- ClassLens: full database setup for a NEW Supabase project.
-- Paste all of this into Supabase -> SQL Editor -> New query, then click Run. Run it once.

-- ===== 0000_migration.sql =====
create type public.app_role as enum ('admin','teacher');
create type public.attendance_status as enum ('present','absent','needs_review');
create type public.session_status as enum ('draft','confirmed');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  role app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;

create or replace function public.has_role(_user_id uuid, _role app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;
create or replace function public.is_staff(_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id)
$$;

create policy "own roles readable" on public.user_roles for select to authenticated
  using (user_id = auth.uid() or public.has_role(auth.uid(),'admin'));

-- First user becomes admin; later users become teachers.
create or replace function public.handle_new_user_role()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.user_roles where role = 'admin') then
    insert into public.user_roles(user_id, role) values (new.id, 'admin');
  end if;
  insert into public.user_roles(user_id, role) values (new.id, 'teacher') on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created_role after insert on auth.users
  for each row execute function public.handle_new_user_role();

create table public.classes (
  id uuid primary key default gen_random_uuid(),
  class_name text not null check (length(class_name) between 1 and 100),
  section text not null default '' check (length(section) <= 20),
  department text not null default '' check (length(department) <= 100),
  academic_year text not null default '' check (length(academic_year) <= 20),
  created_at timestamptz not null default now(),
  unique (class_name, section, department, academic_year)
);
grant select, insert, update, delete on public.classes to authenticated;
grant all on public.classes to service_role;
alter table public.classes enable row level security;
create policy "staff read classes" on public.classes for select to authenticated using (public.is_staff(auth.uid()));
create policy "admin write classes" on public.classes for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));

create table public.students (
  id uuid primary key default gen_random_uuid(),
  student_id text not null unique check (length(student_id) between 1 and 50),
  full_name text not null check (length(full_name) between 1 and 150),
  roll_number text not null default '' check (length(roll_number) <= 30),
  department text not null default '',
  academic_year text not null default '',
  section text not null default '',
  class_id uuid references public.classes(id) on delete set null,
  biometric_consent boolean not null default false,
  consent_recorded_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.students(class_id);
grant select, insert, update, delete on public.students to authenticated;
grant all on public.students to service_role;
alter table public.students enable row level security;
create policy "staff read students" on public.students for select to authenticated using (public.is_staff(auth.uid()));
create policy "staff insert students" on public.students for insert to authenticated with check (public.is_staff(auth.uid()));
create policy "staff update students" on public.students for update to authenticated using (public.is_staff(auth.uid())) with check (public.is_staff(auth.uid()));
create policy "admin delete students" on public.students for delete to authenticated using (public.has_role(auth.uid(),'admin'));

-- Embeddings: no client access at all; only server-side recognition service (service_role).
create table public.face_embeddings (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  embedding real[] not null,
  model_version text not null,
  created_at timestamptz not null default now()
);
grant all on public.face_embeddings to service_role;
alter table public.face_embeddings enable row level security;

create table public.attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  subject text not null check (length(subject) between 1 and 100),
  attendance_date date not null,
  teacher_id uuid not null default auth.uid(),
  status session_status not null default 'draft',
  photo_path text,
  faces_detected int,
  recognition_used boolean not null default false,
  created_at timestamptz not null default now(),
  unique (class_id, subject, attendance_date)
);
grant select, insert, update, delete on public.attendance_sessions to authenticated;
grant all on public.attendance_sessions to service_role;
alter table public.attendance_sessions enable row level security;
create policy "staff read sessions" on public.attendance_sessions for select to authenticated using (public.is_staff(auth.uid()));
create policy "staff create sessions" on public.attendance_sessions for insert to authenticated with check (public.is_staff(auth.uid()) and teacher_id = auth.uid());
create policy "owner or admin update sessions" on public.attendance_sessions for update to authenticated
  using (teacher_id = auth.uid() or public.has_role(auth.uid(),'admin'));
create policy "admin delete sessions" on public.attendance_sessions for delete to authenticated using (public.has_role(auth.uid(),'admin'));

create table public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.attendance_sessions(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  attendance_status attendance_status not null default 'needs_review',
  match_similarity real,
  verification_status text not null default 'unverified' check (verification_status in ('unverified','verified')),
  verified_by uuid,
  verified_at timestamptz,
  unique (session_id, student_id)
);
grant select, insert, update, delete on public.attendance_records to authenticated;
grant all on public.attendance_records to service_role;
alter table public.attendance_records enable row level security;
create policy "staff read records" on public.attendance_records for select to authenticated using (public.is_staff(auth.uid()));
create policy "session owner writes records" on public.attendance_records for all to authenticated
  using (exists (select 1 from public.attendance_sessions s where s.id = session_id and (s.teacher_id = auth.uid() or public.has_role(auth.uid(),'admin'))))
  with check (exists (select 1 from public.attendance_sessions s where s.id = session_id and (s.teacher_id = auth.uid() or public.has_role(auth.uid(),'admin'))));

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid,
  action text not null,
  table_name text not null,
  record_id uuid,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);
grant select on public.audit_logs to authenticated;
grant all on public.audit_logs to service_role;
alter table public.audit_logs enable row level security;
create policy "admin read audit" on public.audit_logs for select to authenticated using (public.has_role(auth.uid(),'admin'));

create or replace function public.audit_trigger()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.audit_logs(actor_id, action, table_name, record_id, old_data, new_data)
  values (auth.uid(), tg_op, tg_table_name,
    coalesce((case when tg_op='DELETE' then old.id else new.id end), null),
    case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;
create trigger audit_records after insert or update or delete on public.attendance_records for each row execute function public.audit_trigger();
create trigger audit_sessions after insert or update or delete on public.attendance_sessions for each row execute function public.audit_trigger();
create trigger audit_students after insert or update or delete on public.students for each row execute function public.audit_trigger();

-- Storage policies for private classroom photo bucket
create policy "staff read class photos" on storage.objects for select to authenticated
  using (bucket_id = 'class-photos' and public.is_staff(auth.uid()));
create policy "staff upload class photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'class-photos' and public.is_staff(auth.uid()));
create policy "admin delete class photos" on storage.objects for delete to authenticated
  using (bucket_id = 'class-photos' and public.has_role(auth.uid(),'admin'));

-- ===== 0001_migration.sql =====
alter table public.attendance_sessions add column faces jsonb not null default '[]'::jsonb;
alter table public.attendance_sessions add column notes text not null default '';

-- ===== 0002_staff_can_create_classes.sql =====
DROP POLICY IF EXISTS "admin write classes" ON public.classes;

CREATE POLICY "staff create classes"
  ON public.classes FOR INSERT
  TO authenticated
  WITH CHECK (public.is_staff(auth.uid()));

CREATE POLICY "admin update classes"
  ON public.classes FOR UPDATE
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role))
  WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

CREATE POLICY "admin delete classes"
  ON public.classes FOR DELETE
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'::app_role));

COMMENT ON POLICY "staff create classes" ON public.classes IS 'Teachers and admins may create classes; update/delete remain admin-only.';

-- ===== 0003_migration.sql =====
drop policy if exists "admin delete students" on public.students;
create policy "staff delete students" on public.students for delete to authenticated using (public.is_staff(auth.uid()));
drop policy if exists "admin delete classes" on public.classes;
create policy "staff delete classes" on public.classes for delete to authenticated using (public.is_staff(auth.uid()));

-- ===== storage bucket for classroom photos (not in the original migrations) =====
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('class-photos', 'class-photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
-- Re-uploading a session photo uses upsert, which also needs update rights.
drop policy if exists "staff update class photos" on storage.objects;
create policy "staff update class photos" on storage.objects for update to authenticated
using (bucket_id = 'class-photos' and public.is_staff(auth.uid()))
with check (bucket_id = 'class-photos' and public.is_staff(auth.uid()));
