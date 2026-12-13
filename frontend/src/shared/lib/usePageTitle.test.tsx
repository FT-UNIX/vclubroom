import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { usePageTitle } from "./usePageTitle";

function Layout({ children }: { children?: React.ReactNode }) {
  usePageTitle("Channels", "Chess Club", { fallback: true });
  return <>{children}</>;
}
function Page({ name }: { name: string }) {
  usePageTitle(name, "Chess Club");
  return null;
}

afterEach(cleanup);

describe("usePageTitle (#1183, AX-7)", () => {
  it("lets the page name itself over its layout, and falls back to the layout when it goes", () => {
    const view = render(<Layout><Page name="#random" /></Layout>);
    expect(document.title).toBe("#random · Chess Club · Clubroom");
    view.rerender(<Layout />);
    expect(document.title).toBe("Channels · Chess Club · Clubroom");
    view.unmount();
    expect(document.title).toBe("Clubroom");
  });

  it("keeps the new page's title when the old one unmounts after it", () => {
    const view = render(<><Page name="Old" /><Page name="New" /></>);
    view.rerender(<Page key="b" name="New" />);
    expect(document.title).toBe("New · Chess Club · Clubroom");
  });
});
