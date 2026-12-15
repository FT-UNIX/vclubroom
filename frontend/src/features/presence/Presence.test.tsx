import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu";
import { CustomStatus, PresenceDot } from "./PresenceDot";
import { IDLE_AFTER_MS, PresenceHeartbeat } from "./PresenceHeartbeat";
import { StatusMenuItems } from "./StatusMenuItems";
import { CustomStatusDialog } from "./CustomStatusDialog";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("PresenceHeartbeat (E32-S06)", () => {
  beforeEach(() => vi.mocked(api.PUT).mockResolvedValue({} as never));

  it("beats at once and every minute, idle after 10 minutes, active again on input", () => {
    vi.useFakeTimers();
    render(<PresenceHeartbeat />);
    expect(api.PUT).toHaveBeenLastCalledWith("/api/me/presence", { body: { active: true } });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(api.PUT).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(IDLE_AFTER_MS); });
    expect(api.PUT).toHaveBeenLastCalledWith("/api/me/presence", { body: { active: false } });
    const before = vi.mocked(api.PUT).mock.calls.length;
    fireEvent.keyDown(window, { key: "a" });
    expect(api.PUT).toHaveBeenCalledTimes(before + 1);                                  // back: told at once
    expect(api.PUT).toHaveBeenLastCalledWith("/api/me/presence", { body: { active: true } });
  });
});

describe("PresenceDot and CustomStatus", () => {
  it("names the state and shows a custom status", () => {
    render(<><PresenceDot presence={{ state: "BUSY" }} /><CustomStatus presence={{ state: "BUSY", emoji: "📚", text: "Exams" }} /></>);
    expect(screen.getByRole("img", { name: "Busy" })).toBeTruthy();
    expect(screen.getByText("📚 Exams")).toBeTruthy();
  });

  it("shows offline when unknown", () => {
    render(<PresenceDot />);
    expect(screen.getByRole("img", { name: "Offline" })).toBeTruthy();
  });
});

describe("StatusMenuItems", () => {
  it("switches to Busy, and asks for the custom status dialog", async () => {
    const onEdit = vi.fn();
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "AUTO" } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { mode: "BUSY" } } as never);
    render(<QueryClientProvider client={new QueryClient()}>
      <DropdownMenu open><DropdownMenuTrigger>menu</DropdownMenuTrigger><DropdownMenuContent><StatusMenuItems onEditCustomStatus={onEdit} /></DropdownMenuContent></DropdownMenu>
    </QueryClientProvider>);

    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Busy/ }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/status", { body: { mode: "BUSY" } }));   // FC-1: no duration unless one is picked
    expect(await screen.findByRole("menuitem", { name: "For 1 hour" })).toBeTruthy();                                                // then: how long

    fireEvent.click(screen.getByRole("menuitem", { name: /Set a custom status/ }));
    expect(onEdit).toHaveBeenCalled();
  });

  it("offers Choose a date… before Until I turn it off (F378-2)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY" } } as never);
    render(<QueryClientProvider client={new QueryClient()}>
      <DropdownMenu open><DropdownMenuTrigger>menu</DropdownMenuTrigger><DropdownMenuContent>
        <StatusMenuItems onEditCustomStatus={() => {}} onChooseBusyDate={() => {}} />
      </DropdownMenuContent></DropdownMenu>
    </QueryClientProvider>);
    const group = await screen.findByRole("group", { name: "Busy for how long" });
    const names = within(group).getAllByRole("menuitem").map((item) => item.textContent);
    expect(names.slice(-2)).toEqual(["Choose a date…", "Until I turn it off"]);
  });

  it("saves a custom status that clears later", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "AUTO" } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { mode: "AUTO" } } as never);
    render(<QueryClientProvider client={new QueryClient()}><CustomStatusDialog open onClose={() => {}} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));                     // #1702: empty, said under the field
    expect(screen.getByText("Write a status or pick an emoji.")).toBeTruthy();
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "📚" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Status text" }), { target: { value: "Exams" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Clear after" }), { target: { value: "1h" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PUT).toHaveBeenLastCalledWith("/api/me/status",
      { body: expect.objectContaining({ text: "Exams", emoji: "📚", expiresAt: expect.any(String) }) }));
  });

  it("keeps Invisible or Busy, waits for the status, and stays open with the text when saving fails (R7E-2, #1221)", async () => {
    let answer!: (value: unknown) => void;
    vi.mocked(api.GET).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    vi.mocked(api.PUT).mockRejectedValue(new Error("Couldn't save your status."));
    const onClose = vi.fn();
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CustomStatusDialog open onClose={onClose} /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();          // nothing to save before the status is in
    await act(async () => answer({ data: { mode: "INVISIBLE", text: "Exams" } }));
    const box = await screen.findByRole("textbox", { name: "Status text" });
    expect((box as HTMLInputElement).value).toBe("Exams");
    fireEvent.change(box, { target: { value: "Exams week" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/status", { body: expect.objectContaining({ mode: "INVISIBLE", text: "Exams week" }) }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "Status text" }) as HTMLInputElement).value).toBe("Exams week");
  });
});

describe("someone else's Busy end (FC-10, #1190)", () => {
  it("names the end only when the server shares it, and says nothing more without it", async () => {
    const { presenceLabel } = await import("./PresenceDot");
    const soon = new Date(); soon.setHours(soon.getHours() + 1, 0, 0, 0);
    expect(presenceLabel({ state: "BUSY", busyUntil: soon.toISOString() })).toMatch(/^Busy until \d\d:00/);
    expect(presenceLabel({ state: "BUSY" })).toBe("Busy");
    expect(presenceLabel({ state: "BUSY", busyUntil: null })).toBe("Busy");
  });
});
