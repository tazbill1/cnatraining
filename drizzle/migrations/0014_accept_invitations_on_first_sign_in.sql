CREATE OR REPLACE FUNCTION public.accept_invitation_on_first_sign_in()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF OLD.last_sign_in_at IS NULL AND NEW.last_sign_in_at IS NOT NULL THEN
    UPDATE public.invitations
    SET status = 'accepted', used_at = NEW.last_sign_in_at
    WHERE lower(email) = lower(NEW.email);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.accept_invitation_on_first_sign_in() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_auth_user_first_sign_in
AFTER UPDATE OF last_sign_in_at ON auth.users
FOR EACH ROW
WHEN (OLD.last_sign_in_at IS NULL AND NEW.last_sign_in_at IS NOT NULL)
EXECUTE FUNCTION public.accept_invitation_on_first_sign_in();

CREATE OR REPLACE FUNCTION public.preserve_signed_in_invitation_acceptance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _signed_in_at timestamptz;
BEGIN
  IF NEW.status = 'sent' THEN
    SELECT u.last_sign_in_at INTO _signed_in_at
    FROM auth.users u
    WHERE lower(u.email) = lower(NEW.email) AND u.last_sign_in_at IS NOT NULL
    LIMIT 1;
    IF _signed_in_at IS NOT NULL THEN
      NEW.status := 'accepted';
      IF TG_OP = 'UPDATE' AND OLD.status = 'accepted' THEN
        NEW.used_at := coalesce(OLD.used_at, _signed_in_at);
      ELSE
        NEW.used_at := _signed_in_at;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.preserve_signed_in_invitation_acceptance() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER preserve_signed_in_invitation_acceptance
BEFORE INSERT OR UPDATE ON public.invitations
FOR EACH ROW
EXECUTE FUNCTION public.preserve_signed_in_invitation_acceptance();