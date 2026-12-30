//! #1806 (C4): confirming an email address and the first admin's account step against a real database, as Java's
//! `EmailConfirmationService` and `AdminSetupService`. Skipped without `TEST_DATABASE_URL`.

use identity::admin_setup::{self, Error as SetupError};
use identity::email_confirmation::{self, Error, Refusal};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn refusal<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("{other:?}"),
    }
}

/// The notices asked of notify for `user` of `kind` (title, body, link).
async fn drafts(conn: &mut PgConnection, user: Uuid, kind: &str) -> Vec<(String, String, String)> {
    sqlx::query_as(
        "SELECT payload->'draft'->>'title', payload->'draft'->>'body', payload->'draft'->>'link' FROM outbox.messages
          WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = $2 AND payload->'recipients' ? $1 ORDER BY id",
    )
    .bind(user.to_string())
    .bind(kind)
    .fetch_all(conn)
    .await
    .unwrap()
}

fn token_of(link: &str) -> String {
    link.strip_prefix("/confirm-email?token=").expect("the confirm page's link").to_owned()
}

#[tokio::test]
async fn a_link_is_sent_previewed_and_confirmed_once() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let ana = identity::test_person(&pool, &format!("ec{tag}"), None).await;
    let address = format!("ana.{tag}@example.org");
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("UPDATE identity.users SET email = $2, email_confirmed_at = NULL WHERE id = $1")
        .bind(ana)
        .bind(&address)
        .execute(&mut *tx)
        .await
        .unwrap();

    email_confirmation::resend(&mut tx, ana, now).await.unwrap();
    let sent = drafts(&mut tx, ana, "EMAIL_CONFIRMATION_LINK").await;
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, "Confirm your email");
    assert!(sent[0].1.starts_with(&format!("Open this link to confirm {address} for your Clubroom account.")));
    let token = token_of(&sent[0].2);

    // a minute between links, as Java's (50 or 51 seconds left: the stored moment is cut to the microsecond)
    assert!(matches!(
        refusal(email_confirmation::resend(&mut tx, ana, now + Duration::seconds(10)).await),
        Refusal::TooSoon(50 | 51)
    ));

    // the page asks first: nothing is used, twice
    for _ in 0..2 {
        let seen = email_confirmation::preview(&mut tx, Some(&token), now).await.unwrap();
        assert_eq!(seen.email, "a•••@example.org");
    }
    assert_eq!(refusal(email_confirmation::preview(&mut tx, Some("nope"), now).await), Refusal::NotFound);
    assert_eq!(refusal(email_confirmation::preview(&mut tx, None, now).await), Refusal::NotFound);
    assert_eq!(
        refusal(email_confirmation::preview(&mut tx, Some(&token), now + email_confirmation::VALID).await),
        Refusal::Expired
    );

    // the button confirms, once
    assert_eq!(email_confirmation::confirm(&mut tx, Some(&token), now).await.unwrap(), address);
    let confirmed: Option<OffsetDateTime> =
        sqlx::query_scalar("SELECT email_confirmed_at FROM identity.users WHERE id = $1")
            .bind(ana)
            .fetch_one(&mut *tx)
            .await
            .unwrap();
    assert!(confirmed.is_some());
    assert_eq!(refusal(email_confirmation::confirm(&mut tx, Some(&token), now).await), Refusal::Used);

    // a newer link replaces the older one
    email_confirmation::resend(&mut tx, ana, now + Duration::minutes(2)).await.unwrap();
    email_confirmation::resend(&mut tx, ana, now + Duration::minutes(4)).await.unwrap();
    let links = drafts(&mut tx, ana, "EMAIL_CONFIRMATION_LINK").await;
    let older = token_of(&links[links.len() - 2].2);
    assert_eq!(
        refusal(email_confirmation::confirm(&mut tx, Some(&older), now + Duration::minutes(5)).await),
        Refusal::Replaced
    );
    // at most 3 a day for an address (3 so far: the 4th doesn't go)
    assert_eq!(refusal(email_confirmation::resend(&mut tx, ana, now + Duration::minutes(6)).await), Refusal::Limit);
    // and 5 a day for an account: another address gets the 4th and 5th, never a 6th
    sqlx::query("UPDATE identity.users SET email = $2, email_confirmed_at = NULL WHERE id = $1")
        .bind(ana)
        .bind(format!("ana.other.{tag}@example.org"))
        .execute(&mut *tx)
        .await
        .unwrap();
    email_confirmation::resend(&mut tx, ana, now + Duration::minutes(8)).await.unwrap();
    email_confirmation::resend(&mut tx, ana, now + Duration::minutes(10)).await.unwrap();
    assert_eq!(refusal(email_confirmation::resend(&mut tx, ana, now + Duration::minutes(12)).await), Refusal::Limit);
    tx.rollback().await.unwrap();
}

/// AE-2: a confirmed address of someone else's is never refused: its owner hears of it, the link never confirms, and
/// the answer is the same as for a link sent.
#[tokio::test]
async fn someone_else_s_address_tells_its_owner_and_never_confirms() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let (bo, eve) = (
        identity::test_person(&pool, &format!("eb{tag}"), None).await,
        identity::test_person(&pool, &format!("ee{tag}"), None).await,
    );
    let address = format!("bo.{tag}@example.org");
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("UPDATE identity.users SET email = $2, email_confirmed_at = $3 WHERE id = $1")
        .bind(bo)
        .bind(&address)
        .bind(now)
        .execute(&mut *tx)
        .await
        .unwrap();
    email_confirmation::send(&mut tx, eve, &address.to_uppercase(), now).await.unwrap();
    assert!(drafts(&mut tx, eve, "EMAIL_CONFIRMATION_LINK").await.is_empty(), "no link to confirm with");
    let told = drafts(&mut tx, bo, "EMAIL_ADDRESS_IN_USE").await;
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].0, "Someone tried to use your email address");
    let used: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM identity.email_confirmations WHERE user_id = $1 AND used_at IS NOT NULL",
    )
    .bind(eve)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(used, 1, "a row all the same, used at once: it counts toward the limits");
    let missing = identity::test_person(&pool, &format!("em{tag}"), None).await;
    sqlx::query("UPDATE identity.users SET email = NULL WHERE id = $1").bind(missing).execute(&mut *tx).await.unwrap();
    assert_eq!(refusal(email_confirmation::resend(&mut tx, missing, now).await), Refusal::EmailMissing);
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn the_first_admin_s_account_step_saves_all_three_at_once() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let first = identity::test_person(&pool, &format!("fa{tag}"), None).await;
    let now = OffsetDateTime::now_utc();
    let mut tx = pool.begin().await.unwrap();

    let done = admin_setup::save_account(&mut tx, first, Some("Ana"), Some("a@b.c"), Some("long enough 1"), now).await;
    assert!(matches!(done, Err(SetupError::Done)), "not in the account step");
    sqlx::query("UPDATE identity.users SET admin_setup = 'ACCOUNT', platform_role = 'ADMIN' WHERE id = $1")
        .bind(first)
        .execute(&mut *tx)
        .await
        .unwrap();

    let bad = admin_setup::save_account(&mut tx, first, Some("  "), Some("not an email"), Some("short"), now).await;
    let Err(SetupError::Fields(fields)) = bad else { panic!("{bad:?}") };
    let codes: Vec<(&str, &str)> = fields.iter().map(|f| (f.field, f.code)).collect();
    assert_eq!(
        codes,
        [("displayName", "NAME_BLANK"), ("email", "EMAIL_INVALID"), ("newPassword", "PASSWORD_TOO_SHORT")]
    );
    let long =
        admin_setup::save_account(&mut tx, first, Some(&"n".repeat(101)), Some("a@b.c"), Some(&"p".repeat(73)), now)
            .await;
    let Err(SetupError::Fields(fields)) = long else { panic!("{long:?}") };
    let codes: Vec<&str> = fields.iter().map(|f| f.code).collect();
    assert_eq!(codes, ["NAME_TOO_LONG", "PASSWORD_TOO_LONG"]);

    let address = format!("first.{tag}@example.org");
    let saved =
        admin_setup::save_account(&mut tx, first, Some(" Ana Admin "), Some(&address), Some("my own password 1"), now)
            .await
            .unwrap();
    let login: String = sqlx::query_scalar("SELECT login FROM identity.users WHERE id = $1")
        .bind(first)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(saved.login, login, "the audit line's label");
    let row: (String, Option<String>, Option<OffsetDateTime>, Option<String>, String, bool) = sqlx::query_as(
        "SELECT display_name, email, email_confirmed_at, admin_setup, password_hash, password_must_change
           FROM identity.users WHERE id = $1",
    )
    .bind(first)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        (row.0.as_str(), row.1.as_deref(), row.2, row.3.as_deref()),
        ("Ana Admin", Some(address.as_str()), None, Some("TWO_FACTOR"))
    );
    assert!(identity::secrets::password_matches("my own password 1", &row.4, false) && !row.5);
    assert_eq!(drafts(&mut tx, first, "EMAIL_CONFIRMATION_LINK").await.len(), 1, "the confirm link goes out");
    let again =
        admin_setup::save_account(&mut tx, first, Some("Ana"), Some(&address), Some("my own password 1"), now).await;
    assert!(matches!(again, Err(SetupError::Done)), "done once");

    // #1841: with a second factor already on, the account step ends the setup
    let second = identity::test_person(&pool, &format!("fb{tag}"), None).await;
    sqlx::query("UPDATE identity.users SET admin_setup = 'ACCOUNT', platform_role = 'ADMIN' WHERE id = $1")
        .bind(second)
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO identity.two_factor (user_id, secret, created_at, confirmed_at) VALUES ($1, '\\x00', $2, $2)",
    )
    .bind(second)
    .bind(now)
    .execute(&mut *tx)
    .await
    .unwrap();
    let second_address = format!("second.{tag}@example.org");
    admin_setup::save_account(&mut tx, second, Some("Bo"), Some(&second_address), Some("my own password 2"), now)
        .await
        .unwrap();
    let setup: Option<String> = sqlx::query_scalar("SELECT admin_setup FROM identity.users WHERE id = $1")
        .bind(second)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(setup, None, "the setup is done");
    tx.rollback().await.unwrap();
}
