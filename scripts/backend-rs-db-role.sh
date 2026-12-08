#!/usr/bin/env bash
# Creates or updates the database login the Rust backend uses (E61-S02): vclubroom_rs, a member of vclubroom_dml,
# which can read and write rows but never change the schema. The Flyway migration
# V202612081300__rust_backend_dml_role.sql gives vclubroom_dml its grants.
#
# Run it on the server BEFORE deploying the first release whose compose file gives backend-rs this login, while the
# current release runs: then the login exists when the new backend-rs starts, and Java's migration grants the rights
# in that same deploy. Run it again after changing BACKEND_RS_DB_PASSWORD.
#
#   scripts/backend-rs-db-role.sh            the demo stack (project vclubroom-demo)
#   BACKUP_PROJECT=vclubroom scripts/backend-rs-db-role.sh   another compose project
#
# Reads DB_NAME, DB_USER and BACKEND_RS_DB_PASSWORD from .env. The password goes to psql on stdin, never on a command
# line. Running it again changes nothing but the password.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${BACKUP_PROJECT:-vclubroom-demo}

[ -f .env ] || { echo "No .env here." >&2; exit 2; }
env_value() { sed -n "s/^$1=//p" .env | tail -n 1; }
db=$(env_value DB_NAME); db=${db:-vclubroom}
admin=$(env_value DB_USER); admin=${admin:-vclubroom}
password=$(env_value BACKEND_RS_DB_PASSWORD)
[ -n "$password" ] || { echo "Set BACKEND_RS_DB_PASSWORD in .env first (a long random value)." >&2; exit 2; }

compose() { docker compose -p "$PROJECT" -f compose.yaml -f compose.prod.yaml "$@"; }
psql_in() { compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U "$admin" -d "$db" "$@"; }

# psql's :'pw' quoting doesn't apply inside DO blocks, so the statement is built in SQL with format().
psql_in -v pw="$password" <<'SQL'
SET client_min_messages = warning;
-- The same statement as the migration's: whichever runs first creates the role, and the migration grants its rights.
SELECT 'CREATE ROLE vclubroom_dml NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vclubroom_dml') \gexec
SELECT format(
  CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname = 'vclubroom_rs')
       THEN 'ALTER ROLE vclubroom_rs LOGIN INHERIT PASSWORD %L'
       ELSE 'CREATE ROLE vclubroom_rs LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L IN ROLE vclubroom_dml'
  END, :'pw') \gexec
GRANT vclubroom_dml TO vclubroom_rs;
SQL
echo "vclubroom_rs is ready: backend-rs connects with it."
