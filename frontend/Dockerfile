# syntax=docker/dockerfile:1

# Built from the repository root (E43-S02): the npm workspace's one lockfile is there, so the frontend and the Next.js
# app share one copy of each package. The root .dockerignore keeps the backends, docs and node_modules out.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/
RUN --mount=type=cache,target=/root/.npm npm ci -w frontend
COPY frontend/ frontend/
# src/shared/api/schema.d.ts is committed (generated from the backend's OpenAPI during development).
# UP-1 (#1359): the release (the tag, from .github/workflows/release.yml) goes into index.html for the update bar
ARG APP_VERSION=local
RUN npm run build -w frontend

# One container serves the SPA and is the reverse proxy for the API, WebSocket and media (09-deployment §5).
FROM nginx:1.31-alpine
COPY frontend/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY frontend/nginx/snippets/ /etc/nginx/snippets/
# E61-S02: templates/ gets BACKEND_RS_PROXY_SECRET filled in at start-up, and nothing else (the config's own $vars).
COPY frontend/nginx/templates/ /etc/nginx/templates/
ENV NGINX_ENVSUBST_FILTER=^BACKEND_RS_
COPY frontend/nginx/entrypoint/15-backend-rs.envsh /docker-entrypoint.d/
# E43: pages from the SPA below, or from the Next.js app with NEXT_PAGES=1 (16-pages.envsh picks the snippets)
COPY frontend/nginx/pages/ /etc/nginx/pages/
COPY frontend/nginx/entrypoint/16-pages.envsh /docker-entrypoint.d/
COPY --from=build /app/frontend/dist /usr/share/nginx/html
# UP-1 (#1359): every response says which release this proxy, and the SPA in it, is (X-Clubroom-Version, default.conf).
# A tag-like value only; anything else is "local".
ARG APP_VERSION=local
RUN v=$(printf '%s' "$APP_VERSION" | grep -Ex '[A-Za-z0-9._-]{1,40}' || echo local) \
 && sed -i "s/__APP_VERSION__/$v/" /etc/nginx/conf.d/default.conf \
 && grep -q "X-Clubroom-Version \"$v\"" /etc/nginx/conf.d/default.conf
EXPOSE 80
