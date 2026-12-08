#!/usr/bin/env bash
# Creates or updates the database login the Rust backend uses (E61-S02): vclubroom_rs, a member of vclubroom_dml,
# which can read and write rows but never change the schema. The Flyway migration
# V202612081300__rust_backend_dml_role.sql gives vclubroom_dml its grants.
#
# deploy/deploy.sh runs it on every deploy, after starting PostgreSQL and before the other services: the login exists
# when backend-rs starts, and Java's migration grants the rights in that same deploy. Nobody needs to run it by hand.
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
# Letters and digits only (deploy.sh generates 64 hex characters): the value goes into a psql \set line below, where
# a quote, backslash or colon could start a meta-command.
[[ $password =~ ^[A-Za-z0-9]{16,}$ ]] ||
  { echo "BACKEND_RS_DB_PASSWORD must be 16 or more letters and digits." >&2; exit 2; }

compose() { docker compose -p "$PROJECT" -f compose.yaml -f compose.prod.yaml "$@"; }
psql_in() { compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U "$admin" -d "$db"; }

# The password reaches psql on stdin, as the first line, never on a command line (where ps would show it, on the
# host and in the container). The statement is built with format(), which quotes it. It then reaches PostgreSQL in
# plain text, so it would land in the server log if log_statement were ever 'ddl' or 'all' (it isn't: the default
# is 'none'), and only a superuser could turn that off for this session.
{
  printf '\\set pw %s\n' "$password"
  cat <<'SQL'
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
} | psql_in
echo "vclubroom_rs is ready: backend-rs connects with it."
