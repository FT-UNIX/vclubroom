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
# Every deploy backs up the data first (scripts/backup.sh), then waits for the backends to report healthy. If they
# don't, it puts the previous version back by itself. A database migration isn't undone by going back: releases only
# add to the schema, and drop things in a later release (expand, then contract), so the previous version still runs.
#
# Exit codes: 0 live and healthy · 1 failed, but nothing changed or the previous version is live again · 2 rejected
# (bad arguments, unknown version, --major missing, not a deployable clone), nothing changed · 3 another deploy is
# running · 4 failed AND the previous version couldn't be put back: someone must look now.
# Progress, docker's included, goes to stdout, one line at a time and without colours when it isn't a terminal;
# the final error line goes to stderr.
#
# Settings (environment): DEPLOY_PROJECT (vclubroom-demo), DEPLOY_STATE_DIR (~/vclubroom-deploys: live version,
# previous version, history), IMAGE_REPO (ghcr.io/ft-unix/vclubroom; set it in .env rather than here, so
# scripts/scale-demo.sh and by-hand compose commands use it too), HEALTH_TIMEOUT seconds (300),
# SKIP_BACKUP=1 to skip the backup. Option B (dedicated connector): COMPOSE_PROFILES=tunnel in .env.
set -euo pipefail

PROJECT=${DEPLOY_PROJECT:-vclubroom-demo}    # own project name: compose.yaml's "vclubroom" is the dev stack
STATE=${DEPLOY_STATE_DIR:-$HOME/vclubroom-deploys}
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-300}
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
REASON=""                                    # why wait_healthy failed, for the final error line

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

# The backends report healthy (readiness), and the proxy answers through its published port.
wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) services service ids id state waiting addr
  services=$(backends)
  say "Waiting for the backends ($services) to report healthy (up to ${HEALTH_TIMEOUT}s)…"
  while :; do
    waiting=""                                   # why the first backend that isn't ready yet isn't
    for service in $services; do                 # each service needs containers of its own, all of them healthy
      ids=$(compose ps -q -a "$service")       # -a: a replica that crashed and exited must count too
      [ -n "$ids" ] || waiting=${waiting:-"$service has no container."}
      for id in $ids; do
        state=$(container_state "$id")
        [ "$state" = unhealthy ] && { REASON="$service is unhealthy."; say "$REASON"; return 1; }
        [ "$state" = healthy ] || waiting=${waiting:-"$service didn't become healthy within ${HEALTH_TIMEOUT} s, it is $state."}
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

# Puts TARGET (a vX.Y.Z tag, or main@<commit> for a build on this server) in place and starts it.
# It runs as an `if` condition, where set -e doesn't apply: every step returns on failure explicitly.
switch_to() {
  local target=$1
  case $target in
    main)   git switch -q main && git pull -q --ff-only origin main || return 1 ;;
    main@*) git switch -q --detach "${target#main@}" || return 1 ;;
    *)      git switch -q --detach "refs/tags/$target" || return 1 ;;
  esac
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
    step pull -q "${services[@]}" proxy || { say "Couldn't pull the $target images: did the release workflow finish? (If the packages are private: docker login ghcr.io)"; return 1; }
    prepare_database || return 1
    step up -d --no-build --remove-orphans || return 1
  else
    unset APP_VERSION                          # → the :local tag, built from this checkout
    prepare_database || return 1
    step up -d --build --remove-orphans || return 1
  fi
  step restart proxy || return 1            # nginx re-resolves the backend replicas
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
    say "✖ $target didn't come up healthy: putting $from back."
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
  deploy "$target"
}

# Called on the last line: bash has read the whole file before main switches the checkout under it.
main "$@"; exit $?
