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
                 domain              (no I/O; shared with the apps' Rust core)
                   │
                platform             (AppState, config, db plumbing, seams, the HTTP edge: errors, auth, layers)
      ┌──────┬─────┼──────┬──────────┬─────────┐
   identity  clubs  posts  messages  notify  …  (one crate per area: its types, rules, queries, routes)
      └──────┴─────┼──────┴──────────┴─────────┘
                 server              (main: config → AppState → router; nothing else)
```

- **`domain`**: the vocabulary the backend and the apps share. It holds the ID newtypes, the validated value types
  (usernames, club slugs and the like), the Markdown, mention and emoji token rules, and the problem body. It uses std (the apps' targets
  and wasm32 all have it) but does **no I/O**: no tokio, no sqlx, no HTTP. `serde` and `sqlx` support are optional
  features: the backend turns them on, the apps don't.
- **`platform`**: what every area needs and nothing area-specific. It holds `AppState`, `Config`, the pool and
  transaction helpers, the seams (§3), and the HTTP edge: `ApiError` and problem mapping, the `Caller` extractor, scopes,
  and the tower layers.
- **Area crates** (`crates/areas/<area>`): each owns one product area end to end. That covers its types and rules, its SQL
  (against the PostgreSQL schemas it owns), its handlers and its `Router`. The area exposes
  `pub fn routes() -> ApiRoutes`, which server merges.
- **`server`**: the binary. It reads `Config`, builds `AppState`, merges the area routes, adds the layers and serves.
  It holds no business code.

Areas are **not one crate per Java module, and not one per port story** either: a story may touch several crates.
Each crate is one cohesive part of the product:

| Crate | What it owns | From the Java modules |
|---|---|---|
| `identity` | accounts, sign-in (42, password), sessions, tokens, two-factor, OAuth for apps | identity |
| `clubs` | clubs, spaces, membership, groups, roles (from S06: read-only lookups and club permissions over Java's tables, until the area moves; from S09 a channel's access too, `clubs::spaces::channel`) | club, space, membership, group |
| `social` | people to people: presence and status, profile look and links (with their icons), friends, follows, blocks, the activity feed | social |
| `posts` | threads and comments: community posts and the forum (the forum moved in S09: posts, comments, reactions, pins, the club feed, unread counts) | community (posts), forum |
| `messages` | real-time conversation: club chat, direct messages, community rooms | chat, conversation, community (rooms) |
| `moderation` | reports, community rules, moderators' actions on content (from S06: the community rules and appointing the community's moderators; reports and removing content move with posts, messages and profile) | report, community (moderation) |
| `emoji` | the custom emoji catalogue (the token syntax itself is in `domain`); moved in S06 | emoji |
| `calendar` | events and the iCal feeds | calendar |
| `goals` | goals and their calendar | goals |
| `discovery` | the public directory, landing page and club cards | discovery |
| `history` | the timeline | history |
| `media` | uploads (slots and completion), object storage (`platform::objects`: rusty-s3 signs, reqwest sends), the orphan cleanup, attaching an upload and public files' addresses. Private files' signed download addresses go with their callers: the forum's attachments since S09 (`media::views`) | media |
| `notify` | notifications and email | notification |
| `gateway` | the WebSocket gateway (`/ws`): STOMP, the subscribe checks and the fan-out of Redis's realtime channel to sockets (#598 F5) | realtime |
| `ops` | the public status page, the changelog, the operators' report | ops |
| `admin` | the admin console, support tickets, the audit log, account merging (from S06: writing audit entries) | admin parts of several, support, audit |

A crate splits when:
- its incremental rebuild passes ~15 s;
- two teams own parts of it;
- or a part is needed by another area without the rest.

Rules for the graph:
- Areas depend on `platform` and `domain`. An area may depend on another area **only along the edges below**. A new
  edge is added here in the same PR, with its reason. A cycle means the shared piece belongs in `domain`, or the
  orchestration belongs in the caller.

  | Area | May call | Why |
  |---|---|---|
  | every area | `identity` | account lookups (names, avatars, existence) |
  | `posts`, `messages`, `calendar`, `goals`, `moderation`, `discovery`, `social` | `clubs` | membership and role checks; for `social`, the activity feed's clubs and readable spaces (#1320) |
  | `posts`, `messages`, `social` | `media`, `emoji` | attachments, emoji in text |
  | `moderation` | `posts`, `messages` | removing reported content |
  | `admin` | any area | it administers them, and runs account merging by calling each area's `merge_accounts(tx, from, into)` |

  `notify`, `history` and `discovery`'s club cards are fed **through the outbox (§8), not through crate
  edges**: an area writes a typed outbox row, and the consumer crate reads it. Pushes go the same way to Redis's
  realtime channel, which the `gateway` reads: no area depends on `gateway`, and an
  area depends on `notify` only for its request type and `notify::request`, which writes the `notify.requested` row
  (S08), or `notify::request_rewrite` (`notify.rewrite`: a notice said again under its key, #1125). One exception:
  `notify::settle::settle` marks notices whose matter is settled read and says so, in the caller's transaction (#1125;
  its live news still goes through the outbox). The outbox payload types live in `platform::outbox`. `social` can't
  depend on `notify` (which reads its statuses for Busy), so it writes its friend notices' `notify.requested` rows
  itself, and a test in `notify` reads them back as its `Request` (#1320).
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
- Rows map straight into the area's types (`query_as!(Club, …)`, with `AS "x: Type"` overrides for newtypes and
  fieldless enums). **The one standard exception:** a type holding an enum with data (§5) can't be built by
  `query_as!`, so it always goes through a private row struct with the table's columns and a `TryFrom<Row>` that
  checks the combination. A row that doesn't convert is an internal error. Otherwise a separate row struct exists
  only when the table shape really differs from the type. There is no DTO → entity → DTO
  chain: the wire type in `http.rs` is built from the area type in one `From`.
- Schemas: an area writes only to the PostgreSQL schemas it owns (the Java module schemas: `club`, `membership`, …),
  always schema-qualified. Reading another area's schema in a join is allowed for list queries, to avoid N+1, with
  a comment naming the owner. Writes to another area go through that area's functions.
- The schema stays Flyway's until S12. Constraints live in the database: a rule Java enforced only in an entity
  annotation gets a migration that adds the matching `CHECK` or `UNIQUE`, raised with the coordinator when found.

### Message keys (decided in E61-S09)

Conversations, club chat and community rooms keep the key they have: one `bigint` per message from its table's own
sequence (`bigserial` or `generated always as identity`), the database's default on insert. There is no bucket and no
id made by the service.

- **Order and paging.** A message's id orders it within its conversation, channel or room: every page is a keyset
  query on `(conversation_id | channel_id | room, id desc)` with `id < :before`, the index each table already has.
  Clients keep using the numbers they have today: cursors, `lastSeenMessageId`, reply targets and realtime
  payloads are unchanged, so a port changes no client.
- **Several writers.** Java and every Rust instance take ids from the same sequence, so ids never clash while both
  backends write. An id is taken when the row is inserted, so ids follow insert order, though two concurrent sends
  may commit in the other order; readers page by id and realtime pushes carry the id, so a client that missed one
  fetches it on its next page. Equal times sort by id, never by `created_at` alone.
- **Retries.** Idempotence is the `(channel, author, client_nonce)` unique index, not the id: a retried send finds
  its row instead of making a second one. Club chat always has a nonce; conversations and community rooms have one
  when the client sends it (older clients don't), so only those sends are retry-safe.
- **Why no buckets.** A Discord-style `(channel, bucket, snowflake)` key serves a wide-column store, which this
  isn't. In PostgreSQL the per-channel B-tree index pages a channel in O(log n) whatever its age, and the volume is
  far from where one table strains (a few million messages a year). If a table ever needs it (around 100 million
  rows, or retention that drops old messages), it is range-partitioned by id: the id stays the key and the sort, and
  no client sees the change.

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

**The sign-in bridge (S02).** nginx asks Java's `/internal/whoami` before each authenticated Rust route and passes
the verdict in `X-Vc-*` headers, proven by `X-Vc-Proxy-Secret`. Public routes skip the question, so Java being down
never breaks them. Because they never learn who is calling, they differ from Java in two small ways, both on purpose:

- an invalid `Bearer` token on a public route is ignored, where Java answers 401 `TOKEN_INVALID`;
- under `/api/public/`, signed-in people and tokens count against the per-address bucket too, where Java counts only
  anonymous visitors there. A campus puts hundreds of people behind one NAT, so two things keep that from producing
  429s:
  - that bucket is sized for a NAT: `public-ip:<address>`, 10× Java's anonymous limit (600, then 36000 an hour), set
    by `RATE_LIMIT_PUBLIC_BURST` and `RATE_LIMIT_PUBLIC_PER_HOUR`. It has its own key, because sharing Java's
    smaller `ip:` bucket would cap it at Java's burst.
  - nginx micro-caches public GETs and HEADs for 10 s (`snippets/backend-rs-public.conf`). The key leaves out cookies
    and credentials, `proxy_cache_lock` sends one request to refresh an entry, and Set-Cookie is never passed on. A
    burst never reaches the limiter or the database. This is only safe because public answers don't vary by caller
    (rule (c)). A public route that must not be cached says `Cache-Control: no-store`.
  - **Link icons are not micro-cached, on purpose.** `/api/link-icons/{host}` needs a session (Java: signed in, never a
    token), so nginx asks the bridge and the public snippet's cache never sees it. Its answers say `private`: the
    browser keeps an icon for a day and a "none yet" for an hour (or not at all before the host was tried), which
    already does the micro-cache's work, per person. They'd be identical for everyone, so a shared cache could be
    added if icons ever show up in the load (S05, 2026-12-08).
  - **Calendar feeds are not micro-cached either, on purpose.** `/ical/feeds/{token}.ics` is on the public role (its
    secret is the credential), but it answers `Cache-Control: private, max-age=900` as Java did, and the public snippet
    keeps only 200s without `private`. Its 404 says `no-store`. So a new secret works and a replaced or revoked one stops
    at nginx at once; calendar apps may keep their last copy for up to 15 minutes, as with Java. They poll every few
    hours, so a 10 s cache would gain nothing, and a secret-keyed answer is better not kept (S07, 2026-12-08).

The order of checks is Java's. CSRF and token CORS come first, before a method is picked, in the edge layer. Then each
route's guard checks for a bad token, takes from the rate-limit buckets (the same Redis keys and script as Java, so
both backends share them) and applies the route's access rule.

## 8. Events and background work: no event bus

Java has 110 event listener methods (18 of them bridges between the backends, 4 STOMP hooks, 2 start-up hooks), most of them `@ApplicationModuleListener`s over Spring Modulith's event registry. Every
one of those already runs **after commit, asynchronously, in its own transaction**. Rust has no bus. What each listener
does becomes one of three things (Appendix A.2 lists all 110, with the hooks that have no annotation):

1. **A direct call in the same transaction**, when producer and consumer are in the same crate (an approved club gets
   its owner membership and default spaces). The caller calls the function with the same `&mut tx`. 20
   listeners become this. It is stronger than Java, where these could half-happen, and the PR that ports each one says so.
2. **An outbox consumer** (`platform::outbox`, S03), when the consumer is in another crate, or the effect leaves the
   database. This covers notifications, the timeline, club cards, activity, email, realtime fan-out on `vclubroom:rt`,
   and events for the Java side while it still runs. The producer writes a typed row in its transaction and never
   depends on the consumer. A tokio task delivers the row after commit, woken by `LISTEN/NOTIFY` with a polling
   fallback, at least once. That is Java's semantics today, made explicit. 66 listeners become this. Each consumer
   crate has a `match` on the kinds it handles, and `server` wires them: there are no registrations and no
   reflection.
3. **A tokio task**, for periodic work (media cleanup, digests). It runs under a PostgreSQL advisory lock so only one
   instance runs it, with its interval in `Config`.

There are no listener registrations, no publish/subscribe indirection inside the process, and no retries hidden in a
framework: each outbox kind has an explicit handler, retry policy and dead-letter state.

**Every outbox handler is idempotent, keyed by the outbox row's id.** Delivery is at least once, so a crash between
sending and marking a row done sends it again. `platform::outbox` makes this part of the handler's contract, not a
promise left to each port:
- the handler receives the row id with the payload;
- email records the id it sent, so a repeat is a no-op;
- realtime envelopes carry the id, so clients drop a repeat;
- rows written to the database (a notification, a timeline entry) use the id as their key or a unique column, with
  `ON CONFLICT DO NOTHING`.

A test helper delivers each new kind twice and checks the result is the same as delivering it once.

**How it works** (S03). One table, `outbox.messages` (Flyway, `db/migration/shared`), with a `target` column: `rust`
rows are this service's, `java` rows the Java backend's while it runs. After S12 the table stays, with only `rust`
rows.
- **Writing:** `platform::outbox::append(&mut tx, target, kind, &payload)` in the producer's transaction; Java's
  `OutboxWriter.forRust(kind, payload)` likewise (it refuses to run outside a transaction). An insert trigger sends
  `NOTIFY outbox_<target>`, delivered at commit.
- **Delivering (Rust):** `outbox::consume` leases a batch with `FOR UPDATE SKIP LOCKED` by moving `available_at` past a
  lease, runs the handler outside any transaction, then marks each row delivered, due again after a backoff (2 s, 4 s
  … 10 min), or dead. A crashed instance's rows come back when their lease ends. `server::events` holds the one
  `match` on kinds. It's woken by `LISTEN`, and polls (`OUTBOX_POLL_MS`) in case a notification was missed.
- **Delivering (Java):** `OutboxPoller` publishes each `java` row as a `BridgeEvent` for `@ApplicationModuleListener`s
  and marks it delivered in the same transaction. Modulith records the publication in that transaction, so a row
  counts as delivered once Modulith has it, and Modulith's resubmission covers a failing listener: at least once too.
- **Failures:** a handler answers `Failure::Retry` (try later) or `Failure::Dead` (never: an unknown kind, a payload
  that doesn't parse). After `OUTBOX_MAX_ATTEMPTS` a retried row is dead too. Dead letters keep their `last_error`
  and stay until someone handles them; `outbox::dead_letters` counts them from a small partial index (the worker's
  signals, S14).
- **Retention:** delivered rows are deleted after `OUTBOX_RETENTION_HOURS` (7 days), every
  `OUTBOX_CLEANUP_INTERVAL_SECS`, under an advisory lock so one instance does it.
- **Unordered.** Delivery is at least once and in no particular order across rows: instances claim concurrently, and a
  retry overtakes nothing. A handler that needs order uses a per-aggregate sequence or checks the current state,
  never the order of arrival.
- **Where it runs:** the `worker` role (§15) runs the consumer and the cleanup, with every other periodic job (Busy
  that ran out, S05). Each job is safe on several instances at once: rows are claimed with `SKIP LOCKED` or ended by
  one `UPDATE … RETURNING`, and the cleanup takes an advisory lock.

**Realtime** (`platform::realtime`). Pushes go to the Redis channel Java's STOMP relay reads (`vclubroom:rt`), in its
wire format, so Java delivers them to browsers until the gateway moves (S10):
- a push about a state change is queued with `realtime::queue(&mut tx, &push)`: an outbox row that leaves only if the
  change commits, sent by the consumer with the row's id in the envelope (`id`, an addition), so clients drop repeats;
- a handler that pushes as part of its work uses `realtime::publish(…, delivery.id)`;
- typing indicators and presence pings use `realtime::publish_ephemeral`: straight to Redis, may be lost, never rolled
  back. Never for a state change.

**The gateway** (`gateway`, #598 F5) reads a socket's messages up to 16,640 UTF-16 units, whatever their bytes, and
closes a longer one with 1009 and Tomcat's words, as Java does. Java sets no limit: 16,640 is what its /ws reads,
measured with 1-, 2-, 3- and 4-byte characters (Spring's STOMP handler takes no partial messages, so Spring's 64 KiB
`messageSizeLimit` is never reached). The gateway's transport reads 64 KiB, more than any message Java reads; past it,
the same 1009. Pinned on both sides: `RealtimeIntegrationTests` (16,640 read, 16,641 closed) and the gateway's
`a_message_past_16640_units_closes_the_socket_with_1009`. A frame before CONNECT gets Spring's ERROR ("Unknown
session: …") and a close with 1002, pinned the same way (`aFrameBeforeConnectGetsAnErrorAndCloses`,
`a_frame_before_connect_gets_an_error_and_closes`).

Additions to Java (#598 F5b): at most 20 sockets per person and 100 subscriptions per socket; SUBSCRIBEs at 100 at
once, then 5 a second, past which the socket gets an ERROR and is closed (each asks the database); and an
administrator's rights are checked again with every access check (a SUBSCRIBE, or a push past the 10 s recheck), so a
demoted administrator loses the probe and the channels only administrators read on the same socket.

nginx sends `/ws` to the gateway (`backend-rs-gateway`), or to Java with `BACKEND_RS_WS=java` (the rollback:
`docker compose up -d proxy`, no rebuild; the contract harness's Java-only run too). Pushes reach the sockets of
either, since both read the realtime channel.

**The probe** (until S12): `POST /api/v2-probe/events` (administrators) raises `probe.ping` for Java; Java's
`BridgeProbe` pushes it to `/topic/probe` and answers `probe.pong`; Rust pushes that. The harness watches the topic
over STOMP, which proves both directions and both realtime paths.

**Events between the backends while areas move** (from S06). A moved area raises its events in the outbox for Java's
listeners that haven't moved, as `<area>.<event>` rows with the Java event record's JSON as the payload. On the Java
side, one bridge per area (`goals/bridge/GoalsBridge`) reads the `BridgeEvent` and publishes the record it always
published, so chat, forum and notification listeners don't change. The other way, the bridge listens to the Java
event the moved area needs (`MemberLeft`) and writes a row for Rust (`membership.member_left`), handled in
`server::events`. The event records and the bridge stay when the rest of the area's Java code goes, until the last
listener moves.

Goals' events (S06): `goals.milestone_reached` (forum's marker in the goal's thread), `goals.finished` (chat's
announcement); taken: `membership.member_left`. The reminder of an item due today (#617) goes to `notify` since S08. Moderation's
(S06): none since #1825 (the rules' notice to everyone is `moderation::rules`' own, in the publishing transaction).
Calendar's (S07): `calendar.event_scheduled`, `calendar.event_updated`, `calendar.event_cancelled`,
`calendar.event_reminder_due` (notification's, and the activity feed's for a scheduled event); taken:
`membership.member_left` (the same row goals takes: one consumer runs both) and `club.archived`. An archival cancels
with one `UPDATE … WHERE status = 'SCHEDULED' RETURNING`, so whichever backend cancels an event announces it once.
Discovery's and history's (S07) raise nothing; they take the club, membership and forum events their read models
are built from, each row the whole Java record: `club.profile_updated`, `club.approved` (both read it),
`membership.member_joined`, `forum.post_published` (Java's `DiscoveryBridge`); `club.creation_requested`,
`club.revived`, `membership.owner_added`, `membership.owner_stepped_down`, `membership.owner_removed` (Java's
`HistoryBridge`); and the rows above, `membership.member_left` (discovery recounts) and `club.archived` (now the whole
record, for the timeline; an older `{clubId}` row is left to Java's projector). Forum's (S09): `forum.post_published` and `forum.comment_added` (notification's, the activity feed's and the
operators' counters; Java's `ForumBridge`), for Java only: discovery still gets `forum.post_published` from Java's
`DiscoveryBridge`, so a post reaches Rust's club cards once. A goal's milestone marker in its thread is still written
by Java (`GoalThreadMarkers`), in the same tables. Java's projectors write the same
tables during the overlap: profiles are guarded by `updated_at`, counts recounted, activity only moves forward, and
timeline rows keep Java's dedup keys, whose instants `platform::instant::format` writes as `Instant.toString` does.

**Periodic jobs Java also runs.** Goals' 09:00 reminder (Lisbon, items due today, #617) runs in the worker (`goals::calendar::remind_periodically`)
without a lock, like Java's job ran on every Java replica: notification's dedup key (`GOAL_DUE_SOON:<item>`, unique
per person) makes a second run a no-op. While Java's code is kept for its release, Java's job runs too, with the same
effect.

Calendar's reminders (`calendar::reminders::remind_periodically`, every minute) claim due rows of
`calendar.event_reminders` with `FOR UPDATE SKIP LOCKED` and set `sent_at` in the transaction that writes the outbox
row, as Java's `ReminderScheduler` does: each reminder goes to exactly one backend, its row id the key. Notification's
dedup key (`EVENT_REMINDER:<event>:<kind>:<startsAt>`) would catch a second one anyway.

The media role's jobs (S07), each safe on several instances and next to Java's during the overlap: link icons
(`social::link_icons::run_periodically`) claim due hosts with `FOR UPDATE SKIP LOCKED` and a 10-minute lease, as
Java's `LinkIcons`, every 5 s, so a host saved a moment ago gets its icon within seconds (Java fetched those right
after the save, on its own thread); a daily prune drops hosts nobody links to. Java's fetching is switched off in
compose; one from before this release would fetch too, and the leases keep each host to one fetcher. The orphan
cleanup (`media::uploads::clean_up_periodically`, hourly) claims rows with skip locked, deletes from storage, then
marks them `DELETED`, as Java's `OrphanMediaCleanupJob`, which keeps running for its release.

Measuring uploads (E62-S03) is the media role's outbox consumer, target `rust_media` (`LISTEN outbox_rust_media`):
both backends' upload completions write `media.ready` for an image or video in the completion's transaction (Java
through `OutboxWriter.write(Target.RUST_MEDIA, …)`). `media::sizes::on_ready` reads the file's header from storage
(`media::dimensions`: ranged reads only, at most 3 and 1 MiB) and stores `width`, `height` and `measured_at`; null
sides when they can't be told or are out of bounds. A storage error is retried with the outbox's backoff and ends
as a dead letter; a row measured already is skipped, so a repeat changes nothing. `MediaView` shows the sides, null
until measured.

## 9. The HTTP contract and Java's warts

The contract is Java's: paths, JSON field names and shapes, status codes, problem `code`s, cookie and header names.

**Additive changes are allowed; nothing else is.** A body or a `code` where Java sent none, or an extra field, is
allowed. Changing or removing an existing field, status or code is not. The frontend parses any JSON error body as a
problem and branches only on the status, so an added problem body is strictly better for it. The harness (S04) asserts
status and `code`, not body bytes, for the cases fixed this way.

Where the contract has quirks, they live in each area's `http.rs` (wire types, serde attributes, small
adapters), never in the area's own types or SQL. Each one is listed here with a note for an API v2. Adding a quirk to
an area means adding it to this list.

**Kept for compatibility** (each with its API v2 note). They come from a survey of the Java backend on 2026-12-08;
every port re-checks the ones it touches against the harness (S04).

| # | Quirk the contract has | Where it lives in Rust | API v2 |
|---|---|---|---|
| W1 | Problem bodies `{title,status,detail,code}`, plus `errors:[{field,message}]` on `VALIDATION_FAILED` and `scope` on `INSUFFICIENT_SCOPE`. Java (Spring 7) writes no `type` and no `instance`; Rust writes `type: about:blank`, an addition. Spring's own errors (unreadable JSON, 405) have no `code`. Corrected by the harness's first run (S04), 2026-12-08. | `platform::http::problem` | `type` and `instance` always, and a `code` on every error |
| W5 | `TWO_FACTOR_REQUIRED` is 401 for a pending session and 403 for an admin who hasn't set up a second factor. | identity's `http.rs` | two codes |
| W6 | Cookies `SESSION` and `XSRF-TOKEN` (readable by JS, rewritten on every response). The CSRF header is `X-XSRF-TOKEN`, carrying the cookie's value as it is (Spring accepts a masked token only in a `_csrf` form field, which no API route takes, so Rust doesn't). `Authorization: Bearer` (any case) is the only CSRF exemption. Java issues the cookie; Rust only checks it until S11. `GET /api/auth/csrf` answers 204. | the CSRF layer | — (sound, keep) |
| W7 | Rate limits: the draft `RateLimit-Limit/-Remaining/-Reset` headers, and on a 429 `Retry-After` plus a `RATE_LIMITED` problem whose detail repeats the seconds. If Redis is down the limiter **fails open** and leaves the headers out. | the rate-limit layer | the RFC's final header names |
| W8 | Four pagination shapes: `{items,page,size,totalElements}` with `page`/`size`; `{items,nextCursor}` with `cursor`/`limit`; `{items,nextBefore}` with `before`, where `nextBefore` is a number (chat, rooms) or a timestamp (feed, community, audit); and follow lists `{items,nextBefore:string,total}`. Defaults and maxima vary per route. | `platform::http::page` (one wire type per shape) | one envelope, opaque cursors |
| W9 | Chat, DM and room message ids are JSON **numbers** (`bigint`); every other id is a UUID string. | `domain::ids::MessageId(i64)` | string ids |
| W10 | `null` or a missing number/boolean in a request body reads as `0`/`false` (Jackson 3's `fail-on-null-for-primitives: false`). | `#[serde(default)]` on those wire fields, never on the domain types | strict: a missing required field is a 400 |
| W11 | Nulls are written out, not left out. `Instant`s are ISO-8601 UTC with `Z` and the fraction **in groups of three digits, as many as the value needs** (`:00Z`, `.120Z`, `.123400Z`; corrected in S05). Enums are UPPER_CASE. | serde attributes on wire types, and `platform::instant` (also realtime's `sentAt`) | fixed precision |
| W12 | Query parameter casing is mixed (`status=ACTIVE` but `sort=active`), and an unknown `sort` silently falls back to the default. | discovery's `http.rs` | one casing, 400 on an unknown value |
| W13 | Joining a club answers 201 when joined and 202 when requested, with the same body. A JSON consent answers 200 `{"redirectUri"}` instead of a 302. Some bodies are ad-hoc maps (`{"ticket"}`, `{"redirect"}`). | the owning areas' `http.rs` | — (keep, document) |
| W15 | A trailing slash is a 404, not a redirect. | axum's default (nothing to do) | — |

**Fixed additively** (same status, a problem body added, so clients see a `detail` and a `code` where Java sent none):

| # | What Java does | What Rust does |
|---|---|---|
| W2 | Errors Spring builds itself (unknown path, 405, 415, malformed JSON, a bad query parameter) have no `code`. | the same status with `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `UNSUPPORTED_MEDIA_TYPE`, `MALFORMED_REQUEST`, `INVALID_PARAMETER` (proposed names, settled with the harness in S04) |
| W3 | A signed-out 401 on `/api/**` and `/ws` is problem `SESSION_ENDED` (#1221). | The same 401 problem `SESSION_ENDED` ("Log in to continue."). A session waiting for its second factor still gets `TWO_FACTOR_REQUIRED`. |
| W4 | A missing role and a CSRF failure give a 403 in Spring Boot's `/error` JSON `{timestamp,status,error,path}`, and so do uncaught 500s. | 403 problem `FORBIDDEN` or `CSRF_FAILED`, and 500 `INTERNAL_ERROR` |
| W14 | `/ical/feeds/{token}.ics` and `/api/link-icons/...` answer 404 with an empty body. | 404 problem `NOT_FOUND` (same rule; not in the coordinator's list, so flagged for review) |

**Java bugs, not to copy** (to raise with the coordinator when their area is ported):
- `RevivalService`: `size <= 0` or a negative `page` throws inside `PageRequest`, which gives a 500. Rust clamps or returns 400.
- `MemberQueryService`: `page * size` is computed in `int` and can overflow.
- Some `PageResponse`s repeat the requested `size` instead of the clamped one.
- An `IntegrityViolation` that isn't a unique violation becomes a 500 `INTERNAL_ERROR`. Rust maps the constraints it expects
  to their own codes.

Each Java bug fixed in a port is raised with the coordinator when its area is ported, and listed in that PR's
description, so the owner sees deliberate behaviour changes.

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
| Database | `platform::testing::database()` in the area crate | a fresh database per test, a copy of one migrated from the Flyway SQL files (below). Queries and transactions. |
| Handler | `tower::ServiceExt::oneshot` on the area's routes | extractors, status codes and JSON, with fakes for the seams |
| Contract | `crates/contract` (S04) | the same HTTP scenarios against Java and Rust, the safety net for every port (below) |

- There are no full-application boots per test class (Java has 94 `@SpringBootTest` classes). Building a router is a
  function call, and a test builds only the routes it needs.
- **The Flyway schema in tests:** the files under `backend/src/main/resources/db/migration/**/V<version>__<name>.sql`
  are plain SQL, with no placeholders and no Java migrations, and their versions are timestamps that are unique across
  modules. `platform::testing` (the `testing` feature, for tests only) runs them as one script into a template
  database once per test binary, and each test gets a copy (`CREATE DATABASE … TEMPLATE`), on the server
  `TEST_DATABASE_URL` names (CI's service container). Without it the database tests skip themselves, as the Redis
  ones do without `TEST_REDIS_URL`. `#[sqlx::test]` isn't used: it reads `DATABASE_URL`, which also switches the query
  macros to online mode, and its migrator is several times slower for ~100 files.
- Test time is tracked in CI (the job summary). A test that needs more than a second explains why.
- **The contract harness** (`crates/contract`, `scripts/contract-harness.sh`) runs HTTP scenarios through nginx against
  the production compose stack, so each route meets whichever backend serves it. CI runs it twice: once with
  `BACKEND_RS_ROUTE_ALL_TO_JAVA=1` on the proxy (every path that would go to Rust goes to Java instead) and once routed
  as in production. **A port is done when its area's scenarios pass in both runs.** A scenario checks the status, the
  problem `code`, and the body against the response schema in Java's committed OpenAPI document, made strict: every
  listed property present (W11), null only where Java's schema doesn't mark it required, extra properties allowed
  (additions, §9). For W2–W4 it checks the status, and the `code` only when there is one. Each run creates its own
  people with a run-unique name and assumes nothing about the database, so reruns and parallel runs don't collide.
  Scenarios run one at a time, since they share those people (nginx allows 5 sign-ins a minute). Each area's
  scenarios land before the area moves, passing against Java first.

## 12. OpenAPI

The OpenAPI document is generated from the Rust types with `utoipa`. Wire types derive `ToSchema`, and handlers are
annotated through `ApiRoutes`, which also feeds the scope test (§7). Once an area moves, the frontend's `schema.d.ts`
is generated from the Rust document, and a CI diff against the committed file catches an accidental contract change.

The published `/v3/api-docs` and `/v3/api-docs.yaml` (#1766, U-328 B) are served by Rust (`ops::api_docs`, public
role) from the saved description, `routes/java-openapi.json`: without `/api/admin/**`, as Java's production profile
published it, with OpenApiConfig's introduction and the rate limits Rust applies. While Java runs, its snapshot test
keeps the file equal to its live document; after Java is off, the contract scenarios' schema checks and the route
inventory (§13) keep it true to what's served. Swagger UI is removed (owner, 2026-12-16): nginx sends
`/swagger-ui.html` and `/swagger-ui/…` to `/developers/api` (301), and Java's production profile no longer serves it.

## 13. Nothing gets lost: the route inventory

Every route Java serves is accounted for before Java is switched off.
- **The inventory:** `backend-rs/routes.toml` has one entry per method and path. The entries come from Java's OpenAPI
  document (`route`), plus the routes it leaves out (`extra`: `/ws`, the sign-in bridge, Spring Security's logout and
  OAuth endpoints, `/.well-known/…`, the OpenAPI document and Swagger UI), plus routes only Rust has (`rust_only`).
  Each entry is `java` (still served by Java), `rust` (ported) or `removed`. A `removed` entry must name the owner's
  approval and its date; so far no entry is removed.
- **The snapshot:** Java's OpenAPI document is committed as `backend-rs/routes/java-openapi.json`. A Java test fails
  when the live document differs from it, so a route added to Java can't miss the inventory.
- **The CI check** (a Rust test, so it runs in the existing job) fails when:
  - an operation in the snapshot or the extra list has no entry;
  - an entry marked `rust` isn't registered in `ApiRoutes`, or a registered route isn't marked `rust`;
  - an entry marked `rust` has no nginx `location` sending it to the Rust backend;
  - a ported route isn't in its `role`'s process: a `public` entry must be in `server::public()` and reach it through
    the public snippet, an `api` entry only in `server::api()` and through the auth snippet (S13);
  - an entry is `removed` without an approval.
  The job summary shows the counts: ported, still on Java, removed. The checks are `crates/contract/tests/inventory.rs`;
  they read nginx's `default.conf` (exact and prefix locations; a location goes to Rust when it includes a
  `backend-rs-*` snippet).
- **Landed with the harness (S04).** S12's done-when becomes: zero routes still on Java, and zero removed without
  approval.

**An area's life as it moves** (agreed 2026-12-08, from S05 on):
1. **The port's PR** routes the area to Rust and **keeps its Java code**: the routes, services, jobs and listeners
   stay, unrouted. Rollback is a revert of the nginx locations, and the harness's Java-only run still compares the
   two backends on the same scenarios.
2. **The owner deploys** and confirms the Rust routes on production.
3. **The next port's PR deletes the Java code** (one release later) and marks each entry
   `java_removed = "vX.Y.Z"`, the release that last had it. The Java-only harness run skips the scenarios of
   routes marked so, and the inventory checks that only `rust` entries carry it (both added with the first
   deletion, S06).

Java's background jobs for a moved area run on both backends during that release, so each must be safe twice over,
as the Rust ones are: Busy's end, for example, is one `UPDATE … RETURNING`, so whichever backend ends a row pushes it.

**The checklist every port PR carries** ("move these routes"):
- [ ] Scenarios first, green against Java alone (`scripts/contract-harness.sh run java`).
- [ ] The routes in Rust, and both runs green (`run java`, `run routed`).
- [ ] nginx `location`s for exactly these routes (`frontend/nginx/default.conf`), with the snippet of their role.
- [ ] Each route in its role (§15): `role` in `routes.toml`, and `routes()` or `public_routes()` in its area.
- [ ] `routes.toml`: `served = "rust"`; the previous port's entries get `java_removed`, with their Java code deleted.
- [ ] Java's code for these routes kept, unrouted, for one release.
- [ ] Java's quirks and bugs met on the way listed in §9 and in the PR description.

## 14. Compile-time hygiene

- Versions, features and lints are declared once in the workspace `Cargo.toml`. Crates set `default-features = false`
  and list what they use.
- The proc-macro budget is serde, sqlx, thiserror, tokio's macros and utoipa. A new proc-macro crate needs a reason in
  its PR.
- Generics stay at the edge. Inner functions take concrete types, so they aren't monomorphized into every caller.
- `cargo build --timings` is run when a crate is added or split, and the incremental rebuild time of a touched area
  is reported in its PR. The dev profile keeps line tables only. CI uses sccache.
- Adding a crate is cheap; adding an edge in the crate graph is not. Keep the graph wide.

## 15. Roles: one binary, several processes (E61-S13)

One modular core for everything that belongs together. Every part that can run on its own, without turning a function
call into a network call, gets its own process. It is still one binary and one image: `backend-rs serve --role <role>`
(repeatable; `--role all`, or no arguments at all, runs every role in one process, for development and tests), one
compose service per role (`backend-rs-<role>`), each with its own memory limit, health check and restart.

| Role | Runs | Why it's separate | Service |
|---|---|---|---|
| `api` | every request/response route (`server::api()`), and the same-transaction calls inside them; the public routes too, as their fallback | the modular core | `backend-rs-api` (S13) |
| `public` | reads that need no session and are the same for everyone (`server::public()`, `Access::Public` only): the changelog now; the iCal feeds, the public status page, the public directory and landing as they move | calendar polling and scrapers can't starve signed-in people | `backend-rs-public` (S13) |
| `worker` | the outbox consumers (§8) and the periodic tasks | background work never competes with requests | `backend-rs-worker` (S13) |
| `gateway` | `/ws`, its connection hooks, and the Redis fan-out to sockets | an API deploy doesn't drop live connections | `backend-rs-gateway` (#598 F5b) |
| `media` | the link-icon fetch, orphan media cleanup, measuring uploads (the `rust_media` outbox consumer, E62-S03), and any future processing of uploaded bytes | untrusted bytes and outbound fetches stay in one container, the only one with general egress (SSRF containment) | from S07 |
| `mail` | the email outbox (`notify::email`), over SMTP to the configured server only (`platform::mail`) | it needs a way out, and keeps the worker without one | in `backend-rs-media` (S08) |
| `push` | the push outbox (`notify::push`), posted to browsers' push services only (`platform::egress::PushClient`) | the same as mail | in `backend-rs-media` (E46-S01) |

A role without work has no service: an empty container would only add to what deploys wait for. Every role answers
`/health` and `/health/ready` on its port, so each gets the same Docker health check, and deploy/deploy.sh waits for
and reports every `backend-rs` and `backend-rs-*` service: the worker counts toward `healthy`, because without it
notifications and email stop.

**Public means no session, not "anonymous may".** A route belongs to `public` only when it needs no session and its
answer is the same for everyone (it's micro-cached). Link icons are the same for everyone but need a session, so they
are `api` (S13, 2026-12-08). A public route that would vary by session (showing "joined" in the directory) is `api`.

Appendix A gives the role of every Java entry point, and `routes.toml` the role of every route; the inventory (§13)
checks that each ported route is in its role's router and reaches it through its role's nginx snippet.

**Roles talk only through PostgreSQL (rows, the outbox, `LISTEN/NOTIFY`) and Redis, never HTTP to each other.** Every
role links all the crates. A role is only a choice of which routes, consumers and tasks `server` starts. When the
gateway checks whether someone may subscribe to a club's channel, it calls `clubs` directly on its own connection: the
code is shared, there is no network hop. A test (`crates/server/tests/roles.rs`) fails when an area crate depends on an
HTTP client or on `server`, or calls another area's role entry points (its `routes()`, `public_routes()` or periodic
tasks). The pieces that make this work without any per-process state:
- the S02 `Caller` and the CSRF check are decided per request, from headers and cookies;
- sessions (Java's until S11), rate-limit buckets and presence heartbeats are in Redis, so `api` and `public` share them;
- outbox rows are claimed with `FOR UPDATE SKIP LOCKED`, so any number of workers is safe; a periodic task is either
  safe on several instances by itself (one `UPDATE … RETURNING`) or takes an advisory lock (the outbox cleanup);
- realtime envelopes go to the Redis channel `vclubroom:rt`, whichever role writes them.

**Routing** (`frontend/nginx/default.conf`):
- the auth snippet sends to `upstream backend_rs_api`, the public snippet to `upstream backend_rs_public`;
- `backend_rs_public` lists `api` as a `backup` server: nginx tries it only when `public` can't be reached or times
  out (`proxy_next_upstream error timeout`), never because `public` answered, whatever the status. A 503 problem from
  `public` itself is passed on. `api` serves the same public routes with the same answers, so the micro-cache entry,
  under the same key, is the same whichever served it;
- a stopped container's address drops connections rather than refusing them, so the public snippet stops trying
  after 1 s (`proxy_connect_timeout`). After that failure nginx skips `public` for 30 s (`max_fails=1
  fail_timeout=30s`), with the count shared by every worker process (`zone`; without it each worker keeps its own
  and pays once). While `public` is down, only the first public request in 30 s takes 1 s more (measured on the
  harness stack, S14: 1.0 s, then 1–2 ms for the next nine);
- `/ws` goes to `gateway` from S10; until then it's Java's;
- everything not ported goes to Java.

**The status page: heartbeats** (S14, the design lead's `specs/status-page.md`):
- **Heartbeats, in Redis.** Every process of both backends writes `heartbeat:<instance>` (JSON: roles, version,
  revision, start, last beat, the container's memory from cgroup v2, a few signals) every 5 s, kept 120 s, and the
  sorted set `heartbeats` (scored by the last beat in ms); a graceful stop deletes both
  (`platform::heartbeat`). Java beats as role `java` (`ops/infrastructure/JavaHeartbeat.java`) with what only it
  knows while it serves those parts: `storageReachable`, `openConnections`, `oldestPendingEventSeconds` (its listener
  backlog; the Rust login can't read `public.event_publication`). Redis, not a table: beats expire by themselves, no
  schema crosses the two backends, and a database outage doesn't blind the status to the processes.
- **The rows** (`ops::status::ROWS`, confirmed by the design lead) and what each needs: a process with a role (a live
  beat in the last 20 s: four missed beats, so a crash shows within 30 s with the caching), the database, Redis
  (sessions), storage. `java` gives way to a role as areas move. A row is
  Not working when something it needs is down (with the design lead's sentence), Partly working on a signal:
  - notifications: the oldest waiting notification, email or Java event over 2 min, an email retried for over
    10 min, or over 10 % of the last hour's deliveries failing on our side (opted-out people and missing addresses
    never get an email requested; bounces aren't reported back, so aren't counted);
  - tickets: Java's rule, the tracker sync behind by 10 min;
  - public pages: `public` down and `api` answering for it ("Slower than usual.").
- **Can't check** (Redis unreadable, or a signal unreadable): the row keeps its last known state and its own
  `checkedAt` for 2 min, then Partly working, "We can't check this right now." A row that needs Redis is Not working
  when Redis can't be read: sessions are down.
- **Updating.** deploy/deploy.sh sets `deploy:window` (`{"since","version"}`, expiring after 40 min, past Halite
  Deploy's 30-min job timeout) as it switches, and an EXIT trap removes it. The window is whole-site (SP-2b): a row
  that isn't working shows Updating, rows that pass stay Working, and the summary is at least Updating. After 10 min:
  Partly working, "This update is taking longer than usual."
- **The summary** is the worst row: Down, then Degraded, then Updating, then Operational.
- **Served by `public`**, with `api` as its fallback, and a static 503 problem (`STATUS_UNAVAILABLE`) from nginx when
  neither answers. At most one check per 10 s per process (one checker, the others get the last answer: Java's
  rule), and nginx's 10 s micro-cache on top.
- **The answers.** `GET /api/public/status`: `{status, summary, services: [{id, name, group, status, reason,
  checkedAt}], checkedAt}`, the 7 rows first (group `clubroom` or `outside`), then the entries from before (group null,
  deprecated: removing them needs the owner). Nothing internal. `summary` is `status` in the design lead's sentence
  (status-page.md SP-2), so native apps needn't copy the rule: a DOWN is "Clubroom isn't working right now. The team
  is on it." only when Signing in or Clubs is down, otherwise "Some things aren't working. Everything else works."
  Rust's addition; Java's answer never had it. `GET /api/admin/platform/health` (admins, the `api`
  role): per row its instances (roles, version, revision, start, last beat, state, memory, `previousVersion` when
  another instance runs a newer version), `newestVersion` and its numbers (`openConnections`; `backlog`,
  `oldestSeconds`, `failedLastHour`, `emailsGivenUp`; `storageReachable`, `oldestPendingUploadSeconds`), then the
  database (`connections`, `maxConnections`, `replicationLagSeconds` null: no replica).
- `scripts/status-states.sh` puts the harness stack into each state, for screenshots.

**Egress:**
- `media`, `mail` and `push`, in one service, have general egress;
- `api` reaches only 42's API (sign-in and profile sync) and internal object storage;
- `worker` reaches only the ticket tracker;
- `gateway` and `public` have none.

Built in S07 (compose.prod.yaml): the backend-rs services are on `internal`, a Docker network with no way out, and
only `backend-rs-media` is on the default network too. PostgreSQL, Redis, the proxy and the Java backend are on both;
SeaweedFS is on `internal` only, since weed binds S3 to a single address and would refuse connections on the other
network. `scripts/contract-harness.sh egress` checks it in CI: a fetch from api, public and worker fails, one from
media works. Java keeps its way out while it signs people in with 42, sends email and files tickets; its link-icon
fetching is off (`APP_SOCIAL_LINK_ICONS_FETCH=false`), so the media role is the only fetcher of arbitrary sites.

Docker networks are all or nothing: "only 42's API" and "only SMTP" can't be said with them. So when a port needs a
way out, its plan decides where the call runs:
- **E61-S08 (notifications and email), decided:** a `mail` role sends, run in the media service
  (`serve --role media --role mail`), so no new network and no new service; the worker keeps no way out. The heartbeat
  lists both roles, so the status page sees mail on its own. `platform::mail` connects to `SMTP_HOST`:`SMTP_PORT`
  only, sends a login only over TLS, and gives each step 5 seconds. Settings that aren't valid send nothing and leave
  media running: the emails wait, and the status page says they're late.
- **E46-S01 (push), decided:** the same answer: a `push` role in the media service
  (`serve --role media --role mail --role push`). `platform::egress::PushClient` posts only (no redirects, 10 seconds
  in all) over https on 443, through the public-only resolver, and only to the push services' hosts
  (`push_allowed`: Google's, Mozilla's, Apple's and Microsoft's), which the subscription route checks too
  (400 `PUSH_ENDPOINT_NOT_ALLOWED`), so a subscription can't make us POST anywhere else.
- **Sign-in with 42 (identity):** the same question for `api`, which today has no way out.

**Web Push's crypto (E46-S01).** Two pieces, `notify::webpush`:
- *Encryption for the device* (RFC 8291, aes128gcm): `web-push-native` with its default features off, which is
  the RFC on RustCrypto (`p256`, `hkdf`, and `ece-native` for RFC 8188's records) plus `http`'s types. We use only its `encrypt`. The `web-push`
  crate was the other choice; it sends the request itself, with its own HTTP client, while ours must go through
  `PushClient`'s guard. The test decrypts RFC 8291 appendix A's ciphertext with the RFC's user-agent key,
  and round-trips our own.
- *VAPID* (RFC 8292): an ES256 JWT signed here with `p256` (`aud` the push service's origin, `exp` 12 hours, `sub`
  the `MAIL_FROM` address), a few lines rather than a JWT library. The key is `PUSH_VAPID_KEY` (32 bytes, hex),
  generated once by deploy.sh's `ensure_secret` and never replaced: every browser's subscription is bound to its
  public half, so a new key would silently stop every device. Without it, push is off (`GET /api/public/push/key`
  is 404 `PUSH_UNAVAILABLE`); a key that isn't valid is logged by the push role, and push stays off.

The api and public services get the key too, to serve its public half. Who's told what follows one rule for email and
push (`dispatch::decide`, push.md PU-3); a signed-out browser's subscription goes (Java's logout and session
revocations write `identity.signed_out` to the Rust outbox, with the SHA-256 of the session id the subscription
kept).

**Link icons, the media role's fetcher** (`social::icon_fetch`): https on 443 to a host name only (no IP literal, no
user info); every address the name resolves to must be public (no loopback, private, link-local, shared, benchmark,
documentation, reserved or multicast range, no IPv4 hidden in IPv6: mapped, NAT64, 6to4, Teredo; IPv6 global unicast
only, no zone ids), and the connection uses exactly the addresses checked (the resolver is the check, so DNS
rebinding can't slip between them); redirects by hand, 3 at most, each checked again; one 8 s deadline, body
included; 512 KiB of page, 256 KiB of icon. Icons decode under the image crate's limits (1024 px a side, 6 MiB of
allocation), enforced by the decoders as they read, so a header that lies can't make a big allocation.

**Where the split meets the line the owner drew** (no same-transaction call becomes cross-process):
- **The 8 same-transaction calls** (§8) all run inside `api` request handling, in `clubs` and `social`. None crosses a
  role.
- **Media completion:** `POST /api/media/{id}/complete` does a metadata `HEAD` against internal storage and answers
  `READY` or `MEDIA_REJECTED` in the same request. That stays in `api`, and it touches no uploaded bytes.
  Inspecting the bytes later (type sniffing, EXIF stripping, thumbnails) would belong in `media`, which makes
  completion asynchronous. That needs an additive `PROCESSING` state and the frontend's agreement, and must be
  decided before such a check is added. It must never be done inside `api` to keep the request synchronous.
  Measuring an upload's width and height (E62-S03) reads its bytes in `media` after completion and gates nothing:
  the file is `READY` either way, and the sides are null until measured.
- **Public routes must not depend on the caller.** A `public` route that would vary by session (for example, showing
  "joined" in the directory) stays in `api`. Each port checks this when it marks a route `public`.
- **The status page** keeps Java's behaviour when `ops` moves (one checker, a 10 s cache) and runs in `public`, so it
  survives an `api` outage. If `public` ever runs more than one replica, the checker takes an advisory lock.

**Open decision: byte checks on uploads** (agreed 2026-12-08, not decided yet). Inspecting uploaded bytes never goes in
`api`. Before any such check is added, an additive `PROCESSING` state for media must be agreed with the frontend,
because completion then becomes asynchronous and runs in `media`.

**Other candidates under the same rule**, not split yet:
- the bulk 42 campus sync, if it becomes periodic: `worker`, not `api`;
- OAuth for apps and OIDC (`/oauth2/…`, `/.well-known/…`): they are tied to sessions and consent, so they stay in `api`;
- iCal generation is already in `public`.

No sixth role is proposed now.

**Heartbeats for the status page:** built in S14 (#601) as described under "The status page: heartbeats" above. The
plan here before it (a table, a `stopping` flag, Updating guessed from restarts) gave way to Redis beats and deploy.sh's
window: a beat expires by itself, and a stop by hand must show as Not working, not as an update.

## 16. Sessions: the record both backends read (#597 §1, #1610 FP-2)

Fixed in the bridge release, before Rust signs anyone in, so a rollback during the cut-over week (to the bridge
release, whose Java reads these) never logs people out. Java reads the records straight from Redis, never by calling
Rust (a rollback usually means Rust is broken).

- **Cookie:** `__Host-vc_session` = base64url (no padding) of 32 random bytes. `Secure; HttpOnly; SameSite=Lax; Path=/`,
  no Domain.
- **Key:** `vclubroom:rs:session:<hash>`, where hash is the lowercase hex SHA-256 of the cookie's value as sent (its
  ASCII characters, not the decoded bytes), as Java's `SessionRevocationService.hash` and push's `session_hash` do.
- **Record:** a Redis HASH, one field per item, every value a string; a missing field means "none":
  `v` (`1`), `userId` (lowercase UUID), `factor` (`done` | `pending`), `started`, `lastActive`, `authTime`, `amr`
  (exactly `pwd`, `ext`, `pwd otp` or `ext otp`), `lastProof` (the instant `X-Vc-Last-Proof` gives), `userAgent` (up to
  300 characters). Instants are RFC 3339 UTC with exactly three decimals and `Z` (`2026-12-20T10:00:00.000Z`), so they
  compare as strings. Unknown fields are ignored; `v` other than `1` is refused. Nothing about the account is stored:
  its status, a password it must change and an admin held back for the second factor come from the database on every
  request.
- **Index:** `vclubroom:rs:user:<userId>`, a SET of the user's session hashes.
- **Create:** `MULTI; HSET record …; PEXPIRE record ttl; SADD index hash; EXEC`.
- **Revoke:** `MULTI; DEL record; SREM index hash; EXEC`; revoking everyone's: `SMEMBERS index`, then each as above.
- **Update:** only through `contracts/rust-session-touch.lua` (one script; Java keeps a byte-identical copy and a test
  fails if they drift). `KEYS = [record, index]`, `ARGV = [nowMillis, idleMillis, absoluteMillis, field, value, …]`.
  It returns 0 without writing when the record is gone (a revoke is never undone), sets only the fields given
  (`lastActive` only moves forward), then sets the TTL to `min(lastActive + idle, started + absolute) − now`, or
  deletes the record and its index entry when that's not positive.
- **Accepted when:** the record exists, `v = 1`, `factor = done`, `now < lastActive + idle` and
  `now < started + absolute` (`app.session.idle` / `absolute`, U-175), and the account is active. A `factor = pending`
  record is whoami's `second-factor-pending` with its user id.
- **CSRF (for the port):** the same double-submit as Java: an `XSRF-TOKEN` cookie with Java's attributes exactly
  (`Path=/; SameSite=Strict; Secure`, readable by scripts, no Domain), compared raw and in constant time with
  `X-XSRF-TOKEN`; requests with a bearer token are exempt.
- **Test vector:** `contracts/rust-session-v1.json`: a cookie, its hash, a record and the verdicts each clock gives.
  Both stacks' tests read it.
- **Carried over (#597 C1):** a login started before the cut-over (`CLUBROOM_CUTOVER_AT`) ends with its 7 days in both
  backends (Rust's whoami says `ended-update`; Java refuses the record), so a rollback can't stretch it.
- **Turning Java's logins over (#597 C1)**, once Rust answers the sign-in check (`BACKEND_RS_WHOAMI=rust`): a request
  with only Java's `SESSION` whose session Java handed off (`sessionAttr:vc:handoff`, a serialized `java.lang.String`
  holding JSON; Rust reads exactly `AC ED 00 05 74`, a big-endian length equal to what follows, and ASCII, and nothing
  else of Java's) becomes a Rust session through `contracts/rust-session-convert.lua`, one atomic script:
  `KEYS = [mapping, record, index, javaExpires, converted]`, `ARGV = [cookie, hash, recordTtlMillis, mappingTtlMillis,
  field, value, …]`. If `vclubroom:rs:handoff:<java id>` exists it returns that cookie (the rest of a page's burst gets
  the same session); if Spring has let the Java session go (`vclubroom:session:sessions:expires:<id>` gone), or the
  login was converted before (the mark below exists: #1793 B, **once**), it returns nothing; otherwise it writes the record (its `started` is the Java login's, so the carry still counts from it), indexes
  it, and sets the mapping, which **holds the raw new cookie for 120 s**, and the mark Java reads,
  `vclubroom:rs:converted:<java id>` = the record's hash, for as long as the Java session could live. The caller never
  converts a login past idle, absolute or its carry. nginx gives the browser the cookie (`X-Vc-Set-Cookie`). Java,
  seeing both cookies with the mark naming that browser's good Rust session, drops its own session without the
  signed-out cleanup; the browser's push devices move to the Rust session's hash (`identity.session_converted`). A
  converted login lives on only as its Rust session (#1793 B): once the record the mark names has ended or gone, Java
  drops the Java session too, whatever cookies come with it, Rust's whoami answers `anonymous` for it, and
  `session_alive` calls it dead.

## Appendix A. Coverage map: every Java entry point and its Rust home

Refreshed on 2026-12-15 from `origin/main` (fb9d4e64b); first generated on 2026-12-08 from 08a56bd1. It lists every
controller, every scheduled job, every event listener and every start-up hook. Routes are counted
separately by the route inventory (§13). A port updates the rows it moves. A row with no Rust home is a bug in this
document.

A Rust home is a module that exists today, "none yet (Fn)" for the slice of #598 that ports it, or "dropped" with
the reason. The slices (plan of 2026-12-15): F1 admin, audit and ops; F2 support; F3 reports; F4 invite links; F5
the realtime gateway; F6 Java's background work; F7 Java off, after the bridge week. Status in A.2 and A.3 is one of:
- **Rust (since …)**: Rust does the work. Java's code may still exist, but it is off in production or never called.
- **both run (F6 deletes Java's)**: both backends do it. It is safe because rows are claimed with `SKIP LOCKED`, a
  dedup key is shared, or the work is idempotent.
- **Java only: port in Fn**: no Rust code yet.
- **dropped at F7**: Java's glue or Java's own plumbing. It goes with Java.

### A.0 `shared/` and the cross-cutting pieces

Everything here is linked into every role, except TypingThrottle (`gateway`) and the demo seeding (a one-off command).

| Java | Rust home | Note |
|---|---|---|
| shared/config: ClockConfig | `platform` `Clock` seam (§3) | |
| shared/config: OpenApiConfig | `ops::api_docs` (§12) | the saved description, published with its introduction (#1766) |
| shared/config: EventPublicationMaintenance | dropped | Spring Modulith's registry; the outbox retries (§8) |
| shared/error: GlobalExceptionHandler and the exception types | `platform::http` `ApiError`, plus per-area error enums (§6) | W1, W2, W4 |
| shared/merge: AccountMergeStep, MergeSql, MergeCount, and the 18 `*MergeStep`s | each area's `merge_accounts(tx, from, into) -> MergeCount`; SQL helpers in `platform::merge`; orchestration in `admin` | one transaction for the whole merge |
| shared/realtime: TypingThrottle | `realtime` | |
| shared/security: Actor, AuthenticatedUser | `platform` `Caller` (§7) | |
| shared/security: ApiScopes, ApiArea | `platform` `Scope` and `ApiRoutes` (§7) | replaces EveryEndpointHasAScope |
| shared/security: RateLimitProperties | `Config` and the rate-limit layer | W7 |
| shared/text: Emoji (the emoji token) | `domain::text` | |
| conversation/Mentions (the `<@uuid>` mention token) | `domain::text` | the token rule is shared with the apps, so it moves out of the area |
| Markdown | — | the backend has none: the frontend renders it. `domain` gets it only if the apps' core needs it |
| shared/web: PageResponse, CursorPage, TimeCursor | `platform::http::page` | W8 |
| shared/web: AppLinks | `platform` (public URLs from `Config`) | |
| shared/demo: DemoData and the 9 `*DemoSeeder`/`*Demo*` classes | `backend-rs seed-demo`: an idempotent subcommand. `server` runs each area's `demo::seed(tx)` in Java's order, and delivers the outbox between steps instead of polling for 30 s | Java seeds while it owns the areas; the command takes over area by area, and entirely in S12 |
| identity: the 42 profile sync, campus groups | sync in `identity`; groups in `clubs` (a consumer of `UserProfileSynced`) | campus groups are platform-wide groups of the same type as club groups, used as audiences of space rules, so they stay with groups |

### A.1 Controllers (80)

| Java | Rust crate | Role | Note |
|---|---|---|---|
| audit/AuditController | `admin` | api | Rust since #598 F1 (`admin::audit_log`) |
| calendar/CalendarController | `calendar` | api |  |
| calendar/ClubEventController | `calendar` | api |  |
| calendar/FeedTokenController | `calendar` | api |  |
| calendar/IcalFeedController | `calendar` | public | W14 fixed additively |
| calendar/RsvpController | `calendar` | api |  |
| chat/ChatMessageController | `messages` | api |  |
| chat/ChatReadController | `messages` | api |  |
| club/ClubAdminController | `clubs` | api | an area's admin routes live in the area, with an admin scope |
| club/ClubController | `clubs` | api |  |
| club/RevivalController | `clubs` | api |  |
| community/CommunityController | `posts` | api |  |
| community/ModerationController | `moderation` | api |  |
| community/RoomController | `messages` | api |  |
| community/TopicAdminController | `messages` | api |  |
| conversation/ConversationController | `messages` | api |  |
| discovery/PublicDirectoryController | `discovery` | public |  |
| emoji/EmojiController | `emoji` | api |  |
| forum/CommentController | `posts` | api |  |
| forum/FeedController | `posts` | api |  |
| forum/ForumReadController | `posts` | api |  |
| forum/PostController | `posts` | api |  |
| forum/ReactionController | `posts` | api |  |
| goals/GoalBadgeController | `goals` | api |  |
| goals/GoalCalendarController | `goals` | api |  |
| goals/GoalController | `goals` | api |  |
| group/AdminCampusGroupController | `clubs` | api | campus groups are platform-wide groups, the same type as club groups (audiences of space rules) |
| group/CampusGroupController | `clubs` | api | see AdminCampusGroupController |
| group/ClubGroupController | `clubs` | api |  |
| history/TimelineController | `history` | api |  |
| identity/SignInLinkController | `identity` | api |  |
| identity/AdminAccountMergeController | `admin` | api | runs each area's `merge_accounts` (§1) |
| identity/AdminAppController | `identity` | api |  |
| identity/AdminPlatformSettingsController | `identity` | api | 42 sign-in setting, with sign-in |
| identity/AdminUserController | `identity` | api |  |
| identity/AuthController | `identity` | api |  |
| identity/AuthorizedAppController | `identity` | api |  |
| identity/BlockController | `social` | api | blocks are people-to-people, with the rest of `social` |
| identity/ClubroomNameController | `identity` | api |  |
| identity/IdentityConfirmationController | `identity` | api |  |
| identity/MeController | `identity` | api |  |
| identity/OAuthAppController | `identity` | api |  |
| identity/OAuthConsentController | `identity` | api |  |
| identity/PasswordResetController | `identity` | api |  |
| identity/ProfilePictureController | `identity` | api |  |
| identity/SignInMethodsController | `identity` | api |  |
| identity/TokenController | `identity` | api |  |
| identity/TwoFactorController | `identity` | api |  |
| identity/UserController | `identity` | api |  |
| identity/WhoAmIController | `identity` | api | nginx's sign-in check |
| media/MediaController | `media` | api |  |
| membership/AdminOwnershipController | `clubs` | api |  |
| membership/InviteLinkController | `clubs` | api, public | ported (#598 F4): the logged-out page `/api/public/invites/{token}` in `public` |
| membership/InvitePreviewController | `clubs` | public | ported (#598 F4): the head link-preview bots read |
| membership/JoinRequestController | `clubs` | api |  |
| membership/MemberController | `clubs` | api |  |
| membership/MembershipController | `clubs` | api |  |
| membership/OwnershipController | `clubs` | api |  |
| membership/ProfileController | `social` | api | a member's public profile page; `social` reads `clubs` membership through a join (§4) |
| membership/RoleController | `clubs` | api |  |
| notification/NotificationController | `notify` | api |  |
| notification/PreferenceController | `notify` | api |  |
| ops/ChangelogController | `ops` | public | Rust since S05 |
| ops/NeedsYouController | `admin` | api | Rust since #598 F1 (`admin::needs_you`) |
| ops/OpsController | `ops` | api | admin scope. Rust since #598 F1 (`ops::report`) |
| ops/PublicStatusController | `ops` | public |  |
| report/CommunityRulesController | `moderation` | api |  |
| report/ReportController | `moderation` | api |  |
| social/ActivitySharingController | `social` | api |  |
| social/FollowController | `social` | api |  |
| social/FollowListController | `social` | api |  |
| social/FriendController | `social` | api |  |
| social/LinkIconController | `social` | api | W14 fixed additively; needs a session, so not `public` (S13). Rust since S05 |
| social/MyFeedController | `social` | api |  |
| social/PresenceController | `social` | api | Rust since S05 |
| social/ProfileLookController | `social` | api |  |
| space/ChannelController | `clubs` | api |  |
| space/SpaceController | `clubs` | api |  |
| support/CantLogInController | `support` | api | public, rate-limited by IP (F2) |
| support/SupportController | `support` | api | F2 |

### A.2 Listeners and start-up hooks (110 + 5)

110 annotated listener methods (`@ApplicationModuleListener`, `@EventListener`), then 5 rows for start-up and Redis
hooks that have no annotation. The §8 column says what the listener becomes:
- **same tx**: a direct call in the producer's transaction, when producer and consumer share a crate;
- **outbox**: a consumer of the producer's outbox row, after commit;
- **bridge**: Java glue between the backends (§8). It turns a Rust row into a Spring event, or a Spring event into a
  row for Rust. It has no Rust counterpart: the Rust home names the work at the other end;
- **start-up**, **gateway**: not a domain event.

Role is where the Rust home runs: same-tx calls in `api`, outbox consumers in `worker`.

"Delivery is Rust's" means that the Java listener only builds the notice. `NotificationDispatcher` hands it to Rust
as a `notify.requested` row, and `notify::dispatch` stores, emails and pushes it (since S08).

| Java listener | Event | Rust home | §8 | Role | Status | Note |
|---|---|---|---|---|---|---|
| calendar/MemberLeftListener.on | MemberLeft (`clubs`) | `calendar::bridge::member_left`, on the `membership.member_left` row (`server::events`) | outbox | worker | both run (F6 deletes Java's) | the row comes from GoalsBridge |
| calendar/bridge/CalendarBridge.on | BridgeEvent `calendar.*` (A.4) | dropped (glue: its listeners move in F6) | bridge | — | dropped at F7 | |
| calendar/bridge/CalendarBridge.on | ClubArchived (`clubs`) | writes `club.archived`: `calendar::bridge::club_archived` cancels the future events, `history::timeline::archived` adds the line (Rust since S07) | bridge | — | dropped at F7 | replaced calendar/ClubArchivedListener, which is gone. The bridge stays until clubs raise the event in Rust |
| chat/ChatDisabledAccountListener.on | AccountDisabled (`identity`) | none yet (F6). `server::events`' `identity.account_disabled` arm covers forum posts and hosted events only | outbox | worker | Java only: port in F6 | removes the account's chat messages since a date, when asked. Chat is Rust's since S09b |
| chat/GoalChatAnnouncements.on | GoalFinished (`goals`) | none yet (F6), for `messages` | outbox | worker | Java only: port in F6 | the system message in club chat. Rust sends `goals.finished` (A.4) |
| community/CommunityDisabledAccountListener.on | AccountDisabled (`identity`) | `moderation::removals::account_disabled` | outbox | worker | ported (#1773): Java's listener deleted | community posts and messages since a date, their open reports decided |
| discovery/ClubCardProjector.on | ClubProfileUpdated (`clubs`) | `discovery::cards::profile_updated` (`club.profile_updated`) | outbox | worker | both run (F6 deletes Java's) | Java's projector writes the same tables |
| discovery/ClubCardProjector.on | ClubApproved (`clubs`) | `discovery::cards::approved` (`club.approved`) | outbox | worker | both run (F6 deletes Java's) | |
| discovery/ClubCardProjector.on | MemberJoined (`clubs`) | `discovery::cards::recount` (`membership.member_joined`) | outbox | worker | both run (F6 deletes Java's) | |
| discovery/ClubCardProjector.on | MemberLeft (`clubs`) | `discovery::cards::recount` (`membership.member_left`) | outbox | worker | both run (F6 deletes Java's) | |
| discovery/ClubCardProjector.on | PostPublished (`posts`) | `discovery::cards::post_published` (`forum.post_published`, target rust) | outbox | worker | both run (F6 deletes Java's) | Java gets the event from Rust's row through ForumBridge |
| discovery/bridge/DiscoveryBridge.on | ClubProfileUpdated (`clubs`) | writes `club.profile_updated` for `discovery::cards` | bridge | — | dropped at F7 | |
| discovery/bridge/DiscoveryBridge.on | ClubApproved (`clubs`) | writes `club.approved` for `discovery::cards` and `history::timeline` | bridge | — | dropped at F7 | |
| discovery/bridge/DiscoveryBridge.on | MemberJoined (`clubs`) | writes `membership.member_joined` for `discovery::cards` | bridge | — | dropped at F7 | |
| discovery/bridge/DiscoveryBridge.on | PostPublished (`posts`) | writes `forum.post_published` (target rust) for `discovery::cards` | bridge | — | dropped at F7 | the event started as Rust's own row (A.4) and comes back, so a post reaches the cards once |
| forum/GoalThreadMarkers.on | GoalMilestoneReached (`goals`) | none yet (F6), for `posts` | outbox | worker | Java only: port in F6 | the system comment in the goal's thread, in tables `posts` owns since S09. Rust sends `goals.milestone_reached` (A.4) |
| forum/bridge/ForumBridge.on | BridgeEvent `forum.*` (A.4) | dropped (glue: its listeners move in F6) | bridge | — | dropped at F7 | |
| goals/GoalsMemberLeftListener.on | MemberLeft (`clubs`) | `goals::events::member_left` (`membership.member_left`) | outbox | worker | both run (F6 deletes Java's) | |
| goals/bridge/GoalsBridge.on | BridgeEvent `goals.*` (A.4) | dropped (glue: its listeners move in F6) | bridge | — | dropped at F7 | |
| goals/bridge/GoalsBridge.on | MemberLeft (`clubs`) | writes `membership.member_left`: `goals::events::member_left`, `calendar::bridge::member_left`, `discovery::cards::recount` | bridge | — | dropped at F7 | one row for every Rust area |
| group/CampusGroupSyncListener.on | UserProfileSynced (`identity`) | none yet (F6), for `clubs` | outbox | worker | Java only: port in F6 | |
| group/MembershipEndedListener.on | MemberLeft (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| history/TimelineProjector.on | ClubCreationRequested (`clubs`) | `history::timeline::creation_requested` (`club.creation_requested`) | outbox | worker | both run (F6 deletes Java's) | Java's projector writes the same rows, with the same dedup keys |
| history/TimelineProjector.on | ClubApproved (`clubs`) | `history::timeline::approved` (`club.approved`) | outbox | worker | both run (F6 deletes Java's) | |
| history/TimelineProjector.on | ClubArchived (`clubs`) | `history::timeline::archived` (`club.archived`) | outbox | worker | both run (F6 deletes Java's) | |
| history/TimelineProjector.on | ClubRestored (`clubs`) | none yet (F6). `server::events` has no arm for `club.restored` | outbox | worker | Java only: port in F6 | HistoryBridge writes `club.restored` for Rust, so each one ends as a dead letter ("no handler for club.restored"). Rust needs the handler before F6 deletes Java's projector |
| history/TimelineProjector.on | ClubRevived (`clubs`) | `history::timeline::revived` (`club.revived`) | outbox | worker | both run (F6 deletes Java's) | |
| history/TimelineProjector.on | OwnerAdded (`clubs`) | `history::timeline::owner_added` (`membership.owner_added`) | outbox | worker | both run (F6 deletes Java's) | |
| history/TimelineProjector.on | OwnerSteppedDown (`clubs`) | `history::timeline::owner_stepped_down` (`membership.owner_stepped_down`) | outbox | worker | both run (F6 deletes Java's) | |
| history/TimelineProjector.on | OwnerRemoved (`clubs`) | `history::timeline::owner_removed` (`membership.owner_removed`) | outbox | worker | both run (F6 deletes Java's) | |
| history/bridge/HistoryBridge.on | ClubCreationRequested (`clubs`) | writes `club.creation_requested` for `history::timeline` | bridge | — | dropped at F7 | |
| history/bridge/HistoryBridge.on | ClubRevived (`clubs`) | writes `club.revived` for `history::timeline` | bridge | — | dropped at F7 | |
| history/bridge/HistoryBridge.on | ClubRestored (`clubs`) | writes `club.restored`, which no Rust handler takes (see TimelineProjector) | bridge | — | dropped at F7 | |
| history/bridge/HistoryBridge.on | OwnerAdded (`clubs`) | writes `membership.owner_added` for `history::timeline` | bridge | — | dropped at F7 | |
| history/bridge/HistoryBridge.on | OwnerSteppedDown (`clubs`) | writes `membership.owner_stepped_down` for `history::timeline` | bridge | — | dropped at F7 | |
| history/bridge/HistoryBridge.on | OwnerRemoved (`clubs`) | writes `membership.owner_removed` for `history::timeline` | bridge | — | dropped at F7 | |
| identity/bridge/IdentityBridge.on | AccountDisabled (`identity`) | writes `identity.account_disabled`: `posts::bridge::account_disabled`, `calendar::bridge::account_disabled` (Rust since #1215) | bridge | — | dropped at F7 | |
| identity/FirstPartyClients.register | ApplicationReadyEvent | none yet. Planned as a function `server` calls at start-up | start-up | api | Java only: slice not named (unverified) | registers the first-party OAuth clients |
| membership/AccountStatusListener.on | AccountDisabled (`identity`) | none yet (F6), for `clubs` | outbox | worker | Java only: port in F6 | a disabled account's roles stop counting, and its invite links are revoked |
| membership/AccountStatusListener.on | AccountEnabled (`identity`) | none yet (F6), for `clubs` | outbox | worker | Java only: port in F6 | the roles count again |
| membership/ClubLifecycleListener.on | ClubApproved (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| membership/ClubLifecycleListener.on | ClubArchived (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| membership/ClubLifecycleListener.on | ClubRevived (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| membership/ClubLifecycleListener.on | ClubProfileUpdated (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| membership/MembershipChangePushes.on | MemberRolesChanged (`clubs`) | none yet (F6), for `clubs`, pushing through `platform::realtime::queue` | same tx | api | Java only: port in F6 | |
| membership/MembershipChangePushes.on | RolePermissionsChanged (`clubs`) | none yet (F6), for `clubs`, pushing through `platform::realtime::queue` | same tx | api | Java only: port in F6 | |
| membership/MembershipChangePushes.on | MemberLeft (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | also revokes a pending ownership invitation |
| notification/CalendarNotificationListener.on | EventScheduled (`calendar`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | fed by Rust's `calendar.*` rows (A.4) |
| notification/CalendarNotificationListener.on | EventUpdated (`calendar`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | same |
| notification/CalendarNotificationListener.on | EventReminderDue (`calendar`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | same |
| notification/CalendarNotificationListener.on | EventCancelled (`calendar`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | same |
| notification/ClubNotificationListener.on | MemberRemoved (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubCreationRequested (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubApproved (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubRejected (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubArchived (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubRestored (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | PendingClosedByArchive (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubRevivalRequested (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ClubNotificationListener.on | ClubRevived (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/CommunityNotificationListener.on | CommunityContentRemoved (`moderation`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/DirectMessageNotificationListener.on | DirectMessageSent (`messages`) | `messages::notices::sent`, in the message's transaction | same tx | api | Rust (since S09a) | Java's listener is idle: only Java's ConversationService raises the event, and its routes are all Rust's |
| notification/FortyTwoAppNotificationListener.on | FortyTwoAppRefused (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | raised by FortyTwoAppCheck (A.3) |
| notification/FortyTwoAppNotificationListener.on | FortyTwoAppRecovered (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | same |
| notification/ForumNotificationListener.on | PostPublished (`posts`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | fed by Rust's `forum.post_published` (A.4) |
| notification/ForumNotificationListener.on | CommentAdded (`posts`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | fed by Rust's `forum.comment_added` (A.4) |
| notification/FriendNotificationListener.on | FriendRequestSent (`social`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/FriendNotificationListener.on | FriendRequestAccepted (`social`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/GoalNotificationListener.on | GoalItemDueSoon (`goals`) | `goals::calendar` builds the same notice (dedup key `GOAL_DUE_SOON:<item>`) | same tx | worker | both run (F6 deletes Java's) | only Java's GoalCalendar job raises the event. Redundant once that job goes |
| notification/GroupInviteNotificationListener.on | GroupInvited (`messages`) | `messages::notices::invited`, in the change's transaction | same tx | api | Rust (since S09a) | Java's is idle, as for DirectMessageSent |
| notification/GroupInviteNotificationListener.on | GroupRemoved (`messages`) | `messages::notices::removed`, in the change's transaction | same tx | api | Rust (since S09a) | same |
| notification/IdentityNotificationListener.on | LoginPaused (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | AccessTokenExpiring (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | raised by TokenExpiryReminderJob (A.3) |
| notification/IdentityNotificationListener.on | TwoFactorReset (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | AccessRemoved (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | AccessRestored (`identity`) | none yet (F6); delivery is Rust's | same tx | api | Java only: port in F6 | #1543: a plain `@EventListener`, in the publishing transaction, because the event carries a sign-in link's token. The link goes as its own `SIGN_IN_LINK` notice, whose outbox row `server::events` deletes once handled |
| notification/IdentityNotificationListener.on | AccountMerged (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | PasswordResetRequested (`identity`) | none yet (F6); delivery is Rust's | same tx | api | Java only: port in F6 | #1543, as AccessRestored: the reset link's token, in a `PASSWORD_RESET_LINK` notice |
| notification/IdentityNotificationListener.on | SignInMethodChanged (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | a new calendar feed link already sends its notice of this type from Rust (`calendar`, same tx) |
| notification/IdentityNotificationListener.on | SecurityActionTaken (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | ClubroomNameNotice (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | ProfilePictureRemovedByAdmin (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | AdminRightsChanged (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/IdentityNotificationListener.on | TwoFactorLockedOutRepeatedly (`identity`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/MembershipNotificationListener.on | JoinRequested (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/MembershipNotificationListener.on | JoinRequestDecided (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/MembershipNotificationListener.on | OwnershipInvitationSent (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/MembershipNotificationListener.on | OwnerAdded (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/MembershipNotificationListener.on | OwnerRemoved (`clubs`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | |
| notification/ReportNotificationListener.on | CommunityRulesPublished (`moderation`) | `moderation::rules::publish` requests the notice in its transaction | same tx | api | Rust since #1825 | Java's is no longer fed |
| notification/ReportNotificationListener.on | ReportFiled (`moderation`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | F3 (reports) may take it with the area: unverified |
| notification/ReportNotificationListener.on | ReportSentToAdmins (`moderation`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | same |
| notification/ReportNotificationListener.on | ReportHandled (`moderation`) | none yet (F6); delivery is Rust's | outbox | worker | Java only: port in F6 | same |
| notification/SupportNotificationListener.on | TicketSubmitted (`support`) | none yet (F2): `support` requests the notice in the ticket's transaction | same tx | api | Java only: port in F2 | HR-8's words; Java's listener gets the same words in F2, for the overlap |
| notification/SupportNotificationListener.on | TicketReplied (`support`) | none yet (F2): the tracker sync requests the notice in its transaction | same tx | worker | Java only: port in F2 | same |
| notification/SupportNotificationListener.on | TicketStatusChanged (`support`) | none yet (F2): the tracker sync requests the notice in its transaction | same tx | worker | Java only: port in F2 | same |
| realtime/BridgeProbe.on | BridgeEvent `probe.ping` (A.4) | dropped with the probe: `POST /api/v2-probe/events` and `server::events`' `probe.pong` arm go too | bridge | — | dropped at F7 | |
| realtime/LiveAccessInterceptor.connected | SessionConnectEvent (STOMP) | `gateway::server` (F5a: the connection's hooks and log) | gateway | gateway | Java only until F5b sends /ws to the gateway | |
| realtime/LiveAccessInterceptor.disconnected | SessionDisconnectEvent (STOMP) | `gateway::server` (F5a: the connection's hooks and log) | gateway | gateway | Java only until F5b sends /ws to the gateway | |
| realtime/LiveConnectionLog.opened | SessionConnectedEvent (STOMP) | `gateway::server` (F5a: the connection's hooks and log) | gateway | gateway | Java only until F5b sends /ws to the gateway | |
| realtime/LiveConnectionLog.closed | SessionDisconnectEvent (STOMP) | `gateway::server` (F5a: the connection's hooks and log) | gateway | gateway | Java only until F5b sends /ws to the gateway | |
| report/bridge/CommunityRulesBridge.on | BridgeEvent `moderation.community_rules_published` (A.4) | dropped (glue: its listener moves in F6) | bridge | — | dropped at F7 | |
| social/ActivityRecorder.on | MemberJoined (`clubs`) | none yet (F6), for `social` | outbox | worker | Java only: port in F6 | |
| social/ActivityRecorder.on | PostPublished (`posts`) | none yet (F6), for `social` | outbox | worker | Java only: port in F6 | fed by Rust's `forum.post_published` (A.4) |
| social/ActivityRecorder.on | EventScheduled (`calendar`) | none yet (F6), for `social` | outbox | worker | Java only: port in F6 | fed by Rust's `calendar.event_scheduled` (A.4) |
| social/ActivityRecorder.on | ClubApproved (`clubs`) | none yet (F6), for `social` | outbox | worker | Java only: port in F6 | |
| social/BlockListener.on | UserBlocked (`social`) | none yet (F6), for `social` | same tx | api | Java only: port in F6 | |
| social/LinkIcons.seedCommon | ApplicationReadyEvent | `social::link_icons::seed`, at the start of `run_periodically` | start-up | media | Rust (since S07) | Java's is off in production (`APP_SOCIAL_LINK_ICONS_FETCH=false`) |
| space/DefaultSpaceProvisioner.on | ClubApproved (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| space/GroupDeletedListener.on | GroupDeleted (`clubs`) | none yet (F6), for `clubs` | same tx | api | Java only: port in F6 | |
| identity/AdminBootstrap.run | ApplicationRunner | none yet | start-up | api | Java only: slice not named (unverified) | makes the first local admin from `APP_BOOTSTRAP_ADMIN_*`, only on a system with no admin |
| media/BucketInitializer.run | ApplicationRunner | `platform::objects::ObjectStore::ensure_bucket`, called first by `media::uploads::clean_up_periodically` | start-up | media | both run (F6 deletes Java's) | both are safe on several instances (a 409 counts as made) |
| ops/JavaHeartbeat.start, stop | SmartLifecycle | dropped: Rust's processes beat with `platform::heartbeat` | start-up | — | dropped at F7 | see JavaHeartbeat.beat (A.3) |
| realtime/RedisRealtimeRelay.onMessage | Redis channel `vclubroom:rt` | none yet (planned: F5, the gateway). Rust writes to the channel through `platform::realtime` | gateway | gateway | Java only: port in F5 | runs on every Java instance: Redis to the local STOMP broker |
| shared/demo: the 9 `*DemoSeeder`/`*Demo*` ApplicationRunners | ApplicationRunner (profile `demo`) | none yet (planned: F7, an idempotent `seed-demo` subcommand; A.0) | start-up | — | Java only: port in F7 (planned) | |

### A.3 Scheduled jobs (20)

19 `@Scheduled` methods, plus the STOMP heartbeat scheduler (`realtime/WebSocketConfig`), which has no annotation.

| Java job | Rust home | Becomes | Role | Status | Note |
|---|---|---|---|---|---|
| audit/AuditService.prune | `admin::audit_log::prune_periodically` | periodic task | worker | both run (F6 deletes Java's) | F1: first after 10 min, then every 24 h. Deletes entries older than a year, as Java's daily 04:37 job. Idempotent |
| calendar/ReminderScheduler.sendDueReminders | `calendar::reminders::remind_periodically` | periodic task, every minute | worker | both run (F6 deletes Java's) | Rust since S07. Each backend claims due rows with `SKIP LOCKED` and sets `sent_at` in the same transaction, so each reminder goes out once. Rust's write `calendar.event_reminder_due` for Java (A.4) |
| goals/GoalCalendar.remindDueToday | `goals::calendar::remind_periodically` | periodic task, 09:00 Lisbon | worker | both run (F6 deletes Java's) | Rust since S06. Items due today (#617; it was remindDueTomorrow). Notification's dedup key `GOAL_DUE_SOON:<item>` makes the second run a no-op |
| identity/TokenExpiryReminderJob.remind | none yet (F6), for `identity` | periodic task, hourly | worker | Java only: port in F6 | raises AccessTokenExpiring, whose notice Java builds |
| identity/FortyTwoAppCheck.scheduledCheck | none yet. F1's `ops::report` only reads its state from the Redis hash `fortytwo-app` | periodic task, every 5 min | unverified: it calls 42's token endpoint, and only `api` may reach 42 (§15) | Java only: slice not named (unverified) | raises FortyTwoAppRefused and FortyTwoAppRecovered |
| media/OrphanMediaCleanupJob.cleanUp | `media::uploads::clean_up_periodically` | periodic task, hourly | media | both run (F6 deletes Java's) | Rust since S07. Rows claimed with `SKIP LOCKED` |
| membership/InvitationExpiryJob.expire | none yet (F6), for `clubs` | periodic task, hourly | worker | Java only: port in F6 | expires ownership invitations |
| notification/EmailDispatchJob.sendPendingEmails | `notify::email::send_periodically` | outbox delivery | mail | Rust (since S08) | Java's is off in production (`APP_MAIL_DISPATCH=false`) |
| ops/JavaHeartbeat.beat | dropped: Rust's processes beat with `platform::heartbeat::beat_periodically` | — | — | dropped at F7 | `ops::status` rows still need `Process("java")`. F7 changes them with Java's beat |
| shared/EventPublicationMaintenance.resubmitStuckPublications | dropped | — | — | dropped at F7 | Spring Modulith's registry. The outbox's own retry replaces it |
| shared/EventPublicationMaintenance.purgeCompletedPublications | dropped | — | — | dropped at F7 | same. `public.event_publication` goes at F7 |
| shared/outbox/OutboxPoller.deliverDue | dropped | — | — | dropped at F7 | Java's consumer of `target = 'java'` rows (A.4). At F7, leftover java rows are deleted and never replayed |
| social/ActivityRecorder.prune | none yet (F6), for `social` | periodic task, daily | worker | Java only: port in F6 | activity retention, and rows whose post, event or membership is gone (#1246) |
| social/LinkIcons.fetchDue | `social::link_icons::run_periodically`, every 5 s | periodic task | media | Rust (since S07) | Java's is off in production (`APP_SOCIAL_LINK_ICONS_FETCH=false`) |
| social/LinkIcons.prune | `social::link_icons::prune`, daily inside `run_periodically` | periodic task | media | Rust (since S07) | same |
| social/PresenceService.endExpiredBusy | `social::status::end_expired_busy_periodically` | periodic task | worker | both run (F6 deletes Java's) | Rust since S05. One `UPDATE … RETURNING` each, so a Busy ends once. Its `status.changed` push goes through the outbox |
| support/TrackerSyncJob.sendTickets | none yet (F2), for `support` | periodic task, every 30 s | worker | Java only: port in F2 | support tickets to the tracker (Forgejo). The worker reaches it on a network only the two share (`tickets`), and nothing else outside |
| support/TrackerSyncJob.sendReplies | none yet (F2), for `support` | periodic task, every 30 s | worker | Java only: port in F2 | support replies to the tracker |
| support/TrackerSyncJob.readTrackerChanges | none yet (F2), for `support` | periodic task, every 30 s | worker | Java only: port in F2 | tracker changes back into tickets |
| realtime/WebSocketConfig.heartbeatScheduler | none yet (planned: F5, the gateway) | the gateway's own heartbeats | gateway | Java only: port in F5 | STOMP heartbeats every 10 s, both ways |

Rust's periodic tasks with no Java job: `platform::outbox::clean_up_periodically`, `platform::heartbeat::beat_periodically`
(every role), `discovery::cards::refresh_activity_periodically` (#1180), `media::uploads::report_storage_periodically`,
`media::retention::purge_periodically` (#1227), `media::sizes::consume` (the `rust_media` outbox) and
`notify::push::send_periodically`.

### A.4 Outbox kinds only Java consumes (`Target::Java`)

Rust writes these rows for Java's listeners that haven't moved. Java's `OutboxPoller` publishes each one as a
`BridgeEvent`, and one bridge per area turns it back into the Spring event it always was. A kind goes when its last
Java listener moves (F6). Its writer then calls `notify::request`, or the moved code, directly. At F7, leftover
`target = 'java'` rows are deleted, never replayed.

| Kind | Written by (Rust) | Java bridge | Java listeners | What Java does with it |
|---|---|---|---|---|
| `calendar.event_scheduled` | `calendar::events`, through `calendar::bridge::raise` | CalendarBridge | CalendarNotificationListener, ActivityRecorder | the notice; the "scheduled an event" activity |
| `calendar.event_updated` | `calendar::events` | CalendarBridge | CalendarNotificationListener | the notice |
| `calendar.event_cancelled` | `calendar::events` (by hand) and `calendar::bridge::club_archived` (an archived club) | CalendarBridge | CalendarNotificationListener | the notice |
| `calendar.event_reminder_due` | `calendar::reminders` | CalendarBridge | CalendarNotificationListener | the reminder |
| `goals.milestone_reached` | `goals::achievements`, through `goals::events::raise` | GoalsBridge | GoalThreadMarkers | the system comment in the goal's thread |
| `goals.finished` | `goals::achievements` | GoalsBridge | GoalChatAnnouncements | the system message in club chat |
| `forum.post_published` | `posts::posts`, through `posts::bridge::raise` | ForumBridge | ForumNotificationListener, ActivityRecorder, ClubCardProjector, DiscoveryBridge | notices, the activity, Java's club card. DiscoveryBridge writes it back for Rust (target rust, same kind) for `discovery::cards::post_published` |
| `forum.comment_added` | `posts::comments` | ForumBridge | ForumNotificationListener | notices |
| `probe.ping` | `server::routes` (`POST /api/v2-probe/events`, administrators) | BridgeProbe (no Spring event) | — | pushes to `/topic/probe` and answers `probe.pong` for Rust |

The other direction, rows Java writes for Rust (`OutboxWriter.Target.RUST`): `club.profile_updated`,
`club.approved`, `membership.member_joined`, `forum.post_published` (DiscoveryBridge); `club.creation_requested`,
`club.revived`, `club.restored`, `membership.owner_added`, `membership.owner_stepped_down`,
`membership.owner_removed` (HistoryBridge); `membership.member_left` (GoalsBridge); `club.archived` (CalendarBridge);
`identity.account_disabled` (IdentityBridge); `identity.signed_out` (SessionRevocationService); `notify.requested`
(NotificationDispatcher); `probe.pong` (BridgeProbe); and `media.ready` to `rust_media` (MediaUploadService). Each
has an arm in `server::events` or `media::sizes`, except `club.restored` (A.2).
