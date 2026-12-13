/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

// Where the dev server sends API and media calls. Parallel local stacks set their own (e.g. VITE_STORAGE_PROXY=http://localhost:8433),
// so one stack's uploads never land in another's storage.
const backend = process.env.VITE_BACKEND_PROXY ?? "http://localhost:8080";
const storage = process.env.VITE_STORAGE_PROXY ?? "http://localhost:8333";

/**
 * UP-1 (#1359): the release this build is, in index.html, for the update bar to compare with the API's
 * X-Clubroom-Version. A release build gets APP_VERSION (the tag) from frontend/Dockerfile; anything else is "local",
 * as nginx says without one.
 */
function clubroomVersion(): Plugin {
  const version = process.env.APP_VERSION || "local";
  return {
    name: "clubroom-version",
    transformIndexHtml: () => [{ tag: "meta", attrs: { name: "clubroom-version", content: version }, injectTo: "head" }],
  };
}

export default defineConfig({
 plugins: [react(), tailwindcss(), clubroomVersion()],
 resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
 server: {
   port: 5173,
   proxy: {
     "/api": { target: backend },
     "/oauth2": { target: backend },
     "/login/oauth2": { target: backend },
     "/.well-known/oauth-authorization-server": { target: backend },
     "/.well-known/openid-configuration": { target: backend },
     "/ical": { target: backend },
     "/v3/api-docs": { target: backend },
     "/swagger-ui": { target: backend },
     "/ws": { target: backend, ws: true },
     "/media-public": { target: storage },
     "/media-private": { target: storage },
   },
 },
 build: {
   rolldownOptions: {
     output: {
       codeSplitting: {
         groups: [
           // E21-S01-T3: the libraries every page needs, in their own file. They change only on upgrades, so a deploy
           // of app code leaves this file cached (about 165 KB gzipped).
           { name: "vendor", test: /node_modules[\\/](react|react-dom|scheduler|react-router|@tanstack|@base-ui|@floating-ui)[\\/]/, priority: 2 },
           // The rest of what the first page needs stays one file, rather than splitting into many small shared ones.
           { name: "shell", tags: ["$initial"], priority: 1 },
         ],
       },
     },
   },
 },
 test: { environment: "jsdom", setupFiles: ["./src/test-setup.ts"] },
});
