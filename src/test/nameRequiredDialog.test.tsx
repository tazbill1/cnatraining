import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NameRequiredDialog } from "@/components/auth/NameRequiredDialog";

const state = vi.hoisted(() => ({
  fullName: "",
  update: vi.fn(),
  refreshProfile: vi.fn(),
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: "invitee" },
    profile: { full_name: state.fullName },
    refreshProfile: state.refreshProfile,
  }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      update: state.update,
    }),
  },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

beforeEach(() => {
  state.fullName = "";
  state.update.mockReset();
  state.refreshProfile.mockReset();
  state.update.mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
});

describe("required name prompt", () => {
  it("keeps Save and continue visible on a short phone screen", async () => {
    render(<NameRequiredDialog />);

    const button = await screen.findByRole("button", { name: "Save and continue" });
    expect(button).toBeVisible();
    expect(button).toHaveStyle({ display: "inline-flex" });
  });

  it("uses a form so Enter can save the entered first and last name", async () => {
    render(<NameRequiredDialog />);

    fireEvent.change(await screen.findByLabelText("First name"), { target: { value: "Mike" } });
    fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Cooper" } });
    const form = screen.getByRole("button", { name: "Save and continue" }).closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form!);

    await waitFor(() => expect(state.update).toHaveBeenCalledWith({ full_name: "Mike Cooper" }));
    expect(state.refreshProfile).toHaveBeenCalled();
  });
});
