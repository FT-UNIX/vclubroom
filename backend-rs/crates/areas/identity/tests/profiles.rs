//! #597 A against a real database: Clubroom names, the 42-logins switch, finding people, blocks, bios and pictures,
//! as Java's `ClubroomNameService`, `UserDirectoryService`, `BlockService` and `ProfilePictureService` decide. Skipped
//! without `TEST_DATABASE_URL`.

use identity::names::{self, Refusal as NameRefusal};
use identity::people::{self, Refusal as PeopleRefusal};
use identity::pictures::{self, Refusal as PictureRefusal};
use sqlx::{PgConnection, PgPool};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

async fn person(pool: &PgPool, handle: &str) -> Uuid {
    identity::test_person(pool, handle, None).await
}

async fn handle_of(conn: &mut PgConnection, user: Uuid) -> String {
    sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1")
        .bind(user)
        .fetch_one(&mut *conn)
        .await
        .unwrap()
}

fn name_refusal<T: std::fmt::Debug>(r: Result<T, names::Error>) -> NameRefusal {
    match r {
        Err(names::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

#[tokio::test]
async fn a_clubroom_name_changes_once_a_month_and_never_to_someone_elses() {
    let Some(pool) = platform::testing::database().await else { return };
    let (ana, rui) = (person(&pool, "nm-ana").await, person(&pool, "nm-rui").await);
    let mut c = pool.acquire().await.unwrap();
    let student = format!("st{}", &Uuid::now_v7().simple().to_string()[20..]);
    sqlx::query("UPDATE identity.users SET ft_login = $2 WHERE id = $1")
        .bind(rui)
        .bind(&student)
        .execute(&mut *c)
        .await
        .unwrap();
    // a well-formed Clubroom name of Rui's (the test person's has a hyphen, which no chosen name may)
    let ruis = format!("taken{}", &Uuid::now_v7().simple().to_string()[20..]);
    sqlx::query("UPDATE identity.users SET handle = $2 WHERE id = $1")
        .bind(rui)
        .bind(&ruis)
        .execute(&mut *c)
        .await
        .unwrap();
    // and Ana's, so the name she gives up is one Rui could choose
    let anas = format!("given{}", &Uuid::now_v7().simple().to_string()[20..]);
    sqlx::query("UPDATE identity.users SET handle = $2 WHERE id = $1")
        .bind(ana)
        .bind(&anas)
        .execute(&mut *c)
        .await
        .unwrap();

    assert_eq!(name_refusal(names::change(&mut c, ana, Some("ab"), now()).await), NameRefusal::Invalid);
    assert_eq!(name_refusal(names::change(&mut c, ana, Some("Admin"), now()).await), NameRefusal::Reserved);
    assert_eq!(name_refusal(names::change(&mut c, ana, Some(&student), now()).await), NameRefusal::IsA42Login);
    assert_eq!(name_refusal(names::change(&mut c, ana, Some(&ruis), now()).await), NameRefusal::Taken);
    let old = handle_of(&mut c, ana).await;
    let fresh = format!("fresh.{}", &Uuid::now_v7().simple().to_string()[20..]);
    let mine = names::change(&mut c, ana, Some(&format!("  {} ", fresh.to_uppercase())), now()).await.unwrap();
    assert_eq!(mine.handle, fresh);
    assert!(mine.changeable_from.is_some());
    // 30 days before the next change; the name given up is kept for its owner meanwhile
    assert!(matches!(
        name_refusal(names::change(&mut c, ana, Some("another.one"), now()).await),
        NameRefusal::Cooldown(_)
    ));
    assert_eq!(name_refusal(names::change(&mut c, rui, Some(&old), now()).await), NameRefusal::Taken);
    // Showing a 42 login: locked while the platform shows them all; refused without one
    assert_eq!(name_refusal(names::choose_show(&mut c, ana, true, now()).await), NameRefusal::Locked("PLATFORM"));
}

#[tokio::test]
async fn hiding_42_logins_renames_whoever_goes_by_theirs_and_tells_them() {
    let Some(pool) = platform::testing::database().await else { return };
    let rui = person(&pool, "nm-rui").await;
    let mut c = pool.acquire().await.unwrap();
    let login = format!("ru{}", &Uuid::now_v7().simple().to_string()[20..]);
    sqlx::query("UPDATE identity.users SET ft_login = $2, handle = $2, display_name = 'Rui Lopes' WHERE id = $1")
        .bind(rui)
        .bind(&login)
        .execute(&mut *c)
        .await
        .unwrap();
    let mut tx = pool.begin().await.unwrap();
    assert!(names::to_rename(&mut tx).await.unwrap() >= 1);
    assert_eq!(
        names::switch_to(&mut tx, Some("sideways"), now())
            .await
            .err()
            .map(|e| matches!(e, names::Error::Refused(NameRefusal::InvalidMode))),
        Some(true)
    );
    let (mode, affected) = names::switch_to(&mut tx, Some(" hidden "), now()).await.unwrap();
    assert_eq!(mode, names::HIDDEN);
    assert!(affected >= 1);
    let renamed: String = sqlx::query_scalar("SELECT handle FROM identity.users WHERE id = $1")
        .bind(rui)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert!(renamed.starts_with("rui.lopes"), "{renamed}");
    let told: String = sqlx::query_scalar(
        "SELECT payload->'draft'->>'title' FROM outbox.messages WHERE kind = 'notify.requested'
         AND payload->'recipients'->>0 = $1 ORDER BY id DESC LIMIT 1",
    )
    .bind(rui.to_string())
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    assert_eq!(told, format!("Your Clubroom name is @{renamed}"));
    // never committed: the platform setting is shared by every test
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn finding_people_leaves_out_blocks_and_blocking_tells_java() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let (ana, rui, eva) = (
        person(&pool, &format!("fd{tag}a")).await,
        person(&pool, &format!("fd{tag}r")).await,
        person(&pool, &format!("fd{tag}e")).await,
    );
    let mut c = pool.acquire().await.unwrap();

    let found = people::search(&mut c, ana, &format!("fd{tag}"), 10).await.unwrap();
    assert!(found.iter().any(|u| u.id == rui) && found.iter().any(|u| u.id == eva), "{found:?}");
    assert!(people::search(&mut c, ana, "f", 10).await.unwrap().is_empty(), "under two characters");

    assert!(matches!(
        people::block(&mut c, ana, ana, now()).await,
        Err(people::Error::Refused(PeopleRefusal::CannotBlockYourself))
    ));
    assert!(matches!(
        people::block(&mut c, ana, Uuid::now_v7(), now()).await,
        Err(people::Error::Refused(PeopleRefusal::UserNotFound))
    ));
    people::block(&mut c, ana, rui, now()).await.unwrap();
    people::block(&mut c, ana, rui, now()).await.unwrap(); // twice changes nothing
    let rows: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = $1 AND payload->>'blockerId' = $2 AND target = 'java'",
    )
    .bind(people::USER_BLOCKED)
    .bind(ana.to_string())
    .fetch_one(&mut *c)
    .await
    .unwrap();
    assert_eq!(rows, 1, "Java's social module is told once");
    let found = people::search(&mut c, ana, &format!("fd{tag}"), 10).await.unwrap();
    assert!(!found.iter().any(|u| u.id == rui), "blocked: never found");
    let mine = people::blocks(&mut c, ana).await.unwrap();
    assert_eq!(mine.iter().map(|b| b.person.id).collect::<Vec<_>>(), [rui]);
    // #1630 (U-152 A): across a block, either way, a profile shows as to anyone else
    let ana_handle = handle_of(&mut c, ana).await;
    assert!(people::profile_by_login(&mut c, &ana_handle).await.unwrap().is_some());
    let rui_handle = handle_of(&mut c, rui).await;
    assert!(people::profile_by_login(&mut c, &ana_handle.to_uppercase()).await.unwrap().is_some(), "any case");
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(rui)
        .bind(ana)
        .execute(&mut *c)
        .await
        .unwrap();
    assert!(people::profile_by_login(&mut c, &rui_handle).await.unwrap().is_some(), "U-152 A: across a block it shows");
    people::unblock(&mut c, ana, rui).await.unwrap();
    assert!(people::blocks(&mut c, ana).await.unwrap().is_empty(), "unblocked: nobody listed");
}

#[tokio::test]
async fn a_bio_is_kept_stripped_and_pictures_follow_the_choice() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = person(&pool, "pc-ana").await;
    let mut c = pool.acquire().await.unwrap();

    assert!(matches!(
        people::change_bio(&mut c, ana, Some(&"x".repeat(501)), now()).await,
        Err(people::Error::Refused(PeopleRefusal::BioTooLong))
    ));
    people::change_bio(&mut c, ana, Some("  Robots.  "), now()).await.unwrap();
    let bio: Option<String> =
        sqlx::query_scalar("SELECT bio FROM identity.users WHERE id = $1").bind(ana).fetch_one(&mut *c).await.unwrap();
    assert_eq!(bio.as_deref(), Some("Robots."));

    let picture = |r: Result<pictures::MyPicture, pictures::Error>| match r {
        Err(pictures::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    };
    assert_eq!(
        picture(pictures::choose(&mut c, ana, Some("FORTY_TWO"), now()).await),
        PictureRefusal::NoFortyTwoPicture
    );
    assert_eq!(picture(pictures::choose(&mut c, ana, Some("UPLOAD"), now()).await), PictureRefusal::NoUploadedPicture);
    assert_eq!(picture(pictures::choose(&mut c, ana, None, now()).await), PictureRefusal::InvalidSource);
    sqlx::query(
        "UPDATE identity.users SET ft_avatar_url = 'https://cdn.42/ana.jpg', avatar_source = NULL WHERE id = $1",
    )
    .bind(ana)
    .execute(&mut *c)
    .await
    .unwrap();
    let initials = pictures::choose(&mut c, ana, Some("INITIALS"), now()).await.unwrap();
    assert_eq!((initials.source.as_str(), initials.url), ("INITIALS", None));
    let back = pictures::choose(&mut c, ana, Some("FORTY_TWO"), now()).await.unwrap();
    assert_eq!(back.url.as_deref(), Some("https://cdn.42/ana.jpg"));
    // An admin's removal of the 42 picture holds while it's the same picture
    sqlx::query("UPDATE identity.users SET ft_avatar_removed_url = ft_avatar_url WHERE id = $1")
        .bind(ana)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(
        picture(pictures::choose(&mut c, ana, Some("FORTY_TWO"), now()).await),
        PictureRefusal::FortyTwoPictureRemoved
    );
    let mine = pictures::mine(&mut c, ana).await.unwrap();
    assert_eq!(mine.forty_two_url, None);
    assert_eq!(
        picture(
            pictures::upload(&mut c, &platform::storage::PublicFiles::new("https://club.invalid"), ana, None, now())
                .await
        ),
        PictureRefusal::MediaIdRequired
    );
    let _ = Duration::ZERO;
}

/// #1629 (SE-1): the exact person first, "@name" works, % and _ are literal, nobody across a block either way, all
/// before the limit; #1630: by id, an account merged away answers "This profile isn't available.".
#[tokio::test]
async fn search_finds_the_exact_person_first_and_merged_ids_are_unavailable() {
    let Some(pool) = platform::testing::database().await else { return };
    let tag = &Uuid::now_v7().simple().to_string()[20..];
    let (me, exact, longer, worded, blocked) = (
        person(&pool, "se-me").await,
        person(&pool, "se-a").await,
        person(&pool, "se-b").await,
        person(&pool, "se-c").await,
        person(&pool, "se-d").await,
    );
    let mut c = pool.acquire().await.unwrap();
    for (who, handle, name) in [
        (exact, format!("ri{tag}"), "Someone Else"),
        (longer, format!("ri{tag}x"), "Another"),
        (worded, format!("zz{tag}"), &*format!("Ana Ri{tag}")),
        (blocked, format!("ri{tag}y"), "Blocked"),
    ] {
        sqlx::query("UPDATE identity.users SET handle = $2, display_name = $3 WHERE id = $1")
            .bind(who)
            .bind(handle)
            .bind(name)
            .execute(&mut *c)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO identity.blocks (blocker_id, blocked_id, created_at) VALUES ($1, $2, now())")
        .bind(blocked)
        .bind(me)
        .execute(&mut *c)
        .await
        .unwrap();
    let ids = |found: Vec<identity::UserSummary>| found.into_iter().map(|u| u.id).collect::<Vec<_>>();
    let found = ids(people::search(&mut c, me, &format!("@RI{tag}"), 20).await.unwrap());
    assert_eq!(found, [exact, longer, worded], "exact, then starts with, then a word of the name; never the blocker");
    assert_eq!(ids(people::search(&mut c, me, &format!("ri{tag}"), 1).await.unwrap()), [exact], "the limit after");
    assert!(people::search(&mut c, me, "%_", 20).await.unwrap().is_empty(), "wildcards are literal");

    let old = person(&pool, "se-old").await;
    sqlx::query("UPDATE identity.users SET merged_into = $1 WHERE id = $2")
        .bind(exact)
        .bind(old)
        .execute(&mut *c)
        .await
        .unwrap();
    assert!(matches!(people::by_id(&mut c, old).await, Err(people::Error::Refused(PeopleRefusal::ProfileUnavailable))));
    assert!(matches!(
        people::by_id(&mut c, Uuid::now_v7()).await,
        Err(people::Error::Refused(PeopleRefusal::ProfileUnavailable))
    ));
    assert_eq!(people::by_id(&mut c, blocked).await.unwrap().id, blocked, "a block isn't a reason (U-152 A)");
}
