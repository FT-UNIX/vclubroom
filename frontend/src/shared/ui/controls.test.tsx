import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkbox } from "./checkbox";
import { RadioGroup, RadioOption } from "./radio-group";
import { SegmentedControl } from "./segmented-control";

afterEach(cleanup);

describe("shared form controls (E57-S07)", () => {
  it("a checkbox toggles from its label and says so", async () => {
    const onChange = vi.fn();
    render(<label><Checkbox onCheckedChange={onChange} /> Pin to the top</label>);
    const box = screen.getByRole("checkbox", { name: "Pin to the top" });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByText("Pin to the top"));
    expect(onChange).toHaveBeenCalledWith(true, expect.anything());
  });

  it("a radio group picks one option from its row", async () => {
    function Harness() {
      const [value, setValue] = useState("members");
      return (
        <RadioGroup aria-label="Who can see it" value={value} onValueChange={(v) => setValue(v as string)}>
          <RadioOption value="everyone" label="Everyone" description="Anyone with the link." />
          <RadioOption value="members" label="Members" />
        </RadioGroup>
      );
    }
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "Who can see it" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Members" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText("Everyone"));
    expect(screen.getByRole("radio", { name: /Everyone/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText("Members"));
    expect(screen.getByRole("radio", { name: "Members" }).getAttribute("aria-checked")).toBe("true");
  });

  it("a segmented control always keeps one option on", async () => {
    const onChange = vi.fn();
    render(<SegmentedControl label="View" value="posts" onValueChange={onChange}
                             options={[{ value: "posts", label: "Posts" }, { value: "chat", label: "Chat" }]} />);
    expect(screen.getByRole("group", { name: "View" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Posts" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Posts" }));
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(onChange).toHaveBeenCalledWith("chat");
  });
});
