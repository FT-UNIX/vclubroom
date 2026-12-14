import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { toast } from "sonner";
import { ClubroomNameForm } from "./ClubroomNameForm";
import { ApiError } from "@/shared/api/errors";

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
    expect(screen.getByText("Your profile address becomes /u/ana.lopes. Old links to your profile stop working.")).toBeTruthy();   // warned before saving
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/clubroom-name", { body: { handle: "ana.lopes" } }));
    expect(toast.success).toHaveBeenCalledWith("Clubroom name saved.");
    expect(await screen.findByText(/You can change it again on/)).toBeTruthy();
    expect((screen.getByLabelText("Clubroom name") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("An admin set 42 logins to show for everyone.")).toBeTruthy();         // locked switch
    const sw = screen.getByRole("switch");
    expect(sw.hasAttribute("data-disabled") || sw.getAttribute("aria-disabled") === "true").toBe(true);
  });

  it("goes back to the saved name when saving fails (SM-2)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(409, { status: 409, code: "HANDLE_TAKEN", detail: "That name is taken." }));
    renderForm();
    const field = await screen.findByLabelText("Clubroom name");
    fireEvent.change(field, { target: { value: "taken" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect((screen.getByLabelText("Clubroom name") as HTMLInputElement).value).toBe("alopes"));
    expect(toast.error).toHaveBeenCalledWith("That name is taken. Try another.");
  });

  it("says a 42 student's login is theirs, in our words (U-166 A)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(409, { status: 409, code: "HANDLE_IS_A_42_LOGIN", detail: "server words" }));
    renderForm();
    fireEvent.change(await screen.findByLabelText("Clubroom name"), { target: { value: "jsmith" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That name belongs to a 42 student. Try another."));
  });

  it("says why a name isn't allowed under the field, keeping what was typed", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(400, { status: 400, code: "HANDLE_INVALID", detail: "server words" }));
    renderForm();
    const field = await screen.findByLabelText("Clubroom name") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "a..b" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const line = await screen.findByRole("alert");
    expect(line.textContent).toBe("Use 3 to 30 lowercase letters, numbers, dots or underscores, starting and ending with a letter or number.");
    expect(field.value).toBe("a..b");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("dates the cooldown our way", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(422, { status: 422, code: "HANDLE_COOLDOWN",
      detail: "You can change it again on 2027-01-03T10:00:00.123456Z." }));
    renderForm();
    fireEvent.change(await screen.findByLabelText("Clubroom name"), { target: { value: "new.name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^You can change it again on .*Jan.*\.$/)));
    expect(vi.mocked(toast.error).mock.calls[0]![0]).not.toContain("T10:00");
  });

  it("dates the cooldown from `until` when the server sends it (#1215)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(422, { status: 422, code: "HANDLE_COOLDOWN",
      detail: "You can change it again on 3 Jan 2027.", until: "2027-01-03T10:00:00Z" } as never));
    renderForm();
    fireEvent.change(await screen.findByLabelText("Clubroom name"), { target: { value: "new.name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^You can change it again on .*Jan.*\.$/)));
    expect(vi.mocked(toast.error).mock.calls[0]![0]).not.toBe("You can't change it again yet.");
  });

  it("says couldn't save for anything not approved", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { handle: "alopes", fortyTwoLogin: "alopes", showFortyTwoLogin: true,
      platformMode: "SHOWN", lockedBy: "PLATFORM" } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(500, { status: 500, detail: "NullPointerException" }));
    renderForm();
    fireEvent.change(await screen.findByLabelText("Clubroom name"), { target: { value: "new.name" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't save. Try again."));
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
});
