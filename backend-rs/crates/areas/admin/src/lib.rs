//! Admin (ARCHITECTURE.md §1): for now the audit log's writing, which moved areas need while Java keeps the console,
//! support tickets and account merging.

pub mod audit;
pub mod campus_groups;
pub mod leaked_invites;

pub use campus_groups::routes;
