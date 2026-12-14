"use client";
import dynamic from "next/dynamic";

/**
 * `/` for each kind of visit. Every client module a page references statically ships with it, whichever one renders, so
 * the three pages load through next/dynamic: still rendered on the server, but a visitor downloads only the landing
 * page, not Home's feed, Markdown and goals (E43-S03 size check). Each imports its own file, not a feature's barrel.
 */
const MemberHome = dynamic(() => import("./member-home").then((m) => m.MemberHome));   // Home, behind the gates (#1075)
const LandingPage = dynamic(() => import("@/features/discovery/LandingPage").then((m) => m.LandingPage));
const IndexPage = dynamic(() => import("@/features/home/IndexPage").then((m) => m.IndexPage));

export function RootPage({ visit }: { visit: "member" | "visitor" | "unknown" }) {
  return visit === "member" ? <MemberHome /> : visit === "visitor" ? <LandingPage /> : <IndexPage />;
}
