ALTER TABLE public.cashiers
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS temp_username text,
  ADD COLUMN IF NOT EXISTS temp_password_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS cashiers_temp_username_unique
  ON public.cashiers (temp_username)
  WHERE temp_username IS NOT NULL;
