#!/usr/bin/env bash
# Sets up the tracker once the production stack runs: your admin account, the bot the backend uses, and two private
# repositories of the vclubroom organisation, then the bot's token in .env. Safe to run again: it adds what is
# missing and updates the templates.
#   vclubroom/support    tickets from the app (E17-S01): deploy/forgejo/labels.txt, deploy/forgejo/issue_template/
#   vclubroom/vclubroom  development: epics, stories, tasks, bugs (E18-S01): deploy/forgejo/development/
# Run from the repository root:   scripts/tickets-setup.sh <your-username> <your-email>
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -eq 2 ] || { echo "Usage: scripts/tickets-setup.sh <your-username> <your-email>" >&2; exit 1; }
[ -f .env ] || { echo "No .env here: run it from the repository root of the deployed clone." >&2; exit 1; }
admin=$1 email=$2 org=vclubroom bot=vclubroom-bot

# Same project as deploy/deploy.sh. Forgejo's CLI and API are used from inside its container.
compose() { docker compose -p "${PROJECT:-vclubroom-demo}" -f compose.yaml -f compose.prod.yaml "$@"; }
fj() { compose exec -T forgejo forgejo "$@"; }
users() { fj admin user list | awk 'NR > 1 { print $2 }'; }

# api METHOD PATH [JSON]: sets $code and $body. The token goes through the environment, never a command line: inside
# the container it reaches curl as a config file only the shell writes (printf is a builtin), so ps shows no token
# (#1547). The JSON body comes on stdin.
api() {
  local out
  export TOKEN=$token
  # Forgejo tokens are 40 hex characters, so the token can't break the config file's "…" quoting.
  local run='umask 077; f=$(mktemp); printf "header = \"Authorization: token %s\"\n" "$TOKEN" > "$f"
    m=$1; shift; curl -s -K "$f" -w "\n%{http_code}" -X "$m" "$@"; rc=$?; rm -f "$f"; exit $rc'
  if [ $# -ge 3 ]; then
    out=$(printf '%s' "$3" | compose exec -T -e TOKEN forgejo sh -c "$run" sh "$1" \
      -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:3000/api/v1$2")
  else
    out=$(compose exec -T -e TOKEN forgejo sh -c "$run" sh "$1" "http://127.0.0.1:3000/api/v1$2")
  fi
  code=${out##*$'\n'} body=${out%$'\n'*}
}
expect() { for c in "$@"; do [ "$code" = "$c" ] && return 0; done; echo "Forgejo answered $code: $body" >&2; exit 1; }
json() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }

# repository NAME DESCRIPTION BOT-PERMISSION DIR: the repository, the bot's access, DIR/labels.txt and DIR/issue_template/.
repository() {
  local repo=$1 description=$2 permission=$3 dir=$4 existing added=0 name color exclusive text file path content sha
  api GET "/repos/$org/$repo"
  if [ "$code" = 404 ]; then
    api POST "/orgs/$org/repos" "{\"name\":\"$repo\",\"description\":\"$(json "$description")\",\"private\":true,\"auto_init\":true,\"default_branch\":\"main\"}"
    expect 201
  fi
  # Project management on, pull requests off: code reviews happen where the code is.
  api PATCH "/repos/$org/$repo" '{"has_issues":true,"has_projects":true,"has_wiki":true,"has_pull_requests":false,"has_releases":false,"has_packages":false,"has_actions":false}'
  expect 200
  api PUT "/repos/$org/$repo/collaborators/$bot" "{\"permission\":\"$permission\"}"; expect 204

  api GET "/repos/$org/$repo/labels?limit=50"; expect 200
  existing=$body
  while IFS='|' read -r name color exclusive text || [ -n "$name" ]; do     # also a last line without a newline
    case "$name" in ''|'#'*) continue ;; esac
    grep -qF "\"name\":\"$(json "$name")\"" <<<"$existing" && continue
    api POST "/repos/$org/$repo/labels" "{\"name\":\"$(json "$name")\",\"color\":\"$color\",\"exclusive\":$exclusive,\"description\":\"$(json "$text")\"}"
    expect 201; added=$((added + 1))
  done < "$dir/labels.txt"

  for file in "$dir"/issue_template/*.yaml; do
    path=".forgejo/issue_template/$(basename "$file")" content=$(base64 -w0 "$file")
    api GET "/repos/$org/$repo/contents/$path?ref=main"
    if [ "$code" = 404 ]; then
      api POST "/repos/$org/$repo/contents/$path" "{\"content\":\"$content\",\"message\":\"Add $path\",\"branch\":\"main\"}"; expect 201
    elif ! grep -qF "\"content\":\"$content\"" <<<"$body"; then
      sha=$(sed -n 's/^{"name":"[^"]*","path":"[^"]*","sha":"\([0-9a-f]*\)".*/\1/p' <<<"$body")
      api PUT "/repos/$org/$repo/contents/$path" "{\"content\":\"$content\",\"sha\":\"$sha\",\"message\":\"Update $path\",\"branch\":\"main\"}"; expect 200
    fi
  done
  echo "✓ $org/$repo: $bot can $permission, labels ($added added), issue templates"
}

# milestones NAME FILE: one per release; creates the missing ones, with their state.
milestones() {
  local repo=$1 existing added=0 title state text
  api GET "/repos/$org/$repo/milestones?state=all&limit=50"; expect 200
  existing=$body
  while IFS='|' read -r title state text || [ -n "$title" ]; do
    case "$title" in ''|'#'*) continue ;; esac
    grep -qF "\"title\":\"$(json "$title")\"" <<<"$existing" && continue
    api POST "/repos/$org/$repo/milestones" "{\"title\":\"$(json "$title")\",\"state\":\"$state\",\"description\":\"$(json "$text")\"}"
    expect 201; added=$((added + 1))
  done < "$2"
  echo "✓ $org/$repo: milestones ($added added)"
}

echo "Waiting for Forgejo…"
for _ in $(seq 60); do compose exec -T forgejo wget -q -O /dev/null http://127.0.0.1:3000/api/healthz 2>/dev/null && break; sleep 2; done
compose exec -T forgejo wget -q -O /dev/null http://127.0.0.1:3000/api/healthz || { echo "Forgejo is not up: compose ps forgejo" >&2; exit 1; }

if users | grep -qx "$admin"; then
  echo "✓ account $admin"
else
  password=$(fj admin user create --username "$admin" --email "$email" --admin --random-password --random-password-length 20 \
    | sed -n "s/.*generated random password is '\(.*\)'.*/\1/p")
  echo "✓ account $admin created, temporary password: $password   (you choose a new one at the first login)"
fi

# A token for this run only. Forgejo only lets a password delete tokens: remove "setup-…" in Settings › Applications.
token=$(fj admin user generate-access-token --username "$admin" --token-name "setup-$(date +%Y%m%d-%H%M%S)" --scopes all --raw | tail -1)

if users | grep -qx "$bot"; then
  echo "✓ bot $bot"
else
  # Restricted: it only sees the repositories it is added to. Nobody ever logs in with its password.
  fj admin user create --username "$bot" --fullname "Clubroom" --email "$bot@noreply.invalid" \
    --random-password --must-change-password=false --restricted >/dev/null
  echo "✓ bot $bot created"
fi

api GET "/orgs/$org"
if [ "$code" = 404 ]; then
  api POST /orgs "{\"username\":\"$org\",\"full_name\":\"Clubroom\",\"visibility\":\"private\"}"; expect 201
fi
echo "✓ organisation $org"

# The bot writes tickets in support, and only reads development: linked work (E18-S03).
repository support "Support tickets from Clubroom" write deploy/forgejo
repository vclubroom "Development of Clubroom: epics, stories, tasks, bugs" read deploy/forgejo/development
milestones vclubroom deploy/forgejo/development/milestones.txt

# #1428: the support team. Only its members' /reply reaches reporters. Forgejo shows a team's members only to its
# members, so the bot is in it; the team has write on support only, which is what the bot had. Add the team's people
# in Forgejo (Organisation › Teams › staff); you're added here.
api GET "/orgs/$org/teams?limit=50"; expect 200
# #1843: on a fresh organisation there's no staff team yet, and grep finding nothing would end the run (pipefail)
team_id=$({ grep -o '"id":[0-9]*,"name":"staff"' <<<"$body" || true; } | head -1 | sed 's/"id":\([0-9]*\).*/\1/')
if [ -z "$team_id" ]; then
  api POST "/orgs/$org/teams" '{"name":"staff","description":"Answers support tickets","permission":"write","units":["repo.code","repo.issues"],"includes_all_repositories":false,"can_create_org_repo":false}'
  expect 201
  team_id=$(sed -n 's/^{"id":\([0-9]*\),.*/\1/p' <<<"$body")
fi
api PUT "/teams/$team_id/repos/$org/support"; expect 204
api PUT "/teams/$team_id/members/$bot"; expect 204
api PUT "/teams/$team_id/members/$admin"; expect 204
echo "✓ team staff: write on $org/support, $bot and $admin in it"

# The bot's token needs read:organization to see the team (#1428): an older one, without it, is replaced.
bot_ready=false
if grep -q '^TICKETS_FORGEJO_TOKEN=.' .env; then
  admin_token=$token token=$(grep '^TICKETS_FORGEJO_TOKEN=' .env | tail -1 | cut -d= -f2-)
  api GET "/teams/$team_id/members/$bot"
  token=$admin_token
  [ "$code" = 200 ] && bot_ready=true
fi
replaced=false
if $bot_ready; then
  echo "✓ TICKETS_FORGEJO_TOKEN already in .env"
else
  grep -q '^TICKETS_FORGEJO_TOKEN=.' .env && replaced=true
  token_name="backend-$(date +%Y%m%d-%H%M%S)"
  bot_token=$(fj admin user generate-access-token --username "$bot" --token-name "$token_name" \
    --scopes write:issue,read:repository,read:user,read:organization --raw | tail -1)
  # Written without putting it on a command line (sed would): awk reads it from the environment.
  export NEW_TOKEN=$bot_token
  if grep -q '^TICKETS_FORGEJO_TOKEN=' .env; then
    tmp=$(umask 077; mktemp .env.XXXXXX)
    trap 'rm -f "$tmp"' EXIT
    # cat keeps .env's owner and mode; a failure stops here rather than reporting the token written
    awk '/^TICKETS_FORGEJO_TOKEN=/ { print "TICKETS_FORGEJO_TOKEN=" ENVIRON["NEW_TOKEN"]; next } { print }' .env > "$tmp" \
      && cat "$tmp" > .env || { echo "✗ .env not rewritten" >&2; exit 1; }
  else
    printf '\nTICKETS_FORGEJO_TOKEN=%s\n' "$NEW_TOKEN" >> .env
  fi
  unset NEW_TOKEN
  echo "✓ TICKETS_FORGEJO_TOKEN written to .env ($token_name): restart the backend to use it"
fi

echo
echo "Done. Open $({ grep '^TICKETS_PUBLIC_URL=' .env || true; } | tail -1 | cut -d= -f2-)$org and log in as $admin."
if $replaced; then
  # Only the bot can delete its own tokens, and nobody knows its password.
  echo "✗ The bot's older token still works: delete it. Give the bot a password (compose exec forgejo forgejo admin user"
  echo "  change-password --username $bot --password …), sign in as $bot, Settings › Applications: delete every"
  echo "  backend-… token except $token_name."
fi