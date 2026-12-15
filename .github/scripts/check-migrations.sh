#!/usr/bin/env bash
# Flyway runs without out-of-order (deliberately: a migration that slips in below one already applied would run on a
# fresh database but never on production). So a pull request's new migrations must all be newer than main's newest,
# and no version may appear twice. Usage: check-migrations.sh <main ref> <head ref>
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
done
# #598: expand-only while a rollback to a release with Java is possible (check-expand-only.py says what that rules out).
until_date=$(git show "$head:.github/java-rollback-until" 2>/dev/null | grep -Ev '^\s*(#|$)' | head -1 | tr -d '[:space:]')
if [ "$until_date" = open ] || [[ "$until_date" > "$(date -u +%F)" ]] || [ "$until_date" = "$(date -u +%F)" ]; then
    new=$(comm -13 <(list "$main" | sort) <(list "$head" | sort))
    if [ -n "$new" ]; then
        tmp=$(mktemp -d)
        for f in $new; do mkdir -p "$tmp/$(dirname "$f")"; git show "$head:$f" > "$tmp/$f"; done
        (cd "$tmp" && python3 -I "$OLDPWD/.github/scripts/check-expand-only.py" $new) || fail=1
        rm -rf "$tmp"
    fi
else
    echo "Java rollback window ended ($until_date): contract migrations allowed"
fi
exit $fail
