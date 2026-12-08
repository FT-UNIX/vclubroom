# backend-rs: the Rust backend

The backend is moving from Java/Spring (`backend/`) to Rust, one area at a time, with no downtime (epic E61). Both run
in production on the same PostgreSQL; nginx sends each area's paths to this service once it's ported
(`frontend/nginx/default.conf`, `upstream backend_rs`), and everything else still goes to Java.

## Crates

| Crate | What it holds | May depend on |
|---|---|---|
| `crates/domain` | Types, validation, the Markdown, mention and emoji token rules, the API's problem body | `serde` (optional) only |
| `crates/platform` | What every area shares: settings, PostgreSQL (sqlx), Redis, rate limits, and the HTTP edge (who is calling, CSRF, scopes, errors) | `domain`, sqlx, redis, axum |
| `crates/server` | The HTTP service (axum, tokio), the `backend-rs` binary | everything |
| `crates/contract` | Tests only, never in the image: the contract harness both backends pass, and the route inventory's checks | `server` (its tests), reqwest, jsonschema |

`domain` does no I/O (no async runtime, no database, no HTTP), so that the native apps' Rust core (E49, E50) can use
it. ARCHITECTURE.md describes how the crates are cut and how code is written here. CI checks that it builds with `--no-default-features --target wasm32-unknown-unknown`. The
global allocator (mimalloc: musl's own is slow under tokio) is set in `server` only.

## Running it

```sh
cd backend-rs
docker compose -f ../compose.yaml -f ../compose.dev.yaml up -d postgres   # or the whole dev stack
DB_PASSWORD=<from ../.env> BACKEND_RS_PROXY_SECRET=local-dev-secret-0123 PORT=8081 cargo run   # Java has 8080
curl localhost:8081/api/v2-probe
```

Settings (environment): `DB_HOST` (localhost), `DB_PORT` (5432), `DB_NAME` (vclubroom), `DB_USER` (vclubroom),
`DB_PASSWORD` (required), `DB_MAX_CONNECTIONS` (5), `DB_ACQUIRE_TIMEOUT_MS` (3000), `REDIS_HOST` (localhost),
`REDIS_PORT` (6379), `RATE_LIMIT_PUBLIC_BURST` (600), `RATE_LIMIT_PUBLIC_PER_HOUR` (36000), `BACKEND_RS_PROXY_SECRET` (required, 16+ characters), `PORT` (8080), `APP_VERSION` (local),
`RUST_LOG` (info).

**Who is calling (E61-S02).** Until this service has its own sessions, nginx asks Java's `/internal/whoami` before an
authenticated route, and passes the answer in `X-Vc-*` headers with `X-Vc-Proxy-Secret`. Without the right secret those
headers are ignored and the caller is anonymous. Public routes skip the question, so they keep working while Java is
down. Every API route is registered through `platform::http::ApiRoutes`, which takes its access rule (public, a scope,
session only, admin). See `frontend/nginx/snippets/` for nginx's side, and `platform::http` for the checks and their
errors. The tests that compare with Java's sources (the rate-limit script and limits, the scope names) skip themselves
once those sources are gone. The rate limiter's Redis test runs when `TEST_REDIS_URL` is set (CI sets it).

Routes: `/health` (the process answers), `/health/ready` (the database answers; Docker's health check, through
`backend-rs healthcheck`), `/api/v2-probe` (the smoke route), `/api/v2-probe/caller` (who the service thinks you
are: a session, or a token with `profile:read`). Errors are RFC 9457 problem details with a `code`, the same
shape as the Java backend's, from `domain::problem::Problem`.

## Checks

On this machine, build through the shared queue:

```sh
job -- cargo fmt --all --check
job -- cargo clippy --workspace --all-targets -- -D warnings
job -- cargo test --workspace
job -- cargo check -p domain --no-default-features --target wasm32-unknown-unknown
```

`rust-toolchain.toml` pins the toolchain; the Docker build uses the matching `rust` image. The dev profile keeps only
line tables as debug info, to save build memory and disk.

## The contract harness and the route inventory

`routes.toml` lists every route Java serves and who serves it now (`java`, `rust`, or `removed` with the owner's
approval). `routes/java-openapi.json` is Java's API document, committed; a Java test fails when it drifts, and says how
to regenerate it. `cargo test` checks that the three agree with the Rust router and nginx (ARCHITECTURE.md §13). When
you port a route: register it in `ApiRoutes`, send it to the Rust backend in `frontend/nginx/default.conf`, and mark it
`served = "rust"`.

The harness (`crates/contract/tests/`) runs HTTP scenarios through nginx against the production stack built from
local images (ARCHITECTURE.md §11). From the repository root:

```sh
docker build -t vclubroom-backend:harness backend      # and backend-rs, and frontend as vclubroom-proxy
IMAGE_REPO=vclubroom APP_VERSION=harness scripts/contract-harness.sh up
scripts/contract-harness.sh run java      # every path on Java
scripts/contract-harness.sh run routed    # as in production
scripts/contract-harness.sh down
```

A port is done when its area's scenarios pass in both. CI runs both in the images job.

## The schema belongs to Flyway

Until Java is switched off (E61-S12), the Java backend's Flyway migrations (`backend/src/main/resources/db/migration`)
own the schema. This service never runs DDL: `db` has no sqlx `migrate` feature and no migrations directory. The
database enforces it too: in production backend-rs signs in as `vclubroom_rs`, a member of `vclubroom_dml`, which may
only select, insert, update and delete rows in the module schemas (the migration
`shared/V202612081300__rust_backend_dml_role.sql`, and `scripts/backend-rs-db-role.sh` for the login). A port that
needs a schema change adds a Flyway migration on the Java side, with the usual expand-then-contract rule, so that the
previous release still runs after a rollback.

## Queries and the `.sqlx` cache

Ports write queries with sqlx's checked macros (`query!`, `query_as!`, `query_scalar!`), so a query that doesn't match
the schema fails the build, not production. The macros need a database at compile time, or the offline cache:

- `backend-rs/.sqlx/` is committed, and CI and the Docker build compile with `SQLX_OFFLINE=true` against it. Neither
  ever needs a database to build.
- After adding or changing a query, regenerate it against a database migrated by the current Flyway migrations (start
  the Java backend once on the dev database, or run its tests' container), then commit the result with the change:
  `DATABASE_URL=postgres://vclubroom:…@localhost/vclubroom cargo sqlx prepare --workspace`
- A pull request that changes a query without its `.sqlx` file fails CI (`cargo sqlx prepare --check` once the first
  query lands, E61-S05).
- The plain `sqlx::query(...)` (unchecked) is for queries the macros can't express (dynamic filters), each with a test
  against a real database.
- Schema-qualified names, always (`identity.users`, not `users`): every module has its own PostgreSQL schema.

## Deploying

`compose.prod.yaml` runs one `backend-rs` container next to the Java backends, from the image the release workflow
builds for each tag (`ghcr.io/ft-unix/vclubroom-backend-rs:vX.Y.Z`). The proxy starts only once it's healthy, so a
release whose Rust service doesn't come up fails the deploy, and `deploy/deploy.sh` puts the previous version back.
