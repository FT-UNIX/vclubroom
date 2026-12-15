#!/usr/bin/env bash
# deploy.sh's reason for a failed database migration (#1604): which migration, PostgreSQL's words cut to 300
# characters, a timeout, and Flyway stopping without saying why; and MIGRATE_TIMEOUT's limits. Run from the
# repository root; CI runs it.
set -euo pipefail
export LC_ALL=C.UTF-8
eval "$(sed -n '/^migration_failure() {/,/^}/p;/^migrate_limit() {/,/^}/p' deploy/deploy.sh)"
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT
fail=0
check() {
  local name=$1 want=$2 got=$3
  if [ "$got" = "$want" ]; then echo "ok   $name"; else printf 'FAIL %s\n  want: %s\n  got:  %s\n' "$name" "$want" "$got"; fail=1; fi
}

cat > "$dir/broken" <<'OUT'
Current version of schema "public": 202612170600
ERROR: Migration of schema "public" to version "202612180900 - club tags" failed! Changes successfully rolled back.
ERROR: Failed to execute script V202612180900__club_tags.sql
SQL State  : 42703
Message    : ERROR: column "x" does not exist
OUT
check "names the migration and PostgreSQL's words" \
  'The database migration failed: V202612180900 (club tags): column "x" does not exist.' \
  "$(migration_failure "$dir/broken" 1 300)"

long=$(printf 'é%.0s' $(seq 1 1000))
sed "s/column \"x\" does not exist/$long/" "$dir/broken" > "$dir/long"
got=$(migration_failure "$dir/long" 1 300)
check "a long message is cut to 300 characters" \
  "The database migration failed: V202612180900 (club tags): $(printf 'é%.0s' $(seq 1 299))…." "$got"
if [ "$(printf '%s' "$got" | wc -c)" -lt 1024 ]; then echo "ok   and stays well under Halite Deploy's 4096 bytes"; else echo "FAIL too long"; fail=1; fi

# without a UTF-8 locale bash counts bytes: the cut may fall inside "é", and the line must still be valid UTF-8
got=$(LC_ALL=C migration_failure "$dir/long" 1 300)
if printf '%s' "$got" | iconv -f UTF-8 -t UTF-8 >/dev/null 2>&1; then echo "ok   valid UTF-8 under LC_ALL=C"; else echo "FAIL invalid UTF-8 under LC_ALL=C"; fail=1; fi
check "under LC_ALL=C, whole characters up to 299 bytes" \
  "The database migration failed: V202612180900 (club tags): $(printf 'é%.0s' $(seq 1 149))…." "$got"

check "a timeout" 'The database migration failed: it took more than 300 s.' "$(migration_failure "$dir/broken" 124 300)"

printf 'ERROR: Unable to obtain connection from database\n' > "$dir/connect"
check "an error before any migration" \
  'The database migration failed: Unable to obtain connection from database.' "$(migration_failure "$dir/connect" 1 300)"

: > "$dir/silent"
check "nothing said" 'The database migration failed: Flyway stopped (exit 137).' "$(migration_failure "$dir/silent" 137 300)"
check "MIGRATE_TIMEOUT unset" 300 "$(migrate_limit "")"
check "MIGRATE_TIMEOUT 120" 120 "$(migrate_limit 120)"
check "MIGRATE_TIMEOUT capped at 600" 600 "$(migrate_limit 900)"
check "MIGRATE_TIMEOUT not a number" 300 "$(migrate_limit 10m)"
exit $fail
