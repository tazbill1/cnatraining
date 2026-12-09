import { fetchDealershipMetrics } from "@/lib/dealershipMetrics";
import { resolveLastActive } from "@/lib/teamActivity";
import { displayUserName } from "@/lib/userDisplay";
import { useSessionTitles } from "@/hooks/useSessionTitles";
import { useEffect, useState, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ArrowLeft, Users, Activity, Mail, Loader2, Save, Settings, Plus, Wand2, UserPlus, X, ShieldCheck, User, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatDistanceToNow } from "date-fns";
import { trainingModules } from "@/lib/modules";
import { channelCategories } from "@/lib/categories";
import { useDealershipSettingsForId, DealershipSettings } from "@/hooks/useDealershipSettings";
import { toast } from "sonner";
import { ContentTab } from "./ContentTab";
import { DrillsTab } from "./DrillsTab";
import { aiInvokeError } from "@/lib/aiErrors";
import { InvitePerson, parseInviteRows, parseInviteText, splitAlreadyInvited } from "@/lib/inviteList";

interface DealershipDetailProps {
  dealershipId: string;
  dealershipName: string;
  onBack: () => void;
}

interface ProfileRow {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  last_active_at: string | null;
  last_sign_in_at?: string | null;
  created_at: string;
  role?: string;
}

interface SessionRow {
  id: string;
  scenario_type: string;
  score: number | null;
  status: string | null;
  started_at: string;
  completed_at?: string | null;
  user_id: string;
}

interface InvitationRow {
  id: string;
  email: string;
  status: string;
  created_at: string;
}

const SCENARIO_CATEGORIES = [
  { value: "cna", label: "CNA" },
  { value: "trade-appraisal", label: "Trade Appraisal" },
  { value: "inbound-call", label: "Inbound Call" },
];

const DIFFICULTY_LEVELS = [
  { value: "beginner", label: "Beginner" },
  { value: "intermediate", label: "Intermediate" },
  { value: "advanced", label: "Advanced" },
];

export function DealershipDetail({ dealershipId, dealershipName, onBack }: DealershipDetailProps) {
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<ProfileRow[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);

  const { settings, isLoading: settingsLoading, refetch } = useDealershipSettingsForId(dealershipId);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    const [metrics, invitesRes] = await Promise.all([
      fetchDealershipMetrics(dealershipId),
      supabase.from("invitations").select("id,email,status,created_at").eq("dealership_id", dealershipId).order("created_at", { ascending: false }),
    ]);
    const roles = metrics.roles;
    const enrichedUsers = metrics.profiles.map(u => {
      // Find the highest role for this user
      const userRoles = roles.filter(r => r.user_id === u.user_id);
      const isManager = userRoles.some(r => r.role === "manager");
      const isSuperAdmin = userRoles.some(r => r.role === "super_admin");
      return { ...u, role: isSuperAdmin ? "super_admin" : isManager ? "manager" : "salesperson" };
    });
    
    setUsers(enrichedUsers);
    setSessions(metrics.sessions);
    setInvitations(invitesRes.data || []);
    setLoading(false);
  }, [dealershipId]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Keep the page mounted while refreshing so invite results stay on screen.
  const firstLoad = loading && users.length === 0 && invitations.length === 0;
  if (firstLoad || settingsLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft className="w-4 h-4 mr-1" /> Back
        </Button>
        <h2 className="text-xl font-bold">{dealershipName}</h2>
      </div>

      <Tabs defaultValue="overview" className="w-full">
        <TabsList className="grid w-full grid-cols-7">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="content">Content</TabsTrigger>
          <TabsTrigger value="training">Training Config</TabsTrigger>
          <TabsTrigger value="branding">Branding</TabsTrigger>
          <TabsTrigger value="features">Features</TabsTrigger>
          <TabsTrigger value="scenarios">Scenarios</TabsTrigger>
          <TabsTrigger value="games">Games</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-6 mt-6">
          <OverviewTab users={users} sessions={sessions} invitations={invitations} dealershipId={dealershipId} onRefresh={fetchAll} />
        </TabsContent>

        <TabsContent value="games" className="mt-6">
          <DrillsTab dealershipId={dealershipId} />
        </TabsContent>

        <TabsContent value="content" className="mt-6">
          <ContentTab dealershipId={dealershipId} />
        </TabsContent>

        <TabsContent value="training" className="mt-6">
          <SettingsGuard dealershipId={dealershipId} settings={settings} onInitialized={refetch}>
            <TrainingConfigTab dealershipId={dealershipId} settings={settings} onSaved={refetch} />
          </SettingsGuard>
        </TabsContent>

        <TabsContent value="branding" className="mt-6">
          <SettingsGuard dealershipId={dealershipId} settings={settings} onInitialized={refetch}>
            <BrandingTab dealershipId={dealershipId} settings={settings} onSaved={refetch} />
          </SettingsGuard>
        </TabsContent>

        <TabsContent value="features" className="mt-6">
          <SettingsGuard dealershipId={dealershipId} settings={settings} onInitialized={refetch}>
            <FeaturesTab dealershipId={dealershipId} settings={settings} onSaved={refetch} />
          </SettingsGuard>
        </TabsContent>

        <TabsContent value="scenarios" className="mt-6">
          <ScenariosTab dealershipId={dealershipId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ─── Settings Guard (initialize if no row exists) ─── */
function SettingsGuard({ dealershipId, settings, onInitialized, children }: { dealershipId: string; settings: DealershipSettings | null; onInitialized: () => void; children: React.ReactNode }) {
  const [initializing, setInitializing] = useState(false);

  // Settings row exists if it has a real id
  if (settings && settings.id) return <>{children}</>;

  const handleInit = async () => {
    setInitializing(true);
    const { error } = await supabase
      .from("dealership_settings")
      .insert({ dealership_id: dealershipId });
    setInitializing(false);
    if (error) {
      toast.error("Failed to initialize settings");
    } else {
      toast.success("Settings initialized with defaults");
      onInitialized();
    }
  };

  return (
    <Card>
      <CardContent className="py-12 text-center space-y-4">
        <Settings className="w-12 h-12 text-muted-foreground/40 mx-auto" />
        <p className="text-muted-foreground">No settings have been configured for this dealership yet.</p>
        <Button onClick={handleInit} disabled={initializing}>
          {initializing ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Settings className="w-4 h-4 mr-2" />}
          Initialize Settings
        </Button>
      </CardContent>
    </Card>
  );
}

/* ─── Overview Tab (existing content) ─── */
function OverviewTab({ users, sessions, invitations, dealershipId, onRefresh }: { users: ProfileRow[]; sessions: SessionRow[]; invitations: InvitationRow[]; dealershipId: string; onRefresh: () => void }) {
  const getSessionTitle = useSessionTitles();
  // Same rule as the Team page: later of last sign-in and latest completed practice session.
  const lastActiveByUser = new Map(users.map((u) => [u.user_id, resolveLastActive(
    u.last_sign_in_at,
    sessions.filter((s) => s.user_id === u.user_id && s.status === "completed").map((s) => s.completed_at || s.started_at),
  )]));
  const [assignOpen, setAssignOpen] = useState(false);
  const [unassignedUsers, setUnassignedUsers] = useState<ProfileRow[]>([]);
  const [loadingUnassigned, setLoadingUnassigned] = useState(false);
  const [assigning, setAssigning] = useState<string | null>(null);
  const [togglingRole, setTogglingRole] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ProfileRow | null>(null);

  const fetchUnassigned = async () => {
    setLoadingUnassigned(true);
    const { data } = await supabase
      .from("profiles")
      .select("id, user_id, full_name, email, last_active_at, created_at")
      .is("dealership_id", null);
    setUnassignedUsers((data || []).map(u => ({ ...u, role: "salesperson" })));
    setLoadingUnassigned(false);
  };

  const handleOpenAssign = () => {
    setAssignOpen(true);
    fetchUnassigned();
  };

  const handleAssign = async (profileId: string) => {
    setAssigning(profileId);
    const { error } = await supabase
      .from("profiles")
      .update({ dealership_id: dealershipId })
      .eq("id", profileId);
    setAssigning(null);
    if (error) {
      toast.error("Failed to assign user");
    } else {
      toast.success("User assigned to dealership");
      setUnassignedUsers(prev => prev.filter(u => u.id !== profileId));
      onRefresh();
    }
  };

  const handleRemove = async (profileId: string) => {
    const { error } = await supabase
      .from("profiles")
      .update({ dealership_id: null })
      .eq("id", profileId);
    if (error) {
      toast.error("Failed to remove user");
    } else {
      toast.success("User removed from dealership");
      onRefresh();
    }
  };

  const handleToggleRole = async (userRow: ProfileRow) => {
    const newRole = userRow.role === "manager" ? "salesperson" : "manager";
    setTogglingRole(userRow.user_id);
    try {
      // Delete existing non-super_admin roles, then insert new one
      await supabase.from("user_roles").delete().eq("user_id", userRow.user_id).neq("role", "super_admin");
      const { error } = await supabase.from("user_roles").insert({ user_id: userRow.user_id, role: newRole });
      if (error) throw error;
      toast.success(`Role updated to ${newRole}`);
      onRefresh();
    } catch (err: any) {
      toast.error("Failed to update role");
    } finally {
      setTogglingRole(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Users</CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent><div className="text-2xl font-bold">{users.length}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Sessions</CardTitle>
            <Activity className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent><div className="text-2xl font-bold">{sessions.length}</div></CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Invitations</CardTitle>
            <Mail className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent><div className="text-2xl font-bold">{invitations.length}</div></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Team Members</CardTitle>
          <Button size="sm" onClick={handleOpenAssign}>
            <UserPlus className="w-4 h-4 mr-1" /> Assign User
          </Button>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Last Active</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="font-medium">{displayUserName(u.full_name, u.email)}</TableCell>
                  <TableCell className="text-muted-foreground">{u.email}</TableCell>
                  <TableCell>
                    {u.role === "super_admin" ? (
                      <Badge variant="default" className="gap-1"><ShieldCheck className="w-3 h-3" /> Super Admin</Badge>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 text-xs"
                        disabled={togglingRole === u.user_id}
                        onClick={(e) => { e.stopPropagation(); handleToggleRole(u); }}
                      >
                        {togglingRole === u.user_id ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : u.role === "manager" ? (
                          <Badge variant="default" className="gap-1 cursor-pointer"><ShieldCheck className="w-3 h-3" /> Manager</Badge>
                        ) : (
                          <Badge variant="secondary" className="gap-1 cursor-pointer"><User className="w-3 h-3" /> Salesperson</Badge>
                        )}
                      </Button>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">
                    {lastActiveByUser.get(u.user_id) ? formatDistanceToNow(new Date(lastActiveByUser.get(u.user_id)!), { addSuffix: true }) : "Never"}
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">
                    {formatDistanceToNow(new Date(u.created_at), { addSuffix: true })}
                  </TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => setRemoveTarget(u)} title="Remove from dealership">
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {users.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground py-6">No users yet — click "Assign User" to add existing users</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Assign User Dialog */}
      <Dialog open={!!removeTarget} onOpenChange={(open) => { if (!open) setRemoveTarget(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Remove team member?</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{displayUserName(removeTarget?.full_name, removeTarget?.email)} will no longer be assigned to this dealership. Their account will not be deleted.</p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveTarget(null)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { if (removeTarget) { void handleRemove(removeTarget.id); setRemoveTarget(null); } }}>Remove from dealership</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={assignOpen} onOpenChange={setAssignOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign User to Dealership</DialogTitle>
          </DialogHeader>
          {loadingUnassigned ? (
            <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-muted-foreground" /></div>
          ) : unassignedUsers.length === 0 ? (
            <p className="text-center text-muted-foreground py-8">All users are already assigned to a dealership.</p>
          ) : (
            <div className="max-h-80 overflow-y-auto space-y-1">
              {unassignedUsers.map(u => (
                <div key={u.id} className="flex items-center justify-between px-3 py-2 rounded-md hover:bg-accent">
                  <div>
                    <p className="text-sm font-medium">{displayUserName(u.full_name, u.email)}</p>
                    {u.full_name && <p className="text-xs text-muted-foreground">{u.email}</p>}
                  </div>
                  <Button size="sm" variant="outline" onClick={() => handleAssign(u.id)} disabled={assigning === u.id}>
                    {assigning === u.id ? <Loader2 className="w-3 h-3 animate-spin" /> : "Assign"}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Invite New User Section */}
      <InviteSection dealershipId={dealershipId} invitations={invitations} onRefresh={onRefresh} />

      <Card>
        <CardHeader><CardTitle className="text-base">Recent Sessions</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Scenario</TableHead>
                <TableHead>Score</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.slice(0, 20).map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{getSessionTitle(s.scenario_type)}</TableCell>
                  <TableCell>{s.score != null ? `${s.score}%` : "—"}</TableCell>
                  <TableCell>
                    <Badge variant={s.status === "completed" ? "default" : "secondary"}>
                      {s.status || "in_progress"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">
                    {formatDistanceToNow(new Date(s.started_at), { addSuffix: true })}
                  </TableCell>
                </TableRow>
              ))}
              {sessions.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground py-6">No sessions yet</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>



    </div>
  );
}

/* ─── Invite Section ─── */
function InviteSection({ dealershipId, invitations, onRefresh }: { dealershipId: string; invitations: InvitationRow[]; onRefresh: () => void }) {
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [sending, setSending] = useState(false);
  const [resending, setResending] = useState<string | null>(null);

  const handleInvite = async (targetEmail?: string, isResend?: boolean) => {
    const sendEmail = targetEmail || email.trim();
    if (!sendEmail || !sendEmail.includes("@")) return;
    if (!isResend && (!firstName.trim() || !lastName.trim())) {
      toast.error("Please enter first and last name");
      return;
    }
    if (isResend) setResending(sendEmail);
    else setSending(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-invite", {
        body: isResend
          ? { email: sendEmail, dealershipId, resend: true }
          : { email: sendEmail, dealershipId, firstName: firstName.trim(), lastName: lastName.trim() },
      });
      if (error) throw await aiInvokeError(error, isResend ? "Failed to resend the invitation. Please try again." : "Failed to send the invitation. Please try again.");
      if (data?.error) throw new Error(data.error);
      toast.success(data?.message || `Invitation sent to ${sendEmail}`);
      if (!isResend) { setEmail(""); setFirstName(""); setLastName(""); }
      onRefresh();
    } catch (err: any) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to send the invitation. Please try again.");
    } finally {
      setSending(false);
      setResending(null);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle className="text-base">Invitations</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <Input placeholder="First name *" value={firstName} maxLength={60} onChange={(e) => setFirstName(e.target.value)} aria-label="First name" />
          <Input placeholder="Last name *" value={lastName} maxLength={60} onChange={(e) => setLastName(e.target.value)} aria-label="Last name" />
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <Input
            placeholder="Enter email address..."
            type="email"
            className="flex-1 min-w-0"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleInvite()}
          />
          <Button className="shrink-0" onClick={() => handleInvite()} disabled={sending || !email.trim() || !firstName.trim() || !lastName.trim()}>
            {sending ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Mail className="w-4 h-4 mr-1" />}
            Send Invite
          </Button>
        </div>
        <BulkInvite dealershipId={dealershipId} invitedEmails={invitations.map((inv) => inv.email)} onRefresh={onRefresh} />
        {invitations.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Sent</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invitations.map((inv) => (
                <TableRow key={inv.id}>
                  <TableCell className="font-medium">{inv.email}</TableCell>
                  <TableCell>
                    <Badge variant={inv.status === "accepted" ? "default" : "secondary"}>
                      {inv.status}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-sm">
                    {formatDistanceToNow(new Date(inv.created_at), { addSuffix: true })}
                  </TableCell>
                  <TableCell>
                    {inv.status !== "accepted" && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={resending === inv.email}
                        onClick={() => handleInvite(inv.email, true)}
                      >
                        {resending === inv.email ? <Loader2 className="w-3 h-3 animate-spin" /> : "Resend"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {invitations.length === 0 && (
          <p className="text-center text-muted-foreground py-4 text-sm">No invitations yet — enter an email above to invite someone.</p>
        )}
      </CardContent>
    </Card>
  );
}

/* ─── Invite a whole list ─── */
function BulkInvite({ dealershipId, invitedEmails, onRefresh }: { dealershipId: string; invitedEmails: string[]; onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [filePeople, setFilePeople] = useState<{ people: InvitePerson[]; missingNames: string[] } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [results, setResults] = useState<{ sent: string[]; failed: { email: string; reason: string }[] } | null>(null);

  const parsed = filePeople ?? parseInviteText(text);
  const { toInvite, alreadyInvited } = splitAlreadyInvited(parsed.people, invitedEmails);
  const sending = progress !== null;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setResults(null);
    try {
      if (/\.xlsx$/i.test(file.name)) {
        const { readSheet } = await import("read-excel-file/browser");
        setFilePeople(parseInviteRows(await readSheet(file)));
      } else {
        setFilePeople(parseInviteText(await file.text()));
      }
      setFileName(file.name);
      setText("");
    } catch {
      toast.error("Couldn't read that file. Use an Excel (.xlsx) or CSV file, or paste the list instead.");
    }
  };

  const clearList = () => { setFilePeople(null); setFileName(null); setText(""); };

  const sendAll = async () => {
    const sent: string[] = [];
    const failed: { email: string; reason: string }[] = [];
    setResults(null);
    setProgress({ done: 0, total: toInvite.length });
    for (const person of toInvite) {
      try {
        const { data, error } = await supabase.functions.invoke("send-invite", {
          body: { email: person.email, dealershipId, firstName: person.firstName, lastName: person.lastName },
        });
        if (error) throw await aiInvokeError(error, "Failed to send the invitation. Please try again.");
        if (data?.error) throw new Error(data.error);
        sent.push(person.email);
      } catch (err) {
        failed.push({ email: person.email, reason: err instanceof Error && err.message ? err.message : "Failed to send the invitation. Please try again." });
      }
      setProgress({ done: sent.length + failed.length, total: toInvite.length });
    }
    setProgress(null);
    setResults({ sent, failed });
    if (sent.length) toast.success(`${sent.length} invitation${sent.length === 1 ? "" : "s"} sent`);
    if (failed.length) toast.error(`${failed.length} invitation${failed.length === 1 ? "" : "s"} could not be sent`);
    if (!failed.length) clearList();
    onRefresh();
  };

  if (!open) {
    return (
      <Button variant="outline" className="w-full sm:w-auto min-h-12" onClick={() => setOpen(true)}>
        <Upload className="w-4 h-4 mr-1" /> Invite a list of people
      </Button>
    );
  }

  return (
    <div className="rounded-lg border p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium text-sm">Invite a list of people</p>
        <Button variant="ghost" size="sm" disabled={sending} onClick={() => { setOpen(false); setResults(null); }} aria-label="Close list invite">
          <X className="w-4 h-4" />
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Upload an Excel or CSV file with first name, last name and email, or paste the rows below. Everyone is invited as a salesperson.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="bulk-invite-file" className="inline-flex items-center min-h-12 px-4 rounded-md border cursor-pointer text-sm font-medium hover:bg-accent">
          <Upload className="w-4 h-4 mr-2" /> Choose file
        </Label>
        <input
          id="bulk-invite-file"
          type="file"
          accept=".xlsx,.csv,.txt"
          className="sr-only"
          disabled={sending}
          onChange={(e) => { void handleFile(e.target.files?.[0]); e.target.value = ""; }}
        />
        {fileName && (
          <span className="text-sm text-muted-foreground inline-flex items-center gap-1">
            {fileName}
            <Button variant="ghost" size="sm" className="h-7 px-2" disabled={sending} onClick={clearList}>Remove</Button>
          </span>
        )}
      </div>
      {!fileName && (
        <Textarea
          aria-label="Paste a list of people"
          placeholder={"Jane, Smith, jane@example.com\nSam, Lee, sam@example.com"}
          rows={4}
          value={text}
          disabled={sending}
          onChange={(e) => { setText(e.target.value); setResults(null); }}
        />
      )}
      {(parsed.people.length > 0 || parsed.missingNames.length > 0) && (
        <div className="text-sm space-y-1" data-testid="bulk-invite-summary">
          <p><span className="font-medium">{toInvite.length}</span> to invite{toInvite.length > 0 && <>: <span className="text-muted-foreground">{toInvite.map((p) => `${p.firstName} ${p.lastName}`).join(", ")}</span></>}</p>
          {alreadyInvited.length > 0 && (
            <p>{alreadyInvited.length} already invited, skipped: <span className="text-muted-foreground">{alreadyInvited.map((p) => `${p.firstName} ${p.lastName}`).join(", ")}</span></p>
          )}
          {parsed.missingNames.length > 0 && (
            <p className="text-destructive">Missing a first or last name, skipped: {parsed.missingNames.join(", ")}</p>
          )}
        </div>
      )}
      {results && (
        <div className="text-sm space-y-1" data-testid="bulk-invite-results">
          <p>{results.sent.length} invitation{results.sent.length === 1 ? "" : "s"} sent.</p>
          {results.failed.map((f) => (
            <p key={f.email} className="text-destructive">{f.email}: {f.reason}</p>
          ))}
        </div>
      )}
      <Button className="min-h-12" onClick={sendAll} disabled={sending || toInvite.length === 0}>
        {sending ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : <Mail className="w-4 h-4 mr-1" />}
        {sending ? `Sending ${progress.done} of ${progress.total}…` : `Send ${toInvite.length} invite${toInvite.length === 1 ? "" : "s"}`}
      </Button>
    </div>
  );
}

/* ─── Training Config Tab ─── */
interface LiveCourse {
  id: string;
  title: string;
  category: string;
  sort_order: number;
}

export function TrainingConfigTab({ dealershipId, settings, onSaved }: { dealershipId: string; settings: DealershipSettings | null; onSaved: () => void }) {
  const [saving, setSaving] = useState(false);
  const [enabledModules, setEnabledModules] = useState<string[]>(settings?.enabled_module_ids ?? trainingModules.map(m => m.id));
  const [liveCourses, setLiveCourses] = useState<LiveCourse[]>([]);
  const [loadingLiveCourses, setLoadingLiveCourses] = useState(true);
  const [enabledCategories, setEnabledCategories] = useState<string[]>(settings?.enabled_scenario_categories ?? SCENARIO_CATEGORIES.map(c => c.value));
  const [enabledDifficulties, setEnabledDifficulties] = useState<string[]>(settings?.enabled_difficulty_levels ?? DIFFICULTY_LEVELS.map(d => d.value));
  const [deadlineDays, setDeadlineDays] = useState<string>(settings?.completion_deadline_days?.toString() ?? "");
  const [customBaseStatement, setCustomBaseStatement] = useState(settings?.custom_base_statement ?? "");

  useEffect(() => {
    let cancelled = false;
    setLoadingLiveCourses(true);
    supabase
      .from("dealership_modules")
      .select("id,title,category,sort_order")
      .eq("dealership_id", dealershipId)
      .eq("is_active", true)
      .order("sort_order")
      .then(({ data }) => {
        if (cancelled) return;
        setLiveCourses(data || []);
        setLoadingLiveCourses(false);
      });
    return () => { cancelled = true; };
  }, [dealershipId]);

  const hasEnabledBuiltInModules = trainingModules.some(m => enabledModules.includes(m.id));
  const groupedLiveCourses = channelCategories
    .map(category => ({
      ...category,
      courses: liveCourses.filter(course => (course.category || "phone") === category.id),
    }))
    .filter(group => group.courses.length > 0);

  const toggleInArray = (arr: string[], value: string) =>
    arr.includes(value) ? arr.filter(v => v !== value) : [...arr, value];

  const handleSave = async () => {
    setSaving(true);
    const payload = {
      enabled_scenario_categories: enabledCategories,
      enabled_difficulty_levels: enabledDifficulties,
      completion_deadline_days: deadlineDays ? parseInt(deadlineDays) : null,
      custom_base_statement: customBaseStatement || null,
    };
    const { error } = await supabase.from("dealership_settings").update(payload).eq("dealership_id", dealershipId);
    setSaving(false);
    if (error) {
      toast.error("Error saving settings");
    } else {
      toast.success("Training settings saved");
      onSaved();
    }
  };

  return (
    <div className="space-y-6">
      {/* Enabled Modules */}
      <Card>
        <CardHeader className="space-y-1">
          <CardTitle className="text-base">Enabled Modules</CardTitle>
          <p className="text-sm text-muted-foreground">These are your live courses. Turn a course on or off with the Active switch in the Content tab.</p>
        </CardHeader>
        <CardContent className="space-y-5">
          {loadingLiveCourses ? (
            <div className="flex justify-center py-4"><Loader2 className="w-5 h-5 animate-spin text-muted-foreground" /></div>
          ) : (
            groupedLiveCourses.map(group => (
              <section key={group.id} className="space-y-2">
                <h3 className="text-sm font-medium">{group.name}</h3>
                <ul className="space-y-2">
                  {group.courses.map(course => (
                    <li key={course.id} className="text-sm">{course.title}</li>
                  ))}
                </ul>
              </section>
            ))
          )}
          {hasEnabledBuiltInModules && (
            <div className="space-y-3">
              {trainingModules.map(m => (
                <div key={m.id} className="flex items-center space-x-3">
                  <Checkbox
                    id={`mod-${m.id}`}
                    checked={enabledModules.includes(m.id)}
                    onCheckedChange={() => setEnabledModules(prev => toggleInArray(prev, m.id))}
                  />
                  <Label htmlFor={`mod-${m.id}`} className="text-sm cursor-pointer">{m.title}</Label>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Scenario Categories */}
      <Card>
        <CardHeader><CardTitle className="text-base">Scenario Categories</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {SCENARIO_CATEGORIES.map(c => (
            <div key={c.value} className="flex items-center space-x-3">
              <Checkbox
                id={`cat-${c.value}`}
                checked={enabledCategories.includes(c.value)}
                onCheckedChange={() => setEnabledCategories(prev => toggleInArray(prev, c.value))}
              />
              <Label htmlFor={`cat-${c.value}`} className="text-sm cursor-pointer">{c.label}</Label>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Difficulty Levels */}
      <Card>
        <CardHeader><CardTitle className="text-base">Difficulty Levels</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {DIFFICULTY_LEVELS.map(d => (
            <div key={d.value} className="flex items-center space-x-3">
              <Checkbox
                id={`diff-${d.value}`}
                checked={enabledDifficulties.includes(d.value)}
                onCheckedChange={() => setEnabledDifficulties(prev => toggleInArray(prev, d.value))}
              />
              <Label htmlFor={`diff-${d.value}`} className="text-sm cursor-pointer">{d.label}</Label>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Deadline & Custom Base Statement */}
      <Card>
        <CardHeader><CardTitle className="text-base">Additional Settings</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="deadline">Completion Deadline (days)</Label>
            <Input
              id="deadline"
              type="number"
              min={1}
              value={deadlineDays}
              onChange={e => setDeadlineDays(e.target.value)}
              placeholder="Optional — leave blank for no deadline"
              className="max-w-xs"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="base-statement">Custom Base Statement Script</Label>
            <Textarea
              id="base-statement"
              value={customBaseStatement}
              onChange={e => setCustomBaseStatement(e.target.value)}
              placeholder="Leave blank to use the default base statement script."
              rows={4}
            />
          </div>
        </CardContent>
      </Card>

      <Button onClick={handleSave} disabled={saving}>
        {saving ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Save className="w-4 h-4 mr-2" />}
        Save Training Config
      </Button>
    </div>
  );
}

/* ─── Branding Tab ─── */
function BrandingTab({ dealershipId, settings, onSaved }: { dealershipId: string; settings: DealershipSettings | null; onSaved: () => void }) {
  const [saving, setSaving] = useState(false);
  const [logoUrl, setLogoUrl] = useState(settings?.logo_url ?? "");
  const [primaryColor, setPrimaryColor] = useState(settings?.primary_color ?? "#2563eb");
  const [tagline, setTagline] = useState(settings?.dealership_tagline ?? "");
  const [welcomeMessage, setWelcomeMessage] = useState(settings?.custom_welcome_message ?? "");

  const handleSave = async () => {
    setSaving(true);
    const payload = {
      logo_url: logoUrl || null,
      primary_color: primaryColor,
      dealership_tagline: tagline,
      custom_welcome_message: welcomeMessage || null,
    };
    const { error } = await supabase.from("dealership_settings").update(payload).eq("dealership_id", dealershipId);
    setSaving(false);
    if (error) {
      toast.error("Error saving branding");
    } else {
      toast.success("Branding settings saved");
      onSaved();
    }
  };

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Branding</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="logo-url">Logo URL</Label>
          <Input id="logo-url" value={logoUrl} onChange={e => setLogoUrl(e.target.value)} placeholder="https://example.com/logo.png" />
        </div>

        <div className="space-y-2">
          <Label htmlFor="primary-color">Primary Color</Label>
          <div className="flex items-center gap-3">
            <Input id="primary-color" value={primaryColor} onChange={e => setPrimaryColor(e.target.value)} className="max-w-xs" />
            <div className="w-10 h-10 rounded-md border border-border shrink-0" style={{ backgroundColor: primaryColor }} />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="tagline">Tagline</Label>
          <Input id="tagline" value={tagline} onChange={e => setTagline(e.target.value)} placeholder="Your dealership tagline" />
        </div>

        <div className="space-y-2">
          <Label htmlFor="welcome-msg">Custom Welcome Message</Label>
          <Textarea
            id="welcome-msg"
            value={welcomeMessage}
            onChange={e => setWelcomeMessage(e.target.value)}
            placeholder="Shown on the dashboard when users log in."
            rows={3}
          />
        </div>

        <Button onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Save className="w-4 h-4 mr-2" />}
          Save Branding
        </Button>
      </CardContent>
    </Card>
  );
}

/* ─── Features Tab ─── */
function FeaturesTab({ dealershipId, settings, onSaved }: { dealershipId: string; settings: DealershipSettings | null; onSaved: () => void }) {
  const [saving, setSaving] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(settings?.voice_training_enabled ?? true);
  const [certificatesEnabled, setCertificatesEnabled] = useState(settings?.certificates_enabled ?? true);
  const [leaderboardEnabled, setLeaderboardEnabled] = useState(settings?.leaderboard_enabled ?? false);

  const handleSave = async () => {
    setSaving(true);
    const payload = {
      voice_training_enabled: voiceEnabled,
      certificates_enabled: certificatesEnabled,
      leaderboard_enabled: leaderboardEnabled,
    };
    const { error } = await supabase.from("dealership_settings").update(payload).eq("dealership_id", dealershipId);
    setSaving(false);
    if (error) {
      toast.error("Error saving features");
    } else {
      toast.success("Feature settings saved");
      onSaved();
    }
  };

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Feature Toggles</CardTitle></CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium text-sm">Voice Training</p>
            <p className="text-sm text-muted-foreground">Enable AI voice practice sessions</p>
          </div>
          <Switch checked={voiceEnabled} onCheckedChange={setVoiceEnabled} />
        </div>
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium text-sm">Certificates</p>
            <p className="text-sm text-muted-foreground">Award certificates on module completion</p>
          </div>
          <Switch checked={certificatesEnabled} onCheckedChange={setCertificatesEnabled} />
        </div>
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium text-sm">Leaderboard</p>
            <p className="text-sm text-muted-foreground">Show dealership-wide leaderboard</p>
          </div>
          <Switch checked={leaderboardEnabled} onCheckedChange={setLeaderboardEnabled} />
        </div>

        <Button onClick={handleSave} disabled={saving}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Save className="w-4 h-4 mr-2" />}
          Save Features
        </Button>
      </CardContent>
    </Card>
  );
}

/* ─── Scenarios Tab ─── */
const BUYER_TYPES = [
  { value: "general", label: "General" },
  { value: "analyst", label: "Analyst" },
  { value: "negotiator", label: "Negotiator" },
  { value: "emotional", label: "Emotional" },
  { value: "loyal", label: "Loyal" },
  { value: "urgent", label: "Urgent" },
];

interface CustomScenario {
  id: string;
  dealership_id: string;
  name: string;
  description: string | null;
  category: string;
  buyer_type: string;
  difficulty: string;
  customer_name: string;
  personality: string | null;
  system_prompt: string;
  opening_line: string;
  trade_vehicle: string | null;
  trade_value: string | null;
  estimated_time: string | null;
  is_active: boolean;
}

const emptyForm = {
  name: "",
  description: "",
  category: "cna",
  buyer_type: "general",
  difficulty: "intermediate",
  customer_name: "Customer",
  personality: "",
  system_prompt: "",
  opening_line: "",
  trade_vehicle: "",
  trade_value: "",
};

function ScenariosTab({ dealershipId }: { dealershipId: string }) {
  const [scenarios, setScenarios] = useState<CustomScenario[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ ...emptyForm });

  const fetchScenarios = useCallback(async () => {
    setLoading(true);
    const { data } = await supabase
      .from("custom_scenarios")
      .select("*")
      .eq("dealership_id", dealershipId)
      .order("created_at", { ascending: false });
    setScenarios((data || []) as unknown as CustomScenario[]);
    setLoading(false);
  }, [dealershipId]);

  useEffect(() => { fetchScenarios(); }, [fetchScenarios]);

  const openAdd = () => {
    setEditingId(null);
    setForm({ ...emptyForm });
    setDialogOpen(true);
  };

  const openEdit = (s: CustomScenario) => {
    setEditingId(s.id);
    setForm({
      name: s.name,
      description: s.description || "",
      category: s.category,
      buyer_type: s.buyer_type,
      difficulty: s.difficulty,
      customer_name: s.customer_name,
      personality: s.personality || "",
      system_prompt: s.system_prompt,
      opening_line: s.opening_line,
      trade_vehicle: s.trade_vehicle || "",
      trade_value: s.trade_value || "",
    });
    setDialogOpen(true);
  };

  const generatePrompt = () => {
    const lines = [
      `You are playing a car buyer named ${form.customer_name}. ${form.personality}`,
      "",
      `CATEGORY: ${form.category}`,
      `BUYER TYPE: ${form.buyer_type}`,
    ];
    if (form.trade_vehicle) lines.push(`TRADE VEHICLE: ${form.trade_vehicle}`);
    if (form.trade_value) lines.push(`TRADE VALUE: ${form.trade_value}`);
    lines.push(
      "",
      "BEHAVIOR:",
      "- Stay in character as the customer at all times",
      "- Respond naturally based on the salesperson's questions",
      "- Keep responses concise (1-3 sentences typically)",
      "- Show emotional reactions appropriate to your character",
      "",
      `OPENING LINE (say this first): "${form.opening_line}"`
    );
    setForm(prev => ({ ...prev, system_prompt: lines.join("\n") }));
  };

  const handleSave = async () => {
    if (!form.name || !form.system_prompt || !form.opening_line) {
      toast.error("Missing required fields");
      return;
    }
    setSaving(true);
    const payload = {
      name: form.name,
      description: form.description || null,
      category: form.category,
      buyer_type: form.buyer_type,
      difficulty: form.difficulty,
      customer_name: form.customer_name,
      personality: form.personality || null,
      system_prompt: form.system_prompt,
      opening_line: form.opening_line,
      trade_vehicle: form.trade_vehicle || null,
      trade_value: form.trade_value || null,
    };

    let error;
    if (editingId) {
      ({ error } = await supabase.from("custom_scenarios").update(payload).eq("id", editingId));
    } else {
      ({ error } = await supabase.from("custom_scenarios").insert({ ...payload, dealership_id: dealershipId }));
    }
    setSaving(false);
    if (error) {
      toast.error("Error saving scenario");
    } else {
      toast.success(editingId ? "Scenario updated" : "Scenario created");
      setDialogOpen(false);
      fetchScenarios();
    }
  };

  const toggleActive = async (id: string, current: boolean) => {
    const { error } = await supabase.from("custom_scenarios").update({ is_active: !current }).eq("id", id);
    if (error) {
      toast.error("Error toggling scenario");
    } else {
      fetchScenarios();
    }
  };

  const setField = (key: string, value: string) => setForm(prev => ({ ...prev, [key]: value }));

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Custom Scenarios</h3>
        <Button size="sm" onClick={openAdd}>
          <Plus className="w-4 h-4 mr-1" /> Add Scenario
        </Button>
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Buyer Type</TableHead>
                <TableHead>Difficulty</TableHead>
                <TableHead>Active</TableHead>
                <TableHead className="w-[100px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {scenarios.map(s => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell className="capitalize">{s.category.replace(/-/g, " ")}</TableCell>
                  <TableCell className="capitalize">{s.buyer_type}</TableCell>
                  <TableCell className="capitalize">{s.difficulty}</TableCell>
                  <TableCell>
                    <Switch checked={s.is_active} onCheckedChange={() => toggleActive(s.id, s.is_active)} />
                  </TableCell>
                  <TableCell>
                    <Button variant="ghost" size="sm" onClick={() => openEdit(s)}>Edit</Button>
                  </TableCell>
                </TableRow>
              ))}
              {scenarios.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground py-6">
                    No custom scenarios yet. Click "Add Scenario" to create one.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Scenario" : "Add Custom Scenario"}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Name *</Label>
              <Input value={form.name} onChange={e => setField("name", e.target.value)} placeholder="e.g. Tough Negotiator Trade-In" />
            </div>

            <div className="space-y-2">
              <Label>Description</Label>
              <Textarea value={form.description} onChange={e => setField("description", e.target.value)} placeholder="Brief description of the scenario" rows={2} />
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div className="space-y-2">
                <Label>Category</Label>
                <Select value={form.category} onValueChange={v => setField("category", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SCENARIO_CATEGORIES.map(c => (
                      <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Buyer Type</Label>
                <Select value={form.buyer_type} onValueChange={v => setField("buyer_type", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {BUYER_TYPES.map(b => (
                      <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Difficulty</Label>
                <Select value={form.difficulty} onValueChange={v => setField("difficulty", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DIFFICULTY_LEVELS.map(d => (
                      <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Customer Name</Label>
                <Input value={form.customer_name} onChange={e => setField("customer_name", e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label>Trade Vehicle</Label>
                <Input value={form.trade_vehicle} onChange={e => setField("trade_vehicle", e.target.value)} placeholder="Optional — e.g. 2019 Honda Accord" />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Trade Value</Label>
                <Input value={form.trade_value} onChange={e => setField("trade_value", e.target.value)} placeholder="Optional — e.g. $12,000" />
              </div>
            </div>

            <div className="space-y-2">
              <Label>Personality</Label>
              <Textarea value={form.personality} onChange={e => setField("personality", e.target.value)} placeholder="Describe the customer's personality and background" rows={2} />
            </div>

            <div className="space-y-2">
              <Label>Opening Line *</Label>
              <Textarea value={form.opening_line} onChange={e => setField("opening_line", e.target.value)} placeholder="What does the customer say first?" rows={2} />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label>System Prompt *</Label>
                <Button type="button" variant="outline" size="sm" onClick={generatePrompt}>
                  <Wand2 className="w-3 h-3 mr-1" /> Generate Prompt
                </Button>
              </div>
              <Textarea
                value={form.system_prompt}
                onChange={e => setField("system_prompt", e.target.value)}
                placeholder="The full AI system prompt describing customer background, priorities, behavior..."
                rows={8}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={saving}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              {editingId ? "Save Changes" : "Create Scenario"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
