import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetModules(); });

async function load(onLisbonTime: boolean) {
  vi.doMock("./dates", async (real) => ({ ...(await real<typeof import("./dates")>()), deviceOnLisbonTime: () => onLisbonTime }));
  return import("./useLisbonNote");
}

describe("useLisbonNote (PT-28)", () => {
  it("says (Lisbon time) once per screen when the device's clock isn't Lisbon's", async () => {
    const { useLisbonNote } = await load(false);
    function Time({ at }: { at: string }) { return <p>Busy until {at}{useLisbonNote()}</p>; }
    render(<><Time at="04:00" /><Time at="18:00" /></>);
    expect(screen.getByText("Busy until 04:00 (Lisbon time)")).toBeTruthy();
    expect(screen.getByText("Busy until 18:00")).toBeTruthy();
  });

  it("says nothing when the device is on Lisbon's clock", async () => {
    const { useLisbonNote } = await load(true);
    function Time() { return <p>Busy until 04:00{useLisbonNote()}</p>; }
    render(<Time />);
    expect(screen.getByText("Busy until 04:00")).toBeTruthy();
  });
});
