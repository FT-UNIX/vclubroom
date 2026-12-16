//! #598 F4 against a real database: invite links as Java's `InviteLinkService` decides them (its
//! `InviteLinkIntegrationTests`), with the design lead's words. Skipped without `TEST_DATABASE_URL`.

use clubs::Actor;
use clubs::invite_links::{self as links, Error, Refusal, State};
use platform::storage::PublicFiles;
use sqlx::{PgConnection, PgPool};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn me(user: Uuid) -> Actor {
    Actor { user, admin: false }
}

fn files() -> PublicFiles {
    PublicFiles::new("https://club.invalid")
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

/// An owner, a plain member and an outsider, in an active club. The club's name is its slug (the fixture's).
struct World {
    pool: PgPool,
    club: Uuid,
    name: String,
    owner: Uuid,
    member: Uuid,
    outsider: Uuid,
}

async fn world(tag: &str) -> Option<World> {
    let pool = platform::testing::database().await?;
    let owner = identity::test_person(&pool, &format!("{tag}owner"), None).await;
    let member = identity::test_person(&pool, &format!("{tag}member"), None).await;
    let outsider = identity::test_person(&pool, &format!("{tag}out"), None).await;
    let club = clubs::testing::club(&pool, owner, &[member]).await;
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(club).fetch_one(&pool).await.unwrap();
    Some(World { pool, club, name, owner, member, outsider })
}

/// A link's token, from the path the club was shown once.
fn token(created: &links::Created) -> String {
    created.path.strip_prefix("/invite/").expect("an invite path").to_owned()
}

async fn status(conn: &mut PgConnection, club: Uuid, status: &str) {
    sqlx::query("UPDATE club.clubs SET status = $2 WHERE id = $1").bind(club).bind(status).execute(conn).await.unwrap();
}

async fn uses(conn: &mut PgConnection, link: Uuid) -> (i32, i64) {
    let count: i32 = sqlx::query_scalar("SELECT uses FROM membership.invite_links WHERE id = $1")
        .bind(link)
        .fetch_one(&mut *conn)
        .await
        .unwrap();
    let recorded: i64 = sqlx::query_scalar("SELECT count(*) FROM membership.invite_link_uses WHERE link_id = $1")
        .bind(link)
        .fetch_one(&mut *conn)
        .await
        .unwrap();
    (count, recorded)
}

#[tokio::test]
async fn approvers_make_list_and_revoke_links_in_javas_order_and_words() {
    let Some(w) = world("ilm").await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    // the permission first, named (#1768): a plain member doesn't approve members
    let denied = refused(links::create(&mut c, me(w.member), w.club, 24, None, now()).await);
    assert_eq!(denied, Refusal::PermissionDenied(w.name.clone()));
    let problem = denied.problem();
    assert_eq!(problem.detail, Some(format!("You need the “Approve members” permission in {} for this.", w.name)));
    // then the lifetime and the use limit
    assert_eq!(refused(links::create(&mut c, me(w.owner), w.club, 0, None, now()).await), Refusal::ExpiryInvalid);
    assert_eq!(refused(links::create(&mut c, me(w.owner), w.club, 48, None, now()).await), Refusal::ExpiryInvalid);
    assert_eq!(refused(links::create(&mut c, me(w.owner), w.club, 1, Some(0), now()).await), Refusal::UsesInvalid);
    assert_eq!(refused(links::create(&mut c, me(w.owner), w.club, 1, Some(1001), now()).await), Refusal::UsesInvalid);
    assert_eq!(Refusal::UsesInvalid.problem().detail.as_deref(), Some("A use limit is between 1 and 1000."));

    let made = links::create(&mut c, me(w.owner), w.club, 168, Some(5), now()).await.unwrap();
    assert_eq!(made.path.len(), "/invite/".len() + 32);
    assert_eq!((made.details.max_uses, made.details.uses, made.details.state), (Some(5), 0, State::Active));
    assert_eq!(made.details.created_by.as_ref().map(|p| p.id), Some(w.owner));
    assert_eq!(made.details.expires_at - made.details.created_at, Duration::days(7));
    let json = serde_json::to_value(&made).unwrap();
    assert_eq!(json["details"]["turnedOffByClubroomAt"], serde_json::Value::Null);
    assert_eq!(json["details"]["state"], "ACTIVE");

    // 20 working links at most
    for _ in 1..links::MAX_ACTIVE_PER_CLUB {
        links::create(&mut c, me(w.owner), w.club, 1, None, now()).await.unwrap();
    }
    assert_eq!(refused(links::create(&mut c, me(w.owner), w.club, 1, None, now()).await), Refusal::LimitReached);
    assert_eq!(
        Refusal::LimitReached.problem().detail.unwrap(),
        "This club already has 20 working invite links. Revoke one first."
    );

    // revoked: still listed, newest first; another club's link isn't found; again changes nothing
    let other = clubs::testing::club(&w.pool, w.owner, &[]).await;
    let theirs = links::create(&mut c, me(w.owner), other, 1, None, now()).await.unwrap();
    assert_eq!(
        refused(links::revoke(&mut c, me(w.owner), w.club, theirs.details.id, now()).await),
        Refusal::LinkNotFound
    );
    links::revoke(&mut c, me(w.owner), w.club, made.details.id, now()).await.unwrap();
    links::revoke(&mut c, me(w.owner), w.club, made.details.id, now()).await.unwrap();
    let listed = links::list(&mut c, me(w.owner), w.club, now()).await.unwrap();
    assert_eq!(listed.len(), 20);
    assert_eq!(listed.last().map(|l| (l.id, l.state)), Some((made.details.id, State::Revoked)));
    assert!(listed.windows(2).all(|p| p[0].created_at >= p[1].created_at), "newest first");
    // one ended 31 days ago is gone from the list
    sqlx::query("UPDATE membership.invite_links SET revoked_at = now() - interval '31 days' WHERE id = $1")
        .bind(made.details.id)
        .execute(&mut *c)
        .await
        .unwrap();
    assert_eq!(links::list(&mut c, me(w.owner), w.club, now()).await.unwrap().len(), 19);
    // #1486: turned off by Clubroom says when
    sqlx::query("UPDATE membership.invite_links SET revoked_at = now(), revoked_by_clubroom = true WHERE id = $1")
        .bind(listed[0].id)
        .execute(&mut *c)
        .await
        .unwrap();
    let turned_off = links::list(&mut c, me(w.owner), w.club, now()).await.unwrap();
    assert!(turned_off.iter().any(|l| l.id == listed[0].id && l.turned_off_by_clubroom_at.is_some()));

    // an archived club: its words, never the raw status
    status(&mut c, w.club, "ARCHIVED").await;
    let archived = refused(links::list(&mut c, me(w.owner), w.club, now()).await);
    assert_eq!(archived.problem().detail.as_deref(), Some("This club is archived."));
    assert_eq!(archived.problem().status, 422);
}

#[tokio::test]
async fn a_link_lets_people_in_once_and_counts_each_use() {
    let Some(w) = world("ilj").await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let made = links::create(&mut c, me(w.owner), w.club, 24, Some(2), now()).await.unwrap();
    let t = token(&made);
    let slug: String =
        sqlx::query_scalar("SELECT slug FROM club.clubs WHERE id = $1").bind(w.club).fetch_one(&mut *c).await.unwrap();

    // a pending request is withdrawn, the Member role given, the use counted and recorded
    sqlx::query(
        "INSERT INTO membership.join_requests (id, club_id, user_id, status, created_at)
         VALUES (gen_random_uuid(), $1, $2, 'PENDING', now())",
    )
    .bind(w.club)
    .bind(w.outsider)
    .execute(&mut *c)
    .await
    .unwrap();
    let joined = links::join(&mut c, me(w.outsider), &t, now()).await.unwrap();
    assert_eq!(joined.landing_path, format!("/c/{slug}"));
    assert!(clubs::is_active_member(&mut *c, w.club, w.outsider).await.unwrap());
    let request: (String, Option<Uuid>, i64) = sqlx::query_as(
        "SELECT status, decided_by, version FROM membership.join_requests WHERE club_id = $1 AND user_id = $2",
    )
    .bind(w.club)
    .bind(w.outsider)
    .fetch_one(&mut *c)
    .await
    .unwrap();
    assert_eq!(request, ("CANCELLED".to_owned(), Some(w.outsider), 1));
    assert_eq!(uses(&mut c, made.details.id).await, (1, 1));
    // already a member: the same membership, no use counted
    let again = links::join(&mut c, me(w.outsider), &t, now()).await.unwrap();
    assert_eq!(again.membership_id, joined.membership_id);
    assert_eq!(uses(&mut c, made.details.id).await, (1, 1));

    // the second use is the last
    let late = identity::test_person(&w.pool, "iljlate", None).await;
    let last = identity::test_person(&w.pool, "iljlast", None).await;
    links::join(&mut c, me(late), &t, now()).await.unwrap();
    assert_eq!(refused(links::join(&mut c, me(last), &t, now()).await), Refusal::UsedUp);
    assert_eq!(uses(&mut c, made.details.id).await, (2, 2));

    // gone, expired, revoked: each in its words
    assert_eq!(refused(links::join(&mut c, me(last), "not-a-token", now()).await), Refusal::LinkNotFound);
    assert_eq!(Refusal::LinkNotFound.problem().detail.as_deref(), Some("This invite link isn't available."));
    let expiring = links::create(&mut c, me(w.owner), w.club, 1, None, now()).await.unwrap();
    assert_eq!(
        refused(links::join(&mut c, me(last), &token(&expiring), now() + Duration::hours(2)).await),
        Refusal::Expired
    );
    links::revoke(&mut c, me(w.owner), w.club, expiring.details.id, now()).await.unwrap();
    assert_eq!(refused(links::join(&mut c, me(last), &token(&expiring), now()).await), Refusal::Revoked);
}

#[tokio::test]
async fn blocks_removals_and_a_club_not_taking_members_keep_people_out() {
    let Some(w) = world("ilb").await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let t = token(&links::create(&mut c, me(w.owner), w.club, 24, None, now()).await.unwrap());

    // #1142: blocked, named
    sqlx::query(
        "INSERT INTO membership.club_blocks (club_id, user_id, blocked_by, blocked_at) VALUES ($1, $2, $3, now())",
    )
    .bind(w.club)
    .bind(w.outsider)
    .bind(w.owner)
    .execute(&mut *c)
    .await
    .unwrap();
    let blocked = refused(links::join(&mut c, me(w.outsider), &t, now()).await);
    assert_eq!(blocked.problem().detail.unwrap(), format!("You can't join {}.", w.name));
    assert_eq!(blocked.problem().status, 403);
    let seen = links::preview(&mut c, &files(), me(w.outsider), &t, now()).await.unwrap();
    assert_eq!(seen.state, "REMOVED", "blocked reads as removed");

    // removed for moderation: never back through a link; a plain removal is
    sqlx::query(
        "UPDATE membership.memberships SET status = 'REMOVED', ended_at = now(), end_for_moderation = true
         WHERE club_id = $1 AND user_id = $2",
    )
    .bind(w.club)
    .bind(w.member)
    .execute(&mut *c)
    .await
    .unwrap();
    assert_eq!(refused(links::join(&mut c, me(w.member), &t, now()).await), Refusal::AfterRemoval);
    assert_eq!(links::preview(&mut c, &files(), me(w.member), &t, now()).await.unwrap().state, "REMOVED");
    sqlx::query("UPDATE membership.memberships SET end_for_moderation = false WHERE club_id = $1 AND user_id = $2")
        .bind(w.club)
        .bind(w.member)
        .execute(&mut *c)
        .await
        .unwrap();
    links::join(&mut c, me(w.member), &t, now()).await.unwrap();

    // a club that isn't active: the joining words (#1768)
    let late = identity::test_person(&w.pool, "ilblate", None).await;
    status(&mut c, w.club, "ARCHIVED").await;
    let archived = refused(links::join(&mut c, me(late), &t, now()).await);
    assert_eq!(archived.problem().detail.as_deref(), Some("This club is archived, so it isn't taking members."));
    assert_eq!(archived.problem().code, "CLUB_NOT_ACTIVE");
    status(&mut c, w.club, "PENDING_APPROVAL").await;
    let pending = refused(links::join(&mut c, me(late), &t, now()).await);
    assert_eq!(pending.problem().detail.as_deref(), Some("This club isn't taking members right now."));
}

#[tokio::test]
async fn a_links_pages_say_only_what_its_state_allows() {
    let Some(w) = world("ilp").await else { return };
    let mut c = w.pool.acquire().await.unwrap();
    let made = links::create(&mut c, me(w.owner), w.club, 24, None, now()).await.unwrap();
    let t = token(&made);

    // signed in: the club, its maker while a member, whether they're in
    let seen = links::preview(&mut c, &files(), me(w.outsider), &t, now()).await.unwrap();
    assert_eq!((seen.state.as_str(), seen.club_id, seen.already_member), ("ACTIVE", Some(w.club), false));
    let maker: String = sqlx::query_scalar("SELECT display_name FROM identity.users WHERE id = $1")
        .bind(w.owner)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(seen.inviter_name, Some(maker));
    assert_eq!(seen.member_count, Some(2), "the signed-in page counts every member");
    assert!(links::preview(&mut c, &files(), me(w.member), &t, now()).await.unwrap().already_member);

    // logged out: no inviter, the count only from 10
    let public = serde_json::to_value(links::public_preview(&mut c, &files(), &t, now()).await.unwrap()).unwrap();
    assert_eq!(public["state"], "ACTIVE");
    assert_eq!(public["club"]["name"], w.name.as_str());
    assert_eq!(public["club"]["memberCount"], serde_json::Value::Null);
    assert!(public["club"].get("inviterName").is_none());
    let card = links::card(&mut c, &files(), &t, now()).await.unwrap();
    assert_eq!(card.title, format!("{} on Clubroom", w.name));
    assert_eq!(card.description, format!("Join {0}, a club at 42 Lisboa.", w.name));
    sqlx::query("UPDATE club.clubs SET tagline = 'Loud and proud.' WHERE id = $1")
        .bind(w.club)
        .execute(&mut *c)
        .await
        .unwrap();
    for i in 0..8 {
        let more = identity::test_person(&w.pool, &format!("ilpm{i}"), None).await;
        links::join(&mut c, me(more), &t, now()).await.unwrap();
    }
    assert_eq!(links::card(&mut c, &files(), &t, now()).await.unwrap().description, "Loud and proud. 10 members.");
    let public = serde_json::to_value(links::public_preview(&mut c, &files(), &t, now()).await.unwrap()).unwrap();
    assert_eq!(public["club"]["memberCount"], 10);

    // a dead link names nothing; unknown neither
    let unknown = links::public_preview(&mut c, &files(), "nope", now()).await.unwrap();
    assert_eq!((unknown.state, unknown.club.is_none()), ("UNAVAILABLE", true));
    assert_eq!(refused(links::preview(&mut c, &files(), me(w.outsider), "nope", now()).await), Refusal::LinkNotFound);
    links::revoke(&mut c, me(w.owner), w.club, made.details.id, now()).await.unwrap();
    let dead = links::preview(&mut c, &files(), me(w.outsider), &t, now()).await.unwrap();
    assert_eq!((dead.state.as_str(), dead.club_id, dead.club_name), ("REVOKED", None, None));
    assert_eq!(links::public_preview(&mut c, &files(), &t, now()).await.unwrap().state, "UNAVAILABLE");
    assert_eq!(links::card(&mut c, &files(), &t, now()).await.unwrap(), links::Card::generic());

    // IL-1: the archive revoked it, and its pages say the club was archived
    status(&mut c, w.club, "ARCHIVED").await;
    assert_eq!(links::preview(&mut c, &files(), me(w.outsider), &t, now()).await.unwrap().state, "ARCHIVED");
    assert_eq!(links::public_preview(&mut c, &files(), &t, now()).await.unwrap().state, "ARCHIVED");
    assert_eq!(
        links::card(&mut c, &files(), &t, now()).await.unwrap().description,
        format!("{} was archived, so it isn't taking members.", w.name)
    );

    // a rejected club: nothing about it, logged out or in
    status(&mut c, w.club, "PENDING_APPROVAL").await;
    let fresh = token(&{
        sqlx::query("UPDATE club.clubs SET status = 'ACTIVE' WHERE id = $1")
            .bind(w.club)
            .execute(&mut *c)
            .await
            .unwrap();
        let made = links::create(&mut c, me(w.owner), w.club, 24, None, now()).await.unwrap();
        status(&mut c, w.club, "PENDING_APPROVAL").await;
        made
    });
    assert_eq!(links::preview(&mut c, &files(), me(w.outsider), &fresh, now()).await.unwrap().state, "PENDING");
    assert_eq!(
        links::card(&mut c, &files(), &fresh, now()).await.unwrap().description,
        format!("{} is moving to Clubroom. Opens soon.", w.name)
    );
    status(&mut c, w.club, "REJECTED").await;
    let rejected = links::preview(&mut c, &files(), me(w.outsider), &fresh, now()).await.unwrap();
    assert_eq!(
        (rejected.state.as_str(), rejected.inviter_name, rejected.member_count),
        ("CLUB_NOT_ACTIVE", None, None)
    );
    assert_eq!(links::public_preview(&mut c, &files(), &fresh, now()).await.unwrap().state, "UNAVAILABLE");
    assert_eq!(links::card(&mut c, &files(), &fresh, now()).await.unwrap(), links::Card::generic());
}
