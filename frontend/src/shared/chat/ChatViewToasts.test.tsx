import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { ChatView } from "./ChatView";

/** A ResizeObserver that reports at once, with the element's height as offsetHeight. */
const realHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    callback: () => void;
    constructor(callback: () => void) { this.callback = callback; }
    observe() { this.callback(); }
    disconnect() {}
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 96 });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (realHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", realHeight);
  document.body.style.removeProperty("--toast-bottom");
});

const chat = (hideTabsOnPhone: boolean) => render(
  <TestRouter><ChatView label="Chat" hideTabsOnPhone={hideTabsOnPhone} footer={<textarea aria-label="Write a message" />}>{null}</ChatView></TestRouter>,
);

describe("toasts clear the composer (PT-1, #1890 TB-2)", () => {
  it("in a club channel, where the tab bar shows under the composer, above both", () => {
    chat(false);
    expect(document.body.style.getPropertyValue("--toast-bottom")).toBe("calc(var(--bottom-tabs-height) + 96px)");
  });

  it("in a conversation without the tab bar, above the composer alone", () => {
    chat(true);
    expect(document.body.style.getPropertyValue("--toast-bottom")).toBe("calc(96px - var(--sa-bottom))");
  });

  it("lets the tab bar's own value come back once the chat goes", () => {
    const { unmount } = chat(false);
    unmount();
    expect(document.body.style.getPropertyValue("--toast-bottom")).toBe("");
  });
});
