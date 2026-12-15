import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { PrivacyPage } from "./PrivacyPage";
import { platformKeys } from "./api";
import { WhatsNewPage } from "./WhatsNewPage";

/** #1689 (WP-2): what the server sends has the headings and lists, never the Markdown as written. */
const html = (page: React.ReactNode, seed?: (client: QueryClient) => void) => {
  const client = new QueryClient();
  seed?.(client);
  return renderToString(<QueryClientProvider client={client}><TestRouter>{page}</TestRouter></QueryClientProvider>);
};

describe("public pages' Markdown on the server (#1689)", () => {
  it("/privacy has its headings, not ## lines", () => {
    const out = html(<PrivacyPage />);
    expect(out).toMatch(/<h2[\s>]/);
    expect(out).not.toMatch(/(^|>)\s*## /m);
    expect(out).not.toContain("**");
  });

  it("/whats-new has its lines as list items with bold, not **…**", () => {
    // the web server sends the changelog with the page, under the same key (E43-S04)
    const out = html(<WhatsNewPage />, (client) => client.setQueryData(platformKeys.changelog, {
      current: "1.5.0", releases: [{ version: "1.5.0", date: "2026-12-20", sections: [] }], sessionsEndAt: null,
    }));
    expect(out).toMatch(/<li[\s>]/);
    expect(out).toMatch(/<strong[\s>]/);
    expect(out).not.toContain("**");
  });
});
