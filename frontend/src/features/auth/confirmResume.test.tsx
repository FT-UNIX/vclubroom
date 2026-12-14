import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { backFrom42, keepForResume, useConfirmResume } from "./confirmResume";

afterEach(() => sessionStorage.clear());

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient();
  client.setQueryData(["me"], { id: "u1", login: "rui" });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("back from confirming with 42 (SD-2b)", () => {
  it("gives the form that asked its values once, with the note, and nothing to other forms", () => {
    keepForResume("u1", { form: "create-token", action: "Create the token", values: { name: "bot" } });
    expect(backFrom42("u1")).toBe(true);
    expect(renderHook(() => useConfirmResume("calendar-link"), { wrapper }).result.current).toBeNull();
    const { result } = renderHook(() => useConfirmResume<{ name: string }>("create-token"), { wrapper });
    expect(result.current).toEqual({ values: { name: "bot" }, note: "You're confirmed. Create the token again to finish." });
    expect(renderHook(() => useConfirmResume("create-token"), { wrapper }).result.current).toBeNull();   // used up
  });

  it("is kept per person", () => {
    keepForResume("someone-else", { form: "create-token", action: "Create the token" });
    expect(renderHook(() => useConfirmResume("create-token"), { wrapper }).result.current).toBeNull();
    expect(backFrom42("u1")).toBe(false);
  });
});
