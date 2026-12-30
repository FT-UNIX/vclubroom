use std::net::{Ipv4Addr, SocketAddr};
use std::process::ExitCode;
use std::time::Duration;

use server::roles::{Role, Roles};
use server::{AppState, router};
use tracing_subscriber::EnvFilter;

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// The port to listen on (`PORT`, default 8080); the health check uses the same one.
fn port() -> Result<u16, String> {
    match std::env::var("PORT") {
        Err(_) => Ok(8080),
        Ok(p) => p.parse().map_err(|_| format!("PORT is not a port number: {p:?}")),
    }
}

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        None => serve(Roles::all()),
        Some("serve") => match Roles::parse(args) {
            Ok(roles) => serve(roles),
            Err(error) => {
                eprintln!("{error}");
                ExitCode::from(2)
            }
        },
        Some("healthcheck") => {
            let Ok(port) = port() else {
                return ExitCode::FAILURE;
            };
            let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
            if server::healthcheck::probe(addr, "/health/ready", Duration::from_secs(2)) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        // #1338 (FA-2): `admin reset-two-factor <login>`, the break-glass for a sole admin's lost second factor; #1486:
        // `admin leaked-invites [--revoke]` (one shape for deploy/clubroom)
        Some("admin") => {
            let rest: Vec<String> = args.collect();
            match rest.as_slice() {
                [command] if command == "leaked-invites" => leaked_invites(false),
                [command, flag] if command == "leaked-invites" && flag == "--revoke" => leaked_invites(true),
                [command, ..] if command == "leaked-invites" => {
                    eprintln!("usage: `admin leaked-invites [--revoke]`");
                    ExitCode::from(2)
                }
                _ => match tokio::runtime::Builder::new_current_thread().enable_all().build() {
                    Ok(runtime) => runtime.block_on(server::setup::run(&rest)),
                    Err(e) => {
                        eprintln!("{e}");
                        ExitCode::FAILURE
                    }
                },
            }
        }
        Some("strip-metadata") => strip_metadata(),
        Some(other) => {
            eprintln!(
                "unknown command {other:?}: `serve [--role <role>]…` (bare: every role), `healthcheck`, `strip-metadata`, \
                 `admin reset-two-factor <login>` or `admin leaked-invites [--revoke]`"
            );
            ExitCode::from(2)
        }
    }
}

/// #1486's one-off (SI-3), run by an admin: reports the invite links whose tokens help requests stored in their page
/// address, and with `--revoke` turns the live ones off. Reporting changes nothing; revoking needs the owner's word.
fn leaked_invites(revoke: bool) -> ExitCode {
    let var = |k: &str| std::env::var(k).ok();
    let work = async {
        let db = platform::db::DbConfig::from_vars(var).map_err(|e| e.to_string())?;
        let pool = platform::db::connect_lazy(&db);
        admin::leaked_invites::run(&pool, revoke, time::OffsetDateTime::now_utc()).await.map_err(|e| e.to_string())
    };
    let result = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime.block_on(work),
        Err(error) => Err(format!("couldn't start the runtime: {error}")),
    };
    match result {
        Ok(found) => {
            println!(
                "help requests with an invite token in their page: {}; links still working: {}; turned off now: {}; \
                 with another token= (sign-in or reset codes, short-lived): {}",
                found.tickets_with_invites, found.live_links, found.revoked, found.tickets_with_other_tokens
            );
            if !revoke && found.live_links > 0 {
                println!(
                    "nothing changed: run `admin leaked-invites --revoke` to turn off the {} working links",
                    found.live_links
                );
            }
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("stopped: {error}");
            ExitCode::FAILURE
        }
    }
}

/// #1468's one-off, run by an admin in the media service after the deploy that brings it: pictures uploaded before
/// lose their metadata, a batch at a time. Safe to run again, or after it stopped: it carries on where it was.
fn strip_metadata() -> ExitCode {
    let var = |k: &str| std::env::var(k).ok();
    let work = async {
        let db = platform::db::DbConfig::from_vars(var).map_err(|e| e.to_string())?;
        let objects = platform::objects::ObjectStore::from_vars(var).map_err(|e| e.to_string())?;
        let pool = platform::db::connect_lazy(&db);
        media::uploads::strip_existing(&pool, &objects, 100).await.map_err(|e| format!("{e:?}"))
    };
    let result = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime.block_on(work),
        Err(error) => Err(format!("couldn't start the runtime: {error}")),
    };
    match result {
        Ok(done) => {
            println!(
                "pictures without their metadata now: {} rewritten, {} had none, {} skipped (gone, or not what their type says)",
                done.cleaned, done.already_clean, done.skipped
            );
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("stopped: {error} (run it again to carry on)");
            ExitCode::FAILURE
        }
    }
}

fn serve(roles: Roles) -> ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")))
        .with_ansi(false)
        .init();
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(rt) => rt,
        Err(error) => {
            tracing::error!(%error, "couldn't start the runtime");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(run(roles)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!("{error}");
            ExitCode::FAILURE
        }
    }
}

#[allow(clippy::too_many_lines)] // the server's start, read top to bottom: config, then each role's tasks in turn
async fn run(roles: Roles) -> Result<(), String> {
    let port = port()?;
    let var = |k: &str| std::env::var(k).ok();
    let db = platform::db::DbConfig::from_vars(var).map_err(|e| e.to_string())?;
    let redis_config = platform::kv::RedisConfig::from_vars(var).map_err(|e| e.to_string())?;
    let secret = platform::http::ProxySecret::from_vars(var).map_err(|e| e.to_string())?;
    let outbox = platform::outbox::OutboxConfig::from_vars(var).map_err(|e| e.to_string())?;
    // #597 B1: the second factor's key (APP_TWO_FACTOR_KEY, Java's); a malformed one stops the start, as in Java
    identity::two_factor::configure(var)?;
    support::configure(var); // #1546: the key "Can't log in" hashes addresses with
    let redis = platform::kv::connect_lazy(&redis_config, Duration::from_millis(500))
        .map_err(|e| format!("bad Redis settings: {e}"))?;
    let state = AppState {
        pool: platform::db::connect_lazy(&db),
        version: std::env::var("APP_VERSION").unwrap_or_else(|_| "local".to_owned()),
        edge: platform::http::Edge {
            secret,
            limiter: platform::rate_limit::RateLimiter::new(
                redis.clone(),
                platform::rate_limit::Limits::from_vars(var).map_err(|e| e.to_string())?,
            ),
        },
        redis,
        release_notes: var("RELEASE_NOTES_FILE").filter(|f| !f.is_empty()).map(std::path::PathBuf::from),
        public_files: platform::storage::PublicFiles::from_vars(var).map_err(|e| e.to_string())?,
        objects: if roles.has(Role::Api) || roles.has(Role::Media) {
            let store = platform::objects::ObjectStore::from_vars(var);
            Some(store.map_err(|e| format!("{e}: the api and media roles use storage"))?)
        } else {
            None
        },
        public_url: platform::state::public_url(var),
        tickets_public_url: var("TICKETS_PUBLIC_URL").unwrap_or_default(),
    };
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))
        .await
        .map_err(|e| format!("couldn't listen on port {port}: {e}"))?;
    tracing::info!(port, version = %state.version, %roles, "backend-rs listening");
    let pool = state.pool.clone();
    // #1610 (U-321): every role says when its release line first started; the first to get there wins
    tokio::spawn(ops::release::record_first_start(pool.clone(), state.version.clone()));
    let (stop, stopping) = tokio::sync::watch::channel(false);
    let stopped = |mut rx: tokio::sync::watch::Receiver<bool>| async move {
        let _ = rx.wait_for(|s| *s).await;
    };
    let mut tasks = tokio::task::JoinSet::new();
    // Every role beats (ARCHITECTURE.md §15): the status page's view of the processes.
    let heartbeat_redis = platform::kv::connect_lazy(&redis_config, Duration::from_secs(2))
        .map_err(|e| format!("bad Redis settings: {e}"))?;
    let me = platform::heartbeat::Me::from_vars(var, roles.names());
    let signals = me.signals.clone();
    let gateway_signals = signals.clone();
    tasks.spawn(platform::heartbeat::beat_periodically(heartbeat_redis, me, stopped(stopping.clone())));
    if roles.has(Role::Media) {
        let objects = state.objects.clone().ok_or("the media role has no object store")?;
        spawn_media(&mut tasks, &pool, objects, &outbox, signals, &stopping)?;
    }
    spawn_senders(&mut tasks, &roles, &pool, var, &stopping);
    if roles.has(Role::Worker) {
        spawn_worker(&mut tasks, &pool, &redis_config, &state.public_files, var, outbox, &stopping)?;
    }
    // The gateway role (#598 F5): /ws, the realtime channel's pushes and the sweep of the sockets' sessions.
    let live = if roles.has(Role::Gateway) {
        Some(spawn_gateway(&mut tasks, &pool, &redis_config, &state.public_url, var, gateway_signals, &stopping)?)
    } else {
        None
    };
    // The peer's address is the visitor's only for requests that didn't come through nginx (edge.rs).
    axum::serve(
        listener,
        router(state, &roles, live.as_ref()).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown().await;
        let _ = stop.send(true);
    })
    .await
    .map_err(|e| format!("server error: {e}"))?;
    let _ = tokio::time::timeout(Duration::from_secs(10), tasks.join_all()).await;
    pool.close().await;
    tracing::info!("stopped");
    Ok(())
}

/// The gateway role's tasks (#598 F5): the realtime channel's pushes to sockets and the sweep of their sessions. The
/// gateway it gives back serves `/ws`.
fn spawn_gateway(
    tasks: &mut tokio::task::JoinSet<()>,
    pool: &platform::db::PgPool,
    redis_config: &platform::kv::RedisConfig,
    public_url: &str,
    var: impl Fn(&str) -> Option<String>,
    signals: platform::heartbeat::Signals,
    stopping: &tokio::sync::watch::Receiver<bool>,
) -> Result<gateway::server::Gateway, String> {
    let stopped = || {
        let mut rx = stopping.clone();
        async move {
            let _ = rx.wait_for(|s| *s).await;
        }
    };
    let config = gateway::server::Config {
        public_url: public_url.to_owned(),
        recheck: Duration::from_secs(10), // Java's app.realtime.access-recheck-interval (PT10S; no deployment sets it)
        instance: var("HOSTNAME").unwrap_or_default(),
        session_check: gateway::server::SESSION_CHECK,
    };
    let redis = platform::kv::connect_lazy(redis_config, Duration::from_secs(2))
        .map_err(|e| format!("bad Redis settings: {e}"))?;
    let sessions = server::live::IdentitySessions { redis };
    let live = gateway::server::Gateway::new(pool.clone(), config, std::sync::Arc::new(sessions));
    let channel = platform::realtime::channel_from_vars(&var);
    let listening = live.clone().listen(&redis_config.url(), channel, stopped());
    tasks.spawn(listening.map_err(|e| format!("bad Redis settings: {e}"))?);
    tasks.spawn(live.clone().sweep_periodically(signals, stopped()));
    tracing::info!("gateway: /ws, the realtime channel's pushes and the sockets' session sweep");
    Ok(live)
}

/// The worker role's tasks. Each is safe on several instances at once.
fn spawn_worker(
    tasks: &mut tokio::task::JoinSet<()>,
    pool: &platform::db::PgPool,
    redis_config: &platform::kv::RedisConfig,
    files: &platform::storage::PublicFiles,
    var: impl Fn(&str) -> Option<String>,
    outbox: platform::outbox::OutboxConfig,
    stopping: &tokio::sync::watch::Receiver<bool>,
) -> Result<(), String> {
    let stopped = |mut rx: tokio::sync::watch::Receiver<bool>| async move {
        let _ = rx.wait_for(|s| *s).await;
    };
    // Pushes wait longer for Redis than a request's rate limit may.
    let realtime_redis = platform::kv::connect_lazy(redis_config, Duration::from_secs(3))
        .map_err(|e| format!("bad Redis settings: {e}"))?;
    let handlers = server::events::Handlers {
        pool: pool.clone(),
        redis: realtime_redis,
        channel: platform::realtime::channel_from_vars(&var),
        files: files.clone(),
        max_attempts: outbox.max_attempts,
    };
    tasks.spawn(platform::outbox::consume(
        pool.clone(),
        platform::outbox::Target::Rust,
        outbox.clone(),
        move |delivery| {
            let handlers = handlers.clone();
            async move { handlers.dispatch(delivery).await }
        },
        stopped(stopping.clone()),
    ));
    tasks.spawn(platform::outbox::clean_up_periodically(pool.clone(), outbox, stopped(stopping.clone())));
    tasks.spawn(social::status::end_expired_busy_periodically(pool.clone(), stopped(stopping.clone())));
    tasks.spawn(discovery::cards::refresh_activity_periodically(pool.clone(), stopped(stopping.clone()))); // #1180
    tasks.spawn(goals::calendar::remind_periodically(pool.clone(), stopped(stopping.clone())));
    tasks.spawn(calendar::reminders::remind_periodically(pool.clone(), stopped(stopping.clone())));
    tasks.spawn(clubs::ownership::expire_periodically(pool.clone(), stopped(stopping.clone()))); // #596 D (R-11)
    // #1226: a year-old erasure fingerprint and a name reserved 90 days go
    tasks.spawn(identity::account_deletion::forget_expired_periodically(pool.clone(), stopped(stopping.clone())));
    // #598 F2: the support sync, on the network the worker shares with the tracker only
    let tracker = support::tracker::Tracker::from_vars(&var)?;
    let sync = support::sync::Sync::new(tracker, &platform::state::public_url(&var));
    tasks.spawn(support::sync::sync_periodically(pool.clone(), sync, stopped(stopping.clone())));
    tasks.spawn(admin::audit_log::prune_periodically(pool.clone(), stopped(stopping.clone()))); // #598 F1
    tasks.spawn(social::activity::prune_periodically(pool.clone(), stopped(stopping.clone()))); // #1634
    tasks.spawn(moderation::reports::escalation::escalate_periodically(pool.clone(), stopped(stopping.clone()))); // #1125
    tracing::info!(
        "worker: the outbox consumer and its cleanup, Busy's end, goals' and events' reminders, the feed's prune, the audit log's prune, the support sync, reports' escalation, deleted accounts' expiry"
    );
    Ok(())
}

/// The media role's tasks: the only backend-rs role with a way out to the internet (ARCHITECTURE.md §15).
fn spawn_media(
    tasks: &mut tokio::task::JoinSet<()>,
    pool: &platform::db::PgPool,
    objects: platform::objects::ObjectStore,
    outbox: &platform::outbox::OutboxConfig,
    signals: platform::heartbeat::Signals,
    stopping: &tokio::sync::watch::Receiver<bool>,
) -> Result<(), String> {
    let stopped = || {
        let mut rx = stopping.clone();
        async move {
            let _ = rx.wait_for(|s| *s).await;
        }
    };
    let icons = platform::egress::Egress::new(social::icon_fetch::USER_AGENT)
        .map_err(|e| format!("couldn't set up TLS for link icons: {e}"))?;
    tasks.spawn(social::link_icons::run_periodically(pool.clone(), icons, stopped()));
    tasks.spawn(media::uploads::clean_up_periodically(pool.clone(), objects.clone(), stopped()));
    tasks.spawn(media::uploads::report_storage_periodically(objects.clone(), signals.clone(), stopped()));
    tasks.spawn(media::sizes::consume(pool.clone(), objects, outbox.clone(), stopped()));
    tasks.spawn(media::retention::purge_periodically(pool.clone(), signals, stopped())); // #1227
    tracing::info!(
        "media: link icons, orphaned uploads, the buckets, storage's health, measuring uploads and the daily purge"
    );
    Ok(())
}

/// The mail and push roles' senders: the outboxes going out to people (E61-S08, E46-S01).
fn spawn_senders(
    tasks: &mut tokio::task::JoinSet<()>,
    roles: &Roles,
    pool: &platform::db::PgPool,
    var: impl Fn(&str) -> Option<String> + Copy,
    stopping: &tokio::sync::watch::Receiver<bool>,
) {
    let stopped = || {
        let mut rx = stopping.clone();
        async move {
            let _ = rx.wait_for(|s| *s).await;
        }
    };
    if roles.has(Role::Mail)
        && let Some(sending) = mail(pool, var, stopped())
    {
        tasks.spawn(sending);
    }
    if roles.has(Role::Push)
        && let Some(sending) = push(pool, var, stopped())
    {
        tasks.spawn(sending);
    }
}

/// The mail role's sender (E61-S08), or None (and an error in the log) when the email settings aren't valid (a login
/// without TLS, a login without its password). That doesn't stop the process: mail shares its service with media,
/// which must keep running. The emails wait in the outbox and the status page says they're late.
fn mail(
    pool: &platform::db::PgPool,
    var: impl Fn(&str) -> Option<String>,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Option<impl Future<Output = ()> + Send + 'static> {
    match platform::mail::Mailer::from_vars(&var) {
        Ok(mailer) => {
            tracing::info!(to = %mailer.describe(), "mail: the email outbox");
            Some(notify::email::send_periodically(pool.clone(), mailer, notify::email::Links::from_vars(&var), stop))
        }
        Err(error) => {
            tracing::error!(%error, "mail: the email settings aren't valid, so no email is sent");
            None
        }
    }
}

/// The push role's sender (E46-S01), or None: without `PUSH_VAPID_KEY` push is off (the app hides it, as the public
/// key route says 404), and a key that isn't valid is logged and push stays off, as for mail's settings.
fn push(
    pool: &platform::db::PgPool,
    var: impl Fn(&str) -> Option<String>,
    stop: impl Future<Output = ()> + Send + 'static,
) -> Option<impl Future<Output = ()> + Send + 'static> {
    let vapid = match notify::webpush::Vapid::from_vars(&var) {
        Ok(Some(vapid)) => vapid,
        Ok(None) => {
            tracing::info!("push: no PUSH_VAPID_KEY, so push is off");
            return None;
        }
        Err(error) => {
            tracing::error!(%error, "push: the VAPID key isn't valid, so no push is sent");
            return None;
        }
    };
    match notify::push::Sender::http() {
        Ok(sender) => {
            tracing::info!("push: the push outbox");
            Some(notify::push::send_periodically(pool.clone(), sender, vapid, stop))
        }
        Err(error) => {
            tracing::error!(%error, "push: couldn't set up TLS, so no push is sent");
            None
        }
    }
}

/// Docker stops a container with SIGTERM; Ctrl-C for a local run.
async fn shutdown() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { () = ctrl_c => {}, () = term => {} }
}
