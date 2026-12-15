-- #598 F1: the operators' report (GET /api/admin/ops) moved to the Rust backend, and it lists Java's unfinished event
-- publications as Java's did, before the Rust outbox's own pending rows. V202612081300 left schema public out of
-- vclubroom_dml on purpose (Flyway's history and Spring Modulith's table live there). The report reads them through
-- this view instead, in a schema of its own: a view reads its table with its owner's rights, so vclubroom_dml needs
-- nothing in public. It only counts and takes no writes (a view with GROUP BY isn't updatable), so the Rust role can
-- neither change nor see a single publication.
--
-- It goes with Java: once Java is switched off (#598 F7) the table stops changing, and the report's read of it, this
-- view and the table leave together in a later cleanup.
CREATE SCHEMA IF NOT EXISTS ops;

CREATE VIEW ops.java_publications AS
SELECT listener_id, event_type, count(*) AS pending, min(publication_date) AS oldest
FROM public.event_publication
WHERE completion_date IS NULL
GROUP BY listener_id, event_type;

-- PostgreSQL lets every role use schema public by default, and V202612081300's default privileges (granted for all
-- schemas at once, which a per-schema REVOKE can't narrow) would give vclubroom_dml any table Flyway creates there
-- later. Taking USAGE from PUBLIC closes that; the role that owns the database and runs Flyway keeps it as the owner.
-- java-rollback-safe: affects only roles that neither own the database nor run Flyway (the Rust role); Java's role is the owner
REVOKE USAGE ON SCHEMA public FROM PUBLIC;
