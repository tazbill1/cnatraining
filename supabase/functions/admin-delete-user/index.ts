import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "../_shared/cors.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Not authenticated" }, 401);

    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const svc = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const userClient = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: "Invalid token" }, 401);

    const admin = createClient(url, svc);

    // Caller's roles and dealership come from the database, never from the request.
    const { data: callerRoles, error: callerRolesError } = await admin.from("user_roles").select("role").eq("user_id", user.id);
    if (callerRolesError) throw callerRolesError;
    const callerIsSuperAdmin = (callerRoles || []).some((r: { role: string }) => r.role === "super_admin");
    const callerIsManager = (callerRoles || []).some((r: { role: string }) => r.role === "manager");
    if (!callerIsSuperAdmin && !callerIsManager) return json({ error: "Not authorized" }, 403);

    let callerDealershipId: string | null = null;
    if (!callerIsSuperAdmin) {
      const { data: callerProfile, error: callerProfileError } = await admin
        .from("profiles").select("dealership_id").eq("user_id", user.id).maybeSingle();
      if (callerProfileError) throw callerProfileError;
      callerDealershipId = callerProfile?.dealership_id ?? null;
      if (!callerDealershipId) return json({ error: "Your account is not assigned to a dealership." }, 403);
    }

    const body = await req.json().catch(() => null);
    const email = body?.email;
    if (typeof email !== "string" || !email.includes("@") || email.length > 320) {
      return json({ error: "Valid email required" }, 400);
    }
    const target = email.trim().toLowerCase();

    // Auth's default first page is not a reliable email lookup: page through every account.
    let found: { id: string } | undefined;
    const perPage = 1000;
    for (let page = 1; ; page += 1) {
      const { data: list, error: listError } = await admin.auth.admin.listUsers({ page, perPage });
      if (listError) throw listError;
      found = list.users.find((u: { id: string; email?: string }) => (u.email || "").toLowerCase() === target);
      if (found || list.users.length < perPage) break;
    }

    if (found) {
      if (found.id === user.id) return json({ error: "You can't remove your own account." }, 400);

      const { data: targetRoles, error: targetRolesError } = await admin.from("user_roles").select("role").eq("user_id", found.id);
      if (targetRolesError) throw targetRolesError;
      const targetIsSuperAdmin = (targetRoles || []).some((r: { role: string }) => r.role === "super_admin");

      if (!callerIsSuperAdmin) {
        if (targetIsSuperAdmin) return json({ error: "Only a WerkandMe admin can remove this account." }, 403);
        const { data: targetProfile, error: targetProfileError } = await admin
          .from("profiles").select("dealership_id").eq("user_id", found.id).maybeSingle();
        if (targetProfileError) throw targetProfileError;
        if (!targetProfile?.dealership_id || targetProfile.dealership_id !== callerDealershipId) {
          return json({ error: "This user belongs to another dealership. Contact a WerkandMe admin." }, 403);
        }
      }

      const { error: deleteError } = await admin.auth.admin.deleteUser(found.id);
      if (deleteError) throw deleteError;
    }

    // Managers may only clear invitations issued for their own dealership.
    let inviteDelete = admin.from("invitations").delete().eq("email", target);
    if (!callerIsSuperAdmin) inviteDelete = inviteDelete.eq("dealership_id", callerDealershipId);
    const { data: removedInvites, error: inviteError } = await inviteDelete.select("id");
    if (inviteError) throw inviteError;

    if (!found && !(removedInvites || []).length) {
      return json({ error: "No account or invitation was found for that email." }, 404);
    }

    return json({ success: true, deleted: !!found, invitationsRemoved: (removedInvites || []).length });
  } catch (e) {
    console.error("admin-delete-user error:", e instanceof Error ? e.message : e);
    return json({ error: "Failed to remove user" }, 500);
  }
});
