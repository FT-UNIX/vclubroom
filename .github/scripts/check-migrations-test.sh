#!/usr/bin/env bash
# The two migration rules together (#1604's expand/contract, #598's window while Java can come back), on throwaway
# commits made from HEAD (no branch or work tree changes): each case's exit code with the window open and closed.
# Usage: check-migrations-test.sh <main ref>
set -uo pipefail
main=$1
here=$(dirname "$0")
dir=backend/src/main/resources/db/migration/club
bad=0
ident() { GIT_AUTHOR_NAME=check GIT_AUTHOR_EMAIL=check@invalid GIT_COMMITTER_NAME=check GIT_COMMITTER_EMAIL=check@invalid "$@"; }
# A throwaway "main" (HEAD with the window: open, closed, or no file at all) and a head on it with one new migration;
# prints both. The window is read from main, as check-migrations.sh reads it. No branch or work tree changes.
commits() {   # <main's window: open|closed|none> <sql> [the head's own window: open|closed]
    local window=$1 sql=$2 own=${3:-} idx blob until base head
    idx=$(mktemp)
    GIT_INDEX_FILE=$idx git read-tree HEAD
    if [ "$window" = none ]; then
        GIT_INDEX_FILE=$idx git update-index --force-remove .github/java-rollback-until
    else
        until=$(printf '%s\n' "$([ "$window" = open ] && echo open || echo 2000-01-01)" | git hash-object -w --stdin)
        GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$until,.github/java-rollback-until"
    fi
    base=$(ident git commit-tree "$(GIT_INDEX_FILE=$idx git write-tree)" -p HEAD -m base) || { rm -f "$idx"; return 1; }
    blob=$(printf '%b' "$sql" | git hash-object -w --stdin)
    GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$blob,$dir/V209901010000__case.sql"
    if [ -n "$own" ]; then
        until=$(printf '%s\n' "$([ "$own" = open ] && echo open || echo 2000-01-01)" | git hash-object -w --stdin)
        GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$until,.github/java-rollback-until"
    fi
    head=$(ident git commit-tree "$(GIT_INDEX_FILE=$idx git write-tree)" -p "$base" -m case) || { rm -f "$idx"; return 1; }
    rm -f "$idx"
    echo "$base $head"
}
case_() {   # <name> <exit when open> <exit when closed> <sql> [exit with no window file at all]
    local name=$1 want_open=$2 want_closed=$3 sql=$4 want_none=${5:-} window want got pair
    for window in open closed none; do
        case $window in open) want=$want_open ;; closed) want=$want_closed ;; none) want=$want_none ;; esac
        [ -n "$want" ] || continue
        if ! pair=$(commits "$window" "$sql") || [ -z "$pair" ]; then
            echo "FAIL: $name, window $window: the throwaway commits weren't made"
            bad=1
            continue
        fi
        "$here/check-migrations.sh" ${pair% *} ${pair#* } > /dev/null 2>&1
        got=$?
        if [ "$got" != "$want" ]; then
            echo "FAIL: $name, window $window: exit $got, wanted $want"
            bad=1
        fi
    done
}
case_ "adding a column" 0 0 'ALTER TABLE club.clubs ADD COLUMN x text;\n' 0
case_ "a drop with only java-rollback-safe" 1 1 '-- java-rollback-safe: says so\nALTER TABLE club.clubs DROP COLUMN x;\n'
case_ "a rename with only java-rollback-safe" 1 1 '-- java-rollback-safe: says so\nALTER TABLE club.clubs RENAME COLUMN a TO b;\n'
case_ "a drop marked contract" 1 0 '-- contract: #1\nALTER TABLE club.clubs DROP COLUMN x;\n' 1
case_ "a type marked not-a-contraction" 0 0 '-- not-a-contraction: same length, another collation\nALTER TABLE club.clubs ALTER COLUMN name TYPE varchar(80) COLLATE "C";\n'
case_ "a type with only java-rollback-safe" 1 1 '-- java-rollback-safe: says so\nALTER TABLE club.clubs ALTER COLUMN name TYPE varchar(80) COLLATE "C";\n'
case_ "a type marked contract" 1 0 '-- contract: #1\nALTER TABLE club.clubs ALTER COLUMN name TYPE text;\n'
case_ "a drop marked not-a-contraction" 1 1 '-- not-a-contraction: says so\nALTER TABLE club.clubs DROP COLUMN x;\n'
# The stricter window wins: a branch can't reopen a closed window to slip a contraction in with it
if pair=$(commits closed '-- contract: #1\nALTER TABLE club.clubs DROP COLUMN x;\n' open) && [ -n "$pair" ]; then
    "$here/check-migrations.sh" ${pair% *} ${pair#* } > /dev/null 2>&1
    got=$?
    [ "$got" = 1 ] || { echo "FAIL: main closed, the branch reopens it with a contract step: exit $got, wanted 1"; bad=1; }
else
    echo "FAIL: main closed, the branch reopens it: the throwaway commits weren't made"; bad=1
fi
if pair=$(commits open 'ALTER TABLE club.clubs ADD COLUMN x text;\n' closed) && [ -n "$pair" ]; then
    "$here/check-migrations.sh" ${pair% *} ${pair#* } > /dev/null 2>&1
    got=$?
    [ "$got" = 0 ] || { echo "FAIL: main open, the branch closes it, an addition: exit $got, wanted 0"; bad=1; }
fi
[ $bad = 0 ] && echo "check-migrations cases ok"
exit $bad
