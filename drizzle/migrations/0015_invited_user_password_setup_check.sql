CREATE OR REPLACE FUNCTION public.needs_invite_password_setup()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = auth.uid()
      AND u.invited_at IS NOT NULL
      AND coalesce(u.encrypted_password, '') = ''
      AND NOT EXISTS (
        SELECT 1 FROM auth.identities i WHERE i.user_id = u.id AND i.provider = 'google'
      )
  );
$function$;
REVOKE ALL ON FUNCTION public.needs_invite_password_setup() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.needs_invite_password_setup() TO authenticated;