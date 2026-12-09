import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DealershipProvider, useDealershipContext } from "@/hooks/useDealershipContext";

const mock = vi.hoisted(() => ({
  auth: { user: { id: "rep" } as { id: string } | null, isSuperAdmin: false, profile: { dealership_id: "my-auto" as string | null } },
  filters: [] as [string, string][],
  reads: 0,
  own: { id: "my-auto", name: "My Auto Group", slug: "my-auto-group", is_active: true },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mock.auth }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ select: () => ({
  eq: (column: string, id: string) => {
    mock.filters.push([column, id]);
    return { maybeSingle: async () => { mock.reads++; return { data: { ...mock.own, id }, error: null }; } };
  },
  order: async () => ({ data: [mock.own] }),
}) }) } }));

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useDealershipContext(), { wrapper: ({ children }) => (
    <QueryClientProvider client={client}><DealershipProvider>{children}</DealershipProvider></QueryClientProvider>
  ) });
}
beforeEach(() => {
  mock.auth = { user: { id: "rep" }, isSuperAdmin: false, profile: { dealership_id: "my-auto" } };
  mock.filters = []; mock.reads = 0;
});
describe("own dealership loading", () => {
  it.each(["salesperson", "manager"])("loads only the signed-in %s's assigned dealership without adding it to the admin list", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.ownDealership?.id).toBe("my-auto"));
    expect(mock.filters).toEqual([["id", "my-auto"]]);
    expect(mock.reads).toBe(1);
    expect(result.current.dealerships).toEqual([]);
    expect(result.current.selectedDealershipId).toBeNull();
  });
  it("does not query a dealership for an unassigned person", () => {
    mock.auth.profile.dealership_id = null;
    const { result } = mount();
    expect(result.current.ownDealership).toBeNull();
    expect(mock.filters).toEqual([]);
  });
  it("leaves the super-admin list and automatic single-dealership selection unchanged", async () => {
    mock.auth.isSuperAdmin = true;
    const { result } = mount();
    await waitFor(() => expect(result.current.selectedDealershipId).toBe("my-auto"));
    expect(result.current.dealerships).toEqual([mock.own]);
    expect(result.current.ownDealership).toBeNull();
    expect(mock.filters).toEqual([]);
  });
  it("does not query an own dealership while signed out", () => {
    mock.auth.user = null;
    const { result } = mount();
    expect(result.current.ownDealership).toBeNull();
    expect(mock.filters).toEqual([]);
  });
});