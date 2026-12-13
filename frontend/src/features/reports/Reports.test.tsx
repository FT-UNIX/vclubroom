import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ReportButton } from "./ReportButton";
import type { Report } from "./api";
import { ReportQueue } from "./ReportQueue";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

/** A loaded query, as the report pages pass it (#1137). */
const loaded = (data: Report[]) => ({ data, isPending: false, isError: false, isRefetching: false, refetch: () => undefined });

function renderWith(ui: React.ReactNode) {
  vi.mocked(api.POST).mockResolvedValue({ data: { id: "r1" } } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{ui}</TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("reports (E25-S02)", () => {
  it("reports a message with a reason and details, which are required in that order", async () => {
    renderWith(<ReportButton targetType="MESSAGE" targetId="42" />);
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/moderators will look at it/)).toBeTruthy();
    const send = within(dialog).getByRole("button", { name: "Send report" });
    expect(send.hasAttribute("disabled")).toBe(true);

    fireEvent.click(within(dialog).getByRole("radio", { name: "Harassment or bullying" }));
    fireEvent.change(within(dialog).getByLabelText(/Anything else/), { target: { value: " third time " } });
    fireEvent.click(send);
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports",
      { body: { targetType: "MESSAGE", targetId: "42", reason: "HARASSMENT", details: "third time" } }));
  });

  it("says a Community emoji's report goes to admins (E39-S02)", async () => {
    renderWith(<ReportButton targetType="EMOJI" targetId="e1" toAdmins />);
    fireEvent.click(screen.getByRole("button", { name: "Report to admins" }));
    expect(await screen.findByText(/The platform's admins will look at it/)).toBeTruthy();
  });

  it("lists open reports without the reporter, and dismisses or marks one handled", async () => {
    renderWith(<ReportQueue query={loaded([
      { id: "r1", targetType: "POST", reason: "SPAM", excerpt: "Buy now", link: "/posts/p1", targetAuthor: { displayName: "Mo" }, details: "again" },
      { id: "r2", targetType: "COMMENT", reason: "OTHER", deleted: true, link: "/posts/p2", targetAuthor: { displayName: "Cy" } },
    ])} />);

    const [first, second] = within(screen.getByRole("list", { name: "Reports" })).getAllByRole("listitem");
    expect(within(first).getByText("Buy now")).toBeTruthy();
    expect(within(first).getByRole("link", { name: "Open" }).getAttribute("href")).toBe("/posts/p1");
    expect(within(second).getByText("Already deleted.")).toBeTruthy();
    fireEvent.click(within(first).getByRole("button", { name: "Handled" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/handled", { params: { path: { reportId: "r1" } } }));
    fireEvent.click(within(second).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/dismiss", { params: { path: { reportId: "r2" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Dismissed. The reporter is told we didn't find a rule broken."));
  });

  it("removes a reported post from the club queue in one step, with a reason, and marks it handled (OM-4, #1185)", async () => {
    vi.mocked(api.POST).mockResolvedValue({} as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderWith(<ReportQueue isPending={false} reports={[
      { id: "r1", targetType: "POST", targetId: "p1", clubId: "c1", reason: "SPAM", excerpt: "Buy now", link: "/posts/p1", targetAuthor: { displayName: "Mo" } },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Remove Mo's post?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: "9. No spam, scams or piracy" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove post" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/posts/{postId}",
      { params: { path: { postId: "p1" } }, body: { reason: "Rule 9: No spam, scams or piracy" } }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/handled", { params: { path: { reportId: "r1" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Post removed. The author is told."));
  });

  it("shows a reported picture as it was, and removes it only with a reason (E42-S02)", async () => {
    vi.mocked(api.POST).mockResolvedValue({} as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><ReportQueue query={loaded([
      { id: "r9", targetType: "PROFILE_PICTURE", reason: "INAPPROPRIATE", pictureUrl: "https://media/p.png", link: "/u/mo", targetAuthor: { displayName: "Mo" } },
    ])} /></TestRouter></QueryClientProvider>);
    expect(screen.getByRole("img", { name: "Reported picture of Mo" }).getAttribute("src")).toBe("https://media/p.png");
    expect(screen.queryByRole("button", { name: "Handled" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Remove picture" }) as HTMLButtonElement;
    fireEvent.click(confirm);                                                                    // a reason first
    expect(await screen.findByText("Write a reason first.")).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), { target: { value: "Graphic" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/reports/{reportId}/remove-picture",
      { params: { path: { reportId: "r9" } }, body: { reason: "Graphic" } }));
  });
});
