//! Co-ownership and ownership transfer (#596 slice D; Java's `OwnershipService`, `OwnershipController`,
//! `AdminOwnershipController`, `InvitationExpiryJob`). Everything that may remove an owner first locks the club's Owner
//! role row, so ownership changes in one club happen one after the other: two owners stepping down at once can't leave
//! it without an owner (BR-04). Java's codes, words and order, route by route (`CLUB_NOT_ACTIVE` in failure-copy's words,
//! `LAST_OWNER` 409, #1768). Notices go to notify and rows to history through the outbox (this crate can call neither).

use std::collections::HashMap;

use domain::problem::Problem;
use identity::UserSummary;
use platform::outbox::{self, Target};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::Actor;
use crate::admission;

/// An invitation is valid for 7 days (R-11).
pub const VALIDITY: Duration = Duration::days(7);
/// notify's kind for a request (`notify::dispatch::REQUESTED`; a test pins them).
pub const NOTIFY_REQUESTED: &str = "notify.requested";
/// history's kinds (`history::OWNER_ADDED`…; a test pins them).
pub const OWNER_ADDED: &str = "membership.owner_added";
pub const OWNER_REMOVED: &str = "membership.owner_removed";
pub const OWNER_STEPPED_DOWN: &str = "membership.owner_stepped_down";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ClubNotFound,
    /// The club's status (#1768: never said, only what it means).
    ClubNotActive(String),
    NotOwner,
    NotOwnerToSee,
    YouAreNotOwner,
    InviteeNotMember,
    NoLongerMember,
    AlreadyOwner,
    /// The club's name.
    AlreadyYourOwner(String),
    /// Who can't be invited, and the club (#1212: never who blocked whom; #1194: nor that they're a guest).
    InviteNotAllowed(String, String),
    InvitationPending,
    InvitationNotFound,
    InvitationNoLongerValid,
    InvitationExpired,
    InvitationNotPending,
    LastOwner,
    AdminOnly,
    OwnerNotFound,
    /// #1142: the club's name, or "this club".
    ClubBlocked(String),
    JoinBlocked,
    /// The code review: an admin can't make a disabled or merged account an owner (their name, or @handle).
    AccountDisabled(String),
    /// #1194 (U-191 A, FD-13b G-4): a guest from another campus can't become an owner (accepting, or an admin making
    /// them one); clubs they already own stay theirs.
    GuestCannotOwn,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "Club not found".into()),
            Self::ClubNotActive(status) => (422, "CLUB_NOT_ACTIVE", crate::read_only(status).into()), // #1768
            Self::NotOwner => (403, "NOT_OWNER", "Only owners can do this.".into()),
            Self::NotOwnerToSee => (403, "NOT_OWNER", "Only owners can see the club's invitations.".into()),
            Self::YouAreNotOwner => (403, "NOT_OWNER", "You are not an owner of this club.".into()),
            Self::InviteeNotMember => (422, "INVITEE_NOT_MEMBER", "Only members can become owners.".into()),
            Self::NoLongerMember => (422, "INVITEE_NOT_MEMBER", "You are no longer a member.".into()),
            Self::AlreadyOwner => (409, "ALREADY_OWNER", "This member is already an owner.".into()),
            Self::AlreadyYourOwner(club) => (409, "ALREADY_OWNER", format!("You're already an owner of {club}.")),
            Self::InviteNotAllowed(who, club) => {
                (403, "OWNERSHIP_INVITE_NOT_ALLOWED", format!("{who} can't be invited to own {club}."))
            }
            Self::GuestCannotOwn => (403, "GUEST_CANNOT_OWN_CLUB", "Guests can't own a club.".into()),
            Self::InvitationPending => (409, "INVITATION_PENDING", "An invitation is already pending.".into()),
            Self::InvitationNotFound => (404, "INVITATION_NOT_FOUND", "Invitation not found".into()),
            Self::InvitationNoLongerValid => {
                (422, "INVITATION_NO_LONGER_VALID", "Whoever invited you is no longer an owner of this club.".into())
            }
            Self::InvitationExpired => (422, "INVITATION_EXPIRED", "This invitation has expired.".into()),
            Self::InvitationNotPending => {
                (422, "INVITATION_NOT_PENDING", "This invitation was already answered.".into())
            }
            Self::LastOwner => {
                // #1768: 409, as failure-copy has it (and Java since)
                (409, "LAST_OWNER", "A club must keep at least one owner. Invite a co-owner first.".into())
            }
            Self::AdminOnly => (403, "ADMIN_ONLY", "Only admins can do this.".into()),
            Self::OwnerNotFound => (404, "OWNER_NOT_FOUND", "This user is not an owner of the club.".into()),
            Self::ClubBlocked(club) => (
                403,
                "CLUB_BLOCKED",
                format!(
                    "A moderator blocked them from {club}. Unblock them in the club's Settings › Blocked first, or pick someone else."
                ),
            ),
            Self::JoinBlocked => (403, "CLUB_BLOCKED", "You can't join this club.".into()),
            Self::AccountDisabled(name) => (
                422,
                "ACCOUNT_DISABLED",
                format!("{name}'s account is disabled. Enable it first, then make them an owner."),
            ),
        };
        Problem::new(status, code, detail)
    }
}

#[derive(Debug)]
pub enum Error {
    Db(sqlx::Error),
    Refused(Refusal),
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}

impl From<Refusal> for Error {
    fn from(r: Refusal) -> Self {
        Self::Refused(r)
    }
}

impl From<admission::Error> for Error {
    fn from(e: admission::Error) -> Self {
        match e {
            admission::Error::Db(e) => Self::Db(e),
            admission::Error::Blocked => Self::Refused(Refusal::JoinBlocked),
            admission::Error::NoMemberRole => Self::Refused(Refusal::ClubNotFound),
        }
    }
}

/// A pending ownership invitation, for the invitee's inbox or the club's Ownership tab (Java's `InvitationView`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvitationView {
    pub id: Uuid,
    pub club_id: Uuid,
    pub club_slug: String,
    pub club_name: String,
    pub invitee: Option<UserSummary>,
    pub invited_by: Option<UserSummary>,
    pub transfer: bool,
    #[serde(with = "platform::instant")]
    pub expires_at: OffsetDateTime,
}

fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

async fn require_active_club(conn: &mut PgConnection, club: Uuid) -> Result<crate::Club, Error> {
    let found = crate::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    if found.is_active() { Ok(found) } else { Err(Refusal::ClubNotActive(found.status).into()) }
}

/// The club's Owner role, locked when it may lose an owner (BR-04).
async fn owner_role(conn: &mut PgConnection, club: Uuid, lock: bool) -> Result<Uuid, Error> {
    let found = if lock {
        sqlx::query_scalar!(
            "SELECT id FROM membership.club_roles WHERE club_id = $1 AND system_role = 'OWNER' FOR UPDATE",
            club
        )
        .fetch_optional(&mut *conn)
        .await?
    } else {
        sqlx::query_scalar!("SELECT id FROM membership.club_roles WHERE club_id = $1 AND system_role = 'OWNER'", club)
            .fetch_optional(&mut *conn)
            .await?
    };
    found.ok_or_else(|| Refusal::ClubNotFound.into())
}

/// The active membership of `user` in `club`, if any.
async fn membership(conn: &mut PgConnection, club: Uuid, user: Uuid) -> Result<Option<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT id FROM membership.memberships WHERE club_id = $1 AND user_id = $2 AND status = 'ACTIVE'",
        club,
        user
    )
    .fetch_optional(&mut *conn)
    .await
}

async fn holds(conn: &mut PgConnection, membership: Uuid, role: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM membership.membership_roles WHERE membership_id = $1 AND role_id = $2) AS "held!""#,
        membership,
        role
    )
    .fetch_one(&mut *conn)
    .await
}

async fn is_owner(conn: &mut PgConnection, club: Uuid, user: Uuid, role: Uuid) -> Result<bool, sqlx::Error> {
    Ok(match membership(conn, club, user).await? {
        Some(m) => holds(conn, m, role).await?,
        None => false,
    })
}

/// Owners whose accounts aren't disabled (#1253): who a club still has.
async fn enabled_owners(conn: &mut PgConnection, club: Uuid, role: Uuid) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM membership.memberships m
           JOIN membership.membership_roles mr ON mr.membership_id = m.id AND mr.role_id = $2
           WHERE m.club_id = $1 AND m.status = 'ACTIVE'
             AND m.user_id NOT IN (SELECT user_id FROM membership.disabled_accounts)"#,
        club,
        role
    )
    .fetch_one(&mut *conn)
    .await
}

async fn disabled(conn: &mut PgConnection, user: Uuid) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM membership.disabled_accounts WHERE user_id = $1) AS "disabled!""#,
        user
    )
    .fetch_one(&mut *conn)
    .await
}

/// Java's `UserSummary.displayName`, or the login.
async fn name_of(conn: &mut PgConnection, user: Uuid) -> Result<Option<String>, sqlx::Error> {
    let found = identity::summaries(&mut *conn, &[user]).await?;
    Ok(found
        .get(&user)
        .map(|u| if u.display_name.trim().is_empty() { u.login.clone() } else { u.display_name.clone() }))
}

/// A notice, as notify's `Request` (in the caller's transaction).
async fn tell(
    conn: &mut PgConnection,
    kind: &str,
    title: String,
    body: Option<&str>,
    club: &crate::Club,
    dedup_key: String,
    to: &[Uuid],
) -> Result<(), sqlx::Error> {
    tell_at(conn, kind, title, body, club, &format!("/c/{}", club.slug), dedup_key, to).await
}

/// [`tell`] with its own link (#1070, UXM-138: a new owner's notices open the club's ownership page).
#[allow(clippy::too_many_arguments)]
async fn tell_at(
    conn: &mut PgConnection,
    kind: &str,
    title: String,
    body: Option<&str>,
    club: &crate::Club,
    link: &str,
    dedup_key: String,
    to: &[Uuid],
) -> Result<(), sqlx::Error> {
    if to.is_empty() {
        return Ok(());
    }
    let request = json!({
        "draft": {
            "type": kind,
            "title": title,
            "body": body,
            "link": link,
            "data": { "clubId": club.id },
            "dedupKey": dedup_key,
        },
        "recipients": to,
        "actorId": Value::Null,
        "throughBusy": false,
    });
    outbox::append(conn, Target::Rust, NOTIFY_REQUESTED, &request).await.map(|_| ())
}

/// A row for history, as Java's `HistoryBridge` wrote it.
async fn history(conn: &mut PgConnection, kind: &str, payload: &Value) -> Result<(), sqlx::Error> {
    outbox::append(conn, Target::Rust, kind, payload).await.map(|_| ())
}

/// How someone became an owner (Java's `OwnerAdded.reason`), for history and the notices (HO-5, NT-1).
pub enum Cause<'a> {
    /// They accepted `by`'s invitation; `transfer`: `by` stepped down.
    Invitation { by: Uuid, transfer: bool },
    /// An administrator made them one, saying why.
    Admin { by: Uuid, reason: &'a str },
}

/// "Marta owns it now." / "Marta and Rui own it now." / "Marta, Rui and Bea own it now."
fn own_it_now(names: &[String]) -> String {
    match names {
        [] => "Nobody owns it now.".to_owned(),
        [one] => format!("{one} owns it now."),
        [rest @ .., last] => format!("{} and {last} own it now.", rest.join(", ")),
    }
}

async fn owner_ids(conn: &mut PgConnection, club: Uuid) -> Result<Vec<Uuid>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT m.user_id FROM membership.memberships m
           JOIN membership.membership_roles mr ON mr.membership_id = m.id
           JOIN membership.club_roles r ON r.id = mr.role_id AND r.system_role = 'OWNER'
           WHERE m.club_id = $1 AND m.status = 'ACTIVE' ORDER BY m.joined_at, m.user_id"#,
        club
    )
    .fetch_all(&mut *conn)
    .await
}

/// `OwnerAdded`: history's row, then the design lead's notices (HO-5, NT-1; a deliberate difference from Java's old
/// words, which Java's listener now shares). Whoever accepted hears nothing (they just did it); the inviter hears they
/// run it together, or that they handed it over; an administrator's choice is told to the new owner with its reason;
/// every other owner hears who joined them.
async fn owner_added(
    conn: &mut PgConnection,
    club: &crate::Club,
    user: Uuid,
    cause: &Cause<'_>,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let at = platform::instant::format(now);
    let (reason, by) = match cause {
        Cause::Invitation { by, .. } => ("INVITATION", *by),
        Cause::Admin { by, .. } => ("ADMIN", *by),
    };
    let row = json!({ "clubId": club.id, "userId": user, "reason": reason, "by": by, "occurredAt": at });
    history(conn, OWNER_ADDED, &row).await?;
    let key = format!("OWNER_ADDED:{}:{user}:{at}", club.id);
    let ownership = format!("/c/{}/settings/ownership", club.slug); // #1070 (UXM-138)
    let who = name_of(conn, user).await?.unwrap_or_else(|| "Someone".to_owned());
    let owners = owner_ids(conn, club.id).await?;
    let joined = format!("{who} is now an owner of {}", club.name);
    match cause {
        Cause::Invitation { by, transfer: false } => {
            let body = Some("You can run it together now.");
            tell_at(conn, "OWNERSHIP_CHANGED", joined.clone(), body, club, &ownership, key.clone(), &[*by]).await?;
        }
        Cause::Invitation { by, transfer: true } => {
            let mut names = Vec::new();
            for owner in &owners {
                names.push(name_of(conn, *owner).await?.unwrap_or_else(|| "Someone".to_owned()));
            }
            let title = format!("You handed {} over", club.name);
            tell_at(conn, "OWNERSHIP_CHANGED", title, Some(&own_it_now(&names)), club, &ownership, key.clone(), &[*by])
                .await?;
        }
        Cause::Admin { reason, .. } => {
            let title = format!("You're now an owner of {}", club.name);
            let body = format!("A Clubroom admin made you an owner. Reason: \u{201c}{reason}\u{201d}.");
            tell_at(conn, "OWNERSHIP_CHANGED", title, Some(&body), club, &ownership, key.clone(), &[user]).await?;
        }
    }
    let inviter = match cause {
        Cause::Invitation { by, .. } => Some(*by),
        Cause::Admin { .. } => None,
    };
    let others: Vec<Uuid> = owners.into_iter().filter(|o| *o != user && Some(*o) != inviter).collect();
    tell_at(conn, "OWNERSHIP_CHANGED", joined, None, club, &ownership, key, &others).await
}

async fn stepped_down(conn: &mut PgConnection, club: Uuid, user: Uuid, now: OffsetDateTime) -> Result<(), sqlx::Error> {
    let row = json!({ "clubId": club, "userId": user, "occurredAt": platform::instant::format(now) });
    history(conn, OWNER_STEPPED_DOWN, &row).await
}

/// #1173: an owner who stops being one takes back the invitations they sent.
async fn expire_sent_by(
    conn: &mut PgConnection,
    club: Uuid,
    user: Uuid,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE membership.ownership_invitations SET status = 'EXPIRED', responded_at = $3, version = version + 1
         WHERE club_id = $1 AND invited_by = $2 AND status = 'PENDING'",
        club,
        user,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// An owner invites a member to co-own the club; with `transfer`, the inviter steps down when they accept. The
/// invitation's id.
///
/// # Errors
/// Java's, in its order; the database's.
pub async fn invite(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    invitee: Uuid,
    transfer: bool,
    now: OffsetDateTime,
) -> Result<Uuid, Error> {
    let found = require_active_club(conn, club).await?;
    let owner = owner_role(conn, club, false).await?;
    if !is_owner(conn, club, actor.user, owner).await? {
        return Err(Refusal::NotOwner.into());
    }
    let theirs = membership(conn, club, invitee).await?.ok_or(Refusal::InviteeNotMember)?;
    if holds(conn, theirs, owner).await? {
        return Err(Refusal::AlreadyOwner.into());
    }
    // #1212: never says who blocked whom; #1194: nor that they're a guest (failure-copy's one line for both)
    if identity::blocked_either_way(&mut *conn, actor.user).await?.contains(&invitee)
        || identity::is_guest(&mut *conn, invitee).await?
    {
        let who = name_of(conn, invitee).await?.unwrap_or_else(|| "This person".to_owned());
        return Err(Refusal::InviteNotAllowed(who, found.name.clone()).into());
    }
    let pending = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM membership.ownership_invitations
                          WHERE club_id = $1 AND invitee_id = $2 AND status = 'PENDING') AS "pending!""#,
        club,
        invitee
    )
    .fetch_one(&mut *conn)
    .await?;
    if pending {
        return Err(Refusal::InvitationPending.into());
    }
    let now = micros(now);
    let id = Uuid::new_v4();
    sqlx::query!(
        "INSERT INTO membership.ownership_invitations (id, club_id, invitee_id, invited_by, step_down_on_accept, status,
                                                       created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7)",
        id,
        club,
        invitee,
        actor.user,
        transfer,
        now,
        now + VALIDITY
    )
    .execute(&mut *conn)
    .await?;
    let who = name_of(conn, actor.user).await?.unwrap_or_else(|| "Someone".to_owned());
    let (title, body) = if transfer {
        (
            format!("{who} invited you to take over {}", found.name),
            format!("If you accept, you'll be its owner and {who} steps down. Answer within 7 days."),
        )
    } else {
        (format!("{who} invited you to co-own {}", found.name), "Answer within 7 days.".to_owned())
    };
    tell(
        conn,
        "OWNERSHIP_INVITATION_RECEIVED",
        title,
        Some(&body),
        &found,
        format!("OWNERSHIP_INVITATION_RECEIVED:{id}"),
        &[invitee],
    )
    .await?;
    Ok(id)
}

struct Invitation {
    id: Uuid,
    club_id: Uuid,
    invitee_id: Uuid,
    invited_by: Uuid,
    step_down_on_accept: bool,
    status: String,
    expires_at: OffsetDateTime,
}

async fn invitation(conn: &mut PgConnection, id: Uuid) -> Result<Option<Invitation>, sqlx::Error> {
    sqlx::query_as!(
        Invitation,
        "SELECT id, club_id, invitee_id, invited_by, step_down_on_accept, status, expires_at
         FROM membership.ownership_invitations WHERE id = $1",
        id
    )
    .fetch_optional(&mut *conn)
    .await
}

/// Someone else's invitation is "not found", like a missing one.
async fn for_invitee(conn: &mut PgConnection, actor: Actor, id: Uuid) -> Result<Invitation, Error> {
    invitation(conn, id).await?.filter(|i| i.invitee_id == actor.user).ok_or_else(|| Refusal::InvitationNotFound.into())
}

/// The answer, only to an invitation still pending: the update is the gate (the code review), so a withdrawal and an
/// acceptance, or two acceptances, can't both win. Java's `@Version` gives it the same guarantee (as a 409).
async fn respond(conn: &mut PgConnection, i: &Invitation, outcome: &str, now: OffsetDateTime) -> Result<(), Error> {
    if i.status != "PENDING" {
        return Err(Refusal::InvitationNotPending.into());
    }
    let done = sqlx::query!(
        "UPDATE membership.ownership_invitations SET status = $2, responded_at = $3, version = version + 1
          WHERE id = $1 AND status = 'PENDING'",
        i.id,
        outcome,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    if done.rows_affected() == 0 {
        return Err(Refusal::InvitationNotPending.into());
    }
    Ok(())
}

/// The invitee accepts: they become an owner; a transfer's inviter steps down.
///
/// # Errors
/// Java's, in its order; the database's.
pub async fn accept(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let i = for_invitee(conn, actor, id).await?;
    let found = require_active_club(conn, i.club_id).await?;
    let owner = owner_role(conn, i.club_id, true).await?;
    let inviter_owns = is_owner(conn, i.club_id, i.invited_by, owner).await? && !disabled(conn, i.invited_by).await?;
    if !inviter_owns {
        return Err(Refusal::InvitationNoLongerValid.into());
    }
    let mine = membership(conn, i.club_id, actor.user).await?.ok_or(Refusal::NoLongerMember)?;
    if holds(conn, mine, owner).await? {
        return Err(Refusal::AlreadyYourOwner(found.name.clone()).into());
    }
    if identity::is_guest(&mut *conn, actor.user).await? {
        return Err(Refusal::GuestCannotOwn.into()); // #1808: invited before, or their campus changed since
    }
    if i.status == "PENDING" && now > i.expires_at {
        return Err(Refusal::InvitationExpired.into());
    }
    respond(conn, &i, "ACCEPTED", now).await?;
    sqlx::query!("INSERT INTO membership.membership_roles (membership_id, role_id) VALUES ($1, $2)", mine, owner)
        .execute(&mut *conn)
        .await?;
    let now = micros(now);
    let mut handed_over = false;
    if i.step_down_on_accept
        && let Some(theirs) = membership(conn, i.club_id, i.invited_by).await?
        && holds(conn, theirs, owner).await?
    {
        sqlx::query!(
            "DELETE FROM membership.membership_roles WHERE membership_id = $1 AND role_id = $2",
            theirs,
            owner
        )
        .execute(&mut *conn)
        .await?;
        handed_over = true;
    }
    // Java's order for history: the new owner, then the inviter stepping down
    owner_added(conn, &found, actor.user, &Cause::Invitation { by: i.invited_by, transfer: handed_over }, now).await?;
    if handed_over {
        stepped_down(conn, i.club_id, i.invited_by, now).await?;
    }
    Ok(())
}

/// The invitee declines.
///
/// # Errors
/// `INVITATION_NOT_FOUND`, `INVITATION_NOT_PENDING`; the database's.
pub async fn decline(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let i = for_invitee(conn, actor, id).await?;
    respond(conn, &i, "DECLINED", now).await
}

/// Any owner of the club takes an invitation back, not only the one who sent it.
///
/// # Errors
/// `INVITATION_NOT_FOUND`, `NOT_OWNER`, `INVITATION_NOT_PENDING`; the database's.
pub async fn revoke(conn: &mut PgConnection, actor: Actor, id: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    let i = invitation(conn, id).await?.ok_or(Refusal::InvitationNotFound)?;
    let owner = owner_role(conn, i.club_id, false).await?;
    if !is_owner(conn, i.club_id, actor.user, owner).await? {
        return Err(Refusal::NotOwner.into());
    }
    respond(conn, &i, "REVOKED", now).await
}

/// An owner steps down, never the last one.
///
/// # Errors
/// Java's, in its order; the database's.
pub async fn step_down(conn: &mut PgConnection, actor: Actor, club: Uuid, now: OffsetDateTime) -> Result<(), Error> {
    require_active_club(conn, club).await?;
    let owner = owner_role(conn, club, true).await?;
    let mine = match membership(conn, club, actor.user).await? {
        Some(m) if holds(conn, m, owner).await? => m,
        _ => return Err(Refusal::YouAreNotOwner.into()),
    };
    if enabled_owners(conn, club, owner).await? <= 1 {
        return Err(Refusal::LastOwner.into());
    }
    sqlx::query!("DELETE FROM membership.membership_roles WHERE membership_id = $1 AND role_id = $2", mine, owner)
        .execute(&mut *conn)
        .await?;
    let now = micros(now);
    expire_sent_by(conn, club, actor.user, now).await?;
    stepped_down(conn, club, actor.user, now).await?;
    Ok(())
}

/// D-22 rescue: an administrator makes someone an owner, admitting them first if they aren't a member. Idempotent:
/// whether it changed anything (an owner already is one; then nothing is audited).
///
/// # Errors
/// Java's, in its order, and `ACCOUNT_DISABLED` for a disabled or merged account; the database's.
pub async fn assign_owner(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    user: Uuid,
    reason: &str,
    now: OffsetDateTime,
) -> Result<bool, Error> {
    if !actor.admin {
        return Err(Refusal::AdminOnly.into());
    }
    let found = require_active_club(conn, club).await?;
    let owner = owner_role(conn, club, true).await?;
    let now = micros(now);
    if crate::is_blocked(&mut *conn, club, user).await? {
        return Err(Refusal::ClubBlocked(found.name.clone()).into());
    }
    let account = sqlx::query!("SELECT status, display_name, handle FROM identity.users WHERE id = $1", user)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some(a) = account.filter(|a| a.status != "ACTIVE") {
        let name = if a.display_name.trim().is_empty() { format!("@{}", a.handle) } else { a.display_name };
        return Err(Refusal::AccountDisabled(name).into());
    }
    if identity::is_guest(&mut *conn, user).await? {
        return Err(Refusal::GuestCannotOwn.into()); // #1194
    }
    let theirs = match membership(conn, club, user).await? {
        Some(m) => m,
        None => admission::admit(conn, club, user, "ADMIN", now).await?,
    };
    if !holds(conn, theirs, owner).await? {
        sqlx::query!("INSERT INTO membership.membership_roles (membership_id, role_id) VALUES ($1, $2)", theirs, owner)
            .execute(&mut *conn)
            .await?;
        owner_added(conn, &found, user, &Cause::Admin { by: actor.user, reason }, now).await?;
        return Ok(true);
    }
    Ok(false)
}

/// D-22: an administrator removes an owner, never the last one.
///
/// # Errors
/// Java's, in its order; the database's.
pub async fn remove_owner(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    user: Uuid,
    reason: &str,
    now: OffsetDateTime,
) -> Result<(), Error> {
    if !actor.admin {
        return Err(Refusal::AdminOnly.into());
    }
    let owner = owner_role(conn, club, true).await?;
    let theirs = match membership(conn, club, user).await? {
        Some(m) if holds(conn, m, owner).await? => m,
        _ => return Err(Refusal::OwnerNotFound.into()),
    };
    if enabled_owners(conn, club, owner).await? <= 1 {
        return Err(Refusal::LastOwner.into());
    }
    sqlx::query!("DELETE FROM membership.membership_roles WHERE membership_id = $1 AND role_id = $2", theirs, owner)
        .execute(&mut *conn)
        .await?;
    let now = micros(now);
    expire_sent_by(conn, club, user, now).await?;
    let at = platform::instant::format(now);
    let row = json!({ "clubId": club, "userId": user, "reason": "ADMIN", "by": actor.user, "occurredAt": at });
    history(conn, OWNER_REMOVED, &row).await?;
    if let Some(found) = crate::find(&mut *conn, club).await? {
        let title = format!("You're no longer an owner of {}", found.name);
        let body =
            format!("A Clubroom admin removed you as an owner of {}. Reason: \u{201c}{reason}\u{201d}.", found.name);
        let key = format!("OWNER_REMOVED:{club}:{user}:{at}");
        tell(conn, "OWNERSHIP_CHANGED", title, Some(&body), &found, key, &[user]).await?;
    }
    Ok(())
}

async fn views(conn: &mut PgConnection, pending: Vec<Invitation>) -> Result<Vec<InvitationView>, sqlx::Error> {
    let clubs: Vec<Uuid> = pending.iter().map(|i| i.club_id).collect();
    let by_club = crate::find_many(&mut *conn, &clubs).await?;
    let mut people: Vec<Uuid> = pending.iter().flat_map(|i| [i.invitee_id, i.invited_by]).collect();
    people.sort_unstable();
    people.dedup();
    let named: HashMap<Uuid, UserSummary> = identity::summaries(&mut *conn, &people).await?;
    Ok(pending
        .into_iter()
        .filter_map(|i| {
            by_club.get(&i.club_id).map(|club| InvitationView {
                id: i.id,
                club_id: club.id,
                club_slug: club.slug.clone(),
                club_name: club.name.clone(),
                invitee: named.get(&i.invitee_id).cloned(),
                invited_by: named.get(&i.invited_by).cloned(),
                transfer: i.step_down_on_accept,
                expires_at: i.expires_at,
            })
        })
        .collect())
}

/// What's waiting for me, newest first.
///
/// # Errors
/// The database's.
pub async fn mine(conn: &mut PgConnection, actor: Actor) -> Result<Vec<InvitationView>, sqlx::Error> {
    let pending = sqlx::query_as!(
        Invitation,
        "SELECT id, club_id, invitee_id, invited_by, step_down_on_accept, status, expires_at
         FROM membership.ownership_invitations WHERE invitee_id = $1 AND status = 'PENDING' ORDER BY created_at DESC",
        actor.user
    )
    .fetch_all(&mut *conn)
    .await?;
    views(conn, pending).await
}

/// What the club's owners sent and is still waiting, newest first (owners only).
///
/// # Errors
/// `NOT_OWNER`; the database's.
pub async fn of_club(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<Vec<InvitationView>, Error> {
    let owns = match sqlx::query_scalar!(
        "SELECT id FROM membership.club_roles WHERE club_id = $1 AND system_role = 'OWNER'",
        club
    )
    .fetch_optional(&mut *conn)
    .await?
    {
        Some(role) => is_owner(conn, club, actor.user, role).await?,
        None => false,
    };
    if !owns {
        return Err(Refusal::NotOwnerToSee.into());
    }
    let pending = sqlx::query_as!(
        Invitation,
        "SELECT id, club_id, invitee_id, invited_by, step_down_on_accept, status, expires_at
         FROM membership.ownership_invitations WHERE club_id = $1 AND status = 'PENDING' ORDER BY created_at DESC",
        club
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(views(conn, pending).await?)
}

/// R-11: invitations expire after 7 days (accepting already refuses expired ones; this takes them off the lists).
///
/// # Errors
/// The database's.
pub async fn expire_due(conn: &mut PgConnection, now: OffsetDateTime) -> Result<u64, sqlx::Error> {
    Ok(sqlx::query!(
        "UPDATE membership.ownership_invitations SET status = 'EXPIRED', responded_at = $1, version = version + 1
         WHERE status = 'PENDING' AND expires_at < $1",
        micros(now)
    )
    .execute(&mut *conn)
    .await?
    .rows_affected())
}

/// The worker role's loop: hourly, as Java's job (which waits five minutes first).
pub async fn expire_periodically(pool: platform::db::PgPool, stop: impl Future<Output = ()>) {
    let mut every = tokio::time::interval(std::time::Duration::from_hours(1));
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    tokio::pin!(stop);
    loop {
        tokio::select! {
            () = &mut stop => return,
            _ = every.tick() => {}
        }
        let done = async {
            let mut conn = pool.acquire().await?;
            expire_due(&mut conn, OffsetDateTime::now_utc()).await
        };
        if let Err(error) = done.await {
            tracing::warn!(%error, "ownership: expiring invitations failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::own_it_now;

    #[test]
    fn who_owns_it_now() {
        let n = |v: &[&str]| v.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert_eq!(own_it_now(&n(&["Marta"])), "Marta owns it now.");
        assert_eq!(own_it_now(&n(&["Marta", "Rui"])), "Marta and Rui own it now.");
        assert_eq!(own_it_now(&n(&["Marta", "Rui", "Bea"])), "Marta, Rui and Bea own it now.");
    }
}
