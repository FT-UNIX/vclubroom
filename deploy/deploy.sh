#!/usr/bin/env bash
# Deploys Clubroom on the server (09-deployment §11.2; E22-S02). Run it in the demo's OWN clone, never in a
# working copy you develop in: it switches that clone to the version it deploys.
#
#   deploy/deploy.sh v1.2.0           deploy a release: the images CI built for that tag (.github/workflows/release.yml)
#   deploy/deploy.sh v2.0.0 --major   a new major version: refused without --major, since a major release goes to
#                                     production only after its review (CONTRIBUTING: release-prod-v<MAJOR> branches)
#   deploy/deploy.sh rollback         go back to the previous version (run it again to return)
#   deploy/deploy.sh status [--json]  what's live, what came before, and the last deploys
#   deploy/deploy.sh [main]           build and deploy the latest main on this server (the way before releases)
#   --by <login>                      who asked for the deploy, recorded in the history instead of the Unix user
#
# Every deploy checks first that it can run (free disk, the .env keys the release needs: exit 2 and nothing changed if
# not), backs up the data (scripts/backup.sh), then replaces the services one at a time, each waiting until it reports
# healthy (E66-S01). If one doesn't, it puts the previous version back by itself. A database migration isn't undone by
# going back: releases only add to the schema, and drop things in a later release (expand, then contract), so the
# previous version still runs, and old and new Java replicas can serve side by side for the seconds a deploy overlaps them.
#
# Exit codes: 0 live and healthy · 1 failed, but nothing changed or the previous version is live again · 2 rejected
# (bad arguments, unknown version, --major missing, not a deployable clone), nothing changed · 3 another deploy is
# running · 4 failed AND the previous version couldn't be put back: someone must look now.
# Progress, docker's included, goes to stdout, one line at a time and without colours when it isn't a terminal;
# the final error line goes to stderr.
#
# Settings (environment): DEPLOY_PROJECT (vclubroom-demo), DEPLOY_STATE_DIR (~/vclubroom-deploys: live version,
# previous version, history), IMAGE_REPO (ghcr.io/ft-unix/vclubroom; set it in .env rather than here, so
# scripts/scale-demo.sh and by-hand compose commands use it too), HEALTH_TIMEOUT seconds (420: all the health waits
# of one switch together, so a deploy and its auto-rollback stay well inside a caller's 30-minute limit),
# SERVICE_TIMEOUT seconds (120: one Rust role or the Next.js app), JAVA_TIMEOUT seconds (240: the Java replicas),
# MIGRATE_TIMEOUT seconds (300, at most 600: the database migrations, #1604; with a failed rollout's health waits and
# the revert's, more could pass Halite Deploy's 30 minutes, which would then show a timeout instead of exit 1 or 4),
# DEPLOY_MIN_FREE_GB (5: free space Docker needs for the pull), SKIP_BACKUP=1 to skip the backup.
# Option B (dedicated connector): COMPOSE_PROFILES=tunnel in .env.
set -euo pipefail

PROJECT=${DEPLOY_PROJECT:-vclubroom-demo}    # own project name: compose.yaml's "vclubroom" is the dev stack
STATE=${DEPLOY_STATE_DIR:-$HOME/vclubroom-deploys}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-420}
SERVICE_TIMEOUT=${SERVICE_TIMEOUT:-120}
JAVA_TIMEOUT=${JAVA_TIMEOUT:-240}
MIN_FREE_GB=${DEPLOY_MIN_FREE_GB:-5}
DEADLINE=0                                   # when the current switch's health waits must be done (switch_to)
VERSION_RE='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
LOGIN_RE='^[a-z0-9][a-z0-9-]{0,38}$'
# The status page says "Updating" while a deploy runs (E61-S14): deploy:window in Redis, set as the switch starts and
# removed however the deploy ends (an EXIT trap). A deploy.sh killed outright (Halite Deploy's job timeout, 30 min by
# default, ends in SIGKILL) can't remove it, so it expires by itself a little after that timeout. If the timeout is
# raised, the worst case is "Updating" ending early; the status page shows "taking longer than usual" after 10 min.
DEPLOY_WINDOW_TTL=2400
COMPOSE_OUTPUT=()
[ -t 1 ] || COMPOSE_OUTPUT=(--ansi never --progress plain)   # plain lines for a caller that streams them
BY=""
REASON=""                                    # why the switch failed, for the final error line

say() { printf '%s\n' "$*"; }
# The final line, on stderr. A caller that isn't a terminal (Halite Deploy) shows it next to its own Failed badge, so
# it gets the text without the glyph.
fail() {
  local code=$1; shift
  if [ -t 2 ]; then printf '✖ %s\n' "$*" >&2; else printf '%s\n' "$*" >&2; fi
  exit "$code"
}
reject() { fail 2 "$@"; }
compose() { docker compose "${COMPOSE_OUTPUT[@]}" -p "$PROJECT" -f compose.yaml -f compose.prod.yaml "$@"; }
step() { compose "$@" 2>&1; }                 # compose reports progress on stderr: a step's progress belongs on stdout
live() { cat "$STATE/live" 2>/dev/null || true; }
previous() { cat "$STATE/previous" 2>/dev/null || true; }
major() { [[ $1 =~ $VERSION_RE ]] && printf '%s' "${BASH_REMATCH[1]}"; }
who() { printf '%s' "${BY:-$(id -un)}"; }
log() { printf '%s  %-10s %-16s → %-16s %s\n' "$(date -Is)" "$(who)" "${1:-none}" "$2" "$3" >> "$STATE/history.log"; }

usage() {
  sed -n '5,11p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

# One backend's state: healthy, starting, unhealthy, or the container's state (exited, restarting, …) if not running.
container_state() {
  local s
  s=$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$1")
  case $s in running/*) printf '%s' "${s#running/}" ;; *) printf '%s' "${s%%/*}" ;; esac
}

# A service's overall state: the first replica that isn't healthy (or running, for a service without a health
# check) decides it; "down" when it has no containers.
service_state() {
  local ids id s worst=""
  ids=$(compose ps -q -a "$1" 2>/dev/null || true)
  [ -n "$ids" ] || { printf 'down'; return; }
  for id in $ids; do
    s=$(container_state "$id")
    [ "$s" = none ] && s=running
    case $s in healthy|running) worst=${worst:-$s} ;; *) worst=$s; break ;; esac
  done
  printf '%s' "$worst"
}

# The backend services the checked-out compose files define: the Java backend, then the Rust one's (E61), sorted:
# backend-rs alone in the releases that added it, one backend-rs-<role> per process role from E61-S13 on. A release
# put back by a rollback is waited for and reported with the services it defines, so none, one or several.
# The Next.js app (frontend, E43) counts too, but only where its compose profile is on (COMPOSE_PROFILES=next in .env):
# `compose config --services` leaves out a service whose profile is off, so until E43-S08 nothing changes here.
backends() {
  local rust
  rust=$(compose config --services 2>/dev/null | grep -E '^(backend-rs(-[a-z]+)?|frontend)$' | sort | tr '\n' ' ')
  printf 'backend%s' "${rust:+ ${rust% }}"
}

json_str() {                                   # a JSON string, or null for an empty value
  if [ -z "$1" ]; then printf 'null'; return; fi
  local s=${1//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\t'/ }
  printf '"%s"' "$s"
}

status() {
  if [ "${1:-}" = --json ]; then
    local proxy healthy=true last="" time user from to result services="" name state
    for name in $(backends); do                  # every backend must be healthy for the site to be
      state=$(service_state "$name")
      [ "$state" = healthy ] || healthy=false
      services+="$(json_str "$name"):$(json_str "$state"),"
    done
    proxy=$(service_state proxy)
    [ "$proxy" = running ] || healthy=false
    if [ -s "$STATE/history.log" ]; then
      read -r time user from _ to result < <(tail -n 1 "$STATE/history.log")
      [ "$from" = none ] && from=""
      last=$(printf '{"time":%s,"user":%s,"from":%s,"to":%s,"result":%s}' "$(json_str "$time")" "$(json_str "$user")" \
        "$(json_str "$from")" "$(json_str "$to")" "$(json_str "$result")")
    fi
    printf '{"live":%s,"previous":%s,"healthy":%s,"services":{%s"proxy":%s},"last":%s}\n' \
      "$(json_str "$(live)")" "$(json_str "$(previous)")" "$healthy" "$services" "$(json_str "$proxy")" "${last:-null}"
    return
  fi
  say "Live:     $(live)"
  say "Previous: $(previous)"
  say "Running images:"
  local -a services; read -ra services <<< "$(backends)"
  compose ps --format '  {{.Service}}  {{.Image}}  {{.Status}}' "${services[@]}" proxy 2>/dev/null || say "  (stack not running)"
  if [ -s "$STATE/history.log" ]; then say "Last deploys:"; tail -n 10 "$STATE/history.log" | sed 's/^/  /'; fi
}

# The backends report healthy (readiness), and the proxy answers through its published port: the last check, after the
# rollout, with what's left of the switch's time.
wait_healthy() {
  local limit deadline services service ids id state waiting addr
  limit=$(budget "$HEALTH_TIMEOUT"); deadline=$((SECONDS + limit))
  services=$(backends)
  say "Waiting for the backends ($services) to report healthy (up to ${limit}s)…"
  while :; do
    waiting=""                                   # why the first backend that isn't ready yet isn't
    for service in $services; do                 # each service needs containers of its own, all of them healthy
      ids=$(compose ps -q -a "$service")       # -a: a replica that crashed and exited must count too
      [ -n "$ids" ] || waiting=${waiting:-"$service has no container."}
      for id in $ids; do
        state=$(container_state "$id")
        [ "$state" = unhealthy ] && { REASON="$service is unhealthy."; say "$REASON"; return 1; }
        [ "$state" = healthy ] || waiting=${waiting:-"$service didn't become healthy within ${limit} s, it is $state."}
      done
    done
    [ -z "$waiting" ] && break
    # The last line is what a caller (Halite Deploy) shows as the reason: name the service and what's wrong.
    [ "$SECONDS" -lt "$deadline" ] || { REASON=$waiting; say "$REASON"; return 1; }
    sleep 5
  done
  addr=$(compose port proxy 80 2>/dev/null || true)
  if [ -n "$addr" ] && command -v curl >/dev/null; then
    curl -fsS -o /dev/null --max-time 10 "http://$addr/" || { say "The proxy doesn't answer on $addr."; return 1; }
  fi
}

# The seconds one health wait may take: its own limit, but not past the switch's deadline (HEALTH_TIMEOUT for all its
# waits together). Past the deadline a wait looks once: a service that is already healthy passes, any other fails.
budget() {
  local left=$((DEADLINE - SECONDS))
  [ "$left" -ge 0 ] || left=0
  if [ "$1" -lt "$left" ]; then printf '%s' "$1"; else printf '%s' "$left"; fi
}

# Waits until the given containers of SERVICE are healthy (or running, without a health check), for up to LIMIT
# seconds of the switch's time. A container that turns unhealthy or exits fails at once; the reason is the last line.
wait_containers() {
  local service=$1 limit until id state waiting
  limit=$(budget "$2"); until=$((SECONDS + limit)); shift 2
  while :; do
    waiting=""
    for id in "$@"; do
      state=$(container_state "$id")
      case $state in
        healthy|none) ;;
        unhealthy|exited|dead) REASON="$service is $state."; say "$REASON"; return 1 ;;
        *) waiting=${waiting:-$state} ;;
      esac
    done
    if [ -z "$waiting" ]; then say "$service is healthy."; return 0; fi
    if [ "$SECONDS" -ge "$until" ]; then
      REASON="$service didn't become healthy within $limit s, it is $waiting."; say "$REASON"; return 1
    fi
    sleep 2
  done
}

# A field of SERVICE in the effective compose config (its image, its replicas), read from the service's own block.
service_field() {
  compose config 2>/dev/null | awk -v svc="  $1:" -v key="$2:" '
    $0 == svc { inside = 1; next }
    inside && /^  [^ ]/ { exit }
    inside && $1 == key { print $2; exit }'
}
replicas() { local n; n=$(service_field "$1" replicas); printf '%s' "${n:-1}"; }

# SERVICE already runs N healthy containers of the current config and image: nothing to replace.
current() {
  local service=$1 n=$2 hash image ids id
  hash=$(compose config --hash "$service" 2>/dev/null | awk '{ print $2 }')
  image=$(docker image inspect -f '{{.Id}}' "$(service_field "$service" image)" 2>/dev/null) || return 1
  ids=$(compose ps -q "$service" 2>/dev/null) || return 1
  [ -n "$hash" ] && [ "$(wc -w <<< "$ids")" -eq "$n" ] || return 1
  for id in $ids; do
    [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}} {{.Image}}' "$id")" = "$hash $image" ] || return 1
    [[ $(container_state "$id") =~ ^(healthy|none)$ ]] || return 1
  done
}

# nginx resolves its upstreams' names when it loads its config: a reload points it at the containers running now, and
# its old workers finish the requests they have. Before the first deploy there's no proxy yet: it starts at the end.
reload_proxy() {
  [ -n "$(compose ps -q proxy 2>/dev/null)" ] || return 0
  compose exec -T proxy nginx -s reload >/dev/null 2>&1 && return 0
  REASON="The proxy didn't reload its configuration."; say "$REASON"; return 1
}

# Replaces a service whose containers answer requests without a gap: the new ones start next to the old ones, nginx
# is pointed at them once they're healthy, then the old ones stop (both backends finish what they're serving first)
# and nginx forgets them. If the new ones don't come up, they're removed and the old ones never stopped serving.
roll() {
  local service=$1 limit=$2 n old new
  n=$(replicas "$service")
  if current "$service" "$n"; then say "$service is up to date."; return 0; fi
  step rm -f "$service" >/dev/null || true       # stopped leftovers would pass for new containers
  old=$(compose ps -q "$service" 2>/dev/null || true)
  if [ -z "$old" ]; then                          # nothing serving yet: just start it
    step up -d --no-deps --no-build "$service" || return 1
    # shellcheck disable=SC2046  # one argument per container id
    wait_containers "$service" "$limit" $(compose ps -q -a "$service") && reload_proxy
    return
  fi
  say "Starting $n new $service next to the $(wc -w <<< "$old") running…"
  step up -d --no-deps --no-build --no-recreate --scale "$service=$(( $(wc -w <<< "$old") + n ))" "$service" || return 1
  new=$(compose ps -q -a "$service" | grep -vxF "$old" || true)
  # shellcheck disable=SC2086  # one argument per container id
  if [ -z "$new" ] || ! wait_containers "$service" "$limit" $new; then
    [ -z "$new" ] || docker rm -f $new >/dev/null 2>&1 || true
    return 1
  fi
  reload_proxy || return 1
  say "Stopping the old $service…"
  # shellcheck disable=SC2086
  { docker stop -t 30 $old >/dev/null && docker rm $old >/dev/null; } || { REASON="The old $service didn't stop."; say "$REASON"; return 1; }
  reload_proxy
}

# Replaces a service with one container that only does background work, or one nginx has a backup for: stopped, then
# started on the new version (compose leaves it alone when nothing changed).
recreate() {
  local service=$1 limit=$2 before after
  before=$(compose ps -q "$service" 2>/dev/null || true)
  step up -d --no-deps --no-build "$service" || return 1
  after=$(compose ps -q -a "$service" 2>/dev/null || true)
  # shellcheck disable=SC2086  # one argument per container id
  wait_containers "$service" "$limit" $after || return 1
  [ "$before" = "$after" ] || reload_proxy
}

# The checked-out release's services, one at a time, each healthy before the next (E66-S01), so the site keeps
# answering: one `up -d` for everything stopped every backend at once, and restarting nginx dropped every connection.
rollout() {
  local service rust
  DEADLINE=$((SECONDS + HEALTH_TIMEOUT))
  # The data services, recreated only when their config changed, as `up -d` always did.
  for service in postgres redis seaweedfs; do recreate "$service" "$SERVICE_TIMEOUT" || return 1; done
  # Java first. The schema is already the new release's (migrate_database, #1604); a release from before that has Java's
  # Flyway migrate it and grant the Rust backend its rights as it starts, so its new replicas being healthy means the
  # schema is the release's before any Rust role that reads it starts.
  roll backend "$JAVA_TIMEOUT" || return 1
  # Then the Rust roles: the background ones, then public (api is nginx's backup for its routes meanwhile), api last
  # and rolled, then the Next.js app, which calls the API. A release from before the roles has one backend-rs.
  rust=$(backends); rust=${rust#backend}
  for service in backend-rs-worker backend-rs-media backend-rs-public; do
    [[ " $rust " == *" $service "* ]] && { recreate "$service" "$SERVICE_TIMEOUT" || return 1; }
  done
  for service in $rust; do
    case $service in
      backend-rs-worker|backend-rs-media|backend-rs-public|backend-rs-api|frontend) ;;
      *) recreate "$service" "$SERVICE_TIMEOUT" || return 1 ;;
    esac
  done
  for service in backend-rs-api frontend; do
    [[ " $rust " == *" $service "* ]] && { roll "$service" "$SERVICE_TIMEOUT" || return 1; }
  done
  # The proxy: recreated only if its own image or settings changed (it holds the published port, so it can't run
  # twice: about a second without answers then), and reloaded otherwise.
  local before; before=$(compose ps -q proxy 2>/dev/null || true)
  step up -d --no-deps --no-build proxy || return 1
  [ "$before" != "$(compose ps -q proxy 2>/dev/null || true)" ] || reload_proxy || return 1
  # Everything else (the tunnel, the tracker, …), and the services this release dropped. A service whose profile is
  # off stays as it is.
  step up -d --no-build --remove-orphans || return 1
}

# Secrets only machines use (E61-S02: the Rust backend's database login and the proxy's secret for it; E23: the
# key that encrypts authenticator secrets; E46-S01: the push (VAPID) key): generated once, the first time a deploy
# needs them, appended to .env and never printed. Nobody has to know or type them. An existing value is never
# replaced: a new two-factor key would make every enrolled authenticator unreadable, and a new push key would silently
# stop every subscribed device. 32 random bytes, as hex, or as base64 with "base64".
ensure_secret() {
  local name=$1 format=${2:-hex} value
  grep -q "^$name=." .env && return 0
  sed -i "/^$name=\$/d" .env                    # an empty assignment would shadow nothing and confuse readers
  if [ "$format" = base64 ]; then
    value=$(head -c 32 /dev/urandom | base64 | tr -d '\n')
    [ ${#value} -eq 44 ] || { say "Couldn't generate $name."; return 1; }
  else
    value=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
    [ ${#value} -eq 64 ] || { say "Couldn't generate $name."; return 1; }
  fi
  printf '%s=%s\n' "$name" "$value" >> .env
  chmod 600 .env
  say "Generated $name in .env."
}

# The secrets the checked-out release needs, right after the checkout and before anything reads the compose files:
# compose refuses to read them while a required value is missing, so pulling or listing the services would fail first.
# A release from before the Rust backend (a rollback) needs only the two-factor key.
ensure_secrets() {
  ensure_secret APP_TWO_FACTOR_KEY base64 || return 1   # E23: without it, two-factor sign-in is unavailable
  ensure_secret PUSH_VAPID_KEY || return 1              # E46-S01: browsers' subscriptions are bound to it
  [ -x scripts/backend-rs-db-role.sh ] || return 0
  ensure_secret BACKEND_RS_DB_PASSWORD || return 1
  ensure_secret BACKEND_RS_PROXY_SECRET || return 1
}

# The Rust backend's database login (E61-S02), before the services start: PostgreSQL first, then the idempotent
# script, so the login exists when backend-rs starts and Java's migration grants its rights in the same deploy. A
# release from before the script (a rollback) has neither, and skips this.
prepare_database() {
  [ -x scripts/backend-rs-db-role.sh ] || return 0
  step up -d --no-build --wait postgres || return 1
  BACKUP_PROJECT=$PROJECT scripts/backend-rs-db-role.sh 2>&1 || return 1
}

# Whether the checked-out release has the migrate image (#1604): one from before runs its migrations in Java.
has_migrate() { compose config --services 2>/dev/null | grep -qx migrate; }

# The database migrations (#1604, Java-off step 1): the release's migrate image (deploy/migrate: Flyway with Java's
# migration files and settings) brings the schema to the release's before any of its backends starts, which then only
# check it. A release without that image (one from before, or a rollback to one) has Java migrate as it starts: nothing
# to do here. Flyway's lines are progress (stdout); when it fails, its error is the reason, which the final stderr line
# carries. PostgreSQL runs each migration in a transaction, so a failed one leaves the schema as it was, and the deploy
# puts the previous version back as for any failure; that version runs on the newer schema because migrations only add
# (expand, then contract: the `-- contract:` marker, CONTRIBUTING). MIGRATE_TIMEOUT bounds it, so a deploy and its
# rollback stay inside a caller's 30 minutes.
migrate_database() {
  has_migrate || return 0
  local limit out started cmd status=0 version
  limit=$(migrate_limit "${MIGRATE_TIMEOUT:-}")
  say "Migrating the database…"
  out=$(mktemp); started=$SECONDS
  for cmd in info migrate; do
    migrate_step "$cmd" "$((limit - (SECONDS - started)))" "$out" || { status=$?; break; }
  done
  if [ "$status" = 0 ]; then
    version=$(sed -n 's/.*now at version v\{0,1\}\([^ ]*\) .*/\1/p' "$out" | tail -1)
    [ -n "$version" ] || version=$(sed -n 's/^Schema version: //p' "$out" | tail -1)
    rm -f "$out"
    say "The database is at version ${version:-unknown}."
    return 0
  fi
  REASON=$(migration_failure "$out" "$status" "$limit")
  rm -f "$out"
  say "$REASON"
  return 1
}

# MIGRATE_TIMEOUT as seconds: 300 when unset or not a positive number, at most 600.
migrate_limit() {
  local limit=${1:-300}
  [[ $limit =~ ^[1-9][0-9]*$ ]] || limit=300
  [ "$limit" -le 600 ] || limit=600
  printf '%s' "$limit"
}

# The reason a migration failed, from Flyway's output (FILE) and exit STATUS (124: it ran past LIMIT seconds): which
# migration and what PostgreSQL said, "V202612180900 (club tags): column "x" does not exist". PostgreSQL's words are
# cut to 300 characters, so the final line still ends with "vY is live again." within what a caller shows (Halite
# Deploy: 4096 bytes). Without a UTF-8 locale (LANG unset under an agent or cron) bash cuts bytes, so iconv then
# drops a character cut in half: the line stays valid UTF-8 for a caller's JSON.
migration_failure() {
  local file=$1 status=$2 limit=$3 at error
  if [ "$status" = 124 ]; then
    error="it took more than $limit s"
  else
    at=$(sed -n 's/^ERROR: Migration of schema .* to version "\([^"]*\)" failed.*/\1/p' "$file" | head -1)
    error=$(sed -n 's/^Message *: ERROR: //p' "$file" | head -1)
    [ -n "$error" ] || error=$(sed -n 's/^ERROR: //p' "$file" | head -1)
    error=${error%.}
    [ "${#error}" -le 300 ] || error="$(printf '%s' "${error:0:299}" | iconv -c -f UTF-8 -t UTF-8 2>/dev/null || true)…"
    [ -z "$at" ] || error="V${at%% - *} (${at#* - }): $error"
  fi
  printf 'The database migration failed: %s.' "${error:-Flyway stopped (exit $status)}"
}

# One Flyway command in a container of its own, within SECONDS, its output kept in FILE. `migrate` streams its lines
# (one per migration); `info` shows only the schema's version and what's pending, not every migration ever applied.
# Timed out (124), the container is removed: stopping the client alone would leave it running.
migrate_step() {
  local cmd=$1 seconds=$2 file=$3 name="$PROJECT-migrate-$1" status
  [ "$seconds" -gt 0 ] || return 124
  if [ "$cmd" = info ]; then
    timeout "$seconds" docker compose "${COMPOSE_OUTPUT[@]}" -p "$PROJECT" -f compose.yaml -f compose.prod.yaml \
      run --rm --no-deps -T --name "$name" migrate "$cmd" >> "$file" 2>&1
    status=$?
    grep -E '^(Schema version:|ERROR:)|\| Pending' "$file" || true
  else
    timeout "$seconds" docker compose "${COMPOSE_OUTPUT[@]}" -p "$PROJECT" -f compose.yaml -f compose.prod.yaml \
      run --rm --no-deps -T --name "$name" migrate "$cmd" 2>&1 | tee -a "$file"
    status=${PIPESTATUS[0]}
  fi
  [ "$status" != 124 ] || docker rm -f "$name" >/dev/null 2>&1 || true
  return "$status"
}

# The changelog page's data (E19-S03): the releases up to the checked-out version, and what's unreleased, computed
# from the history. Not worth stopping a deploy for. git-cliff's messages are progress (stdout), and the file must be
# readable by the backend, which reads it through a mount as another user.
write_changelog() {
  local output status=0
  output=$(docker run --rm --user "$(id -u):$(id -g)" -v "$PWD":/app -w /app orhunp/git-cliff:2.14.2 --context \
    -o deploy/release-notes/changelog.json 2>&1) || status=$?
  # git-cliff colours its log even when it isn't on a terminal, and ignores NO_COLOR: strip the escape codes.
  if [ -n "$output" ]; then printf '%s\n' "$output" | sed 's/\x1b\[[0-9;]*m//g'; fi
  if [ "$status" = 0 ]; then
    chmod a+r deploy/release-notes/changelog.json
  else
    say "Changelog not updated (git-cliff failed): the page keeps the last one."
  fi
}

# The deploy window (E61-S14), through the running Redis container only: nothing from the caller's environment (Halite
# Deploy passes none). Never fails a deploy, and says nothing: a stack without Redis yet has no status page to tell.
open_window() {
  local body
  body=$(printf '{"since":"%s","version":%s}' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(json_str "$1")")
  compose exec -T redis redis-cli SET deploy:window "$body" EX "$DEPLOY_WINDOW_TTL" >/dev/null 2>&1 || true
  trap close_window EXIT
}
# shellcheck disable=SC2329  # open_window's EXIT trap calls it
close_window() {
  compose exec -T redis redis-cli DEL deploy:window >/dev/null 2>&1 || true
}

# What a deploy needs before it changes anything (E66-S01), checked against the release it will put in place: every
# check runs before the backup and the checkout switch. A failure is exit 2 with nothing changed, and its line says
# what to fix (a caller shows it as the reason). A rollback is only warned about the disk: the previous release's
# images are usually still here, and a full disk is when going back matters most.
preflight() {
  local target=$1 is_rollback=$2 ref root avail free key missing=""
  case $target in main) ref=origin/main ;; main@*) ref=${target#main@} ;; *) ref=refs/tags/$target ;; esac
  root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null) || root=/var/lib/docker
  avail=$(df -Pk "$root" 2>/dev/null | awk 'NR == 2 { print $4 }')
  if [ -n "$avail" ] && [ "$avail" -lt $((MIN_FREE_GB * 1024 * 1024)) ]; then
    free=$(awk -v k="$avail" 'BEGIN { printf "%.1f", k / 1048576 }')
    [ -n "$is_rollback" ] || reject "Only $free GB free on $root; $MIN_FREE_GB GB needed."
    say "Warning: only $free GB free on $root ($MIN_FREE_GB GB wanted); rolling back anyway."
  fi
  # The keys the release lists in deploy/required-env. One from before E66-S01 has no list, and isn't checked.
  while read -r key; do
    case $key in ''|'#'*) continue ;; esac
    grep -q "^$key=." .env || missing+="${missing:+, }$key"
  done < <(git show "$ref:deploy/required-env" 2>/dev/null || true)
  [ -z "$missing" ] || reject "Missing .env keys: $missing."
  # The backup encrypts .env to the keys in deploy/backup-recipients.txt (scripts/backup.sh), once it names one.
  if [ "${SKIP_BACKUP:-}" != 1 ] && grep -q '^age1' deploy/backup-recipients.txt 2>/dev/null && ! command -v age >/dev/null; then
    reject "age isn't installed (apt install age): the backup encrypts .env with it."
  fi
  # Stale values: worth saying, not worth stopping for.
  for key in MAIL_FROM MAIL_SUPPORT_FROM; do
    if grep -q "^$key=.*Virtual Clubroom" .env; then say "Warning: $key in .env still says \"Virtual Clubroom\" (the app is Clubroom now)."; fi
  done
}

# Puts TARGET (a vX.Y.Z tag, or main@<commit> for a build on this server) in place and starts it.
# It runs as an `if` condition, where set -e doesn't apply: every step returns on failure explicitly.
switch_to() {
  local target=$1
  case $target in
    main)   git switch -q main && git pull -q --ff-only origin main ;;
    main@*) git switch -q --detach "${target#main@}" ;;
    *)      git switch -q --detach "refs/tags/$target" ;;
  esac || { REASON="Git couldn't check out $target here."; return 1; }
  # Halite's agent refuses a deploy.sh that others can write to. A checkout under umask 002 rewrites this file as
  # 775 when its content changes; git doesn't track that bit, so this leaves the tree clean.
  chmod go-w deploy/deploy.sh
  ensure_secrets || return 1
  deploy/seaweedfs/render-s3-config.sh 2>&1 || return 1
  write_changelog
  if [[ $target =~ $VERSION_RE ]]; then
    grep -q 'APP_VERSION' compose.prod.yaml || { say "$target predates release images (E22-S02): it can't be deployed this way."; return 1; }
    export APP_VERSION=$target
    say "Pulling the $target images…"
    local -a services; read -ra services <<< "$(backends)"
    ! has_migrate || services+=(migrate)        # #1604: pulled with the rest, though never listed as a backend
    step pull -q "${services[@]}" proxy || { say "Couldn't pull the $target images: did the release workflow finish? (If the packages are private: docker login ghcr.io)"; return 1; }
  else
    unset APP_VERSION                          # → the :local tag, built from this checkout
    step build || return 1
  fi
  prepare_database || return 1
  migrate_database || return 1
  rollout
}

deploy() {
  local target=$1 is_revert=${2:-} from head
  from=$(live); head=$(git rev-parse HEAD)
  if [ -z "$is_revert" ] && [ "${SKIP_BACKUP:-}" != 1 ]; then
    if [ -n "$(compose ps -q postgres 2>/dev/null)" ]; then
      BACKUP_PROJECT=$PROJECT scripts/backup.sh 2>&1 || fail 1 "The backup failed: nothing was changed."
    else
      say "The stack isn't running: no data to back up yet."
    fi
  fi
  say "Deploying $target (live: ${from:-none})…"
  [ -n "$is_revert" ] || open_window "$target"   # a revert runs inside the window of the deploy it undoes
  if switch_to "$target" && wait_healthy; then
    [ "$target" = main ] && target="main@$(git rev-parse --short HEAD)"
    if [ "$from" != "$target" ]; then printf '%s\n' "$from" > "$STATE/previous"; fi
    printf '%s\n' "$target" > "$STATE/live"
    log "$from" "$target" "${is_revert:+reverted }ok"
    local -a services; read -ra services <<< "$(backends)"
    step ps "${services[@]}" proxy
    say "✓ $target is live."
    return 0
  fi
  log "$from" "$target" "failed"
  # The final line is what a caller shows as the reason: carry wait_healthy's, taken before a revert can replace it.
  local why=${REASON:+ (${REASON%.})}
  [ -z "$is_revert" ] || return 1
  if [ -n "$from" ]; then
    say "✖ $target failed${why}: putting $from back."
    deploy "$from" revert && fail 1 "$target failed$why; $from is live again."
    fail 4 "$target failed$why, and so did putting $from back: check \`docker compose -p $PROJECT logs backend\` now."
  fi
  git switch -q --detach "$head" 2>/dev/null || true
  fail 4 "$target didn't come up healthy$why, and there's no earlier version to put back: check the backend's logs now."
}

main() {
  cd "$(dirname "$0")/.."                      # → the repository root
  local cmd=main major_ok="" json="" target from_major
  if [ $# -gt 0 ] && [[ $1 != --* ]]; then cmd=$1; shift; fi   # options alone mean main: deploy.sh --by x
  while [ $# -gt 0 ]; do
    case $1 in
      --major) major_ok=1 ;;
      --json)  json=1 ;;
      --by)    if [ $# -lt 2 ] || ! [[ $2 =~ $LOGIN_RE ]]; then reject "--by needs a login (lowercase letters, digits, dashes)."; fi
               BY=$2; shift ;;
      *)       usage ;;
    esac
    shift
  done
  case $cmd in
    -h|--help) usage ;;
    status) status ${json:+--json}; return ;;
  esac
  [ -z "$json" ] || usage
  [ -f .env ] || reject "No .env here: copy .env.example and fill it in (E16-S02 story guide)."
  if ! git diff --quiet || ! git diff --cached --quiet; then
    reject "This clone has uncommitted changes: refusing to deploy (is this really the demo clone?)."
  fi
  mkdir -p "$STATE"
  exec 9>"$STATE/lock"
  flock -n 9 || fail 3 "Another deploy is running."
  git fetch -q --tags --force origin || fail 1 "Couldn't fetch from origin: nothing was changed."
  case $cmd in
    rollback)
      target=$(previous)
      [ -n "$target" ] || reject "No previous version recorded yet."
      ;;
    main) target=main ;;
    *)
      [[ $cmd =~ $VERSION_RE ]] || usage
      git rev-parse -q --verify "refs/tags/$cmd^{commit}" >/dev/null || reject "No tag $cmd in the repository."
      target=$cmd
      from_major=$(major "$(live)" || true)
      if [ -n "$from_major" ] && [ "$(major "$target")" != "$from_major" ] && [ -z "$major_ok" ]; then
        reject "$target is a different major version than the live $(live): deploy it with --major once it's been reviewed."
      fi
      ;;
  esac
  preflight "$target" "$([ "$cmd" = rollback ] && echo 1)"
  deploy "$target"
}

# Called on the last line: bash has read the whole file before main switches the checkout under it.
main "$@"; exit $?
