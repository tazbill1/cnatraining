import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { Script, createContext } from "node:vm";
import ts from "typescript";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Users } from "lucide-react";
import type { Scenario } from "@/lib/scenarios";
import { MIN_SALESPERSON_TURNS, TOO_SHORT_MESSAGE, canScoreSession, countSalespersonTurns, turnsRemaining } from "@/lib/sessionRules";
import * as serverRules from "../../supabase/functions/_shared/sessionRules";

// ---------- in-memory stand-in for the app's backend client ----------
const db = vi.hoisted(() => ({
  inserts: [] as Record<string, unknown>[],
  updates: [] as { id: string; values: Record<string, unknown> }[],
  invokes: [] as { name: string; body: Record<string, unknown> }[],
  insertGate: null as Promise<void> | null,
  insertFails: 0,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      insert: (row: Record<string, unknown>) => ({ select: () => ({ single: async () => {
        db.inserts.push(row);
        const id = `row-${db.inserts.length}`;
        if (db.insertGate) await db.insertGate;
        if (db.insertFails > 0) { db.insertFails -= 1; return { data: null, error: new Error("insert failed") }; }
        return { data: { id }, error: null };
      } }) }),
      update: (values: Record<string, unknown>) => ({ eq: (_k: string, id: string) => {
        db.updates.push({ id, values });
        return Promise.resolve({ error: null });
      } }),
    }),
    auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
    functions: { invoke: async (name: string, opts: { body: Record<string, unknown> }) => {
      db.invokes.push({ name, body: opts.body });
      return { data: { overallScore: 80 }, error: null };
    } },
  },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "rep" }, profile: { dealership_id: "A" } }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

import { useTrainingSession } from "@/hooks/useTrainingSession";
import { ChecklistPanel } from "@/components/training/ChecklistPanel";

const scenario = (extra: Partial<Scenario> = {}): Scenario => ({
  id: "analyst-beginner", name: "Analyst", description: "", personality: "", difficulty: "beginner",
  estimatedTime: "5 min", icon: Users, systemPrompt: "", openingLine: "Your price is too high.",
  category: "cna", buyerType: "analyst", ...extra,
} as Scenario);

const customerReply = () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Sure." } }] })}\n\ndata: [DONE]\n\n`);
const abandoned = () => db.updates.filter((u) => u.values.status === "abandoned").map((u) => u.id);

beforeEach(() => {
  db.inserts.length = 0; db.updates.length = 0; db.invokes.length = 0; db.insertGate = null; db.insertFails = 0;
  vi.stubGlobal("fetch", vi.fn(async () => customerReply()));
});

async function open(extra: Partial<Scenario> = {}) {
  const hook = renderHook(() => useTrainingSession());
  const s = scenario(extra);
  act(() => { hook.result.current.startSession(s); });
  return { ...hook, s };
}
async function send(hook: Awaited<ReturnType<typeof open>>, text: string) {
  await act(async () => { await hook.result.current.sendMessage(text); });
}

describe("the 3-message rule is one shared value", () => {
  it("client and server read the same constant and count only the rep's messages", () => {
    expect(MIN_SALESPERSON_TURNS).toBe(3);
    expect(serverRules.MIN_SALESPERSON_TURNS).toBe(MIN_SALESPERSON_TURNS);
    expect(TOO_SHORT_MESSAGE).toBe("Have at least 3 exchanges with the customer before ending the session.");
    const convo = [{ role: "assistant", content: "Hi" }, { role: "user", content: "Hello" }, { role: "assistant", content: "Ok" }, { role: "user", content: "  " }];
    expect(countSalespersonTurns(convo)).toBe(1);
    expect(turnsRemaining(convo)).toBe(2);
    expect(canScoreSession([])).toBe(false);
    expect(canScoreSession(["a", "b", "c"].map((content) => ({ role: "user", content })))).toBe(true);
  });
});

describe("evaluate-session refuses short conversations", () => {
  const source = ts.transpileModule(
    readFileSync("supabase/functions/evaluate-session/index.ts", "utf8").replace(/^import .*;\r?\n/gm, ""),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText;

  async function evaluate(messages: { role: string; content: string }[]) {
    const rowUpdates: unknown[] = [];
    const ai = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "{}" } }] })));
    const query = {
      select: () => query, eq: () => query, neq: () => Promise.resolve({ error: null }),
      update: (values: unknown) => { rowUpdates.push(values); return query; },
      maybeSingle: async () => ({ data: { id: "s", user_id: "rep", status: "in_progress", scenario_type: "analyst-beginner", started_at: new Date().toISOString() }, error: null }),
    };
    let handler: ((req: Request) => Promise<Response>) | undefined;
    new Script(source).runInContext(createContext({
      exports: {}, Response, Date, JSON, console: { log: () => undefined, error: () => undefined },
      Deno: { env: { get: () => "mock" } }, fetch: ai,
      serve: (cb: (req: Request) => Promise<Response>) => { handler = cb; },
      createClient: () => ({ from: () => query, auth: { getUser: async () => ({ data: { user: { id: "rep" } }, error: null }) } }),
      requireDealership: async () => ({ errorResponse: null }), requireAIRateLimit: async () => null,
      gatewayErrorResponse: () => new Response("{}", { status: 500 }), missingAIKeyResponse: () => new Response("{}", { status: 500 }),
      evaluationSchema: () => ({}),
      parseEvaluation: () => ({ overallScore: 70, categories: {}, overallTip: "" }),
      canScoreSession: serverRules.canScoreSession, TOO_SHORT_MESSAGE: serverRules.TOO_SHORT_MESSAGE,
    }));
    if (!handler) throw new Error("Missing handler");
    const response = await handler(new Request("http://localhost", {
      method: "POST", headers: { authorization: "Bearer mock" },
      body: JSON.stringify({ sessionId: "00000000-0000-0000-0000-000000000000", scenario: { id: "analyst-beginner" }, messages, checklistState: {} }),
    }));
    return { status: response.status, body: await response.json(), aiCalls: ai.mock.calls.length, rowUpdates };
  }
  const turns = (rep: number, customer = rep) => [
    ...Array.from({ length: customer }, (_, i) => ({ role: "assistant", content: `customer ${i}` })),
    ...Array.from({ length: rep }, (_, i) => ({ role: "user", content: `rep ${i}` })),
  ];

  it.each([[0, 0], [0, 1], [1, 1], [2, 2], [2, 10]])("%i salesperson message(s) with %i customer message(s): 400, no AI call, row untouched", async (rep, customer) => {
    const result = await evaluate(turns(rep, customer));
    expect(result.status).toBe(400);
    expect(result.body.error).toBe(TOO_SHORT_MESSAGE);
    expect(result.aiCalls).toBe(0);
    expect(result.rowUpdates).toHaveLength(0);
  });

  it("scores and saves once the rep has sent 3 messages", async () => {
    const result = await evaluate(turns(3));
    expect(result.status).toBe(200);
    expect(result.aiCalls).toBe(1);
    expect(result.rowUpdates).toHaveLength(1);
  });
});

describe("role-play sessions are only saved once the rep speaks", () => {
  it("opening a scenario saves nothing", async () => {
    const hook = await open();
    expect(hook.result.current.sessionState.isActive).toBe(true);
    expect(hook.result.current.sessionState.messages).toHaveLength(0);
    expect(db.inserts).toHaveLength(0);
  });

  it("keeps a customer opening line on screen without saving anything until the rep replies", async () => {
    const hook = await open({ customerOpens: true });
    expect(hook.result.current.sessionState.messages.map((m) => m.content)).toEqual(["Your price is too high."]);
    expect(db.inserts).toHaveLength(0);
    await send(hook, "I hear you.");
    expect(db.inserts).toHaveLength(1);
    expect(hook.result.current.sessionState.messages.map((m) => m.role)).toEqual(["assistant", "user", "assistant"]);
    await waitFor(() => expect(db.updates.at(-1)?.values.conversation).toHaveLength(3));
  });

  it("creates exactly one row on the first message and reuses it afterwards", async () => {
    const hook = await open();
    await send(hook, "Welcome in!");
    await send(hook, "What brings you by?");
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]).toMatchObject({ user_id: "rep", scenario_type: "analyst-beginner", status: "in_progress" });
    await waitFor(() => expect(db.updates.map((u) => u.id)).toEqual(["row-1", "row-1"]));
  });

  it("creates one row even when two messages are sent before the save returns", async () => {
    let release = () => {};
    db.insertGate = new Promise<void>((resolve) => { release = resolve; });
    const hook = await open();
    await act(async () => {
      const first = hook.result.current.sendMessage("Welcome in!");
      const second = hook.result.current.sendMessage("Welcome in!");
      release();
      await Promise.all([first, second]);
    });
    expect(db.inserts).toHaveLength(1);
  });

  it("shows the customer's reply even while the save is still slow", async () => {
    let release = () => {};
    db.insertGate = new Promise<void>((resolve) => { release = resolve; });
    const hook = await open();
    await send(hook, "Welcome in!");
    expect(hook.result.current.sessionState.messages.map((m) => m.content)).toEqual(["Welcome in!", "Sure."]);
    expect(db.updates).toHaveLength(0);
    await act(async () => { release(); });
    await waitFor(() => expect(db.updates.at(-1)).toMatchObject({ id: "row-1" }));
  });

  it("retries the save on the next message if the first save failed", async () => {
    db.insertFails = 2;
    const hook = await open();
    await send(hook, "Welcome in!");
    expect(hook.result.current.sessionState.messages).toHaveLength(2);
    await send(hook, "What brings you by?");
    await waitFor(() => expect(db.updates.at(-1)?.values.conversation).toHaveLength(4));
  });

  it("Restart closes a too-short attempt and saves nothing new until the next first message", async () => {
    const hook = await open();
    await send(hook, "Welcome in!");
    act(() => { hook.result.current.startSession(hook.s); });
    await waitFor(() => expect(abandoned()).toEqual(["row-1"]));
    expect(hook.result.current.sessionState.messages).toHaveLength(0);
    expect(hook.result.current.sessionState.id).toBeNull();
    expect(db.inserts).toHaveLength(1);
    await send(hook, "Take two.");
    expect(db.inserts).toHaveLength(2);
  });

  it("Restart before any message touches nothing", async () => {
    const hook = await open({ customerOpens: true });
    act(() => { hook.result.current.startSession(hook.s); });
    expect(db.inserts).toHaveLength(0);
    expect(db.updates).toHaveLength(0);
  });

  it("does not ask for a score, or save anything, below 3 messages", async () => {
    const hook = await open();
    let result: unknown = "unset";
    await act(async () => { result = await hook.result.current.endSession(); });
    expect(result).toBeNull();
    await send(hook, "One");
    await send(hook, "Two");
    expect(hook.result.current.turnsToScore).toBe(1);
    await act(async () => { result = await hook.result.current.endSession(); });
    expect(result).toBeNull();
    expect(db.invokes).toHaveLength(0);
    expect(abandoned()).toHaveLength(0);
  });

  it("scores the saved row once 3 messages are sent", async () => {
    const hook = await open();
    for (const text of ["One", "Two", "Three"]) await send(hook, text);
    expect(hook.result.current.turnsToScore).toBe(0);
    let result: { sessionId?: string } | null = null;
    await act(async () => { result = await hook.result.current.endSession(); });
    expect(db.invokes).toHaveLength(1);
    expect(db.invokes[0]).toMatchObject({ name: "evaluate-session", body: { sessionId: "row-1" } });
    expect(result).toMatchObject({ sessionId: "row-1", overallScore: 80 });
  });

  it("leaving a too-short attempt closes it without scoring", async () => {
    const hook = await open();
    await send(hook, "One");
    act(() => { hook.result.current.discardIfTooShort(); });
    await waitFor(() => expect(abandoned()).toEqual(["row-1"]));
    expect(db.invokes).toHaveLength(0);
  });
});

describe("End Session button", () => {
  const panel = (turnsToScore: number, onEnd = vi.fn()) => {
    render(<ChecklistPanel scenario={scenario()} checklistState={{}} elapsedTime="00:10" onEndSession={onEnd} turnsToScore={turnsToScore} />);
    return onEnd;
  };

  it("is disabled with a countdown hint until 3 messages are sent", () => {
    const onEnd = panel(2);
    const button = screen.getByRole("button", { name: "End Session" });
    expect(button).toBeDisabled();
    button.click();
    expect(onEnd).not.toHaveBeenCalled();
    expect(screen.getByText("Send at least 3 messages to get scored (2 to go)")).toBeInTheDocument();
  });

  it("is enabled with no hint once the rule is met", () => {
    const onEnd = panel(0);
    const button = screen.getByRole("button", { name: "End Session" });
    expect(button).toBeEnabled();
    button.click();
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/to get scored/)).toBeNull();
  });

  it("the role-play screen no longer saves a session on open and wires the rule to both panels", () => {
    const screenSource = readFileSync("src/components/training/TrainingInterface.tsx", "utf8");
    expect(screenSource.match(/turnsToScore=\{turnsToScore\}/g)).toHaveLength(2);
    const hookSource = readFileSync("src/hooks/useTrainingSession.tsx", "utf8");
    expect(hookSource.match(/\.insert\(/g)).toHaveLength(1);
  });
});
