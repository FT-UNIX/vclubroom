-- #598 F1: the operators' report (GET /api/admin/ops) moved to the Rust backend, and it lists Java's unfinished event
-- publications as Java's did, before the Rust outbox's own pending rows. V202612081300 left schema public out of
-- vclubroom_dml on purpose (Flyway's history and Spring Modulith's table live there), so this grants exactly what that
-- report reads: USAGE on the schema, to name a table in it, and SELECT on event_publication alone. No other table in
-- public, and nothing that writes.
--
-- It goes with Java: once Java is switched off (#598 F7) the table stops changing, and the report's read of it, this
-- grant and the table leave together in a later cleanup.
GRANT USAGE ON SCHEMA public TO vclubroom_dml;
GRANT SELECT ON public.event_publication TO vclubroom_dml;
