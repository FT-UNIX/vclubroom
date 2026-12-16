import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mayOffer, notNow, PushOffer } from "./PushOffer";

const state = vi.hoisted(() => ({ push: "off", presence: "ONLINE", keyboard: false, outcome: null as string | null }));
vi.mock("@/shared/lib/useOnScreenKeyboard", () => ({ useOnScreenKeyboard: () => state.keyboard }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "u1" } }) }));
vi.mock("@/features/presence", () => ({ useMyPresence: () => ({ state: state.presence }) }));
vi.mock("./push", () => ({
  usePushState: () => ({ data: state.push }), useOnline: () => true,
  // FD-3a: an outcome answers later, as the browser's prompt does; none (null) leaves Turn on pending
  useTurnOnPush: () => ({ isPending: false, mutate: (_: unknown, o?: { onSuccess?: (outcome: string) => void }) => {
    if (state.outcome) setTimeout(() => o?.onSuccess?.(state.outcome!), 30);
  } }),
}));
vi.mock("./PushSettings", () => ({ InstallGuide: () => <p>Add Clubroom to your Home Screen</p>, BlockedHelp: () => null, sayOutcome: vi.fn() }));
vi.mock("./QuietHours", () => ({ useQuietHoursOffer: () => vi.fn() }));

const DAY = 86_400_000;
const offer = () => render(
  <QueryClientProvider client={new QueryClient()}><PushOffer moment="messages" text="Get a notification when Carol replies?" /></QueryClientProvider>,
);

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); state.push = "off"; state.presence = "ONLINE"; state.keyboard = false; });
afterEach(cleanup);

describe("PushOffer (PU-1)", () => {
  it("steps aside while the on-screen keyboard is up, and comes back after (F345-2)", () => {
    state.keyboard = true;
    const view = offer();
    expect(screen.queryByRole("region", { name: "Notification offer" })).toBeNull();
    state.keyboard = false;
    view.rerender(<QueryClientProvider client={new QueryClient()}><PushOffer moment="messages" text="Get a notification when Carol replies?" /></QueryClientProvider>);
    expect(screen.getByRole("region", { name: "Notification offer" })).toBeTruthy();
  });

  it("offers once per moment, as a region that doesn't take focus", () => {
    offer();
    expect(screen.getByRole("region", { name: "Notification offer" })).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
    cleanup();
    offer();
    expect(screen.queryByRole("region", { name: "Notification offer" })).toBeNull();   // shown already
  });

  it("never offers while Busy, when push is on or blocked, or in the first session", () => {
    state.presence = "BUSY";
    offer();
    expect(screen.queryByRole("region")).toBeNull();
    cleanup();
    state.presence = "ONLINE";
    for (const push of ["on", "blocked", "unsupported"]) {
      state.push = push;
      offer();
      expect(screen.queryByRole("region")).toBeNull();
      cleanup();
    }
    sessionStorage.setItem("clubroom.firstSession", "1");
    expect(mayOffer("u1", "events")).toBe(false);
  });

  it("Not now gives focus back to the composer, never the page (FD-3, #1833)", async () => {
    render(<QueryClientProvider client={new QueryClient()}>
      <PushOffer moment="messages" text="Get a notification when Carol replies?" />
      <textarea data-composer="" aria-label="Message" />
    </QueryClientProvider>);
    const notNowButton = screen.getByRole("button", { name: "Not now" });
    notNowButton.focus();
    fireEvent.click(notNowButton);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" })));
  });

  it("Turn on with the browser's prompt dismissed gives focus back to the composer once the offer has gone (FD-3a, #1852)", async () => {
    state.outcome = "dismissed";
    try {
      render(<QueryClientProvider client={new QueryClient()}>
        <PushOffer moment="messages" text="Get a notification when Carol replies?" />
        <textarea data-composer="" aria-label="Message" />
      </QueryClientProvider>);
      const turnOn = screen.getByRole("button", { name: "Turn on" });
      turnOn.focus();
      fireEvent.click(turnOn);
      await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" })));
    } finally {
      state.outcome = null;
    }
  });

  it("in an event, Not now gives focus back to the answer just pressed (FD-3, #1833)", async () => {
    render(<QueryClientProvider client={new QueryClient()}>
      <div>
        <button type="button" aria-pressed="true">Going</button>
        <PushOffer moment="events" text="Want a reminder on this device the day before?" />
      </div>
    </QueryClientProvider>);
    const notNowButton = screen.getByRole("button", { name: "Not now" });
    notNowButton.focus();
    fireEvent.click(notNowButton);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Going" })));
  });

  it("Not now snoozes every card for 14 days, and the third stops them for good", () => {
    offer();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("region")).toBeNull();
    const now = Date.now();
    expect(mayOffer("u1", "events", now + 13 * DAY)).toBe(false);
    expect(mayOffer("u1", "events", now + 15 * DAY)).toBe(true);
    notNow("u1"); notNow("u1");
    expect(mayOffer("u1", "events", now + 100 * DAY)).toBe(false);
  });

  it("on iPhone in the browser, Turn on opens the Home Screen guide (PU-2)", () => {
    state.push = "install";
    offer();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(screen.getByText("Add Clubroom to your Home Screen")).toBeTruthy();
  });
});
