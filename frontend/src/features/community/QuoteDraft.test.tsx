import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { TestRouter } from "@/shared/navigation/testing";
import { CommunityComposer } from "./CommunityComposer";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/features/media", () => ({ MediaPicker: () => null, MediaView: () => null }));

beforeEach(() => setSignedInAs("u1"));
afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); setSignedInAs(undefined); });

describe("quote drafts (FUB-1, #1359 review)", () => {
  it("a sent quote's draft is gone though its box closes before its own effect runs", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "q1" } } as never);
    function Quote() {
      const [open, setOpen] = useState(true);
      return open ? <CommunityComposer quoteOf="p9" onDone={() => setOpen(false)} /> : <button onClick={() => setOpen(true)}>Quote</button>;
    }
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><Quote /></TestRouter></QueryClientProvider>);   // its Rules link (#451)
    fireEvent.change(screen.getByRole("textbox", { name: "Write a post" }), { target: { value: "So true" } });
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    expect((screen.getByRole("textbox", { name: "Write a post" }) as HTMLTextAreaElement).value).toBe("");
  });
});
