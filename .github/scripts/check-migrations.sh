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
trap 'status=$?; [ $status -eq 0 ] || echo "check-migrations: exit $status. The ::error lines above say why; if there are none, a command in the script failed (its own message is above)." >&2' EXIT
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
        | grep -viE '^drop[[:space:]]+(constraint|index|default|not)$' || true)
    retyped=$(printf '%s\n' "$narrowing" | grep -iE '[[:space:]]type$' | head -1 || true)
    removed=$(printf '%s\n' "$narrowing" | grep -viE '[[:space:]]type$' | grep -v '^$' | head -1 || true)
    marked() { git show "$head:$f" | grep -qiE "^[[:space:]]*--[[:space:]]*$1"; }
    # A drop or a rename is a contraction: only `-- contract: #<issue>` lets it through. A type change may instead say
    # it isn't one (`-- not-a-contraction: <why>`: the same type and length, another collation), which the review reads
    # (#598). `-- java-rollback-safe:` is check-expand-only.py's alone and counts for nothing here.
    if [ -n "$removed" ] && ! marked 'contract:[[:space:]]*#?[0-9]+'; then
        echo "::error file=$f::V$v has \"$removed\": an older release still running on this schema may need it. Expand first, contract in a later release, and mark it with a \`-- contract: #<issue>\` line (CONTRIBUTING)."
        fail=1
    elif [ -n "$retyped" ] && ! marked 'contract:[[:space:]]*#?[0-9]+' && ! marked 'not-a-contraction:[[:space:]]*[^[:space:]]'; then
        echo "::error file=$f::V$v has \"$retyped\": an older release still running on this schema may need the old type. Mark it \`-- contract: #<issue>\` (and ship it a release later), or, when the type stays the same (another collation, say), \`-- not-a-contraction: <why>\`."
        fail=1
    elif [ -n "$retyped" ] && marked 'not-a-contraction:'; then
        echo "::warning file=$f::V$v changes a type and says it isn't a contraction: $(git show "$head:$f" | grep -iE '^[[:space:]]*--[[:space:]]*not-a-contraction:' | head -1 | sed -E 's/^[[:space:]]*--[[:space:]]*//')"
    fi
done
# #598: expand-only while a rollback to a release with Java is possible (check-expand-only.py says what that rules out).
# The window is read from main and from the branch, and the stricter wins: it's open if either says `open` or a date
# on or after today. Main alone would let a branch reopen a closed window and slip a contraction in with it; the
# branch alone fails on one from before the file (#683). A missing or empty file means open. Under `set -euo pipefail`
# every step must be allowed to find nothing, or a missing file ends the whole check with a bare exit 1.
window() {   # <ref>: open, or a YYYY-MM-DD date
    local value
    value=$({ git show "$1:.github/java-rollback-until" 2>/dev/null || true; } | { grep -Ev '^[[:space:]]*(#|$)' || true; } \
        | head -1 | tr -d '[:space:]')
    [ -n "$value" ] || value=open
    if [ "$value" != open ] && ! [[ "$value" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
        echo "::error file=.github/java-rollback-until::\"$value\" (at $1) is neither open nor a YYYY-MM-DD date." >&2
        return 1
    fi
    echo "$value"
}
main_window=$(window "$main")
head_window=$(window "$head")
if [ "$main_window" = open ] || [ "$head_window" = open ]; then
    until_date=open
elif [[ "$head_window" > "$main_window" ]]; then
    until_date=$head_window
else
    until_date=$main_window
fi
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
