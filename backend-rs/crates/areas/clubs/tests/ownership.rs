//! #596 slice D against a real database: ownership invitations, transfer, stepping down, the administrators' rescue
//! and the shared admission, as Java's `OwnershipService` and `MembershipAdmission` decide. Skipped without
//! `TEST_DATABASE_URL`.

use clubs::Actor;
use clubs::ownership::{self, Error, Refusal};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

fn now() -> OffsetDateTime {
    OffsetDateTime::now_utc()
}

fn me(user: Uuid) -> Actor {
    Actor { user, admin: false }
}

fn refused<T: std::fmt::Debug>(r: Result<T, Error>) -> Refusal {
    match r {
        Err(Error::Refused(r)) => r,
        other => panic!("not a refusal: {other:?}"),
    }
}

async fn owners(conn: &mut PgConnection, club: Uuid) -> Vec<Uuid> {
    let mut found: Vec<Uuid> = sqlx::query_scalar(
        "SELECT m.user_id FROM membership.memberships m JOIN membership.membership_roles mr ON mr.membership_id = m.id
         JOIN membership.club_roles r ON r.id = mr.role_id
         WHERE m.club_id = $1 AND m.status = 'ACTIVE' AND r.system_role = 'OWNER'",
    )
    .bind(club)
    .fetch_all(&mut *conn)
    .await
    .unwrap();
    found.sort_unstable();
    found
}

/// The notices asked of notify for this club: (recipients, title, body).
async fn notices(conn: &mut PgConnection, club: Uuid) -> Vec<(Vec<Uuid>, String, Option<String>)> {
    let rows: Vec<serde_json::Value> = sqlx::query_scalar(
        "SELECT payload FROM outbox.messages WHERE kind = 'notify.requested' AND payload->'draft'->'data'->>'clubId' = $1
         ORDER BY id",
    )
    .bind(club.to_string())
    .fetch_all(&mut *conn)
    .await
    .unwrap();
    rows.into_iter()
        .map(|r| {
            let to = r["recipients"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().parse().unwrap()).collect();
            (to, r["draft"]["title"].as_str().unwrap().to_owned(), r["draft"]["body"].as_str().map(str::to_owned))
        })
        .collect()
}

async fn outbox(conn: &mut PgConnection, kind: &str, club: Uuid) -> i64 {
    sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = $1 AND (payload->>'clubId' = $2 OR payload->'draft'->'data'->>'clubId' = $2)",
    )
    .bind(kind)
    .bind(club.to_string())
    .fetch_one(&mut *conn)
    .await
    .unwrap()
}

#[tokio::test]
async fn an_invitation_makes_a_co_owner_and_a_transfer_steps_the_inviter_down() {
    let Some(pool) = platform::testing::database().await else { return };
    let (ana, rui, eva) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, ana, &[rui]).await;
    let mut c = pool.acquire().await.unwrap();

    assert_eq!(refused(ownership::invite(&mut c, me(rui), club, ana, false, now()).await), Refusal::NotOwner);
    assert_eq!(refused(ownership::invite(&mut c, me(ana), club, eva, false, now()).await), Refusal::InviteeNotMember);
    assert_eq!(refused(ownership::invite(&mut c, me(ana), club, ana, false, now()).await), Refusal::AlreadyOwner);
    let invitation = ownership::invite(&mut c, me(ana), club, rui, true, now()).await.unwrap();
    assert_eq!(refused(ownership::invite(&mut c, me(ana), club, rui, false, now()).await), Refusal::InvitationPending);
    assert_eq!(outbox(&mut c, ownership::NOTIFY_REQUESTED, club).await, 1, "the invitee hears of it");
    assert_eq!(ownership::mine(&mut c, me(rui)).await.unwrap().len(), 1);
    assert_eq!(ownership::of_club(&mut c, me(ana), club).await.unwrap().len(), 1);
    assert_eq!(refused(ownership::of_club(&mut c, me(rui), club).await), Refusal::NotOwnerToSee);
    // someone else's invitation is "not found"
    assert_eq!(refused(ownership::accept(&mut c, me(eva), invitation, now()).await), Refusal::InvitationNotFound);

    ownership::accept(&mut c, me(rui), invitation, now()).await.unwrap();
    assert_eq!(owners(&mut c, club).await, [rui], "a transfer: Ana stepped down");
    // HO-5 (NT-1): the invitee was asked to take it over; Ana hears she handed it over; Rui, who accepted, hears nothing
    let said = notices(&mut c, club).await;
    assert!(said[0].1.contains(" invited you to take over "), "{said:?}");
    assert!(said[0].2.as_deref().is_some_and(|b| b.ends_with(" steps down. Answer within 7 days.")), "{said:?}");
    assert_eq!(said.len(), 2, "{said:?}");
    assert_eq!(said[1].0, [ana]);
    assert!(said[1].1.starts_with("You handed ") && said[1].1.ends_with(" over"), "{said:?}");
    assert!(said[1].2.as_deref().is_some_and(|b| b.ends_with(" owns it now.")), "{said:?}");
    assert_eq!(outbox(&mut c, ownership::OWNER_ADDED, club).await, 1);
    assert_eq!(outbox(&mut c, ownership::OWNER_STEPPED_DOWN, club).await, 1);
    assert_eq!(refused(ownership::decline(&mut c, me(rui), invitation, now()).await), Refusal::InvitationNotPending);
    // BR-04: the last owner can't step down
    let last = refused(ownership::step_down(&mut c, me(rui), club, now()).await);
    assert_eq!(last, Refusal::LastOwner);
    assert_eq!(last.problem().status, 409, "#1768");
    assert_eq!(refused(ownership::step_down(&mut c, me(ana), club, now()).await), Refusal::YouAreNotOwner);
}

#[tokio::test]
async fn an_expired_invitation_is_refused_and_leaves_the_lists() {
    let Some(pool) = platform::testing::database().await else { return };
    let (ana, rui) = (Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, ana, &[rui]).await;
    let mut c = pool.acquire().await.unwrap();
    let invitation = ownership::invite(&mut c, me(ana), club, rui, false, now()).await.unwrap();
    let later = now() + ownership::VALIDITY + Duration::minutes(1);
    assert_eq!(refused(ownership::accept(&mut c, me(rui), invitation, later).await), Refusal::InvitationExpired);
    assert!(ownership::expire_due(&mut c, later).await.unwrap() >= 1);
    assert!(ownership::mine(&mut c, me(rui)).await.unwrap().is_empty(), "nothing left waiting for Rui");
}

#[tokio::test]
async fn an_admin_rescue_admits_and_crowns_and_never_leaves_a_club_ownerless() {
    let Some(pool) = platform::testing::database().await else { return };
    let (ana, newcomer, blocked) = (Uuid::now_v7(), Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, ana, &[]).await;
    let mut c = pool.acquire().await.unwrap();
    let admin = Actor { user: Uuid::now_v7(), admin: true };
    assert_eq!(
        refused(ownership::assign_owner(&mut c, me(ana), club, newcomer, "Rescue", now()).await),
        Refusal::AdminOnly
    );

    // Not a member: admitted first (the shared admission), then made owner; a second time changes nothing
    assert!(ownership::assign_owner(&mut c, admin, club, newcomer, "Rescue", now()).await.unwrap(), "changed");
    assert!(
        !ownership::assign_owner(&mut c, admin, club, newcomer, "Rescue", now()).await.unwrap(),
        "nothing to audit"
    );
    let mut expected = vec![ana, newcomer];
    expected.sort_unstable();
    assert_eq!(owners(&mut c, club).await, expected);
    assert_eq!(outbox(&mut c, clubs::admission::MEMBER_JOINED, club).await, 1, "discovery recounts once");
    let joined: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM outbox.messages WHERE kind = 'social.activity' AND payload->>'kind' = 'JOINED_CLUB'
           AND payload->>'actorId' = $1",
    )
    .bind(newcomer.to_string())
    .fetch_one(&mut *c)
    .await
    .unwrap();
    assert_eq!(joined, 1, "the feed's join row");

    // #1142: someone blocked from the club isn't picked
    sqlx::query(
        "INSERT INTO membership.club_blocks (club_id, user_id, blocked_by, blocked_at) VALUES ($1, $2, $3, now())",
    )
    .bind(club)
    .bind(blocked)
    .bind(ana)
    .execute(&mut *c)
    .await
    .unwrap();
    assert!(matches!(
        refused(ownership::assign_owner(&mut c, admin, club, blocked, "Rescue", now()).await),
        Refusal::ClubBlocked(_)
    ));

    // Removing: never the last
    ownership::remove_owner(&mut c, admin, club, newcomer, "Cleanup", now()).await.unwrap();
    let said = notices(&mut c, club).await;
    let made = said
        .iter()
        .find(|(to, t, _)| to == &vec![newcomer] && t.starts_with("You're now an owner of "))
        .expect("made one");
    assert_eq!(made.2.as_deref(), Some("A Clubroom admin made you an owner. Reason: \u{201c}Rescue\u{201d}."));
    assert!(
        said.iter().any(|(to, t, _)| to == &vec![ana] && t.contains(" is now an owner of ")),
        "Ana hears who joined her: {said:?}"
    );
    let removed = said.iter().find(|(_, t, _)| t.starts_with("You're no longer an owner of ")).expect("removed");
    assert!(removed.2.as_deref().is_some_and(|b| b.ends_with("Reason: \u{201c}Cleanup\u{201d}.")), "{said:?}");
    assert_eq!(refused(ownership::remove_owner(&mut c, admin, club, ana, "Cleanup", now()).await), Refusal::LastOwner);
    assert_eq!(
        refused(ownership::remove_owner(&mut c, admin, club, newcomer, "Cleanup", now()).await),
        Refusal::OwnerNotFound
    );
}

/// The code review: the answer is the gate. A withdrawn invitation can't be accepted after all, and two acceptances at
/// once make one owner, never a 500.
#[tokio::test]
async fn a_withdrawn_invitation_stays_withdrawn_and_one_acceptance_wins() {
    let Some(pool) = platform::testing::database().await else { return };
    let (ana, rui) = (Uuid::now_v7(), Uuid::now_v7());
    let club = clubs::testing::club(&pool, ana, &[rui]).await;
    let mut c = pool.acquire().await.unwrap();

    // Withdrawn: accepting it after is refused, and leaves no Owner role
    let first = ownership::invite(&mut c, me(ana), club, rui, false, now()).await.unwrap();
    ownership::revoke(&mut c, me(ana), first, now()).await.unwrap();
    assert_eq!(refused(ownership::accept(&mut c, me(rui), first, now()).await), Refusal::InvitationNotPending);
    assert_eq!(owners(&mut c, club).await, [ana], "no Owner role for Rui");

    // Two acceptances at once: one wins, the other is refused (not a 500), and Rui holds Owner once
    let second = ownership::invite(&mut c, me(ana), club, rui, false, now()).await.unwrap();
    let race = |pool: sqlx::PgPool| async move {
        let mut tx = pool.begin().await.unwrap();
        let r = ownership::accept(&mut tx, me(rui), second, now()).await;
        if r.is_ok() {
            tx.commit().await.unwrap();
        }
        r
    };
    let (a, b) = tokio::join!(tokio::spawn(race(pool.clone())), tokio::spawn(race(pool.clone())));
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(usize::from(a.is_ok()) + usize::from(b.is_ok()), 1, "{a:?} {b:?}");
    let lost = if a.is_ok() { b } else { a };
    assert!(
        matches!(refused(lost), Refusal::InvitationNotPending | Refusal::AlreadyYourOwner(_)),
        "the second is told it's done"
    );
    let mut expected = vec![ana, rui];
    expected.sort_unstable();
    assert_eq!(owners(&mut c, club).await, expected);
}

/// The code review: a disabled (or merged) account isn't made an owner.
#[tokio::test]
async fn an_admin_rescue_refuses_a_disabled_account() {
    let Some(pool) = platform::testing::database().await else { return };
    let ana = Uuid::now_v7();
    let club = clubs::testing::club(&pool, ana, &[]).await;
    let gone = identity::test_person(&pool, "gone", None).await;
    sqlx::query("UPDATE identity.users SET status = 'DISABLED' WHERE id = $1").bind(gone).execute(&pool).await.unwrap();
    let mut c = pool.acquire().await.unwrap();
    let admin = Actor { user: Uuid::now_v7(), admin: true };
    assert!(matches!(
        refused(ownership::assign_owner(&mut c, admin, club, gone, "Rescue", now()).await),
        Refusal::AccountDisabled(_)
    ));
    assert_eq!(owners(&mut c, club).await, [ana]);
}

/// #1194 (U-191 A, FD-13b), #1808: a guest from another campus can't be invited to own a club, can't accept an
/// invitation sent before their campus changed, and an admin can't make them an owner. The stored campus alone decides.
#[tokio::test]
async fn a_guest_never_becomes_an_owner() {
    let Some(pool) = platform::testing::database().await else { return };
    let campus = |who: Uuid, id: Option<i64>| {
        let pool = pool.clone();
        async move {
            sqlx::query("UPDATE identity.users SET ft_campus_id = $2 WHERE id = $1")
                .bind(who)
                .bind(id)
                .execute(&pool)
                .await
                .unwrap();
        }
    };
    let gus = identity::test_person(&pool, "gus", None).await;
    let ana = identity::test_person(&pool, "anamoved", None).await;
    let lou = identity::test_person(&pool, "loulocal", None).await;
    campus(gus, Some(58)).await;
    campus(ana, Some(identity::HOME_CAMPUS_ID)).await;
    let lia = Uuid::now_v7();
    let club = clubs::testing::club(&pool, lia, &[gus, ana, lou]).await;
    let mut c = pool.acquire().await.unwrap();
    assert!(identity::is_guest(&mut *c, gus).await.unwrap());
    assert!(!identity::is_guest(&mut *c, ana).await.unwrap(), "home");
    assert!(!identity::is_guest(&mut *c, lou).await.unwrap(), "no campus: a local account");
    assert!(!identity::is_guest(&mut *c, Uuid::now_v7()).await.unwrap(), "unknown");

    let refusal = refused(ownership::invite(&mut c, me(lia), club, gus, false, now()).await);
    let Refusal::InviteNotAllowed(who, name) = &refusal else { panic!("{refusal:?}") };
    let p = refusal.problem();
    assert_eq!((p.status, p.code.as_str()), (403, "OWNERSHIP_INVITE_NOT_ALLOWED"));
    assert_eq!(p.detail.as_deref(), Some(format!("{who} can't be invited to own {name}.").as_str()));

    let invitation = ownership::invite(&mut c, me(lia), club, ana, false, now()).await.unwrap();
    campus(ana, Some(58)).await; // moved campus since
    let refusal = refused(ownership::accept(&mut c, me(ana), invitation, now()).await);
    assert_eq!(refusal, Refusal::GuestCannotOwn);
    let p = refusal.problem();
    assert_eq!(
        (p.status, p.code.as_str(), p.detail.as_deref()),
        (403, "GUEST_CANNOT_OWN_CLUB", Some("Guests can't own a club."))
    );

    let admin = Actor { user: Uuid::now_v7(), admin: true };
    assert_eq!(
        refused(ownership::assign_owner(&mut c, admin, club, gus, "Rescue", now()).await),
        Refusal::GuestCannotOwn
    );
    // The code review: a password and 42 unlinked don't end it
    sqlx::query("UPDATE identity.users SET ft_id = NULL, ft_login = NULL WHERE id = $1")
        .bind(gus)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        refused(ownership::assign_owner(&mut c, admin, club, gus, "Rescue", now()).await),
        Refusal::GuestCannotOwn
    );
    assert!(ownership::assign_owner(&mut c, admin, club, lou, "Rescue", now()).await.unwrap(), "a local account can");
    assert_eq!(owners(&mut c, club).await.len(), 2);
}
