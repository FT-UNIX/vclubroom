import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it } from "vitest";
import { ClubCard } from "./ClubCard";
import type { ClubCardData } from "./api";

const club = { slug: "chess", name: "Chess Club", category: "Games", memberCount: 3, status: "ACTIVE" } as ClubCardData;

afterEach(cleanup);

describe("ClubCard", () => {
  it("shows the tagline when there is one", () => {
    render(<TestRouter><ClubCard club={{ ...club, tagline: "Blitz on Fridays" }} /></TestRouter>);
    expect(screen.getByText("Blitz on Fridays")).toBeTruthy();
  });

  it("shows no placeholder to visitors when there is no tagline", () => {
    render(<TestRouter><ClubCard club={club} /></TestRouter>);
    expect(screen.queryByText(/tagline/i)).toBeNull();
    expect(screen.getByText("3 members")).toBeTruthy();
  });
});
