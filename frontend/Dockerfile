# syntax=docker/dockerfile:1

# Built from the repository root (E43-S02): the npm workspace's one lockfile is there, so the frontend and the Next.js
# app share one copy of each package. The root .dockerignore keeps the backends, docs and node_modules out.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/
RUN --mount=type=cache,target=/root/.npm npm ci -w frontend
COPY frontend/ frontend/
# UP-1: the release (v1.5.0) the code is built for, so an open tab can tell when the server has moved on
ARG APP_VERSION=""
# #1436: E2E_HOOKS=1 only for an image the end-to-end tests run against (docker build --build-arg E2E_HOOKS=1)
ARG E2E_HOOKS=""
# src/shared/api/schema.d.ts is committed (generated from the backend's OpenAPI during development).
RUN APP_VERSION="$APP_VERSION" VITE_E2E_HOOKS="$E2E_HOOKS" npm run build -w frontend

# One container serves the SPA and is the reverse proxy for the API, WebSocket and media (09-deployment §5).
FROM nginx:1.31-alpine
COPY frontend/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY frontend/nginx/snippets/ /etc/nginx/snippets/
# E61-S02: templates/ gets BACKEND_RS_PROXY_SECRET and APP_VERSION filled in at start-up, and nothing else (the
# config's own $vars).
COPY frontend/nginx/templates/ /etc/nginx/templates/
ENV NGINX_ENVSUBST_FILTER=^(BACKEND_RS_|APP_VERSION$)
# #598 F5b: who serves /ws, picked by 15-backend-rs.envsh (BACKEND_RS_WS)
COPY frontend/nginx/ws/ /etc/nginx/ws/
COPY frontend/nginx/entrypoint/15-backend-rs.envsh /docker-entrypoint.d/
# The release in X-Clubroom-Version on API answers ("local" without one)
COPY frontend/nginx/entrypoint/17-version.envsh /docker-entrypoint.d/
# E43: pages from the SPA below, or from the Next.js app with NEXT_PAGES=1 (16-pages.envsh picks the snippets)
COPY frontend/nginx/pages/ /etc/nginx/pages/
COPY frontend/nginx/entrypoint/16-pages.envsh /docker-entrypoint.d/
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 80
