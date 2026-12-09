import type { NextConfig } from "next";
import path from "node:path";

// The repository root: the app compiles frontend/src (the shared features, plan D6) and the workspace's one
// node_modules lives there, so Turbopack and the standalone output's file tracing both start from it.
const repo = path.resolve(import.meta.dirname, "..");

const config: NextConfig = {
  output: "standalone",                     // web/Dockerfile copies .next/standalone: no node_modules in the image
  outputFileTracingRoot: repo,
  poweredByHeader: false,
  // E43-S04: the share preview images read the display font at run time (server/og.tsx); the logo is in public/
  outputFileTracingIncludes: {
    "/opengraph-image": ["../node_modules/@fontsource/jersey-10/files/jersey-10-latin-400-normal.woff", "../node_modules/@fontsource/figtree/files/figtree-latin-400-normal.woff"],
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
  // Metadata in the head for every visitor, not streamed after it (E43-S07): a streamed head starts the response before
  // the layouts have run, which pins its status at 200, so an admin page's forbidden() could no longer answer 403
  // (release-1-5-gaps.md NX-3). The pages await their data before anything shows anyway.
  htmlLimitedBots: /.*/,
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
