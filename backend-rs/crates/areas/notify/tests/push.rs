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
            quiet_title: None,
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
    assert_eq!(payload["title"], "Carol commented on your post");
    assert_ne!(payload["body"], "Nice photo!");
}

/// #1422: a post's text follows the switch; a support reply's and a removal notice's never reach the lock screen.
/// #1422: with the switch off, a title quoting someone's words gives way to who did what, and where; support notices
/// always push HR-8's words; with the switch on, the title is the title.
#[tokio::test]
async fn quiet_titles_keep_member_words_off_the_lock_screen() {
    let Some(pool) = db().await else { return };
    let mut c = pool.acquire().await.unwrap();
    let cases = [
        (Type::NewPost, "Ana Silva posted in Robot Lab › Lounge"),
        (Type::EventScheduled, "New event in Robot Lab"),
        (Type::EventReminder, "An event in Robot Lab starts at 18:00 (Lisbon time)"),
        (Type::GoalDueSoon, "A goal item in Robot Lab is due tomorrow"),
        (Type::SupportTicketReceived, "We got your request T-17"),
        (Type::SupportTicketReplied, "The Clubroom team answered your request T-17"),
    ];
    for show in [true, false] {
        let ana = someone(&pool, "push-quiet-title").await;
        let (phone, _) = device(&pool, ana, None).await;
        push::save_settings(&mut c, ana, push::Settings { show_message_text: show }).await.unwrap();
        let on: Vec<Choice> = cases
            .iter()
            .map(|(kind, _)| Choice { kind: *kind, in_app: true, email: false, push: Some(true) })
            .collect();
        preferences::save(&mut c, ana, &on).await.unwrap();
        for (kind, quiet) in cases {
            let mut request = tell(kind, &format!("push-quiet-title-{}", Uuid::now_v7()), &[ana]);
            request.draft.quiet_title = Some(quiet.into());
            dispatch::handle(&pool, &request, NOW).await.unwrap();
        }
        let payloads = queued(&pool, phone).await;
        assert_eq!(payloads.len(), cases.len(), "switch {show}");
        for ((kind, quiet), payload) in cases.iter().zip(&payloads) {
            let support = matches!(kind, Type::SupportTicketReceived | Type::SupportTicketReplied);
            let expected = if show && !support { "Carol commented on your post" } else { quiet };
            assert_eq!(payload["title"], *expected, "{kind:?}, switch {show}");
            if !show && !support {
                assert_eq!(payload["body"], "Open Clubroom to read it.", "{kind:?}");
            }
        }
    }
}

#[tokio::test]
async fn support_replies_and_removals_never_push_their_text() {
    let Some(pool) = db().await else { return };
    let mut c = pool.acquire().await.unwrap();
    for show in [true, false] {
        let ana = someone(&pool, "push-quiet-ana").await;
        let (phone, _) = device(&pool, ana, None).await;
        push::save_settings(&mut c, ana, push::Settings { show_message_text: show }).await.unwrap();
        let post = Choice { kind: Type::NewPost, in_app: true, email: false, push: Some(true) };
        preferences::save(&mut c, ana, &[post]).await.unwrap();
        for kind in
            [Type::SupportTicketReplied, Type::CommunityContentRemoved, Type::NewPost, Type::JoinRequestReceived]
        {
            let key = format!("push-quiet-{}", Uuid::now_v7());
            dispatch::handle(&pool, &tell(kind, &key, &[ana]), NOW).await.unwrap();
        }
        let payloads = queued(&pool, phone).await;
        assert_eq!(payloads.len(), 4, "switch {show}");
        assert_eq!(payloads[0]["body"], Value::Null, "support reply, switch {show}");
        assert_eq!(payloads[1]["body"], Value::Null, "removal, switch {show}");
        assert_eq!(payloads[2]["body"] == "Nice photo!", show, "a post follows the switch");
        assert_eq!(payloads[3]["body"] == "Nice photo!", show, "so does a join request's message");
        if !show {
            assert!(payloads[2..].iter().all(|p| p["body"] == "Open Clubroom to read it."));
        }
        assert!(payloads.iter().all(|p| p["title"] == "Carol commented on your post"));
    }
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
    assert_eq!(push::queue_test(&mut c, ana, phone, NOW).await.unwrap(), Err(TestRefused::TooMany));
    // Sent tests still count for the hour.
    let (sender, _) = Sender::memory();
    send_for(&pool, &sender, &[phone], NOW).await;
    assert_eq!(push::queue_test(&mut c, ana, phone, NOW).await.unwrap(), Err(TestRefused::TooMany));
    let later = NOW + time::Duration::minutes(61);
    assert_eq!(push::queue_test(&mut c, ana, phone, later).await.unwrap(), Ok(()));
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
