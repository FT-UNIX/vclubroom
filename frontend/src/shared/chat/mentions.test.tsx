import { render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { describe, expect, it } from "vitest";
import { MessageText, plainText, withTokens } from "./mentions";

const bob = { id: "11111111-2222-3333-4444-555555555555", login: "bob.s", displayName: "Bob S" };

describe("mentions (E38-S03)", () => {
  it("shows tokens as @login links, and as text where text is needed", () => {
    const body = `hey <@${bob.id}>, and <@99999999-2222-3333-4444-555555555555>`;
    render(<TestRouter><MessageText body={body} mentions={[bob]} myId="me" /></TestRouter>);
    // R7F-2: read as it shows, "@bob.s", with the name as its description
    expect(screen.getByRole("link", { name: "@bob.s" }).getAttribute("aria-description")).toBe("Bob S");
    expect(screen.getByText("@someone")).toBeTruthy();
    expect(plainText(body, [bob])).toBe("hey @bob.s, and @someone");
  });

  it("turns @logins back into tokens, whole words only", () => {
    expect(withTokens("hi @bob.s! and @bob.sx", [bob])).toBe(`hi <@${bob.id}>! and @bob.sx`);
  });
});
