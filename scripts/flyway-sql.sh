#!/usr/bin/env bash
# Prints the Java backend's Flyway migrations as one SQL script, in version order, for psql: a database for the Rust
# backend's query macros (backend-rs/README.md, "Queries and the .sqlx cache") without starting Java.
#   scripts/flyway-sql.sh | psql -v ON_ERROR_STOP=1 -q "$DATABASE_URL"
set -euo pipefail
cd "$(dirname "$0")/../backend/src/main/resources/db/migration"
find . -name 'V*__*.sql' | awk -F/ '{ split($NF, v, "__"); print substr(v[1], 2) "\t" $0 }' | sort -n | cut -f2 |
  while read -r file; do
    printf -- '-- %s\nBEGIN;\n' "$file"
    cat "$file"
    printf '\nCOMMIT;\n'
  done
