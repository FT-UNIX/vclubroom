import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { QuietHoursCard, useQuietHoursOffer } from "./QuietHours";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

// the server keeps what's saved: a PUT changes what the next GET reads (F345-5 reads it again after each save)
let stored: Record<string, unknown> = {};
const settings = (quietHours?: object) => {
  stored = { showMessageText: true, quietHours };
  vi.mocked(api.GET).mockImplementation(async () => ({ data: { ...stored } }) as never);
};
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

beforeEach(() => {
  localStorage.clear();
  vi.mocked(api.PUT).mockImplementation(async (_path, init) => {
    stored = { ...stored, ...(init as { body: object }).body };
    return { data: {} } as never;
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Quiet hours in Settings (#1315)", () => {
  it("is off by default, says security notices still come through, and turns on at 23:00 to 08:00", async () => {
    settings(undefined);                                                    // a server from before #1315
    wrap(<QuietHoursCard />);
    const toggle = await screen.findByRole("switch", { name: /Quiet hours/ });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Phone notifications and sounds wait until quiet hours end. Everything still shows in the bell. Security notices still come through.")).toBeTruthy();
    expect(screen.queryByLabelText("From")).toBeNull();
    fireEvent.click(toggle);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-settings",
      { body: { quietHours: { enabled: true, from: "23:00", to: "08:00" } } }));
    expect((screen.getByLabelText("From") as HTMLInputElement).value).toBe("23:00");
    expect((screen.getByLabelText("To") as HTMLInputElement).value).toBe("08:00");
  });

  it("saves a changed time, and only a whole one", async () => {
    settings({ enabled: true, from: "23:00", to: "08:00" });
    wrap(<QuietHoursCard />);
    const to = await screen.findByLabelText("To");
    fireEvent.change(to, { target: { value: "07:3" } });
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.change(to, { target: { value: "07:30" } });
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-settings",
      { body: { quietHours: { enabled: true, from: "23:00", to: "07:30" } } }));
  });
});

describe("the offer after turning push on (#1315)", () => {
  function Offer() {
    const offer = useQuietHoursOffer();
    return <button type="button" onClick={() => void offer()}>push turned on</button>;
  }

  it("asks once, and Turn on saves 23:00 to 08:00", async () => {
    settings({ enabled: false, from: "23:00", to: "08:00" });
    wrap(<Offer />);
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Pause notifications at night? 23:00 to 08:00",
      expect.objectContaining({ action: expect.objectContaining({ label: "Turn on" }), cancel: expect.objectContaining({ label: "Not now" }) })));
    const options = vi.mocked(toast).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
    options.action.onClick();
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/notification-settings",
      { body: { quietHours: { enabled: true, from: "23:00", to: "08:00" } } }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Quiet hours are on, 23:00 to 08:00. Change them in Settings › Notifications."));

    vi.mocked(toast).mockClear();
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast).not.toHaveBeenCalledWith("Pause notifications at night? 23:00 to 08:00", expect.anything());   // never again
  });

  it("doesn't ask when quiet hours are already on", async () => {
    settings({ enabled: true, from: "22:00", to: "07:00" });
    wrap(<Offer />);
    fireEvent.click(screen.getByRole("button", { name: "push turned on" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(toast).not.toHaveBeenCalled();
  });
});
