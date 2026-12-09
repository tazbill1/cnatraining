import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import ts from "typescript";
import { aiInvokeError } from "@/lib/aiErrors";
import {
  STALE_CHUNK_RELOAD_KEY, installStaleChunkReload, isStaleChunkError, reloadOnceForStaleChunk,
} from "@/lib/staleChunkReload";

type Row = Record<string, unknown>;
interface World {
  caller: string;
  users: { id: string; email: string }[];
  user_roles: Row[];
  profiles: Row[];
  invitations: Row[];
  emailed: string[];
}

/** Minimal in-memory stand-in for the backend client send-invite uses. */
function fakeClient(world: World) {
  const tables: Record<string, Row[]> = {
    user_roles: world.user_roles, profiles: world.profiles, invitations: world.invitations,
  };
  const from = (table: string) => {
    const filters: [string, unknown][] = [];
    let mode: "select" | "update" | "delete" = "select";
    let patch: Row = {};
    const matches = () => tables[table].filter((row) => filters.every(([k, v]) => row[k] === v));
    const run = () => {
      const rows = matches();
      if (mode === "update") rows.forEach((row) => Object.assign(row, patch));
      if (mode === "delete") tables[table].splice(0, tables[table].length, ...tables[table].filter((r) => !rows.includes(r)));
      return { data: rows, error: null };
    };
    const query = {
      select: () => query,
      update: (values: Row) => { mode = "update"; patch = values; return query; },
      delete: () => { mode = "delete"; return query; },
      insert: async (values: Row) => { tables[table].push({ id: `row-${tables[table].length + 1}`, status: "pending", ...values }); return { error: null }; },
      upsert: async (values: Row) => {
        if (!tables[table].some((r) => r.user_id === values.user_id && r.role === values.role)) tables[table].push(values);
        return { error: null };
      },
      eq: (k: string, v: unknown) => { filters.push([k, v]); return query; },
      maybeSingle: async () => ({ data: matches()[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return query;
  };
  return {
    from,
    auth: {
      getUser: async () => ({ data: { user: { id: world.caller } } }),
      admin: {
        inviteUserByEmail: async (email: string) => {
          if (world.users.some((u) => u.email === email)) return { error: { message: "A user with this email address has already been registered" } };
          world.emailed.push(email);
          return { error: null };
        },
        listUsers: async (opts?: { page?: number; perPage?: number }) => {
          const perPage = opts?.perPage ?? 50;
          const start = ((opts?.page ?? 1) - 1) * perPage;
          return { data: { users: world.users.slice(start, start + perPage) }, error: null };
        },
      },
    },
  };
}

const source = ts.transpileModule(
  readFileSync("supabase/functions/send-invite/index.ts", "utf8").replace(/^import .*;\r?\n/gm, ""),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

async function invite(world: World, body: Row) {
  let handler: ((req: Request) => Promise<Response>) | undefined;
  new Script(source).runInContext(createContext({
    exports: {}, Response, console: { error: () => undefined },
    Deno: { env: { get: () => "mock" }, serve: (cb: (req: Request) => Promise<Response>) => { handler = cb; } },
    createClient: () => fakeClient(world),
  }));
  if (!handler) throw new Error("Missing handler");
  const response = await handler(new Request("http://localhost", {
    method: "POST", headers: { authorization: "Bearer mock" }, body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() };
}

const pendingA = () => ({
  id: "inv-1", email: "rep@example.com", status: "sent", dealership_id: "dealer-a", role: "salesperson",
  first_name: "Ray", last_name: "Rep", invited_by: "manager-a",
});
const world = (overrides: Partial<World> = {}): World => ({
  caller: "manager-b",
  users: [],
  user_roles: [
    { user_id: "manager-a", role: "manager" }, { user_id: "manager-b", role: "manager" },
    { user_id: "boss", role: "super_admin" },
  ],
  profiles: [
    { user_id: "manager-a", dealership_id: "dealer-a" }, { user_id: "manager-b", dealership_id: "dealer-b" },
    { user_id: "boss", dealership_id: null },
  ],
  invitations: [pendingA()],
  emailed: [],
  ...overrides,
});
const request = { email: "rep@example.com", firstName: "New", lastName: "Name", role: "manager" };

describe("send-invite dealership ownership", () => {
  it("lets a manager re-invite someone their own dealership invited", async () => {
    const w = world({ caller: "manager-a" });
    const result = await invite(w, request);
    expect(result.status).toBe(200);
    expect(w.emailed).toEqual(["rep@example.com"]);
    expect(w.invitations[0]).toMatchObject({ dealership_id: "dealer-a", status: "sent", role: "manager" });
  });

  it("refuses a manager re-inviting another dealership's invitation and leaves the row unchanged", async () => {
    const w = world();
    const result = await invite(w, request);
    expect(result.status).toBe(403);
    expect(result.body.error).toBe("This person has already been invited by another dealership.");
    expect(w.emailed).toEqual([]);
    expect(w.invitations).toEqual([pendingA()]);
  });

  it("refuses the takeover even when the other dealership's person has already joined", async () => {
    const accepted = { ...pendingA(), status: "accepted" };
    const w = world({ invitations: [{ ...accepted }] });
    const result = await invite(w, request);
    expect(result.status).toBe(403);
    expect(w.invitations).toEqual([accepted]);
  });

  it("refuses a manager claiming an existing account from another dealership", async () => {
    const w = world({
      invitations: [],
      users: [{ id: "rep", email: "rep@example.com" }],
      user_roles: [{ user_id: "manager-b", role: "manager" }, { user_id: "rep", role: "salesperson" }],
      profiles: [{ user_id: "manager-b", dealership_id: "dealer-b" }, { user_id: "rep", dealership_id: "dealer-a" }],
    });
    const result = await invite(w, request);
    expect(result.status).toBe(403);
    expect(result.body.error).toBe("This person has already been invited by another dealership.");
    expect(w.profiles.find((p) => p.user_id === "rep")?.dealership_id).toBe("dealer-a");
    expect(w.user_roles.filter((r) => r.user_id === "rep")).toEqual([{ user_id: "rep", role: "salesperson" }]);
    expect(w.invitations).toEqual([]);
  });

  it("lets a super admin re-invite anywhere, including moving the invitation", async () => {
    const w = world({ caller: "boss" });
    const result = await invite(w, { ...request, dealershipId: "dealer-b" });
    expect(result.status).toBe(200);
    expect(w.emailed).toEqual(["rep@example.com"]);
    expect(w.invitations[0]).toMatchObject({ dealership_id: "dealer-b", status: "sent", role: "manager" });
  });

  it("never grants a role above manager, whatever the caller asks for", async () => {
    const w = world({ caller: "manager-a", invitations: [] });
    const result = await invite(w, { ...request, role: "super_admin" });
    expect(result.status).toBe(200);
    expect(w.invitations[0]).toMatchObject({ role: "salesperson", dealership_id: "dealer-a" });
  });

  it("filters every write to an existing invitation by dealership for managers", () => {
    const text = readFileSync("supabase/functions/send-invite/index.ts", "utf8");
    const writes = text.match(/from\("invitations"\)\s*\.(update|delete)\(/g) ?? [];
    const scoped = text.match(/ownRows\(\s*adminClient\s*\.from\("invitations"\)\s*\.(update|delete)\(/g) ?? [];
    expect(writes.length).toBe(3);
    expect(scoped.length).toBe(writes.length);
  });
});

describe("Team removal errors show the server's reason", () => {
  const httpError = (body: BodyInit | null, status = 403) =>
    Object.assign(new Error("Edge Function returned a non-2xx status code"), { context: new Response(body, { status }) });

  it("uses the error field from the response body", async () => {
    const reason = "Managers can only remove people in their own dealership";
    const error = await aiInvokeError(httpError(JSON.stringify({ error: reason })), "Failed to remove");
    expect(error.message).toBe(reason);
  });

  it("falls back to the generic text when there is no usable body", async () => {
    expect((await aiInvokeError(httpError(null, 500), "Failed to remove")).message).toBe("Failed to remove");
    expect((await aiInvokeError(new Error("network down"), "Failed to remove")).message).toBe("Failed to remove");
  });

  it("is wired into the Team removal and invite actions", () => {
    const team = readFileSync("src/pages/Team.tsx", "utf8");
    expect(team.match(/throw await aiInvokeError\(error,/g)?.length).toBe(4);
  });
});

describe("stale code chunk recovery", () => {
  beforeEach(() => sessionStorage.clear());

  it("recognises missing-chunk errors only", () => {
    expect(isStaleChunkError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/Team-abc.js"))).toBe(true);
    expect(isStaleChunkError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isStaleChunkError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("reloads once, then lets the error surface inside 10 seconds, then reloads again later", () => {
    const reload = vi.fn();
    expect(reloadOnceForStaleChunk(reload, 100_000)).toBe(true);
    expect(sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY)).toBe("100000");
    expect(reloadOnceForStaleChunk(reload, 105_000)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForStaleChunk(reload, 111_000)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("handles vite:preloadError once and leaves a repeat unhandled", () => {
    const reload = vi.fn();
    const target = new EventTarget() as unknown as Window;
    installStaleChunkReload(target, reload);
    const first = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(first);
    const second = new Event("vite:preloadError", { cancelable: true });
    target.dispatchEvent(second);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(first.defaultPrevented).toBe(true);
    expect(second.defaultPrevented).toBe(false);
  });

  it("is installed at startup and used by the error screen", () => {
    expect(readFileSync("src/main.tsx", "utf8")).toContain("installStaleChunkReload()");
    expect(readFileSync("src/components/ErrorBoundary.tsx", "utf8")).toContain("isStaleChunkError(error) && reloadOnceForStaleChunk()");
  });
});
