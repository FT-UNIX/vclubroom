#!/usr/bin/env bash
# The contract harness's stack (E61-S04): the production compose stack, built from local images, with the Rust
# backend next to Java behind the proxy, and the harness run against it (backend-rs/crates/contract). CI runs it;
# it also works on a laptop.
#
#   scripts/contract-harness.sh up            start the stack (images ${IMAGE_REPO}-{backend,backend-rs,proxy}:${APP_VERSION})
#   scripts/contract-harness.sh run java      every API path to Java (BACKEND_RS_ROUTE_ALL_TO_JAVA=1), then the harness
#   scripts/contract-harness.sh run routed    the real routing, then the harness
#   scripts/contract-harness.sh run whoami    as routed, with the Rust sign-in check (BACKEND_RS_WHOAMI=rust, #597 C1)
#   scripts/contract-harness.sh run login     as routed, with signing in itself on Rust too (rust-login, #597 C2)
#   scripts/contract-harness.sh carried       a login from before the cut-over, past it, on both backends (#1732;
#                                             it sets the stack's cut-over, so it runs last)
#   scripts/contract-harness.sh egress        only backend-rs-media (media and mail) gets out to the internet (E61-S07)
#   scripts/contract-harness.sh logs [N]      the last N lines (default 300) of backend-rs-api, backend and proxy (#1839)
#   scripts/contract-harness.sh down          stop it and delete its volumes
#
# It writes .env with throwaway secrets, so it refuses to run where a .env it didn't write exists. One Java instance,
# plain HTTP cookies (COOKIE_SECURE=false), and no Forgejo or tunnel. The proxy listens on 127.0.0.1:${HTTP_PORT:-18080}.
set -euo pipefail
cd "$(dirname "$0")/.."
PROJECT=${CONTRACT_PROJECT:-vclubroom-contract}
MARK="# Written by scripts/contract-harness.sh: throwaway values for a test stack."
SERVICES=(postgres redis seaweedfs mailpit backend backend-rs-api backend-rs-public backend-rs-worker backend-rs-media backend-rs-gateway proxy)

# The harness's own override last: its object store's volume size (scripts/contract-harness.compose.yaml)
compose() { docker compose -p "$PROJECT" -f compose.yaml -f compose.prod.yaml -f scripts/contract-harness.compose.yaml "$@"; }
secret() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
env_value() { sed -n "s/^$1=//p" .env | tail -n 1; }

write_env() {
  if [ -f .env ] && ! grep -qxF "$MARK" .env; then
    echo "There is a .env here that this script didn't write: run it in a clean checkout." >&2
    exit 2
  fi
  {
    echo "$MARK"
    grep -vE '^(APP_PUBLIC_URL|COOKIE_SECURE|DB_PASSWORD|APP_BOOTSTRAP_ADMIN_PASSWORD|S3_ACCESS_KEY|S3_SECRET_KEY|HTTP_PORT|MAILPIT_PORT|SMTP_[A-Z]*|MAIL_TRANSPORT|IMAGE_REPO|APP_VERSION|BACKEND_REPLICAS|APP_OIDC_SIGNING_KEY|APP_TWO_FACTOR_KEY|PUSH_VAPID_KEY|BACKEND_RS_[A-Z_]*)=' .env.example
    echo "APP_PUBLIC_URL=http://127.0.0.1:${HTTP_PORT:-18080}"   # the WebSocket Origin check and the OIDC issuer
    echo "COOKIE_SECURE=false"
    echo "BACKEND_REPLICAS=1"
    echo "HTTP_PORT=${HTTP_PORT:-18080}"
    # The emails the mail role sends land in Mailpit (E61-S08); its API is how the harness reads them.
    echo "MAILPIT_PORT=${MAILPIT_PORT:-18025}"
    echo "SMTP_HOST=mailpit"
    echo "SMTP_PORT=1025"
    echo "SMTP_AUTH=false"
    echo "SMTP_STARTTLS=false"
    echo "SMTP_SSL=false"
    echo "MAIL_TRANSPORT=smtp"
    echo "IMAGE_REPO=${IMAGE_REPO:-vclubroom}"
    echo "APP_VERSION=${APP_VERSION:-ci}"
    echo "DB_PASSWORD=$(secret)"
    echo "APP_BOOTSTRAP_ADMIN_PASSWORD=$(secret)"
    echo "S3_ACCESS_KEY=contract"
    echo "S3_SECRET_KEY=$(secret)"
    echo "BACKEND_RS_DB_PASSWORD=$(secret)"
    echo "BACKEND_RS_PROXY_SECRET=$(secret)"
    # Two-factor sign-in on, as in production (#708): 32 bytes in base64, as deploy.sh's ensure_secret writes it.
    echo "APP_TWO_FACTOR_KEY=$(head -c 32 /dev/urandom | base64 | tr -d '\n')"
    echo "PUSH_VAPID_KEY=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"   # E46-S01, as deploy.sh makes it
    # OpenID Connect is on only with a signing key: inline PKCS#8 PEM, newlines as \n.
    echo "APP_OIDC_SIGNING_KEY=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null | awk '{printf "%s\\n", $0}')"
  } > .env.tmp
  mv .env.tmp .env
  chmod 600 .env
}

up() {
  write_env
  deploy/seaweedfs/render-s3-config.sh
  # The release notes deploy.sh would write (git-cliff's context), for the changelog scenario. Both backends mount it.
  install -m 644 backend-rs/crates/contract/fixtures/changelog.json deploy/release-notes/changelog.json
  compose up -d --no-build --wait postgres
  BACKUP_PROJECT=$PROJECT scripts/backend-rs-db-role.sh
  compose up -d --no-build --wait "${SERVICES[@]}"
  enroll_admin
}

# With a two-factor key, an admin has no admin rights until they set up a second factor (E23-S03). Enrolled once here,
# with the secret kept in .env for every sign-in after (the harness's and the e2e suites', #708).
enroll_admin() {
  harness_env
  local secret
  secret=$(cd backend-rs && cargo run -q -p contract --bin enroll-admin --locked) || return 1
  echo "HARNESS_ADMIN_TOTP_SECRET=$secret" >> .env
}

harness_env() {
  HARNESS_BASE_URL="http://127.0.0.1:$(env_value HTTP_PORT)"
  HARNESS_ADMIN_USERNAME=$(env_value APP_BOOTSTRAP_ADMIN_USERNAME)
  HARNESS_ADMIN_PASSWORD=$(env_value APP_BOOTSTRAP_ADMIN_PASSWORD)
  HARNESS_ADMIN_TOTP_SECRET=$(env_value HARNESS_ADMIN_TOTP_SECRET)
  HARNESS_ORIGIN=$(env_value APP_PUBLIC_URL)
  HARNESS_MAILPIT_URL="http://127.0.0.1:$(env_value MAILPIT_PORT)"
  export HARNESS_BASE_URL HARNESS_ADMIN_USERNAME HARNESS_ADMIN_PASSWORD HARNESS_ADMIN_TOTP_SECRET HARNESS_ORIGIN \
    HARNESS_MAILPIT_URL
}

# The proxy routing as a pass wants it.
proxy_for() {
  case $1 in
    java) BACKEND_RS_ROUTE_ALL_TO_JAVA=1 BACKEND_RS_WHOAMI='' compose up -d --no-build --no-deps --force-recreate --wait proxy ;;
    routed) BACKEND_RS_ROUTE_ALL_TO_JAVA='' BACKEND_RS_WHOAMI='' compose up -d --no-build --no-deps --force-recreate --wait proxy ;;
    whoami) BACKEND_RS_ROUTE_ALL_TO_JAVA='' BACKEND_RS_WHOAMI=rust compose up -d --no-build --no-deps --force-recreate --wait proxy ;;
    login) BACKEND_RS_ROUTE_ALL_TO_JAVA='' BACKEND_RS_WHOAMI=rust-login compose up -d --no-build --no-deps --force-recreate --wait proxy ;;
    *) echo "run java | run routed | run whoami | run login" >&2; exit 2 ;;
  esac
}

run_harness() {
  local mode=$1 started=$SECONDS
  proxy_for "$mode"
  export HARNESS_MODE=$mode
  harness_env
  # From backend-rs, so rustup picks its rust-toolchain.toml.
  (cd backend-rs && cargo test -q -p contract --test contract --locked -- --ignored)
  echo "The harness ($mode) took $((SECONDS - started)) s."
}

# #1732: a login made before the cut-over, once it has passed, says when it ends (the cut-over + 7 days) on GET /api/me,
# the same from Java (routed) and from Rust (rust-login). Both backends read CLUBROOM_CUTOVER_AT once at start, so the
# login comes first, then the cut-over is set to the next second and they restart (logins live in Redis and survive).
# The stack keeps that cut-over: this goes after any other pass.
carried() {
  local started=$SECONDS cookie now mode
  proxy_for routed
  harness_env
  cookie=$(cd backend-rs && cargo run -q -p contract --bin carried-login --locked)
  sleep 1
  now=$(date -u +%s)
  { grep -v '^CLUBROOM_CUTOVER_AT=' .env; echo "CLUBROOM_CUTOVER_AT=$(date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ)"; } > .env.tmp
  mv .env.tmp .env
  chmod 600 .env
  compose up -d --no-build --no-deps --force-recreate --wait backend backend-rs-api backend-rs-public backend-rs-worker \
    backend-rs-media backend-rs-gateway   # the gateway reads the cut-over too (session_alive)
  HARNESS_CARRIED_COOKIE=$cookie
  HARNESS_CARRIED_ENDS_AT=$(date -u -d "@$((now + 7 * 24 * 3600))" +%Y-%m-%dT%H:%M:%SZ)
  export HARNESS_CARRIED_COOKIE HARNESS_CARRIED_ENDS_AT
  for mode in routed login; do   # the proxy comes back after the backends either way: it finds their new addresses
    proxy_for "$mode"
    (cd backend-rs && HARNESS_MODE=$mode cargo test -q -p contract --test contract --locked -- --ignored --exact \
      carried::a_login_from_before_the_cut_over_says_when_it_ends)
  done
  echo "The carried login took $((SECONDS - started)) s."
}

# A fetch to the internet from inside each backend-rs container's network (the images have no shell: a throwaway
# container shares the namespace): refused from api, public and worker, working from media.
egress() {
  local service id wanted got failed=0
  for service in backend-rs-api backend-rs-public backend-rs-worker backend-rs-media backend-rs-gateway; do
    id=$(compose ps -q "$service")
    [ "$service" = backend-rs-media ] && wanted=out || wanted=refused
    if docker run --rm --network "container:$id" "${EGRESS_PROBE_IMAGE:-redis:8.8-alpine}" \
        wget -q -T 8 -O /dev/null "${EGRESS_PROBE_URL:-https://example.com/}" >/dev/null 2>&1; then got=out; else got=refused; fi
    echo "$service: $got (wanted $wanted)"
    [ "$got" = "$wanted" ] || failed=1
  done
  return $failed
}

case ${1:-} in
  up) up ;;
  egress) egress ;;
  run) run_harness "${2:-}" ;;
  carried) carried ;;
  logs) compose logs --no-color --tail="${2:-300}" backend-rs-api backend proxy ;;
  down) compose --profile demo down -v --remove-orphans;   # Mailpit is in the demo profile
        rm -f .env deploy/seaweedfs/s3.prod.json deploy/release-notes/changelog.json ;;
  *) sed -n '2,18p' "$0" >&2; exit 2 ;;
esac
