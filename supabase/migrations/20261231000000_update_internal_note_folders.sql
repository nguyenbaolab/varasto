-- Keeps existing databases in step with schema.sql.
ALTER POLICY "staff write folders" ON internal_note_folders
  USING (public.is_current_user_at_least_staff())
  WITH CHECK (public.is_current_user_at_least_staff());
