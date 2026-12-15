import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { AdminClubsPage } from "./AdminClubsPage";
import { wholeText } from "@/shared/ui/wholeText";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const chess = { id: "c1", slug: "chess-club", name: "Chess Club", status: "ACTIVE", createdAt: "2026-10-18T10:00:00Z" };

function renderPage() {
  vi.mocked(api.GET).mockResolvedValue({ data: { items: [chess], page: 0, size: 100, totalElements: 1 } } as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { ...chess, status: "ARCHIVED" } } as never);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter><AdminClubsPage /></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminClubsPage", () => {
  it("lists clubs with no owner and opens the owner rescue (E34-S06)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [{ ...chess, ownerless: true }], page: 0, size: 100, totalElements: 1 } } as never);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/admin/clubs?ownerless=1"><AdminClubsPage /></TestRouter>
      </QueryClientProvider>,
    );
    const rescue = await screen.findByRole("button", { name: "Find an owner" });
    expect(screen.getByRole("tab", { name: /^No owner/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(rescue);
    expect(screen.getByRole("heading", { name: "Find an owner for Chess Club" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make owner" }));                                   // OW-2: says why
    expect(screen.getByText("Choose someone first.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search the club's members" }));
  });

  it("makes the picked member an owner with a reason for the audit log (#496)", async () => {
    const ana = { id: "u-ana", login: "ana", displayName: "Ana Silva" };
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/clubs/{clubId}/members"
      ? { items: [{ userId: ana.id, login: ana.login, displayName: ana.displayName }] }
      : { items: [{ ...chess, ownerless: true }], page: 0, size: 100, totalElements: 1 } })) as never);
    vi.mocked(api.POST).mockResolvedValue({} as never);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/admin/clubs?ownerless=1"><AdminClubsPage /></TestRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Find an owner" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search the club's members" }), { target: { value: "ana" } });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Ana Silva/ }));
    expect(within(dialog).getByText(wholeText("They get every power in the club. Ana and Chess Club's owners are told."))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Make owner" }));
    expect(await within(dialog).findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "Nobody owns it after the founder left" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Make owner" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/owners",
      { params: { path: { clubId: "c1" } }, body: { userId: "u-ana", reason: "Nobody owns it after the founder left" } }));
  });

  it("restores a club the server says can still be restored, and only then (CM2-7, AD-1, #1206)", async () => {
    const recent = { ...chess, id: "c2", name: "Robot Lab", status: "ARCHIVED", restoreUntil: new Date(Date.now() + 28 * 86_400_000).toISOString(),
      eras: [{ number: 1, endedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() }] };
    const old = { ...chess, id: "c3", name: "Go Club", status: "ARCHIVED", eras: [{ number: 1, endedAt: "2026-01-01T10:00:00Z" }] };
    // AD-1: a recent era end alone isn't enough; without the server's restoreUntil there is no Restore
    const unsaid = { ...chess, id: "c4", name: "Art Club", status: "ARCHIVED", eras: [{ number: 1, endedAt: new Date(Date.now() - 86_400_000).toISOString() }] };
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [recent, old, unsaid], page: 0, size: 100, totalElements: 3 } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { ...recent, status: "ACTIVE" } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><AdminClubsPage /></TestRouter></QueryClientProvider>);

    const buttons = await screen.findAllByRole("button", { name: "Restore…" });
    expect(buttons).toHaveLength(1);                                             // Go Club is past the 30 days; Art Club unsaid
    expect(buttons[0]!.getAttribute("aria-describedby")).toBe("restore-until-c2");
    expect(document.getElementById("restore-until-c2")!.textContent).toMatch(/^Until (today|tomorrow|\w{3} \d{1,2} \w{3}( \d{4})?)$/);   // WQ-14, shown
    fireEvent.click(buttons[0]!);
    expect(screen.getByRole("dialog").textContent).toContain("Events cancelled by the archive stay cancelled.");
    fireEvent.click(screen.getByRole("button", { name: "Restore club" }));
    expect(api.POST).not.toHaveBeenCalledWith("/api/admin/clubs/{clubId}/restore", expect.anything());          // a reason first
    fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Reason (required)"), { target: { value: "Archived the wrong club" } });
    fireEvent.click(screen.getByRole("button", { name: "Restore club" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/restore",
      { params: { path: { clubId: "c2" } }, body: { reason: "Archived the wrong club" } }));
    expect(toast.success).toHaveBeenCalledWith("Robot Lab is open again.");
  });

  it("archives an active club with a reason", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Archive…" }));
    const confirm = screen.getByRole("button", { name: "Archive club" }) as HTMLButtonElement;
    fireEvent.click(confirm);                                                     // a reason is required
    expect(await screen.findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: " Inactive for a year " } });
    fireEvent.click(confirm);

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/archive",
      { params: { path: { clubId: "c1" } }, body: { reason: "Inactive for a year" } }));
    expect(toast.success).toHaveBeenCalledWith("Chess Club was archived.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("still archives when the counts can't load, with the general line (CM2-7)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => path.endsWith("/archive-preview")
      ? Promise.reject(new Error("down"))
      : Promise.resolve({ data: { items: [chess], page: 0, size: 100, totalElements: 1 } })) as never);
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Archive…" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/archive-preview", expect.anything()));
    expect(screen.getByRole("dialog").textContent).toContain("Members are told. Upcoming events are cancelled and the people going are told.");
    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: "Inactive" } });
    fireEvent.click(screen.getByRole("button", { name: "Archive club" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/clubs/{clubId}/archive",
      { params: { path: { clubId: "c1" } }, body: { reason: "Inactive" } }));
  });
});
