import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { TrainingConfigTab } from "@/components/admin/DealershipDetail";
import type { DealershipSettings } from "@/hooks/useDealershipSettings";
import { trainingModules } from "@/lib/modules";

const state = vi.hoisted(() => ({
  updatePayload: null as Record<string, unknown> | null,
  courses: [
    { id: "showroom-1", title: "Live showroom course", category: "showroom", sort_order: 1 },
    { id: "phone-1", title: "Live phone course", category: "phone", sort_order: 1 },
    { id: "fi-1", title: "Live F&I course", category: "fi", sort_order: 1 },
  ],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const result = { data: table === "dealership_modules" ? state.courses : [], error: null };
      const query: Record<string, unknown> = {
        select: () => query,
        eq: () => query,
        order: () => query,
        update: (payload: Record<string, unknown>) => {
          state.updatePayload = payload;
          return query;
        },
        then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
      };
      return query;
    },
  },
}));

function settings(enabledModuleIds: string[] = []): DealershipSettings {
  return {
    id: "settings-1",
    dealership_id: "dealership-1",
    logo_url: null,
    primary_color: "#2563eb",
    dealership_tagline: "",
    enabled_module_ids: enabledModuleIds,
    enabled_scenario_categories: ["cna", "trade-appraisal", "inbound-call"],
    enabled_difficulty_levels: ["beginner", "intermediate", "advanced"],
    required_module_ids: ["buyer-types"],
    completion_deadline_days: null,
    voice_training_enabled: true,
    certificates_enabled: true,
    leaderboard_enabled: false,
    custom_base_statement: null,
    custom_welcome_message: null,
    created_at: "",
    updated_at: "",
  };
}

describe("Training Config live courses", () => {
  beforeEach(() => {
    state.updatePayload = null;
  });

  it("lists active dealership courses read-only, grouped in the usual category order", async () => {
    render(<TrainingConfigTab dealershipId="dealership-1" settings={settings()} onSaved={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("Live phone course")).toBeInTheDocument());
    const categoryNames = ["Phone", "Showroom", "F&I and After Sales"];
    const renderedCategories = screen.getAllByRole("heading", { level: 3 })
      .map(heading => heading.textContent)
      .filter((title): title is string => categoryNames.includes(title || ""));
    expect(renderedCategories).toEqual(categoryNames);
    expect(screen.getByText("These are your live courses. Turn a course on or off with the Active switch in the Content tab.")).toBeInTheDocument();
    expect(within(screen.getByText("Live phone course").closest("li")!).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByLabelText(trainingModules[0].title)).toBeNull();
  });

  it("shows the old built-in checkboxes only when a built-in module is enabled", async () => {
    render(<TrainingConfigTab dealershipId="dealership-1" settings={settings(["buyer-types"])} onSaved={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("Live phone course")).toBeInTheDocument());
    expect(screen.getByLabelText(trainingModules[0].title)).toBeInTheDocument();
  });

  it("saves the other settings without changing enabled or required module lists", async () => {
    const onSaved = vi.fn();
    render(<TrainingConfigTab dealershipId="dealership-1" settings={settings()} onSaved={onSaved} />);

    fireEvent.click(screen.getByRole("button", { name: "Save Training Config" }));

    await waitFor(() => expect(state.updatePayload).not.toBeNull());
    expect(state.updatePayload).toEqual({
      enabled_scenario_categories: ["cna", "trade-appraisal", "inbound-call"],
      enabled_difficulty_levels: ["beginner", "intermediate", "advanced"],
      completion_deadline_days: null,
      custom_base_statement: null,
    });
    expect(state.updatePayload).not.toHaveProperty("enabled_module_ids");
    expect(state.updatePayload).not.toHaveProperty("required_module_ids");
    expect(onSaved).toHaveBeenCalledOnce();
  });
});
