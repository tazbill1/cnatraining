-- Close invitation privilege escalation.
-- 1) Managers no longer write public.invitations directly: every invite is created or
--    updated by the send-invite function (service role), which caps the role and checks
--    the dealership. Manager SELECT/DELETE and the super-admin policy are unchanged.
DROP POLICY IF EXISTS "Managers can insert dealership invitations" ON public.invitations;
DROP POLICY IF EXISTS "Managers can update dealership invitations" ON public.invitations;

-- 2) Defence in depth: an invitation only grants an elevated role when the person who
--    sent it currently holds enough authority. Everything else is unchanged.
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _dealership_id uuid;
  _role public.app_role;
  _first text;
  _last text;
  _invite_name text;
  _invited_by uuid;
BEGIN
  SELECT dealership_id, role, first_name, last_name, invited_by INTO _dealership_id, _role, _first, _last, _invited_by
  FROM public.invitations WHERE email = lower(NEW.email) LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Signup requires an invitation';
  END IF;

  IF _role = 'super_admin' AND NOT public.has_role(_invited_by, 'super_admin') THEN
    _role := 'salesperson';
  ELSIF _role = 'manager'
    AND NOT (public.has_role(_invited_by, 'manager') OR public.has_role(_invited_by, 'super_admin')) THEN
    _role := 'salesperson';
  END IF;

  _invite_name := NULLIF(trim(concat_ws(' ', NULLIF(trim(_first),''), NULLIF(trim(_last),''))), '');

  INSERT INTO public.profiles (user_id, email, full_name, dealership_id)
  VALUES (NEW.id, NEW.email,
    COALESCE(_invite_name, NULLIF(NEW.raw_user_meta_data->>'full_name',''), ''),
    _dealership_id);

  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, COALESCE(_role, 'salesperson'));

  UPDATE public.invitations SET status = 'accepted', used_at = now() WHERE email = lower(NEW.email);
  RETURN NEW;
END;
$function$;
