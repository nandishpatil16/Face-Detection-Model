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