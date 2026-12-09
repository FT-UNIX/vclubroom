import "@/app/theme.css";
import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { Providers } from "./providers";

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

/** The document, theme and providers. The shell (AppLayout, sign-in, realtime) arrives in E43-S03. */
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  return (
    <html lang="en" suppressHydrationWarning>
      {/* Before the first paint: the saved or the device's theme. A file, not inline, so it needs no nonce. */}
      <head><script src="/theme-init.js" /></head>
      <body><Providers>{children}</Providers></body>
    </html>
  );
}
