import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { isValidNewPassword, MIN_PASSWORD_LENGTH } from "@/lib/passwordRules";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import werkandmeLogo from "@/assets/werkandme-logo.png";

export function InvitePasswordSetup() {
  const { user } = useAuth();
  const client = useQueryClient();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!isValidNewPassword(password)) {
      setError("Password must be at least 8 characters");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }
    setSaving(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      await client.invalidateQueries({ queryKey: ["invite-password-setup", user?.id] });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to set your password. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-8">
      <div className="w-full max-w-md">
        <img src={werkandmeLogo} alt="Werkandme" className="h-12 w-auto mx-auto mb-8" />
        <div className="card-premium p-8">
          <h1 className="text-xl font-semibold mb-2">Set your password</h1>
          <p className="text-muted-foreground mb-6">Welcome! Set a password so you can sign in again with your email.</p>
          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="invite-password">New Password</Label>
              <Input id="invite-password" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} value={password} onChange={event => setPassword(event.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-confirm-password">Confirm Password</Label>
              <Input id="invite-confirm-password" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={saving} className="w-full btn-gradient h-11">{saving ? "Saving..." : "Set password & continue"}</Button>
          </form>
        </div>
      </div>
    </div>
  );
}