# syntax=docker/dockerfile:1
# The Rust backend (E61): one static musl binary in an empty image. cargo-chef builds the dependencies in their own
# layer from a recipe of the manifests, so a change to our code rebuilds only our crates.

# The rust image's toolchain matches backend-rs/rust-toolchain.toml (which .dockerignore leaves out, so rustup doesn't
# fetch the wasm target and the dev components here).
# cargo-chef installed on the official rust image rather than its own (lukemathwalker/cargo-chef): official images are
# on Google's Docker Hub mirror, which CI builds through (Docker Hub's pull limit). The layer is cached, so it compiles once.
FROM rust:1.100.1-alpine3.24 AS chef
RUN apk add --no-cache musl-dev && cargo install cargo-chef --locked --version 0.1.78
WORKDIR /app

FROM chef AS planner
COPY . .
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS builder
# Checked queries compile against the committed .sqlx cache, never a live database (README.md).
ENV SQLX_OFFLINE=true
COPY --from=planner /app/recipe.json recipe.json
RUN cargo chef cook --release --locked --recipe-path recipe.json --bin backend-rs
COPY . .
RUN cargo build --release --locked --bin backend-rs && cp target/release/backend-rs /backend-rs

FROM scratch
COPY --from=builder /backend-rs /backend-rs
USER 65532:65532
EXPOSE 8080
# The commit it was built from (release.yml passes it), for the admins' health view (E61-S14).
ARG APP_REVISION=
ENV APP_REVISION=${APP_REVISION}
# The binary asks itself for /health/ready (no wget in this image). compose.prod.yaml starts the proxy only once this
# is healthy, so the first checks come every second: a normal start holds the proxy back for about a second.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --start-interval=1s --retries=3 \
  CMD ["/backend-rs", "healthcheck"]
ENTRYPOINT ["/backend-rs"]
