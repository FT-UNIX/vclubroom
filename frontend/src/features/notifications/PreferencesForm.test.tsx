import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { PreferencesForm } from "./PreferencesForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

/** The backend's defaults (R-15): in-app on for all, email for what matters most. */
const DEFAULTS: [string, boolean][] = [
  ["CLUB_CREATION_SUBMITTED", false], ["CLUB_APPROVED", true], ["CLUB_REJECTED", true], ["CLUB_ARCHIVED", true],
  ["CLUB_REVIVAL_REQUESTED", false], ["CLUB_REVIVED", true], ["JOIN_REQUEST_RECEIVED", false], ["JOIN_REQUEST_DECIDED", true],
  ["OWNERSHIP_INVITATION_RECEIVED", true], ["OWNERSHIP_CHANGED", false], ["NEW_POST", false], ["NEW_COMMENT", false],
  ["NEW_REPLY", false], ["EVENT_SCHEDULED", false], ["EVENT_UPDATED", false], ["EVENT_CANCELLED", true], ["EVENT_REMINDER", true],
  ["NEW_DIRECT_MESSAGE", false], ["FRIEND_REQUEST_RECEIVED", false], ["FRIEND_REQUEST_ACCEPTED", false],
  ["REPORT_RECEIVED", false], ["REPORT_HANDLED", false], ["ADMIN_RIGHTS_CHANGED", true],
];

/** The backend's areas (NotificationType.group). */
function groupOf(type: string) {
  if (type.startsWith("EVENT_")) return "EVENTS";
  if (type === "NEW_DIRECT_MESSAGE") return "MESSAGES";
  if (type.startsWith("FRIEND_") || type.startsWith("COMMUNITY_")) return "PEOPLE";
  if (type.startsWith("ADMIN_RIGHTS_")) return "ACCOUNT";
  return "CLUBS";
}

function preferences(changes: Record<string, { inApp: boolean; email: boolean }> = {}) {
  return DEFAULTS.map(([type, email]) => ({
    type, group: groupOf(type), inApp: changes[type]?.inApp ?? true, email: changes[type]?.email ?? email, defaultInApp: true, defaultEmail: email,
  }));
}

/** A backend that remembers what was saved, unless told to refuse. */
function renderForm({ admin = false, stored = {} as Record<string, { inApp: boolean; email: boolean }>, refuse = false } = {}) {
  const saved = { ...stored };
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/me" ? { id: "u1", login: "erin", admin } : path === "/api/me/push-subscriptions" ? [] : preferences(saved),
  })) as never);
  vi.mocked(api.PUT).mockImplementation(((_path: string, { body }: { body: { type: string; inApp: boolean; email: boolean }[] }) => {
    if (refuse) return Promise.reject(new Error("Something went wrong"));
    body.forEach(({ type, inApp, email }) => { saved[type] = { inApp, email }; });
    return Promise.resolve({});
  }) as never);
  render(<QueryClientProvider client={new QueryClient()}><PreferencesForm /></QueryClientProvider>);
}

/** Opens "Fine-tune each kind" in every area, so each kind's switches show. */
async function expandAll() {
  const buttons = await screen.findAllByRole("button", { name: /Fine-tune each kind/ }, { timeout: 3000 });
  buttons.forEach((b) => fireEvent.click(b));
}

const toggle = (name: string) => screen.findByRole("switch", { name }, { timeout: 3000 });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PreferencesForm", () => {
  it("switches a whole area at once, and says when only some are on (E34-S05)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me" ? { id: "u1", login: "erin" } : path === "/api/me/push-subscriptions" ? [] : preferences(),
    })) as never);
    vi.mocked(api.PUT).mockImplementation((() => Promise.resolve({ data: preferences() })) as never);
    render(<QueryClientProvider client={new QueryClient()}><PreferencesForm /></QueryClientProvider>);

    const eventsEmail = await screen.findByRole("switch", { name: "Events: email, some on" }, { timeout: 3000 });
    expect(eventsEmail.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("switch", { name: "Events: in app" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("switch", { name: "New events in my clubs: email" })).toBeNull();   // folded away
    let answer!: () => void;
    vi.mocked(api.PUT).mockImplementation((() => new Promise((resolve) => { answer = () => resolve({ data: preferences() }); })) as never);
    fireEvent.click(eventsEmail);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-preferences/groups/{group}",
      { params: { path: { group: "EVENTS" } }, body: { email: true } }));
    // DZ-3: while it saves the switches stay focusable (aria-disabled, never disabled), and a press waits
    await waitFor(() => expect(eventsEmail.getAttribute("aria-disabled")).toBe("true"));
    expect(eventsEmail.hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("switch", { name: "Events: in app" }));
    expect(api.PUT).toHaveBeenCalledTimes(1);
    answer();
    await waitFor(() => expect(eventsEmail.getAttribute("aria-disabled")).toBeNull());
  });

  it("shows every type with its defaults, and saves a switch at once", async () => {
    renderForm();
    await expandAll();

    const email = await toggle("New posts in my clubs: email");
    expect(email.getAttribute("aria-checked")).toBe("false");
    expect(screen.getAllByText("Default: in-app only").length).toBeGreaterThan(0);
    expect(screen.queryByText("Someone asks for a new club")).toBeNull();               // admins only
    expect(screen.getByRole("switch", { name: "Someone sends me a friend request: in-app" })).toBeTruthy();   // E26-S02
    expect(screen.getByRole("switch", { name: "Someone sends me a direct message: email" }).getAttribute("aria-checked")).toBe("false");  // E27-S04
    expect(screen.getByRole("switch", { name: "A report I made is dealt with: in-app" })).toBeTruthy();       // E25-S02
    fireEvent.click(email);

    await waitFor(() => expect(email.getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-preferences",
      { body: [{ type: "NEW_POST", inApp: true, email: true }] }));
    expect(await screen.findByText("Changed")).toBeTruthy();
    expect(within(email.parentElement!).getByRole("status").textContent).toBe("Saved.");   // R7B-11: beside the switch, politely
  });

  it("says broadcasts reach the app only, with no email switch, until one-click unsubscribe (NT-7, #1178)", async () => {
    renderForm({ stored: { CLUB_ARCHIVED: { inApp: true, email: true } } });
    await expandAll();
    const row = (await screen.findByText("A club I'm in is archived", {}, { timeout: 3000 })).closest("tr")!;
    // email and push both say so (it can't push either), never "Email only" beside an email that isn't sent
    expect(within(row).getAllByText("In the app only")).toHaveLength(2);
    expect(within(row).queryByText("Email only")).toBeNull();
    expect(within(row).queryByRole("switch", { name: /email/ })).toBeNull();
    expect(within(row).getByText("Default: in-app only")).toBeTruthy();
    expect(within(row).queryByText("Changed")).toBeNull();                 // its stored email choice is ignored
    expect(within(row).getByRole("switch", { name: "A club I'm in is archived: in-app" })).toBeTruthy();
  });

  it("leaves a switch as it was when the server refuses, naming it, with Try again (R7B-11, SM-2)", async () => {
    renderForm({ refuse: true });
    await expandAll();

    const inApp = await toggle("Comments on my posts: in-app");
    fireEvent.click(inApp);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save “Comments on my posts: in the app”.",
      { action: expect.objectContaining({ label: "Try again" }) }));
    expect(inApp.getAttribute("aria-checked")).toBe("true");
  });

  it("has a Push column: a switch where a type can push, \"Email only\" where it can't (PU-3, PU-4)", async () => {
    const rows = preferences().map((p) => ({ ...p, pushable: p.type !== "REPORT_HANDLED", push: p.type === "NEW_DIRECT_MESSAGE", defaultPush: p.type === "NEW_DIRECT_MESSAGE" }));
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me" ? { id: "u1", login: "erin" } : path === "/api/me/push-subscriptions" ? [] : rows,
    })) as never);
    vi.mocked(api.PUT).mockImplementation((() => Promise.resolve({})) as never);
    render(<QueryClientProvider client={new QueryClient()}><PreferencesForm /></QueryClientProvider>);
    await expandAll();

    expect((await toggle("Messages: push")).getAttribute("aria-checked")).toBe("true");
    // NP-2: no device yet, so one line under each table leads to This device
    expect(screen.getAllByRole("link", { name: "Turn on push on this device" })[0]!.getAttribute("href")).toBe("#this-device");
    expect(screen.getByText("Default: in-app and push")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "A report I made is dealt with: push" })).toBeNull();
    expect(screen.getAllByText("Email only").length).toBe(1);
    fireEvent.click(screen.getByRole("switch", { name: "New posts in my clubs: push" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-preferences",
      { body: [{ type: "NEW_POST", inApp: true, email: false, push: true }] }));
  });

  it("restores the defaults of what was changed; admins see their own types", async () => {
    renderForm({ admin: true, stored: { CLUB_REJECTED: { inApp: false, email: false } } });
    await expandAll();

    expect(await screen.findByText("Someone asks for a new club", {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText("An admin's rights change")).toBeTruthy();                                   // #1251
    expect((await toggle("A club I asked for isn't approved: email")).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Restore the defaults" }));

    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-preferences",
      { body: [{ type: "CLUB_REJECTED", inApp: true, email: true }] }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Restore the defaults" }) as HTMLButtonElement).disabled).toBe(true));
  });

  it("draws an area for every group the server sends, in its order, and keeps Badges hidden (#1328, F407-1)", async () => {
    const groups = ["CLUBS", "EVENTS", "MESSAGES", "GOALS", "PEOPLE", "BADGES", "MODERATION", "ACCOUNT", "ADMIN"] as const;
    const row = (type: string, group: string) => ({ type, group, inApp: true, email: false, defaultInApp: true, defaultEmail: false });
    const rows = [row("NEW_POST", "CLUBS"), row("EVENT_REMINDER", "EVENTS"), row("NEW_DIRECT_MESSAGE", "MESSAGES"), row("GOAL_DUE_SOON", "GOALS"),
      row("FRIEND_REQUEST_RECEIVED", "PEOPLE"), row("BADGE_EARNED", "BADGES"), row("REPORT_RECEIVED", "MODERATION"),
      row("SUPPORT_TICKET_REPLIED", "ACCOUNT"), row("CLUB_CREATION_SUBMITTED", "ADMIN")];
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me" ? { id: "u1", login: "erin", admin: true } : rows,
    })) as never);
    render(<QueryClientProvider client={new QueryClient()}><PreferencesForm /></QueryClientProvider>);

    await screen.findByRole("heading", { name: "Clubs" }, { timeout: 3000 });
    const shown = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(shown).toEqual(["Clubs", "Events", "Messages", "Goals", "People", "Moderation", "Account", "Admin"]);
    expect(groups.filter((g) => g !== "BADGES").length).toBe(shown.length);
    expect(screen.getByText("Reports to review, and what happened to yours")).toBeTruthy();
    expect(screen.getByText(/email confirmations, changes an admin makes to your account, being removed from a club, and invitations to co-own a club\.$/)).toBeTruthy();   // F407-4
  });
});

