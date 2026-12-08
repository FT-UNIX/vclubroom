//! What every handler gets (ARCHITECTURE.md §2): `State<AppState>`, built once in `server`'s main.

use std::path::PathBuf;

use crate::db::PgPool;
use crate::http::Edge;
use crate::kv::ConnectionManager;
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
}
