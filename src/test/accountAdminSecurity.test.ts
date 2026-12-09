import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import ts from "typescript";

type Row = Record<string, string | null>;
interface World {
  caller: string | null;
  users: { id: string; email: string }[];
  roles: { user_id: string; role: string }[];
  profiles: { user_id: string; dealership_id: string | null }[];
  invitations: { id: string; email: string; dealership_id: string | null }[];
}

/** Minimal in-memory stand-in for the backend client the function uses. */
function fakeClient(world: World) {
  const tables: Record<string, Row[]> = {
    user_roles: world.roles, profiles: world.profiles, invitations: world.invitations,
  };
  const from = (table: string) => {
    const filters: [string, string | null][] = [];
    let remove = false;
    const matches = () => tables[table].filter((row) => filters.every(([k, v]) => row[k] === v));
    const run = () => {
      const rows = matches();
      if (remove) tables[table].splice(0, tables[table].length, ...tables[table].filter((row) => !rows.includes(row)));
      return { data: rows, error: null };
    };
    const query = {
      select: () => query,
      delete: () => { remove = true; return query; },
      eq: (k: string, v: string | null) => { filters.push([k, v]); return query; },
      maybeSingle: async () => ({ data: matches()[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return query;
  };
  return {
    from,
    auth: {
      getUser: async () => ({ data: { user: world.caller ? { id: world.caller } : null } }),
      admin: {
        // Pages the way the real service does: an unpaged call sees only the first 50 accounts.
        listUsers: async (opts?: { page?: number; perPage?: number }) => {
          const perPage = opts?.perPage ?? 50;
          const start = ((opts?.page ?? 1) - 1) * perPage;
          return { data: { users: world.users.slice(start, start + perPage) }, error: null };
        },
        deleteUser: async (id: string) => {
          world.users.splice(0, world.users.length, ...world.users.filter((u) => u.id !== id));
          return { error: null };
        },
      },
    },
  };
}

const source = ts.transpileModule(
  readFileSync("supabase/functions/admin-delete-user/index.ts", "utf8").replace(/^import .*;\r?\n/gm, ""),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

async function call(world: World, email: unknown = "target@example.com") {
  let handler: ((req: Request) => Promise<Response>) | undefined;
  new Script(source).runInContext(createContext({
    exports: {}, Response, console: { error: () => undefined }, corsHeaders: {},
    Deno: { env: { get: () => "mock" }, serve: (cb: (req: Request) => Promise<Response>) => { handler = cb; } },
    createClient: () => fakeClient(world),
  }));
  if (!handler) throw new Error("Missing handler");
  const response = await handler(new Request("http://localhost", {
    method: "POST", headers: { authorization: "Bearer mock" }, body: JSON.stringify({ email }),
  }));
  return { status: response.status, body: await response.json() };
}

const world = (overrides: Partial<World> = {}): World => ({
  caller: "manager-a",
  users: [{ id: "manager-a", email: "manager@a.com" }, { id: "target", email: "target@example.com" }],
  roles: [{ user_id: "manager-a", role: "manager" }, { user_id: "target", role: "salesperson" }],
  profiles: [{ user_id: "manager-a", dealership_id: "A" }, { user_id: "target", dealership_id: "A" }],
  invitations: [{ id: "i1", email: "target@example.com", dealership_id: "A" }],
  ...overrides,
});
const hasTarget = (w: World) => w.users.some((u) => u.id === "target");

describe("admin-create-user", () => {
  it("no longer exists and nothing calls it", () => {
    expect(existsSync("supabase/functions/admin-create-user")).toBe(false);
    expect(readFileSync("supabase/config.toml", "utf8")).not.toContain("admin-create-user");
    expect(readFileSync("src/pages/Team.tsx", "utf8")).not.toContain("admin-create-user");
  });
});

describe("admin-delete-user", () => {
  it("lets a manager remove a salesperson in their own dealership", async () => {
    const w = world();
    const result = await call(w);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ success: true, deleted: true });
    expect(hasTarget(w)).toBe(false);
    expect(w.invitations).toHaveLength(0);
  });

  it("refuses salespeople and signed-out callers", async () => {
    const w = world({ roles: [{ user_id: "manager-a", role: "salesperson" }] });
    expect((await call(w)).status).toBe(403);
    const signedOut = world({ caller: null });
    expect((await call(signedOut)).status).toBe(401);
    expect(hasTarget(w) && hasTarget(signedOut)).toBe(true);
  });

  it("refuses a manager removing an account in another dealership", async () => {
    const w = world({ profiles: [{ user_id: "manager-a", dealership_id: "A" }, { user_id: "target", dealership_id: "B" }] });
    expect((await call(w)).status).toBe(403);
    expect(hasTarget(w)).toBe(true);
    expect(w.invitations).toHaveLength(1);
  });

  it("refuses a manager removing an account with no dealership", async () => {
    const w = world({ profiles: [{ user_id: "manager-a", dealership_id: "A" }] });
    expect((await call(w)).status).toBe(403);
    expect(hasTarget(w)).toBe(true);
  });

  it("refuses a manager removing a Super Admin, even in the same dealership", async () => {
    const w = world({ roles: [{ user_id: "manager-a", role: "manager" }, { user_id: "target", role: "super_admin" }] });
    expect((await call(w)).status).toBe(403);
    expect(hasTarget(w)).toBe(true);
  });

  it("never lets anyone remove their own account", async () => {
    const w = world({ roles: [{ user_id: "manager-a", role: "super_admin" }] });
    expect((await call(w, "Manager@A.com")).status).toBe(400);
    expect(w.users).toHaveLength(2);
  });

  it("lets a Super Admin remove accounts in any dealership, including Super Admins", async () => {
    const w = world({
      roles: [{ user_id: "manager-a", role: "super_admin" }, { user_id: "target", role: "super_admin" }],
      profiles: [{ user_id: "manager-a", dealership_id: null }, { user_id: "target", dealership_id: "B" }],
    });
    expect((await call(w)).status).toBe(200);
    expect(hasTarget(w)).toBe(false);
  });

  it("finds accounts beyond the first 50 and beyond one full page of accounts", async () => {
    for (const count of [60, 1005]) {
      const fillers = Array.from({ length: count }, (_, i) => ({ id: `filler-${i}`, email: `filler${i}@a.com` }));
      const w = world({ users: [{ id: "manager-a", email: "manager@a.com" }, ...fillers, { id: "target", email: "target@example.com" }] });
      const result = await call(w);
      expect(result.body, String(count)).toMatchObject({ success: true, deleted: true });
      expect(hasTarget(w)).toBe(false);
    }
  });

  it("only cancels a manager's own dealership invitations", async () => {
    const other = world({ users: [{ id: "manager-a", email: "manager@a.com" }], invitations: [{ id: "i1", email: "target@example.com", dealership_id: "B" }] });
    expect((await call(other)).status).toBe(404);
    expect(other.invitations).toHaveLength(1);

    const own = world({ users: [{ id: "manager-a", email: "manager@a.com" }] });
    expect((await call(own)).body).toMatchObject({ success: true, deleted: false, invitationsRemoved: 1 });
    expect(own.invitations).toHaveLength(0);
  });

  it("reports an error when no account and no invitation match", async () => {
    const w = world({ users: [{ id: "manager-a", email: "manager@a.com" }], invitations: [] });
    const result = await call(w, "nobody@example.com");
    expect(result.status).toBe(404);
    expect(result.body.error).toBe("No account or invitation was found for that email.");
  });

  it("rejects a missing or malformed email", async () => {
    expect((await call(world(), "")).status).toBe(400);
    expect((await call(world(), { $ne: null })).status).toBe(400);
  });
});
