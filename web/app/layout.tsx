import "@/app/theme.css";
import { dehydrate, QueryClient } from "@tanstack/react-query";
import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { THEME_COLOR, THEME_COOKIE } from "@/shared/lib/theme";
import { pageMetadata } from "../server/metadata";
import { platformKeys } from "@/features/platform";
import { publicData } from "../server/public";
import { getMe } from "../server/session";
import { shellCounts } from "../server/shell";
import { Providers } from "./providers";
import { Shell } from "./shell";

// D1: the document renders per request, so Next can give every inline script the request's nonce (proxy.ts)
export const instant = false;

/** What the landing page says about the site: the default description of every page (E43-S04). */
const SITE_DESCRIPTION = "Find clubs on campus, join them, and follow their posts, chats and events in one place.";

/**
 * Metadata every page starts from. Share previews need absolute addresses (E43-S04): the site's own, APP_PUBLIC_URL,
 * read when the page renders (never at build time, which knows no address).
 */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return {
    ...pageMetadata(null, SITE_DESCRIPTION),
    metadataBase: new URL(process.env.APP_PUBLIC_URL ?? "http://localhost:3000"),
    manifest: "/manifest.webmanifest",
    icons: { icon: "/favicon.svg", apple: "/icons/apple-touch-icon.png" },
    // E57-S10 (SA-1): installed on iOS, the page draws under the status bar too, below the top bar's --sa-top padding
    appleWebApp: { title: "Clubroom", statusBarStyle: "black-translucent" },
  };
}

/**
 * E57-S10 (SA-1): drawn under the notch and home indicator (insets in theme.css), the keyboard resizes the layout, zoom
 * stays (WCAG 1.4.4). The browser's bars take the theme's background: the chosen one from the cookie, else the device's.
 */
export async function generateViewport(): Promise<Viewport> {
  const chosen = (await cookies()).get(THEME_COOKIE)?.value;
  const base: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", interactiveWidget: "resizes-content" };
  if (chosen === "light" || chosen === "dark") return { ...base, themeColor: THEME_COLOR[chosen] };
  return { ...base, themeColor: [{ media: "(prefers-color-scheme: light)", color: THEME_COLOR.light }, { media: "(prefers-color-scheme: dark)", color: THEME_COLOR.dark }] };
}

/**
 * The document, providers and the shell (AppLayout: the top bar, live updates, the footer, the tab bar), around every
 * page, the error pages included (E43-S03). Two things are known on the server so the first paint is already right
 * (release-1-5-gaps.md NX-1): the theme, from its cookie (theme-init.js handles "system" and browsers without the
 * cookie yet), and who is logged in, which goes into the browser's query cache as ["me"], with a member's shell counts
 * (server/shell.ts).
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  // The footer's version comes from the changelog (E43-S04): from the shared copy, so every page renders it on the
  // server, and /changelog's own data is already in the browser's cache when its page hydrates
  const [jar, me, changelog] = await Promise.all([cookies(), getMe(), publicData([[platformKeys.changelog, "/api/public/changelog"]])]);
  const dark = jar.get(THEME_COOKIE)?.value === "dark";
  const known = new QueryClient();
  if (me !== undefined) known.setQueryData(["me"], me);
  const state = dehydrate(known);
  state.queries.push(...(changelog?.state.queries ?? []));
  // a member's shell counts, so the shell and the pages that seed them never render from different caches (#418)
  if (me) state.queries.push(...(await shellCounts()).queries);
  return (
    // theme-init.js may still switch the class before React hydrates: not a mismatch to report
    <html lang="en" className={dark ? "dark" : undefined} suppressHydrationWarning>
      {/* Before the first paint. A file, not inline, so it needs no nonce. */}
      <head>
        <script src="/theme-init.js" />
        {/* UP-1 (#1359): the release this page is, for the update bar (next.config.ts) */}
        <meta name="clubroom-version" content={process.env.CLUBROOM_VERSION} />
      </head>
      <body>
        <Providers state={state}>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
