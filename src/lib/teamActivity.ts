const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export function isActiveInLastWeek(lastActive: string | null, now = Date.now()): boolean {
  if (!lastActive) return false;
  const elapsed = now - Date.parse(lastActive);
  return Number.isFinite(elapsed) && elapsed >= 0 && elapsed <= WEEK_MS;
}
export function getActivityStatus(lastActive: string | null, now = Date.now()) {
  if (!lastActive || !Number.isFinite(Date.parse(lastActive))) return { label: "Never active", variant: "destructive" as const };
  if (isActiveInLastWeek(lastActive, now)) return { label: "Active", variant: "default" as const };
  return { label: "Needs attention", variant: "outline" as const };
}
/**
 * Last active = the later of the last sign-in and the most recent completed practice session.
 * Someone who has never signed in has no last-active time, whatever else is recorded.
 */
export function resolveLastActive(lastSignInAt: string | null | undefined, completedSessionTimes: (string | null | undefined)[] = []): string | null {
  const signIn = lastSignInAt ? Date.parse(lastSignInAt) : NaN;
  if (!Number.isFinite(signIn)) return null;
  const latest = completedSessionTimes.reduce((max, t) => {
    const ms = t ? Date.parse(t) : NaN;
    return Number.isFinite(ms) && ms > max ? ms : max;
  }, signIn);
  return new Date(latest).toISOString();
}
/** Progress counts people who have signed in at least once, leaving out super admins. */
export function progressPopulation<U extends { user_id: string; has_signed_in: boolean; is_super_admin: boolean }>(users: U[]) {
  const eligible = users.filter((u) => !u.is_super_admin);
  const counted = eligible.filter((u) => u.has_signed_in);
  return { userIds: counted.map((u) => u.user_id), countedCount: counted.length, notSignedInCount: eligible.length - counted.length };
}
