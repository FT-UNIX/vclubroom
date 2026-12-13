import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { assetUrl } from "@/shared/lib/assetUrl";
import { BadgeList } from "./BadgeList";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
// what the Next.js app's bundler gives for an imported image: an object, not a URL
vi.mock("./badges/badge-finisher.svg", () => ({ default: { src: "/_next/static/media/badge-finisher.0a1b2c.svg", width: 16, height: 16 } }));

afterEach(cleanup);

describe("badge art in both apps", () => {
  it("is an image address when the import is Next's object", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { badges: [{ kind: "FINISHER", clubId: "c1", clubSlug: "chess", clubName: "Chess Club" }] } } as never);
    const { container } = render(<QueryClientProvider client={new QueryClient()}><TestRouter><BadgeList userId="u1" /></TestRouter></QueryClientProvider>);
    await screen.findByText("Finisher");
    const src = container.querySelector("img")?.getAttribute("src");
    expect(typeof src).toBe("string");
    expect(src).toBe("/_next/static/media/badge-finisher.0a1b2c.svg");
  });

  it("keeps Vite's URL as it is", () => {
    expect(assetUrl("/assets/badge-finisher-x1.svg")).toBe("/assets/badge-finisher-x1.svg");
    expect(assetUrl({ src: "/_next/static/media/a.svg" })).toBe("/_next/static/media/a.svg");
  });
});
