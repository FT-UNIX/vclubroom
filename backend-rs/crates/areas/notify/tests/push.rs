//! Push (E46-S01) against a database migrated by Flyway's files (`TEST_DATABASE_URL`; skipped without one).

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use notify::dispatch::{self, Draft, Request};
use notify::preferences::{self, Channels, Choice};
use notify::push::{self, Keys, NewSubscription, Outcome, Refused, Sender, SignedOut, TestRefused};
use notify::webpush::Vapid;
use notify::{Group, Type};
use platform::egress::PushAnswer;
use serde_json::{Value, json};
use sqlx::PgPool;
use time::OffsetDateTime;
use time::macros::datetime;
use uuid::Uuid;

const NOW: OffsetDateTime = datetime!(2026-12-09 10:00 UTC);
/// RFC 8291 appendix A's user agent: we know its private key, so we can read what was sent to it.
const UA_PUBLIC: &str = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const UA_PRIVATE: &str = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";

async fn db() -> Option<PgPool> {
    platform::testing::database().await
}

async fn someone(pool: &PgPool, handle: &str) -> Uuid {
    identity::test_person(pool, handle, None).await
}

fn vapid() -> Vapid {
    let var = |k: &str| {
        (k == "PUSH_VAPID_KEY").then(|| "f4b0f3a0b2c1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5".to_owned())
    };
    Vapid::from_vars(var).unwrap().unwrap()
}

fn subscription(endpoint: &str) -> NewSubscription {
    NewSubscription {
        endpoint: endpoint.to_owned(),
        keys: Keys { p256dh: UA_PUBLIC.to_owned(), auth: AUTH.to_owned() },
    }
}

/// A device for this person at a unique Google endpoint; returns its id and endpoint.
async fn device(pool: &PgPool, who: Uuid, session: Option<&str>) -> (Uuid, String) {
    let endpoint = format!("https://fcm.googleapis.com/fcm/send/{}", Uuid::now_v7());
    let mut c = pool.acquire().await.unwrap();
    let d =
        push::subscribe(&mut c, who, session, &subscription(&endpoint), Some("Firefox"), NOW).await.unwrap().unwrap();
    (d.id, endpoint)
}

fn tell(kind: Type, key: &str, recipients: &[Uuid]) -> Request {
    Request {
        draft: Draft {
            kind,
            title: "Carol commented on your post".into(),
            body: Some("Nice photo!".into()),
            link: Some("/c/chess/posts/1".into()),
            data: json!({"postId": "p1"}),
            dedup_key: key.into(),
        },
        recipients: recipients.to_vec(),
        actor_id: None,
        through_busy: false,
    }
}

/// The payloads queued for a device, oldest first.
async fn queued(pool: &PgPool, device: Uuid) -> Vec<Value> {
    sqlx::query_scalar::<_, Value>(
        "SELECT payload FROM notification.push_deliveries WHERE subscription_id = $1 ORDER BY created_at, id",
    )
    .bind(device)
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Only these devices' rows are claimed: other tests share the table.
async fn send_for(pool: &PgPool, sender: &Sender, devices: &[Uuid], now: OffsetDateTime) -> Vec<Outcome> {
    sqlx::query("UPDATE notification.push_deliveries SET next_attempt_at = next_attempt_at + interval '100 years' WHERE NOT (subscription_id = ANY($1)) AND sent_at IS NULL AND failed_at IS NULL AND next_attempt_at < $2 + interval '1 day'")
        .bind(devices)
        .bind(now)
        .execute(pool)
        .await
        .unwrap();
    push::send_due(pool, sender, &vapid(), now).await.unwrap()
}

#[test]
fn one_rule_for_email_and_push() {
    use dispatch::decide;
    let all = Channels { in_app: true, email: true, push: true };
    let none = Channels { in_app: false, email: false, push: false };
    // Chosen, not Busy: what was chosen.
    assert_eq!(decide(Type::NewComment, all, false, false), all);
    // Busy holds email and push back, never the inbox.
    assert_eq!(decide(Type::NewComment, all, true, false), Channels { in_app: true, email: false, push: false });
    // …unless the sender says it must get through (an event you're going to), or it's support or security.
    assert_eq!(decide(Type::EventCancelled, all, true, true), all);
    assert_eq!(decide(Type::SupportTicketReplied, all, true, false), all);
    // #407: locked but quiet: the bell and email, never a push, even when a push was stored.
    assert_eq!(
        decide(Type::FtLoginHiddenByAdmin, all, true, false),
        Channels { in_app: true, email: true, push: false }
    );
    let quiet = Channels::defaults(Type::ClubroomNameAssigned);
    assert!(!decide(Type::ClubroomNameAssigned, quiet, false, false).push);
    assert!(decide(Type::SignInMethodChanged, all, true, false).push);
    // Locked types push even if push was stored off.
    assert!(Type::TwoFactorReset.locked());
    assert!(decide(Type::TwoFactorReset, Channels { push: false, ..all }, true, false).push);
    // Email-only types never push; messages don't push from rows (#711).
    assert!(!decide(Type::SignInLink, all, false, false).push);
    assert!(!decide(Type::NewDirectMessage, all, false, false).push);
    assert_eq!(decide(Type::NewComment, none, false, false), none);
}

#[tokio::test]
async fn subscriptions_are_checked_moved_and_capped() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "push-sub-ana").await, someone(&pool, "push-sub-rui").await);
    let mut c = pool.acquire().await.unwrap();
    let refused = |r: Result<push::Device, Refused>| r.err();
    let bad_host = subscription("https://example.com/push/1");
    assert_eq!(
        refused(push::subscribe(&mut c, ana, None, &bad_host, None, NOW).await.unwrap()),
        Some(Refused::Endpoint)
    );
    let mut bad_keys = subscription("https://fcm.googleapis.com/fcm/send/bad-keys");
    bad_keys.keys.auth = "c2hvcnQ".into();
    assert_eq!(refused(push::subscribe(&mut c, ana, None, &bad_keys, None, NOW).await.unwrap()), Some(Refused::Keys));

    // Someone else signing in on the same browser takes its subscription.
    let (id, endpoint) = device(&pool, ana, Some("s-ana")).await;
    let moved =
        push::subscribe(&mut c, rui, Some("s-rui"), &subscription(&endpoint), None, NOW).await.unwrap().unwrap();
    assert_eq!(moved.id, id);
    assert_eq!(push::list(&mut c, ana, None).await.unwrap(), vec![]);
    let mine = push::list(&mut c, rui, Some("s-rui")).await.unwrap();
    assert_eq!(mine.len(), 1);
    assert!(mine[0].this_device);
    assert!(!push::list(&mut c, rui, Some("other")).await.unwrap()[0].this_device);

    // Past 20, the oldest go.
    for _ in 0..push::MAX_DEVICES {
        device(&pool, rui, None).await;
    }
    let all = push::list(&mut c, rui, None).await.unwrap();
    assert_eq!(i64::try_from(all.len()).unwrap(), push::MAX_DEVICES);
    assert!(all.iter().all(|d| d.id != id), "the oldest went");

    // Removing someone else's device changes nothing.
    assert!(!push::remove(&mut c, ana, all[0].id).await.unwrap());
    assert!(push::remove(&mut c, rui, all[0].id).await.unwrap());
}

#[tokio::test]
async fn a_notification_queues_a_push_per_device_once() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "push-q-ana").await, someone(&pool, "push-q-rui").await);
    let (phone, _) = device(&pool, ana, None).await;
    let (laptop, _) = device(&pool, ana, None).await;
    let key = format!("push-q-{}", Uuid::now_v7());
    let told = dispatch::handle(&pool, &tell(Type::NewComment, &key, &[ana, rui]), NOW).await.unwrap();
    assert_eq!(told.device_pushes, 2, "two devices of Ana's; Rui has none");
    let payload = &queued(&pool, phone).await[0];
    assert_eq!(payload["title"], "Carol commented on your post");
    assert_eq!(payload["body"], "Nice photo!");
    assert_eq!(payload["tag"], "post:p1");
    assert_eq!(payload["link"], "/c/chess/posts/1");
    assert_eq!(queued(&pool, laptop).await.len(), 1);
    // Delivered again (the outbox's at-least-once): nothing new.
    let again = dispatch::handle(&pool, &tell(Type::NewComment, &key, &[ana]), NOW).await.unwrap();
    assert_eq!(again.device_pushes, 0);
    assert_eq!(queued(&pool, phone).await.len(), 1);

    // Messages wait for #711; email-only types never push.
    let dm = dispatch::handle(&pool, &tell(Type::NewDirectMessage, &format!("{key}-dm"), &[ana]), NOW).await.unwrap();
    assert_eq!(dm.device_pushes, 0);

    // Push turned off for the type: the inbox row stays, no push.
    let mut c = pool.acquire().await.unwrap();
    let off = Choice { kind: Type::NewComment, in_app: true, email: false, push: Some(false) };
    preferences::save(&mut c, ana, &[off]).await.unwrap();
    let quiet = dispatch::handle(&pool, &tell(Type::NewComment, &format!("{key}-off"), &[ana]), NOW).await.unwrap();
    assert_eq!((quiet.inserted, quiet.device_pushes), (1, 0));
}

/// #1482 (the code review): a post renamed while a comment's push still waits: the push, whose title quotes the old
/// post title, never goes; the bell keeps the notice, retitled.
#[tokio::test]
async fn a_retitled_notice_s_waiting_push_never_goes_with_the_old_title() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-retitle-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let key = format!("push-retitle-{}", Uuid::now_v7());
    let mut request = tell(Type::NewComment, &key, &[ana]);
    request.draft.title = "Carol commented on \u{201c}Old secret plan\u{201d} in Chess Club".into();
    assert_eq!(dispatch::handle(&pool, &request, NOW).await.unwrap().device_pushes, 1);
    assert_eq!(queued(&pool, phone).await.len(), 1, "waiting, with the old title");

    let mut c = pool.acquire().await.unwrap();
    let renamed = "Carol commented on \u{201c}Renamed\u{201d} in Chess Club";
    assert_eq!(notify::inbox::retitle(&mut c, &key, renamed).await.unwrap(), 1);
    assert!(queued(&pool, phone).await.is_empty(), "the waiting push is dropped");
    let (sender, memory) = Sender::memory();
    let outcomes = send_for(&pool, &sender, &[phone], NOW).await;
    assert!(outcomes.is_empty(), "{outcomes:?}");
    assert!(memory.lock().unwrap().sent.is_empty(), "nothing reached a lock screen");
    let title: String = sqlx::query_scalar("SELECT title FROM notification.notifications WHERE dedup_key = $1")
        .bind(&key)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(title, renamed, "the bell keeps the notice, retitled");
}

/// #541: a browser moving to another account leaves the last one's waiting pushes behind, and a subscription its
/// browser stopped re-sending goes after 14 days.
#[tokio::test]
async fn a_moved_browser_drops_waiting_pushes_and_stale_ones_are_pruned() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "push-m-ana").await, someone(&pool, "push-m-rui").await);
    let (phone, endpoint) = device(&pool, ana, None).await;
    let key = format!("push-m-{}", Uuid::now_v7());
    dispatch::handle(&pool, &tell(Type::NewComment, &key, &[ana]), NOW).await.unwrap();
    assert_eq!(queued(&pool, phone).await.len(), 1);
    let mut c = pool.acquire().await.unwrap();
    push::subscribe(&mut c, ana, None, &subscription(&endpoint), None, NOW).await.unwrap().unwrap();
    assert_eq!(queued(&pool, phone).await.len(), 1, "the same account re-sending it keeps its pushes");
    let later = NOW + time::Duration::days(20);
    let moved = push::subscribe(&mut c, rui, None, &subscription(&endpoint), None, later).await.unwrap().unwrap();
    assert_eq!(moved.id, phone, "the same row, now Rui's");
    assert!(queued(&pool, phone).await.is_empty(), "Ana's waiting push isn't sent to Rui's browser");

    let (stale, _) = device(&pool, ana, None).await;
    sqlx::query("UPDATE notification.push_subscriptions SET seen_at = $2 WHERE id = $1")
        .bind(stale)
        .bind(later - time::Duration::days(20))
        .execute(&pool)
        .await
        .unwrap();
    let (sender, _) = Sender::memory();
    push::send_due(&pool, &sender, &vapid(), later).await.unwrap(); // #1423: a web device not seen for 14 days goes
    let left = |id: Uuid| {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM notification.push_subscriptions WHERE id = $1")
            .bind(id)
            .fetch_one(&pool)
    };
    assert_eq!(left(stale).await.unwrap(), 0, "not seen for 20 days");
    assert_eq!(left(phone).await.unwrap(), 1, "seen lately (the move re-sent it)");
}

#[tokio::test]
async fn busy_holds_pushes_back_unless_they_must_get_through() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-busy-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    sqlx::query("INSERT INTO social.statuses (user_id, mode) VALUES ($1, 'BUSY')")
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    let key = format!("push-busy-{}", Uuid::now_v7());
    let held = dispatch::handle(&pool, &tell(Type::NewComment, &key, &[ana]), NOW).await.unwrap();
    assert_eq!((held.inserted, held.device_pushes), (1, 0), "in the inbox, not on the phone");
    let mut going = tell(Type::EventCancelled, &format!("{key}-going"), &[ana]);
    going.through_busy = true;
    assert_eq!(dispatch::handle(&pool, &going, NOW).await.unwrap().device_pushes, 1);
    assert_eq!(queued(&pool, phone).await.len(), 1);
}

/// HR-8 (#1422): support notices push Clubroom's own words with the ticket's number, whatever the switch says; the
/// request's own title never reaches a lock screen.
#[tokio::test]
async fn support_pushes_say_their_own_words_whatever_the_switch() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-hr8-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let mut c = pool.acquire().await.unwrap();
    assert!(push::settings(&mut c, ana).await.unwrap().show_message_text, "on: the switch would let any title through");
    let on = |kind| Choice { kind, in_app: true, email: false, push: Some(true) };
    preferences::save(&mut c, ana, &[on(Type::SupportTicketReceived), on(Type::SupportTicketReplied)]).await.unwrap();
    let key = format!("push-hr8-{}", Uuid::now_v7());
    for (i, (kind, title)) in [
        (Type::SupportTicketReceived, "T-7 received: My private trouble"),
        (Type::SupportTicketReplied, "Re: My private trouble"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut request = tell(kind, &format!("{key}-{i}"), &[ana]);
        request.draft.title = title.to_owned();
        request.draft.data = json!({"ticket": "T-7"});
        dispatch::handle(&pool, &request, NOW).await.unwrap();
    }
    // SUPPORT_TICKET_RECEIVED is never pushed (Type::pushable: the bell and email only); the reply is, in our words
    let titles: Vec<Value> = queued(&pool, phone).await.iter().map(|p| p["title"].clone()).collect();
    assert_eq!(titles, [json!("The Clubroom team answered your request T-7")]);
}

/// HR-8 (#598 F2): an answer's and a question's push body is the request's title, never their words (#1148), and
/// nothing with "Show message text in push" off.
#[tokio::test]
async fn support_push_bodies_are_the_request_title() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-f2-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let mut c = pool.acquire().await.unwrap();
    let on = |kind| Choice { kind, in_app: true, email: false, push: Some(true) };
    preferences::save(&mut c, ana, &[on(Type::SupportTicketReplied), on(Type::SupportTicketUpdated)]).await.unwrap();
    let key = format!("push-f2-{}", Uuid::now_v7());
    let send = |kind, n: usize| {
        let mut request = tell(kind, &format!("{key}-{n}"), &[ana]);
        request.draft.body = Some("The team's own words".to_owned());
        request.draft.data = json!({"ticket": "T-8", "requestTitle": "The map is blank"});
        request
    };
    for (n, kind) in [Type::SupportTicketReplied, Type::SupportTicketUpdated].into_iter().enumerate() {
        dispatch::handle(&pool, &send(kind, n), NOW).await.unwrap();
    }
    let bodies: Vec<Value> = queued(&pool, phone).await.iter().map(|p| p["body"].clone()).collect();
    assert_eq!(bodies, [json!("The map is blank"), json!("The map is blank")]);
    push::save_settings(&mut c, ana, push::Settings { show_message_text: false }).await.unwrap();
    for (n, kind) in [Type::SupportTicketReplied, Type::SupportTicketUpdated].into_iter().enumerate() {
        dispatch::handle(&pool, &send(kind, n + 2), NOW).await.unwrap();
    }
    let bodies: Vec<Value> = queued(&pool, phone).await.iter().skip(2).map(|p| p["body"].clone()).collect();
    assert_eq!(bodies, [Value::Null, Value::Null]);
}

#[tokio::test]
async fn message_text_can_stay_off_the_lock_screen() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-text-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let mut c = pool.acquire().await.unwrap();
    assert!(push::settings(&mut c, ana).await.unwrap().show_message_text, "on by default");
    push::save_settings(&mut c, ana, push::Settings { show_message_text: false }).await.unwrap();
    let key = format!("push-text-{}", Uuid::now_v7());
    dispatch::handle(&pool, &tell(Type::NewComment, &key, &[ana]), NOW).await.unwrap();
    let payload = &queued(&pool, phone).await[0];
    assert_eq!(payload["title"], "Someone commented on your post", "content goes, names stay");
    assert_eq!(payload["body"], "Open Clubroom to read it.");

    // #541: not only comments: any body someone wrote stays off; Clubroom's own words (a reminder's when and where) stay
    let on = |kind| Choice { kind, in_app: true, email: false, push: Some(true) };
    let kinds =
        [Type::NewPost, Type::SupportTicketReplied, Type::GoalDueSoon, Type::EventReminder, Type::AccessTokenExpiring];
    preferences::save(&mut c, ana, &kinds.map(on)).await.unwrap();
    for (i, kind) in kinds.into_iter().enumerate() {
        let mut request = tell(kind, &format!("{key}-{i}"), &[ana]);
        if kind == Type::SupportTicketReplied {
            request.draft.data = json!({"ticket": "T-12"});
        }
        dispatch::handle(&pool, &request, NOW).await.unwrap();
    }
    let said: Vec<(Value, Value)> =
        queued(&pool, phone).await.iter().skip(1).map(|p| (p["title"].clone(), p["body"].clone())).collect();
    let hidden = json!("Open Clubroom to read it.");
    assert_eq!(
        said,
        [
            (json!("Someone posted"), hidden.clone()),
            (json!("The Clubroom team answered your request T-12"), Value::Null),
            (json!("A goal item is due today"), hidden), // NT-T6, sent on the day
            (json!("An event starts soon"), Value::Null),
            (json!("Carol commented on your post"), json!("Nice photo!")),
        ]
    );
    assert!(
        !Type::NewPost.body_is_ours() && !Type::ClubArchived.body_is_ours() && !Type::ReportReceived.body_is_ours()
    );
    // content goes, names stay (push.md): notices that only name people keep their body; a goal's title and the
    // email-only links don't
    for kind in [Type::TwoFactorLockouts, Type::AccountMerged, Type::ClubroomNameAssigned, Type::FtLoginShownAgain] {
        assert!(kind.body_is_ours(), "{kind:?}");
    }
    for kind in [Type::GoalDueSoon, Type::PasswordResetLink, Type::SignInLink, Type::EventReminder] {
        assert!(!kind.body_is_ours(), "{kind:?}");
    }

    // A new host is told without the event's title, and with no body
    preferences::save(&mut c, ana, &[on(Type::EventHostChanged)]).await.unwrap();
    dispatch::handle(&pool, &tell(Type::EventHostChanged, &format!("{key}-host"), &[ana]), NOW).await.unwrap();
    let host = queued(&pool, phone).await.pop().unwrap();
    assert_eq!((host["title"].clone(), host["body"].clone()), (json!("You're now hosting an event"), Value::Null));

    // The design lead: a post, event or goal deleted before the push goes sends none, to anyone
    let gone = Uuid::now_v7().to_string();
    let deleted = [
        (Type::NewPost, "postId"),
        (Type::EventReminder, "eventId"),
        (Type::GoalDueSoon, "goalId"),
        (Type::NewComment, "postId"),
    ];
    for (i, (kind, field)) in deleted.into_iter().enumerate() {
        let mut request = tell(kind, &format!("{key}-gone-{i}"), &[ana]);
        request.draft.data = json!({ field: gone });
        assert_eq!(dispatch::handle(&pool, &request, NOW).await.unwrap().device_pushes, 0, "{kind:?}");
    }

    // #1422 never_body: an admin change's reason, a removal's and a help answer's text (NM-4) stay off the lock
    // screen even with message text shown; the bell and email keep them
    push::save_settings(&mut c, ana, push::Settings { show_message_text: true }).await.unwrap();
    let never = [Type::AdminRightsChanged, Type::CommunityContentRemoved, Type::SupportTicketReplied];
    preferences::save(&mut c, ana, &never.map(on)).await.unwrap();
    for (i, kind) in never.into_iter().enumerate() {
        let mut request = tell(kind, &format!("{key}-never-{i}"), &[ana]);
        if kind == Type::SupportTicketReplied {
            request.draft.data = json!({"ticket": "T-13"});
        }
        dispatch::handle(&pool, &request, NOW).await.unwrap();
        let pushed = queued(&pool, phone).await.pop().unwrap();
        assert_eq!(pushed["body"], Value::Null, "{kind:?}");
    }
}

/// The code review on #541: posts and comments are soft-deleted (their rows stay), and a cancelled event's reminder
/// is about nothing; none of them push, whether they went before the push was queued or while it waited.
#[tokio::test]
#[allow(clippy::too_many_lines)] // one story, told in order: the rows it needs, then what each kind does
async fn deleted_posts_and_comments_and_cancelled_events_push_nothing() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-deleted-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let key = format!("push-deleted-{}", Uuid::now_v7());
    let on = |kind| Choice { kind, in_app: true, email: false, push: Some(true) };
    let kinds = [Type::NewPost, Type::NewComment, Type::NewReply, Type::EventReminder, Type::EventCancelled];
    preferences::save(&mut pool.acquire().await.unwrap(), ana, &kinds.map(on)).await.unwrap();
    let (post, comment, event) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    // A real club and space: the push's title names them, and a post whose club is missing counts as gone
    let (club, space) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO club.clubs (id, slug, name, category, tags, status, join_policy, founder_id, current_era, created_at,
                                 updated_at)
         VALUES ($1, $2, 'Chess Club', 'Culture', '{}', 'ACTIVE', 'OPEN', $3, 1, now(), now())",
    )
    .bind(club)
    .bind(format!("c{}", club.simple()))
    .bind(ana)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO space.spaces (id, club_id, name, slug, read_level, read_group_ids, write_level, created_at)
         VALUES ($1, $2, 'Lobby', $3, 'CLUB_MEMBERS', '{}', 'CLUB_MEMBERS', now())",
    )
    .bind(space)
    .bind(club)
    .bind(format!("s{}", space.simple()))
    .execute(&pool)
    .await
    .unwrap();
    // Ana is a member, so the space is hers to read (the send-time check drops pushes about what she can't read)
    sqlx::query("INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at) VALUES ($1, $2, $3, 'ACTIVE', now())")
        .bind(Uuid::now_v7())
        .bind(club)
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, body, status, created_at, last_activity_at)
         VALUES ($1, $2, $3, $4, $5, 1, 'Hello', 'PUBLISHED', $6, $6)",
    )
    .bind(post)
    .bind(Uuid::now_v7())
    .bind(space)
    .bind(club)
    .bind(ana)
    .bind(NOW)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO forum.comments (id, post_id, author_id, body, created_at) VALUES ($1, $2, $3, 'Nice', $4)",
    )
    .bind(comment)
    .bind(post)
    .bind(ana)
    .bind(NOW)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status, created_at,
                                     updated_at)
         VALUES ($1, $2, $3, 1, $4, 'Blitz', $5, $5 + interval '1 hour', 'CANCELLED', $5, $5)",
    )
    .bind(event)
    .bind(club)
    .bind(space)
    .bind(ana)
    .bind(NOW)
    .execute(&pool)
    .await
    .unwrap();
    let request = |kind: Type, data: Value, dedup: String| {
        let mut r = tell(kind, &dedup, &[ana]);
        r.draft.data = data;
        r
    };
    let comment_on = |kind: Type, tag: &str| request(kind, json!({"postId": post}), format!("{tag}:{comment}"));
    let pushes = |r: Request| {
        let pool = pool.clone();
        async move { dispatch::handle(&pool, &r, NOW).await.unwrap().device_pushes }
    };

    // While they're there, they push: queued now, sent later
    assert_eq!(pushes(request(Type::NewPost, json!({"postId": post}), format!("{key}-post"))).await, 1);
    assert_eq!(pushes(comment_on(Type::NewComment, "NEW_COMMENT")).await, 1);
    // A reminder for a cancelled event doesn't; its cancellation does
    let about_event = |kind: Type, tag: &str| request(kind, json!({"eventId": event}), format!("{key}-{tag}"));
    assert_eq!(pushes(about_event(Type::EventReminder, "reminder")).await, 0);
    assert_eq!(pushes(about_event(Type::EventCancelled, "cancelled")).await, 1);

    // The comment deleted, then the post: the waiting pushes go unsent, and new ones aren't queued
    sqlx::query("UPDATE forum.comments SET deleted_at = $2, deleted_by = $3 WHERE id = $1")
        .bind(comment)
        .bind(NOW)
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(pushes(comment_on(Type::NewReply, "NEW_REPLY")).await, 0);
    sqlx::query("UPDATE forum.posts SET status = 'DELETED', deleted_at = $2, deleted_by = $3 WHERE id = $1")
        .bind(post)
        .bind(NOW)
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(pushes(request(Type::NewPost, json!({"postId": post}), format!("{key}-post-again"))).await, 0);
    let (sender, memory) = Sender::memory();
    let outcomes = send_for(&pool, &sender, &[phone], NOW).await;
    assert_eq!(outcomes.iter().filter(|o| **o == Outcome::Dropped).count(), 2, "{outcomes:?}");
    assert_eq!(outcomes.iter().filter(|o| **o == Outcome::Sent).count(), 1, "the cancellation: {outcomes:?}");
    assert_eq!(memory.lock().unwrap().sent.len(), 1);
    assert!(queued(&pool, phone).await.len() <= 1, "dropped pushes are deleted");
}

#[tokio::test]
async fn sent_pushes_are_encrypted_signed_and_counted() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-send-ana").await;
    let (phone, endpoint) = device(&pool, ana, None).await;
    dispatch::handle(&pool, &tell(Type::NewComment, &format!("push-send-{}", Uuid::now_v7()), &[ana]), NOW)
        .await
        .unwrap();
    let (sender, memory) = Sender::memory();
    assert_eq!(send_for(&pool, &sender, &[phone], NOW).await, vec![Outcome::Sent]);
    let (url, headers, body) = memory.lock().unwrap().sent.pop().unwrap();
    assert_eq!(url, endpoint);
    let header = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()).unwrap();
    assert_eq!(header("content-encoding"), "aes128gcm");
    assert_eq!(header("ttl"), "86400");
    assert_eq!(header("urgency"), "normal");
    assert!(header("authorization").starts_with("vapid t="));
    // The device can read it, and the unread count was added at send time.
    let secret = p256::SecretKey::from_slice(&URL_SAFE_NO_PAD.decode(UA_PRIVATE).unwrap()).unwrap();
    let auth: [u8; 16] = URL_SAFE_NO_PAD.decode(AUTH).unwrap().try_into().unwrap();
    let plain: Value = serde_json::from_slice(&web_push_native::decrypt(body, &secret, &auth).unwrap()).unwrap();
    assert_eq!(plain["title"], "Carol commented on your post");
    assert_eq!(plain["unread"], 1);
    let mut c = pool.acquire().await.unwrap();
    assert!(push::list(&mut c, ana, None).await.unwrap()[0].last_used_at.is_some());
    // Nothing is sent twice.
    assert_eq!(send_for(&pool, &sender, &[phone], NOW).await, vec![]);
}

#[tokio::test]
async fn push_services_answers_decide_what_happens() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-answer-ana").await;
    let (gone, gone_url) = device(&pool, ana, None).await;
    let (busy, busy_url) = device(&pool, ana, None).await;
    let (bad, bad_url) = device(&pool, ana, None).await;
    dispatch::handle(&pool, &tell(Type::NewComment, &format!("push-answer-{}", Uuid::now_v7()), &[ana]), NOW)
        .await
        .unwrap();
    let (sender, memory) = Sender::memory();
    {
        let mut m = memory.lock().unwrap();
        m.answers.insert(gone_url, PushAnswer { status: 410, retry_after: None });
        m.answers.insert(busy_url, PushAnswer { status: 429, retry_after: Some(600) });
        m.answers.insert(bad_url, PushAnswer { status: 400, retry_after: None });
    }
    let mut outcomes = send_for(&pool, &sender, &[gone, busy, bad], NOW).await;
    outcomes.sort_by_key(|o| format!("{o:?}"));
    assert_eq!(outcomes, vec![Outcome::Failed, Outcome::Gone, Outcome::Retry]);
    let mut c = pool.acquire().await.unwrap();
    let left: Vec<Uuid> = push::list(&mut c, ana, None).await.unwrap().into_iter().map(|d| d.id).collect();
    assert!(!left.contains(&gone), "unsubscribed: removed");
    let (attempts, next): (i32, OffsetDateTime) =
        sqlx::query_as("SELECT attempts, next_attempt_at FROM notification.push_deliveries WHERE subscription_id = $1")
            .bind(busy)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(attempts, 1);
    assert_eq!(next, NOW + time::Duration::minutes(10), "Retry-After beats the 1-minute wait");
    let failed: Option<OffsetDateTime> =
        sqlx::query_scalar("SELECT failed_at FROM notification.push_deliveries WHERE subscription_id = $1")
            .bind(bad)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(failed, Some(NOW));
    assert!(push::failed_last_hour(&pool, NOW).await.unwrap() >= 1);
}

#[tokio::test]
async fn three_tests_an_hour_to_your_own_devices() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "push-test-ana").await, someone(&pool, "push-test-rui").await);
    let (phone, _) = device(&pool, ana, None).await;
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(push::queue_test(&mut c, rui, phone, NOW).await.unwrap(), Err(TestRefused::NotMine));
    for _ in 0..push::TESTS_PER_HOUR {
        push::queue_test(&mut c, ana, phone, NOW).await.unwrap().unwrap();
    }
    let next = NOW + time::Duration::hours(1); // TP-2: when the oldest test leaves the hour
    assert_eq!(push::queue_test(&mut c, ana, phone, NOW).await.unwrap(), Err(TestRefused::TooMany(next)));
    // Sent tests still count for the hour.
    let (sender, _) = Sender::memory();
    send_for(&pool, &sender, &[phone], NOW).await;
    assert_eq!(push::queue_test(&mut c, ana, phone, NOW).await.unwrap(), Err(TestRefused::TooMany(next)));
    let later = NOW + time::Duration::minutes(61);
    assert_eq!(push::queue_test(&mut c, ana, phone, later).await.unwrap(), Ok(()));
}

/// #1315 (TP-1): a test always arrives: Busy (and per-type choices, which only hold notification rows) never stop it.
#[tokio::test]
async fn a_test_arrives_even_while_busy() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-test-busy").await;
    let (phone, _) = device(&pool, ana, None).await;
    sqlx::query("INSERT INTO social.statuses (user_id, mode) VALUES ($1, 'BUSY')")
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    let mut c = pool.acquire().await.unwrap();
    push::queue_test(&mut c, ana, phone, NOW).await.unwrap().unwrap();
    let (sender, sent) = Sender::memory();
    send_for(&pool, &sender, &[phone], NOW).await;
    assert_eq!(sent.lock().unwrap().sent.len(), 1, "sent while Busy");
}

#[tokio::test]
async fn signing_out_stops_that_browser_s_pushes() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-out-ana").await;
    let (_, _) = device(&pool, ana, Some("one")).await;
    let (two, _) = device(&pool, ana, Some("two")).await;
    let (_, _) = device(&pool, ana, None).await;
    let hash = |s: &str| Some(push::session_hash(s));
    let one = SignedOut { user_id: ana, session_hash: hash("one"), kept_session_hash: None };
    assert_eq!(push::signed_out(&pool, &one).await.unwrap(), 1);
    // A password change: every browser but this one.
    let others = SignedOut { user_id: ana, session_hash: None, kept_session_hash: hash("two") };
    assert_eq!(push::signed_out(&pool, &others).await.unwrap(), 1);
    let mut c = pool.acquire().await.unwrap();
    let left: Vec<Uuid> = push::list(&mut c, ana, None).await.unwrap().into_iter().map(|d| d.id).collect();
    assert_eq!(left, vec![two]);
    let all = SignedOut { user_id: ana, session_hash: None, kept_session_hash: None };
    assert_eq!(push::signed_out(&pool, &all).await.unwrap(), 1);
}

/// #597 C1: a login Rust turned over takes its push devices with it, so the Rust session's logout stops them; a
/// Rust session's id (`rs:<hash>`) is named by that hash.
#[tokio::test]
async fn a_turned_over_login_keeps_its_pushes_under_the_rust_session() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-moved-ana").await;
    let (phone, _) = device(&pool, ana, Some("java-id")).await;
    let (other, _) = device(&pool, ana, Some("other-java-id")).await;
    let rust_hash = "a".repeat(64);
    let moved = push::SessionConverted { user_id: ana, from: push::session_hash("java-id"), to: rust_hash.clone() };
    assert_eq!(push::session_converted(&pool, &moved).await.unwrap(), 1);
    assert_eq!(push::session_hash(&format!("rs:{rust_hash}")), rust_hash, "a Rust session is named by its hash");
    let mut c = pool.acquire().await.unwrap();
    let mine = push::list(&mut c, ana, Some(&format!("rs:{rust_hash}"))).await.unwrap();
    assert!(mine.iter().any(|d| d.id == phone && d.this_device), "{mine:?}");
    let out = SignedOut { user_id: ana, session_hash: Some(rust_hash), kept_session_hash: None };
    assert_eq!(push::signed_out(&pool, &out).await.unwrap(), 1);
    let left: Vec<Uuid> = push::list(&mut c, ana, None).await.unwrap().into_iter().map(|d| d.id).collect();
    assert_eq!(left, vec![other]);
}

/// #1423: a browser not seen for a session's length (its session ended) gets no pushes, and the sender drops it; seen
/// again (the page re-sends its subscription after signing in), it follows the new session.
#[tokio::test]
async fn a_browser_whose_session_ended_gets_no_pushes() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-stale-ana").await;
    let then = NOW - push::STALE_AFTER - time::Duration::hours(1);
    let endpoint = format!("https://fcm.googleapis.com/fcm/send/{}", Uuid::now_v7());
    let mut c = pool.acquire().await.unwrap();
    let old = push::subscribe(&mut c, ana, Some("old"), &subscription(&endpoint), None, NOW).await.unwrap().unwrap();
    // Queued while it was still seen (stale only afterwards, so another test's sender can't drop it first).
    sqlx::query("INSERT INTO notification.push_deliveries (id, subscription_id, payload, next_attempt_at, created_at) VALUES ($1, $2, '{}', $3, $3)")
        .bind(Uuid::now_v7())
        .bind(old.id)
        .bind(NOW)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE notification.push_subscriptions SET seen_at = $2 WHERE id = $1")
        .bind(old.id)
        .bind(then)
        .execute(&pool)
        .await
        .unwrap();
    let (fresh, _) = device(&pool, ana, Some("new")).await;
    dispatch::handle(&pool, &tell(Type::NewComment, &format!("push-stale-{}", Uuid::now_v7()), &[ana]), NOW)
        .await
        .unwrap();
    assert!(queued(&pool, old.id).await.iter().all(|p| p.get("title").is_none()), "nothing new for the stale browser");
    assert_eq!(queued(&pool, fresh).await.len(), 1);

    // What was queued before: the sender deletes the subscription instead of sending.
    let (sender, memory) = Sender::memory();
    send_for(&pool, &sender, &[old.id], NOW).await;
    assert!(memory.lock().unwrap().sent.iter().all(|(url, _, _)| *url != endpoint), "never sent to it");
    let left: Vec<Uuid> = push::list(&mut c, ana, None).await.unwrap().into_iter().map(|d| d.id).collect();
    assert_eq!(left, vec![fresh]);

    // Signed in again: the re-sent subscription is seen now and belongs to the new session.
    let back = push::subscribe(&mut c, ana, Some("newer"), &subscription(&endpoint), None, NOW).await.unwrap().unwrap();
    let mine: Vec<_> = push::list(&mut c, ana, Some("newer")).await.unwrap();
    assert!(mine.iter().any(|d| d.id == back.id && d.this_device));
    dispatch::handle(&pool, &tell(Type::NewComment, &format!("push-stale-{}", Uuid::now_v7()), &[ana]), NOW)
        .await
        .unwrap();
    assert_eq!(queued(&pool, back.id).await.len(), 1);
}

/// #1423: a browser that loads Clubroom on day 13 is seen again, so it still gets pushes past the first 14 days.
#[tokio::test]
async fn a_browser_seen_again_keeps_its_pushes() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-seen-ana").await;
    let endpoint = format!("https://fcm.googleapis.com/fcm/send/{}", Uuid::now_v7());
    let mut c = pool.acquire().await.unwrap();
    let day = time::Duration::days(1);
    let first =
        push::subscribe(&mut c, ana, Some("s"), &subscription(&endpoint), None, NOW - 13 * day).await.unwrap().unwrap();
    let again = push::subscribe(&mut c, ana, Some("s"), &subscription(&endpoint), None, NOW).await.unwrap().unwrap();
    assert_eq!(again.id, first.id, "the same subscription, seen again");
    let later = NOW + 2 * day; // 15 days after the first time
    dispatch::handle(&pool, &tell(Type::NewComment, &format!("push-seen-{}", Uuid::now_v7()), &[ana]), later)
        .await
        .unwrap();
    assert_eq!(queued(&pool, first.id).await.len(), 1);
    let (sender, _) = Sender::memory();
    send_for(&pool, &sender, &[first.id], later).await;
    let left: Vec<Uuid> = push::list(&mut c, ana, None).await.unwrap().into_iter().map(|d| d.id).collect();
    assert_eq!(left, vec![first.id], "not dropped");
}

/// #1423: [`push::STALE_AFTER`] is the session timeout.
#[test]
fn stale_after_is_the_session_timeout() {
    let yml = std::fs::read_to_string(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../backend/src/main/resources/application.yml"
    ))
    .unwrap();
    let session = yml.split("\n  session:\n").nth(1).expect("spring.session");
    let timeout = session.lines().find_map(|l| l.trim().strip_prefix("timeout: ")).expect("spring.session.timeout");
    assert_eq!(timeout, format!("{}d", push::STALE_AFTER.whole_days()));
}

#[tokio::test]
async fn push_choices_store_only_what_differs() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-pref-ana").await;
    let mut c = pool.acquire().await.unwrap();
    let view = |views: &[preferences::View], kind: Type| views.iter().find(|v| v.kind == kind).cloned().unwrap();
    let views = preferences::all_for(&mut c, ana).await.unwrap();
    let comment = view(&views, Type::NewComment);
    assert!(comment.pushable && comment.push && comment.default_push);
    // The email-only types are in the form, never pushable.
    assert!(views.iter().filter(|v| !v.pushable).all(|v| !v.push));
    // An app from before push leaves push out: what was stored stays.
    let off = Choice { kind: Type::NewComment, in_app: true, email: comment.email, push: Some(false) };
    preferences::save(&mut c, ana, &[off]).await.unwrap();
    let old_app = Choice { kind: Type::NewComment, in_app: true, email: comment.email, push: None };
    let views = preferences::save(&mut c, ana, &[old_app]).await.unwrap();
    assert!(!view(&views, Type::NewComment).push);
    // Back to the default: the row goes.
    let back = Choice { kind: Type::NewComment, in_app: true, email: comment.email, push: Some(true) };
    preferences::save(&mut c, ana, &[back]).await.unwrap();
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM notification.preferences WHERE user_id = $1")
        .bind(ana)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);
    // A group's push.
    let views = preferences::save_group(&mut c, ana, Group::Events, None, None, Some(false)).await.unwrap();
    assert!(views.iter().filter(|v| v.group == Group::Events).all(|v| !v.push));
}

/// #1482 (the design lead): a reminder waiting to go for an event its person can no longer see is never sent.
#[tokio::test]
async fn a_reminder_for_an_event_no_longer_mine_is_dropped_at_send_time() {
    let Some(pool) = db().await else { return };
    let (owner, ana) = (someone(&pool, "rem-owner").await, someone(&pool, "rem-ana").await);
    let club = clubs::testing::club(&pool, owner, &[ana]).await;
    let space = clubs::testing::space(&pool, club, "CLUB_MEMBERS", &[]).await;
    let event = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO calendar.events (id, club_id, space_id, era, created_by, title, starts_at, ends_at, status, created_at,
                                      updated_at)
         VALUES ($1, $2, $3, 1, $4, 'Party', now() + interval '1 day', now() + interval '2 days', 'SCHEDULED', now(), now())",
    )
    .bind(event)
    .bind(club)
    .bind(space)
    .bind(owner)
    .execute(&pool)
    .await
    .unwrap();
    let (phone, _) = device(&pool, ana, None).await;
    let mut request = tell(Type::EventReminder, &format!("EVENT_REMINDER:{event}:test"), &[ana]);
    request.draft.data = json!({ "eventId": event });
    request.through_busy = true;
    assert_eq!(dispatch::handle(&pool, &request, NOW).await.unwrap().device_pushes, 1);
    sqlx::query("UPDATE membership.memberships SET status = 'LEFT' WHERE club_id = $1 AND user_id = $2")
        .bind(club)
        .bind(ana)
        .execute(&pool)
        .await
        .unwrap();
    let (sender, _) = Sender::memory();
    let outcomes = send_for(&pool, &sender, &[phone], NOW).await;
    assert_eq!(outcomes, [Outcome::Dropped], "she left: the event isn't hers to see any more");
}

/// NT-7 (#1125): a grouped report notice pushes when it's new; said again in place it sounds at most once per
/// 10 minutes, with the newest words; a new round (a new key) pushes at once. Report pushes are on by default.
#[tokio::test]
async fn a_grouped_notice_said_again_sounds_at_most_once_per_10_minutes() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-group-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let key = format!("REPORT_RECEIVED:POST:{}:{}", Uuid::now_v7(), Uuid::now_v7());
    let said = |title: &str, key: &str| {
        let mut r = tell(Type::ReportReceived, key, &[ana]);
        r.draft.title = title.into();
        r.draft.data = json!({});
        r
    };
    let first = dispatch::handle(&pool, &said("New report in Chess Club", &key), NOW).await.unwrap();
    assert_eq!(first.device_pushes, 1, "on by default, and new");
    let soon = NOW + time::Duration::minutes(5);
    let quiet = dispatch::handle_rewrite(&pool, &said("2 new reports in Chess Club", &key), soon).await.unwrap();
    assert_eq!((quiet.rewritten, quiet.device_pushes), (1, 0), "within 10 minutes: the bell only");
    let later = NOW + time::Duration::minutes(11);
    let rings = dispatch::handle_rewrite(&pool, &said("3 new reports in Chess Club", &key), later).await.unwrap();
    assert_eq!((rings.rewritten, rings.device_pushes), (1, 1), "past 10 minutes: one sound");
    let payloads = queued(&pool, phone).await;
    assert_eq!(payloads.len(), 2);
    assert_eq!(payloads[1]["title"], "3 new reports in Chess Club", "the newest words");
    let again = dispatch::handle_rewrite(&pool, &said("4 new reports in Chess Club", &key), later).await.unwrap();
    assert_eq!(again.device_pushes, 0, "and quiet again");

    let next = format!("{key}-next-round");
    let round = dispatch::handle(&pool, &said("New report in Chess Club", &next), later).await.unwrap();
    assert_eq!(round.device_pushes, 1, "a new round pushes at once");
}

/// #1743: a report nobody acted on for 2 hours pushes to the admins by default; Busy (quiet hours) still holds it back,
/// keeping it in the bell.
#[tokio::test]
async fn a_waiting_report_pushes_to_admins_unless_they_are_busy() {
    let Some(pool) = db().await else { return };
    let (ana, rui) = (someone(&pool, "push-wait-ana").await, someone(&pool, "push-wait-rui").await);
    let (phone, _) = device(&pool, ana, None).await;
    let (laptop, _) = device(&pool, rui, None).await;
    sqlx::query("INSERT INTO social.statuses (user_id, mode) VALUES ($1, 'BUSY')")
        .bind(rui)
        .execute(&pool)
        .await
        .unwrap();
    let key = format!("REPORT_WAITING:POST:{}:{}", Uuid::now_v7(), Uuid::now_v7());
    let mut waiting = tell(Type::ReportWaiting, &key, &[ana, rui]);
    waiting.draft.title = "A report in Chess Club is waiting".into();
    waiting.draft.data = json!({});
    let told = dispatch::handle(&pool, &waiting, NOW).await.unwrap();
    assert_eq!((told.inserted, told.device_pushes), (2, 1), "both in the bell; only Ana's phone");
    assert_eq!(queued(&pool, phone).await[0]["title"], "A report in Chess Club is waiting");
    assert!(queued(&pool, laptop).await.is_empty(), "Busy holds it back");
}

/// #1730: a notice said again quietly never sounds, however long since the last push; and a push still waiting when
/// a notice is said again goes with the newest words (retitled, not dropped: it's the one alert).
#[tokio::test]
async fn a_quiet_rewrite_never_sounds_and_a_waiting_push_takes_the_newest_words() {
    let Some(pool) = db().await else { return };
    let ana = someone(&pool, "push-quiet-ana").await;
    let (phone, _) = device(&pool, ana, None).await;
    let said = |title: &str, key: &str| {
        let mut r = tell(Type::ReportReceived, key, &[ana]);
        r.draft.title = title.into();
        r.draft.body = Some(format!("{title} body"));
        r.draft.data = json!({});
        r
    };
    let key = format!("REPORT_SENT_TO_ADMINS:POST:{}:{}", Uuid::now_v7(), Uuid::now_v7());
    assert_eq!(
        dispatch::handle(&pool, &said("Report from Chess Club needs an admin", &key), NOW).await.unwrap().device_pushes,
        1
    );
    // still waiting (not sent): said again within the window, the waiting push takes the new words
    let soon = NOW + time::Duration::minutes(5);
    let again = dispatch::handle_rewrite(&pool, &said("2 reports in Chess Club", &key), soon).await.unwrap();
    assert_eq!(again.device_pushes, 0);
    let waiting = queued(&pool, phone).await;
    assert_eq!(waiting.len(), 1, "one alert, not two");
    assert_eq!(
        (waiting[0]["title"].as_str(), waiting[0]["body"].as_str()),
        (Some("2 reports in Chess Club"), Some("2 reports in Chess Club body"))
    );
    // past the window, quietly: no new push; the waiting one has the newest words
    let later = NOW + time::Duration::minutes(30);
    let quiet = dispatch::handle_rewrite_quietly(&pool, &said("3 reports in Chess Club", &key), later).await.unwrap();
    assert_eq!((quiet.rewritten, quiet.device_pushes), (1, 0), "said again, no sound");
    let waiting = queued(&pool, phone).await;
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0]["title"], "3 reports in Chess Club");
    // sent pushes keep what they said
    sqlx::query("UPDATE notification.push_deliveries SET sent_at = $2 WHERE subscription_id = $1")
        .bind(phone)
        .bind(later)
        .execute(&pool)
        .await
        .unwrap();
    dispatch::handle_rewrite_quietly(&pool, &said("4 reports in Chess Club", &key), later).await.unwrap();
    assert_eq!(queued(&pool, phone).await[0]["title"], "3 reports in Chess Club", "what went, went");
}
