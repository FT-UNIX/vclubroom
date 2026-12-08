# syntax=docker/dockerfile:1

FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
# src/shared/api/schema.d.ts is committed (generated from the backend's OpenAPI during development).
RUN npm run build

# One container serves the SPA and is the reverse proxy for the API, WebSocket and media (09-deployment §5).
FROM nginx:1.31-alpine
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY nginx/snippets/ /etc/nginx/snippets/
# E61-S02: templates/ gets BACKEND_RS_PROXY_SECRET filled in at start-up, and nothing else (the config's own $vars).
COPY nginx/templates/ /etc/nginx/templates/
ENV NGINX_ENVSUBST_FILTER=^BACKEND_RS_
COPY --chmod=755 nginx/entrypoint/15-backend-rs-secret.sh /docker-entrypoint.d/
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
