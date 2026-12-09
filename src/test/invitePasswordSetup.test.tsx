import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { AuthGuard } from "@/components/auth/AuthGuard";
const state = vi.hoisted(() => ({ needed: true, update: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "invitee" }, isLoading: false }) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  rpc: async () => ({ data: state.needed, error: null }),
  auth: { updateUser: state.update },
} }));
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><AuthGuard><p>Training page</p></AuthGuard></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => { state.needed = true; state.update.mockReset(); });
describe("invited password setup", () => {
  it("blocks training until a password is saved and rechecked", async () => {
    state.update.mockImplementation(async () => { state.needed = false; return { error: null }; });
    mount();
    await screen.findByRole("heading", { name: "Set your password" });
    expect(screen.queryByText("Training page")).toBeNull();
    fireEvent.change(screen.getByLabelText("New Password"), { target: { value: "eight123" } });
    fireEvent.change(screen.getByLabelText("Confirm Password"), { target: { value: "eight123" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password & continue" }));
    await screen.findByText("Training page");
    expect(state.update).toHaveBeenCalledWith({ password: "eight123" });
  });
  it("rejects fewer than eight characters using existing rules", async () => {
    mount(); await screen.findByRole("heading", { name: "Set your password" });
    fireEvent.change(screen.getByLabelText("New Password"), { target: { value: "short" } });
    fireEvent.change(screen.getByLabelText("Confirm Password"), { target: { value: "short" } });
    fireEvent.submit(screen.getByRole("button", { name: "Set password & continue" }).closest("form")!);
    await screen.findByRole("alert");
    expect(state.update).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Password must be at least 8 characters");
  });
  it("requires matching passwords", async () => {
    mount(); await screen.findByRole("heading", { name: "Set your password" });
    fireEvent.change(screen.getByLabelText("New Password"), { target: { value: "eight123" } });
    fireEvent.change(screen.getByLabelText("Confirm Password"), { target: { value: "different" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password & continue" }));
    await screen.findByRole("alert");
    expect(state.update).not.toHaveBeenCalled();
  });
  it("allows accounts that do not need setup straight through", async () => {
    state.needed = false; mount();
    await screen.findByText("Training page");
    expect(screen.queryByRole("heading", { name: "Set your password" })).toBeNull();
  });
  it("keeps setup visible when saving fails", async () => {
    state.update.mockResolvedValue({ error: new Error("Unable to save password") });
    mount(); await screen.findByRole("heading", { name: "Set your password" });
    fireEvent.change(screen.getByLabelText("New Password"), { target: { value: "eight123" } });
    fireEvent.change(screen.getByLabelText("Confirm Password"), { target: { value: "eight123" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password & continue" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Unable to save password"));
    expect(screen.queryByText("Training page")).toBeNull();
  });
});
