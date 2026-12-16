import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { ReportButton } from "./ReportButton";
import type { Report } from "./api";
import { ReportQueue } from "./ReportQueue";
import { CommunityReportsPage } from "./CommunityReportsPage";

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
  it("keeps a report from a space I can't read to Dismiss and Send to admins, showing none of it (CM2-5, #1079)", async () => {
    renderWith(<ReportQueue query={loaded([{ id: "r1", targetType: "MESSAGE", reason: "SPAM", clubId: "c1", readable: false, excerpt: null,
      link: null, details: null, targetAuthor: { displayName: "Mo" } } as never])} />);
    expect(screen.getByText("You can't read this space. An owner can act on it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark handled" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send to admins" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/send-to-admins", { params: { path: { reportId: "r1" } } }));
    expect(toast.success).toHaveBeenCalledWith("Sent to Clubroom admins. It stays here too.");
  });

  it("shows an archived club's reports to read, with nothing to decide (CM2-4, #1079)", () => {
    renderWith(<ReportQueue readOnly query={loaded([{ id: "r1", targetType: "POST", reason: "SPAM", clubId: "c1", excerpt: "Buy now", link: "/posts/p1",
      targetAuthor: { displayName: "Mo" } }])} />);
    expect(screen.getByText("Buy now")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reports a message with a reason and details, which are required in that order", async () => {
    renderWith(<ReportButton targetType="MESSAGE" targetId="42" />);
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/moderators will look at it/)).toBeTruthy();
    const send = within(dialog).getByRole("button", { name: "Send report" });
    expect(send.hasAttribute("disabled")).toBe(false);                            // KA-5: it says what is missing instead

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

  it("links a reported author to their record where the queue has one, else names them (AP2-20, #1125)", () => {
    const post: Report = { id: "r1", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo Silva", login: "mo" } };
    renderWith(<ReportQueue query={loaded([post])} record={(login) => `/admin/people?q=${login}`} />);
    expect(screen.getByRole("link", { name: "Mo Silva" }).getAttribute("href")).toBe("/admin/people?q=mo");
    cleanup();
    renderWith(<ReportQueue query={loaded([post])} />);
    expect(screen.queryByRole("link", { name: "Mo Silva" })).toBeNull();
    expect(screen.getByText("Mo Silva")).toBeTruthy();
  });

  it("in the Community queue, a reported author links to their profile (#1125, design read)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [{ id: "r2", targetType: "COMMUNITY_POST", reason: "SPAM", excerpt: "Buy now",
      targetAuthor: { displayName: "Mo Silva", login: "mo" } }] } as never);
    renderWith(<CommunityReportsPage />);
    expect((await screen.findByRole("link", { name: "Mo Silva" })).getAttribute("href")).toBe("/u/mo");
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
    fireEvent.click(within(first).getByRole("button", { name: "Mark handled" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/handled", { params: { path: { reportId: "r1" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Marked handled. Everyone who reported it is told."));
    fireEvent.click(within(second).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/dismiss", { params: { path: { reportId: "r2" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Dismissed. Everyone who reported it is told no rule was broken."));
  });

  it("puts focus on the report that takes a decided one's place, then on No open reports (AD-4, #1803)", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "r1" } } as never);
    const r1: Report = { id: "r1", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" } };
    const r2: Report = { id: "r2", targetType: "USER", reason: "HARASSMENT", targetAuthor: { displayName: "Maria Costa" } };
    const client = new QueryClient();
    const view = (list: Report[]) => <QueryClientProvider client={client}><TestRouter><ReportQueue query={loaded(list)} /></TestRouter></QueryClientProvider>;
    const { rerender } = render(view([r1, r2]));
    // AD-5: a person report names the person, never "by" them
    const person = within(screen.getByRole("list", { name: "Reports" })).getAllByRole("listitem")[1]!;
    expect(person.textContent?.replace(/[\u2066-\u2069]/g, "")).toContain("Maria Costa's profile");   // the notice's noun
    expect(person.textContent).not.toMatch(/by .*Maria/);
    fireEvent.click(screen.getAllByRole("button", { name: "Mark handled" })[0]!);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    rerender(view([r2]));                                                    // the queue read again, r1 gone
    await waitFor(() => expect(document.activeElement?.getAttribute("data-report-ids")).toBe("r2"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(2));
    rerender(view([]));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("No open reports"));
  });

  it("says when someone else already decided a report, or it's about me, and reads the queue again (RQ-1, #1448)", async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const report: Report = { id: "r1", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" } };
    render(<QueryClientProvider client={client}><TestRouter><ReportQueue query={loaded([report])} /></TestRouter></QueryClientProvider>);
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(409, { status: 409, code: "REPORT_ALREADY_HANDLED", detail: "Someone already handled this report." }));
    fireEvent.click(screen.getByRole("button", { name: "Mark handled" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Someone already handled this report.", expect.objectContaining({ action: undefined })));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["reports"] });

    invalidate.mockClear();
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(403, { status: 403, code: "REPORT_ABOUT_YOU", detail: "This report is about you, so someone else will decide it." }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This report is about you, so someone else will decide it.", expect.anything()));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["reports"] });
  });

  it("dismissing the last report puts focus on No open reports, though the list is read again first (AE-2, #1864)", async () => {
    let open: Report[] = [{ id: "r9", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" } }];
    const client = new QueryClient();
    let answer: (value: unknown) => void = () => {};
    vi.mocked(api.POST).mockImplementation((() => new Promise((done) => { answer = done; })) as never);
    function Queue() {
      const query = useQuery({ queryKey: ["reports", "admin"], queryFn: async () => open });
      return <ReportQueue query={query} />;
    }
    render(<QueryClientProvider client={client}><TestRouter><Queue /></TestRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    // the report's own closing reaches the list first (a push reads it again) while the decision's answer is on its way
    open = [];
    await act(async () => { await client.invalidateQueries({ queryKey: ["reports"] }); });
    expect(await screen.findByText("No open reports")).toBeTruthy();
    await act(async () => { answer({ data: {} }); });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("No open reports"));
  });

  it("opens at a notice's report: in view, marked and focused; one it can't show says so (NM-3, #1673)", async () => {
    const two: Report[] = [{ id: "r1", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" } },
      { id: "r2", targetType: "POST", reason: "HARASSMENT", excerpt: "Go away", targetAuthor: { displayName: "Zé" } }];
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/admin/reports?report=r2"><ReportQueue query={loaded(two)} /></TestRouter></QueryClientProvider>);
    const card = (await screen.findByText("Go away")).closest("li")!;
    await waitFor(() => expect(document.activeElement).toBe(card));
    expect(card.hasAttribute("data-jump-target")).toBe(true);
    expect(screen.queryByText("This report isn't available.")).toBeNull();
    cleanup();

    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/admin/reports?report=gone"><ReportQueue query={loaded(two)} /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("This report isn't available.")).toBeTruthy();
    cleanup();
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/admin/reports?report=gone"><ReportQueue query={loaded([])} /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("This report isn't available.")).toBeTruthy();
    expect(screen.getByText("No open reports")).toBeTruthy();
  });

  it("shows a thing reported several times as one row: how many, why, every note, since when; one decision (MO-13, G-6)", async () => {
    const now = new Date();
    const grouped: Report = { id: "r3", targetType: "COMMUNITY_POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" },
      details: "newest", group: { reportIds: ["r3", "r2", "r1"], reporters: 3, notes: ["newest", "older"], firstReportedAt: now.toISOString(),
        reasons: [{ reason: "SPAM", count: 2 }, { reason: "HARASSMENT", count: 1 }] } };
    renderWith(<ReportQueue query={loaded([grouped])} />);
    const row = within(screen.getByRole("list", { name: "Reports" })).getByRole("listitem");
    expect(within(row).getByText("3 reports · Spam (2), Harassment (1)")).toBeTruthy();
    expect(row.textContent).toContain(`reported first ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Lisbon" }).format(now)}`);
    expect(within(row).getAllByText(/^“/).map((p) => p.textContent)).toEqual(["“newest”", "“older”"]);
    expect(within(row).queryByText("Spam")).toBeNull();                 // the reasons are on the count line, no single badge
    fireEvent.click(within(row).getByRole("button", { name: "Mark handled" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/reports/{reportId}/handled", { params: { path: { reportId: "r3" } } }));
    expect(api.POST).toHaveBeenCalledTimes(1);
  });

  it("opens at a grouped row from any of its reports' notices (G-7)", async () => {
    const grouped: Report = { id: "r3", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" },
      group: { reportIds: ["r3", "r1"], reporters: 2, notes: [], firstReportedAt: "2026-12-15T14:05:00Z", reasons: [{ reason: "SPAM", count: 2 }] } };
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/admin/reports?report=r1"><ReportQueue query={loaded([grouped])} /></TestRouter></QueryClientProvider>);
    const card = (await screen.findByText("Buy now")).closest("li")!;
    await waitFor(() => expect(document.activeElement).toBe(card));
    expect(screen.queryByText("This report isn't available.")).toBeNull();
  });

  it("says who already sent a report to the admins, in the server's words (RQ-1, #1673)", async () => {
    renderWith(<ReportQueue query={loaded([{ id: "r1", targetType: "POST", reason: "SPAM", clubId: "c1", excerpt: "Buy now", targetAuthor: { displayName: "Mo" } }])} />);
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(409, { status: 409, code: "REPORT_ALREADY_SENT", detail: "Marta already sent this to admins." }));
    fireEvent.click(await screen.findByRole("button", { name: "Send to admins" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Marta already sent this to admins.", expect.anything()));
  });

  it("keeps the general words, with Try again, when the server fails, and Dismiss and Handled stay focusable while it works", async () => {
    let fail: (error: unknown) => void = () => {};
    renderWith(<ReportQueue query={loaded([{ id: "r1", targetType: "POST", reason: "SPAM", excerpt: "Buy now", targetAuthor: { displayName: "Mo" } }])} />);
    vi.mocked(api.POST).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }) as never);
    fireEvent.click(screen.getByRole("button", { name: "Mark handled" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Dismiss" }).getAttribute("aria-disabled")).toBe("true"));
    expect(screen.getByRole("button", { name: "Mark handled" }).hasAttribute("disabled")).toBe(false);   // FC2-5: focus stays
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));                              // ignored while it works
    expect(api.POST).toHaveBeenCalledTimes(1);
    fail(new ApiError(500, { status: 500 }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Something went wrong on our side. Try again.",
      expect.objectContaining({ action: expect.objectContaining({ label: "Try again" }) })));
  });

  it("removes a reported post from the club queue in one step, with a reason, and marks it handled (OM-4, #1185)", async () => {
    vi.mocked(api.POST).mockResolvedValue({} as never);
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderWith(<ReportQueue query={loaded([
      { id: "r1", targetType: "POST", targetId: "p1", clubId: "c1", reason: "SPAM", excerpt: "Buy now", link: "/posts/p1", targetAuthor: { displayName: "Mo" } },
    ])} />);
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
    expect(screen.queryByRole("button", { name: "Mark handled" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove picture" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Remove picture" }) as HTMLButtonElement;
    fireEvent.click(confirm);                                                                    // a reason first
    expect(await screen.findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Reason/ }), { target: { value: "Graphic" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/reports/{reportId}/remove-picture",
      { params: { path: { reportId: "r9" } }, body: { reason: "Graphic" } }));
  });
});
