//! The calendar against PostgreSQL (`TEST_DATABASE_URL`; skipped without it), over Java's tables.

use calendar::http::{Answer, Form};
use calendar::{Error, Refusal, bridge, calendars, events, feeds, reminders, rsvps};
use clubs::Actor;
use platform::db::PgPool;
use platform::storage::PublicFiles;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn files() -> PublicFiles {
    PublicFiles::new("https://club.invalid")
}

fn form(title: &str, starts_at: OffsetDateTime, hours: i64) -> Form {
    Form {
        title: title.to_owned(),
        description: None,
        location: None,
        online_url: None,
        starts_at,
        ends_at: starts_at + Duration::hours(hours),
    }
}

struct World {
    pool: PgPool,
    owner: Actor,
    member: Actor,
    club: Uuid,
    space: Uuid,
}

async fn world() -> Option<World> {
    let pool = platform::testing::database().await?;
    let owner = identity::test_person(&pool, "owner", None).await;
    let member = identity::test_person(&pool, "member", None).await;
    let club = clubs::testing::club(&pool, owner, &[member]).await;
    let space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    Some(World {
        pool,
        owner: Actor { user: owner, admin: false },
        member: Actor { user: member, admin: false },
        club,
        space,
    })
}

async fn schedule(w: &World, title: &str, starts_at: OffsetDateTime, now: OffsetDateTime) -> Uuid {
    let mut tx = w.pool.begin().await.unwrap();
    let view = events::schedule(&mut tx, &files(), w.owner, w.club, w.space, form(title, starts_at, 2), None, now)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    view.id
}

fn refused(result: Result<impl std::fmt::Debug, Error>) -> Refusal {
    match result {
        Err(Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

#[tokio::test]
async fn reminders_go_out_once_with_two_backends_claiming() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    // Starting in 30 hours: the day-before reminder is due in 6 hours, the hour-before one in 29.
    let event = schedule(&w, "Board games", now + Duration::hours(30), now).await;
    let planned: i64 =
        sqlx::query_scalar("SELECT count(*) FROM calendar.event_reminders WHERE event_id = $1 AND sent_at IS NULL")
            .bind(event)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert_eq!(planned, 2);

    // Two backends' rounds at once, when the first is due: one sends it, the other finds nothing to claim.
    let due = now + Duration::hours(7);
    let (a, b) = tokio::join!(reminders::send_due(&w.pool, due), reminders::send_due(&w.pool, due));
    assert_eq!(a.unwrap() + b.unwrap(), 1, "exactly one reminder");
    assert_eq!(reminders::send_due(&w.pool, due).await.unwrap(), 0, "sent once, never again");
    let raised: Vec<serde_json::Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE target = 'java' AND kind = $1 AND payload->>'eventId' = $2",
    )
    .bind(bridge::REMINDER_DUE)
    .bind(event.to_string())
    .fetch_all(&w.pool)
    .await
    .unwrap();
    assert_eq!(raised.len(), 1);
    assert_eq!(raised[0]["kind"], "DAY_BEFORE");

    // A cancelled event's reminders go without a word.
    let mut tx = w.pool.begin().await.unwrap();
    events::cancel(&mut tx, &files(), w.owner, event, None, due).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(reminders::send_due(&w.pool, now + Duration::hours(30)).await.unwrap(), 0);
}

#[tokio::test]
async fn answers_count_and_close_when_the_event_ends_or_is_cancelled() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let event = schedule(&w, "Chess", now + Duration::hours(3), now).await;
    let mut tx = w.pool.begin().await.unwrap();
    rsvps::answer(&mut tx, w.member, event, Some(Answer::Going), now).await.unwrap();
    rsvps::answer(&mut tx, w.member, event, Some(Answer::Interested), now).await.unwrap();
    rsvps::answer(&mut tx, w.owner, event, Some(Answer::Going), now).await.unwrap();
    let view = events::get(&mut tx, &files(), w.member, event, now).await.unwrap();
    assert_eq!((view.going, view.interested, view.my_rsvp), (1, 1, Some(Answer::Interested)));
    let after = now + Duration::hours(6);
    assert_eq!(refused(rsvps::answer(&mut tx, w.member, event, None, after).await), Refusal::RsvpClosed);
    tx.commit().await.unwrap();

    let outsider = Actor { user: identity::test_person(&w.pool, "outsider", None).await, admin: false };
    let mut conn = w.pool.acquire().await.unwrap();
    assert_eq!(refused(events::get(&mut conn, &files(), outsider, event, now).await), Refusal::SpaceReadDenied);
    let admin = Actor { user: outsider.user, admin: true };
    assert!(events::get(&mut conn, &files(), admin, event, now).await.is_ok(), "administrators read every space");
    let from = now - Duration::days(1);
    let seen = calendars::campus(&mut conn, outsider, from, from + Duration::days(7), false).await.unwrap();
    assert!(seen.iter().all(|i| i.id != event), "hidden from who can't read the space");
    let mine = calendars::campus(&mut conn, w.member, from, from + Duration::days(7), true).await.unwrap();
    assert_eq!(mine.iter().map(|i| i.id).collect::<Vec<_>>(), [event]);
}

#[tokio::test]
async fn a_group_space_s_events_are_for_its_groups() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    // #1082: someone in the group who isn't in the club stays out.
    let stranger = Actor { user: identity::test_person(&w.pool, "stranger", None).await, admin: false };
    let group = clubs::testing::group(&w.pool, w.club, &[w.owner.user, stranger.user]).await;
    let space = clubs::testing::space(&w.pool, w.club, "GROUPS", &[group]).await;
    let mut tx = w.pool.begin().await.unwrap();
    let event = events::schedule(
        &mut tx,
        &files(),
        w.owner,
        w.club,
        space,
        form("Board", now + Duration::days(2), 1),
        None,
        now,
    )
    .await
    .unwrap()
    .id;
    tx.commit().await.unwrap();
    let mut conn = w.pool.acquire().await.unwrap();
    assert!(events::get(&mut conn, &files(), w.owner, event, now).await.is_ok(), "in the group");
    assert_eq!(refused(events::get(&mut conn, &files(), w.member, event, now).await), Refusal::SpaceReadDenied);
    assert_eq!(refused(events::get(&mut conn, &files(), stranger, event, now).await), Refusal::SpaceReadDenied);
}

#[tokio::test]
async fn an_archived_club_s_future_events_are_cancelled_once() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let future = schedule(&w, "Later", now + Duration::days(3), now).await;
    let archived = bridge::ClubArchived { club_id: w.club };
    let later = now + Duration::minutes(1);
    assert_eq!(bridge::club_archived(&w.pool, archived, later).await.unwrap(), 1);
    assert_eq!(bridge::club_archived(&w.pool, archived, later).await.unwrap(), 0, "a second delivery finds nothing");
    let (status, reason): (String, Option<String>) =
        sqlx::query_as("SELECT status, cancel_reason FROM calendar.events WHERE id = $1")
            .bind(future)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert_eq!((status.as_str(), reason.as_deref()), ("CANCELLED", Some(bridge::ARCHIVED_REASON)));
    let announced: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE target = 'java' AND kind = $1 AND payload->>'eventId' = $2",
    )
    .bind(bridge::CANCELLED)
    .bind(future.to_string())
    .fetch_one(&w.pool)
    .await
    .unwrap();
    assert_eq!(announced, 1);
}

#[tokio::test]
async fn someone_who_leaves_drops_their_upcoming_answers_only() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let upcoming = schedule(&w, "Soon", now + Duration::days(1), now).await;
    let mut tx = w.pool.begin().await.unwrap();
    rsvps::answer(&mut tx, w.member, upcoming, Some(Answer::Going), now).await.unwrap();
    tx.commit().await.unwrap();
    // The answer to an event that has started stays as history.
    let started = schedule(&w, "Started", now + Duration::minutes(1), now).await;
    let mut tx = w.pool.begin().await.unwrap();
    rsvps::answer(&mut tx, w.member, started, Some(Answer::Going), now).await.unwrap();
    tx.commit().await.unwrap();
    let left = bridge::MemberLeft { club_id: w.club, user_id: w.member.user };
    let later = now + Duration::minutes(5);
    bridge::member_left(&w.pool, left, later).await.unwrap();
    bridge::member_left(&w.pool, left, later).await.unwrap();
    let kept: Vec<Uuid> = sqlx::query_scalar("SELECT event_id FROM calendar.rsvps WHERE user_id = $1")
        .bind(w.member.user)
        .fetch_all(&w.pool)
        .await
        .unwrap();
    assert_eq!(kept, [started]);
}

#[tokio::test]
async fn a_feed_opens_with_its_current_secret_only() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    schedule(&w, "Picnic; with friends", now + Duration::days(2), now).await;
    let first = feeds::rotate(&w.pool, w.member.user, now).await.unwrap();
    assert_eq!(first.len(), 43, "32 bytes in base64url");
    assert_eq!(feeds::resolve(&w.pool, &first).await.unwrap(), Some(w.member.user));
    let second = feeds::rotate(&w.pool, w.member.user, now).await.unwrap();
    assert_eq!(feeds::resolve(&w.pool, &first).await.unwrap(), None, "replaced");
    let mut conn = w.pool.acquire().await.unwrap();
    let ics = feeds::ics(&mut conn, w.member.user, "https://club.invalid", now).await.unwrap();
    assert!(ics.starts_with("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n"), "{ics}");
    assert!(ics.contains("SUMMARY:["), "{ics}");
    assert!(ics.contains("Picnic\\; with friends\r\n"), "{ics}");
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1")
        .bind(w.member.user)
        .execute(&w.pool)
        .await
        .unwrap();
    assert_eq!(feeds::resolve(&w.pool, &second).await.unwrap(), None, "a disabled account's feed answers nothing");
    feeds::revoke(&w.pool, w.member.user).await.unwrap();
    assert_eq!(feeds::created_at(&w.pool, w.member.user).await.unwrap(), None);
}
