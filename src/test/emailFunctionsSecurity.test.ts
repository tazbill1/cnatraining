import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import ts from "typescript";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
interface Sent { templateName: string; recipientEmail: string; templateData: Record<string, unknown> }

const SITE = "https://automotivesalespro.com";
const DAY = 86400000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

/** Minimal in-memory stand-in for the backend client both functions use. */
function fakeClient(tables: Tables, caller: string | null) {
  const from = (table: string) => {
    const tests: ((row: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const rows = () => (tables[table] ?? []).filter((row) => tests.every((t) => t(row)));
    const run = () => {
      const found = rows();
      if (patch) found.forEach((row) => Object.assign(row, patch));
      return { data: found, error: null };
    };
    const add = (t: (row: Row) => boolean) => { tests.push(t); return query; };
    const query = {
      select: () => query,
      order: () => query,
      limit: () => query,
      update: (values: Row) => { patch = values; return query; },
      eq: (k: string, v: unknown) => add((r) => r[k] === v),
      neq: (k: string, v: unknown) => add((r) => r[k] !== v),
      in: (k: string, v: unknown[]) => add((r) => v.includes(r[k])),
      lt: (k: string, v: string) => add((r) => String(r[k]) < v),
      gte: (k: string, v: string) => add((r) => r[k] != null && String(r[k]) >= v),
      lte: (k: string, v: string) => add((r) => r[k] != null && String(r[k]) <= v),
      is: (k: string, v: unknown) => add((r) => (r[k] ?? null) === v),
      not: (k: string, _op: string, v: unknown) => add((r) => (r[k] ?? null) !== v),
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return query;
  };
  return { from, auth: { getUser: async () => ({ data: { user: caller ? { id: caller } : null }, error: null }) } };
}

function load(name: string) {
  return ts.transpileModule(
    readFileSync(`supabase/functions/${name}/index.ts`, "utf8").replace(/^import .*\r?\n/gm, ""),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText;
}

async function run(name: string, tables: Tables, opts: { caller?: string | null; cron?: boolean; body?: unknown }) {
  const sent: Sent[] = [];
  let handler: ((req: Request) => Promise<Response>) | undefined;
  const quiet = () => undefined;
  new Script(load(name)).runInContext(createContext({
    exports: {}, Response, corsHeaders: {}, console: { error: quiet, warn: quiet, log: quiet },
    Deno: { env: { get: () => "mock" }, serve: (cb: (req: Request) => Promise<Response>) => { handler = cb; } },
    createClient: () => fakeClient(tables, opts.caller ?? null),
    authenticateCronRequest: () => (opts.cron ? null : new Response("Unauthorized", { status: 401 })),
    sendAppEmail: async (p: Sent) => { sent.push(p); return true; },
    sendCourseAssignmentEmail: async () => false,
    sendGameAssignmentEmail: async () => false,
  }));
  if (!handler) throw new Error("Missing handler");
  const response = await handler(new Request("http://localhost", {
    method: "POST", headers: { authorization: "Bearer mock" }, body: JSON.stringify(opts.body ?? {}),
  }));
  return { status: response.status, body: await response.json(), sent };
}

describe("send-scheduled-emails", () => {
  const tables = (): Tables => ({
    dealerships: [{ id: "A", name: "Dealer A" }],
    profiles: [
      { user_id: "mgr", full_name: "Mia Manager", email: "mgr@a.com", dealership_id: "A" },
      { user_id: "boss", full_name: "Sam Super", email: "boss@a.com", dealership_id: "A" },
      { user_id: "done", full_name: "Dana Done", email: "done@a.com", dealership_id: "A" },
      { user_id: "stuck", full_name: "Stu Stuck", email: "stuck@a.com", dealership_id: "A" },
    ],
    user_roles: [
      { user_id: "mgr", role: "manager" }, { user_id: "boss", role: "super_admin" },
      { user_id: "done", role: "salesperson" }, { user_id: "stuck", role: "salesperson" },
    ],
    dealership_modules: [{ id: "m1", title: "Course One", is_active: true }],
    module_section_progress: [
      { user_id: "done", module_id: "m1", updated_at: daysAgo(10) },
      { user_id: "stuck", module_id: "m1", updated_at: daysAgo(10) },
    ],
    // Completions are stored with the 'dealership-' prefix (see complete-module).
    module_completions: [{ user_id: "done", module_id: "dealership-m1", completed_at: daysAgo(9) }],
    email_send_log: [], training_sessions: [], drill_scores: [], course_assignments: [], game_assignments: [],
  });
  const of = (sent: Sent[], template: string) => sent.filter((s) => s.templateName === template);

  it("runs for the managed daily schedule", async () => {
    const result = await run("send-scheduled-emails", tables(), { cron: true });
    expect(result.status).toBe(200);
  });

  it("rejects any other bearer, signed-out callers and non-Super-Admins without emailing", async () => {
    for (const caller of [null, "mgr", "stuck"]) {
      const result = await run("send-scheduled-emails", tables(), { caller, body: { forceDigest: true, forceNudges: true } });
      expect(result.status).toBe(401);
      expect(result.sent).toHaveLength(0);
    }
    expect(readFileSync("supabase/functions/send-scheduled-emails/index.ts", "utf8")).not.toContain("bearer === supabaseServiceKey");
  });

  it("still lets a signed-in Super Admin run it by hand", async () => {
    expect((await run("send-scheduled-emails", tables(), { caller: "boss" })).status).toBe(200);
  });

  it("sends the weekly digest to dealership managers and Super Admins, not salespeople", async () => {
    const { sent } = await run("send-scheduled-emails", tables(), { cron: true, body: { forceDigest: true } });
    expect(of(sent, "manager-weekly-digest").map((s) => s.recipientEmail).sort()).toEqual(["boss@a.com", "mgr@a.com"]);
  });

  it("does not nudge someone who already finished the course", async () => {
    const { sent } = await run("send-scheduled-emails", tables(), { cron: true });
    expect(of(sent, "learning-nudge").map((s) => s.recipientEmail)).toEqual(["stuck@a.com"]);
  });

  it("links the nudge to the course page", async () => {
    const { sent } = await run("send-scheduled-emails", tables(), { cron: true });
    expect(of(sent, "learning-nudge")[0].templateData.moduleUrl).toBe(`${SITE}/learn/dealership/m1`);
  });
});

describe("notify-new-module", () => {
  const tables = (role: string, dealership: string | null): Tables => ({
    user_roles: [{ user_id: "caller", role }],
    profiles: [
      { user_id: "caller", email: "caller@a.com", dealership_id: dealership },
      { user_id: "rep", email: "rep@a.com", dealership_id: "A" },
    ],
    dealerships: [{ id: "A", name: "Dealer A" }],
    dealership_modules: [{ id: "m1", dealership_id: "A", title: "Course One", description: "", is_active: true, announced_at: null }],
    invitations: [{ email: "invited@a.com", status: "sent", dealership_id: "A" }],
  });
  const body = { dealershipId: "A", siteUrl: "https://evil.example" };

  it("refuses a salesperson in the same dealership", async () => {
    const t = tables("salesperson", "A");
    const result = await run("notify-new-module", t, { caller: "caller", body });
    expect(result.status).toBe(403);
    expect(result.sent).toHaveLength(0);
    expect(t.dealership_modules[0].announced_at).toBeNull();
  });

  it("refuses a manager from another dealership or with no dealership", async () => {
    for (const dealership of ["B", null]) {
      const result = await run("notify-new-module", tables("manager", dealership), { caller: "caller", body });
      expect(result.status).toBe(403);
      expect(result.sent).toHaveLength(0);
    }
  });

  it("refuses signed-out callers", async () => {
    expect((await run("notify-new-module", tables("manager", "A"), { caller: null, body })).status).toBe(401);
  });

  it("lets a manager email their own dealership and a Super Admin email any", async () => {
    for (const [role, dealership] of [["manager", "A"], ["super_admin", null]] as const) {
      const result = await run("notify-new-module", tables(role, dealership), { caller: "caller", body });
      expect(result.status).toBe(200);
      expect(result.sent.map((s) => s.recipientEmail).sort()).toEqual(
        dealership ? ["caller@a.com", "invited@a.com", "rep@a.com"] : ["invited@a.com", "rep@a.com"],
      );
    }
  });

  it("ignores a siteUrl in the request and always links to the real site", async () => {
    const { sent } = await run("notify-new-module", tables("manager", "A"), { caller: "caller", body });
    expect(sent.length).toBeGreaterThan(0);
    for (const email of sent) {
      expect(JSON.stringify(email.templateData)).not.toContain("evil.example");
      expect(email.templateData.siteUrl).toBe(SITE);
      expect(email.templateData.learnUrl).toBe(`${SITE}/learn`);
      expect((email.templateData.modules as { url: string }[])[0].url).toBe(`${SITE}/learn/dealership/m1`);
    }
    expect(readFileSync("src/components/admin/ContentTab.tsx", "utf8")).not.toMatch(/notify-new-module[\s\S]{0,200}siteUrl/);
    expect(readFileSync("supabase/functions/notify-new-module/index.ts", "utf8")).not.toContain("body.siteUrl");
  });
});
