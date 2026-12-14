import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { ConfirmEmailPage } from "./ConfirmEmailPage";

const who = vi.hoisted(() => ({ me: null as null | { email: string; admin?: boolean; adminSetup?: string; emailConfirmed?: boolean } }));
vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("./useMe", () => ({ useMe: () => ({ data: who.me }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); who.me = null; });

const page = (url = "/confirm-email?token=t1") => render(
  <QueryClientProvider client={new QueryClient()}><TestRouter url={url}><ConfirmEmailPage /></TestRouter></QueryClientProvider>,
);
const fails = (status: number, code: string) => vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(status, { status, code }));
/** The link itself, as the page's preview (a GET) finds it. */
const linkFails = (status: number, code: string) => vi.mocked(api.GET).mockRejectedValueOnce(new ApiError(status, { status, code }));
const linkFor = (email = "a•••@example.com", handle = "ana") => vi.mocked(api.GET).mockResolvedValueOnce({ data: { email, handle } } as never);

describe("/confirm-email (#1338, AE-1)", () => {
  it("sends nothing on open: it asks first, and posts the token only on Confirm (#1338 security review)", async () => {
    linkFor("a•••@example.com", "ana");
    vi.mocked(api.POST).mockResolvedValueOnce({ data: { email: "ana@example.com" } } as never);
    page();
    expect(await screen.findByText("Confirm a•••@example.com for @ana?")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Confirm your email" })).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/public/email-confirmation", { params: { query: { token: "t1" } } });
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm email" }));
    expect(await screen.findByText("Email confirmed. Clubroom mail now goes to ana@example.com.")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/public/email-confirmation", { body: { token: "t1" } });
    expect(screen.getByRole("link", { name: "Log in" })).toBeTruthy();
  });

  it("goes on to Home once confirmed, or back to setup mid-setup (F445-1)", async () => {
    who.me = { email: "ana@example.com" };
    linkFor();
    vi.mocked(api.POST).mockResolvedValueOnce({ data: { email: "ana@example.com" } } as never);
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm email" }));
    expect((await screen.findByRole("link", { name: "Continue" })).getAttribute("href")).toBe("/");
    cleanup();
    who.me = { email: "ana@example.com", adminSetup: "TWO_FACTOR" };
    linkFor();
    vi.mocked(api.POST).mockResolvedValueOnce({ data: { email: "ana@example.com" } } as never);
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm email" }));
    expect(await screen.findByRole("link", { name: "Continue setting up" })).toBeTruthy();
  });

  it("offers a new link right here for a used or unknown link, never Settings (F445-1)", async () => {
    who.me = { email: "ana@example.com", emailConfirmed: false };
    linkFails(410, "EMAIL_CONFIRMATION_USED");
    page();
    expect(await screen.findByText("If your email still isn't confirmed, send a new link.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send a new link" })).toBeTruthy();
    cleanup();
    linkFails(404, "EMAIL_CONFIRMATION_NOT_FOUND");
    page();
    expect(await screen.findByText("Use the latest email we sent, or send a new link.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send a new link" })).toBeTruthy();
    expect(screen.queryByText(/Settings/)).toBeNull();
  });

  it("says a used link's email is already confirmed, and goes on", async () => {
    who.me = { email: "ana@example.com", emailConfirmed: true };
    linkFails(410, "EMAIL_CONFIRMATION_USED");
    page();
    expect(await screen.findByText("Your email is already confirmed.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Continue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send a new link" })).toBeNull();
  });

  it("asks to log in for a new link when logged out", async () => {
    linkFails(410, "EMAIL_CONFIRMATION_USED");
    page();
    expect(await screen.findByText("Log in to send a new one.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send a new link" })).toBeNull();
  });

  it("names the mail settings only to the admin setting up (F445-2)", async () => {
    who.me = { email: "ana@example.com", admin: true, emailConfirmed: false };
    linkFails(410, "EMAIL_CONFIRMATION_EXPIRED");
    page();
    fails(503, "MAIL_UNAVAILABLE");
    fireEvent.click(await screen.findByRole("button", { name: "Send a new link" }));
    expect(await screen.findByText("We couldn't send the link right now. Try again in a few minutes.")).toBeTruthy();
    cleanup();
    who.me = { email: "ana@example.com", admin: true, adminSetup: "TWO_FACTOR", emailConfirmed: false };
    linkFails(410, "EMAIL_CONFIRMATION_EXPIRED");
    page();
    fails(503, "MAIL_UNAVAILABLE");
    fireEvent.click(await screen.findByRole("button", { name: "Send a new link" }));
    expect(await screen.findByText("We couldn't send the link. Check the mail settings, then send it again.")).toBeTruthy();
  });

  it("says a used link was used, and an unknown one doesn't work", async () => {
    linkFails(410, "EMAIL_CONFIRMATION_USED");
    page();
    expect(await screen.findByText("This link was already used.")).toBeTruthy();
    cleanup();
    linkFails(404, "EMAIL_CONFIRMATION_NOT_FOUND");
    page();
    expect(await screen.findByText("This link doesn't work.")).toBeTruthy();
  });

  it("offers a new link for an expired one when logged in", async () => {
    who.me = { email: "ana@example.com", admin: false, emailConfirmed: false };
    linkFails(410, "EMAIL_CONFIRMATION_EXPIRED");
    page();
    expect(await screen.findByText("This link has expired.")).toBeTruthy();
    vi.mocked(api.POST).mockResolvedValueOnce({} as never);
    fireEvent.click(screen.getByRole("button", { name: "Send a new link" }));
    expect(await screen.findByText("Check ana@example.com. We sent a new link.")).toBeTruthy();
  });

  it("says so when the link was used between opening and Confirm", async () => {
    linkFor();
    fails(410, "EMAIL_CONFIRMATION_USED");
    page();
    fireEvent.click(await screen.findByRole("button", { name: "Confirm email" }));
    expect(await screen.findByText("This link was already used.")).toBeTruthy();
  });
});
