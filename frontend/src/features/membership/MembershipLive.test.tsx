import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MembershipLive } from "./MembershipLive";
import { noteOwnRolesChange, OWN_CHANGE_MS } from "./ownRoleChanges";

const live = vi.hoisted(() => ({ handler: null as null | ((envelope: { type: string; payload: unknown }) => void), destination: "" }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string, onMessage: (envelope: { type: string; payload: unknown }) => void) => {
    live.destination = destination;
    live.handler = onMessage;
  },
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("membership pushes (CM2-1, #1079)", () => {
  it("refetches what's open about the club and says the role changed", () => {
    const client = new QueryClient();
    client.setQueryData(["club", "robot-lab"], { id: "c1", name: "Robot Lab" });
    client.setQueryData(["club", "c1", "membership", "me"], { member: true });
    client.setQueryData(["club", "c2", "membership", "me"], { member: true });
    render(<QueryClientProvider client={client}><MembershipLive /></QueryClientProvider>);
    expect(live.destination).toBe("/user/queue/membership");

    live.handler!({ type: "membership.changed", payload: { clubId: "c1" } });
    expect(client.getQueryState(["club", "c1", "membership", "me"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["club", "c2", "membership", "me"])?.isInvalidated).toBe(false);
    expect(toast).toHaveBeenCalledWith("Your role in Robot Lab changed.");
  });

  it("says nothing about my own change for 5 s after this tab saved roles (F424-1)", () => {
    const client = new QueryClient();
    client.setQueryData(["club", "robot-lab"], { id: "c3", name: "Robot Lab" });
    render(<QueryClientProvider client={client}><MembershipLive /></QueryClientProvider>);
    noteOwnRolesChange("c3");
    live.handler!({ type: "membership.changed", payload: { clubId: "c3" } });
    expect(toast).not.toHaveBeenCalled();
    noteOwnRolesChange("c3", Date.now() - OWN_CHANGE_MS);
    live.handler!({ type: "membership.changed", payload: { clubId: "c3" } });
    expect(toast).toHaveBeenCalledWith("Your role in Robot Lab changed.");
  });

  it("refreshes without a toast for a club that isn't loaded", () => {
    const client = new QueryClient();
    client.setQueryData(["club", "c9", "membership", "me"], { member: true });
    render(<QueryClientProvider client={client}><MembershipLive /></QueryClientProvider>);
    live.handler!({ type: "membership.changed", payload: { clubId: "c9" } });
    expect(client.getQueryState(["club", "c9", "membership", "me"])?.isInvalidated).toBe(true);
    expect(toast).not.toHaveBeenCalled();
  });
});
