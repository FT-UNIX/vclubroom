# web: the Next.js app (E43)

The frontend's next home: pages rendered on the server, moving here one area at a time (E43-S03 to S07) until production
switches over (S08). Until then the SPA in `../frontend` is what people use.

- **One copy of the features.** This app imports `../frontend/src` through the `@/` alias (`next.config.ts`,
  `tsconfig.json`), so a feature is written once and runs in both apps. Features navigate through
  `@/shared/navigation`. This app's version is `navigation/index.tsx` (next/navigation), the SPA's is in
  `../frontend/src/shared/navigation` (React Router), and both follow its `contract.ts`.
- **One workspace.** Install from the repository root (`npm ci`): both apps share one `node_modules` and so one React.
- **Content security policy.** `proxy.ts` sends a fresh nonce on every page (plan D1). Keep inline scripts out: put them
  in `public/` (a link to `../frontend/public`), like `theme-init.js`.
- **Server code** (`server/`, route files) stays out of `../frontend/src`. `server/api.ts` calls the API as the visitor,
  through the proxy; `server/session.ts` reads who is logged in once per request, for the shell's first paint and the
  guards.
- **Pages.** A page file under `app/` renders a feature's page through its client boundary in `client/`. Pages for
  members go in `app/(member)/`, and their first segment in `server/member-areas.ts`, so visitors without a session
  get a 307 to the login page from `proxy.ts`. Admin pages call `requireAdmin()`, which gives the 403 page.

```bash
npm ci                      # at the repository root
cd web
npm run dev                 # http://localhost:3000; /api goes to API_ORIGIN (default http://localhost:8080)
npm run lint && npm run typecheck && npm test
npm run build && npm run size    # Chromium: CHROMIUM_PATH, or npx playwright install chromium
```

**Tests.** `npm test` runs this app's own tests and the features' tests listed in `vitest.config.ts`, on this app's
navigation. Tests put components on a page with `TestRouter` or `renderWithRouter` from `@/shared/navigation/testing`,
never with a router of their own, so the same test runs in both apps.

**End to end.** `npm run e2e` runs `e2e/` against a stack whose proxy sends pages here (below), as the bootstrap
admin: `E2E_BASE_URL`, `E2E_ADMIN_USERNAME`, `E2E_ADMIN_PASSWORD`, and `E2E_ADMIN_TOTP_SECRET` once the admin has an
authenticator (the first run sets one up where the stack has `APP_TWO_FACTOR_KEY`, and prints it).

**Deploying.** The image is `web/Dockerfile`, built from the repository root, and the service is `frontend` in
`compose.prod.yaml`, behind the `next` profile. A test stack sets `COMPOSE_PROFILES=next` and `NEXT_PAGES=1`
(`.env.example`). The proxy then sends pages and `/_next/` to it, and `deploy/deploy.sh` waits for it with the backends.
