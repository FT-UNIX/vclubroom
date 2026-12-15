import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "./Markdown";

// LZ-4 (#1697): the renderer's file is gone (a deploy) or the network dropped
// (the exports throw the browser's own error when read, so the import rejects with it, as in a browser)
vi.mock("./MarkdownRenderer", () => {
  const gone = () => { throw new TypeError("Failed to fetch dynamically imported module: /assets/MarkdownRenderer.js"); };
  return { get Markdown() { return gone(); }, get MarkdownWords() { return gone(); } };
});
vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "other") }));

afterEach(cleanup);

describe("Markdown when its renderer can't load (LZ-4, #1697)", () => {
  it("keeps the text as written, never the page's error", async () => {
    render(<Markdown>{"**Hello** there\n\nSecond paragraph"}</Markdown>);
    expect(await screen.findByText("**Hello** there")).toBeTruthy();
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByText("**Hello** there")).toBeTruthy();
    expect(screen.getByText("Second paragraph")).toBeTruthy();
  });
});
