drop policy if exists "admin delete students" on public.students;
create policy "staff delete students" on public.students for delete to authenticated using (public.is_staff(auth.uid()));
drop policy if exists "admin delete classes" on public.classes;
create policy "staff delete classes" on public.classes for delete to authenticated using (public.is_staff(auth.uid()));