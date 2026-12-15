//! #596 slice C against a real database: roles (U-299 A, BR-10, BR-14) and groups (#1519, BR-13, campus groups) as
//! Java's `RoleService`, `ClubGroupService` and `CampusGroupService` decide. Skipped without `TEST_DATABASE_URL`.

use std::collections::HashSet;

use clubs::Actor;
use clubs::groups::{self, RemoveError};
use clubs::roles::{self, Change, Perms};
use sqlx::PgConnection;
use time::OffsetDateTime;
use uuid::Uuid;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn me(user: Uuid) -> Actor {
    Actor { user, admin: false }
}

fn refused(r: Result<impl std::fmt::Debug, roles::Error>) -> roles::Refusal {
    match r {
        Err(roles::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

fn group_refused(r: Result<impl std::fmt::Debug, groups::Error>) -> groups::Refusal {
    match r {
        Err(groups::Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

async fn role_id(conn: &mut PgConnection, club: Uuid, system: &str) -> Uuid {
    sqlx::query_scalar("SELECT id FROM membership.club_roles WHERE club_id = $1 AND system_role = $2")
        .bind(club)
        .bind(system)
        .fetch_one(&mut *conn)
        .await
        .unwrap()
}

#[tokio::test]
async fn roles_stay_below_whoever_makes_or_gives_them() {
    let Some(pool) = platform::testing::database().await else { return };
    let (owner, manager, member) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[manager, member]).await;
    let mut c = pool.acquire().await.unwrap();

    // The owner makes a manager role (two permissions) and gives it
    let managers = roles::create(
        &mut c,
        me(owner),
        club,
        " Managers ",
        Some("#123abc"),
        &Perms::of(["ROLE_MANAGE", "MEMBER_REMOVE"]),
        now(),
    )
    .await
    .unwrap();
    assert_eq!(
        (managers.name.as_str(), managers.permissions.clone()),
        ("Managers", vec!["MEMBER_REMOVE", "ROLE_MANAGE"])
    );
    let wanted: HashSet<Uuid> = [managers.id].into();
    let held = roles::assign(&mut c, me(owner), club, manager, &wanted).await.unwrap();
    assert!(held.contains(&managers.id));

    // BR-14: never a permission you don't have; U-299 A: never your own level
    assert_eq!(
        refused(roles::create(&mut c, me(manager), club, "Events", None, &Perms::of(["EVENT_MANAGE"]), now()).await),
        roles::Refusal::PermissionEscalation
    );
    assert_eq!(
        refused(
            roles::create(
                &mut c,
                me(manager),
                club,
                "Twins",
                None,
                &Perms::of(["ROLE_MANAGE", "MEMBER_REMOVE"]),
                now()
            )
            .await
        ),
        roles::Refusal::RoleWouldEqualYou("Twins".into())
    );
    let helpers =
        roles::create(&mut c, me(manager), club, "Helpers", None, &Perms::of(["MEMBER_REMOVE"]), now()).await.unwrap();
    assert!(helpers.can_act);
    assert_eq!(
        refused(roles::create(&mut c, me(owner), club, "helpers", None, &Perms::default(), now()).await),
        roles::Refusal::RoleNameTaken
    );
    // The manager can't change their own role (level with them), nor the owner's, nor rename Member
    assert_eq!(
        refused(
            roles::update(
                &mut c,
                me(manager),
                club,
                managers.id,
                &Change { name: Some("Bosses".into()), ..Change::default() }
            )
            .await
        ),
        roles::Refusal::RoleNotBelowYou("Managers".into())
    );
    let member_role = role_id(&mut c, club, "MEMBER").await;
    assert_eq!(
        refused(
            roles::update(
                &mut c,
                me(owner),
                club,
                member_role,
                &Change { name: Some("Folk".into()), ..Change::default() }
            )
            .await
        ),
        roles::Refusal::SystemRoleImmutable("System roles cannot be renamed.")
    );
    let owner_role = role_id(&mut c, club, "OWNER").await;
    assert_eq!(
        refused(roles::delete(&mut c, me(owner), club, owner_role).await),
        roles::Refusal::SystemRoleImmutable("System roles cannot be deleted.")
    );
    assert_eq!(
        refused(roles::assign(&mut c, me(owner), club, member, &[owner_role].into()).await),
        roles::Refusal::RoleNotAssignable
    );
    // Giving the manager's own powers to a member would make them level with the manager
    assert!(matches!(
        refused(roles::assign(&mut c, me(manager), club, member, &[managers.id].into()).await),
        roles::Refusal::MemberWouldEqualYou(_)
    ));
    roles::assign(&mut c, me(manager), club, member, &[helpers.id].into()).await.unwrap();
    // Members see the roles; a stranger doesn't
    assert_eq!(roles::list(&mut c, me(member), club).await.unwrap().len(), 4);
    assert_eq!(refused(roles::list(&mut c, me(Uuid::now_v7()), club).await), roles::Refusal::MembersOnly);
    // Deleting a role takes it from whoever held it
    roles::delete(&mut c, me(owner), club, helpers.id).await.unwrap();
    let held: i64 = sqlx::query_scalar("SELECT count(*) FROM membership.membership_roles WHERE role_id = $1")
        .bind(helpers.id)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert_eq!(held, 0);
}

#[tokio::test]
async fn groups_follow_their_spaces_and_the_club() {
    let Some(pool) = platform::testing::database().await else { return };
    let (owner, manager, member) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[manager, member]).await;
    let mut c = pool.acquire().await.unwrap();
    let grm = roles::create(
        &mut c,
        me(owner),
        club,
        "Group managers",
        None,
        &Perms::of(["GROUP_MANAGE", "MEMBER_REMOVE"]),
        now(),
    )
    .await
    .unwrap();
    roles::assign(&mut c, me(owner), club, manager, &[grm.id].into()).await.unwrap();

    let board = groups::create(&mut c, me(owner), club, "Board", None, now()).await.unwrap();
    assert_eq!((board.slug.as_str(), board.can_edit), ("board", true));
    let again = groups::create(&mut c, me(owner), club, "board", None, now()).await;
    assert_eq!(group_refused(again), groups::Refusal::NameTaken { campus: false });
    let room = clubs::testing::space(&pool, club, "GROUPS", &[board.id]).await;

    // #1519: the group behind a space the manager can't read stays shut to them
    let theirs = groups::list(&mut c, me(manager), club).await.unwrap();
    assert!(theirs.iter().any(|g| g.id == board.id && !g.can_edit));
    let add = groups::add_member(&mut c, me(manager), club, board.id, manager, now()).await;
    assert_eq!(group_refused(add), groups::Refusal::GivesMoreThanYouHave("Board".into()));
    // BR-13: only members of the club
    let stranger = groups::add_member(&mut c, me(owner), club, board.id, Uuid::now_v7(), now()).await;
    assert_eq!(group_refused(stranger), groups::Refusal::NotAMember);
    groups::add_member(&mut c, me(owner), club, board.id, member, now()).await.unwrap();
    groups::add_member(&mut c, me(owner), club, board.id, member, now()).await.unwrap(); // nothing changes
    assert_eq!(groups::list(&mut c, me(member), club).await.unwrap()[0].member_count, 1);
    // Taking out someone above you is refused by roles
    groups::add_member(&mut c, me(owner), club, board.id, manager, now()).await.unwrap();
    let up = groups::remove_member(&mut c, me(member), club, board.id, manager).await;
    assert!(matches!(up, Err(RemoveError::Groups(_) | RemoveError::Roles(_))), "{up:?}");

    // Deleting it takes it out of the space's rules
    groups::delete(&mut c, me(owner), club, board.id).await.unwrap();
    let left: Vec<Uuid> = sqlx::query_scalar("SELECT read_group_ids FROM space.spaces WHERE id = $1")
        .bind(room)
        .fetch_one(&mut *c)
        .await
        .unwrap();
    assert!(left.is_empty(), "{left:?}");
}

#[tokio::test]
async fn synced_campus_groups_refuse_every_change() {
    let Some(pool) = platform::testing::database().await else { return };
    let mut c = pool.acquire().await.unwrap();
    let admin = Uuid::now_v7();
    let name = format!("Tutors {}", Uuid::now_v7().simple());
    let made = groups::campus_create(&mut c, admin, &name, Some("  "), now()).await.unwrap();
    assert!(made.slug.starts_with("manual-tutors-"), "{}", made.slug);
    assert_eq!(made.description, None);
    let again = groups::campus_create(&mut c, admin, &name.to_uppercase(), None, now()).await;
    assert_eq!(group_refused(again), groups::Refusal::NameTaken { campus: true });
    let synced = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO groups.groups (id, scope, name, slug, source, created_at) VALUES ($1, 'CAMPUS', $2, $3, 'SYNCED', now())",
    )
    .bind(synced)
    .bind(format!("Pool {synced}"))
    .bind(format!("pool-{synced}"))
    .execute(&mut *c)
    .await
    .unwrap();
    assert_eq!(group_refused(groups::campus_update(&mut c, synced, Some("X"), None).await), groups::Refusal::Synced);
    assert_eq!(
        group_refused(groups::campus_add(&mut c, admin, made.id, Uuid::now_v7(), now()).await),
        groups::Refusal::UserNotFound
    );
    let gone = groups::campus_delete(&mut c, made.id).await.unwrap();
    assert_eq!(gone.name, name);
    assert!(groups::campus_list(&mut c).await.unwrap().iter().all(|g| g.id != made.id));
}

/// The `notify.requested` rows for `user` about roles in `club`: (title, body).
async fn role_notices(conn: &mut PgConnection, club: Uuid, user: Uuid) -> Vec<(String, String)> {
    sqlx::query_as(
        "SELECT payload->'draft'->>'title', payload->'draft'->>'body' FROM outbox.messages
          WHERE kind = 'notify.requested' AND payload->'draft'->>'type' = 'CLUB_ROLES_CHANGED'
            AND payload->'draft'->>'dedupKey' LIKE 'CLUB_ROLES_CHANGED:' || $1 || ':' || $2 || ':%' ORDER BY id",
    )
    .bind(club.to_string())
    .bind(user.to_string())
    .fetch_all(&mut *conn)
    .await
    .unwrap()
}

/// #1070 (LM-4, the code review on C): a member is told which roles they gained or lost, by name and in the club's
/// order, and by whom; a deleted role's holders are told it went; nobody is told of their own change.
#[tokio::test]
async fn members_are_told_which_roles_they_gained_and_lost() {
    let Some(pool) = platform::testing::database().await else { return };
    // the owner is a person with a name (the body names who changed them)
    let (owner, member) = (identity::test_person(&pool, "own", None).await, Uuid::now_v7());
    let club = clubs::testing::club(&pool, owner, &[member]).await;
    let mut c = pool.acquire().await.unwrap();
    let name: String =
        sqlx::query_scalar("SELECT name FROM club.clubs WHERE id = $1").bind(club).fetch_one(&mut *c).await.unwrap();
    let perms = Perms::of(["EVENT_MANAGE"]);
    let a = roles::create(&mut c, me(owner), club, "Moderator", None, &perms, now()).await.unwrap().id;
    let b = roles::create(&mut c, me(owner), club, "Event lead", None, &perms, now()).await.unwrap().id;

    roles::assign(&mut c, me(owner), club, member, &[b, a].into()).await.unwrap();
    roles::assign(&mut c, me(owner), club, member, &[b].into()).await.unwrap();
    roles::assign(&mut c, me(owner), club, member, &[b].into()).await.unwrap(); // nothing changed: no notice
    roles::assign(&mut c, me(owner), club, owner, &[a].into()).await.unwrap(); // their own: no notice
    roles::delete(&mut c, me(owner), club, b).await.unwrap();

    let told = role_notices(&mut c, club, member).await;
    let titles: Vec<&str> = told.iter().map(|(t, _)| t.as_str()).collect();
    assert_eq!(
        titles,
        [
            format!("You now have the Moderator and Event lead roles in {name}"),
            format!("You no longer have the Moderator role in {name}"),
            format!("You no longer have the Event lead role in {name}"),
        ]
    );
    assert!(
        told.iter().all(|(_, body)| body.starts_with("Name own-") && body.ends_with(" changed your roles.")),
        "{told:?}"
    );
    assert!(role_notices(&mut c, club, owner).await.is_empty(), "nobody is told of their own change");
}
