import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { AdminAccountSetup } from "./AdminAccountSetup";
import { EMAIL_NOT_SENT_KEY } from "./emailConfirmation";
import type { Me } from "./useMe";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), POST: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); after = { adminSetup: "TWO_FACTOR" }; });

const me = { id: "u1", login: "admin", displayName: "Administrator", admin: true, adminSetup: "ACCOUNT" } as Me;

/** What GET /api/me answers once the step is saved (#1841: the next step is the server's). */
let after: Partial<Me> = { adminSetup: "TWO_FACTOR" };
function renderSetup() {
  const client = new QueryClient();
  client.setQueryDefaults(["me"], { queryFn: async () => ({ ...me, ...after }) });
  client.setQueryData(["me"], me);
  render(<QueryClientProvider client={client}><AdminAccountSetup me={me} /></QueryClientProvider>);
  return client;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fill = () => {
  type("Your name", "Ana Lopes"); type("Email", "ana@example.com");
  type("New password", "correct horse"); type("New password again", "correct horse");
};

describe("the first admin's account step (#1338, FR-E1)", () => {
  it("says what's missing at each field, and sends nothing", () => {
    renderSetup();
    type("Your name", "");
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(screen.getByText("Enter your name.")).toBeTruthy();
    expect(screen.getByText("Enter an email address, like ana@example.com.")).toBeTruthy();
    expect(document.activeElement?.id).toBe("setup-displayName");
    expect(api.PUT).not.toHaveBeenCalled();
  });

  it("saves name, email and password together, and goes on to two-factor login", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { emailSent: false } } as never);
    const client = renderSetup();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(client.getQueryData<Me>(["me"])?.adminSetup).toBe("TWO_FACTOR"));
    expect(api.PUT).toHaveBeenCalledWith("/api/me/admin-setup", { body: { displayName: "Ana Lopes", email: "ana@example.com", newPassword: "correct horse" } });
    expect(client.getQueryData(EMAIL_NOT_SENT_KEY)).toBe(true);           // Overview says to check the mail settings
  });

  it("takes the next step from the server: none when two-factor was already on (#1841)", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { emailSent: true } } as never);
    after = { adminSetup: null, twoFactorSetupRequired: false };
    const client = renderSetup();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(client.getQueryData<Me>(["me"])?.adminSetup).toBeNull());
  });

  it("puts the server's problems at their fields, and treats a taken email as sent (AE-2)", async () => {
    vi.mocked(api.PUT).mockRejectedValueOnce(new ApiError(400, { status: 400, errors: [{ field: "displayName", code: "NAME_TOO_LONG", message: "" }] }));
    const client = renderSetup();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByText("Use 100 characters or fewer.")).toBeTruthy();

    vi.mocked(api.PUT).mockRejectedValueOnce(new ApiError(400, { status: 400, errors: [{ field: "email", code: "EMAIL_TAKEN", message: "" }] }));
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await waitFor(() => expect(client.getQueryData<Me>(["me"])?.adminSetup).toBe("TWO_FACTOR"));
    expect(screen.queryByText(/Another account/)).toBeNull();
  });

  it("says a problem it has no words for at the form, not at a field (F445-3)", async () => {
    vi.mocked(api.PUT).mockRejectedValueOnce(new ApiError(400, { status: 400, errors: [{ field: "timezone", code: "SOMETHING_NEW", message: "" }] }));
    renderSetup();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save. Try again.");
    expect(screen.queryByText("Check this.")).toBeNull();
  });
});
