import "@/app/theme.css";
import { dehydrate, QueryClient } from "@tanstack/react-query";
import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { THEME_COOKIE } from "@/shared/lib/theme";
import { getMe } from "../server/session";
import { Providers } from "./providers";
import { Shell } from "./shell";

// D1: the document renders per request, so Next can give every inline script the request's nonce (proxy.ts)
export const instant = false;

export const metadata: Metadata = {
  title: "Clubroom",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/favicon.svg", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { title: "Clubroom" },
};

export const viewport: Viewport = {
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#f5f6fb" }, { media: "(prefers-color-scheme: dark)", color: "#0f1222" }],
};

/**
 * The document, providers and the shell (AppLayout: the top bar, live updates, the footer, the tab bar), around every
 * page, the error pages included (E43-S03). Two things are known on the server so the first paint is already right
 * (release-1-5-gaps.md NX-1): the theme, from its cookie (theme-init.js handles "system" and browsers without the
 * cookie yet), and who is logged in, which goes into the browser's query cache as ["me"].
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  const [jar, me] = await Promise.all([cookies(), getMe()]);
  const dark = jar.get(THEME_COOKIE)?.value === "dark";
  const known = new QueryClient();
  if (me !== undefined) known.setQueryData(["me"], me);
  return (
    // theme-init.js may still switch the class before React hydrates: not a mismatch to report
    <html lang="en" className={dark ? "dark" : undefined} suppressHydrationWarning>
      {/* Before the first paint. A file, not inline, so it needs no nonce. */}
      <head><script src="/theme-init.js" /></head>
      <body>
        <Providers state={dehydrate(known)}>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
