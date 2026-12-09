// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = "drizzle/migrations";
const read = (path: string) => readFileSync(path, "utf8");
const migrationFile = readdirSync(MIGRATIONS).find((f) => f.endsWith("_close_invitation_role_escalation.sql"))!;
const migration = read(`${MIGRATIONS}/${migrationFile}`);

const SUPER = "00000000-0000-0000-0000-00000000000a";
const MANAGER = "00000000-0000-0000-0000-00000000000b";
const REP = "00000000-0000-0000-0000-00000000000c";
const DEALER_A = "00000000-0000-0000-0000-0000000000a1";
const DEALER_B = "00000000-0000-0000-0000-0000000000b1";

/** The live schema before the migration, reduced to what the invitation rules touch. */
const BEFORE = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
CREATE TYPE public.app_role AS ENUM ('salesperson', 'manager', 'super_admin');
CREATE TABLE public.user_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, role public.app_role NOT NULL, UNIQUE (user_id, role));
CREATE TABLE public.profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, full_name text NOT NULL, email text NOT NULL, dealership_id uuid);
CREATE TABLE public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, invited_by uuid NOT NULL, status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(), used_at timestamptz, dealership_id uuid, role public.app_role NOT NULL DEFAULT 'salesperson',
  first_name text, last_name text);
CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
  AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
CREATE FUNCTION public.get_user_dealership_id(_user_id uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
  AS $$ SELECT dealership_id FROM public.profiles WHERE user_id = _user_id LIMIT 1 $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invitations TO authenticated;
GRANT ALL ON public.invitations TO service_role;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Deny anonymous access to invitations" ON public.invitations FOR ALL TO anon USING (false) WITH CHECK (false);
CREATE POLICY "Managers can delete dealership invitations" ON public.invitations FOR DELETE TO authenticated
  USING (has_role(auth.uid(), 'manager') AND dealership_id = get_user_dealership_id(auth.uid()));
CREATE POLICY "Managers can insert dealership invitations" ON public.invitations FOR INSERT TO authenticated
  WITH CHECK (has_role(auth.uid(), 'manager') AND dealership_id = get_user_dealership_id(auth.uid()) AND invited_by = auth.uid());
CREATE POLICY "Managers can update dealership invitations" ON public.invitations FOR UPDATE TO authenticated
  USING (has_role(auth.uid(), 'manager') AND dealership_id = get_user_dealership_id(auth.uid()))
  WITH CHECK (has_role(auth.uid(), 'manager') AND dealership_id = get_user_dealership_id(auth.uid()));
CREATE POLICY "Managers can view dealership invitations" ON public.invitations FOR SELECT TO authenticated
  USING (has_role(auth.uid(), 'manager') AND dealership_id = get_user_dealership_id(auth.uid()));
CREATE POLICY "Super admins can manage invitations" ON public.invitations FOR ALL TO authenticated
  USING (has_role(auth.uid(), 'super_admin')) WITH CHECK (has_role(auth.uid(), 'super_admin'));
INSERT INTO public.user_roles (user_id, role) VALUES ('${SUPER}', 'super_admin'), ('${MANAGER}', 'manager'), ('${REP}', 'salesperson');
INSERT INTO public.profiles (user_id, full_name, email, dealership_id) VALUES
  ('${SUPER}', 'Sue Super', 'super@example.com', NULL), ('${MANAGER}', 'Mia Manager', 'manager@example.com', '${DEALER_A}'),
  ('${REP}', 'Rex Rep', 'rep@example.com', '${DEALER_A}');
`;

let db: PGlite;
const as = async <T>(uid: string, sql: string) => {
  await db.exec(`SET test.uid = '${uid}'; SET ROLE authenticated;`);
  try { return (await db.query<T>(sql)).rows; } finally { await db.exec("RESET ROLE;"); }
};
const invite = (email: string, role: string, invitedBy: string) =>
  db.exec(`INSERT INTO public.invitations (email, invited_by, role, dealership_id, first_name, last_name) VALUES ('${email}', '${invitedBy}', '${role}', '${DEALER_A}', 'New', 'Person');`);
const signUp = async (email: string) => {
  const { rows } = await db.query<{ id: string }>(`INSERT INTO auth.users (id, email) VALUES (gen_random_uuid(), '${email}') RETURNING id`);
  const roles = await db.query<{ role: string }>(`SELECT role FROM public.user_roles WHERE user_id = '${rows[0].id}'`);
  return roles.rows.map((r) => r.role);
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(BEFORE);
  await db.exec(migration);
  await db.exec("CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();");
}, 60_000);
afterAll(async () => { await db?.close(); });

describe("invitation policies after the migration", () => {
  it("removes both manager write policies and keeps the rest", async () => {
    const { rows } = await db.query<{ policyname: string }>("SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'invitations' ORDER BY policyname");
    expect(rows.map((r) => r.policyname)).toEqual([
      "Deny anonymous access to invitations",
      "Managers can delete dealership invitations",
      "Managers can view dealership invitations",
      "Super admins can manage invitations",
    ]);
  });

  it("no later migration brings a manager write policy back", () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f > migrationFile);
    for (const file of later) {
      expect(read(`${MIGRATIONS}/${file}`)).not.toMatch(/CREATE POLICY[^;]*ON public\.invitations[^;]*FOR (INSERT|UPDATE)/i);
    }
  });

  it("a manager cannot insert an invitation directly, even for their own dealership", async () => {
    await expect(as(MANAGER, `INSERT INTO public.invitations (email, invited_by, role, dealership_id) VALUES ('sneaky@example.com', '${MANAGER}', 'super_admin', '${DEALER_A}')`))
      .rejects.toThrow(/row-level security/);
    await expect(as(MANAGER, `INSERT INTO public.invitations (email, invited_by, role, dealership_id) VALUES ('plain@example.com', '${MANAGER}', 'salesperson', '${DEALER_A}')`))
      .rejects.toThrow(/row-level security/);
  });

  it("a manager cannot change an existing invitation's role or dealership", async () => {
    await invite("pending@example.com", "salesperson", SUPER);
    await as(MANAGER, `UPDATE public.invitations SET role = 'super_admin', dealership_id = '${DEALER_B}' WHERE email = 'pending@example.com'`);
    const { rows } = await db.query("SELECT role, dealership_id FROM public.invitations WHERE email = 'pending@example.com'");
    expect(rows).toEqual([{ role: "salesperson", dealership_id: DEALER_A }]);
  });

  it("a manager can still view and cancel their own dealership's invitations", async () => {
    await invite("cancel-me@example.com", "salesperson", SUPER);
    expect(await as(MANAGER, "SELECT email FROM public.invitations WHERE email = 'cancel-me@example.com'")).toHaveLength(1);
    await as(MANAGER, "DELETE FROM public.invitations WHERE email = 'cancel-me@example.com'");
    expect((await db.query("SELECT 1 FROM public.invitations WHERE email = 'cancel-me@example.com'")).rows).toHaveLength(0);
  });

  it("a super admin can still insert and update invitations", async () => {
    await as(SUPER, `INSERT INTO public.invitations (email, invited_by, role, dealership_id) VALUES ('by-super@example.com', '${SUPER}', 'manager', '${DEALER_A}')`);
    await as(SUPER, `UPDATE public.invitations SET dealership_id = '${DEALER_B}' WHERE email = 'by-super@example.com'`);
    const { rows } = await db.query("SELECT dealership_id FROM public.invitations WHERE email = 'by-super@example.com'");
    expect(rows).toEqual([{ dealership_id: DEALER_B }]);
  });
});

describe("handle_new_user role granting", () => {
  it("does not grant super_admin when the inviter is a manager", async () => {
    await invite("escalate@example.com", "super_admin", MANAGER);
    expect(await signUp("escalate@example.com")).toEqual(["salesperson"]);
  });

  it("does not grant super_admin or manager when the inviter is a salesperson or unknown", async () => {
    await invite("from-rep-sa@example.com", "super_admin", REP);
    await invite("from-rep-mgr@example.com", "manager", REP);
    await invite("from-nobody@example.com", "manager", "00000000-0000-0000-0000-0000000000ff");
    expect(await signUp("from-rep-sa@example.com")).toEqual(["salesperson"]);
    expect(await signUp("from-rep-mgr@example.com")).toEqual(["salesperson"]);
    expect(await signUp("from-nobody@example.com")).toEqual(["salesperson"]);
  });

  it("grants super_admin only when the inviter is currently a super admin", async () => {
    await invite("real-sa@example.com", "super_admin", SUPER);
    expect(await signUp("real-sa@example.com")).toEqual(["super_admin"]);
  });

  it("keeps manager when the inviter is a manager or a super admin", async () => {
    await invite("mgr-by-mgr@example.com", "manager", MANAGER);
    await invite("mgr-by-sa@example.com", "manager", SUPER);
    expect(await signUp("mgr-by-mgr@example.com")).toEqual(["manager"]);
    expect(await signUp("mgr-by-sa@example.com")).toEqual(["manager"]);
  });

  it("keeps the rest of signup as it was: invitation required, profile filled, invitation accepted", async () => {
    await expect(signUp("stranger@example.com")).rejects.toThrow(/Signup requires an invitation/);
    await invite("rep@new.example.com", "salesperson", MANAGER);
    expect(await signUp("rep@new.example.com")).toEqual(["salesperson"]);
    const profile = await db.query("SELECT full_name, dealership_id FROM public.profiles WHERE email = 'rep@new.example.com'");
    expect(profile.rows).toEqual([{ full_name: "New Person", dealership_id: DEALER_A }]);
    const inv = await db.query<{ status: string; used_at: unknown }>("SELECT status, used_at FROM public.invitations WHERE email = 'rep@new.example.com'");
    expect(inv.rows[0].status).toBe("accepted");
    expect(inv.rows[0].used_at).not.toBeNull();
  });
});

describe("invite buttons show the server's reason", () => {
  it.each(["src/pages/Team.tsx", "src/components/admin/DealershipDetail.tsx"])("%s reads send-invite failures through aiInvokeError", (file) => {
    const source = read(file);
    const calls = source.split('invoke("send-invite"').slice(1);
    expect(calls.length).toBeGreaterThan(0);
    for (const after of calls) expect(after.slice(0, 600)).toMatch(/if \(error\) throw await aiInvokeError\(error,/);
  });

  it("no screen writes invitations directly", () => {
    for (const file of ["src/pages/Team.tsx", "src/components/admin/DealershipDetail.tsx"]) {
      expect(read(file)).not.toMatch(/from\("invitations"\)\s*\.(insert|update|upsert)/);
    }
  });
});
