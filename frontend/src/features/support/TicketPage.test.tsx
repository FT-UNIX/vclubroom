import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TicketPage } from "./TicketPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const live = vi.hoisted(() => ({ handlers: new Map<string, () => void>() }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({
  useTopic: (destination: string | null, handler: () => void) => { if (destination) live.handlers.set(destination, handler); },
}));

const ticket = {
  number: 17, ref: "T-17", type: "BUG", title: "The Join button does nothing", description: "I click it.\nNothing happens.",
  pageUrl: "/c/chess", status: "WAITING_ON_REPORTER", createdAt: "2026-10-30T10:00:00Z", canReply: true,
  messages: [
    { id: "m1", author: "TEAM", body: "Which **browser** do you use?", delivered: true, createdAt: "2026-10-30T11:00:00Z" },
    { id: "m2", author: "REPORTER", body: "Firefox 140", delivered: false, createdAt: "2026-10-30T11:05:00Z" },
  ],
};

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url="/support/17" path="/support/:number"><TicketPage /></TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TicketPage", () => {
  it("shows the ticket and the conversation, the team's answers in Markdown", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: ticket } as never);
    renderPage();

    expect(await screen.findByRole("heading", { name: "The Join button does nothing" })).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/support/tickets/{number}", { params: { path: { number: 17 } } });
    expect(screen.getByText(/T-17 · Something doesn't work/)).toBeTruthy();
    expect(screen.getAllByText("Waiting for you")).toHaveLength(1);
    // the reply's character counter (FM-1) is a status of its own
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain("We need your answer to carry on.");
    expect(screen.getByText("Clubroom team")).toBeTruthy();
    expect((await screen.findByText("browser")).tagName).toBe("STRONG");
    expect(screen.getByText(/on its way to the team/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "/c/chess" }).getAttribute("href")).toBe("/c/chess");
  });

  it("asks for my answer while the team waits for it", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...ticket, status: "OPEN" } } as never);
    renderPage();
    expect(await screen.findByLabelText("Your reply")).toBeTruthy();
    cleanup();
    vi.mocked(api.GET).mockResolvedValue({ data: ticket } as never);
    renderPage();
    expect(await screen.findByLabelText("Your answer")).toBeTruthy();
  });

  it("says where linked work stands by its release only, never its ref or title (HS-5)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...ticket, status: "RESOLVED", canReply: false,
      linkedWork: [{ ref: "#812", title: "Join button race", state: "DONE", released: true, milestone: "v1.5.0" }] } } as never);
    renderPage();
    expect((await screen.findByRole("status")).textContent).toBe("Released in v1.5.0");
    expect(screen.queryByText(/#812|Join button race/)).toBeNull();
  });

  it("sends a reply and asks again when a notification arrives", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...ticket, status: "OPEN" } } as never);   // waiting asks for "Your answer"
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "m3", author: "REPORTER", body: "On Linux" } } as never);
    renderPage();

    fireEvent.change(await screen.findByLabelText("Your reply"), { target: { value: "On Linux" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/support/tickets/{number}/messages",
      { params: { path: { number: 17 } }, body: { body: "On Linux" } }));
    await waitFor(() => expect((screen.getByLabelText("Your reply") as HTMLTextAreaElement).value).toBe(""));
    const calls = vi.mocked(api.GET).mock.calls.length;
    live.handlers.get("/user/queue/notifications")!();
    await waitFor(() => expect(vi.mocked(api.GET).mock.calls.length).toBeGreaterThan(calls));
  });

  it("reopens a Done request with what's still wrong", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...ticket, status: "RESOLVED", canReply: false, canReopen: true, messages: [] } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "m3", author: "REPORTER", body: "Still broken" } } as never);
    renderPage();

    expect(await screen.findByText("Done")).toBeTruthy();
    expect(screen.getByText("This request is closed.")).toBeTruthy();
    expect(screen.queryByLabelText("Your reply")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    fireEvent.change(screen.getByLabelText("What's still wrong?"), { target: { value: "Still broken" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/support/tickets/{number}/reopen",
      { params: { path: { number: 17 } }, body: { body: "Still broken" } }));
  });

  it("offers a new question that follows it once it can't be reopened", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...ticket, status: "DECLINED", reason: "It's outside what Clubroom does.", canReply: false, messages: [] } } as never);
    renderPage();

    expect((await screen.findByRole("status")).textContent).toBe("Not planned: It's outside what Clubroom does.");
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
    expect(screen.getByRole("link", { name: "New request" }).getAttribute("href")).toBe("/support/new?follows=17");
  });

  it("a reply to a request closed meanwhile says so, and New request takes the reply box's place", async () => {
    vi.mocked(api.GET).mockResolvedValueOnce({ data: { ...ticket, status: "OPEN" } } as never)
      .mockResolvedValue({ data: { ...ticket, status: "RESOLVED", canReply: false, canReopen: false } } as never);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "TICKET_CLOSED", detail: "Ticket is closed" }));
    renderPage();
    fireEvent.change(await screen.findByLabelText("Your reply"), { target: { value: "One more thing" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This request is closed. If you still need help, send a new one.", expect.anything()));
    expect((await screen.findByRole("link", { name: "New request" })).getAttribute("href")).toBe("/support/new?follows=17");
    expect(screen.queryByLabelText("Your reply")).toBeNull();
    expect(document.body.textContent).not.toMatch(/ticket/i);
  });

  it("says when the ticket isn't there", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(404, { status: 404, code: "NOT_FOUND" }));
    renderPage();
    expect(await screen.findByRole("heading", { name: "This request isn't available." })).toBeTruthy();
  });

  it("says it was sent, and moves focus there, when the form opens it (HR-3)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { ...ticket, number: 214, status: "RECEIVED" } } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TestRouter url="/support/214?sent=1" path="/support/:number"><TicketPage /></TestRouter>
      </QueryClientProvider>,
    );
    const line = await screen.findByText("Request T-214 sent. We'll answer here and by email.");
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("reads a 403 as not available too", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(403, { status: 403 }));
    renderPage();
    expect(await screen.findByRole("heading", { name: "This request isn't available." })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Your requests/ }).getAttribute("href")).toBe("/support");
  });

  it("says it couldn't load, with Try again, on any other failure (Q399-7)", async () => {
    vi.mocked(api.GET).mockRejectedValueOnce(new ApiError(500, { status: 500 })).mockResolvedValue({ data: ticket } as never);
    renderPage();
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load this request");
    expect(screen.queryByText("This request isn't available.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "The Join button does nothing" })).toBeTruthy();
  });

  it("says it couldn't load while offline, not that it isn't there", async () => {
    onlineManager.setOnline(false);
    try {
      vi.mocked(api.GET).mockResolvedValue({ data: ticket } as never);
      renderPage();
      expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load this request");
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("starts the conversation with what I wrote, names its tab, and offers phones a way to the answer box (RQ-5..7, #1464)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: ticket } as never);
    renderPage();
    const items = await screen.findAllByRole("listitem");
    expect(items[0]!.textContent).toContain("You");
    expect(items[0]!.textContent).toContain("I click it.");                                  // the description, first
    await waitFor(() => expect(document.title).toBe("The Join button does nothing · Help & feedback · Clubroom"));
    const answer = screen.getByRole("link", { name: "Answer" });
    expect(answer.className).toContain("pointer-coarse:inline-flex");                       // phones only
    fireEvent.click(answer);
    expect(document.activeElement?.id).toBe("reply");
    expect(screen.getAllByRole("status").some((r) => r.textContent === "We need your answer to carry on.")).toBe(true);   // unchanged
  });
});
