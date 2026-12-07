import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import rules from "./community-rules.md?raw";
import { RulesPage } from "./RulesPage";

afterEach(cleanup);

describe("community rules (E42-S09)", () => {
  it("shows the approved text: a title, nine rules and what to do, with the staff address as a mailto link", () => {
    render(<RulesPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Community rules" })).toBeTruthy();
    const sections = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(sections).toHaveLength(10);
    expect(sections[0]).toBe("1. Be respectful");
    expect(sections.at(-1)).toBe("When something's wrong");
    expect(screen.getByRole("link", { name: "marvin@42lisboa.com" }).getAttribute("href")).toBe("mailto:marvin@42lisboa.com");
    expect(rules).not.toContain("{date of release}");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);                        // the page header only
    const updated = screen.getByText(/^Last updated: /);
    expect(updated.compareDocumentPosition(screen.getByRole("heading", { name: "1. Be respectful" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
