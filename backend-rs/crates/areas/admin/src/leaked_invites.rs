//! #1486's one-off (SI-3): help requests used to keep the page they were sent from as it was, and an invite's page
//! holds its token, so a ticket (and its tracker issue, whose edit history keeps the old body) could carry a link that
//! still lets anyone join. This finds them and, when asked, revokes those links: revoking is what makes a leaked
//! token useless. Run by an admin: `leaked-invites` reports, `leaked-invites --revoke` acts.

use std::fmt::Write;

use sha2::{Digest, Sha256};
use sqlx::PgPool;
use time::OffsetDateTime;
use uuid::Uuid;

/// What [`run`] found (and, with `revoke`, did).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Found {
    /// Tickets whose stored page names an invite token.
    pub tickets_with_invites: u64,
    /// Of those tokens, the links that still work (not revoked, not expired, not used up).
    pub live_links: u64,
    /// Links revoked now (only with `revoke`).
    pub revoked: u64,
    /// Tickets whose stored page carries some other `token=` (sign-in or reset codes, short-lived): counted only.
    pub tickets_with_other_tokens: u64,
}

/// A page with its `%XX` escapes decoded once (an escape that isn't one stays as it is).
#[must_use]
pub fn decoded(page: &str) -> String {
    let bytes = page.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let hex = |b: u8| char::from(b).to_digit(16).and_then(|d| u8::try_from(d).ok());
        if bytes[at] == b'%'
            && at + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex(bytes[at + 1]), hex(bytes[at + 2]))
        {
            out.push(hi * 16 + lo);
            at += 3;
            continue;
        }
        out.push(bytes[at]);
        at += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Every invite token in a page, `/invite/<token>` in any case, after decoding it once (a cleaned page says "…").
#[must_use]
pub fn invite_tokens(page: &str) -> Vec<String> {
    let page = decoded(page);
    let lower = page.to_ascii_lowercase(); // same byte positions: the tokens keep their own case
    let mut tokens = Vec::new();
    let mut from = 0;
    while let Some(found) = lower[from..].find("/invite/") {
        let start = from + found + "/invite/".len();
        let token = page[start..].split(['/', '?', '#', '&', ' ']).next().unwrap_or("");
        if !token.is_empty() && token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            tokens.push(token.to_owned());
        }
        from = start;
    }
    tokens
}

/// An invite token as `membership.invite_links` keeps it: SHA-256, lower-case hex.
fn hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().fold(String::with_capacity(64), |mut hex, b| {
        let _ = write!(hex, "{b:02x}");
        hex
    })
}

/// Finds the leaked invites and, with `revoke`, revokes the live ones (audited as `INVITE_LINK_REVOKED`, by no one,
/// with the reason).
///
/// # Errors
/// The database's.
pub async fn run(pool: &PgPool, revoke: bool, now: OffsetDateTime) -> Result<Found, sqlx::Error> {
    let pages = sqlx::query_scalar!(
        r#"SELECT page_url AS "page!" FROM support.tickets
           WHERE page_url ILIKE '%/invite/%' OR page_url ILIKE '%\%2Finvite\%2F%' OR page_url ILIKE '%token=%'
              OR page_url ILIKE '%token\%3D%'"#
    )
    .fetch_all(pool)
    .await?;
    let mut found = Found::default();
    let mut hashes = Vec::new();
    for page in &pages {
        let tokens = invite_tokens(page);
        if tokens.is_empty() {
            if decoded(page).to_ascii_lowercase().contains("token=") {
                found.tickets_with_other_tokens += 1;
            }
        } else {
            found.tickets_with_invites += 1;
            hashes.extend(tokens.iter().map(|t| hash(t)));
        }
    }
    hashes.sort();
    hashes.dedup();
    let mut tx = pool.begin().await?;
    // the code review: reporting takes no locks; revoking locks what it revokes
    let live: Vec<(Uuid, Uuid)> = if revoke {
        sqlx::query!(
            "SELECT id, club_id FROM membership.invite_links
             WHERE token_hash = ANY($1) AND revoked_at IS NULL AND expires_at > $2 AND (max_uses IS NULL OR uses < max_uses)
             FOR UPDATE",
            &hashes,
            now
        )
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(|r| (r.id, r.club_id))
        .collect()
    } else {
        sqlx::query!(
            "SELECT id, club_id FROM membership.invite_links
             WHERE token_hash = ANY($1) AND revoked_at IS NULL AND expires_at > $2 AND (max_uses IS NULL OR uses < max_uses)",
            &hashes,
            now
        )
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .map(|r| (r.id, r.club_id))
        .collect()
    };
    found.live_links = u64::try_from(live.len()).unwrap_or(u64::MAX);
    if revoke {
        let mut by_club: std::collections::BTreeMap<Uuid, Vec<Uuid>> = std::collections::BTreeMap::new();
        for &(link, club) in &live {
            by_club.entry(club).or_default().push(link);
        }
        for (club, links) in &by_club {
            for &link in links {
                sqlx::query!(
                    "UPDATE membership.invite_links SET revoked_at = $2, revoked_by_clubroom = true WHERE id = $1",
                    link,
                    now
                )
                .execute(&mut *tx)
                .await?;
                crate::audit::record(
                    &mut tx,
                    crate::audit::Entry {
                        actor: Uuid::nil(),
                        action: "INVITE_LINK_REVOKED",
                        target_type: "INVITE_LINK",
                        target_id: link.to_string(),
                        // the design lead: our words, never the help request or a leak
                        label: Some(
                            "Clubroom turned off an invite link (it may have been seen outside the club)".into(),
                        ),
                        details: serde_json::json!({ "clubId": club, "byClubroom": true }),
                    },
                    now,
                )
                .await?;
                found.revoked += 1;
            }
            tell_the_club(&mut tx, *club, links.len(), now).await?;
        }
    }
    tx.commit().await?;
    Ok(found)
}

/// One notice per club (PT-29: "turned off"), to whoever can make its invite links, owners always; the bell and
/// email, never pushed.
async fn tell_the_club(
    tx: &mut sqlx::PgConnection,
    club: Uuid,
    links: usize,
    now: OffsetDateTime,
) -> Result<(), sqlx::Error> {
    let Some(named) = clubs::find(&mut *tx, club).await? else { return Ok(()) };
    let recipients = clubs::holders(&mut *tx, club, clubs::Permission::MemberApprove).await?;
    if recipients.is_empty() {
        return Ok(());
    }
    let title = turned_off_title(&named.name, links);
    let request = notify::dispatch::Request {
        draft: notify::dispatch::Draft {
            kind: notify::types::Type::InviteLinkTurnedOff,
            title,
            body: Some(
                "It may have been seen outside the club, so Clubroom turned it off to be safe. Make a new one if you \
                 still need it."
                    .into(),
            ),
            link: Some(format!("/c/{}/settings/invites", named.slug)),
            data: serde_json::json!({ "clubId": club, "count": links }),
            dedup_key: format!("INVITE_LINK_TURNED_OFF:{club}:{}", now.unix_timestamp()),
        },
        recipients,
        actor_id: None,
        through_busy: false,
    };
    notify::dispatch::request(tx, &request).await
}

/// "An invite link for Robot Lab was turned off"; several: "2 invite links for Robot Lab were turned off".
#[must_use]
pub fn turned_off_title(club: &str, links: usize) -> String {
    if links == 1 {
        format!("An invite link for {club} was turned off")
    } else {
        format!("{links} invite links for {club} were turned off")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_token_is_read_from_the_page() {
        assert_eq!(invite_tokens("/invite/AbC-12_x?tab=1"), ["AbC-12_x"]);
        assert_eq!(invite_tokens("https://clubroom.example/invite/tok#x"), ["tok"]);
        assert_eq!(
            invite_tokens("/INVITE/Tok1?next=%2Finvite%2FTok2"),
            ["Tok1", "Tok2"],
            "any case, decoded, every one"
        );
        assert_eq!(invite_tokens("/invite/…"), Vec::<String>::new(), "already cleaned");
        assert_eq!(invite_tokens("/c/chess?token=abc"), Vec::<String>::new());
        assert_eq!(decoded("a%2Fb%zz%4"), "a/b%zz%4", "a bad escape stays");
        assert_eq!(turned_off_title("Robot Lab", 1), "An invite link for Robot Lab was turned off");
        assert_eq!(turned_off_title("Robot Lab", 2), "2 invite links for Robot Lab were turned off");
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
