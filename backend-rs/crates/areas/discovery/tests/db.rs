//! Discovery against PostgreSQL (`TEST_DATABASE_URL`; skipped without it), over Java's tables. Each test has its own
//! database, so the directory holds only its clubs.

use discovery::cards::{self, Approved, PostPublished, ProfileUpdated};
use discovery::directory::{self, Query, Sort, Status};
use platform::db::PgPool;
use platform::storage::PublicFiles;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn files() -> PublicFiles {
    PublicFiles::new("https://club.invalid")
}

fn profile(club: Uuid, slug: &str, name: &str, at: OffsetDateTime) -> ProfileUpdated {
    ProfileUpdated {
        club_id: club,
        slug: slug.to_owned(),
        name: name.to_owned(),
        tagline: Some("Weekly games".to_owned()),
        description: Some("Openings and endgames".to_owned()),
        category: Some("Games".to_owned()),
        tags: vec!["board".to_owned(), "strategy".to_owned()],
        avatar_media_id: None,
        banner_media_id: None,
        join_policy: "OPEN".to_owned(),
        status: "ACTIVE".to_owned(),
        current_era: 1,
        occurred_at: at,
    }
}

/// A club in Java's tables with `members` besides its owner, and its card.
async fn club_with_card(pool: &PgPool, name: &str, members: usize, at: OffsetDateTime) -> (Uuid, String) {
    let owner = identity::test_person(pool, &format!("o{}", Uuid::now_v7().simple()), None).await;
    let mut others = Vec::new();
    for _ in 0..members {
        others.push(identity::test_person(pool, &format!("m{}", Uuid::now_v7().simple()), None).await);
    }
    let club = clubs::testing::club(pool, owner, &others).await;
    let slug = clubs::find(pool, club).await.unwrap().unwrap().slug;
    cards::profile_updated(pool, &files(), profile(club, &slug, name, at)).await.unwrap();
    (club, slug)
}

async fn card(pool: &PgPool, slug: &str) -> directory::Profile {
    let mut conn = pool.acquire().await.unwrap();
    directory::profile(&mut conn, slug).await.unwrap().expect("a card")
}

#[tokio::test]
async fn a_card_follows_its_club_whatever_order_the_events_come_in() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let (club, slug) = club_with_card(&pool, "Chess", 2, now).await;
    let c = card(&pool, &slug).await;
    assert_eq!((c.name.as_str(), c.member_count, c.founded_at), ("Chess", 3, None), "recounted on a profile");
    assert_eq!(c.tags, ["board", "strategy"]);

    // An older profile, late, changes nothing; a newer one wins. Approval only adds the founding date.
    let older = profile(club, &slug, "Old name", now - Duration::minutes(5));
    cards::profile_updated(&pool, &files(), older).await.unwrap();
    assert_eq!(card(&pool, &slug).await.name, "Chess");
    let approved = Approved { club_id: club, slug: slug.clone(), name: "Ignored".to_owned(), occurred_at: now };
    cards::approved(&pool, approved.clone()).await.unwrap();
    cards::approved(&pool, Approved { occurred_at: now + Duration::days(1), ..approved }).await.unwrap();
    let c = card(&pool, &slug).await;
    assert_eq!((c.name.as_str(), c.founded_at), ("Chess", Some(now_micros(now))), "the first founding date stays");

    // Activity only moves forward.
    let later = now + Duration::hours(1);
    cards::post_published(&pool, PostPublished { club_id: club, occurred_at: later }).await.unwrap();
    cards::post_published(&pool, PostPublished { club_id: club, occurred_at: now }).await.unwrap();
    assert_eq!(card(&pool, &slug).await.last_activity_at, Some(now_micros(later)));

    // Someone leaves: recounted, never decremented, so a second delivery is harmless.
    let member = clubs::active_member_ids(&pool, club).await.unwrap().into_iter().find(|_| true).unwrap();
    clubs::testing::leave(&pool, club, member).await;
    cards::recount(&pool, club).await.unwrap();
    cards::recount(&pool, club).await.unwrap();
    assert_eq!(card(&pool, &slug).await.member_count, 2);
}

fn now_micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap()
}

#[tokio::test]
async fn an_approval_before_the_profile_makes_a_placeholder_the_profile_replaces() {
    let Some(pool) = platform::testing::database().await else { return };
    let club = Uuid::now_v7();
    let now = OffsetDateTime::now_utc();
    cards::approved(
        &pool,
        Approved { club_id: club, slug: "early".to_owned(), name: "Early".to_owned(), occurred_at: now },
    )
    .await
    .unwrap();
    let old = profile(club, "early", "Early birds", now - Duration::days(400));
    cards::profile_updated(&pool, &files(), old).await.unwrap();
    let c = card(&pool, "early").await;
    assert_eq!((c.name.as_str(), c.founded_at.is_some()), ("Early birds", true), "-infinity loses to any profile");
}

#[tokio::test]
async fn pending_clubs_get_no_card_and_images_are_stored_as_paths() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let pending = ProfileUpdated { status: "PENDING_APPROVAL".to_owned(), ..profile(Uuid::now_v7(), "p", "P", now) };
    cards::profile_updated(&pool, &files(), pending).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(directory::profile(&mut conn, "p").await.unwrap(), None);

    let owner = identity::test_person(&pool, "owner", None).await;
    let avatar = media::testing::upload(&pool, owner, "CLUB_AVATAR").await;
    let private = media::testing::upload(&pool, owner, "POST_ATTACHMENT").await;
    let club = Uuid::now_v7();
    let p = ProfileUpdated {
        avatar_media_id: Some(avatar),
        banner_media_id: Some(private),
        ..profile(club, "pictures", "Pictures", now)
    };
    cards::profile_updated(&pool, &files(), p).await.unwrap();
    let c = card(&pool, "pictures").await;
    assert_eq!(c.avatar_url, Some(format!("/media-public/test/{avatar}.png")));
    assert_eq!(c.banner_url, None, "only public files");
}

#[tokio::test]
async fn the_directory_filters_sorts_and_pages() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let (chess, _) = club_with_card(&pool, "Chess", 0, now).await;
    let (bridge, _) = club_with_card(&pool, "Bridge", 2, now).await;
    let (_, archived) = club_with_card(&pool, "Archery", 1, now).await;
    let at = now + Duration::minutes(1);
    let mut p = profile(Uuid::nil(), &archived, "Archery", at);
    p.club_id = card(&pool, &archived).await.club_id;
    p.status = "ARCHIVED".to_owned();
    p.category = Some("Sports".to_owned());
    p.tags = vec!["outdoor".to_owned()];
    cards::profile_updated(&pool, &files(), p).await.unwrap();
    cards::post_published(&pool, PostPublished { club_id: chess, occurred_at: now }).await.unwrap();
    cards::approved(&pool, Approved { club_id: bridge, slug: String::new(), name: String::new(), occurred_at: now })
        .await
        .unwrap();

    let mut conn = pool.acquire().await.unwrap();
    let names = |page: &directory::Page<directory::Card>| page.items.iter().map(|c| c.name.clone()).collect::<Vec<_>>();
    let q = |status, sort| Query { status, sort, size: 20, ..Query::default() };
    let active = directory::search(&mut conn, q(Status::Active, Sort::Active)).await.unwrap();
    assert_eq!((names(&active), active.total_elements), (vec!["Chess".to_owned(), "Bridge".to_owned()], 2));
    let all = directory::search(&mut conn, q(Status::All, Sort::Name)).await.unwrap();
    assert_eq!(names(&all), ["Archery", "Bridge", "Chess"]);
    let members = directory::search(&mut conn, q(Status::All, Sort::Members)).await.unwrap();
    assert_eq!(names(&members), ["Bridge", "Archery", "Chess"]);
    let newest = directory::search(&mut conn, q(Status::Active, Sort::New)).await.unwrap();
    assert_eq!(names(&newest), ["Bridge", "Chess"], "founded first, then no date");
    let archived = directory::search(&mut conn, q(Status::Archived, Sort::Name)).await.unwrap();
    assert_eq!(names(&archived), ["Archery"]);

    let find = |q: &str, category: Option<&str>, tag: Option<&str>| Query {
        q: Some(q.to_owned()),
        category: category.map(str::to_owned),
        tag: tag.map(str::to_owned),
        status: Status::All,
        sort: Sort::Name,
        page: 0,
        size: 20,
    };
    assert_eq!(names(&directory::search(&mut conn, find("ches", None, None)).await.unwrap()), ["Chess"], "by name");
    assert_eq!(names(&directory::search(&mut conn, find("endgames", None, None)).await.unwrap()).len(), 3, "by text");
    let sports = directory::search(&mut conn, find("  ", Some(" Sports "), None)).await.unwrap();
    assert_eq!(names(&sports), ["Archery"], "blank is no filter; trimmed");
    assert_eq!(names(&directory::search(&mut conn, find("", None, Some("outdoor"))).await.unwrap()), ["Archery"]);

    let second = Query { page: 1, size: 1, ..q(Status::All, Sort::Name) };
    let page = directory::search(&mut conn, second).await.unwrap();
    assert_eq!((names(&page), page.page, page.size, page.total_elements), (vec!["Bridge".to_owned()], 1, 1, 3));
    let clamped =
        directory::search(&mut conn, Query { page: -4, size: 500, ..q(Status::All, Sort::Name) }).await.unwrap();
    assert_eq!((clamped.page, clamped.size), (0, 50));

    let landing = directory::landing(&mut conn).await.unwrap();
    assert_eq!((landing.stats.active_clubs, landing.stats.archived_clubs, landing.stats.memberships), (2, 1, 4));
    assert_eq!(landing.most_active.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["Chess", "Bridge"]);
    let counts: Vec<(&str, i64)> = landing.categories.iter().map(|c| (c.name.as_str(), c.count)).collect();
    assert_eq!(counts.len(), 9, "every category, zeros too");
    assert!(counts.contains(&("Games", 2)) && counts.contains(&("Sports", 0)), "{counts:?}");
}

#[tokio::test]
async fn an_old_address_finds_the_club_s_card() {
    let Some(pool) = platform::testing::database().await else { return };
    let (club, slug) = club_with_card(&pool, "Renamed", 0, OffsetDateTime::now_utc()).await;
    sqlx::query("INSERT INTO club.slug_aliases (slug, club_id, created_at) VALUES ('old-name', $1, now())")
        .bind(club)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(card(&pool, "old-name").await.slug, slug, "answers with the address now");
    let mut conn = pool.acquire().await.unwrap();
    assert_eq!(directory::profile(&mut conn, "nobody").await.unwrap(), None);
}

/// #1180 (QS-1): a club whose people only chat isn't dead: chat (not system rows) moves its last activity, never back.
#[tokio::test]
async fn chat_counts_as_activity() {
    let Some(pool) = platform::testing::database().await else { return };
    let now = OffsetDateTime::now_utc();
    let (club, slug) = club_with_card(&pool, "Quiet", 0, now - Duration::days(30)).await;
    let author = Uuid::now_v7();
    let say = |at: OffsetDateTime, system: Option<&'static str>| {
        sqlx::query(
            "INSERT INTO chat.messages (channel_id, space_id, club_id, author_id, era, body, client_nonce, created_at, system_kind)
             VALUES ($1, $2, $3, $4, 1, 'hi', $5, $6, $7)",
        )
        .bind(Uuid::now_v7())
        .bind(Uuid::now_v7())
        .bind(club)
        .bind(author)
        .bind(Uuid::now_v7())
        .bind(at)
        .bind(system)
    };
    say(now - Duration::minutes(3), None).execute(&pool).await.unwrap();
    say(now - Duration::minutes(1), Some("MEMBER_JOINED")).execute(&pool).await.unwrap();
    assert_eq!(cards::refresh_activity(&pool, now - Duration::minutes(15)).await.unwrap(), 1);
    assert_eq!(card(&pool, &slug).await.last_activity_at, Some(now_micros(now - Duration::minutes(3))));
    assert_eq!(
        cards::refresh_activity(&pool, now - Duration::minutes(15)).await.unwrap(),
        0,
        "nothing newer: unchanged"
    );
}
