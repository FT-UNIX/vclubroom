import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { OAuthErrorPage } from "./OAuthErrorPage";

afterEach(cleanup);

describe("OAuthErrorPage (DV-39)", () => {
  it.each([
    ["app", /doesn't know the app/],
    ["address", /didn't register with Clubroom/],
    ["request", /missing something/],
    ["anything", /missing something/],
    ["constructor", /missing something/],   // the code review on #581: never an inherited property
    ["toString", /missing something/],
  ])("words what=%s", (what, text) => {
    render(<TestRouter url={`/oauth/error?what=${what}`} path="/oauth/error"><OAuthErrorPage /></TestRouter>);
    expect(screen.getByRole("heading", { level: 1, name: "This app's login didn't work" })).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
  });
});
