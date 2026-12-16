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
    let due = now + Duration::hours(6) + Duration::minutes(5);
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
    // #1634: scheduling it queued the feed's row, once
    let logged: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE target = 'rust' AND kind = 'social.activity'
           AND payload->>'targetId' = $1 AND payload->>'kind' = 'SCHEDULED_EVENT'",
    )
    .bind(event.to_string())
    .fetch_one(&w.pool)
    .await
    .unwrap();
    assert_eq!(logged, 1);

    // A cancelled event's reminders go without a word.
    let mut tx = w.pool.begin().await.unwrap();
    events::cancel(&mut tx, &files(), w.owner, event, None, due).await.unwrap();
    tx.commit().await.unwrap();
    assert_eq!(reminders::send_due(&w.pool, now + Duration::hours(30)).await.unwrap(), 0);
}

/// #1257 (R9E): a reminder whose moment passed while nothing ran is skipped (marked sent, no word), not sent late.
#[tokio::test]
async fn a_reminder_missed_during_downtime_is_skipped_not_sent_late() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let event = schedule(&w, "Late night", now + Duration::hours(30), now).await;
    // Back up 20 minutes after the day-before reminder's moment: too late to say "tomorrow" usefully.
    assert_eq!(reminders::send_due(&w.pool, now + Duration::hours(6) + Duration::minutes(20)).await.unwrap(), 0);
    let left: i64 =
        sqlx::query_scalar("SELECT count(*) FROM calendar.event_reminders WHERE event_id = $1 AND sent_at IS NULL")
            .bind(event)
            .fetch_one(&w.pool)
            .await
            .unwrap();
    assert_eq!(left, 1, "the late one is done with; the hour-before one still waits");
    // The hour-before one, on time, goes out.
    assert_eq!(reminders::send_due(&w.pool, now + Duration::hours(29) + Duration::minutes(1)).await.unwrap(), 1);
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

/// Makes `user` (already a member) an owner who joined at `joined`.
async fn make_owner(pool: &PgPool, club: Uuid, user: Uuid, joined: OffsetDateTime) {
    sqlx::query("UPDATE membership.memberships SET joined_at = $3 WHERE club_id = $1 AND user_id = $2")
        .bind(club)
        .bind(user)
        .bind(joined)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO membership.membership_roles (membership_id, role_id)
         SELECT m.id, r.id FROM membership.memberships m, membership.club_roles r
         WHERE m.club_id = $1 AND m.user_id = $2 AND r.club_id = $1 AND r.system_role = 'OWNER'",
    )
    .bind(club)
    .bind(user)
    .execute(pool)
    .await
    .unwrap();
}

async fn disable(pool: &PgPool, user: Uuid) {
    sqlx::query(
        "INSERT INTO membership.disabled_accounts (user_id, disabled_at) VALUES ($1, now()) ON CONFLICT DO NOTHING",
    )
    .bind(user)
    .execute(pool)
    .await
    .unwrap();
}

async fn host_of(pool: &PgPool, event: Uuid) -> Uuid {
    sqlx::query_scalar("SELECT created_by FROM calendar.events WHERE id = $1")
        .bind(event)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn host_notices(pool: &PgPool, event: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = 'notify.requested'
           AND payload->'draft'->>'type' = 'EVENT_HOST_CHANGED' AND payload->'draft'->'data'->>'eventId' = $1",
    )
    .bind(event.to_string())
    .fetch_one(pool)
    .await
    .unwrap()
}

/// #1215 (MO-4): a disabled host's upcoming events go to the longest-standing owner who can still sign in, who is told;
/// past events stay, a replay moves nothing, and a sole owner's events stay put (the club shows as ownerless).
#[tokio::test]
async fn a_disabled_hosts_upcoming_events_go_to_an_active_owner() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let gone_owner = identity::test_person(&w.pool, "gone-owner", None).await;
    let senior = identity::test_person(&w.pool, "senior", None).await;
    for u in [gone_owner, senior] {
        sqlx::query("INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at) VALUES ($1, $2, $3, 'ACTIVE', now())")
            .bind(Uuid::now_v7())
            .bind(w.club)
            .bind(u)
            .execute(&w.pool)
            .await
            .unwrap();
    }
    make_owner(&w.pool, w.club, gone_owner, now - Duration::days(30)).await; // the oldest, but disabled too
    make_owner(&w.pool, w.club, senior, now - Duration::days(20)).await;
    make_owner(&w.pool, w.club, w.member.user, now - Duration::days(10)).await;
    disable(&w.pool, gone_owner).await;

    let upcoming = schedule(&w, "Robot night", now + Duration::days(2), now).await;
    let past = schedule(&w, "Last week", now + Duration::hours(1), now).await;
    disable(&w.pool, w.owner.user).await;
    let later = now + Duration::hours(2); // "Last week" has started by then
    let moved =
        bridge::account_disabled(&w.pool, bridge::AccountDisabled { user_id: w.owner.user }, later).await.unwrap();
    assert_eq!(moved, 1);
    assert_eq!(host_of(&w.pool, upcoming).await, senior);
    assert_eq!(host_of(&w.pool, past).await, w.owner.user);
    assert_eq!(host_notices(&w.pool, upcoming).await, 1);

    let replay =
        bridge::account_disabled(&w.pool, bridge::AccountDisabled { user_id: w.owner.user }, later).await.unwrap();
    assert_eq!(replay, 0);
    assert_eq!(host_notices(&w.pool, upcoming).await, 1);
}

#[tokio::test]
async fn a_sole_owners_events_stay_put() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let event = schedule(&w, "Quiz", now + Duration::days(1), now).await;
    disable(&w.pool, w.owner.user).await;
    let moved =
        bridge::account_disabled(&w.pool, bridge::AccountDisabled { user_id: w.owner.user }, now).await.unwrap();
    assert_eq!(moved, 0);
    assert_eq!(host_of(&w.pool, event).await, w.owner.user);
}

/// #1180 (QS-1): a club's next event shows however far ahead it is, and only to people who can read its space.
#[tokio::test]
async fn the_next_events_show_however_far_ahead() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let september = schedule(&w, "Back to school", now + Duration::days(200), now).await;
    let soon = schedule(&w, "Board games", now + Duration::days(20), now).await;
    schedule(&w, "Last week", now - Duration::days(7), now - Duration::days(30)).await;
    let mut conn = w.pool.acquire().await.unwrap();
    let next = calendars::next(&mut conn, w.member, Some(w.club), false, now, 3).await.unwrap();
    assert_eq!(next.iter().map(|e| e.id).collect::<Vec<_>>(), [soon, september]);
    let one = calendars::next(&mut conn, w.member, None, true, now + Duration::days(21), 1).await.unwrap();
    assert_eq!(one.iter().map(|e| e.id).collect::<Vec<_>>(), [september], "my clubs, after a date");
    let stranger = Actor { user: identity::test_person(&w.pool, "stranger", None).await, admin: false };
    assert!(
        calendars::next(&mut conn, stranger, Some(w.club), false, now, 3).await.unwrap().is_empty(),
        "members only"
    );
}

#[tokio::test]
async fn the_meeting_link_and_who_can_t_go_are_for_those_going_and_the_hosts() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let mut with_link = form("Online jam", now + Duration::days(1), 2);
    with_link.online_url = Some("https://meet.invalid/jam".into());
    let mut tx = w.pool.begin().await.unwrap();
    let event = events::schedule(&mut tx, &files(), w.owner, w.club, w.space, with_link, None, now).await.unwrap().id;
    tx.commit().await.unwrap();
    let feed = feeds::rotate(&w.pool, w.member.user, now).await.unwrap();
    assert_ne!(feed, "");
    let link = Some("https://meet.invalid/jam".to_owned());

    // #1119 (CE-1): a reader who isn't going sees that there is a link, not the link; nor does a Maybe's feed.
    let mut conn = w.pool.acquire().await.unwrap();
    let seen = events::get(&mut conn, &files(), w.member, event, now).await.unwrap();
    assert_eq!((seen.online_url.clone(), seen.has_online_url), (None, true));
    rsvps::answer(&mut conn, w.member, event, Some(Answer::Interested), now).await.unwrap();
    assert_eq!(events::get(&mut conn, &files(), w.member, event, now).await.unwrap().online_url, None);
    let ics = feeds::ics(&mut conn, w.member.user, "https://club.invalid", now).await.unwrap();
    assert!(!ics.contains("meet.invalid"), "{ics}");

    // Going, the link shows everywhere; the host (here also a manager) always sees it.
    rsvps::answer(&mut conn, w.member, event, Some(Answer::Going), now).await.unwrap();
    assert_eq!(events::get(&mut conn, &files(), w.member, event, now).await.unwrap().online_url, link);
    let ics = feeds::ics(&mut conn, w.member.user, "https://club.invalid", now).await.unwrap();
    assert!(ics.contains("LOCATION:https://meet.invalid/jam"), "{ics}");
    assert_eq!(events::get(&mut conn, &files(), w.owner, event, now).await.unwrap().online_url, link);

    // CE-3: who can't go is for the host and managers only.
    rsvps::answer(&mut conn, w.member, event, Some(Answer::NotGoing), now).await.unwrap();
    let all = [Answer::Going, Answer::Interested, Answer::NotGoing];
    assert!(rsvps::attendees(&mut conn, w.member, event, &all).await.unwrap().is_empty());
    let hosts_see = rsvps::attendees(&mut conn, w.owner, event, &all).await.unwrap();
    assert_eq!(
        hosts_see.iter().map(|a| (a.user.id, a.status)).collect::<Vec<_>>(),
        [(w.member.user, Answer::NotGoing)]
    );

    // A host who isn't a manager has the same view while in the club, and loses it on leaving.
    sqlx::query("UPDATE calendar.events SET created_by = $1 WHERE id = $2")
        .bind(w.member.user)
        .bind(event)
        .execute(&mut *conn)
        .await
        .unwrap();
    assert_eq!(events::get(&mut conn, &files(), w.member, event, now).await.unwrap().online_url, link, "the host");
    assert_eq!(rsvps::attendees(&mut conn, w.member, event, &all).await.unwrap().len(), 1, "the host sees can't-go");
    clubs::testing::leave(&w.pool, w.club, w.member.user).await;
    let after = events::get(&mut conn, &files(), w.member, event, now).await.ok().and_then(|e| e.online_url);
    assert_eq!(after, None, "a host who left has no link");
    let after = rsvps::attendees(&mut conn, w.member, event, &all).await.map_or(0, |a| a.len());
    assert_eq!(after, 0, "nor the can't-go list");
}

/// #1334 (VS-1): the attendee list leaves out anyone across a block from the reader, either way; the counts don't move.
#[tokio::test]
async fn attendees_across_a_block_are_left_out_but_still_counted() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let event = schedule(&w, "Go", now + Duration::hours(3), now).await;
    let mut tx = w.pool.begin().await.unwrap();
    rsvps::answer(&mut tx, w.member, event, Some(Answer::Going), now).await.unwrap();
    tx.commit().await.unwrap();
    let mut conn = w.pool.acquire().await.unwrap();
    let going = [Answer::Going];
    assert_eq!(rsvps::attendees(&mut conn, w.owner, event, &going).await.unwrap().len(), 1);

    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(w.member.user)
        .bind(w.owner.user)
        .execute(&w.pool)
        .await
        .unwrap();
    assert!(rsvps::attendees(&mut conn, w.owner, event, &going).await.unwrap().is_empty(), "they blocked me");
    assert_eq!(events::get(&mut conn, &files(), w.owner, event, now).await.unwrap().going, 1, "the count stays");
}

/// #985 (LC-1): leaving says which upcoming events I host, answered or not. #1549 (LM-3): my answers to them aren't
/// among the RSVPs it counts and lists, wherever they fall (a 4th one hosted, past the first 3, isn't counted either).
#[tokio::test]
async fn leaving_lists_the_events_i_host() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let hosted = schedule(&w, "Mine", now + Duration::hours(30), now).await;
    let _unanswered = schedule(&w, "Also mine", now + Duration::hours(50), now).await;
    let mut tx = w.pool.begin().await.unwrap();
    rsvps::answer(&mut tx, w.owner, hosted, Some(Answer::Going), now).await.unwrap();
    rsvps::answer(&mut tx, w.member, hosted, Some(Answer::Going), now).await.unwrap();
    let mine = rsvps::upcoming_in_club(&mut tx, w.owner.user, w.club, now).await.unwrap();
    assert_eq!((mine.count, mine.first.len()), (0, 0), "my own event isn't an RSVP leaving removes");
    assert_eq!(mine.hosted_count, 2, "answered or not");
    assert_eq!(mine.hosted.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["Mine", "Also mine"]);
    let theirs = rsvps::upcoming_in_club(&mut tx, w.member.user, w.club, now).await.unwrap();
    assert_eq!((theirs.count, theirs.first[0].hosting, theirs.hosted_count), (1, false, 0));
    tx.commit().await.unwrap();

    // three of the member's answers, then one to an event they host (the 4th): 3 RSVPs counted, the hosted one apart
    let mut tx = w.pool.begin().await.unwrap();
    for (title, hours) in [("A", 60), ("B", 70)] {
        let other = schedule(&w, title, now + Duration::hours(hours), now).await;
        rsvps::answer(&mut tx, w.member, other, Some(Answer::Interested), now).await.unwrap();
    }
    tx.commit().await.unwrap();
    // hosted by the member (a host handed on, say)
    let theirs_too = schedule(&w, "Their own", now + Duration::hours(80), now).await;
    sqlx::query("UPDATE calendar.events SET created_by = $1 WHERE id = $2")
        .bind(w.member.user)
        .bind(theirs_too)
        .execute(&w.pool)
        .await
        .unwrap();
    let mut tx = w.pool.begin().await.unwrap();
    rsvps::answer(&mut tx, w.member, theirs_too, Some(Answer::Going), now).await.unwrap();
    let four = rsvps::upcoming_in_club(&mut tx, w.member.user, w.club, now).await.unwrap();
    assert_eq!((four.count, four.first.len(), four.hosted_count), (3, 3, 1));
    assert!(four.first.iter().all(|r| !r.hosting && r.event_id != theirs_too));
}

/// #1142: someone blocked from a club can't answer its events or write in it, even where anyone may; taking an answer
/// back stays allowed. A stranger who isn't blocked still can.
#[tokio::test]
async fn someone_blocked_from_the_club_can_t_answer_or_write_there() {
    let Some(w) = world().await else { return };
    let open = clubs::testing::space(&w.pool, w.club, "PUBLIC", &[]).await;
    sqlx::query("UPDATE space.spaces SET write_level = 'PUBLIC' WHERE id = $1")
        .bind(open)
        .execute(&w.pool)
        .await
        .unwrap();
    let now = OffsetDateTime::now_utc();
    let mut tx = w.pool.begin().await.unwrap();
    let event = events::schedule(
        &mut tx,
        &files(),
        w.owner,
        w.club,
        open,
        form("Open day", now + Duration::hours(3), 2),
        None,
        now,
    )
    .await
    .unwrap()
    .id;
    let blocked = Actor { user: identity::test_person(&w.pool, "blocked", None).await, admin: false };
    let stranger = Actor { user: identity::test_person(&w.pool, "stranger", None).await, admin: false };
    rsvps::answer(&mut tx, blocked, event, Some(Answer::Going), now).await.unwrap();
    sqlx::query(
        "INSERT INTO membership.club_blocks (club_id, user_id, blocked_by, blocked_at) VALUES ($1, $2, $3, now())",
    )
    .bind(w.club)
    .bind(blocked.user)
    .bind(w.owner.user)
    .execute(&mut *tx)
    .await
    .unwrap();
    assert_eq!(
        refused(rsvps::answer(&mut tx, blocked, event, Some(Answer::Interested), now).await),
        Refusal::ClubBlocked
    );
    rsvps::answer(&mut tx, blocked, event, None, now).await.unwrap();
    rsvps::answer(&mut tx, stranger, event, Some(Answer::Going), now).await.unwrap();
    let theirs = clubs::spaces::access(&mut tx, open, blocked).await.unwrap().unwrap();
    assert_eq!((theirs.can_read, theirs.can_write), (true, false));
    assert!(clubs::spaces::access(&mut tx, open, stranger).await.unwrap().unwrap().can_write);
}

/// #1549: leaving a club hands that club's upcoming events you host to its longest-standing owner, as a disable does,
/// and only that club's; past ones stay yours.
#[tokio::test]
async fn leaving_hands_your_upcoming_events_to_an_owner() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let senior = identity::test_person(&w.pool, "leave-senior", None).await;
    sqlx::query("INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at) VALUES ($1, $2, $3, 'ACTIVE', now())")
        .bind(Uuid::now_v7())
        .bind(w.club)
        .bind(senior)
        .execute(&w.pool)
        .await
        .unwrap();
    make_owner(&w.pool, w.club, senior, now - Duration::days(20)).await;
    let upcoming = schedule(&w, "Robot night", now + Duration::days(2), now).await;
    let past = schedule(&w, "Last week", now + Duration::hours(1), now).await;
    sqlx::query("UPDATE membership.memberships SET status = 'LEFT' WHERE club_id = $1 AND user_id = $2")
        .bind(w.club)
        .bind(w.owner.user)
        .execute(&w.pool)
        .await
        .unwrap();
    let later = now + Duration::hours(2);
    let left = bridge::MemberLeft { club_id: w.club, user_id: w.owner.user };
    bridge::member_left(&w.pool, left, later).await.unwrap();
    assert_eq!(host_of(&w.pool, upcoming).await, senior);
    assert_eq!(host_of(&w.pool, past).await, w.owner.user);
    assert_eq!(host_notices(&w.pool, upcoming).await, 1);
    bridge::member_left(&w.pool, bridge::MemberLeft { club_id: w.club, user_id: w.owner.user }, later).await.unwrap();
    assert_eq!(host_notices(&w.pool, upcoming).await, 1, "once");
}

/// #1119 (CE-2, HC-5): a club that isn't public (waiting, rejected, later hidden) shows its events to its members and
/// administrators only; to anyone else, even with the link and a public space, they read exactly as missing ones.
#[tokio::test]
async fn a_club_not_to_be_known_keeps_its_events_unknown() {
    let Some(w) = world().await else { return };
    let now = OffsetDateTime::now_utc();
    let open_space = clubs::testing::space(&w.pool, w.club, "PUBLIC", &[]).await;
    let mut tx = w.pool.begin().await.unwrap();
    let event = events::schedule(
        &mut tx,
        &files(),
        w.owner,
        w.club,
        open_space,
        form("Quiet night", now + Duration::hours(30), 2),
        None,
        now,
    )
    .await
    .unwrap()
    .id;
    tx.commit().await.unwrap();
    let outsider = Actor { user: identity::test_person(&w.pool, "hidden-out", None).await, admin: false };
    let mut conn = w.pool.acquire().await.unwrap();
    assert!(events::get(&mut conn, &files(), outsider, event, now).await.is_ok(), "a public club's: readable");

    sqlx::query("UPDATE club.clubs SET status = 'PENDING_APPROVAL' WHERE id = $1")
        .bind(w.club)
        .execute(&w.pool)
        .await
        .unwrap();
    let missing = Uuid::now_v7();
    assert_eq!(refused(events::get(&mut conn, &files(), outsider, missing, now).await), Refusal::EventNotFound);
    assert_eq!(
        refused(events::get(&mut conn, &files(), outsider, event, now).await),
        Refusal::EventNotFound,
        "as a missing one"
    );
    assert_eq!(refused(rsvps::attendees(&mut conn, outsider, event, &[Answer::Going]).await), Refusal::EventNotFound);
    assert_eq!(
        refused(rsvps::answer(&mut conn, outsider, event, Some(Answer::Going), now).await),
        Refusal::EventNotFound
    );
    let from = now - Duration::days(1);
    let listed = calendars::campus(&mut conn, outsider, from, from + Duration::days(7), false).await.unwrap();
    assert!(listed.iter().all(|i| i.id != event), "not in the campus calendar");
    let club = calendars::club(&mut conn, outsider, w.club, from, from + Duration::days(7)).await.unwrap();
    assert!(club.is_empty(), "nor in the club's");

    assert!(events::get(&mut conn, &files(), w.member, event, now).await.is_ok(), "its members still see it");
    let admin = Actor { user: outsider.user, admin: true };
    assert!(events::get(&mut conn, &files(), admin, event, now).await.is_ok(), "and administrators");
    sqlx::query("UPDATE club.clubs SET status = 'ACTIVE' WHERE id = $1").bind(w.club).execute(&w.pool).await.unwrap();
}
