import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { MessagingSettingsForm } from "./MessagingSettingsForm";
import { TypingSettingForm } from "./TypingSettingForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const wrap = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

describe("privacy settings that fail to load (PV-1, #1439)", () => {
  it("say so with Try again, never a switch in a position the server didn't send", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(500, { status: 500 } as never));
    wrap(<><MessagingSettingsForm /><TypingSettingForm /></>);
    await waitFor(() => expect(screen.getAllByRole("button", { name: /Try again/ })).toHaveLength(2), { timeout: 5000 });
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
