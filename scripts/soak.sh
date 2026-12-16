#!/usr/bin/env bash
# #829 (E43-S21): the Next server's soak test, in one command. On the contract harness's production stack (its own
# compose project and port, so it doesn't meet another harness run), with the Next app at its production limit
# (compose.prod.yaml: 256 MB, restart unless-stopped):
#   1. the stack up (scripts/contract-harness.sh up), then the Next app and the proxy sending pages to it;
#   2. test data (web/scripts/soak-seed.mjs): a member with a club, posts, chat and events;
#   3. web/scripts/visitors.mjs for SOAK_HOURS, half the visitors signed in as that member;
#   4. the Next container's memory every 30 s (docker stats) into stats.csv;
#   5. its restart count and OOM flag, and the verdict (web/scripts/soak-verdict.mjs): no restarts, and under 10 MB an
#      hour of growth after a 30-minute warm-up.
# Results go to $SOAK_OUT (default soak-results/<UTC time>/): stats.csv, visitors.log, verdict.txt. Exit 0 on a pass.
#
#   scripts/soak.sh                      six hours, the images already built
#   SOAK_HOURS=0.25 scripts/soak.sh      a quick run to try it (too short for a verdict on growth)
#   SOAK_BUILD=1 scripts/soak.sh         build the images first (IMAGE_REPO/APP_VERSION as the harness's)
#   SOAK_KEEP=1 scripts/soak.sh          leave the stack up afterwards (it's taken down by default)
#
# It needs Docker, Node 26, and the Rust toolchain (the harness enrols its admin's second factor with cargo). The stack
# takes about 3 to 4 GB for the whole run, outside any job cgroup: run it where nothing else competes for the CPU, or
# the visitors ask for fewer pages and the soak tells less.
set -euo pipefail
cd "$(dirname "$0")/.."

HOURS=${SOAK_HOURS:-6}
export CONTRACT_PROJECT=${CONTRACT_PROJECT:-vclubroom-soak}
export HTTP_PORT=${HTTP_PORT:-18090}
export MAILPIT_PORT=${MAILPIT_PORT:-18091}
export IMAGE_REPO=${IMAGE_REPO:-vclubroom}
export APP_VERSION=${APP_VERSION:-soak}
OUT=${SOAK_OUT:-soak-results/$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$OUT"

compose() { docker compose -p "$CONTRACT_PROJECT" -f compose.yaml -f compose.prod.yaml -f scripts/contract-harness.compose.yaml "$@"; }
env_value() { sed -n "s/^$1=//p" .env | tail -n 1; }
say() { echo "[soak $(date -u +%H:%M:%S)] $*"; }

if [ "${SOAK_BUILD:-}" = 1 ]; then
  say "building the images ($IMAGE_REPO-*:$APP_VERSION)"
  docker build -t "$IMAGE_REPO-proxy:$APP_VERSION" -f frontend/Dockerfile .
  docker build -t "$IMAGE_REPO-frontend:$APP_VERSION" -f web/Dockerfile .
  docker build -t "$IMAGE_REPO-migrate:$APP_VERSION" -f deploy/migrate/Dockerfile .
  docker build -t "$IMAGE_REPO-backend:$APP_VERSION" backend
  docker build -t "$IMAGE_REPO-backend-rs:$APP_VERSION" backend-rs
fi

stats_pid=""
SEED_FILE="$OUT/.seed.env"                        # the member's session: mode 0600, sourced, then deleted (#907)
cleanup() {
  rm -f "$SEED_FILE"
  [ -n "$stats_pid" ] && kill "$stats_pid" 2>/dev/null || true
  if [ "${SOAK_KEEP:-}" != 1 ]; then say "taking the stack down"; scripts/contract-harness.sh down >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

say "the stack up (project $CONTRACT_PROJECT, port $HTTP_PORT)"
scripts/contract-harness.sh up
say "the Next app, and the proxy sending pages to it"
COMPOSE_PROFILES=next compose up -d --no-build --wait frontend
NEXT_PAGES=1 COMPOSE_PROFILES=next compose up -d --no-build --no-deps --force-recreate --wait proxy
container=$(compose ps -q frontend)
[ -n "$container" ] || { echo "the Next container isn't running" >&2; exit 1; }

say "test data"
rm -f "$SEED_FILE"
BASE_URL="http://127.0.0.1:$HTTP_PORT" ADMIN_USERNAME="$(env_value APP_BOOTSTRAP_ADMIN_USERNAME)" \
  ADMIN_PASSWORD="$(env_value APP_BOOTSTRAP_ADMIN_PASSWORD)" ADMIN_TOTP_SECRET="$(env_value HARNESS_ADMIN_TOTP_SECRET)" \
  SOAK_SEED_FILE="$SEED_FILE" node web/scripts/soak-seed.mjs
# shellcheck disable=SC1090
. "$SEED_FILE"                                    # SOAK_COOKIE_NAME, SOAK_SESSION, SOAK_CLUB, each single-quoted
rm -f "$SEED_FILE"
say "signed-in visitors read club $SOAK_CLUB as its member"

say "memory every 30 s into $OUT/stats.csv"
( while true; do
    printf '%s,%s\n' "$(date +%s)" "$(docker stats --no-stream --format '{{.MemUsage}}' "$container" 2>/dev/null || echo '?')"
    sleep 30
  done ) >> "$OUT/stats.csv" &
stats_pid=$!

seconds=$(awk "BEGIN { printf \"%d\", $HOURS * 3600 }")
say "visitors for $HOURS h ($seconds s)"
set +e
BASE_URL="http://127.0.0.1:$HTTP_PORT" COOKIE_NAME="$SOAK_COOKIE_NAME" SESSION="$SOAK_SESSION" CLUB="$SOAK_CLUB" \
  VISITORS="${SOAK_VISITORS:-20}" DURATION="$seconds" PROGRESS=600 node web/scripts/visitors.mjs 2>&1 | tee "$OUT/visitors.log"
set -e
kill "$stats_pid" 2>/dev/null || true
stats_pid=""

restarts=$(docker inspect -f '{{.RestartCount}}' "$container")
oom=$(docker inspect -f '{{.State.OOMKilled}}' "$container")
say "verdict"
set +e
node web/scripts/soak-verdict.mjs "$OUT/stats.csv" "$restarts" "$oom" | tee "$OUT/verdict.txt"
status=${PIPESTATUS[0]}
set -e
say "results in $OUT"
exit "$status"
