//! What every handler gets (ARCHITECTURE.md §2): `State<AppState>`, built once in `server`'s main.

use std::path::PathBuf;

use crate::db::PgPool;
use crate::http::Edge;
use crate::kv::ConnectionManager;
use crate::objects::ObjectStore;
use crate::storage::PublicFiles;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    /// The release this runs (`APP_VERSION`, set by compose: `v1.2.0`, or `local` for a build from a checkout).
    pub version: String,
    pub edge: Edge,
    /// Redis for a request's own work (presence), with a short timeout: Java's Redis, shared.
    pub redis: ConnectionManager,
    /// The release notes deploy.sh writes (`RELEASE_NOTES_FILE`): the changelog. None: no changelog.
    pub release_notes: Option<PathBuf>,
    /// Where browsers fetch public files: emoji images.
    pub public_files: PublicFiles,
    /// Object storage itself: upload URLs and checking what was uploaded. Only in the roles that use it (`api`, `media`;
    /// #633): the others never get its keys.
    pub objects: Option<ObjectStore>,
    /// The app's address, without a trailing slash (`APP_PUBLIC_URL`, as Java's `app.public-url`): for links made
    /// here, such as a calendar feed's.
    pub public_url: String,
    /// Where the team opens the ticket tracker (`TICKETS_PUBLIC_URL`, as Java's `app.support.public-url`): the ops
    /// report links there. Empty when not configured.
    pub tickets_public_url: String,
}

/// `APP_PUBLIC_URL` without trailing slashes, or Java's default.
#[must_use]
pub fn public_url(var: impl Fn(&str) -> Option<String>) -> String {
    var("APP_PUBLIC_URL")
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| "http://localhost:5173".to_owned())
        .trim_end_matches('/')
        .to_owned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_public_url_has_no_trailing_slash() {
        assert_eq!(super::public_url(|_| Some("https://club.example//".into())), "https://club.example");
        assert_eq!(super::public_url(|_| None), "http://localhost:5173");
    }
}
