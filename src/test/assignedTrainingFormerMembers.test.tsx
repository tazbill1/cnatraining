import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { CourseAssignmentsPanel } from "@/components/team/CourseAssignmentsPanel";

const data = vi.hoisted(() => ({
  dealership_modules: [
    { id: "big", title: "The Big Picture", category: "showroom" },
    { id: "keys", title: "Keys to Success", category: "showroom" },
  ],
  course_assignments: [
    { id: "1", user_id: "derek", module_id: "big", due_date: "2000-01-01", team_assignment_id: null, created_at: "" },
    { id: "2", user_id: "gone", module_id: "big", due_date: "2000-01-01", team_assignment_id: null, created_at: "" },
    { id: "3", user_id: "gone", module_id: "keys", due_date: null, team_assignment_id: null, created_at: "" },
  ],
  game_assignments: [
    { id: "4", user_id: "gone", drill_key: "awd_quiz_best_streak", due_date: null, team_assignment_id: null, created_at: "" },
  ],
}) as Record<string, unknown[]>);

vi.mock("@/integrations/supabase/client", () => {
  const chain = (table: string) => {
    const result = { data: data[table] ?? [], error: null };
    const q: Record<string, unknown> = {
      select: () => q, eq: () => q, order: () => q, in: () => q,
      then: (res: (v: typeof result) => unknown) => Promise.resolve(result).then(res),
    };
    return q;
  };
  return { supabase: { from: chain, functions: { invoke: vi.fn() } } };
});
vi.mock("@/lib/drills", async (orig) => ({ ...(await orig<typeof import("@/lib/drills")>()), resolveDrills: () => [] }));
vi.mock("@/hooks/useDealershipDrills", () => ({ useDealershipDrills: () => ({ config: null }) }));
vi.mock("@/hooks/useProductQuestions", () => ({ useHasProductQuestions: () => ({ quiz: false, wrong_claim: false, comparison: false, awd_quiz: false }) }));

describe("Assigned training hides people no longer on the team", () => {
  it("drops their rows, excludes them from done/overdue counts and hides cards left empty", async () => {
    render(<CourseAssignmentsPanel dealershipId="d1" members={[{ user_id: "derek", full_name: "Derek Mulvey" }]} />);
    await waitFor(() => expect(screen.getByText("The Big Picture")).toBeInTheDocument());
    expect(screen.getByText("Derek Mulvey")).toBeInTheDocument();
    expect(screen.queryByText("Former team member")).toBeNull();
    expect(screen.getByText("0/1 done")).toBeInTheDocument();
    expect(screen.getByText("1 overdue")).toBeInTheDocument();
    expect(screen.queryByText("Keys to Success")).toBeNull();
    expect(screen.queryByText(/awd/i)).toBeNull();
  });
});
