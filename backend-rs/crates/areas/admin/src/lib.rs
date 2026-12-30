//! Admin (ARCHITECTURE.md §1): the audit log's writing, which moved areas need, and since #598 F1 its reading and
//! pruning and Needs you's counts, while Java keeps the rest of the console, support tickets and account merging.

pub mod account_deletion;
pub mod audit;
pub mod audit_log;
pub mod campus_groups;
pub mod club_owners;
pub mod forty_two_logins;
pub mod leaked_invites;
pub mod needs_you;
pub mod users;

pub use campus_groups::routes;
