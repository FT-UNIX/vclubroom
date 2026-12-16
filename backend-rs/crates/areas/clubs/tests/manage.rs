//! #596 slice A against a real database: managing spaces and channels as Java's `SpaceService` does, and reading them
//! as `SpaceQueryService` does. Skipped without `TEST_DATABASE_URL`.

use clubs::Actor;
use clubs::manage::{self, Change, Error, Kind, Level, NewSpace, Refusal, Rule};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

fn rule(level: Level, groups: &[Uuid]) -> Rule {
    Rule { level, groups: groups.to_vec() }
}

fn new_space(name: &str, read: Rule, write: Rule) -> NewSpace {
    NewSpace { name: name.into(), description: Some("  ".into()), read, write }
}

fn me(user: Uuid) -> Actor {
    Actor { user, admin: false }
}

/// A role holding these permissions, given to `who`.
async fn give(conn: &mut PgConnection, club: Uuid, who: Uuid, permissions: &[&str]) {
    let role = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO membership.club_roles (id, club_id, name, color, permissions, position, created_at)
         VALUES ($1, $2, $3, 'gray', $4, 5, now())",
    )
    .bind(role)
    .bind(club)
    .bind(format!("Role {}", &role.simple().to_string()[..12]))
    .bind(permissions.iter().map(|p| (*p).to_owned()).collect::<Vec<_>>())
    .execute(&mut *conn)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO membership.membership_roles (membership_id, role_id)
         SELECT id, $3 FROM membership.memberships WHERE club_id = $1 AND user_id = $2 AND status = 'ACTIVE'",
    )
    .bind(club)
    .bind(who)
    .bind(role)
    .execute(&mut *conn)
    .await
    .unwrap();
}

#[tokio::test]
async fn spaces_are_made_named_moved_and_archived_as_java_does() {
    let Some(pool) = platform::testing::database().await else { return };
    let (owner, member) = (Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[member]).await;
    let mut c = pool.acquire().await.unwrap();
    let now = OffsetDateTime::now_utc();
    let members = || rule(Level::ClubMembers, &[]);

    // R-23: a public write rule under a members-only read rule becomes the read rule
    let board =
        manage::create(&mut c, me(owner), club, &new_space(" Board room ", members(), rule(Level::Public, &[])), now)
            .await
            .unwrap();
    assert_eq!(board.slug, "board-room");
    let view = manage::space(&mut c, me(owner), board.id).await.unwrap();
    assert_eq!((view.name.as_str(), view.write_level, view.description), ("Board room", Level::ClubMembers, None));

    // Java's order of refusals: permission, then the name, then the rules
    let denied = refused(manage::create(&mut c, me(member), club, &new_space("X", members(), members()), now).await);
    assert!(matches!(denied, Refusal::PermissionDenied(_)), "{denied:?}");
    // #1768: the person's words, the code in a field
    let p = denied.problem();
    assert_eq!((p.status, p.extensions.get("permission").map(String::as_str)), (403, Some("SPACE_MANAGE")));
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(club).fetch_one(&pool).await.unwrap();
    assert_eq!(p.detail, Some(format!("You need the “Manage spaces” permission in {name} for this.")));
    assert_eq!(
        refused(manage::create(&mut c, me(owner), club, &new_space("!!", members(), members()), now).await),
        Refusal::NameNeedsLetters
    );
    assert_eq!(
        refused(manage::create(&mut c, me(owner), club, &new_space("BOARD ROOM", members(), members()), now).await),
        Refusal::SpaceNameTaken
    );
    let groups = rule(Level::Groups, &[]);
    assert_eq!(
        refused(manage::create(&mut c, me(owner), club, &new_space("G", groups, members()), now).await),
        Refusal::EmptyGroupRule
    );
    let elsewhere = clubs::testing::group(&pool, clubs::testing::club(&pool, Uuid::now_v7(), &[]).await, &[]).await;
    let foreign = rule(Level::Groups, &[elsewhere]);
    assert_eq!(
        refused(manage::create(&mut c, me(owner), club, &new_space("G", foreign, members()), now).await),
        Refusal::GroupNotUsable
    );

    // Moving puts it first; the others shift
    let lounge =
        manage::create(&mut c, me(owner), club, &new_space("Lounge", members(), members()), now).await.unwrap();
    manage::update(&mut c, me(owner), lounge.id, &Change { position: Some(0), ..Change::default() }).await.unwrap();
    let order: Vec<String> =
        manage::list(&mut c, me(owner), club, false).await.unwrap().into_iter().map(|s| s.slug).collect();
    assert_eq!(order.first().map(String::as_str), Some("lounge"));

    // Channels: added at the end, renamed (the slug stays), archived and hidden unless asked for
    let chat = manage::add_channel(&mut c, me(owner), board.id, Kind::Chat, "Talk", now).await.unwrap();
    assert_eq!(
        refused(manage::add_channel(&mut c, me(owner), board.id, Kind::Forum, "talk", now).await),
        Refusal::ChannelNameTaken
    );
    manage::change_channel(&mut c, me(owner), chat.id, Some("  Chatter "), None).await.unwrap();
    let seen = manage::channel(&mut c, me(member), chat.id).await.unwrap();
    assert_eq!((seen.name.as_str(), seen.slug.as_str(), seen.can_write), ("Chatter", "talk", true));
    manage::archive_channel(&mut c, me(owner), chat.id, now).await.unwrap();
    let listed = manage::space(&mut c, me(member), board.id).await.unwrap();
    assert!(listed.channels.iter().all(|ch| ch.id != chat.id), "an archived channel is hidden from a member");
    let archived = manage::list(&mut c, me(owner), club, true).await.unwrap();
    let on_board = archived.iter().find(|s| s.id == board.id).unwrap();
    assert!(on_board.channels.iter().any(|ch| ch.id == chat.id && ch.archived && !ch.can_write), "the owner sees it");

    // Archiving a space hides it from members; asking for archived ones only helps who sees them
    manage::archive(&mut c, me(owner), lounge.id, now).await.unwrap();
    assert!(manage::list(&mut c, me(member), club, true).await.unwrap().iter().all(|s| s.id != lounge.id));
    assert!(manage::list(&mut c, me(owner), club, true).await.unwrap().iter().any(|s| s.id == lounge.id && s.archived));
    assert_eq!(refused(manage::space(&mut c, me(member), lounge.id).await), Refusal::SpaceReadDenied);
    assert_eq!(refused(manage::space(&mut c, me(member), Uuid::now_v7()).await), Refusal::SpaceNotFound);
    assert_eq!(refused(manage::channel(&mut c, me(member), Uuid::now_v7()).await), Refusal::ChannelNotFound);

    // E47-S03: a link into the archived lounge's channel, for a member who could have read it
    let notice_slug = manage::add_channel(&mut c, me(owner), board.id, Kind::Forum, "Minutes", now).await.unwrap();
    manage::archive_channel(&mut c, me(owner), notice_slug.id, now).await.unwrap();
    let notice = manage::archived_notice(&mut c, me(member), club, "board-room", "minutes").await.unwrap();
    assert_eq!(notice.map(|n| (n.name, n.space_name)), Some(("Minutes".to_owned(), "Board room".to_owned())));
    assert!(manage::archived_notice(&mut c, me(member), club, "board-room", "nope").await.unwrap().is_none());
}

/// #1519: managing spaces doesn't open one: a manager outside a group-only space can't change it or its channels;
/// `SPACE_ACCESS_ALL` reads it; an admin passes.
#[tokio::test]
async fn a_space_manager_outside_a_group_space_cant_open_it() {
    let Some(pool) = platform::testing::database().await else { return };
    let (owner, manager, all) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[manager, all]).await;
    let board = clubs::testing::group(&pool, club, &[owner]).await;
    let room = clubs::testing::space(&pool, club, "GROUPS", &[board]).await;
    let mut c = pool.acquire().await.unwrap();
    give(&mut c, club, manager, &["SPACE_MANAGE"]).await;
    give(&mut c, club, all, &["SPACE_MANAGE", "SPACE_ACCESS_ALL"]).await;
    let open = Change { read: Some(rule(Level::ClubMembers, &[])), ..Change::default() };
    assert_eq!(refused(manage::update(&mut c, me(manager), room, &open).await), Refusal::SpaceReadDenied);
    let now = OffsetDateTime::now_utc();
    assert_eq!(
        refused(manage::add_channel(&mut c, me(manager), room, Kind::Chat, "Way in", now).await),
        Refusal::SpaceReadDenied
    );
    manage::update(&mut c, me(all), room, &Change { name: Some("Board".into()), ..Change::default() }).await.unwrap();
    let admin = Actor { user: Uuid::now_v7(), admin: true };
    manage::archive(&mut c, admin, room, now).await.unwrap();
    sqlx::query("UPDATE club.clubs SET status = 'ARCHIVED' WHERE id = $1").bind(club).execute(&mut *c).await.unwrap();
    let archived = refused(manage::update(&mut c, me(owner), room, &Change::default()).await);
    assert_eq!(archived, Refusal::ClubNotActive("ARCHIVED".into()));
    assert_eq!(archived.problem().detail.as_deref(), Some("This club is archived."), "#1768: never the raw status");
}

/// #1119 (the code review): to an outsider a waiting club's space and channel don't exist, as a missing one; its members
/// and administrators read them.
#[tokio::test]
async fn a_hidden_club_s_space_reads_as_no_such_space() {
    let Some(pool) = platform::testing::database().await else { return };
    let (owner, stranger) = (Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[]).await;
    let hall = clubs::testing::space(&pool, club, "PUBLIC", &[]).await;
    let mut c = pool.acquire().await.unwrap();
    let now = OffsetDateTime::now_utc();
    let chat = manage::add_channel(&mut c, me(owner), hall, Kind::Chat, "Talk", now).await.unwrap().id;
    sqlx::query("UPDATE club.clubs SET status = 'PENDING_APPROVAL' WHERE id = $1")
        .bind(club)
        .execute(&mut *c)
        .await
        .unwrap();

    assert_eq!(refused(manage::space(&mut c, me(stranger), hall).await), Refusal::SpaceNotFound);
    assert_eq!(refused(manage::channel(&mut c, me(stranger), chat).await), Refusal::ChannelNotFound);
    assert_eq!(
        refused(manage::space(&mut c, me(stranger), Uuid::now_v7()).await),
        Refusal::SpaceNotFound,
        "the same answer"
    );
    manage::space(&mut c, me(owner), hall).await.unwrap();
    manage::channel(&mut c, Actor { user: stranger, admin: true }, chat).await.unwrap();
}
