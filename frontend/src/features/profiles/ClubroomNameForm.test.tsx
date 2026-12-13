import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { ClubroomNameForm } from "./ClubroomNameForm";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderForm = () => render(<QueryClientProvider client={new QueryClient()}><ClubroomNameForm /></QueryClientProvider>);

describe("ClubroomNameForm (U-15)", () => {
  it("saves a new Clubroom name and shows the address it gives", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { handle: "ana.lopes", changeableFrom: "2027-01-03T10:00:00Z", fortyTwoLogin: "alopes",
      showFortyTwoLogin: true, platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    renderForm();
    const field = await screen.findByLabelText("Clubroom name");
    fireEvent.change(field, { target: { value: "Ana.Lopes" } });
    expect(screen.getByText(/Your profile address: \/u\/ana\.lopes/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/clubroom-name", { body: { handle: "ana.lopes" } }));
    expect(toast.success).toHaveBeenCalledWith("Your Clubroom name is now @ana.lopes. Old links to your profile stop working.");
    expect(await screen.findByText(/You can change it again on/)).toBeTruthy();
    expect((screen.getByLabelText("Clubroom name") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Admins show 42 logins for everyone.")).toBeTruthy();         // locked switch
    const sw = screen.getByRole("switch");
    expect(sw.hasAttribute("data-disabled") || sw.getAttribute("aria-disabled") === "true").toBe(true);
  });

  it("lets me show my 42 login while admins hide them", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "ana.lopes", fortyTwoLogin: "alopes", showFortyTwoLogin: false,
      platformMode: "HIDDEN", lockedBy: null } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { handle: "ana.lopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "HIDDEN", lockedBy: null } } as never);
    renderForm();
    expect(await screen.findByText("alopes. People can look you up on the intra with it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/clubroom-name/forty-two-login", { body: { show: true } }));
  });

  it("shows a taken name on the name field, not in a toast (#1060, WA-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: null, lockedBy: null } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(409, { status: 409, code: "HANDLE_TAKEN", detail: "That name is taken." }));
    renderForm();
    fireEvent.change(await screen.findByLabelText("Clubroom name"), { target: { value: "bob" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const field = screen.getByLabelText("Clubroom name");
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(document.getElementById("clubroom-name-error")?.textContent).toContain("That name is taken.");
    expect(field.getAttribute("aria-describedby")).toContain("clubroom-name-error");
    expect(toast.error).not.toHaveBeenCalled();
  });
});
