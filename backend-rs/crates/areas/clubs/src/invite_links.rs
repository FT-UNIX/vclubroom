//! Invite links (E07-S05; #598 F4, Java's `InviteLinkService`): members who may approve members make links that let
//! people join at once, whatever the club's join policy, for 1 hour, 1 day, 7 days or 30 days, optionally up to a number
//! of uses, until revoked. The token is shown once; `membership.invite_links` keeps only its SHA-256 (lower-case hex).
//!
//! Java's codes, words and order, route by route, with the design lead's words where they differ (#598 F4):
//! `INVITE_LINK_NOT_FOUND` is always "This invite link isn't available." (Java said "This invite link doesn't exist.
//! Check you copied all of it." when opening one), and a club that isn't active isn't taking members in the joining
//! words (`crate::not_taking_members`, #1768).

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use domain::problem::Problem;
use identity::UserSummary;
use platform::storage::PublicFiles;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::fmt::Write as _;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::{Actor, Permission, admission};

/// The only lifetimes offered, in hours: 1 hour, 1 day, 7 days, 30 days (never "no expiry").
pub const LIFETIME_HOURS: [i64; 4] = [1, 24, 168, 720];
/// The highest use limit.
pub const MAX_USES: i64 = 1000;
/// Working links a club may have at once.
pub const MAX_ACTIVE_PER_CLUB: i64 = 20;
/// How long ended links stay listed (#376: revoked ones too, with their use count), and the longest lifetime.
const LISTED_FOR: Duration = Duration::days(30);

/// What a link's page says about it (Java's `InviteLink.State`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum State {
    Active,
    Expired,
    UsedUp,
    Revoked,
}

impl State {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Active => "ACTIVE",
            Self::Expired => "EXPIRED",
            Self::UsedUp => "USED_UP",
            Self::Revoked => "REVOKED",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    ClubNotFound,
    /// The club's status (#1768: never said, only what it means).
    ClubNotActive(String),
    /// The club's name: Approve members is missing.
    PermissionDenied(String),
    ExpiryInvalid,
    UsesInvalid,
    LimitReached,
    LinkNotFound,
    /// Joining a club that isn't active: its status.
    NotTakingMembers(String),
    Expired,
    UsedUp,
    Revoked,
    /// #1142: the club's name.
    Blocked(String),
    AfterRemoval,
}

impl Refusal {
    #[must_use]
    pub fn problem(&self) -> Problem {
        let (status, code, detail): (u16, &str, String) = match self {
            Self::ClubNotFound => (404, "CLUB_NOT_FOUND", "This club isn't available.".into()),
            Self::ClubNotActive(status) => (422, "CLUB_NOT_ACTIVE", crate::read_only(status).into()),
            Self::PermissionDenied(club) => return crate::denied(Permission::MemberApprove.as_str(), club),
            Self::ExpiryInvalid => {
                (400, "INVITE_LINK_EXPIRY_INVALID", "Choose 1 hour, 1 day, 7 days or 30 days.".into())
            }
            Self::UsesInvalid => (400, "INVITE_LINK_USES_INVALID", format!("A use limit is between 1 and {MAX_USES}.")),
            Self::LimitReached => (
                422,
                "INVITE_LINK_LIMIT_REACHED",
                format!("This club already has {MAX_ACTIVE_PER_CLUB} working invite links. Revoke one first."),
            ),
            Self::LinkNotFound => (404, "INVITE_LINK_NOT_FOUND", "This invite link isn't available.".into()),
            Self::NotTakingMembers(status) => (422, "CLUB_NOT_ACTIVE", crate::not_taking_members(status).into()),
            Self::Expired => (422, "INVITE_LINK_EXPIRED", "This invite link has expired. Ask for a new one.".into()),
            Self::UsedUp => {
                (422, "INVITE_LINK_USED_UP", "This invite link has been used as many times as it allows.".into())
            }
            Self::Revoked => (422, "INVITE_LINK_REVOKED", "This invite link was turned off.".into()),
            Self::Blocked(club) => (403, "CLUB_BLOCKED", format!("You can't join {club}.")),
            Self::AfterRemoval => (
                422,
                "INVITE_LINK_AFTER_REMOVAL",
                "You were removed from this club, so an invite link can't bring you back. You can ask to join instead."
                    .into(),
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

/// One of a club's invite links, for the people who manage them (Java's `InviteLinkView`). The token is never listed.
/// `turnedOffByClubroomAt` (#1486): when Clubroom turned it off to be safe, else null.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkView {
    pub id: Uuid,
    pub created_by: Option<UserSummary>,
    #[serde(with = "platform::instant")]
    pub created_at: OffsetDateTime,
    #[serde(with = "platform::instant")]
    pub expires_at: OffsetDateTime,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub state: State,
    #[serde(with = "platform::instant::option")]
    pub turned_off_by_clubroom_at: Option<OffsetDateTime>,
}

/// A new invite link: its path in the app (`/invite/<token>`), shown this once, and its details.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub path: String,
    pub details: LinkView,
}

/// What a logged-in person sees on `/invite/{token}` (Java's `InviteLinkPreview`). #1128: PENDING and ARCHIVED, and
/// `CLUB_NOT_ACTIVE` for a rejected club; a dead link (`EXPIRED`, `USED_UP`, `REVOKED`) says nothing about the club (H4).
/// `inviterName`: the link's maker while still an active member.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub club_id: Option<Uuid>,
    pub club_slug: Option<String>,
    pub club_name: Option<String>,
    pub state: String,
    #[serde(with = "platform::instant")]
    pub expires_at: OffsetDateTime,
    pub already_member: bool,
    pub inviter_name: Option<String>,
    pub picture_url: Option<String>,
    pub tagline: Option<String>,
    pub member_count: Option<i64>,
}

/// #1128: the logged-out `/invite/{token}` page, by the link card's rules (Java's `PublicInvite`): ACTIVE, PENDING or
/// ARCHIVED with the club; UNAVAILABLE (a dead or unknown link, a rejected club) with nothing. Never the inviter.
#[derive(Debug, Clone, Serialize)]
pub struct PublicInvite {
    pub state: &'static str,
    pub club: Option<PublicClub>,
}

/// `memberCount`: only from 10 members (DV2-10).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicClub {
    pub name: String,
    pub slug: String,
    pub picture_url: Option<String>,
    pub tagline: Option<String>,
    pub member_count: Option<i64>,
}

/// #1128: a link preview's title, description and picture (none: the default share card).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Card {
    pub title: String,
    pub description: String,
    pub picture_url: Option<String>,
}

impl Card {
    /// Says nothing about the club or the link (unknown, dead, rejected). DV2-10: no club, no "invite".
    #[must_use]
    pub fn generic() -> Self {
        Self { title: "Clubroom".into(), description: "Clubs and events at 42 Lisboa.".into(), picture_url: None }
    }
}

/// A link as stored.
struct Link {
    id: Uuid,
    club_id: Uuid,
    created_by: Uuid,
    created_at: OffsetDateTime,
    expires_at: OffsetDateTime,
    max_uses: Option<i32>,
    uses: i32,
    revoked_at: Option<OffsetDateTime>,
    revoked_by_clubroom: bool,
}

impl Link {
    fn state_at(&self, now: OffsetDateTime) -> State {
        if self.revoked_at.is_some() {
            State::Revoked
        } else if self.expires_at <= now {
            State::Expired
        } else if self.max_uses.is_some_and(|max| self.uses >= max) {
            State::UsedUp
        } else {
            State::Active
        }
    }

    fn view(&self, people: &std::collections::HashMap<Uuid, UserSummary>, now: OffsetDateTime) -> LinkView {
        LinkView {
            id: self.id,
            created_by: people.get(&self.created_by).cloned(),
            created_at: self.created_at,
            expires_at: self.expires_at,
            max_uses: self.max_uses,
            uses: self.uses,
            state: self.state_at(now),
            turned_off_by_clubroom_at: self.revoked_at.filter(|_| self.revoked_by_clubroom),
        }
    }
}

/// A club with what its invite pages show.
struct Club {
    id: Uuid,
    slug: String,
    name: String,
    status: String,
    tagline: Option<String>,
    avatar_media_id: Option<Uuid>,
}

/// A token as `membership.invite_links` keeps it: SHA-256, lower-case hex.
fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().fold(String::with_capacity(64), |mut hex, b| {
        let _ = write!(hex, "{b:02x}");
        hex
    })
}

/// 24 random bytes, URL-safe: 32 characters.
fn random_token() -> Result<String, sqlx::Error> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| sqlx::Error::Protocol(format!("no randomness: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn micros(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_nanosecond(t.nanosecond() / 1000 * 1000).unwrap_or(t)
}

/// The app's path for a link (Java's `AppLinks.invite`).
#[must_use]
pub fn path(token: &str) -> String {
    format!("/invite/{token}")
}

/// DV2-10: a member count only once it says something (10 or more).
fn shown_count(n: i64) -> Option<i64> {
    (n >= 10).then_some(n)
}

async fn find(conn: &mut PgConnection, token: &str, for_update: bool) -> Result<Option<Link>, sqlx::Error> {
    let hash = hash(token);
    if for_update {
        // locked while someone joins through it, so a use limit can't be passed by people joining at once
        sqlx::query_as!(
            Link,
            "SELECT id, club_id, created_by, created_at, expires_at, max_uses, uses, revoked_at, revoked_by_clubroom
             FROM membership.invite_links WHERE token_hash = $1 FOR UPDATE",
            hash
        )
        .fetch_optional(&mut *conn)
        .await
    } else {
        sqlx::query_as!(
            Link,
            "SELECT id, club_id, created_by, created_at, expires_at, max_uses, uses, revoked_at, revoked_by_clubroom
             FROM membership.invite_links WHERE token_hash = $1",
            hash
        )
        .fetch_optional(&mut *conn)
        .await
    }
}

async fn club(conn: &mut PgConnection, id: Uuid) -> Result<Option<Club>, sqlx::Error> {
    let found = sqlx::query_as!(
        Club,
        "SELECT id, slug, name, status, tagline, avatar_media_id FROM club.clubs WHERE id = $1",
        id
    )
    .fetch_optional(&mut *conn)
    .await?;
    // Java's ClubCatalog.tagline: a blank one is none
    Ok(found.map(|c| Club { tagline: c.tagline.filter(|t| !t.trim().is_empty()), ..c }))
}

async fn picture(conn: &mut PgConnection, files: &PublicFiles, club: &Club) -> Result<Option<String>, sqlx::Error> {
    let Some(media) = club.avatar_media_id else { return Ok(None) };
    Ok(media::public_urls(&mut *conn, files, &[media]).await?.remove(&media))
}

async fn member_count(conn: &mut PgConnection, club: Uuid) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM membership.memberships WHERE club_id = $1 AND status = 'ACTIVE'"#,
        club
    )
    .fetch_one(&mut *conn)
    .await
}

/// Java's `ClubAuthorization.require(…, MEMBER_APPROVE)`: the club, then its status, then the permission.
async fn require_approver(conn: &mut PgConnection, actor: Actor, club: Uuid) -> Result<(), Error> {
    let found = crate::find(&mut *conn, club).await?.ok_or(Refusal::ClubNotFound)?;
    if !found.is_active() {
        return Err(Refusal::ClubNotActive(found.status).into());
    }
    if !crate::has_permission(&mut *conn, club, actor, Permission::MemberApprove).await? {
        return Err(Refusal::PermissionDenied(found.name).into());
    }
    Ok(())
}

async fn views(conn: &mut PgConnection, links: &[Link], now: OffsetDateTime) -> Result<Vec<LinkView>, sqlx::Error> {
    let mut makers: Vec<Uuid> = links.iter().map(|l| l.created_by).collect();
    makers.sort_unstable();
    makers.dedup();
    let people = identity::summaries(&mut *conn, &makers).await?;
    Ok(links.iter().map(|l| l.view(&people, now)).collect())
}

/// A new link for `hours` (one of [`LIFETIME_HOURS`]), up to `max_uses` uses (1 to [`MAX_USES`], or none).
///
/// # Errors
/// `CLUB_NOT_FOUND`, `CLUB_NOT_ACTIVE`, `PERMISSION_DENIED`, `INVITE_LINK_EXPIRY_INVALID`, `INVITE_LINK_USES_INVALID`,
/// `INVITE_LINK_LIMIT_REACHED`, in Java's order; the database's.
pub async fn create(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    hours: i64,
    max_uses: Option<i64>,
    now: OffsetDateTime,
) -> Result<Created, Error> {
    require_approver(conn, actor, club).await?;
    if !LIFETIME_HOURS.contains(&hours) {
        return Err(Refusal::ExpiryInvalid.into());
    }
    let max_uses = match max_uses {
        None => None,
        Some(n) if (1..=MAX_USES).contains(&n) => Some(i32::try_from(n).map_err(|_| Refusal::UsesInvalid)?),
        Some(_) => return Err(Refusal::UsesInvalid.into()),
    };
    let now = micros(now);
    let active = sqlx::query_scalar!(
        r#"SELECT count(*) AS "n!" FROM membership.invite_links
           WHERE club_id = $1 AND revoked_at IS NULL AND expires_at > $2 AND (max_uses IS NULL OR uses < max_uses)"#,
        club,
        now
    )
    .fetch_one(&mut *conn)
    .await?;
    if active >= MAX_ACTIVE_PER_CLUB {
        return Err(Refusal::LimitReached.into());
    }
    let token = random_token()?;
    let link = sqlx::query_as!(
        Link,
        "INSERT INTO membership.invite_links (id, club_id, token_hash, created_by, created_at, expires_at, max_uses, uses)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0)
         RETURNING id, club_id, created_by, created_at, expires_at, max_uses, uses, revoked_at, revoked_by_clubroom",
        Uuid::new_v4(),
        club,
        hash(&token),
        actor.user,
        now,
        now + Duration::hours(hours),
        max_uses
    )
    .fetch_one(&mut *conn)
    .await?;
    let details = views(conn, std::slice::from_ref(&link), now).await?.remove(0);
    Ok(Created { path: path(&token), details })
}

/// Newest first: working links, and expired, used-up or revoked ones for 30 days after, so the club sees what
/// happened.
///
/// # Errors
/// `CLUB_NOT_FOUND`, `CLUB_NOT_ACTIVE`, `PERMISSION_DENIED`; the database's.
pub async fn list(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    now: OffsetDateTime,
) -> Result<Vec<LinkView>, Error> {
    require_approver(conn, actor, club).await?;
    let links = sqlx::query_as!(
        Link,
        "SELECT id, club_id, created_by, created_at, expires_at, max_uses, uses, revoked_at, revoked_by_clubroom
         FROM membership.invite_links
         WHERE club_id = $1 AND ((revoked_at IS NULL AND expires_at > $2) OR revoked_at > $2)
         ORDER BY created_at DESC",
        club,
        now - LISTED_FOR
    )
    .fetch_all(&mut *conn)
    .await?;
    Ok(views(conn, &links, now).await?)
}

/// Turns a link off; again is nothing more.
///
/// # Errors
/// `CLUB_NOT_FOUND`, `CLUB_NOT_ACTIVE`, `PERMISSION_DENIED`, `INVITE_LINK_NOT_FOUND` (another club's link too); the
/// database's.
pub async fn revoke(
    conn: &mut PgConnection,
    actor: Actor,
    club: Uuid,
    link: Uuid,
    now: OffsetDateTime,
) -> Result<(), Error> {
    require_approver(conn, actor, club).await?;
    let found = sqlx::query_scalar!(
        r#"SELECT EXISTS (SELECT 1 FROM membership.invite_links WHERE id = $1 AND club_id = $2) AS "found!""#,
        link,
        club
    )
    .fetch_one(&mut *conn)
    .await?;
    if !found {
        return Err(Refusal::LinkNotFound.into());
    }
    sqlx::query!(
        "UPDATE membership.invite_links SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL",
        link,
        micros(now)
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

/// For anyone signed in who has the link: the token is the credential.
///
/// # Errors
/// `INVITE_LINK_NOT_FOUND`, `CLUB_NOT_FOUND`; the database's.
pub async fn preview(
    conn: &mut PgConnection,
    files: &PublicFiles,
    actor: Actor,
    token: &str,
    now: OffsetDateTime,
) -> Result<Preview, Error> {
    let link = find(conn, token, false).await?.ok_or(Refusal::LinkNotFound)?;
    let club = club(conn, link.club_id).await?.ok_or(Refusal::ClubNotFound)?;
    let state = link.state_at(now);
    let archived = club.status == "ARCHIVED";
    if state != State::Active && !archived {
        // #1128 (H4): a dead link names nothing; IL-1: an archived club's links (the archive revoked them) say so
        return Ok(Preview {
            club_id: None,
            club_slug: None,
            club_name: None,
            state: state.as_str().into(),
            expires_at: link.expires_at,
            already_member: false,
            inviter_name: None,
            picture_url: None,
            tagline: None,
            member_count: None,
        });
    }
    let state = match club.status.as_str() {
        "PENDING_APPROVAL" => "PENDING",
        "ARCHIVED" => "ARCHIVED",
        "ACTIVE" => {
            // #1142: blocked reads as removed, never as "blocked"
            let removed = crate::removed_for_moderation_last(&mut *conn, club.id, actor.user).await?
                || crate::is_blocked(&mut *conn, club.id, actor.user).await?;
            if removed { "REMOVED" } else { "ACTIVE" }
        }
        _ => "CLUB_NOT_ACTIVE", // rejected
    };
    let rejected = club.status == "REJECTED";
    let inviter = if !rejected && crate::is_active_member(&mut *conn, club.id, link.created_by).await? {
        identity::summaries(&mut *conn, &[link.created_by]).await?.remove(&link.created_by).map(|p| p.display_name)
    } else {
        None
    };
    let already_member = crate::is_active_member(&mut *conn, club.id, actor.user).await?;
    let (picture_url, tagline, member_count) = if rejected {
        (None, None, None)
    } else {
        (picture(conn, files, &club).await?, club.tagline.clone(), Some(member_count(conn, club.id).await?))
    };
    Ok(Preview {
        club_id: Some(club.id),
        club_slug: Some(club.slug),
        club_name: Some(club.name),
        state: state.into(),
        expires_at: link.expires_at,
        already_member,
        inviter_name: inviter,
        picture_url,
        tagline,
        member_count,
    })
}

/// The live link and its club, by the link card's rules: none for an unknown link, a missing club, or a dead link
/// unless the club was archived (IL-1, #1206: the archive revoked it, and the page says the club was archived).
async fn shown(conn: &mut PgConnection, token: &str, now: OffsetDateTime) -> Result<Option<Club>, sqlx::Error> {
    let Some(link) = find(conn, token, false).await? else { return Ok(None) };
    let Some(club) = club(conn, link.club_id).await? else { return Ok(None) };
    if club.status != "ARCHIVED" && link.state_at(now) != State::Active {
        return Ok(None);
    }
    Ok(Some(club))
}

/// #1128: the logged-out page's view (never the inviter; nothing for a dead link or a rejected club).
///
/// # Errors
/// The database's.
pub async fn public_preview(
    conn: &mut PgConnection,
    files: &PublicFiles,
    token: &str,
    now: OffsetDateTime,
) -> Result<PublicInvite, sqlx::Error> {
    let unavailable = PublicInvite { state: "UNAVAILABLE", club: None };
    let Some(club) = shown(conn, token, now).await? else { return Ok(unavailable) };
    let state = match club.status.as_str() {
        "ACTIVE" => "ACTIVE",
        "PENDING_APPROVAL" => "PENDING",
        "ARCHIVED" => "ARCHIVED",
        _ => return Ok(unavailable), // rejected; hidden clubs (HC-5) join here once they exist
    };
    let picture_url = picture(conn, files, &club).await?;
    let member_count = shown_count(member_count(conn, club.id).await?);
    Ok(PublicInvite {
        state,
        club: Some(PublicClub { name: club.name, slug: club.slug, picture_url, tagline: club.tagline, member_count }),
    })
}

/// #1128 (DV2-4, DV2-9): what a link-preview bot shows for `/invite/{token}`, without logging in. A link that's
/// unknown, expired, used up or revoked, and a club that was rejected, reveal nothing: the generic card.
///
/// # Errors
/// The database's.
pub async fn card(
    conn: &mut PgConnection,
    files: &PublicFiles,
    token: &str,
    now: OffsetDateTime,
) -> Result<Card, sqlx::Error> {
    let Some(club) = shown(conn, token, now).await? else { return Ok(Card::generic()) };
    let picture_url = picture(conn, files, &club).await?;
    let title = format!("{} on Clubroom", club.name);
    let description = match club.status.as_str() {
        "ACTIVE" => {
            let about = club.tagline.clone().unwrap_or_else(|| format!("Join {}, a club at 42 Lisboa.", club.name));
            let count = shown_count(member_count(conn, club.id).await?).map(|n| format!(" {n} members."));
            format!("{about}{}", count.unwrap_or_default())
        }
        "PENDING_APPROVAL" => format!("{} is moving to Clubroom. Opens soon.", club.name),
        "ARCHIVED" => format!("{} was archived, so it isn't taking members.", club.name),
        // rejected; hidden (HC-5) and suspended (#1141) clubs once those states exist
        _ => return Ok(Card::generic()),
    };
    Ok(Card { title, description, picture_url })
}

/// Joined through a link: the membership, and where to go next (#1128: the club's page).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Joined {
    pub membership_id: Uuid,
    pub landing_path: String,
}

/// Joins at once. Already a member: nothing changes, and no use is counted. A pending join request is withdrawn.
///
/// # Errors
/// `INVITE_LINK_NOT_FOUND`, `CLUB_NOT_FOUND`, `CLUB_NOT_ACTIVE`, `INVITE_LINK_EXPIRED`, `INVITE_LINK_USED_UP`,
/// `INVITE_LINK_REVOKED`, `CLUB_BLOCKED`, `INVITE_LINK_AFTER_REMOVAL`, in Java's order; the database's.
pub async fn join(conn: &mut PgConnection, actor: Actor, token: &str, now: OffsetDateTime) -> Result<Joined, Error> {
    let link = find(conn, token, true).await?.ok_or(Refusal::LinkNotFound)?;
    let club = crate::find(&mut *conn, link.club_id).await?.ok_or(Refusal::ClubNotFound)?;
    let landing_path = format!("/c/{}", club.slug);
    let existing = sqlx::query_scalar!(
        "SELECT id FROM membership.memberships WHERE club_id = $1 AND user_id = $2 AND status = 'ACTIVE'",
        club.id,
        actor.user
    )
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(membership_id) = existing {
        return Ok(Joined { membership_id, landing_path });
    }
    if !club.is_active() {
        return Err(Refusal::NotTakingMembers(club.status).into());
    }
    let now = micros(now);
    match link.state_at(now) {
        State::Expired => return Err(Refusal::Expired.into()),
        State::UsedUp => return Err(Refusal::UsedUp.into()),
        State::Revoked => return Err(Refusal::Revoked.into()),
        State::Active => {}
    }
    if crate::is_blocked(&mut *conn, club.id, actor.user).await? {
        return Err(Refusal::Blocked(club.name).into()); // #1142 (AM-8)
    }
    if crate::removed_for_moderation_last(&mut *conn, club.id, actor.user).await? {
        return Err(Refusal::AfterRemoval.into());
    }
    // Java's JoinRequest.cancel (its @Version moves on, as JPA's would)
    sqlx::query!(
        "UPDATE membership.join_requests SET status = 'CANCELLED', decided_by = $2, decided_at = $3, version = version + 1
         WHERE club_id = $1 AND user_id = $2 AND status = 'PENDING'",
        club.id,
        actor.user,
        now
    )
    .execute(&mut *conn)
    .await?;
    let membership_id = match admission::admit(conn, club.id, actor.user, "INVITE_LINK", now).await {
        Ok(id) => id,
        Err(admission::Error::Blocked) => return Err(Refusal::Blocked(club.name).into()),
        Err(admission::Error::Db(e)) => return Err(e.into()),
        Err(admission::Error::NoMemberRole) => {
            return Err(sqlx::Error::Protocol(format!("club {} has no Member role", club.id)).into());
        }
    };
    sqlx::query!("UPDATE membership.invite_links SET uses = uses + 1 WHERE id = $1", link.id)
        .execute(&mut *conn)
        .await?;
    // someone who left and comes back through the same link: the latest time they joined
    sqlx::query!(
        "INSERT INTO membership.invite_link_uses (link_id, user_id, joined_at) VALUES ($1, $2, $3)
         ON CONFLICT (link_id, user_id) DO UPDATE SET joined_at = excluded.joined_at",
        link.id,
        actor.user,
        now
    )
    .execute(&mut *conn)
    .await?;
    Ok(Joined { membership_id, landing_path })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_is_kept_as_javas_hash() {
        // InviteLink.hash("abc"): SHA-256, lower-case hex
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let token = random_token().unwrap();
        assert_eq!(token.len(), 32);
        assert!(token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    }

    #[test]
    fn a_member_count_shows_from_ten() {
        assert_eq!(shown_count(9), None);
        assert_eq!(shown_count(10), Some(10));
    }
}
