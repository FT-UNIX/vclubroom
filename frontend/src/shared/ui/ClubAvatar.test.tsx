import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ClubAvatar } from "./ClubAvatar";

afterEach(cleanup);

describe("ClubAvatar (E42-S01)", () => {
  it("draws people as circles and clubs as rounded squares", () => {
    const { container } = render(<><ClubAvatar name="Ana Lopes" /><ClubAvatar name="Chess Club" shape="square" /></>);
    const [person, club] = Array.from(container.querySelectorAll("[data-slot=avatar]"));
    expect(person!.getAttribute("data-shape")).toBe("circle");
    expect(person!.className).not.toContain("rounded-[22%]");
    expect(club!.getAttribute("data-shape")).toBe("square");
    expect(club!.className).toContain("rounded-[22%]");
    expect(club!.textContent).toBe("CC");
  });
});
