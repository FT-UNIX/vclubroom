//! notify against a database migrated by Flyway's files (`TEST_DATABASE_URL`; skipped without one).

use notify::dispatch::{self, Draft, Request};
use notify::email::{self, Links, MAX_ATTEMPTS, Mark};
use notify::inbox::{self, Cursor};
use notify::preferences::{self, Choice};
use notify::{Group, Type};
use platform::mail::Mailer;
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use time::macros::datetime;
use uuid::Uuid;

const NOW: OffsetDateTime = datetime!(2026-12-09 10:00 UTC);

async fn db() -> Option<PgPool> {
    platform::testing::database().await
}

async fn someone(pool: &PgPool, handle: &str) -> Uuid {
    identity::test_person(pool, handle, None).await
}

fn draft(kind: Type, key: &str) -> Draft {
    Draft {
        kind,
        title: format!("{kind:?}"),
        body: Some("Body".into()),
        link: Some("/c/chess".into()),
        data: json!({"k": "v"}),
        dedup_key: key.into(),
    }
}

fn tell(kind: Type, key: &str, recipients: &[Uuid]) -> Request {
    Request { draft: draft(kind, key), recipients: recipients.to_vec(), actor_id: None, through_busy: false }
}

/// (`in_app`, `email_requested`) of someone's row for a key, if any.
async fn row(pool: &PgPool, who: Uuid, key: &str) -> Option<(bool, bool)> {
    sqlx::query_as::<_, (bool, bool)>(
        "SELECT in_app, email_requested FROM notification.notifications WHERE recipient_id = $1 AND dedup_key = $2",
    )
    .bind(who)
    .bind(key)
    .fetch_optional(pool)
    .await
    .unwrap()
}

async fn pushes(pool: &PgPool, who: Uuid) -> Vec<Value> {
    sqlx::query_scalar::<_, Value>(
        "SELECT payload FROM outbox.messages WHERE kind = $1 AND payload->'audience'->'user'->>'user_id' = $2",
    )
    .bind(platform::realtime::KIND)
    .bind(who.to_string())
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn busy(pool: &PgPool, who: Uuid) {
    sqlx::query("INSERT INTO social.statuses (user_id, mode) VALUES ($1, 'BUSY')")
        .bind(who)
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn defaults_choices_busy_and_blocks_decide_who_hears_and_how() {
    let Some(pool) = db().await else { return };
    let (ana, rui, eva, bea, actor) = (
        someone(&pool, "ana").await,
        someone(&pool, "rui").await,
        someone(&pool, "eva").await,
        someone(&pool, "bea").await,
        someone(&pool, "act").await,
    );
    let mut c = pool.acquire().await.unwrap();
    // Rui muted the type; Eva is Busy; Bea blocked the actor.
    preferences::save(&mut c, rui, &[Choice { kind: Type::ClubApproved, in_app: false, email: false, push: None }])
        .await
        .unwrap();
    busy(&pool, eva).await;
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(bea)
        .bind(actor)
        .execute(&pool)
        .await
        .unwrap();
    let request = Request { actor_id: Some(actor), ..tell(Type::ClubApproved, "K1", &[ana, rui, eva, bea, ana]) };
    let told = dispatch::handle(&pool, &request, NOW).await.unwrap();
    assert_eq!((told.inserted, told.pushed, told.emails), (2, 2, 1));
    assert_eq!(row(&pool, ana, "K1").await, Some((true, true)), "the defaults");
    assert_eq!(row(&pool, rui, "K1").await, None, "muted");
    assert_eq!(row(&pool, eva, "K1").await, Some((true, false)), "Busy: no email meanwhile");
    assert_eq!(row(&pool, bea, "K1").await, None, "blocked the actor");
    let push = &pushes(&pool, ana).await[0];
    assert_eq!(push["type"], "notification.created");
    assert_eq!(push["payload"]["type"], "CLUB_APPROVED");
    assert_eq!(push["payload"]["read"], false);

    // A redelivery inserts and pushes nothing.
    assert_eq!(dispatch::handle(&pool, &request, NOW).await.unwrap().inserted, 0);
    assert_eq!(pushes(&pool, ana).await.len(), 1);

    // Security alerts, locked types and what must get through reach Busy people's email too.
    dispatch::handle(&pool, &tell(Type::TwoFactorLockouts, "K2", &[eva]), NOW).await.unwrap();
    assert_eq!(row(&pool, eva, "K2").await, Some((true, true)));
    let through = Request { through_busy: true, ..tell(Type::EventReminder, "K3", &[eva]) };
    dispatch::handle(&pool, &through, NOW).await.unwrap();
    assert_eq!(row(&pool, eva, "K3").await, Some((true, true)));
    // Locked types ignore a stored choice (one written before the type was locked, say).
    sqlx::query(
        "INSERT INTO notification.preferences (user_id, type, in_app, email) VALUES ($1, 'SIGN_IN_LINK', false, false)",
    )
    .bind(rui)
    .execute(&pool)
    .await
    .unwrap();
    dispatch::handle(&pool, &tell(Type::SignInLink, "K4", &[rui]), NOW).await.unwrap();
    assert_eq!(row(&pool, rui, "K4").await, Some((false, true)), "email only, as its defaults");

    // #1178 (R4D-14, FC-3): an answer to your own request reaches a Busy person's email; a support status update waits.
    dispatch::handle(&pool, &tell(Type::JoinRequestDecided, "K5", &[eva]), NOW).await.unwrap();
    assert_eq!(row(&pool, eva, "K5").await, Some((true, true)), "an answer to my request");
    dispatch::handle(&pool, &tell(Type::SupportTicketReplied, "K6", &[eva]), NOW).await.unwrap();
    assert_eq!(row(&pool, eva, "K6").await, Some((true, true)), "a Help & feedback reply");
    dispatch::handle(&pool, &tell(Type::SupportTicketClosed, "K7", &[eva]), NOW).await.unwrap();
    assert_eq!(row(&pool, eva, "K7").await, Some((true, false)), "a status update waits for the Busy summary");

    // #1178 (R4D-16): a disabled account collects nothing, except the notice that its accounts were merged.
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1").bind(ana).execute(&pool).await.unwrap();
    dispatch::handle(&pool, &tell(Type::ClubApproved, "K8", &[ana]), NOW).await.unwrap();
    assert_eq!(row(&pool, ana, "K8").await, None, "disabled: nothing piles up");
    dispatch::handle(&pool, &tell(Type::AccountMerged, "K9", &[ana]), NOW).await.unwrap();
    assert!(row(&pool, ana, "K9").await.is_some(), "but told about the merge");
}

#[tokio::test]
async fn a_request_is_split_into_rows_of_at_most_500() {
    let Some(pool) = db().await else { return };
    let people: Vec<Uuid> = (0..1001).map(|_| Uuid::now_v7()).collect();
    let mut tx = pool.begin().await.unwrap();
    dispatch::request(&mut tx, &tell(Type::NewPost, "NEW_POST:1", &people)).await.unwrap();
    tx.commit().await.unwrap();
    let sizes: Vec<i32> = sqlx::query_scalar(
        "SELECT jsonb_array_length(payload->'recipients') FROM outbox.messages WHERE kind = $1 ORDER BY 1 DESC",
    )
    .bind(dispatch::REQUESTED)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(sizes, [500, 500, 1]);
    // Java's rows read the same (NotificationHandOffIntegrationTests writes them).
    let java = json!({"draft": {"type": "NEW_POST", "title": "t", "body": null, "link": "/posts/1", "data": {"postId": "1"},
                      "dedupKey": "NEW_POST:1"}, "recipients": [people[0]], "actorId": null, "throughBusy": false});
    let parsed: Request = serde_json::from_value(java).unwrap();
    assert_eq!((parsed.draft.kind, parsed.recipients.len(), parsed.through_busy), (Type::NewPost, 1, false));
}

#[tokio::test]
async fn the_inbox_pages_newest_first_and_marks_only_my_own() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "ana").await, someone(&pool, "rui").await);
    for (i, minutes) in [(1, 3), (2, 2), (3, 1)] {
        dispatch::handle(&pool, &tell(Type::NewPost, &format!("P{i}"), &[ana]), NOW - time::Duration::minutes(minutes))
            .await
            .unwrap();
    }
    // Email only: not in the inbox.
    dispatch::handle(&pool, &tell(Type::PasswordResetLink, "R", &[ana]), NOW).await.unwrap();
    let mut c = pool.acquire().await.unwrap();
    let first = inbox::page(&mut c, ana, false, Cursor::FIRST, 2).await.unwrap();
    assert_eq!(first.items.iter().map(|i| i.title.as_str()).collect::<Vec<_>>(), ["NewPost", "NewPost"]);
    let next = Cursor::decode(first.next_cursor.as_deref().unwrap()).unwrap();
    let second = inbox::page(&mut c, ana, false, next, 2).await.unwrap();
    assert_eq!((second.items.len(), second.next_cursor), (1, None));
    assert_eq!(inbox::unread_count(&mut c, ana).await.unwrap(), 3);

    let newest = first.items[0].id;
    inbox::mark_read(&mut c, rui, newest, NOW).await.unwrap();
    assert_eq!(inbox::unread_count(&mut c, ana).await.unwrap(), 3, "someone else's id changes nothing");
    inbox::mark_read(&mut c, ana, newest, NOW).await.unwrap();
    let unread = inbox::page(&mut c, ana, true, Cursor::FIRST, 10).await.unwrap();
    assert!(unread.items.iter().all(|i| i.id != newest) && unread.items.len() == 2);
    inbox::mark_all_read(&mut c, ana, NOW).await.unwrap();
    assert_eq!(inbox::unread_count(&mut c, ana).await.unwrap(), 0);
}

#[tokio::test]
async fn choices_equal_to_the_defaults_are_not_stored_and_areas_switch_at_once() {
    let Some(pool) = db().await else { return };
    let me = someone(&pool, "ana").await;
    let mut c = pool.acquire().await.unwrap();
    let form = preferences::all_for(&mut c, me).await.unwrap();
    let hidden = Type::ALL.iter().filter(|t| t.locked() || !t.shown_to(false, false)).count();
    assert!(form.iter().all(|v| !v.kind.locked()) && form.len() == Type::ALL.len() - hidden);
    assert!(form.iter().all(|v| v.group != Group::Admin && v.kind != Type::ReportReceived), "#1328: not theirs");
    preferences::save(&mut c, me, &[Choice { kind: Type::NewPost, in_app: true, email: true, push: None }])
        .await
        .unwrap();
    preferences::save(&mut c, me, &[Choice { kind: Type::SignInLink, in_app: true, email: false, push: None }])
        .await
        .unwrap();
    let stored = || {
        sqlx::query_scalar::<_, String>("SELECT type FROM notification.preferences WHERE user_id = $1 ORDER BY 1")
            .bind(me)
    };
    assert_eq!(stored().fetch_all(&pool).await.unwrap(), ["NEW_POST"], "locked types aren't stored");
    preferences::save(&mut c, me, &[Choice { kind: Type::NewPost, in_app: true, email: false, push: None }])
        .await
        .unwrap();
    assert!(stored().fetch_all(&pool).await.unwrap().is_empty(), "back to the defaults: nothing stored");

    let views = preferences::save_group(&mut c, me, Group::Events, None, Some(true), None).await.unwrap();
    let events: Vec<_> = views.iter().filter(|v| v.group == Group::Events).collect();
    assert!(events.iter().all(|v| v.email && v.in_app), "email on, in-app kept");
    assert_eq!(
        stored().fetch_all(&pool).await.unwrap(),
        ["EVENT_SCHEDULED", "EVENT_UPDATED"],
        "the others already email"
    );
}

async fn email_requested(pool: &PgPool, who: Uuid, kind: Type, key: &str) -> Uuid {
    dispatch::handle(pool, &tell(kind, key, &[who]), NOW).await.unwrap();
    sqlx::query_scalar("SELECT id FROM notification.notifications WHERE recipient_id = $1 AND dedup_key = $2")
        .bind(who)
        .bind(key)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn address(pool: &PgPool, who: Uuid) -> String {
    sqlx::query_scalar("SELECT email FROM identity.users WHERE id = $1").bind(who).fetch_one(pool).await.unwrap()
}

#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, sqlx::FromRow, PartialEq, Eq)]
struct EmailState {
    email_requested: bool,
    sent: bool,
    email_attempts: i32,
    refused: bool,
    email_last_error: Option<String>,
    claimed: bool,
}

async fn state(pool: &PgPool, id: Uuid) -> EmailState {
    sqlx::query_as(
        "SELECT email_requested, email_sent_at IS NOT NULL AS sent, email_attempts, email_refused_at IS NOT NULL AS refused,
                email_last_error, email_claimed_until IS NOT NULL AS claimed
         FROM notification.notifications WHERE id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn links() -> Links {
    Links { public_url: "https://club.example".into() }
}

#[tokio::test]
async fn emails_are_sent_and_marked_one_by_one() {
    let Some(pool) = db().await else { return };
    let (ana, closed, merged) = (someone(&pool, "ana").await, someone(&pool, "cls").await, someone(&pool, "mrg").await);
    let sent = email_requested(&pool, ana, Type::ClubApproved, "E1").await;
    let support = email_requested(&pool, ana, Type::SupportTicketReceived, "E2").await;
    // Asked for while still active; the account closes before the email goes (the sender stops asking)
    let nobody = email_requested(&pool, closed, Type::ClubApproved, "E3").await;
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = ANY($1)")
        .bind(vec![closed, merged])
        .execute(&pool)
        .await
        .unwrap();
    let told = email_requested(&pool, merged, Type::AccountMerged, "E4").await;
    // #1070 (LM-5): the disabled person is told that, by email, though they can't log in
    dispatch::handle(&pool, &tell(Type::AccountDisabled, "E6", &[closed]), NOW).await.unwrap();
    assert!(row(&pool, closed, "E6").await.is_some(), "disabled: still told it was");
    // #1178 (R4D-16): a disabled account collects nothing new, but its merge is still told (above)
    dispatch::handle(&pool, &tell(Type::ClubApproved, "E5", &[closed]), NOW).await.unwrap();
    assert!(row(&pool, closed, "E5").await.is_none(), "disabled: nothing collected");
    let (mailer, memory) = Mailer::memory();
    let marks = email::send_due(&pool, &mailer, &links(), NOW).await.unwrap();
    assert_eq!(marks.iter().filter(|m| **m == Mark::Sent).count(), 4, "{marks:?}"); // #1070: the disabled notice too
    assert!(state(&pool, sent).await.sent && !state(&pool, sent).await.claimed);
    assert!(state(&pool, told).await.sent, "a merged account is still told");
    assert!(!state(&pool, nobody).await.email_requested, "a closed account: stop asking");
    assert!(state(&pool, support).await.sent);
    {
        let memory = memory.lock().unwrap();
        assert!(
            memory.sent.iter().any(|e| e.subject == "[Clubroom] SupportTicketReceived"), // HR-8 (#598 F2), AO-5
            "{:?}",
            memory.sent
        );
        assert!(
            memory.sent.iter().any(
                |e| e.subject == "[Clubroom] ClubApproved" && e.text.contains("Open: https://club.example/c/chess")
            )
        );
    }
    assert!(email::send_due(&pool, &mailer, &links(), NOW).await.unwrap().is_empty(), "nothing left");
}

/// #1880 (the code review): an admin's reset of a disabled account still reaches them, in the bell and by email, so
/// disabling, resetting and enabling again leaves a trace.
#[tokio::test]
async fn a_disabled_account_is_told_of_an_admin_s_reset() {
    let Some(pool) = db().await else { return };
    let closed = someone(&pool, "rst").await;
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1")
        .bind(closed)
        .execute(&pool)
        .await
        .unwrap();
    dispatch::handle(&pool, &tell(Type::AdminPasswordReset, "R1", &[closed]), NOW).await.unwrap();
    assert_eq!(row(&pool, closed, "R1").await, Some((true, true)), "in the bell, and by email");
    let kinds: Vec<String> =
        sqlx::query_scalar("SELECT type FROM notification.notifications WHERE recipient_id = $1 AND dedup_key = 'R1'")
            .bind(closed)
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(kinds, ["ADMIN_PASSWORD_RESET"]);
}

/// #1019: a reminder whose event has started, or was cancelled, isn't sent late; one still to come is.
#[tokio::test]
async fn a_reminder_is_not_sent_once_its_event_has_started() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "rem").await;
    let mut rows = Vec::new();
    for (key, starts_in, status) in [
        ("R1", time::Duration::minutes(30), "SCHEDULED"),
        ("R2", -time::Duration::minutes(5), "SCHEDULED"),
        ("R3", time::Duration::minutes(30), "CANCELLED"),
    ] {
        let event = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status,
                                          created_at, updated_at)
             VALUES ($1, $2, $2, 1, $3, 'Chess night', $4, $4 + interval '1 hour', $5, $6, $6)",
        )
        .bind(event)
        .bind(Uuid::now_v7())
        .bind(ana)
        .bind(NOW + starts_in)
        .bind(status)
        .bind(NOW)
        .execute(&pool)
        .await
        .unwrap();
        let id = email_requested(&pool, ana, Type::EventReminder, key).await;
        sqlx::query("UPDATE notification.notifications SET link = $2 WHERE id = $1")
            .bind(id)
            .bind(format!("/events/{event}"))
            .execute(&pool)
            .await
            .unwrap();
        rows.push(id);
    }
    let (mailer, _) = Mailer::memory();
    email::send_due(&pool, &mailer, &links(), NOW).await.unwrap();
    assert!(state(&pool, rows[0]).await.sent, "still to come");
    for (id, why) in [(rows[1], "started"), (rows[2], "cancelled")] {
        let s = state(&pool, id).await;
        assert!(!s.sent && !s.email_requested && !s.claimed, "{why}: {s:?}");
    }
}

#[tokio::test]
async fn a_failing_server_is_tried_8_times_over_about_two_hours() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "ana").await;
    let id = email_requested(&pool, ana, Type::ClubApproved, "F1").await;
    let (mailer, memory) = Mailer::memory();
    memory.lock().unwrap().failing = Some("connecting: timed out".into());
    let mut now = NOW;
    for attempt in 1..=MAX_ATTEMPTS {
        assert_eq!(email::send_due(&pool, &mailer, &links(), now).await.unwrap(), [Mark::Failed], "attempt {attempt}");
        let s = state(&pool, id).await;
        assert_eq!(
            (s.email_attempts, s.claimed, s.email_last_error.as_deref()),
            (attempt, false, Some("connecting: timed out"))
        );
        // Not before its wait is over.
        assert!(email::send_due(&pool, &mailer, &links(), now).await.unwrap().is_empty(), "not before its wait");
        now += email::wait_after(attempt);
    }
    assert!(
        email::send_due(&pool, &mailer, &links(), now + time::Duration::days(1)).await.unwrap().is_empty(),
        "given up"
    );
    assert_eq!(now - NOW, time::Duration::minutes(123 + 60), "the waits, plus the one after the last try");
}

#[tokio::test]
async fn a_refused_address_stops_unless_the_server_refuses_nearly_everyone() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "ana").await;
    let (mailer, memory) = Mailer::memory();
    let refused = address(&pool, ana).await;
    memory.lock().unwrap().refuse.insert(refused);
    let id = email_requested(&pool, ana, Type::ClubApproved, "R1").await;
    assert_eq!(email::send_due(&pool, &mailer, &links(), NOW).await.unwrap(), [Mark::Stopped]);
    let s = state(&pool, id).await;
    assert!(!s.email_requested && s.refused && s.email_attempts == 0, "{s:?}");
    assert_eq!(s.email_last_error.as_deref(), Some("RCPT TO: the server answered 550"));

    // Now the "server" refuses everyone: after 5 refusals in the hour, a refusal is a failed attempt instead.
    let people: Vec<Uuid> = people(&pool, 5).await;
    for (i, p) in people.iter().enumerate() {
        let refused = address(&pool, *p).await;
        memory.lock().unwrap().refuse.insert(refused);
        email_requested(&pool, *p, Type::ClubApproved, &format!("R{}", i + 2)).await;
    }
    let marks = email::send_due(&pool, &mailer, &links(), OffsetDateTime::now_utc()).await.unwrap();
    assert_eq!(marks, vec![Mark::Stopped; 5], "1 of 1 refused in the hour isn't enough yet");
    let last = someone(&pool, "lst").await;
    let refused = address(&pool, last).await;
    memory.lock().unwrap().refuse.insert(refused);
    let kept = email_requested(&pool, last, Type::ClubApproved, "R9").await;
    assert_eq!(email::send_due(&pool, &mailer, &links(), OffsetDateTime::now_utc()).await.unwrap(), [Mark::Failed]);
    let s = state(&pool, kept).await;
    assert!(s.email_requested && s.refused && s.email_attempts == 1, "kept for another try: {s:?}");
}

async fn people(pool: &PgPool, n: usize) -> Vec<Uuid> {
    let mut out = Vec::new();
    for i in 0..n {
        out.push(someone(pool, &format!("p{i}")).await);
    }
    out
}

#[tokio::test]
async fn a_claimed_email_waits_for_its_lease() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "ana").await;
    let id = email_requested(&pool, ana, Type::ClubApproved, "L1").await;
    // Another sender holds it.
    sqlx::query("UPDATE notification.notifications SET email_claimed_until = $2 WHERE id = $1")
        .bind(id)
        .bind(NOW + time::Duration::minutes(5))
        .execute(&pool)
        .await
        .unwrap();
    let (mailer, _) = Mailer::memory();
    assert!(email::send_due(&pool, &mailer, &links(), NOW).await.unwrap().is_empty(), "held by the other");
    assert_eq!(
        email::send_due(&pool, &mailer, &links(), NOW + time::Duration::minutes(5)).await.unwrap(),
        [Mark::Sent]
    );
}

/// #1328: admins see the Admin rows; people who moderate (here, the Community) see reports to review.
#[tokio::test]
async fn admin_rows_for_admins_and_reports_to_review_for_moderators() {
    let Some(pool) = db().await else { return };
    let eva = someone(&pool, "pref-admin-eva").await;
    sqlx::query("UPDATE identity.users SET platform_role = 'ADMIN' WHERE id = $1")
        .bind(eva)
        .execute(&pool)
        .await
        .unwrap();
    let mo = someone(&pool, "pref-mod-mo").await;
    sqlx::query("INSERT INTO community.moderators (user_id, appointed_by, appointed_at) VALUES ($1, $1, now())")
        .bind(mo)
        .execute(&pool)
        .await
        .unwrap();
    let mut c = pool.acquire().await.unwrap();
    let admin = preferences::all_for(&mut c, eva).await.unwrap();
    assert!(admin.iter().any(|v| v.kind == Type::TwoFactorLockouts && v.group == Group::Admin));
    // F407-2: admins get every report, so the row is theirs too, even with nothing to moderate.
    assert!(admin.iter().any(|v| v.kind == Type::ReportReceived && v.group == Group::Moderation));
    let moderator = preferences::all_for(&mut c, mo).await.unwrap();
    assert!(moderator.iter().any(|v| v.kind == Type::ReportReceived && v.group == Group::Moderation));
    assert!(moderator.iter().all(|v| v.group != Group::Admin));
    // Saving a row that isn't yours is ignored.
    preferences::save(&mut c, mo, &[Choice { kind: Type::TwoFactorLockouts, in_app: false, email: false, push: None }])
        .await
        .unwrap();
    let stored: i64 = sqlx::query_scalar("SELECT count(*) FROM notification.preferences WHERE user_id = $1")
        .bind(mo)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, 0);
}

/// #1543: a login or reset link's token doesn't stay in the inbox row once its email went (or stopped).
#[tokio::test]
async fn a_secret_link_is_cleared_once_its_email_went() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "secret-ana").await;
    let reset = email_requested(&pool, ana, Type::PasswordResetLink, &format!("R-{}", Uuid::now_v7())).await;
    let other = email_requested(&pool, ana, Type::AccessRestored, &format!("A-{}", Uuid::now_v7())).await;
    for id in [reset, other] {
        sqlx::query("UPDATE notification.notifications SET link = '/reset-password?token=abc' WHERE id = $1")
            .bind(id)
            .execute(&pool)
            .await
            .unwrap();
    }
    let (mailer, outbox) = Mailer::memory();
    email::send_due(&pool, &mailer, &links(), NOW).await.unwrap();
    assert!(outbox.lock().unwrap().sent.iter().any(|m| m.text.contains("token=abc")), "the email has it");
    let link = |id: Uuid| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, Option<String>>("SELECT link FROM notification.notifications WHERE id = $1")
                .bind(id)
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    assert_eq!(link(reset).await, None, "the stored row doesn't");
    assert!(link(other).await.is_some(), "other links stay");
}

/// (id, title, body, read, `email_requested`) of someone's row for a key.
async fn said(pool: &PgPool, who: Uuid, key: &str) -> (Uuid, String, Option<String>, bool, bool) {
    sqlx::query_as(
        "SELECT id, title, body, read_at IS NOT NULL, email_requested FROM notification.notifications
         WHERE recipient_id = $1 AND dedup_key = $2",
    )
    .bind(who)
    .bind(key)
    .fetch_one(pool)
    .await
    .unwrap()
}

fn updates(pushed: &[Value]) -> usize {
    pushed.iter().filter(|p| p.to_string().contains("notification.updated")).count()
}

#[tokio::test]
async fn a_notice_is_said_again_under_its_key_and_settled_once_done() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "rwana").await, someone(&pool, "rwrui").await);
    let key = format!("REPORT_RECEIVED:POST:{}", Uuid::now_v7());
    // a type with email on by default, so an email is waiting
    let first = tell(Type::EventHostChanged, &key, &[ana]);
    dispatch::handle(&pool, &first, NOW).await.unwrap();
    let (id, title, ..) = said(&pool, ana, &key).await;
    assert_eq!(title, "EventHostChanged");
    sqlx::query("UPDATE notification.notifications SET read_at = now() WHERE id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();

    // the plain path never says it again
    let mut other = tell(Type::EventHostChanged, &key, &[ana]);
    other.draft.title = "Not this".into();
    assert_eq!(dispatch::handle(&pool, &other, NOW).await.unwrap().inserted, 0);
    assert_eq!(said(&pool, ana, &key).await.1, "EventHostChanged");

    // #1125: said again, unread again, same notice; whoever has none gets it new
    let mut again = tell(Type::EventHostChanged, &key, &[ana, rui]);
    again.draft.title = "3 new reports in Robot Lab".into();
    again.draft.body = Some("3 reports · Spam (2), Harassment (1) · post by Ana Silva".into());
    let told = dispatch::handle_rewrite(&pool, &again, NOW).await.unwrap();
    assert_eq!((told.inserted, told.rewritten), (1, 1));
    let (same, title, body, read, email) = said(&pool, ana, &key).await;
    assert_eq!((same, title.as_str(), read), (id, "3 new reports in Robot Lab", false));
    assert_eq!(body.as_deref(), Some("3 reports · Spam (2), Harassment (1) · post by Ana Silva"));
    assert!(email, "the waiting email goes out with the new words");
    assert_eq!(updates(&pushes(&pool, ana).await), 1);
    assert_eq!(said(&pool, rui, &key).await.1, "3 new reports in Robot Lab");

    // a key shared with another type is never said again
    let mut wrong = tell(Type::NewPost, &key, &[ana]);
    wrong.draft.title = "Wrong type".into();
    assert_eq!(dispatch::handle_rewrite(&pool, &wrong, NOW).await.unwrap().rewritten, 0);
    assert_eq!(said(&pool, ana, &key).await.1, "3 new reports in Robot Lab");

    // settled: read, its own line, and the email that was waiting doesn't go
    let mut conn = pool.acquire().await.unwrap();
    let settled =
        notify::settle::settle(&mut conn, std::slice::from_ref(&key), "Marta Costa already removed this.", NOW)
            .await
            .unwrap();
    drop(conn);
    assert_eq!(settled, 2);
    let (_, _, body, read, email) = said(&pool, ana, &key).await;
    assert_eq!((body.as_deref(), read, email), (Some("Marta Costa already removed this."), true, false));
    assert_eq!(updates(&pushes(&pool, ana).await), 2);
}

/// #1482 (iii): a notice keeps its words only while I can still read where they came from. After leaving the club (or
/// being removed, or the space closing to me) a post's notice reads as a gone one: "A post in {club}", "This post
/// isn't available." (NX-3: one wording for every reason).
#[tokio::test]
async fn a_notice_loses_its_words_when_its_space_is_no_longer_mine() {
    let Some(pool) = db().await else { return };
    let (owner, ana) = (someone(&pool, "inbox-owner").await, someone(&pool, "inbox-ana").await);
    let club = clubs::testing::club(&pool, owner, &[ana]).await;
    let space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    let post = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status, created_at,
                                  last_activity_at)
         VALUES ($1, $2, $3, $4, $5, 1, 'Board minutes', 'secret plans', 'PUBLISHED', now(), now())",
    )
    .bind(post)
    .bind(Uuid::now_v7())
    .bind(space)
    .bind(club)
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    let mut notice = draft(Type::NewPost, &format!("NEW_POST:{post}"));
    notice.title = "Board minutes".into();
    notice.body = Some("secret plans".into());
    notice.data = json!({"clubId": club, "postId": post});
    let request = Request { draft: notice, recipients: vec![ana], actor_id: None, through_busy: false };
    dispatch::handle(&pool, &request, NOW).await.unwrap();
    let mut c = pool.acquire().await.unwrap();
    let shown = |items: &[notify::dispatch::View]| {
        items.iter().find(|i| i.kind == "NEW_POST").map(|i| (i.title.clone(), i.body.clone())).unwrap()
    };
    let page = inbox::page(&mut c, ana, false, Cursor::FIRST, 10).await.unwrap();
    assert_eq!(shown(&page.items), ("Board minutes".to_owned(), Some("secret plans".to_owned())));

    sqlx::query("UPDATE membership.memberships SET status = 'LEFT' WHERE club_id = $1 AND user_id = $2")
        .bind(club)
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(club).fetch_one(&pool).await.unwrap();
    let page = inbox::page(&mut c, ana, false, Cursor::FIRST, 10).await.unwrap();
    assert_eq!(shown(&page.items), (format!("A post in {name}"), Some("This post isn't available.".to_owned())));
}

/// The code review on #1482: every kind whose words come from a space reads neutral once I can't read it: an event's,
/// and a comment's (whose NT-1 title quotes the post); a reply's names no post, so its title stays.
#[tokio::test]
async fn events_and_comments_lose_their_words_too() {
    let Some(pool) = db().await else { return };
    let (owner, ana) = (someone(&pool, "inbox2-owner").await, someone(&pool, "inbox2-ana").await);
    let club = clubs::testing::club(&pool, owner, &[ana]).await;
    let space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    let (post, comment, event) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status, created_at,
                                  last_activity_at)
         VALUES ($1, $2, $3, $4, $5, 1, 'Board minutes', 'x', 'PUBLISHED', now(), now())",
    )
    .bind(post)
    .bind(Uuid::now_v7())
    .bind(space)
    .bind(club)
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO forum.comments (id, post_id, author_id, body, created_at) VALUES ($1, $2, $3, 'yes', now())",
    )
    .bind(comment)
    .bind(post)
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status, created_at,
                                      updated_at)
         VALUES ($1, $2, $3, 1, $4, 'Secret party', now() + interval '1 day', now() + interval '2 days', 'SCHEDULED',
                 now(), now())",
    )
    .bind(event)
    .bind(club)
    .bind(space)
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    for (kind, key, data) in [
        (Type::EventReminder, format!("EVENT_REMINDER:{event}"), json!({"eventId": event})),
        (Type::NewComment, format!("NEW_COMMENT:{comment}"), json!({"postId": post})),
        (Type::NewReply, format!("NEW_REPLY:{comment}"), json!({"postId": post})),
    ] {
        let mut notice = draft(kind, &key);
        notice.title = "Quoting “Board minutes”".into();
        notice.body = Some("secret".into());
        notice.data = data;
        dispatch::handle(
            &pool,
            &Request { draft: notice, recipients: vec![ana], actor_id: None, through_busy: false },
            NOW,
        )
        .await
        .unwrap();
    }
    sqlx::query("UPDATE membership.memberships SET status = 'LEFT' WHERE club_id = $1 AND user_id = $2")
        .bind(club)
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(club).fetch_one(&pool).await.unwrap();
    let mut c = pool.acquire().await.unwrap();
    let page = inbox::page(&mut c, ana, false, Cursor::FIRST, 10).await.unwrap();
    let of =
        |kind: &str| page.items.iter().find(|i| i.kind == kind).map(|i| (i.title.clone(), i.body.clone())).expect(kind);
    assert_eq!(of("EVENT_REMINDER"), (format!("An event in {name}"), Some("This event isn't available.".to_owned())));
    let (title, body) = of("NEW_COMMENT");
    assert!(title.ends_with(&format!(" commented on a post in {name}")) && !title.contains("Board"), "{title}");
    assert_eq!(body.as_deref(), Some("This post isn't available."));
    assert_eq!(
        of("NEW_REPLY"),
        ("Quoting “Board minutes”".to_owned(), None),
        "a reply's title stays, without its words"
    );
}

/// #1482: an email waiting to go is dropped when it no longer makes sense: its post was deleted, its notice was made
/// neutral, or its person turned that email off meanwhile. One with none of that still goes.
#[tokio::test]
async fn an_email_about_something_gone_or_turned_off_is_not_sent() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "gone-ana").await, someone(&pool, "gone-rui").await);
    let club = clubs::testing::club(&pool, ana, &[rui]).await;
    let space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    let mut c = pool.acquire().await.unwrap();
    for who in [ana, rui] {
        preferences::save(&mut c, who, &[Choice { kind: Type::NewPost, in_app: true, email: true, push: None }])
            .await
            .unwrap();
    }
    let post = |status: &'static str| {
        let pool = pool.clone();
        async move {
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status,
                                          created_at, last_activity_at)
                 VALUES ($1, $2, $3, $4, $4, 1, 't', 'b', $5, now(), now())",
            )
            .bind(id)
            .bind(Uuid::now_v7())
            .bind(space)
            .bind(club)
            .bind(status)
            .execute(&pool)
            .await
            .unwrap();
            id
        }
    };
    let notice = |who: Uuid, post: Uuid| {
        let pool = pool.clone();
        async move {
            let key = format!("NEW_POST:{post}");
            let id = email_requested(&pool, who, Type::NewPost, &key).await;
            sqlx::query("UPDATE notification.notifications SET data = $2 WHERE id = $1")
                .bind(id)
                .bind(json!({"postId": post}))
                .execute(&pool)
                .await
                .unwrap();
            id
        }
    };
    let deleted = notice(ana, post("DELETED").await).await;
    let neutral = notice(ana, post("PUBLISHED").await).await;
    sqlx::query("UPDATE notification.notifications SET body = 'This post isn''t available.' WHERE id = $1")
        .bind(neutral)
        .execute(&pool)
        .await
        .unwrap();
    let turned_off = notice(rui, post("PUBLISHED").await).await;
    preferences::save(&mut c, rui, &[Choice { kind: Type::NewPost, in_app: true, email: false, push: None }])
        .await
        .unwrap();
    let fine = notice(ana, post("PUBLISHED").await).await;

    let (mailer, _) = Mailer::memory();
    email::send_due(&pool, &mailer, &links(), NOW).await.unwrap();
    for (id, why) in [(deleted, "deleted"), (neutral, "made neutral"), (turned_off, "turned off")] {
        let s = state(&pool, id).await;
        assert!(!s.sent && !s.email_requested && !s.claimed, "{why}: {s:?}");
    }
    assert!(state(&pool, fine).await.sent, "the rest still goes");
}
