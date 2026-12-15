//! Friends, follows, blocks, looks, sharing and the feed against a real database (#1320): Java's `Friend*`, `Follow*`,
//! `Block*`, `ProfileLook*` and `Feed*` integration tests, behaviour for behaviour. Skipped without
//! `TEST_DATABASE_URL`.

use platform::db::PgPool;
use platform::storage::PublicFiles;
use serde_json::Value;
use social::{Error, blocks, feed, follows, friends, look, sharing};
use time::OffsetDateTime;
use uuid::Uuid;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn code<T: std::fmt::Debug>(r: Result<T, Error>) -> String {
    match r {
        Err(Error::Refused(p)) => p.code,
        other => panic!("not a refusal: {other:?}"),
    }
}

async fn people(pool: &PgPool, tag: &str, n: usize) -> Vec<Uuid> {
    let mut out = Vec::new();
    for i in 0..n {
        out.push(identity::test_person(pool, &format!("{tag}{i}"), None).await);
    }
    out
}

/// The friend notices asked for, oldest first: (type, recipient, title).
async fn notices(pool: &PgPool, about: Uuid) -> Vec<(String, Uuid, String)> {
    let rows: Vec<Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested'
           AND (payload->'recipients'->>0 = $1 OR payload->>'actorId' = $1) ORDER BY id",
    )
    .bind(about.to_string())
    .fetch_all(pool)
    .await
    .unwrap();
    rows.iter()
        .map(|r| {
            let to = r["recipients"][0].as_str().and_then(|s| Uuid::parse_str(s).ok()).unwrap();
            (r["draft"]["type"].as_str().unwrap().to_owned(), to, r["draft"]["title"].as_str().unwrap().to_owned())
        })
        .collect()
}

#[tokio::test]
async fn friend_requests_go_both_ways_silently_where_java_is_silent() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "fr", 4).await;
    let (ana, rui, eva, cy) = (p[0], p[1], p[2], p[3]);
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(code(friends::send(&mut c, ana, ana, now()).await), "CANNOT_FRIEND_YOURSELF");
    assert_eq!(code(friends::send(&mut c, ana, Uuid::now_v7(), now()).await), "USER_NOT_FOUND");

    let asked = friends::send(&mut c, ana, rui, now()).await.unwrap();
    assert_eq!(asked.status, "REQUESTED");
    assert_eq!(friends::send(&mut c, ana, rui, now()).await.unwrap(), asked, "asking again changes nothing");
    assert_eq!(friends::friendship(&mut c, rui, ana).await.unwrap().status, "RECEIVED");
    let waiting = friends::requests(&mut c, rui).await.unwrap();
    assert_eq!((waiting.received.len(), waiting.sent.len()), (1, 0));
    // Rui asking back accepts Ana's request
    assert_eq!(friends::send(&mut c, rui, ana, now()).await.unwrap(), friends::FriendshipView::FRIENDS);
    assert_eq!(friends::friends(&mut c, ana).await.unwrap().iter().map(|f| f.person.id).collect::<Vec<_>>(), [rui]);
    let told = notices(&pool, rui).await;
    assert_eq!(told[0].0, "FRIEND_REQUEST_RECEIVED");
    assert_eq!(told[0].1, rui);
    assert!(told[0].2.ends_with(" sent you a friend request"), "{}", told[0].2);
    assert_eq!((told[1].0.as_str(), told[1].1), ("FRIEND_REQUEST_ACCEPTED", ana));

    // A decline is silent: Eva still sees hers as waiting, and asking again stays declined
    let mine = friends::send(&mut c, eva, ana, now()).await.unwrap().request_id.unwrap();
    friends::decline(&mut c, ana, mine, now()).await.unwrap();
    assert_eq!(friends::friendship(&mut c, eva, ana).await.unwrap().status, "REQUESTED");
    assert_eq!(friends::friendship(&mut c, ana, eva).await.unwrap().status, "NONE");
    friends::cancel(&mut c, eva, mine, now()).await.unwrap();
    assert_eq!(
        friends::send(&mut c, eva, ana, now()).await.unwrap().request_id,
        Some(mine),
        "the same, still declined"
    );
    assert_eq!(friends::friendship(&mut c, ana, eva).await.unwrap().status, "NONE");
    assert_eq!(code(friends::accept(&mut c, ana, Uuid::now_v7(), now()).await), "FRIEND_REQUEST_NOT_FOUND");

    // Cy blocked Ana: her request is made, never reaches him, and looks like any waiting one
    blocks::block(&mut c, cy, ana, now()).await.unwrap();
    let before = notices(&pool, cy).await.len();
    assert_eq!(friends::send(&mut c, ana, cy, now()).await.unwrap().status, "REQUESTED");
    assert_eq!(notices(&pool, cy).await.len(), before, "nobody told");
    assert!(friends::requests(&mut c, cy).await.unwrap().received.is_empty());
    assert_eq!(code(friends::send(&mut c, cy, ana, now()).await), "FRIEND_REQUEST_NOT_ALLOWED");
    // U-152 A, E25-S01: hers reads as waiting; he never sees it
    assert_eq!(friends::friendship(&mut c, ana, cy).await.unwrap().status, "REQUESTED", "silent across a block");
    assert_eq!(friends::friendship(&mut c, cy, ana).await.unwrap().status, "NONE");
}

#[tokio::test]
async fn fifty_waiting_requests_are_the_limit() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "fl", 52).await;
    let mut c = pool.acquire().await.unwrap();
    for them in &p[1..51] {
        friends::send(&mut c, p[0], *them, now()).await.unwrap();
    }
    let refused = friends::send(&mut c, p[0], p[51], now()).await;
    match refused {
        Err(Error::Refused(problem)) => {
            assert_eq!((problem.status, problem.code.as_str()), (409, "TOO_MANY_FRIEND_REQUESTS"));
            assert!(
                problem.detail.as_deref().unwrap_or("").starts_with("You have 50 friend requests waiting."),
                "limit first"
            );
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_block_ends_friendships_requests_and_follows_both_ways() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "bl", 3).await;
    let (ana, rui, eva) = (p[0], p[1], p[2]);
    let mut c = pool.acquire().await.unwrap();
    friends::send(&mut c, ana, rui, now()).await.unwrap();
    friends::send(&mut c, rui, ana, now()).await.unwrap();
    friends::send(&mut c, eva, rui, now()).await.unwrap();
    follows::follow(&mut c, ana, rui, now()).await.unwrap();
    follows::follow(&mut c, rui, ana, now()).await.unwrap();
    assert_eq!(code(blocks::block(&mut c, rui, rui, now()).await), "CANNOT_BLOCK_YOURSELF");
    assert_eq!(code(blocks::block(&mut c, rui, Uuid::now_v7(), now()).await), "USER_NOT_FOUND");
    blocks::block(&mut c, rui, ana, now()).await.unwrap();
    blocks::block(&mut c, rui, ana, now()).await.unwrap();
    assert!(!friends::are_friends(&mut c, ana, rui).await.unwrap());
    assert_eq!(follows::stats(&mut c, rui, ana).await.unwrap().followers, Some(0));
    assert_eq!(follows::stats(&mut c, rui, ana).await.unwrap().following, Some(0));
    assert_eq!(code(follows::follow(&mut c, ana, rui, now()).await), "USER_NOT_FOUND");
    assert_eq!(friends::requests(&mut c, rui).await.unwrap().received.len(), 1, "Eva's stays");
    assert_eq!(blocks::list(&mut c, rui).await.unwrap().iter().map(|b| b.person.id).collect::<Vec<_>>(), [ana]);
    blocks::unblock(&mut c, rui, ana).await.unwrap();
    assert!(blocks::list(&mut c, rui).await.unwrap().is_empty());
    assert!(!friends::are_friends(&mut c, ana, rui).await.unwrap(), "unblocking brings nothing back");
}

#[tokio::test]
async fn follow_lists_page_search_and_hide_who_hides() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "fw", 33).await;
    let (ana, viewer, fans) = (p[0], p[1], &p[2..]);
    let mut c = pool.acquire().await.unwrap();
    assert_eq!(code(follows::follow(&mut c, ana, ana, now()).await), "CANNOT_FOLLOW_YOURSELF");
    for (i, fan) in fans.iter().enumerate() {
        let at = now() + time::Duration::milliseconds(i64::try_from(i).unwrap());
        follows::follow(&mut c, *fan, ana, at).await.unwrap();
    }
    let first = follows::list(&mut c, viewer, ana, true, None, None).await.unwrap();
    assert_eq!((first.items.len(), first.total), (30, 31));
    assert_eq!(first.items[0].person.id, fans[30], "newest first");
    let rest = follows::list(&mut c, viewer, ana, true, first.next_before.as_deref(), None).await.unwrap();
    assert_eq!((rest.items.len(), rest.next_before, rest.total), (1, None, 31));
    let login = identity::summaries(&mut *c, &[fans[3]]).await.unwrap()[&fans[3]].login.clone();
    let found = follows::list(&mut c, viewer, ana, true, None, Some(&login.to_uppercase())).await.unwrap();
    assert_eq!((found.total, found.items[0].person.id), (1, fans[3]));

    // PV-1: a fan who keeps their lists to themselves isn't listed or counted for others
    follows::choose_visibility(&mut c, fans[0], Some("ONLY_ME")).await.unwrap();
    assert_eq!(follows::list(&mut c, viewer, ana, true, None, None).await.unwrap().total, 30);
    assert_eq!(follows::stats(&mut c, viewer, ana).await.unwrap().followers, Some(30));
    assert_eq!(
        follows::list(&mut c, fans[0], ana, true, None, None).await.unwrap().total,
        31,
        "but they see themselves"
    );

    // Ana's own choice: FOLLOWED shows her lists to those she follows only; counts go with them
    assert_eq!(code(follows::choose_visibility(&mut c, ana, Some("FRIENDS")).await), "FOLLOW_VISIBILITY_INVALID");
    follows::choose_visibility(&mut c, ana, Some("FOLLOWED")).await.unwrap();
    assert_eq!(code(follows::list(&mut c, viewer, ana, true, None, None).await), "FOLLOW_LISTS_PRIVATE");
    let hidden = follows::stats(&mut c, viewer, ana).await.unwrap();
    assert_eq!((hidden.followers, hidden.following, hidden.lists_visible), (None, None, false));
    follows::follow(&mut c, ana, viewer, now()).await.unwrap();
    assert!(follows::stats(&mut c, viewer, ana).await.unwrap().lists_visible);
    assert_eq!(follows::visibility(&mut c, ana).await.unwrap(), "FOLLOWED");

    // PV-2: a block between viewer and someone listed leaves them out, never a 404
    blocks::block(&mut c, viewer, fans[5], now()).await.unwrap();
    assert_eq!(follows::list(&mut c, viewer, ana, true, None, None).await.unwrap().total, 29);
    // Ana's own list leaves out the fan who keeps their lists to themselves too (Java's PV-1 has no owner exception)
    follows::remove_follower(&mut c, ana, fans[6]).await.unwrap();
    assert_eq!(follows::list(&mut c, ana, ana, true, None, None).await.unwrap().total, 29);
}

#[tokio::test]
async fn looks_keep_javas_rules_and_stay_whole_across_a_block() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "lk", 2).await;
    let (ana, rui) = (p[0], p[1]);
    let files = PublicFiles::new("https://club.invalid");
    let mut c = pool.acquire().await.unwrap();
    let link = |url: &str| look::Link { label: None, url: Some(url.into()) };
    let wanted = |links: Vec<look::Link>, accent: Option<&str>| {
        Some(look::ProfileLook {
            accent: accent.map(str::to_owned),
            links: Some(links),
            ..look::ProfileLook::default()
        })
    };
    assert_eq!(
        code(look::change(&mut c, &files, ana, wanted(vec![], Some("red")), now()).await),
        "PROFILE_ACCENT_INVALID"
    );
    let six = (0..6).map(|i| link(&format!("site{i}.org"))).collect();
    assert_eq!(code(look::change(&mut c, &files, ana, wanted(six, None), now()).await), "PROFILE_TOO_MANY_LINKS");
    let saved =
        look::change(&mut c, &files, ana, wanted(vec![link("GitHub.com/ana")], Some("teal")), now()).await.unwrap();
    assert_eq!(saved.links.as_deref().unwrap()[0].url.as_deref(), Some("https://GitHub.com/ana"));
    assert_eq!((saved.accent.as_deref(), saved.link_style.as_deref()), (Some("teal"), Some("ICON_AND_LABEL")));
    let due: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM social.link_icons WHERE host = 'github.com')")
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(due, "its icon is queued");
    assert_eq!(look::of(&mut c, &files, rui, ana).await.unwrap().accent.as_deref(), Some("teal"));
    blocks::block(&mut c, ana, rui, now()).await.unwrap();
    // #677 (U-152 A): the profile stays as anyone sees it, links and accent included
    assert_eq!(look::of(&mut c, &files, rui, ana).await.unwrap().accent.as_deref(), Some("teal"));
    assert_eq!(look::of(&mut c, &files, ana, ana).await.unwrap().accent.as_deref(), Some("teal"), "mine, always");
}

#[tokio::test]
async fn sharing_is_on_by_default_and_closed_joins_keep_their_choice() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = identity::test_person(&pool, "sh", None).await;
    let mut c = pool.acquire().await.unwrap();
    let on = sharing::ActivitySharing { share_with_friends: true, share_closed_club_joins: false };
    assert_eq!(sharing::get(&mut c, ana).await.unwrap(), on);
    let change = sharing::Change { share_with_friends: Some(true), share_closed_club_joins: Some(true) };
    sharing::change(&mut c, ana, Some(change)).await.unwrap();
    let older = sharing::Change { share_with_friends: Some(false), share_closed_club_joins: None };
    let kept = sharing::change(&mut c, ana, Some(older)).await.unwrap();
    assert_eq!((kept.share_with_friends, kept.share_closed_club_joins), (false, true));
    assert!(sharing::change(&mut c, ana, None).await.unwrap().share_with_friends, "no body shares");
}

/// What a `JOINED_CLUB` row points at: the actor's ACTIVE membership of the club (made if they have none), since the
/// feed shows a join only while it lasts (#1246).
async fn membership(pool: &sqlx::PgPool, club: Uuid, user: Uuid) -> Uuid {
    if let Some(id) = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM membership.memberships WHERE club_id = $1 AND user_id = $2 AND status = 'ACTIVE'",
    )
    .bind(club)
    .bind(user)
    .fetch_optional(pool)
    .await
    .unwrap()
    {
        return id;
    }
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO membership.memberships (id, club_id, user_id, status, joined_at) VALUES ($1, $2, $3, 'ACTIVE', now())")
        .bind(id)
        .bind(club)
        .bind(user)
        .execute(pool)
        .await
        .unwrap();
    id
}

#[tokio::test]
async fn the_feed_shows_friends_who_share_and_never_blocked_people() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "fd", 3).await;
    let (me, friend, other) = (p[0], p[1], p[2]);
    let club = clubs::testing::club(&pool, other, &[]).await;
    let mut c = pool.acquire().await.unwrap();
    friends::send(&mut c, me, friend, now()).await.unwrap();
    friends::send(&mut c, friend, me, now()).await.unwrap();
    let activity = |kind: &'static str, actor: Uuid, minutes: i64| {
        let pool = pool.clone();
        async move {
            let target = if kind == "JOINED_CLUB" { membership(&pool, club, actor).await } else { Uuid::now_v7() };
            sqlx::query(
                "INSERT INTO social.activities (id, kind, actor_id, club_id, target_id, at, private_join, closed_join)
                 VALUES ($1, $2, $3, $4, $5, now() - make_interval(mins => $6::int), false, false)",
            )
            .bind(Uuid::now_v7())
            .bind(kind)
            .bind(actor)
            .bind(club)
            .bind(target)
            .bind(i32::try_from(minutes).unwrap())
            .execute(&pool)
            .await
            .unwrap();
        }
    };
    activity("JOINED_CLUB", friend, 3).await;
    activity("NEW_CLUB", other, 2).await;
    activity("JOINED_CLUB", other, 1).await;
    let kinds = |page: feed::FeedPage| page.items.into_iter().map(|i| (i.kind, i.friend)).collect::<Vec<_>>();
    let page = feed::feed(&mut c, me, None, now()).await.unwrap();
    assert_eq!(page.items[0].link, format!("/clubs/{}/about", page.items[0].club_slug));
    assert_eq!(kinds(page), [("NEW_CLUB".to_owned(), false), ("JOINED_CLUB".to_owned(), true)]);
    sharing::change(&mut c, friend, Some(sharing::Change { share_with_friends: Some(false), ..Default::default() }))
        .await
        .unwrap();
    assert_eq!(kinds(feed::feed(&mut c, me, None, now()).await.unwrap()), [("NEW_CLUB".to_owned(), false)]);
    blocks::block(&mut c, other, me, now()).await.unwrap();
    assert!(feed::feed(&mut c, me, None, now()).await.unwrap().items.is_empty(), "nothing by people across a block");
}

/// The code review on #1320: a post shows under its title now, and not at all once deleted or removed.
#[tokio::test]
async fn the_feed_shows_posts_as_they_are_now() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "fp", 3).await;
    let (me, friend, owner) = (p[0], p[1], p[2]);
    let club = clubs::testing::club(&pool, owner, &[friend]).await;
    let space = clubs::testing::space(&pool, club, "PUBLIC", &[]).await;
    let (channel, post) = (Uuid::now_v7(), Uuid::now_v7());
    sqlx::query(
        "INSERT INTO space.channels (id, space_id, type, name, slug, created_at) VALUES ($1, $2, 'FORUM', 'Posts', 'posts', now())",
    )
    .bind(channel)
    .bind(space)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO forum.posts (id, channel_id, space_id, club_id, author_id, era, title, body, status, created_at,
                                  last_activity_at)
         VALUES ($1, $2, $3, $4, $5, 1, 'Old title', 'Old text', 'PUBLISHED', now(), now())",
    )
    .bind(post)
    .bind(channel)
    .bind(space)
    .bind(club)
    .bind(friend)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO social.activities (id, kind, actor_id, club_id, space_id, target_id, title, excerpt, at)
         VALUES ($1, 'POSTED', $2, $3, $4, $5, 'Old title', 'Old text', now() - interval '1 minute')",
    )
    .bind(Uuid::now_v7())
    .bind(friend)
    .bind(club)
    .bind(space)
    .bind(post)
    .execute(&pool)
    .await
    .unwrap();
    let mut c = pool.acquire().await.unwrap();
    friends::send(&mut c, me, friend, now()).await.unwrap();
    friends::send(&mut c, friend, me, now()).await.unwrap();
    let posted = |page: feed::FeedPage| {
        page.items.into_iter().filter(|i| i.kind == "POSTED").map(|i| (i.title, i.excerpt)).collect::<Vec<_>>()
    };
    assert_eq!(
        posted(feed::feed(&mut c, me, None, now()).await.unwrap()),
        [(Some("Old title".to_owned()), Some("Old text".to_owned()))]
    );
    sqlx::query("UPDATE forum.posts SET title = 'New title', body = 'New text' WHERE id = $1")
        .bind(post)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        posted(feed::feed(&mut c, me, None, now()).await.unwrap()),
        [(Some("New title".to_owned()), Some("New text".to_owned()))]
    );
    sqlx::query("UPDATE forum.posts SET status = 'DELETED', deleted_at = now(), deleted_by = $2 WHERE id = $1")
        .bind(post)
        .bind(friend)
        .execute(&mut *c)
        .await
        .unwrap();
    assert!(posted(feed::feed(&mut c, me, None, now()).await.unwrap()).is_empty(), "deleted: gone from the feed");
}

/// The design lead's feed pass: nothing by an account that isn't active, disabled or merged away (FF-3), and a new
/// club only while it's active (FF-4).
#[tokio::test]
async fn the_feed_leaves_out_inactive_people_and_clubs() {
    let Some(pool) = platform::testing::database().await else { return };
    let p = people(&pool, "fi", 4).await;
    let (me, friend, other, merged_into) = (p[0], p[1], p[2], p[3]);
    let club = clubs::testing::club(&pool, other, &[]).await;
    let mut c = pool.acquire().await.unwrap();
    friends::send(&mut c, me, friend, now()).await.unwrap();
    friends::send(&mut c, friend, me, now()).await.unwrap();
    for (kind, actor) in [("JOINED_CLUB", friend), ("NEW_CLUB", other)] {
        let target = if kind == "JOINED_CLUB" { membership(&pool, club, actor).await } else { Uuid::now_v7() };
        sqlx::query(
            "INSERT INTO social.activities (id, kind, actor_id, club_id, target_id, at, private_join, closed_join)
             VALUES ($1, $2, $3, $4, $5, now() - interval '1 minute', false, false)",
        )
        .bind(Uuid::now_v7())
        .bind(kind)
        .bind(actor)
        .bind(club)
        .bind(target)
        .execute(&pool)
        .await
        .unwrap();
    }
    let kinds = |page: feed::FeedPage| page.items.into_iter().map(|i| i.kind).collect::<Vec<_>>();
    assert_eq!(kinds(feed::feed(&mut c, me, None, now()).await.unwrap()).len(), 2);
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1")
        .bind(friend)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        kinds(feed::feed(&mut c, me, None, now()).await.unwrap()),
        ["NEW_CLUB"],
        "a disabled friend's join goes"
    );
    sqlx::query("UPDATE identity.users SET status = 'ACTIVE', merged_into = $2 WHERE id = $1")
        .bind(friend)
        .bind(merged_into)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(kinds(feed::feed(&mut c, me, None, now()).await.unwrap()), ["NEW_CLUB"], "so does a merged one's");
    sqlx::query("UPDATE club.clubs SET status = 'ARCHIVED' WHERE id = $1").bind(club).execute(&mut *c).await.unwrap();
    assert!(feed::feed(&mut c, me, None, now()).await.unwrap().items.is_empty(), "an archived club isn't new");
}
