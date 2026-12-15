import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { setIdle } from "./idle";
import { MyPresenceBadge, myState, MyStatusLive } from "./MyPresence";
import { PresenceDot } from "./PresenceDot";
import { StatusMenuItems } from "./StatusMenuItems";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
let pushStatus: ((envelope: { type: string; payload: unknown }) => void) | undefined;
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (_topic: string, handler: (envelope: { type: string; payload: unknown }) => void) => { pushStatus = handler; },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  act(() => setIdle(false));
});

function renderWithMenu(client: QueryClient) {
  render(
    <QueryClientProvider client={client}>
      <MyStatusLive />
      <MyPresenceBadge />
      <DropdownMenu open>
        <DropdownMenuTrigger>menu</DropdownMenuTrigger>
        <DropdownMenuContent><StatusMenuItems onEditCustomStatus={() => {}} /></DropdownMenuContent>
      </DropdownMenu>
    </QueryClientProvider>,
  );
}

describe("my status on my avatar (E44-S01)", () => {
  it("changes the moment I pick, and goes back when the save fails", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "AUTO" } } as never);
    let fail: (reason: unknown) => void = () => {};
    vi.mocked(api.PUT).mockImplementation(() => new Promise((_, reject) => { fail = reject; }) as never);
    renderWithMenu(new QueryClient());
    expect(await screen.findByRole("img", { name: "Online" })).toBeTruthy();

    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Busy/ }));
    expect(await screen.findByRole("img", { name: /^Busy/ })).toBeTruthy();                    // before the server answers
    await act(async () => fail(new Error("offline")));
    expect(await screen.findByRole("img", { name: "Online" })).toBeTruthy();                    // rolled back
  });

  it("follows the server (Busy running out, another tab) and shows Away when I'm idle", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY", busyUntil: new Date(Date.now() + 3_600_000).toISOString() } } as never);
    renderWithMenu(new QueryClient());
    expect(await screen.findByRole("img", { name: /^Busy until/ })).toBeTruthy();
    act(() => pushStatus?.({ type: "status.changed", payload: { mode: "AUTO" } }));
    expect(await screen.findByRole("img", { name: "Online" })).toBeTruthy();
    act(() => setIdle(true));
    await waitFor(() => expect(screen.getByRole("img", { name: "Away" })).toBeTruthy());
    act(() => pushStatus?.({ type: "status.changed", payload: { mode: "INVISIBLE" } }));
    expect(await screen.findByRole("img", { name: "Invisible: you appear offline" })).toBeTruthy();
  });
});

describe("presence shapes (E44-S01, ST-2)", () => {
  it("draws each state differently, not only in colour", () => {
    render(<>{(["ONLINE", "AWAY", "BUSY", "OFFLINE"] as const).map((state) => <PresenceDot key={state} presence={{ state }} />)}</>);
    const shape = (name: string) => screen.getByRole("img", { name }).querySelector("svg")!.innerHTML.replace(/class="[^"]*"/g, "");
    const shapes = ["Online", "Away", "Busy", "Offline"].map(shape);
    expect(new Set(shapes).size).toBe(4);
  });

  it("shows me Offline while this device is offline, whatever I chose (LT-6, PR-1)", () => {
    expect(myState({ mode: "BUSY" } as never, false, false)).toEqual({ state: "OFFLINE", label: "Offline: no connection", name: "Offline" });
    expect(myState(undefined, false, false)).toEqual({ state: "OFFLINE", label: "Offline: no connection", name: "Offline" });
    expect(myState(undefined, false, true).state).toBe("ONLINE");
  });
});
