import { fetchDealershipMetrics } from "@/lib/dealershipMetrics";
import { displayUserName } from "@/lib/userDisplay";
import { getActivityStatus, isActiveInLastWeek, progressPopulation, resolveLastActive } from "@/lib/teamActivity";
import { AUTH_EMAIL_REDIRECT } from "@/lib/authLinks";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useNavigate } from "react-router-dom";
import { UserDetailPanel } from "@/components/team/UserDetailPanel";
import { AppLayout } from "@/components/layout/AppLayout";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Progress } from "@/components/ui/progress";
import { ArrowLeft, Users, Activity, Clock, TrendingUp, AlertTriangle, Mail, Loader2, UserPlus, Check, X, BarChart3, RefreshCw, Download, GraduationCap, Trash2, ClipboardList } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useIsMobile } from "@/hooks/use-mobile";
import { toast } from "sonner";
import { formatDistanceToNow } from "date-fns";
import { logger } from "@/lib/logger";
import { aiInvokeError } from "@/lib/aiErrors";
import { downloadCsv } from "@/lib/csvExport";
import { TeamProgressDashboard } from "@/components/team/TeamProgressDashboard";
import { CourseAssignmentsPanel } from "@/components/team/CourseAssignmentsPanel";
import { useActiveScope } from "@/components/layout/navConfig";

interface UserEngagement {
  id: string;
  user_id: string;
  dealership_id?: string | null;
  full_name: string;
  email: string;
  /** Later of last sign-in and latest completed practice session; null when never signed in. */
  last_active_at: string | null;
  has_signed_in: boolean;
  is_super_admin: boolean;
  total_sessions: number;
  avg_score: number;
  last_session_date: string | null;
}

interface Invitation {
  id: string;
  email: string;
  status: string;
  created_at: string;
  dealership_id?: string | null;
  role?: string | null;
}

export default function Team() {
  const navigate = useNavigate();
  const { user } = useAuth();
  
  const isMobile = useIsMobile();
  const { dealershipId: scopeDealershipId } = useActiveScope();
  const [isManager, setIsManager] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<UserEngagement[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [showInviteForm, setShowInviteForm] = useState(false);
  const [inviteFirstName, setInviteFirstName] = useState("");
  const [inviteLastName, setInviteLastName] = useState("");
  const [inviteRole, setInviteRole] = useState<"salesperson" | "manager">("salesperson");
  const [inviteDealershipId, setInviteDealershipId] = useState<string>("");
  const [dealerships, setDealerships] = useState<Array<{ id: string; name: string }>>([]);
  const [isSendingInvite, setIsSendingInvite] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [selectedUser, setSelectedUser] = useState<{ userId: string; name: string } | null>(null);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [showAllInvitations, setShowAllInvitations] = useState(false);
  const scopeRef = useRef(scopeDealershipId);
  scopeRef.current = scopeDealershipId;
  const [teamSessions, setTeamSessions] = useState<Array<{
    user_id: string;
    score: number;
    rapport_score: number;
    info_gathering_score: number;
    needs_identification_score: number;
    cna_completion_score: number;
    completed_at: string;
  }>>([]);
  const [stats, setStats] = useState({
    totalUsers: 0,
    activeThisWeek: 0,
    totalSessions: 0,
    avgTeamScore: 0,
  });

  useEffect(() => {
    checkManagerRole();
  }, [user, scopeDealershipId]);

  const checkManagerRole = async () => {
    if (!user) return;

    const { data: roles } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id);

    const roleList = (roles || []).map((r: any) => r.role);
    const manager = roleList.includes("manager");
    const superAdmin = roleList.includes("super_admin");

    if (manager || superAdmin) {
      setIsManager(true);
      setIsSuperAdmin(superAdmin);
      fetchEngagementData();
      fetchInvitations();

      if (superAdmin) {
        const { data: deals } = await supabase
          .from("dealerships")
          .select("id, name")
          .order("name");
        if (deals) {
          setDealerships(deals);
          if (deals.length > 0) setInviteDealershipId(deals[0].id);
        }
      } else {
        // Manager: lock to their own dealership
        const { data: profile } = await supabase
          .from("profiles")
          .select("dealership_id, dealerships(id, name)")
          .eq("user_id", user.id)
          .maybeSingle();
        if (profile?.dealership_id) {
          setInviteDealershipId(profile.dealership_id);
          const d = (profile as any).dealerships;
          if (d) setDealerships([{ id: d.id, name: d.name }]);
        }
      }
    } else {
      setLoading(false);
    }
  };
  const fetchInvitations = async () => {
    const scope = scopeDealershipId;
    let query = supabase.from("invitations").select("*");
    if (scope) query = query.eq("dealership_id", scope);
    const { data } = await query.order("created_at", { ascending: false });
    // Ignore a slower answer for a dealership that is no longer selected.
    if (data && scopeRef.current === scope) setInvitations(data as Invitation[]);
  };

  const handleSendInvite = async () => {
    if (!inviteFirstName.trim() || !inviteLastName.trim()) {
      toast.error("Please enter first and last name");
      return;
    }
    if (!inviteEmail.trim() || !inviteEmail.includes("@")) {
      toast.error("Please enter a valid email");
      return;
    }
    if (!inviteDealershipId) {
      toast.error("Please select a dealership");
      return;
    }
    const dealershipName = dealerships.find((d) => d.id === inviteDealershipId)?.name || "this dealership";
    if (isSuperAdmin && !window.confirm(`Send invite to ${inviteEmail.trim()} as ${inviteRole} for ${dealershipName}?`)) {
      return;
    }
    setIsSendingInvite(true);
    try {
      const { data, error } = await supabase.functions.invoke("send-invite", {
        body: { email: inviteEmail.trim(), firstName: inviteFirstName.trim(), lastName: inviteLastName.trim(), role: inviteRole, dealershipId: inviteDealershipId },
      });
      if (error) throw await aiInvokeError(error, "Failed to send the invitation. Please try again.");
      if (data?.error) throw new Error(data.error);
      toast.success(`Invite sent to ${inviteEmail.trim()} as ${inviteRole} (${dealershipName})`);
      setInviteEmail("");
      setInviteFirstName("");
      setInviteLastName("");
      setInviteRole("salesperson");
      fetchInvitations();
    } catch (err: any) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to send the invitation. Please try again.");
    } finally {
      setIsSendingInvite(false);
    }
  };

  const handleResendInvite = async (inv: Invitation) => {
    setResendingId(inv.id);
    try {
      const { data, error } = await supabase.functions.invoke("send-invite", {
        body: { email: inv.email, resend: true, dealershipId: inv.dealership_id, role: inv.role },
      });
      if (error) throw await aiInvokeError(error, "Failed to resend the invitation. Please try again.");
      if (data?.error) throw new Error(data.error);
      toast.success(`Invite resent to ${inv.email}`);
      fetchInvitations();
    } catch (err: any) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to resend the invitation. Please try again.");
    } finally {
      setResendingId(null);
    }
  };

  const handleRemoveUser = async (email: string, name: string) => {
    if (!window.confirm(`Remove ${name || email}? This permanently deletes their account and all their data.`)) return;
    try {
      const { data, error } = await supabase.functions.invoke("admin-delete-user", {
        body: { email },
      });
      if (error) throw await aiInvokeError(error, "Failed to remove this person. Please try again.");
      if (data?.error) throw new Error(data.error);
      toast.success(`Removed ${email}`);
      fetchEngagementData();
      fetchInvitations();
    } catch (err: any) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to remove this person. Please try again.");
    }
  };

  const handleCancelInvite = async (email: string) => {
    if (!window.confirm(`Cancel invitation to ${email}?`)) return;
    try {
      const { data, error } = await supabase.functions.invoke("admin-delete-user", {
        body: { email },
      });
      if (error) throw await aiInvokeError(error, "Failed to cancel the invitation. Please try again.");
      if (data?.error) throw new Error(data.error);
      toast.success(`Invitation cancelled`);
      fetchInvitations();
    } catch (err: any) {
      toast.error(err instanceof Error && err.message ? err.message : "Failed to cancel the invitation. Please try again.");
    }
  };

  const fetchEngagementData = async () => {
    try {
      const { profiles, sessions, roles } = await fetchDealershipMetrics(scopeDealershipId);
      const superAdminIds = new Set(roles.filter((r) => r.role === "super_admin").map((r) => r.user_id));

      const userEngagement: UserEngagement[] = (profiles || []).map((profile) => {
        const userSessions = (sessions || []).filter((s) => s.user_id === profile.user_id);
        const completedSessions = userSessions.filter((s) => s.status === "completed");
        const avgScore = completedSessions.length > 0
          ? Math.round(completedSessions.reduce((sum, s) => sum + (s.score || 0), 0) / completedSessions.length)
          : 0;
        const lastSession = userSessions.sort((a, b) => 
          new Date(b.started_at).getTime() - new Date(a.started_at).getTime()
        )[0];

        return {
          id: profile.id,
          user_id: profile.user_id,
          dealership_id: profile.dealership_id,
          full_name: displayUserName(profile.full_name, profile.email),
          email: profile.email,
          last_active_at: resolveLastActive(profile.last_sign_in_at, completedSessions.map((s) => s.completed_at || s.started_at)),
          has_signed_in: !!profile.last_sign_in_at,
          is_super_admin: superAdminIds.has(profile.user_id),
          total_sessions: completedSessions.length,
          avg_score: avgScore,
          last_session_date: lastSession?.started_at || null,
        };
      });

      setUsers(userEngagement);

      // Store completed sessions for insights
      const completedAll = (sessions || [])
        .filter((s) => s.status === "completed" && s.score != null)
        .map((s) => ({
          user_id: s.user_id,
          score: s.score || 0,
          rapport_score: s.rapport_score || 0,
          info_gathering_score: s.info_gathering_score || 0,
          needs_identification_score: s.needs_identification_score || 0,
          cna_completion_score: s.cna_completion_score || 0,
          completed_at: s.completed_at || s.started_at,
        }));
      setTeamSessions(completedAll);

      const activeThisWeek = userEngagement.filter((u) => isActiveInLastWeek(u.last_active_at)).length;

      const totalSessions = userEngagement.reduce((sum, u) => sum + u.total_sessions, 0);
      const usersWithScores = userEngagement.filter((u) => u.avg_score > 0);
      const avgTeamScore = usersWithScores.length > 0
        ? Math.round(usersWithScores.reduce((sum, u) => sum + u.avg_score, 0) / usersWithScores.length)
        : 0;

      setStats({
        totalUsers: userEngagement.length,
        activeThisWeek,
        totalSessions,
        avgTeamScore,
      });
    } catch (error) {
      logger.error("Error fetching engagement data:", error);
    } finally {
      setLoading(false);
    }
  };

  const getScoreBadge = (score: number) => {
    if (score >= 90) return { color: "bg-green-500/10 text-green-600 border-green-500/20" };
    if (score >= 75) return { color: "bg-blue-500/10 text-blue-600 border-blue-500/20" };
    if (score >= 60) return { color: "bg-yellow-500/10 text-yellow-600 border-yellow-500/20" };
    return { color: "bg-red-500/10 text-red-600 border-red-500/20" };
  };

  if (!isManager && !loading) {
    return (
      <AuthGuard>
        <AppLayout>
          <div className="p-4 md:p-8 max-w-4xl mx-auto text-center">
            <AlertTriangle className="w-12 h-12 md:w-16 md:h-16 text-yellow-500 mx-auto mb-4" />
            <h1 className="text-xl md:text-2xl font-bold mb-2">Access Restricted</h1>
            <p className="text-muted-foreground mb-4 text-sm md:text-base">
              This page is only available to managers.
            </p>
            <Button onClick={() => navigate("/dashboard")}>Back to Dashboard</Button>
          </div>
        </AppLayout>
      </AuthGuard>
    );
  }

  const activeUsers = users.filter((u) => isActiveInLastWeek(u.last_active_at));
  const inactiveUsers = users.filter((u) => !isActiveInLastWeek(u.last_active_at));
  const progress = progressPopulation(users);
  const visibleInvitations = showAllInvitations ? invitations : invitations.slice(0, 5);

  return (
    <AuthGuard>
      <AppLayout>
        <div className="p-4 md:p-8 max-w-6xl mx-auto">
          {selectedUser ? (
            <UserDetailPanel
              userId={selectedUser.userId}
              userName={selectedUser.name}
              onBack={() => setSelectedUser(null)}
            />
          ) : (<>
          {/* Header */}
          <div className="mb-6 md:mb-8">
            <Button
              variant="ghost"
              size={isMobile ? "sm" : "default"}
              onClick={() => navigate("/dashboard")}
              className="mb-3 md:mb-4"
            >
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back
            </Button>
            <h1 className="text-2xl md:text-3xl font-bold text-foreground mb-1 md:mb-2">Team Engagement</h1>
            <p className="text-sm md:text-base text-muted-foreground">
              Monitor user activity and training progress
            </p>
          </div>

          {/* Invite Section */}
          <Card className="mb-6 md:mb-8">
            <CardHeader className="p-4 md:p-6 pb-2 md:pb-3">
              <CardTitle className="flex items-center gap-2 text-base md:text-lg">
                <UserPlus className="w-4 h-4 md:w-5 md:h-5" />
                Invite Team Member
              </CardTitle>
              <CardDescription className="text-xs md:text-sm">
                Send an invitation email to add someone to the platform
              </CardDescription>
              {!showInviteForm && (
                <Button className="mt-3 self-start" onClick={() => setShowInviteForm(true)}>
                  <UserPlus className="w-4 h-4 mr-2" />
                  Invite someone
                </Button>
              )}
            </CardHeader>
            <CardContent className="p-4 pt-0 md:p-6 md:pt-0">
              {showInviteForm && (<>
              <div className="grid grid-cols-2 gap-2 mb-2">
                <Input placeholder="First name *" value={inviteFirstName} maxLength={60} onChange={(e) => setInviteFirstName(e.target.value)} aria-label="First name" required />
                <Input placeholder="Last name *" value={inviteLastName} maxLength={60} onChange={(e) => setInviteLastName(e.target.value)} aria-label="Last name" required />
              </div>
              <div className="relative mb-2">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input
                  type="email"
                  placeholder="colleague@dealership.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="pl-10"
                  onKeyDown={(e) => e.key === "Enter" && handleSendInvite()}
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as "salesperson" | "manager")}
                  className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                  aria-label="Role"
                >
                  <option value="salesperson">User</option>
                  <option value="manager">Manager</option>
                </select>
                {isSuperAdmin && (
                  <select
                    value={inviteDealershipId}
                    onChange={(e) => setInviteDealershipId(e.target.value)}
                    className="h-10 rounded-md border-2 border-primary bg-background px-3 text-sm font-medium"
                    aria-label="Dealership"
                  >
                    {dealerships.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                )}
                <Button onClick={handleSendInvite} disabled={isSendingInvite}>
                  {isSendingInvite ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <Mail className="w-4 h-4 mr-2" />
                      Send Invite
                    </>
                  )}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground mt-2">
                <strong>User</strong> = trainee. <strong>Manager</strong> = can invite/remove users and view team progress.
                {isSuperAdmin && dealerships.find((d) => d.id === inviteDealershipId) && (
                  <span className="block mt-1 text-primary">
                    Inviting to: <strong>{dealerships.find((d) => d.id === inviteDealershipId)?.name}</strong>
                  </span>
                )}
              </p>
              <Button variant="ghost" size="sm" className="mt-1 -ml-2" onClick={() => setShowInviteForm(false)}>Close</Button>
              </>)}

              {invitations.length > 0 && (
                <div className="mt-4">
                  <Label className="text-xs text-muted-foreground mb-2 block">Recent Invitations</Label>
                  <div className="space-y-2">
                    {visibleInvitations.map((inv) => (
                      <div key={inv.id} className="flex items-center justify-between text-sm p-2 rounded-lg bg-muted/30">
                        <span className="truncate">{inv.email}</span>
                        <div className="flex items-center gap-2">
                          {inv.status !== "accepted" && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => {
                                  navigator.clipboard.writeText(AUTH_EMAIL_REDIRECT);
                                  toast.success(`Signup link copied — share with ${inv.email}`);
                                }}
                                title="Copy signup link"
                              >
                                Copy link
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                disabled={resendingId === inv.id}
                                onClick={() => handleResendInvite(inv)}
                              >
                                {resendingId === inv.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <><RefreshCw className="w-3 h-3 mr-1" /> Resend</>
                                )}
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0 text-destructive hover:text-destructive"
                                onClick={() => handleCancelInvite(inv.email)}
                                title="Cancel invitation"
                              >
                                <X className="w-3 h-3" />
                              </Button>
                            </>
                          )}

                          <Badge variant={inv.status === "accepted" ? "default" : "secondary"} className="text-xs">
                            {inv.status === "accepted" ? (
                              <><Check className="w-3 h-3 mr-1" /> Joined</>
                            ) : inv.status === "sent" ? (
                              <><Mail className="w-3 h-3 mr-1" /> Sent</>
                            ) : (
                              inv.status
                            )}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                  {invitations.length > 5 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="mt-1 -ml-2 h-7 px-2 text-xs"
                      onClick={() => setShowAllInvitations((open) => !open)}
                    >
                      {showAllInvitations ? "Show fewer" : `Show all (${invitations.length})`}
                    </Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Stats Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4 mb-6 md:mb-8">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 md:pb-2 p-3 md:p-6">
                <CardTitle className="text-xs md:text-sm font-medium">Total Users</CardTitle>
                <Users className="h-3 w-3 md:h-4 md:w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
                <div className="text-xl md:text-2xl font-bold">{stats.totalUsers}</div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 md:pb-2 p-3 md:p-6">
                <CardTitle className="text-xs md:text-sm font-medium">Active</CardTitle>
                <Activity className="h-3 w-3 md:h-4 md:w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
                <div className="text-xl md:text-2xl font-bold text-green-600">{stats.activeThisWeek}</div>
                <p className="text-[10px] md:text-xs text-muted-foreground">
                  {stats.totalUsers > 0 ? Math.round((stats.activeThisWeek / stats.totalUsers) * 100) : 0}% of team
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 md:pb-2 p-3 md:p-6">
                <CardTitle className="text-xs md:text-sm font-medium">Sessions</CardTitle>
                <Clock className="h-3 w-3 md:h-4 md:w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
                <div className="text-xl md:text-2xl font-bold">{stats.totalSessions}</div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1 md:pb-2 p-3 md:p-6">
                <CardTitle className="text-xs md:text-sm font-medium">Avg Score</CardTitle>
                <TrendingUp className="h-3 w-3 md:h-4 md:w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent className="p-3 pt-0 md:p-6 md:pt-0">
                <div className="text-xl md:text-2xl font-bold">{stats.avgTeamScore}%</div>
              </CardContent>
            </Card>
          </div>

          {/* User Tables/Cards */}
          <Tabs defaultValue="all" className="space-y-4">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <TabsList className="w-full md:w-auto h-auto grid grid-cols-3 md:flex">
                <TabsTrigger value="all" className="text-xs md:text-sm">
                  All ({users.length})
                </TabsTrigger>
                <TabsTrigger value="active" className="text-xs md:text-sm">
                  Active ({activeUsers.length})
                </TabsTrigger>
                <TabsTrigger value="inactive" className="text-xs md:text-sm text-destructive">
                  Attention ({inactiveUsers.length})
                </TabsTrigger>
                <TabsTrigger value="progress" className="text-xs md:text-sm">
                  <GraduationCap className="w-3 h-3 mr-1" /> Progress
                </TabsTrigger>
                <TabsTrigger value="assignments" className="text-xs md:text-sm">
                  <ClipboardList className="w-3 h-3 mr-1" /> Assign
                </TabsTrigger>
                <TabsTrigger value="insights" className="text-xs md:text-sm">
                  <BarChart3 className="w-3 h-3 mr-1" /> Insights
                </TabsTrigger>
              </TabsList>
              <Button
                variant="outline"
                size="sm"
                className="self-end md:self-auto"
                onClick={() => {
                  const rows = users.map((u) => ({
                    Name: u.full_name,
                    Email: u.email,
                    "Total Sessions": u.total_sessions,
                    "Avg Score": u.avg_score,
                    "Last Active": u.last_active_at ? new Date(u.last_active_at).toLocaleDateString() : "Never",
                    "Last Session": u.last_session_date ? new Date(u.last_session_date).toLocaleDateString() : "Never",
                  }));
                  downloadCsv(rows, `team-report-${new Date().toISOString().slice(0, 10)}.csv`);
                  toast.success("Team report downloaded");
                }}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" /> Export CSV
              </Button>
            </div>

            <TabsContent value="all">
              <UserList 
                users={users} 
                getActivityStatus={getActivityStatus} 
                getScoreBadge={getScoreBadge}
                isMobile={isMobile}
                onSelectUser={(userId, name) => setSelectedUser({ userId, name })}
                onRemoveUser={handleRemoveUser}
                currentUserId={user?.id}
              />
            </TabsContent>

            <TabsContent value="active">
              <UserList 
                users={activeUsers} 
                emptyMessage="No activity in the past seven days. A little practice is a great way to get started."
                getActivityStatus={getActivityStatus} 
                getScoreBadge={getScoreBadge}
                isMobile={isMobile}
                onSelectUser={(userId, name) => setSelectedUser({ userId, name })}
                onRemoveUser={handleRemoveUser}
                currentUserId={user?.id}
              />
            </TabsContent>

            <TabsContent value="inactive">
              <Card>
                <CardHeader className="p-4 md:p-6">
                  <CardTitle className="flex items-center gap-2 text-base md:text-lg">
                    <AlertTriangle className="w-4 h-4 md:w-5 md:h-5 text-yellow-500" />
                    Users Needing Attention
                  </CardTitle>
                  <CardDescription className="text-xs md:text-sm">
                    These users haven't practiced recently
                  </CardDescription>
                </CardHeader>
                <CardContent className="p-4 pt-0 md:p-6 md:pt-0">
                  <UserList 
                    users={inactiveUsers} 
                    emptyMessage="Everyone has been active in the past seven days. Nice work, team!"
                    getActivityStatus={getActivityStatus} 
                    getScoreBadge={getScoreBadge}
                    isMobile={isMobile}
                    onSelectUser={(userId, name) => setSelectedUser({ userId, name })}
                    onRemoveUser={handleRemoveUser}
                    currentUserId={user?.id}
                  />
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="progress">
              <TeamProgressDashboard userIds={progress.userIds} notSignedInCount={progress.notSignedInCount} />
            </TabsContent>

            <TabsContent value="assignments">
              <CourseAssignmentsPanel
                dealershipId={scopeDealershipId}
                members={users
                  .filter((u) => u.dealership_id === scopeDealershipId)
                  .map((u) => ({ user_id: u.user_id, full_name: u.full_name, email: u.email }))}
              />
            </TabsContent>

            <TabsContent value="insights">
              <TeamInsights sessions={teamSessions} users={users} />
            </TabsContent>
          </Tabs>
          </>)}
        </div>
      </AppLayout>
    </AuthGuard>
  );
}

// Team Insights Component
interface TeamInsightsProps {
  sessions: Array<{
    user_id: string;
    score: number;
    rapport_score: number;
    info_gathering_score: number;
    needs_identification_score: number;
    cna_completion_score: number;
    completed_at: string;
  }>;
  users: UserEngagement[];
}

function TeamInsights({ sessions, users }: TeamInsightsProps) {
  if (sessions.length === 0) {
    return (
      <div className="text-center py-12 text-muted-foreground">
        <BarChart3 className="w-12 h-12 mx-auto mb-4 opacity-50" />
        <p>No completed sessions yet. Insights will appear once team members complete training.</p>
      </div>
    );
  }

  const avg = (arr: number[]) => arr.length > 0 ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;

  const teamAvgs = {
    rapport: avg(sessions.map((s) => s.rapport_score)),
    infoGathering: avg(sessions.map((s) => s.info_gathering_score)),
    needsId: avg(sessions.map((s) => s.needs_identification_score)),
    cnaCompletion: avg(sessions.map((s) => s.cna_completion_score)),
  };

  const categories = [
    { label: "Rapport Building", value: teamAvgs.rapport, icon: "🤝" },
    { label: "Info Gathering", value: teamAvgs.infoGathering, icon: "🔍" },
    { label: "Needs Identification", value: teamAvgs.needsId, icon: "🎯" },
    { label: "CNA Completion", value: teamAvgs.cnaCompletion, icon: "📋" },
  ];

  // Find weakest area
  const weakest = categories.reduce((min, cat) => cat.value < min.value ? cat : min, categories[0]);

  // Top performers (sorted by avg score)
  const topPerformers = [...users]
    .filter((u) => u.avg_score > 0 && u.total_sessions >= 2)
    .sort((a, b) => b.avg_score - a.avg_score)
    .slice(0, 5);

  // Most improved: users with 3+ sessions where recent scores > older scores
  const getScoreColor = (score: number) => {
    if (score >= 90) return "text-score-excellent";
    if (score >= 75) return "text-score-good";
    if (score >= 60) return "text-score-needs-work";
    return "text-score-practice";
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
      {/* Category Breakdown */}
      <Card>
        <CardHeader className="p-4 md:p-6 pb-2">
          <CardTitle className="text-base md:text-lg">Team Score Breakdown</CardTitle>
          <CardDescription className="text-xs md:text-sm">
            Average scores across all {sessions.length} completed sessions
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 md:p-6 pt-2 space-y-4">
          {categories.map((cat) => (
            <div key={cat.label}>
              <div className="flex items-center justify-between text-sm mb-1">
                <span className="flex items-center gap-2">
                  <span>{cat.icon}</span>
                  <span className="text-muted-foreground">{cat.label}</span>
                </span>
                <span className={cn("font-bold", getScoreColor(cat.value))}>
                  {cat.value}%
                </span>
              </div>
              <Progress value={cat.value} className="h-2" />
            </div>
          ))}
          <div className="mt-4 p-3 rounded-lg bg-warning/10 border border-warning/20">
            <p className="text-sm">
              <span className="font-medium text-warning">Focus area:</span>{" "}
              <span className="text-muted-foreground">
                {weakest.icon} {weakest.label} ({weakest.value}%) is the team's weakest category
              </span>
            </p>
          </div>
        </CardContent>
      </Card>

      {/* Top Performers */}
      <Card>
        <CardHeader className="p-4 md:p-6 pb-2">
          <CardTitle className="text-base md:text-lg flex items-center gap-2">
            🏆 Top Performers
          </CardTitle>
          <CardDescription className="text-xs md:text-sm">
            Team members with highest average scores (2+ sessions)
          </CardDescription>
        </CardHeader>
        <CardContent className="p-4 md:p-6 pt-2">
          {topPerformers.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-4">
              Need more sessions to determine top performers
            </p>
          ) : (
            <div className="space-y-3">
              {topPerformers.map((user, i) => (
                <div key={user.id} className="flex items-center gap-3">
                  <span className="text-lg font-bold text-muted-foreground w-6">{i + 1}</span>
                  <Avatar className="h-8 w-8">
                    <AvatarFallback className="text-xs">
                      {user.full_name.split(" ").map((n) => n[0]).join("").toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{user.full_name}</p>
                    <p className="text-xs text-muted-foreground">{user.total_sessions} sessions</p>
                  </div>
                  <span className={cn("text-lg font-bold", getScoreColor(user.avg_score))}>
                    {user.avg_score}%
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface UserListProps {
  emptyMessage?: string;
  users: UserEngagement[];
  getActivityStatus: (lastActive: string | null) => { label: string; variant: "default" | "secondary" | "destructive" | "outline" };
  getScoreBadge: (score: number) => { color: string };
  isMobile: boolean;
  onSelectUser?: (userId: string, name: string) => void;
  onRemoveUser?: (email: string, name: string) => void;
  currentUserId?: string;
}

function maskEmail(email: string): string {
  if (!email || !email.includes("@")) return "***@***.***";
  const [user, domain] = email.split("@");
  const maskedUser = user.length > 2 ? `${user.substring(0, 2)}${"*".repeat(Math.min(user.length - 2, 5))}` : user;
  return `${maskedUser}@${domain}`;
}

function UserList({ users, getActivityStatus, getScoreBadge, isMobile, onSelectUser, onRemoveUser, currentUserId, emptyMessage = "No team members yet. Invite someone to get started." }: UserListProps) {
  if (users.length === 0) {
    return (
      <div className="text-center py-8 text-muted-foreground text-sm">
        {emptyMessage}
      </div>
    );
  }

  // Mobile: Card-based layout
  if (isMobile) {
    return (
      <div className="space-y-3">
        {users.map((user) => {
          const status = getActivityStatus(user.last_active_at);
          const scoreBadge = getScoreBadge(user.avg_score);
          
          return (
            <Card key={user.id} className="p-4 cursor-pointer hover:bg-muted/50 transition-colors" onClick={() => onSelectUser?.(user.user_id, user.full_name)}>
              <div className="flex items-start gap-3">
                <Avatar className="h-10 w-10 shrink-0">
                  <AvatarFallback className="text-xs">
                    {user.full_name.split(" ").map((n) => n[0]).join("").toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm truncate">{user.full_name}</span>
                    <Badge variant={status.variant} className="text-[10px] px-1.5 py-0">
                      {status.label}
                    </Badge>
                    {onRemoveUser && user.user_id !== currentUserId && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 ml-auto text-destructive hover:text-destructive"
                        onClick={(e) => { e.stopPropagation(); onRemoveUser(user.email, user.full_name); }}
                        title="Remove user"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground truncate">{maskEmail(user.email)}</p>
                  
                  <div className="grid grid-cols-3 gap-2 mt-3">
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase">Sessions</p>
                      <p className="text-sm font-medium">{user.total_sessions}</p>
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase">Avg Score</p>
                      {user.avg_score > 0 ? (
                        <Badge variant="outline" className={`${scoreBadge.color} text-xs px-1.5`}>
                          {user.avg_score}%
                        </Badge>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </div>
                    <div>
                      <p className="text-[10px] text-muted-foreground uppercase">Last Active</p>
                      <p className="text-xs">
                        {user.last_active_at
                          ? formatDistanceToNow(new Date(user.last_active_at), { addSuffix: true }).replace(" ago", "")
                          : "Never"}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    );
  }

  // Desktop: Table layout
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>User</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Last Active</TableHead>
          <TableHead>Sessions</TableHead>
          <TableHead>Avg Score</TableHead>
          <TableHead>Last Practice</TableHead>
          <TableHead></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {users.map((user) => {
          const status = getActivityStatus(user.last_active_at);
          const scoreBadge = getScoreBadge(user.avg_score);
          
          return (
            <TableRow key={user.id} className="cursor-pointer hover:bg-muted/50" onClick={() => onSelectUser?.(user.user_id, user.full_name)}>
              <TableCell>
                <div className="flex items-center gap-3">
                  <Avatar className="h-8 w-8">
                    <AvatarFallback className="text-xs">
                      {user.full_name.split(" ").map((n) => n[0]).join("").toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="font-medium">{user.full_name}</div>
                    <div className="text-xs text-muted-foreground">{maskEmail(user.email)}</div>
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <Badge variant={status.variant}>{status.label}</Badge>
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {user.last_active_at
                  ? formatDistanceToNow(new Date(user.last_active_at), { addSuffix: true })
                  : "Never"}
              </TableCell>
              <TableCell>{user.total_sessions}</TableCell>
              <TableCell>
                {user.avg_score > 0 ? (
                  <Badge variant="outline" className={scoreBadge.color}>
                    {user.avg_score}%
                  </Badge>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </TableCell>
              <TableCell className="text-sm text-muted-foreground">
                {user.last_session_date
                  ? formatDistanceToNow(new Date(user.last_session_date), { addSuffix: true })
                  : "Never"}
              </TableCell>
              <TableCell className="text-right">
                {onRemoveUser && user.user_id !== currentUserId && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                    onClick={(e) => { e.stopPropagation(); onRemoveUser(user.email, user.full_name); }}
                    title="Remove user"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
