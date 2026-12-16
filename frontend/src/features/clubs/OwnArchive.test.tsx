import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { ArchivedBanner } from "./ArchivedBanner";
import { ArchivedNotice } from "./ArchivedNotice";
import { ArchiveOwnClub } from "./ArchiveOwnClub";
import { ownArchiveLines } from "./ownArchive";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/shared/lib/publicPages", () => ({ refreshPublicPages: vi.fn() }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function wrap(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

const robot = { id: "c1", slug: "robot-lab", name: "Robot Lab", status: "ACTIVE" };

describe("an owner archives the club (CM2-11, #1393)", () => {
  it("says only the non-zero consequences, in one, many and names", () => {
    expect(ownArchiveLines({ members: 48, futureEvents: 2, peopleGoing: 31, activeInviteLinks: 3, pendingRequests: 4,
      coOwners: [{ displayName: "Ana" }, { displayName: "Rui" }] })).toEqual([
      "48 members are told.",
      "2 upcoming events are cancelled, and the 31 people going are told.",
      "3 invite links stop working.",
      "4 waiting join requests are closed.",
      "Your co-owners Ana and Rui are told.",
    ]);
    expect(ownArchiveLines({ members: 1, futureEvents: 1, peopleGoing: 1, activeInviteLinks: 1, pendingRequests: 1, coOwners: [{ displayName: "Ana" }] })).toEqual([
      "1 member is told.", "1 upcoming event is cancelled, and the 1 person going is told.", "1 invite link stops working.",
      "1 waiting join request is closed.", "Your co-owner Ana is told.",
    ]);
    expect(ownArchiveLines({ members: 0, futureEvents: 0, activeInviteLinks: 0, pendingRequests: 0, coOwners: [] })).toEqual([]);
  });

  it("confirms with the live counts and an optional reason, then says until when it can be restored", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { members: 48, futureEvents: 0, activeInviteLinks: 0, pendingRequests: 0, coOwners: [] } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { ...robot, status: "ARCHIVED", restoreUntil: "2027-01-12T12:00:00Z" } } as never);
    wrap(<ArchiveOwnClub club={robot} />);
    expect(screen.getByText(/Archiving closes Robot Lab: members can still read everything/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Archive Robot Lab…" }));
    expect(await screen.findByText("48 members are told.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Why? (optional; members see it)"), { target: { value: "We're taking a break" } });
    fireEvent.click(screen.getByRole("button", { name: "Archive Robot Lab" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/archive",
      { params: { path: { clubId: "c1" } }, body: { reason: "We're taking a break" } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^Robot Lab is archived\. You can restore it until Tue 12 Jan( \d{4})?\.$/)));
  });

  it("says it's counting, then that counting failed, with the button working throughout (OA-1)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("offline"));
    wrap(<ArchiveOwnClub club={robot} />);
    fireEvent.click(screen.getByRole("button", { name: "Archive Robot Lab…" }));
    expect(screen.getByText("Counting what this affects…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive Robot Lab" })).toBeTruthy();
    expect(await screen.findByText("Couldn't count what this affects. Members are still told.", {}, { timeout: 5000 })).toBeTruthy();
  });

  it("says when it's already archived, and isn't offered while waiting for review", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: {} } as never);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "CLUB_ALREADY_ARCHIVED" }));
    wrap(<ArchiveOwnClub club={robot} />);
    fireEvent.click(screen.getByRole("button", { name: "Archive Robot Lab…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Archive Robot Lab" }));
    expect(await screen.findByText("Robot Lab is already archived.")).toBeTruthy();
    cleanup();
    wrap(<ArchiveOwnClub club={{ ...robot, status: "PENDING_APPROVAL" }} />);
    expect(screen.queryByRole("button", { name: "Archive Robot Lab…" })).toBeNull();
  });
});

describe("owners restore within 30 days (CM2-11)", () => {
  const archived = { ...robot, status: "ARCHIVED", restoreUntil: "2099-01-12T12:00:00Z", archiveReason: "Taking a break" };
  const as = (owner: boolean) => vi.mocked(api.GET).mockResolvedValue({ data: { member: true, owner, roles: [], permissions: [] } } as never);

  it("says it's archived without the on-demand part, so a failed load still says so (P648-1)", () => {
    wrap(<ArchivedNotice club={archived} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("This club is archived");
    expect(status.textContent).toContain("Taking a break.");
    expect(status.textContent).toContain("Everything stays readable, but nothing new can be posted, and nobody can join.");
  });

  it("offers Restore to owners, with IL-3's toast", async () => {
    as(true);
    vi.mocked(api.POST).mockResolvedValue({ data: { ...robot } } as never);
    wrap(<ArchivedBanner club={archived} />);
    expect(screen.getByText("Taking a break.")).toBeTruthy();
    expect(await screen.findByText(/You can restore it until .* 12 Jan( \d{4})?\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Restore Robot Lab…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore club" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/restore", { params: { path: { clubId: "c1" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Robot Lab is open again. Invite links made before the archive don't work any more.",
      expect.objectContaining({ action: expect.objectContaining({ label: "Make a new link" }) })));
  });

  it("says when the 30 days have passed", async () => {
    as(true);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "CLUB_RESTORE_EXPIRED" }));
    wrap(<ArchivedBanner club={archived} />);
    fireEvent.click(await screen.findByRole("button", { name: "Restore Robot Lab…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore club" }));
    expect(await screen.findByText("It's been more than 30 days, so Robot Lab can't be restored. Anyone who was in it can ask to revive it.")).toBeTruthy();
  });

  it("an admin who isn't an owner gets no Restore here, and sees until when the owners can (OA-2)", async () => {
    as(false);
    wrap(<ArchivedBanner club={archived} />);
    expect(await screen.findByText(/^Its owners can restore it until .* 12 Jan( \d{4})?\.$/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restore Robot Lab…" })).toBeNull();
  });

  it("members get no date: the owners can still restore it while restorable, else the revival offer (OA-2)", async () => {
    as(false);
    const member = { ...archived, restoreUntil: null };
    const { unmount } = wrap(<ArchivedBanner club={{ ...member, restorable: true }} />);
    expect(await screen.findByText("Its owners can still restore it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ask to revive…" })).toBeNull();
    unmount();
    wrap(<ArchivedBanner club={{ ...member, restorable: false }} />);
    expect(await screen.findByRole("button", { name: "Ask to revive…" })).toBeTruthy();
    expect(screen.queryByText(/can still restore/)).toBeNull();
  });

  it("a club Clubroom's admins archived: owners are told only they can restore it, members get no restore line", async () => {
    const byAdmins = { ...archived, restoreUntil: null, restorable: true, archivedBy: "ADMIN" as const, archiveReason: "Spam reports",
      eras: [{ number: 1, startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-12-13T12:00:00Z" }] };
    as(true);
    const { unmount } = wrap(<ArchivedBanner club={byAdmins} />);
    expect(await screen.findByText("Clubroom's admins archived Robot Lab on 13 Dec.")).toBeTruthy();
    expect(screen.getByText("Only they can restore it. If you think this is a mistake, write to us in Help & feedback.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Help & feedback" }).getAttribute("href")).toContain("/support/new");
    expect(screen.queryByRole("button", { name: /^Restore/ })).toBeNull();
    expect(screen.queryByText(/can still restore/)).toBeNull();
    unmount();
    as(false);
    wrap(<ArchivedBanner club={byAdmins} />);
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(screen.queryByText(/restore/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask to revive…" })).toBeNull();
  });

  it("Settings › Ownership's card says the same as the banner once archived", async () => {
    wrap(<ArchiveOwnClub club={{ ...archived, restoreUntil: null, restorable: true, archivedBy: "ADMIN" }} />);
    expect(await screen.findByText(/^Clubroom's admins archived Robot Lab/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Archive/ })).toBeNull();
    cleanup();
    wrap(<ArchiveOwnClub club={archived} />);
    expect(await screen.findByRole("button", { name: "Restore Robot Lab…" })).toBeTruthy();
  });

  it("a stale Restore on a club the admins archived says so (CLUB_ARCHIVED_BY_ADMIN)", async () => {
    as(true);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(403, { status: 403, code: "CLUB_ARCHIVED_BY_ADMIN" }));
    wrap(<ArchivedBanner club={archived} />);
    fireEvent.click(await screen.findByRole("button", { name: "Restore Robot Lab…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Restore club" }));
    expect(await screen.findByText("Clubroom's admins archived Robot Lab, so only they can restore it.")).toBeTruthy();
  });

  it("past the 30 days, owners are told why above the revival offer; members get only the offer", async () => {
    const past = { ...archived, restoreUntil: null, restorable: false };
    as(true);
    const { unmount } = wrap(<ArchivedBanner club={past} />);
    expect(await screen.findByText("It's been more than 30 days, so Robot Lab can't be restored. Anyone who was in it can ask to revive it.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Ask to revive…" })).toBeTruthy();
    unmount();
    as(false);
    wrap(<ArchivedBanner club={past} />);
    expect(await screen.findByRole("button", { name: "Ask to revive…" })).toBeTruthy();
    expect(screen.queryByText(/more than 30 days/)).toBeNull();
  });

  it("an older server without restorable keeps today's revival offer for members", async () => {
    as(false);
    wrap(<ArchivedBanner club={{ ...archived, restoreUntil: null }} />);
    expect(await screen.findByRole("button", { name: "Ask to revive…" })).toBeTruthy();
  });
});
