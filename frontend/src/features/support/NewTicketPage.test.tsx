import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { NewTicketPage } from "./NewTicketPage";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// #1385: the request's draft is read once the person is known
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "ana" } }) }));

let router: import("@/shared/navigation/testing").TestRouterHandle | undefined;
function renderPage(url = "/support/new?from=%2Fc%2Fchess%3Ftab%3Devents") {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url={url} path="/support/new" routes={{ "/support/:number": <p>Ticket page</p>, "/support": <p>Help hub</p> }}
                  onReady={(handle) => { router = handle; }}><NewTicketPage /></TestRouter>
    </QueryClientProvider>,
  );
}

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const send = () => screen.getByRole("button", { name: "Send request" }) as HTMLButtonElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("NewTicketPage", () => {
  it("doesn't say it follows T-214 until the server keeps that link (#1463, was F399-8)", () => {
    renderPage("/support/new?follows=214");
    expect(screen.queryByText(/^Follows/)).toBeNull();
    expect(screen.queryByRole("link", { name: "T-214" })).toBeNull();
  });

  it("keeps Send request reachable while it sends, and sends once (F399-9)", async () => {
    vi.mocked(api.POST).mockReturnValue(new Promise(() => {}) as never);
    renderPage();
    fireEvent.click(screen.getByRole("radio", { name: /An idea/ }));
    fill("Title", "Dark mode");
    fill("Details", "A darker theme for the evening.");
    fireEvent.click(send());
    const busy = await screen.findByRole("button", { name: "Sending…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(false);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(busy);
    expect(api.POST).toHaveBeenCalledTimes(1);
  });

  it("sends a bug with the page it came from and the browser, then opens the ticket", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { number: 17, ref: "T-17" } } as never);
    renderPage();

    fireEvent.click(send());                                                            // #1702: what's missing, at its field
    expect(screen.getByText("Choose what it's about.")).toBeTruthy();
    expect(screen.getAllByText("Fill this in.")).toHaveLength(2);
    fireEvent.click(screen.getByRole("radio", { name: /Something doesn't work/ }));
    fill("Title", "The Join button does nothing");
    fill("Details", "I click it and nothing happens.");
    expect(screen.getByText("Your browser's name and version are sent with it.")).toBeTruthy();
    fireEvent.click(send());

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/support/tickets", { body: {
        type: "BUG", title: "The Join button does nothing", description: "I click it and nothing happens.",
        pageUrl: "/c/chess?tab=events", userAgent: navigator.userAgent,
      } }));
    expect(toast.success).not.toHaveBeenCalled();                                // HR-3: said on the request's page
    expect(await screen.findByText("Ticket page")).toBeTruthy();
  });

  it("leaves the page and the browser out when they don't apply or aren't wanted", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { number: 18, ref: "T-18" } } as never);
    renderPage();

    fireEvent.click(screen.getByRole("radio", { name: /An idea/ }));
    fill("Title", "Dark calendar");
    fill("Details", "A darker theme for the evening.");
    fireEvent.click(screen.getByRole("checkbox", { name: /Include the page I was on/ }));
    fireEvent.click(send());

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/support/tickets", { body: {
        type: "SUGGESTION", title: "Dark calendar", description: "A darker theme for the evening.", pageUrl: undefined, userAgent: undefined,
        follows: undefined,
      } }));
  });

  it("ignores a page outside the app", () => {
    renderPage("/support/new?from=https%3A%2F%2Fevil.example");
    expect(screen.queryByLabelText(/Include the page I was on/)).toBeNull();
  });

  it("says when sending failed, in its own words", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(500, { status: 500, detail: "Raw server words" }));
    renderPage("/support/new");

    fireEvent.click(screen.getByRole("radio", { name: /A question/ }));
    fill("Title", "How do I leave a club?");
    fill("Details", "I can't find it.");
    fireEvent.click(send());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const said = String(vi.mocked(toast.error).mock.calls[0]![0]);
    expect(said).toBe("Something went wrong on our side. Try again.");          // failureText's words for a 5xx
  });

  it("says the daily limit by the button, with the server's number and a way to my requests (HQ-1)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(422, { status: 422, code: "TICKET_LIMIT_REACHED",
      detail: "You have sent 5 tickets in the last 24 hours. Please try again tomorrow." }));
    renderPage("/support/new");

    fireEvent.click(screen.getByRole("radio", { name: /Privacy or my data/ }));
    // #1593: the privacy page, then what to ask here, and the 30-day promise
    const line = screen.getByRole("link", { name: "privacy page" }).closest("p")!;
    expect(line.getAttribute("class")).toContain("text-muted-foreground");
    expect(line.textContent?.replace(/\s+/g, " ")).toBe("What we keep and why is on the privacy page. Ask here for a copy, a correction or deletion. We'll do it within 30 days.");
    expect(screen.getByRole("link", { name: "privacy page" }).getAttribute("href")).toBe("/privacy");
    fill("Title", "A copy of my data");
    fill("Details", "Everything.");
    fireEvent.click(send());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("You've sent 5 requests today. Try again tomorrow, or add to one you've already sent.");
    expect(alert.querySelector("a")?.getAttribute("href")).toBe("/support");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends what happened from Tell us about it, minus what I remove (HR-6)", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { number: 19, ref: "T-19" } } as never);
    renderPage("/support/new?type=BUG&from=%2Fc%2Fchess&at=2026-12-13T10%3A00%3A00.000Z&errorId=7f3a91");

    expect((screen.getByRole("radio", { name: /Something doesn't work/ }) as HTMLInputElement).getAttribute("aria-checked")).toBe("true");
    const box = screen.getByRole("region", { name: "Sent with your request" });
    expect(box.textContent).toContain("Page: /c/chess");
    expect(box.textContent).toContain("Error ID: 7f3a91");
    fireEvent.click(screen.getByRole("button", { name: "Remove Page" }));
    expect(box.textContent).not.toContain("/c/chess");
    fill("Title", "The Join button does nothing");
    fill("Details", "I click it.");
    fireEvent.click(send());

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/support/tickets", { body: expect.objectContaining({
      type: "BUG", pageUrl: undefined, userAgent: navigator.userAgent,
      description: "I click it.\n\nTime: 2026-12-13T10:00:00.000Z\nError ID: 7f3a91",
    }) }));
  });

  it("keeps one draft per type, and never puts one into a request that came filled in (#1385)", async () => {
    setSignedInAs("ana");
    try {
      renderPage("/support/new?type=BUG");
      fill("Title", "Join does nothing");
      cleanup();
      renderPage("/support/new?type=SUGGESTION");                        // an idea: the bug's draft isn't here
      await new Promise((done) => setTimeout(done, 20));
      expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
      cleanup();
      renderPage("/support/new?type=BUG&errorId=7f3a91&at=2026-12-13T10%3A00%3A00Z");   // "Tell us about it": filled in
      await new Promise((done) => setTimeout(done, 20));
      expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
      cleanup();
      renderPage("/support/new?type=BUG");                                // the bug's own draft is still there
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Join does nothing"));
    } finally {
      sessionStorage.clear();
      setSignedInAs(undefined);
    }
  });

  it("switching the type keeps each type's own draft, never one written over by the other (HW-4, #1842)", async () => {
    setSignedInAs("ana");
    try {
      renderPage("/support/new?type=BUG");
      await new Promise((done) => setTimeout(done, 20));
      fill("Title", "Join does nothing");
      fireEvent.click(screen.getByRole("radio", { name: /An idea/ }));            // the bug's text stays with the bug
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe(""));
      fill("Title", "Dark mode for the calendar");
      fireEvent.click(screen.getByRole("radio", { name: /Something doesn't work/ }));
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Join does nothing"));
      fireEvent.click(screen.getByRole("radio", { name: /An idea/ }));
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Dark mode for the calendar"));
    } finally {
      sessionStorage.clear();
      setSignedInAs(undefined);
    }
  });

  it("text written before a type is chosen goes with the first type picked (HW-4)", async () => {
    setSignedInAs("ana");
    try {
      renderPage("/support/new");
      await new Promise((done) => setTimeout(done, 20));
      fill("Title", "Not sure where this goes");
      fireEvent.click(screen.getByRole("radio", { name: /A question/ }));
      await new Promise((done) => setTimeout(done, 20));
      expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Not sure where this goes");
    } finally {
      sessionStorage.clear();
      setSignedInAs(undefined);
    }
  });

  it("keeps what's written on this device, and leaving asks Discard this request?, which drops it (RQ-4, #1464, HR-3)", async () => {
    setSignedInAs("ana");
    try {
      renderPage("/support/new");
      fill("Title", "Dark mode");
      fill("Details", "A darker theme for the evening.");
      cleanup();
      renderPage("/support/new");                                         // back later: it's still there
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Dark mode"));
      expect((screen.getByLabelText("Details") as HTMLTextAreaElement).value).toBe("A darker theme for the evening.");
      cleanup();

      renderPage("/support/new");                                         // one page, start to leave
      await waitFor(() => expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Dark mode"));
      const page = router!;
      await act(async () => { void page.navigate("/support"); });
      expect(await screen.findByRole("heading", { name: "Discard this request?" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
      expect(await screen.findByText("Help hub")).toBeTruthy();
      cleanup();
      renderPage("/support/new");                                         // discarded: an empty form
      await new Promise((done) => setTimeout(done, 20));
      expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
    } finally {
      sessionStorage.clear();
      setSignedInAs(undefined);
    }
  });
});
