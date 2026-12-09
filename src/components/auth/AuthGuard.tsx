import { ReactNode } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { Loader2 } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { InvitePasswordSetup } from "./InvitePasswordSetup";
import { Button } from "@/components/ui/button";

interface AuthGuardProps {
  children?: ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
  const { user, isLoading } = useAuth();
  const passwordSetup = useQuery({
    queryKey: ["invite-password-setup", user?.id],
    enabled: !!user && !isLoading,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("needs_invite_password_setup");
      if (error) throw error;
      return data;
    },
  });

  if (isLoading || (user && passwordSetup.isPending)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <Loader2 className="w-8 h-8 animate-spin text-primary" />
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  if (passwordSetup.isError) {
    return <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-8">
      <p>Unable to check your password setup. Please try again.</p>
      <Button onClick={() => passwordSetup.refetch()}>Try again</Button>
    </div>;
  }
  if (passwordSetup.data) return <InvitePasswordSetup />;

  return children ? <>{children}</> : <Outlet />;
}
