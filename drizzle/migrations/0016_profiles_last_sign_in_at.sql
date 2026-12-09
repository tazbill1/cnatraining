ALTER TABLE public.profiles ADD COLUMN last_sign_in_at timestamptz;
COMMENT ON COLUMN public.profiles.last_sign_in_at IS 'Copied from auth.users.last_sign_in_at by trigger; NULL means the person has never signed in. Not writable from the app.';

-- One-time copy. The updated_at trigger is paused so no other column changes.
ALTER TABLE public.profiles DISABLE TRIGGER update_profiles_updated_at;
UPDATE public.profiles p
SET last_sign_in_at = u.last_sign_in_at
FROM auth.users u
WHERE u.id = p.user_id AND u.last_sign_in_at IS NOT NULL;
ALTER TABLE public.profiles ENABLE TRIGGER update_profiles_updated_at;

-- Guard: only the automatic copy below may write the value.
CREATE OR REPLACE FUNCTION public.protect_profile_last_sign_in_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  _from_sync boolean := pg_trigger_depth() > 1 AND current_user NOT IN ('anon', 'authenticated', 'service_role');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT _from_sync THEN
      NEW.last_sign_in_at := NULL;
    END IF;
  ELSIF NEW.last_sign_in_at IS DISTINCT FROM OLD.last_sign_in_at AND NOT _from_sync THEN
    RAISE EXCEPTION 'last_sign_in_at is recorded automatically and cannot be changed';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER protect_profile_last_sign_in_at
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.protect_profile_last_sign_in_at();

-- Going forward: copy every sign-in time change onto the profile.
CREATE OR REPLACE FUNCTION public.sync_profile_last_sign_in_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE public.profiles
  SET last_sign_in_at = NEW.last_sign_in_at
  WHERE user_id = NEW.id AND last_sign_in_at IS DISTINCT FROM NEW.last_sign_in_at;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.sync_profile_last_sign_in_at() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_auth_user_sign_in_sync_profile
AFTER UPDATE OF last_sign_in_at ON auth.users
FOR EACH ROW
WHEN (OLD.last_sign_in_at IS DISTINCT FROM NEW.last_sign_in_at)
EXECUTE FUNCTION public.sync_profile_last_sign_in_at();