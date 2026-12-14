# syntax=docker/dockerfile:1
# The Next.js app (E43): built from the repository root, like the proxy image, for the npm workspace's one lockfile and
# because it compiles the frontend's shared code (frontend/src). The root .dockerignore keeps the rest out.

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/
COPY web/package.json web/
RUN --mount=type=cache,target=/root/.npm npm ci -w web -w frontend
COPY frontend/ frontend/
COPY web/ web/
# web/public is a link to frontend/public: the same icons, manifest and theme script as the SPA
RUN rm web/public && cp -r frontend/public web/public
ENV NEXT_TELEMETRY_DISABLED=1
# UP-1: the release (v1.5.0) the code is built for, so an open tab can tell when the server has moved on
ARG APP_VERSION=""
# #1436: E2E_HOOKS=1 only for an image the end-to-end tests run against (docker build --build-arg E2E_HOOKS=1)
ARG E2E_HOOKS=""
RUN APP_VERSION="$APP_VERSION" NEXT_PUBLIC_E2E_HOOKS="$E2E_HOOKS" npm run build -w web

# Standalone output: the server and only the files it needs, no node_modules or sources.
FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# D4: the container is capped at 256 MB (compose.prod.yaml); the heap stays well under it
ENV NODE_OPTIONS=--max-old-space-size=192
COPY --from=build --chown=node:node /app/web/.next/standalone ./
COPY --from=build --chown=node:node /app/web/.next/static ./web/.next/static
COPY --from=build --chown=node:node /app/web/public ./web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "web/server.js"]
