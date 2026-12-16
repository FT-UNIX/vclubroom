//! #1226: Delete account against a real database and Redis (Java's `AccountDeletionIntegrationTests` for the row; the
//! other areas' clean-up is the server's handler). Skipped without `TEST_DATABASE_URL` and `TEST_REDIS_URL`.

use identity::account_deletion::{self, ACCOUNT_DELETED, Error, PLACEHOLDER, Refusal, Request};
use identity::revocation::keys;
use platform::kv::ConnectionManager;
use sqlx::PgPool;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

/// Someone with a 42 link and a password, a Rust session and a block; their Clubroom name.
async fn someone(pool: &PgPool, redis: &ConnectionManager, tag: &str) -> (Uuid, String, i64) {
    let id = identity::test_person(pool, tag, Some("https://img.invalid/x.png")).await;
    let ft_id = i64::from(u32::from_le_bytes(id.as_bytes()[..4].try_into().unwrap()));
    let handle: String = sqlx::query_scalar(
        "UPDATE identity.users SET ft_id = $2, ft_login = $3, password_hash = 'x', email = 'x@example.invalid'
         WHERE id = $1 RETURNING handle",
    )
    .bind(id)
    .bind(ft_id)
    .bind(format!("{tag}-42"))
    .fetch_one(pool)
    .await
    .unwrap();
    let other = identity::test_person(pool, &format!("{tag}-b"), None).await;
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(id)
        .bind(other)
        .execute(pool)
        .await
        .unwrap();
    let mut r = redis.clone();
    redis::pipe()
        .hset(keys::rust_session(&format!("{tag}-hash")), "v", "1")
        .sadd(keys::rust_index(id), format!("{tag}-hash"))
        .query_async::<()>(&mut r)
        .await
        .unwrap();
    (id, handle, ft_id)
}

async fn refused(
    pool: &PgPool,
    redis: &ConnectionManager,
    admin: Uuid,
    user: Uuid,
    name: Option<&str>,
    reason: Option<&str>,
) -> Refusal {
    let mut tx = pool.begin().await.unwrap();
    let request = Request { confirm_name: name, reason, ticket_number: None };
    match account_deletion::delete(&mut tx, redis, admin, user, request, OffsetDateTime::now_utc()).await {
        Err(Error::Refused(r)) => r,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// A deleted account's row: status, display name, handle, 42 id, password hash, email, avatar.
type UserRow = (String, String, String, Option<i64>, Option<String>, Option<String>, Option<String>);

#[tokio::test]
async fn refusals_come_in_javas_order_and_words() {
    let (Some(redis), Some(pool)) = (platform::testing::redis().await, platform::testing::database().await) else {
        return;
    };
    let admin = identity::test_person(&pool, "deladmin", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(admin)
        .execute(&pool)
        .await
        .unwrap();
    let (rita, handle, _) = someone(&pool, &redis, "delrefused").await;
    assert_eq!(refused(&pool, &redis, admin, Uuid::now_v7(), Some("x"), Some("  ")).await, Refusal::ReasonRequired);
    assert_eq!(refused(&pool, &redis, admin, Uuid::now_v7(), Some("x"), Some("spam")).await, Refusal::UserNotFound);
    assert_eq!(refused(&pool, &redis, admin, admin, Some("x"), Some("spam")).await, Refusal::Yourself);
    let other_admin = identity::test_person(&pool, "deladmin2", None).await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(other_admin)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(refused(&pool, &redis, admin, other_admin, Some("x"), Some("spam")).await, Refusal::Admin);
    let mismatch = refused(&pool, &redis, admin, rita, Some("someone-else"), Some("spam")).await;
    assert_eq!(mismatch, Refusal::ConfirmationMismatch(handle.clone()));
    let p = mismatch.problem();
    assert_eq!((p.status, p.code.as_str()), (400, "CONFIRMATION_MISMATCH"));
    assert_eq!(p.detail.as_deref(), Some(format!("Type {handle} to confirm.").as_str()));
    let p = Refusal::AlreadyDeleted.problem();
    assert_eq!(
        (p.status, p.code.as_str(), p.detail.as_deref()),
        (422, "ACCOUNT_DELETED", Some("This account was deleted."))
    );
}

#[tokio::test]
async fn a_deleted_account_keeps_only_its_placeholder_and_its_name_stays_reserved() {
    let (Some(redis), Some(pool)) = (platform::testing::redis().await, platform::testing::database().await) else {
        return;
    };
    account_deletion::configure(Some("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=")); // 32 bytes of 7
    let admin = identity::test_person(&pool, "deladmin3", None).await;
    let (rita, handle, ft_id) = someone(&pool, &redis, "delrita").await;
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();
    let typed = format!("@{}", handle.to_uppercase());
    let ticket = serde_json::json!(142);
    let deleted = account_deletion::delete(
        &mut tx,
        &redis,
        admin,
        rita,
        Request { confirm_name: Some(&typed), reason: Some(" spam "), ticket_number: Some(&ticket) },
        now,
    )
    .await
    .unwrap();
    assert_eq!((deleted.reason.as_str(), deleted.ticket_number), ("spam", Some(142)));
    tx.commit().await.unwrap();

    let row: UserRow = sqlx::query_as(
        "SELECT status, display_name, handle, ft_id, password_hash, email, avatar_url FROM identity.users WHERE id = $1",
    )
    .bind(rita)
    .fetch_one(&pool)
    .await
    .unwrap();
    let placeholder_name = format!("deleted-{}", rita.simple());
    assert_eq!(row, ("DELETED".into(), PLACEHOLDER.into(), placeholder_name, None, None, None, None));
    let summary = &identity::summaries(&pool, &[rita]).await.unwrap()[&rita];
    assert!(summary.deleted && summary.display_name == PLACEHOLDER);

    let reserved: Vec<String> =
        sqlx::query_scalar("SELECT handle FROM identity.retired_handles WHERE user_id = $1 AND until > now()")
            .bind(rita)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert!(reserved.contains(&handle.to_lowercase()), "{reserved:?}");
    let fingerprint = account_deletion::fingerprint(ft_id).expect("a key");
    let (kept, was_disabled): (Option<String>, bool) =
        sqlx::query_as("SELECT handle, was_disabled FROM identity.erased_accounts WHERE fingerprint = $1")
            .bind(&fingerprint)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((kept, was_disabled), (Some(handle.to_lowercase()), false));
    let blocks: i64 =
        sqlx::query_scalar("SELECT count(*) FROM identity.blocks WHERE blocker_id = $1 OR blocked_id = $1")
            .bind(rita)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(blocks, 0);
    let mut r = redis.clone();
    let sessions: Vec<String> = redis::cmd("SMEMBERS").arg(keys::rust_index(rita)).query_async(&mut r).await.unwrap();
    assert!(sessions.is_empty(), "logged out everywhere");
    let told: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = $1 AND payload ->> 'userId' = $2 AND target = 'rust'",
    )
    .bind(ACCOUNT_DELETED)
    .bind(rita.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(told, 1, "the other areas are told");

    assert_eq!(refused(&pool, &redis, admin, rita, Some("x"), Some("again")).await, Refusal::AlreadyDeleted);

    // A year and a day on, the fingerprint goes, and so does the name's reservation.
    let mut conn = pool.acquire().await.unwrap();
    account_deletion::forget_expired(&mut conn, now + Duration::days(366)).await.unwrap();
    let left: i64 = sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM identity.erased_accounts WHERE fingerprint = $1)
              + (SELECT count(*) FROM identity.retired_handles WHERE user_id = $2)",
    )
    .bind(&fingerprint)
    .bind(rita)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(left, 0);
}

/// The code review (privacy): every push subscription (bound to a session or not) and the calendar feed's link go, and
/// the profile picture's and banner's files go back to the orphan sweep (none stays ATTACHED, so public); a post's
/// file stays with the post. Then the rollback's runbook flips the placeholder to DISABLED and back (the CHECK).
#[tokio::test]
async fn push_feed_and_profile_files_go_and_a_placeholder_survives_the_rollback_flip() {
    let (Some(redis), Some(pool)) = (platform::testing::redis().await, platform::testing::database().await) else {
        return;
    };
    let admin = identity::test_person(&pool, "deladmin4", None).await;
    let (rita, handle, _) = someone(&pool, &redis, "delpriv").await;
    for session in [Some("delpriv-session"), None] {
        sqlx::query(
            "INSERT INTO notification.push_subscriptions (id, user_id, endpoint, p256dh, auth, session_hash, created_at)
             VALUES ($1, $2, $3, 'k', 'a', $4, now())",
        )
        .bind(Uuid::now_v7())
        .bind(rita)
        .bind(format!("https://push.invalid/{}", Uuid::now_v7()))
        .bind(session)
        .execute(&pool)
        .await
        .unwrap();
    }
    sqlx::query("INSERT INTO calendar.feed_tokens (user_id, token_hash, created_at) VALUES ($1, $2, now())")
        .bind(rita)
        .bind(format!("{}{}", Uuid::now_v7().simple(), Uuid::now_v7().simple()))
        .execute(&pool)
        .await
        .unwrap();
    let post_file = Uuid::now_v7();
    for (file, purpose) in
        [(Uuid::now_v7(), "PROFILE_PICTURE"), (Uuid::now_v7(), "PROFILE_BANNER"), (post_file, "POST_ATTACHMENT")]
    {
        sqlx::query(
            "INSERT INTO media.media_objects (id, owner_id, purpose, kind, content_type, size_bytes, bucket, storage_key,
                 status, created_at, attached_at)
             VALUES ($1, $2, $3, 'IMAGE', 'image/png', 1, 'b', $4, 'ATTACHED', now(), now())",
        )
        .bind(file)
        .bind(rita)
        .bind(purpose)
        .bind(format!("k/{file}"))
        .execute(&pool)
        .await
        .unwrap();
    }

    let mut tx = pool.begin().await.unwrap();
    let request = Request { confirm_name: Some(&handle), reason: Some("asked by email"), ticket_number: None };
    account_deletion::delete(&mut tx, &redis, admin, rita, request, OffsetDateTime::now_utc()).await.unwrap();
    tx.commit().await.unwrap();

    let count = |sql: &'static str| {
        let pool = pool.clone();
        async move { sqlx::query_scalar::<_, i64>(sql).bind(rita).fetch_one(&pool).await.unwrap() }
    };
    assert_eq!(count("SELECT count(*) FROM notification.push_subscriptions WHERE user_id = $1").await, 0);
    assert_eq!(count("SELECT count(*) FROM calendar.feed_tokens WHERE user_id = $1").await, 0);
    let still_public = "SELECT count(*) FROM media.media_objects WHERE owner_id = $1
                        AND purpose IN ('PROFILE_PICTURE', 'PROFILE_BANNER') AND (status <> 'READY' OR attached_at IS NOT NULL)";
    assert_eq!(count(still_public).await, 0);
    let post_status: String = sqlx::query_scalar("SELECT status FROM media.media_objects WHERE id = $1")
        .bind(post_file)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(post_status, "ATTACHED", "a post's file stays with the post");

    // the rollback's runbook: DELETED -> DISABLED for v1.4.3, and back
    let flip = |sql: &'static str| {
        let pool = pool.clone();
        async move { sqlx::query(sql).bind(rita).execute(&pool).await.unwrap().rows_affected() }
    };
    assert_eq!(flip("UPDATE identity.users SET status = 'DISABLED' WHERE status = 'DELETED' AND id = $1").await, 1);
    let back =
        "UPDATE identity.users SET status = 'DELETED' WHERE status = 'DISABLED' AND deleted_at IS NOT NULL AND id = $1";
    assert_eq!(flip(back).await, 1);
}
