# backend-rs: the Rust backend

The backend is moving from Java/Spring (`backend/`) to Rust, one area at a time, with no downtime (epic E61). Both run
in production on the same PostgreSQL; nginx sends each area's paths to this service once it's ported
(`frontend/nginx/default.conf`, upstreams `backend_rs_api` and `backend_rs_public`), and everything else still goes
to Java.

It runs as one or more process roles (ARCHITECTURE.md §15): `backend-rs serve --role api|public|worker|gateway|media`,
repeatable, or `--role all`; with no arguments it runs every role, which is what `cargo run` and the tests do.
Production runs one compose service per role (`backend-rs-api`, `backend-rs-public`, `backend-rs-worker`).

## Crates

| Crate | What it holds | May depend on |
|---|---|---|
| `crates/domain` | Types, validation, the Markdown, mention and emoji token rules (`domain::emoji`), the API's problem body | `serde` (optional), the Unicode tables |
| `crates/platform` | What every area shares: settings, PostgreSQL (sqlx), Redis, rate limits, the outbox, realtime pushes, and the HTTP edge (who is calling, CSRF, scopes, errors) | `domain`, sqlx, redis, axum |
| `crates/areas/identity` | Accounts, as far as other areas need them: people's summaries, blocks | `domain`, sqlx |
| `crates/areas/social` | Presence and status, the typing indicator setting, link icons | `platform`, `identity` |
| `crates/areas/ops` | The changelog | `platform` |
| `crates/server` | The HTTP service (axum, tokio), the `backend-rs` binary | everything |
| `crates/contract` | Tests only, never in the image: the contract harness both backends pass, and the route inventory's checks | `server` (its tests), reqwest, jsonschema |

`domain` does no I/O (no async runtime, no database, no HTTP), so that the native apps' Rust core (E49, E50) can use
it. ARCHITECTURE.md describes how the crates are cut and how code is written here. CI checks that it builds with `--no-default-features --target wasm32-unknown-unknown`. The
global allocator (mimalloc: musl's own is slow under tokio) is set in `server` only.

## Running it

```sh
cd backend-rs
docker compose -f ../compose.yaml -f ../compose.dev.yaml up -d postgres   # or the whole dev stack
DB_PASSWORD=<from ../.env> BACKEND_RS_PROXY_SECRET=local-dev-secret-0123 \
  S3_ACCESS_KEY=<from ../.env> S3_SECRET_KEY=<from ../.env> PORT=8081 cargo run   # Java has 8080
curl localhost:8081/api/v2-probe
```

Settings (environment): `DB_HOST` (localhost), `DB_PORT` (5432), `DB_NAME` (vclubroom), `DB_USER` (vclubroom),
`DB_PASSWORD` (required), `DB_MAX_CONNECTIONS` (5), `DB_ACQUIRE_TIMEOUT_MS` (3000), `REDIS_HOST` (localhost),
`REDIS_PORT` (6379), `RATE_LIMIT_PUBLIC_BURST` (600), `RATE_LIMIT_PUBLIC_PER_HOUR` (36000), `BACKEND_RS_PROXY_SECRET` (required, 16+ characters), `PORT` (8080), `APP_VERSION` (local), `APP_REVISION` (none; the image has it), `HOSTNAME` (the heartbeat's instance; Docker sets it),
`RUST_LOG` (info), `RELEASE_NOTES_FILE` (none: no changelog), `S3_PUBLIC_ENDPOINT` (else `APP_PUBLIC_URL`; one is required: where
browsers fetch public files), `S3_ENDPOINT` (http://localhost:8333), `S3_ACCESS_KEY` and `S3_SECRET_KEY` (required in the
`api` and `media` roles, which use storage; never given to the others). The outbox (ARCHITECTURE.md §8): `OUTBOX_POLL_MS` (5000), `OUTBOX_BATCH`
(50), `OUTBOX_LEASE_SECS` (60), `OUTBOX_MAX_ATTEMPTS` (10), `OUTBOX_RETENTION_HOURS` (168),
`OUTBOX_CLEANUP_INTERVAL_SECS` (3600); realtime: `APP_REALTIME_REDIS_CHANNEL` (vclubroom:rt).

**Database tests** run against a throwaway PostgreSQL named by `TEST_DATABASE_URL` (CI sets it); without it they skip
themselves. Locally: `docker run -d --rm -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:17-alpine`, then
`TEST_DATABASE_URL=postgres://postgres:pw@127.0.0.1:55432/postgres cargo test`.

**Who is calling (E61-S02).** Until this service has its own sessions, nginx asks Java's `/internal/whoami` before an
authenticated route, and passes the answer in `X-Vc-*` headers with `X-Vc-Proxy-Secret`. Without the right secret those
headers are ignored and the caller is anonymous. Public routes skip the question, so they keep working while Java is
down. Every API route is registered through `platform::http::ApiRoutes`, which takes its access rule (public, a scope,
session only, admin). See `frontend/nginx/snippets/` for nginx's side, and `platform::http` for the checks and their
errors. The tests that compare with Java's sources (the rate-limit script and limits, the scope names) skip themselves
once those sources are gone. The rate limiter's Redis test runs when `TEST_REDIS_URL` is set (CI sets it).

Routes: `/health` (the process answers), `/health/ready` (the database answers; Docker's health check, through
`backend-rs healthcheck`), `/api/v2-probe` (the smoke route), `/api/v2-probe/caller` (who the service thinks you
are: a session, or a token with `profile:read`), `POST /api/v2-probe/events` (administrators: the outbox's
round trip through Java, watched on `/topic/probe`, ARCHITECTURE.md §8). Ported from Java (`routes.toml` lists them
all): presence and status, the typing indicator setting and link icons (`social`, S05), the changelog (`ops`, S05).
Errors are RFC 9457 problem details with a `code`, the same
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
docker build -t vclubroom-backend:harness backend      # and backend-rs the same way
docker build -t vclubroom-proxy:harness -f frontend/Dockerfile .   # the root: the npm workspace's lockfile is there
IMAGE_REPO=vclubroom APP_VERSION=harness scripts/contract-harness.sh up
scripts/contract-harness.sh run java      # every path on Java
scripts/contract-harness.sh run routed    # as in production
scripts/contract-harness.sh down
```

A port is done when its area's scenarios pass in both. CI runs both in the images job.

The stack has a two-factor key, as production does, so `up` enrolls the bootstrap admin once and keeps the TOTP
secret in `.env` as `HARNESS_ADMIN_TOTP_SECRET` (#708). The harness's admin sign-in answers the second step with it;
for the e2e suites on that stack, pass it as `E2E_ADMIN_TOTP_SECRET` (`frontend/e2e/two-factor.ts`).

The status page's states on that stack (ARCHITECTURE.md §15), for screenshots and checks by hand:
`scripts/status-states.sh working | updating | sp2b | partly | slow-update | down | previous | show`. Each puts
everything back running first; give a change 20 s to show (a 10 s check, then nginx's 10 s cache). `previous` adds an
older api instance to Admin > Platform > Health for 2 minutes ("Previous version").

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
- After adding or changing a query, regenerate it against a database migrated by the current Flyway migrations, then
  commit the result with the change. The macros write the cache themselves when `SQLX_OFFLINE_DIR` is set, so
  sqlx-cli isn't needed:

  ```sh
  docker run -d --rm --name rs-pg -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55432:5432 postgres:17-alpine
  docker exec rs-pg createdb -U postgres queries
  ../scripts/flyway-sql.sh | docker exec -i rs-pg psql -U postgres -d queries -v ON_ERROR_STOP=1 -q
  rm -rf .sqlx && mkdir .sqlx && cargo clean -p platform -p server -p contract -p identity -p social -p ops
  DATABASE_URL=postgres://postgres:pw@127.0.0.1:55432/queries SQLX_OFFLINE=false SQLX_OFFLINE_DIR=$PWD/.sqlx \
    cargo check --workspace --all-targets
  ```
- CI's `backend-rs-queries` job does the same into a scratch directory and fails when it differs from `.sqlx`, or
  when a query doesn't match Flyway's schema.
- The plain `sqlx::query(...)` (unchecked) is for queries the macros can't express (dynamic filters), each with a test
  against a real database.
- Schema-qualified names, always (`identity.users`, not `users`): every module has its own PostgreSQL schema.

## Deploying

`compose.prod.yaml` runs one container per role (`backend-rs-api`, `backend-rs-public`, `backend-rs-worker`) next to
the Java backends, from the image the release workflow builds for each tag
(`ghcr.io/ft-unix/vclubroom-backend-rs:vX.Y.Z`, with `APP_REVISION`, the commit, built in). The proxy starts only once
api and public are healthy, and `deploy/deploy.sh` waits for every one, so a release whose Rust services don't come
up fails the deploy and the previous version goes back.
