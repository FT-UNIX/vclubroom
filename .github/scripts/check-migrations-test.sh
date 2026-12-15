#!/usr/bin/env bash
# The two migration rules together (#1604's expand/contract, #598's window while Java can come back), on throwaway
# commits made from HEAD (no branch or work tree changes): each case's exit code with the window open and closed.
# Usage: check-migrations-test.sh <main ref>
set -uo pipefail
main=$1
here=$(dirname "$0")
dir=backend/src/main/resources/db/migration/club
bad=0
commit() {   # <window: open|closed> <sql>: a commit on HEAD with one new migration and that window
    local window=$1 sql=$2 idx blob until
    idx=$(mktemp)
    GIT_INDEX_FILE=$idx git read-tree HEAD
    blob=$(printf '%b' "$sql" | git hash-object -w --stdin)
    until=$(printf '%s\n' "$([ "$window" = open ] && echo open || echo 2000-01-01)" | git hash-object -w --stdin)
    GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$blob,$dir/V209901010000__case.sql" \
        --cacheinfo "100644,$until,.github/java-rollback-until"
    # its own identity: a CI runner has none, and without one commit-tree fails and leaves nothing to check
    GIT_AUTHOR_NAME=check GIT_AUTHOR_EMAIL=check@invalid GIT_COMMITTER_NAME=check GIT_COMMITTER_EMAIL=check@invalid \
        git commit-tree "$(GIT_INDEX_FILE=$idx git write-tree)" -p HEAD -m case
    rm -f "$idx"
}
case_() {   # <name> <exit when open> <exit when closed> <sql>
    local name=$1 want_open=$2 want_closed=$3 sql=$4 window want got
    for window in open closed; do
        want=$([ "$window" = open ] && echo "$want_open" || echo "$want_closed")
        local head
        if ! head=$(commit "$window" "$sql") || [ -z "$head" ]; then
            echo "FAIL: $name, window $window: the throwaway commit wasn't made"
            bad=1
            continue
        fi
        "$here/check-migrations.sh" "$main" "$head" > /dev/null 2>&1
        got=$?
        if [ "$got" != "$want" ]; then
            echo "FAIL: $name, window $window: exit $got, wanted $want"
            bad=1
        fi
    done
}
case_ "adding a column" 0 0 'ALTER TABLE club.clubs ADD COLUMN x text;\n'
case_ "a drop with only java-rollback-safe" 1 1 '-- java-rollback-safe: says so\nALTER TABLE club.clubs DROP COLUMN x;\n'
case_ "a rename with only java-rollback-safe" 1 1 '-- java-rollback-safe: says so\nALTER TABLE club.clubs RENAME COLUMN a TO b;\n'
case_ "a drop marked contract" 1 0 '-- contract: #1\nALTER TABLE club.clubs DROP COLUMN x;\n'
case_ "a type marked not-a-contraction" 0 0 '-- not-a-contraction: same length, another collation\nALTER TABLE club.clubs ALTER COLUMN name TYPE varchar(80) COLLATE "C";\n'
case_ "a type with only java-rollback-safe" 1 1 '-- java-rollback-safe: says so\nALTER TABLE club.clubs ALTER COLUMN name TYPE varchar(80) COLLATE "C";\n'
case_ "a type marked contract" 1 0 '-- contract: #1\nALTER TABLE club.clubs ALTER COLUMN name TYPE text;\n'
case_ "a drop marked not-a-contraction" 1 1 '-- not-a-contraction: says so\nALTER TABLE club.clubs DROP COLUMN x;\n'
[ $bad = 0 ] && echo "check-migrations cases ok"
exit $bad
