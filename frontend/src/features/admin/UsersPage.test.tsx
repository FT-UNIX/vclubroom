import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { UsersPage } from "./UsersPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const users = [
  { id: "u-me", login: "admin", displayName: "Alice Admin", provider: "LOCAL", role: "ADMIN", status: "ACTIVE", createdAt: "2026-10-01T10:00:00Z" },
  { id: "u-nina", login: "nina", displayName: "Nina Partner", email: "nina@example.test", provider: "LOCAL", role: "USER", status: "ACTIVE", createdAt: "2026-10-02T10:00:00Z", twoFactorEnabled: true },
  { id: "u-sam", login: "sam", displayName: "Sam Student", provider: "FORTY_TWO", role: "USER", status: "DISABLED", createdAt: "2026-10-03T10:00:00Z", lastLoginAt: "2026-10-20T10:00:00Z" },
];

function renderPage(list: object[] = users) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/me" ? { id: "u-me", login: "admin", admin: true } : { items: list, page: 0, size: 50, totalElements: list.length },
  })) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { ...users[1], id: "u-new", login: "omar", displayName: "Omar" } } as never);
  vi.mocked(api.PATCH).mockResolvedValue({ data: users[1] } as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><UsersPage /></TestRouter></QueryClientProvider>);
}

/** AP2-24 (#1125): admin rights are in the row's "More for {name}" menu, away from Disable. */
async function adminRole(name: string, action: "Make admin" | "Remove admin") {
  fireEvent.click(within(await row(name)).getByRole("button", { name: `More for ${name}` }));
  fireEvent.click(await screen.findByRole("menuitem", { name: `${action}…` }));
}

const row = async (name: string) => (await screen.findByText(name, {}, { timeout: 3000 })).closest("li") as HTMLElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("UsersPage", () => {
  it("lists every account with its kind, role and status; my own row has no actions", async () => {
    renderPage();

    const me = await row("Alice Admin");
    await waitFor(() => expect(within(me).getByText("You")).toBeTruthy());
    expect(within(me).queryByRole("button")).toBeNull();
    expect(within(await row("Sam Student")).getByText("42")).toBeTruthy();
    expect(within(await row("Sam Student")).getByText("Disabled")).toBeTruthy();
    expect(within(await row("Sam Student")).queryByRole("button", { name: /Reset password/ })).toBeNull();   // a 42 account
    expect(within(me).getByText("Another admin changes your own role or status.")).toBeTruthy();       // AJ-1
  });

  it("offers no password or two-factor reset on another admin, and says why once (AJ-1, #1525)", async () => {
    const rui = { id: "u-rui", login: "rui", displayName: "Rui Costa", provider: "LOCAL", role: "ADMIN", status: "ACTIVE", createdAt: "2026-10-04T10:00:00Z", twoFactorEnabled: true };
    renderPage([...users, rui]);
    const other = await row("Rui Costa");
    expect(within(other).queryByRole("button", { name: /Reset password/ })).toBeNull();
    expect(within(other).queryByRole("button", { name: "Reset two-factor login" })).toBeNull();
    expect(within(other).queryByRole("button", { name: "Restore access" })).toBeNull();
    expect(screen.getAllByText("Admins' passwords and two-factor are reset by Clubroom's owner, outside the console.")).toHaveLength(1);
    expect(within(await row("Nina Partner")).getByRole("button", { name: /Reset password/ })).toBeTruthy();   // not an admin
  });

  it("the reset dialog promises an email only to someone with an address (AR-1, #1880)", async () => {
    const noEmail = { ...users[1], id: "u-omar", login: "omar", displayName: "Omar Local", email: undefined };
    renderPage([...users, noEmail]);
    fireEvent.click(within(await row("Nina Partner")).getByRole("button", { name: /Reset password/ }));
    let dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Nina gets an email.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(within(await row("Omar Local")).getByRole("button", { name: /Reset password/ }));
    dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Omar has no email, so give them the new password yourself.");
    expect(dialog.textContent).not.toContain("gets an email");
  });

  it("says before any press that the only admin can't stop being one, with Remove admin aria-disabled (#1525)", async () => {
    const rui = { id: "u-rui", login: "rui", displayName: "Rui Costa", provider: "LOCAL", role: "ADMIN", status: "ACTIVE", createdAt: "2026-10-04T10:00:00Z", twoFactorEnabled: true, onlyAdmin: true };
    renderPage([users[1], rui]);
    await adminRole("Rui Costa", "Remove admin");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Rui is Clubroom's only admin. Make someone else an admin first.")).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: "Remove admin" });
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "Leaving the team" } });
    fireEvent.click(confirm);
    expect(api.PATCH).not.toHaveBeenCalled();
  });

  it("makes an admin, disables and enables an account, each after a confirm with a reason (#1251)", async () => {
    renderPage();

    expect(within(await row("Nina Partner")).queryByRole("button", { name: "Make admin" })).toBeNull();   // AP2-24: never beside Disable
    await adminRole("Nina Partner", "Make admin");
    const making = await screen.findByRole("dialog");
    expect(within(making).getByText("Admins can see and change everything in Admin. Everything they do is logged with their name. "
      + "Nina will be logged out everywhere and asked to turn on two-factor login. Other admins are told, with your reason.")).toBeTruthy();   // AD-1, IP-5
    fireEvent.click(within(making).getByRole("button", { name: "Make admin" }));
    expect(await within(making).findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    expect(api.PATCH).not.toHaveBeenCalled();
    fireEvent.change(within(making).getByLabelText("Reason (required)"), { target: { value: "Runs the welcome week" } });
    fireEvent.click(within(making).getByRole("button", { name: "Make admin" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/admin/users/{userId}",
      { params: { path: { userId: "u-nina" } }, body: { platformRole: "ADMIN", status: undefined, reason: "Runs the welcome week" } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast.success).toHaveBeenCalledWith("Nina Partner is an admin.");

    fireEvent.click(within(await row("Nina Partner")).getByRole("button", { name: "Disable" }));
    const disabling = await screen.findByRole("dialog");
    expect(within(disabling).getByText(/Their personal tokens and the apps they allowed are paused, and work again if you enable the account\./)).toBeTruthy();   // AF-10, U-243
    fireEvent.click(within(disabling).getByRole("button", { name: "Disable account" }));   // U-21: a reason first
    expect(await screen.findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    fireEvent.change(within(disabling).getByLabelText("Reason (required)"), { target: { value: "Left the school" } });
    fireEvent.click(within(disabling).getByRole("button", { name: "Disable account" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/admin/users/{userId}",
      { params: { path: { userId: "u-nina" } }, body: { platformRole: undefined, status: "DISABLED", reason: "Left the school" } }));

    fireEvent.click(within(await row("Sam Student")).getByRole("button", { name: "Enable" }));
    const enabling = await screen.findByRole("dialog");                                                  // R9A-5: not one silent click
    expect(within(enabling).getByText("They can log in again, as a member.")).toBeTruthy();                 // AF-10, U-242
    expect(within(enabling).getByRole("heading", { name: "Enable Sam Student's account?" })).toBeTruthy();
    fireEvent.change(within(enabling).getByLabelText("Reason (required)"), { target: { value: "Disabled by mistake" } });
    fireEvent.click(within(enabling).getByRole("button", { name: "Enable account" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/admin/users/{userId}",
      { params: { path: { userId: "u-sam" } }, body: { platformRole: undefined, status: "ACTIVE", reason: "Disabled by mistake" } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Sam Student can log in again."));   // #1064: says it's done
  });

  it("Esc on the admin-role confirm puts focus on this row's \"…\", not another row's or the page (1125-1)", async () => {
    const omar = { ...users[1], id: "u-omar", login: "omar", displayName: "Omar Local", email: undefined };
    renderPage([...users, omar]);
    fireEvent.click(within(await row("Nina Partner")).getByRole("button", { name: "More for Nina Partner" }));   // opened first
    fireEvent.keyDown(await screen.findByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await adminRole("Omar Local", "Make admin");
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const omarsMore = within(await row("Omar Local")).getByRole("button", { name: "More for Omar Local" });
    await waitFor(() => expect(document.activeElement).toBe(omarsMore));
  });

  it("says what disabling or removing an admin does, and that other admins hear of it (AD-2, AD-3, AF-10)", async () => {
    const rui = { id: "u-rui", login: "rui", displayName: "Rui Costa", provider: "LOCAL", role: "ADMIN", status: "ACTIVE", createdAt: "2026-10-04T10:00:00Z" };
    renderPage([...users, rui]);
    await adminRole("Rui Costa", "Remove admin");
    const removing = await screen.findByRole("dialog");
    expect(within(removing).getByText("They're logged out everywhere. They'll still be a member of Clubroom. Other admins are told, with your reason.")).toBeTruthy();
    fireEvent.click(within(removing).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(within(await row("Rui Costa")).getByRole("button", { name: "Disable" }));
    const disabling = await screen.findByRole("dialog");
    expect(within(disabling).getByText(/their admin rights are removed too\. If you enable the account again, they come back as a member.*Their clubs and posts stay\. Other admins are told, with your reason\.$/)).toBeTruthy();
  });

  it("offers a disabled account only Enable, and tells an ex-admin's rights don't come back (AF-10)", async () => {
    const ana = { id: "u-ana", login: "ana", displayName: "Ana Silva", provider: "LOCAL", role: "USER", status: "DISABLED", createdAt: "2026-10-05T10:00:00Z", disabledAsAdmin: true };
    renderPage([...users, ana]);
    const r = await row("Ana Silva");
    expect(within(r).queryByRole("button", { name: /^More for / })).toBeNull();   // AF-10: no admin role to give or take
    fireEvent.click(within(r).getByRole("button", { name: "Enable" }));
    const enabling = await screen.findByRole("dialog");
    expect(within(enabling).getByText("They can log in again, as a member. Their admin rights don't come back. "
      + "Make them an admin again if they should be one.")).toBeTruthy();
  });

  it("creates a local account with a generated temporary password", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /New local account/ }));
    const dialog = await screen.findByRole("dialog");
    const password = (within(dialog).getByLabelText("Temporary password") as HTMLInputElement).value;
    expect(password).toHaveLength(14);
    fireEvent.change(within(dialog).getByLabelText("Clubroom name"), { target: { value: "Omar" } });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Omar Staff" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create account" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/users",
      { body: { username: "omar", displayName: "Omar Staff", email: undefined, temporaryPassword: password, admin: false, label: "GUEST" } }));
  });

  it("asks why when a new account is an admin from the start (#1251, R9A-1)", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /New local account/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Clubroom name"), { target: { value: "omar" } });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Omar Staff" } });
    fireEvent.click(within(dialog).getByRole("switch", { name: "Admin" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create account" }));
    expect(await within(dialog).findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "x".repeat(510) } });
    expect(within(dialog).getAllByText("10 characters over").length).toBeGreaterThan(0);                                   // PT-31
    fireEvent.click(within(dialog).getByRole("button", { name: "Create account" }));
    expect(within(dialog).getByText("Use 500 characters or fewer. You're 10 over.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Runs the welcome week" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/users",
      { body: expect.objectContaining({ username: "omar", admin: true, reason: "Runs the welcome week" }) }));
  });

  it("says what's missing at the fields instead of a dead Create account (AD-3, PT-30)", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /New local account/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Temporary password"), { target: { value: "short" } });
    const create = within(dialog).getByRole("button", { name: "Create account" });
    expect(create.hasAttribute("disabled")).toBe(false);
    fireEvent.click(create);
    expect(within(dialog).getByText("Enter a Clubroom name.")).toBeTruthy();
    expect(within(dialog).getByText("Enter their name.")).toBeTruthy();
    expect(within(dialog).getByText("Use at least 10 characters.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Clubroom name"));
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("prepares a new account for someone's 42 login (E37-S02)", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /New local account/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Clubroom name"), { target: { value: "ana" } });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Ana Silva" } });
    fireEvent.change(within(dialog).getByLabelText("Their 42 login (optional)"), { target: { value: "ASilva" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create account" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/users",
      { body: expect.objectContaining({ username: "ana", expectedFortyTwoLogin: "asilva" }) }));
  });

  it("restores access with a temporary password shown once (E37-S06)", async () => {
    renderPage();
    vi.mocked(api.POST).mockResolvedValue({ data: { method: "TEMPORARY_PASSWORD", temporaryPassword: "temp-pass-1" } } as never);
    fireEvent.click(within(await row("Sam Student")).getByRole("button", { name: "Restore access" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Request (optional)"), { target: { value: "T-12" } });
    // #1525: no reason, no next step; it says why at the field
    fireEvent.click(within(dialog).getByRole("button", { name: "Set a temporary password" }));
    expect(within(dialog).getByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Set temporary password" })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Checked on a call" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Set a temporary password" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Set temporary password" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/users/{userId}/restore-access",
      { params: { path: { userId: "u-sam" } }, body: { method: "TEMPORARY_PASSWORD", ticket: "T-12", reason: "Checked on a call" } }));
    expect(await screen.findByText("temp-pass-1")).toBeTruthy();
  });

  it("revokes someone's personal access tokens after confirming", async () => {
    renderPage();
    fireEvent.click(within(await row("Sam Student")).getByRole("button", { name: "Revoke tokens" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Revoke Sam Student's tokens?")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Leaked token" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Revoke tokens" }));

    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/admin/users/{userId}/tokens", { params: { path: { userId: "u-sam" } }, body: { reason: "Leaked token" } }));
  });

  it("resets someone's two-factor login after a warning, and shows who has one (E23-S03, UXW-36)", async () => {
    renderPage();
    const nina = await row("Nina Partner");
    expect(within(nina).getByText("Two-factor login")).toBeTruthy();
    expect(within(await row("Sam Student")).queryByRole("button", { name: "Reset two-factor login" })).toBeNull();

    fireEvent.click(within(nina).getByRole("button", { name: "Reset two-factor login" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Reset Nina Partner's two-factor login?" })).toBeTruthy();
    expect(within(dialog).getByText(/They log in without a code until they turn two-factor login on again/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Reason (required)"), { target: { value: "Lost phone, checked in person" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset two-factor login" }));

    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/admin/users/{userId}/two-factor", { params: { path: { userId: "u-nina" } }, body: { reason: "Lost phone, checked in person" } }));
  });

  it("resets a local account's password", async () => {
    renderPage();

    fireEvent.click(within(await row("Nina Partner")).getByRole("button", { name: /Reset password/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Reset Nina Partner's password?" })).toBeTruthy();   // RA-1
    fireEvent.change(within(dialog).getByLabelText("Temporary password"), { target: { value: "fresh-start-1" } });
    fireEvent.change(within(dialog).getByLabelText("Temporary password"), { target: { value: "short" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset password" }));            // PT-30: said at the field
    expect(within(dialog).getByText("Use at least 10 characters.")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Temporary password"));
    fireEvent.change(within(dialog).getByLabelText("Temporary password"), { target: { value: "fresh-start-1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset password" }));            // #496: not without a reason
    expect(await within(dialog).findByText("Add a reason. It goes in the audit log.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalledWith("/api/admin/users/{userId}/password", expect.anything());
    fireEvent.change(within(dialog).getByLabelText(/^Reason/), { target: { value: "Locked out, checked in person" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset password" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/admin/users/{userId}/password",
      { params: { path: { userId: "u-nina" } }, body: { temporaryPassword: "fresh-start-1", reason: "Locked out, checked in person" } }));
  });

  it("says it couldn't load the people, with Try again (AD-1, #1714)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(500, { status: 500 }));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><UsersPage /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText(/Couldn't load the people/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });
});
