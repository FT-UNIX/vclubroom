# backend-rs architecture

How the Rust backend is built. It replaces the Java/Spring backend (E61), but it is **not a port of it**: the only
thing kept from Java is the public HTTP contract (paths, JSON, status codes, problem `code`s), so the frontend and the
apps don't change. Everything behind that contract is designed for Rust.

**Where the code is today:** S01 shipped `domain`, `db` and `server`. S02 turns `db` into `platform` (§1), adds the
HTTP edge, and adds the first area crate when S05 starts.

Each area moves by reading what the Java code *does* (its behaviour, rules, edge cases and tests) and writing that
the Rust way. Never translate it line by line. When Java behaviour looks like a bug or a debt rather than a rule, raise
it with the coordinator before deciding whether to keep it.

## 1. Crates: by area, wide and shallow

```
                 domain              (no_std; shared with the apps' Rust core)
                   │
                platform             (AppState, config, db plumbing, seams, the HTTP edge: errors, auth, layers)
      ┌──────┬─────┼──────┬──────────┬─────────┐
   identity  clubs  chat  calendar  notify  …  (one crate per area: its types, rules, queries, routes)
      └──────┴─────┼──────┴──────────┴─────────┘
                 server              (main: config → AppState → router; nothing else)
```

- **`domain`**: the vocabulary the backend and the apps share. It holds the ID newtypes, the validated value types
  (usernames, club slugs and the like), the Markdown, mention and emoji token rules, and the problem body. It is `no_std` +
  `alloc`, with no I/O. `serde` and `sqlx` support are optional features: the backend turns them on, the apps don't.
- **`platform`**: what every area needs and nothing area-specific. It holds `AppState`, `Config`, the pool and
  transaction helpers, the seams (§3), and the HTTP edge: `ApiError` and problem mapping, the `Caller` extractor, scopes,
  and the tower layers.
- **Area crates** (`crates/areas/<area>`): each owns one product area end to end. That covers its types and rules, its SQL
  (against the PostgreSQL schemas it owns), its handlers and its `Router`. The area exposes
  `pub fn routes() -> ApiRoutes`, which server merges.
- **`server`**: the binary. It reads `Config`, builds `AppState`, merges the area routes, adds the layers and serves.
  It holds no business code.

Areas are **not one crate per Java module**. The 23 Spring modules collapse into areas by cohesion, roughly one per
port story: `presence` (status, link icons, changelog), `community_rules` (emoji, reports, rules, goals), `calendar`,
`discovery`, `media`, `notify` (notifications and email), `chat` (community, forum, conversations, chat), `clubs`
(clubs, spaces, membership, groups, roles), `realtime`, `identity`, and `admin` (admin, support, audit). A crate splits when:
- its incremental rebuild passes ~15 s;
- two teams own parts of it;
- or a part is needed by another area without the rest.

Rules for the graph:
- Areas depend on `platform` and `domain`. An area may depend on another area only along a DAG written down here,
  for example everything may call `identity` for account lookups. A cycle means the shared piece belongs in `domain`, or
  the orchestration belongs in the caller.
- No area crate depends on `server`. Area crates compile in parallel.
- Inside a crate, modules are cut by concept (`invites.rs`, `roles.rs`), not by layer. There is no
  `controller/`, `service/`, `repository/` or `dto/` tree and no `application/domain/infrastructure` packages. A small area
  is a single `lib.rs`. One convention: the wire types and the Java-compatibility quirks of an area live in its
  `http.rs` (§9), so the rest of the crate never sees them.

## 2. State, not a container

```rust
#[derive(Clone)]
pub struct AppState(Arc<Inner>);
pub struct Inner {
    pub db: PgPool,
    pub config: Config,
    pub clock: Arc<dyn Clock>,
    pub mail: Arc<dyn Mailer>,
    pub storage: Arc<dyn ObjectStore>,
    pub realtime: Arc<dyn Publisher>,
}
```

Handlers take `State<AppState>` and call plain functions. Nothing is registered, injected, scanned or proxied, and
there are no service objects whose only job is to hold dependencies. A function that needs the database takes a
connection, and one that needs the time takes `&dyn Clock` or a `now: OffsetDateTime`.

## 3. Traits only at real seams

The traits are `Clock`, `Mailer`, `ObjectStore` (SeaweedFS/S3) and `Publisher` (the Redis realtime channel), plus later
the 42 OAuth client and the ticket tracker. Each has a production implementation and an in-memory fake for tests. There
is no trait per service or per repository: a function is called directly. A new trait needs a second implementation
that exists today, not one that might exist later.

## 4. Data: functions and checked SQL

```rust
pub async fn club_by_slug(conn: &mut PgConnection, slug: &ClubSlug) -> sqlx::Result<Option<Club>> {
    sqlx::query_as!(Club, r#"SELECT id AS "id: ClubId", name, … FROM club.clubs WHERE slug = $1"#, slug.as_str())
        .fetch_optional(conn).await
}
```

- Free functions take `&mut PgConnection`, so the same function works on a pool connection or inside a transaction
  (`&mut *tx`). A handler that writes opens one transaction and passes it down. That transaction is the unit of work.
- SQL is checked at compile time (`query!`, `query_as!`) against the committed offline cache (README, "Queries and the
  .sqlx cache"). There is no ORM, no entity classes, no repositories and no lazy loading.
- Rows map straight into the area's types (`query_as!(Club, …)`, with `AS "x: Type"` overrides for newtypes and enums).
  A separate row struct exists only when the table shape really differs from the type. There is no DTO → entity → DTO
  chain: the wire type in `http.rs` is built from the area type in one `From`.
- Schemas: an area writes only to the PostgreSQL schemas it owns (the Java module schemas: `club`, `membership`, …),
  always schema-qualified. Reading another area's schema in a join is allowed for list queries, to avoid N+1, with
  a comment naming the owner. Writes to another area go through that area's functions.
- The schema stays Flyway's until S12. Constraints live in the database: a rule Java enforced only in an entity
  annotation gets a migration that adds the matching `CHECK` or `UNIQUE`, raised with the coordinator when found.

## 5. Types: make invalid states unrepresentable

- **IDs** are newtypes in `domain::ids` (`UserId(Uuid)`, `ClubId(Uuid)`; nearly every key in the schema is a UUID). They
  are `serde(transparent)` and `sqlx(transparent)`, so a `ClubId` can't be passed where a `UserId` is wanted.
- **States** are enums with data, not a status string plus nullable columns: `enum Membership { Invited { by: UserId,
  at: OffsetDateTime }, Member { role: Role }, Banned { until: Option<OffsetDateTime> } }`. The SQL layer converts at
  the boundary, and a row that can't convert is an internal error, not a silent default.
- **Parse at the edge, once.** Request bodies deserialize into wire types, then `TryFrom` into validated types
  (`Username`, `ClubSlug`, `MessageBody`). After that, the code never re-validates. Rules the apps also apply (lengths,
  allowed characters, token syntax) live in `domain`, so client and server agree by construction. The database
  constraint is the backstop, not a second copy of the rules.
- No getters and setters: fields are `pub` where the type has no invariant, and private behind a constructor where it
  has one.

## 6. Errors: typed per area, mapped once

- Each area has `thiserror` enums for what can go wrong in its operations (`enum JoinError { ClubFull, Banned { until },
  AlreadyMember, … }`). Variants are the API's cases, not exception classes.
- `platform` defines `ApiError` and one `impl IntoResponse` for it. Each area error implements `ToProblem` (status,
  `code`, detail) in its `http.rs`, the only place that decides what a client sees. `sqlx::Error` and the other
  unexpected errors become `500 INTERNAL_ERROR`, logged with the request ID and never shown to the client.
- `?` carries errors up. There is no `anyhow` in library code (only in `main` and test helpers), no panics for control
  flow, and no catch-all handler that guesses.

## 7. Cross-cutting concerns: layers and extractors

| Concern | How |
|---|---|
| Request ID, tracing, timing | `tower-http` `TraceLayer` with a request-ID layer, JSON logs |
| Body size, timeouts | `tower-http` limit and timeout layers, per route group where they differ |
| Who is calling | the `Caller` extractor: from nginx's trusted headers in S02, and from Rust's own sessions in S11 |
| CSRF | a layer that compares the `XSRF-TOKEN` cookie with the `X-XSRF-TOKEN` header on unsafe methods, same as the Java contract (§9) |
| Rate limits | a layer keyed by caller or IP, with limits declared next to the route |
| Scopes | declared per route in `ApiRoutes` (below) |

**Scopes can't be forgotten.** Areas don't build an `axum::Router` directly. They build `ApiRoutes`, whose only way to
add a route takes a scope:

```rust
ApiRoutes::new()
    .get("/api/clubs/{slug}", Scope::ClubsRead, club)
    .post("/api/clubs/{slug}/join", Scope::ClubsWrite, join)
    .public_get("/api/changelog", changelog)          // public routes say so by name
```

A route without a scope doesn't compile. The scope layer checks the caller's scopes before the handler runs, and a test
walks every registered route to compare it with the OpenAPI document (a route that is in one but not the other fails).
This replaces Java's `EveryEndpointHasAScope` test with a type.

## 8. Events and background work: no event bus

Java has 68 `@ApplicationModuleListener`s over Spring Modulith's event registry. Rust has no bus. What each listener
does becomes one of three things:

1. **A direct call in the same transaction**, when the effect is data and must happen together with the action
   (creating a club creates its owner membership; a mention creates a notification row). The caller calls the other
   area's function with the same `&mut tx`. This is most of them.
2. **The outbox** (`platform::outbox`, S03), when the effect leaves the database: email, realtime fan-out on
   `vclubroom:rt`, and events for the Java side while it still runs. The row is written in the action's
   transaction, and a tokio task delivers it after commit, woken by `LISTEN/NOTIFY` with a polling fallback, at least
   once.
3. **A tokio task**, for periodic work (media cleanup, digests). It runs under a PostgreSQL advisory lock so only one
   instance runs it, with its interval in `Config`.

There are no listener registrations, no publish/subscribe indirection inside the process, and no retries hidden in a
framework: each outbox kind has an explicit handler, retry policy and dead-letter state.

## 9. The HTTP contract and Java's warts

The contract is Java's, frozen: paths, JSON field names and shapes, status codes, problem `code`s, cookie and header
names. Where that contract has quirks, they live in each area's `http.rs` (wire types, serde attributes, small
adapters), never in the area's own types or SQL. Each one is listed here with a note for an API v2. Adding a quirk to
an area means adding it to this list.

**Kept for compatibility** (each with its API v2 note). They come from a survey of the Java backend on 2026-12-08;
every port re-checks the ones it touches against the harness (S04).

| # | Quirk the contract has | Where it lives in Rust | API v2 |
|---|---|---|---|
| W1 | Problem bodies `{type,title,status,detail,instance,code}`, plus `errors:[{field,message}]` on `VALIDATION_FAILED` and `scope` on `INSUFFICIENT_SCOPE`. Token errors leave out `instance`. | `platform::http::problem` | always `instance` |
| W2 | Errors Spring builds itself (unknown path, 405, 415, malformed JSON, a bad query parameter) have **no `code`**. | the fallback and rejection handlers | every error has a `code` |
| W3 | A signed-out 401 on `/api/**` and `/ws` is **status only, with no body and no content type**. A session waiting for its second factor gets a 401 problem `TWO_FACTOR_REQUIRED`. | the `Caller` rejection | problem+json with `code: UNAUTHENTICATED` |
| W4 | A missing role and a CSRF failure give a 403 in Spring Boot's `/error` JSON `{timestamp,status,error,path}`, not problem+json, and so do uncaught 500s. | `platform::http::boot_error` (one function) | problem+json everywhere |
| W5 | `TWO_FACTOR_REQUIRED` is 401 for a pending session and 403 for an admin who hasn't set up a second factor. | identity's `http.rs` | two codes |
| W6 | Cookies `SESSION` and `XSRF-TOKEN` (readable by JS, rewritten on every response). The CSRF header is `X-XSRF-TOKEN`, raw or XOR-masked. `Authorization: Bearer` (any case) is the only CSRF exemption. `GET /api/auth/csrf` answers 204. | the CSRF layer | — (sound, keep) |
| W7 | Rate limits: the draft `RateLimit-Limit/-Remaining/-Reset` headers, and on a 429 `Retry-After` plus a `RATE_LIMITED` problem whose detail repeats the seconds. If Redis is down the limiter **fails open** and leaves the headers out. | the rate-limit layer | the RFC's final header names |
| W8 | Four pagination shapes: `{items,page,size,totalElements}` with `page`/`size`; `{items,nextCursor}` with `cursor`/`limit`; `{items,nextBefore}` with `before`, where `nextBefore` is a number (chat, rooms) or a timestamp (feed, community, audit); and follow lists `{items,nextBefore:string,total}`. Defaults and maxima vary per route. | `platform::http::page` (one wire type per shape) | one envelope, opaque cursors |
| W9 | Chat, DM and room message ids are JSON **numbers** (`bigint`); every other id is a UUID string. | `domain::ids::MessageId(i64)` | string ids |
| W10 | `null` or a missing number/boolean in a request body reads as `0`/`false` (Jackson 3's `fail-on-null-for-primitives: false`). | `#[serde(default)]` on those wire fields, never on the domain types | strict: a missing required field is a 400 |
| W11 | Nulls are written out, not left out. `Instant`s are ISO-8601 UTC with `Z` and **as many fractional digits as the value has**. Enums are UPPER_CASE. | serde attributes on wire types, and a `time` format helper | fixed precision |
| W12 | Query parameter casing is mixed (`status=ACTIVE` but `sort=active`), and an unknown `sort` silently falls back to the default. | discovery's `http.rs` | one casing, 400 on an unknown value |
| W13 | Joining a club answers 201 when joined and 202 when requested, with the same body. A JSON consent answers 200 `{"redirectUri"}` instead of a 302. Some bodies are ad-hoc maps (`{"ticket"}`, `{"redirect"}`). | the owning areas' `http.rs` | — (keep, document) |
| W14 | `/ical/feeds/{token}.ics` and `/api/link-icons/...` answer 404 with an empty body. | those handlers | problem+json |
| W15 | A trailing slash is a 404, not a redirect. | axum's default (nothing to do) | — |

**Java bugs, not to copy** (to raise with the coordinator when their area is ported):
- `RevivalService`: `size <= 0` or a negative `page` throws inside `PageRequest`, which gives a 500. Rust clamps or returns 400.
- `MemberQueryService`: `page * size` is computed in `int` and can overflow.
- Some `PageResponse`s repeat the requested `size` instead of the clamped one.
- An `IntegrityViolation` that isn't a unique violation becomes a 500 `INTERNAL_ERROR`. Rust maps the constraints it expects
  to their own codes.

**Not carried over** (they only exist because of Java or Spring, or they are debts):
- Java-serialized Spring sessions: bridged in S02 and replaced in S11.
- Getter/setter models, entity classes, DTO mapping layers and MapStruct-style converters.
- Validation repeated across bean validation, the service and the entity: here it's one parse at the edge, plus a database
  constraint.
- Spring Modulith's event publication table: the outbox replaces it once Java is off, and `public.event_publication`
  is dropped in S12.
- Profile-layered YAML configuration.
- Open-session-in-view, lazy-loading workarounds, `@Transactional` proxies: transactions here are explicit values.

## 10. Configuration

One `Config` struct, read from the environment at start-up by `Config::from_env()`. It reports **every** missing or
invalid setting at once and exits non-zero before binding the port. Defaults are in code, next to the field. There
are no profiles and no layered files: compose sets the environment and tests build a `Config` value directly. Secrets
use a `Secret<String>` type whose `Debug` prints `<redacted>`.

## 11. Tests: fast as they grow

| Kind | Where | What |
|---|---|---|
| Unit | `#[cfg(test)]` next to the code | rules, parsing, state transitions, error mapping. Most tests are these. |
| Database | `#[sqlx::test]` in the area crate | a fresh database per test, migrated from the Flyway SQL files (below). Queries and transactions. |
| Handler | `tower::ServiceExt::oneshot` on the area's routes | extractors, status codes and JSON, with fakes for the seams |
| Contract | the black-box harness (S04) | the same HTTP scenarios against Java and Rust, the safety net for every port |

- There are no full-application boots per test class (Java has 94 `@SpringBootTest` classes). Building a router is a
  function call, and a test builds only the routes it needs.
- **The Flyway schema in tests:** the 91 files under `backend/src/main/resources/db/migration/**/V<version>__<name>.sql`
  are plain SQL, with no placeholders and no Java migrations, and their versions are timestamps that are unique across
  modules. `platform::testing` turns them into an sqlx `Migrator` in version order, and `#[sqlx::test]` applies it to
  each fresh database. If sqlx's attribute can't take a migrator built at run time, a build script copies the files
  into sqlx's `<version>_<name>.sql` naming instead. sqlx creates the databases in parallel on one PostgreSQL server
  (Docker in CI).
- Test time is tracked in CI (the job summary). A test that needs more than a second explains why.

## 12. OpenAPI

The OpenAPI document is generated from the Rust types with `utoipa`. Wire types derive `ToSchema`, and handlers are
annotated through `ApiRoutes`, which also feeds the scope test (§7). While both backends run, the published
`/v3/api-docs` is Java's with the Rust paths merged in. Once an area moves, the frontend's `schema.d.ts` is generated
from the Rust document, and a CI diff against the committed file catches an accidental contract change.

## 13. Compile-time hygiene

- Versions, features and lints are declared once in the workspace `Cargo.toml`. Crates set `default-features = false`
  and list what they use.
- The proc-macro budget is serde, sqlx, thiserror, tokio's macros and utoipa. A new proc-macro crate needs a reason in
  its PR.
- Generics stay at the edge. Inner functions take concrete types, so they aren't monomorphized into every caller.
- `cargo build --timings` is run when a crate is added or split, and the incremental rebuild time of a touched area
  is reported in its PR. The dev profile keeps line tables only. CI uses sccache.
- Adding a crate is cheap; adding an edge in the crate graph is not. Keep the graph wide.
