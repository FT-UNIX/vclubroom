import type { NextConfig } from "next";
import path from "node:path";
import { HTML_LIMITED_BOT_UA_RE_STRING } from "next/dist/shared/lib/router/utils/is-bot";
import { HEAD_FIRST_MARK } from "./server/head-first";

// The repository root: the app compiles frontend/src (the shared features, plan D6) and the workspace's one
// node_modules lives there, so Turbopack and the standalone output's file tracing both start from it.
const repo = path.resolve(import.meta.dirname, "..");

const config: NextConfig = {
  output: "standalone",                     // web/Dockerfile copies .next/standalone: no node_modules in the image
  outputFileTracingRoot: repo,
  poweredByHeader: false,
  // UP-1: the release this build is for (the image's APP_VERSION build argument), compared with X-Clubroom-Version.
  // The plain string: Next stringifies each define itself, unlike Vite's (#1752: stringified twice, the constant was
  // '"1.5.0"' with its quotes, never equal to the header, so the update bar never showed)
  compiler: { define: { __CLUBROOM_VERSION__: process.env.APP_VERSION ?? "" } },
  // E43-S04: the share preview images read the display font at run time (server/og.tsx); the logo is in public/
  outputFileTracingIncludes: {
    "/clubs/[slug]/about/opengraph-image": ["../node_modules/@fontsource/jersey-10/files/jersey-10-latin-400-normal.woff", "../node_modules/@fontsource/figtree/files/figtree-latin-400-normal.woff"],
  },
  cacheComponents: true,                    // D2/D3: public data cached with 'use cache', everything else per request
  partialPrefetching: true,
  turbopack: {
    root: repo,
    resolveAlias: {
      // Relative to this folder. This app's navigation (next/navigation); every other "@/" import is the frontend's code
      "@/shared/navigation": "./navigation/index.tsx",
      "@/shared/navigation/testing": "./navigation/testing.tsx",
      "@/*": "../frontend/src/*",
    },
  },
  // Next's own list, and a request the proxy marks (server/head-first.ts): its head before the stream, for the status
  htmlLimitedBots: new RegExp(`${HTML_LIMITED_BOT_UA_RE_STRING}|${HEAD_FIRST_MARK}`),
  experimental: {
    sri: { algorithm: "sha256" },           // D1: subresource integrity on every script Next loads, on top of the nonce CSP
    authInterrupts: true,                   // forbidden(): the 403 page for admin pages (server/session.ts, E43-S03)
  },
  // Development only: in production nginx sends these to the backends and storage before a request reaches this app
  // (frontend/nginx/default.conf). API_ORIGIN is then the compose stack's proxy, which picks Java or Rust per path.
  async rewrites() {
    const origin = process.env.API_ORIGIN ?? "http://localhost:8080";
    return ["/api", "/oauth2", "/login/oauth2", "/ical", "/media-public", "/media-private", "/v3/api-docs", "/swagger-ui"]
      .map((prefix) => ({ source: `${prefix}/:path*`, destination: `${origin}${prefix}/:path*` }));
  },
};

export default config;
