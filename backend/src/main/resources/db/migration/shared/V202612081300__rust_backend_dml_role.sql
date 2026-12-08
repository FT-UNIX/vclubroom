-- E61-S02: the Rust backend reads and writes rows but never changes the schema, which stays Flyway's while Java runs
-- (backend-rs/ARCHITECTURE.md §4). This group role holds exactly that: data privileges on every module schema, and
-- nothing that creates, alters, drops or truncates. It can't log in. The login role the Rust service uses
-- (vclubroom_rs) needs a password, so it isn't created here: scripts/backend-rs-db-role.sh creates it from .env and
-- makes it a member of this role.
--
-- The role is cluster-wide, so creating it must tolerate a role that already exists: the script creates it before the
-- deploy that runs this migration, and tests create many databases on one server.
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vclubroom_dml') THEN
        CREATE ROLE vclubroom_dml NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END
$$;

-- Every module schema that exists now. public is left out: it holds Flyway's history and Spring Modulith's
-- event_publication, which the Rust service never touches.
DO $$
DECLARE
    s text;
BEGIN
    FOR s IN
        SELECT nspname FROM pg_namespace
        WHERE nspname NOT IN ('public', 'information_schema') AND nspname NOT LIKE 'pg\_%'
    LOOP
        EXECUTE format('GRANT USAGE ON SCHEMA %I TO vclubroom_dml', s);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO vclubroom_dml', s);
        EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO vclubroom_dml', s);
    END LOOP;
END
$$;

-- And everything later migrations create, new schemas included. Default privileges belong to the role that creates
-- the objects, which is whoever runs Flyway (DB_USER), not a fixed name. Flyway's and Modulith's tables in public
-- already exist, so they stay out.
DO $$
BEGIN
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT USAGE ON SCHEMAS TO vclubroom_dml', current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO vclubroom_dml',
                   current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I GRANT USAGE, SELECT ON SEQUENCES TO vclubroom_dml', current_user);
END
$$;
