import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Link, Navigate, NavLink, Outlet, OutletProvider, useLeaveGuard, useLocation, useNavigate, useOfflineNavigation, useOutletContext, useParams, useSearchParams } from "./index";
import { match, renderWithRouter } from "./testing";
import { toast } from "sonner";

afterEach(cleanup);

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname}{search}</p>;
}
const where = () => screen.getByTestId("where").textContent;

describe("the Next.js app's navigation (E43-S02)", () => {
  it("follows links, and marks the current page as React Router's NavLink does", () => {
    renderWithRouter(<nav>
      <NavLink to="/" end>Home</NavLink>
      <NavLink to="/clubs" className={({ isActive }) => (isActive ? "on" : "off")}>Clubs</NavLink>
      <Link to="/clubs/chess">Chess</Link>
      <Where />
    </nav>, { url: "/" });
    const home = screen.getByRole("link", { name: "Home" });
    const clubs = screen.getByRole("link", { name: "Clubs" });
    expect([home.getAttribute("aria-current"), clubs.getAttribute("aria-current"), clubs.className]).toEqual(["page", null, "off"]);

    fireEvent.click(screen.getByRole("link", { name: "Chess" }));
    expect(where()).toBe("/clubs/chess");
    expect([home.getAttribute("aria-current"), clubs.getAttribute("aria-current"), clubs.className]).toEqual([null, "page", "on"]);
  });

  it("reads params from the pattern, and changes search params by value or from the current ones", () => {
    function Page() {
      const { slug } = useParams<{ slug: string }>();
      const [params, setParams] = useSearchParams();
      return <>
        <p>{slug}: {params.get("tab") ?? "none"}</p>
        <button type="button" onClick={() => setParams({ tab: "events" })}>Events</button>
        <button type="button" onClick={() => setParams((current) => { current.set("page", "2"); return current; }, { replace: true })}>Next page</button>
        <Where />
      </>;
    }
    renderWithRouter(<Page />, { url: "/clubs/chess", path: "/clubs/:slug" });
    expect(screen.getByText("chess: none")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Events" }));
    expect(screen.getByText("chess: events")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(where()).toBe("/clubs/chess?tab=events&page=2");
  });

  it("redirects with Navigate, and navigates with useNavigate", async () => {
    function Go() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate("/people/requests")}>Go</button>;
    }
    renderWithRouter(<Navigate to="/home" replace />, { url: "/old", path: "/old", routes: { "/home": <Go />, "/people/:tab": <p>requests</p> } });
    fireEvent.click(await screen.findByRole("button", { name: "Go" }));
    expect(screen.getByText("requests")).toBeTruthy();
  });

  it("shows a layout's page in its Outlet, with the layout's context", () => {
    function Layout() { return <section><h1>Chess Club</h1><Outlet context={{ id: "c1" }} /></section>; }
    function Page() { return <p>club {useOutletContext<{ id: string }>().id}</p>; }
    renderWithRouter(<OutletProvider outlet={<Page />}><Layout /></OutletProvider>);
    expect(screen.getByText("club c1")).toBeTruthy();
  });

  it("asks before leaving through a link or useNavigate, then leaves or stays", async () => {
    function Editor() {
      const guard = useLeaveGuard((next) => !next || next.pathname !== "/rules");
      const navigate = useNavigate();
      return <>
        <Link to="/elsewhere">Elsewhere</Link>
        <Link to="/rules?draft=1">Same page</Link>
        <button type="button" onClick={() => navigate("/admin")}>Admin</button>
        {guard.blocked && <div role="dialog"><button type="button" onClick={guard.stay}>Stay</button><button type="button" onClick={guard.proceed}>Leave</button></div>}
        <Where />
      </>;
    }
    const router = renderWithRouter(<Editor />, { url: "/rules", path: "/rules", routes: { "/elsewhere": <p>elsewhere</p>, "/admin": <p>admin</p> } });

    fireEvent.click(screen.getByRole("link", { name: "Same page" }));            // not leaving: no question
    expect(where()).toBe("/rules?draft=1");

    fireEvent.click(screen.getByRole("link", { name: "Elsewhere" }));
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(where()).toBe("/rules?draft=1");

    fireEvent.click(screen.getByRole("button", { name: "Admin" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(screen.getByText("admin")).toBeTruthy();
    expect(router.location().pathname).toBe("/admin");
  });

  it("asks the browser before the tab closes while the guard holds", () => {
    function Editor() { useLeaveGuard(() => true); return null; }
    renderWithRouter(<Editor />);
    const event = new Event("beforeunload", { cancelable: true });
    act(() => { window.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
  });

  it("matches React Router's patterns as the tests write them", () => {
    expect(match("/clubs/:slug", "/clubs/chess")).toEqual({ slug: "chess" });
    expect(match("/people/:tab?", "/people")).toEqual({});
    expect(match("/people/:tab?", "/people/requests")).toEqual({ tab: "requests" });
    expect(match("/c/:slug/*", "/c/chess/s/general")).toEqual({ slug: "chess", "*": "s/general" });
    expect(match("/clubs/:slug", "/clubs")).toBeNull();
    expect(match("/clubs", "/clubs/chess")).toBeNull();
  });

  it("offline, only changes the address and waits; back online, goes there (ON-1, #1779)", () => {
    function Page() {
      const navigate = useNavigate();
      const offline = useOfflineNavigation();
      return <>
        <button type="button" onClick={() => navigate("/clubs/chess")}>Chess</button>
        <button type="button" onClick={offline.retry}>Try again</button>
        {offline.to && <p>offline, waiting for {offline.to}</p>}
        <Where />
      </>;
    }
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      renderWithRouter(<Page />, { url: "/" });
      fireEvent.click(screen.getByRole("button", { name: "Chess" }));
      expect(screen.getByText("offline, waiting for /clubs/chess")).toBeTruthy();
      expect(window.location.pathname).toBe("/clubs/chess");          // the address changed
      expect(where()).toBe("/");                                        // the router wasn't asked: no full load
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(where()).toBe("/");                                        // still offline: it stays
      onLine.mockReturnValue(true);
      act(() => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
      expect(where()).toBe("/clubs/chess");
      expect(screen.queryByText(/offline, waiting/)).toBeNull();
    } finally {
      onLine.mockRestore();
    }
  });

  it("offline, keeps a tab or filter as it is and says so, instead of a full load (ON-1, #1779)", () => {
    function Tabs() {
      const [params, setParams] = useSearchParams();
      return <><button type="button" onClick={() => setParams({ scope: "all" })}>Everything</button><p>{params.get("scope") ?? "mine"}</p><Where /></>;
    }
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      renderWithRouter(<Tabs />, { url: "/calendar" });
      fireEvent.click(screen.getByRole("button", { name: "Everything" }));
      expect(where()).toBe("/calendar");
      expect(error).toHaveBeenCalledWith("You're offline. Try again when you're back.");
      onLine.mockReturnValue(true);
      fireEvent.click(screen.getByRole("button", { name: "Everything" }));
      expect(where()).toBe("/calendar?scope=all");
    } finally {
      onLine.mockRestore();
      error.mockRestore();
    }
  });
});
