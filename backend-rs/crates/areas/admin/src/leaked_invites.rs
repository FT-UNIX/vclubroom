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

/// The token in an invite's page, `/invite/<token>`, if it's still there (a cleaned page says "…").
#[must_use]
pub fn invite_token(page: &str) -> Option<&str> {
    let rest = &page[page.find("/invite/")? + "/invite/".len()..];
    let token = rest.split(['/', '?', '#']).next().unwrap_or("");
    (!token.is_empty() && token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then_some(token)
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
           WHERE page_url LIKE '%/invite/%' OR page_url LIKE '%token=%'"#
    )
    .fetch_all(pool)
    .await?;
    let mut found = Found::default();
    let mut hashes = Vec::new();
    for page in &pages {
        if let Some(token) = invite_token(page) {
            found.tickets_with_invites += 1;
            hashes.push(hash(token));
        } else if page.contains("token=") {
            found.tickets_with_other_tokens += 1;
        }
    }
    hashes.sort();
    hashes.dedup();
    let mut tx = pool.begin().await?;
    let live = sqlx::query!(
        "SELECT id, club_id FROM membership.invite_links
         WHERE token_hash = ANY($1) AND revoked_at IS NULL AND expires_at > $2 AND (max_uses IS NULL OR uses < max_uses)
         FOR UPDATE",
        &hashes,
        now
    )
    .fetch_all(&mut *tx)
    .await?;
    found.live_links = u64::try_from(live.len()).unwrap_or(u64::MAX);
    if revoke {
        for link in &live {
            sqlx::query!("UPDATE membership.invite_links SET revoked_at = $2 WHERE id = $1", link.id, now)
                .execute(&mut *tx)
                .await?;
            crate::audit::record(
                &mut tx,
                crate::audit::Entry {
                    actor: Uuid::nil(),
                    action: "INVITE_LINK_REVOKED",
                    target_type: "INVITE_LINK",
                    target_id: link.id.to_string(),
                    label: None,
                    details: serde_json::json!({
                        "clubId": link.club_id,
                        "reason": "Its token was in a help request's page address (#1486)."
                    }),
                },
                now,
            )
            .await?;
            found.revoked += 1;
        }
    }
    tx.commit().await?;
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_token_is_read_from_the_page() {
        assert_eq!(invite_token("/invite/AbC-12_x?tab=1"), Some("AbC-12_x"));
        assert_eq!(invite_token("https://clubroom.example/invite/tok#x"), Some("tok"));
        assert_eq!(invite_token("/invite/…"), None, "already cleaned");
        assert_eq!(invite_token("/c/chess?token=abc"), None);
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
