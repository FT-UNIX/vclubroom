import type { NextConfig } from "next";
import path from "node:path";

// The repository root: the app compiles frontend/src (the shared features, plan D6) and the workspace's one
// node_modules lives there, so Turbopack and the standalone output's file tracing both start from it.
const repo = path.resolve(import.meta.dirname, "..");

const config: NextConfig = {
  output: "standalone",                     // web/Dockerfile copies .next/standalone: no node_modules in the image
  outputFileTracingRoot: repo,
  poweredByHeader: false,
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
  // D1: subresource integrity on every script Next loads, on top of the nonce CSP (proxy.ts)
  experimental: { sri: { algorithm: "sha256" } },
  // Development only: in production nginx sends /api to the backends before a request reaches this app.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${process.env.API_ORIGIN ?? "http://localhost:8080"}/api/:path*` }];
  },
};

export default config;
