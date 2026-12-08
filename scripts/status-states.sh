#!/usr/bin/env bash
# Puts the contract harness's stack (scripts/contract-harness.sh up) into each state the status page shows (E61-S14,
# the design lead's specs/status-page.md), for screenshots and checks by hand. Each command first puts everything
# back running, then sets up its state.
#
#   scripts/status-states.sh working       everything running: "Everything is working."
#   scripts/status-states.sh updating      a deploy window, the worker stopped: Notifications and email "Updating",
#                                          the summary "We're updating Clubroom…"
#   scripts/status-states.sh sp2b          a deploy window, every row passing: rows Working, the summary Updating
#   scripts/status-states.sh partly        the public role stopped: Calendar feeds and public pages "Partly working",
#                                          "Slower than usual." (api answers for it)
#   scripts/status-states.sh slow-update   a deploy window opened 11 minutes ago, the worker stopped: Notifications
#                                          and email "Partly working", "This update is taking longer than usual."
#   scripts/status-states.sh down          the worker stopped: Notifications and email "Not working"
#   scripts/status-states.sh previous      for Admin > Platform > Health: a second api instance on an older version,
#                                          beating for 2 minutes ("Previous version")
#   scripts/status-states.sh show          the public status, as JSON
#
# Each process checks the status at most every 10 s and nginx keeps an answer 10 s: give a change 20 s to show.
# A stopped process removes its heartbeat, so its row changes at the next check.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${CONTRACT_PROJECT:-vclubroom-contract}
RUST=(backend-rs-api backend-rs-public backend-rs-worker)

compose() { docker compose -p "$PROJECT" -f compose.yaml -f compose.prod.yaml "$@"; }
redis() { compose exec -T redis redis-cli "$@" >/dev/null; }
port() { sed -n 's/^HTTP_PORT=//p' .env | tail -n 1; }
ago() { date -u -d "@$(( $(date +%s) - $1 ))" +%Y-%m-%dT%H:%M:%SZ; }   # GNU date

reset() {
  [ -f .env ] || { echo "No harness stack here: scripts/contract-harness.sh up" >&2; exit 2; }
  redis DEL deploy:window
  # The stack has no ticket tracker, so its sync never moves on: after 10 minutes, Help and feedback would show
  # "Replies to tickets may be slow." (Java's rule too). Pretend it just synced.
  compose exec -T postgres sh -c 'psql -q -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "UPDATE support.tracker_cursor SET read_until = now()"' \
    >/dev/null
  compose up -d --no-build --no-deps --wait "${RUST[@]}" >/dev/null 2>&1
}
window() { redis SET deploy:window "{\"since\":\"$(ago "$1")\",\"version\":\"v0.0.0-harness\"}" EX 2400; }
stop() { compose stop "$1" >/dev/null 2>&1; }

previous() {
  local i beat
  for i in $(seq 24); do
    beat=$(printf '{"instance":"previous-api","roles":["api"],"version":"v0.0.0-previous","revision":"0000000",'`
      `'"startedAt":"%s","beatAt":"%s","memory":{"used":52428800,"limit":134217728},"signals":{}}' \
      "$(ago 273600)" "$(ago 0)")
    redis SET heartbeat:previous-api "$beat" EX 120
    redis ZADD heartbeats "$(date +%s%3N)" previous-api
    [ "$i" = 24 ] || sleep 5
  done
  redis DEL heartbeat:previous-api
  redis ZREM heartbeats previous-api
}

case ${1:-} in
  working) reset ;;
  updating) reset; window 60; stop backend-rs-worker ;;
  sp2b) reset; window 60 ;;
  partly) reset; stop backend-rs-public ;;
  slow-update) reset; window 660; stop backend-rs-worker ;;
  down) reset; stop backend-rs-worker ;;
  previous) reset; echo "An older api instance beats for 2 minutes…"; previous ;;
  show) curl -sS "http://127.0.0.1:$(port)/api/public/status"; echo ;;
  *) sed -n '2,20p' "$0" >&2; exit 2 ;;
esac
