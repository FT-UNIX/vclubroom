#!/usr/bin/env bash
# Flyway runs without out-of-order (deliberately: a migration that slips in below one already applied would run on a
# fresh database but never on production). So a pull request's new migrations must all be newer than main's newest,
# and no version may appear twice. Usage: check-migrations.sh <main ref> <head ref>
#
# #1604: a deploy that fails, or a rollback, runs the previous release on the newer schema (migrations aren't undone),
# so a release's migrations only add: expand, then contract. A new migration that drops, renames or changes a type
# (DROP TABLE/COLUMN/…, RENAME, ALTER … TYPE) says which issue it contracts for, in a `-- contract: #<issue>` line,
# and ships a release after the code that stopped using what it removes (CONTRIBUTING). Dropping a constraint, an
# index, a default or NOT NULL only widens what's allowed, so it needs no marker.
set -euo pipefail
main=$1 head=$2
dir=backend/src/main/resources/db/migration
list() { git ls-tree -r --name-only "$1" -- "$dir" | grep -E '/V[0-9][0-9_.]*__[^/]*\.sql$' || true; }
version() { sed -E 's|.*/V([0-9_.]+)__.*|\1|'; }
newest=$(list "$main" | version | sort -V | tail -1)
fail=0
repeated=$(list "$head" | version | sort | uniq -d)
if [ -n "$repeated" ]; then
    echo "::error::Migration versions used twice: $(echo $repeated). Give each its own."
    fail=1
fi
for f in $(comm -13 <(list "$main" | sort) <(list "$head" | sort)); do
    v=$(echo "$f" | version)
    if [ "$v" = "$newest" ] || [ "$(printf '%s\n%s\n' "$newest" "$v" | sort -V | tail -1)" != "$v" ]; then
        echo "::error file=$f::V$v isn't newer than main's newest migration, V$newest: renumber it above (Flyway runs them in order only)."
        fail=1
    else
        echo "ok   V$v"
    fi
    # the statements without comments, then anything that narrows what the previous release relies on
    body=$(git show "$head:$f" | sed -e 's/--.*$//' | tr '\n' ' ')
    narrowing=$(printf '%s' "$body" \
        | grep -oiE '\bdrop[[:space:]]+[a-z_]+|\brename\b|\balter[[:space:]]+column[[:space:]]+[a-z0-9_"]+[[:space:]]+(set[[:space:]]+data[[:space:]]+)?type\b' \
        | grep -viE '^drop[[:space:]]+(constraint|index|default|not)$' | head -1 || true)
    if [ -n "$narrowing" ] && ! git show "$head:$f" | grep -qiE '^[[:space:]]*--[[:space:]]*contract:[[:space:]]*#?[0-9]+'; then
        echo "::error file=$f::V$v has \"$narrowing\": an older release still running on this schema may need it. Expand first, contract in a later release, and mark it with a \`-- contract: #<issue>\` line (CONTRIBUTING)."
        fail=1
    fi
done
exit $fail
