#!/usr/bin/env bash
# Which parts of the repository a change touches, as GitHub Actions outputs (ci.yml's "What changed" job):
#   backend      the Java backend's tests          backend/, the migrate image (deploy/migrate, deploy/flyway.toml)
#   backend_rs   the Rust backend's tests          backend-rs/, Flyway's migrations, scripts/flyway-sql.sh
#   frontend     lint, tests, build and size       frontend/, web/ (the Next.js app, E43), the npm workspace's root
#                                                  package.json and package-lock.json
#   stack        images, compose and the harness   the backends, the proxy (frontend/ outside src/ and public/),
#                                                  compose files, .env.example, deploy/, scripts/
# Documentation alone (READMEs, ARCHITECTURE and CONTRIBUTING anywhere, docs/ or its submodule, readme-assets/,
# .halite/) runs none of them. Any other path, the workflows
# included, runs everything: a new kind of file is checked in full until this script learns about it.
# A push to main runs everything too.
#
#   changed-parts.sh EVENT BASE HEAD
set -euo pipefail
event=$1 base=${2:-} head=${3:-HEAD}

all() { printf 'backend=true\nbackend_rs=true\nfrontend=true\nstack=true\n'; exit 0; }
[ "$event" = pull_request ] || [ "$event" = merge_group ] || all
[ -n "$base" ] || all

backend=false backend_rs=false frontend=false stack=false
while IFS= read -r file; do
  case $file in
    *README.md | *ARCHITECTURE.md | *CONTRIBUTING.md | docs | docs/* | readme-assets/* | .halite/*) ;;   # documentation (not the app's own
                                                  # Markdown content, such as guides under frontend/src)
    backend/src/main/resources/db/migration/*) backend=true backend_rs=true stack=true ;;
    backend/*) backend=true stack=true ;;
    backend-rs/*) backend_rs=true stack=true ;;
    scripts/flyway-sql.sh) backend_rs=true stack=true ;;
    scripts/lint-parser-check.mjs) frontend=true ;;     # the frontend job runs it (E43-S09)
    frontend/src/* | frontend/public/*) frontend=true ;;
    frontend/* | web/* | package.json | package-lock.json) frontend=true stack=true ;;
    deploy/migrate/* | deploy/flyway.toml) backend=true stack=true ;;   # #1604: checked against Java's Flyway
    compose*.yaml | .env.example | deploy/* | scripts/*) stack=true ;;
    *) all ;;
  esac
done < <(git diff --name-only "$(git merge-base "$base" "$head")" "$head")

printf 'backend=%s\nbackend_rs=%s\nfrontend=%s\nstack=%s\n' "$backend" "$backend_rs" "$frontend" "$stack"
