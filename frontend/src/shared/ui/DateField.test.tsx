import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { DateField, DateTimeField } from "./DateField";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));
afterEach(() => { cleanup(); setDateClock(null); });

function Day({ future = false }: { future?: boolean }) {
  const [value, setValue] = useState("");
  return <><DateField id="d" aria-label="Day" future={future} value={value} onChange={setValue} /><output>{value}</output></>;
}

describe("DateField and DateTimeField (R8C-7)", () => {
  it("reads the day first, says it back in words, and asks again when it isn't a date", () => {
    render(<Day />);
    const field = screen.getByLabelText("Day");
    fireEvent.change(field, { target: { value: "3/9" } });
    expect(screen.getByText("2026-09-03")).toBeTruthy();
    expect(screen.getByText("Thu 3 Sep")).toBeTruthy();                                    // 3 September, never 9 March
    fireEvent.blur(field);
    expect((field as HTMLInputElement).value).toBe("03/09/2026");
    fireEvent.change(field, { target: { value: "31/02" } });
    expect(screen.getByText("Write the date with the day first, like 19/10 or 19 Oct.")).toBeTruthy();
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });

  it("in a field for the future, a day that has passed this year is next year's, and says so (DF-4, #1815)", () => {
    render(<Day future />);
    const field = screen.getByLabelText("Day");
    fireEvent.change(field, { target: { value: "19/10" } });                  // typed on 14 Dec 2026
    expect(screen.getByText("2027-10-19")).toBeTruthy();
    expect(screen.getByText("Tue 19 Oct 2027")).toBeTruthy();
    cleanup();
    render(<Day />);                                                            // a filter: this year's
    fireEvent.change(screen.getByLabelText("Day"), { target: { value: "19/10" } });
    expect(screen.getByText("2026-10-19")).toBeTruthy();
  });

  it("gives a Lisbon date and time once both are right, on the 24-hour clock", () => {
    function When() {
      const [value, setValue] = useState("");
      return <><DateTimeField id="starts" aria-label="Starts" timeLabel="Starts, time" value={value} onChange={setValue} /><output>{value || "none"}</output></>;
    }
    render(<When />);
    fireEvent.change(screen.getByLabelText("Starts"), { target: { value: "23 Oct" } });
    expect(screen.getByText("none")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Starts, time"), { target: { value: "6pm" } });
    expect(screen.getByText("Write the time as 18:00.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Starts, time"), { target: { value: "1800" } });
    expect(screen.getByText("2026-10-23T18:00")).toBeTruthy();
    expect(screen.getByText(/^Fri 23 Oct, 18:00/)).toBeTruthy();
  });

  it("names its calendar button, and falls back to typing when the browser refuses its month grid", () => {
    render(<Day />);
    // DF-3: never a name built from the field's lower-cased label; the caller names which date (calendarLabel)
    const button = screen.getByRole("button", { name: "Choose a date on a calendar" });
    // DF-5: letters are welcome, never corrected, capitalised or spell-checked
    const field = screen.getByLabelText("Day");
    expect([field.getAttribute("autocorrect"), field.getAttribute("autocapitalize"), field.getAttribute("spellcheck")]).toEqual(["off", "off", "false"]);
    const grid = document.querySelector<HTMLInputElement>("input[type=date]")!;
    grid.showPicker = () => { throw new DOMException("no", "NotAllowedError"); };
    fireEvent.click(button);
    expect(document.activeElement).toBe(screen.getByLabelText("Day"));
  });

  it("says why a typed day is outside the allowed ones", () => {
    function Expiry() {
      const [value, setValue] = useState("");
      return <DateField aria-label="Last busy day" min="2026-12-14" max="2026-12-28" outOfRange="Pick a date in the next 14 days."
                        value={value} onChange={setValue} />;
    }
    render(<Expiry />);
    fireEvent.change(screen.getByLabelText("Last busy day"), { target: { value: "5/1/2027" } });
    expect(screen.getByText("Pick a date in the next 14 days.")).toBeTruthy();
    expect(screen.getByLabelText("Last busy day").getAttribute("aria-invalid")).toBe("true");
  });
});
