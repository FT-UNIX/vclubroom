import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { busyUntilText } from "./api";
import { BusyBanner, BusyHomeCard } from "./BusyBanner";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function renderWith(mode: string) {
  vi.mocked(api.GET).mockResolvedValue({ data: { mode, text: "Exams" } } as never);
  vi.mocked(api.PUT).mockResolvedValue({ data: { mode: "AUTO", text: "Exams" } } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><BusyBanner /></QueryClientProvider>);
}

describe("BusyHomeCard (FC-2, #1190)", () => {
  it("shows Busy for days on Home with End now, and stays away for shorter Busy", async () => {
    const now = Date.parse("2026-12-13T12:00:00Z");
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY", busyUntil: "2026-12-20T04:00:00Z", text: "Exams" } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { mode: "AUTO", text: "Exams" } } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><BusyHomeCard now={now} /></QueryClientProvider>);
    expect((await screen.findByRole("region", { name: "Busy" })).textContent).toContain("You're Busy until Sun 20 Dec, 04:00. Notifications wait until then.");
    fireEvent.click(screen.getByRole("button", { name: "End now" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/status", { body: { mode: "AUTO", text: "Exams" } }));
    view.unmount();

    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY", busyUntil: "2026-12-13T18:00:00Z" } } as never);
    render(<QueryClientProvider client={new QueryClient()}><BusyHomeCard now={now} /></QueryClientProvider>);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("region", { name: "Busy" })).toBeNull();
  });
});

describe("Home's status card without an end (R10R-1, #1208)", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  const show = async (data: object) => {
    vi.mocked(api.GET).mockResolvedValue({ data } as never);
    render(<QueryClientProvider client={new QueryClient()}><BusyHomeCard now={now} /></QueryClientProvider>);
  };

  it("shows Busy with no end once it has been on for a day", async () => {
    await show({ mode: "BUSY", modeSince: "2026-12-07T09:00:00Z" });
    expect((await screen.findByRole("region", { name: "Busy" })).textContent)
      .toContain("You've been Busy since Mon 7 Dec. Notifications wait until you turn it off.");
    expect(screen.getByRole("button", { name: "End now" })).toBeTruthy();
  });

  it("shows Invisible after 7 days, with Be online, and neither sooner", async () => {
    await show({ mode: "INVISIBLE", modeSince: "2026-12-05T09:00:00Z" });
    expect((await screen.findByRole("region", { name: "Invisible" })).textContent).toContain("You've looked offline since Sat 5 Dec.");
    expect(screen.getByRole("button", { name: "Be online" })).toBeTruthy();
    cleanup();
    await show({ mode: "INVISIBLE", modeSince: "2026-12-08T09:00:00Z" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("region")).toBeNull();
    cleanup();
    await show({ mode: "BUSY", modeSince: "2026-12-13T09:00:00Z" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("region")).toBeNull();
  });
});

describe("BusyBanner", () => {
  it("says what Busy does to email and turns it off, keeping the custom status", async () => {
    renderWith("BUSY");
    expect(await screen.findByText(/You're Busy until you turn it off\./)).toBeTruthy();
    expect(screen.getByText(/Notifications aren't emailed or pushed\. A few things still come through: security notices, changes and reminders for events you're going to, things waiting on your decision, and Help & feedback replies\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn off Busy" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/status", { body: { mode: "AUTO", text: "Exams" } }));
  });

  it("says when Busy ends", async () => {
    const soon = new Date(Date.now() + 60 * 60_000);
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY", busyUntil: soon.toISOString() } } as never);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><BusyBanner /></QueryClientProvider>);
    expect(await screen.findByText(/Busy until \d\d:\d\d/)).toBeTruthy();
  });

  it("gives the day and the hour when Busy lasts days", async () => {
    const later = new Date(Date.now() + 5 * 86_400_000);
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY", busyUntil: later.toISOString() } } as never);
    render(<QueryClientProvider client={new QueryClient()}><BusyBanner /></QueryClientProvider>);
    expect(await screen.findByText(/^You're Busy until [A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2}(?: \d{4})?, \d\d:\d\d\.$/)).toBeTruthy();
  });

  it("tells admins health alerts still come through", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "BUSY" } } as never);
    render(<QueryClientProvider client={new QueryClient()}><BusyBanner admin /></QueryClientProvider>);
    expect(await screen.findByText(/things waiting on your decision, health alerts, and Help & feedback replies\./)).toBeTruthy();
  });

  it("shows nothing when not Busy", async () => {
    const { container } = renderWith("AUTO");
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("busyUntilText (BB-1, PT-28)", () => {
  const now = new Date("2026-12-13T10:00:00Z");                         // Sun 13 Dec, 10:00 in Lisbon
  const until = (iso: string) => busyUntilText({ mode: "BUSY", busyUntil: iso } as never, now);

  it("says the time today, \"tomorrow\" for tomorrow, and the day after that", () => {
    expect(until("2026-12-13T18:00:00Z")).toBe("until 18:00");
    expect(until("2026-12-14T08:00:00Z")).toBe("until 08:00 tomorrow");
    expect(until("2026-12-18T08:00:00Z")).toBe("until Fri 18 Dec, 08:00");
    expect(busyUntilText({ mode: "BUSY" } as never, now)).toBe("until you turn it off");
  });
});
