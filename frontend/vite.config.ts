/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

// Tests run on a device on Lisbon's clock, as the site's people mostly are, wherever the machine is (CI runs UTC): PT-28's
// "(Lisbon time)" note shows only off it, and has its own tests for that (useLisbonNote.test). Set here, before the
// test workers start, so they inherit it.
if (process.env.VITEST) process.env.TZ = "Europe/Lisbon";

// Where the dev server sends API and media calls. Parallel local stacks set their own (e.g. VITE_STORAGE_PROXY=http://localhost:8433),
// so one stack's uploads never land in another's storage.
const backend = process.env.VITE_BACKEND_PROXY ?? "http://localhost:8080";
const storage = process.env.VITE_STORAGE_PROXY ?? "http://localhost:8333";

export default defineConfig({
 plugins: [react(), tailwindcss()],
 // UP-1: the release this build is for (the image's APP_VERSION build argument), compared with X-Clubroom-Version
 define: { __CLUBROOM_VERSION__: JSON.stringify(process.env.APP_VERSION ?? "") },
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
           // of app code leaves this file cached. Only what the first page loads (#1556's headroom): the parts of Base UI
           // and Floating UI only lazy pages use (dialogs, menus, popovers) load with those pages.
           // Its contents now follow what the first page imports: a change that pulls a new Base UI part into the shell
           // changes vendor's hash (and so its cache) without any upgrade.
           { name: "vendor", test: /node_modules[\\/](react|react-dom|scheduler|react-router|@tanstack|@base-ui|@floating-ui)[\\/]/,
             tags: ["$initial"], priority: 2 },
           // The rest of what the first page needs stays one file, rather than splitting into many small shared ones.
           { name: "shell", tags: ["$initial"], priority: 1 },
         ],
       },
     },
   },
 },
 test: { environment: "jsdom", setupFiles: ["./src/test-setup.ts"] },
});
